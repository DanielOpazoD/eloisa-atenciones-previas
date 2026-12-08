/**
 * SYSLAB Laboratory Bridge integration engine (Mac Mini Express bridge + ngrok HTTPS tunnel).
 * Classic UMD module loaded by background.js (importScripts), sidepanel.html, and Node tests —
 * delegates shared Bearer/ngrok HTTP hygiene to `lib/mac-bridge-http.js`.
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
  /** @type {{ EloisaSyslab?: EloisaSyslabApi }} */ (root).EloisaSyslab = api;
})(typeof globalThis !== "undefined" ? globalThis : self, /** @param {EloisaMacBridgeHttpApi} Http */ (Http) => {
  const DEFAULT_SYSLAB_BASE_URL = Http.DEFAULT_MAC_BRIDGE_BASE_URL;
  const DEFAULT_SYSLAB_ORIGIN_PATTERN = Http.DEFAULT_MAC_BRIDGE_ORIGIN_PATTERN;
  const SYSLAB_MIN_TOKEN_LENGTH = Http.MAC_BRIDGE_MIN_TOKEN_LENGTH;
  const SYSLAB_DETAILS_MAX_BATCH = 3;
  const SYSLAB_MAX_PDF_BYTES = 4 * 1024 * 1024;
  const DEFAULT_HEALTH_TIMEOUT_MS = 15000;
  const DEFAULT_SEARCH_TIMEOUT_MS = 35000;
  const DEFAULT_DETAILS_TIMEOUT_MS = 55000;
  const DEFAULT_PDF_TIMEOUT_MS = 65000;

  const SYSLAB_TRANSPORT_OPTS = Object.freeze({
    errorCode: "SYSLAB_ERROR",
    invalidConfigCode: "SYSLAB_INVALID_CONFIG",
    invalidUrlError: "URL del puente SYSLAB inválida. Debe ser HTTPS (o localhost/127.0.0.1).",
    missingTokenError: "Falta configurar el token del puente SYSLAB (SYSLAB_EXTENSION_TOKEN).",
    shortTokenError: `El token SYSLAB debe tener al menos ${SYSLAB_MIN_TOKEN_LENGTH} caracteres.`,
  });

  const normalizeSyslabBaseUrl = Http.normalizeBridgeBaseUrl;
  const getSyslabOriginPattern = Http.getBridgeOriginPattern;

  /** @param {unknown} rawToken */
  function validateSyslabToken(rawToken) {
    return Http.validateBridgeToken(rawToken, {
      missingError: SYSLAB_TRANSPORT_OPTS.missingTokenError,
      shortError: SYSLAB_TRANSPORT_OPTS.shortTokenError,
    });
  }

  /** @param {unknown} message @param {string} [token] */
  function sanitizeSyslabError(message, token = "") {
    return Http.sanitizeBridgeError(message, token, "Error al comunicarse con el puente SYSLAB.");
  }

  /**
   * Extracts the numeric RUT body (5–9 digits, NO check digit, NO dots, NO hyphen)
   * from a full Chilean RUT+DV string supplied by Eloísa.
   * @param {unknown} fullRut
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
   * Normalizes a RUT parameter passed to `GET /api/exams?rut=...`.
   * @param {unknown} rut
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

  /** @param {Response} res @param {string} token */
  function parseJsonResponse(res, token) {
    return Http.parseBridgeJsonResponse(res, token, {
      invalidJsonError: "Respuesta JSON inválida desde el puente SYSLAB.",
    });
  }

  /** @param {number} status @param {Record<string, unknown> | null} json @param {string} token @param {string} fallbackMsg */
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

  /** @param {unknown} raw */
  function normalizeFinding(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    /** @type {{ section: string, analysis: string, result: string, unit: string, refValue: string, qualitative?: boolean }} */
    const finding = {
      section: String(rec.section || "").trim(),
      analysis: String(rec.analysis || "").trim(),
      result: String(rec.result ?? "").trim(),
      unit: String(rec.unit || "").trim(),
      refValue: String(rec.refValue || "").trim(),
    };
    if (rec.qualitative === true) finding.qualitative = true;
    if (!finding.analysis && !finding.result) return null;
    return finding;
  }

  /** @param {unknown} raw */
  function normalizeOrder(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const link = String(rec.link || "").trim();
    const id = String(rec.id || link || "").trim();
    if (!id && !link) return null;
    return {
      id,
      link,
      date: String(rec.date || "").trim(),
      time: String(rec.time || "").trim(),
      patientName: String(rec.patientName || "").trim(),
      origin: String(rec.origin || "").trim(),
      exams: Array.isArray(rec.exams)
        ? rec.exams.map((x) => String(x || "").trim()).filter(Boolean)
        : [],
      validationSignature: String(rec.validationSignature || "").trim(),
    };
  }

  /** @param {unknown} order */
  function orderKey(order) {
    const rec = order && typeof order === "object" ? /** @type {Record<string, unknown>} */ (order) : null;
    return String(rec?.link || rec?.id || "");
  }

  /**
   * Checks `GET /health` on the Mac Mini SYSLAB bridge.
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, timeoutMs?: number }} opts
   */
  async function checkSyslabHealth({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, SYSLAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;

    try {
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        `${pre.cleanBase}/health`,
        { method: "GET", headers: Http.buildBridgeHeaders(pre.token, { Accept: "application/json" }) },
        timeoutMs,
        DEFAULT_HEALTH_TIMEOUT_MS
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
      if (!res.ok) {
        return classifyHttpError(res.status, parsed.json, pre.token, "No se pudo verificar el estado del puente SYSLAB");
      }
      const data = parsed.json;
      const connected = Boolean(data.connected);
      if (!connected) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          connected: false,
          service: String(data.service || ""),
          version: String(data.version || ""),
          error: sanitizeSyslabError(data.error || "El puente SYSLAB respondió connected: false.", pre.token),
        };
      }
      return {
        ok: true,
        connected: true,
        service: String(data.service || "SYSLAB Bridge"),
        version: String(data.version || ""),
      };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "SYSLAB_ERROR", error: "Tiempo de espera agotado al verificar /health del puente SYSLAB." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "SYSLAB_ERROR", error: sanitizeSyslabError(`No se pudo conectar al puente SYSLAB: ${msg}`, pre.token) };
    }
  }

  /**
   * Lists patient exam orders via `GET /api/exams?rut=<5-9 digit body>`.
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, rut: string, timeoutMs?: number }} opts
   */
  async function searchSyslabExams({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    rut,
    timeoutMs = DEFAULT_SEARCH_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, SYSLAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const rutBody = normalizeSyslabRutBody(rut);
    if (!rutBody) {
      return {
        ok: false,
        code: "SYSLAB_ERROR",
        error: "RUT inválido para SYSLAB (se requieren 5 a 9 dígitos sin DV, puntos ni guion).",
      };
    }

    try {
      const url = `${pre.cleanBase}/api/exams?rut=${encodeURIComponent(rutBody)}`;
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        url,
        { method: "GET", headers: Http.buildBridgeHeaders(pre.token, { Accept: "application/json" }) },
        timeoutMs,
        DEFAULT_SEARCH_TIMEOUT_MS
      );
      const parsed = await parseJsonResponse(res, pre.token);
      if (!parsed.ok) return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
      if (!res.ok) {
        return classifyHttpError(res.status, parsed.json, pre.token, "No se pudieron consultar los exámenes en SYSLAB");
      }
      const payload = parsed.json;
      if (payload.success === false) {
        return {
          ok: false,
          code: "SYSLAB_ERROR",
          error: sanitizeSyslabError(payload.error || "SYSLAB rechazó la consulta de exámenes.", pre.token),
        };
      }
      const rawList = Array.isArray(payload.data) ? payload.data : [];
      return { ok: true, rut: rutBody, data: rawList.map(normalizeOrder).filter(Boolean) };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "SYSLAB_ERROR", error: "La consulta de órdenes a SYSLAB tardó demasiado. Intenta nuevamente." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "SYSLAB_ERROR", error: sanitizeSyslabError(`Error al consultar SYSLAB: ${msg}`, pre.token) };
    }
  }

  /**
   * Verifies that every link in a batch is cleanly accounted for in `data` or `omittedUrls`
   * with zero per-item errors (prevents showing incomplete lab analysis as complete).
   * @param {string[]} batch @param {Record<string, unknown>} payload
   * @returns {{ ok: true, data: Array<{ url: string, findings: ReturnType<typeof normalizeFinding>[] }>, omittedUrls: string[] } | { ok: false, error: string }}
   */
  function validateDetailsBatchResponse(batch, payload) {
    const rawData = Array.isArray(payload?.data) ? payload.data : [];
    const omitted = Array.isArray(payload?.omittedUrls)
      ? payload.omittedUrls.map((u) => String(u || "").trim()).filter(Boolean)
      : [];

    /** @type {Map<string, { url: string, findings: NonNullable<ReturnType<typeof normalizeFinding>>[] }>} */
    const byUrl = new Map();
    for (const item of rawData) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = /** @type {Record<string, unknown>} */ (item);
      const u = String(rec.url || "").trim();
      if (!u || byUrl.has(u)) {
        return { ok: false, error: "SYSLAB devolvió un lote de resultados inconsistente." };
      }
      if (rec.error) {
        return { ok: false, error: String(rec.error || "SYSLAB reportó error al leer uno de los informes.") };
      }
      const findings = (Array.isArray(rec.findings) ? rec.findings : [])
        .map(normalizeFinding)
        .filter((f) => f !== null);
      byUrl.set(u, { url: u, findings });
    }

    const accounted = new Set([...byUrl.keys(), ...omitted]);
    if (accounted.size !== batch.length || batch.some((u) => !accounted.has(u))) {
      return {
        ok: false,
        error: "SYSLAB devolvió un lote incompleto o inconsistente. No se mostrará un análisis parcial.",
      };
    }

    const orderedData = batch
      .map((u) => byUrl.get(u))
      .filter((entry) => entry !== undefined);
    return { ok: true, data: orderedData, omittedUrls: omitted };
  }

  /**
   * Fetches structured findings via `POST /api/exams/details` in sequential batches of max 3 links.
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, links: string[], timeoutMs?: number }} opts
   */
  async function fetchSyslabDetails({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    links,
    timeoutMs = DEFAULT_DETAILS_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, SYSLAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const distinctLinks = [
      ...new Set((Array.isArray(links) ? links : []).map((l) => String(l || "").trim()).filter(Boolean)),
    ];
    if (!distinctLinks.length) {
      return { ok: false, code: "SYSLAB_ERROR", error: "Selecciona al menos un examen válido para consultar detalles." };
    }

    const aggregatedData = [];
    /** @type {string[]} */
    const aggregatedOmitted = [];

    try {
      for (let offset = 0; offset < distinctLinks.length; offset += SYSLAB_DETAILS_MAX_BATCH) {
        const batch = distinctLinks.slice(offset, offset + SYSLAB_DETAILS_MAX_BATCH);
        const res = await Http.timedBridgeFetch(
          pre.fetchFn,
          `${pre.cleanBase}/api/exams/details`,
          {
            method: "POST",
            headers: Http.buildBridgeHeaders(pre.token, {
              "Content-Type": "application/json",
              Accept: "application/json",
            }),
            body: JSON.stringify({ links: batch }),
          },
          timeoutMs,
          DEFAULT_DETAILS_TIMEOUT_MS
        );
        const parsed = await parseJsonResponse(res, pre.token);
        if (!parsed.ok) return { ok: false, code: "SYSLAB_ERROR", status: res.status, error: parsed.error };
        if (!res.ok) {
          if (res.status === 400 || res.status === 410) {
            return {
              ok: false,
              code: "SYSLAB_ERROR",
              status: res.status,
              error: sanitizeSyslabError(
                parsed.json.error ||
                  "El enlace temporal del informe expiró o es inválido. Pulsa ↻ Actualizar y reintenta.",
                pre.token
              ),
            };
          }
          return classifyHttpError(res.status, parsed.json, pre.token, "No se pudieron leer los resultados de laboratorio");
        }
        const payload = parsed.json;
        if (payload.success === false) {
          return {
            ok: false,
            code: "SYSLAB_ERROR",
            error: sanitizeSyslabError(payload.error || "SYSLAB no pudo leer los detalles del informe.", pre.token),
          };
        }
        const checked = validateDetailsBatchResponse(batch, payload);
        if (!checked.ok) {
          return { ok: false, code: "SYSLAB_ERROR", error: sanitizeSyslabError(checked.error, pre.token) };
        }
        aggregatedData.push(...checked.data);
        aggregatedOmitted.push(...checked.omittedUrls);
      }

      return { ok: true, data: aggregatedData, omittedUrls: [...new Set(aggregatedOmitted)] };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { ok: false, code: "SYSLAB_ERROR", error: "La lectura de resultados en SYSLAB tardó demasiado. Intenta nuevamente." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "SYSLAB_ERROR", error: sanitizeSyslabError(`Error al leer resultados SYSLAB: ${msg}`, pre.token) };
    }
  }

  /**
   * Downloads an official lab PDF via `GET /api/exams/pdf?link=<opaque_link>` (max 4 MiB).
   * @param {{ fetchImpl?: typeof fetch | null, baseUrl?: string, token: string, link: string, fileName?: string, timeoutMs?: number }} opts
   */
  async function fetchSyslabPdf({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    baseUrl = DEFAULT_SYSLAB_BASE_URL,
    token,
    link,
    fileName = "laboratorio_syslab.pdf",
    timeoutMs = DEFAULT_PDF_TIMEOUT_MS,
  }) {
    const pre = Http.validateBridgeTransportArgs(fetchImpl, baseUrl, token, SYSLAB_TRANSPORT_OPTS);
    if (!pre.ok) return pre.errorRes;
    const cleanLink = String(link || "").trim();
    if (!cleanLink) {
      return { ok: false, code: "SYSLAB_ERROR", error: "Enlace de PDF SYSLAB requerido." };
    }

    try {
      const url = `${pre.cleanBase}/api/exams/pdf?link=${encodeURIComponent(cleanLink)}`;
      const res = await Http.timedBridgeFetch(
        pre.fetchFn,
        url,
        { method: "GET", headers: Http.buildBridgeHeaders(pre.token, { Accept: "application/pdf, */*" }) },
        timeoutMs,
        DEFAULT_PDF_TIMEOUT_MS
      );

      if (!res || !res.ok) {
        const parsed = res ? await parseJsonResponse(res, pre.token) : null;
        const json = parsed && parsed.ok ? parsed.json : null;
        if (res && (res.status === 400 || res.status === 404 || res.status === 410)) {
          return {
            ok: false,
            code: "SYSLAB_ERROR",
            status: res.status,
            error: sanitizeSyslabError(
              json?.error ||
                "El enlace temporal del PDF expiró (vigencia 30 min) o no está disponible. Pulsa ↻ Actualizar y reintenta.",
              pre.token
            ),
          };
        }
        return classifyHttpError(res?.status || 0, json, pre.token, "No se pudo descargar el PDF desde SYSLAB");
      }

      const contentLength = Number(res.headers?.get?.("content-length") || 0);
      if (contentLength > SYSLAB_MAX_PDF_BYTES) {
        return { ok: false, code: "SYSLAB_ERROR", error: "El PDF de SYSLAB supera el límite máximo permitido de 4 MiB." };
      }

      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) return { ok: false, code: "SYSLAB_ERROR", error: "SYSLAB devolvió un PDF vacío." };
      if (bytes.length > SYSLAB_MAX_PDF_BYTES) {
        return { ok: false, code: "SYSLAB_ERROR", error: "El PDF de SYSLAB supera el límite máximo permitido de 4 MiB." };
      }

      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (!Http.hasPdfMagic(bytes, false) && !contentType.includes("pdf")) {
        return { ok: false, code: "SYSLAB_ERROR", error: "El puente SYSLAB no devolvió un archivo PDF válido para esta orden." };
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
        return { ok: false, code: "SYSLAB_ERROR", error: "La descarga del PDF desde SYSLAB tardó demasiado. Intenta nuevamente." };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: "SYSLAB_ERROR", error: sanitizeSyslabError(`Error al descargar PDF SYSLAB: ${msg}`, pre.token) };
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
