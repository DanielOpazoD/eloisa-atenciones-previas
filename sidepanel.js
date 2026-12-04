/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
import { debounce, copyTextToClipboard } from "./ui/dom.js";
import {
  callEloisaBridge,
  openOrFocusEloisaTab,
  loadStoredValue,
  saveStoredValue,
  loadSessionValue,
  saveSessionValue,
  clearSessionStorage,
  subscribeSessionBroadcast,
} from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import { createListView } from "./ui/list-view.js";
import { createDetailView } from "./ui/detail-view.js";
import { createFilterBar } from "./ui/filter-bar.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { createPrintController } from "./ui/print-document.js";
import { createSessionCache } from "./ui/session-cache.js";
import { createHydrator } from "./ui/hydrator.js";
import {
  setupInactivityPrivacy,
  bindSplitResize,
  bindKeyboardShortcuts,
} from "./ui/shortcuts.js";

const { ACTIONS, ERROR_CODES } = C;
const { LruCache, RequestGate } = window.EloisaReliability;

const HOVER_DELAY_MS = 160;
const INACTIVITY_PRIVACY_MS = 10 * 60 * 1000;
const REVALIDATE_RECENT_DAYS = 7;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state, myGate, patientGate } = store;

const sessionCache = createSessionCache({
  load: loadSessionValue,
  save: saveSessionValue,
  clear: clearSessionStorage,
  clinical: C,
});

/** Local request deduplication map for detail fetches (not UI state). */
const detailInFlight = new Map();
/** @type {{ datePresetDays: number, fromDate: string, toDate: string }|null} */
let activeMyRange = null;
let isConnecting = false;

/** @type {ReturnType<typeof setTimeout>|null} */
let hoverTimer = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;
/** @type {ReturnType<typeof setInterval>|null} */
let activePatientPollTimer = null;

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  btnHoverToggle: $("btnHoverToggle"),
  btnToggleExpand: $("btnToggleExpand"),
  expandGlyph: $("expandGlyph"),
  btnPrivacy: $("btnPrivacy"),
  btnRefresh: $("btnRefresh"),

  activePatientBar: $("activePatientBar"),
  activePatientText: $("activePatientText"),
  btnFilterActivePatient: $("btnFilterActivePatient"),
  btnDismissActivePatient: $("btnDismissActivePatient"),

  patientHistoryBar: $("patientHistoryBar"),
  btnBackToMine: $("btnBackToMine"),
  drilldownPatientName: $("drilldownPatientName"),
  drilldownPatientSub: $("drilldownPatientSub"),
  btnHistoryTimeline: $("btnHistoryTimeline"),
  btnHistoryOnlyMine: $("btnHistoryOnlyMine"),
  selectPatientRange: $("selectPatientRange"),

  filtersSection: $("filtersSection"),
  searchInput: $("searchInput"),
  btnClearSearch: $("btnClearSearch"),
  selectDatePreset: $("selectDatePreset"),
  btnToggleOptions: $("btnToggleOptions"),
  filterActiveDot: $("filterActiveDot"),
  activeFiltersStrip: $("activeFiltersStrip"),
  optionsDrawer: $("optionsDrawer"),
  customDateRow: $("customDateRow"),
  inputFromDate: $("inputFromDate"),
  inputToDate: $("inputToDate"),
  btnApplyDates: $("btnApplyDates"),
  viewModeGroup: $("viewModeGroup"),
  btnViewChrono: $("btnViewChrono"),
  btnViewPatients: $("btnViewPatients"),
  btnClearFilters: $("btnClearFilters"),
  selectAttentionType: $("selectAttentionType"),
  selectIcFilter: $("selectIcFilter"),
  icHydrationHint: $("icHydrationHint"),
  resultCount: $("resultCount"),

  gateView: $("gateView"),
  gateIcon: $("gateIcon"),
  gateTitle: $("gateTitle"),
  gateMessage: $("gateMessage"),
  btnOpenEloisa: $("btnOpenEloisa"),
  btnRetryConnect: $("btnRetryConnect"),

  workspace: $("workspace"),
  listPane: $("listPane"),
  listLoading: $("listLoading"),
  listLoadingText: $("listLoadingText"),
  listCapWarning: $("listCapWarning"),
  listError: $("listError"),
  attentionList: $("attentionList"),
  splitHandle: $("splitHandle"),

  detailPane: $("detailPane"),
  detailEmpty: $("detailEmpty"),
  detailContentWrap: $("detailContentWrap"),
  detailBody: $("detailBody"),

  privacyBanner: $("privacyBanner"),
  btnDisablePrivacy: $("btnDisablePrivacy"),
  toast: $("toast"),

  pdfModal: $("pdfModal"),
  pdfModalTitle: $("pdfModalTitle"),
  pdfDocTabs: $("pdfDocTabs"),
  pdfLoading: $("pdfLoading"),
  pdfError: $("pdfError"),
  pdfFrame: $("pdfFrame"),
  btnPdfPrint: $("btnPdfPrint"),
  btnPdfDownload: $("btnPdfDownload"),
  btnPdfNewTab: $("btnPdfNewTab"),
  btnPdfClose: $("btnPdfClose"),
};

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.classList.remove("hidden");
  if (toastTimer != null) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add("hidden"), 2000);
}

async function copyWithToast(text, successMsg) {
  await copyTextToClipboard(text);
  showToast(successMsg);
}

const pdfViewer = createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge: callEloisaBridge,
  onSessionExpired: (msg) => handleSessionLost(msg),
  showToast,
});

const listView = createListView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onPin: handleTogglePin,
    onExpand: handleExpandAttention,
    onHover: scheduleHoverPreview,
    onLeave: cancelHoverPreview,
    onOpenDocGroup: handleListDocIconClick,
    onTogglePatientGroup: (key) => store.togglePatientGroup(key),
  },
});

const filterBar = createFilterBar({ dom, store });

const printController = createPrintController({
  store,
  pdfViewer,
  callBridge: callEloisaBridge,
  clinical: C,
  onSessionExpired: (msg) => handleSessionLost(msg),
});

const detailView = createDetailView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onCopy: copyWithToast,
    onOpenHistory: openPatientFullHistory,
    onPrintOption: printController.handlePrintOption,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onSelectFromTimeline: (att) => {
      store.selectFromTimeline(att.id);
      ensureAttentionDetail(att);
    },
  },
});

function getViewportAttentionIds() {
  const listRect = dom.attentionList.getBoundingClientRect();
  if (!(listRect.height > 0)) return [];
  const ids = [];
  const cards = dom.attentionList.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    if (r.bottom >= listRect.top - 120 && r.top <= listRect.bottom + 240) {
      ids.push(Number(/** @type {HTMLElement} */ (card).dataset.id));
    }
  }
  return ids;
}

function persistActiveMySessionCache() {
  if (
    !state.session?.loggedIn ||
    state.myLoading ||
    !activeMyRange ||
    !state.myAttentions.length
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

const refreshFiltersAfterHydration = debounce(() => {
  filterBar.sync();
  if (state.icFilter) {
    listView.render();
  }
}, 240);

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  getViewportAttentionIds,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    if (store.getDisplayedAttentionId() === att.id) {
      detailView.render({ deferIfMenuOpen: true });
    }
    refreshFiltersAfterHydration();
    scheduleSessionCacheSync();
  },
  onProgress: (progress) => filterBar.updateHydrationHint(progress),
  onSessionExpired: (msg) => handleSessionLost(msg),
  maxConcurrency: 3,
});

const inactivityPrivacy = setupInactivityPrivacy({
  isActiveSession: () => Boolean(state.session?.loggedIn),
  isPrivacyOn: () => state.privacyMode,
  inactivityMs: INACTIVITY_PRIVACY_MS,
  onActivate: () => store.setPrivacyMode(true),
});

function applySplitRatio() {
  const isWide = window.innerWidth >= 520;
  if (isWide) {
    dom.listPane.style.height = "";
    dom.listPane.style.width = `${Math.round(state.splitRatio * 100)}%`;
  } else {
    dom.listPane.style.width = "";
    dom.listPane.style.height = `${Math.round(state.splitRatio * 100)}%`;
  }
}

function updateHeaderUI() {
  dom.sessionSubtitle.textContent =
    state.session && state.session.loggedIn
      ? `${state.session.doctorName} · ${state.session.nodeName}`
      : "Sin sesión activa en Eloísa";

  dom.btnHoverToggle.setAttribute("aria-pressed", String(state.hoverPreviewEnabled));
  dom.btnHoverToggle.title = state.hoverPreviewEnabled
    ? "Vista previa al pasar el cursor: ACTIVADA (clic para desactivar)"
    : "Vista previa al pasar el cursor: DESACTIVADA (clic para activar)";

  dom.btnPrivacy.setAttribute("aria-pressed", String(state.privacyMode));
  dom.app.classList.toggle("privacy-active", state.privacyMode);
  dom.privacyBanner.classList.toggle("hidden", !state.privacyMode);

  dom.btnViewChrono.classList.toggle("active", state.viewMode === "chrono");
  dom.btnViewChrono.setAttribute("aria-pressed", String(state.viewMode === "chrono"));
  dom.btnViewPatients.classList.toggle("active", state.viewMode === "patients");
  dom.btnViewPatients.setAttribute("aria-pressed", String(state.viewMode === "patients"));

  dom.btnHistoryOnlyMine.setAttribute("aria-pressed", String(state.patientHistoryOnlyMine));
  const isTimeline = state.mode === "patientHistory" && state.patientHistoryView === "timeline";
  dom.btnHistoryTimeline.setAttribute("aria-pressed", String(isTimeline));

  const expandReader = state.readerExpanded || isTimeline;
  dom.workspace.classList.toggle("reader-expanded", expandReader);
  dom.btnToggleExpand.classList.toggle("hidden", isTimeline);
  dom.btnToggleExpand.setAttribute("aria-pressed", String(state.readerExpanded));
  if (dom.expandGlyph) {
    dom.expandGlyph.textContent = state.readerExpanded ? "⤡" : "⤢";
  }
  dom.btnToggleExpand.title = state.readerExpanded
    ? "Volver a vista dividida"
    : "Ampliar visor clínico a pantalla completa";

  const ap = state.activePatientOnScreen;
  if (
    state.session?.loggedIn &&
    state.mode === "mine" &&
    ap &&
    (ap.rutRaw || ap.name) &&
    !state.activePatientDismissed
  ) {
    const label = [ap.name, ap.rutRaw ? C.formatRut(ap.rutRaw) : ""]
      .filter(Boolean)
      .join(" · ");
    dom.activePatientText.textContent = `En Eloísa: ${label}`;
    dom.activePatientText.classList.add("phi");
    dom.activePatientBar.classList.remove("hidden");
  } else {
    dom.activePatientBar.classList.add("hidden");
  }

  const isHistory = state.mode === "patientHistory";
  dom.patientHistoryBar.classList.toggle("hidden", !isHistory);
  dom.selectDatePreset.classList.toggle("hidden", isHistory);
  if (isHistory) dom.customDateRow.classList.add("hidden");
  dom.viewModeGroup.classList.toggle("hidden", isHistory);

  filterBar.sync();
  filterBar.updateHydrationHint(hydrator.getHydrationProgress());

  const hasActiveFilter =
    (!isHistory && state.viewMode === "patients") ||
    Boolean(state.attentionTypeFilter) ||
    Boolean(state.icFilter) ||
    (!isHistory && state.datePresetDays === -1);
  dom.filterActiveDot.classList.toggle("hidden", !hasActiveFilter);

  if (isHistory && state.patientContext) {
    dom.drilldownPatientName.textContent = state.patientContext.patientName;
    dom.drilldownPatientSub.textContent = [
      state.patientContext.rutFormatted ? `RUN ${state.patientContext.rutFormatted}` : "",
      state.patientContext.ageText,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  dom.selectDatePreset.value = String(state.datePresetDays);
  applySplitRatio();
}

// Reactive store subscription: UI slices stay automatically synchronized
store.subscribe((slices) => {
  if (slices.has("header")) updateHeaderUI();
  else if (slices.has("split")) applySplitRatio();

  if (slices.has("list")) listView.render();
  else if (slices.has("selection")) listView.syncSelection();

  if (slices.has("detail")) detailView.render();
  if (slices.has("prefs")) saveStoredValue(PREFS_KEY, store.serializePreferences());
});

function showGate({ icon, title, message, showOpenBtn = true }) {
  dom.gateIcon.textContent = icon;
  dom.gateTitle.textContent = title;
  dom.gateMessage.textContent = message;
  dom.btnOpenEloisa.classList.toggle("hidden", !showOpenBtn);
  dom.gateView.classList.remove("hidden");
  dom.workspace.classList.add("hidden");
  dom.filtersSection.classList.add("hidden");
  dom.patientHistoryBar.classList.add("hidden");
  dom.activePatientBar.classList.add("hidden");
}

function showWorkspace() {
  dom.gateView.classList.add("hidden");
  dom.workspace.classList.remove("hidden");
  dom.filtersSection.classList.remove("hidden");
}

function handleListDocIconClick(att, docs) {
  if (!att || !docs || !docs.length) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.pinAttention(att.id);
  ensureAttentionDetail(att);
  pdfViewer.openDocs(docs, 0);
}

async function ensureAttentionDetail(att) {
  if (
    !att ||
    !att.id ||
    (att.detailLoaded && att.docsHydrated) ||
    att.flags.esIntegracion ||
    att.flags.esVacuna
  ) {
    return;
  }

  if (state.detailCache.has(att.id) && (att.docsHydrated || state.fullAttCache.has(att.id))) {
    const merged = store.applyCachedDataToAttention(att);
    store.replaceAttention(merged);
    listView.updateRow(merged);
    if (store.getDisplayedAttentionId() === att.id) detailView.render();
    return;
  }

  if (detailInFlight.has(att.id)) {
    return detailInFlight.get(att.id);
  }

  store.setDetailLoadingState(att.id, { loading: true, error: "" });
  if (store.getDisplayedAttentionId() === att.id) {
    detailView.render({ deferIfMenuOpen: true });
  }

  const promise = (async () => {
    try {
      const res = await callEloisaBridge({
        action: ACTIONS.FETCH_ATTENTION_DETAIL,
        attentionId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario,
        fechaRaw: att.fechaRaw,
        skipFullHydrate: Boolean(att.docsHydrated),
      });

      const current = store.findAttentionById(att.id) || att;
      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
          handleSessionLost(res.error);
          return;
        }
        store.setDetailLoadingState(current.id, {
          loading: false,
          error: (res && res.error) || "No se pudo cargar el detalle complementario.",
        });
        if (store.getDisplayedAttentionId() === current.id) {
          detailView.render({ deferIfMenuOpen: true });
        }
        return;
      }

      const merged = store.applyDetailResponse(current.id, {
        detail: res.detail,
        fullAttention: res.fullAttention,
        idUsuario: res.idUsuario || 0,
      });
      if (merged) {
        listView.updateRow(merged);
        if (store.getDisplayedAttentionId() === merged.id) {
          detailView.render({ deferIfMenuOpen: true });
        }
        if (state.mode === "mine") scheduleSessionCacheSync();
      }
    } catch (err) {
      store.setDetailLoadingState(att.id, {
        loading: false,
        error: String(err && err.message ? err.message : err),
      });
      if (store.getDisplayedAttentionId() === att.id) {
        detailView.render({ deferIfMenuOpen: true });
      }
    } finally {
      detailInFlight.delete(att.id);
    }
  })();

  detailInFlight.set(att.id, promise);
  return promise;
}

function handleSessionLost(message) {
  hydrator.cancel();
  detailInFlight.clear();
  activeMyRange = null;
  sessionCache.purge().catch(() => {});
  pdfViewer.clearCache();
  store.resetForLoggedOut();
  showGate({
    icon: "🔐",
    title: "Sesión de Eloísa no activa",
    message:
      message ||
      "Inicia sesión en clinicohangaroa.eloisa.cl/main para cargar tus atenciones previas.",
    showOpenBtn: true,
  });
}

function resolveCurrentMyDateRange() {
  if (state.datePresetDays === -1 && state.customFrom && state.customTo) {
    const f = C.parseInputDate(state.customFrom);
    const t = C.parseInputDate(state.customTo);
    if (f && t) {
      return {
        fromDate: C.formatRayenDateParam(f, false),
        toDate: C.formatRayenDateParam(t, true),
      };
    }
  }
  const range = store.computeDateRange(
    state.datePresetDays >= 0 ? state.datePresetDays : 30
  );
  store.setCustomDateInputs(range.fromInput, range.toInput);
  dom.inputFromDate.value = range.fromInput;
  dom.inputToDate.value = range.toInput;
  return { fromDate: range.fromDate, toDate: range.toDate };
}

function computeIncrementalRevalidationWindow(fromDate, toDate) {
  const fullFromDate = C.parseRayenDate(fromDate);
  const fullToDate = C.parseRayenDate(toDate);
  if (state.datePresetDays >= 0 && state.datePresetDays <= REVALIDATE_RECENT_DAYS) {
    return {
      fromDate,
      toDate,
      windowFromTs: fullFromDate ? fullFromDate.getTime() : 0,
    };
  }
  const recent = store.computeDateRange(REVALIDATE_RECENT_DAYS);
  const recentFromDate = C.parseRayenDate(recent.fromDate);
  if (fullToDate && recentFromDate && fullToDate.getTime() < recentFromDate.getTime()) {
    // Purely historical closed custom date range — no recent overlap to revalidate
    return null;
  }
  const effectiveFrom =
    fullFromDate && recentFromDate && fullFromDate.getTime() > recentFromDate.getTime()
      ? fromDate
      : recent.fromDate;
  const effDate = C.parseRayenDate(effectiveFrom);
  return {
    fromDate: effectiveFrom,
    toDate,
    windowFromTs: effDate ? effDate.getTime() : 0,
  };
}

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

      dom.btnRefresh.classList.add("spinning");
      try {
        const res = await callEloisaBridge({
          action: ACTIONS.FETCH_MY_ATTENTIONS,
          fromDate: reval.fromDate,
          toDate: reval.toDate,
        });
        if (!myGate.isCurrent(reqToken)) return;

        if (!res || !res.ok) {
          if (res && res.code === ERROR_CODES.ABORTED) return;
          if (
            res &&
            (res.code === ERROR_CODES.NO_ELOISA_TAB ||
              res.code === ERROR_CODES.NOT_LOGGED_IN ||
              res.code === ERROR_CODES.SESSION_EXPIRED)
          ) {
            handleSessionLost(res.error);
            return;
          }
          showToast("Mostrando caché de sesión · No se pudo actualizar recientes");
          return;
        }

        store.mergeRecentMyAttentionsResult({
          session: res.session,
          activePatient: res.activePatient,
          rawAttentions: res.attentions,
          hitCap: res.hitCap,
          windowFromTs: reval.windowFromTs,
        });
        const openTargets = store.resetHydrationForOpenAttentions();
        persistActiveMySessionCache();
        kickOffPostLoadHydration(openTargets);
      } catch {
        if (myGate.isCurrent(reqToken)) {
          showToast("Mostrando caché de sesión · Error temporal al revalidar");
        }
      } finally {
        if (myGate.isCurrent(reqToken)) {
          dom.btnRefresh.classList.remove("spinning");
        }
      }
      return;
    }
  }

  // 2. Full fetch (cache miss or explicit Refresh button)
  dom.btnRefresh.classList.add("spinning");
  store.beginLoadMyAttentions();

  try {
    const res = await callEloisaBridge({
      action: ACTIONS.FETCH_MY_ATTENTIONS,
      fromDate,
      toDate,
    });

    if (!myGate.isCurrent(reqToken)) return;

    if (!res || !res.ok) {
      if (res && res.code === ERROR_CODES.ABORTED) return;
      if (
        res &&
        (res.code === ERROR_CODES.NO_ELOISA_TAB ||
          res.code === ERROR_CODES.NOT_LOGGED_IN ||
          res.code === ERROR_CODES.SESSION_EXPIRED)
      ) {
        handleSessionLost(res.error);
        return;
      }
      store.setMyError((res && res.error) || "Error al consultar atenciones.");
      return;
    }

    showWorkspace();
    store.applyMyAttentionsResult({
      session: res.session,
      activePatient: res.activePatient,
      rawAttentions: res.attentions,
      hitCap: res.hitCap,
    });
    activeMyRange = rangeMeta;
  } catch (err) {
    if (!myGate.isCurrent(reqToken)) return;
    store.setMyError(`Error inesperado: ${err && err.message ? err.message : err}`);
  } finally {
    if (myGate.isCurrent(reqToken)) {
      dom.btnRefresh.classList.remove("spinning");
      store.finishLoadMyAttentions();
      persistActiveMySessionCache();
      kickOffPostLoadHydration();
    }
  }
}

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  dom.searchInput.value = "";
  dom.btnClearSearch.classList.add("hidden");
  store.enterPatientHistory(att);
  await loadPatientHistory();
}

async function loadPatientHistory() {
  if (!state.patientContext) return;
  const reqToken = patientGate.next();
  store.beginLoadPatientHistory();

  const range = store.computeDateRange(state.patientHistoryRangeDays || 365);

  try {
    const res = await callEloisaBridge({
      action: ACTIONS.FETCH_PATIENT_HISTORY,
      idUsuario: state.patientContext.idUsuario,
      attentionId: state.patientContext.attentionId,
      idCita: state.patientContext.idCita,
      fromDate: range.fromDate,
      toDate: range.toDate,
    });

    if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") return;

    if (!res || !res.ok) {
      if (res && res.code === ERROR_CODES.ABORTED) return;
      if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
        handleSessionLost(res.error);
        return;
      }
      store.setPatientError(
        (res && res.error) || "No se pudo cargar el historial del paciente."
      );
      return;
    }

    store.applyPatientHistoryResult({
      idUsuario: res.idUsuario || 0,
      rawAttentions: res.attentions,
      hitCap: res.hitCap,
    });

    const current = store.findAttentionById(state.pinnedId);
    if (current) ensureAttentionDetail(current);
  } catch (err) {
    if (!patientGate.isCurrent(reqToken)) return;
    store.setPatientError(String(err && err.message ? err.message : err));
  } finally {
    if (patientGate.isCurrent(reqToken)) {
      store.finishLoadPatientHistory();
    }
  }
}

async function initializeConnection({ silent = false } = {}) {
  if (isConnecting) return;
  isConnecting = true;

  if (!silent) {
    showGate({
      icon: "⏳",
      title: "Conectando con Eloísa…",
      message: "Verificando sesión activa en clinicohangaroa.eloisa.cl/main.",
      showOpenBtn: false,
    });
  }

  try {
    let res = await callEloisaBridge({ action: ACTIONS.GET_SESSION });
    // Single brief retry on initial connect in case Eloísa tab just woke/finished booting
    if (!silent && (!res || !res.ok || !res.session?.loggedIn)) {
      if (res?.code !== ERROR_CODES.NO_ELOISA_TAB) {
        await new Promise((r) => setTimeout(r, 350));
        res = await callEloisaBridge({ action: ACTIONS.GET_SESSION });
      }
    }

    if (!res || !res.ok || !res.session?.loggedIn) {
      if (!silent) {
        handleSessionLost(
          (res && res.error) ||
            "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
        );
      }
      return;
    }

    showWorkspace();
    store.setSession(res.session, res.activePatient || null);
    inactivityPrivacy.reset();
    await loadMyAttentions();
  } catch (err) {
    if (!silent) {
      handleSessionLost(
        `No se pudo conectar con la pestaña de Eloísa (${
          err && err.message ? err.message : err
        }).`
      );
    }
  } finally {
    isConnecting = false;
  }
}

function handleTogglePin(att) {
  if (!att) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.togglePin(att.id);
  ensureAttentionDetail(att);
}

function handleExpandAttention(att) {
  if (!att) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.expandAttention(att.id);
  ensureAttentionDetail(att);
}

function scheduleHoverPreview(att) {
  if (!state.hoverPreviewEnabled || state.pinnedId != null) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (store.setPreviewed(att.id)) {
      ensureAttentionDetail(att);
    }
  }, HOVER_DELAY_MS);
}

function cancelHoverPreview() {
  if (hoverTimer != null) clearTimeout(hoverTimer);
}

function stepSelection(delta) {
  const visible = store.getVisibleAttentions();
  if (!visible.length) return;
  const currentId = store.getDisplayedAttentionId();
  const idx = visible.findIndex((a) => a.id === currentId);
  const nextIdx = Math.max(0, Math.min(visible.length - 1, idx === -1 ? 0 : idx + delta));
  const nextAtt = visible[nextIdx];
  if (!nextAtt) return;
  listView.ensureRendered(nextAtt.id);
  store.pinAttention(nextAtt.id);
  ensureAttentionDetail(nextAtt);
  const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
  if (card) card.scrollIntoView({ block: "nearest" });
}

async function syncActivePatientOnce() {
  if (document.visibilityState !== "visible") return;
  if (!state.session?.loggedIn) {
    await initializeConnection({ silent: true });
    return;
  }
  if (state.mode !== "mine") return;
  try {
    const res = await callEloisaBridge({ action: ACTIONS.GET_ACTIVE_PATIENT });
    if (res && res.ok) {
      store.setActivePatient(res.activePatient || null);
    }
  } catch {
    // Non-critical background sync
  }
}

function bindEvents() {
  dom.btnHoverToggle.addEventListener("click", () => {
    const enabled = store.toggleHoverPreview();
    showToast(
      enabled
        ? "Vista previa al pasar el cursor activada"
        : "Vista previa hover desactivada (solo clic)"
    );
  });

  dom.btnPrivacy.addEventListener("click", () => {
    const isNowPrivate = store.togglePrivacyMode();
    if (!isNowPrivate) inactivityPrivacy.reset();
  });

  dom.btnDisablePrivacy.addEventListener("click", () => {
    store.setPrivacyMode(false);
    inactivityPrivacy.reset();
  });

  dom.btnRefresh.addEventListener("click", () => {
    if (!state.session?.loggedIn) return initializeConnection();
    return state.mode === "patientHistory"
      ? loadPatientHistory()
      : loadMyAttentions({ forceFull: true });
  });

  dom.btnOpenEloisa.addEventListener("click", () => {
    openOrFocusEloisaTab().catch(() => {});
  });

  dom.btnRetryConnect.addEventListener("click", () => initializeConnection());

  dom.btnFilterActivePatient.addEventListener("click", () => {
    const ap = state.activePatientOnScreen;
    if (!ap) return;
    const q = ap.rutRaw ? C.formatRut(ap.rutRaw) : ap.name || "";
    dom.searchInput.value = q;
    dom.btnClearSearch.classList.toggle("hidden", !q);
    store.setSearchQuery(q);
    const first = store.getVisibleAttentions()[0];
    if (first) {
      store.pinAttention(first.id);
      ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient.addEventListener("click", () => store.dismissActivePatient());

  dom.btnBackToMine.addEventListener("click", () => {
    hydrator.cancel();
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    store.exitPatientHistory();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistoryTimeline.addEventListener("click", () => store.togglePatientHistoryView());
  dom.btnHistoryOnlyMine.addEventListener("click", () => store.togglePatientHistoryOnlyMine());

  dom.selectPatientRange.addEventListener("change", () => {
    store.setPatientHistoryRange(Number(dom.selectPatientRange.value) || 365);
    loadPatientHistory();
  });

  const applySearch = debounce(() => {
    store.setSearchQuery(dom.searchInput.value);
    hydrator.hydrateVisible(20);
  }, 110);

  const onListScrollHydrate = debounce(() => {
    hydrator.hydrateVisible(20);
  }, 240);
  dom.attentionList.addEventListener(
    "scroll",
    () => {
      listView.appendMoreIfNearBottom();
      onListScrollHydrate();
    },
    { passive: true }
  );

  dom.searchInput.addEventListener("input", () => {
    dom.btnClearSearch.classList.toggle("hidden", !dom.searchInput.value);
    applySearch();
  });

  dom.btnClearSearch.addEventListener("click", () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    store.setSearchQuery("");
    hydrator.hydrateVisible(20);
    dom.searchInput.focus();
  });

  dom.selectDatePreset.addEventListener("change", () => {
    const val = Number(dom.selectDatePreset.value);
    if (val === -1) {
      dom.optionsDrawer.classList.remove("hidden");
      dom.btnToggleOptions.setAttribute("aria-expanded", "true");
      dom.customDateRow.classList.remove("hidden");
      return;
    }
    dom.customDateRow.classList.add("hidden");
    store.setDatePreset(val);
    loadMyAttentions();
  });

  dom.btnToggleOptions.addEventListener("click", () => {
    const opening = dom.optionsDrawer.classList.contains("hidden");
    dom.optionsDrawer.classList.toggle("hidden", !opening);
    dom.btnToggleOptions.setAttribute("aria-expanded", String(opening));
    filterBar.updateHydrationHint(hydrator.getHydrationProgress());
  });

  dom.btnApplyDates.addEventListener("click", () => {
    const fromVal = dom.inputFromDate.value;
    const toVal = dom.inputToDate.value;
    if (!fromVal || !toVal) return showToast("Selecciona fecha de inicio y término");
    if (fromVal > toVal) return showToast("La fecha inicial no puede ser mayor a la final");
    dom.optionsDrawer.classList.add("hidden");
    dom.btnToggleOptions.setAttribute("aria-expanded", "false");
    store.setCustomDateRange(fromVal, toVal);
    loadMyAttentions();
  });

  dom.btnViewChrono.addEventListener("click", () => store.setViewMode("chrono"));
  dom.btnViewPatients.addEventListener("click", () => store.setViewMode("patients"));
  dom.selectAttentionType.addEventListener("change", () => {
    store.setAttentionTypeFilter(dom.selectAttentionType.value);
    hydrator.hydrateVisible(20);
  });
  const triggerLazyIcHydration = () => {
    if (state.mode === "mine" && state.session?.loggedIn) {
      hydrator.hydrateAllRemaining();
      filterBar.updateHydrationHint(hydrator.getHydrationProgress());
    }
  };
  dom.selectIcFilter.addEventListener("pointerdown", triggerLazyIcHydration);
  dom.selectIcFilter.addEventListener("focus", triggerLazyIcHydration);
  dom.selectIcFilter.addEventListener("change", () => {
    const val = dom.selectIcFilter.value;
    store.setIcFilter(val);
    if (val) triggerLazyIcHydration();
    else filterBar.updateHydrationHint(hydrator.getHydrationProgress());
  });
  dom.btnClearFilters.addEventListener("click", () => {
    store.clearClinicalFilters();
    hydrator.hydrateVisible(20);
  });
  dom.btnToggleExpand.addEventListener("click", () => store.toggleReaderExpanded());

  pdfViewer.bindEvents();
  window.addEventListener("pagehide", () => detailView.destroy());
  bindSplitResize({
    dom,
    onDragRatio: (ratio) => store.setSplitRatio(ratio),
    onCommit: () => store.commitSplitRatio(),
    onWindowResize: applySplitRatio,
  });
  bindKeyboardShortcuts({
    dom,
    getState: () => state,
    pdfViewer,
    detailView,
    onStepSelection: stepSelection,
    onResetPrivacy: () => {
      store.setPrivacyMode(false);
      inactivityPrivacy.reset();
    },
    onExitTimeline: () => store.setPatientHistoryView("individual"),
    onCollapseReader: () => store.setReaderExpanded(false),
    onUnpin: () => store.unpin(),
  });

  subscribeSessionBroadcast((s) => {
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged =
        state.session &&
        (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
      if (wasLoggedOut || userChanged) {
        detailInFlight.clear();
        activeMyRange = null;
        if (userChanged) sessionCache.purge().catch(() => {});
        store.clearClinicalMemory();
        showWorkspace();
        store.setSession(s);
        inactivityPrivacy.reset();
        loadMyAttentions();
      } else {
        store.setSession(s);
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  });
}

async function boot() {
  const stored = await loadStoredValue(PREFS_KEY);
  store.applyPreferences(stored);
  bindEvents();
  updateHeaderUI();
  await initializeConnection();

  if (activePatientPollTimer != null) clearInterval(activePatientPollTimer);
  activePatientPollTimer = setInterval(syncActivePatientOnce, 8000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncActivePatientOnce();
  });
  window.addEventListener("focus", syncActivePatientOnce);
}

boot();
