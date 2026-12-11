/**
 * Shared classic-script transport, RUN validation, PDF magic check, and secret-scrubbing
 * primitives for Rayen external portal engines (`lib/fichamedico*.js` and `lib/urgencia*.js`).
 * UMD module loaded in `background.js` before `lib/fichamedico-auth.js` and `lib/urgencia-auth.js`,
 * and directly via `require("./rayen-portal-http.js")` in Node unit tests.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  /** @type {{ EloisaRayenPortalHttp?: EloisaRayenPortalHttpApi }} */ (root).EloisaRayenPortalHttp = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const DEFAULT_PORTAL_TIMEOUT_MS = 25000;

  /** @param {unknown} value @returns {Record<string, unknown>} */
  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? /** @type {Record<string, unknown>} */ (value)
      : {};
  }

  /** @param {unknown} value @returns {boolean} */
  function isNumericId(value) {
    return /^\d+$/.test(String(value == null ? "" : value).trim());
  }

  /** @param {unknown} value @returns {boolean} */
  function positiveId(value) {
    return /^[1-9]\d*$/.test(String(value == null ? "" : value).trim());
  }

  /** @param {unknown} left @param {unknown} right @returns {boolean} */
  function sameId(left, right) {
    return positiveId(left) && String(left).trim() === String(right).trim();
  }

  /** @param {unknown} raw @returns {string} */
  function normalizeRun(raw) {
    return String(raw == null ? "" : raw)
      .toUpperCase()
      .replace(/[.\s-]/g, "");
  }

  /** @param {string} body @returns {string} */
  function runVerifier(body) {
    let sum = 0;
    let factor = 2;
    for (let i = body.length - 1; i >= 0; i -= 1) {
      sum += Number(body[i]) * factor;
      factor = factor === 7 ? 2 : factor + 1;
    }
    const rest = 11 - (sum % 11);
    return rest === 11 ? "0" : rest === 10 ? "K" : String(rest);
  }

  /** @param {unknown} raw @returns {boolean} */
  function isValidChileanRun(raw) {
    const clean = normalizeRun(raw);
    return /^[0-9]{6,8}[0-9K]$/.test(clean) && runVerifier(clean.slice(0, -1)) === clean.slice(-1);
  }

  /** @param {Uint8Array} bytes @returns {boolean} */
  function hasPdfMagicHeader(bytes) {
    return (
      bytes instanceof Uint8Array &&
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  /** @param {Uint8Array} bytes @returns {string} */
  function uint8ToBase64(bytes) {
    if (typeof btoa !== "function" && typeof Buffer === "function") {
      return Buffer.from(bytes).toString("base64");
    }
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const slice = bytes.subarray(i, i + chunkSize);
      let part = "";
      for (let j = 0; j < slice.length; j += 1) {
        part += String.fromCharCode(slice[j]);
      }
      binary += part;
    }
    return btoa(binary);
  }

  /**
   * Scrubs explicit secrets and known Rayen auth tokens (`HSP`, `SDX-TICKET`, `Bearer`)
   * from error messages before returning them to UI or logs.
   * @param {unknown} rawMsg
   * @param {string} fallback
   * @param {readonly (string | null | undefined)[]} [secrets]
   */
  function scrubPortalError(rawMsg, fallback, secrets = []) {
    let text = String(rawMsg || fallback).replace(/\s+/g, " ").trim();
    for (const secret of secrets) {
      const s = String(secret || "");
      if (s.length >= 4) text = text.split(s).join("[REDACTED]");
    }
    text = text.replace(/\bHSP\s+[A-Za-z0-9._~+/=-]{8,}/gi, "HSP [REDACTED]");
    text = text.replace(/\bSDX-TICKET\s+[A-Za-z0-9._~+/=-]{8,}/gi, "SDX-TICKET [REDACTED]");
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
    return text.slice(0, 260);
  }

  /**
   * Executes a `fetch` call with an `AbortController` ceiling and `cache: "no-store"`.
   * @param {typeof fetch} fetchImpl
   * @param {string} safeUrl
   * @param {RequestInit} [init]
   * @param {number} [timeoutMs]
   */
  async function timedAbortFetch(
    fetchImpl,
    safeUrl,
    init = {},
    timeoutMs = DEFAULT_PORTAL_TIMEOUT_MS
  ) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(
          () => controller.abort(),
          Math.max(4000, Number(timeoutMs) || DEFAULT_PORTAL_TIMEOUT_MS)
        )
      : null;
    try {
      return await fetchImpl(safeUrl, {
        cache: "no-store",
        ...init,
        signal: controller ? controller.signal : init.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    DEFAULT_PORTAL_TIMEOUT_MS,
    asRecord,
    isNumericId,
    positiveId,
    sameId,
    normalizeRun,
    isValidChileanRun,
    hasPdfMagicHeader,
    uint8ToBase64,
    scrubPortalError,
    timedAbortFetch,
  };
});
