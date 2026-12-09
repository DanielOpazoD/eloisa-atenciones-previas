// @ts-check
/**
 * Pure clinical domain helpers for Internal Control Orders (`OrdenAtencionInterna`)
 * and Encounter Close verification checklist.
 * Zero DOM, zero network, zero PHI persistence.
 *
 * Verified Rayen `IdIntervalo` codes (captured from live Eloísa HARs):
 *  - `0` = Days (`Días`)
 *  - `2` = Months (`Meses`)
 */

/** @typedef {0 | 2} RayenControlIntervalCode */

export const CONTROL_INTERVAL_UNITS = Object.freeze([
  { code: /** @type {RayenControlIntervalCode} */ (0), label: "Días", singular: "día", plural: "días" },
  { code: /** @type {RayenControlIntervalCode} */ (2), label: "Meses", singular: "mes", plural: "meses" },
]);

export const CONTROL_INTERVAL_PRESETS = Object.freeze([
  { id: "15d", label: "15 días", amount: 15, idIntervalo: /** @type {RayenControlIntervalCode} */ (0) },
  { id: "1m", label: "1 mes", amount: 1, idIntervalo: /** @type {RayenControlIntervalCode} */ (2) },
  { id: "2m", label: "2 meses", amount: 2, idIntervalo: /** @type {RayenControlIntervalCode} */ (2) },
  { id: "3m", label: "3 meses", amount: 3, idIntervalo: /** @type {RayenControlIntervalCode} */ (2) },
  { id: "6m", label: "6 meses", amount: 6, idIntervalo: /** @type {RayenControlIntervalCode} */ (2) },
  { id: "12m", label: "12 meses", amount: 12, idIntervalo: /** @type {RayenControlIntervalCode} */ (2) },
]);

export const CONTROL_MOTIVO_PRESETS = Object.freeze([
  "Control crónico",
  "Control con exámenes",
  "Control post-alta",
  "Control telemedicina",
  "Revisión de resultados",
]);

/**
 * Formats a `Date` as Rayen wire string `"YYYYMMDD HHmmss"`.
 * @param {Date} date
 * @returns {string}
 */
export function formatRayenDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Formats a `Date` or Rayen `"YYYYMMDD HHmmss"` string as `"DD-MM-AAAA"`.
 * @param {Date | string | null | undefined} value
 * @returns {string}
 */
export function formatControlDateDisplay(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${p(value.getDate())}-${p(value.getMonth() + 1)}-${value.getFullYear()}`;
  }
  const s = String(value || "").trim();
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) return `${compact[3]}-${compact[2]}-${compact[1]}`;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}-${iso[2]}-${iso[1]}`;
  return s;
}

/**
 * Computes the suggested follow-up date for a verified Rayen interval code (`0` = days, `2` = months).
 * @param {Date} baseDate
 * @param {number} amount
 * @param {number} idIntervalo
 * @returns {Date}
 */
export function computeSuggestedControlDate(baseDate, amount, idIntervalo) {
  const base = baseDate instanceof Date && !Number.isNaN(baseDate.getTime()) ? baseDate : new Date();
  const qty = Math.max(1, Math.min(3650, Math.round(Number(amount) || 1)));
  const out = new Date(base.getTime());
  if (Number(idIntervalo) === 2) {
    const targetMonth = out.getMonth() + qty;
    const desiredDay = out.getDate();
    out.setMonth(targetMonth, 1);
    const maxDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
    out.setDate(Math.min(desiredDay, maxDay));
  } else {
    out.setDate(out.getDate() + qty);
  }
  return out;
}

/**
 * Human-readable interval summary (e.g. `"3 meses"`, `"15 días"`).
 * @param {number} amount
 * @param {number} idIntervalo
 * @returns {string}
 */
export function formatControlIntervalLabel(amount, idIntervalo) {
  const qty = Math.max(0, Math.round(Number(amount) || 0));
  if (!qty) return "";
  if (Number(idIntervalo) === 2) return qty === 1 ? "1 mes" : `${qty} meses`;
  return qty === 1 ? "1 día" : `${qty} días`;
}

/**
 * Summarizes the live encounter state fetched from `RecuperarAtencion` before closing,
 * surfacing clinical readiness warnings without blocking clinician judgment.
 * @param {{
 *   motivoConsulta?: string,
 *   historiaEnfermedad?: string,
 *   diagnosesCount?: number,
 *   prescriptionsCount?: number,
 *   attentionOrdersCount?: number,
 *   activitiesCount?: number,
 * }} state
 */
export function summarizeCloseChecklist(state) {
  const hasAnamnesis = Boolean(
    String(state?.motivoConsulta || "").trim() || String(state?.historiaEnfermedad || "").trim()
  );
  const diagnosesCount = Math.max(0, Number(state?.diagnosesCount || 0));
  const prescriptionsCount = Math.max(0, Number(state?.prescriptionsCount || 0));
  const attentionOrdersCount = Math.max(0, Number(state?.attentionOrdersCount || 0));
  const activitiesCount = Math.max(0, Number(state?.activitiesCount || 0));

  /** @type {string[]} */
  const warnings = [];
  if (!hasAnamnesis) warnings.push("La anamnesis está vacía en Eloísa.");
  if (diagnosesCount === 0) warnings.push("No hay diagnósticos registrados en esta atención.");

  return {
    hasAnamnesis,
    diagnosesCount,
    prescriptionsCount,
    attentionOrdersCount,
    activitiesCount,
    warnings,
  };
}
