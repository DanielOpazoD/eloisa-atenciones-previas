/**
 * Pure reactive side-panel state store (testable in Node without Chrome/DOM APIs).
 * All state mutations flow through explicit store actions that emit dirty UI slices:
 * "header" | "list" | "detail" | "selection" | "split" | "prefs" | "upcoming".
 */

import {
  sanitizePreferences,
  serializePreferences as pickPreferences,
  THEMES,
  DENSITIES,
  nextTheme,
} from "./preferences.js";

export const ELOISA_SERVER_CAP = 600;

/**
 * Remembers the last result and recomputes only when an input changed (compared with ===).
 * `clear()` forgets it, so derived lists never keep clinical data alive after the source goes.
 * @template T
 * @param {(...inputs: any[]) => T} compute
 */
function memoizeLast(compute) {
  /** @type {any[] | null} */
  let last = null;
  /** @type {T | undefined} */
  let value;
  /** @param {...any} inputs @returns {T} */
  const memo = (...inputs) => {
    const prev = last;
    if (!prev || prev.length !== inputs.length || inputs.some((v, i) => v !== prev[i])) {
      value = compute(...inputs);
      last = inputs;
    }
    return /** @type {T} */ (value);
  };
  memo.clear = () => {
    last = null;
    value = undefined;
  };
  return memo;
}

/** @param {{ LruCache: any, RequestGate: any, clinical: any }} deps */
export function createStore({ LruCache, RequestGate, clinical }) {
  const myGate = new RequestGate();
  const patientGate = new RequestGate();
  const listeners = new Set();

  // An appointment that has since become a real row of the list is not shown twice.
  const mergeUpcoming = memoizeLast((/** @type {any[]} */ mine, /** @type {any[]} */ upcoming) => {
    const known = new Set(mine.map((att) => att.id));
    return [...upcoming.filter((att) => !known.has(att.id)), ...mine];
  });
  const filterVisible = memoizeLast(
    (src, _length, searchQuery, openOnly, statusFilter, attentionTypeFilter, icFilter, onlyMineFnpId) =>
      clinical.filterAttentions(src, searchQuery, {
        openOnly,
        statusFilter,
        attentionTypeFilter,
        icFilter,
        onlyMineFnpId,
      })
  );
  const facetsOf = memoizeLast((src, _length) => clinical.getFilterFacets(src));

  /**
   * Every change to the records of a list (new array or a record replaced in place)
   * passes through here, so no derived list can show a record's previous version.
   */
  function invalidateDerivedCaches() {
    mergeUpcoming.clear();
    filterVisible.clear();
    facetsOf.clear();
  }

  const state = {
    /** @type {any} */
    session: null,
    /** @type {{rutRaw?: string, name?: string}|null} */
    activePatientOnScreen: null,
    activePatientDismissed: false,
    followActivePatient: false,

    /** @type {"mine"|"patientHistory"} */
    mode: "mine",

    // My attentions
    datePresetDays: 30,
    customFrom: "",
    customTo: "",
    /** @type {any[]} */
    myAttentions: [],
    myRawCount: 0,
    myHitCap: false,
    /** Some 90-day windows failed on the last load: the list has a date gap. */
    myPartial: false,
    /** Session cache is on screen and the background revalidation failed. */
    myStale: false,
    myLoading: false,
    myError: "",

    // Own future agenda, loaded on demand above the list (memory only, never cached)
    /** @type {any[]} */
    upcomingAttentions: [],
    /** Exclusive end of the future window already loaded (0 = nothing loaded). */
    upcomingThroughTs: 0,
    upcomingLoading: false,
    /** The "load the next two weeks?" question is on screen. */
    upcomingPrompt: false,

    // Patient full history drill-down
    /** @type {any} */
    patientContext: null,
    patientHistoryRangeDays: 365,
    patientHistoryOnlyMine: false,
    timelineOnlyMedical: false,
    /** @type {"individual"|"timeline"} */
    patientHistoryView: "individual",
    /** @type {any[]} */
    patientAttentions: [],
    patientRawCount: 0,
    patientHitCap: false,
    patientPartial: false,
    patientLoading: false,
    patientError: "",

    // Filters & view
    searchQuery: "",
    /** @type {"chrono"|"patients"} */
    viewMode: "chrono",
    statusFilter: "",
    attentionTypeFilter: "",
    icFilter: "",
    openOnlyFilter: false,
    /** @type {Set<string>} */
    expandedPatients: new Set(),

    // Selection & Reader
    /** @type {number|null} */
    pinnedId: null,
    readerExpanded: false,
    privacyMode: false,
    /** @type {"light"|"dark"|"auto"} */
    theme: "light",
    /** @type {"compact"|"comfortable"} */
    density: "compact",
    splitRatio: 0.36,
    historySplitRatio: 0.30,

    // Bounded in-memory LRU caches (never persisted to disk)
    detailCache: new LruCache(80),
    fullAttCache: new LruCache(160),
  };

  /**
   * Writes one field and emits its slices, only when the value really changes.
   * @param {keyof typeof state} key
   * @param {any} value
   * @param {...string} slices
   */
  function update(key, value, ...slices) {
    if (state[key] === value) return false;
    /** @type {any} */ (state)[key] = value;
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
    invalidateDerivedCaches();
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
    return mergeUpcoming(mine, upcoming);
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
   * @param {any[]} rawAppointments
   * @param {{ fromTs: number, throughTs: number, replace?: boolean }} win
   * @returns {number} appointments added
   */
  function applyUpcomingAppointments(rawAppointments, { fromTs, throughTs, replace = false }) {
    const incoming = clinical
      .mergeAttentionsWithScheduled([], rawAppointments, state.session)
      .filter((/** @type {any} */ att) => att.isScheduledOnly && att.fechaTs >= fromTs && att.fechaTs < throughTs)
      .map((/** @type {any} */ att) => ({ ...att, isUpcoming: true }));
    const kept = replace ? [] : state.upcomingAttentions;
    const seen = new Set(kept.map((att) => att.id));
    const added = incoming.filter((/** @type {any} */ att) => !seen.has(att.id));
    state.upcomingAttentions = [...kept, ...added].sort((a, b) => b.fechaTs - a.fechaTs);
    state.upcomingThroughTs = Math.max(replace ? 0 : state.upcomingThroughTs, throughTs);
    state.upcomingLoading = false;
    state.upcomingPrompt = false;
    invalidateDerivedCaches();
    emit("header", "list", "upcoming");
    return added.length;
  }

  function clearUpcoming() {
    const had = state.upcomingAttentions.length > 0;
    const pinnedUpcoming = state.upcomingAttentions.some((att) => att.id === state.pinnedId);
    resetUpcomingState();
    if (pinnedUpcoming) state.pinnedId = null;
    invalidateDerivedCaches();
    if (had) emit("header", "list", "detail", "upcoming");
    else emit("upcoming");
  }

  function getVisibleAttentions() {
    const src = getActiveSourceList();
    const openOnly = state.mode === "mine" && state.openOnlyFilter;
    const onlyMineFnpId =
      state.mode === "patientHistory" && state.patientHistoryOnlyMine ? state.session?.fnpId || 0 : 0;
    return filterVisible(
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
    return facetsOf(src, src.length);
  }

  function getDisplayedAttentionId() {
    return state.pinnedId;
  }

  /** @param {number | null | undefined} id */
  function findAttentionById(id) {
    if (id == null) return null;
    const fromActive = getActiveSourceList().find((a) => a.id === id);
    if (fromActive) return fromActive;
    const fromMine = state.myAttentions.find((a) => a.id === id);
    if (fromMine) return fromMine;
    return state.patientAttentions.find((a) => a.id === id) || null;
  }

  /** @param {any} updated */
  function replaceAttention(updated) {
    if (!updated) return;
    let changed = false;
    /** @param {any[]} arr */
    const patch = (arr) => {
      const idx = arr.findIndex((/** @type {any} */ a) => a.id === updated.id);
      if (idx !== -1) {
        arr[idx] = updated;
        changed = true;
      }
    };
    patch(state.myAttentions);
    patch(state.patientAttentions);
    patch(state.upcomingAttentions);
    if (changed) invalidateDerivedCaches();
  }

  /** @param {any} att */
  function applyCachedDataToAttention(att) {
    if (!att) return null;
    let out = att;
    if (state.fullAttCache.has(out.id)) {
      const fullCached = state.fullAttCache.get(out.id);
      out = clinical.mergeFullAttention(
        out,
        fullCached.fullAttention,
        fullCached.idUsuario || 0
      );
    }
    if (state.detailCache.has(out.id)) {
      const detCached = state.detailCache.get(out.id);
      out = clinical.mergeAttentionDetail(out, detCached.detail, detCached.idUsuario || 0);
    }
    return out;
  }

  // --- Explicit State Actions (zero external state.* writes) ---

  /** @param {any} session @param {any} [activePatient] */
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

  /** @param {any} nextAp */
  function setActivePatient(nextAp) {
    const prevKey = `${state.activePatientOnScreen?.rutRaw || ""}|${
      state.activePatientOnScreen?.name || ""
    }`;
    const nextKey = `${nextAp?.rutRaw || ""}|${nextAp?.name || ""}`;
    if (nextKey === prevKey) return false;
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

  /** @param {{ session: any, activePatient?: any, rawAttentions: any[], rawAppointments?: any[], hitCap?: boolean, partial?: boolean }} res */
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
    const rawList = Array.isArray(rawAttentions) ? rawAttentions : [];
    state.myRawCount = rawList.length;
    state.myHitCap = Boolean(hitCap);
    state.myPartial = Boolean(partial);
    state.myStale = false;
    const normalized = rawList
      .map(clinical.normalizeAttention)
      .filter(Boolean)
      .map((att) => applyCachedDataToAttention(att));
    state.myAttentions = clinical.mergeAttentionsWithScheduled(
      normalized,
      rawAppointments,
      session
    );
    invalidateDerivedCaches();
    emit("header");
  }

  /**
   * Paints a RAM-cached range immediately on panel reopen (< 50 ms) while
   * background incremental revalidation fetches recent changes.
   * @param {{ session?: any, activePatient?: any, cachedAttentions: any[], rawCount?: number, hitCap?: boolean }} res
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
    const list = (Array.isArray(cachedAttentions) ? cachedAttentions : [])
      .filter(Boolean)
      .sort((a, b) => b.fechaTs - a.fechaTs)
      .map((att) => applyCachedDataToAttention(att));
    state.myAttentions = list;
    state.myRawCount = Number(rawCount || list.length);
    state.myHitCap = Boolean(hitCap);
    state.myPartial = false;
    state.myStale = false;
    invalidateDerivedCaches();
    emit("header", "list", "detail");
  }

  /**
   * Reconciles a fresh recent-window fetch (e.g. last 7 days) into cached
   * myAttentions without discarding older historical records or hydrated docs.
   * @param {{ session?: any, activePatient?: any, rawAttentions: any[], rawAppointments?: any[], hitCap?: boolean, partial?: boolean, windowFromTs: number }} res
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

    const existingById = new Map();
    for (const att of state.myAttentions) {
      if (att && att.id > 0) existingById.set(att.id, att);
    }

    const freshNormalized = (Array.isArray(rawAttentions) ? rawAttentions : [])
      .map(clinical.normalizeAttention)
      .filter(Boolean);

    const freshIds = new Set();
    const mergedRecent = freshNormalized.map((fresh) => {
      freshIds.add(fresh.id);
      return applyCachedDataToAttention(
        clinical.reconcileRevalidatedAttention(existingById.get(fresh.id), fresh)
      );
    });

    // Keep historical records strictly older than the revalidated recent window
    const preservedOlder = state.myAttentions.filter(
      (att) => att && !freshIds.has(att.id) && att.fechaTs < windowFromTs
    );

    const combinedBase = [...mergedRecent, ...preservedOlder];
    const combined = clinical.mergeAttentionsWithScheduled(
      combinedBase,
      rawAppointments,
      session || state.session
    );
    state.myAttentions = combined;
    state.myRawCount = Math.max(combined.length, state.myRawCount);
    state.myHitCap = Boolean(state.myHitCap || hitCap);
    state.myPartial = Boolean(state.myPartial || partial);
    state.myStale = false;
    invalidateDerivedCaches();
    emit("header", "list", "detail");
  }

  /**
   * Silently reconciles live DOM-read "Pacientes citados" rows into `myAttentions`
   * when their day falls within the currently displayed date range.
   * @param {any[]} rawAppointments
   * @param {{ rangeFromTs?: number, rangeToTs?: number }} [bounds]
   */
  function mergeLiveScheduledAppointments(rawAppointments, { rangeFromTs = 0, rangeToTs = Infinity } = {}) {
    const incoming = (Array.isArray(rawAppointments) ? rawAppointments : []).filter(Boolean);
    if (!incoming.length || state.mode !== "mine" || state.myLoading) return false;

    const inRange = incoming.filter((raw) => {
      const dt = clinical.parseRayenDate(raw?.FechaHoraInicio || raw?.fechaHoraInicio || "");
      if (!dt) return false;
      const ts = dt.getTime();
      return ts >= rangeFromTs && ts <= rangeToTs;
    });
    if (!inRange.length) return false;

    /** @param {any[]} list */
    const fingerprintOf = (list) =>
      list
        .map(
          (/** @type {any} */ a) =>
            `${a.id}|${a.appointmentStatus || ""}|${a.rutRaw || ""}|${a.patientName || ""}|${a.horaShort || ""}`
        )
        .join("\n");

    const beforeFp = fingerprintOf(state.myAttentions);
    const merged = clinical.mergeAttentionsWithScheduled(
      state.myAttentions,
      inRange,
      state.session
    );
    if (fingerprintOf(merged) === beforeFp) return false;

    state.myAttentions = merged;
    invalidateDerivedCaches();
    emit("header", "list", "detail");
    return true;
  }

  /**
   * Marks previously cached open encounters as needing re-hydration so their
   * current closed/open padlock and emitted docs stay clinically accurate.
   */
  function resetHydrationForOpenAttentions() {
    /** @type {any[]} */
    const openTargets = [];
    let changed = false;
    state.myAttentions = state.myAttentions.map((att) => {
      const canReset =
        att &&
        att.flags?.abierta &&
        (!att.isScheduledOnly ||
          (typeof clinical.isHydratableScheduledOpen === "function" &&
            clinical.isHydratableScheduledOpen(att)));
      if (canReset && att.docsHydrated) {
        changed = true;
        const next = { ...att, docsHydrated: false };
        openTargets.push(next);
        return next;
      }
      if (canReset) openTargets.push(att);
      return att;
    });
    if (changed) {
      invalidateDerivedCaches();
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
    const next = Boolean(flag);
    if (state.myStale === next) return;
    state.myStale = next;
    emit("list");
  }

  function finishLoadMyAttentions() {
    state.myLoading = false;
    if (state.session?.loggedIn) {
      emit("list", "detail");
    } else {
      emit("list");
    }
  }

  /** @param {any} att */
  function enterPatientHistory(att) {
    if (!att) return;
    patientGate.invalidate();
    state.mode = "patientHistory";
    state.patientContext = {
      idUsuario: att.idUsuario || 0,
      attentionId: att.id,
      idCita: att.idCita,
      patientName: att.patientName,
      rutFormatted: att.rutFormatted,
      rutRaw: att.rutRaw,
      ageText: att.ageText,
      sexLabel: att.sexLabel,
    };
    state.patientHistoryOnlyMine = false;
    state.patientHistoryView = "individual";
    resetPatientHistoryData();
    state.searchQuery = "";
    resetListFilters();
    state.pinnedId = att.id > 0 ? att.id : null;
    invalidateDerivedCaches();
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
    invalidateDerivedCaches();
    emit("header", "list", "detail", "split");
  }

  function beginLoadPatientHistory() {
    state.patientLoading = true;
    state.patientError = "";
    emit("list");
  }

  /** @param {{ idUsuario?: number, rawAttentions: any[], hitCap?: boolean, partial?: boolean }} res */
  function applyPatientHistoryResult({ idUsuario, rawAttentions, hitCap, partial = false }) {
    if (idUsuario && state.patientContext) {
      state.patientContext = { ...state.patientContext, idUsuario };
    }
    const rawList = Array.isArray(rawAttentions) ? rawAttentions : [];
    state.patientRawCount = rawList.length;
    state.patientHitCap = Boolean(hitCap);
    state.patientPartial = Boolean(partial);

    const normalized = rawList
      .map((raw) => {
        const att = clinical.normalizeAttention(raw);
        if (!att) return null;
        const uid = att.idUsuario || idUsuario || 0;
        const hydrated = { ...att, idUsuario: uid, docsHydrated: true };

        state.fullAttCache.set(hydrated.id, { fullAttention: raw, idUsuario: uid });
        const inMine = state.myAttentions.find((a) => a.id === hydrated.id);
        if (inMine && !inMine.docsHydrated) {
          applyFullAttention(inMine.id, raw, uid);
        } else if (!inMine) {
          const schedOpen = state.myAttentions.find((a) =>
            clinical.matchesScheduledOpenRecord(a, raw, state.session?.fnpId)
          );
          if (schedOpen) {
            promoteScheduledAttention(schedOpen.id, raw, uid);
          }
        }

        if (state.detailCache.has(hydrated.id)) {
          const cached = state.detailCache.get(hydrated.id);
          return clinical.mergeAttentionDetail(hydrated, cached.detail, cached.idUsuario);
        }
        return hydrated;
      })
      .filter(Boolean)
      .sort((a, b) => b.fechaTs - a.fechaTs);

    state.patientAttentions = normalized;
    invalidateDerivedCaches();
    if (normalized.length && !normalized.some((a) => a.id === state.pinnedId)) {
      state.pinnedId = normalized[0].id;
    } else if (!normalized.length) {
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

  /** @param {any} query @param {{ silent?: boolean }} [opts] */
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
  function setStatusFilter(value) {
    update("statusFilter", String(value || ""), "header", "list");
  }

  /** @param {string} value */
  function setAttentionTypeFilter(value) {
    update("attentionTypeFilter", String(value || ""), "header", "list");
  }

  /** @param {string} value */
  function setIcFilter(value) {
    update("icFilter", String(value || ""), "header", "list");
  }

  /** @param {boolean} enabled */
  function setOpenOnlyFilter(enabled) {
    update("openOnlyFilter", Boolean(enabled), "header", "list");
  }

  function toggleOpenOnlyFilter() {
    setOpenOnlyFilter(!state.openOnlyFilter);
  }

  /** @param {boolean} enabled */
  function setFollowActivePatient(enabled) {
    update("followActivePatient", Boolean(enabled), "header", "prefs");
  }

  function toggleFollowActivePatient() {
    setFollowActivePatient(!state.followActivePatient);
  }

  /** @param {boolean} enabled */
  function setPrivacyMode(enabled) {
    update("privacyMode", Boolean(enabled), "header");
  }

  function togglePrivacyMode() {
    setPrivacyMode(!state.privacyMode);
  }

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
  function setReaderExpanded(expanded) {
    update("readerExpanded", Boolean(expanded), "header", "detail");
  }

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

  function togglePatientHistoryView() {
    setPatientHistoryView(
      state.patientHistoryView === "timeline" ? "individual" : "timeline"
    );
  }

  function togglePatientHistoryOnlyMine() {
    state.patientHistoryOnlyMine = !state.patientHistoryOnlyMine;
    if (state.patientHistoryView === "timeline") {
      emit("header", "list", "detail");
    } else {
      emit("header", "list");
    }
  }

  /** @param {number | string} days */
  function setPatientHistoryRange(days) {
    state.patientHistoryRangeDays = Number(days) || 365;
  }

  /** @param {number | string} ratio @param {{ persist?: boolean }} [opts] */
  function setSplitRatio(ratio, { persist = false } = {}) {
    const clamped = Math.max(0.22, Math.min(0.68, Number(ratio) || 0.36));
    if (state.mode === "patientHistory") {
      state.historySplitRatio = clamped;
    } else {
      state.splitRatio = clamped;
    }
    if (persist) emit("split", "prefs");
    else emit("split");
  }

  function commitSplitRatio() {
    emit("prefs");
  }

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

  /**
   * Immutably updates resolved userId and/or open-attention state for an encounter.
   * @param {number} attId
   * @param {{ idUsuario?: number, estadoAtencion?: number }} [meta]
   */
  function patchAttentionMeta(attId, meta = {}) {
    const existing = findAttentionById(attId);
    if (!existing) return { updated: null, visualChanged: false };
    const { updated, changed, visualChanged } = clinical.withAttentionMeta(existing, meta);
    if (changed) replaceAttention(updated);
    return { updated, visualChanged };
  }

  /**
   * Immutably hydrates an encounter with a full per-patient HistorialAtencion record.
   * @param {number} attId
   * @param {any} rawFull
   * @param {number} [resolvedUid]
   */
  function applyFullAttention(attId, rawFull, resolvedUid = 0) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    const uid = resolvedUid > 0 ? resolvedUid : existing.idUsuario || 0;
    state.fullAttCache.set(attId, { fullAttention: rawFull, idUsuario: uid });
    const merged = clinical.mergeFullAttention(existing, rawFull, uid);
    replaceAttention(merged);
    return merged;
  }

  /**
   * Promotes a scheduled-only `Iniciado` row (`id: -idCita`) into its real Eloísa
   * `Attention` (`id > 0`) once single-patient history or `FichaClinica/Atencion`
   * returns the saved open encounter, keeping the pinned selection and re-rendering
   * the list row with real `data-id` and emitted-document chips (`Rx`, `OA`, `IC`).
   * @param {number} syntheticId
   * @param {any} rawFull
   * @param {number} [resolvedUid]
   * @param {any} [rawDetail]
   */
  function promoteScheduledAttention(syntheticId, rawFull, resolvedUid = 0, rawDetail = null) {
    const existing = findAttentionById(syntheticId);
    if (!existing || !existing.isScheduledOnly) return null;

    const promoted = clinical.promoteScheduledAttention(
      existing,
      rawFull,
      resolvedUid,
      rawDetail
    );
    if (!promoted || !(promoted.id > 0)) return null;

    const uid = promoted.idUsuario || resolvedUid || 0;
    state.fullAttCache.set(promoted.id, { fullAttention: rawFull, idUsuario: uid });
    if (rawDetail) {
      state.detailCache.set(promoted.id, { detail: rawDetail, idUsuario: uid });
    }

    const existingRealIdx = state.myAttentions.findIndex((a) => a.id === promoted.id);
    if (existingRealIdx !== -1) {
      // Duplicate guard: a real row with this ID is already present; drop synthetic & merge
      state.myAttentions = state.myAttentions.filter((a) => a.id !== syntheticId);
      const merged = applyFullAttention(promoted.id, rawFull, uid) || promoted;
      if (state.pinnedId === syntheticId) state.pinnedId = merged.id;
      invalidateDerivedCaches();
      emit("header", "list", ...(state.pinnedId === merged.id ? ["detail"] : []));
      return merged;
    }

    /** @param {any[]} arr */
    const patchList = (arr) => {
      const idx = arr.findIndex((/** @type {any} */ a) => a.id === syntheticId);
      if (idx !== -1) {
        arr[idx] = promoted;
        return true;
      }
      return false;
    };
    const changedMine = patchList(state.myAttentions);
    patchList(state.upcomingAttentions);
    if (changedMine) {
      state.myAttentions.sort((a, b) => b.fechaTs - a.fechaTs);
    }
    if (state.pinnedId === syntheticId) {
      state.pinnedId = promoted.id;
    }
    invalidateDerivedCaches();
    emit("header", "list", ...(state.pinnedId === promoted.id ? ["detail"] : []));
    return promoted;
  }

  /** @param {number} attId @param {number} [resolvedUid] */
  function markDocsHydrated(attId, resolvedUid = 0) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    if (existing.docsHydrated && !(resolvedUid > 0 && !(existing.idUsuario > 0))) {
      return existing;
    }
    const updated = {
      ...existing,
      idUsuario: resolvedUid > 0 ? resolvedUid : existing.idUsuario,
      docsHydrated: true,
    };
    replaceAttention(updated);
    return updated;
  }

  /** @param {number} attId @param {{ detail?: any, fullAttention?: any, idUsuario?: number }} res */
  function applyDetailResponse(attId, { detail, fullAttention, idUsuario = 0 }) {
    const current = findAttentionById(attId);
    if (!current) return null;
    const resolvedUid = idUsuario || current.idUsuario || 0;
    let merged = current;

    if (fullAttention) {
      merged = applyFullAttention(current.id, fullAttention, resolvedUid) || current;
    } else if (!current.docsHydrated) {
      merged = markDocsHydrated(current.id, resolvedUid) || current;
    }

    if (detail) {
      state.detailCache.set(current.id, { detail, idUsuario: resolvedUid });
      merged = clinical.mergeAttentionDetail(merged, detail, resolvedUid);
    } else {
      merged = { ...merged, detailLoaded: true, detailLoading: false, detailError: "" };
    }

    replaceAttention(merged);
    return merged;
  }

  /** @param {number} attId @param {{ loading?: boolean, error?: string }} nextState */
  function setDetailLoadingState(attId, { loading, error = "" }) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    const updated = {
      ...existing,
      detailLoading: Boolean(loading),
      detailError: error,
    };
    replaceAttention(updated);
    return updated;
  }

  /**
   * Synchronizes freshly saved Anamnesis prose back into local store lists and invalidates
   * stale detail/full caches so the clinical viewer reflects the saved Eloísa state instantly.
   * @param {{ attId?: number, idCita?: number, motivo?: string, historia?: string }} [saved]
   */
  function applySavedAnamnesis({ attId = 0, idCita = 0, motivo = "", historia = "" } = {}) {
    let existing = attId > 0 ? findAttentionById(attId) : null;
    if (!existing && idCita > 0) {
      existing =
        getActiveSourceList().find((a) => Number(a.idCita) === Number(idCita)) ||
        state.myAttentions.find((a) => Number(a.idCita) === Number(idCita)) ||
        state.patientAttentions.find((a) => Number(a.idCita) === Number(idCita)) ||
        null;
    }
    if (!existing) return null;

    const updated = clinical.withSavedAnamnesis(existing, { attId, motivo, historia });
    const nextId = updated.id;

    /** @param {any[]} arr */
    const patchList = (arr) => {
      const idx = arr.findIndex(
        (/** @type {any} */ a) => a.id === existing.id || (idCita > 0 && Number(a.idCita) === Number(idCita))
      );
      if (idx !== -1) arr[idx] = updated;
    };
    patchList(state.myAttentions);
    patchList(state.patientAttentions);
    invalidateDerivedCaches();

    if (state.pinnedId === existing.id && nextId !== existing.id) {
      state.pinnedId = nextId;
    }
    state.detailCache.delete(existing.id);
    state.fullAttCache.delete(existing.id);
    if (nextId !== existing.id) {
      state.detailCache.delete(nextId);
      state.fullAttCache.delete(nextId);
    }

    emit("list", "detail");
    return updated;
  }

  /** @param {number} days @param {Date} [now] */
  function computeDateRange(days, now = new Date()) {
    const to = new Date(now.getTime());
    const from = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    if (days > 0) from.setDate(from.getDate() - days);
    return {
      fromDate: clinical.formatRayenDateParam(from, false),
      toDate: clinical.formatRayenDateParam(to, true),
      fromInput: clinical.formatInputDate(from),
      toInput: clinical.formatInputDate(to),
    };
  }

  /** @param {any} prefs */
  function applyPreferences(prefs) {
    Object.assign(state, sanitizePreferences(prefs));
  }

  /** @param {any} theme */
  function setTheme(theme) {
    if (THEMES.includes(theme)) update("theme", theme, "header", "prefs");
  }

  function cycleTheme() {
    state.theme = nextTheme(state.theme);
    emit("header", "prefs");
    return state.theme;
  }

  /** @param {any} density */
  function setDensity(density) {
    if (DENSITIES.includes(density)) update("density", density, "header", "prefs");
  }

  function toggleDensity() {
    state.density = state.density === "comfortable" ? "compact" : "comfortable";
    emit("header", "prefs");
    return state.density;
  }

  function serializePreferences() {
    return pickPreferences(state);
  }

  return {
    state,
    myGate,
    patientGate,
    subscribe,
    clearClinicalMemory,
    getActiveSourceList,
    canShowUpcoming,
    setUpcomingPrompt,
    beginLoadUpcoming,
    failLoadUpcoming,
    applyUpcomingAppointments,
    clearUpcoming,
    getVisibleAttentions,
    getFilterFacets,
    getDisplayedAttentionId,
    findAttentionById,
    replaceAttention,
    applyCachedDataToAttention,
    setSession,
    resetForLoggedOut,
    setActivePatient,
    dismissActivePatient,
    beginLoadMyAttentions,
    setCustomDateInputs,
    applyMyAttentionsResult,
    applyCachedMyAttentions,
    mergeRecentMyAttentionsResult,
    mergeLiveScheduledAppointments,
    resetHydrationForOpenAttentions,
    setMyError,
    setMyStale,
    finishLoadMyAttentions,
    enterPatientHistory,
    exitPatientHistory,
    beginLoadPatientHistory,
    applyPatientHistoryResult,
    setPatientError,
    finishLoadPatientHistory,
    setSearchQuery,
    setDatePreset,
    setCustomDateRange,
    setViewMode,
    setStatusFilter,
    setAttentionTypeFilter,
    setIcFilter,
    setOpenOnlyFilter,
    toggleOpenOnlyFilter,
    setFollowActivePatient,
    toggleFollowActivePatient,
    setPrivacyMode,
    togglePrivacyMode,
    setTheme,
    cycleTheme,
    setDensity,
    toggleDensity,
    clearClinicalFilters,
    togglePatientGroup,
    setReaderExpanded,
    toggleReaderExpanded,
    toggleTimelineOnlyMedical,
    getActiveSplitRatio,
    setPatientHistoryView,
    togglePatientHistoryView,
    togglePatientHistoryOnlyMine,
    setPatientHistoryRange,
    setSplitRatio,
    commitSplitRatio,
    pinAttention,
    expandAttention,
    selectFromTimeline,
    patchAttentionMeta,
    applyFullAttention,
    promoteScheduledAttention,
    markDocsHydrated,
    applyDetailResponse,
    setDetailLoadingState,
    applySavedAnamnesis,
    computeDateRange,
    applyPreferences,
    serializePreferences,
  };
}
