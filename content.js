/**
 * Same-origin Rayen / Eloísa API bridge.
 * Designed as an injectable factory (`createContentBridge`) so Node tests can
 * verify chunking, auth errors, batch resolution, and PDF contracts without Chrome.
 *
 * Mapa de secciones (para orientarse en 10 segundos):
 *   1. Sesión, autenticación y transporte HTTP (`rayenFetch`)
 *   2. Historial clínico por tramos y agenda (`Pacientes citados`)
 *   3. Lectura DOM de Eloísa y resolución de paciente activo
 *   4. Documentos y reportes PDF (`fetchReportPdf`)
 *   5. Recetas previas y contexto clínico auxiliar
 *   6. Despachador de acciones (`AUTH_ACTION_HANDLERS`, `handleAction`)
 *   7. Registro runtime MV3 y auto-desmontaje zombi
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
    domHelper = root.EloisaInPageDom ||
      (typeof require === "function" ? require("./inpage/dom.js") : null),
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
      buildDayWindowAroundRayenDate,
      buildScheduledAppointmentsWindow,
      serializeReportParams,
      buildReportParams,
      extractEditableOpenAttention,
      buildSaveAnamnesisPayload,
      formatRayenDateParam,
      normalizePreviousRecipesCatalog,
      normalizePreviousDiagnosesCatalog,
      formatActiveMedsBriefList,
      buildGestorDocumentoUrl,
    } = contracts;

    const API_BASE = `${origin}/API/api/rayen`;
    const activeControllers = new Map();
    /** Single-flight write lock per encounter key (prevents duplicate PUTs on rapid clicks). */
    const writeInFlight = new Set();
    /** In-memory cache of DOM-read "Pacientes citados" snapshots keyed by YYYYMMDD (never persisted). */
    const domAppointmentsByDay = new Map();
    /** In-memory patient RUT/age enrichment learned when clinician selects a row in "Pacientes citados". */
    const domPatientMetaByName = new Map();
    /** @type {Promise<any>|null} */
    let refreshInFlight = null;

    // =========================================================================
    // 1. Sesión, autenticación y transporte HTTP (rayenFetch)
    // =========================================================================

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
      const method = String(options.method || "GET").toUpperCase();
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
          method,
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

        if (!response.ok && canRetryTransient && TRANSIENT_RETRY_STATUSES.has(response.status)) {
          clearTimeout(timer);
          if (options.abortKey && activeControllers.get(options.abortKey) === controller) {
            activeControllers.delete(options.abortKey);
          }
          const shouldContinue = await waitRetryDelay(retryDelayMs, options.signal);
          if (!shouldContinue) {
            return {
              ok: false,
              code: ERROR_CODES.ABORTED,
              error: "Consulta reemplazada por una solicitud más reciente.",
            };
          }
          return await rayenFetch(session, path, { ...options, _retriedTransient: true });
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
        if (canRetryTransient && !externalAborted) {
          clearTimeout(timer);
          if (options.abortKey && activeControllers.get(options.abortKey) === controller) {
            activeControllers.delete(options.abortKey);
          }
          const shouldContinue = await waitRetryDelay(retryDelayMs, options.signal);
          if (!shouldContinue) {
            return {
              ok: false,
              code: ERROR_CODES.ABORTED,
              error: "Consulta reemplazada por una solicitud más reciente.",
            };
          }
          return await rayenFetch(session, path, { ...options, _retriedTransient: true });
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

    // =========================================================================
    // 2. Historial clínico por tramos y agenda (Pacientes citados)
    // =========================================================================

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
        retrySafe: true,
      });
    }

    async function fetchSilentRayenGet(session, path, timeoutMs = 12000, _retried = false) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(`${API_BASE}/${path}`, {
          method: "GET",
          headers: buildHeaders(session),
          credentials: "same-origin",
          signal: controller.signal,
        });
        if ((response.status === 401 || response.status === 412) && !_retried) {
          const latest = readRayenSession();
          if (latest && latest.accessToken && latest.accessToken !== session.accessToken) {
            clearTimeout(timer);
            return await fetchSilentRayenGet(latest, path, timeoutMs, true);
          }
        }
        if (!response.ok) return null;
        const rawText = await response.text();
        const parsed = rawText ? safeJsonParse(rawText) : null;
        if (!parsed || (!Array.isArray(parsed) && (parsed.Message || parsed.error))) {
          return null;
        }
        return parsed;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    /**
     * Fetches scheduled appointments (`Pacientes citados`) via Eloísa's official
     * `Citas/ListaPacientesCitados` endpoint (fail-soft: never breaks `HistorialAtencion`).
     */
    async function fetchScheduledAppointments(session, { fromDate, toDate }) {
      const win = buildScheduledAppointmentsWindow(fromDate, toDate, 31);
      if (!win || !(session.nodeId > 0) || !(session.fnpId > 0)) return [];

      const params = serializeReportParams({
        FechaHoraInicio: win.fromDate,
        FechaHoraTermino: win.toDateExclusive,
        IdsDeRecursos: session.fnpId,
        EsAnulado: 2,
        EsGrupal: 2,
        TraerLlamadosPaciente: true,
        TraerTeleconsulta: true,
      });

      const data = await fetchSilentRayenGet(
        session,
        `Citas/ListaPacientesCitados/${session.nodeId}/${params}`,
        14000
      );
      if (!Array.isArray(data) || !data.length) return [];

      // Best-effort batch enrichment if ListaPacientesCitados omitted Rut/FechaDeNacimiento on UsuarioAps
      const missingUserIds = Array.from(
        new Set(
          data
            .map((item) => {
              const user = item?.UsuarioAps || item?.usuarioAps;
              const uid = Number(user?.Id ?? user?.id ?? item?.IdUsuarioAps ?? item?.idUsuarioAps ?? 0);
              const hasRut = Boolean(
                item?.RutUsuarioAps ||
                  item?.rutUsuarioAps ||
                  item?.RutPaciente ||
                  user?.Rut ||
                  user?.rut ||
                  user?.NumeroIdentificacion
              );
              return uid > 0 && !hasRut ? uid : 0;
            })
            .filter((n) => n > 0)
        )
      );

      if (missingUserIds.length > 0) {
        const usersById = new Map();
        for (let i = 0; i < missingUserIds.length; i += 30) {
          const chunk = missingUserIds.slice(i, i + 30);
          const users = await fetchSilentRayenGet(
            session,
            `inscripcion/usuarioAps/ids=${encodeURIComponent(chunk.join(","))};TraerTutor=true`,
            10000
          );
          if (Array.isArray(users)) {
            for (const u of users) {
              const uid = Number(u?.Id ?? u?.id ?? 0);
              if (uid > 0) usersById.set(uid, u);
            }
          }
        }
        if (usersById.size > 0) {
          return data.map((item) => {
            const user = item?.UsuarioAps || item?.usuarioAps;
            const uid = Number(user?.Id ?? user?.id ?? item?.IdUsuarioAps ?? item?.idUsuarioAps ?? 0);
            const enrichedUser = uid > 0 ? usersById.get(uid) : null;
            if (!enrichedUser) return item;
            return {
              ...item,
              UsuarioAps: { ...(user || {}), ...enrichedUser },
            };
          });
        }
      }

      return data;
    }

    // =========================================================================
    // 3. Lectura DOM de Eloísa y resolución de paciente activo
    // =========================================================================

    function normalizeColHeader(text) {
      return String(text || "")
        .trim()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    }

    function extractDateKeyFromPacientesCitadosDom() {
      const now = new Date();
      const pad2 = (n) => String(n).padStart(2, "0");
      const fallback = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
      if (!doc) return fallback;
      try {
        const inputs = doc.querySelectorAll("input");
        for (let i = 0; i < Math.min(inputs.length, 30); i += 1) {
          const val = String(/** @type {HTMLInputElement} */ (inputs[i]).value || "").trim();
          const dmy = val.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
          if (dmy) return `${dmy[3]}${dmy[2]}${dmy[1]}`;
          const ymd = val.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
          if (ymd) return `${ymd[1]}${ymd[2]}${ymd[3]}`;
        }
      } catch {
        // Fallback to today
      }
      return fallback;
    }

    function extractSelectedBannerInfoFromDom() {
      if (!doc || !domHelper?.findSelectedPatientBanner) return null;
      try {
        const banner = domHelper.findSelectedPatientBanner(doc);
        if (!banner) return null;
        return { rutRaw: banner.rutRaw, ageText: banner.ageText };
      } catch {
        return null;
      }
    }

    /**
     * Reads visible rows from Eloísa's "Pacientes citados" table (same non-invasive pattern
     * as `readActivePatientFromDom`), capturing every appointment state (Agendado, Iniciado,
     * Completado, Inasistente, etc.) and caching by day in RAM.
     */
    function readScheduledAppointmentsFromDom(session) {
      if (!doc || !domHelper?.findPacientesCitadosTable) return null;
      try {
        const found = domHelper.findPacientesCitadosTable(doc);
        if (!found) return null;
        const { table: targetTable, colMap } = found;

        const ymd = extractDateKeyFromPacientesCitadosDom();
        const bannerInfo = extractSelectedBannerInfoFromDom();
        const bodyRows = targetTable.querySelectorAll("tbody tr");
        const rows = bodyRows.length > 0 ? bodyRows : targetTable.querySelectorAll("tr");
        const parsed = [];

        for (let r = 0; r < rows.length; r += 1) {
          const tr = rows[r];
          const tds = tr.querySelectorAll("td");
          if (tds.length < 3) continue;

          const hora = String(tds[colMap.hora]?.textContent || "").trim();
          const estado = String(tds[colMap.estado]?.textContent || "").trim();
          const nombre = String(tds[colMap.nombre]?.textContent || "").trim();
          if (!nombre || !/^\d{1,2}:\d{2}/.test(hora)) continue;

          const hhmm = hora.replace(/[^0-9]/g, "").padStart(4, "0").slice(0, 4);
          const normName = normalizeColHeader(nombre);
          const isSelectedRow = Boolean(
            tr.classList?.contains("selected") ||
              tr.classList?.contains("table-active") ||
              String(tr.getAttribute?.("style") || "").toLowerCase().includes("background")
          );

          if (isSelectedRow && bannerInfo?.rutRaw) {
            domPatientMetaByName.set(normName, bannerInfo);
          }
          const knownMeta = domPatientMetaByName.get(normName) || (isSelectedRow ? bannerInfo : null);

          parsed.push({
            _fromDom: true,
            FechaHoraInicio: `${ymd} ${hhmm}00`,
            NombreUsuarioAps: nombre,
            RutUsuarioAps: knownMeta?.rutRaw || "",
            AgeText: knownMeta?.ageText || "",
            EstadoCita: { Nombre: estado || "Agendado" },
            TipoCupo: colMap.tipoCupo != null ? String(tds[colMap.tipoCupo]?.textContent || "").trim() : "",
            HoraLlegada: colMap.llegada != null ? String(tds[colMap.llegada]?.textContent || "").trim() : "",
            HoraLlamada: colMap.llamada != null ? String(tds[colMap.llamada]?.textContent || "").trim() : "",
            RazonCita: colMap.razon != null ? String(tds[colMap.razon]?.textContent || "").trim() : "",
            TipoDeAtencion:
              colMap.tipoAtencion != null ? String(tds[colMap.tipoAtencion]?.textContent || "").trim() : "",
            FuncionarioPrestador: session
              ? { Id: session.fnpId, IdNodo: session.nodeId, NombreCompleto: session.doctorName }
              : null,
          });
        }

        if (parsed.length > 0) {
          domAppointmentsByDay.set(ymd, parsed);
        }
        return parsed;
      } catch {
        return null;
      }
    }

    function collectDomAppointmentsForRange(fromDate, toDate, session) {
      readScheduledAppointmentsFromDom(session);
      const fromKey = String(fromDate || "").replace(/[^0-9]/g, "").slice(0, 8);
      const toKey = String(toDate || "").replace(/[^0-9]/g, "").slice(0, 8);
      const collected = [];
      for (const [dayKey, items] of domAppointmentsByDay.entries()) {
        if (fromKey && dayKey < fromKey) continue;
        if (toKey && dayKey > toKey) continue;
        collected.push(...items);
      }
      return collected;
    }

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

        const bannerInfo = extractSelectedBannerInfoFromDom();
        if (bannerInfo?.rutRaw) {
          const selectedRow = doc.querySelector(
            "tr.selected, tr.table-active, tr[style*='background']"
          );
          let name = "";
          if (selectedRow) {
            const tds = selectedRow.querySelectorAll("td");
            if (tds.length >= 3) name = (tds[2].textContent || "").trim();
          }
          return {
            rutRaw: bannerInfo.rutRaw,
            name,
          };
        }

        const headers = doc.querySelectorAll(
          "nav button, nav a, .navbar button, .navbar span, [class*='header'] button, [class*='header'] span, .nav-tabs .active, .nav-link.active"
        );
        for (let i = 0; i < Math.min(headers.length, 50); i += 1) {
          const text = (headers[i].textContent || "").trim();
          if (!text || text.length > 160) continue;
          const hcMatch = text.match(/Historia\s+cl[ií]nica\s+de\s+([^\n▾]+)/i);
          if (hcMatch && hcMatch[1]) {
            const rutInline = text.match(/\b(\d{1,2}\.?\d{3}\.?\d{3}-[0-9kK])\b/);
            return {
              rutRaw: rutInline ? rutInline[1].replace(/[^0-9kK]/g, "").toUpperCase() : "",
              name: hcMatch[1].trim(),
            };
          }
        }

        // Scan compact header/patient-info badges for an explicit formatted Chilean RUN
        const badges = doc.querySelectorAll(
          "[class*='patient'], [class*='header'] span, [class*='header'] div, .card-header span"
        );
        for (let i = 0; i < Math.min(badges.length, 60); i += 1) {
          const text = (badges[i].textContent || "").trim();
          if (!text || text.length > 120) continue;
          const runMatch = text.match(/(?:RUN|RUT)?\s*:?\s*(\d{1,2}\.\d{3}\.\d{3}-[0-9kK])\b/i);
          if (runMatch && runMatch[1]) {
            return {
              rutRaw: runMatch[1].replace(/[^0-9kK]/g, "").toUpperCase(),
              name: "",
            };
          }
        }
      } catch {
        // Non-critical helper
      }
      return null;
    }

    async function resolvePatientFromName(session, rawName) {
      const targetNorm = normalizeColHeader(rawName);
      if (!targetNorm || targetNorm.length < 4) return null;

      const now = new Date();
      const todayFrom = formatRayenDateParam(now, false);
      const todayTo = formatRayenDateParam(now, true);
      const scheduled = await fetchScheduledAppointments(session, {
        fromDate: todayFrom,
        toDate: todayTo,
      });

      for (const item of Array.isArray(scheduled) ? scheduled : []) {
        const user = item?.UsuarioAps || item?.usuarioAps || {};
        const fullName = String(
          user.NombreFormateado ||
            item?.NombreUsuarioAps ||
            [user.Nombres, user.ApellidoPaterno, user.ApellidoMaterno].filter(Boolean).join(" ") ||
            ""
        ).trim();
        if (!fullName) continue;
        const norm = normalizeColHeader(fullName);
        if (norm === targetNorm || norm.startsWith(targetNorm) || targetNorm.startsWith(norm)) {
          const uid = Number(user.Id ?? item?.IdUsuarioAps ?? 0);
          const rut = String(user.Rut ?? item?.RutUsuarioAps ?? "")
            .replace(/[^0-9kK]/g, "")
            .toUpperCase();
          if (uid > 0 || rut.length >= 7) {
            return { idUsuario: uid, rutRaw: rut, patientName: fullName };
          }
        }
      }

      // Fallback: recent 30-day clinician encounters
      const from30 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30);
      const recent = await fetchChunkedHistorial(session, {
        nodeId: session.nodeId,
        fnpId: session.fnpId,
        userId: null,
        fromDate: formatRayenDateParam(from30, false),
        toDate: todayTo,
        abortKey: "recipeNameResolve",
        allowLightweightFallback: true,
      });
      if (recent.ok && Array.isArray(recent.attentions)) {
        for (const att of recent.attentions) {
          const fullName = String(att?.NombreCompleto || att?.NombrePaciente || "").trim();
          const norm = normalizeColHeader(fullName);
          if (norm && (norm === targetNorm || norm.startsWith(targetNorm) || targetNorm.startsWith(norm))) {
            const rut = String(att?.RutPaciente || att?.Rut || "")
              .replace(/[^0-9kK]/g, "")
              .toUpperCase();
            const uid = extractUserIdFromRecord(att);
            if (uid > 0 || rut.length >= 7) {
              return { idUsuario: uid, rutRaw: rut, patientName: fullName };
            }
          }
        }
      }
      return null;
    }

    // =========================================================================
    // 4. Documentos y reportes PDF (ReportePDF)
    // =========================================================================

    async function fetchReportPdf(
      session,
      docReq,
      _retriedAuth = false,
      _retriedTransient = false
    ) {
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
              return await fetchReportPdf(recovered, docReq, true, _retriedTransient);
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
          if (TRANSIENT_RETRY_STATUSES.has(response.status) && !_retriedTransient) {
            clearTimeout(timer);
            const canRetry = await waitRetryDelay(retryDelayMs, controller.signal);
            if (canRetry) {
              return await fetchReportPdf(session, docReq, _retriedAuth, true);
            }
          }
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
        if (!_retriedTransient && !controller.signal.aborted) {
          clearTimeout(timer);
          const canRetry = await waitRetryDelay(retryDelayMs, controller.signal);
          if (canRetry) {
            return await fetchReportPdf(session, docReq, _retriedAuth, true);
          }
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

    // =========================================================================
    // 5. Recetas previas y contexto clínico auxiliar
    // =========================================================================

    async function resolveActivePatientIdentity(session, message = {}) {
      const domPatient = readActivePatientFromDom();
      let idUsuario = Number(message.idUsuario || 0);
      let rutRaw = String(message.rutRaw || domPatient?.rutRaw || "")
        .replace(/[^0-9kK]/g, "")
        .toUpperCase();
      let patientName = String(message.patientName || domPatient?.name || "").trim();

      if (!(idUsuario > 0) && !rutRaw && patientName) {
        const byName = await resolvePatientFromName(session, patientName);
        if (byName) {
          idUsuario = byName.idUsuario || 0;
          rutRaw = byName.rutRaw || "";
          if (byName.patientName) patientName = byName.patientName;
        }
      }

      if (!(idUsuario > 0) && rutRaw.length >= 7) {
        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        for (const nodeParam of nodeCandidates) {
          const lookup = await rayenFetch(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(rutRaw)}/${nodeParam}`,
            { method: "GET", timeoutMs: 12000 }
          );
          if (!lookup.ok) {
            if (lookup.code === ERROR_CODES.SESSION_EXPIRED) return { errorRes: lookup };
            continue;
          }
          const parsed = parseUsuarioApsRecord(lookup.data, rutRaw);
          if (parsed && parsed.idUsuario > 0) {
            idUsuario = parsed.idUsuario;
            rutRaw = parsed.rutRaw || rutRaw;
            if (parsed.patientName) patientName = parsed.patientName;
            break;
          }
        }
      }

      return { idUsuario, rutRaw, patientName, errorRes: null };
    }

    async function fetchPatientAttentionsSpan(session, idUsuario, rangeDays, abortKey) {
      const now = new Date();
      const clampedDays = Math.min(1825, Math.max(90, Number(rangeDays) || 540));
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - clampedDays);
      const fromDate = formatRayenDateParam(from, false);
      const toDate = formatRayenDateParam(now, true);

      const histRes = await fetchSinglePatientFullHistory(session, idUsuario, fromDate, toDate, 22000);
      if (histRes && histRes.code === ERROR_CODES.SESSION_EXPIRED) {
        return { errorRes: histRes, attentions: [] };
      }
      if (histRes && histRes.ok && Array.isArray(histRes.data)) {
        return { errorRes: null, attentions: histRes.data };
      }
      if (
        histRes &&
        !histRes.ok &&
        histRes.status === 400 &&
        /100|rango|supera/i.test(String(histRes.error || ""))
      ) {
        const chunked = await fetchChunkedHistorial(session, {
          nodeId: 0,
          fnpId: null,
          userId: idUsuario,
          fromDate,
          toDate,
          abortKey,
          allowLightweightFallback: false,
        });
        if (!chunked.ok && chunked.code === ERROR_CODES.SESSION_EXPIRED) {
          return { errorRes: chunked, attentions: [] };
        }
        return {
          errorRes: null,
          attentions: chunked.ok && Array.isArray(chunked.attentions) ? chunked.attentions : [],
        };
      }
      return { errorRes: null, attentions: [] };
    }

    async function fetchPreviousRecipesBundle(session, message = {}) {
      const identity = await resolveActivePatientIdentity(session, message);
      if (identity.errorRes) return identity.errorRes;
      let { idUsuario, rutRaw, patientName } = identity;

      if (!(idUsuario > 0)) {
        return {
          ok: false,
          code: ERROR_CODES.USER_ID_NOT_FOUND,
          error:
            "No fue posible identificar automáticamente al paciente abierto. Ingresa su RUN para cargar sus recetas previas.",
        };
      }

      const [farmacosEnUso, spanRes] = await Promise.all([
        fetchSilentRayenGet(
          session,
          `FichaClinica/FarmacoEnUso/IdUsuario=${encodeURIComponent(idUsuario)}`,
          12000
        ),
        fetchPatientAttentionsSpan(session, idUsuario, message.rangeDays || 540, "prevRecipesHistory"),
      ]);

      if (spanRes.errorRes) return spanRes.errorRes;
      const rawAttentions = spanRes.attentions;

      if (!patientName && rawAttentions.length > 0) {
        patientName = String(
          rawAttentions[0]?.NombreCompleto || rawAttentions[0]?.NombrePaciente || ""
        ).trim();
      }
      if (!rutRaw && rawAttentions.length > 0) {
        rutRaw = String(rawAttentions[0]?.RutPaciente || "")
          .replace(/[^0-9kK]/g, "")
          .toUpperCase();
      }

      const recipeTsById = new Map();
      const recordRecipeId = (rid, rawDate) => {
        const idNum = Number(rid || 0);
        if (!(idNum > 0)) return;
        const dateNum = Number(String(rawDate || "").replace(/[^0-9]/g, "").slice(0, 14) || 0);
        const prev = recipeTsById.get(idNum) || 0;
        if (dateNum >= prev) recipeTsById.set(idNum, dateNum);
      };

      for (const f of Array.isArray(farmacosEnUso) ? farmacosEnUso : []) {
        recordRecipeId(f?.IdReceta, f?.FechaReceta);
      }
      for (const att of rawAttentions) {
        const attDate = att?.Fecha || att?.FechaAtencion || "";
        for (const r of Array.isArray(att?.Recetas) ? att.Recetas : []) {
          recordRecipeId(r?.Id ?? r?.IdReceta, r?.FechaGeneracion || attDate);
        }
        for (const p of Array.isArray(att?.Prescripciones) ? att.Prescripciones : []) {
          recordRecipeId(p?.IdReceta ?? p?.Receta?.Id, p?.Receta?.FechaGeneracion || attDate);
        }
      }

      const recipeIds = [...recipeTsById.entries()]
        .sort((a, b) => b[1] - a[1] || b[0] - a[0])
        .map(([id]) => id)
        .slice(0, 12);

      const rawRecetas = [];
      for (let i = 0; i < recipeIds.length; i += 4) {
        const batch = recipeIds.slice(i, i + 4);
        const batchRes = await Promise.all(
          batch.map((rid) =>
            fetchSilentRayenGet(
              session,
              `Farmacia/Receta/id=${encodeURIComponent(
                rid
              )};TraerPrescripciones=true;TraerAnexoReceta=true`,
              12000
            )
          )
        );
        for (const item of batchRes) {
          const list = Array.isArray(item?.Resultado)
            ? item.Resultado
            : Array.isArray(item)
              ? item
              : [];
          for (const rec of list) {
            if (rec && typeof rec === "object") rawRecetas.push(rec);
          }
        }
      }

      const catalog = normalizePreviousRecipesCatalog({
        rawRecetas,
        rawAttentions,
        farmacosEnUso: Array.isArray(farmacosEnUso) ? farmacosEnUso : [],
      });

      return {
        ok: true,
        idUsuario,
        patientName,
        rutRaw,
        recipes: catalog.recipes,
        allDrugs: catalog.allDrugs,
      };
    }

    // =========================================================================
    // 6. Despachador de acciones (AUTH_ACTION_HANDLERS + handleAction)
    // =========================================================================
    const AUTH_ACTION_HANDLERS = {
      [ACTIONS.GET_ACTIVE_PATIENT]: async (session) => ({
        ok: true,
        activePatient: readActivePatientFromDom(),
        scheduledAppointments: readScheduledAppointmentsFromDom(session) || [],
        session: sanitizeSession(session),
      }),

      [ACTIONS.FETCH_MY_ATTENTIONS]: async (session, message) => {
        const [chunkRes, apiAppointments] = await Promise.all([
          fetchChunkedHistorial(session, {
            nodeId: session.nodeId,
            fnpId: session.fnpId,
            userId: null,
            fromDate: message.fromDate,
            toDate: message.toDate,
            abortKey: "myAttentions",
            allowLightweightFallback: true,
          }),
          fetchScheduledAppointments(session, {
            fromDate: message.fromDate,
            toDate: message.toDate,
          }),
        ]);
        if (!chunkRes.ok) return { ...chunkRes, session: sanitizeSession(session) };

        const domAppointments = collectDomAppointmentsForRange(
          message.fromDate,
          message.toDate,
          session
        );
        return {
          ok: true,
          attentions: chunkRes.attentions,
          appointments: [...apiAppointments, ...domAppointments],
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
          retrySafe: true,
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
        const { idUsuario, attentionId, idCita, rutRaw, fromDate, toDate } = message;
        const historyAbortKey = message.abortKey || "patientHistory";
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
          rutRaw,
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

      [ACTIONS.LOOKUP_PATIENT_BY_RUT]: async (session, message) => {
        const cleanRut = String(message.rutRaw || "").replace(/[^0-9kK]/g, "").toUpperCase();
        if (!/^\d{6,8}[0-9K]$/.test(cleanRut)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error: "Ingresa un RUN válido para buscar en Eloísa (ej: 12.345.678-9).",
          };
        }

        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        let lastApiError = null;
        for (const nodeParam of nodeCandidates) {
          const res = await rayenFetch(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(cleanRut)}/${nodeParam}`,
            { method: "GET", timeoutMs: 14000, abortKey: "rutLookup" }
          );
          if (!res.ok) {
            if (
              res.code === ERROR_CODES.SESSION_EXPIRED ||
              res.code === ERROR_CODES.ABORTED
            ) {
              return res;
            }
            lastApiError = res;
            continue;
          }
          const patient = parseUsuarioApsRecord(res.data, cleanRut);
          if (patient) {
            return { ok: true, patient };
          }
        }

        if (lastApiError && lastApiError.status && lastApiError.status >= 500) {
          return lastApiError;
        }

        return {
          ok: false,
          code: ERROR_CODES.USER_ID_NOT_FOUND,
          error: "No se encontró ningún paciente registrado en Eloísa con ese RUN.",
        };
      },

      [ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT]: async (session, message) => {
        const attentionId = Number(message.attentionId || 0);
        const idCita = Number(message.idCita || 0);
        if (!(attentionId > 0) && !(idCita > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.ATTENTION_NOT_OPEN,
            error: "No se pudo identificar la atención abierta a editar.",
          };
        }

        let rawData = null;
        if (idCita > 0) {
          const byCita = await rayenFetch(
            session,
            `FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=${encodeURIComponent(
              idCita
            )};EsPacientesCitados=true`,
            { method: "GET", timeoutMs: 15000, abortKey: "editOpenAttention" }
          );
          if (!byCita.ok) {
            if (
              byCita.code === ERROR_CODES.SESSION_EXPIRED ||
              byCita.code === ERROR_CODES.ABORTED
            ) {
              return byCita;
            }
          } else if (
            (Array.isArray(byCita.data) && byCita.data.length > 0) ||
            (byCita.data && !Array.isArray(byCita.data))
          ) {
            rawData = byCita.data;
          }
        }

        if (!rawData && attentionId > 0) {
          const byId = await rayenFetch(
            session,
            `FichaClinica/Atencion/Id=${encodeURIComponent(attentionId)}`,
            { method: "GET", timeoutMs: 15000, abortKey: "editOpenAttention" }
          );
          if (!byId.ok) return byId;
          rawData = byId.data;
        }

        return extractEditableOpenAttention(rawData, session);
      },

      [ACTIONS.SAVE_ANAMNESIS]: async (session, message) => {
        const rec = message.record;
        if (!rec || !(Number(rec.id) > 0) || !String(rec.timeStamp || "").trim()) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos de control (ID o TimeStamp) para guardar la anamnesis.",
          };
        }
        if (Number(rec.estado || 1) !== 1) {
          return {
            ok: false,
            code: ERROR_CODES.ATTENTION_NOT_OPEN,
            error: "No se puede guardar en una atención cerrada.",
          };
        }
        const prestadorId = Number(rec.idFuncionarioPrestador || 0);
        if (prestadorId > 0 && prestadorId !== Number(session.fnpId)) {
          return {
            ok: false,
            code: ERROR_CODES.NOT_OWN_ATTENTION,
            error: "Solo puedes guardar anamnesis en tus propias atenciones abiertas.",
          };
        }

        const motivoConsulta = String(message.motivoConsulta ?? "").trim();
        const historiaEnfermedad = String(message.historiaEnfermedad ?? "").trim();
        if (!motivoConsulta && !historiaEnfermedad) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Ingresa al menos el motivo de consulta o la historia clínica antes de guardar.",
          };
        }

        const lockKey = `anamnesis:${Number(rec.id)}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay un guardado de anamnesis en curso para esta atención.",
          };
        }

        const payload = buildSaveAnamnesisPayload(rec, {
          motivoConsulta,
          historiaEnfermedad,
          fnpId: session.fnpId,
        });
        if (!payload) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "No se pudo construir el paquete de guardado para Eloísa.",
          };
        }

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `FichaClinica/Anamnesis/${encodeURIComponent(rec.id)}`,
            {
              method: "PUT",
              body: payload,
              timeoutMs: 20000,
            }
          );

          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            const errTxt = String(res.error || "");
            if (
              res.status === 409 ||
              /concurr|timestamp|modificad[oa]|bloquead[oa]|cerrad[oa]/i.test(errTxt)
            ) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error:
                  "La atención cambió en otra pestaña o ya fue cerrada en Eloísa. Recarga la versión actual antes de guardar.",
              };
            }
            return res;
          }

          const extracted = extractEditableOpenAttention(res.data, session);
          const updatedRecord = extracted.ok
            ? extracted.record
            : {
                ...rec,
                motivoConsulta,
                historiaEnfermedad,
              };

          return {
            ok: true,
            record: updatedRecord,
            savedAt: new Date().toISOString(),
          };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      [ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT]: async (session, message) =>
        fetchPreviousRecipesBundle(session, message),

      [ACTIONS.FETCH_ACTIVE_MEDS_BRIEF]: async (session, message) => {
        const res = await fetchPreviousRecipesBundle(session, message);
        if (!res || !res.ok) return res;
        return {
          ok: true,
          idUsuario: res.idUsuario,
          patientName: res.patientName,
          rutRaw: res.rutRaw,
          text: formatActiveMedsBriefList(res.allDrugs),
          activeCount: res.allDrugs.filter((d) => !d.suspendido).length,
        };
      },

      [ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT]: async (session, message) => {
        const identity = await resolveActivePatientIdentity(session, message);
        if (identity.errorRes) return identity.errorRes;
        let { idUsuario, rutRaw, patientName } = identity;

        if (!(idUsuario > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error:
              "No fue posible identificar automáticamente al paciente abierto. Ingresa su RUN para cargar sus diagnósticos previos.",
          };
        }

        const spanRes = await fetchPatientAttentionsSpan(
          session,
          idUsuario,
          message.rangeDays || 730,
          "prevDiagnosesHistory"
        );
        if (spanRes.errorRes) return spanRes.errorRes;
        const rawAttentions = spanRes.attentions;

        if (!patientName && rawAttentions.length > 0) {
          patientName = String(
            rawAttentions[0]?.NombreCompleto || rawAttentions[0]?.NombrePaciente || ""
          ).trim();
        }
        if (!rutRaw && rawAttentions.length > 0) {
          rutRaw = String(rawAttentions[0]?.RutPaciente || "")
            .replace(/[^0-9kK]/g, "")
            .toUpperCase();
        }

        const diagnoses = normalizePreviousDiagnosesCatalog({ rawAttentions });
        return {
          ok: true,
          idUsuario,
          patientName,
          rutRaw,
          diagnoses,
        };
      },

      [ACTIONS.FETCH_DOCUMENT_PDF]: async (session, message) =>
        fetchReportPdf(session, message.doc),

      [ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS]: async (session, message) => {
        const uid = await resolveUserId(session, {
          idUsuario: Number(message.idUsuario || 0),
          attentionId: Number(message.attentionId || 0),
          idCita: Number(message.idCita || 0),
          rutRaw: message.rutRaw || "",
        });
        if (!(uid > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error: "No se pudo identificar al paciente para consultar previsión y adjuntos.",
          };
        }

        const [profileRes, docsRes, farmacosRes] = await Promise.all([
          rayenFetch(
            session,
            `inscripcion/usuarioAps/ids=${encodeURIComponent(uid)};TraerTutor=true`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
          rayenFetch(
            session,
            `General/GestorDocumento/IdUsuario=${encodeURIComponent(
              uid
            )};TraerAsociacionDocumentos=true`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
          rayenFetch(
            session,
            `FichaClinica/FarmacoEnUso/IdUsuario=${encodeURIComponent(uid)}`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
        ]);

        if (
          profileRes?.code === ERROR_CODES.SESSION_EXPIRED ||
          docsRes?.code === ERROR_CODES.SESSION_EXPIRED ||
          farmacosRes?.code === ERROR_CODES.SESSION_EXPIRED
        ) {
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            error: "Tu sesión en Eloísa expiró.",
          };
        }

        const userAps = profileRes?.ok
          ? Array.isArray(profileRes.data)
            ? profileRes.data[0] || null
            : profileRes.data || null
          : null;
        const attachments =
          docsRes?.ok && Array.isArray(docsRes.data) ? docsRes.data : [];
        const farmacosEnUso =
          farmacosRes?.ok && Array.isArray(farmacosRes.data) ? farmacosRes.data : [];

        return {
          ok: true,
          idUsuario: uid,
          userAps,
          attachments,
          farmacosEnUso,
        };
      },

      [ACTIONS.RESOLVE_ATTACHMENT_URL]: async (session, message) => {
        const patientId = Number(message.patientId || message.idUsuario || 0);
        const nodeId = Number(message.nodeId || session.nodeId || 0);
        const pathAzure = String(message.pathAzure || "").trim();
        if (!(patientId > 0) || !(nodeId > 0) || !pathAzure) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "Faltan datos del documento adjunto para abrirlo.",
          };
        }

        const tokenRes = await rayenFetch(
          session,
          `Autentificacion/TokenGestorDocumento/${encodeURIComponent(
            patientId
          )}/${encodeURIComponent(nodeId)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (!tokenRes.ok) return tokenRes;

        const url = buildGestorDocumentoUrl({
          tokenData: tokenRes.data,
          patientId,
          pathAzure,
        });
        if (!url) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "No se pudo obtener un enlace seguro para abrir este adjunto.",
          };
        }
        return { ok: true, url };
      },
    };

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
      clearDomCache: () => {
        domAppointmentsByDay.clear();
        domPatientMetaByName.clear();
      },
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
  let sessionPollTimer = null;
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
