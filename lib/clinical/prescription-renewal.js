// @ts-check
/**
 * Pure clinical domain helpers for Chronic Prescription Renewal & Expiry Alerts.
 * Zero DOM, zero network, zero PHI persistence.
 *
 * Verified Rayen `Prescripciones` time units:
 *  - Interval (`TipoUnidadIntervalo`): `3` = horas, `4` = días
 *  - Duration (`TipoUnidadDuracion`): `4` = días, `5` = semanas, `6` = meses
 * Verified Rayen chronic recipe type IDs at Hospital Hanga Roa:
 *  - `2` = Crónica, `31` = AUGE Crónica, `47` = Otras Crónicas, `48` = Crónica Salud Cardiovascular
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const CHRONIC_RECIPE_TYPE_IDS = Object.freeze(new Set([2, 14, 21, 31, 38, 47, 48]));
export const EXPIRING_SOON_DAYS = 15;

export const DEFAULT_RECIPE_TYPES = Object.freeze([
  { id: 2, label: "Crónica", isChronic: true },
  { id: 48, label: "Crónica Salud Cardiovascular", isChronic: true },
  { id: 31, label: "AUGE Crónica", isChronic: true },
  { id: 47, label: "Otras Crónicas", isChronic: true },
  { id: 1, label: "Morbilidad", isChronic: false },
]);

/**
 * @typedef {"expired" | "expiring" | "active" | "unknown"} RecipeExpiryTone
 * @typedef {{
 *   tone: RecipeExpiryTone,
 *   daysRemaining: number | null,
 *   endDateDisplay: string,
 *   label: string,
 * }} RecipeExpiryStatus
 * @typedef {{
 *   key: string,
 *   idArticulo: number,
 *   idArticuloGenerico: number,
 *   idUnidadAdministracion: number,
 *   idDiagnostico: number,
 *   descripcionArticulo: string,
 *   dosisUnitaria: number,
 *   intervalo: number,
 *   tipoUnidadIntervalo: number,
 *   duracion: number,
 *   tipoUnidadDuracion: number,
 *   observacion: string,
 *   sourceRecetaId: number,
 *   sourceTipoId: number,
 *   sourceTipoLabel: string,
 *   sourceTerminoVigencia: string,
 *   sourceFechaDisplay: string,
 * }} RenewalDrugItem
 */

/** @param {unknown} raw @returns {Date | null} */
export function parseRayenWireDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) {
    const dt = new Date(Number(compact[1]), Number(compact[2]) - 1, Number(compact[3]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const dt = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) {
    const dt = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  return null;
}

/** @param {Date | null} date */
function fmtDmy(date) {
  if (!date || Number.isNaN(date.getTime())) return "";
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${p(date.getDate())}-${p(date.getMonth() + 1)}-${date.getFullYear()}`;
}

/**
 * Classifies a recipe's `TerminoVigencia` into expired / expiring (<= 15d) / active / unknown.
 * @param {unknown} terminoVigencia
 * @param {Date} [now]
 * @returns {RecipeExpiryStatus}
 */
export function classifyRecipeExpiry(terminoVigencia, now = new Date()) {
  const endDate = parseRayenWireDate(terminoVigencia);
  if (!endDate) {
    return { tone: "unknown", daysRemaining: null, endDateDisplay: "", label: "Sin fecha término" };
  }
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate()).getTime();
  const daysRemaining = Math.round((endDay - startOfToday) / DAY_MS);
  const endDateDisplay = fmtDmy(endDate);

  if (daysRemaining < 0) {
    const ago = Math.abs(daysRemaining);
    return {
      tone: "expired",
      daysRemaining,
      endDateDisplay,
      label: `Vencida hace ${ago} ${ago === 1 ? "día" : "días"} (${endDateDisplay})`,
    };
  }
  if (daysRemaining <= EXPIRING_SOON_DAYS) {
    return {
      tone: "expiring",
      daysRemaining,
      endDateDisplay,
      label:
        daysRemaining === 0
          ? `Vence hoy (${endDateDisplay})`
          : `Vence en ${daysRemaining} ${daysRemaining === 1 ? "día" : "días"} (${endDateDisplay})`,
    };
  }
  return {
    tone: "active",
    daysRemaining,
    endDateDisplay,
    label: `Vigente hasta ${endDateDisplay}`,
  };
}

/** @param {number} idTipoReceta @param {string} [label] */
export function isChronicRecipeType(idTipoReceta, label = "") {
  if (CHRONIC_RECIPE_TYPE_IDS.has(Number(idTipoReceta))) return true;
  return /cr[oó]nic|auge|cardiovascular|prolongad/i.test(String(label || ""));
}

/**
 * Computes exact Rayen dispensing totals matching live Eloísa wire formulas:
 *  - Morbidity / external (`periodicidad = 1`): `cantidadPorPrescripcion = 0`, `aDespacharPorPeriodicidad = 0`
 *  - Chronic internal (`periodicidad = 30`): per-30-day cycle dispensing + full duration total
 * @param {{
 *   dosisUnitaria: number,
 *   intervalo: number,
 *   tipoUnidadIntervalo: number,
 *   duracion: number,
 *   tipoUnidadDuracion: number,
 *   periodicidad?: number,
 * }} spec
 */
export function computePrescriptionTotals(spec) {
  const dosis = Math.max(0.25, Number(spec.dosisUnitaria) || 1);
  const intervalo = Math.max(1, Number(spec.intervalo) || 24);
  const uInt = Number(spec.tipoUnidadIntervalo) === 4 ? 4 : 3; // 3 = hours, 4 = days
  const duracion = Math.max(1, Math.round(Number(spec.duracion) || 1));
  const uDur = [4, 5, 6].includes(Number(spec.tipoUnidadDuracion)) ? Number(spec.tipoUnidadDuracion) : 6;
  const periodicidad = Number(spec.periodicidad) === 30 ? 30 : 1;

  const dosesPerDay = uInt === 4 ? 1 / intervalo : 24 / intervalo;
  const durationDays = uDur === 6 ? duracion * 30 : uDur === 5 ? duracion * 7 : duracion;
  const totalRecetado = Math.max(1, Math.ceil(dosis * dosesPerDay * durationDays));
  const perCycle =
    periodicidad === 30
      ? Math.max(1, Math.min(totalRecetado, Math.ceil(dosis * dosesPerDay * 30)))
      : 0;

  const intLabel = uInt === 4 ? (intervalo === 1 ? "c/día" : `c/${intervalo} días`) : `c/${intervalo} h`;
  const durLabel =
    uDur === 6
      ? duracion === 1 ? "1 mes" : `${duracion} meses`
      : uDur === 5
        ? duracion === 1 ? "1 semana" : `${duracion} semanas`
        : duracion === 1 ? "1 día" : `${duracion} días`;

  return {
    totalRecetado,
    totalADespachar: totalRecetado,
    saldoPendiente: totalRecetado,
    cantidadPorPrescripcion: perCycle,
    aDespacharPorPeriodicidad: perCycle,
    durationDays,
    posologySummary: `${dosis} ${intLabel} × ${durLabel}`,
  };
}

/**
 * Produces a concise Antes vs. Después diff between an original chronic prescription
 * and the clinician's edited renewal parameters.
 * @param {Pick<RenewalDrugItem, "dosisUnitaria" | "intervalo" | "tipoUnidadIntervalo" | "duracion" | "tipoUnidadDuracion" | "observacion">} original
 * @param {Pick<RenewalDrugItem, "dosisUnitaria" | "intervalo" | "tipoUnidadIntervalo" | "duracion" | "tipoUnidadDuracion" | "observacion">} edited
 * @returns {{ changed: boolean, changes: string[], beforeText: string, afterText: string }}
 */
export function diffRenewalItem(original, edited) {
  const before = computePrescriptionTotals(original);
  const after = computePrescriptionTotals(edited);
  /** @type {string[]} */
  const changes = [];
  if (Number(original.dosisUnitaria) !== Number(edited.dosisUnitaria)) {
    changes.push(`Dosis: ${original.dosisUnitaria} → ${edited.dosisUnitaria}`);
  }
  if (
    Number(original.intervalo) !== Number(edited.intervalo) ||
    Number(original.tipoUnidadIntervalo) !== Number(edited.tipoUnidadIntervalo)
  ) {
    const unit = (/** @type {number} */ u) => (Number(u) === 4 ? "d" : "h");
    changes.push(
      `Intervalo: c/${original.intervalo}${unit(original.tipoUnidadIntervalo)} → c/${edited.intervalo}${unit(edited.tipoUnidadIntervalo)}`
    );
  }
  if (
    Number(original.duracion) !== Number(edited.duracion) ||
    Number(original.tipoUnidadDuracion) !== Number(edited.tipoUnidadDuracion)
  ) {
    const durU = (/** @type {number} */ u) => (Number(u) === 6 ? "m" : Number(u) === 5 ? "sem" : "d");
    changes.push(
      `Duración: ${original.duracion} ${durU(original.tipoUnidadDuracion)} → ${edited.duracion} ${durU(edited.tipoUnidadDuracion)}`
    );
  }
  if (String(original.observacion || "").trim() !== String(edited.observacion || "").trim()) {
    changes.push("Observación ajustada");
  }
  return {
    changed: changes.length > 0,
    changes,
    beforeText: before.posologySummary,
    afterText: after.posologySummary,
  };
}
