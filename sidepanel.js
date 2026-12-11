/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
/** @import { Attention } from "./lib/clinical/types.js" */
import { debounce } from "./ui/dom.js";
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
  getNetworkTelemetrySnapshot,
  clearNetworkTelemetry,
  isSyncStorageAvailable,
  loadPdfLib,
} from "./ui/bridge.js";
import { createStore } from "./ui/store.js";
import { PREFS_KEY } from "./ui/preferences.js";
import { createListView } from "./ui/list-view.js";
import { createTopbarMenu } from "./ui/topbar-menu.js";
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
import { createPatientExtrasManager } from "./ui/patient-extras.js";
import { createSessionController } from "./ui/session-controller.js";
import { createSidePanelSelection, bindSidePanelEvents } from "./ui/sidepanel-events.js";
import {
  createToastController,
  createDisplayToggles,
  createNavigationActions,
  createSidePanelFollowWiring,
  createSidePanelHealthReporter,
  createSidePanelCommandPalette,
  createSidePanelReactiveSync,
  createSidePanelBoot,
} from "./ui/sidepanel-wiring.js";

const { LruCache, RequestGate } = window.EloisaReliability;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state } = store;

const sessionCache = createSessionCache({
  load: loadSessionValue,
  save: saveSessionValue,
  clear: clearSessionStorage,
  clinical: C,
  appVersion: getExtensionVersion(),
});

/** @param {string} id @returns {HTMLElement} */
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  sessionDoctor: $("sessionDoctor"),
  sessionNode: $("sessionNode"),
  btnFollowPatient: /** @type {HTMLButtonElement} */ ($("btnFollowPatient")),
  btnRefresh: /** @type {HTMLButtonElement} */ ($("btnRefresh")),
  clinicalTasksSlot: $("clinicalTasksSlot"),
  bridgeStatusSlot: $("bridgeStatusSlot"),
  topbarMenuSlot: $("topbarMenuSlot"),

  activePatientBar: $("activePatientBar"),
  activePatientText: $("activePatientText"),
  btnFilterActivePatient: /** @type {HTMLButtonElement} */ ($("btnFilterActivePatient")),
  btnDismissActivePatient: /** @type {HTMLButtonElement} */ ($("btnDismissActivePatient")),

  patientHistoryBar: $("patientHistoryBar"),
  btnBackToMine: /** @type {HTMLButtonElement} */ ($("btnBackToMine")),
  drilldownPatientName: $("drilldownPatientName"),
  drilldownPatientSub: $("drilldownPatientSub"),
  btnHistorySummary: /** @type {HTMLButtonElement} */ ($("btnHistorySummary")),
  btnHistoryTimeline: /** @type {HTMLButtonElement} */ ($("btnHistoryTimeline")),
  btnHistoryOnlyMine: /** @type {HTMLButtonElement} */ ($("btnHistoryOnlyMine")),
  selectPatientRange: /** @type {HTMLSelectElement} */ ($("selectPatientRange")),

  filtersSection: $("filtersSection"),
  searchInput: /** @type {HTMLInputElement} */ ($("searchInput")),
  btnClearSearch: /** @type {HTMLButtonElement} */ ($("btnClearSearch")),
  rutLookupBar: $("rutLookupBar"),
  btnLookupByRut: /** @type {HTMLButtonElement} */ ($("btnLookupByRut")),
  rutLookupLabel: $("rutLookupLabel"),
  rutLookupHint: $("rutLookupHint"),
  selectDatePreset: /** @type {HTMLSelectElement} */ ($("selectDatePreset")),
  btnToggleOptions: /** @type {HTMLButtonElement} */ ($("btnToggleOptions")),
  filterActiveDot: $("filterActiveDot"),
  activeFiltersStrip: $("activeFiltersStrip"),
  optionsDrawer: $("optionsDrawer"),
  customDateRow: $("customDateRow"),
  inputFromDate: /** @type {HTMLInputElement} */ ($("inputFromDate")),
  inputToDate: /** @type {HTMLInputElement} */ ($("inputToDate")),
  btnApplyDates: /** @type {HTMLButtonElement} */ ($("btnApplyDates")),
  viewModeGroup: $("viewModeGroup"),
  btnViewChrono: /** @type {HTMLButtonElement} */ ($("btnViewChrono")),
  btnViewPatients: /** @type {HTMLButtonElement} */ ($("btnViewPatients")),
  btnClearFilters: /** @type {HTMLButtonElement} */ ($("btnClearFilters")),
  selectStatusFilter: /** @type {HTMLSelectElement} */ ($("selectStatusFilter")),
  selectAttentionType: /** @type {HTMLSelectElement} */ ($("selectAttentionType")),
  selectIcFilter: /** @type {HTMLSelectElement} */ ($("selectIcFilter")),
  icHydrationHint: $("icHydrationHint"),
  resultCount: $("resultCount"),

  gateView: $("gateView"),
  gateIcon: $("gateIcon"),
  gateTitle: $("gateTitle"),
  gateMessage: $("gateMessage"),
  btnOpenEloisa: /** @type {HTMLButtonElement} */ ($("btnOpenEloisa")),
  btnRetryConnect: /** @type {HTMLButtonElement} */ ($("btnRetryConnect")),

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
  documentGenerator: /** @type {HTMLDialogElement} */ ($("documentGenerator")),
  aiAssistantModal: $("aiAssistantModal"),
  anamnesisEditorModal: $("anamnesisEditorModal"),
  commandPaletteModal: $("commandPaletteModal"),
  rxTextModal: $("rxTextModal"),
  rxScheduleModal: $("rxScheduleModal"),
  patientSummaryModal: $("patientSummaryModal"),
  mmradModal: $("mmradModal"),
  syslabModal: $("syslabModal"),
  exalabModal: $("exalabModal"),
  fichaMedicoModal: $("fichaMedicoModal"),
  urgenciaModal: $("urgenciaModal"),
  unifiedResultsModal: $("unifiedResultsModal"),
  encounterControlModal: $("encounterControlModal"),
  prescriptionRenewalModal: $("prescriptionRenewalModal"),
  sicInterconsultModal: $("sicInterconsultModal"),
  rayenOrdersModal: $("rayenOrdersModal"),
  clinicalTasksModal: $("clinicalTasksModal"),
  settingsCenterModal: $("settingsCenterModal"),
  recordExportModal: $("recordExportModal"),
  accountModal: $("accountModal"),
  preconsultModal: $("preconsultModal"),
  preconsultSlot: $("preconsultSlot"),

  pdfModal: $("pdfModal"),
  pdfModalTitle: $("pdfModalTitle"),
  pdfDocTabs: $("pdfDocTabs"),
  pdfLoading: $("pdfLoading"),
  pdfError: $("pdfError"),
  pdfStage: $("pdfStage"),
  pdfFrame: /** @type {HTMLIFrameElement} */ ($("pdfFrame")),
  pdfImageWrap: $("pdfImageWrap"),
  pdfImage: /** @type {HTMLImageElement} */ ($("pdfImage")),
  btnPdfPrint: /** @type {HTMLButtonElement} */ ($("btnPdfPrint")),
  btnPdfDownload: /** @type {HTMLButtonElement} */ ($("btnPdfDownload")),
  btnPdfNewTab: /** @type {HTMLButtonElement} */ ($("btnPdfNewTab")),
  btnPdfClose: /** @type {HTMLButtonElement} */ ($("btnPdfClose")),
};

// Static sidepanel.html icons are declared as `data-icon` slots (single source: ui/icons.js)
hydrateIconSlots(document);

const toast = createToastController(dom.toast);
const { showToast, copyWithToast } = toast;
const { togglePrivacyMode, cycleThemeMode, toggleDensityMode } = createDisplayToggles({
  store,
  showToast,
});

const nav = createNavigationActions({
  store,
  getDataLoader: () => dataLoader,
  getHydrator: () => hydrator,
  getSearchBar: () => searchBar,
  getPdfViewer: () => pdfViewer,
  getRxTextModal: () => rxTextModal,
  getPatientExtras: () => patientExtras,
});

// Single topbar gear button opening the Unified 6-tab Settings Center (Zen subtraction).
const topbarMenu = createTopbarMenu({
  mount: dom.topbarMenuSlot,
  actions: { openSettings: () => modalRegistry.openSettingsCenter() },
});

const headerBar = createHeaderBar({
  dom,
  store,
  clinical: C,
  getPatientExtras: (ctx) => patientExtras.getCached(ctx),
});

const pdfViewer = createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge: callEloisaBridge,
  onSessionLost: handleSessionLost,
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
  onSessionLost: handleSessionLost,
  onUpdated: () => reactiveSync.onPatientExtrasUpdated(),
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
  onSessionLost: handleSessionLost,
  onScheduleSessionCacheSync: () => dataLoader.scheduleSessionCacheSync(),
  onOpenFullHistory: nav.openPatientFullHistory,
  getCommandPalette: () => commandPalette,
  onAccountApplied: (itemIds) => {
    if (itemIds.includes(VIEW_PREFS_ITEM_ID)) void reactiveSync.applySyncedPreferences();
  },
  onPreconsultNavigate: nav.handleSelectAttention,
  onCopyDiagnostics: () => void showPanelHealthStatus(),
  onHospitalizationsChanged: () => {
    detailView.render({ deferIfMenuOpen: true });
  },
  onAttentionMutated: () => {
    void (state.mode === "patientHistory" ? dataLoader.loadPatientHistory() : dataLoader.loadMyAttentions());
  },
});
const preconsult = modalRegistry.preconsult;

/** Draft mark of a list row: only agenda rows that can hold a draft get one. @param {Attention} att */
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
    onPin: nav.handleSelectAttention,
    onExpand: nav.handleExpandAttention,
    onOpenDocGroup: nav.handleListDocIconClick,
    onOpenRxText: nav.handleOpenRxText,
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
  isAccountConfigured: () => modalRegistry.account.getStatus().phase !== "no-config",
  onPrepare: (att) => preconsult.open(att),
  onInsert: (att, text) => modalRegistry.sendDraftToAnamnesis(att, text, "Molde de preconsulta"),
  onCopy: copyWithToast,
  checkFreshness: (att, draft) => preconsult.generator.checkFreshness(att, draft),
});
preconsult.drafts.subscribe(() => {
  preconsultCard.render();
  listView.refreshDraftMarks();
});
modalRegistry.account.subscribe(() => preconsultCard.render());

const filterBar = createFilterBar({ dom, store });

const printController = createPrintController({
  store,
  pdfViewer,
  callBridge: callEloisaBridge,
  clinical: C,
  onSessionLost: handleSessionLost,
});

const exportActions = createExportActions({ pdfViewer, pdfBundler, printController, clinical: C });

/** Print menu routing: "record-pdf" opens full-record export; "hosp-reports" opens Ficha Médico. @param {Attention} att @param {string} mode */
function handlePrintOption(att, mode) {
  if (mode === "record-pdf") return handleClinicalAction(att, "record-export");
  if (mode === "hosp-reports") return handleClinicalAction(att, "fichamedico");
  if (mode === "dau-reports") return handleClinicalAction(att, "urgencia");
  return printController.handlePrintOption(att, mode);
}

const detailView = createDetailView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onCopy: copyWithToast,
    onOpenHistory: nav.openPatientFullHistory,
    onPrintOption: handlePrintOption,
    exportActions,
    onClinicalAction: handleClinicalAction,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onOpenRxText: nav.handleOpenRxText,
    onOpenAttachment: (att, doc) => patientExtras.openAttachment(doc, att),
    getPatientExtras: (att) => patientExtras.getCached(att),
    getHospitalizationEpisodes: (att) => modalRegistry.fichaMedicoClient.getCachedEpisodes(att) || [],
    onOpenHospitalizationReport: (att, ep, reportType) =>
      void modalRegistry.openHospitalizationReportPdf(att, ep, reportType),
    getUrgenciaEpisodes: (att) => modalRegistry.urgenciaClient.getCachedEpisodes(att) || [],
    onOpenUrgenciaDau: (att, ep) => void modalRegistry.openUrgenciaDauPdf(att, ep),
    onSelectFromTimeline: (att) => {
      store.selectFromTimeline(att.id);
      dataLoader.ensureAttentionDetail(att);
    },
    onCollapseReader: () => store.setReaderExpanded(false),
    onToggleTimelineOnlyMedical: () => store.toggleTimelineOnlyMedical(),
  },
});

const selection = createSidePanelSelection({
  attentionListEl: dom.attentionList,
  store,
  listView,
  dataLoader: { ensureAttentionDetail: (att) => dataLoader.ensureAttentionDetail(att) },
});

const refreshFiltersAfterHydration = debounce(() => {
  filterBar.sync();
  if (state.icFilter) listView.render();
}, 240);

const encryptedVault = createEncryptedVault();

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  encryptedVault,
  getViewportAttentionIds: selection.getViewportAttentionIds,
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
  onSessionLost: handleSessionLost,
  maxConcurrency: 3,
});

const dataLoader = createDataLoader({
  store,
  clinical: C,
  callBridge: callEloisaBridge,
  sessionCache,
  encryptedVault,
  hydrator,
  showWorkspace: () => sessionController.showWorkspace(),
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

const { followPatientController, toggleFollowActivePatient } = createSidePanelFollowWiring({
  dom,
  store,
  clinical: C,
  listView,
  dataLoader,
  patientExtras,
  searchBar,
  isBlockedByModal: hasBlockingModalOpen,
  openFullHistory: nav.openPatientFullHistory,
  getSessionController: () => sessionController,
  showToast,
});

const showPanelHealthStatus = createSidePanelHealthReporter({
  store,
  encryptedVault,
  modalRegistry,
  getExtensionVersion,
  isSyncStorageAvailable,
  getNetworkTelemetrySnapshot,
  copyWithToast,
});

const commandPalette = createSidePanelCommandPalette({
  dom,
  store,
  clinical: C,
  modalRegistry,
  patientExtras,
  patientSummaryModal,
  exalabModal,
  closeAllModals,
  upcomingAgenda,
  preconsult,
  copyWithToast,
  actions: {
    handleClinicalAction,
    handleOpenRxText: nav.handleOpenRxText,
    openPatientFullHistory: nav.openPatientFullHistory,
    handlePrintOption,
    toggleFollowActivePatient,
    togglePrivacyMode,
    cycleThemeMode,
    toggleDensityMode,
    showPanelHealthStatus,
  },
});

const reactiveSync = createSidePanelReactiveSync({
  dom,
  store,
  headerBar,
  topbarMenu,
  filterBar,
  searchBar,
  hydrator,
  listView,
  detailView,
  upcomingAgenda,
  preconsult,
  preconsultCard,
  documentGenerator,
  exalabModal,
  pdfViewer,
  patientExtras,
  fichaMedicoClient: modalRegistry.fichaMedicoClient,
  urgenciaClient: modalRegistry.urgenciaClient,
  patientSummaryModal,
  saveSyncedValue,
  loadSyncedValue,
  prefsKey: PREFS_KEY,
});
reactiveSync.bindStoreSubscription();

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
  onClearExtraCaches: () => modalRegistry.clearExternalCaches(),
  onClinicianScopeChanged: (scope) => {
    modalRegistry.account.handleClinicianScope(scope).catch(() => {});
  },
  showToast,
  setGateIcon: (node, iconName) => setIconSlot(node, iconName, 28),
});

/** @param {string} [message] */
function handleSessionLost(message) {
  clearNetworkTelemetry();
  sessionController.handleSessionLost(message);
}

const bootController = createSidePanelBoot({
  store,
  modalRegistry,
  preconsult,
  sessionController,
  loadSyncedValue,
  subscribeSyncedChanges,
  prefsKey: PREFS_KEY,
  updateHeaderUI: reactiveSync.updateHeaderUI,
  applySplitRatio: reactiveSync.applySplitRatio,
  bindEvents: () =>
    bindSidePanelEvents({
      dom,
      store,
      clinical: C,
      selection,
      listView,
      detailView,
      searchBar,
      filterBar,
      hydrator,
      dataLoader,
      sessionController,
      pdfViewer,
      commandPalette,
      clinicalModals,
      patientSummaryModal,
      patientExtras,
      openOrFocusEloisaTab,
      subscribeSessionBroadcast,
      subscribeActivePatientBroadcast,
      onRefreshMyList: refreshMyList,
      onOpenFullHistory: nav.openPatientFullHistory,
      onClinicalAction: handleClinicalAction,
      onToggleFollowPatient: toggleFollowActivePatient,
      onTogglePrivacyMode: togglePrivacyMode,
      onApplySplitRatio: reactiveSync.applySplitRatio,
      onPageHideCleanup: () => {
        toast.clearTimer();
        bootController.stopAccountTimer();
      },
      showToast,
    }),
});

bootController.boot();
