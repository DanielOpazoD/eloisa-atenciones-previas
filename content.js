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
   *   sessionBridgeModule?: {
   *     createRayenSessionManager: (opts: {
   *       storage: Pick<Storage, "getItem" | "setItem"> | null,
   *       sessionStore: Pick<Storage, "getItem" | "setItem"> | null,
   *       fetchImpl: typeof fetch,
   *       origin: string,
   *       getHref: () => string,
   *       safeJsonParse: (value: unknown) => unknown,
   *     }) => {
   *       readRayenSession: () => RayenSession | null,
   *       tryRecoverSessionToken: (failedSession: RayenSession | null | undefined) => Promise<RayenSession | null>,
   *       sanitizeSession: (session: RayenSession | null | undefined) => Record<string, unknown>,
   *       buildHeaders: (session: RayenSession) => Record<string, string>,
   *     },
   *   },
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
    domReaderModule = /** @type {NonNullable<Parameters<typeof createContentBridge>[0]["domReaderModule"]>} */ (
      root.EloisaRayenDomReader ||
        (typeof require === "function" ? require("./inpage/rayen-dom-reader.js") : null)
    ),
    readClientModule = /** @type {NonNullable<Parameters<typeof createContentBridge>[0]["readClientModule"]>} */ (
      root.EloisaRayenReadClient ||
        (typeof require === "function" ? require("./inpage/rayen-read-client.js") : null)
    ),
    actionHandlersModule = /** @type {NonNullable<Parameters<typeof createContentBridge>[0]["actionHandlersModule"]>} */ (
      root.EloisaRayenActionHandlers ||
        (typeof require === "function" ? require("./inpage/rayen-action-handlers.js") : null)
    ),
    sessionBridgeModule = /** @type {NonNullable<Parameters<typeof createContentBridge>[0]["sessionBridgeModule"]>} */ (
      root.EloisaRayenSessionBridge ||
        (typeof require === "function" ? require("./inpage/rayen-session-bridge.js") : null)
    ),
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

    const { readRayenSession, tryRecoverSessionToken, sanitizeSession, buildHeaders } =
      sessionBridgeModule.createRayenSessionManager({
        storage,
        sessionStore,
        fetchImpl,
        origin,
        getHref,
        safeJsonParse,
      });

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
        if (err instanceof Error && err.name === "AbortError") {
          if (!timedOut || externalAborted) return abortedResult();
          return { ok: false, code: ERROR_CODES.TIMEOUT, error: text.timeout };
        }
        if (canRetryTransient && !externalAborted) return await retryOnce();
        return {
          ok: false,
          code: ERROR_CODES.NETWORK_ERROR,
          error: `${text.network}: ${err instanceof Error ? err.message : String(err)}`,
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
  });
  root.__ELOISA_CONTENT_BRIDGE__ = bridge;

  root.EloisaRayenSessionBridge?.installBridgeLifecycle?.({
    bridge,
    domHelper: root.EloisaInPageDom,
    chromeApi: chrome,
    doc: document,
    win: window,
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
