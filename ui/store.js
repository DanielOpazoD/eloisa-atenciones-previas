/**
 * Pure reactive side-panel state store (testable in Node without Chrome/DOM APIs).
 * All state mutations flow through explicit store actions that emit dirty UI slices:
 * "header" | "list" | "detail" | "selection" | "split" | "prefs" | "upcoming".
 */

export const PREFS_KEY = "eloisa_ap_prefs_v1";
export const ELOISA_SERVER_CAP = 600;

export function createStore({ LruCache, RequestGate, clinical }) {
  const myGate = new RequestGate();
  const patientGate = new RequestGate();
  const listeners = new Set();

  let dataVersion = 0;
  /** @type {{ source: any[], length: number, version: number, value: any } | null} */
  let cachedFacets = null;
  /** @type {{ source: any[], length: number, version: number, searchQuery: string, openOnly: boolean, statusFilter: string, attentionTypeFilter: string, icFilter: string, onlyMineFnpId: number, value: any[] } | null} */
  let cachedVisible = null;
  /** @type {{ mine: any[], upcoming: any[], value: any[] } | null} */
  let upcomingMerged = null;

  function invalidateDerivedCaches() {
    dataVersion += 1;
    cachedFacets = null;
    cachedVisible = null;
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

  function emit(...sliceNames) {
    if (!listeners.size || !sliceNames.length) return;
    const slices = new Set(sliceNames);
    for (const fn of listeners) {
      fn(slices, state);
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function resetUpcomingState() {
    state.upcomingAttentions = [];
    state.upcomingThroughTs = 0;
    state.upcomingLoading = false;
    state.upcomingPrompt = false;
    upcomingMerged = null;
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
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientHitCap = false;
    state.patientPartial = false;
    state.patientContext = null;
    state.mode = "mine";
    state.patientHistoryView = "individual";
    state.statusFilter = "";
    state.attentionTypeFilter = "";
    state.icFilter = "";
    state.openOnlyFilter = false;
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
    if (!upcomingMerged || upcomingMerged.mine !== mine || upcomingMerged.upcoming !== upcoming) {
      // An appointment that has since become a real row of the list is not shown twice.
      const known = new Set(mine.map((att) => att.id));
      upcomingMerged = {
        mine,
        upcoming,
        value: [...upcoming.filter((att) => !known.has(att.id)), ...mine],
      };
    }
    return upcomingMerged.value;
  }

  function setUpcomingPrompt(asking) {
    const next = Boolean(asking);
    if (state.upcomingPrompt === next) return;
    state.upcomingPrompt = next;
    emit("upcoming");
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
   * @returns {number} appointments added
   */
  function applyUpcomingAppointments(rawAppointments, { fromTs, throughTs, replace = false }) {
    const incoming = clinical
      .mergeAttentionsWithScheduled([], rawAppointments, state.session)
      .filter((att) => att.isScheduledOnly && att.fechaTs >= fromTs && att.fechaTs < throughTs)
      .map((att) => ({ ...att, isUpcoming: true }));
    const kept = replace ? [] : state.upcomingAttentions;
    const seen = new Set(kept.map((att) => att.id));
    const added = incoming.filter((att) => !seen.has(att.id));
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
      state.mode === "patientHistory" && state.patientHistoryOnlyMine
        ? state.session?.fnpId || 0
        : 0;
    if (
      cachedVisible &&
      cachedVisible.source === src &&
      cachedVisible.length === src.length &&
      cachedVisible.version === dataVersion &&
      cachedVisible.searchQuery === state.searchQuery &&
      cachedVisible.openOnly === openOnly &&
      cachedVisible.statusFilter === state.statusFilter &&
      cachedVisible.attentionTypeFilter === state.attentionTypeFilter &&
      cachedVisible.icFilter === state.icFilter &&
      cachedVisible.onlyMineFnpId === onlyMineFnpId
    ) {
      return cachedVisible.value;
    }
    const value = clinical.filterAttentions(src, state.searchQuery, {
      openOnly,
      statusFilter: state.statusFilter,
      attentionTypeFilter: state.attentionTypeFilter,
      icFilter: state.icFilter,
      onlyMineFnpId,
    });
    cachedVisible = {
      source: src,
      length: src.length,
      version: dataVersion,
      searchQuery: state.searchQuery,
      openOnly,
      statusFilter: state.statusFilter,
      attentionTypeFilter: state.attentionTypeFilter,
      icFilter: state.icFilter,
      onlyMineFnpId,
      value,
    };
    return value;
  }

  function getFilterFacets() {
    const src = getActiveSourceList();
    if (
      cachedFacets &&
      cachedFacets.source === src &&
      cachedFacets.length === src.length &&
      cachedFacets.version === dataVersion
    ) {
      return cachedFacets.value;
    }
    const value = clinical.getFilterFacets(src);
    cachedFacets = { source: src, length: src.length, version: dataVersion, value };
    return value;
  }

  function getDisplayedAttentionId() {
    return state.pinnedId;
  }

  function findAttentionById(id) {
    if (id == null) return null;
    const fromActive = getActiveSourceList().find((a) => a.id === id);
    if (fromActive) return fromActive;
    const fromMine = state.myAttentions.find((a) => a.id === id);
    if (fromMine) return fromMine;
    return state.patientAttentions.find((a) => a.id === id) || null;
  }

  function replaceAttention(updated) {
    if (!updated) return;
    let changed = false;
    const patch = (arr) => {
      const idx = arr.findIndex((a) => a.id === updated.id);
      if (idx !== -1) {
        arr[idx] = updated;
        changed = true;
      }
    };
    patch(state.myAttentions);
    patch(state.patientAttentions);
    patch(state.upcomingAttentions);
    if (changed) {
      upcomingMerged = null;
      invalidateDerivedCaches();
    }
  }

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

  function setCustomDateInputs(fromInput, toInput) {
    state.customFrom = fromInput;
    state.customTo = toInput;
  }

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
      const prev = existingById.get(fresh.id);
      if (!prev) {
        return applyCachedDataToAttention(fresh);
      }

      // If previous encounter was still open, re-hydrate docs/lock fresh from Eloísa
      if (prev.flags?.abierta) {
        return applyCachedDataToAttention({
          ...fresh,
          idUsuario: fresh.idUsuario || prev.idUsuario || 0,
          docsHydrated: false,
        });
      }

      // Closed encounter already hydrated in RAM: preserve hydrated docs/details
      // while adopting any fresh header/amendment/post-close/lock updates
      if (prev.docsHydrated) {
        const merged = {
          ...prev,
          estadoAtencion: fresh.estadoAtencion || prev.estadoAtencion,
          idEstadoPacienteCita: fresh.idEstadoPacienteCita || prev.idEstadoPacienteCita,
          observacionPostCierre: fresh.observacionPostCierre || prev.observacionPostCierre,
          fechaPostCierre: fresh.fechaPostCierre || prev.fechaPostCierre,
          enmendaciones: fresh.enmendaciones.length ? fresh.enmendaciones : prev.enmendaciones,
          diagnosticos:
            fresh.diagnosticos.length > prev.diagnosticos.length
              ? fresh.diagnosticos
              : prev.diagnosticos,
          anamnesis:
            fresh.anamnesis.length &&
            (!prev.anamnesis.length ||
              (fresh.anamnesis[0]?.historia?.length || 0) >
                (prev.anamnesis[0]?.historia?.length || 0))
              ? fresh.anamnesis
              : prev.anamnesis,
          flags: {
            ...prev.flags,
            abierta: fresh.flags.abierta,
            incompleta: fresh.flags.incompleta,
            enmendada: fresh.flags.enmendada || prev.flags.enmendada,
          },
        };
        merged.searchIndex = clinical.buildSearchIndex(merged);
        return applyCachedDataToAttention(merged);
      }

      return applyCachedDataToAttention({
        ...fresh,
        idUsuario: fresh.idUsuario || prev.idUsuario || 0,
      });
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

    const fingerprintOf = (list) =>
      list
        .map(
          (a) =>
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
    const openTargets = [];
    let changed = false;
    state.myAttentions = state.myAttentions.map((att) => {
      if (att && att.flags?.abierta && att.docsHydrated) {
        changed = true;
        const next = { ...att, docsHydrated: false };
        openTargets.push(next);
        return next;
      }
      if (att && att.flags?.abierta) openTargets.push(att);
      return att;
    });
    if (changed) {
      invalidateDerivedCaches();
      emit("list");
    }
    return openTargets;
  }

  function setMyError(errorMsg) {
    state.myError = errorMsg || "";
  }

  /** Marks the on-screen session cache as not revalidated (persistent list notice). */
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
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientHitCap = false;
    state.patientPartial = false;
    state.searchQuery = "";
    state.statusFilter = "";
    state.attentionTypeFilter = "";
    state.icFilter = "";
    state.openOnlyFilter = false;
    state.pinnedId = att.id > 0 ? att.id : null;
    invalidateDerivedCaches();
    emit("header", "split");
  }

  function exitPatientHistory() {
    patientGate.invalidate();
    state.mode = "mine";
    state.patientHistoryView = "individual";
    state.patientContext = null;
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientHitCap = false;
    state.patientPartial = false;
    state.searchQuery = "";
    state.statusFilter = "";
    state.attentionTypeFilter = "";
    state.icFilter = "";
    state.openOnlyFilter = false;
    state.readerExpanded = false;
    invalidateDerivedCaches();
    emit("header", "list", "detail", "split");
  }

  function beginLoadPatientHistory() {
    state.patientLoading = true;
    state.patientError = "";
    emit("list");
  }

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

  function setPatientError(errorMsg) {
    state.patientError = errorMsg || "";
  }

  function finishLoadPatientHistory() {
    state.patientLoading = false;
    emit("header", "list", "detail");
  }

  function setSearchQuery(query, { silent = false } = {}) {
    state.searchQuery = String(query ?? "");
    if (!silent) emit("list", "detail");
  }

  function setDatePreset(days) {
    state.datePresetDays = Number(days);
    emit("header", "prefs");
  }

  function setCustomDateRange(fromVal, toVal) {
    state.datePresetDays = -1;
    state.customFrom = fromVal;
    state.customTo = toVal;
    emit("header");
  }

  function setViewMode(viewMode) {
    if (viewMode !== "chrono" && viewMode !== "patients") return;
    state.viewMode = viewMode;
    emit("header", "list", "prefs");
  }

  function setStatusFilter(value) {
    const next = String(value || "");
    if (state.statusFilter === next) return;
    state.statusFilter = next;
    emit("header", "list");
  }

  function setAttentionTypeFilter(value) {
    const next = String(value || "");
    if (state.attentionTypeFilter === next) return;
    state.attentionTypeFilter = next;
    emit("header", "list");
  }

  function setIcFilter(value) {
    const next = String(value || "");
    if (state.icFilter === next) return;
    state.icFilter = next;
    emit("header", "list");
  }

  function setOpenOnlyFilter(enabled) {
    const next = Boolean(enabled);
    if (state.openOnlyFilter === next) return;
    state.openOnlyFilter = next;
    emit("header", "list");
  }

  function toggleOpenOnlyFilter() {
    setOpenOnlyFilter(!state.openOnlyFilter);
  }

  function setFollowActivePatient(enabled) {
    const next = Boolean(enabled);
    if (state.followActivePatient === next) return;
    state.followActivePatient = next;
    emit("header", "prefs");
  }

  function toggleFollowActivePatient() {
    setFollowActivePatient(!state.followActivePatient);
  }

  function setPrivacyMode(enabled) {
    const next = Boolean(enabled);
    if (state.privacyMode === next) return;
    state.privacyMode = next;
    emit("header");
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
    state.statusFilter = "";
    state.attentionTypeFilter = "";
    state.icFilter = "";
    state.openOnlyFilter = false;
    emit("header", "list");
  }

  function togglePatientGroup(key) {
    if (state.expandedPatients.has(key)) state.expandedPatients.delete(key);
    else state.expandedPatients.add(key);
    emit("list");
  }

  function setReaderExpanded(expanded) {
    const next = Boolean(expanded);
    if (state.readerExpanded === next) return;
    state.readerExpanded = next;
    emit("header", "detail");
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

  function setPatientHistoryRange(days) {
    state.patientHistoryRangeDays = Number(days) || 365;
  }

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

  function pinAttention(attId) {
    if (state.pinnedId === attId) return;
    state.pinnedId = attId;
    emit("selection", "detail");
  }

  function expandAttention(attId) {
    state.pinnedId = attId;
    state.readerExpanded = true;
    emit("header", "selection", "detail");
  }

  function selectFromTimeline(attId) {
    state.patientHistoryView = "individual";
    state.pinnedId = attId;
    emit("header", "list", "detail");
  }

  /**
   * Immutably updates resolved userId and/or open-attention state for an encounter.
   */
  function patchAttentionMeta(attId, { idUsuario = 0, estadoAtencion = 0 } = {}) {
    const existing = findAttentionById(attId);
    if (!existing) return { updated: null, visualChanged: false };

    const nextUid = idUsuario > 0 && !(existing.idUsuario > 0) ? idUsuario : existing.idUsuario;
    const hasEstado = estadoAtencion > 0;
    const nextEstado = hasEstado ? estadoAtencion : existing.estadoAtencion;
    const nextAbierta = hasEstado
      ? clinical.computeIsOpenAttention({
          estadoAtencion: nextEstado,
          idEstadoPacienteCita: existing.idEstadoPacienteCita,
        })
      : existing.flags.abierta;

    const visualChanged = existing.flags.abierta !== nextAbierta;
    if (
      nextUid === existing.idUsuario &&
      nextEstado === existing.estadoAtencion &&
      !visualChanged
    ) {
      return { updated: existing, visualChanged: false };
    }

    const statusMeta = clinical.classifyAppointmentStatus({
      idEstadoPacienteCita: existing.idEstadoPacienteCita,
      estadoAtencion: nextEstado,
      isOpen: nextAbierta,
      hasAttention: !existing.isScheduledOnly,
    });

    const updated = {
      ...existing,
      idUsuario: nextUid,
      estadoAtencion: nextEstado,
      appointmentStatus: statusMeta.key,
      appointmentStatusLabel: statusMeta.label,
      flags: {
        ...existing.flags,
        abierta: nextAbierta,
        incompleta: nextAbierta,
      },
    };
    replaceAttention(updated);
    return { updated, visualChanged };
  }

  /**
   * Immutably hydrates an encounter with a full per-patient HistorialAtencion record.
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

    const prevAnam = Array.isArray(existing.anamnesis) && existing.anamnesis[0] ? existing.anamnesis[0] : null;
    const cleanMotivo = clinical.cleanText(motivo);
    const cleanHistoria = clinical.cleanText(historia);
    const nextAnamnesis =
      cleanMotivo || cleanHistoria
        ? [
            {
              id: prevAnam?.id || 0,
              motivo: cleanMotivo,
              historia: cleanHistoria,
              etapa: prevAnam?.etapa || "",
            },
          ]
        : [];

    const nextId = existing.isScheduledOnly && attId > 0 ? Number(attId) : existing.id;
    const updated = {
      ...existing,
      id: nextId,
      isScheduledOnly: existing.isScheduledOnly && attId > 0 ? false : existing.isScheduledOnly,
      estadoAtencion: existing.estadoAtencion || 1,
      anamnesis: nextAnamnesis,
      flags: {
        ...existing.flags,
        abierta: true,
        incompleta: true,
      },
    };
    updated.searchIndex = clinical.buildSearchIndex(updated);

    const patchList = (arr) => {
      const idx = arr.findIndex(
        (a) => a.id === existing.id || (idCita > 0 && Number(a.idCita) === Number(idCita))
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

  function applyPreferences(prefs) {
    if (!prefs || typeof prefs !== "object") return;
    if (typeof prefs.datePresetDays === "number") {
      state.datePresetDays = prefs.datePresetDays;
    }
    if (prefs.viewMode === "chrono" || prefs.viewMode === "patients") {
      state.viewMode = prefs.viewMode;
    }
    if (
      typeof prefs.splitRatio === "number" &&
      prefs.splitRatio >= 0.2 &&
      prefs.splitRatio <= 0.78
    ) {
      state.splitRatio = prefs.splitRatio;
    }
    if (
      typeof prefs.historySplitRatio === "number" &&
      prefs.historySplitRatio >= 0.2 &&
      prefs.historySplitRatio <= 0.78
    ) {
      state.historySplitRatio = prefs.historySplitRatio;
    }
    if (typeof prefs.followActivePatient === "boolean") {
      state.followActivePatient = prefs.followActivePatient;
    }
    if (prefs.theme === "light" || prefs.theme === "dark" || prefs.theme === "auto") {
      state.theme = prefs.theme;
    }
    if (prefs.density === "compact" || prefs.density === "comfortable") {
      state.density = prefs.density;
    }
  }

  function setTheme(nextTheme) {
    if (nextTheme !== "light" && nextTheme !== "dark" && nextTheme !== "auto") return;
    if (state.theme === nextTheme) return;
    state.theme = nextTheme;
    emit("header", "prefs");
  }

  function cycleTheme() {
    const order = /** @type {const} */ (["light", "dark", "auto"]);
    const idx = order.indexOf(state.theme);
    const next = order[(idx + 1) % order.length];
    state.theme = next;
    emit("header", "prefs");
    return next;
  }

  function setDensity(nextDensity) {
    if (nextDensity !== "compact" && nextDensity !== "comfortable") return;
    if (state.density === nextDensity) return;
    state.density = nextDensity;
    emit("header", "prefs");
  }

  function toggleDensity() {
    const next = state.density === "comfortable" ? "compact" : "comfortable";
    state.density = next;
    emit("header", "prefs");
    return next;
  }

  function serializePreferences() {
    return {
      datePresetDays: state.datePresetDays,
      viewMode: state.viewMode,
      splitRatio: state.splitRatio,
      historySplitRatio: state.historySplitRatio,
      followActivePatient: state.followActivePatient,
      theme: state.theme,
      density: state.density,
    };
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
    markDocsHydrated,
    applyDetailResponse,
    setDetailLoadingState,
    applySavedAnamnesis,
    computeDateRange,
    applyPreferences,
    serializePreferences,
  };
}
