/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
import { el, debounce, copyTextToClipboard, svgIcon } from "./ui/dom.js";
import {
  callEloisaBridge,
  openOrFocusEloisaTab,
  openUrlInNewTab,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSyncedValue,
  saveSyncedValue,
  subscribeSyncedChanges,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  clearSessionStorage,
  hasAiHostPermission,
  requestAiHostPermission,
  callAiCompletion,
  testAiConnection,
  subscribeSessionBroadcast,
  subscribeActivePatientBroadcast,
  getExtensionAssetUrl,
  getExtensionVersion,
  isSyncStorageAvailable,
  loadPdfLib,
  loadHhrLogoDataUrl,
} from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import { createListView } from "./ui/list-view.js";
import { createDetailView } from "./ui/detail-view.js";
import { createFilterBar } from "./ui/filter-bar.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { createLabOrderModal } from "./ui/lab-order-modal.js";
import { createImagingOrderModal } from "./ui/imaging-order-modal.js";
import { createAiAssistantModal } from "./ui/ai-assistant-modal.js";
import { createAnamnesisEditorModal } from "./ui/anamnesis-editor-modal.js";
import { createPrintController } from "./ui/print-document.js";
import { createSessionCache } from "./ui/session-cache.js";
import { createEncryptedVault } from "./ui/encrypted-vault.js";
import { createHydrator } from "./ui/hydrator.js";
import { createDataLoader } from "./ui/data-loader.js";
import { createCommandPalette, buildSidePanelCommands } from "./ui/command-palette.js";
import { createRxTextModal } from "./ui/rx-text-modal.js";
import { createPatientSummaryModal } from "./ui/patient-summary-modal.js";
import { createPatientExtrasManager } from "./ui/patient-extras.js";
import { createFollowPatientController } from "./ui/follow-patient.js";
import { buildExtensionHealthReport } from "./ui/health-status.js";
import { bindSplitResize, bindKeyboardShortcuts } from "./ui/shortcuts.js";

const { ACTIONS, ERROR_CODES } = C;
const { LruCache, RequestGate } = window.EloisaReliability;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state } = store;

const sessionCache = createSessionCache({
  load: loadSessionValue,
  save: saveSessionValue,
  clear: clearSessionStorage,
  clinical: C,
});

let isConnecting = false;
let isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
let lastUnhandledToastAt = 0;

/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;
/** @type {ReturnType<typeof setInterval>|null} */
let activePatientPollTimer = null;

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  btnFollowPatient: $("btnFollowPatient"),
  btnPrivacyMode: $("btnPrivacyMode"),
  btnToggleExpand: $("btnToggleExpand"),
  expandGlyph: $("expandGlyph"),
  btnRefresh: $("btnRefresh"),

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
  splitHandle: $("splitHandle"),

  detailPane: $("detailPane"),
  detailEmpty: $("detailEmpty"),
  detailContentWrap: $("detailContentWrap"),
  detailBody: $("detailBody"),

  toast: $("toast"),

  labOrderModal: $("labOrderModal"),
  imagingOrderModal: $("imagingOrderModal"),
  aiAssistantModal: $("aiAssistantModal"),
  anamnesisEditorModal: $("anamnesisEditorModal"),
  commandPaletteModal: $("commandPaletteModal"),
  rxTextModal: $("rxTextModal"),
  patientSummaryModal: $("patientSummaryModal"),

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

function syncPrivacyModeUI() {
  const enabled = Boolean(state.privacyMode);
  if (dom.app) dom.app.classList.toggle("is-privacy-mode", enabled);
  if (!dom.btnPrivacyMode) return;
  dom.btnPrivacyMode.setAttribute("aria-pressed", String(enabled));
  dom.btnPrivacyMode.title = enabled
    ? "Desactivar modo privacidad (Alt+P)"
    : "Modo privacidad: difuminar nombre y RUT (Alt+P)";
  dom.btnPrivacyMode.replaceChildren(svgIcon(enabled ? "eyeOff" : "eye", 12));
}

function togglePrivacyMode() {
  store.togglePrivacyMode();
  showToast(
    state.privacyMode
      ? "Modo privacidad activado (pasa el cursor para revelar)"
      : "Modo privacidad desactivado"
  );
}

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
});

const patientExtras = createPatientExtrasManager({
  LruCache,
  clinical: C,
  callBridge: callEloisaBridge,
  openUrl: openUrlInNewTab,
  getSession: () => state.session,
  onSessionExpired: (msg) => handleSessionLost(msg),
  onUpdated: () => {
    syncHistorySummaryBadge();
    patientSummaryModal.refreshIfOpen();
  },
  showToast,
});

function syncHistorySummaryBadge() {
  if (!dom.btnHistorySummary) return;
  if (state.mode !== "patientHistory") {
    dom.btnHistorySummary.textContent = "Resumen";
    return;
  }
  const ctx = state.patientContext || state.patientAttentions[0] || null;
  const extras = patientExtras.getCached(ctx);
  const count = extras?.attachments?.length || 0;
  dom.btnHistorySummary.textContent = count > 0 ? `Resumen · 📎${count}` : "Resumen";
  dom.btnHistorySummary.title =
    count > 0
      ? `Resumen longitudinal del paciente · ${count} adjunto${count === 1 ? "" : "s"} externo${count === 1 ? "" : "s"}`
      : "Resumen longitudinal instantáneo del paciente (sin IA)";
}

const labOrderModal = createLabOrderModal({
  modalEl: dom.labOrderModal,
  clinical: C,
  pdfViewer,
  loadLogoDataUrl: loadHhrLogoDataUrl,
  loadStoredGroups: () => loadSyncedValue(C.LAB_GROUPS_STORAGE_KEY),
  saveStoredGroups: (groups) => {
    saveSyncedValue(C.LAB_GROUPS_STORAGE_KEY, groups).catch(() => {});
  },
  loadPatientProfile: async (att) => {
    const extras = await patientExtras.load(att);
    return extras ? extras.profile : null;
  },
  showToast,
});

const imagingOrderModal = createImagingOrderModal({
  modalEl: dom.imagingOrderModal,
  clinical: C,
  pdfViewer,
  getAssetUrl: getExtensionAssetUrl,
  loadPdfLib,
  showToast,
});

const anamnesisEditorModal = createAnamnesisEditorModal({
  modalEl: dom.anamnesisEditorModal,
  clinical: C,
  callBridge: callEloisaBridge,
  onSessionExpired: (msg) => handleSessionLost(msg),
  onSaved: ({ att, record, motivo, historia }) => {
    store.applySavedAnamnesis({
      attId: record?.id || att?.id || 0,
      idCita: record?.idCita || att?.idCita || 0,
      motivo,
      historia,
    });
    if (state.mode === "mine") {
      dataLoader.scheduleSessionCacheSync();
    }
  },
  showToast,
});

const aiAssistantModal = createAiAssistantModal({
  modalEl: dom.aiAssistantModal,
  clinical: C,
  callBridge: callEloisaBridge,
  callAiCompletion,
  testAiConnection,
  hasAiHostPermission,
  requestAiHostPermission,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  getLoadedPatientAttentions: (att) => {
    if (!att) return [];
    const pool =
      state.mode === "patientHistory" ? state.patientAttentions : state.myAttentions;
    return pool.filter(
      (a) =>
        (att.idUsuario > 0 && a.idUsuario === att.idUsuario) ||
        (att.rutRaw && a.rutRaw === att.rutRaw)
    );
  },
  onSendToAnamnesisEditor: (att, draftText, draftSourceLabel) => {
    closeAllModals({ except: anamnesisEditorModal });
    anamnesisEditorModal.open(att, state.session, { draftText, draftSourceLabel });
  },
  showToast,
});

const rxTextModal = createRxTextModal({
  modalEl: dom.rxTextModal,
  clinical: C,
  onCopy: copyWithToast,
  onPrintPdf: (docs) => pdfViewer.openDocs(docs, 0),
  getLatestAttention: (attId) => store.findAttentionById(attId),
});

const patientSummaryModal = createPatientSummaryModal({
  modalEl: dom.patientSummaryModal,
  clinical: C,
  onCopy: copyWithToast,
  onOpenFullHistory: (att) => openPatientFullHistory(att),
  onOpenAttachment: (doc) =>
    patientExtras.openAttachment(doc, state.patientContext?.idUsuario || 0),
  getLiveContext: (seedAtt) => {
    if (state.mode === "patientHistory") {
      const ctx = state.patientContext || seedAtt || state.patientAttentions[0] || null;
      const extras = patientExtras.getCached(ctx);
      return {
        attentions: state.patientAttentions,
        patientContext: ctx,
        isFullHistory: true,
        rangeDays: state.patientHistoryRangeDays,
        loading: state.patientLoading,
        profile: extras?.profile || null,
        attachments: extras?.attachments || [],
        farmacosEnUso: extras?.farmacosEnUso || [],
        extrasLoading: patientExtras.isLoading(ctx),
      };
    }
    const target = seedAtt || store.findAttentionById(store.getDisplayedAttentionId());
    const matched = target
      ? state.myAttentions.filter(
          (a) =>
            (target.idUsuario > 0 && a.idUsuario === target.idUsuario) ||
            (target.rutRaw && a.rutRaw === target.rutRaw) ||
            a.id === target.id
        )
      : [];
    const extras = patientExtras.getCached(target);
    return {
      attentions: matched,
      patientContext: target,
      isFullHistory: false,
      rangeDays: state.datePresetDays,
      loading: state.myLoading,
      profile: extras?.profile || null,
      attachments: extras?.attachments || [],
      farmacosEnUso: extras?.farmacosEnUso || [],
      extrasLoading: patientExtras.isLoading(target),
    };
  },
});

const clinicalModals = [
  labOrderModal,
  imagingOrderModal,
  aiAssistantModal,
  anamnesisEditorModal,
  rxTextModal,
  patientSummaryModal,
];

function closeAllModals({ except = null, includePdf = false } = {}) {
  for (const modal of clinicalModals) {
    if (modal !== except) modal.close();
  }
  if (commandPalette !== except) commandPalette.close();
  if (includePdf) pdfViewer.clearCache();
}

function hasBlockingModalOpen() {
  return pdfViewer.isOpen() || clinicalModals.some((modal) => modal.isOpen());
}

const CLINICAL_ACTION_MODALS = {
  lab: labOrderModal,
  imaging: imagingOrderModal,
  ai: aiAssistantModal,
  "edit-anamnesis": anamnesisEditorModal,
};

function handleClinicalAction(att, action) {
  if (!att) return;
  const target = CLINICAL_ACTION_MODALS[action];
  if (!target) return;
  closeAllModals({ except: target });
  target.open(att, state.session);
}

const listView = createListView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onPin: handleSelectAttention,
    onExpand: handleExpandAttention,
    onOpenDocGroup: handleListDocIconClick,
    onOpenRxText: handleOpenRxText,
    onTogglePatientGroup: (key) => store.togglePatientGroup(key),
    onLookupRut: (query) => handleLookupPatientByRut(query),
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
        openRxText: (att) => handleOpenRxText(att),
        openFullHistory: (att) => openPatientFullHistory(att),
        printOption: (att, mode) => printController.handlePrintOption(att, mode),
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
        toggleExpand: () => store.toggleReaderExpanded(),
        toggleFilters: () => dom.btnToggleOptions.click(),
        refresh: () => dom.btnRefresh.click(),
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
    onPrintOption: printController.handlePrintOption,
    onClinicalAction: handleClinicalAction,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onOpenRxText: handleOpenRxText,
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
  onRutLookupState: updateRutLookupStatus,
});

let isRutLookupLoading = false;

function syncRutLookupBar(rawQuery = dom.searchInput.value) {
  if (!dom.rutLookupBar) return;
  const query = String(rawQuery || "").trim();
  const isLikely = Boolean(state.session?.loggedIn) && C.isLikelyRutQuery(query);
  const currentPatientRut =
    state.mode === "patientHistory" ? state.patientContext?.rutRaw || "" : "";
  const queryRut = isLikely ? C.normalizeRut(query) : "";
  const show = isLikely && (!currentPatientRut || queryRut !== currentPatientRut);

  dom.rutLookupBar.classList.toggle("hidden", !show);
  if (!show) {
    if (dom.rutLookupHint) {
      dom.rutLookupHint.textContent = "";
      dom.rutLookupHint.classList.add("hidden");
      dom.rutLookupHint.classList.remove("is-error");
    }
    return;
  }

  const formatted = C.formatRut(queryRut);
  dom.btnLookupByRut.disabled = isRutLookupLoading;
  dom.rutLookupLabel.textContent = isRutLookupLoading
    ? `Buscando RUN ${formatted} en Eloísa…`
    : `Buscar RUN ${formatted} en todo Eloísa`;

  if (!isRutLookupLoading && dom.rutLookupHint) {
    const validDv = C.isValidChileanRut(query);
    if (!validDv) {
      dom.rutLookupHint.textContent = "Verifica el dígito verificador (igual puedes intentar buscar).";
      dom.rutLookupHint.classList.remove("hidden", "is-error");
    } else if (!dom.rutLookupHint.classList.contains("is-error")) {
      dom.rutLookupHint.textContent = "";
      dom.rutLookupHint.classList.add("hidden");
    }
  }
}

function updateRutLookupStatus({ loading, error = "" }) {
  isRutLookupLoading = Boolean(loading);
  syncRutLookupBar(dom.searchInput.value);
  if (!dom.rutLookupHint) return;
  if (error) {
    dom.rutLookupHint.textContent = error;
    dom.rutLookupHint.classList.remove("hidden");
    dom.rutLookupHint.classList.add("is-error");
  } else if (!loading) {
    dom.rutLookupHint.classList.remove("is-error");
    syncRutLookupBar(dom.searchInput.value);
  }
}

async function handleLookupPatientByRut(rawQuery) {
  if (isRutLookupLoading || !state.session?.loggedIn) return;
  const res = await dataLoader.lookupPatientByRut(rawQuery);
  if (res && res.ok) {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
    const ctx = state.patientContext || state.patientAttentions[0] || null;
    if (ctx) patientExtras.load(ctx).catch(() => {});
  }
}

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
  lookupByRut: (rutRaw) => handleLookupPatientByRut(rutRaw),
  clearConflictingFilters: () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
    store.setSearchQuery("", { silent: true });
    store.clearClinicalFilters();
  },
  showToast,
});

function syncFollowButtonUI() {
  if (!dom.btnFollowPatient) return;
  const active = Boolean(state.followActivePatient);
  dom.btnFollowPatient.setAttribute("aria-pressed", String(active));
  dom.btnFollowPatient.title = active
    ? "Siguiendo automáticamente al paciente activo en Eloísa (clic para pausar)"
    : "Seguir automáticamente al paciente activo en Eloísa";
  dom.btnFollowPatient.replaceChildren(
    svgIcon("link", 11.5),
    el("span", { text: "Seguir" })
  );
}

function toggleFollowActivePatient() {
  store.toggleFollowActivePatient();
  if (state.followActivePatient) {
    followPatientController.reset();
    showToast("Seguimiento automático activado");
    syncActivePatientOnce({ forceFollow: true });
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

function updateHeaderUI() {
  dom.sessionSubtitle.textContent =
    state.session && state.session.loggedIn
      ? `${state.session.doctorName} · ${state.session.nodeName}`
      : "Sin sesión activa en Eloísa";

  syncFollowButtonUI();
  syncPrivacyModeUI();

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
  const pinnedAtt = state.pinnedId ? store.findAttentionById(state.pinnedId) : null;
  const alreadyViewingActive = Boolean(
    ap &&
      pinnedAtt &&
      ((ap.rutRaw &&
        (pinnedAtt.rutRaw || C.normalizeRut(pinnedAtt.rutFormatted)) ===
          C.normalizeRut(ap.rutRaw)) ||
        (!ap.rutRaw &&
          ap.name &&
          pinnedAtt.patientName &&
          C.stripAccents(pinnedAtt.patientName).toLowerCase() ===
            C.stripAccents(ap.name).toLowerCase()))
  );
  if (
    state.session?.loggedIn &&
    state.mode === "mine" &&
    !state.followActivePatient &&
    ap &&
    (ap.rutRaw || ap.name) &&
    !state.activePatientDismissed &&
    !alreadyViewingActive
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
    Boolean(state.statusFilter) ||
    Boolean(state.attentionTypeFilter) ||
    Boolean(state.icFilter) ||
    (!isHistory && Boolean(state.openOnlyFilter)) ||
    (!isHistory && state.datePresetDays === -1);
  dom.filterActiveDot.classList.toggle("hidden", !hasActiveFilter);

  if (isHistory && state.patientContext) {
    const shortHistoryName = C.formatShortPatientName(state.patientContext.patientName);
    const subMeta = [
      state.patientContext.rutFormatted ? `RUN ${state.patientContext.rutFormatted}` : "",
      state.patientContext.ageText,
    ]
      .filter(Boolean)
      .join(" · ");
    dom.drilldownPatientName.textContent = shortHistoryName || state.patientContext.patientName;
    dom.drilldownPatientName.title = [state.patientContext.patientName, subMeta]
      .filter(Boolean)
      .join(" · ");
    dom.drilldownPatientSub.textContent = subMeta;
    syncHistorySummaryBadge();
  }

  dom.selectDatePreset.value = String(state.datePresetDays);
  syncRutLookupBar(dom.searchInput.value);
  applySplitRatio();
}

// Reactive store subscription: UI slices stay automatically synchronized
store.subscribe((slices) => {
  if (slices.has("header")) updateHeaderUI();
  else if (slices.has("split")) applySplitRatio();

  if (slices.has("list")) listView.render();
  else if (slices.has("selection")) listView.syncSelection();

  if (slices.has("detail")) detailView.render();
  if (slices.has("list") || slices.has("detail")) patientSummaryModal.refreshIfOpen();
  if (slices.has("prefs")) {
    saveSyncedValue(PREFS_KEY, store.serializePreferences()).catch(() => {});
  }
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

function resetWorkspaceSession({ purgePersistentCaches = false, clearPdfCache = false } = {}) {
  hydrator.cancel();
  dataLoader.resetTransientState();
  patientExtras.clear();
  followPatientController.reset();
  if (purgePersistentCaches) {
    sessionCache.purge().catch(() => {});
    encryptedVault.purge().catch(() => {});
  }
  closeAllModals({ includePdf: clearPdfCache });
}

function handleSessionLost(message) {
  resetWorkspaceSession({ purgePersistentCaches: true, clearPdfCache: true });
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

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  dom.searchInput.value = "";
  dom.btnClearSearch.classList.add("hidden");
  syncRutLookupBar("");
  store.enterPatientHistory(att);
  patientExtras.load(att).catch(() => {});
  await dataLoader.loadPatientHistory();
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
    await encryptedVault.ensureClinicianScope(res.session).catch(() => {});
    await dataLoader.loadMyAttentions();
    if (state.followActivePatient && (res.activePatient || state.activePatientOnScreen)) {
      followPatientController.applyActivePatient(
        res.activePatient || state.activePatientOnScreen
      );
    }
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

async function syncActivePatientOnce({ forceFollow = false } = {}) {
  if (document.visibilityState !== "visible") return;
  if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
  if (!state.session?.loggedIn) {
    await initializeConnection({ silent: true });
    return;
  }
  if (state.mode !== "mine" && !state.followActivePatient) return;
  try {
    const res = await callEloisaBridge({ action: ACTIONS.GET_ACTIVE_PATIENT });
    if (res && res.ok) {
      store.setActivePatient(res.activePatient || null);
      if (
        state.mode === "mine" &&
        Array.isArray(res.scheduledAppointments) &&
        res.scheduledAppointments.length > 0
      ) {
        const changed = store.mergeLiveScheduledAppointments(
          res.scheduledAppointments,
          dataLoader.getActiveRangeBounds()
        );
        if (changed) dataLoader.scheduleSessionCacheSync();
      }
      if (state.followActivePatient && res.activePatient) {
        followPatientController.applyActivePatient(res.activePatient, { force: forceFollow });
      }
    }
  } catch {
    // Non-critical background sync
  }
}

const handleActivePatientSignal = debounce(() => {
  if (state.followActivePatient || state.mode === "mine") {
    syncActivePatientOnce();
  }
}, 120);

function bindEvents() {
  if (dom.btnFollowPatient) {
    dom.btnFollowPatient.addEventListener("click", () => toggleFollowActivePatient());
  }

  dom.btnRefresh.addEventListener("click", () => {
    if (!state.session?.loggedIn) return initializeConnection();
    return state.mode === "patientHistory"
      ? dataLoader.loadPatientHistory()
      : dataLoader.loadMyAttentions({ forceFull: true });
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
    syncRutLookupBar(q);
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
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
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

  dom.searchInput.addEventListener("input", () => {
    dom.btnClearSearch.classList.toggle("hidden", !dom.searchInput.value);
    if (dom.rutLookupHint) dom.rutLookupHint.classList.remove("is-error");
    syncRutLookupBar(dom.searchInput.value);
    applySearch();
  });

  dom.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && C.isLikelyRutQuery(dom.searchInput.value)) {
      e.preventDefault();
      handleLookupPatientByRut(dom.searchInput.value);
    }
  });

  dom.btnLookupByRut.addEventListener("click", () => {
    handleLookupPatientByRut(dom.searchInput.value);
  });

  dom.btnClearSearch.addEventListener("click", () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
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
  dom.btnToggleExpand.addEventListener("click", () => store.toggleReaderExpanded());
  if (dom.btnPrivacyMode) {
    dom.btnPrivacyMode.addEventListener("click", () => togglePrivacyMode());
  }
  syncPrivacyModeUI();

  pdfViewer.bindEvents();
  window.addEventListener("pagehide", () => {
    if (activePatientPollTimer != null) {
      clearInterval(activePatientPollTimer);
      activePatientPollTimer = null;
    }
    if (toastTimer != null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    listView.destroy();
    detailView.destroy();
  });
  window.addEventListener("offline", () => {
    isOffline = true;
    showToast("Sin conexión — esperando red…");
  });
  window.addEventListener("online", () => {
    const wasOffline = isOffline;
    isOffline = false;
    if (wasOffline) showToast("Conexión restablecida · sincronizando…");
    if (!state.session?.loggedIn) {
      initializeConnection({ silent: true });
    } else {
      syncActivePatientOnce();
    }
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event?.reason;
    if (reason && reason.name === "AbortError") {
      event.preventDefault();
      return;
    }
    const now = Date.now();
    if (now - lastUnhandledToastAt > 4000) {
      lastUnhandledToastAt = now;
      showToast("Ocurrió un error inesperado. Intenta actualizar (↻).");
    }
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
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged =
        state.session &&
        (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
      if (wasLoggedOut || userChanged) {
        resetWorkspaceSession({ purgePersistentCaches: userChanged });
        store.clearClinicalMemory();
        showWorkspace();
        store.setSession(s);
        dataLoader.loadMyAttentions();
      } else {
        store.setSession(s);
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  });

  subscribeActivePatientBroadcast(() => {
    handleActivePatientSignal();
  });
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
  bindEvents();
  updateHeaderUI();
  await initializeConnection();

  if (activePatientPollTimer != null) clearInterval(activePatientPollTimer);
  activePatientPollTimer = setInterval(() => {
    syncActivePatientOnce();
  }, 8000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncActivePatientOnce();
  });
  window.addEventListener("focus", () => {
    syncActivePatientOnce();
  });
}

boot();
