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

  /**
   * @typedef {{
   *   accessToken: string,
   *   refreshToken: string,
   *   nodeId: number,
   *   nodeName: string,
   *   fnpId: number,
   *   doctorName: string,
   *   doctorRut?: string,
   *   instrumentId?: number,
   *   activityIds?: number[],
   *   codigoDeis?: string,
   *   instruments: string[],
   *   roles: unknown[],
   *   url: string,
   * }} RayenSession
   * @typedef {{
   *   method?: string,
   *   headers?: Record<string, string>,
   *   body?: unknown,
   *   timeoutMs?: number,
   *   abortKey?: string,
   *   signal?: AbortSignal | null,
   *   retrySafe?: boolean,
   *   text?: { expired: string, timeout: string, network: string },
   *   _retriedTransient?: boolean,
   *   _retriedAuth?: boolean,
   * }} SendRayenOptions
   * @typedef {{ ok: boolean, code?: string, status?: number, error?: string, data?: unknown, [k: string]: unknown }} RayenTransportResult
   * @typedef {{
   *   readScheduledAppointmentsFromDom: (session: RayenSession) => unknown,
   *   readActivePatientFromDom: () => { rutRaw?: string, name?: string } | null,
   *   clearDomCache: () => void,
   * }} ContentDomReader
   * @typedef {{
   *   fetchChunkedHistorial: (...args: unknown[]) => Promise<unknown>,
   *   fetchSinglePatientFullHistory: (...args: unknown[]) => Promise<unknown>,
   *   fetchSilentRayenGet: (...args: unknown[]) => Promise<unknown>,
   *   parseUsuarioApsRecord: (...args: unknown[]) => unknown,
   *   resolveUserId: (...args: unknown[]) => Promise<unknown>,
   *   fetchReportPdf: (...args: unknown[]) => Promise<unknown>,
   * }} ContentReadClient
   */

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @param {unknown} value @returns {unknown} */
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

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   domHelper?: unknown,
   *   domReaderModule?: { createRayenDomReader: (opts: { doc: Document | null, domHelper: unknown }) => ContentDomReader },
   *   readClientModule?: { createRayenReadClient: (opts: Record<string, unknown>) => ContentReadClient },
   *   actionHandlersModule?: { createRayenActionHandlers: (opts: Record<string, unknown>) => Record<string, (session: RayenSession, message: Record<string, unknown>) => Promise<Record<string, unknown>>> },
   *   fetchImpl?: typeof fetch,
   *   storage?: Pick<Storage, "getItem" | "setItem"> | null,
   *   sessionStore?: Pick<Storage, "getItem" | "setItem"> | null,
   *   doc?: Document | null,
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
    readClientModule = root.EloisaRayenReadClient ||
      (typeof require === "function" ? require("./inpage/rayen-read-client.js") : null),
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
    const { ACTIONS, ERROR_CODES, RUNTIME_EVENTS } = contracts;

    const API_BASE = `${origin}/API/api/rayen`;
    const activeControllers = new Map();
    const domReader = domReaderModule.createRayenDomReader({ doc, domHelper });
    const { readScheduledAppointmentsFromDom, readActivePatientFromDom, clearDomCache } = domReader;
    /** @type {Promise<RayenSession | null> | null} */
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
          const data = asRecord(safeJsonParse(raw));
          if (data && !data.error) {
            return { data, storeObj };
          }
        } catch {
          // Ignore storage access errors
        }
      }
      return null;
    }

    /** @returns {RayenSession | null} */
    function readRayenSession() {
      const found = readRawUserSession();
      if (!found) return null;
      const { data } = found;

      const accessToken = String(data.accessToken || data.access_token || data.AccessToken || "");
      const refreshToken = String(
        data.refreshToken || data.refresh_token || data.RefreshToken || ""
      );
      const nodo = asRecord(safeJsonParse(data.nodo));
      const fnp = asRecord(safeJsonParse(data.funcionarioPrestador));
      const perfil = asRecord(safeJsonParse(data.perfil));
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

      const rawInstruments = fnp?.instrumentos || fnp?.Instrumentos;
      const instrumentObjects = Array.isArray(rawInstruments) ? rawInstruments.map(asRecord).filter(Boolean) : [];
      const instruments = instrumentObjects
        .map((obj) => String(obj?.Nombre || obj?.nombre || ""))
        .filter(Boolean);
      const firstInstId = Number(instrumentObjects[0]?.Id ?? instrumentObjects[0]?.id ?? 0);
      const instrumentId = Number.isFinite(firstInstId) && firstInstId > 0 ? Math.trunc(firstInstId) : 0;
      const rawActIds = fnp?.idsActividades || fnp?.IdsActividades;
      const activityIds = Array.isArray(rawActIds)
        ? rawActIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const rawDocRut = String(fnp?.rut || fnp?.Rut || String(data.userName || "").split("@")[0] || "");
      const doctorRut = rawDocRut.replace(/[^0-9kK]/g, "").toUpperCase();
      const codigoDeis = String(nodo?.codigoDeis || nodo?.CodigoDeis || "").trim();

      return {
        accessToken,
        refreshToken,
        nodeId,
        nodeName: String(nodo?.razonSocial || nodo?.RazonSocial || "Hospital Hanga Roa"),
        fnpId,
        doctorName: nameParts.join(" ") || String(data.userName || "Profesional"),
        doctorRut,
        instrumentId,
        activityIds,
        codigoDeis,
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
          const parsed = rawText ? asRecord(safeJsonParse(rawText)) : null;
          if (!parsed || parsed.error) return null;

          const newAccess = String(
            parsed.accessToken || parsed.access_token || parsed.AccessToken || ""
          );
          if (!newAccess) return null;

          const newRefresh = String(
            parsed.refreshToken || parsed.refresh_token || parsed.RefreshToken || refreshToken
          );
          const newExpiresIn = parsed.expiresIn ?? parsed.expires_in;

          const existing = readRawUserSession();
          if (existing && typeof existing.storeObj.setItem === "function") {
            /** @type {Record<string, unknown>} */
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
     * @param {RayenSession | null | undefined} failedSession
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

    /** @param {RayenSession | null | undefined} session */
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

    /** @param {RayenSession} session */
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
     * @param {RayenSession} session @param {string} url @param {SendRayenOptions} options @param {(response: Response) => Promise<RayenTransportResult>} read
     * @returns {Promise<RayenTransportResult>}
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

      /** Waits briefly, then repeats the request once unless the caller aborted meanwhile. @returns {Promise<RayenTransportResult>} */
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

    /** JSON request to the Rayen API: `{ ok, status, data }` or a classified error. @param {RayenSession} session @param {string} path @param {SendRayenOptions} [options] */
    async function rayenFetch(session, path, options = {}) {
      return sendRayen(session, `${API_BASE}/${path}`, options, async (response) => {
        const rawText = await response.text();
        const parsed = rawText ? safeJsonParse(rawText) : null;
        const parsedObj = asRecord(parsed);

        if (!response.ok) {
          const serverMsg =
            parsedObj?.Message ||
            parsedObj?.CustomMessage ||
            parsedObj?.error_description ||
            response.statusText ||
            `HTTP ${response.status}`;
          return {
            ok: false,
            code: ERROR_CODES.API_ERROR,
            status: response.status,
            error: `Error en Eloísa (${response.status}): ${serverMsg}`,
          };
        }

        if (parsedObj && !Array.isArray(parsed) && (parsedObj.Message || parsedObj.error)) {
          return {
            ok: false,
            code: ERROR_CODES.API_ERROR,
            status: response.status,
            error: String(parsedObj.Message || parsedObj.CustomMessage || parsedObj.error),
          };
        }

        return { ok: true, status: response.status, data: parsed };
      });
    }

    // =========================================================================
    // 2. Historial clínico por tramos, resolución APS y ReportePDF (`inpage/rayen-read-client.js`)
    // =========================================================================
    const {
      fetchChunkedHistorial,
      fetchSinglePatientFullHistory,
      fetchSilentRayenGet,
      parseUsuarioApsRecord,
      resolveUserId,
      fetchReportPdf,
    } = readClientModule.createRayenReadClient({
      contracts,
      apiBase: API_BASE,
      pdfText: PDF_TEXT,
      safeJsonParse,
      activeControllers,
      abortInFlight,
      sendRayen,
      rayenFetch,
    });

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

    /** @param {Record<string, unknown> | null | undefined} message */
    async function handleAction(message) {
      const action = typeof message?.action === "string" ? message.action : "";
      if (!message || !action) {
        return { ok: false, error: "Acción inválida." };
      }
      if (action === ACTIONS.PING) return { ok: true };

      const session = readRayenSession();
      if (action === ACTIONS.GET_SESSION) {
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

      const handler = AUTH_ACTION_HANDLERS[action];
      if (!handler) {
        return { ok: false, error: `Acción desconocida: ${action}` };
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
    readClientModule: root.EloisaRayenReadClient,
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
