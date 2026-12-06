/**
 * ESM accessor for the canonical UMD `lib/syslab.js` module.
 * - In Chrome Side Panel, `lib/syslab.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */
/** @type {EloisaSyslabApi} */
let syslab = globalThis.EloisaSyslab;

if (!syslab && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  syslab = createRequire(import.meta.url)("../syslab.js");
}

export const DEFAULT_SYSLAB_BASE_URL = syslab.DEFAULT_SYSLAB_BASE_URL;
export const DEFAULT_SYSLAB_ORIGIN_PATTERN = syslab.DEFAULT_SYSLAB_ORIGIN_PATTERN;
export const SYSLAB_MIN_TOKEN_LENGTH = syslab.SYSLAB_MIN_TOKEN_LENGTH;
export const SYSLAB_DETAILS_MAX_BATCH = syslab.SYSLAB_DETAILS_MAX_BATCH;
export const SYSLAB_MAX_PDF_BYTES = syslab.SYSLAB_MAX_PDF_BYTES;
export const normalizeSyslabBaseUrl = syslab.normalizeSyslabBaseUrl;
export const getSyslabOriginPattern = syslab.getSyslabOriginPattern;
export const validateSyslabToken = syslab.validateSyslabToken;
export const sanitizeSyslabError = syslab.sanitizeSyslabError;
export const extractRutBodyForSyslab = syslab.extractRutBodyForSyslab;
export const normalizeSyslabRutBody = syslab.normalizeSyslabRutBody;
export const orderKey = syslab.orderKey;
export const evaluateFindingRange = syslab.evaluateFindingRange;
export const buildSyslabOrderClipboardText = syslab.buildSyslabOrderClipboardText;
export const buildSyslabComparisonModel = syslab.buildSyslabComparisonModel;
export const buildSyslabComparisonClipboardText = syslab.buildSyslabComparisonClipboardText;

export default syslab;
