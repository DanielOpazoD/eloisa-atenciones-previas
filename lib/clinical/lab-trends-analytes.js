// @ts-check
/**
 * Longitudinal lab trend analyte catalog, numeric reference-range parsing,
 * value/span formatting, and race-free CKD-EPI 2021 / KDIGO eGFR calculation.
 * Pure ESM domain module (zero DOM, zero extension APIs, zero PHI persistence).
 *
 * Clinical invariants:
 *  - CKD-EPI 2021 (Inker et al., NEJM 2021):
 *      eGFR = 142 * min(Scr/κ, 1)^α * max(Scr/κ, 1)^-1.200 * 0.9938^age * (1.012 if female)
 *      Female: κ = 0.7, α = -0.241 | Male: κ = 0.9, α = -0.302
 *  - Adult-only safeguard: returns null for age < 18 or > 120 or Scr <= 0.
 *  - Sex normalization rejects ambiguous single-letter "M" (Spanish "Mujer" vs English "Male")
 *    and accepts explicit Rayen labels ("Hombre"/"Mujer", IdSexo 1/2, "F"/"H", "male"/"female").
 */
import {
  parseSyslabMeasurement,
  stripAccentsUpper,
} from "./syslab-clinical.js";

/**
 * @typedef {"female" | "male"} BiologicalSex
 * @typedef {"G1" | "G2" | "G3a" | "G3b" | "G4" | "G5"} KdigoStage
 * @typedef {{
 *   id: string,
 *   label: string,
 *   shortLabel: string,
 *   defaultUnit: string,
 *   decimals: number,
 *   defaultRef: { low: number | null, high: number | null },
 *   higherIsWorse: boolean | null,
 *   allowUrine?: boolean,
 *   match: (canonicalUpper: string) => boolean,
 * }} TrendAnalyteSpec
 */

/**
 * Normalizes sex from Rayen (`sexLabel`, `IdSexo`) or explicit labels without guessing
 * ambiguous single-letter `"M"`.
 * @param {unknown} raw
 * @returns {BiologicalSex | null}
 */
export function normalizeBiologicalSex(raw) {
  if (raw === 2 || raw === "2") return "female";
  if (raw === 1 || raw === "1") return "male";
  const token = stripAccentsUpper(raw);
  if (!token) return null;
  if (
    token === "MUJER" ||
    token === "FEMENINO" ||
    token === "FEMENINA" ||
    token === "FEMALE" ||
    token === "F"
  ) {
    return "female";
  }
  if (
    token === "HOMBRE" ||
    token === "MASCULINO" ||
    token === "MASCULINA" ||
    token === "MALE" ||
    token === "VARON" ||
    token === "H"
  ) {
    return "male";
  }
  return null;
}

/**
 * Classifies eGFR (mL/min/1.73m²) into KDIGO 2024 G-stages.
 * @param {number} egfr
 * @returns {{ stage: KdigoStage, stageLabel: string }}
 */
export function classifyKdigoStage(egfr) {
  if (egfr >= 90) return { stage: "G1", stageLabel: "Normal o alta" };
  if (egfr >= 60) return { stage: "G2", stageLabel: "Levemente disminuida" };
  if (egfr >= 45) return { stage: "G3a", stageLabel: "Leve a moderadamente disminuida" };
  if (egfr >= 30) return { stage: "G3b", stageLabel: "Moderada a gravemente disminuida" };
  if (egfr >= 15) return { stage: "G4", stageLabel: "Gravemente disminuida" };
  return { stage: "G5", stageLabel: "Falla renal" };
}

/**
 * Computes adult eGFR using the race-free CKD-EPI 2021 creatinine equation.
 * @param {{ creatinineMgDl: number, ageYears: number, sex: unknown }} input
 * @returns {{
 *   egfr: number,
 *   egfrExact: number,
 *   stage: KdigoStage,
 *   stageLabel: string,
 *   sex: BiologicalSex,
 *   ageYears: number,
 *   creatinineMgDl: number,
 *   formula: "CKD-EPI 2021",
 * } | null}
 */
export function computeEgfrCkdEpi2021(input) {
  if (!input || typeof input !== "object") return null;
  const scr = Number(input.creatinineMgDl);
  const age = Number(input.ageYears);
  const sex = normalizeBiologicalSex(input.sex);
  if (!sex) return null;
  if (!Number.isFinite(scr) || scr < 0.1 || scr > 35) return null;
  if (!Number.isFinite(age) || age < 18 || age > 120) return null;

  const isFemale = sex === "female";
  const kappa = isFemale ? 0.7 : 0.9;
  const alpha = isFemale ? -0.241 : -0.302;
  const sexFactor = isFemale ? 1.012 : 1.0;

  const ratio = scr / kappa;
  const egfrExact =
    142 *
    Math.pow(Math.min(ratio, 1), alpha) *
    Math.pow(Math.max(ratio, 1), -1.2) *
    Math.pow(0.9938, age) *
    sexFactor;

  if (!Number.isFinite(egfrExact) || egfrExact <= 0) return null;
  const egfr = Math.round(egfrExact);
  const { stage, stageLabel } = classifyKdigoStage(egfr);

  return {
    egfr,
    egfrExact: Math.round(egfrExact * 10) / 10,
    stage,
    stageLabel,
    sex,
    ageYears: Math.floor(age),
    creatinineMgDl: scr,
    formula: "CKD-EPI 2021",
  };
}

/**
 * Canonical Internal Medicine longitudinal analyte definitions (ordered by clinical relevance).
 * @type {readonly TrendAnalyteSpec[]}
 */
export const LAB_TREND_ANALYTES = Object.freeze([
  {
    id: "creatinina",
    label: "Creatinina",
    shortLabel: "Creat",
    defaultUnit: "mg/dL",
    decimals: 2,
    defaultRef: { low: 0.6, high: 1.2 },
    higherIsWorse: true,
    match: (u) => u === "CREATININA",
  },
  {
    id: "hba1c",
    label: "HbA1c",
    shortLabel: "HbA1c",
    defaultUnit: "%",
    decimals: 1,
    defaultRef: { low: 4.0, high: 6.5 },
    higherIsWorse: true,
    match: (u) => u === "HB GLICOSILADA" || u === "HBA1C" || u.includes("GLICOSILADA"),
  },
  {
    id: "glicemia",
    label: "Glicemia",
    shortLabel: "Glic",
    defaultUnit: "mg/dL",
    decimals: 0,
    defaultRef: { low: 70, high: 100 },
    higherIsWorse: true,
    match: (u) => u === "GLICEMIA" || u === "GLUCOSA" || u === "GLICEMIA BASAL",
  },
  {
    id: "ldl",
    label: "Colesterol LDL",
    shortLabel: "LDL",
    defaultUnit: "mg/dL",
    decimals: 0,
    defaultRef: { low: 0, high: 100 },
    higherIsWorse: true,
    match: (u) => u === "LDL" || u === "COLESTEROL LDL",
  },
  {
    id: "tsh",
    label: "TSH",
    shortLabel: "TSH",
    defaultUnit: "uUI/mL",
    decimals: 2,
    defaultRef: { low: 0.4, high: 4.0 },
    higherIsWorse: null,
    match: (u) => u === "TSH" || u.startsWith("TSH "),
  },
  {
    id: "potasio",
    label: "Potasio (K+)",
    shortLabel: "K+",
    defaultUnit: "mEq/L",
    decimals: 1,
    defaultRef: { low: 3.5, high: 5.1 },
    higherIsWorse: null,
    match: (u) => u === "POTASIO" || u === "K" || u === "K+",
  },
  {
    id: "sodio",
    label: "Sodio (Na+)",
    shortLabel: "Na+",
    defaultUnit: "mEq/L",
    decimals: 0,
    defaultRef: { low: 135, high: 145 },
    higherIsWorse: null,
    match: (u) => u === "SODIO" || u === "NA" || u === "NA+",
  },
  {
    id: "hemoglobina",
    label: "Hemoglobina",
    shortLabel: "Hb",
    defaultUnit: "g/dL",
    decimals: 1,
    defaultRef: { low: 12.0, high: 16.0 },
    higherIsWorse: false,
    match: (u) => u === "HEMOGLOBINA" || u === "HB",
  },
  {
    id: "rac",
    label: "RAC (orina)",
    shortLabel: "RAC",
    defaultUnit: "mg/g",
    decimals: 1,
    defaultRef: { low: 0, high: 30 },
    higherIsWorse: true,
    allowUrine: true,
    match: (u) => u === "RAC",
  },
  {
    id: "rpc",
    label: "RPC (orina)",
    shortLabel: "RPC",
    defaultUnit: "mg/mg",
    decimals: 2,
    defaultRef: { low: 0, high: 0.2 },
    higherIsWorse: true,
    allowUrine: true,
    match: (u) => u === "RPC",
  },
  {
    id: "pcr",
    label: "PCR",
    shortLabel: "PCR",
    defaultUnit: "mg/L",
    decimals: 1,
    defaultRef: { low: 0, high: 5 },
    higherIsWorse: true,
    match: (u) => u === "PROTEINA C REACTIVA" || u === "PCR",
  },
]);

/**
 * Formats a numeric value using Chilean decimal comma cleanly.
 * @param {number} val
 * @param {number} [decimals]
 */
export function formatTrendNumber(val, decimals = 1) {
  if (!Number.isFinite(val)) return "";
  const fixed = decimals <= 0 ? String(Math.round(val)) : val.toFixed(decimals);
  const trimmed = decimals > 0 ? fixed.replace(/\.?0+$/, (m) => (m.startsWith(".") ? "" : m)) : fixed;
  return trimmed.replace(".", ",");
}

/**
 * Formats a human-readable time span between two timestamps (e.g. `"14 d"`, `"6 m"`, `"1,4 a"`).
 * @param {number} startTs
 * @param {number} endTs
 */
export function formatTrendSpan(startTs, endTs) {
  const days = Math.max(0, Math.round((endTs - startTs) / 86400000));
  if (days < 1) return "mismo día";
  if (days < 45) return `${days} d`;
  if (days < 365) return `${Math.max(1, Math.round(days / 30))} m`;
  const years = days / 365.25;
  return `${formatTrendNumber(years, 1)} a`;
}

/**
 * Parses a numeric `[low, high]` reference band from a SYSLAB reference string when unambiguous.
 * @param {unknown} refValue
 * @param {string} [unit]
 * @returns {{ low: number | null, high: number | null } | null}
 */
export function parseNumericRefRange(refValue, unit = "") {
  const ref = String(refValue || "").trim();
  if (!ref || ref.includes("\n") || /\b(?:hombre|mujer|masc|fem|edad|años|meses)\b/i.test(ref)) {
    return null;
  }
  const rangeMatch = ref.match(/^([+-]?\d[\d.,]*)\s*(?:-|–|—|a)\s*([+-]?\d[\d.,]*)$/i);
  if (rangeMatch) {
    const low = parseSyslabMeasurement(rangeMatch[1], { unit, refValue })?.value ?? null;
    const high = parseSyslabMeasurement(rangeMatch[2], { unit, refValue })?.value ?? null;
    if (low != null && high != null && low <= high) return { low, high };
  }
  const upperMatch = ref.match(/^(?:<=?|≤|menor\s+(?:a|o\s+igual\s+a)|hasta)\s*([+-]?\d[\d.,]*)$/i);
  if (upperMatch) {
    const high = parseSyslabMeasurement(upperMatch[1], { unit, refValue })?.value ?? null;
    if (high != null) return { low: 0, high };
  }
  const lowerMatch = ref.match(/^(?:>=?|≥|mayor\s+(?:a|o\s+igual\s+a)|desde)\s*([+-]?\d[\d.,]*)$/i);
  if (lowerMatch) {
    const low = parseSyslabMeasurement(lowerMatch[1], { unit, refValue })?.value ?? null;
    if (low != null) return { low, high: null };
  }
  return null;
}
