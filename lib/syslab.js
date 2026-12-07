/**
 * SYSLAB Laboratory Bridge integration engine (Mac Mini Express bridge + ngrok HTTPS tunnel).
 * UMD module loaded by background.js (importScripts), sidepanel.html, and Node unit tests —
 * zero runtime dependencies, zero hardcoded tokens.
 *
 * Security & clinical identity invariants (hueso):
 *  - Every request carries `Authorization: Bearer <token>` and `ngrok-skip-browser-warning: true`
 *    with `credentials: "omit"` so browser cookies are never leaked to the tunnel.
 *  - The Bearer token (`SYSLAB_EXTENSION_TOKEN`, min 32 chars) is scrubbed from every returned
 *    error message before crossing back to UI/logs.
 *  - Base URLs are strictly validated (HTTPS or local loopback `127.0.0.1`/`localhost` only,
 *    zero embedded credentials/query/hash).
 *  - `POST /api/exams/details` executes sequentially in bounded chunks of <= 3 distinct opaque
 *    `data[].link` tokens and asserts batch accounting (`data` + `omittedUrls`) so partial or
 *    inconsistent batches are never displayed as complete results.
 *  - `GET /api/exams/pdf` enforces `<= 4 MiB` and validates `%PDF` header / `application/pdf`.
 *  - Blood vs urine/other-fluid specimens are classified explicitly so urine analytes never
 *    collide with systemic blood rows (except RAC & RPC ratios).
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaSyslab = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const DEFAULT_SYSLAB_BASE_URL = "https://elm-rented-cinnamon.ngrok-free.dev";
  const DEFAULT_SYSLAB_ORIGIN_PATTERN = `${DEFAULT_SYSLAB_BASE_URL}/*`;
  const SYSLAB_MIN_TOKEN_LENGTH = 32;
  const SYSLAB_DETAILS_MAX_BATCH = 3;
  const SYSLAB_MAX_PDF_BYTES = 4 * 1024 * 1024;
  const DEFAULT_HEALTH_TIMEOUT_MS = 15000;
  const DEFAULT_SEARCH_TIMEOUT_MS = 35000;
  const DEFAULT_DETAILS_TIMEOUT_MS = 55000;
  const DEFAULT_PDF_TIMEOUT_MS = 65000;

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
   * Validates and normalizes the SYSLAB bridge base URL.
   * Accepts `https://...` or local loopback `http://127.0.0.1[:port]` / `http://localhost[:port]`.
   * @param {any} rawUrl
   */
  function normalizeSyslabBaseUrl(rawUrl) {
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

  /** @param {any} baseUrl */
  function getSyslabOriginPattern(baseUrl) {
    const normalized = normalizeSyslabBaseUrl(baseUrl || DEFAULT_SYSLAB_BASE_URL);
    if (!normalized) return null;
    try {
      const u = new URL(normalized);
      return `${u.origin}/*`;
    } catch {
      return null;
    }
  }

  /** @param {any} rawToken */
  function validateSyslabToken(rawToken) {
    const token = String(rawToken || "").trim();
    if (!token) {
      return {
        ok: false,
        token: "",
        error: "Falta configurar el token del puente SYSLAB (SYSLAB_EXTENSION_TOKEN).",
      };
    }
    if (token.length < SYSLAB_MIN_TOKEN_LENGTH) {
      return {
        ok: false,
        token: "",
        error: `El token SYSLAB debe tener al menos ${SYSLAB_MIN_TOKEN_LENGTH} caracteres.`,
      };
    }
    return { ok: true, token };
  }

  /**
   * Scrubs any occurrence of the Bearer token from error strings before returning to UI/logs.
   * @param {any} message @param {string} [token]
   */
  function sanitizeSyslabError(message, token = "") {
    let out = String(message || "Error al comunicarse con el puente SYSLAB.").trim();
    const secret = String(token || "").trim();
    if (secret && secret.length >= 6) {
      out = out.split(secret).join("[TOKEN_REDACTADO]");
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [TOKEN_REDACTADO]");
    return out;
  }

  /**
   * Extracts the numeric RUT body (5–9 digits, NO check digit, NO dots, NO hyphen)
   * from a full Chilean RUT+DV string supplied by Eloísa (`"15.234.567-8"` or `"152345678"` or `"9876543K"`).
   * @param {any} fullRut
   */
  function extractRutBodyForSyslab(fullRut) {
    const raw = String(fullRut || "").trim().toUpperCase();
    if (!raw) return "";
    if (raw.includes("-")) {
      const left = raw.split("-")[0].replace(/\D/g, "");
      return /^\d{5,9}$/.test(left) ? left : "";
    }
    const compact = raw.replace(/[^0-9K]/g, "");
    if (!/^\d{5,9}[0-9K]$/.test(compact)) return "";
    return compact.slice(0, -1);
  }

  /**
   * Normalizes a RUT parameter passed to `GET /api/exams?rut=...`:
   *  - Accepts an already-stripped 5–9 digit body (`"12345678"`).
   *  - Also strips hyphenated (`"12.345.678-5"`) or K-suffixed (`"9876543K"`) strings safely.
   * @param {any} rut
   */
  function normalizeSyslabRutBody(rut) {
    const raw = String(rut || "").trim().toUpperCase();
    if (!raw) return "";
    if (raw.includes("-")) {
      const left = raw.split("-")[0].replace(/\D/g, "");
      return /^\d{5,9}$/.test(left) ? left : "";
    }
    if (/^[\d.\s]+K$/.test(raw)) {
      const digits = raw.replace(/\D/g, "");
      return /^\d{5,9}$/.test(digits) ? digits : "";
    }
    const digitsOnly = raw.replace(/\./g, "").replace(/\s+/g, "");
    return /^\d{5,9}$/.test(digitsOnly) ? digitsOnly : "";
  }

  /** @param {string} token @param {Record<string, string>} [extra] */
  function buildSyslabHeaders(token, extra = {}) {
    return {
      Authorization: `Bearer ${token}`,
      "ngrok-skip-browser-warning": "true",
      ...extra,
    };
  }

  /** @param {any} fetchImpl @param {string} url @param {Record<string, any>} init @param {number} timeoutMs */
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

  /** @param {any} contentType @param {any} bodyText */
  function looksLikeHtmlInterstitial(contentType, bodyText) {
    const ct = String(contentType || "").toLowerCase();
    const head = String(bodyText || "").trim().slice(0, 200).toLowerCase();
    return ct.includes("text/html") || head.startsWith("<!doctype html") || head.startsWith("<html");
  }

  /** @param {any} res @param {string} token */
  async function parseJsonResponse(res, token) {
    const contentType = String(res.headers?.get?.("content-type") || "");
    const rawText = typeof res.text === "function" ? await res.text() : "";
    if (looksLikeHtmlInterstitial(contentType, rawText)) {
      return {
        ok: false,
        isHtml: true,
        error:
          "El túnel devolvió HTML en lugar de JSON. Verifica que el Mac Mini y el túnel ngrok estén activos.",
      };
    }
    if (!rawText.trim()) {
      return { ok: true, json: {} };
    }
    try {
      return { ok: true, json: JSON.parse(rawText) };
    } catch {
      return {
        ok: false,
        isHtml: false,
        error: sanitizeSyslabError("Respuesta JSON inválida desde el puente SYSLAB.", token),
      };
    }
  }

  /** @param {number} status @param {any} json @param {string} token @param {string} fallbackMsg */
  function classifyHttpError(status, json, token, fallbackMsg) {
    const serverMsg = json && typeof json.error === "string" ? json.error.trim() : "";
    if (status === 401 || status === 403) {
      return {
        ok: false,
        code: "SYSLAB_AUTH_ERROR",
        status,
        error: sanitizeSyslabError(
          serverMsg ||
            "Token SYSLAB rechazado o revocado (HTTP 401). Verifica SYSLAB_EXTENSION_TOKEN en Config.",
          token
        ),
      };
    }
    if (status === 503) {
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        status,
        connected: false,
        error: sanitizeSyslabError(
          serverMsg || "El puente SYSLAB está activo pero sin conexión al portal de laboratorio (503).",
          token
        ),
      };
    }
    return {
      ok: false,
      code: "SYSLAB_ERROR",
      status,
      error: sanitizeSyslabError(serverMsg || `${fallbackMsg} (HTTP ${status || "error"}).`, token),
    };
  }

  /** @param {any} raw */
  function normalizeFinding(raw) {
    if (!raw || typeof raw !== "object") return null;
    /** @type {{ section: string, analysis: string, result: string, unit: string, refValue: string, qualitative?: boolean }} */
    const finding = {
      section: String(raw.section || "").trim(),
      analysis: String(raw.analysis || "").trim(),
      result: String(raw.result ?? "").trim(),
      unit: String(raw.unit || "").trim(),
      refValue: String(raw.refValue || "").trim(),
    };
    if (raw.qualitative === true) {
      finding.qualitative = true;
    }
    if (!finding.analysis && !finding.result) return null;
    return finding;
  }

  /** @param {any} raw */
  function normalizeOrder(raw) {
    if (!raw || typeof raw !== "object") return null;
    const link = String(raw.link || "").trim();
    const id = String(raw.id || link || "").trim();
    if (!id && !link) return null;
    return {
      id,
      link,
      date: String(raw.date || "").trim(),
      time: String(raw.time || "").trim(),
      patientName: String(raw.patientName || "").trim(),
      origin: String(raw.origin || "").trim(),
      exams: Array.isArray(raw.exams)
        ? raw.exams.map((/** @type {any} */ x) => String(x || "").trim()).filter(Boolean)
        : [],
      validationSignature: String(raw.validationSignature || "").trim(),
    };
  }

  /** @param {any} order */
  function orderKey(order) {
    return String(order?.link || order?.id || "");
  }

  /**
   * @param {any} fetchImpl @param {any} baseUrl @param {any} token
   * @returns {{ ok: true, cleanBase: string, token: string } | { ok: false, errorRes: any }}
   */
  function validateTransportArgs(fetchImpl, baseUrl, token) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, errorRes: { ok: false, code: "SYSLAB_ERROR", error: "Fetch no disponible." } };
    }
    const cleanBase = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        errorRes: {
          ok: false,
          code: "SYSLAB_INVALID_CONFIG",
          error: "URL del puente SYSLAB inválida. Debe ser HTTPS (o localhost/127.0.0.1).",
        },
      };
    }
    const tok = validateSyslabToken(token);
    if (!tok.ok) {
      return {
        ok: false,
        errorRes: { ok: false, code: "SYSLAB_INVALID_CONFIG", error: tok.error },
      };
    }
    return { ok: true, cleanBase, token: tok.token };
  }

  /**
   * Checks `GET /health` on the Mac Mini SYSLAB bridge.
   * @param {{ fetchImpl?: any, baseUrl?: string, token: string, timeoutMs?: number }} opts
   */
  async function checkSyslabHealth({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const { cleanBase } = pre;
    const tok = { token: pre.token };

    try {
      const res = await timedFetch(
        fetchImpl,
        `${cleanBase}/health`,
        {
          method: "GET",
          headers: buildSyslabHeaders(tok.token, { Accept: "application/json" }),
        },
        timeoutMs
      );
      const parsed = await parseJsonResponse(res, tok.token);
      if (!parsed.ok) {
        return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
      }
      if (!res.ok) {
        return classifyHttpError(
          res.status,
          parsed.json,
          tok.token,
          "No se pudo verificar el estado del puente SYSLAB"
        );
      }
      const data = parsed.json || {};
      const connected = Boolean(data.connected);
      if (!connected) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          connected: false,
          service: String(data.service || ""),
          version: String(data.version || ""),
          error: sanitizeSyslabError(
            data.error || "El puente SYSLAB respondió connected: false.",
            tok.token
          ),
        };
      }
      return {
        ok: true,
        connected: true,
        service: String(data.service || "SYSLAB Bridge"),
        version: String(data.version || ""),
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "Tiempo de espera agotado al verificar /health del puente SYSLAB.",
        };
      }
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: sanitizeSyslabError(
          `No se pudo conectar al puente SYSLAB: ${err && err.message ? err.message : err}`,
          tok.token
        ),
      };
    }
  }

  /**
   * Lists patient exam orders via `GET /api/exams?rut=<5-9 digit body>`.
   * @param {{ fetchImpl?: any, baseUrl?: string, token: string, rut: string, timeoutMs?: number }} opts
   */
  async function searchSyslabExams({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    rut,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const { cleanBase } = pre;
    const tok = { token: pre.token };
    const rutBody = normalizeSyslabRutBody(rut);
    if (!rutBody) {
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: "RUT inválido para SYSLAB (se requieren 5 a 9 dígitos sin DV, puntos ni guion).",
      };
    }

    try {
      const url = `${cleanBase}/api/exams?rut=${encodeURIComponent(rutBody)}`;
      const res = await timedFetch(
        fetchImpl,
        url,
        {
          method: "GET",
          headers: buildSyslabHeaders(tok.token, { Accept: "application/json" }),
        },
        timeoutMs
      );
      const parsed = await parseJsonResponse(res, tok.token);
      if (!parsed.ok) {
        return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
      }
      if (!res.ok) {
        return classifyHttpError(
          res.status,
          parsed.json,
          tok.token,
          "No se pudieron consultar los exámenes en SYSLAB"
        );
      }
      const payload = parsed.json || {};
      if (payload.success === false) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: sanitizeSyslabError(
            payload.error || "SYSLAB rechazó la consulta de exámenes.",
            tok.token
          ),
        };
      }
      const rawList = Array.isArray(payload.data) ? payload.data : [];
      const orders = rawList.map(normalizeOrder).filter(Boolean);
      return {
        ok: true,
        rut: rutBody,
        data: orders,
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "La consulta de órdenes a SYSLAB tardó demasiado. Intenta nuevamente.",
        };
      }
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: sanitizeSyslabError(
          `Error al consultar SYSLAB: ${err && err.message ? err.message : err}`,
          tok.token
        ),
      };
    }
  }

  /**
   * Verifies that every link in a batch is cleanly accounted for in `data` or `omittedUrls`
   * with zero per-item errors (prevents showing incomplete lab analysis as complete).
   * @param {string[]} batch @param {any} payload
   * @returns {{ ok: true, data: any[], omittedUrls: string[] } | { ok: false, error: string }}
   */
  function validateDetailsBatchResponse(batch, payload) {
    const rawData = Array.isArray(payload?.data) ? payload.data : [];
    const omitted = Array.isArray(payload?.omittedUrls)
      ? payload.omittedUrls.map((/** @type {any} */ u) => String(u || "").trim()).filter(Boolean)
      : [];

    const byUrl = new Map();
    for (const item of rawData) {
      if (!item || typeof item !== "object") continue;
      const u = String(item.url || "").trim();
      if (!u || byUrl.has(u)) {
        return { ok: false, error: "SYSLAB devolvió un lote de resultados inconsistente." };
      }
      if (item.error) {
        return {
          ok: false,
          error: String(item.error || "SYSLAB reportó error al leer uno de los informes."),
        };
      }
      byUrl.set(u, {
        url: u,
        findings: (Array.isArray(item.findings) ? item.findings : [])
          .map(normalizeFinding)
          .filter(Boolean),
      });
    }

    const accounted = new Set([...byUrl.keys(), ...omitted]);
    if (accounted.size !== batch.length || batch.some((u) => !accounted.has(u))) {
      return {
        ok: false,
        error:
          "SYSLAB devolvió un lote incompleto o inconsistente. No se mostrará un análisis parcial.",
      };
    }

    const orderedData = batch.filter((u) => byUrl.has(u)).map((u) => byUrl.get(u));
    return { ok: true, data: orderedData, omittedUrls: omitted };
  }

  /**
   * Fetches structured findings via `POST /api/exams/details` in sequential batches of max 3 links.
   * @param {{ fetchImpl?: any, baseUrl?: string, token: string, links: string[], timeoutMs?: number }} opts
   */
  async function fetchSyslabDetails({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    links,
    timeoutMs = DEFAULT_DETAILS_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const { cleanBase } = pre;
    const tok = { token: pre.token };
    const distinctLinks = [
      ...new Set(
        (Array.isArray(links) ? links : []).map((l) => String(l || "").trim()).filter(Boolean)
      ),
    ];
    if (!distinctLinks.length) {
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: "Selecciona al menos un examen válido para consultar detalles.",
      };
    }

    const aggregatedData = [];
    const aggregatedOmitted = [];

    try {
      for (let offset = 0; offset < distinctLinks.length; offset += SYSLAB_DETAILS_MAX_BATCH) {
        const batch = distinctLinks.slice(offset, offset + SYSLAB_DETAILS_MAX_BATCH);
        const res = await timedFetch(
          fetchImpl,
          `${cleanBase}/api/exams/details`,
          {
            method: "POST",
            headers: buildSyslabHeaders(tok.token, {
              "Content-Type": "application/json",
              Accept: "application/json",
            }),
            body: JSON.stringify({ links: batch }),
          },
          timeoutMs
        );
        const parsed = await parseJsonResponse(res, tok.token);
        if (!parsed.ok) {
          return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
        }
        if (!res.ok) {
          if (res.status === 400 || res.status === 410) {
            return {
              ok: false,
              code: "SYSLAB_ERROR",
              status: res.status,
              error: sanitizeSyslabError(
                parsed.json?.error ||
                  "El enlace temporal del informe expiró o es inválido. Pulsa ↻ Actualizar y reintenta.",
                tok.token
              ),
            };
          }
          return classifyHttpError(
            res.status,
            parsed.json,
            tok.token,
            "No se pudieron leer los resultados de laboratorio"
          );
        }
        const payload = parsed.json || {};
        if (payload.success === false) {
          return {
            ok: false,
            code: "SYSLAB_ERROR",
            error: sanitizeSyslabError(
              payload.error || "SYSLAB no pudo leer los detalles del informe.",
              tok.token
            ),
          };
        }
        const checked = validateDetailsBatchResponse(batch, payload);
        if (!checked.ok) {
          return {
            ok: false,
            code: "SYSLAB_ERROR",
            error: sanitizeSyslabError(checked.error, tok.token),
          };
        }
        aggregatedData.push(...checked.data);
        aggregatedOmitted.push(...checked.omittedUrls);
      }

      return {
        ok: true,
        data: aggregatedData,
        omittedUrls: [...new Set(aggregatedOmitted)],
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "La lectura de resultados en SYSLAB tardó demasiado. Intenta nuevamente.",
        };
      }
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: sanitizeSyslabError(
          `Error al leer resultados SYSLAB: ${err && err.message ? err.message : err}`,
          tok.token
        ),
      };
    }
  }

  /**
   * Downloads an official lab PDF via `GET /api/exams/pdf?link=<opaque_link>` (max 4 MiB).
   * @param {{ fetchImpl?: any, baseUrl?: string, token: string, link: string, fileName?: string, timeoutMs?: number }} opts
   */
  async function fetchSyslabPdf({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    link,
    fileName = "laboratorio_syslab.pdf",
    timeoutMs = DEFAULT_PDF_TIMEOUT_MS,
  }) {
    const pre = validateTransportArgs(fetchImpl, baseUrl, token);
    if (!pre.ok) return pre.errorRes;
    const { cleanBase } = pre;
    const tok = { token: pre.token };
    const cleanLink = String(link || "").trim();
    if (!cleanLink) {
      return { ok: false, code: "SYSLAB_ERROR", error: "Enlace de PDF SYSLAB requerido." };
    }

    try {
      const url = `${cleanBase}/api/exams/pdf?link=${encodeURIComponent(cleanLink)}`;
      const res = await timedFetch(
        fetchImpl,
        url,
        {
          method: "GET",
          headers: buildSyslabHeaders(tok.token, { Accept: "application/pdf, */*" }),
        },
        timeoutMs
      );

      if (!res || !res.ok) {
        const parsed = res ? await parseJsonResponse(res, tok.token) : { ok: false, json: null };
        if (res && (res.status === 400 || res.status === 404 || res.status === 410)) {
          return {
            ok: false,
            code: "SYSLAB_ERROR",
            status: res.status,
            error: sanitizeSyslabError(
              parsed.json?.error ||
                "El enlace temporal del PDF expiró (vigencia 30 min) o no está disponible. Pulsa ↻ Actualizar y reintenta.",
              tok.token
            ),
          };
        }
        return classifyHttpError(
          res?.status || 0,
          parsed.json,
          tok.token,
          "No se pudo descargar el PDF desde SYSLAB"
        );
      }

      const contentLength = Number(res.headers?.get?.("content-length") || 0);
      if (contentLength > SYSLAB_MAX_PDF_BYTES) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "El PDF de SYSLAB supera el límite máximo permitido de 4 MiB.",
        };
      }

      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) {
        return { ok: false, code: "SYSLAB_ERROR", error: "SYSLAB devolvió un PDF vacío." };
      }
      if (bytes.length > SYSLAB_MAX_PDF_BYTES) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "El PDF de SYSLAB supera el límite máximo permitido de 4 MiB.",
        };
      }

      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      const hasPdfMagic =
        bytes.length >= 4 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46;

      if (!hasPdfMagic && !contentType.includes("pdf")) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "El puente SYSLAB no devolvió un archivo PDF válido para esta orden.",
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
      if (err && err.name === "AbortError") {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: "La descarga del PDF desde SYSLAB tardó demasiado. Intenta nuevamente.",
        };
      }
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: sanitizeSyslabError(
          `Error al descargar PDF SYSLAB: ${err && err.message ? err.message : err}`,
          tok.token
        ),
      };
    }
  }


  return {
    DEFAULT_SYSLAB_BASE_URL,
    DEFAULT_SYSLAB_ORIGIN_PATTERN,
    SYSLAB_MIN_TOKEN_LENGTH,
    SYSLAB_DETAILS_MAX_BATCH,
    SYSLAB_MAX_PDF_BYTES,
    normalizeSyslabBaseUrl,
    getSyslabOriginPattern,
    validateSyslabToken,
    sanitizeSyslabError,
    extractRutBodyForSyslab,
    normalizeSyslabRutBody,
    orderKey,
    checkSyslabHealth,
    searchSyslabExams,
    fetchSyslabDetails,
    fetchSyslabPdf,
  };
});
