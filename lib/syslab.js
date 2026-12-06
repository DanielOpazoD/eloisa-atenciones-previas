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

  /**
   * Validates and normalizes the SYSLAB bridge base URL.
   * Accepts `https://...` or local loopback `http://127.0.0.1[:port]` / `http://localhost[:port]`.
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

  function buildSyslabHeaders(token, extra = {}) {
    return {
      Authorization: `Bearer ${token}`,
      "ngrok-skip-browser-warning": "true",
      ...extra,
    };
  }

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

  function looksLikeHtmlInterstitial(contentType, bodyText) {
    const ct = String(contentType || "").toLowerCase();
    const head = String(bodyText || "").trim().slice(0, 200).toLowerCase();
    return ct.includes("text/html") || head.startsWith("<!doctype html") || head.startsWith("<html");
  }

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

  function normalizeFinding(raw) {
    if (!raw || typeof raw !== "object") return null;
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
        ? raw.exams.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
      validationSignature: String(raw.validationSignature || "").trim(),
    };
  }

  function orderKey(order) {
    return String(order?.link || order?.id || "");
  }

  /**
   * Checks `GET /health` on the Mac Mini SYSLAB bridge.
   */
  async function checkSyslabHealth({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "SYSLAB_ERROR", error: "Fetch no disponible." };
    }
    const cleanBase = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        code: "SYSLAB_INVALID_CONFIG",
        error: "URL del puente SYSLAB inválida. Debe ser HTTPS (o localhost/127.0.0.1).",
      };
    }
    const tok = validateSyslabToken(token);
    if (!tok.ok) {
      return { ok: false, code: "SYSLAB_INVALID_CONFIG", error: tok.error };
    }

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
   */
  async function searchSyslabExams({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    rut,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  }) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "SYSLAB_ERROR", error: "Fetch no disponible." };
    }
    const cleanBase = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        code: "SYSLAB_INVALID_CONFIG",
        error: "URL del puente SYSLAB inválida.",
      };
    }
    const tok = validateSyslabToken(token);
    if (!tok.ok) {
      return { ok: false, code: "SYSLAB_INVALID_CONFIG", error: tok.error };
    }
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
   */
  function validateDetailsBatchResponse(batch, payload) {
    const rawData = Array.isArray(payload?.data) ? payload.data : [];
    const omitted = Array.isArray(payload?.omittedUrls)
      ? payload.omittedUrls.map((u) => String(u || "").trim()).filter(Boolean)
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
   */
  async function fetchSyslabDetails({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    links,
    timeoutMs = DEFAULT_DETAILS_TIMEOUT_MS,
  }) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "SYSLAB_ERROR", error: "Fetch no disponible." };
    }
    const cleanBase = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        code: "SYSLAB_INVALID_CONFIG",
        error: "URL del puente SYSLAB inválida.",
      };
    }
    const tok = validateSyslabToken(token);
    if (!tok.ok) {
      return { ok: false, code: "SYSLAB_INVALID_CONFIG", error: tok.error };
    }
    const distinctLinks = [...new Set((Array.isArray(links) ? links : []).map((l) => String(l || "").trim()).filter(Boolean))];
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
   */
  async function fetchSyslabPdf({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    link,
    fileName = "laboratorio_syslab.pdf",
    timeoutMs = DEFAULT_PDF_TIMEOUT_MS,
  }) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "SYSLAB_ERROR", error: "Fetch no disponible." };
    }
    const cleanBase = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanBase) {
      return {
        ok: false,
        code: "SYSLAB_INVALID_CONFIG",
        error: "URL del puente SYSLAB inválida.",
      };
    }
    const tok = validateSyslabToken(token);
    if (!tok.ok) {
      return { ok: false, code: "SYSLAB_INVALID_CONFIG", error: tok.error };
    }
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

  /**
   * Conservative clinical range classifier: flags only unambiguous numeric out-of-range
   * findings (`"low"` / `"high"`) and `"qualitative"`, never guessing on multi-strata ranges.
   */
  function parseLocaleNumber(str) {
    const cleaned = String(str || "").trim().replace(/\s+/g, "");
    if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  function evaluateFindingRange(result, refValue, qualitative = false) {
    if (qualitative === true) return "qualitative";
    const num = parseLocaleNumber(result);
    if (num == null) return "unknown";
    const ref = String(refValue || "").trim();
    if (!ref || ref.includes("\n") || /\b(?:hombre|mujer|masc|fem|edad|años|meses)\b/i.test(ref)) {
      return "unknown";
    }

    const rangeMatch = ref.match(
      /^([+-]?\d+(?:[.,]\d+)?)\s*(?:-|–|—|a)\s*([+-]?\d+(?:[.,]\d+)?)$/i
    );
    if (rangeMatch) {
      const low = parseLocaleNumber(rangeMatch[1]);
      const high = parseLocaleNumber(rangeMatch[2]);
      if (low != null && high != null && low <= high) {
        if (num < low) return "low";
        if (num > high) return "high";
        return "normal";
      }
    }

    const upperMatch = ref.match(/^(?:<=?|≤|menor\s+(?:a|o\s+igual\s+a)|hasta)\s*([+-]?\d+(?:[.,]\d+)?)$/i);
    if (upperMatch) {
      const high = parseLocaleNumber(upperMatch[1]);
      if (high != null) return num > high ? "high" : "normal";
    }

    const lowerMatch = ref.match(/^(?:>=?|≥|mayor\s+(?:a|o\s+igual\s+a)|desde)\s*([+-]?\d+(?:[.,]\d+)?)$/i);
    if (lowerMatch) {
      const low = parseLocaleNumber(lowerMatch[1]);
      if (low != null) return num < low ? "low" : "normal";
    }

    return "unknown";
  }

  function parseSyslabOrderTimestamp(order) {
    const d = String(order?.date || "").trim();
    const t = String(order?.time || "").trim();
    let year = 0;
    let month = 0;
    let day = 0;
    let m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
    if (m) {
      day = Number(m[1]);
      month = Number(m[2]);
      year = Number(m[3]);
    } else {
      m = d.match(/^(\d{4})[/.-](\d{2})[/.-](\d{2})$/);
      if (m) {
        year = Number(m[1]);
        month = Number(m[2]);
        day = Number(m[3]);
      }
    }
    if (!year) return 0;
    const tm = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    const hh = tm ? Number(tm[1]) : 0;
    const mm = tm ? Number(tm[2]) : 0;
    const ss = tm && tm[3] ? Number(tm[3]) : 0;
    const dt = new Date(year, month - 1, day, hh, mm, ss);
    return Number.isNaN(dt.getTime()) ? 0 : dt.getTime();
  }

  function formatFindingLine(finding) {
    const status = evaluateFindingRange(finding.result, finding.refValue, finding.qualitative);
    const flag = status === "high" ? " [↑]" : status === "low" ? " [↓]" : "";
    const valWithUnit = [finding.result, finding.unit].filter(Boolean).join(" ").trim();
    const refPart = finding.refValue ? ` (Ref: ${finding.refValue})` : "";
    return `- ${finding.analysis}: ${valWithUnit}${flag}${refPart}`;
  }

  /**
   * Formats a single SYSLAB order's validated findings as crisp copy-ready HHR evolution text.
   */
  function buildSyslabOrderClipboardText(order, detail) {
    const findings = Array.isArray(detail?.findings) ? detail.findings : [];
    if (!findings.length) return null;

    const headerParts = [order?.date, order?.time].filter(Boolean).join(" ");
    const originPart = order?.origin ? ` · ${order.origin}` : "";
    const heading = `Laboratorio SYSLAB${headerParts ? ` (${headerParts}${originPart})` : ""}:`;

    const grouped = new Map();
    for (const f of findings) {
      const sec = f.section || "Resultados";
      if (!grouped.has(sec)) grouped.set(sec, []);
      grouped.get(sec).push(f);
    }

    const lines = [heading];
    const showSections = grouped.size > 1;
    for (const [sec, items] of grouped.entries()) {
      if (showSections) lines.push(`[${sec}]`);
      for (const f of items) {
        lines.push(formatFindingLine(f));
      }
    }
    return lines.join("\n");
  }

  function normalizeRowKey(section, analysis) {
    return `${String(section || "").trim().toLowerCase()}||${String(analysis || "").trim().toLowerCase()}`;
  }

  /**
   * Builds a multi-date longitudinal lab comparison table (oldest -> newest) across 2–3 orders.
   */
  function buildSyslabComparisonModel(orders, detailsByLink) {
    const validOrders = (Array.isArray(orders) ? orders : [])
      .filter((o) => {
        const d = detailsByLink?.get ? detailsByLink.get(orderKey(o)) : detailsByLink?.[orderKey(o)];
        return d && Array.isArray(d.findings) && d.findings.length > 0;
      })
      .sort((a, b) => parseSyslabOrderTimestamp(a) - parseSyslabOrderTimestamp(b));

    const columns = validOrders.map((o) => ({
      key: orderKey(o),
      date: o.date || o.id,
      time: o.time || "",
      origin: o.origin || "",
      label: [o.date, o.time ? o.time.slice(0, 5) : ""].filter(Boolean).join(" "),
    }));

    const rowMap = new Map();
    for (const o of validOrders) {
      const colKey = orderKey(o);
      const detail = detailsByLink?.get ? detailsByLink.get(colKey) : detailsByLink?.[colKey];
      for (const f of detail.findings) {
        const rk = normalizeRowKey(f.section, f.analysis);
        if (!rowMap.has(rk)) {
          rowMap.set(rk, {
            key: rk,
            section: f.section || "Resultados",
            analysis: f.analysis,
            unit: f.unit || "",
            refValue: f.refValue || "",
            cells: {},
          });
        }
        const row = rowMap.get(rk);
        if (!row.unit && f.unit) row.unit = f.unit;
        if (!row.refValue && f.refValue) row.refValue = f.refValue;
        row.cells[colKey] = {
          result: f.result,
          unit: f.unit,
          refValue: f.refValue,
          qualitative: Boolean(f.qualitative),
          status: evaluateFindingRange(f.result, f.refValue, f.qualitative),
        };
      }
    }

    return {
      columns,
      rows: [...rowMap.values()],
    };
  }

  /**
   * Formats a compact longitudinal trend string (oldest -> newest) for pasting into Eloísa.
   */
  function buildSyslabComparisonClipboardText(model) {
    if (!model || !Array.isArray(model.columns) || !model.columns.length || !Array.isArray(model.rows) || !model.rows.length) {
      return null;
    }
    const datesHeader = model.columns.map((c) => c.label || c.date).join(" -> ");
    const lines = [`Evolución Laboratorio SYSLAB (${datesHeader}):`];
    for (const row of model.rows) {
      const vals = model.columns.map((col) => {
        const cell = row.cells[col.key];
        if (!cell || !cell.result) return "—";
        const flag = cell.status === "high" ? "↑" : cell.status === "low" ? "↓" : "";
        return `${cell.result}${flag}`;
      });
      const unitPart = row.unit ? ` ${row.unit}` : "";
      lines.push(`- ${row.analysis}: ${vals.join(" -> ")}${unitPart}`);
    }
    return lines.join("\n");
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
    evaluateFindingRange,
    buildSyslabOrderClipboardText,
    buildSyslabComparisonModel,
    buildSyslabComparisonClipboardText,
    checkSyslabHealth,
    searchSyslabExams,
    fetchSyslabDetails,
    fetchSyslabPdf,
  };
});
