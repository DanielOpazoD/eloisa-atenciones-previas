/**
 * Exalab Mac Mini Bridge transport engine (Express bridge + ngrok HTTPS tunnel).
 * Classic UMD module loaded by background.js (importScripts), sidepanel.html, and
 * Node tests — delegates shared Bearer/ngrok HTTP hygiene to `lib/mac-bridge-http.js`.
 * Zero runtime dependencies, zero hardcoded tokens, zero explicit `any`.
 */
((root, factory) => {
  const httpCore =
    /** @type {{ EloisaMacBridgeHttp?: EloisaMacBridgeHttpApi }} */ (root).EloisaMacBridgeHttp ||
    (typeof require === "function" ? require("./mac-bridge-http.js") : null);
  const api = factory(/** @type {EloisaMacBridgeHttpApi} */ (httpCore));
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  /** @type {{ EloisaExalabBridge?: EloisaExalabBridgeApi }} */ (root).EloisaExalabBridge = api;
})(typeof globalThis !== "undefined" ? globalThis : self, /** @param {EloisaMacBridgeHttpApi} Http */ (Http) => {
  const DEFAULT_EXALAB_BRIDGE_BASE_URL = Http.DEFAULT_MAC_BRIDGE_BASE_URL;
  const DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN = Http.DEFAULT_MAC_BRIDGE_ORIGIN_PATTERN;
  const EXALAB_BRIDGE_MIN_TOKEN_LENGTH = Http.MAC_BRIDGE_MIN_TOKEN_LENGTH;
  const EXALAB_BRIDGE_MAX_PDF_BYTES = 12 * 1024 * 1024;
  const DEFAULT_HEALTH_TIMEOUT_MS = 15000;
  const DEFAULT_SEARCH_TIMEOUT_MS = 35000;
  const DEFAULT_PDF_TIMEOUT_MS = 55000;

  const EXALAB_TRANSPORT_OPTS = Object.freeze({
    errorCode: "EXALAB_ERROR",
    invalidConfigCode: "EXALAB_INVALID_CONFIG",
    invalidUrlError: "URL del puente Exalab inválida. Debe ser HTTPS (o localhost/127.0.0.1).",
    missingTokenError: "Falta configurar el token del puente Exalab (EXALAB_EXTENSION_TOKEN).",
    shortTokenError: `El token del puente Exalab debe tener al menos ${EXALAB_BRIDGE_MIN_TOKEN_LENGTH} caracteres.`,
  });

  const SESSION_EXPIRED_MESSAGE =
    "Sesión de Exalab expirada en el puente Mac mini. Renueva el ingreso con ClaveÚnica en el Mac mini y vuelve a intentar.";

  const normalizeExalabBridgeBaseUrl = Http.normalizeBridgeBaseUrl;
  const getExalabBridgeOriginPattern = Http.getBridgeOriginPattern;

  /** @param {unknown} rawToken */
  function validateExalabBridgeToken(rawToken) {
    return Http.validateBridgeToken(rawToken, {
      missingError: EXALAB_TRANSPORT_OPTS.missingTokenError,
      shortError: EXALAB_TRANSPORT_OPTS.shortTokenError,
    });
  }

  /** @param {unknown} message @param {string} [token] */
  function sanitizeExalabBridgeError(message, token = "") {
    return Http.sanitizeBridgeError(message, token, "Error al comunicarse con el puente Exalab.");
  }

  /**
   * Validates and normalizes a complete Chilean RUT (`12345678-5`) with Modulo-11 check digit.
   * @param {unknown} rut
   */
  function normalizeExalabRutParam(rut) {
    const raw = String(rut || "").trim().toUpperCase();
    if (!raw || !/^[\d.\s-]+-?[0-9K]$/.test(raw)) return "";
    const compact = raw.replace(/[^0-9K]/g, "");
    if (!/^\d{6,9}[0-9K]$/.test(compact)) return "";
    const body = compact.slice(0, -1);
    const dv = compact.slice(-1);
    let sum = 0;
    let mult = 2;
    for (let i = body.length - 1; i >= 0; i -= 1) {
      sum += Number(body[i]) * mult;
      mult = mult === 7 ? 2 : mult + 1;
    }
    const rem = 11 - (sum % 11);
    const expected = rem === 11 ? "0" : rem === 10 ? "K" : String(rem);
    return dv === expected ? `${body}-${dv}` : "";
  }

  /** @param {Response} res @param {string} token */
  function parseJsonResponse(res, token) {
    return Http.parseBridgeJsonResponse(res, token, {
      htmlError:
        "El túnel devolvió HTML en lugar de JSON. Verifica que el Mac mini y el túnel ngrok estén activos.",
      invalidJsonError: "Respuesta JSON inválida desde el puente Exalab.",
    });
  }

  /** @param {Record<string, unknown> | null | undefined} json */
  function isSessionExpiredPayload(json) {
    return Boolean(
      json &&
        typeof json === "object" &&
        (json.code === "EXALAB_SESSION_EXPIRED" || json.sessionActive === false)
    );
  }

  /** @param {number} status @param {Record<string, unknown> | null} json @param {string} token @param {string} fallbackMsg */
  function classifyHttpError(status, json, token, fallbackMsg) {
    const serverMsg = json && typeof json.error === "string" ? json.error.trim() : "";
    if (status === 401 || status === 403) {
      return {
        ok: false,
        code: "EXALAB_AUTH_ERROR",
        status,
        error: sanitizeExalabBridgeError(
          serverMsg ||
            "Token del puente Exalab rechazado o revocado (HTTP 401). Verifica EXALAB_EXTENSION_TOKEN en Config.",
          token
        ),
      };
    }
    if (isSessionExpiredPayload(json)) {
      return {
        ok: false,
        code: "EXALAB_SESSION_EXPIRED",
        status,
        connected: json?.connected !== false,
        sessionActive: false,
        error: sanitizeExalabBridgeError(serverMsg || SESSION_EXPIRED_MESSAGE, token),
      };
    }
    if (status === 503) {
      return {
        ok: false,
        code: "EXALAB_ERROR",
        status,
        connected: false,
        error: sanitizeExalabBridgeError(
          serverMsg || "El puente Exalab está activo pero sin conexión al portal SSMO (503).",
          token
        ),
      };
    }
    return {
      ok: false,
      code: "EXALAB_ERROR",
      status,
      error: sanitizeExalabBridgeError(serverMsg || `${fallbackMsg} (HTTP ${status || "error"}).`, token),
    };
  }

  /** @param {unknown} raw @returns {ExalabBridgeExamWire | null} */
  function normalizeBridgeExam(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const id = String(rec.id || "").trim();
    const source = String(rec.source || "").trim();
    const rut = String(rec.rut || "").trim();
    if (!id || !source || !rut) return null;
    return {
      id,
      rut,
      date: String(rec.date || "").trim(),
      time: String(rec.time || "").trim(),
      laboratory: String(rec.laboratory || "").trim(),
      exams: String(rec.exams || "").trim(),
      source,
    };
  }

  /** @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, timeoutMs?: number }} opts */
  async function checkExalabBridgeHealth({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, EXALAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;

    try {
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        `${pre.cleanBase}/api/exalab/health`,
        { method: "GET", headers: Http.buildBridgeHeaders(pre.token, { Accept: "application/json" }) },
        timeoutMs,
        DEFAULT_HEALTH_TIMEOUT_MS
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) return { ok: false, code: "EXALAB_ERROR", status: res.status, error: parsed.error };
      if (!res.ok) {
        return classifyHttpError(res.status, parsed.json, pre.token, "No se pudo verificar el estado del puente Exalab");
      }
      const data = parsed.json;
      if (isSessionExpiredPayload(data)) {
        return {
          ok: false,
          code: "EXALAB_SESSION_EXPIRED",
          connected: data.connected !== false,
          sessionActive: false,
          service: String(data.service || "EXALAB Bridge"),
          version: String(data.version || ""),
          error: sanitizeExalabBridgeError(
            typeof data.error === "string" && data.error.trim() ? data.error : SESSION_EXPIRED_MESSAGE,
            pre.token
          ),
        };
      }
      const connected = Boolean(data.connected ?? data.ok);
      const sessionActive = data.sessionActive !== false && connected;
      if (!connected || !sessionActive) {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          connected,
          sessionActive,
          service: String(data.service || ""),
          version: String(data.version || ""),
          error: sanitizeExalabBridgeError(
            typeof data.error === "string" && data.error.trim()
              ? data.error
              : "El puente Exalab no reportó una sesión activa.",
            pre.token
          ),
        };
      }
      return {
        ok: true,
        connected: true,
        sessionActive: true,
        service: String(data.service || "EXALAB Bridge"),
        version: String(data.version || ""),
        sessionCheckedAt: String(data.sessionCheckedAt || ""),
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "EXALAB_ERROR", error: "Tiempo de espera agotado al verificar /api/exalab/health del puente Mac mini." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "EXALAB_ERROR", error: sanitizeExalabBridgeError(`No se pudo conectar al puente Exalab: ${msg}`, pre.token) };
    }
  }

  /** @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, rut: string, timeoutMs?: number }} opts */
  async function searchExalabBridgeExams({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    rut,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, EXALAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const cleanRut = normalizeExalabRutParam(rut);
    if (!cleanRut) return { ok: false, code: "EXALAB_ERROR", error: "RUT inválido para consultar Exalab." };

    try {
      const url = `${pre.cleanBase}/api/exalab/exams?rut=${encodeURIComponent(cleanRut)}`;
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        url,
        { method: "GET", headers: Http.buildBridgeHeaders(pre.token, { Accept: "application/json" }) },
        timeoutMs,
        DEFAULT_SEARCH_TIMEOUT_MS
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) return { ok: false, code: "EXALAB_ERROR", status: res.status, error: parsed.error };
      if (!res.ok) {
        return classifyHttpError(res.status, parsed.json, pre.token, "No se pudieron consultar los folios en el puente Exalab");
      }
      const payload = parsed.json;
      if (isSessionExpiredPayload(payload)) {
        return {
          ok: false,
          code: "EXALAB_SESSION_EXPIRED",
          connected: true,
          sessionActive: false,
          error: sanitizeExalabBridgeError(
            typeof payload.error === "string" && payload.error.trim() ? payload.error : SESSION_EXPIRED_MESSAGE,
            pre.token
          ),
        };
      }
      if (payload.ok === false || payload.success === false) {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: sanitizeExalabBridgeError(
            typeof payload.error === "string" && payload.error.trim()
              ? payload.error
              : "El puente Exalab rechazó la consulta de folios.",
            pre.token
          ),
        };
      }
      if (!Array.isArray(payload.data)) {
        return { ok: false, code: "EXALAB_ERROR", error: "Respuesta inesperada desde el puente Exalab (falta lista de folios)." };
      }
      /** @type {ExalabBridgeExamWire[]} */
      const exams = [];
      for (const item of payload.data) {
        const normalized = normalizeBridgeExam(item);
        if (!normalized) {
          return { ok: false, code: "EXALAB_ERROR", error: "El puente Exalab devolvió un folio incompleto o inválido." };
        }
        exams.push(normalized);
      }
      return { ok: true, rut: cleanRut, data: exams };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "EXALAB_ERROR", error: "La consulta de folios al puente Exalab tardó demasiado. Intenta nuevamente." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "EXALAB_ERROR", error: sanitizeExalabBridgeError(`Error al consultar puente Exalab: ${msg}`, pre.token) };
    }
  }

  /**
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   baseUrl?: string,
   *   token: string,
   *   source: string,
   *   id: string,
   *   rut: string,
   *   fileName?: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function fetchExalabBridgePdf({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    source,
    id,
    rut,
    fileName = "exalab.pdf",
    timeoutMs = DEFAULT_PDF_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, EXALAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const cleanRut = normalizeExalabRutParam(rut);
    const cleanId = String(id || "").trim();
    const cleanSource = String(source || "").trim();
    if (!cleanRut || !/^\d+$/.test(cleanId) || !cleanSource) {
      return { ok: false, code: "EXALAB_ERROR", error: "Parámetros de folio inválidos para descargar PDF desde el puente Exalab." };
    }

    try {
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        `${pre.cleanBase}/api/exalab/pdf`,
        {
          method: "POST",
          headers: Http.buildBridgeHeaders(pre.token, {
            "Content-Type": "application/json",
            Accept: "application/pdf, application/json",
          }),
          body: JSON.stringify({ source: cleanSource, id: cleanId, rut: cleanRut }),
        },
        timeoutMs,
        DEFAULT_PDF_TIMEOUT_MS
      );

      if (!res || !res.ok) {
        const parsed = res ? await parseJsonResponse(res, pre.token) : null;
        return classifyHttpError(
          res?.status || 0,
          parsed && parsed.ok ? parsed.json : null,
          pre.token,
          "No se pudo descargar el PDF desde el puente Exalab"
        );
      }

      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (contentType.includes("application/json")) {
        const parsed = await parseJsonResponse(res, pre.token);
        if (parsed.ok && isSessionExpiredPayload(parsed.json)) {
          return classifyHttpError(503, parsed.json, pre.token, SESSION_EXPIRED_MESSAGE);
        }
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: sanitizeExalabBridgeError(
            (parsed.ok && typeof parsed.json.error === "string" && parsed.json.error) ||
              "El puente Exalab no devolvió un archivo PDF válido.",
            pre.token
          ),
        };
      }

      const contentLength = Number(res.headers?.get?.("content-length") || 0);
      if (contentLength > EXALAB_BRIDGE_MAX_PDF_BYTES) {
        return { ok: false, code: "EXALAB_ERROR", error: "El PDF de Exalab supera el límite máximo permitido de 12 MiB." };
      }

      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) return { ok: false, code: "EXALAB_ERROR", error: "El puente Exalab devolvió un PDF vacío." };
      if (bytes.length > EXALAB_BRIDGE_MAX_PDF_BYTES) {
        return { ok: false, code: "EXALAB_ERROR", error: "El PDF de Exalab supera el límite máximo permitido de 12 MiB." };
      }
      if (!Http.hasPdfMagic(bytes, true)) {
        return { ok: false, code: "EXALAB_ERROR", error: "El puente Exalab no devolvió un PDF válido para este folio." };
      }

      return {
        ok: true,
        base64: Http.uint8ToBase64(bytes),
        mimeType: "application/pdf",
        fileName,
        size: bytes.length,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "EXALAB_ERROR", error: "La descarga del PDF desde el puente Exalab tardó demasiado. Intenta nuevamente." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "EXALAB_ERROR", error: sanitizeExalabBridgeError(`Error al descargar PDF Exalab: ${msg}`, pre.token) };
    }
  }

  const ALLOWED_SYNC_COOKIE_NAMES = new Set(["PHPSESSID", "cf_clearance"]);

  /**
   * Filters and validates Exalab session cookies before sending them to the personal Mac mini bridge.
   * Strictly allowlists `PHPSESSID` (mandatory) and optional `cf_clearance` for `exalab.saludoriente.cl`.
   * @param {unknown} rawCookies
   * @returns {Array<{ name: string, value: string, domain: string }>}
   */
  function sanitizeSyncCookies(rawCookies) {
    if (!Array.isArray(rawCookies)) return [];
    /** @type {Array<{ name: string, value: string, domain: string }>} */
    const out = [];
    for (const item of rawCookies) {
      if (!item || typeof item !== "object") continue;
      const rec = /** @type {Record<string, unknown>} */ (item);
      const name = String(rec.name || "").trim();
      const value = String(rec.value || "").trim();
      const domain = String(rec.domain || "exalab.saludoriente.cl").trim().replace(/^\./, "").toLowerCase();
      if (!ALLOWED_SYNC_COOKIE_NAMES.has(name) || !value || value.length > 4096) continue;
      if (domain !== "exalab.saludoriente.cl") continue;
      out.push({ name, value, domain: "exalab.saludoriente.cl" });
    }
    return out;
  }

  /** @param {string} msg @param {string} token @param {readonly { value: string }[]} cookies */
  function scrubSyncError(msg, token, cookies) {
    let clean = sanitizeExalabBridgeError(msg, token);
    for (const c of cookies) {
      if (c.value && c.value.length >= 6) {
        clean = clean.split(c.value).join("[REDACTED]");
      }
    }
    return clean;
  }

  /**
   * Pushes the clinician's freshly authenticated Exalab Chrome session (`PHPSESSID` + optional
   * `cf_clearance`) over HTTPS Bearer auth to `POST /api/exalab/session/sync` on the personal Mac mini.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   baseUrl?: string,
   *   token: string,
   *   cookies: ReadonlyArray<{ name: string, value: string, domain?: string }>,
   *   userAgent?: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function syncExalabBridgeSession({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    cookies,
    userAgent = "",
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, EXALAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const cleanCookies = sanitizeSyncCookies(cookies);
    if (!cleanCookies.some((c) => c.name === "PHPSESSID")) {
      return {
        ok: false,
        code: "EXALAB_NO_LOCAL_COOKIE",
        error: "Inicia sesión primero con ClaveÚnica en la pestaña de Exalab.",
      };
    }

    try {
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        `${pre.cleanBase}/api/exalab/session/sync`,
        {
          method: "POST",
          headers: Http.buildBridgeHeaders(pre.token, {
            Accept: "application/json",
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({
            cookies: cleanCookies,
            userAgent: String(userAgent || "").slice(0, 320),
          }),
        },
        timeoutMs,
        DEFAULT_HEALTH_TIMEOUT_MS
      );
      if (res.status === 404 || res.status === 405) {
        return {
          ok: false,
          code: "EXALAB_SYNC_UNSUPPORTED",
          status: res.status,
          error:
            "Tu puente Mac mini aún no tiene habilitada la ruta /api/exalab/session/sync.",
        };
      }
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          status: res.status,
          error: scrubSyncError(parsed.error, pre.token, cleanCookies),
        };
      }
      if (!res.ok) {
        const classified = classifyHttpError(
          res.status,
          parsed.json,
          pre.token,
          "No se pudo sincronizar la sesión de Exalab con el puente Mac mini"
        );
        return {
          ...classified,
          error: scrubSyncError(classified.error, pre.token, cleanCookies),
        };
      }
      const data = parsed.json;
      if (isSessionExpiredPayload(data) || data.ok !== true) {
        return {
          ok: false,
          code: "EXALAB_SESSION_EXPIRED",
          connected: data.connected !== false,
          sessionActive: false,
          error: scrubSyncError(
            typeof data.error === "string" && data.error.trim()
              ? data.error
              : "La cookie local de Exalab ya caducó. Ingresa nuevamente con ClaveÚnica.",
            pre.token,
            cleanCookies
          ),
        };
      }
      return {
        ok: true,
        connected: true,
        sessionActive: true,
        service: String(data.service || "EXALAB Bridge"),
        version: String(data.version || ""),
        sessionCheckedAt: String(data.sessionCheckedAt || new Date().toISOString()),
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "Tiempo de espera agotado al sincronizar la sesión con el puente Mac mini.",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: scrubSyncError(`Error al sincronizar sesión Exalab: ${msg}`, pre.token, cleanCookies),
      };
    }
  }

  return {
    DEFAULT_EXALAB_BRIDGE_BASE_URL,
    DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN,
    EXALAB_BRIDGE_MIN_TOKEN_LENGTH,
    EXALAB_BRIDGE_MAX_PDF_BYTES,
    normalizeExalabBridgeBaseUrl,
    getExalabBridgeOriginPattern,
    validateExalabBridgeToken,
    sanitizeExalabBridgeError,
    normalizeExalabRutParam,
    checkExalabBridgeHealth,
    searchExalabBridgeExams,
    fetchExalabBridgePdf,
    syncExalabBridgeSession,
  };
});
