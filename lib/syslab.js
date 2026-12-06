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

  function stripAccentsUpper(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[°º]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toUpperCase();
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

  /* ------------------------------------------------------------------------ */
  /*  HHR SYSLAB clinical normalization, range evaluation & ultra-compact UX  */
  /* ------------------------------------------------------------------------ */

  const UNIT_CANONICAL_MAP = new Map([
    ["o/o", "%"],
    ["%", "%"],
    ["mg/dl", "mg/dL"],
    ["g/dl", "g/dL"],
    ["mg/l", "mg/L"],
    ["mg/lt", "mg/L"],
    ["ug/l", "ug/L"],
    ["ug/dl", "ug/dL"],
    ["ng/dl", "ng/dL"],
    ["ng/ml", "ng/mL"],
    ["ng/l", "ng/L"],
    ["pg/ml", "pg/mL"],
    ["uui/ml", "uUI/mL"],
    ["mui/l", "mUI/L"],
    ["ui/l", "UI/L"],
    ["u/l", "U/L"],
    ["mmol/l", "mmol/L"],
    ["meq/l", "mEq/L"],
    ["ml/min", "mL/min"],
    ["fl", "fL"],
    ["pg", "pg"],
    ["mg/g", "mg/g"],
    ["mg/mg", "mg/mg"],
    ["mm/hr", "mm/h"],
    ["mm/h", "mm/h"],
    ["seg", "s"],
  ]);

  function normalizeSyslabUnit(rawUnit) {
    let clean = String(rawUnit || "")
      .replace(/^[\s|]+|[\s|]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return "";
    // Real SYSLAB HHR uses capital letter O in "1O^3/ul" / "1O^6/ul"
    clean = clean.replace(/\b1[oO]\s*\^\s*([369])/g, "10^$1");
    const mapped = UNIT_CANONICAL_MAP.get(clean.toLowerCase());
    if (mapped) return mapped;
    return clean.replace(/\bo\/o\b/gi, "%");
  }

  function usesScaledCellUnit(unit) {
    return /(?:x|×)?1[0oO]\s*\^?\s*[369]/i.test(String(unit || ""));
  }

  function referenceDeclaresDecimals(refValue) {
    const ref = String(refValue || "");
    return (
      /\d+,\d+/.test(ref) ||
      /\d+\.\d{1,2}(?!\d)/.test(ref) ||
      /\b0\.\d{3,}\b/.test(ref)
    );
  }

  function usesWholeNumberUnit(unit) {
    const compact = String(unit || "").replace(/[\s|]/g, "");
    return /^(?:(?:U|UI|IU)\/?L|(?:(?:C[ÉE]L(?:ULA)?S?|CELLS?)\/?)?\/?(?:[UµΜ]L|MM(?:\^?3|³)))$/i.test(
      compact
    );
  }

  /**
   * Parses Chilean SYSLAB numbers safely, distinguishing grouped thousands (`1.720 U/L`)
   * from decimal dots (`1.2 mg/dL`) and comma decimals (`13,4`).
   */
  function parseSyslabMeasurement(rawValue, { unit = "", refValue = "" } = {}) {
    const compact = String(rawValue || "").replace(/\s+/g, "");
    const m = compact.match(/^([<>]=?|[≤≥])?([+-]?\d[\d.,]*)$/);
    if (!m || !m[2]) return null;
    const numeric = m[2];
    const unsigned = numeric.replace(/^[+-]/, "");
    let normalized = numeric;

    if (numeric.includes(",") && numeric.includes(".")) {
      const commaIsDecimal = numeric.lastIndexOf(",") > numeric.lastIndexOf(".");
      normalized = commaIsDecimal
        ? numeric.replace(/\./g, "").replace(",", ".")
        : numeric.replace(/,/g, "");
    } else if (numeric.includes(",")) {
      normalized = numeric.replace(",", ".");
    } else if (/^\d{1,3}(?:\.\d{3}){2,}$/.test(unsigned)) {
      normalized = numeric.replace(/\./g, "");
    } else if (
      /^\d{1,3}\.\d{3}$/.test(unsigned) &&
      !unsigned.startsWith("0.") &&
      !usesScaledCellUnit(unit) &&
      !referenceDeclaresDecimals(refValue) &&
      usesWholeNumberUnit(unit)
    ) {
      normalized = numeric.replace(".", "");
    }

    const value = Number(normalized);
    if (!Number.isFinite(value)) return null;
    const comp = m[1] === "≤" ? "<=" : m[1] === "≥" ? ">=" : m[1] || "=";
    return { comparator: comp, value };
  }

  /**
   * Conservative clinical range classifier: flags only unambiguous numeric out-of-range
   * findings (`"low"` / `"high"`) and `"qualitative"`, never guessing on multi-strata ranges.
   */
  function evaluateFindingRange(result, refValue, qualitative = false, unit = "") {
    if (qualitative === true) return "qualitative";
    const parsedVal = parseSyslabMeasurement(result, { unit, refValue });
    if (!parsedVal || parsedVal.comparator !== "=") return "unknown";
    const num = parsedVal.value;
    const ref = String(refValue || "").trim();
    if (!ref || ref.includes("\n") || /\b(?:hombre|mujer|masc|fem|edad|años|meses)\b/i.test(ref)) {
      return "unknown";
    }

    const rangeMatch = ref.match(
      /^([+-]?\d[\d.,]*)\s*(?:-|–|—|a)\s*([+-]?\d[\d.,]*)$/i
    );
    if (rangeMatch) {
      const low = parseSyslabMeasurement(rangeMatch[1], { unit, refValue })?.value;
      const high = parseSyslabMeasurement(rangeMatch[2], { unit, refValue })?.value;
      if (low != null && high != null && low <= high) {
        if (num < low) return "low";
        if (num > high) return "high";
        return "normal";
      }
    }

    const upperMatch = ref.match(
      /^(?:<=?|≤|menor\s+(?:a|o\s+igual\s+a)|hasta)\s*([+-]?\d[\d.,]*)$/i
    );
    if (upperMatch) {
      const high = parseSyslabMeasurement(upperMatch[1], { unit, refValue })?.value;
      if (high != null) return num > high ? "high" : "normal";
    }

    const lowerMatch = ref.match(
      /^(?:>=?|≥|mayor\s+(?:a|o\s+igual\s+a)|desde)\s*([+-]?\d[\d.,]*)$/i
    );
    if (lowerMatch) {
      const low = parseSyslabMeasurement(lowerMatch[1], { unit, refValue })?.value;
      if (low != null) return num < low ? "low" : "normal";
    }

    return "unknown";
  }

  const URINE_SPECIMEN_MARKERS = [
    "ORINA",
    "URINARIO",
    "URINARIA",
    "SEDIMENTO",
    "ALBUMINURIA",
    "MICROALBUMINURIA",
    "CREATININURIA",
    "CREATINURIA",
    "PROTEINURIA",
    "UROCULTIVO",
  ];

  const OTHER_FLUID_MARKERS = [
    "LIQUIDO",
    "LCR",
    "PLEURAL",
    "ASCITICO",
    "ARTICULAR",
    "PERITONEAL",
  ];

  const BLOOD_SPECIMEN_MARKERS = [
    "SANGRE",
    "SUERO",
    "PLASMA",
    "HEMOGRAMA",
    "PERFIL HEPATICO",
    "PERFIL LIPIDICO",
    "PERFIL BIOQUIMICO",
    "BIOQUIMICA",
    "FORMULA LEUCOCITARIA",
    "ELECTROLITOS",
    "COAGULACION",
    "GASES",
  ];

  function classifySyslabSpecimen(finding) {
    const section = stripAccentsUpper(finding?.section || "");
    const sig = stripAccentsUpper(
      `${finding?.section || ""} ${finding?.analysis || ""} ${finding?.unit || ""}`
    );
    if (URINE_SPECIMEN_MARKERS.some((m) => sig.includes(m))) return "urine";
    if (
      OTHER_FLUID_MARKERS.some((m) =>
        m === "LCR" ? sig.split(" ").includes("LCR") : sig.includes(m)
      )
    ) {
      return "other-fluid";
    }
    if (BLOOD_SPECIMEN_MARKERS.some((m) => section.includes(m))) return "blood";
    return "unknown";
  }

  function fixSyslabEncodingGlitches(raw) {
    return String(raw || "")
      .replace(/\u00a2/g, "ó")
      .replace(/Triglic#ridos/gi, "Triglicéridos")
      .replace(/F#sforo/gi, "Fósforo")
      .replace(/Prote#na/gi, "Proteína")
      .replace(/Nitr#geno/gi, "Nitrógeno")
      .replace(/Hemogl#bina/gi, "Hemoglobina")
      .replace(/Neutr#filos/gi, "Neutrófilos")
      .replace(/Bas#filos/gi, "Basófilos")
      .replace(/Eosin#filos/gi, "Eosinófilos")
      .replace(/Cet#nicos/gi, "Cetónicos")
      .replace(/Hemat#es/gi, "Hematíes")
      .replace(/Raz#n/gi, "Razón")
      .replace(/#cido/gi, "Ácido")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** @type {Array<[RegExp, string]>} */
  const ANALYSIS_CANONICAL_REPLACEMENTS = [
    [/^\s*Sodio\s*\(\s*Na\s*\)\s*$/i, "Sodio"],
    [/^\s*Potasio\s*\(\s*K\s*\)\s*$/i, "Potasio"],
    [/^\s*Cloro\s*\(\s*Cl\s*\)\s*$/i, "Cloro"],
    [/HCO3\s*ACTUAL/i, "HCO3"],
    [/Hb\.\s*Corp\.\s*Media\s*-\s*HCM/i, "HCM"],
    [/Vol\.\s*Corp\.\s*Medio\s*VCM/i, "VCM"],
    [/Conc\.\s*Hb\.\s*Corp\.\s*Media\s*CHCM/i, "CHCM"],
    [/Veloc\.\s*Filtr\.\s*Glomer\.?/i, "VFG"],
    [/^\s*V\.?\s*H\.?\s*S\.?\s*$/i, "VHS"],
    [/^\s*T\.?\s*(?:de\s+)?Protrombina\s*%\s*$/i, "Protrombina"],
    [/^\s*Leucocitos(?:\s+totales)?\s*$/i, "Recuento Leucocitos"],
    [/^\s*Rcto\.?\s*Leucocitos\s*$/i, "Recuento Leucocitos"],
    [/^\s*Plaquetas\s*$/i, "Recuento de Plaquetas"],
    [/^\s*Neutr[oó]filos(?:\s+segmentados)?\s*$/i, "Segmentados"],
    [/^\s*Creatinina(?:\s+s[eé]rica)?\s*$/i, "Creatinina"],
    [/^\s*(?:Nitr[oó]geno\s+Ureico(?:\s+(?:en\s+Sangre|S[eé]rico))?(?:\s*\(?\s*B\.?U\.?N\.?\s*\)?)?|B\.U\.N\.?)\s*$/i, "BUN"],
    [/^\s*PCR\s*$/i, "Proteína C Reactiva"],
    [/^\s*Prote[ií]na\s+C\s+Reactiva\s*$/i, "Proteína C Reactiva"],
    [/^\s*Prot\.?\s*C\.?\s*Reactiva\s*$/i, "Proteína C Reactiva"],
    [/^\s*(?:ASAT\s*\/\s*GOT|GOT\s*\(ASAT\)|AST)\s*$/i, "GOT"],
    [/^\s*(?:ALAT\s*\/\s*GPT|GPT\s*\(ALAT\)|ALT)\s*$/i, "GPT"],
    [/^\s*Hemoglobina\s+Glicosilada(?:\s*#?\d*)?\s*$/i, "Hb glicosilada"],
    [/^\s*HbA1c\s*$/i, "Hb glicosilada"],
    [/^\s*Bilirrubina\s+T\.?\s*$/i, "Bilirrubina Total"],
    [/^\s*Bilirrubina\s+D\.?\s*$/i, "Bilirrubina Directa"],
    [/^\s*Bilirrubina\s+I\.?\s*$/i, "Bilirrubina Indirecta"],
    [/^\s*(?:CK|CPK|Creatin(?:a\s+)?(?:fosfo)?(?:quinasa|kinasa))(?:\s*-?\s*Total)?\s*$/i, "CK Total"],
    [/^\s*Acido\s+Urico\s*$/i, "Ácido Úrico"],
    [/^\s*Albumina\s*$/i, "Albúmina"],
    [/^\s*Fosforo\s*$/i, "Fósforo"],
    [/^\s*Eosinofilos\s*$/i, "Eosinófilos"],
    [/^\s*Basofilos\s*$/i, "Basófilos"],
    [/^\s*(?:Colesterol[\s-]+)?LDL(?:\s+Colesterol)?\s*$/i, "LDL"],
    [/^\s*(?:Colesterol[\s-]+)?HDL(?:\s+Colesterol)?\s*$/i, "HDL"],
    [/^\s*Dimero\s*D\s*$/i, "Dímero D"],
  ];

  function normalizeUrineRatioName(name, section) {
    const rawUpper = stripAccentsUpper(name);
    const sTok = stripAccentsUpper(section);
    // Strip trailing values or annotations (`: 238,9`, `= RAC`, `= RPC`, `.`)
    const nTok = rawUpper
      .replace(/\s*:\s*[\d.,<>-].*$/, "")
      .replace(/\.+$/, "")
      .trim();

    if (
      nTok === "RPC" ||
      /=\s*RPC\b/.test(nTok) ||
      /\(\s*RPC\s*\)/.test(nTok)
    ) {
      return "RPC";
    }
    if (
      nTok === "RAC" ||
      /=\s*RAC\b/.test(nTok) ||
      /\(\s*RAC\s*\)/.test(nTok)
    ) {
      return "RAC";
    }

    const hasSlashCreat = /\/\s*CREAT/.test(nTok);
    const hasRatioCue =
      nTok.includes("REL") ||
      nTok.includes("RAZON") ||
      nTok.includes("INDICE") ||
      nTok.includes("COCIENTE") ||
      nTok.includes("RATIO");
    const hasCreatWord =
      nTok.includes("CREATININUR") ||
      nTok.includes("CREATINUR") ||
      hasSlashCreat ||
      (hasRatioCue && nTok.includes("CREATININ"));
    const isRatioPrompt =
      nTok.length === 0 ||
      /^(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE|RATIO)$/.test(nTok) ||
      ((nTok.includes("RELAC") || nTok.includes("RELACION") || nTok.includes("RAZON") || nTok.includes("INDICE")) &&
        !nTok.includes("ALBUM") &&
        !nTok.includes("PROTEIN") &&
        !nTok.includes("CREAT"));

    const secHasCreat =
      sTok.includes("CREATININUR") ||
      sTok.includes("CREATINUR") ||
      /\/\s*CREAT/.test(sTok);

    if (
      ((nTok.includes("PROTEINURIA") || nTok.includes("PROTEINA") || nTok.includes("PROTEINAS")) &&
        hasCreatWord) ||
      (isRatioPrompt && sTok.includes("PROTEINURIA") && (secHasCreat || sTok.includes("RPC")))
    ) {
      return "RPC";
    }

    if (
      ((nTok.includes("ALBUMINA") || nTok.includes("ALBUMINURIA") || nTok.includes("MICROALB")) &&
        hasCreatWord) ||
      (isRatioPrompt &&
        (sTok.includes("ALBUMINA") || nTok.includes("ALBUMINURIA") || sTok.includes("ALBUMINURIA") || sTok.includes("MICROALB")) &&
        (secHasCreat || sTok.includes("RAC")))
    ) {
      return "RAC";
    }

    return null;
  }

  function normalizeSyslabAnalysisName(rawName, section = "") {
    let cleaned = fixSyslabEncodingGlitches(rawName).replace(/\.+$/, "").trim();
    const cleanSection = fixSyslabEncodingGlitches(section);

    // Infer RAC/RPC before short-circuiting empty analysis names (SYSLAB sometimes puts
    // the full ratio title in `section` like `RELAC. ALBUMINA/CREATINURIA= RAC.` with empty `analysis`).
    const ratio = normalizeUrineRatioName(cleaned, cleanSection);
    if (ratio) return ratio;

    if (!cleaned) return "";

    const specimen = classifySyslabSpecimen({ section: cleanSection, analysis: cleaned, unit: "" });
    if (specimen === "urine") {
      return cleaned;
    }

    // Never turn viral PCR ("PCR SARS-CoV-19", "PCR PANEL") into C-reactive protein
    if (/PCR\s*(?:SARS|COV|COVID|PANEL|VIRAL|INFLUENZA|VRS|MPOX)/i.test(cleaned)) {
      return cleaned;
    }

    for (const [pattern, replacement] of ANALYSIS_CANONICAL_REPLACEMENTS) {
      cleaned = cleaned.replace(pattern, replacement);
    }
    return cleaned.trim();
  }

  const SECONDARY_NOISE_PATTERNS = [
    "RAZON A/G",
    "CHCM",
    "HCM",
    "CONC.HB.CORP",
    "SO2C",
    "CO2 TOTAL",
    "DESEABLE",
    "INDICE DE RIESGO",
    "GLUCOSA PROMEDIO",
    "RECUENTO HEMATIES",
    "HEMATIES",
    "RDW",
    "BEECF",
    "GLOBULINAS",
    "N° DE INGRESO",
    "NO DE INGRESO",
    "NUMERO DE INGRESO",
    "MIDAS",
    "TIPO DE MUESTRA",
    "DIRECTOR TECNICO",
    "RESULTADO VIA WEB",
    "FECHA Y HORA",
    "VLDL",
    "BILIRRUBINA INDIRECTA",
  ];

  const ZERO_IMMATURE_WBC_PATTERNS = [
    "BACILIFORMES",
    "MIELOCITOS",
    "JUVENILES",
    "BLASTOS",
    "PROMIELOCITOS",
    "BASOFILOS",
    "EOSINOFILOS",
    "MONOCITOS",
  ];

  const CLINICAL_PRIORITY_LIST = [
    "HEMOGLOBINA",
    "HEMATOCRITO",
    "RECUENTO LEUCOCITOS",
    "SEGMENTADOS",
    "RECUENTO DE PLAQUETAS",
    "VCM",
    "HCM",
    "LINFOCITOS",
    "VHS",
    "PROTEINA C REACTIVA",
    "PROCALCITONINA",
    "TROPONINA",
    "NT-PROBNP",
    "BNP",
    "DIMERO D",
    "PROTROMBINA",
    "INR",
    "TTPK",
    "TTPA",
    "BUN",
    "CREATININA",
    "VFG",
    "SODIO",
    "POTASIO",
    "CLORO",
    "CALCIO",
    "FOSFORO",
    "MAGNESIO",
    "ACIDO URICO",
    "GLICEMIA",
    "HB GLICOSILADA",
    "COLESTEROL TOTAL",
    "LDL",
    "HDL",
    "TRIGLICERIDOS",
    "RAC",
    "RPC",
    "BILIRRUBINA TOTAL",
    "BILIRRUBINA DIRECTA",
    "GOT",
    "GPT",
    "GGT",
    "FOSFATASA ALCALINA",
    "ALBUMINA",
    "PROTEINAS TOTALES",
    "LDH",
    "LIPASA",
    "CK TOTAL",
    "TSH",
    "T4 LIBRE",
    "T4L",
    "T3",
    "FERRITINA",
    "VITAMINA B12",
    "VITAMINA D",
    "PH",
    "PCO2",
    "PO2",
    "HCO3",
    "LACTATO",
  ];

  function getClinicalSortRank(canonicalName) {
    const upper = stripAccentsUpper(canonicalName);
    for (let i = 0; i < CLINICAL_PRIORITY_LIST.length; i += 1) {
      const token = CLINICAL_PRIORITY_LIST[i];
      if (upper === token || upper.startsWith(`${token} `) || upper.includes(token)) {
        return i;
      }
    }
    return CLINICAL_PRIORITY_LIST.length + 10;
  }

  function isAdministrativeMetadataFinding(finding) {
    const upper = stripAccentsUpper(finding?.analysis || "");
    const resUpper = stripAccentsUpper(finding?.result || "");
    return (
      upper.includes("MIDAS") ||
      resUpper.includes("MIDAS") ||
      upper.includes("INGRESO") ||
      upper.includes("DIRECTOR TECNICO") ||
      upper.includes("RESULTADO VIA WEB") ||
      upper.includes("TIPO DE MUESTRA") ||
      upper === "HORA" ||
      upper === "DESEABLE" ||
      upper === "NORMAL" ||
      upper === "MUY ALTO" ||
      /^CONTROL\s+(?:BUENO|REGULAR|MALO|OPTIMO|SUBOPTIMO|DEFICIENTE|ADECUADO)/.test(upper) ||
      /^(?:NO\s+DIABETICO|PREDIABETES|DIABETES)$/.test(upper)
    );
  }

  /**
   * Analytes that must NOT be reported standalone in clinical summaries, Esenciales,
   * Alterados, or comparisons (available only when user explicitly clicks "Todos"):
   *  - Uremia / Urea (always report BUN only)
   *  - Standalone Creatininuria / Creatinuria / Creatinina en orina (only RAC & RPC should be reported)
   *  - Standalone urine ratio support rows (Microalbuminuria / Albuminuria / spot Proteinuria in ratio panels)
   */
  function isSuppressedClinicalAnalyte(finding, canonicalAnalysis, specimen) {
    const canon = stripAccentsUpper(canonicalAnalysis);
    if (!canon || canon === "RAC" || canon === "RPC") return false;

    // Leave only BUN, never Uremia/Urea
    if (/^(?:UREMIA|UREA)(?:\s*\([^)]*\))?$/.test(canon)) return true;

    // Never report standalone Creatininuria / Creatinuria / Creatinina en orina
    if (
      /^CREATIN(?:IN)?URI[A]?$/.test(canon) ||
      /^CREATININA\s+(?:EN\s+)?ORIN/.test(canon) ||
      /^CREATININA\s+URINAR/.test(canon) ||
      (specimen === "urine" && canon.startsWith("CREATININ"))
    ) {
      return true;
    }

    // Never report standalone Microalbuminuria / spot Albuminuria / spot Proteinuria support components
    // (preserve explicit 24-hour urine protein collections like "Proteinuria en 24 horas")
    if (canon === "MICROALBUMINURIA" || canon === "ALBUMINURIA") return true;
    if (specimen === "urine" && canon === "ALBUMINA") return true;
    if (
      (canon === "PROTEINURIA" || canon === "PROTEINURIA AISLADA") &&
      !/24\s*H/i.test(`${finding?.section || ""} ${finding?.analysis || ""}`)
    ) {
      return true;
    }

    return false;
  }

  /**
   * Determines whether a finding belongs in the clean "Esenciales" clinical view.
   * Abnormal findings (`high`/`low`) are ALWAYS kept unless explicitly suppressed
   * (such as Uremia or standalone Creatininuria).
   */
  function isEssentialSyslabFinding(finding, status = "unknown") {
    if (isAdministrativeMetadataFinding(finding)) return false;
    const canonicalName = normalizeSyslabAnalysisName(finding?.analysis || "", finding?.section || "");
    const canon = stripAccentsUpper(canonicalName);
    if (!canon) return false;
    const specimen =
      canonicalName === "RAC" || canonicalName === "RPC"
        ? "ratio"
        : classifySyslabSpecimen(finding);
    if (isSuppressedClinicalAnalyte(finding, canonicalName, specimen)) return false;
    if (status === "high" || status === "low") return true;
    if (SECONDARY_NOISE_PATTERNS.some((p) => canon.includes(p))) return false;
    if (canon === "T. DE PROTROMBINA SEG" || canon === "T DE PROTROMBINA SEG") return false;
    // Hide benign negative/absent urine sediment rows in "Esenciales" (always visible in "Todos")
    if (specimen === "urine") {
      const resUp = stripAccentsUpper(finding?.result || "");
      if (
        resUp === "NO SE OBSERVA" ||
        resUp === "NO SE OBSERVAN" ||
        resUp === "NEGATIVO" ||
        resUp === "NORMAL" ||
        resUp === "ESCASAS" ||
        resUp === "0 -" ||
        resUp === "0"
      ) {
        return false;
      }
    }
    if (ZERO_IMMATURE_WBC_PATTERNS.some((p) => canon.includes(p))) {
      return false;
    }
    return true;
  }

  function buildDedupeFindingKey(finding) {
    const canon = normalizeSyslabAnalysisName(finding?.analysis || "", finding?.section || "");
    const specimen = canon === "RAC" || canon === "RPC" ? "ratio" : classifySyslabSpecimen(finding);
    return `${specimen}||${stripAccentsUpper(canon)}`;
  }

  function specimenDedupeBucket(specimen, canonicalAnalysis) {
    if (canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC") return "ratio";
    if (specimen === "urine") return "urine";
    if (specimen === "other-fluid") return "other-fluid";
    return "systemic";
  }

  /**
   * Deduplicates repeated analytes inside a single order (e.g. Creatinina appearing in both
   * `CREA + VFG` and `CREATININA`), enriches with normalized display fields, and sorts clinically.
   */
  function prepareOrderFindings(rawFindings) {
    const list = Array.isArray(rawFindings) ? rawFindings : [];
    const byKey = new Map();

    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      if (!String(raw.result || "").trim()) continue;
      if (isAdministrativeMetadataFinding(raw)) continue;
      let canonicalAnalysis = normalizeSyslabAnalysisName(raw.analysis, raw.section);
      if (!canonicalAnalysis) continue;
      // Guard against qualitative dipstick "Leucocitos: Negativo" under `section: GENERAL`
      // being promoted into blood "Recuento Leucocitos"
      if (
        canonicalAnalysis === "Recuento Leucocitos" &&
        (raw.qualitative || !/\d/.test(String(raw.result || "")))
      ) {
        canonicalAnalysis = "Leucocitos";
      }
      const cleanUnit = normalizeSyslabUnit(raw.unit);
      const specimen =
        canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC"
          ? "ratio"
          : classifySyslabSpecimen(raw);
      const status = evaluateFindingRange(raw.result, raw.refValue, raw.qualitative, cleanUnit);
      const suppressed = isSuppressedClinicalAnalyte(raw, canonicalAnalysis, specimen);
      const key = `${specimenDedupeBucket(specimen, canonicalAnalysis)}||${stripAccentsUpper(canonicalAnalysis)}`;

      const enriched = {
        ...raw,
        canonicalAnalysis,
        cleanUnit,
        specimen,
        status,
        suppressed,
        essential: !suppressed && isEssentialSyslabFinding(raw, status),
        rank: getClinicalSortRank(canonicalAnalysis),
      };

      if (!byKey.has(key)) {
        byKey.set(key, enriched);
      } else {
        const existing = byKey.get(key);
        const existingScore = (existing.refValue ? 2 : 0) + (existing.cleanUnit ? 1 : 0);
        const nextScore = (enriched.refValue ? 2 : 0) + (enriched.cleanUnit ? 1 : 0);
        if (nextScore > existingScore) {
          byKey.set(key, enriched);
        }
      }
    }

    return [...byKey.values()].sort((a, b) => a.rank - b.rank);
  }

  /**
   * Parses SYSLAB's `validationSignature` pipe string (`EXAM.(V)|OTHER.(P)`) into clean counts.
   */
  function parseValidationSignature(signature) {
    const raw = String(signature || "").trim();
    if (!raw) {
      return { validatedCount: 0, pendingCount: 0, pendingExams: [], validatedExams: [] };
    }
    const parts = raw
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    const pendingExams = [];
    const validatedExams = [];
    for (const part of parts) {
      const m = part.match(/^(.+?)\s*\(([VP])\)\s*(.*)$/i);
      if (m) {
        const label = formatSyslabExamChip(m[1]);
        if (m[2].toUpperCase() === "P") pendingExams.push(label);
        else validatedExams.push(label);
      }
    }
    return {
      validatedCount: validatedExams.length,
      pendingCount: pendingExams.length,
      pendingExams,
      validatedExams,
    };
  }

  /** @type {Array<[RegExp, string]>} */
  const EXAM_CHIP_RULES = [
    [/^PROTEINA\s+C\s+REACTIVA/i, "PCR"],
    [/^HEMOGRAMA/i, "Hemograma"],
    [/^ELECTROLITOS\s+PLASMATICOS/i, "ELP"],
    [/^UREMIA\s*-?\s*BUN|^NITROGENO\s+UREICO/i, "BUN"],
    [/^CREA\s*\+\s*VFG/i, "Creat + VFG"],
    [/^CREATININA\b/i, "Creatinina"],
    [/^PERFIL\s+HEPATICO/i, "Perfil Hepático"],
    [/^PERFIL\s+LIPIDICO/i, "Perfil Lipídico"],
    [/^PERFIL\s+BIOQUIMICO/i, "Perfil Bioquímico"],
    [/^HEMOGLOBINA\s+GLICOSILADA/i, "HbA1c"],
    [/^PROTR?OMBINA\s*-?\s*INR/i, "TP / INR"],
    [/^TTPK|^TTPA/i, "TTPK"],
    [/^GASES\s+ARTERIALES/i, "Gases Art."],
    [/^GASES\s+VENOSOS/i, "Gases Ven."],
    [/^ORINA\s+FISICO/i, "Orina F-Q"],
    [/^SEDIMENTO\s+URINARIO/i, "Sed. Urinario"],
    [/^UROCULTIVO/i, "Urocultivo"],
    [/^TROPONINA\s*I\b/i, "Troponina I"],
    [/^TROPONINA\s*T\b/i, "Troponina T"],
    [/^TROPONINA/i, "Troponina"],
    [/^DIMERO\s*D/i, "Dímero D"],
    [/^T4\s+LIBRE/i, "T4L"],
    [/^TSH\b/i, "TSH"],
    [/^V\.?\s*H\.?\s*S\b/i, "VHS"],
    [/^CK[\s-]+TOTAL/i, "CK Total"],
    [/^(?:(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE)\s+)?(?:MICRO)?ALBUMIN(?:A|URIA)\s*\/\s*CREAT/i, "RAC"],
    [/^(?:(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE)\s+)?PROTEIN(?:A|URIA)S?\s*\/\s*CREAT/i, "RPC"],
    [/^RAZON\s+ALBUMINA\s*\/\s*GLOB/i, "Razón A/G"],
    [/^IGA\s+TOTAL/i, "IgA Total"],
    [/^IGG\s+TOTAL/i, "IgG Total"],
    [/^IGM\s+TOTAL/i, "IgM Total"],
    [/^GLICEMIA/i, "Glicemia"],
    [/^ALBUMINA\b/i, "Albúmina"],
    [/^URICEMIA|^ACIDO\s+URICO/i, "Ác. Úrico"],
    [/^CALCIO\s+IONICO/i, "Ca Iónico"],
    [/^CALCIO\b/i, "Calcio"],
    [/^FOSFORO\b/i, "Fósforo"],
    [/^PROTEINAS\s+TOTALES/i, "Prot. Totales"],
    [/^LACTATO\b/i, "Lactato"],
    [/^VIH\b/i, "VIH"],
    [/^VIRUS\s+HEPATITIS\s+B/i, "VHB"],
    [/^VIRUS\s+HEPATITIS\s+C/i, "VHC"],
    [/^RPR\b/i, "RPR"],
    [/^VDRL\b/i, "VDRL"],
  ];

  const PRESERVE_ACRONYMS = new Set([
    "PCR",
    "ELP",
    "BUN",
    "VFG",
    "TP",
    "INR",
    "TTPK",
    "TTPA",
    "TSH",
    "T4L",
    "T3",
    "RAC",
    "RPC",
    "VIH",
    "VHB",
    "VHC",
    "RPR",
    "VDRL",
    "CK",
    "GOT",
    "GPT",
    "FA",
    "LDH",
    "GGT",
    "VHS",
    "PTH",
    "PSA",
    "LDL",
    "HDL",
    "TG",
    "ATB",
    "SARS",
    "ANA",
    "ENA",
    "ANCA",
    "DNA",
    "RF",
  ]);

  function formatSyslabExamChip(rawExamName) {
    let s = fixSyslabEncodingGlitches(rawExamName)
      .replace(/\s+SOLO\s+DISPONIBLE\s+PARA\s+USUARIOS\s+HABILITADOS.*$/i, "")
      .replace(/\s*#\s*(?:NUEVO|N|\d+)\b/gi, "")
      .replace(/\.+$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!s) return "";

    const norm = stripAccentsUpper(s);
    for (const [pat, label] of EXAM_CHIP_RULES) {
      if (pat.test(norm)) return label;
    }

    return s
      .split(" ")
      .map((w) => {
        const up = w.toUpperCase();
        if (PRESERVE_ACRONYMS.has(up)) return up;
        const low = w.toLocaleLowerCase("es-CL");
        return low.charAt(0).toLocaleUpperCase("es-CL") + low.slice(1);
      })
      .join(" ");
  }

  function formatSyslabOrigin(rawOrigin) {
    const up = stripAccentsUpper(rawOrigin);
    if (!up) return "";
    if (up.includes("HOSP")) return "Hosp";
    if (up.includes("URG")) return "Urg";
    if (up.includes("POLI") || up.includes("CONSULT") || up.includes("AMBUL")) return "Poli";
    if (up.includes("PABELL")) return "Pabellón";
    const low = String(rawOrigin).trim().toLocaleLowerCase("es-CL");
    return low.charAt(0).toLocaleUpperCase("es-CL") + low.slice(1);
  }

  function formatCompactNumberString(rawResult, { multiplyThousand = false, useThousandsDot = false, unit = "", refValue = "" } = {}) {
    const parsed = parseSyslabMeasurement(rawResult, { unit, refValue });
    if (!parsed) return String(rawResult || "").trim();
    const prefix = parsed.comparator === "=" ? "" : parsed.comparator;

    if (multiplyThousand && /(?:x|×)?1[0oO]\s*\^?\s*3/i.test(String(unit || ""))) {
      const scaled = Math.round(parsed.value * 1000);
      if (useThousandsDot && Math.abs(scaled) >= 10000) {
        return `${prefix}${String(scaled).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
      }
      return `${prefix}${scaled}`;
    }

    // Strip cosmetic trailing zeros (e.g. "36,0" -> "36", "6,00" -> "6", "0,77" -> "0.77")
    const str = String(parsed.value);
    return `${prefix}${str}`;
  }

  /**
   * Canonical ultra-compact clinical abbreviation specs matching Chilean HHR clinical evolution notes.
   * Order here defines exact paragraph output sequence:
   * `Lab HHR (DD-MM-YYYY): HTO 40% Hb 13 VCM 70 RGB 7800 PMN 70% Linf 1400 Plaquetas 300.000 ...`
   */
  const ULTRA_COMPACT_SPECS = [
    // Hemograma
    { match: /^Hematocrito$/i, abbr: "HTO", suffix: "%" },
    { match: /^Hemoglobina$/i, abbr: "Hb" },
    { match: /^VCM$/i, abbr: "VCM" },
    { match: /^Recuento Leucocitos$/i, abbr: "RGB", multiplyThousand: true },
    { match: /^Segmentados$/i, abbr: "PMN", suffix: "%" },
    { match: /^Baciliformes$/i, abbr: "Bacilif", suffix: "%", onlyIfPositive: true },
    { match: /^Linfocitos(?:\s+Absolutos)?$/i, abbr: "Linf", computeAbsoluteFromRgb: true },
    { match: /^Recuento de Plaquetas$/i, abbr: "Plaquetas", multiplyThousand: true, useThousandsDot: true },
    { match: /^VHS$/i, abbr: "VHS" },
    // Función renal & ELP (solo BUN, sin Uremia)
    { match: /^BUN$/i, abbr: "BUN" },
    { match: /^Creatinina$/i, abbr: "Creat" },
    { match: /^VFG$/i, abbr: "VFG", onlyIfBelow: 60 },
    { match: /^Potasio$/i, abbr: "K" },
    { match: /^Sodio$/i, abbr: "Na" },
    { match: /^Cloro$/i, abbr: "Cl" },
    { match: /^Calcio(?:\s+Total)?$/i, abbr: "Ca" },
    { match: /^Calcio\s+I[oó]nico$/i, abbr: "Ca ión" },
    { match: /^F[oó]sforo$/i, abbr: "P" },
    { match: /^Magnesio$/i, abbr: "Mg" },
    { match: /^[ÁA]cido\s+[ÚU]rico$/i, abbr: "Ac. úrico" },
    // Metabólico & Lípidos
    { match: /^Glicemia$/i, abbr: "Glic" },
    { match: /^Colesterol\s+Total$/i, abbr: "Col total" },
    { match: /^LDL$/i, abbr: "LDL" },
    { match: /^HDL$/i, abbr: "HDL" },
    { match: /^Triglic[eé]ridos$/i, abbr: "TG" },
    { match: /^Hb\s+glicosilada$/i, abbr: "Hb glic", suffix: "%" },
    // Nefro / Orina ratios clave
    { match: /^RAC$/i, abbr: "RAC", showUnitIfPresent: true, allowRatioSpecimen: true },
    { match: /^RPC$/i, abbr: "RPC", showUnitIfPresent: true, allowRatioSpecimen: true },
    // Tiroides / Endocrino / Fierro / Vitaminas
    { match: /^TSH$/i, abbr: "TSH" },
    { match: /^T4\s+Libre$|^T4L$/i, abbr: "T4L" },
    { match: /^T3(?:\s+Libre)?$/i, abbr: "T3" },
    { match: /^PTH$/i, abbr: "PTH", showUnit: true },
    { match: /^Ferritina$/i, abbr: "Ferritina", showUnit: true },
    { match: /^Vitamina\s+B12$/i, abbr: "Vit B12", showUnit: true },
    { match: /^Vitamina\s+D/i, abbr: "Vit D", showUnit: true },
    { match: /^PSA/i, abbr: "PSA", showUnit: true },
    // Hepático & Proteínas
    { match: /^Bilirrubina\s+Total$/i, abbr: "BT" },
    { match: /^Bilirrubina\s+Directa$/i, abbr: "BD" },
    { match: /^GOT$/i, abbr: "GOT" },
    { match: /^GPT$/i, abbr: "GPT" },
    { match: /^GGT$/i, abbr: "GGT" },
    { match: /^Fosfatasa\s+Alcalina$/i, abbr: "FA" },
    { match: /^Alb[úu]mina$/i, abbr: "Alb" },
    { match: /^Prote[ií]nas\s+Totales$/i, abbr: "Prot tot" },
    { match: /^LDH$/i, abbr: "LDH" },
    { match: /^Lipasa$/i, abbr: "Lipasa" },
    // Coagulación
    { match: /^Protrombina$/i, abbr: "TP", suffix: "%" },
    { match: /^INR$/i, abbr: "INR" },
    { match: /^TTPK$|^TTPA$/i, abbr: "TTPK" },
    { match: /^D[ií]mero\s+D$/i, abbr: "Dímero D", showUnit: true },
    // Inflamatorio & Cardíaco (siempre con unidad!)
    { match: /^Prote[ií]na\s+C\s+Reactiva$/i, abbr: "PCR", showUnit: true },
    { match: /^Procalcitonina$/i, abbr: "PCT", showUnit: true },
    { match: /^Troponina/i, abbr: "Troponina US", showUnit: true },
    { match: /^(?:NT-?pro)?BNP$/i, abbr: "NT-proBNP", showUnit: true },
    { match: /^CK\s+Total$/i, abbr: "CK", showUnit: true },
    { match: /^CK-?MB$/i, abbr: "CK-MB", showUnit: true },
    // Gases & Lactato
    { match: /^pH$/i, abbr: "pH" },
    { match: /^pCO2$/i, abbr: "pCO2" },
    { match: /^pO2$/i, abbr: "pO2" },
    { match: /^HCO3$/i, abbr: "HCO3" },
    { match: /^Lactato$/i, abbr: "Lactato", showUnit: true },
  ];

  function formatHhrFullDate(order) {
    const d = String(order?.date || "").trim();
    const m = d.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) {
      return `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}-${m[3]}`;
    }
    const iso = d.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
    if (iso) {
      return `${iso[3].padStart(2, "0")}-${iso[2].padStart(2, "0")}-${iso[1]}`;
    }
    return d;
  }

  function formatCompactOrderDate(order, now = new Date()) {
    const d = String(order?.date || "").trim();
    const m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
    if (m) {
      const yr = Number(m[3]);
      if (yr === now.getFullYear()) return `${m[1]}/${m[2]}`;
      return `${m[1]}/${m[2]}/${m[3].slice(-2)}`;
    }
    return d;
  }

  /**
   * Builds a crisp 1-paragraph ultra-compact clinical lab summary in exact HHR format:
   * `Lab HHR (27-09-2026): HTO 40% Hb 13 VCM 70 RGB 7800 PMN 70% Linf 1400 Plaquetas 300.000 ...`
   * Preserves units strictly on unit-sensitive markers (`PCR`, `Troponina US`, `Dímero D`, `RAC/RPC`).
   */
  function buildSyslabUltraCompactText(order, detail) {
    const prepared = prepareOrderFindings(detail?.findings || []);
    if (!prepared.length) return null;

    // Resolve blood RGB absolute count once so % Lymphocytes can render as absolute count (e.g. Linf 1400)
    const rgbFinding = prepared.find(
      (f) =>
        !f.qualitative &&
        f.specimen !== "urine" &&
        f.specimen !== "other-fluid" &&
        /^Recuento Leucocitos$/i.test(f.canonicalAnalysis)
    );
    let rgbAbsolute = null;
    if (rgbFinding) {
      const mRgb = parseSyslabMeasurement(rgbFinding.result, {
        unit: rgbFinding.cleanUnit,
        refValue: rgbFinding.refValue,
      });
      if (mRgb && mRgb.value > 0) {
        rgbAbsolute = /(?:x|×)?1[0oO]\s*\^?\s*3/i.test(String(rgbFinding.cleanUnit || ""))
          ? Math.round(mRgb.value * 1000)
          : Math.round(mRgb.value);
      }
    }

    const parts = [];
    const emittedAbbrs = new Set();
    const usedKeys = new Set();

    for (const spec of ULTRA_COMPACT_SPECS) {
      if (spec.skipIfAbbrPresent && emittedAbbrs.has(spec.skipIfAbbrPresent)) continue;

      const found = prepared.find((f) => {
        if (f.suppressed) return false;
        if (usedKeys.has(`${f.specimen}||${f.canonicalAnalysis}`)) return false;
        if (f.qualitative) return false;
        if (!spec.allowRatioSpecimen && (f.specimen === "urine" || f.specimen === "other-fluid")) {
          return false;
        }
        return spec.match.test(f.canonicalAnalysis);
      });
      if (!found) continue;

      if (spec.onlyIfAbnormal && found.status !== "high" && found.status !== "low") continue;
      if (spec.onlyIfPositive) {
        const num = parseSyslabMeasurement(found.result, {
          unit: found.cleanUnit,
          refValue: found.refValue,
        })?.value;
        if (!(num > 0)) continue;
      }
      if (typeof spec.onlyIfBelow === "number") {
        const num = parseSyslabMeasurement(found.result, {
          unit: found.cleanUnit,
          refValue: found.refValue,
        })?.value;
        if (num == null || num >= spec.onlyIfBelow) continue;
      }

      usedKeys.add(`${found.specimen}||${found.canonicalAnalysis}`);
      emittedAbbrs.add(spec.abbr);

      if (spec.computeAbsoluteFromRgb && found.cleanUnit === "%") {
        const pct = parseSyslabMeasurement(found.result, {
          unit: found.cleanUnit,
          refValue: found.refValue,
        })?.value;
        if (pct != null && rgbAbsolute != null && rgbAbsolute > 0) {
          const absLinf = Math.round((rgbAbsolute * pct) / 100);
          parts.push(`${spec.abbr} ${absLinf}`);
          continue;
        }
        const pctClean = formatCompactNumberString(found.result, {
          unit: found.cleanUnit,
          refValue: found.refValue,
        });
        parts.push(`${spec.abbr} ${pctClean}%`);
        continue;
      }

      const val = formatCompactNumberString(found.result, {
        multiplyThousand: Boolean(spec.multiplyThousand),
        useThousandsDot: Boolean(spec.useThousandsDot),
        unit: found.cleanUnit,
        refValue: found.refValue,
      });
      const suffix = spec.suffix && !val.endsWith(spec.suffix) ? spec.suffix : "";
      const unitOut =
        (spec.showUnit || spec.showUnitIfPresent) && found.cleanUnit
          ? ` ${found.cleanUnit}`
          : "";
      parts.push(`${spec.abbr} ${val}${suffix}${unitOut}`);
    }

    // Fallback for purely microbiological / serology / urinalysis orders
    if (!parts.length) {
      const fallbackItems = prepared.filter((f) => f.essential && !f.suppressed).slice(0, 10);
      for (const f of fallbackItems) {
        const val = f.qualitative
          ? f.result
          : formatCompactNumberString(f.result, { unit: f.cleanUnit, refValue: f.refValue });
        const unitOut =
          f.cleanUnit && f.cleanUnit !== "%" ? ` ${f.cleanUnit}` : f.cleanUnit === "%" ? "%" : "";
        parts.push(`${f.canonicalAnalysis} ${val}${unitOut}`);
      }
    }

    if (!parts.length) return null;
    const dateTag = formatHhrFullDate(order);
    const prefix = dateTag ? `Lab HHR (${dateTag}): ` : "Lab HHR: ";
    return `${prefix}${parts.join(" ")}`;
  }

  /**
   * Formats multiple selected SYSLAB orders as consecutive ultra-compact paragraphs
   * separated by a blank line (newest first, matching HHR clinical evolution convention):
   *
   * `Lab HHR (27-09-2026): HTO 40% Hb 13 ...`
   *
   * `Lab HHR (01-05-2026): HTO 39% ...`
   */
  function buildSyslabMultiOrderUltraCompactText(orders, detailsByLink) {
    const valid = (Array.isArray(orders) ? orders : [])
      .map((o) => {
        const k = orderKey(o);
        const detail = detailsByLink?.get ? detailsByLink.get(k) : detailsByLink?.[k];
        return { order: o, detail };
      })
      .filter((x) => x.detail && Array.isArray(x.detail.findings) && x.detail.findings.length > 0)
      .sort((a, b) => parseSyslabOrderTimestamp(b.order) - parseSyslabOrderTimestamp(a.order));

    const paragraphs = valid
      .map(({ order, detail }) => buildSyslabUltraCompactText(order, detail))
      .filter(Boolean);

    return paragraphs.length ? paragraphs.join("\n\n") : null;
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
    const cleanUnit = normalizeSyslabUnit(finding.unit);
    const status = evaluateFindingRange(finding.result, finding.refValue, finding.qualitative, cleanUnit);
    const flag = status === "high" ? " [↑]" : status === "low" ? " [↓]" : "";
    const valWithUnit = [finding.result, cleanUnit].filter(Boolean).join(" ").trim();
    const refPart = finding.refValue ? ` (Ref: ${finding.refValue})` : "";
    const label = normalizeSyslabAnalysisName(finding.analysis, finding.section) || finding.analysis;
    return `- ${label}: ${valWithUnit}${flag}${refPart}`;
  }

  /**
   * Formats a single SYSLAB order's validated findings as a detailed bullet list with reference ranges.
   */
  function buildSyslabOrderClipboardText(order, detail) {
    const prepared = prepareOrderFindings(detail?.findings || []).filter((f) => !f.suppressed);
    if (!prepared.length) return null;

    const headerParts = [order?.date, order?.time].filter(Boolean).join(" ");
    const originPart = order?.origin ? ` · ${order.origin}` : "";
    const heading = `Laboratorio SYSLAB${headerParts ? ` (${headerParts}${originPart})` : ""}:`;

    const grouped = new Map();
    for (const f of prepared) {
      const sec = f.section ? formatSyslabExamChip(f.section) : "Resultados";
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

  /**
   * Builds a deduplicated, clinically sorted multi-date longitudinal lab comparison table
   * (oldest -> newest) across 2–3 orders.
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
      origin: formatSyslabOrigin(o.origin),
      label: [formatCompactOrderDate(o), o.time ? o.time.slice(0, 5) : ""].filter(Boolean).join(" "),
    }));

    const rowMap = new Map();
    for (const o of validOrders) {
      const colKey = orderKey(o);
      const detail = detailsByLink?.get ? detailsByLink.get(colKey) : detailsByLink?.[colKey];
      const prepared = prepareOrderFindings(detail.findings).filter((f) => !f.suppressed);
      for (const f of prepared) {
        const rk = `${specimenDedupeBucket(f.specimen, f.canonicalAnalysis)}||${stripAccentsUpper(f.canonicalAnalysis)}`;
        if (!rowMap.has(rk)) {
          rowMap.set(rk, {
            key: rk,
            section: f.section || "Resultados",
            analysis: f.canonicalAnalysis,
            unit: f.cleanUnit || "",
            refValue: f.refValue || "",
            specimen: f.specimen,
            rank: f.rank,
            essential: f.essential,
            hasAbnormal: f.status === "high" || f.status === "low",
            cells: {},
          });
        }
        const row = rowMap.get(rk);
        if (!row.unit && f.cleanUnit) row.unit = f.cleanUnit;
        if (!row.refValue && f.refValue) row.refValue = f.refValue;
        if (f.essential) row.essential = true;
        if (f.status === "high" || f.status === "low") {
          row.hasAbnormal = true;
          row.essential = true;
        }
        row.cells[colKey] = {
          result: f.result,
          unit: f.cleanUnit,
          refValue: f.refValue,
          qualitative: Boolean(f.qualitative),
          status: f.status,
        };
      }
    }

    const rows = [...rowMap.values()].sort((a, b) => a.rank - b.rank);
    return { columns, rows };
  }

  /**
   * Formats a compact longitudinal trend string (oldest -> newest) for pasting into Eloísa.
   */
  function buildSyslabComparisonClipboardText(model, { onlyEssential = true } = {}) {
    if (
      !model ||
      !Array.isArray(model.columns) ||
      !model.columns.length ||
      !Array.isArray(model.rows) ||
      !model.rows.length
    ) {
      return null;
    }
    const filteredRows = onlyEssential
      ? model.rows.filter((r) => r.essential !== false)
      : model.rows;
    const rowsToEmit = filteredRows.length ? filteredRows : model.rows;

    const datesHeader = model.columns.map((c) => c.label || c.date).join(" -> ");
    const lines = [`Evolución Lab (${datesHeader}):`];
    for (const row of rowsToEmit) {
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
    normalizeSyslabUnit,
    parseSyslabMeasurement,
    evaluateFindingRange,
    classifySyslabSpecimen,
    normalizeSyslabAnalysisName,
    isEssentialSyslabFinding,
    prepareOrderFindings,
    parseValidationSignature,
    formatSyslabExamChip,
    formatSyslabOrigin,
    buildSyslabUltraCompactText,
    buildSyslabMultiOrderUltraCompactText,
    buildSyslabOrderClipboardText,
    buildSyslabComparisonModel,
    buildSyslabComparisonClipboardText,
    checkSyslabHealth,
    searchSyslabExams,
    fetchSyslabDetails,
    fetchSyslabPdf,
  };
});
