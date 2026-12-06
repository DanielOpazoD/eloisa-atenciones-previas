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

  /** @type {Record<string, string>} */
  const SPANISH_HTML_ENTITIES = {
    aacute: "á",
    eacute: "é",
    iacute: "í",
    oacute: "ó",
    uacute: "ú",
    ntilde: "ñ",
    uuml: "ü",
    Aacute: "Á",
    Eacute: "É",
    Iacute: "Í",
    Oacute: "Ó",
    Uacute: "Ú",
    Ntilde: "Ñ",
    Uuml: "Ü",
    deg: "°",
    ordm: "º",
    ordf: "ª",
    iquest: "¿",
    iexcl: "¡",
  };

  function decodeHtmlEntities(text) {
    return String(text || "")
      .replace(/&#(\d+);/g, (_, dec) => {
        const cp = Number(dec);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
      })
      .replace(/&([a-zA-Z]+);/g, (full, name) => {
        if (Object.prototype.hasOwnProperty.call(SPANISH_HTML_ENTITIES, name)) {
          return SPANISH_HTML_ENTITIES[name];
        }
        return full;
      })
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

  function base64ToUint8Array(base64) {
    const clean = String(base64 || "").replace(/\s+/g, "");
    if (!clean) return new Uint8Array(0);
    if (typeof atob !== "function" && typeof Buffer === "function") {
      const buf = /** @type {any} */ (Buffer.from(clean, "base64"));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function hasPdfMagicHeader(bytes) {
    return (
      bytes instanceof Uint8Array &&
      bytes.length >= 4 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46
    );
  }

  /**
   * Hospital Hanga Roa RIS policy: only CT scans (`TAC` / `TC` / `CT`) have radiology reports.
   * Plain radiographs (`CR`, `DX`), mammograms (`MG`), ultrasounds (`US`), etc. are never reported
   * in MMRAD and must not expose report/PDF download actions.
   */
  function isReportedCtModality(mod, examName = "") {
    const m = stripAccents(mod).trim().toUpperCase();
    if (m) {
      return m === "CT" || m === "TC" || m === "TAC";
    }
    const nameUp = stripAccents(examName).trim().toUpperCase();
    return /\b(?:TOMOGRAF(?:IA)?|TAC|TC)\b|^TC_/.test(nameUp);
  }

  /**
   * Extracts the Base64-encoded PDF embedded inside MMRAD's new HTML download wrapper
   * (`/portlet_action/pdf/ver` -> `<title>Descargando PDF...</title>` with `var c="JVBERi0..."`).
   * Validates decoded `%PDF-` magic header and bounded byte size.
   */
  function extractEmbeddedPdfFromMmradHtml(html) {
    const src = String(html || "");
    if (!src || !src.includes("JVBERi0")) return null;

    const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
    let scriptMatch;
    while ((scriptMatch = scriptRegex.exec(src)) !== null) {
      const body = scriptMatch[1] || "";
      const varMatch =
        body.match(/(?:var|let|const)\s+[a-zA-Z_$][\w$]*\s*=\s*["'](JVBERi0[A-Za-z0-9+/=\r\n]+)["']/) ||
        body.match(/["'](JVBERi0[A-Za-z0-9+/=\r\n]{40,})["']/);
      if (!varMatch || !varMatch[1]) continue;

      const cleanBase64 = varMatch[1].replace(/\s+/g, "");
      const estimatedBytes = Math.floor((cleanBase64.length * 3) / 4);
      if (estimatedBytes > MAX_PDF_BYTES) {
        return { tooLarge: true, bytes: null, base64: "" };
      }

      try {
        const bytes = base64ToUint8Array(cleanBase64);
        if (bytes.length > MAX_PDF_BYTES) {
          return { tooLarge: true, bytes: null, base64: "" };
        }
        if (hasPdfMagicHeader(bytes)) {
          return { tooLarge: false, bytes, base64: cleanBase64 };
        }
      } catch {
        // Ignore malformed script literals and continue scanning
      }
    }

    return null;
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

  function extractAnchorTargetUrl(rawAttrs) {
    const attrs = String(rawAttrs || "");
    const rawHrefMatch =
      attrs.match(/\bhref\s*=\s*"([^"]+)"/i) || attrs.match(/\bhref\s*=\s*'([^']+)'/i);
    const rawOnclickMatch =
      attrs.match(/\bonclick\s*=\s*"([^"]+)"/i) || attrs.match(/\bonclick\s*=\s*'([^']+)'/i);

    const candidates = [rawHrefMatch?.[1], rawOnclickMatch?.[1]].filter(Boolean);
    for (const cand of candidates) {
      const decoded = decodeHtmlEntities(cand).trim();
      if (!decoded) continue;
      const winMatch = decoded.match(/window\.open\(\s*['"]([^'"]+)['"]/i);
      if (winMatch && winMatch[1]) {
        const url = normalizeMmradUrl(winMatch[1]);
        if (url) return url;
        continue;
      }
      if (/^javascript:/i.test(decoded)) continue;
      const url = normalizeMmradUrl(decoded);
      if (url) return url;
    }
    return null;
  }

  function extractIdPrestacion(urlStr) {
    if (!urlStr) return "";
    try {
      const u = new URL(urlStr);
      return (
        u.searchParams.get("idprestacion") ||
        u.searchParams.get("_1_WAR_ingradrisinformehtml_idprestacion") ||
        ""
      ).trim();
    } catch {
      return "";
    }
  }

  function isPdfReportUrl(urlStr) {
    if (!urlStr) return false;
    const lower = urlStr.toLowerCase();
    return (
      lower.includes("informepdf") ||
      lower.includes("/portlet_action/pdf/ver") ||
      lower.includes("%2fportlet_action%2fpdf%2fver")
    );
  }

  function isHtmlReportUrl(urlStr) {
    if (!urlStr) return false;
    const lower = urlStr.toLowerCase();
    if (/ingrad-ris-informehtml\/utilservlet\?[^#]*\ba=1(?:&|$)/i.test(lower)) {
      return true;
    }
    return (
      lower.includes("ingradrisinformehtml") &&
      /[?&](?:_1_war_ingradrisinformehtml_)?a=1(?:&|$)/i.test(lower)
    );
  }

  function isDicomViewerUrl(urlStr) {
    if (!urlStr) return false;
    const lower = urlStr.toLowerCase();
    if (lower.includes("abrirestudio")) return true;
    if (/ingrad-ris-informehtml\/utilservlet\?[^#]*\ba=3(?:&|$)/i.test(lower)) {
      return true;
    }
    return (
      lower.includes("ingradrisinformehtml") &&
      /[?&](?:_1_war_ingradrisinformehtml_)?a=3(?:&|$)/i.test(lower)
    );
  }

  function cleanReportActionLabel(rawLabel, fallbackName) {
    const cleaned = String(rawLabel || "")
      .replace(/^Descargar\s+Informe\s*/i, "")
      .replace(/^Ver\s+Informe(?:\s+HTML5(?:\s*\(BETA\))?)?\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned || String(fallbackName || "").trim();
  }

  function parseExamRowsFromHTML(html) {
    const rawHtml = String(html || "");
    const rows = [];
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch;

    while ((rowMatch = rowRegex.exec(rawHtml)) !== null) {
      const rowHtml = rowMatch[1];
      if (!rowHtml) continue;

      const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      const tds = [];
      let tdMatch;
      let tdIdx = 0;
      while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
        const cellRaw = String(tdMatch[1] || "");
        const preparedCell =
          tdIdx === 10
            ? cellRaw.replace(/<br\s*\/?>/gi, " · ")
            : cellRaw.replace(/<br\s*\/?>/gi, " ");
        tds.push(
          decodeHtmlEntities(preparedCell)
            .replace(/<[^>]+>/g, "")
            .replace(/\s*·\s*/g, " · ")
            .replace(/^(?:\s*·\s*)+|(?:\s*·\s*)+$/g, "")
            .replace(/\s+/g, " ")
            .trim()
        );
        tdIdx += 1;
      }

      if (tds.length < 14 || !tds[8] || !tds[10]) continue;

      const examName = tds[10] || "";
      const mod = tds[11] || "";
      const isCt = isReportedCtModality(mod, examName);

      let dicomUrl = null;
      let universitasUrl = null;
      let portalWebReceiptUrl = null;
      /** @type {Array<{ label: string, idprestacion: string, pdf_url: string | null, informe_html_url: string | null }>} */
      const informes = [];

      const upsertInforme = ({ label, idprestacion, pdfUrl = null, htmlUrl = null }) => {
        const normLabel = stripAccents(label).toUpperCase();
        let entry =
          (idprestacion && informes.find((item) => item.idprestacion === idprestacion)) ||
          (normLabel &&
            informes.find(
              (item) =>
                stripAccents(item.label).toUpperCase() === normLabel &&
                ((pdfUrl && !item.pdf_url) || (htmlUrl && !item.informe_html_url))
            )) ||
          null;
        if (!entry) {
          entry = {
            label: label || examName,
            idprestacion: idprestacion || "",
            pdf_url: null,
            informe_html_url: null,
          };
          informes.push(entry);
        }
        if (pdfUrl && !entry.pdf_url) entry.pdf_url = pdfUrl;
        if (htmlUrl && !entry.informe_html_url) entry.informe_html_url = htmlUrl;
        if ((!entry.label || entry.label === examName) && label) entry.label = label;
      };

      const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let anchorMatch;
      while ((anchorMatch = anchorRegex.exec(rowHtml)) !== null) {
        const attrs = anchorMatch[1] || "";
        const label = decodeHtmlEntities(String(anchorMatch[2] || ""))
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const url = extractAnchorTargetUrl(attrs);
        if (!url) continue;

        const labelLower = label.toLocaleLowerCase("es-CL");

        if (labelLower.includes("comprobante portal web paciente")) {
          if (!portalWebReceiptUrl) portalWebReceiptUrl = url;
          continue;
        }

        if (url.toLowerCase().includes("abrirestudio")) {
          universitasUrl = url;
          continue;
        }

        if (isDicomViewerUrl(url)) {
          if (!dicomUrl) dicomUrl = url;
          continue;
        }

        if (isCt) {
          if (
            isPdfReportUrl(url) ||
            (labelLower.startsWith("descargar informe") &&
              !labelLower.includes("quien descargo"))
          ) {
            upsertInforme({
              label: cleanReportActionLabel(label, examName),
              idprestacion: extractIdPrestacion(url),
              pdfUrl: url,
            });
            continue;
          }

          if (isHtmlReportUrl(url)) {
            upsertInforme({
              label: cleanReportActionLabel(label, examName),
              idprestacion: extractIdPrestacion(url),
              htmlUrl: url,
            });
            continue;
          }
        }
      }

      if (universitasUrl) dicomUrl = universitasUrl;

      const pdfUrl = isCt ? informes.find((i) => i.pdf_url)?.pdf_url || null : null;
      const informeHtmlUrl = isCt
        ? informes.find((i) => i.informe_html_url)?.informe_html_url || null
        : null;

      rows.push({
        patientId: tds[8] || "",
        patientName: tds[9] || "",
        exam: {
          nombre_examen: examName,
          fecha_examen: tds[7] || "",
          fecha_asignacion: tds[6] || "",
          mod,
          estado: tds[13] || "",
          pdf_url: pdfUrl,
          dicom_url: dicomUrl,
          informe_html_url: informeHtmlUrl,
          informes: isCt ? informes : [],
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

    let title = null;
    for (const candidate of lines.slice(0, 6)) {
      const up = stripAccents(candidate).replace(/:$/, "").trim().toUpperCase();
      if (sectionLabels.has(up)) break;
      if (
        up.includes("TOMOGRAF") ||
        up.includes("ESCANER") ||
        up.includes("RADIOGRAF") ||
        up.includes("ECOGRAF") ||
        up.includes("RESONANC") ||
        /^TC[\s_]|^TAC\s/.test(up)
      ) {
        title = candidate;
        break;
      }
    }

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
    const tcBody = lower.replace(/^(?:tc|tac)(?:[\s_]+de)?[\s_]+/i, "");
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
        error: `Error al descargar PDF MMRAD: ${err && err.message ? err.message : String(err)}`,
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
    buildMMRADReportClipboardText,
    searchMmradExams,
    fetchMmradReport,
    fetchMmradPdf,
  };
});
