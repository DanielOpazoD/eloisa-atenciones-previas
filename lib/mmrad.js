/**
 * MMRAD RIS (ris.mmrad.cl) & Universitas Visor integration engine.
 * UMD module loaded by background.js (importScripts) and Node unit tests — zero
 * runtime dependencies, zero stored credentials (uses browser's own live RIS session).
 *
 * Security & clinical identity invariants (hueso):
 *  - Every URL is strictly validated against origin `https://ris.mmrad.cl` (no open redirects/SSRF).
 *  - Logged-out RIS pages are explicitly detected (`isLoggedInRisPage`) so a missing session is
 *    NEVER reported as "sin exámenes" (SAVE-01).
 *  - Mistyped check-digit rescue runs sequentially (`concurrency = 1`) and requires BOTH matching
 *    RUT body AND matching patient name tokens (`samePersonName`), flagging `registered_patient_id`
 *    and `registered_patient_name` clearly for clinical verification.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaMmrad = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const MMRAD_BASE_URL = "https://ris.mmrad.cl";
  const MMRAD_ORIGIN_PATTERN = "https://ris.mmrad.cl/*";
  const MMRAD_HOME_URL = `${MMRAD_BASE_URL}/web/guest/home`;
  const MMRAD_DASHBOARD_URL = `${MMRAD_BASE_URL}/group/hhangaroa`;
  const DEFAULT_TIMEOUT_MS = 20000;
  const MAX_PDF_BYTES = 18 * 1024 * 1024;

  const NAME_PARTICLES = new Set([
    "DA",
    "DAS",
    "DE",
    "DEL",
    "DO",
    "DOS",
    "LA",
    "LAS",
    "LOS",
    "VAN",
    "VON",
    "Y",
  ]);

  const REPORT_STOP_PATTERNS = [
    /^SALUDA ATENTAMENTE$/i,
    /^IMPRIMIR$/i,
    /^SAVE PDF$/i,
    /^VAR\s+/i,
    /^FUNCTION\s+/i,
    /^HTML2CANVAS/i,
    /^WINDOW\.OPEN/i,
    /^DOC\./i,
    /^\}$/i,
  ];

  function stripAccents(str) {
    return String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function decodeHtmlEntities(text) {
    return String(text || "")
      .replace(/&#039;/g, "'")
      .replace(/&#39;/g, "'")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"');
  }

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

  function normalizeMmradUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    let normalized = decodeHtmlEntities(rawUrl).trim();
    const winMatch = normalized.match(/window\.open\(['"]([^'"]+)['"]/i);
    if (winMatch && winMatch[1]) normalized = winMatch[1].trim();
    try {
      const url = new URL(normalized, MMRAD_BASE_URL);
      if (url.origin !== MMRAD_BASE_URL || url.username || url.password) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  function isLoggedInRisPage(html) {
    const s = String(html || "");
    return !s.includes("_58_login") && /name="[^"]*idpaciente"/.test(s);
  }

  function extractSearchActionUrl(html) {
    const decoded = decodeHtmlEntities(html);
    const match = decoded.match(/action="(https:\/\/ris\.mmrad\.cl[^"]*examenportlet[^"]*)"/i);
    return match && match[1] ? normalizeMmradUrl(match[1]) : null;
  }

  function cleanRutForMmrad(rut) {
    const raw = String(rut || "")
      .replace(/\./g, "")
      .replace(/\s+/g, "")
      .toUpperCase();
    if (!raw) return "";
    if (/^\d{6,9}-[0-9K]$/.test(raw)) return raw;
    const compact = raw.replace(/[^0-9K]/g, "");
    if (compact.length < 7 || compact.length > 10) return raw;
    return `${compact.slice(0, -1)}-${compact.slice(-1)}`;
  }

  function computeRutDv(bodyDigits) {
    let sum = 0;
    let mul = 2;
    for (let i = bodyDigits.length - 1; i >= 0; i -= 1) {
      sum += Number(bodyDigits[i]) * mul;
      mul = mul === 7 ? 2 : mul + 1;
    }
    const rem = 11 - (sum % 11);
    if (rem === 11) return "0";
    if (rem === 10) return "K";
    return String(rem);
  }

  function otherRutVerifierVariants(rut) {
    const cleaned = cleanRutForMmrad(rut);
    const m = cleaned.match(/^(\d{6,9})-([0-9K])$/);
    if (!m) return [];
    const body = m[1];
    const currentDv = m[2];
    const validDv = computeRutDv(body);
    const excluded = new Set([currentDv, validDv]);
    const all = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "K"];
    // If the supplied RUT itself had a non-standard DV, still check validDv first
    const ordered = validDv !== currentDv ? [validDv, ...all.filter((v) => !excluded.has(v))] : all.filter((v) => v !== currentDv);
    return ordered.map((v) => `${body}-${v}`);
  }

  function isSameRutWithOtherVerifier(rutA, rutB) {
    const a = cleanRutForMmrad(rutA).match(/^(\d{6,9})-([0-9K])$/);
    const b = cleanRutForMmrad(rutB).match(/^(\d{6,9})-([0-9K])$/);
    if (!a || !b) return false;
    return a[1] === b[1] && a[2] !== b[2];
  }

  function nameTokens(value) {
    return new Set(
      stripAccents(value)
        .toUpperCase()
        .split(/[^A-Z]+/)
        .filter((token) => token.length >= 2 && !NAME_PARTICLES.has(token))
    );
  }

  function samePersonName(a, b) {
    const left = nameTokens(a);
    const right = nameTokens(b);
    const [shorter, longer] = left.size <= right.size ? [left, right] : [right, left];
    if (shorter.size < 2) return false;
    for (const token of shorter) {
      if (!longer.has(token)) return false;
    }
    return true;
  }

  function extractActionUrlFromFragment(fragment) {
    const winMatch = fragment.match(/window\.open\(['"]([^'"]+)['"]/i);
    if (winMatch && winMatch[1]) return normalizeMmradUrl(winMatch[1]);
    const hrefMatch = fragment.match(/href=["']([^"']+)["']/i);
    if (hrefMatch && hrefMatch[1]) return normalizeMmradUrl(hrefMatch[1]);
    return null;
  }

  function extractActionUrlByLabel(rowHtml, label) {
    const decoded = decodeHtmlEntities(rowHtml);
    const labelIndex = decoded.toLowerCase().indexOf(label.toLowerCase());
    if (labelIndex < 0) return null;
    const anchorStart = decoded.lastIndexOf("<a", labelIndex);
    const anchorEnd = decoded.indexOf("</a>", labelIndex);
    if (anchorStart >= 0 && anchorEnd > labelIndex) {
      const anchorUrl = extractActionUrlFromFragment(decoded.slice(anchorStart, anchorEnd + 4));
      if (anchorUrl) return anchorUrl;
    }
    const nearby = decoded.slice(Math.max(0, labelIndex - 700), labelIndex + 700);
    return extractActionUrlFromFragment(nearby);
  }

  function parseExamRowsFromHTML(html) {
    const decoded = decodeHtmlEntities(html);
    const rows = [];
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(decoded)) !== null) {
      const rowHtml = rowMatch[1];
      if (!rowHtml) continue;

      const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      const tds = [];
      let tdMatch;
      while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
        tds.push(
          String(tdMatch[1] || "")
            .replace(/<[^>]+>/g, "")
            .replace(/\s+/g, " ")
            .trim()
        );
      }

      if (tds.length < 14 || !tds[8] || !tds[10]) continue;

      const pdfMatch = rowHtml.match(/href="([^"]*informePDF[^"]*)"/i);
      const pdfUrl = normalizeMmradUrl(pdfMatch?.[1] || null);

      let dicomUrl = null;
      const legacyMatch = rowHtml.match(
        /window\.open\('(\/ingrad-ris-informehtml\/UtilServlet\?a=3[^']+)'/i
      );
      if (legacyMatch && legacyMatch[1]) {
        dicomUrl = normalizeMmradUrl(`${MMRAD_BASE_URL}${legacyMatch[1]}`);
      }
      // Prefer Visualizador Universitas (`abrirestudio`) when present
      const uniMatch = rowHtml.match(
        /window\.open\('(https:\/\/ris\.mmrad\.cl\/group\/[^']*abrirestudio[^']*)'/i
      );
      const uniUrl = normalizeMmradUrl(uniMatch?.[1] || null);
      if (uniUrl) dicomUrl = uniUrl;

      let informeHtmlUrl = null;
      const reportPatterns = [
        /href="([^"]*(?:informehtml|UtilServlet\?a=1)[^"]*)"/i,
        /window\.open\('([^']*(?:informehtml|UtilServlet\?a=1)[^']*)'/i,
        /javascript:window\.open\('([^']*(?:informehtml|UtilServlet\?a=1)[^']*)'\);?/i,
      ];
      for (const pat of reportPatterns) {
        const m = rowHtml.match(pat);
        if (m && m[1]) {
          informeHtmlUrl = normalizeMmradUrl(m[1]);
          break;
        }
      }

      const portalWebReceiptUrl = extractActionUrlByLabel(
        rowHtml,
        "Comprobante Portal Web paciente"
      );

      rows.push({
        patientId: tds[8] || "",
        patientName: tds[9] || "",
        exam: {
          nombre_examen: tds[10] || "",
          fecha_examen: tds[7] || "",
          fecha_asignacion: tds[6] || "",
          mod: tds[11] || "",
          estado: tds[13] || "",
          pdf_url: pdfUrl,
          dicom_url: dicomUrl,
          informe_html_url: informeHtmlUrl,
          portal_web_receipt_url: portalWebReceiptUrl,
          report: null,
        },
      });
    }

    return rows;
  }

  function examKey(exam) {
    return JSON.stringify([
      exam?.fecha_examen || "",
      exam?.nombre_examen || "",
      exam?.dicom_url || "",
      exam?.pdf_url || "",
    ]);
  }

  function normalizeReportHtmlToText(html) {
    return decodeHtmlEntities(
      String(html || "")
        .replace(/<script[\s\S]*?<\/script>/gi, "\n")
        .replace(/<style[\s\S]*?<\/style>/gi, "\n")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
    )
      .replace(/\r/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function parseMMRADReportSections(html) {
    const normalized = normalizeReportHtmlToText(html);
    if (!normalized) return null;

    const lines = normalized
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    const sections = new Map();
    const sectionLabels = new Set([
      "TECNICA",
      "ANTECEDENTES CLINICOS",
      "HALLAZGOS",
      "IMPRESION",
      "CONCLUSION",
      "CONCLUSIONES",
    ]);
    let currentSection = null;

    for (const line of lines) {
      const sectionKey = stripAccents(line).replace(/:$/, "").trim().toUpperCase();
      if (sectionLabels.has(sectionKey)) {
        const canonical =
          sectionKey === "CONCLUSION" || sectionKey === "CONCLUSIONES"
            ? "IMPRESION"
            : sectionKey;
        currentSection = canonical;
        if (!sections.has(canonical)) sections.set(canonical, []);
        continue;
      }
      if (currentSection) {
        if (REPORT_STOP_PATTERNS.some((p) => p.test(line))) {
          currentSection = null;
          continue;
        }
        sections.get(currentSection).push(line);
      }
    }

    const firstLine = lines[0] || "";
    const firstUpper = stripAccents(firstLine).toUpperCase();
    const title =
      firstUpper.includes("TOMOGRAF") ||
      firstUpper.includes("ESCANER") ||
      firstUpper.includes("RADIOGRAF") ||
      firstUpper.includes("ECOGRAF") ||
      firstUpper.includes("RESONANC")
        ? firstLine
        : null;

    const technique = sections.get("TECNICA")?.join("\n") || null;
    const antecedentesClinicos = sections.get("ANTECEDENTES CLINICOS")?.join("\n") || null;
    const findings = sections.get("HALLAZGOS")?.join("\n") || null;
    const impression = sections.get("IMPRESION")?.join("\n") || null;

    if (!title && !findings && !impression) {
      return {
        title: null,
        technique: null,
        antecedentesClinicos: null,
        findings: null,
        impression: null,
        rawText: normalized,
      };
    }

    return {
      title,
      technique,
      antecedentesClinicos,
      findings,
      impression,
      rawText: normalized,
    };
  }

  function toTitleCaseEs(value) {
    return String(value || "").replace(/\S+/g, (token) => {
      const lower = token.toLocaleLowerCase("es-CL");
      return lower.charAt(0).toLocaleUpperCase("es-CL") + lower.slice(1);
    });
  }

  function formatMmradExamLabel(examName, reportTitle) {
    const source = String(reportTitle || examName || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!source) return null;
    const lower = source.toLocaleLowerCase("es-CL");
    const tomoBody = lower.replace(
      /^tomograf(?:ia|ía)(?:\s+computada)?(?:\s+simple)?(?:\s+de)?\s+/i,
      ""
    );
    if (tomoBody !== lower && tomoBody.trim()) {
      return `TAC de ${toTitleCaseEs(tomoBody.trim())}`;
    }
    const tcBody = lower.replace(/^(?:tc|tac)(?:\s+de)?\s+/i, "");
    if (tcBody !== lower && tcBody.trim()) {
      return `TAC de ${toTitleCaseEs(tcBody.trim())}`;
    }
    return toTitleCaseEs(source);
  }

  function formatMmradExamDate(examDate) {
    const m = String(examDate || "").match(/(\d{2})[/.-](\d{2})[/.-](\d{4})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  }

  function buildMMRADReportClipboardText({
    examName = "",
    examDate = "",
    title = "",
    findings = "",
    impression = "",
    rawText = "",
  } = {}) {
    const toParagraph = (value) => String(value || "").replace(/\s*\n\s*/g, " ").trim();
    const examLabel = formatMmradExamLabel(examName, title);
    const formattedDate = formatMmradExamDate(examDate);
    const heading = examLabel ? `${examLabel}${formattedDate ? ` (${formattedDate})` : ""}.` : null;

    if (!findings && !impression && rawText) {
      return [heading, String(rawText).trim()].filter(Boolean).join("\n\n") || null;
    }

    const parts = [
      heading,
      findings ? `Hallazgos: ${toParagraph(findings)}` : null,
      impression ? `Impresión: ${toParagraph(impression)}` : null,
    ].filter(Boolean);

    return parts.length > 0 ? parts.join("\n\n") : null;
  }

  function todayRisDate(now = new Date()) {
    const dd = String(now.getDate()).padStart(2, "0");
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const yyyy = now.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  function isoToRisDate(isoDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ""))) return "";
    const [y, m, d] = String(isoDate).split("-");
    return `${d}/${m}/${y}`;
  }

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

  async function decodeLatin1OrText(response) {
    if (typeof response.arrayBuffer === "function") {
      const buf = await response.arrayBuffer();
      try {
        return new TextDecoder("latin1").decode(buf);
      } catch {
        return new TextDecoder("utf-8").decode(buf);
      }
    }
    return await response.text();
  }

  /**
   * Executes a live MMRAD RIS search using the user's own authenticated browser session.
   * Zero credentials are stored or transmitted by the extension.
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

      const postSearch = async (targetRut) => {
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
          /** @type {any} */ (err).code = "MMRAD_NOT_LOGGED_IN";
          throw err;
        }
        return parseExamRowsFromHTML(html);
      };

      const exactRows = await postSearch(cleanRut);
      const exactExams = exactRows.map((r) => r.exam);
      const seen = new Set(exactExams.map(examKey));
      const allExams = [...exactExams];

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
            if (/** @type {any} */ (variantErr)?.code === "MMRAD_NOT_LOGGED_IN") throw variantErr;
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
      if (/** @type {any} */ (err)?.code === "MMRAD_NOT_LOGGED_IN") {
        return { ok: false, code: "MMRAD_NOT_LOGGED_IN", error: err.message };
      }
      if (err && err.name === "AbortError") {
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "La consulta a MMRAD tardó demasiado. Intenta nuevamente.",
        };
      }
      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: `No fue posible consultar MMRAD: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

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
      const html = await decodeLatin1OrText(res);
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
        error: `Error al leer informe MMRAD: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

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
      const hasPdfMagic =
        bytes.length >= 4 &&
        bytes[0] === 0x25 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x44 &&
        bytes[3] === 0x46;
      if (!hasPdfMagic && !contentType.includes("pdf")) {
        const preview = new TextDecoder("utf-8").decode(bytes.subarray(0, 512));
        if (preview.includes("_58_login")) {
          return {
            ok: false,
            code: "MMRAD_NOT_LOGGED_IN",
            error: "Tu sesión de MMRAD expiró. Vuelve a iniciar sesión.",
          };
        }
        return {
          ok: false,
          code: "MMRAD_ERROR",
          error: "MMRAD no devolvió un archivo PDF válido para este examen.",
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
      return {
        ok: false,
        code: "MMRAD_ERROR",
        error: `Error al descargar PDF MMRAD: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

  return {
    MMRAD_BASE_URL,
    MMRAD_ORIGIN_PATTERN,
    MMRAD_HOME_URL,
    MMRAD_DASHBOARD_URL,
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
    buildMMRADReportClipboardText,
    searchMmradExams,
    fetchMmradReport,
    fetchMmradPdf,
  };
});
