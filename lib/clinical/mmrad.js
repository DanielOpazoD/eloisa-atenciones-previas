/**
 * ESM accessor for the canonical UMD `lib/mmrad.js` module plus pure
 * clinical clipboard formatting (kept out of the Service Worker bundle).
 */
/** @type {EloisaMmradApi} */
let mmrad = globalThis.EloisaMmrad;

if (!mmrad && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  mmrad = createRequire(import.meta.url)("../mmrad.js");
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


export const MMRAD_BASE_URL = mmrad.MMRAD_BASE_URL;
export const MMRAD_ORIGIN_PATTERN = mmrad.MMRAD_ORIGIN_PATTERN;
export const MMRAD_HOME_URL = mmrad.MMRAD_HOME_URL;
export const MMRAD_DASHBOARD_URL = mmrad.MMRAD_DASHBOARD_URL;
export const isReportedCtModality = mmrad.isReportedCtModality;
export const extractEmbeddedPdfFromMmradHtml = mmrad.extractEmbeddedPdfFromMmradHtml;
export const normalizeMmradUrl = mmrad.normalizeMmradUrl;
export const cleanRutForMmrad = mmrad.cleanRutForMmrad;
export const examKey = mmrad.examKey;
export { buildMMRADReportClipboardText };

export default { ...mmrad, buildMMRADReportClipboardText };
