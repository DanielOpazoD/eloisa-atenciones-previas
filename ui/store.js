/**
 * Pure reactive side-panel state store (testable in Node without Chrome/DOM APIs).
 * All state mutations flow through explicit store actions that emit dirty UI slices:
 * "header" | "list" | "detail" | "selection" | "split" | "prefs" | "upcoming".
 * Zero explicit `any`.
 */

import {
  sanitizePreferences,
  serializePreferences as pickPreferences,
  THEMES,
  DENSITIES,
  nextTheme,
} from "./preferences.js";
import {
  createInitialStoreState,
  createStoreDerivedCaches,
  applyCachedAttentionData,
  buildMergedUpcomingList,
  buildReconciledRecentList,
  buildLiveScheduledMerge,
  buildResetOpenHydrationList,
  buildPatientContextFromAttention,
  computeStoreDateRange,
  patchAttentionInList,
  findAttentionInLists,
  computeActivePatientKey,
  buildNormalizedMyAttentions,
  buildHydratedCachedAttentions,
  buildPatientHistoryPlan,
  buildPromotedLists,
} from "./store-reconcilers.js";
import { createStoreAttentionActions } from "./store-attention-actions.js";

/**
 * @import { SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   StoreAttention,
 *   ActivePatientOnScreen,
 *   LruCacheCtor,
 *   RequestGateCtor,
 *   ClinicalDomainApi,
 * } from "./store-reconcilers.js"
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

  /** Back to the unfiltered list (the search box is left to the caller). */
  function resetListFilters() {
    state.statusFilter = "";
    state.attentionTypeFilter = "";
    state.icFilter = "";
    state.openOnlyFilter = false;
  }

  function resetPatientHistoryData() {
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientHitCap = false;
    state.patientPartial = false;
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

  function resetUpcomingState() {
    state.upcomingAttentions = [];
    state.upcomingThroughTs = 0;
    state.upcomingLoading = false;
    state.upcomingPrompt = false;
  }

  function clearClinicalMemory() {
    myGate.invalidate();
    patientGate.invalidate();
    resetUpcomingState();
    state.myAttentions = [];
    state.myRawCount = 0;
    state.myHitCap = false;
    state.myPartial = false;
    state.myStale = false;
    resetPatientHistoryData();
    state.patientContext = null;
    state.mode = "mine";
    state.patientHistoryView = "individual";
    resetListFilters();
    state.pinnedId = null;
    state.detailCache.clear();
    state.fullAttCache.clear();
    state.activePatientOnScreen = null;
    derived.invalidate();
  }

  /** The future agenda belongs above ranges that end today, never above a custom range. */
  function canShowUpcoming() {
    return state.mode === "mine" && state.datePresetDays !== -1;
  }

  function getActiveSourceList() {
    if (state.mode === "patientHistory") return state.patientAttentions;
    const mine = state.myAttentions;
    const upcoming = state.upcomingAttentions;
    if (!upcoming.length || !canShowUpcoming()) return mine;
    return derived.mergeUpcoming(mine, upcoming);
  }

  /** @param {boolean} asking */
  function setUpcomingPrompt(asking) {
    update("upcomingPrompt", Boolean(asking), "upcoming");
  }

  function beginLoadUpcoming() {
    state.upcomingLoading = true;
    state.upcomingPrompt = false;
    emit("upcoming");
  }

  function failLoadUpcoming() {
    state.upcomingLoading = false;
    emit("upcoming");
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
    state.upcomingAttentions = nextUpcoming;
    state.upcomingThroughTs = Math.max(replace ? 0 : state.upcomingThroughTs, throughTs);
    state.upcomingLoading = false;
    state.upcomingPrompt = false;
    derived.invalidate();
    emit("header", "list", "upcoming");
    return addedCount;
  }

  function clearUpcoming() {
    const had = state.upcomingAttentions.length > 0;
    const pinnedUpcoming = state.upcomingAttentions.some((att) => att.id === state.pinnedId);
    resetUpcomingState();
    if (pinnedUpcoming) state.pinnedId = null;
    derived.invalidate();
    if (had) emit("header", "list", "detail", "upcoming");
    else emit("upcoming");
  }

  function getVisibleAttentions() {
    const src = getActiveSourceList();
    const openOnly = state.mode === "mine" && state.openOnlyFilter;
    const onlyMineFnpId =
      state.mode === "patientHistory" && state.patientHistoryOnlyMine
        ? state.session?.fnpId || 0
        : 0;
    return derived.filterVisible(
      src,
      src.length,
      state.searchQuery,
      openOnly,
      state.statusFilter,
      state.attentionTypeFilter,
      state.icFilter,
      onlyMineFnpId
    );
  }

  function getFilterFacets() {
    const src = getActiveSourceList();
    return derived.facetsOf(src, src.length);
  }

  function getDisplayedAttentionId() {
    return state.pinnedId;
  }

  /** @param {number | null | undefined} id */
  function findAttentionById(id) {
    if (id == null) return null;
    return findAttentionInLists(
      [getActiveSourceList(), state.myAttentions, state.patientAttentions],
      id
    );
  }

  /** @param {StoreAttention | null | undefined} updated */
  function replaceAttention(updated) {
    if (!updated) return;
    /** @param {StoreAttention} a */
    const match = (a) => a.id === updated.id;
    const pMine = patchAttentionInList(state.myAttentions, match, updated);
    const pPat = patchAttentionInList(state.patientAttentions, match, updated);
    const pUpc = patchAttentionInList(state.upcomingAttentions, match, updated);
    if (pMine.changed) state.myAttentions = pMine.list;
    if (pPat.changed) state.patientAttentions = pPat.list;
    if (pUpc.changed) state.upcomingAttentions = pUpc.list;
    if (pMine.changed || pPat.changed || pUpc.changed) derived.invalidate();
  }

  /** @param {StoreAttention | null | undefined} att */
  function applyCachedDataToAttention(att) {
    return applyCachedAttentionData(att, {
      clinical,
      fullAttCache: state.fullAttCache,
      detailCache: state.detailCache,
    });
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
    state.activePatientOnScreen = nextAp || null;
    state.activePatientDismissed = false;
    emit("header");
    return true;
  }

  function dismissActivePatient() {
    state.activePatientDismissed = true;
    emit("header");
  }

  function beginLoadMyAttentions() {
    state.myLoading = true;
    state.myError = "";
    emit("list");
  }

  /** @param {string} fromInput @param {string} toInput */
  function setCustomDateInputs(fromInput, toInput) {
    state.customFrom = fromInput;
    state.customTo = toInput;
  }

  /**
   * @param {{
   *   session: SanitizedSession | null,
   *   activePatient?: ActivePatientOnScreen,
   *   rawAttentions: unknown[],
   *   rawAppointments?: unknown[],
   *   hitCap?: boolean,
   *   partial?: boolean,
   * }} res
   */
  function applyMyAttentionsResult({
    session,
    activePatient,
    rawAttentions,
    rawAppointments = [],
    hitCap,
    partial = false,
  }) {
    state.session = session;
    state.activePatientOnScreen = activePatient || null;
    const { rawCount, list } = buildNormalizedMyAttentions({
      rawAttentions,
      rawAppointments,
      session,
      clinical,
      hydrate: applyCachedDataToAttention,
    });
    state.myRawCount = rawCount;
    state.myHitCap = Boolean(hitCap);
    state.myPartial = Boolean(partial);
    state.myStale = false;
    state.myAttentions = list;
    derived.invalidate();
    emit("header");
  }

  /**
   * Paints a RAM-cached range immediately on panel reopen (< 50 ms) while
   * background incremental revalidation fetches recent changes.
   * @param {{
   *   session?: SanitizedSession | null,
   *   activePatient?: ActivePatientOnScreen,
   *   cachedAttentions: unknown[],
   *   rawCount?: number,
   *   hitCap?: boolean,
   * }} res
   */
  function applyCachedMyAttentions({
    session,
    activePatient,
    cachedAttentions,
    rawCount,
    hitCap,
  }) {
    if (session) state.session = session;
    if (activePatient !== undefined) {
      state.activePatientOnScreen = activePatient || null;
    }
    state.myLoading = false;
    state.myError = "";
    const list = buildHydratedCachedAttentions(cachedAttentions, applyCachedDataToAttention);
    state.myAttentions = list;
    state.myRawCount = Number(rawCount || list.length);
    state.myHitCap = Boolean(hitCap);
    state.myPartial = false;
    state.myStale = false;
    derived.invalidate();
    emit("header", "list", "detail");
  }

  /**
   * Reconciles a fresh recent-window fetch (e.g. last 7 days) into cached
   * myAttentions without discarding older historical records or hydrated docs.
   * @param {{
   *   session?: SanitizedSession | null,
   *   activePatient?: ActivePatientOnScreen,
   *   rawAttentions: unknown[],
   *   rawAppointments?: unknown[],
   *   hitCap?: boolean,
   *   partial?: boolean,
   *   windowFromTs: number,
   * }} res
   */
  function mergeRecentMyAttentionsResult({
    session,
    activePatient,
    rawAttentions,
    rawAppointments = [],
    hitCap,
    partial = false,
    windowFromTs,
  }) {
    if (session) state.session = session;
    if (activePatient !== undefined) {
      state.activePatientOnScreen = activePatient || null;
    }
    const combined = buildReconciledRecentList(state.myAttentions, {
      clinical,
      session: session || state.session,
      rawAttentions,
      rawAppointments,
      windowFromTs,
      hydrate: applyCachedDataToAttention,
    });
    state.myAttentions = combined;
    state.myRawCount = Math.max(combined.length, state.myRawCount);
    state.myHitCap = Boolean(state.myHitCap || hitCap);
    state.myPartial = Boolean(state.myPartial || partial);
    state.myStale = false;
    derived.invalidate();
    emit("header", "list", "detail");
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

    state.myAttentions = merged;
    derived.invalidate();
    emit("header", "list", "detail");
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
    state.myAttentions = nextMine;
    if (changed) {
      derived.invalidate();
      emit("list");
    }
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
    state.myLoading = false;
    emit(...(state.session?.loggedIn ? ["list", "detail"] : ["list"]));
  }

  /** @param {StoreAttention | null | undefined} att */
  function enterPatientHistory(att) {
    if (!att) return;
    patientGate.invalidate();
    state.mode = "patientHistory";
    state.patientContext = buildPatientContextFromAttention(att);
    state.patientHistoryOnlyMine = false;
    state.patientHistoryView = "individual";
    resetPatientHistoryData();
    state.searchQuery = "";
    resetListFilters();
    state.pinnedId = att.id > 0 ? att.id : null;
    derived.invalidate();
    emit("header", "split");
  }

  function exitPatientHistory() {
    patientGate.invalidate();
    state.mode = "mine";
    state.patientHistoryView = "individual";
    state.patientContext = null;
    resetPatientHistoryData();
    state.searchQuery = "";
    resetListFilters();
    state.readerExpanded = false;
    derived.invalidate();
    emit("header", "list", "detail", "split");
  }

  function beginLoadPatientHistory() {
    state.patientLoading = true;
    state.patientError = "";
    emit("list");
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
    state.patientRawCount = plan.rawCount;
    state.patientHitCap = Boolean(hitCap);
    state.patientPartial = Boolean(partial);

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

    state.patientAttentions = plan.normalized;
    derived.invalidate();
    if (plan.normalized.length && !plan.normalized.some((a) => a.id === state.pinnedId)) {
      state.pinnedId = plan.normalized[0].id;
    } else if (!plan.normalized.length) {
      state.pinnedId = null;
    }
  }

  /** @param {string} errorMsg */
  function setPatientError(errorMsg) {
    state.patientError = errorMsg || "";
  }

  function finishLoadPatientHistory() {
    state.patientLoading = false;
    emit("header", "list", "detail");
  }

  /** @param {unknown} query @param {{ silent?: boolean }} [opts] */
  function setSearchQuery(query, { silent = false } = {}) {
    state.searchQuery = String(query ?? "");
    if (!silent) emit("list", "detail");
  }

  /** @param {number | string} days */
  function setDatePreset(days) {
    state.datePresetDays = Number(days);
    emit("header", "prefs");
  }

  /** @param {string} fromVal @param {string} toVal */
  function setCustomDateRange(fromVal, toVal) {
    state.datePresetDays = -1;
    state.customFrom = fromVal;
    state.customTo = toVal;
    emit("header");
  }

  /** @param {string} viewMode */
  function setViewMode(viewMode) {
    if (viewMode !== "chrono" && viewMode !== "patients") return;
    state.viewMode = viewMode;
    emit("header", "list", "prefs");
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
    if (
      !state.statusFilter &&
      !state.attentionTypeFilter &&
      !state.icFilter &&
      !state.openOnlyFilter
    ) {
      return;
    }
    resetListFilters();
    emit("header", "list");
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
    state.readerExpanded = !state.readerExpanded;
    emit("header", "detail");
  }

  function toggleTimelineOnlyMedical() {
    state.timelineOnlyMedical = !state.timelineOnlyMedical;
    emit("detail");
  }

  function getActiveSplitRatio() {
    return state.mode === "patientHistory" ? state.historySplitRatio : state.splitRatio;
  }

  /** @param {string} view */
  function setPatientHistoryView(view) {
    if (view !== "individual" && view !== "timeline") return;
    state.patientHistoryView = view;
    emit("header", "detail");
  }

  const togglePatientHistoryView = () =>
    setPatientHistoryView(state.patientHistoryView === "timeline" ? "individual" : "timeline");

  function togglePatientHistoryOnlyMine() {
    state.patientHistoryOnlyMine = !state.patientHistoryOnlyMine;
    emit(...(state.patientHistoryView === "timeline" ? ["header", "list", "detail"] : ["header", "list"]));
  }

  /** @param {number | string} days */
  function setPatientHistoryRange(days) {
    state.patientHistoryRangeDays = Number(days) || 365;
  }

  /** @param {number | string} ratio @param {{ persist?: boolean }} [opts] */
  function setSplitRatio(ratio, { persist = false } = {}) {
    const clamped = Math.max(0.22, Math.min(0.68, Number(ratio) || 0.36));
    if (state.mode === "patientHistory") state.historySplitRatio = clamped;
    else state.splitRatio = clamped;
    emit(...(persist ? ["split", "prefs"] : ["split"]));
  }

  const commitSplitRatio = () => emit("prefs");

  /** @param {number | null} attId */
  function pinAttention(attId) {
    if (state.pinnedId === attId) return;
    state.pinnedId = attId;
    emit("selection", "detail");
  }

  /** @param {number | null} attId */
  function expandAttention(attId) {
    state.pinnedId = attId;
    state.readerExpanded = true;
    emit("header", "selection", "detail");
  }

  /** @param {number | null} attId */
  function selectFromTimeline(attId) {
    state.patientHistoryView = "individual";
    state.pinnedId = attId;
    emit("header", "list", "detail");
  }

  const attentionActions = createStoreAttentionActions({
    clinical,
    findAttentionById,
    findAttentionByIdOrCita: (attId, idCita) =>
      findAttentionInLists(
        [getActiveSourceList(), state.myAttentions, state.patientAttentions],
        attId,
        idCita
      ),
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
      state.myAttentions = nextMine;
      state.upcomingAttentions = nextUpcoming;
      const result = duplicateReal ? onDuplicateReal() || promoted : promoted;
      if (state.pinnedId === syntheticId) state.pinnedId = result.id;
      derived.invalidate();
      emit("header", "list", ...(state.pinnedId === result.id ? ["detail"] : []));
      return result;
    },
    commitSavedAnamnesis({ oldId, idCita, updated }) {
      /** @param {StoreAttention} a */
      const match = (a) => a.id === oldId || (idCita > 0 && Number(a.idCita) === Number(idCita));
      const pMine = patchAttentionInList(state.myAttentions, match, updated);
      const pPat = patchAttentionInList(state.patientAttentions, match, updated);
      if (pMine.changed) state.myAttentions = pMine.list;
      if (pPat.changed) state.patientAttentions = pPat.list;
      derived.invalidate();
      if (state.pinnedId === oldId && updated.id !== oldId) state.pinnedId = updated.id;
      state.detailCache.delete(oldId);
      state.fullAttCache.delete(oldId);
      if (updated.id !== oldId) {
        state.detailCache.delete(updated.id);
        state.fullAttCache.delete(updated.id);
      }
      emit("list", "detail");
    },
  });

  /** @param {number} days @param {Date} [now] */
  const computeDateRange = (days, now = new Date()) => computeStoreDateRange(days, clinical, now);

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

  const serializePreferences = () => pickPreferences(state);

  return {
    // Core state, gates & subscriptions
    state, myGate, patientGate, subscribe, clearClinicalMemory, computeDateRange,
    // Selectors & record lookup
    getActiveSourceList, canShowUpcoming, getVisibleAttentions, getFilterFacets,
    getDisplayedAttentionId, findAttentionById, replaceAttention, applyCachedDataToAttention,
    getActiveSplitRatio,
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
    setTheme, cycleTheme, setDensity, toggleDensity, applyPreferences, serializePreferences,
    // Single-encounter hydration, promotion, detail & saved anamnesis
    ...attentionActions,
  };
}
