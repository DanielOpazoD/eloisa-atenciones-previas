/**
 * Auto-follow controller that keeps the Side Panel synchronized with the active patient
 * selected or open inside the Eloísa tab, without hijacking open clinical modals or
 * re-fetching when the clinician is already viewing that patient.
 */

/**
 * @param {{
 *   store: any,
 *   clinical: any,
 *   isBlockedByModal?: () => boolean,
 *   selectAttention: (att: any) => void,
 *   openFullHistory: (att: any) => void,
 *   lookupByRut: (rutRaw: string) => any,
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

  function normalizePatientKey(ap) {
    if (!ap) return "";
    const rut = ap.rutRaw ? clinical.normalizeRut(ap.rutRaw) : "";
    if (rut && rut.length >= 7) return `R:${rut}`;
    const name = ap.name ? clinical.stripAccents(ap.name).toLowerCase().trim() : "";
    return name ? `N:${name}` : "";
  }

  function matchesTarget(record, ap) {
    if (!record || !ap) return false;
    const targetRut = ap.rutRaw ? clinical.normalizeRut(ap.rutRaw) : "";
    const recRut = clinical.normalizeRut(record.rutRaw || record.rutFormatted || "");
    if (targetRut && recRut) return targetRut === recRut;

    const targetName = ap.name ? clinical.stripAccents(ap.name).toLowerCase().trim() : "";
    const recName = record.patientName
      ? clinical.stripAccents(record.patientName).toLowerCase().trim()
      : "";
    return Boolean(targetName && recName && targetName === recName);
  }

  function isAlreadyViewing(ap) {
    const { state } = store;
    if (state.mode === "patientHistory") {
      const ctx = state.patientContext || state.patientAttentions[0] || null;
      return matchesTarget(ctx, ap);
    }
    const pinned = state.pinnedId != null ? store.findAttentionById(state.pinnedId) : null;
    return matchesTarget(pinned, ap);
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

    const matchedInMine = state.myAttentions.filter((a) => matchesTarget(a, ap));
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
