// @ts-check
/**
 * Longitudinal Laboratory Trends & Race-Free CKD-EPI 2021 eGFR Calculator.
 * Pure ESM domain module (zero DOM, zero extension APIs, zero PHI persistence).
 *
 * Clinical invariants:
 *  - CKD-EPI 2021 (Inker et al., NEJM 2021):
 *      eGFR = 142 * min(Scr/κ, 1)^α * max(Scr/κ, 1)^-1.200 * 0.9938^age * (1.012 if female)
 *      Female: κ = 0.7, α = -0.241 | Male: κ = 0.9, α = -0.302
 *  - Adult-only safeguard: returns null for age < 18 or > 120 or Scr <= 0.
 *  - Sex normalization rejects ambiguous single-letter "M" (Spanish "Mujer" vs English "Male")
 *    and accepts explicit Rayen labels ("Hombre"/"Mujer", IdSexo 1/2, "F"/"H", "male"/"female").
 *  - Preserves blood vs urine specimen isolation via `prepareOrderFindings` (never plots
 *    urine creatinine or urine electrolytes on systemic blood curves; RAC & RPC allowed).
 */
import {
  prepareOrderFindings,
  parseSyslabMeasurement,
  stripAccentsUpper,
  orderKey,
} from "./syslab-clinical.js";

/** @import { PreparedSyslabFinding, SyslabDetailLike, SyslabOrderLike } from "./syslab-clinical.js" */

/**
 * @typedef {"female" | "male"} BiologicalSex
 * @typedef {"G1" | "G2" | "G3a" | "G3b" | "G4" | "G5"} KdigoStage
 * @typedef {Map<string, unknown> | { get: (k: string) => unknown } | Record<string, unknown> | null | undefined} LabTrendsDetailsMap
 * @typedef {{
 *   date: string,
 *   shortDate: string,
 *   ts: number,
 *   value: number,
 *   displayValue: string,
 *   status: string,
 *   refValue: string,
 *   orderKey: string,
 *   comparator?: string,
 *   stage?: KdigoStage,
 *   stageLabel?: string,
 *   creatinineMgDl?: number,
 *   ageYears?: number,
 *   source?: "CKD-EPI 2021" | "SYSLAB",
 * }} LabTrendPoint
 * @typedef {{
 *   formula?: "CKD-EPI 2021" | "SYSLAB",
 *   kdigoStage?: KdigoStage,
 *   kdigoStageLabel?: string,
 * }} LabTrendSeriesExtra
 * @typedef {{
 *   id: string,
 *   label: string,
 *   shortLabel: string,
 *   unit: string,
 *   decimals: number,
 *   refRange: { low: number | null, high: number | null },
 *   higherIsWorse: boolean | null,
 *   points: LabTrendPoint[],
 *   latest: LabTrendPoint,
 *   previous: LabTrendPoint | null,
 *   first: LabTrendPoint,
 *   min: number,
 *   max: number,
 *   delta: number,
 *   deltaPct: number,
 *   deltaDisplay: string,
 *   direction: "up" | "down" | "stable",
 *   spanLabel: string,
 *   isAlert: boolean,
 *   isWorsening: boolean,
 *   formula?: "CKD-EPI 2021" | "SYSLAB",
 *   kdigoStage?: KdigoStage,
 *   kdigoStageLabel?: string,
 * }} LabTrendSeriesItem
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
 * @returns {{ stage: "G1"|"G2"|"G3a"|"G3b"|"G4"|"G5", stageLabel: string }}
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
 * Parses a SYSLAB order date (`DD-MM-YYYY`, `DD/MM/YYYY`, or `YYYY-MM-DD`) plus optional `HH:MM`.
 * @param {unknown} dateStr
 * @param {unknown} [timeStr]
 * @returns {{ ts: number, dateObj: Date, shortDate: string, isoDate: string } | null}
 */
export function parseSyslabOrderDate(dateStr, timeStr = "") {
  const raw = String(dateStr || "").trim();
  if (!raw) return null;
  let day = 0;
  let month = 0;
  let year = 0;

  const dmy = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const ymd = raw.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (dmy) {
    day = Number(dmy[1]);
    month = Number(dmy[2]);
    year = Number(dmy[3]);
  } else if (ymd) {
    year = Number(ymd[1]);
    month = Number(ymd[2]);
    day = Number(ymd[3]);
  } else {
    return null;
  }

  let hh = 12;
  let mm = 0;
  const tm = String(timeStr || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (tm) {
    hh = Math.min(23, Math.max(0, Number(tm[1])));
    mm = Math.min(59, Math.max(0, Number(tm[2])));
  }

  const dateObj = new Date(year, month - 1, day, hh, mm, 0, 0);
  if (
    Number.isNaN(dateObj.getTime()) ||
    dateObj.getFullYear() !== year ||
    dateObj.getMonth() !== month - 1 ||
    dateObj.getDate() !== day
  ) {
    return null;
  }

  const dd = String(day).padStart(2, "0");
  const mo = String(month).padStart(2, "0");
  return {
    ts: dateObj.getTime(),
    dateObj,
    shortDate: `${dd}/${mo}/${String(year).slice(-2)}`,
    isoDate: `${year}-${mo}-${dd}`,
  };
}

/**
 * Resolves numeric patient age (in completed years) at `atDate`, from `birthDateRaw`
 * (`YYYY-MM-DD` or `DD-MM-YYYY`), `ageYears`, or `ageText` (`"62 años"`).
 * @param {{ birthDateRaw?: string, birthDate?: string, ageYears?: number, ageText?: string } | null | undefined} patient
 * @param {Date} [atDate]
 * @returns {number | null}
 */
function resolvePatientAgeYears(patient, atDate = new Date()) {
  if (!patient || typeof patient !== "object") return null;
  const rawDob = String(patient.birthDateRaw || patient.birthDate || "").trim();
  if (rawDob) {
    const parsedDob = parseSyslabOrderDate(rawDob);
    if (parsedDob) {
      const ref = atDate instanceof Date && !Number.isNaN(atDate.getTime()) ? atDate : new Date();
      let age = ref.getFullYear() - parsedDob.dateObj.getFullYear();
      const monthDiff = ref.getMonth() - parsedDob.dateObj.getMonth();
      if (monthDiff < 0 || (monthDiff === 0 && ref.getDate() < parsedDob.dateObj.getDate())) {
        age -= 1;
      }
      if (age >= 0 && age <= 120) return age;
    }
  }
  const direct = Number(patient.ageYears);
  if (Number.isFinite(direct) && direct >= 0 && direct <= 120) {
    return Math.floor(direct);
  }
  const txt = String(patient.ageText || "");
  const m = txt.match(/(\d{1,3})\s*(?:a[nñ]os?|a\b)/i);
  if (m) {
    const n = Number(m[1]);
    if (n >= 0 && n <= 120) return n;
  }
  return null;
}

/**
 * Canonical Internal Medicine longitudinal analyte definitions (ordered by clinical relevance).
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

/** @type {readonly TrendAnalyteSpec[]} */
const LAB_TREND_ANALYTES = Object.freeze([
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
 * @param {number} decimals
 */
function formatTrendNumber(val, decimals = 1) {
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
function formatTrendSpan(startTs, endTs) {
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
function parseNumericRefRange(refValue, unit = "") {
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

/**
 * @param {LabTrendsDetailsMap} detailsMap
 * @param {string} key
 * @returns {SyslabDetailLike | null}
 */
function getDetailEntry(detailsMap, key) {
  if (!detailsMap || !key) return null;
  const raw =
    "get" in detailsMap && typeof detailsMap.get === "function"
      ? detailsMap.get(key)
      : /** @type {Record<string, unknown>} */ (detailsMap)[key];
  return raw && typeof raw === "object" ? /** @type {SyslabDetailLike} */ (raw) : null;
}

/**
 * Builds longitudinal lab trend series + automatic CKD-EPI 2021 eGFR series from SYSLAB orders.
 *
 * @param {{
 *   orders: readonly unknown[],
 *   detailsMap: LabTrendsDetailsMap,
 *   patient?: { birthDateRaw?: string, birthDate?: string, ageYears?: number, ageText?: string, sexLabel?: string, sex?: unknown } | null,
 * }} input
 */
export function buildLabTrendSeries({ orders = [], detailsMap, patient = null }) {
  const resolvedSex = normalizeBiologicalSex(patient?.sex ?? patient?.sexLabel);
  const currentAgeYears = resolvePatientAgeYears(patient);

  // Collect orders that have loaded structured details and valid dates, sorted chronologically ascending.
  /** @type {Array<{ order: SyslabOrderLike, key: string, parsedDate: NonNullable<ReturnType<typeof parseSyslabOrderDate>>, prepared: PreparedSyslabFinding[] }>} */
  const loadedOrders = [];
  for (const rawOrder of Array.isArray(orders) ? orders : []) {
    if (!rawOrder || typeof rawOrder !== "object") continue;
    const order = /** @type {SyslabOrderLike} */ (rawOrder);
    const k = orderKey(order);
    if (!k) continue;
    const detail = getDetailEntry(detailsMap, k);
    if (!detail || !Array.isArray(detail.findings) || detail.findings.length === 0) continue;
    const parsedDate = parseSyslabOrderDate(order.date, order.time);
    if (!parsedDate) continue;
    const prepared = prepareOrderFindings(detail.findings);
    if (!prepared.length) continue;
    loadedOrders.push({ order, key: k, parsedDate, prepared });
  }
  loadedOrders.sort((a, b) => a.parsedDate.ts - b.parsedDate.ts);

  /** @type {Map<string, LabTrendPoint[]>} */
  const pointsById = new Map();
  /** @type {Map<string, { low: number | null, high: number | null }>} */
  const refById = new Map();
  /** @type {Map<string, string>} */
  const unitById = new Map();
  /** @type {LabTrendPoint[]} */
  const egfrPoints = [];
  /** @type {LabTrendPoint[]} */
  const syslabVfgFallbackPoints = [];

  for (const item of loadedOrders) {
    /** @type {Set<string>} */
    const seenInOrder = new Set();
    for (const row of item.prepared) {
      if (row.suppressed) continue;
      const canonicalUpper = stripAccentsUpper(row.canonicalAnalysis || row.analysis);
      if (!canonicalUpper) continue;

      const parsedVal = parseSyslabMeasurement(row.result, {
        unit: row.unit,
        refValue: row.refValue,
      });
      if (!parsedVal || !Number.isFinite(parsedVal.value)) continue;

      // Capture SYSLAB-reported VFG as fallback only when CKD-EPI cannot be computed.
      if (
        (canonicalUpper === "VFG" || canonicalUpper === "EGFR") &&
        row.specimen !== "urine" &&
        row.specimen !== "other-fluid" &&
        !seenInOrder.has("__syslab_vfg")
      ) {
        seenInOrder.add("__syslab_vfg");
        const val = Math.round(parsedVal.value);
        const { stage, stageLabel } = classifyKdigoStage(val);
        syslabVfgFallbackPoints.push({
          date: item.parsedDate.isoDate,
          shortDate: item.parsedDate.shortDate,
          ts: item.parsedDate.ts,
          value: val,
          displayValue: `${parsedVal.comparator !== "=" ? parsedVal.comparator : ""}${val}`,
          status: val < 60 ? "low" : "normal",
          refValue: "≥ 60",
          orderKey: item.key,
          stage,
          stageLabel,
          source: "SYSLAB",
        });
        continue;
      }

      const spec = LAB_TREND_ANALYTES.find((s) => s.match(canonicalUpper));
      if (!spec) continue;
      if (seenInOrder.has(spec.id)) continue;

      // Specimen safety: never plot urine or other-fluid analytes on systemic blood series.
      if (!spec.allowUrine && (row.specimen === "urine" || row.specimen === "other-fluid")) {
        continue;
      }
      seenInOrder.add(spec.id);

      const point = {
        date: item.parsedDate.isoDate,
        shortDate: item.parsedDate.shortDate,
        ts: item.parsedDate.ts,
        value: parsedVal.value,
        comparator: parsedVal.comparator,
        displayValue: `${parsedVal.comparator !== "=" ? parsedVal.comparator : ""}${formatTrendNumber(parsedVal.value, spec.decimals)}`,
        status: row.status || "unknown",
        refValue: String(row.refValue || ""),
        orderKey: item.key,
      };
      if (!pointsById.has(spec.id)) pointsById.set(spec.id, []);
      pointsById.get(spec.id)?.push(point);

      if (row.unit) unitById.set(spec.id, row.unit);
      const parsedRef = parseNumericRefRange(row.refValue, row.unit);
      if (parsedRef) refById.set(spec.id, parsedRef);

      // Derive race-free CKD-EPI 2021 eGFR automatically from blood Creatinina!
      if (spec.id === "creatinina" && parsedVal.comparator === "=" && resolvedSex) {
        const ageAtExam = resolvePatientAgeYears(patient, item.parsedDate.dateObj) ?? currentAgeYears;
        if (ageAtExam != null) {
          const calc = computeEgfrCkdEpi2021({
            creatinineMgDl: parsedVal.value,
            ageYears: ageAtExam,
            sex: resolvedSex,
          });
          if (calc) {
            egfrPoints.push({
              date: item.parsedDate.isoDate,
              shortDate: item.parsedDate.shortDate,
              ts: item.parsedDate.ts,
              value: calc.egfr,
              displayValue: String(calc.egfr),
              status: calc.egfr < 60 ? "low" : "normal",
              refValue: "≥ 60",
              orderKey: item.key,
              stage: calc.stage,
              stageLabel: calc.stageLabel,
              creatinineMgDl: calc.creatinineMgDl,
              ageYears: calc.ageYears,
              source: "CKD-EPI 2021",
            });
          }
        }
      }
    }
  }

  /**
   * @param {string} id @param {string} label @param {string} shortLabel @param {string} unit
   * @param {number} decimals @param {{ low: number | null, high: number | null }} refRange
   * @param {boolean | null} higherIsWorse @param {LabTrendPoint[]} pts @param {LabTrendSeriesExtra} [extra]
   * @returns {LabTrendSeriesItem}
   */
  function summarizeSeries(id, label, shortLabel, unit, decimals, refRange, higherIsWorse, pts, extra = {}) {
    const latest = pts[pts.length - 1];
    const previous = pts.length >= 2 ? pts[pts.length - 2] : null;
    const first = pts[0];
    const values = pts.map((p) => p.value);
    const min = Math.min(...values);
    const max = Math.max(...values);

    const delta = previous ? Number((latest.value - previous.value).toFixed(decimals + 1)) : 0;
    const deltaPct =
      previous && previous.value !== 0
        ? Math.round(((latest.value - previous.value) / Math.abs(previous.value)) * 100)
        : 0;
    const eps = decimals === 0 ? 0.5 : Math.pow(10, -decimals) * 0.5;
    /** @type {"up" | "down" | "stable"} */
    const direction = !previous
      ? "stable"
      : Math.abs(delta) < eps
        ? "stable"
        : delta > 0
          ? "up"
          : "down";

    const spanLabel = pts.length >= 2 ? formatTrendSpan(first.ts, latest.ts) : "";
    const deltaDisplay =
      previous && direction !== "stable"
        ? `${direction === "up" ? "↑" : "↓"}${formatTrendNumber(Math.abs(delta), decimals)}`
        : "";

    const isOutOfRef =
      latest.status === "high" ||
      latest.status === "low" ||
      (refRange.high != null && latest.value > refRange.high) ||
      (refRange.low != null && latest.value < refRange.low);
    const isSteepEgfrDrop = id === "egfr" && previous != null && deltaPct <= -15;
    const isWorsening =
      higherIsWorse === true
        ? direction === "up"
        : higherIsWorse === false
          ? direction === "down"
          : false;

    return {
      id,
      label,
      shortLabel,
      unit,
      decimals,
      refRange,
      higherIsWorse,
      points: pts,
      latest,
      previous,
      first,
      min,
      max,
      delta,
      deltaPct,
      deltaDisplay,
      direction,
      spanLabel,
      isAlert: Boolean(isOutOfRef || isSteepEgfrDrop),
      isWorsening,
      ...extra,
    };
  }

  /** @type {LabTrendSeriesItem[]} */
  const series = [];

  if (egfrPoints.length > 0) {
    const latestEgfr = egfrPoints[egfrPoints.length - 1];
    series.push(
      summarizeSeries(
        "egfr",
        "VFG (CKD-EPI 2021)",
        "VFG",
        "mL/min/1,73m²",
        0,
        { low: 60, high: null },
        false,
        egfrPoints,
        {
          formula: "CKD-EPI 2021",
          kdigoStage: latestEgfr.stage,
          kdigoStageLabel: latestEgfr.stageLabel,
        }
      )
    );
  } else if (syslabVfgFallbackPoints.length > 0) {
    const latestEgfr = syslabVfgFallbackPoints[syslabVfgFallbackPoints.length - 1];
    series.push(
      summarizeSeries(
        "egfr",
        "VFG (SYSLAB)",
        "VFG",
        "mL/min/1,73m²",
        0,
        { low: 60, high: null },
        false,
        syslabVfgFallbackPoints,
        {
          formula: "SYSLAB",
          kdigoStage: latestEgfr.stage,
          kdigoStageLabel: latestEgfr.stageLabel,
        }
      )
    );
  }

  for (const spec of LAB_TREND_ANALYTES) {
    const pts = pointsById.get(spec.id);
    if (!pts || !pts.length) continue;
    series.push(
      summarizeSeries(
        spec.id,
        spec.label,
        spec.shortLabel,
        unitById.get(spec.id) || spec.defaultUnit,
        spec.decimals,
        refById.get(spec.id) || spec.defaultRef,
        spec.higherIsWorse,
        pts
      )
    );
  }

  // Prioritize eGFR first, then multi-point curves (in clinical order), then single-point cards.
  series.sort((a, b) => {
    if (a.id === "egfr" && b.id !== "egfr") return -1;
    if (b.id === "egfr" && a.id !== "egfr") return 1;
    const aMulti = a.points.length >= 2 ? 0 : 1;
    const bMulti = b.points.length >= 2 ? 0 : 1;
    return aMulti - bMulti;
  });

  const hasCreatinine = (pointsById.get("creatinina")?.length || 0) > 0;
  const egfrMissingDemographics =
    hasCreatinine && egfrPoints.length === 0 && (currentAgeYears == null || !resolvedSex);

  return {
    analyzedOrdersCount: loadedOrders.length,
    totalOrdersCount: Array.isArray(orders) ? orders.length : 0,
    dateSpanLabel:
      loadedOrders.length >= 2
        ? `${loadedOrders[0].parsedDate.shortDate} → ${loadedOrders[loadedOrders.length - 1].parsedDate.shortDate}`
        : loadedOrders[0]?.parsedDate.shortDate || "",
    patientDemographics: {
      ageYears: currentAgeYears,
      sex: resolvedSex,
      sexLabel: resolvedSex === "female" ? "Mujer" : resolvedSex === "male" ? "Hombre" : "",
    },
    egfrMissingDemographics,
    series,
  };
}

/**
 * Formats a concise, copy-ready clinical summary line of the patient's lab trends + CKD-EPI 2021.
 * @param {ReturnType<typeof buildLabTrendSeries>} report
 */
export function formatLabTrendsSummary(report) {
  if (!report || !Array.isArray(report.series) || report.series.length === 0) return "";
  const parts = [];
  for (const s of report.series) {
    const unitPart = s.id === "egfr" ? " mL/min" : s.unit === "%" ? "%" : s.unit ? ` ${s.unit}` : "";
    const meta = [];
    if (s.kdigoStage) meta.push(s.kdigoStage);
    if (s.deltaDisplay) {
      meta.push(s.spanLabel ? `${s.deltaDisplay} en ${s.spanLabel}` : s.deltaDisplay);
    } else if (s.latest?.shortDate) {
      meta.push(s.latest.shortDate);
    }
    const label = s.id === "egfr" ? s.label : s.shortLabel;
    const metaStr = meta.length ? ` (${meta.join(", ")})` : "";
    parts.push(`${label} ${s.latest.displayValue}${unitPart}${metaStr}`);
  }
  return `Tendencias Lab HHR: ${parts.join(" · ")}.`;
}
