/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
import { debounce, copyTextToClipboard } from "./ui/dom.js";
import { hydrateIconSlots, setIconSlot } from "./ui/icons.js";
import {
  callEloisaBridge,
  openOrFocusEloisaTab,
  openUrlInNewTab,
  loadSyncedValue,
  saveSyncedValue,
  subscribeSyncedChanges,
  loadSessionValue,
  saveSessionValue,
  clearSessionStorage,
  subscribeSessionBroadcast,
  subscribeActivePatientBroadcast,
  getExtensionAssetUrl,
  getExtensionVersion,
  isSyncStorageAvailable,
  loadPdfLib,
} from "./ui/bridge.js";
import { createStore } from "./ui/store.js";
import { PREFS_KEY } from "./ui/preferences.js";
import { createListView } from "./ui/list-view.js";
import { createTopbarMenu, themeToast, densityToast } from "./ui/topbar-menu.js";
import { createDetailView } from "./ui/detail-view.js";
import { createFilterBar } from "./ui/filter-bar.js";
import { createHeaderBar } from "./ui/header-bar.js";
import { createSearchBar } from "./ui/search-bar.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { createPdfBundler } from "./ui/pdf-bundle.js";
import { createExportActions } from "./ui/export-actions.js";
import { createModalRegistry } from "./ui/modal-registry.js";
import { VIEW_PREFS_ITEM_ID } from "./ui/account-sync-items.js";
import { createPrintController } from "./ui/print-document.js";
import { createSessionCache } from "./ui/session-cache.js";
import { computeClinicianScope, createEncryptedVault } from "./ui/encrypted-vault.js";
import { createHydrator } from "./ui/hydrator.js";
import { createDataLoader } from "./ui/data-loader.js";
import { createUpcomingAgenda } from "./ui/upcoming-agenda.js";
import { createPreconsultCard } from "./ui/preconsult-card.js";
import { createCommandPalette, buildSidePanelCommands } from "./ui/command-palette.js";
import { createPatientExtrasManager } from "./ui/patient-extras.js";
import { createFollowPatientController } from "./ui/follow-patient.js";
import { buildExtensionHealthReport } from "./ui/health-status.js";
import { createSessionController } from "./ui/session-controller.js";
import { bindSplitResize, bindKeyboardShortcuts } from "./ui/shortcuts.js";

const { LruCache, RequestGate } = window.EloisaReliability;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state } = store;

const sessionCache = createSessionCache({
  load: loadSessionValue,
  save: saveSessionValue,
  clear: clearSessionStorage,
  clinical: C,
});

/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  sessionDoctor: $("sessionDoctor"),
  sessionNode: $("sessionNode"),
  btnFollowPatient: $("btnFollowPatient"),
  btnPrivacyMode: $("btnPrivacyMode"),
  btnRefresh: $("btnRefresh"),
  topbarMenuSlot: $("topbarMenuSlot"),

  activePatientBar: $("activePatientBar"),
  activePatientText: $("activePatientText"),
  btnFilterActivePatient: $("btnFilterActivePatient"),
  btnDismissActivePatient: $("btnDismissActivePatient"),

  patientHistoryBar: $("patientHistoryBar"),
  btnBackToMine: $("btnBackToMine"),
  drilldownPatientName: $("drilldownPatientName"),
  drilldownPatientSub: $("drilldownPatientSub"),
  btnHistorySummary: $("btnHistorySummary"),
  btnHistoryTimeline: $("btnHistoryTimeline"),
  btnHistoryOnlyMine: $("btnHistoryOnlyMine"),
  selectPatientRange: $("selectPatientRange"),

  filtersSection: $("filtersSection"),
  searchInput: $("searchInput"),
  btnClearSearch: $("btnClearSearch"),
  rutLookupBar: $("rutLookupBar"),
  btnLookupByRut: $("btnLookupByRut"),
  rutLookupLabel: $("rutLookupLabel"),
  rutLookupHint: $("rutLookupHint"),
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
  selectStatusFilter: $("selectStatusFilter"),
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
  upcomingBar: $("upcomingBar"),
  splitHandle: $("splitHandle"),

  detailPane: $("detailPane"),
  detailEmpty: $("detailEmpty"),
  detailContentWrap: $("detailContentWrap"),
  detailBody: $("detailBody"),

  toast: $("toast"),

  labOrderModal: $("labOrderModal"),
  imagingOrderModal: $("imagingOrderModal"),
  documentGenerator: $("documentGenerator"),
  aiAssistantModal: $("aiAssistantModal"),
  anamnesisEditorModal: $("anamnesisEditorModal"),
  commandPaletteModal: $("commandPaletteModal"),
  rxTextModal: $("rxTextModal"),
  patientSummaryModal: $("patientSummaryModal"),
  mmradModal: $("mmradModal"),
  syslabModal: $("syslabModal"),
  exalabModal: $("exalabModal"),
  recordExportModal: $("recordExportModal"),
  accountModal: $("accountModal"),
  preconsultModal: $("preconsultModal"),
  preconsultSlot: $("preconsultSlot"),

  pdfModal: $("pdfModal"),
  pdfModalTitle: $("pdfModalTitle"),
  pdfDocTabs: $("pdfDocTabs"),
  pdfLoading: $("pdfLoading"),
  pdfError: $("pdfError"),
  pdfFrame: $("pdfFrame"),
  pdfImageWrap: $("pdfImageWrap"),
  pdfImage: $("pdfImage"),
  btnPdfPrint: $("btnPdfPrint"),
  btnPdfDownload: $("btnPdfDownload"),
  btnPdfNewTab: $("btnPdfNewTab"),
  btnPdfClose: $("btnPdfClose"),
};

// Static sidepanel.html icons are declared as `data-icon` slots (single source: ui/icons.js)
hydrateIconSlots(document);

function togglePrivacyMode() {
  store.togglePrivacyMode();
  showToast(
    state.privacyMode
      ? "Modo privacidad activado (pasa el cursor para revelar)"
      : "Modo privacidad desactivado"
  );
}

function cycleThemeMode() {
  showToast(themeToast(store.cycleTheme()));
}

function toggleDensityMode() {
  showToast(densityToast(store.toggleDensity()));
}

// Top bar "more" menu: expanded reader, theme and density (rarely changed view preferences).
const topbarMenu = createTopbarMenu({
  mount: dom.topbarMenuSlot,
  getState: () => ({
    theme: state.theme || "light",
    density: state.density || "compact",
    readerExpanded: Boolean(state.readerExpanded),
    canExpand: !(state.mode === "patientHistory" && state.patientHistoryView === "timeline"),
  }),
  actions: {
    toggleExpand: () => store.toggleReaderExpanded(),
    setTheme: (theme) => {
      store.setTheme(theme);
      showToast(themeToast(state.theme));
    },
    setDensity: (density) => {
      store.setDensity(density);
      showToast(densityToast(state.density));
    },
    openAccount: () => modalRegistry.openAccount(),
  },
});

const headerBar = createHeaderBar({
  dom,
  store,
  clinical: C,
  getPatientExtras: (ctx) => patientExtras.getCached(ctx),
});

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

async function showPanelHealthStatus() {
  const vaultStats = await encryptedVault.getStats();
  const openCount = Number(store.getFilterFacets().openCount || 0);
  const report = buildExtensionHealthReport({
    version: getExtensionVersion(),
    connected: Boolean(state.session?.loggedIn),
    nodeId: Number(state.session?.nodeId || 0),
    loadedCount: state.myAttentions.length,
    openCount,
    datePresetDays: state.datePresetDays,
    vaultStats,
    syncAvailable: isSyncStorageAvailable(),
    followActivePatient: state.followActivePatient,
    privacyMode: state.privacyMode,
  });
  await copyWithToast(report.text, report.toast);
}

const pdfViewer = createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge: callEloisaBridge,
  onSessionExpired: (msg) => handleSessionLost(msg),
  showToast,
  loadPdfLib,
  addAutoPrintActionToPdf: C.addAutoPrintActionToPdf,
  getAssetUrl: getExtensionAssetUrl,
  loadAttachment: (doc, context) => patientExtras.loadAttachment(doc, context),
  detectBinaryKind: C.detectBinaryKind,
});

const pdfBundler = createPdfBundler({ pdfViewer, loadPdfLib, clinical: C });

const patientExtras = createPatientExtrasManager({
  LruCache,
  clinical: C,
  callBridge: callEloisaBridge,
  openUrl: openUrlInNewTab,
  getSession: () => state.session,
  onSessionExpired: (msg) => handleSessionLost(msg),
  onUpdated: () => {
    headerBar.syncHistorySummaryBadge();
    patientSummaryModal.refreshIfOpen();
    const displayedId = store.getDisplayedAttentionId();
    if (displayedId != null) {
      const displayedAtt = store.findAttentionById(displayedId);
      if (displayedAtt) {
        const key = patientExtras.getKey(displayedAtt);
        for (const rowAtt of store.getVisibleAttentions()) {
          if (rowAtt.id === displayedId || (key && patientExtras.getKey(rowAtt) === key)) {
            listView.updateRow(rowAtt);
          }
        }
      }
      detailView.render({ deferIfMenuOpen: true });
    }
  },
  showToast,
});


const modalRegistry = createModalRegistry({
  dom,
  store,
  clinical: C,
  LruCache,
  pdfViewer,
  pdfBundler,
  patientExtras,
  computeClinicianScope,
  callEloisaBridge,
  openUrlInNewTab,
  copyWithToast,
  showToast,
  onSessionExpired: (msg) => handleSessionLost(msg),
  onScheduleSessionCacheSync: () => dataLoader.scheduleSessionCacheSync(),
  onOpenFullHistory: (att) => openPatientFullHistory(att),
  getCommandPalette: () => commandPalette,
  onAccountApplied: (itemIds) => {
    if (itemIds.includes(VIEW_PREFS_ITEM_ID)) applySyncedPreferences();
  },
  onPreconsultNavigate: (att) => handleSelectAttention(att),
});
const preconsult = modalRegistry.preconsult;

/** Draft mark of a list row: only agenda rows that can hold a draft get one. */
function getRowDraftState(att) {
  if (!preconsult.drafts.isLoaded()) return null;
  const draftState = preconsult.drafts.stateFor(att);
  if (draftState !== "none") return draftState;
  return C.isPreconsultCandidate(att) ? "none" : null;
}

const { documentGenerator, rxTextModal, patientSummaryModal, exalabModal } = modalRegistry.modals;
const { clinicalModals, closeAllModals, hasBlockingModalOpen, handleClinicalAction } = modalRegistry;

const listView = createListView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onPin: handleSelectAttention,
    onExpand: handleExpandAttention,
    onOpenDocGroup: handleListDocIconClick,
    onOpenRxText: handleOpenRxText,
    onOpenAttachment: (att, doc) => patientExtras.openAttachment(doc, att),
    getPatientExtras: (att) => patientExtras.getCached(att),
    onTogglePatientGroup: (key) => store.togglePatientGroup(key),
    onLookupRut: (query) => searchBar.lookupByRut(query),
    getDraftState: getRowDraftState,
  },
});

const preconsultCard = createPreconsultCard({
  slotEl: dom.preconsultSlot,
  clinical: C,
  store,
  drafts: preconsult.drafts,
  onPrepare: (att) => preconsult.open(att),
  onInsert: (att, text) => modalRegistry.sendDraftToAnamnesis(att, text, "Molde de preconsulta"),
  onCopy: copyWithToast,
  checkFreshness: (att, draft) => preconsult.generator.checkFreshness(att, draft),
});
preconsult.drafts.subscribe(() => {
  preconsultCard.render();
  listView.refreshDraftMarks();
});

const filterBar = createFilterBar({ dom, store });

const printController = createPrintController({
  store,
  pdfViewer,
  callBridge: callEloisaBridge,
  clinical: C,
  onSessionExpired: (msg) => handleSessionLost(msg),
});

const exportActions = createExportActions({ pdfViewer, pdfBundler, printController, clinical: C });

/** Print menu routing: "record-pdf" opens the full-record export dialog. */
function handlePrintOption(att, mode) {
  if (mode === "record-pdf") return handleClinicalAction(att, "record-export");
  return printController.handlePrintOption(att, mode);
}

const commandPalette = createCommandPalette({
  modalEl: dom.commandPaletteModal,
  getCommands: () => {
    const activeId = store.getDisplayedAttentionId();
    const activeAttention = activeId != null ? store.findAttentionById(activeId) : null;
    const openCount =
      state.mode === "mine" ? Number(store.getFilterFacets().openCount || 0) : 0;
    return buildSidePanelCommands({
      state,
      activeAttention,
      openCount,
      clinical: C,
      actions: {
        openSummary: (att) => {
          patientSummaryModal.open(att);
          patientExtras.load(att).catch(() => {});
        },
        clinicalAction: (att, action) => handleClinicalAction(att, action),
        openExalabSession: () => {
          closeAllModals({ except: exalabModal });
          exalabModal.open();
        },
        openRxText: (att) => handleOpenRxText(att),
        openFullHistory: (att) => openPatientFullHistory(att),
        printOption: (att, mode) => handlePrintOption(att, mode),
        copyRut: (rutConDv) => copyWithToast(rutConDv, `RUT copiado (${rutConDv})`),
        toggleTimeline: () => store.togglePatientHistoryView(),
        backToMine: () => dom.btnBackToMine.click(),
        toggleOpenOnly: () => store.toggleOpenOnlyFilter(),
        toggleFollowPatient: () => toggleFollowActivePatient(),
        focusSearch: () => {
          dom.searchInput.focus();
          dom.searchInput.select();
        },
        togglePrivacyMode: () => togglePrivacyMode(),
        cycleTheme: () => cycleThemeMode(),
        toggleDensity: () => toggleDensityMode(),
        toggleExpand: () => store.toggleReaderExpanded(),
        toggleFilters: () => dom.btnToggleOptions.click(),
        refresh: () => dom.btnRefresh.click(),
        loadUpcoming: () => {
          upcomingAgenda.loadNext();
        },
        preparePreconsult: (att) => preconsult.open(att),
        showHealthStatus: () => {
          showPanelHealthStatus().catch(() => {});
        },
      },
    });
  },
});

const detailView = createDetailView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onCopy: copyWithToast,
    onOpenHistory: openPatientFullHistory,
    onPrintOption: handlePrintOption,
    exportActions,
    onClinicalAction: handleClinicalAction,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onOpenRxText: handleOpenRxText,
    onOpenAttachment: (att, doc) => patientExtras.openAttachment(doc, att),
    getPatientExtras: (att) => patientExtras.getCached(att),
    onSelectFromTimeline: (att) => {
      store.selectFromTimeline(att.id);
      dataLoader.ensureAttentionDetail(att);
    },
    onCollapseReader: () => store.setReaderExpanded(false),
    onToggleTimelineOnlyMedical: () => store.toggleTimelineOnlyMedical(),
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

const refreshFiltersAfterHydration = debounce(() => {
  filterBar.sync();
  if (state.icFilter) {
    listView.render();
  }
}, 240);

const encryptedVault = createEncryptedVault();

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  encryptedVault,
  getViewportAttentionIds,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    rxTextModal.refreshIfOpen(att);
    patientSummaryModal.refreshIfOpen();
    if (store.getDisplayedAttentionId() === att.id) {
      detailView.render({ deferIfMenuOpen: true });
    }
    refreshFiltersAfterHydration();
    dataLoader.scheduleSessionCacheSync();
  },
  onProgress: (progress) => filterBar.updateHydrationHint(progress),
  onSessionExpired: (msg) => handleSessionLost(msg),
  maxConcurrency: 3,
});

const dataLoader = createDataLoader({
  store,
  clinical: C,
  callBridge: callEloisaBridge,
  sessionCache,
  encryptedVault,
  hydrator,
  showWorkspace,
  showToast,
  onSessionLost: handleSessionLost,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    rxTextModal.refreshIfOpen(att);
    patientSummaryModal.refreshIfOpen();
  },
  onRenderDetail: (opts) => detailView.render(opts),
  setRefreshing: (spinning) => dom.btnRefresh.classList.toggle("spinning", spinning),
  syncCustomDateInputs: (fromInput, toInput) => {
    dom.inputFromDate.value = fromInput;
    dom.inputToDate.value = toInput;
  },
  onRutLookupState: (status) => searchBar.setLookupStatus(status),
});

const upcomingAgenda = createUpcomingAgenda({
  dom,
  store,
  clinical: C,
  callBridge: callEloisaBridge,
  onSessionLost: handleSessionLost,
  showToast,
});

/**
 * Draft lifecycle on every list change: drafts leave memory with the clinical
 * session, and a draft goes once its appointment's attention is completed.
 */
function syncPreconsultLifecycle() {
  const { drafts } = preconsult;
  if (!state.session?.loggedIn) {
    if (drafts.isLoaded()) drafts.forget();
    return;
  }
  if (!drafts.isLoaded()) {
    if (drafts.isAvailable()) drafts.load().catch(() => {});
    return;
  }
  if (!drafts.count()) return;
  drafts
    .sweep({ attentions: state.myAttentions })
    .then((removed) => {
      if (removed) drafts.sync().catch(() => {});
    })
    .catch(() => {});
}

/** Refreshes the own list and, when it is on screen, the future agenda above it. */
async function refreshMyList() {
  await dataLoader.loadMyAttentions({ forceFull: true });
  await upcomingAgenda.refresh();
}

const searchBar = createSearchBar({
  dom,
  store,
  clinical: C,
  lookupPatient: (query) => dataLoader.lookupPatientByRut(query),
  onPatientFound: () => {
    const ctx = state.patientContext || state.patientAttentions[0] || null;
    if (ctx) patientExtras.load(ctx).catch(() => {});
  },
});

const followPatientController = createFollowPatientController({
  store,
  clinical: C,
  isBlockedByModal: hasBlockingModalOpen,
  selectAttention: (att) => {
    listView.ensureRendered(att.id);
    store.pinAttention(att.id);
    dataLoader.ensureAttentionDetail(att);
    patientExtras.load(att).catch(() => {});
    const card = dom.attentionList.querySelector(`.att-card[data-id="${att.id}"]`);
    if (card) card.scrollIntoView({ block: "nearest" });
  },
  openFullHistory: (att) => openPatientFullHistory(att),
  lookupByRut: (rutRaw) => searchBar.lookupByRut(rutRaw),
  clearConflictingFilters: () => {
    searchBar.clear();
    store.setSearchQuery("", { silent: true });
    store.clearClinicalFilters();
  },
  showToast,
});

function toggleFollowActivePatient() {
  store.toggleFollowActivePatient();
  if (state.followActivePatient) {
    followPatientController.reset();
    showToast("Seguimiento automático activado");
    sessionController.syncActivePatientOnce({ forceFollow: true });
  } else {
    followPatientController.reset();
    showToast("Seguimiento automático pausado");
  }
}

function applySplitRatio() {
  const ratio = store.getActiveSplitRatio();
  const isWide = window.innerWidth >= 520;
  if (isWide) {
    dom.listPane.style.height = "";
    dom.listPane.style.width = `${Math.round(ratio * 100)}%`;
  } else {
    dom.listPane.style.width = "";
    dom.listPane.style.height = `${Math.round(ratio * 100)}%`;
  }
}

/** Paints the "header" slice: the bars above the list and the list options. */
function updateHeaderUI() {
  headerBar.render();
  topbarMenu.sync();
  filterBar.sync();
  filterBar.updateHydrationHint(hydrator.getHydrationProgress());
  searchBar.syncLookup();
  applySplitRatio();
}

const scheduleDisplayedPatientExtras = debounce(() => {
  if (!state.session?.loggedIn) return;
  const displayedId = store.getDisplayedAttentionId();
  const att = displayedId != null ? store.findAttentionById(displayedId) : null;
  if (att) patientExtras.load(att).catch(() => {});
}, 140);

// Reactive store subscription: UI slices stay automatically synchronized
store.subscribe((slices) => {
  if (documentGenerator.isOpen() && (slices.has("selection") || slices.has("detail") || slices.has("header"))) {
    documentGenerator.refreshContext();
  }
  if (exalabModal.isOpen() && (slices.has("selection") || slices.has("detail"))) {
    const attention = store.findAttentionById(store.getDisplayedAttentionId());
    if (exalabModal.closeIfAttentionChanged(attention) && pdfViewer.isOpen()) pdfViewer.close();
  }
  if (slices.has("selection") || slices.has("detail")) {
    scheduleDisplayedPatientExtras();
  }
  if (slices.has("header")) updateHeaderUI();
  else if (slices.has("split")) applySplitRatio();

  if (slices.has("list")) listView.render();
  else if (slices.has("selection")) listView.syncSelection();
  if (slices.has("upcoming") || slices.has("list") || slices.has("header")) upcomingAgenda.renderBar();

  if (slices.has("detail")) detailView.render();
  if (slices.has("detail") || slices.has("selection")) preconsultCard.render();
  if (slices.has("list")) syncPreconsultLifecycle();
  if (slices.has("list") || slices.has("detail")) patientSummaryModal.refreshIfOpen();
  if (slices.has("prefs")) {
    saveSyncedValue(PREFS_KEY, store.serializePreferences()).catch(() => {});
  }
});

const sessionController = createSessionController({
  dom,
  store,
  callBridge: callEloisaBridge,
  dataLoader,
  hydrator,
  sessionCache,
  encryptedVault,
  patientExtras,
  followPatientController,
  closeAllModals,
  onClearExtraCaches: () => {
    modalRegistry.clearExternalCaches();
  },
  showToast,
  setGateIcon: (node, iconName) => setIconSlot(node, iconName, 28),
});

function showWorkspace() {
  sessionController.showWorkspace();
}

function handleSessionLost(message) {
  sessionController.handleSessionLost(message);
}

function handleListDocIconClick(att, docs) {
  if (!att || !docs || !docs.length) return;
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
  pdfViewer.openDocs(docs, 0);
}

function handleOpenRxText(att, docs = []) {
  if (!att) return;
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
  rxTextModal.open(store.findAttentionById(att.id) || att, docs);
}

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  searchBar.clear();
  store.enterPatientHistory(att);
  patientExtras.load(att).catch(() => {});
  await dataLoader.loadPatientHistory();
}

function handleSelectAttention(att) {
  if (!att) return;
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
}

function handleExpandAttention(att) {
  if (!att) return;
  store.expandAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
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
  dataLoader.ensureAttentionDetail(nextAtt);
  const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
  if (card) card.scrollIntoView({ block: "nearest" });
}

const handleActivePatientSignal = debounce(() => {
  if (state.followActivePatient || state.mode === "mine") {
    sessionController.syncActivePatientOnce();
  }
}, 120);

function bindEvents() {
  if (dom.btnFollowPatient) {
    dom.btnFollowPatient.addEventListener("click", () => toggleFollowActivePatient());
  }

  dom.btnRefresh.addEventListener("click", () => {
    if (!state.session?.loggedIn) return sessionController.initializeConnection();
    return state.mode === "patientHistory" ? dataLoader.loadPatientHistory() : refreshMyList();
  });

  dom.btnOpenEloisa.addEventListener("click", () => {
    openOrFocusEloisaTab().catch(() => {});
  });

  dom.btnRetryConnect.addEventListener("click", () => sessionController.initializeConnection());

  dom.btnFilterActivePatient.addEventListener("click", () => {
    const ap = state.activePatientOnScreen;
    if (!ap) return;
    const q = ap.rutRaw ? C.formatRut(ap.rutRaw) : ap.name || "";
    searchBar.setQuery(q);
    store.setSearchQuery(q);
    const first = store.getVisibleAttentions()[0];
    if (first) {
      store.pinAttention(first.id);
      dataLoader.ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient.addEventListener("click", () => store.dismissActivePatient());

  dom.btnBackToMine.addEventListener("click", () => {
    hydrator.cancel();
    searchBar.clear();
    store.exitPatientHistory();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistorySummary.addEventListener("click", () => {
    const seed =
      store.findAttentionById(store.getDisplayedAttentionId()) ||
      state.patientAttentions[0] ||
      state.patientContext;
    patientSummaryModal.open(seed);
    if (seed) patientExtras.load(seed).catch(() => {});
  });
  dom.btnHistoryTimeline.addEventListener("click", () => store.togglePatientHistoryView());
  dom.btnHistoryOnlyMine.addEventListener("click", () => store.togglePatientHistoryOnlyMine());

  dom.selectPatientRange.addEventListener("change", () => {
    store.setPatientHistoryRange(Number(dom.selectPatientRange.value) || 365);
    dataLoader.loadPatientHistory();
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

  searchBar.bind({
    onInput: applySearch,
    onCleared: () => {
      store.setSearchQuery("");
      hydrator.hydrateVisible(20);
    },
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
    dataLoader.loadMyAttentions();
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
    dataLoader.loadMyAttentions();
  });

  dom.btnViewChrono.addEventListener("click", () => store.setViewMode("chrono"));
  dom.btnViewPatients.addEventListener("click", () => store.setViewMode("patients"));
  dom.selectStatusFilter.addEventListener("change", () => {
    store.setStatusFilter(dom.selectStatusFilter.value);
    hydrator.hydrateVisible(20);
  });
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
  if (dom.btnPrivacyMode) {
    dom.btnPrivacyMode.addEventListener("click", () => togglePrivacyMode());
  }
  pdfViewer.bindEvents();
  sessionController.bindLifecycleEvents({
    onPageHide: () => {
      if (toastTimer != null) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      listView.destroy();
      detailView.destroy();
    },
  });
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
    commandPalette,
    orderModals: clinicalModals,
    listView,
    detailView,
    onStepSelection: stepSelection,
    onExitTimeline: () => store.setPatientHistoryView("individual"),
    onCollapseReader: () => store.setReaderExpanded(false),
    onTogglePrivacyMode: togglePrivacyMode,
  });

  subscribeSessionBroadcast((s) => {
    sessionController.handleSessionBroadcast(s).catch(() => {});
  });

  subscribeActivePatientBroadcast(() => {
    handleActivePatientSignal();
  });
}

const ACCOUNT_TICK_MS = 60000;

/** Preferences brought by the account from another computer take effect at once. */
async function applySyncedPreferences() {
  const prefs = await loadSyncedValue(PREFS_KEY);
  if (!prefs || typeof prefs !== "object") return;
  store.applyPreferences(prefs);
  updateHeaderUI();
  applySplitRatio();
}

async function boot() {
  const stored = await loadSyncedValue(PREFS_KEY);
  store.applyPreferences(stored);
  subscribeSyncedChanges([PREFS_KEY], (_key, newPrefs) => {
    if (!newPrefs || typeof newPrefs !== "object") return;
    store.applyPreferences(newPrefs);
    updateHeaderUI();
    applySplitRatio();
  });
  // Optional account: restored and reconciled in the background, never awaited by clinical use.
  modalRegistry.account
    .init()
    .then(() => preconsult.followAccount())
    .catch(() => {});
  setInterval(() => {
    modalRegistry.account
      .tick()
      .then(() => preconsult.tick())
      .catch(() => {});
  }, ACCOUNT_TICK_MS);
  bindEvents();
  updateHeaderUI();
  await sessionController.initializeConnection();
  sessionController.startPolling(8000);
}

boot();
