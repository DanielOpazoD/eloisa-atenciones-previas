/**
 * ESM accessor for the canonical UMD `lib/mmrad.js` module.
 * - In Chrome Side Panel, `lib/mmrad.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */
/** @type {EloisaMmradApi} */
let mmrad = globalThis.EloisaMmrad;

if (!mmrad && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  mmrad = createRequire(import.meta.url)("../mmrad.js");
}

export const MMRAD_BASE_URL = mmrad.MMRAD_BASE_URL;
export const MMRAD_ORIGIN_PATTERN = mmrad.MMRAD_ORIGIN_PATTERN;
export const MMRAD_HOME_URL = mmrad.MMRAD_HOME_URL;
export const MMRAD_DASHBOARD_URL = mmrad.MMRAD_DASHBOARD_URL;
export const isReportedCtModality = mmrad.isReportedCtModality;
export const extractEmbeddedPdfFromMmradHtml = mmrad.extractEmbeddedPdfFromMmradHtml;
export const normalizeMmradUrl = mmrad.normalizeMmradUrl;
export const cleanRutForMmrad = mmrad.cleanRutForMmrad;
export const buildMMRADReportClipboardText = mmrad.buildMMRADReportClipboardText;
export const examKey = mmrad.examKey;

export default mmrad;
