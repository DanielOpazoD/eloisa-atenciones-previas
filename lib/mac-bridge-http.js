/**
 * Shared HTTP & security core for personal Mac Mini Express bridges (SYSLAB & Exalab).
 * Classic UMD module loaded before `lib/syslab.js` and `lib/exalab-bridge.js` by
 * `background.js` (importScripts), `sidepanel.html`, and Node unit tests.
 * Zero runtime dependencies, zero hardcoded tokens, zero explicit `any`.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  /** @type {{ EloisaMacBridgeHttp?: EloisaMacBridgeHttpApi }} */ (root).EloisaMacBridgeHttp = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const DEFAULT_MAC_BRIDGE_BASE_URL = "https://elm-rented-cinnamon.ngrok-free.dev";
  const DEFAULT_MAC_BRIDGE_ORIGIN_PATTERN = `${DEFAULT_MAC_BRIDGE_BASE_URL}/*`;
  const MAC_BRIDGE_MIN_TOKEN_LENGTH = 32;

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

  /**
   * Validates and normalizes a Mac Mini bridge base URL.
   * Accepts `https://...` or loopback `http://127.0.0.1[:port]` / `http://localhost[:port]`.
   * @param {unknown} rawUrl
   * @returns {string | null}
   */
  function normalizeBridgeBaseUrl(rawUrl) {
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
  function getBridgeOriginPattern(baseUrl) {
    const normalized = normalizeBridgeBaseUrl(baseUrl || DEFAULT_MAC_BRIDGE_BASE_URL);
    if (!normalized) return null;
    try {
      const u = new URL(normalized);
      return `${u.origin}/*`;
    } catch {
      return null;
    }
  }

  /**
   * @param {unknown} rawToken
   * @param {{ missingError?: string, shortError?: string }} [opts]
   * @returns {{ ok: boolean, token: string, error?: string }}
   */
  function validateBridgeToken(rawToken, { missingError, shortError } = {}) {
    const token = String(rawToken || "").trim();
    if (!token) {
      return {
        ok: false,
        token: "",
        error: missingError || "Falta configurar el token del puente Mac mini.",
      };
    }
    if (token.length < MAC_BRIDGE_MIN_TOKEN_LENGTH) {
      return {
        ok: false,
        token: "",
        error:
          shortError ||
          `El token del puente debe tener al menos ${MAC_BRIDGE_MIN_TOKEN_LENGTH} caracteres.`,
      };
    }
    return { ok: true, token };
  }

  /**
   * Scrubs any occurrence of the Bearer token from error strings before returning to UI/logs.
   * @param {unknown} message
   * @param {string} [token]
   * @param {string} [fallback]
   */
  function sanitizeBridgeError(
    message,
    token = "",
    fallback = "Error al comunicarse con el puente Mac mini."
  ) {
    let out = String(message || fallback).trim();
    const secret = String(token || "").trim();
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[TOKEN_REDACTADO]");
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [TOKEN_REDACTADO]");
    return out;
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
   * @param {number} [defaultTimeoutMs]
   */
  async function timedBridgeFetch(fetchImpl, url, init, timeoutMs, defaultTimeoutMs = 35000) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const ms = Math.max(4000, Number(timeoutMs) || defaultTimeoutMs);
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
   * @param {{ htmlError?: string, invalidJsonError?: string }} [opts]
   * @returns {Promise<{ ok: true, json: Record<string, unknown> } | { ok: false, isHtml: boolean, error: string }>}
   */
  async function parseBridgeJsonResponse(res, token, { htmlError, invalidJsonError } = {}) {
    const contentType = String(res.headers?.get?.("content-type") || "");
    const rawText = typeof res.text === "function" ? await res.text() : "";
    if (looksLikeHtmlInterstitial(contentType, rawText)) {
      return {
        ok: false,
        isHtml: true,
        error:
          htmlError ||
          "El túnel devolvió HTML en lugar de JSON. Verifica que el Mac Mini y el túnel ngrok estén activos.",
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
        error: sanitizeBridgeError(
          invalidJsonError || "Respuesta JSON inválida desde el puente Mac mini.",
          token
        ),
      };
    }
  }

  /**
   * @param {typeof fetch | null | undefined} fetchImpl
   * @param {unknown} baseUrl
   * @param {unknown} token
   * @param {{
   *   errorCode: string,
   *   invalidConfigCode: string,
   *   invalidUrlError: string,
   *   missingTokenError: string,
   *   shortTokenError: string,
   * }} opts
   * @returns {{ ok: true, fetchFn: typeof fetch, cleanBase: string, token: string } | { ok: false, errorRes: Record<string, unknown> }}
   */
  function validateBridgeTransportArgs(fetchImpl, baseUrl, token, opts) {
    if (typeof fetchImpl !== "function") {
      return {
        ok: false,
        errorRes: { ok: false, code: opts.errorCode, error: "Fetch no disponible." },
      };
    }
    const cleanBase = normalizeBridgeBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        errorRes: {
          ok: false,
          code: opts.invalidConfigCode,
          error: opts.invalidUrlError,
        },
      };
    }
    const tok = validateBridgeToken(token, {
      missingError: opts.missingTokenError,
      shortError: opts.shortTokenError,
    });
    if (!tok.ok) {
      return {
        ok: false,
        errorRes: { ok: false, code: opts.invalidConfigCode, error: tok.error },
      };
    }
    return { ok: true, fetchFn: fetchImpl, cleanBase, token: tok.token };
  }

  /** @param {Uint8Array} bytes @param {boolean} [requireDash] */
  function hasPdfMagic(bytes, requireDash = false) {
    if (!(bytes instanceof Uint8Array) || bytes.length < (requireDash ? 5 : 4)) return false;
    const baseOk =
      bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
    return requireDash ? baseOk && bytes[4] === 0x2d : baseOk;
  }

  return {
    DEFAULT_MAC_BRIDGE_BASE_URL,
    DEFAULT_MAC_BRIDGE_ORIGIN_PATTERN,
    MAC_BRIDGE_MIN_TOKEN_LENGTH,
    uint8ToBase64,
    normalizeBridgeBaseUrl,
    getBridgeOriginPattern,
    validateBridgeToken,
    sanitizeBridgeError,
    buildBridgeHeaders,
    timedBridgeFetch,
    looksLikeHtmlInterstitial,
    parseBridgeJsonResponse,
    validateBridgeTransportArgs,
    hasPdfMagic,
  };
});
