/**
 * SYSLAB clinical lab normalization, specimen isolation, reference-range
 * evaluation, priority ranking, and deduplication (pure ESM domain module).
 *
 * Invariant (hueso): blood vs. urine/other-fluid specimens are classified
 * explicitly so urine analytes never collide with systemic blood rows
 * (except RAC & RPC ratios).
 */
import {
  stripAccentsUpper,
  classifySyslabSpecimen,
  fixSyslabEncodingGlitches,
  normalizeSyslabAnalysisName,
  getClinicalSortRank,
  isAdministrativeMetadataFinding,
  isSuppressedClinicalAnalyte,
  isEssentialSyslabFinding,
} from "./syslab-analyte-rules.js";

/**
 * @typedef {"urine" | "other-fluid" | "blood" | "ratio" | "unknown"} SyslabSpecimen
 * @typedef {"qualitative" | "unknown" | "low" | "high" | "normal"} SyslabRangeStatus
 * @typedef {{
 *   link?: string,
 *   id?: string | number,
 *   date?: string,
 *   time?: string,
 *   origin?: string,
 *   validationSignature?: string,
 *   exams?: readonly unknown[],
 * }} SyslabOrderLike
 * @typedef {{
 *   analysis?: string,
 *   section?: string,
 *   result?: string,
 *   unit?: string,
 *   refValue?: string,
 *   qualitative?: boolean,
 * }} SyslabFindingLike
 * @typedef {{
 *   analysis?: string,
 *   section?: string,
 *   result: string,
 *   unit?: string,
 *   refValue?: string,
 *   qualitative?: boolean,
 *   canonicalAnalysis: string,
 *   cleanUnit: string,
 *   specimen: SyslabSpecimen,
 *   status: SyslabRangeStatus,
 *   suppressed: boolean,
 *   essential: boolean,
 *   rank: number,
 * }} PreparedSyslabFinding
 * @typedef {{ findings?: readonly unknown[] }} SyslabDetailLike
 */

/** @param {unknown} order */
export function orderKey(order) {
  const rec = order && typeof order === "object" ? /** @type {SyslabOrderLike} */ (order) : null;
  return String(rec?.link || rec?.id || "");
}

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

/** @param {unknown} rawUnit */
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

/** @param {unknown} unit */
function usesScaledCellUnit(unit) {
  return /(?:x|×)?1[0oO]\s*\^?\s*[369]/i.test(String(unit || ""));
}

/** @param {unknown} refValue */
function referenceDeclaresDecimals(refValue) {
  const ref = String(refValue || "");
  return (
    /\d+,\d+/.test(ref) ||
    /\d+\.\d{1,2}(?!\d)/.test(ref) ||
    /\b0\.\d{3,}\b/.test(ref)
  );
}

/** @param {unknown} unit */
function usesWholeNumberUnit(unit) {
  const compact = String(unit || "").replace(/[\s|]/g, "");
  return /^(?:(?:U|UI|IU)\/?L|(?:(?:C[ÉE]L(?:ULA)?S?|CELLS?)\/?)?\/?(?:[UµΜ]L|MM(?:\^?3|³)))$/i.test(
    compact
  );
}

/**
 * Parses Chilean SYSLAB numbers safely, distinguishing grouped thousands (`1.720 U/L`)
 * from decimal dots (`1.2 mg/dL`) and comma decimals (`13,4`).
 * @param {unknown} rawValue
 * @param {{ unit?: unknown, refValue?: unknown }} [opts]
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
 * @param {unknown} result
 * @param {unknown} refValue
 * @param {boolean} [qualitative]
 * @param {string} [unit]
 * @returns {SyslabRangeStatus}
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

/** @param {string} specimen @param {string} canonicalAnalysis */
function specimenDedupeBucket(specimen, canonicalAnalysis) {
  if (canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC") return "ratio";
  if (specimen === "urine") return "urine";
  if (specimen === "other-fluid") return "other-fluid";
  return "systemic";
}

/**
 * Deduplicates repeated analytes inside a single order (e.g. Creatinina appearing in both
 * `CREA + VFG` and `CREATININA`), enriches with normalized display fields, and sorts clinically.
 * @param {unknown} rawFindings
 * @returns {PreparedSyslabFinding[]}
 */
function prepareOrderFindings(rawFindings) {
  const list = Array.isArray(rawFindings) ? rawFindings : [];
  /** @type {Map<string, PreparedSyslabFinding>} */
  const byKey = new Map();

  for (const rawItem of list) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const raw = /** @type {SyslabFindingLike & Record<string, unknown>} */ (rawItem);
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
    /** @type {SyslabSpecimen} */
    const specimen =
      canonicalAnalysis === "RAC" || canonicalAnalysis === "RPC"
        ? "ratio"
        : classifySyslabSpecimen(raw);
    const status = evaluateFindingRange(raw.result, raw.refValue, raw.qualitative, cleanUnit);
    const suppressed = isSuppressedClinicalAnalyte(raw, canonicalAnalysis, specimen);
    const key = `${specimenDedupeBucket(specimen, canonicalAnalysis)}||${stripAccentsUpper(canonicalAnalysis)}`;

    const enriched = /** @type {PreparedSyslabFinding} */ ({
      ...raw,
      canonicalAnalysis,
      cleanUnit,
      specimen,
      status,
      suppressed,
      essential: !suppressed && isEssentialSyslabFinding(raw, status),
      rank: getClinicalSortRank(canonicalAnalysis),
    });

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, enriched);
    } else {
      const existingScore = (existing.refValue ? 2 : 0) + (existing.cleanUnit ? 1 : 0);
      const nextScore = (enriched.refValue ? 2 : 0) + (enriched.cleanUnit ? 1 : 0);
      if (nextScore > existingScore) {
        byKey.set(key, enriched);
      }
    }
  }

  return [...byKey.values()].sort((a, b) => a.rank - b.rank);
}

export {
  stripAccentsUpper,
  normalizeSyslabUnit,
  parseSyslabMeasurement,
  evaluateFindingRange,
  classifySyslabSpecimen,
  fixSyslabEncodingGlitches,
  normalizeSyslabAnalysisName,
  isEssentialSyslabFinding,
  specimenDedupeBucket,
  prepareOrderFindings,
};
