// @ts-check
/**
 * Data-completeness notices for the attention list. A clinician must never
 * read a truncated, gapped or outdated list as the full record, so every
 * known reason the list may be incomplete gets a persistent sentence here
 * (toasts vanish in 2 s and are not enough for that).
 */

const CAP_WARNING =
  "Tope de 600 atenciones por tramo en Eloísa alcanzado. Acota el rango de fechas para ver todas.";
const PARTIAL_WARNING =
  "Historial incompleto: Eloísa no respondió en parte del rango de fechas. Usa el botón Actualizar para reintentar.";
const STALE_WARNING =
  "Mostrando la caché de esta sesión: no se pudo actualizar con Eloísa. Usa el botón Actualizar para reintentar.";

/**
 * @param {{ hitCap?: boolean, partial?: boolean, stale?: boolean }} flags
 * @returns {string[]} Sentences to show, most severe first; empty when the list is complete.
 */
export function buildListDataWarnings({ hitCap = false, partial = false, stale = false } = {}) {
  const warnings = [];
  if (partial) warnings.push(PARTIAL_WARNING);
  if (hitCap) warnings.push(CAP_WARNING);
  if (stale) warnings.push(STALE_WARNING);
  return warnings;
}
