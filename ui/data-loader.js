/**
 * Purely injectable encounter data loader:
 * - SWR RAM session-cache hit (<50ms) + 7-day incremental revalidation
 * - Full my-attentions fetch
 * - Per-patient full-history fetch
 * - Deduplicated attention detail fetch
 * Zero direct Chrome/DOM dependencies — 100% unit-testable in Node.
 */
import { debounce } from "./dom.js";

const DEFAULT_REVALIDATE_RECENT_DAYS = 7;

/**
 * @import { SanitizedSession } from "../lib/clinical/types.js"
 * @import { StoreAttention, ClinicalDomainApi, ActivePatientOnScreen } from "./store-reconcilers.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} DataLoaderStore
 * @typedef {ReturnType<typeof import("./session-cache.js").createSessionCache>} DataLoaderSessionCache
 * @typedef {ReturnType<typeof import("./encrypted-vault.js").createEncryptedVault>} DataLoaderVault
 * @typedef {ReturnType<typeof import("./hydrator.js").createHydrator>} DataLoaderHydrator
 * @typedef {{
 *   ok?: boolean, code?: string, error?: string,
 *   session?: SanitizedSession | null, activePatient?: ActivePatientOnScreen,
 *   idUsuario?: number, attentions?: Array<Record<string, unknown>>, appointments?: Array<Record<string, unknown>>,
 *   openFallbacks?: Array<{ idCita?: number, fullAttention?: Record<string, unknown> | null, detail?: Record<string, unknown> | null }>,
 *   detail?: Record<string, unknown> | null, fullAttention?: Record<string, unknown> | null,
 *   hitCap?: boolean, partial?: boolean,
 *   patient?: { idUsuario?: number, rutRaw?: string, patientName?: string, birthDateRaw?: string, edadExacta?: string, sexLabel?: string } | null,
 * }} DataLoaderBridgeResponse
 * @param {{
 *   store: DataLoaderStore,
 *   clinical: ClinicalDomainApi,
 *   callBridge: (msg: Record<string, unknown>) => Promise<DataLoaderBridgeResponse | null | undefined>,
 *   sessionCache: DataLoaderSessionCache,
 *   encryptedVault?: DataLoaderVault | null,
 *   hydrator: DataLoaderHydrator,
 *   showWorkspace: () => void,
 *   showToast: (msg: string) => void,
 *   onSessionLost: (msg?: string) => void,
 *   onRowUpdated: (att: StoreAttention) => void,
 *   onRenderDetail: (opts?: { deferIfMenuOpen?: boolean }) => void,
 *   setRefreshing: (spinning: boolean) => void,
 *   syncCustomDateInputs: (fromInput: string, toInput: string) => void,
 *   onRutLookupState?: (status: { loading: boolean, error?: string }) => void,
 *   revalidateRecentDays?: number,
 * }} opts
 */
export function createDataLoader({
  store,
  clinical,
  callBridge,
  sessionCache,
  encryptedVault = null,
  hydrator,
  showWorkspace,
  showToast,
  onSessionLost,
  onRowUpdated,
  onRenderDetail,
  setRefreshing,
  syncCustomDateInputs,
  onRutLookupState = () => {},
  revalidateRecentDays = DEFAULT_REVALIDATE_RECENT_DAYS,
}) {
  const { state, myGate, patientGate } = store;
  const { ACTIONS, ERROR_CODES } = clinical;

  /** @type {Map<number, Promise<void>>} Local request deduplication map for detail fetches (not UI state). */
  const detailInFlight = new Map();
  /** @type {{ datePresetDays: number, fromDate: string, toDate: string }|null} */
  let activeMyRange = null;

  function resetTransientState() {
    detailInFlight.clear();
    activeMyRange = null;
  }

  function persistActiveMySessionCache() {
    if (
      !state.session?.loggedIn ||
      state.myLoading ||
      !activeMyRange ||
      !state.myAttentions.length ||
      // A list with a known date gap must not become the cached "truth":
      // the next panel open has to refetch the whole range.
      state.myPartial
    ) {
      return;
    }
    sessionCache
      .writeRange({
        session: state.session,
        datePresetDays: activeMyRange.datePresetDays,
        fromDate: activeMyRange.fromDate,
        toDate: activeMyRange.toDate,
        attentions: state.myAttentions,
        rawCount: state.myRawCount,
        hitCap: state.myHitCap,
      })
      .catch(() => {});
  }

  const scheduleSessionCacheSync = debounce(persistActiveMySessionCache, 1200);

  function resolveCurrentMyDateRange() {
    if (state.datePresetDays === -1 && state.customFrom && state.customTo) {
      const f = clinical.parseInputDate(state.customFrom);
      const t = clinical.parseInputDate(state.customTo);
      if (f && t) {
        return {
          fromDate: clinical.formatRayenDateParam(f, false),
          toDate: clinical.formatRayenDateParam(t, true),
        };
      }
    }
    const range = store.computeDateRange(
      state.datePresetDays >= 0 ? state.datePresetDays : 30
    );
    store.setCustomDateInputs(range.fromInput, range.toInput);
    syncCustomDateInputs(range.fromInput, range.toInput);
    return { fromDate: range.fromDate, toDate: range.toDate };
  }

  /** @param {string} fromDate @param {string} toDate */
  function computeIncrementalRevalidationWindow(fromDate, toDate) {
    const fullFromDate = clinical.parseRayenDate(fromDate);
    const fullToDate = clinical.parseRayenDate(toDate);
    if (state.datePresetDays >= 0 && state.datePresetDays <= revalidateRecentDays) {
      return {
        fromDate,
        toDate,
        windowFromTs: fullFromDate ? fullFromDate.getTime() : 0,
      };
    }
    const recent = store.computeDateRange(revalidateRecentDays);
    const recentFromDate = clinical.parseRayenDate(recent.fromDate);
    if (fullToDate && recentFromDate && fullToDate.getTime() < recentFromDate.getTime()) {
      return null;
    }
    const effectiveFrom =
      fullFromDate && recentFromDate && fullFromDate.getTime() > recentFromDate.getTime()
        ? fromDate
        : recent.fromDate;
    const effDate = clinical.parseRayenDate(effectiveFrom);
    return {
      fromDate: effectiveFrom,
      toDate,
      windowFromTs: effDate ? effDate.getTime() : 0,
    };
  }

  /** @param {StoreAttention[]} [extraTargets] */
  function kickOffPostLoadHydration(extraTargets = []) {
    if (!state.session?.loggedIn) return;
    if (state.icFilter) {
      hydrator.hydrateAllRemaining();
      return;
    }
    if (extraTargets.length > 0) {
      hydrator.enqueueTargets(extraTargets);
    }
    hydrator.hydrateVisible(25);
  }

  /** @param {StoreAttention} att */
  async function hydrateScheduledOpenAttention(att) {
    if (detailInFlight.has(att.id)) {
      return detailInFlight.get(att.id);
    }

    const promise = (async () => {
      /** @type {StoreAttention | null} */
      let promoted = null;
      try {
        store.setDetailLoadingState(att.id, { loading: true, error: "" });
        if (store.getDisplayedAttentionId() === att.id) {
          onRenderDetail({ deferIfMenuOpen: true });
        }

        const baseTs = att.fechaTs > 0 ? att.fechaTs : Date.now();
        const minDate = new Date(baseTs);
        minDate.setDate(minDate.getDate() - 1);
        const todayEnd = new Date();
        todayEnd.setDate(todayEnd.getDate() + 1);
        const lateBound = new Date(baseTs);
        lateBound.setDate(lateBound.getDate() + (clinical.LATE_SAVED_ATTENTION_DAYS || 14));
        const maxDate =
          todayEnd.getTime() < lateBound.getTime() && todayEnd.getTime() > baseTs
            ? todayEnd
            : lateBound;

        const res = await callBridge({
          action: ACTIONS.HYDRATE_PATIENT_ATTENTIONS,
          idUsuario: att.idUsuario || 0,
          attentionId: 0,
          idCita: att.idCita || 0,
          rutRaw: att.rutRaw || "",
          fechaRaw: att.fechaRaw || "",
          fromDate: clinical.formatRayenDateParam(minDate, false),
          toDate: clinical.formatRayenDateParam(maxDate, true),
          includeOpenByCita: true,
          scheduledCitaIds: att.idCita > 0 ? [att.idCita] : [],
        });

        if (!res || !res.ok) {
          if (clinical.isSessionLost(res)) {
            onSessionLost(res?.error);
            return;
          }
          store.setDetailLoadingState(att.id, { loading: false, error: "" });
          if (store.getDisplayedAttentionId() === att.id) {
            onRenderDetail({ deferIfMenuOpen: true });
          }
          return;
        }

        const resolvedUid = Number(res.idUsuario || att.idUsuario || 0);
        const latest = store.findAttentionById(att.id) || att;
        const returned = Array.isArray(res.attentions) ? res.attentions : [];
        const matchedRaw = returned.find((rawItem) =>
          clinical.matchesScheduledOpenRecord(latest, rawItem, state.session?.fnpId)
        );
        if (matchedRaw) {
          promoted = store.promoteScheduledAttention(latest.id, matchedRaw, resolvedUid);
        } else if (Array.isArray(res.openFallbacks) && res.openFallbacks.length) {
          const fb =
            res.openFallbacks.find(
              (item) =>
                latest.idCita > 0 &&
                Number(item?.idCita || item?.fullAttention?.IdCita || 0) === latest.idCita
            ) || res.openFallbacks[0];
          if (fb?.fullAttention) {
            promoted = store.promoteScheduledAttention(
              latest.id,
              fb.fullAttention,
              resolvedUid,
              fb.detail || null
            );
          }
        }

        if (promoted) {
          onRowUpdated(promoted);
          if (state.mode === "mine") scheduleSessionCacheSync();
        } else {
          const marked = store.markDocsHydrated(latest.id, resolvedUid) || latest;
          store.setDetailLoadingState(marked.id, { loading: false, error: "" });
          if (store.getDisplayedAttentionId() === marked.id) {
            onRenderDetail({ deferIfMenuOpen: true });
          }
        }
      } catch {
        store.setDetailLoadingState(att.id, { loading: false, error: "" });
        if (store.getDisplayedAttentionId() === att.id) {
          onRenderDetail({ deferIfMenuOpen: true });
        }
      } finally {
        detailInFlight.delete(att.id);
      }

      if (promoted && !promoted.detailLoaded) {
        await ensureAttentionDetail(promoted);
      }
    })();

    detailInFlight.set(att.id, promise);
    return promise;
  }

  /** @param {StoreAttention | null | undefined} att */
  async function ensureAttentionDetail(att) {
    if (
      att &&
      typeof clinical.isHydratableScheduledOpen === "function" &&
      clinical.isHydratableScheduledOpen(att) &&
      !att.docsHydrated
    ) {
      return hydrateScheduledOpenAttention(att);
    }

    if (
      !att ||
      !(att.id > 0) ||
      att.isScheduledOnly ||
      (att.detailLoaded && att.docsHydrated) ||
      att.flags.esIntegracion ||
      att.flags.esVacuna
    ) {
      return;
    }

    if (state.detailCache.has(att.id) && (att.docsHydrated || state.fullAttCache.has(att.id))) {
      const merged = store.applyCachedDataToAttention(att);
      store.replaceAttention(merged);
      if (merged) onRowUpdated(merged);
      if (store.getDisplayedAttentionId() === att.id) onRenderDetail();
      return;
    }

    if (detailInFlight.has(att.id)) {
      return detailInFlight.get(att.id);
    }

    const promise = (async () => {
      try {
        let activeAtt = store.findAttentionById(att.id) || att;

        // Local AES-GCM encrypted delta-vault hit for proven closed encounters (0 HTTP calls)
        if (encryptedVault && state.session?.loggedIn) {
          const vaultHit = await encryptedVault
            .getClosedEncounter(state.session, activeAtt)
            .catch(() => null);
          if (vaultHit) {
            const latest = store.findAttentionById(att.id) || activeAtt;
            if (vaultHit.detail && (latest.docsHydrated || vaultHit.fullAttention)) {
              const merged = store.applyDetailResponse(latest.id, {
                detail: vaultHit.detail,
                fullAttention: vaultHit.fullAttention || null,
                idUsuario: vaultHit.idUsuario || latest.idUsuario || 0,
              });
              if (merged) {
                onRowUpdated(merged);
                if (store.getDisplayedAttentionId() === merged.id) {
                  onRenderDetail({ deferIfMenuOpen: true });
                }
                if (state.mode === "mine") scheduleSessionCacheSync();
              }
              return;
            }
            if (vaultHit.fullAttention && !latest.docsHydrated) {
              const hydrated = store.applyFullAttention(
                latest.id,
                vaultHit.fullAttention,
                vaultHit.idUsuario || latest.idUsuario || 0
              );
              if (hydrated) {
                activeAtt = hydrated;
                onRowUpdated(hydrated);
              }
            }
          }
        }

        store.setDetailLoadingState(activeAtt.id, { loading: true, error: "" });
        if (store.getDisplayedAttentionId() === activeAtt.id) {
          onRenderDetail({ deferIfMenuOpen: true });
        }

        const res = await callBridge({
          action: ACTIONS.FETCH_ATTENTION_DETAIL,
          attentionId: activeAtt.id,
          idCita: activeAtt.idCita,
          idUsuario: activeAtt.idUsuario,
          fechaRaw: activeAtt.fechaRaw,
          skipFullHydrate: Boolean(activeAtt.docsHydrated),
        });

        const current = store.findAttentionById(att.id) || activeAtt;
        if (!res || !res.ok) {
          if (clinical.isSessionLost(res)) {
            onSessionLost(res?.error);
            return;
          }
          store.setDetailLoadingState(current.id, {
            loading: false,
            error: (res && res.error) || "No se pudo cargar el detalle complementario.",
          });
          if (store.getDisplayedAttentionId() === current.id) {
            onRenderDetail({ deferIfMenuOpen: true });
          }
          return;
        }

        const merged = store.applyDetailResponse(current.id, {
          detail: res.detail,
          fullAttention: res.fullAttention,
          idUsuario: res.idUsuario || 0,
        });
        if (merged) {
          onRowUpdated(merged);
          if (store.getDisplayedAttentionId() === merged.id) {
            onRenderDetail({ deferIfMenuOpen: true });
          }
          if (state.mode === "mine") scheduleSessionCacheSync();
          if (encryptedVault && state.session?.loggedIn) {
            encryptedVault
              .putClosedEncounter(state.session, merged, {
                detail: res.detail || null,
                fullAttention: res.fullAttention || null,
                idUsuario: res.idUsuario || merged.idUsuario || 0,
              })
              .catch(() => {});
          }
        }
      } catch (err) {
        store.setDetailLoadingState(att.id, {
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
        if (store.getDisplayedAttentionId() === att.id) {
          onRenderDetail({ deferIfMenuOpen: true });
        }
      } finally {
        detailInFlight.delete(att.id);
      }
    })();

    detailInFlight.set(att.id, promise);
    return promise;
  }

  async function loadMyAttentions({ forceFull = false } = {}) {
    hydrator.cancel();
    activeMyRange = null;
    const reqToken = myGate.next();
    const { fromDate, toDate } = resolveCurrentMyDateRange();
    const rangeMeta = { datePresetDays: state.datePresetDays, fromDate, toDate };

    // 1. Instant RAM session-cache hit (< 50 ms) + silent incremental revalidation
    if (!forceFull && state.session?.loggedIn) {
      const cached = await sessionCache.readRange({
        session: state.session,
        ...rangeMeta,
      });
      if (!myGate.isCurrent(reqToken)) return;

      if (cached) {
        showWorkspace();
        store.applyCachedMyAttentions({
          session: state.session,
          activePatient: state.activePatientOnScreen,
          cachedAttentions: cached.attentions,
          rawCount: cached.rawCount,
          hitCap: cached.hitCap,
        });
        activeMyRange = rangeMeta;

        const reval = computeIncrementalRevalidationWindow(fromDate, toDate);
        if (!reval) {
          const openTargets = store.resetHydrationForOpenAttentions();
          kickOffPostLoadHydration(openTargets);
          return;
        }

        setRefreshing(true);
        try {
          const res = await callBridge({
            action: ACTIONS.FETCH_MY_ATTENTIONS,
            fromDate: reval.fromDate,
            toDate: reval.toDate,
          });
          if (!myGate.isCurrent(reqToken)) return;

          if (!res || !res.ok) {
            if (res && res.code === ERROR_CODES.ABORTED) return;
            if (clinical.isSessionLost(res)) {
              onSessionLost(res?.error);
              return;
            }
            store.setMyStale(true);
            showToast("Mostrando caché de sesión · No se pudo actualizar recientes");
            return;
          }

          store.mergeRecentMyAttentionsResult({
            session: res.session,
            activePatient: res.activePatient,
            rawAttentions: res.attentions || [],
            rawAppointments: res.appointments,
            hitCap: res.hitCap,
            partial: res.partial,
            windowFromTs: reval.windowFromTs,
          });
          const openTargets = store.resetHydrationForOpenAttentions();
          persistActiveMySessionCache();
          kickOffPostLoadHydration(openTargets);
        } catch {
          if (myGate.isCurrent(reqToken)) {
            store.setMyStale(true);
            showToast("Mostrando caché de sesión · Error temporal al revalidar");
          }
        } finally {
          if (myGate.isCurrent(reqToken)) {
            setRefreshing(false);
          }
        }
        return;
      }
    }

    // 2. Full fetch (cache miss or explicit Refresh button)
    setRefreshing(true);
    store.beginLoadMyAttentions();

    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_MY_ATTENTIONS,
        fromDate,
        toDate,
      });

      if (!myGate.isCurrent(reqToken)) return;

      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.ABORTED) return;
        if (clinical.isSessionLost(res)) {
          onSessionLost(res?.error);
          return;
        }
        store.setMyError((res && res.error) || "Error al consultar atenciones.");
        return;
      }

      showWorkspace();
      store.applyMyAttentionsResult({
        session: res.session || null,
        activePatient: res.activePatient,
        rawAttentions: res.attentions || [],
        rawAppointments: res.appointments,
        hitCap: res.hitCap,
        partial: res.partial,
      });
      activeMyRange = rangeMeta;
    } catch (err) {
      if (!myGate.isCurrent(reqToken)) return;
      store.setMyError(`Error inesperado: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (myGate.isCurrent(reqToken)) {
        setRefreshing(false);
        store.finishLoadMyAttentions();
        persistActiveMySessionCache();
        kickOffPostLoadHydration();
      }
    }
  }

  async function loadPatientHistory() {
    if (!state.patientContext) return;
    const reqToken = patientGate.next();
    store.beginLoadPatientHistory();

    const range = store.computeDateRange(state.patientHistoryRangeDays || 365);

    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_PATIENT_HISTORY,
        idUsuario: state.patientContext.idUsuario,
        attentionId: state.patientContext.attentionId > 0 ? state.patientContext.attentionId : 0,
        idCita: state.patientContext.idCita,
        rutRaw: state.patientContext.rutRaw,
        fromDate: range.fromDate,
        toDate: range.toDate,
      });

      if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") return;

      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.ABORTED) return;
        if (clinical.isSessionLost(res)) {
          onSessionLost(res?.error);
          return;
        }
        store.setPatientError(
          (res && res.error) || "No se pudo cargar el historial del paciente."
        );
        return;
      }

      store.applyPatientHistoryResult({
        idUsuario: res.idUsuario || 0,
        rawAttentions: res.attentions || [],
        hitCap: res.hitCap,
        partial: res.partial,
      });

      const current = store.findAttentionById(state.pinnedId);
      if (current) ensureAttentionDetail(current);
    } catch (err) {
      if (!patientGate.isCurrent(reqToken)) return;
      store.setPatientError(err instanceof Error ? err.message : String(err));
    } finally {
      if (patientGate.isCurrent(reqToken)) {
        store.finishLoadPatientHistory();
      }
    }
  }

  /** @param {string} rawQuery */
  async function lookupPatientByRut(rawQuery) {
    const rutRaw = clinical.normalizeRut(rawQuery);
    if (!/^\d{6,8}[0-9K]$/.test(rutRaw)) {
      const msg = "Ingresa un RUN válido (ej: 12.345.678-9).";
      onRutLookupState({ loading: false, error: msg });
      showToast(msg);
      return { ok: false, error: msg };
    }

    onRutLookupState({ loading: true, error: "" });
    try {
      const res = await callBridge({
        action: ACTIONS.LOOKUP_PATIENT_BY_RUT,
        rutRaw,
      });

      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.ABORTED) {
          onRutLookupState({ loading: false, error: "" });
          return { ok: false, aborted: true };
        }
        if (clinical.isSessionLost(res)) {
          onRutLookupState({ loading: false, error: "" });
          onSessionLost(res?.error);
          return { ok: false, error: res?.error };
        }
        const errMsg =
          (res && res.error) ||
          `No se encontró ningún paciente en Eloísa con el RUN ${clinical.formatRut(rutRaw)}.`;
        onRutLookupState({ loading: false, error: errMsg });
        showToast(errMsg);
        return { ok: false, error: errMsg };
      }

      const p = res.patient || {};
      const finalRutRaw = p.rutRaw || rutRaw;
      const birthDateRaw = clinical.cleanText(p.birthDateRaw);
      const patientCtx = {
        id: 0,
        idCita: 0,
        idUsuario: Number(p.idUsuario || 0),
        patientName:
          clinical.cleanText(p.patientName) || `RUN ${clinical.formatRut(finalRutRaw)}`,
        rutRaw: finalRutRaw,
        rutFormatted: clinical.formatRut(finalRutRaw),
        birthDateRaw,
        birthDateDisplay: clinical.formatDisplayDate(birthDateRaw),
        ageText: clinical.calculateAgeText(birthDateRaw, "", p.edadExacta),
        sexLabel: clinical.cleanText(p.sexLabel),
      };

      onRutLookupState({ loading: false, error: "" });
      hydrator.cancel();
      showWorkspace();
      store.enterPatientHistory(/** @type {StoreAttention} */ (/** @type {unknown} */ (patientCtx)));
      await loadPatientHistory();
      return { ok: true, patient: patientCtx };
    } catch (err) {
      const errMsg = `No se pudo buscar el RUN: ${err instanceof Error ? err.message : String(err)}`;
      onRutLookupState({ loading: false, error: errMsg });
      showToast(errMsg);
      return { ok: false, error: errMsg };
    }
  }

  function getActiveRangeBounds() {
    if (!activeMyRange) return { rangeFromTs: 0, rangeToTs: Infinity };
    const f = clinical.parseRayenDate(activeMyRange.fromDate);
    const t = clinical.parseRayenDate(activeMyRange.toDate);
    return {
      rangeFromTs: f ? f.getTime() : 0,
      rangeToTs: t ? t.getTime() : Infinity,
    };
  }

  return {
    resetTransientState,
    persistActiveMySessionCache,
    scheduleSessionCacheSync,
    getActiveRangeBounds,
    ensureAttentionDetail,
    loadMyAttentions,
    loadPatientHistory,
    lookupPatientByRut,
  };
}
