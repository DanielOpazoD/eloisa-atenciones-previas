/**
 * ESM accessor for the canonical UMD `lib/mmrad.js` module plus pure
 * clinical clipboard formatting (kept out of the Service Worker bundle).
 */
import { isPlainRecord } from "./coercion.js";

/**
 * @typedef {{
 *   title?: string,
 *   technique?: string,
 *   findings?: string,
 *   impression?: string,
 *   rawText?: string,
 *   [key: string]: unknown,
 * }} MmradParsedReport
 * @typedef {{
 *   key: string,
 *   label: string,
 *   pdf_url: string,
 *   informe_html_url: string,
 *   preloadedReport: MmradParsedReport | null,
 * }} MmradCtReportItem
 */

/** @type {EloisaMmradApi} */
let mmrad = globalThis.EloisaMmrad;

if (!mmrad && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  mmrad = createRequire(import.meta.url)("../mmrad.js");
}

/** @param {unknown} value */
function toTitleCaseEs(value) {
  return String(value || "").replace(/\S+/g, (token) => {
    const lower = token.toLocaleLowerCase("es-CL");
    return lower.charAt(0).toLocaleUpperCase("es-CL") + lower.slice(1);
  });
}

/** @param {unknown} examName @param {unknown} reportTitle */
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

/** @param {unknown} examDate */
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
  const toParagraph = (/** @type {unknown} */ value) => String(value || "").replace(/\s*\n\s*/g, " ").trim();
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

/**
 * Compact clinical impression-only excerpt for 1-click insertion into Anamnesis.
 * @param {{
 *   examName?: string,
 *   examDate?: string,
 *   title?: string,
 *   impression?: string,
 * }} [opts]
 * @returns {string | null}
 */
function buildMMRADImpressionClipboardText({
  examName = "",
  examDate = "",
  title = "",
  impression = "",
} = {}) {
  const cleanImp = String(impression || "").replace(/\s*\n\s*/g, " ").trim();
  if (!cleanImp) return null;
  const examLabel = formatMmradExamLabel(examName, title);
  const formattedDate = formatMmradExamDate(examDate);
  const lead = examLabel ? `${examLabel}${formattedDate ? ` (${formattedDate})` : ""} — ` : "";
  return `${lead}Impresión: ${cleanImp}`;
}


export const MMRAD_BASE_URL = mmrad.MMRAD_BASE_URL;
export const MMRAD_ORIGIN_PATTERN = mmrad.MMRAD_ORIGIN_PATTERN;
export const MMRAD_HOME_URL = mmrad.MMRAD_HOME_URL;
export const MMRAD_DASHBOARD_URL = mmrad.MMRAD_DASHBOARD_URL;
export const isReportedCtModality = mmrad.isReportedCtModality;
export const extractEmbeddedPdfFromMmradHtml = mmrad.extractEmbeddedPdfFromMmradHtml;
export const normalizeMmradUrl = mmrad.normalizeMmradUrl;
export const cleanRutForMmrad = mmrad.cleanRutForMmrad;
export const examKey = mmrad.examKey;
/** @param {unknown} value @returns {MmradParsedReport | null} */
function asMmradParsedReport(value) {
  return isPlainRecord(value) ? /** @type {MmradParsedReport} */ (value) : null;
}

/**
 * Normalized report descriptors for CT scans ONLY. Plain X-rays (`CR`, `DX`),
 * mammograms (`MG`), etc. are never reported in MMRAD at Hospital Hanga Roa and
 * always return `[]`. Shared by the MMRAD modal and the export / AI sources.
 * @param {unknown} exam
 * @returns {MmradCtReportItem[]}
 */
function getMmradCtReportItems(exam) {
  if (!isPlainRecord(exam)) return [];
  const mod = typeof exam.mod === "string" ? exam.mod : null;
  const examName = typeof exam.nombre_examen === "string" ? exam.nombre_examen : "";
  if (!mmrad.isReportedCtModality(mod, examName)) return [];
  const baseKey = mmrad.examKey(exam);
  const preloaded = asMmradParsedReport(exam.report);
  if (Array.isArray(exam.informes) && exam.informes.length > 0) {
    /** @type {MmradCtReportItem[]} */
    const items = [];
    for (const rawInf of exam.informes) {
      if (!isPlainRecord(rawInf) || (!rawInf.informe_html_url && !rawInf.pdf_url)) continue;
      const idx = items.length;
      items.push({
        key: `${baseKey}::${rawInf.idprestacion || idx}`,
        label: String(rawInf.label || examName || "TAC"),
        pdf_url: rawInf.pdf_url ? String(rawInf.pdf_url) : "",
        informe_html_url: rawInf.informe_html_url ? String(rawInf.informe_html_url) : "",
        preloadedReport: idx === 0 ? preloaded : null,
      });
    }
    return items;
  }
  if (!exam.informe_html_url && !exam.pdf_url) return [];
  return [
    {
      key: baseKey,
      label: examName || "TAC",
      pdf_url: exam.pdf_url ? String(exam.pdf_url) : "",
      informe_html_url: exam.informe_html_url ? String(exam.informe_html_url) : "",
      preloadedReport: preloaded,
    },
  ];
}

export {
  buildMMRADReportClipboardText,
  buildMMRADImpressionClipboardText,
  getMmradCtReportItems,
};

export default {
  ...mmrad,
  buildMMRADReportClipboardText,
  buildMMRADImpressionClipboardText,
  getMmradCtReportItems,
};
