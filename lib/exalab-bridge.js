/**
 * Exalab Mac Mini Bridge transport engine (Express bridge + ngrok HTTPS tunnel).
 * Classic UMD module loaded by background.js (importScripts), sidepanel.html, and
 * Node unit tests — zero runtime dependencies, zero hardcoded tokens, zero explicit `any`.
 *
 * Security & clinical identity invariants (hueso):
 *  - Every request carries `Authorization: Bearer <token>` and `ngrok-skip-browser-warning: true`
 *    with `credentials: "omit"` so browser cookies are never leaked to the tunnel.
 *  - The Bearer token (`EXALAB_EXTENSION_TOKEN`, min 32 chars) is scrubbed from every error.
 *  - Base URLs allow only `https://...` or local loopback `http://127.0.0.1` / `http://localhost`
 *    with zero embedded credentials, query strings, or hashes.
 *  - Distinguishes bridge Bearer auth failures (`401`/`403` -> `EXALAB_AUTH_ERROR`) from an
 *    expired ClaveÚnica session on the Mac Mini (`EXALAB_SESSION_EXPIRED`).
 *  - `POST /api/exalab/pdf` enforces `<= 12 MiB` and validates `%PDF` header / `application/pdf`;
 *    the Side Panel still runs local `verifyExalabPdfRut` on every downloaded PDF before display.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  /** @type {{ EloisaExalabBridge?: EloisaExalabBridgeApi }} */ (root).EloisaExalabBridge = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const DEFAULT_EXALAB_BRIDGE_BASE_URL = "https://elm-rented-cinnamon.ngrok-free.dev";
  const DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN = `${DEFAULT_EXALAB_BRIDGE_BASE_URL}/*`;
  const EXALAB_BRIDGE_MIN_TOKEN_LENGTH = 32;
  const EXALAB_BRIDGE_MAX_PDF_BYTES = 12 * 1024 * 1024;
  const DEFAULT_HEALTH_TIMEOUT_MS = 15000;
  const DEFAULT_SEARCH_TIMEOUT_MS = 35000;
  const DEFAULT_PDF_TIMEOUT_MS = 55000;

  /** @param {Uint8Array} bytes */
  function uint8ToBase64(bytes) {
    if (typeof btoa !== "function" && typeof Buffer === "function") {
      return Buffer.from(bytes).toString("base64");
    }
    const CHUNK = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const slice = bytes.subarray(i, i + CHUNK);
      let part = "";
      for (let j = 0; j < slice.length; j += 1) {
        part += String.fromCharCode(slice[j]);
      }
      binary += part;
    }
    return btoa(binary);
  }

  /** @param {unknown} rawUrl @returns {string | null} */
  function normalizeExalabBridgeBaseUrl(rawUrl) {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
      const isHttps = parsed.protocol === "https:";
      const isLoopbackHttp =
        parsed.protocol === "http:" &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
      if (!isHttps && !isLoopbackHttp) return null;
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (cleanPath && cleanPath !== "/") return `${parsed.origin}${cleanPath}`;
      return parsed.origin;
    } catch {
      return null;
    }
  }

  /** @param {unknown} [baseUrl] @returns {string | null} */
  function getExalabBridgeOriginPattern(baseUrl) {
    const normalized = normalizeExalabBridgeBaseUrl(baseUrl || DEFAULT_EXALAB_BRIDGE_BASE_URL);
    if (!normalized) return null;
    try {
      const u = new URL(normalized);
      return `${u.origin}/*`;
    } catch {
      return null;
    }
  }

  /** @param {unknown} rawToken @returns {{ ok: boolean, token: string, error?: string }} */
  function validateExalabBridgeToken(rawToken) {
    const token = String(rawToken || "").trim();
    if (!token) {
      return {
        ok: false,
        token: "",
        error: "Falta configurar el token del puente Exalab (EXALAB_EXTENSION_TOKEN).",
      };
    }
    if (token.length < EXALAB_BRIDGE_MIN_TOKEN_LENGTH) {
      return {
        ok: false,
        token: "",
        error: `El token del puente Exalab debe tener al menos ${EXALAB_BRIDGE_MIN_TOKEN_LENGTH} caracteres.`,
      };
    }
    return { ok: true, token };
  }

  /** @param {unknown} message @param {string} [token] */
  function sanitizeExalabBridgeError(message, token = "") {
    let out = String(message || "Error al comunicarse con el puente Exalab.").trim();
    const secret = String(token || "").trim();
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[TOKEN_REDACTADO]");
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [TOKEN_REDACTADO]");
    return out;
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

  /** @param {string} token @param {Record<string, string>} [extra] */
  function buildBridgeHeaders(token, extra = {}) {
    return {
      Authorization: `Bearer ${token}`,
      "ngrok-skip-browser-warning": "true",
      ...extra,
    };
  }

  /**
   * @param {typeof fetch} fetchImpl
   * @param {string} url
   * @param {RequestInit} init
   * @param {number} timeoutMs
   */
  async function timedFetch(fetchImpl, url, init, timeoutMs) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const ms = Math.max(4000, Number(timeoutMs) || DEFAULT_SEARCH_TIMEOUT_MS);
    const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
    try {
      return await fetchImpl(url, {
        credentials: "omit",
        cache: "no-store",
        ...init,
        signal: controller ? controller.signal : init?.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** @param {unknown} contentType @param {unknown} bodyText */
  function looksLikeHtmlInterstitial(contentType, bodyText) {
    const ct = String(contentType || "").toLowerCase();
    const head = String(bodyText || "").trim().slice(0, 200).toLowerCase();
    return ct.includes("text/html") || head.startsWith("<!doctype html") || head.startsWith("<html");
  }

  /**
   * @param {Response} res
   * @param {string} token
   * @returns {Promise<{ ok: true, json: Record<string, unknown> } | { ok: false, isHtml: boolean, error: string }>}
   */
  async function parseJsonResponse(res, token) {
    const contentType = String(res.headers?.get?.("content-type") || "");
    const rawText = typeof res.text === "function" ? await res.text() : "";
    if (looksLikeHtmlInterstitial(contentType, rawText)) {
      return {
        ok: false,
        isHtml: true,
        error:
          "El túnel devolvió HTML en lugar de JSON. Verifica que el Mac mini y el túnel ngrok estén activos.",
      };
    }
    if (!rawText.trim()) {
      return { ok: true, json: {} };
    }
    try {
      const parsed = JSON.parse(rawText);
      const record =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? /** @type {Record<string, unknown>} */ (parsed)
          : {};
      return { ok: true, json: record };
    } catch {
      return {
        ok: false,
        isHtml: false,
        error: sanitizeExalabBridgeError("Respuesta JSON inválida desde el puente Exalab.", token),
      };
    }
  }

  /** @param {Record<string, unknown> | null | undefined} json */
  function isSessionExpiredPayload(json) {
    if (!json || typeof json !== "object") return false;
    if (json.code === "EXALAB_SESSION_EXPIRED") return true;
    if (json.sessionActive === false) return true;
    return false;
  }

  const SESSION_EXPIRED_MESSAGE =
    "Sesión de Exalab expirada en el puente Mac mini. Renueva el ingreso con ClaveÚnica en el Mac mini y vuelve a intentar.";

  /**
   * @param {number} status
   * @param {Record<string, unknown> | null} json
   * @param {string} token
   * @param {string} fallbackMsg
   */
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

  /**
   * @param {typeof fetch | null | undefined} fetchImpl
   * @param {unknown} baseUrl
   * @param {unknown} token
   * @returns {{ ok: true, fetchFn: typeof fetch, cleanBase: string, token: string } | { ok: false, errorRes: Record<string, unknown> }}
   */
  function validateTransportArgs(fetchImpl, baseUrl, token) {
    if (typeof fetchImpl !== "function") {
      return {
        ok: false,
        errorRes: { ok: false, code: "EXALAB_ERROR", error: "Fetch no disponible." },
      };
    }
    const cleanBase = normalizeExalabBridgeBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        errorRes: {
          ok: false,
          code: "EXALAB_INVALID_CONFIG",
          error: "URL del puente Exalab inválida. Debe ser HTTPS (o localhost/127.0.0.1).",
        },
      };
    }
    const tok = validateExalabBridgeToken(token);
    if (!tok.ok) {
      return {
        ok: false,
        errorRes: { ok: false, code: "EXALAB_INVALID_CONFIG", error: tok.error },
      };
    }
    return { ok: true, fetchFn: fetchImpl, cleanBase, token: tok.token };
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

  /**
   * Checks `GET /api/exalab/health` on the Mac Mini bridge.
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, timeoutMs?: number }} opts
   */
  async function checkExalabBridgeHealth({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;

    try {
      const res = await timedFetch(
        pre.fetchFn,
        `${pre.cleanBase}/api/exalab/health`,
        {
          method: "GET",
          headers: buildBridgeHeaders(pre.token, { Accept: "application/json" }),
        },
        timeoutMs
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) {
        return { ok: false, code: "EXALAB_ERROR", status: res.status, error: parsed.error };
      }
      if (!res.ok) {
        return classifyHttpError(
          res.status,
          parsed.json,
          pre.token,
          "No se pudo verificar el estado del puente Exalab"
        );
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
            typeof data.error === "string" && data.error.trim()
              ? data.error
              : SESSION_EXPIRED_MESSAGE,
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
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "Tiempo de espera agotado al verificar /api/exalab/health del puente Mac mini.",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: sanitizeExalabBridgeError(`No se pudo conectar al puente Exalab: ${msg}`, pre.token),
      };
    }
  }

  /**
   * Lists Exalab folios via `GET /api/exalab/exams?rut=12345678-5`.
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, rut: string, timeoutMs?: number }} opts
   */
  async function searchExalabBridgeExams({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL,
    token,
    rut,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const cleanRut = normalizeExalabRutParam(rut);
    if (!cleanRut) {
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: "RUT inválido para consultar Exalab.",
      };
    }

    try {
      const url = `${pre.cleanBase}/api/exalab/exams?rut=${encodeURIComponent(cleanRut)}`;
      const res = await timedFetch(
        pre.fetchFn,
        url,
        {
          method: "GET",
          headers: buildBridgeHeaders(pre.token, { Accept: "application/json" }),
        },
        timeoutMs
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) {
        return { ok: false, code: "EXALAB_ERROR", status: res.status, error: parsed.error };
      }
      if (!res.ok) {
        return classifyHttpError(
          res.status,
          parsed.json,
          pre.token,
          "No se pudieron consultar los folios en el puente Exalab"
        );
      }
      const payload = parsed.json;
      if (isSessionExpiredPayload(payload)) {
        return {
          ok: false,
          code: "EXALAB_SESSION_EXPIRED",
          connected: true,
          sessionActive: false,
          error: sanitizeExalabBridgeError(
            typeof payload.error === "string" && payload.error.trim()
              ? payload.error
              : SESSION_EXPIRED_MESSAGE,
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
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "Respuesta inesperada desde el puente Exalab (falta lista de folios).",
        };
      }
      /** @type {ExalabBridgeExamWire[]} */
      const exams = [];
      for (const item of payload.data) {
        const normalized = normalizeBridgeExam(item);
        if (!normalized) {
          return {
            ok: false,
            code: "EXALAB_ERROR",
            error: "El puente Exalab devolvió un folio incompleto o inválido.",
          };
        }
        exams.push(normalized);
      }
      return {
        ok: true,
        rut: cleanRut,
        data: exams,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "La consulta de folios al puente Exalab tardó demasiado. Intenta nuevamente.",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: sanitizeExalabBridgeError(`Error al consultar puente Exalab: ${msg}`, pre.token),
      };
    }
  }

  /**
   * Downloads an official Exalab PDF via `POST /api/exalab/pdf` (max 12 MiB).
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
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const cleanRut = normalizeExalabRutParam(rut);
    const cleanId = String(id || "").trim();
    const cleanSource = String(source || "").trim();
    if (!cleanRut || !/^\d+$/.test(cleanId) || !cleanSource) {
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: "Parámetros de folio inválidos para descargar PDF desde el puente Exalab.",
      };
    }

    try {
      const res = await timedFetch(
        pre.fetchFn,
        `${pre.cleanBase}/api/exalab/pdf`,
        {
          method: "POST",
          headers: buildBridgeHeaders(pre.token, {
            "Content-Type": "application/json",
            Accept: "application/pdf, application/json",
          }),
          body: JSON.stringify({ source: cleanSource, id: cleanId, rut: cleanRut }),
        },
        timeoutMs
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
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "El PDF de Exalab supera el límite máximo permitido de 12 MiB.",
        };
      }

      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) {
        return { ok: false, code: "EXALAB_ERROR", error: "El puente Exalab devolvió un PDF vacío." };
      }
      if (bytes.length > EXALAB_BRIDGE_MAX_PDF_BYTES) {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "El PDF de Exalab supera el límite máximo permitido de 12 MiB.",
        };
      }

      const hasPdfMagic =
        bytes.length >= 5 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46 &&
        bytes[4] === 0x2d;

      if (!hasPdfMagic) {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "El puente Exalab no devolvió un PDF válido para este folio.",
        };
      }

      return {
        ok: true,
        base64: uint8ToBase64(bytes),
        mimeType: "application/pdf",
        fileName,
        size: bytes.length,
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return {
          ok: false,
          code: "EXALAB_ERROR",
          error: "La descarga del PDF desde el puente Exalab tardó demasiado. Intenta nuevamente.",
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: "EXALAB_ERROR",
        error: sanitizeExalabBridgeError(`Error al descargar PDF Exalab: ${msg}`, pre.token),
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
  };
});
