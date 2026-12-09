/**
 * Central clinical modal registry for the Side Panel.
 * Instantiates and wires the 12 clinical/utility modals (`labOrderModal`,
 * `imagingOrderModal`, `documentGenerator`, `anamnesisEditorModal`,
 * `aiAssistantModal`, `rxTextModal`, `patientSummaryModal`, `mmradModal`,
 * `syslabModal`, `exalabModal`, `recordExportModal`, `accountModal`) plus the headless external
 * sources (`clinicalSources`) and exposes unified routing (`handleClinicalAction`,
 * `closeAllModals`, `hasBlockingModalOpen`, `clearExternalCaches`), keeping
 * `sidepanel.js` lean with low import fan-out.
 */
import {
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSyncedValue,
  saveSyncedValue,
  removeSyncedValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  hasAiHostPermission,
  requestAiHostPermission,
  callAiCompletion,
  testAiConnection,
  hasMmradPermission,
  requestMmradPermission,
  searchMmradExams,
  fetchMmradReport,
  fetchMmradPdf,
  hasSyslabPermission,
  requestSyslabPermission,
  checkSyslabHealth,
  searchSyslabExams,
  fetchSyslabDetails,
  fetchSyslabPdf,
  requestExalabPermission,
  hasExalabPermission,
  checkExalabBridgeHealth,
  searchExalabBridgeExams,
  fetchExalabBridgePdf,
  getExtensionAssetUrl,
  isSyncStorageAvailable,
  loadPdfLib,
  loadHhrLogoDataUrl,
  loadNeutralLogoDataUrl,
  callFirebase,
  requestHostPermissions,
  openOrFocusEloisaTab,
} from "./bridge.js";
import { createAccountSession } from "./account-session.js";
import { createAccountKeyStore } from "./account-crypto.js";
import { createAccountSyncItems } from "./account-sync-items.js";
import { createAccount } from "./account.js";
import { createAccountModal } from "./account-modal.js";
import { createAiConfigStore } from "./ai-config-store.js";
import { createPreconsultDrafts } from "./preconsult-drafts.js";
import { createPreconsultGenerator } from "./preconsult-generator.js";
import { createPreconsultModal } from "./preconsult-modal.js";
import { createLabOrderModal } from "./lab-order-modal.js";
import { createImagingOrderModal } from "./imaging-order-modal.js";
import { createDocumentGenerator } from "./document-generator.js";
import { createDocumentSigningStore } from "./document-signing-assets.js";
import { createAiAssistantModal } from "./ai-assistant-modal.js";
import { createAnamnesisEditorModal } from "./anamnesis-editor-modal.js";
import { createRxTextModal } from "./rx-text-modal.js";
import { createPatientSummaryModal } from "./patient-summary-modal.js";
import { createMmradModal } from "./mmrad-modal.js";
import { createSyslabModal } from "./syslab-modal.js";
import { createExalabModal } from "./exalab-modal.js";
import { createExalabClient } from "./exalab-client.js";
import { createExalabConfigStore } from "./exalab-config-store.js";
import { createRecordExportModal } from "./record-export-modal.js";
import { createClinicalSources } from "./clinical-sources.js";
import { createReferralReportAction } from "./referral-report.js";
import { createClinicalSnippetsStore } from "./snippet-picker.js";
import { createUnifiedResultsModal } from "./unified-results-modal.js";
import { createEncounterControlModal } from "./encounter-control-modal.js";
import { createPrescriptionRenewalModal } from "./prescription-renewal-modal.js";
import {
  createBridgeStatusIndicator,
  createMacMiniBridgeProber,
} from "./bridge-status-indicator.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<typeof import("./pdf-viewer.js").createPdfViewer>} SidePanelPdfViewer
 * @typedef {ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>} SidePanelPdfBundler
 * @typedef {ReturnType<typeof import("./patient-extras.js").createPatientExtrasManager>} SidePanelPatientExtras
 */

/**
 * @param {{
 *   dom: Record<string, HTMLElement | null>,
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   LruCache: Window["EloisaReliability"]["LruCache"],
 *   pdfViewer: SidePanelPdfViewer,
 *   pdfBundler?: SidePanelPdfBundler | null,
 *   patientExtras: SidePanelPatientExtras,
 *   computeClinicianScope: (session: SanitizedSession | null | undefined) => string,
 *   callEloisaBridge: typeof import("./bridge.js").callEloisaBridge,
 *   openUrlInNewTab: (url: string) => void,
 *   copyWithToast: (text: string, msg: string) => Promise<void> | void,
 *   showToast: (msg: string) => void,
 *   onSessionLost: (msg?: string) => void,
 *   onScheduleSessionCacheSync: () => void,
 *   onOpenFullHistory: (att: Attention) => void,
 *   getCommandPalette: () => { close: () => void } | null,
 *   onAccountApplied?: (itemIds: string[]) => void,
 *   onPreconsultNavigate?: (att: Attention) => void,
 *   onCopyDiagnostics?: () => void,
 *   onAttentionMutated?: (payload: { att: Attention | null, closed?: boolean }) => void,
 * }} deps
 */
export function createModalRegistry({
  dom,
  store,
  clinical,
  LruCache,
  pdfViewer,
  pdfBundler = null,
  patientExtras,
  computeClinicianScope,
  callEloisaBridge,
  openUrlInNewTab,
  copyWithToast,
  showToast,
  onSessionLost,
  onScheduleSessionCacheSync,
  onOpenFullHistory,
  getCommandPalette,
  onAccountApplied = () => {},
  onPreconsultNavigate = () => {},
  onCopyDiagnostics = () => {},
  onAttentionMutated = () => {},
}) {
  const { state } = store;
  const signingStore = createDocumentSigningStore();
  const snippetsStore = createClinicalSnippetsStore({ loadSyncedValue, saveSyncedValue });

  const labOrderModal = createLabOrderModal({
    modalEl: /** @type {HTMLElement} */ (dom.labOrderModal),
    clinical,
    pdfViewer,
    loadLogoDataUrl: loadHhrLogoDataUrl,
    loadStoredGroups: () => loadSyncedValue(clinical.LAB_GROUPS_STORAGE_KEY),
    saveStoredGroups: (groups) => {
      saveSyncedValue(clinical.LAB_GROUPS_STORAGE_KEY, groups).catch(() => {});
    },
    loadPatientProfile: async (att) => {
      const extras = await patientExtras.load(att);
      return extras ? extras.profile : null;
    },
    signingStore,
    getClinicianScope: () => computeClinicianScope(state.session),
    showToast,
  });

  const imagingOrderModal = createImagingOrderModal({
    modalEl: /** @type {HTMLElement} */ (dom.imagingOrderModal),
    clinical,
    pdfViewer,
    getAssetUrl: getExtensionAssetUrl,
    loadPdfLib,
    signingStore,
    getClinicianScope: () => computeClinicianScope(state.session),
    showToast,
  });

  const documentGenerator = createDocumentGenerator({
    dialog: /** @type {HTMLDialogElement} */ (dom.documentGenerator),
    getContext: () => ({
      attention: store.findAttentionById(store.getDisplayedAttentionId()),
      scope: computeClinicianScope(state.session),
      screenPatient: state.activePatientOnScreen,
    }),
    signingStore,
    loadLogo: (variant) => (variant === "hhr" ? loadHhrLogoDataUrl() : loadNeutralLogoDataUrl()),
    printHtml: pdfViewer.printHtmlString,
    snippetsStore,
    showToast,
  });

  const anamnesisEditorModal = createAnamnesisEditorModal({
    modalEl: /** @type {HTMLElement} */ (dom.anamnesisEditorModal),
    clinical,
    callBridge: callEloisaBridge,
    snippetsStore,
    onSessionLost,
    onSaved: ({ att, record, motivo, historia }) => {
      store.applySavedAnamnesis({
        attId: record?.id || att?.id || 0,
        idCita: record?.idCita || att?.idCita || 0,
        motivo,
        historia,
      });
      if (state.mode === "mine") {
        onScheduleSessionCacheSync();
      }
    },
    showToast,
  });

  /**
   * @param {Attention} att
   * @param {string} draftText
   * @param {string} [draftSourceLabel]
   */
  const sendDraftToAnamnesis = (att, draftText, draftSourceLabel) => {
    closeAllModals({ except: anamnesisEditorModal });
    anamnesisEditorModal.open(att, state.session, { draftText, draftSourceLabel });
  };

  const exalabConfigStore = createExalabConfigStore({
    hasPermission: hasExalabPermission,
    requestPermission: requestExalabPermission,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
    showToast,
  });
  const exalabClient = createExalabClient({
    configStore: exalabConfigStore,
    checkBridgeHealth: checkExalabBridgeHealth,
    searchBridgeExams: searchExalabBridgeExams,
    fetchBridgePdf: fetchExalabBridgePdf,
  });

  const clinicalSources = createClinicalSources({
    LruCache,
    getSyslabConfig: () => syslabModal.getExportConfig(),
    hasSyslabPermission,
    searchSyslabExams,
    fetchSyslabDetails,
    fetchSyslabPdf,
    hasMmradPermission,
    searchMmradExams,
    fetchMmradReport,
    fetchMmradPdf,
    hasExalabPermission,
    exalabClient,
  });

  const aiAssistantModal = createAiAssistantModal({
    modalEl: /** @type {HTMLElement} */ (dom.aiAssistantModal),
    clinical,
    callBridge: callEloisaBridge,
    callAiCompletion,
    testAiConnection,
    hasAiHostPermission,
    requestAiHostPermission,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSyncedValue,
    saveSyncedValue,
    removeSyncedValue,
    isSyncStorageAvailable,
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
    loadPatientExtras: (att) => patientExtras.load(att),
    clinicalSources,
    onSendToAnamnesisEditor: sendDraftToAnamnesis,
    onSessionLost,
    showToast,
  });

  const rxTextModal = createRxTextModal({
    modalEl: dom.rxTextModal,
    clinical,
    onCopy: copyWithToast,
    onPrintPdf: (docs) => pdfViewer.openDocs(docs, 0),
    getLatestAttention: (attId) => store.findAttentionById(attId),
  });

  const referralReport = createReferralReportAction({
    pdfViewer: {
      openAsyncPdf: ({ title, loadingMessage, loadPdf }) =>
        pdfViewer.openAsyncPdf({
          title,
          loadingMessage,
          loadPdf: async (ctx) =>
            /** @type {Awaited<ReturnType<Parameters<SidePanelPdfViewer["openAsyncPdf"]>[0]["loadPdf"]>>} */ (
              await loadPdf(ctx)
            ),
        }),
    },
    loadPdfLib,
    clinical,
    clinicalSources,
    getSession: () => state.session,
  });

  const patientSummaryModal = createPatientSummaryModal({
    modalEl: dom.patientSummaryModal,
    clinical,
    onCopy: copyWithToast,
    onOpenFullHistory,
    onOpenAttachment: (doc) =>
      patientExtras.openAttachment(doc, state.patientContext?.idUsuario || 0),
    onOpenReferral: (att, summary) => referralReport.open(att, summary),
    getLiveContext: (seedAtt) => {
      if (state.mode === "patientHistory") {
        const ctx = state.patientContext || seedAtt || state.patientAttentions[0] || null;
        const extras = patientExtras.getCached(ctx);
        return {
          attentions: state.patientAttentions,
          patientContext: /** @type {Attention | null} */ (/** @type {unknown} */ (ctx)),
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
        patientContext: target || null,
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

  const mmradModal = createMmradModal({
    modalEl: dom.mmradModal,
    LruCache,
    clinical,
    hasPermission: hasMmradPermission,
    requestPermission: requestMmradPermission,
    searchExams: searchMmradExams,
    fetchReport: fetchMmradReport,
    fetchPdf: fetchMmradPdf,
    openPdfBytes: ({ bytes, title, fileName }) =>
      pdfViewer.openPdfBlob({ bytes, title, fileName }),
    openExternalUrl: (url) => openUrlInNewTab(url),
    onSendToAnamnesisEditor: sendDraftToAnamnesis,
    onCopy: copyWithToast,
    showToast,
  });

  /** @type {ReturnType<typeof createBridgeStatusIndicator> | null} */
  let bridgeStatusRef = null;

  const syslabModal = createSyslabModal({
    modalEl: dom.syslabModal,
    LruCache,
    clinical,
    hasPermission: hasSyslabPermission,
    requestPermission: requestSyslabPermission,
    checkHealth: checkSyslabHealth,
    searchExams: searchSyslabExams,
    fetchDetails: fetchSyslabDetails,
    fetchPdf: fetchSyslabPdf,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
    openPdfBytes: ({ bytes, title, fileName }) =>
      pdfViewer.openPdfBlob({ bytes, title, fileName }),
    openMergedPdf: pdfBundler ? pdfBundler.openMerged : null,
    onSendToAnamnesisEditor: sendDraftToAnamnesis,
    onBridgeEvent: (ev) => bridgeStatusRef?.recordEvent("syslab", ev),
    onCopy: copyWithToast,
    showToast,
  });

  const exalabModal = createExalabModal({
    modalEl: /** @type {HTMLElement} */ (dom.exalabModal),
    requestPermission: requestExalabPermission,
    openExternalUrl: openUrlInNewTab,
    openPdfBytes: (report) => pdfViewer.openPdfBlob(report),
    openMergedPdf: pdfBundler ? pdfBundler.openMerged : null,
    client: exalabClient,
    configStore: exalabConfigStore,
    clinical,
    onSendToAnamnesisEditor: sendDraftToAnamnesis,
    onCopy: copyWithToast,
    onConfigChanged: () => {
      clinicalSources.clear();
      void bridgeStatusRef?.probe({ silent: true });
    },
    onBridgeEvent: (ev) => bridgeStatusRef?.recordEvent("exalab", ev),
    showToast,
  });

  const bridgeStatus = createBridgeStatusIndicator({
    mount: dom.bridgeStatusSlot || null,
    probeBridges: createMacMiniBridgeProber({
      getSyslabConfig: () => syslabModal.getExportConfig(),
      hasSyslabPermission,
      checkSyslabHealth,
      getExalabConfig: () => exalabConfigStore.ensureLoaded().catch(() => exalabConfigStore.getSnapshot()),
      hasExalabPermission,
      checkExalabSession: () => exalabClient.checkExalabSession(),
      exalabErrorCode: exalabClient.exalabErrorCode,
    }),
    onOpenSyslab: () => {
      const att = store.findAttentionById(store.getDisplayedAttentionId()) || null;
      closeAllModals({ except: syslabModal });
      void syslabModal.open(att, state.session, { openConfig: true });
    },
    onOpenExalab: () => {
      const att = store.findAttentionById(store.getDisplayedAttentionId()) || null;
      closeAllModals({ except: exalabModal });
      exalabModal.open(att, state.session, { openConfig: true });
    },
    onCopyDiagnostics,
    showToast,
  });
  bridgeStatusRef = bridgeStatus;

  const unifiedResultsModal = createUnifiedResultsModal({
    modalEl: dom.unifiedResultsModal || null,
    clinical,
    clinicalSources,
    openPdfBytes: ({ bytes, title, fileName }) =>
      pdfViewer.openPdfBlob({ bytes, title, fileName }),
    openExternalUrl: (url) => openUrlInNewTab(url),
    onOpenSourceModal: (source, att, opts = {}) => {
      if (source === "syslab") {
        closeAllModals({ except: syslabModal });
        void syslabModal.open(att, state.session, opts);
      } else if (source === "exalab") {
        closeAllModals({ except: exalabModal });
        exalabModal.open(att, state.session, opts);
      } else if (source === "mmrad" && att) {
        closeAllModals({ except: mmradModal });
        void mmradModal.open(att, state.session);
      }
    },
    onSendToAnamnesisEditor: sendDraftToAnamnesis,
    onCopy: copyWithToast,
    showToast,
  });

  const encounterControlModal = createEncounterControlModal({
    modalEl: dom.encounterControlModal || null,
    clinical,
    callBridge: callEloisaBridge,
    onAttentionMutated: (payload) => {
      onAttentionMutated(payload);
      if (state.mode === "mine") onScheduleSessionCacheSync();
    },
    onFocusEloisaTab: () => void openOrFocusEloisaTab(),
    onSessionLost,
    showToast,
  });

  const prescriptionRenewalModal = createPrescriptionRenewalModal({
    modalEl: dom.prescriptionRenewalModal || null,
    clinical,
    callBridge: callEloisaBridge,
    onAttentionMutated: (payload) => {
      onAttentionMutated(payload);
      if (state.mode === "mine") onScheduleSessionCacheSync();
    },
    onSessionLost,
    showToast,
  });

  const recordExportModal = createRecordExportModal({
    modalEl: dom.recordExportModal,
    clinical,
    store,
    callBridge: callEloisaBridge,
    pdfViewer,
    pdfBundler,
    patientExtras,
    clinicalSources,
    onSessionLost,
  });

  // Optional extension account: settings only, encrypted before leaving this computer.
  /** @type {ReturnType<typeof createAccount> | null} */
  let accountRef = null;
  const accountItems = createAccountSyncItems({
    loadStoredValue,
    saveStoredValue,
    loadSyncedValue,
    saveSyncedValue,
    signingStore,
    getScope: () => {
      const scope = computeClinicianScope(state.session);
      return scope && (!accountRef || accountRef.matchesClinicianScope(scope)) ? scope : "";
    },
  });
  const account = createAccount({
    session: createAccountSession({
      callFirebase,
      loadStoredValue,
      saveStoredValue,
      removeStoredValue,
      loadSessionValue,
      saveSessionValue,
      removeSessionValue,
    }),
    keyStore: createAccountKeyStore(),
    getItems: accountItems,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    getClinicianScope: () => computeClinicianScope(state.session),
    onApplied: (itemIds) => {
      if (Array.isArray(itemIds) && itemIds.includes("clinical-snippets")) {
        void snippetsStore.load({ force: true });
      }
      onAccountApplied(itemIds);
    },
    onConflict: () => showToast("Sincronización: se conservó la versión más reciente"),
  });
  accountRef = account;
  const accountModal = createAccountModal({
    modalEl: dom.accountModal,
    account,
    itemLabels: () => accountItems().map((item) => item.label),
    requestHostPermissions,
    showToast,
  });

  // Pre-consultation drafts: clinical text, sealed with the account key before it is stored.
  const preconsultDrafts = createPreconsultDrafts({
    getVault: () => account.getDraftVault(),
    loadStoredValue,
    saveStoredValue,
    clinical,
  });
  const preconsultGenerator = createPreconsultGenerator({
    clinical,
    callBridge: callEloisaBridge,
    callAiCompletion,
    aiConfig: createAiConfigStore({
      clinical,
      hasAiHostPermission,
      loadStoredValue,
      saveStoredValue,
      removeStoredValue,
      loadSyncedValue,
      saveSyncedValue,
      removeSyncedValue,
      loadSessionValue,
      saveSessionValue,
      removeSessionValue,
    }),
    hasAiHostPermission,
    requestAiHostPermission,
    loadPatientExtras: (att) => patientExtras.load(att),
    clinicalSources,
    getSession: () => state.session,
    onSessionLost,
  });
  const preconsultModal = createPreconsultModal({
    modalEl: dom.preconsultModal,
    clinical,
    drafts: preconsultDrafts,
    generator: preconsultGenerator,
    getNextAppointment: (att) =>
      clinical.pickNextToPrepare(
        [...state.upcomingAttentions, ...state.myAttentions].filter((row) => clinical.isPreconsultCandidate(row)),
        att,
        (row) => Boolean(preconsultDrafts.find(row))
      ),
    onNavigate: (att) => onPreconsultNavigate(att),
    onOpenAccount: () => openAccount(),
    onOpenAiAssistant: (att) => handleClinicalAction(att, "ai"),
    showToast,
  });

  let preconsultTicks = 0;
  let draftsOwner = "";
  let draftsCloud = false;
  /** Drafts follow the account: readable only while unlocked; cloud upload only when opted in. */
  function followAccountForDrafts() {
    const vault = account.getDraftVault();
    const owner = vault ? vault.uid : "";
    const cloud = Boolean(vault && vault.cloudSync !== false);
    if (owner === draftsOwner) {
      if (owner && cloud && !draftsCloud) {
        draftsCloud = true;
        preconsultDrafts.sync().catch(() => {});
      } else {
        draftsCloud = cloud;
      }
      return;
    }
    draftsOwner = owner;
    draftsCloud = cloud;
    if (!owner) preconsultDrafts.forget();
    else preconsultDrafts.load().then(() => (cloud ? preconsultDrafts.sync() : null)).catch(() => {});
    preconsultModal.refreshIfOpen();
  }
  account.subscribe(followAccountForDrafts);

  const clinicalModals = [
    labOrderModal,
    imagingOrderModal,
    documentGenerator,
    aiAssistantModal,
    anamnesisEditorModal,
    rxTextModal,
    patientSummaryModal,
    mmradModal,
    syslabModal,
    exalabModal,
    unifiedResultsModal,
    encounterControlModal,
    prescriptionRenewalModal,
    recordExportModal,
    accountModal,
    preconsultModal,
  ];

  /** @param {{ except?: unknown, includePdf?: boolean }} [opts] */
  function closeAllModals({ except = null, includePdf = false } = {}) {
    bridgeStatus.close();
    for (const modal of clinicalModals) {
      if (modal !== except) modal.close();
    }
    const palette = getCommandPalette?.();
    if (palette && palette !== except) palette.close();
    if (includePdf) pdfViewer.clearCache();
  }

  function hasBlockingModalOpen() {
    return pdfViewer.isOpen() || clinicalModals.some((modal) => modal.isOpen());
  }

  /** @type {Record<string, { open: (att: Attention, session?: SanitizedSession | null) => unknown, close: () => void, isOpen: () => boolean }>} */
  const CLINICAL_ACTION_MODALS = {
    lab: labOrderModal,
    imaging: imagingOrderModal,
    "generate-document": documentGenerator,
    mmrad: mmradModal,
    syslab: syslabModal,
    exalab: exalabModal,
    "unified-results": unifiedResultsModal,
    ai: aiAssistantModal,
    "edit-anamnesis": anamnesisEditorModal,
    "encounter-control": encounterControlModal,
    "prescription-renewal": prescriptionRenewalModal,
    "record-export": recordExportModal,
  };

  /** @param {Attention | null | undefined} att @param {string} action */
  function handleClinicalAction(att, action) {
    if (!att) return;
    if (action === "preconsult") {
      openPreconsult(att);
      return;
    }
    if (action === "exalab" && !state.session?.loggedIn) return;
    const target = Object.prototype.hasOwnProperty.call(CLINICAL_ACTION_MODALS, action)
      ? CLINICAL_ACTION_MODALS[action]
      : null;
    if (!target) return;
    closeAllModals({ except: target });
    target.open(att, state.session);
  }

  function openAccount() {
    closeAllModals({ except: accountModal });
    accountModal.open();
  }

  /** @param {Attention | null | undefined} att @param {{ generate?: boolean }} [opts] */
  function openPreconsult(att, opts = {}) {
    if (!att) return;
    closeAllModals({ except: preconsultModal });
    preconsultModal.open(att, opts);
  }

  /** Periodic pass: pushes waiting drafts and picks up the ones from other computers. */
  async function tickPreconsult() {
    followAccountForDrafts();
    if (!preconsultDrafts.isLoaded()) return;
    preconsultTicks += 1;
    if (preconsultTicks % 5 === 0 || (await preconsultDrafts.hasPending().catch(() => false))) {
      await preconsultDrafts.sync().catch(() => {});
    }
  }

  function clearExternalCaches() {
    mmradModal.clearCache();
    syslabModal.clearCache();
    unifiedResultsModal.clearCache();
    exalabConfigStore.clearSessionTokenIfVolatile();
    clinicalSources.clear();
  }

  async function getConnectionHealthSummary() {
    const [sysCfg, exSnap, mmradPerm] = await Promise.all([
      Promise.resolve(syslabModal.getExportConfig?.()).catch(() => null),
      exalabConfigStore.ensureLoaded().catch(() => exalabConfigStore.getSnapshot()),
      hasMmradPermission().catch(() => false),
    ]);
    const syslabReady = Boolean(sysCfg && sysCfg.token);
    const syslabPerm = syslabReady
      ? await hasSyslabPermission(sysCfg?.originPattern || undefined).catch(() => false)
      : false;
    const exBridge = exSnap?.mode === "bridge";
    const exHasTok = Boolean(exBridge && exSnap?.tokenValue && exSnap.tokenValue.length >= 32);
    const exPerm = await hasExalabPermission(exSnap?.originPattern).catch(() => false);
    return {
      syslab: !syslabReady ? "Sin token" : syslabPerm ? "Mac mini OK" : "Sin permiso",
      exalab: exBridge
        ? !exHasTok
          ? "Mac mini (sin token)"
          : exPerm
            ? "Mac mini OK"
            : "Mac mini (sin permiso)"
        : exPerm
          ? "Chrome local OK"
          : "Chrome local (sin permiso)",
      mmrad: mmradPerm ? "Permiso OK" : "Sin permiso",
    };
  }

  return {
    modals: {
      labOrderModal,
      imagingOrderModal,
      documentGenerator,
      anamnesisEditorModal,
      aiAssistantModal,
      rxTextModal,
      patientSummaryModal,
      mmradModal,
      syslabModal,
      exalabModal,
      unifiedResultsModal,
      encounterControlModal,
      prescriptionRenewalModal,
      recordExportModal,
      accountModal,
      preconsultModal,
    },
    account,
    preconsult: {
      drafts: preconsultDrafts,
      generator: preconsultGenerator,
      open: openPreconsult,
      tick: tickPreconsult,
      followAccount: followAccountForDrafts,
    },
    sendDraftToAnamnesis,
    clinicalSources,
    clinicalModals,
    closeAllModals,
    hasBlockingModalOpen,
    handleClinicalAction,
    openAccount,
    clearExternalCaches,
    getConnectionHealthSummary,
    bridgeStatus,
  };
}
