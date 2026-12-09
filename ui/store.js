/**
 * Pure reactive side-panel state store (testable in Node without browser/DOM APIs).
 * All state mutations flow through explicit store actions that emit dirty UI slices:
 * "header" | "list" | "detail" | "selection" | "split" | "prefs" | "upcoming".
 * Zero explicit `any`.
 */

import {
  sanitizePreferences,
  THEMES,
  DENSITIES,
  nextTheme,
} from "./preferences.js";
import {
  createInitialStoreState,
  createStoreDerivedCaches,
  buildMergedUpcomingList,
  buildLiveScheduledMerge,
  buildResetOpenHydrationList,
  computeActivePatientKey,
  buildPatientHistoryPlan,
  buildPromotedLists,
} from "./store-reconcilers.js";
import { createStoreAttentionActions } from "./store-attention-actions.js";
import {
  EMPTY_LIST_FILTERS_PATCH,
  buildClearClinicalMemoryPatch,
  computeClearUpcomingPlan,
  computeReplaceAttentionPatch,
  computeApplyMyAttentionsPatch,
  computeApplyCachedMyAttentionsPatch,
  computeMergeRecentMyAttentionsPatch,
  computeEnterPatientHistoryPatch,
  computeExitPatientHistoryPatch,
  resolveNextPinnedId,
  computeSavedAnamnesisPatch,
  clampSplitRatio,
  hasActiveClinicalFilters,
  createStoreQueries,
} from "./store-queries.js";

/**
 * @import { SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   StoreAttention,
 *   ActivePatientOnScreen,
 *   LruCacheCtor,
 *   RequestGateCtor,
 *   ClinicalDomainApi,
 * } from "./store-reconcilers.js"
 * @import {
 *   MyAttentionsResultInput,
 *   CachedMyAttentionsInput,
 *   MergeRecentMyAttentionsInput,
 * } from "./store-queries.js"
 */

export const ELOISA_SERVER_CAP = 600;

/**
 * @param {{ LruCache: LruCacheCtor, RequestGate: RequestGateCtor, clinical: ClinicalDomainApi }} deps
 */
export function createStore({ LruCache, RequestGate, clinical }) {
  const myGate = new RequestGate();
  const patientGate = new RequestGate();
  /** @type {Set<(slices: Set<string>, st: typeof state) => void>} */
  const listeners = new Set();
  const derived = createStoreDerivedCaches(clinical);

  const state = createInitialStoreState({
    detailCache: new LruCache(80),
    fullAttCache: new LruCache(160),
  });

  const queries = createStoreQueries({
    getState: () => state,
    derived,
    clinical,
  });

  /**
   * Writes one field and emits its slices, only when the value really changes.
   * @template {keyof typeof state} K
   * @param {K} key
   * @param {(typeof state)[K]} value
   * @param {...string} slices
   */
  function update(key, value, ...slices) {
    if (state[key] === value) return false;
    state[key] = value;
    emit(...slices);
    return true;
  }

  /**
   * Applies a pure state patch computed by a read-only helper, optionally invalidates
   * derived selector caches, and emits the resulting dirty UI slices.
   * @param {Partial<typeof state>} patch
   * @param {{ invalidate?: boolean, slices?: readonly string[] }} [opts]
   */
  function commitPatch(patch, { invalidate = false, slices = [] } = {}) {
    Object.assign(state, patch);
    if (invalidate) derived.invalidate();
    if (slices.length) emit(...slices);
  }

  /** @param {...string} sliceNames */
  function emit(...sliceNames) {
    if (!listeners.size || !sliceNames.length) return;
    const slices = new Set(sliceNames);
    for (const fn of listeners) {
      fn(slices, state);
    }
  }

  /** @param {(slices: Set<string>, st: typeof state) => void} listener */
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function clearClinicalMemory() {
    myGate.invalidate();
    patientGate.invalidate();
    commitPatch(buildClearClinicalMemoryPatch(), { invalidate: true });
    state.detailCache.clear();
    state.fullAttCache.clear();
  }

  /** @param {boolean} asking */
  function setUpcomingPrompt(asking) {
    update("upcomingPrompt", Boolean(asking), "upcoming");
  }

  function beginLoadUpcoming() {
    commitPatch({ upcomingLoading: true, upcomingPrompt: false }, { slices: ["upcoming"] });
  }

  function failLoadUpcoming() {
    commitPatch({ upcomingLoading: false }, { slices: ["upcoming"] });
  }

  /**
   * Adds one loaded window `[fromTs, throughTs)` of the own future agenda.
   * `replace` starts over (used when the list is refreshed).
   * @param {unknown[]} rawAppointments
   * @param {{ fromTs: number, throughTs: number, replace?: boolean }} win
   * @returns {number} appointments added
   */
  function applyUpcomingAppointments(rawAppointments, { fromTs, throughTs, replace = false }) {
    const { nextUpcoming, addedCount } = buildMergedUpcomingList(
      state.upcomingAttentions,
      rawAppointments,
      { clinical, session: state.session, fromTs, throughTs, replace }
    );
    commitPatch(
      {
        upcomingAttentions: nextUpcoming,
        upcomingThroughTs: Math.max(replace ? 0 : state.upcomingThroughTs, throughTs),
        upcomingLoading: false,
        upcomingPrompt: false,
      },
      { invalidate: true, slices: ["header", "list", "upcoming"] }
    );
    return addedCount;
  }

  function clearUpcoming() {
    const { patch, slices } = computeClearUpcomingPlan(state);
    commitPatch(patch, { invalidate: true, slices });
  }

  /** @param {StoreAttention | null | undefined} updated */
  function replaceAttention(updated) {
    if (!updated) return;
    const { patch, changed } = computeReplaceAttentionPatch(state, updated);
    if (changed) commitPatch(patch, { invalidate: true });
  }

  // --- Explicit State Actions (zero external state.* writes) ---

  /**
   * @param {SanitizedSession | null | undefined} session
   * @param {ActivePatientOnScreen} [activePatient]
   */
  function setSession(session, activePatient = undefined) {
    state.session = session || null;
    if (activePatient !== undefined) {
      state.activePatientOnScreen = activePatient || null;
    }
    emit("header");
  }

  function resetForLoggedOut() {
    clearClinicalMemory();
    state.session = null;
    emit("header");
  }

  /** @param {ActivePatientOnScreen | undefined} nextAp */
  function setActivePatient(nextAp) {
    if (computeActivePatientKey(nextAp) === computeActivePatientKey(state.activePatientOnScreen)) {
      return false;
    }
    commitPatch(
      { activePatientOnScreen: nextAp || null, activePatientDismissed: false },
      { slices: ["header"] }
    );
    return true;
  }

  function dismissActivePatient() {
    commitPatch({ activePatientDismissed: true }, { slices: ["header"] });
  }

  function beginLoadMyAttentions() {
    commitPatch({ myLoading: true, myError: "" }, { slices: ["list"] });
  }

  /** @param {string} fromInput @param {string} toInput */
  function setCustomDateInputs(fromInput, toInput) {
    commitPatch({ customFrom: fromInput, customTo: toInput });
  }

  /** @param {MyAttentionsResultInput} res */
  function applyMyAttentionsResult(res) {
    commitPatch(
      computeApplyMyAttentionsPatch(res, clinical, queries.applyCachedDataToAttention),
      { invalidate: true, slices: ["header"] }
    );
  }

  /**
   * Paints a RAM-cached range immediately on panel reopen (< 50 ms) while
   * background incremental revalidation fetches recent changes.
   * @param {CachedMyAttentionsInput} res
   */
  function applyCachedMyAttentions(res) {
    commitPatch(
      computeApplyCachedMyAttentionsPatch(res, queries.applyCachedDataToAttention),
      { invalidate: true, slices: ["header", "list", "detail"] }
    );
  }

  /**
   * Reconciles a fresh recent-window fetch (e.g. last 7 days) into cached
   * myAttentions without discarding older historical records or hydrated docs.
   * @param {MergeRecentMyAttentionsInput} res
   */
  function mergeRecentMyAttentionsResult(res) {
    commitPatch(
      computeMergeRecentMyAttentionsPatch(state, res, clinical, queries.applyCachedDataToAttention),
      { invalidate: true, slices: ["header", "list", "detail"] }
    );
  }

  /**
   * Silently reconciles live DOM-read "Pacientes citados" rows into `myAttentions`
   * when their day falls within the currently displayed date range.
   * @param {unknown[]} rawAppointments
   * @param {{ rangeFromTs?: number, rangeToTs?: number }} [bounds]
   */
  function mergeLiveScheduledAppointments(
    rawAppointments,
    { rangeFromTs = 0, rangeToTs = Infinity } = {}
  ) {
    if (state.mode !== "mine" || state.myLoading) return false;
    const merged = buildLiveScheduledMerge(state.myAttentions, rawAppointments, {
      clinical,
      session: state.session,
      rangeFromTs,
      rangeToTs,
    });
    if (!merged) return false;

    commitPatch({ myAttentions: merged }, { invalidate: true, slices: ["header", "list", "detail"] });
    return true;
  }

  /**
   * Marks previously cached open encounters as needing re-hydration so their
   * current closed/open padlock and emitted docs stay clinically accurate.
   */
  function resetHydrationForOpenAttentions() {
    const { nextMine, openTargets, changed } = buildResetOpenHydrationList(
      state.myAttentions,
      clinical
    );
    commitPatch({ myAttentions: nextMine }, { invalidate: changed, slices: changed ? ["list"] : [] });
    return openTargets;
  }

  /** @param {string} errorMsg */
  function setMyError(errorMsg) {
    state.myError = errorMsg || "";
  }

  /** Marks the on-screen session cache as not revalidated (persistent list notice). @param {boolean} flag */
  function setMyStale(flag) {
    update("myStale", Boolean(flag), "list");
  }

  function finishLoadMyAttentions() {
    commitPatch(
      { myLoading: false },
      { slices: state.session?.loggedIn ? ["list", "detail"] : ["list"] }
    );
  }

  /** @param {StoreAttention | null | undefined} att */
  function enterPatientHistory(att) {
    if (!att) return;
    patientGate.invalidate();
    commitPatch(computeEnterPatientHistoryPatch(att), {
      invalidate: true,
      slices: ["header", "split"],
    });
  }

  function exitPatientHistory() {
    patientGate.invalidate();
    commitPatch(computeExitPatientHistoryPatch(), {
      invalidate: true,
      slices: ["header", "list", "detail", "split"],
    });
  }

  function beginLoadPatientHistory() {
    commitPatch({ patientLoading: true, patientError: "" }, { slices: ["list"] });
  }

  /**
   * @param {{ idUsuario?: number, rawAttentions: unknown[], hitCap?: boolean, partial?: boolean }} res
   */
  function applyPatientHistoryResult({ idUsuario, rawAttentions, hitCap, partial = false }) {
    if (idUsuario && state.patientContext) {
      state.patientContext = { ...state.patientContext, idUsuario };
    }
    const plan = buildPatientHistoryPlan({
      rawAttentions,
      idUsuario,
      sessionFnpId: state.session?.fnpId || 0,
      myAttentions: state.myAttentions,
      detailCache: state.detailCache,
      clinical,
    });
    commitPatch({
      patientRawCount: plan.rawCount,
      patientHitCap: Boolean(hitCap),
      patientPartial: Boolean(partial),
    });

    for (const entry of plan.fullCacheEntries) {
      state.fullAttCache.set(entry.id, {
        fullAttention: entry.fullAttention,
        idUsuario: entry.idUsuario,
      });
    }
    for (const upd of plan.mineUpdates) {
      if (upd.kind === "hydrate") attentionActions.applyFullAttention(upd.targetId, upd.raw, upd.uid);
      else attentionActions.promoteScheduledAttention(upd.targetId, upd.raw, upd.uid);
    }

    commitPatch(
      {
        patientAttentions: plan.normalized,
        pinnedId: resolveNextPinnedId(plan.normalized, state.pinnedId),
      },
      { invalidate: true }
    );
  }

  /** @param {string} errorMsg */
  function setPatientError(errorMsg) {
    state.patientError = errorMsg || "";
  }

  function finishLoadPatientHistory() {
    commitPatch({ patientLoading: false }, { slices: ["header", "list", "detail"] });
  }

  /** @param {unknown} query @param {{ silent?: boolean }} [opts] */
  function setSearchQuery(query, { silent = false } = {}) {
    state.searchQuery = String(query ?? "");
    if (!silent) emit("list", "detail");
  }

  /** @param {number | string} days */
  function setDatePreset(days) {
    commitPatch({ datePresetDays: Number(days) }, { slices: ["header", "prefs"] });
  }

  /** @param {string} fromVal @param {string} toVal */
  function setCustomDateRange(fromVal, toVal) {
    commitPatch(
      { datePresetDays: -1, customFrom: fromVal, customTo: toVal },
      { slices: ["header"] }
    );
  }

  /** @param {string} viewMode */
  function setViewMode(viewMode) {
    if (viewMode !== "chrono" && viewMode !== "patients") return;
    commitPatch({ viewMode }, { slices: ["header", "list", "prefs"] });
  }

  /** @param {string} value */
  const setStatusFilter = (value) => update("statusFilter", String(value || ""), "header", "list");
  /** @param {string} value */
  const setAttentionTypeFilter = (value) =>
    update("attentionTypeFilter", String(value || ""), "header", "list");
  /** @param {string} value */
  const setIcFilter = (value) => update("icFilter", String(value || ""), "header", "list");
  /** @param {boolean} enabled */
  const setOpenOnlyFilter = (enabled) => update("openOnlyFilter", Boolean(enabled), "header", "list");
  const toggleOpenOnlyFilter = () => setOpenOnlyFilter(!state.openOnlyFilter);
  /** @param {boolean} enabled */
  const setFollowActivePatient = (enabled) =>
    update("followActivePatient", Boolean(enabled), "header", "prefs");
  const toggleFollowActivePatient = () => setFollowActivePatient(!state.followActivePatient);
  /** @param {boolean} enabled */
  const setPrivacyMode = (enabled) => update("privacyMode", Boolean(enabled), "header");
  const togglePrivacyMode = () => setPrivacyMode(!state.privacyMode);

  function clearClinicalFilters() {
    if (!hasActiveClinicalFilters(state)) return;
    commitPatch(EMPTY_LIST_FILTERS_PATCH, { slices: ["header", "list"] });
  }

  /** @param {string} key */
  function togglePatientGroup(key) {
    if (state.expandedPatients.has(key)) state.expandedPatients.delete(key);
    else state.expandedPatients.add(key);
    emit("list");
  }

  /** @param {boolean} expanded */
  const setReaderExpanded = (expanded) =>
    update("readerExpanded", Boolean(expanded), "header", "detail");

  function toggleReaderExpanded() {
    commitPatch({ readerExpanded: !state.readerExpanded }, { slices: ["header", "detail"] });
  }

  function toggleTimelineOnlyMedical() {
    commitPatch({ timelineOnlyMedical: !state.timelineOnlyMedical }, { slices: ["detail"] });
  }

  /** @param {string} view */
  function setPatientHistoryView(view) {
    if (view !== "individual" && view !== "timeline") return;
    commitPatch({ patientHistoryView: view }, { slices: ["header", "detail"] });
  }

  const togglePatientHistoryView = () =>
    setPatientHistoryView(state.patientHistoryView === "timeline" ? "individual" : "timeline");

  function togglePatientHistoryOnlyMine() {
    commitPatch(
      { patientHistoryOnlyMine: !state.patientHistoryOnlyMine },
      {
        slices:
          state.patientHistoryView === "timeline"
            ? ["header", "list", "detail"]
            : ["header", "list"],
      }
    );
  }

  /** @param {number | string} days */
  function setPatientHistoryRange(days) {
    state.patientHistoryRangeDays = Number(days) || 365;
  }

  /** @param {number | string} ratio @param {{ persist?: boolean }} [opts] */
  function setSplitRatio(ratio, { persist = false } = {}) {
    const clamped = clampSplitRatio(ratio);
    commitPatch(
      state.mode === "patientHistory" ? { historySplitRatio: clamped } : { splitRatio: clamped },
      { slices: persist ? ["split", "prefs"] : ["split"] }
    );
  }

  const commitSplitRatio = () => emit("prefs");

  /** @param {number | null} attId */
  function pinAttention(attId) {
    if (state.pinnedId === attId) return;
    commitPatch({ pinnedId: attId }, { slices: ["selection", "detail"] });
  }

  /** @param {number | null} attId */
  function expandAttention(attId) {
    commitPatch(
      { pinnedId: attId, readerExpanded: true },
      { slices: ["header", "selection", "detail"] }
    );
  }

  /** @param {number | null} attId */
  function selectFromTimeline(attId) {
    commitPatch(
      { patientHistoryView: "individual", pinnedId: attId },
      { slices: ["header", "list", "detail"] }
    );
  }

  const attentionActions = createStoreAttentionActions({
    clinical,
    findAttentionById: queries.findAttentionById,
    findAttentionByIdOrCita: queries.findAttentionByIdOrCita,
    replaceAttention,
    cacheFullAttention: (attId, fullAttention, idUsuario) => {
      state.fullAttCache.set(attId, { fullAttention, idUsuario });
    },
    cacheDetail: (attId, detail, idUsuario) => {
      state.detailCache.set(attId, { detail, idUsuario });
    },
    commitPromotedAttention({ syntheticId, promoted, onDuplicateReal }) {
      const { duplicateReal, nextMine, nextUpcoming } = buildPromotedLists({
        myAttentions: state.myAttentions,
        upcomingAttentions: state.upcomingAttentions,
        syntheticId,
        promoted,
      });
      commitPatch({ myAttentions: nextMine, upcomingAttentions: nextUpcoming });
      const result = duplicateReal ? onDuplicateReal() || promoted : promoted;
      if (state.pinnedId === syntheticId) state.pinnedId = result.id;
      derived.invalidate();
      emit("header", "list", ...(state.pinnedId === result.id ? ["detail"] : []));
      return result;
    },
    commitSavedAnamnesis(payload) {
      const { patch, cacheKeysToDelete } = computeSavedAnamnesisPatch(state, payload);
      commitPatch(patch, { invalidate: true });
      for (const key of cacheKeysToDelete) {
        state.detailCache.delete(key);
        state.fullAttCache.delete(key);
      }
      emit("list", "detail");
    },
  });

  /** @param {unknown} prefs */
  function applyPreferences(prefs) {
    Object.assign(state, sanitizePreferences(prefs));
  }

  /** @param {string} theme */
  function setTheme(theme) {
    if (THEMES.some((t) => t === theme)) {
      update("theme", /** @type {typeof state.theme} */ (theme), "header", "prefs");
    }
  }

  function cycleTheme() {
    state.theme = nextTheme(state.theme);
    emit("header", "prefs");
    return state.theme;
  }

  /** @param {string} density */
  function setDensity(density) {
    if (DENSITIES.some((d) => d === density)) {
      update("density", /** @type {typeof state.density} */ (density), "header", "prefs");
    }
  }

  function toggleDensity() {
    state.density = state.density === "comfortable" ? "compact" : "comfortable";
    emit("header", "prefs");
    return state.density;
  }

  return {
    // Core state, gates & subscriptions
    state, myGate, patientGate, subscribe, clearClinicalMemory,
    computeDateRange: queries.computeDateRange,
    // Selectors & record lookup
    getActiveSourceList: queries.getActiveSourceList,
    canShowUpcoming: queries.canShowUpcoming,
    getVisibleAttentions: queries.getVisibleAttentions,
    getFilterFacets: queries.getFilterFacets,
    getDisplayedAttentionId: queries.getDisplayedAttentionId,
    findAttentionById: queries.findAttentionById,
    replaceAttention,
    applyCachedDataToAttention: queries.applyCachedDataToAttention,
    getActiveSplitRatio: queries.getActiveSplitRatio,
    // Upcoming future agenda
    setUpcomingPrompt, beginLoadUpcoming, failLoadUpcoming, applyUpcomingAppointments, clearUpcoming,
    // Session & active patient
    setSession, resetForLoggedOut, setActivePatient, dismissActivePatient,
    // My attentions lifecycle
    beginLoadMyAttentions, setCustomDateInputs, applyMyAttentionsResult, applyCachedMyAttentions,
    mergeRecentMyAttentionsResult, mergeLiveScheduledAppointments, resetHydrationForOpenAttentions,
    setMyError, setMyStale, finishLoadMyAttentions,
    // Patient full history lifecycle
    enterPatientHistory, exitPatientHistory, beginLoadPatientHistory, applyPatientHistoryResult,
    setPatientError, finishLoadPatientHistory, setPatientHistoryView, togglePatientHistoryView,
    togglePatientHistoryOnlyMine, setPatientHistoryRange, toggleTimelineOnlyMedical,
    // Filters, view mode & selection
    setSearchQuery, setDatePreset, setCustomDateRange, setViewMode,
    setStatusFilter, setAttentionTypeFilter, setIcFilter, setOpenOnlyFilter, toggleOpenOnlyFilter,
    clearClinicalFilters, togglePatientGroup, pinAttention, expandAttention, selectFromTimeline,
    setReaderExpanded, toggleReaderExpanded, setSplitRatio, commitSplitRatio,
    // Preferences & theme
    setFollowActivePatient, toggleFollowActivePatient, setPrivacyMode, togglePrivacyMode,
    setTheme, cycleTheme, setDensity, toggleDensity, applyPreferences,
    serializePreferences: queries.serializePreferences,
    // Single-encounter hydration, promotion, detail & saved anamnesis
    ...attentionActions,
  };
}
