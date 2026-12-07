/**
 * Same-origin Rayen / Eloísa API bridge.
 * Designed as an injectable factory (`createContentBridge`) so Node tests can
 * verify chunking, auth errors, batch resolution, and PDF contracts without Chrome.
 *
 * Mapa de secciones (para orientarse en 10 segundos):
 *   1. Sesión, autenticación y transporte HTTP único (`sendRayen`, sobre el que leen `rayenFetch` y `fetchReportPdf`)
 *   2. Historial clínico por tramos y agenda (`Pacientes citados`)
 *   3. Resolución de usuario APS y reportes PDF (`fetchReportPdf`)
 *   4. Despachador de acciones (`handleAction` delegando a `inpage/rayen-action-handlers.js`)
 *   5. Registro runtime MV3 y auto-desmontaje zombi
 */
((root) => {
  const PRODUCTO = "5";
  const VERSION_PRODUCTO = "2";
  const REQUEST_TIMEOUT_MS = 30000;
  const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 450;
  const TRANSIENT_RETRY_STATUSES = new Set([429, 502, 503, 504]);

  /**
   * Abort-aware brief delay used strictly before retrying idempotent read requests
   * on transient gateway/network blips. Resolves `false` if aborted while waiting.
   * @param {number} ms @param {AbortSignal | null | undefined} [signal]
   */
  function waitRetryDelay(ms, signal) {
    if (signal && signal.aborted) return Promise.resolve(false);
    const delay = Math.max(0, Number(ms) || 0);
    if (delay === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(tid);
        resolve(false);
      };
      const tid = setTimeout(() => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve(true);
      }, delay);
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** @param {any} value */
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

  /** @param {Uint8Array} bytes */
  function uint8ToBase64(bytes) {
    if (typeof btoa !== "function" && typeof Buffer === "function") {
      return Buffer.from(bytes).toString("base64");
    }
    const CHUNK = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, /** @type {any} */ (bytes.subarray(i, i + CHUNK)));
    }
    return btoa(binary);
  }

  /**
   * @param {{
   *   contracts: any,
   *   domHelper?: any,
   *   domReaderModule?: any,
   *   actionHandlersModule?: any,
   *   fetchImpl?: any,
   *   storage?: any,
   *   sessionStore?: any,
   *   doc?: any,
   *   origin?: string,
   *   getHref?: () => string,
   *   retryDelayMs?: number,
   * }} deps
   */
  function createContentBridge({
    contracts,
    domHelper = root.EloisaInPageDom ||
      (typeof require === "function" ? require("./inpage/dom.js") : null),
    domReaderModule = root.EloisaRayenDomReader ||
      (typeof require === "function" ? require("./inpage/rayen-dom-reader.js") : null),
    actionHandlersModule = root.EloisaRayenActionHandlers ||
      (typeof require === "function" ? require("./inpage/rayen-action-handlers.js") : null),
    fetchImpl = globalThis.fetch?.bind(globalThis),
    storage = typeof window !== "undefined" ? window.localStorage : null,
    sessionStore = typeof window !== "undefined" ? window.sessionStorage : null,
    doc = typeof document !== "undefined" ? document : null,
    origin = typeof window !== "undefined" ? window.location.origin : "",
    getHref = () => (typeof window !== "undefined" ? window.location.href : ""),
    retryDelayMs = DEFAULT_TRANSIENT_RETRY_DELAY_MS,
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      RUNTIME_EVENTS,
      buildHistorialPayload,
      extractUserIdFromRecord,
      splitRayenDateRange,
      serializeReportParams,
      buildReportParams,
    } = contracts;

    const API_BASE = `${origin}/API/api/rayen`;
    const activeControllers = new Map();
    const domReader = domReaderModule.createRayenDomReader({ doc, domHelper });
    const { readScheduledAppointmentsFromDom, readActivePatientFromDom, clearDomCache } = domReader;
    /** @type {Promise<any>|null} */
    let refreshInFlight = null;

    // =========================================================================
    // 1. Sesión, autenticación y transporte HTTP (rayenFetch)
    // =========================================================================

    /** @param {string} key */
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
            .map((/** @type {any} */ item) => item?.Nombre || item?.nombre || "")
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

    /** @param {string} refreshToken */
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
     * @param {any} failedSession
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

    /** @param {any} session */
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

    /** @param {any} session */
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

    /** User-facing texts for transport failures, per kind of request. */
    const API_TEXT = {
      expired:
        "Tu sesión en Eloísa expiró o requiere reingreso. Inicia sesión nuevamente en Eloísa.",
      timeout:
        "La consulta tardó demasiado en responder. Intenta con un rango de fechas más acotado.",
      network: "No fue posible comunicarse con Eloísa",
    };
    const PDF_TEXT = {
      expired: "Tu sesión en Eloísa expiró. Vuelve a iniciar sesión para obtener el PDF.",
      timeout: "La descarga del PDF tardó demasiado.",
      network: "Error al descargar PDF",
    };

    function abortedResult() {
      return {
        ok: false,
        code: ERROR_CODES.ABORTED,
        error: "Consulta reemplazada por una solicitud más reciente.",
      };
    }

    /**
     * The one Rayen transport: timeout, external abort and superseded requests
     * (`abortKey`), 410 as a revoked session, one token recovery on 401/412 and
     * one retry on transient failures for safe requests (GET or `retrySafe`).
     * `read(response)` turns any other HTTP answer into the caller's result; it
     * runs under the same timeout, so a stalled body also times out.
     * @param {any} session @param {string} url @param {Record<string, any>} options @param {(response: any) => Promise<any>} read
     * @returns {Promise<any>}
     */
    async function sendRayen(session, url, options, read) {
      const method = String(options.method || "GET").toUpperCase();
      const text = options.text || API_TEXT;
      const canRetryTransient =
        !options._retriedTransient && (method === "GET" || options.retrySafe === true);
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
        if (options.signal.aborted) return abortedResult();
        options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs || REQUEST_TIMEOUT_MS);

      const expired = (/** @type {number} */ status) => ({
        ok: false,
        code: ERROR_CODES.SESSION_EXPIRED,
        status,
        error: text.expired,
      });

      /** Waits briefly, then repeats the request once unless the caller aborted meanwhile. @returns {Promise<any>} */
      const retryOnce = async () => {
        clearTimeout(timer);
        if (options.abortKey && activeControllers.get(options.abortKey) === controller) {
          activeControllers.delete(options.abortKey);
        }
        if (!(await waitRetryDelay(retryDelayMs, options.signal))) return abortedResult();
        return await sendRayen(session, url, { ...options, _retriedTransient: true }, read);
      };

      try {
        const response = await fetchImpl(url, {
          method,
          headers: { ...buildHeaders(session), ...options.headers },
          credentials: "same-origin",
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: controller.signal,
        });

        if (response.status === 410) return expired(response.status);

        if (response.status === 401 || response.status === 412) {
          if (!options._retriedAuth) {
            const recovered = await tryRecoverSessionToken(session);
            if (recovered && recovered.accessToken) {
              clearTimeout(timer);
              return await sendRayen(recovered, url, { ...options, _retriedAuth: true }, read);
            }
          }
          return expired(response.status);
        }

        if (!response.ok && canRetryTransient && TRANSIENT_RETRY_STATUSES.has(response.status)) {
          return await retryOnce();
        }

        return await read(response);
      } catch (err) {
        if (err && err.name === "AbortError") {
          if (!timedOut || externalAborted) return abortedResult();
          return { ok: false, code: ERROR_CODES.TIMEOUT, error: text.timeout };
        }
        if (canRetryTransient && !externalAborted) return await retryOnce();
        return {
          ok: false,
          code: ERROR_CODES.NETWORK_ERROR,
          error: `${text.network}: ${err && err.message ? err.message : String(err)}`,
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

    /** JSON request to the Rayen API: `{ ok, status, data }` or a classified error. @param {any} session @param {string} path @param {Record<string, any>} [options] */
    async function rayenFetch(session, path, options = {}) {
      return sendRayen(session, `${API_BASE}/${path}`, options, async (/** @type {any} */ response) => {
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
      });
    }

    // =========================================================================
    // 2. Historial clínico por tramos y agenda (Pacientes citados)
    // =========================================================================

    /**
     * @param {any} session
     * @param {{ nodeId: number, fnpId: number | null, userId: number | null, fromDate: string, toDate: string, signal?: AbortSignal, allowLightweightFallback?: boolean }} params
     */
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
        retrySafe: true,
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

    /**
     * @param {any} session
     * @param {{ nodeId: number, fnpId: number | null, userId: number | null, fromDate: string, toDate: string, abortKey: string, allowLightweightFallback?: boolean }} params
     */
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
        let failedChunks = 0;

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
            batch.map((/** @type {any} */ ch) =>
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
              failedChunks += 1;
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

        // Some date windows failed while others answered: the merged list has a
        // gap, so callers must be able to tell it apart from a complete history.
        return {
          ok: true,
          attentions: [...mergedById.values(), ...extraNoId],
          lightweight: anyLightweight,
          hitCap: anyHitCap,
          chunked: chunks.length > 1,
          partial: failedChunks > 0,
          failedChunks,
        };
      } finally {
        if (activeControllers.get(abortKey) === groupController) {
          activeControllers.delete(abortKey);
        }
      }
    }

    /** @param {any} session @param {number} userId @param {string} fromDate @param {string} toDate @param {number} [timeoutMs] */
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
        retrySafe: true,
      });
    }

    /**
     * Fail-soft GET helper backed by `rayenFetch` so auxiliary clinical reads
     * (`Pacientes citados`, `UsuarioAps`, `FarmacoEnUso`, recetas previas) inherit
     * token refresh and single transient retry while never breaking primary loads.
     * @param {any} session @param {string} path @param {number} [timeoutMs]
     */
    async function fetchSilentRayenGet(session, path, timeoutMs = 12000) {
      const res = await rayenFetch(session, path, { method: "GET", timeoutMs });
      if (!res || !res.ok || res.data == null) return null;
      return res.data;
    }


    // =========================================================================
    // 3. Resolución de usuario APS y reportes PDF (ReportePDF)
    // =========================================================================

    /** @param {any} raw @param {string} [fallbackRutRaw] */
    function parseUsuarioApsRecord(raw, fallbackRutRaw = "") {
      const item = Array.isArray(raw) ? raw[0] : raw;
      if (!item || typeof item !== "object") return null;
      const idUsuario = Number(
        item.Id ?? item.id ?? item.IdUsuarioAps ?? item.idUsuarioAps ?? item.IdUsuario ?? 0
      );
      if (!(idUsuario > 0)) return null;

      const rawRut = String(
        item.Rut ?? item.rut ?? item.NumeroIdentificacion ?? fallbackRutRaw ?? ""
      )
        .replace(/[^0-9kK]/g, "")
        .toUpperCase();

      const nombreFormateado = String(
        item.NombreFormateado ?? item.nombreFormateado ?? item.NombreCompleto ?? ""
      ).trim();
      const joinedName = [
        item.Nombres ?? item.nombres ?? item.Nombre ?? "",
        item.ApellidoPaterno ?? item.apellidoPaterno ?? "",
        item.ApellidoMaterno ?? item.apellidoMaterno ?? "",
      ]
        .map((s) => String(s || "").trim())
        .filter(Boolean)
        .join(" ");

      const sexObj = item.Sexo || item.sexo;
      const sexLabel =
        typeof sexObj === "string"
          ? sexObj.trim()
          : String(sexObj?.Nombre ?? sexObj?.nombre ?? sexObj?.Descripcion ?? "").trim();

      return {
        idUsuario,
        rutRaw: rawRut || fallbackRutRaw,
        patientName: nombreFormateado || joinedName,
        birthDateRaw: String(item.FechaDeNacimiento ?? item.fechaDeNacimiento ?? "").trim(),
        edadExacta:
          typeof item.EdadExacta === "number" && item.EdadExacta > 0 ? item.EdadExacta : 0,
        sexLabel,
        ficha: String(item.NumeroDeFicha ?? item.numeroDeFicha ?? "").trim(),
      };
    }

    /** @param {any} session @param {{ idUsuario?: number, attentionId?: number, idCita?: number, rutRaw?: string }} [ids] */
    async function resolveUserId(session, { idUsuario = 0, attentionId = 0, idCita = 0, rutRaw = "" } = {}) {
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

      const cleanRut = String(rutRaw || "").replace(/[^0-9kK]/g, "").toUpperCase();
      if (cleanRut.length >= 7) {
        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        for (const nodeParam of nodeCandidates) {
          const userByRut = await fetchSilentRayenGet(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(cleanRut)}/${nodeParam}`,
            10000
          );
          const parsed = parseUsuarioApsRecord(userByRut, cleanRut);
          if (parsed && parsed.idUsuario > 0) return parsed.idUsuario;
          const uid = extractUserIdFromRecord(userByRut);
          if (uid > 0) return uid;
        }
      }

      return 0;
    }

    /** @param {any} session @param {any} docReq */
    async function fetchReportPdf(session, docReq) {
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

      const url = `${API_BASE}/reporte/ReportePDF/${serializeReportParams(params)}`;
      const options = {
        headers: { Accept: "application/pdf, application/json, */*" },
        text: PDF_TEXT,
      };
      return sendRayen(session, url, options, async (/** @type {any} */ response) => {
        if (!response.ok) {
          const parsed = safeJsonParse(await response.text().catch(() => ""));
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

        const bytes = new Uint8Array(await response.arrayBuffer());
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
      });
    }

    // =========================================================================
    // 4. Despachador de acciones (inpage/rayen-action-handlers.js + handleAction)
    // =========================================================================
    const AUTH_ACTION_HANDLERS = actionHandlersModule.createRayenActionHandlers({
      contracts,
      rayenFetch,
      fetchSilentRayenGet,
      fetchChunkedHistorial,
      fetchSinglePatientFullHistory,
      fetchReportPdf,
      resolveUserId,
      parseUsuarioApsRecord,
      sanitizeSession,
      domReader,
    });

    /** @param {any} message */
    async function handleAction(message) {
      if (!message || !message.action) {
        return { ok: false, error: "Acción inválida." };
      }
      if (message.action === ACTIONS.PING) return { ok: true };

      const session = readRayenSession();
      if (message.action === ACTIONS.GET_SESSION) {
        if (session) readScheduledAppointmentsFromDom(session);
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
      readActivePatientFromDom,
      sanitizeSession,
      handleAction,
      clearDomCache,
      RUNTIME_EVENTS,
      ERROR_CODES,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createContentBridge };
    return;
  }

  // ===========================================================================
  // 7. Registro runtime MV3 y auto-desmontaje zombi
  // ===========================================================================
  if (root.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__) return;
  root.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__ = true;

  const bridge = createContentBridge({
    contracts: root.EloisaContracts,
    domHelper: root.EloisaInPageDom,
    domReaderModule: root.EloisaRayenDomReader,
    actionHandlersModule: root.EloisaRayenActionHandlers,
  });
  root.__ELOISA_CONTENT_BRIDGE__ = bridge;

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
  let lastActivePatientFp = "";
  /** @type {ReturnType<typeof setInterval> | null} */
  let sessionPollTimer = null;
  /** @type {(() => void) | null} */
  let disposeActivePatientSync = null;

  function teardownZombieRuntime() {
    if (sessionPollTimer != null) {
      clearInterval(sessionPollTimer);
      sessionPollTimer = null;
    }
    if (typeof disposeActivePatientSync === "function") {
      disposeActivePatientSync();
      disposeActivePatientSync = null;
    }
    root.EloisaInPageDom?.teardownInvalidatedContext?.(document);
    window.removeEventListener("storage", onStorageChange);
    window.removeEventListener("focus", checkSessionChange);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }

  function checkActivePatientChange() {
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) {
      teardownZombieRuntime();
      return;
    }
    const session = bridge.readRayenSession();
    if (!session) {
      lastActivePatientFp = "";
      return;
    }
    const ap = bridge.readActivePatientFromDom();
    const fp = ap && (ap.rutRaw || ap.name) ? `${ap.rutRaw || ""}|${ap.name || ""}` : "";
    if (!fp || fp === lastActivePatientFp) return;
    lastActivePatientFp = fp;
    try {
      // Broadcast zero-PHI signal only; Side Panel pulls patient details via GET_ACTIVE_PATIENT if Follow is active.
      chrome.runtime
        .sendMessage({
          type: bridge.RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED,
        })
        .catch(() => {});
    } catch {
      teardownZombieRuntime();
    }
  }

  function checkSessionChange() {
    // Self-cleanup if this isolated world's extension was reloaded/uninstalled
    if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.id) {
      teardownZombieRuntime();
      return;
    }
    const session = bridge.readRayenSession();
    const fp = session
      ? `${session.nodeId}:${session.fnpId}:${Boolean(session.accessToken)}`
      : "LOGGED_OUT";
    if (fp !== lastSessionFingerprint) {
      lastSessionFingerprint = fp;
      if (!session) {
        lastActivePatientFp = "";
        bridge.clearDomCache();
      }
      try {
        chrome.runtime
          .sendMessage({
            type: bridge.RUNTIME_EVENTS.SESSION_CHANGED,
            session: bridge.sanitizeSession(session),
          })
          .catch(() => {});
      } catch {
        teardownZombieRuntime();
      }
    }
  }

  /** @param {StorageEvent} event */
  function onStorageChange(event) {
    if (!event.key || event.key === "userSession") checkSessionChange();
  }

  function onVisibilityChange() {
    if (document.visibilityState === "visible") {
      checkSessionChange();
      checkActivePatientChange();
    }
  }

  checkSessionChange();
  checkActivePatientChange();
  if (root.EloisaInPageDom && typeof root.EloisaInPageDom.registerDomSync === "function") {
    disposeActivePatientSync = root.EloisaInPageDom.registerDomSync(
      document,
      window,
      checkActivePatientChange,
      { debounceMs: 260 }
    );
  }
  window.addEventListener("storage", onStorageChange);
  window.addEventListener("focus", checkSessionChange);
  document.addEventListener("visibilitychange", onVisibilityChange);
  // HTML5 `storage` event does NOT fire in the same tab that wrote localStorage.userSession.
  // Lightweight same-tab check (only when tab is visible) detects SPA login/logout immediately.
  sessionPollTimer = setInterval(() => {
    if (document.visibilityState === "visible") checkSessionChange();
  }, 2500);
})(typeof globalThis !== "undefined" ? globalThis : window);
