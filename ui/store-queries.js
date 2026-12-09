/**
 * Pure read-only store selectors, filter/facet queries, preference serialization,
 * and immutable state-patch builders extracted from `ui/store.js`.
 *
 * Strictly zero mutations on the reactive store state (all `state.*` writes stay
 * inside `ui/store.js`). Zero DOM/browser dependencies, zero explicit `any`.
 */

import { serializePreferences as pickPreferences } from "./preferences.js";
import {
  applyCachedAttentionData,
  buildReconciledRecentList,
  buildPatientContextFromAttention,
  computeStoreDateRange,
  patchAttentionInList,
  findAttentionInLists,
  buildNormalizedMyAttentions,
  buildHydratedCachedAttentions,
} from "./store-reconcilers.js";

/**
 * @import { SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   StoreAttention,
 *   ActivePatientOnScreen,
 *   ClinicalDomainApi,
 * } from "./store-reconcilers.js"
 * @typedef {ReturnType<typeof import("./store-reconcilers.js").createInitialStoreState>} StoreState
 * @typedef {ReturnType<typeof import("./store-reconcilers.js").createStoreDerivedCaches>} StoreDerivedCaches
 * @typedef {{
 *   session: SanitizedSession | null,
 *   activePatient?: ActivePatientOnScreen,
 *   rawAttentions: unknown[],
 *   rawAppointments?: unknown[],
 *   hitCap?: boolean,
 *   partial?: boolean,
 * }} MyAttentionsResultInput
 * @typedef {{
 *   session?: SanitizedSession | null,
 *   activePatient?: ActivePatientOnScreen,
 *   cachedAttentions: unknown[],
 *   rawCount?: number,
 *   hitCap?: boolean,
 * }} CachedMyAttentionsInput
 * @typedef {{
 *   session?: SanitizedSession | null,
 *   activePatient?: ActivePatientOnScreen,
 *   rawAttentions: unknown[],
 *   rawAppointments?: unknown[],
 *   hitCap?: boolean,
 *   partial?: boolean,
 *   windowFromTs: number,
 * }} MergeRecentMyAttentionsInput
 */

/** @type {Readonly<Pick<StoreState, "statusFilter" | "attentionTypeFilter" | "icFilter" | "openOnlyFilter">>} */
export const EMPTY_LIST_FILTERS_PATCH = Object.freeze({
  statusFilter: "",
  attentionTypeFilter: "",
  icFilter: "",
  openOnlyFilter: false,
});

/** @returns {Pick<StoreState, "patientAttentions" | "patientRawCount" | "patientHitCap" | "patientPartial">} */
export function buildEmptyPatientHistoryPatch() {
  return {
    patientAttentions: [],
    patientRawCount: 0,
    patientHitCap: false,
    patientPartial: false,
  };
}

/** @returns {Pick<StoreState, "upcomingAttentions" | "upcomingThroughTs" | "upcomingLoading" | "upcomingPrompt">} */
export function buildEmptyUpcomingPatch() {
  return {
    upcomingAttentions: [],
    upcomingThroughTs: 0,
    upcomingLoading: false,
    upcomingPrompt: false,
  };
}

/**
 * Builds the reset patch applied when clearing clinical memory (logout / clinician switch).
 * @returns {Partial<StoreState>}
 */
export function buildClearClinicalMemoryPatch() {
  return {
    ...buildEmptyUpcomingPatch(),
    myAttentions: [],
    myRawCount: 0,
    myHitCap: false,
    myPartial: false,
    myStale: false,
    ...buildEmptyPatientHistoryPatch(),
    patientContext: null,
    mode: "mine",
    patientHistoryView: "individual",
    ...EMPTY_LIST_FILTERS_PATCH,
    pinnedId: null,
    activePatientOnScreen: null,
  };
}

/**
 * Computes the read-only patch and dirty slices for clearing the future agenda.
 * @param {StoreState} s
 * @returns {{ patch: Partial<StoreState>, slices: string[] }}
 */
export function computeClearUpcomingPlan(s) {
  const had = s.upcomingAttentions.length > 0;
  const pinnedUpcoming = s.upcomingAttentions.some((att) => att.id === s.pinnedId);
  /** @type {Partial<StoreState>} */
  const patch = { ...buildEmptyUpcomingPatch() };
  if (pinnedUpcoming) patch.pinnedId = null;
  return {
    patch,
    slices: had ? ["header", "list", "detail", "upcoming"] : ["upcoming"],
  };
}

/**
 * Computes the immutable patch replacing one attention across active store lists.
 * @param {StoreState} s
 * @param {StoreAttention} updated
 * @returns {{ patch: Partial<StoreState>, changed: boolean }}
 */
export function computeReplaceAttentionPatch(s, updated) {
  /** @param {StoreAttention} a */
  const match = (a) => a.id === updated.id;
  const pMine = patchAttentionInList(s.myAttentions, match, updated);
  const pPat = patchAttentionInList(s.patientAttentions, match, updated);
  const pUpc = patchAttentionInList(s.upcomingAttentions, match, updated);
  /** @type {Partial<StoreState>} */
  const patch = {};
  if (pMine.changed) patch.myAttentions = pMine.list;
  if (pPat.changed) patch.patientAttentions = pPat.list;
  if (pUpc.changed) patch.upcomingAttentions = pUpc.list;
  return { patch, changed: pMine.changed || pPat.changed || pUpc.changed };
}

/**
 * Computes the patch for a full "Mis atenciones" load result.
 * @param {MyAttentionsResultInput} res
 * @param {ClinicalDomainApi} clinical
 * @param {(att: StoreAttention | null | undefined) => StoreAttention | null} hydrate
 * @returns {Partial<StoreState>}
 */
export function computeApplyMyAttentionsPatch(
  { session, activePatient, rawAttentions, rawAppointments = [], hitCap, partial = false },
  clinical,
  hydrate
) {
  const { rawCount, list } = buildNormalizedMyAttentions({
    rawAttentions,
    rawAppointments,
    session,
    clinical,
    hydrate,
  });
  return {
    session,
    activePatientOnScreen: activePatient || null,
    myRawCount: rawCount,
    myHitCap: Boolean(hitCap),
    myPartial: Boolean(partial),
    myStale: false,
    myAttentions: list,
  };
}

/**
 * Computes the patch for hydrating RAM-cached attentions immediately on reopen.
 * @param {CachedMyAttentionsInput} res
 * @param {(att: StoreAttention | null | undefined) => StoreAttention | null} hydrate
 * @returns {Partial<StoreState>}
 */
export function computeApplyCachedMyAttentionsPatch(
  { session, activePatient, cachedAttentions, rawCount, hitCap },
  hydrate
) {
  const list = buildHydratedCachedAttentions(cachedAttentions, hydrate);
  /** @type {Partial<StoreState>} */
  const patch = {
    myLoading: false,
    myError: "",
    myAttentions: list,
    myRawCount: Number(rawCount || list.length),
    myHitCap: Boolean(hitCap),
    myPartial: false,
    myStale: false,
  };
  if (session) patch.session = session;
  if (activePatient !== undefined) patch.activePatientOnScreen = activePatient || null;
  return patch;
}

/**
 * Computes the patch reconciling a fresh recent-window fetch into cached `myAttentions`.
 * @param {StoreState} s
 * @param {MergeRecentMyAttentionsInput} res
 * @param {ClinicalDomainApi} clinical
 * @param {(att: StoreAttention | null | undefined) => StoreAttention | null} hydrate
 * @returns {Partial<StoreState>}
 */
export function computeMergeRecentMyAttentionsPatch(
  s,
  {
    session,
    activePatient,
    rawAttentions,
    rawAppointments = [],
    hitCap,
    partial = false,
    windowFromTs,
  },
  clinical,
  hydrate
) {
  const combined = buildReconciledRecentList(s.myAttentions, {
    clinical,
    session: session || s.session,
    rawAttentions,
    rawAppointments,
    windowFromTs,
    hydrate,
  });
  /** @type {Partial<StoreState>} */
  const patch = {
    myAttentions: combined,
    myRawCount: Math.max(combined.length, s.myRawCount),
    myHitCap: Boolean(s.myHitCap || hitCap),
    myPartial: Boolean(s.myPartial || partial),
    myStale: false,
  };
  if (session) patch.session = session;
  if (activePatient !== undefined) patch.activePatientOnScreen = activePatient || null;
  return patch;
}

/**
 * Builds the state patch for entering patient full-history drill-down mode.
 * @param {StoreAttention} att
 * @returns {Partial<StoreState>}
 */
export function computeEnterPatientHistoryPatch(att) {
  return {
    mode: "patientHistory",
    patientContext: buildPatientContextFromAttention(att),
    patientHistoryOnlyMine: false,
    patientHistoryView: "individual",
    ...buildEmptyPatientHistoryPatch(),
    searchQuery: "",
    ...EMPTY_LIST_FILTERS_PATCH,
    pinnedId: att.id > 0 ? att.id : null,
  };
}

/**
 * Builds the state patch for exiting patient full-history mode back to own list.
 * @returns {Partial<StoreState>}
 */
export function computeExitPatientHistoryPatch() {
  return {
    mode: "mine",
    patientHistoryView: "individual",
    patientContext: null,
    ...buildEmptyPatientHistoryPatch(),
    searchQuery: "",
    ...EMPTY_LIST_FILTERS_PATCH,
    readerExpanded: false,
  };
}

/**
 * Resolves the next pinned encounter ID after patient history results arrive.
 * @param {StoreAttention[]} normalized
 * @param {number | null} currentPinnedId
 * @returns {number | null}
 */
export function resolveNextPinnedId(normalized, currentPinnedId) {
  if (!normalized.length) return null;
  if (normalized.some((a) => a.id === currentPinnedId)) return currentPinnedId;
  return normalized[0].id;
}

/**
 * Computes the list patch and cache keys to invalidate after saving Anamnesis.
 * @param {StoreState} s
 * @param {{ oldId: number, idCita: number, updated: StoreAttention }} opts
 * @returns {{ patch: Partial<StoreState>, cacheKeysToDelete: number[] }}
 */
export function computeSavedAnamnesisPatch(s, { oldId, idCita, updated }) {
  /** @param {StoreAttention} a */
  const match = (a) => a.id === oldId || (idCita > 0 && Number(a.idCita) === Number(idCita));
  const pMine = patchAttentionInList(s.myAttentions, match, updated);
  const pPat = patchAttentionInList(s.patientAttentions, match, updated);
  /** @type {Partial<StoreState>} */
  const patch = {};
  if (pMine.changed) patch.myAttentions = pMine.list;
  if (pPat.changed) patch.patientAttentions = pPat.list;
  if (s.pinnedId === oldId && updated.id !== oldId) patch.pinnedId = updated.id;
  const cacheKeysToDelete = updated.id !== oldId ? [oldId, updated.id] : [oldId];
  return { patch, cacheKeysToDelete };
}

/**
 * Clamps a split-pane ratio into the ergonomic visible range.
 * @param {number | string} ratio
 * @returns {number}
 */
export function clampSplitRatio(ratio) {
  return Math.max(0.22, Math.min(0.68, Number(ratio) || 0.36));
}

/**
 * Checks whether any clinical list filter is currently active.
 * @param {StoreState} s
 * @returns {boolean}
 */
export function hasActiveClinicalFilters(s) {
  return Boolean(s.statusFilter || s.attentionTypeFilter || s.icFilter || s.openOnlyFilter);
}

/**
 * Creates the pure read-only selector, facet, lookup, date-range, and preference
 * serialization helpers bound to a read-only state accessor.
 * @param {{
 *   getState: () => StoreState,
 *   derived: StoreDerivedCaches,
 *   clinical: ClinicalDomainApi,
 * }} deps
 */
export function createStoreQueries({ getState, derived, clinical }) {
  /** The future agenda belongs above ranges that end today, never above a custom range. */
  function canShowUpcoming() {
    const s = getState();
    return s.mode === "mine" && s.datePresetDays !== -1;
  }

  function getActiveSourceList() {
    const s = getState();
    if (s.mode === "patientHistory") return s.patientAttentions;
    const mine = s.myAttentions;
    const upcoming = s.upcomingAttentions;
    if (!upcoming.length || !canShowUpcoming()) return mine;
    return derived.mergeUpcoming(mine, upcoming);
  }

  function getVisibleAttentions() {
    const s = getState();
    const src = getActiveSourceList();
    const openOnly = s.mode === "mine" && s.openOnlyFilter;
    const onlyMineFnpId =
      s.mode === "patientHistory" && s.patientHistoryOnlyMine ? s.session?.fnpId || 0 : 0;
    return derived.filterVisible(
      src,
      src.length,
      s.searchQuery,
      openOnly,
      s.statusFilter,
      s.attentionTypeFilter,
      s.icFilter,
      onlyMineFnpId
    );
  }

  function getFilterFacets() {
    const src = getActiveSourceList();
    return derived.facetsOf(src, src.length);
  }

  function getDisplayedAttentionId() {
    return getState().pinnedId;
  }

  /** @param {number | null | undefined} id */
  function findAttentionById(id) {
    if (id == null) return null;
    const s = getState();
    return findAttentionInLists(
      [getActiveSourceList(), s.myAttentions, s.patientAttentions],
      id
    );
  }

  /** @param {number | null} attId @param {number} idCita */
  function findAttentionByIdOrCita(attId, idCita) {
    const s = getState();
    return findAttentionInLists(
      [getActiveSourceList(), s.myAttentions, s.patientAttentions],
      attId,
      idCita
    );
  }

  function getActiveSplitRatio() {
    const s = getState();
    return s.mode === "patientHistory" ? s.historySplitRatio : s.splitRatio;
  }

  /** @param {StoreAttention | null | undefined} att */
  function applyCachedDataToAttention(att) {
    const s = getState();
    return applyCachedAttentionData(att, {
      clinical,
      fullAttCache: s.fullAttCache,
      detailCache: s.detailCache,
    });
  }

  /** @param {number} days @param {Date} [now] */
  function computeDateRange(days, now = new Date()) {
    return computeStoreDateRange(days, clinical, now);
  }

  function serializePreferences() {
    return pickPreferences(getState());
  }

  return {
    canShowUpcoming,
    getActiveSourceList,
    getVisibleAttentions,
    getFilterFacets,
    getDisplayedAttentionId,
    findAttentionById,
    findAttentionByIdOrCita,
    getActiveSplitRatio,
    applyCachedDataToAttention,
    computeDateRange,
    serializePreferences,
  };
}
