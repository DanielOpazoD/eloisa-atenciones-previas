/**
 * Pure side-panel state store (testable in Node without Chrome/DOM APIs).
 * All encounter mutations flow through immutable store actions.
 */

export const PREFS_KEY = "eloisa_ap_prefs_v1";
export const ELOISA_SERVER_CAP = 600;

export function createStore({ LruCache, RequestGate, clinical }) {
  const myGate = new RequestGate();
  const patientGate = new RequestGate();

  const state = {
    session: null,
    activePatientOnScreen: null,
    activePatientDismissed: false,

    // "mine" | "patientHistory"
    mode: "mine",

    // My attentions
    datePresetDays: 30,
    customFrom: "",
    customTo: "",
    myAttentions: [],
    myRawCount: 0,
    myHitCap: false,
    myLoading: false,
    myError: "",

    // Patient full history drill-down
    patientContext: null,
    patientHistoryRangeDays: 365,
    patientHistoryOnlyMine: false,
    patientHistoryView: "individual", // "individual" | "timeline"
    patientAttentions: [],
    patientRawCount: 0,
    patientHitCap: false,
    patientLoading: false,
    patientError: "",

    // Filters & view
    searchQuery: "",
    viewMode: "chrono", // "chrono" | "patients"
    onlyWithAnamnesis: false,
    expandedPatients: new Set(),

    // Selection / Hover / Reader
    hoverPreviewEnabled: true,
    pinnedId: null,
    previewedId: null,
    readerExpanded: false,
    privacyMode: false,
    splitRatio: 0.36,

    // Bounded in-memory LRU caches (never persisted to disk)
    detailCache: new LruCache(80),
    fullAttCache: new LruCache(160),
    detailInFlight: new Map(),
  };

  function clearClinicalMemory() {
    myGate.invalidate();
    patientGate.invalidate();
    state.myAttentions = [];
    state.myRawCount = 0;
    state.myHitCap = false;
    state.patientAttentions = [];
    state.patientRawCount = 0;
    state.patientHitCap = false;
    state.patientContext = null;
    state.mode = "mine";
    state.patientHistoryView = "individual";
    state.pinnedId = null;
    state.previewedId = null;
    state.detailCache.clear();
    state.fullAttCache.clear();
    state.detailInFlight.clear();
    state.activePatientOnScreen = null;
  }

  function getActiveSourceList() {
    return state.mode === "patientHistory"
      ? state.patientAttentions
      : state.myAttentions;
  }

  function getVisibleAttentions() {
    return clinical.filterAttentions(getActiveSourceList(), state.searchQuery, {
      onlyWithAnamnesis: state.onlyWithAnamnesis,
      onlyMineFnpId:
        state.mode === "patientHistory" && state.patientHistoryOnlyMine
          ? state.session?.fnpId || 0
          : 0,
    });
  }

  function getDisplayedAttentionId() {
    return state.pinnedId != null ? state.pinnedId : state.previewedId;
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
    const patch = (arr) => {
      const idx = arr.findIndex((a) => a.id === updated.id);
      if (idx !== -1) arr[idx] = updated;
    };
    patch(state.myAttentions);
    patch(state.patientAttentions);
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

    const updated = {
      ...existing,
      idUsuario: nextUid,
      estadoAtencion: nextEstado,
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

  function computeDateRange(days, now = new Date()) {
    const to = new Date(now.getTime());
    const from = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    if (days > 0) {
      from.setDate(from.getDate() - days);
    }
    return {
      fromDate: clinical.formatRayenDateParam(from, false),
      toDate: clinical.formatRayenDateParam(to, true),
      fromInput: clinical.formatInputDate(from),
      toInput: clinical.formatInputDate(to),
    };
  }

  function applyPreferences(prefs) {
    if (!prefs || typeof prefs !== "object") return;
    if (typeof prefs.hoverPreviewEnabled === "boolean") {
      state.hoverPreviewEnabled = prefs.hoverPreviewEnabled;
    }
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
  }

  function serializePreferences() {
    return {
      hoverPreviewEnabled: state.hoverPreviewEnabled,
      datePresetDays: state.datePresetDays,
      viewMode: state.viewMode,
      splitRatio: state.splitRatio,
    };
  }

  return {
    state,
    myGate,
    patientGate,
    clearClinicalMemory,
    getActiveSourceList,
    getVisibleAttentions,
    getDisplayedAttentionId,
    findAttentionById,
    replaceAttention,
    applyCachedDataToAttention,
    patchAttentionMeta,
    applyFullAttention,
    markDocsHydrated,
    setDetailLoadingState,
    computeDateRange,
    applyPreferences,
    serializePreferences,
  };
}
