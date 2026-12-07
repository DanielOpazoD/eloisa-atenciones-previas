/**
 * ESM facade for SYSLAB: combines transport/validation helpers from the UMD
 * `lib/syslab.js` module with the pure ESM clinical normalization
 * (`./syslab-clinical.js`) and formatting/comparison (`./syslab-format.js`) modules.
 * - In Chrome Side Panel, `lib/syslab.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */
import * as clinicalModule from "./syslab-clinical.js";
import * as formatModule from "./syslab-format.js";

/** @type {EloisaSyslabApi} */
let transport = globalThis.EloisaSyslab;

if (!transport && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  transport = createRequire(import.meta.url)("../syslab.js");
}

export const DEFAULT_SYSLAB_BASE_URL = transport.DEFAULT_SYSLAB_BASE_URL;
export const DEFAULT_SYSLAB_ORIGIN_PATTERN = transport.DEFAULT_SYSLAB_ORIGIN_PATTERN;
export const SYSLAB_MIN_TOKEN_LENGTH = transport.SYSLAB_MIN_TOKEN_LENGTH;
export const SYSLAB_DETAILS_MAX_BATCH = transport.SYSLAB_DETAILS_MAX_BATCH;
export const SYSLAB_MAX_PDF_BYTES = transport.SYSLAB_MAX_PDF_BYTES;
export const normalizeSyslabBaseUrl = transport.normalizeSyslabBaseUrl;
export const getSyslabOriginPattern = transport.getSyslabOriginPattern;
export const validateSyslabToken = transport.validateSyslabToken;
export const sanitizeSyslabError = transport.sanitizeSyslabError;
export const extractRutBodyForSyslab = transport.extractRutBodyForSyslab;
export const normalizeSyslabRutBody = transport.normalizeSyslabRutBody;
export const orderKey = transport.orderKey;

export {
  normalizeSyslabUnit,
  parseSyslabMeasurement,
  evaluateFindingRange,
  classifySyslabSpecimen,
  normalizeSyslabAnalysisName,
  isEssentialSyslabFinding,
  prepareOrderFindings,
} from "./syslab-clinical.js";

export {
  parseValidationSignature,
  formatSyslabExamChip,
  formatSyslabOrigin,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabOrderClipboardText,
  buildSyslabComparisonModel,
  buildSyslabComparisonClipboardText,
} from "./syslab-format.js";

export {
  normalizeBiologicalSex,
  classifyKdigoStage,
  computeEgfrCkdEpi2021,
  buildLabTrendSeries,
  formatLabTrendsSummary,
} from "./lab-trends.js";

const syslab = {
  ...transport,
  ...clinicalModule,
  ...formatModule,
};

export default syslab;
