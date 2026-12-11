/**
 * MMRAD RIS (ris.mmrad.cl) & Universitas Visor HTTP/session transport engine.
 * UMD module loaded by background.js (importScripts), sidepanel.html, and Node unit tests —
 * zero runtime dependencies, zero stored credentials (uses browser's own live RIS session).
 *
 * Pure HTML/RIS/RUT/PDF-wrapper parsing lives in `lib/mmrad-parser.js`; this module owns
 * network transport, timeout/session handling, sequential alt-DV rescue, and re-exports
 * the full `EloisaMmrad` API unchanged.
 *
 * Security & clinical identity invariants (hueso):
 *  - Every URL is strictly validated against origin `https://ris.mmrad.cl` (no open redirects/SSRF).
 *  - Logged-out RIS pages are explicitly detected (`isLoggedInRisPage`) so a missing session is
 *    NEVER reported as "sin exámenes" (SAVE-01).
 *  - Mistyped check-digit rescue runs sequentially (`concurrency = 1`) and requires BOTH matching
 *    RUT body AND matching patient name tokens (`samePersonName`), flagging `registered_patient_id`
 *    and `registered_patient_name` clearly for clinical verification.
 */
/**
 * @typedef {{ label: string, idprestacion: string, pdf_url: string | null, informe_html_url: string | null }} MmradInforme
 * @typedef {{ title: string | null, technique: string | null, antecedentesClinicos: string | null, findings: string | null, impression: string | null, rawText: string }} MmradReport
 * @typedef {{
 *   nombre_examen: string,
 *   fecha_examen: string,
 *   fecha_asignacion: string,
 *   mod: string,
 *   estado: string,
 *   pdf_url: string | null,
 *   dicom_url: string | null,
 *   informe_html_url: string | null,
 *   informes: MmradInforme[],
 *   portal_web_receipt_url: string | null,
 *   report: MmradReport | null,
 *   registered_patient_id?: string,
 *   registered_patient_name?: string,
 * }} MmradExam
 * @typedef {{ patientId: string, patientName: string, exam: MmradExam }} MmradExamRow
 * @typedef {{
 *   MMRAD_BASE_URL: string,
 *   MMRAD_ORIGIN_PATTERN: string,
 *   MMRAD_HOME_URL: string,
 *   MMRAD_DASHBOARD_URL: string,
 *   MAX_PDF_BYTES: number,
 *   uint8ToBase64(bytes: Uint8Array): string,
 *   hasPdfMagicHeader(bytes: Uint8Array): boolean,
 *   isReportedCtModality(mod: unknown, examName?: string): boolean,
 *   extractEmbeddedPdfFromMmradHtml(html: string): { tooLarge: boolean, bytes: Uint8Array | null, base64: string } | null,
 *   normalizeMmradUrl(rawUrl: unknown): string | null,
 *   isLoggedInRisPage(html: string): boolean,
 *   extractSearchActionUrl(html: string): string | null,
 *   cleanRutForMmrad(rut: unknown): string,
 *   otherRutVerifierVariants(rut: string): string[],
 *   isSameRutWithOtherVerifier(rutA: string, rutB: string): boolean,
 *   samePersonName(a: string, b: string): boolean,
 *   parseExamRowsFromHTML(html: string): MmradExamRow[],
 *   examKey(exam: MmradExam): string,
 *   parseMMRADReportSections(html: string): MmradReport | null,
 * }} MmradParserApi
 * @typedef {Error & { code?: string }} MmradCodedError
 */
((root, factory) => {
  const parser =
    root.EloisaMmradParser ||
    (typeof require === "function" ? require("./mmrad-parser.js") : null);
  const api = factory(parser);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaMmrad = api;
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {MmradParserApi} */ parser) => {
  const {
    MMRAD_BASE_URL,
    MMRAD_ORIGIN_PATTERN,
    MMRAD_HOME_URL,
    MMRAD_DASHBOARD_URL,
    MAX_PDF_BYTES,
    uint8ToBase64,
    hasPdfMagicHeader,
    isReportedCtModality,
    extractEmbeddedPdfFromMmradHtml,
    normalizeMmradUrl,
    isLoggedInRisPage,
    extractSearchActionUrl,
    cleanRutForMmrad,
    otherRutVerifierVariants,
    isSameRutWithOtherVerifier,
    samePersonName,
    parseExamRowsFromHTML,
    examKey,
    parseMMRADReportSections,
  } = parser;

  const DEFAULT_TIMEOUT_MS = 20000;

  function todayRisDate(now = new Date()) {
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyy = now.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  /** @param {unknown} isoDate */
  function isoToRisDate(isoDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ""))) return "";
    const [y, m, d] = String(isoDate).split("-");
    return `${d}/${m}/${y}`;
  }

  /** @param {typeof fetch} fetchImpl @param {string} url @param {RequestInit} [init] @param {number} [timeoutMs] */
  async function timedFetch(fetchImpl, url, init = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const safeUrl = normalizeMmradUrl(url);
    if (!safeUrl) throw new Error("Destino MMRAD no permitido.");
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.max(4000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
      : null;
    try {
      return await fetchImpl(safeUrl, {
        credentials: "include",
        ...init,
        signal: controller ? controller.signal : init.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** @param {Response} response */
  async function decodeReportHtml(response) {
    if (typeof response.arrayBuffer === "function") {
      const buf = await response.arrayBuffer();
      const ct = String(response.headers?.get?.("content-type") || "").toLowerCase();
      if (/charset\s*=\s*(?:iso-8859-1|latin1|windows-1252)/i.test(ct)) {
        try {
          return new TextDecoder("latin1").decode(buf);
        } catch {
          return new TextDecoder("utf-8").decode(buf);
        }
      }
      // Prefer strict UTF-8 first (2026 MMRAD HTML5 reports are UTF-8); fall back to
      // Latin-1 cleanly when legacy ISO-8859-1 bytes are returned.
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(buf);
      } catch {
        try {
          return new TextDecoder("latin1").decode(buf);
        } catch {
          return new TextDecoder("utf-8").decode(buf);
        }
      }
    }
    return await response.text();
  }

  /**
   * Executes a live MMRAD RIS search using the user's own authenticated browser session.
   * Zero credentials are stored or transmitted by the extension.
   * @param {{ fetchImpl?: typeof fetch, rut: string, patientName?: string, includeAltDv?: boolean, dateFrom?: string, dateTo?: string, timeoutMs?: number, now?: Date }} opts
   */
  async function searchMmradExams({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    rut,
    patientName = "",
    includeAltDv = false,
    dateFrom = "",
    dateTo = "",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = new Date(),
  }) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "MMRAD_ERROR", error: "Fetch no disponible." };
    }
    const cleanRut = cleanRutForMmrad(rut);
    if (!cleanRut) {
      return { ok: false, code: "MMRAD_ERROR", error: "RUT del paciente requerido para buscar en MMRAD." };
    }

    try {
      // Step 1: Load dashboard with existing Chrome cookies -> check live RIS session & form action
      const dashRes = await timedFetch(fetchImpl, MMRAD_DASHBOARD_URL, { method: "GET" }, timeoutMs);
      if (!dashRes || dashRes.status >= 400) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: `MMRAD respondió con estado ${dashRes?.status || "desconocido"}.`,
        };
      }
      const dashHtml = await dashRes.text();
      if (!isLoggedInRisPage(dashHtml)) {
        return {
          ok: false,
          code: "MMRAD_NOT_LOGGED_IN",
          error: "No hay una sesión activa en MMRAD (ris.mmrad.cl).",
        };
      }
      const searchActionUrl = extractSearchActionUrl(dashHtml);
      if (!searchActionUrl) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "No se encontró el formulario de búsqueda en la página actual de MMRAD.",
        };
      }

      const fromStr = isoToRisDate(dateFrom) || "01/01/1900";
      const toStr = isoToRisDate(dateTo) || todayRisDate(now);

      const postSearch = async (/** @type {string} */ targetRut) => {
        const body = new URLSearchParams({
          idpaciente: targetRut,
          fechaexamendesde: fromStr,
          fechaexamenhasta: toStr,
        }).toString();
        const res = await timedFetch(
          fetchImpl,
          searchActionUrl,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body,
          },
          timeoutMs
        );
        if (!res || res.status < 200 || res.status >= 300) {
          throw new Error(`Error HTTP ${res?.status || 0} al consultar MMRAD.`);
        }
        const html = await res.text();
        if (!isLoggedInRisPage(html)) {
          const err = new Error("Tu sesión de MMRAD expiró.");
          /** @type {MmradCodedError} */ (err).code = "MMRAD_NOT_LOGGED_IN";
          throw err;
        }
        return parseExamRowsFromHTML(html);
      };

      const exactRows = await postSearch(cleanRut);
      const exactExams = exactRows.map((r) => r.exam);
      const seen = new Set(exactExams.map(examKey));
      /** @type {MmradExam[]} */
      const allExams = [...exactExams];

      /** @type {"complete" | "partial" | null} */
      let altDvStatus = null;
      if (includeAltDv && String(patientName || "").trim()) {
        const variants = otherRutVerifierVariants(cleanRut);
        let complete = true;
        // Strictly sequential (concurrency = 1): parallel searches in one RIS session drop rows
        for (const variant of variants) {
          try {
            const rows = await postSearch(variant);
            for (const row of rows) {
              if (
                isSameRutWithOtherVerifier(cleanRut, row.patientId) &&
                samePersonName(patientName, row.patientName)
              ) {
                const k = examKey(row.exam);
                if (!seen.has(k)) {
                  seen.add(k);
                  allExams.push({
                    ...row.exam,
                    registered_patient_id: row.patientId.trim(),
                    registered_patient_name: row.patientName.trim(),
                  });
                }
              }
            }
          } catch (variantErr) {
            if (/** @type {{ code?: string } | null} */ (variantErr)?.code === "MMRAD_NOT_LOGGED_IN") throw variantErr;
            complete = false;
          }
        }
        altDvStatus = complete ? "complete" : "partial";
      }

      return {
        ok: true,
        rut: cleanRut,
        examenes: allExams,
        check_digit_search: altDvStatus,
      };
    } catch (err) {
      if (/** @type {{ code?: string } | null} */ (err)?.code === "MMRAD_NOT_LOGGED_IN") {
        return {
          ok: false,
          code: "MMRAD_NOT_LOGGED_IN",
          error: err instanceof Error ? err.message : String(err),
        };
      }
      if (err instanceof Error && err.name === "AbortError") {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "La consulta a MMRAD tardó demasiado. Intenta nuevamente.",
        };
      }
      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: `No fue posible consultar MMRAD: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** @param {{ fetchImpl?: typeof fetch, reportUrl: string, timeoutMs?: number }} opts */
  async function fetchMmradReport({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    reportUrl,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const safeUrl = normalizeMmradUrl(reportUrl);
    if (!safeUrl) {
      return { ok: false, code: "MMRAD_ERROR", error: "Enlace de informe MMRAD no permitido." };
    }
    try {
      const res = await timedFetch(fetchImpl, safeUrl, { method: "GET" }, timeoutMs);
      if (!res || !res.ok) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: `No se pudo cargar el informe MMRAD (${res?.status || "error"}).`,
        };
      }
      const html = await decodeReportHtml(res);
      if (html.includes("_58_login")) {
        return {
          ok: false,
          code: "MMRAD_NOT_LOGGED_IN",
          error: "Tu sesión de MMRAD expiró. Vuelve a iniciar sesión.",
        };
      }
      const report = parseMMRADReportSections(html);
      if (!report) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "El informe de MMRAD llegó vacío o sin texto legible.",
        };
      }
      return { ok: true, report };
    } catch (err) {
      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: `Error al leer informe MMRAD: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** @param {{ fetchImpl?: typeof fetch, pdfUrl: string, fileName?: string, timeoutMs?: number }} opts */
  async function fetchMmradPdf({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    pdfUrl,
    fileName = "informe_mmrad.pdf",
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const safeUrl = normalizeMmradUrl(pdfUrl);
    if (!safeUrl) {
      return { ok: false, code: "MMRAD_ERROR", error: "Enlace PDF de MMRAD no permitido." };
    }
    try {
      const res = await timedFetch(
        fetchImpl,
        safeUrl,
        { method: "GET", headers: { Accept: "application/pdf, */*" } },
        timeoutMs
      );
      if (!res || !res.ok) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: `No se pudo descargar el PDF desde MMRAD (${res?.status || "error"}).`,
        };
      }
      const buf = await res.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (!bytes.length) {
        return { ok: false, code: "MMRAD_ERROR", error: "MMRAD devolvió un archivo PDF vacío." };
      }
      if (bytes.length > MAX_PDF_BYTES) {
        return { ok: false, code: "MMRAD_ERROR", error: "El PDF de MMRAD supera el límite permitido." };
      }
      const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
      if (hasPdfMagicHeader(bytes)) {
        return {
          ok: true,
          base64: uint8ToBase64(bytes),
          mimeType: "application/pdf",
          fileName,
          size: bytes.length,
        };
      }

      // New MMRAD `/portlet_action/pdf/ver` returns an HTML wrapper (`<title>Descargando PDF...</title>`)
      // with the full Base64-encoded PDF embedded inside a `<script>` (`var c="JVBERi0..."`).
      const htmlText = new TextDecoder("utf-8").decode(bytes);
      if (htmlText.includes("_58_login")) {
        return {
          ok: false,
          code: "MMRAD_NOT_LOGGED_IN",
          error: "Tu sesión de MMRAD expiró. Vuelve a iniciar sesión.",
        };
      }

      const embedded = extractEmbeddedPdfFromMmradHtml(htmlText);
      if (embedded?.tooLarge) {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "El PDF de MMRAD supera el límite permitido.",
        };
      }
      if (embedded?.bytes && embedded.base64) {
        return {
          ok: true,
          base64: embedded.base64,
          mimeType: "application/pdf",
          fileName,
          size: embedded.bytes.length,
        };
      }

      if (contentType.includes("pdf")) {
        return {
          ok: true,
          base64: uint8ToBase64(bytes),
          mimeType: "application/pdf",
          fileName,
          size: bytes.length,
        };
      }

      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: "MMRAD no devolvió un archivo PDF válido para este examen.",
      };
    } catch (err) {
      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: `Error al descargar PDF MMRAD: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return {
    MMRAD_BASE_URL,
    MMRAD_ORIGIN_PATTERN,
    MMRAD_HOME_URL,
    MMRAD_DASHBOARD_URL,
    isReportedCtModality,
    extractEmbeddedPdfFromMmradHtml,
    normalizeMmradUrl,
    isLoggedInRisPage,
    extractSearchActionUrl,
    cleanRutForMmrad,
    otherRutVerifierVariants,
    isSameRutWithOtherVerifier,
    samePersonName,
    parseExamRowsFromHTML,
    examKey,
    parseMMRADReportSections,
    searchMmradExams,
    fetchMmradReport,
    fetchMmradPdf,
  };
});
