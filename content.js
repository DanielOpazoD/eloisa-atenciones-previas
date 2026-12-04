/**
 * Same-origin Rayen / Eloísa API bridge.
 * Designed as an injectable factory (`createContentBridge`) so Node tests can
 * verify chunking, auth errors, batch resolution, and PDF contracts without Chrome.
 */
((root) => {
  const PRODUCTO = "5";
  const VERSION_PRODUCTO = "2";
  const REQUEST_TIMEOUT_MS = 30000;

  function safeJsonParse(value) {
    if (value == null) return null;
    if (typeof value === "object") return value;
    if (typeof value !== "string") return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  function uint8ToBase64(bytes) {
    if (typeof btoa !== "function" && typeof Buffer === "function") {
      return Buffer.from(bytes).toString("base64");
    }
    const CHUNK = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  function createContentBridge({
    contracts,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    storage = typeof window !== "undefined" ? window.localStorage : null,
    sessionStore = typeof window !== "undefined" ? window.sessionStorage : null,
    doc = typeof document !== "undefined" ? document : null,
    origin = typeof window !== "undefined" ? window.location.origin : "",
    getHref = () => (typeof window !== "undefined" ? window.location.href : ""),
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      RUNTIME_EVENTS,
      buildHistorialPayload,
      extractUserIdFromRecord,
      splitRayenDateRange,
      buildDayWindowAroundRayenDate,
      serializeReportParams,
      buildReportParams,
    } = contracts;

    const API_BASE = `${origin}/API/api/rayen`;
    const activeControllers = new Map();
    /** @type {Promise<any>|null} */
    let refreshInFlight = null;

    function abortInFlight(key) {
      const prev = activeControllers.get(key);
      if (prev) {
        prev.abort();
        activeControllers.delete(key);
      }
    }

    function readRawUserSession() {
      const candidates = [storage, sessionStore];
      for (const storeObj of candidates) {
        if (!storeObj || typeof storeObj.getItem !== "function") continue;
        try {
          const raw = storeObj.getItem("userSession");
          if (!raw) continue;
          const data = safeJsonParse(raw);
          if (data && typeof data === "object" && !data.error) {
            return { data, storeObj };
          }
        } catch {
          // Ignore storage access errors
        }
      }
      return null;
    }

    function readRayenSession() {
      const found = readRawUserSession();
      if (!found) return null;
      const { data } = found;

      const accessToken = data.accessToken || data.access_token || data.AccessToken || "";
      const refreshToken = data.refreshToken || data.refresh_token || data.RefreshToken || "";
      const nodo = safeJsonParse(data.nodo);
      const fnp = safeJsonParse(data.funcionarioPrestador);
      const perfil = safeJsonParse(data.perfil);
      const roles = safeJsonParse(data.roles) || [];

      const nodeId = Number(nodo?.id ?? nodo?.Id ?? data.idNodo ?? data.IdNodo ?? -1);
      const fnpId = Number(
        fnp?.id ??
          fnp?.Id ??
          perfil?.idFuncionario ??
          perfil?.IdFuncionario ??
          data.idFuncionario ??
          data.IdFuncionario ??
          -1
      );

      if (!accessToken || !(nodeId > 0) || !(fnpId > 0)) return null;

      const nameParts = [data.nombre, data.apellidoPaterno, data.apellidoMaterno]
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean);

      const instruments = Array.isArray(fnp?.instrumentos || fnp?.Instrumentos)
        ? (fnp.instrumentos || fnp.Instrumentos)
            .map((item) => item?.Nombre || item?.nombre || "")
            .filter(Boolean)
        : [];

      return {
        accessToken,
        refreshToken,
        nodeId,
        nodeName: nodo?.razonSocial || nodo?.RazonSocial || "Hospital Hanga Roa",
        fnpId,
        doctorName: nameParts.join(" ") || data.userName || "Profesional",
        instruments,
        roles: Array.isArray(roles) ? roles : [],
        url: getHref(),
      };
    }

    async function performTokenRefresh(refreshToken) {
      const body = `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`;
      const endpoints = [`${origin}/API/tokenAcceso`, `${origin}/API/token`];

      for (const endpoint of endpoints) {
        try {
          const response = await fetchImpl(endpoint, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            credentials: "same-origin",
            body,
          });
          if (response.status === 404 || response.status === 405) continue;
          if (!response.ok) return null;
          const rawText = await response.text();
          const parsed = rawText ? safeJsonParse(rawText) : null;
          if (!parsed || typeof parsed !== "object" || parsed.error) return null;

          const newAccess =
            parsed.accessToken || parsed.access_token || parsed.AccessToken || "";
          if (!newAccess) return null;

          const newRefresh =
            parsed.refreshToken || parsed.refresh_token || parsed.RefreshToken || refreshToken;
          const newExpiresIn = parsed.expiresIn ?? parsed.expires_in;

          const existing = readRawUserSession();
          if (existing && typeof existing.storeObj.setItem === "function") {
            const mergedRaw = {
              ...existing.data,
              ...parsed,
              accessToken: newAccess,
              refreshToken: newRefresh,
              ...(newExpiresIn !== undefined ? { expiresIn: newExpiresIn } : {}),
              funcionarioPrestador: existing.data.funcionarioPrestador,
              nodo: existing.data.nodo,
            };
            delete mergedRaw.error;
            try {
              existing.storeObj.setItem("userSession", JSON.stringify(mergedRaw));
            } catch {
              // Ignore storage write errors
            }
          }
          return readRayenSession();
        } catch {
          return null;
        }
      }
      return null;
    }

    /**
     * Recovers from Eloísa HTTP 412 (token expired) or stale-token 401 by first
     * re-reading localStorage (in case Eloísa already rotated it) and otherwise
     * running a single-flight refresh_token request identical to Eloísa's own client.
     */
    async function tryRecoverSessionToken(failedSession) {
      const latest = readRayenSession();
      if (latest && failedSession && latest.accessToken !== failedSession.accessToken) {
        return latest;
      }
      const rt = (latest && latest.refreshToken) || (failedSession && failedSession.refreshToken);
      if (!rt) return null;

      if (!refreshInFlight) {
        refreshInFlight = performTokenRefresh(rt).finally(() => {
          refreshInFlight = null;
        });
      }
      return await refreshInFlight;
    }

    function sanitizeSession(session) {
      if (!session) return { loggedIn: false, url: getHref() };
      return {
        loggedIn: true,
        nodeId: session.nodeId,
        nodeName: session.nodeName,
        fnpId: session.fnpId,
        doctorName: session.doctorName,
        instruments: session.instruments,
        url: session.url,
      };
    }

    function buildHeaders(session) {
      return {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
        VersionProducto: VERSION_PRODUCTO,
        Producto: PRODUCTO,
        NodeId: String(session.nodeId),
        "X-Sec-Ch-Nuf": String(session.fnpId),
        Authorization: `Bearer ${session.accessToken}`,
      };
    }

    async function rayenFetch(session, path, options = {}) {
      const controller = new AbortController();
      let timedOut = false;
      let externalAborted = false;
      if (options.abortKey) {
        abortInFlight(options.abortKey);
        activeControllers.set(options.abortKey, controller);
      }

      const onExternalAbort = () => {
        externalAborted = true;
        controller.abort();
      };
      if (options.signal) {
        if (options.signal.aborted) {
          return {
            ok: false,
            code: ERROR_CODES.ABORTED,
            error: "Consulta reemplazada por una solicitud más reciente.",
          };
        }
        options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs || REQUEST_TIMEOUT_MS);

      try {
        const response = await fetchImpl(`${API_BASE}/${path}`, {
          method: options.method || "GET",
          headers: buildHeaders(session),
          credentials: "same-origin",
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });

        if (response.status === 410) {
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            status: response.status,
            error:
              "Tu sesión en Eloísa expiró o requiere reingreso. Inicia sesión nuevamente en Eloísa.",
          };
        }

        if (response.status === 401 || response.status === 412) {
          if (!options._retriedAuth) {
            const recovered = await tryRecoverSessionToken(session);
            if (recovered && recovered.accessToken) {
              clearTimeout(timer);
              return await rayenFetch(recovered, path, { ...options, _retriedAuth: true });
            }
          }
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            status: response.status,
            error:
              "Tu sesión en Eloísa expiró o requiere reingreso. Inicia sesión nuevamente en Eloísa.",
          };
        }

        const rawText = await response.text();
        const parsed = rawText ? safeJsonParse(rawText) : null;

        if (!response.ok) {
          const serverMsg =
            parsed?.Message ||
            parsed?.CustomMessage ||
            parsed?.error_description ||
            response.statusText ||
            `HTTP ${response.status}`;
          return {
            ok: false,
            code: ERROR_CODES.API_ERROR,
            status: response.status,
            error: `Error en Eloísa (${response.status}): ${serverMsg}`,
          };
        }

        if (parsed && !Array.isArray(parsed) && (parsed.Message || parsed.error)) {
          return {
            ok: false,
            code: ERROR_CODES.API_ERROR,
            status: response.status,
            error: parsed.Message || parsed.CustomMessage || String(parsed.error),
          };
        }

        return { ok: true, status: response.status, data: parsed };
      } catch (err) {
        if (err && err.name === "AbortError") {
          if (!timedOut || externalAborted) {
            return {
              ok: false,
              code: ERROR_CODES.ABORTED,
              error: "Consulta reemplazada por una solicitud más reciente.",
            };
          }
          return {
            ok: false,
            code: ERROR_CODES.TIMEOUT,
            error:
              "La consulta tardó demasiado en responder. Intenta con un rango de fechas más acotado.",
          };
        }
        return {
          ok: false,
          code: ERROR_CODES.NETWORK_ERROR,
          error: `No fue posible comunicarse con Eloísa: ${
            err && err.message ? err.message : String(err)
          }`,
        };
      } finally {
        clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener("abort", onExternalAbort);
        }
        if (options.abortKey && activeControllers.get(options.abortKey) === controller) {
          activeControllers.delete(options.abortKey);
        }
      }
    }

    async function fetchHistorialChunk(
      session,
      { nodeId, fnpId, userId, fromDate, toDate, signal, allowLightweightFallback }
    ) {
      const standardBody = buildHistorialPayload({
        nodeId,
        fromDate,
        toDate,
        fnpId,
        userId,
        mode: "standard",
      });

      let res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body: standardBody,
        timeoutMs: 35000,
        signal,
      });

      let usedLightweightFallback = false;
      if (
        allowLightweightFallback &&
        !res.ok &&
        res.code !== ERROR_CODES.SESSION_EXPIRED &&
        res.code !== ERROR_CODES.ABORTED
      ) {
        const lightBody = buildHistorialPayload({
          nodeId,
          fromDate,
          toDate,
          fnpId,
          userId,
          mode: "lightweight",
        });
        const fallbackRes = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
          method: "POST",
          body: lightBody,
          timeoutMs: 25000,
          signal,
        });
        if (fallbackRes.ok) {
          res = fallbackRes;
          usedLightweightFallback = true;
        }
      }

      return { res, usedLightweightFallback };
    }

    async function fetchChunkedHistorial(
      session,
      { nodeId, fnpId, userId, fromDate, toDate, abortKey, allowLightweightFallback = true }
    ) {
      abortInFlight(abortKey);
      const groupController = new AbortController();
      activeControllers.set(abortKey, groupController);

      try {
        const chunks = splitRayenDateRange(fromDate, toDate, 90);
        const mergedById = new Map();
        const extraNoId = [];
        let anyLightweight = false;
        let anyHitCap = false;
        let firstError = null;
        let succeededChunks = 0;

        for (let i = 0; i < chunks.length; i += 2) {
          if (groupController.signal.aborted) {
            return {
              ok: false,
              code: ERROR_CODES.ABORTED,
              error: "Consulta reemplazada por una solicitud más reciente.",
            };
          }

          const batch = chunks.slice(i, i + 2);
          const results = await Promise.all(
            batch.map((ch) =>
              fetchHistorialChunk(session, {
                nodeId,
                fnpId,
                userId,
                fromDate: ch.fromDate,
                toDate: ch.toDate,
                signal: groupController.signal,
                allowLightweightFallback,
              })
            )
          );

          for (const { res, usedLightweightFallback } of results) {
            if (!res.ok) {
              if (
                res.code === ERROR_CODES.SESSION_EXPIRED ||
                res.code === ERROR_CODES.ABORTED
              ) {
                groupController.abort();
                return res;
              }
              if (!firstError) firstError = res;
              continue;
            }
            succeededChunks += 1;
            if (usedLightweightFallback) anyLightweight = true;
            const rows = Array.isArray(res.data) ? res.data : [];
            if (rows.length >= 600) anyHitCap = true;
            for (const item of rows) {
              const id = Number(item?.Id ?? item?.id ?? 0);
              if (id > 0) {
                if (!mergedById.has(id)) mergedById.set(id, item);
              } else {
                extraNoId.push(item);
              }
            }
          }
        }

        if (succeededChunks === 0 && firstError) return firstError;

        return {
          ok: true,
          attentions: [...mergedById.values(), ...extraNoId],
          lightweight: anyLightweight,
          hitCap: anyHitCap,
          chunked: chunks.length > 1,
        };
      } finally {
        if (activeControllers.get(abortKey) === groupController) {
          activeControllers.delete(abortKey);
        }
      }
    }

    async function fetchSinglePatientFullHistory(
      session,
      userId,
      fromDate,
      toDate,
      timeoutMs = 18000
    ) {
      const body = buildHistorialPayload({
        nodeId: 0,
        fromDate,
        toDate,
        fnpId: null,
        userId: Number(userId),
        mode: "standard",
      });
      return await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body,
        timeoutMs,
      });
    }

    async function resolveUserId(session, { idUsuario, attentionId, idCita }) {
      if (Number(idUsuario) > 0) return Number(idUsuario);

      if (Number(attentionId) > 0) {
        const resById = await rayenFetch(
          session,
          `FichaClinica/Atencion/Id=${encodeURIComponent(attentionId)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (resById.ok) {
          const uid = extractUserIdFromRecord(resById.data);
          if (uid > 0) return uid;
        }
      }

      if (Number(idCita) > 0) {
        const resByCita = await rayenFetch(
          session,
          `FichaClinica/Atencion/idCita=${encodeURIComponent(idCita)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (resByCita.ok) {
          const uid = extractUserIdFromRecord(resByCita.data);
          if (uid > 0) return uid;
        }
      }

      return 0;
    }

    function readActivePatientFromDom() {
      if (!doc) return null;
      try {
        const rutInput = /** @type {HTMLInputElement|null} */ (doc.querySelector("#patientRut"));
        if (rutInput && rutInput.value && rutInput.value.trim().length >= 7) {
          const rut = rutInput.value.trim();
          let name = "";
          const rows = doc.querySelectorAll("table tr");
          for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
            const cells = rows[i].querySelectorAll("td, th");
            if (cells.length >= 2) {
              const label = (cells[0].textContent || "").trim().toLowerCase();
              if (label === "nombre legal" || label === "nombre") {
                name = (cells[1].textContent || "").trim();
                break;
              }
            }
          }
          return { rutRaw: rut.replace(/[^0-9kK]/g, "").toUpperCase(), name };
        }

        const alerts = doc.querySelectorAll(
          ".alert, .alert-info, [role='alert'], .card-body > div"
        );
        for (let i = 0; i < Math.min(alerts.length, 15); i += 1) {
          const text = alerts[i].textContent || "";
          if (text.length > 260) continue;
          const runMatch = text.match(/su\s+run\s+es\s+([0-9.\-kK]{7,13})/i);
          if (runMatch && runMatch[1]) {
            const selectedRow = doc.querySelector(
              "tr.selected, tr.table-active, tr[style*='background']"
            );
            let name = "";
            if (selectedRow) {
              const tds = selectedRow.querySelectorAll("td");
              if (tds.length >= 3) name = (tds[2].textContent || "").trim();
            }
            return {
              rutRaw: runMatch[1].replace(/[^0-9kK]/g, "").toUpperCase(),
              name,
            };
          }
        }

        const headers = doc.querySelectorAll(
          "nav button, nav a, .navbar button, .navbar span, [class*='header'] button, [class*='header'] span"
        );
        for (let i = 0; i < Math.min(headers.length, 40); i += 1) {
          const text = (headers[i].textContent || "").trim();
          if (!text || text.length > 140) continue;
          const hcMatch = text.match(/Historia\s+cl[ií]nica\s+de\s+([^\n▾]+)/i);
          if (hcMatch && hcMatch[1]) {
            return { rutRaw: "", name: hcMatch[1].trim() };
          }
        }
      } catch {
        // Non-critical helper
      }
      return null;
    }

    async function fetchReportPdf(session, docReq, _retriedAuth = false) {
      let resolvedUserId = Number(docReq?.idUsuario || 0);
      if (
        docReq?.kind === "examen" &&
        docReq?.subkind === "ordenExamen" &&
        !(resolvedUserId > 0)
      ) {
        resolvedUserId = await resolveUserId(session, {
          idUsuario: docReq.idUsuario,
          attentionId: docReq.attId,
          idCita: docReq.idCita,
        });
      }

      const params = buildReportParams(docReq, {
        nodeId: session.nodeId,
        fnpId: session.fnpId,
        idUsuario: resolvedUserId,
      });
      if (!params) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_DOC,
          error: "Tipo de documento no soportado.",
        };
      }

      const serialized = serializeReportParams(params);
      const url = `${API_BASE}/reporte/ReportePDF/${serialized}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      try {
        const headers = buildHeaders(session);
        headers.Accept = "application/pdf, application/json, */*";

        const response = await fetchImpl(url, {
          method: "GET",
          headers,
          credentials: "same-origin",
          signal: controller.signal,
        });

        if (response.status === 410) {
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            status: response.status,
            error: "Tu sesión en Eloísa expiró. Vuelve a iniciar sesión para obtener el PDF.",
          };
        }

        if (response.status === 401 || response.status === 412) {
          if (!_retriedAuth) {
            const recovered = await tryRecoverSessionToken(session);
            if (recovered && recovered.accessToken) {
              clearTimeout(timer);
              return await fetchReportPdf(recovered, docReq, true);
            }
          }
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            status: response.status,
            error: "Tu sesión en Eloísa expiró. Vuelve a iniciar sesión para obtener el PDF.",
          };
        }

        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          const parsed = safeJsonParse(errText);
          const msg =
            parsed?.Message ||
            parsed?.CustomMessage ||
            response.statusText ||
            `HTTP ${response.status}`;
          return {
            ok: false,
            code: ERROR_CODES.PDF_ERROR,
            status: response.status,
            error: `No se pudo generar el PDF (${response.status}): ${msg}`,
          };
        }

        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        if (contentType.includes("application/json")) {
          const errJson = await response.json().catch(() => null);
          return {
            ok: false,
            code: ERROR_CODES.PDF_ERROR,
            error:
              errJson?.Message ||
              errJson?.CustomMessage ||
              "Eloísa no devolvió un archivo PDF válido para este documento.",
          };
        }

        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (bytes.length === 0) {
          return {
            ok: false,
            code: ERROR_CODES.EMPTY_PDF,
            error: "Eloísa devolvió un PDF vacío para este documento.",
          };
        }

        return {
          ok: true,
          base64: uint8ToBase64(bytes),
          mimeType: contentType.includes("pdf")
            ? "application/pdf"
            : contentType || "application/pdf",
          fileName: docReq.fileName || "documento_eloisa.pdf",
          size: bytes.length,
        };
      } catch (err) {
        if (err && err.name === "AbortError") {
          return {
            ok: false,
            code: ERROR_CODES.TIMEOUT,
            error: "La descarga del PDF tardó demasiado.",
          };
        }
        return {
          ok: false,
          code: ERROR_CODES.NETWORK_ERROR,
          error: `Error al descargar PDF: ${err && err.message ? err.message : String(err)}`,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    // Focused per-action handlers using canonical ACTIONS & ERROR_CODES
    const AUTH_ACTION_HANDLERS = {
      [ACTIONS.GET_ACTIVE_PATIENT]: async (session) => ({
        ok: true,
        activePatient: readActivePatientFromDom(),
        session: sanitizeSession(session),
      }),

      [ACTIONS.FETCH_MY_ATTENTIONS]: async (session, message) => {
        const chunkRes = await fetchChunkedHistorial(session, {
          nodeId: session.nodeId,
          fnpId: session.fnpId,
          userId: null,
          fromDate: message.fromDate,
          toDate: message.toDate,
          abortKey: "myAttentions",
          allowLightweightFallback: true,
        });
        if (!chunkRes.ok) return { ...chunkRes, session: sanitizeSession(session) };
        return {
          ok: true,
          attentions: chunkRes.attentions,
          lightweight: chunkRes.lightweight,
          hitCap: chunkRes.hitCap,
          chunked: chunkRes.chunked,
          session: sanitizeSession(session),
          activePatient: readActivePatientFromDom(),
        };
      },

      [ACTIONS.FETCH_ATTENTION_DETAIL]: async (session, message) => {
        const { attentionId, idCita, idUsuario, fechaRaw, skipFullHydrate } = message;
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
        });

        const detailPromise = rayenFetch(session, "FichaClinica/HistorialAtencionDetalle", {
          method: "POST",
          body: { Id: Number(attentionId), IdUsuario: resolvedUserId },
          timeoutMs: 20000,
        });

        const fullPromise =
          resolvedUserId > 0 && !skipFullHydrate
            ? (() => {
                const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
                return fetchSinglePatientFullHistory(
                  session,
                  resolvedUserId,
                  win.fromDate,
                  win.toDate,
                  18000
                );
              })()
            : Promise.resolve(null);

        const [detailRes, fullRes] = await Promise.all([detailPromise, fullPromise]);

        if (detailRes && detailRes.code === ERROR_CODES.SESSION_EXPIRED) {
          return { ...detailRes, idUsuario: resolvedUserId };
        }
        if (fullRes && fullRes.code === ERROR_CODES.SESSION_EXPIRED) {
          return { ...fullRes, idUsuario: resolvedUserId };
        }

        let fullAttention = null;
        if (fullRes && fullRes.ok && Array.isArray(fullRes.data)) {
          const targetId = Number(attentionId);
          const targetCita = Number(idCita);
          fullAttention =
            fullRes.data.find((x) => Number(x?.Id) === targetId) ||
            (targetCita > 0
              ? fullRes.data.find((x) => Number(x?.IdCita) === targetCita)
              : null) ||
            null;
        }

        if (!detailRes.ok && !fullAttention) {
          return { ...detailRes, idUsuario: resolvedUserId };
        }

        return {
          ok: true,
          detail: detailRes.ok ? detailRes.data || null : null,
          fullAttention,
          idUsuario: resolvedUserId,
        };
      },

      [ACTIONS.BATCH_RESOLVE_USER_IDS]: async (session, message) => {
        const items = Array.isArray(message.items) ? message.items : [];
        const uniqueCitas = Array.from(
          new Set(items.map((it) => Number(it?.idCita || 0)).filter((n) => n > 0))
        );

        const byAttentionId = {};
        const byCitaId = {};
        const estadoByAttentionId = {};
        const estadoByCitaId = {};

        for (let i = 0; i < uniqueCitas.length; i += 40) {
          const chunk = uniqueCitas.slice(i, i + 40);
          const res = await rayenFetch(
            session,
            `FichaClinica/Atencion/?paramsFiltro=IdsCita=${encodeURIComponent(
              chunk.join(",")
            )}`,
            { method: "GET", timeoutMs: 15000 }
          );
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            continue;
          }
          const rows = Array.isArray(res.data) ? res.data : [];
          for (const row of rows) {
            const attId = Number(row?.Id ?? row?.id ?? 0);
            const citaId = Number(row?.IdCita ?? row?.idCita ?? 0);
            const uid = extractUserIdFromRecord(row);
            if (uid > 0) {
              if (attId > 0) byAttentionId[attId] = uid;
              if (citaId > 0) byCitaId[citaId] = uid;
            }
            const estado = Number(
              row?.Estado ?? row?.EstadoAtencion ?? row?.IdEstadoAtencion ?? 0
            );
            if (estado > 0) {
              if (attId > 0) estadoByAttentionId[attId] = estado;
              if (citaId > 0) estadoByCitaId[citaId] = estado;
            }
          }
        }

        return { ok: true, byAttentionId, byCitaId, estadoByAttentionId, estadoByCitaId };
      },

      [ACTIONS.HYDRATE_PATIENT_ATTENTIONS]: async (session, message) => {
        const { idUsuario, attentionId, idCita, fromDate, toDate, fechaRaw } = message;
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
        });
        if (!(resolvedUserId > 0)) return { ok: true, idUsuario: 0, attentions: [] };

        let rangeFrom = fromDate;
        let rangeTo = toDate;
        if (!rangeFrom || !rangeTo) {
          const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
          rangeFrom = win.fromDate;
          rangeTo = win.toDate;
        }

        const res = await fetchSinglePatientFullHistory(
          session,
          resolvedUserId,
          rangeFrom,
          rangeTo,
          15000
        );
        if (!res.ok) return res;

        return {
          ok: true,
          idUsuario: resolvedUserId,
          attentions: Array.isArray(res.data) ? res.data : [],
        };
      },

      [ACTIONS.FETCH_PATIENT_HISTORY]: async (session, message) => {
        const { idUsuario, attentionId, idCita, fromDate, toDate } = message;
        const historyAbortKey = message.abortKey || "patientHistory";
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
        });

        if (!resolvedUserId) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error:
              "No fue posible identificar el ID interno del paciente para cargar su historial completo.",
          };
        }

        const body = buildHistorialPayload({
          nodeId: 0,
          fromDate,
          toDate,
          fnpId: null,
          userId: resolvedUserId,
          mode: "standard",
        });

        const res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
          method: "POST",
          body,
          timeoutMs: 30000,
          abortKey: historyAbortKey,
        });

        if (!res.ok) {
          if (res.status === 400 && /100|rango|supera/i.test(String(res.error || ""))) {
            const chunkRes = await fetchChunkedHistorial(session, {
              nodeId: 0,
              fnpId: null,
              userId: resolvedUserId,
              fromDate,
              toDate,
              abortKey: historyAbortKey,
              allowLightweightFallback: false,
            });
            if (!chunkRes.ok) return chunkRes;
            return {
              ok: true,
              idUsuario: resolvedUserId,
              attentions: chunkRes.attentions,
              hitCap: chunkRes.hitCap,
            };
          }
          return res;
        }

        const list = Array.isArray(res.data) ? res.data : [];
        return {
          ok: true,
          idUsuario: resolvedUserId,
          attentions: list,
          hitCap: list.length >= 600,
        };
      },

      [ACTIONS.FETCH_DOCUMENT_PDF]: async (session, message) =>
        fetchReportPdf(session, message.doc),
    };

    async function handleAction(message) {
      if (!message || !message.action) {
        return { ok: false, error: "Acción inválida." };
      }
      if (message.action === ACTIONS.PING) return { ok: true };

      const session = readRayenSession();
      if (message.action === ACTIONS.GET_SESSION) {
        return {
          ok: true,
          session: sanitizeSession(session),
          activePatient: session ? readActivePatientFromDom() : null,
        };
      }

      if (!session) {
        return {
          ok: false,
          code: ERROR_CODES.NOT_LOGGED_IN,
          error: "Inicia sesión en Eloísa para ver tus atenciones previas.",
          session: sanitizeSession(null),
        };
      }

      const handler = AUTH_ACTION_HANDLERS[message.action];
      if (!handler) {
        return { ok: false, error: `Acción desconocida: ${message.action}` };
      }
      return await handler(session, message);
    }

    return {
      readRayenSession,
      sanitizeSession,
      handleAction,
      RUNTIME_EVENTS,
      ERROR_CODES,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createContentBridge };
    return;
  }

  // Browser content script runtime registration
  if (root.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__) return;
  root.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__ = true;

  const bridge = createContentBridge({
    contracts: root.EloisaContracts,
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.action) return false;
    bridge
      .handleAction(message)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          code: bridge.ERROR_CODES.CONTENT_ERROR,
          error: String(err && err.message ? err.message : err),
        })
      );
    return true;
  });

  let lastSessionFingerprint = "";
  function checkSessionChange() {
    const session = bridge.readRayenSession();
    const fp = session
      ? `${session.nodeId}:${session.fnpId}:${Boolean(session.accessToken)}`
      : "LOGGED_OUT";
    if (fp !== lastSessionFingerprint) {
      lastSessionFingerprint = fp;
      chrome.runtime
        .sendMessage({
          type: bridge.RUNTIME_EVENTS.SESSION_CHANGED,
          session: bridge.sanitizeSession(session),
        })
        .catch(() => {});
    }
  }

  checkSessionChange();
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key === "userSession") checkSessionChange();
  });
  window.addEventListener("focus", checkSessionChange);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkSessionChange();
  });
  // HTML5 `storage` event does NOT fire in the same tab that wrote localStorage.userSession.
  // Lightweight same-tab check (only when tab is visible) detects SPA login/logout immediately.
  setInterval(() => {
    if (document.visibilityState === "visible") checkSessionChange();
  }, 2500);
})(typeof globalThis !== "undefined" ? globalThis : window);
