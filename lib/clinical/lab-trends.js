// @ts-check
/**
 * Longitudinal Laboratory Trends & Race-Free CKD-EPI 2021 eGFR Series Builder.
 * Pure ESM domain module (zero DOM, zero extension APIs, zero PHI persistence).
 *
 * Clinical invariants:
 *  - Preserves blood vs urine specimen isolation via `prepareOrderFindings` (never plots
 *    urine creatinine or urine electrolytes on systemic blood curves; RAC & RPC allowed).
 *  - Re-exports CKD-EPI 2021 / KDIGO helpers from `./lab-trends-analytes.js`.
 */
import {
  prepareOrderFindings,
  parseSyslabMeasurement,
  stripAccentsUpper,
  orderKey,
} from "./syslab-clinical.js";
import {
  normalizeBiologicalSex,
  classifyKdigoStage,
  computeEgfrCkdEpi2021,
  LAB_TREND_ANALYTES,
  formatTrendNumber,
  formatTrendSpan,
  parseNumericRefRange,
} from "./lab-trends-analytes.js";

/** @import { PreparedSyslabFinding, SyslabDetailLike, SyslabOrderLike } from "./syslab-clinical.js" */

export {
  normalizeBiologicalSex,
  classifyKdigoStage,
  computeEgfrCkdEpi2021,
};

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
