/**
 * Auto-follow controller that keeps the Side Panel synchronized with the active patient
 * selected or open inside the Eloísa tab, without hijacking open clinical modals or
 * re-fetching when the clinician is already viewing that patient.
 */

/** @import { Attention } from "../lib/clinical/types.js" */

/**
 * @typedef {{ rutRaw?: string, name?: string } | null} ActivePatientTarget
 *
 * @param {{
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   isBlockedByModal?: () => boolean,
 *   selectAttention: (att: Attention) => void,
 *   openFullHistory: (att: Attention) => void,
 *   lookupByRut: (rutRaw: string) => unknown,
 *   clearConflictingFilters?: () => void,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createFollowPatientController({
  store,
  clinical,
  isBlockedByModal = () => false,
  selectAttention,
  openFullHistory,
  lookupByRut,
  clearConflictingFilters = () => {},
  showToast = () => {},
}) {
  let lastFollowedKey = "";

  /** @param {ActivePatientTarget} ap */
  function normalizePatientKey(ap) {
    if (!ap) return "";
    const rut = ap.rutRaw ? clinical.normalizeRut(ap.rutRaw) : "";
    if (rut && rut.length >= 7) return `R:${rut}`;
    const name = ap.name ? clinical.stripAccents(ap.name).toLowerCase().trim() : "";
    return name ? `N:${name}` : "";
  }

  /** @param {ActivePatientTarget} ap */
  function isAlreadyViewing(ap) {
    const { state } = store;
    if (state.mode === "patientHistory") {
      const ctx = state.patientContext || state.patientAttentions[0] || null;
      return clinical.isSamePatient(ctx, ap);
    }
    const pinned = state.pinnedId != null ? store.findAttentionById(state.pinnedId) : null;
    return clinical.isSamePatient(pinned, ap);
  }

  function reset() {
    lastFollowedKey = "";
  }

  /**
   * Synchronizes the Side Panel to the active Eloísa patient when follow mode is enabled.
   * @param {{ rutRaw?: string, name?: string } | null} ap
   * @param {{ force?: boolean }} [opts]
   */
  function applyActivePatient(ap, { force = false } = {}) {
    const { state } = store;
    if (!state.session?.loggedIn || !state.followActivePatient) {
      return { action: "disabled" };
    }
    const targetKey = normalizePatientKey(ap);
    if (!targetKey) {
      return { action: "empty" };
    }
    if (!force && isBlockedByModal()) {
      return { action: "deferred_modal" };
    }

    const alreadyViewing = isAlreadyViewing(ap);
    if (!force && alreadyViewing && targetKey === lastFollowedKey) {
      return { action: "noop_already_viewing" };
    }
    if (alreadyViewing) {
      lastFollowedKey = targetKey;
      return { action: "noop_already_viewing" };
    }

    const matchedInMine = state.myAttentions.filter((a) => clinical.isSamePatient(a, ap));
    const bestMatch = matchedInMine[0] || null;
    const cleanRut = ap?.rutRaw ? clinical.normalizeRut(ap.rutRaw) : "";

    lastFollowedKey = targetKey;

    if (state.mode === "patientHistory") {
      if (bestMatch) {
        openFullHistory(bestMatch);
        return { action: "opened_full_history", attention: bestMatch };
      }
      if (cleanRut && cleanRut.length >= 7) {
        lookupByRut(cleanRut);
        return { action: "lookup_rut", rutRaw: cleanRut };
      }
      return { action: "unmatched" };
    }

    // In "mine" mode: jump instantaneously to the patient's latest attention if loaded,
    // or fall back to direct Eloísa RUN lookup for unseen patients.
    if (bestMatch) {
      const visibleNow = store.getVisibleAttentions();
      const isVisible = visibleNow.some((a) => a.id === bestMatch.id);
      if (!isVisible) {
        clearConflictingFilters();
      }
      selectAttention(bestMatch);
      const label = clinical.formatShortPatientName(bestMatch.patientName) || bestMatch.patientName;
      if (label) showToast(`Siguiendo: ${label}`);
      return { action: "pinned_mine", attention: bestMatch };
    }

    if (cleanRut && cleanRut.length >= 7) {
      lookupByRut(cleanRut);
      return { action: "lookup_rut", rutRaw: cleanRut };
    }

    return { action: "unmatched" };
  }

  return {
    applyActivePatient,
    reset,
    isAlreadyViewing,
  };
}
