/**
 * Central clinical modal registry for the Side Panel.
 * Lazily instantiates all 21 clinical/utility modal controllers on first `.open(...)`
 * while keeping lightweight background stores (`account`, `clinicalTasksStore`,
 * `preconsultDrafts`, `clinicalSources`, `bridgeStatus`) eager, and exposes unified
 * routing (`handleClinicalAction`, `closeAllModals`, `hasBlockingModalOpen`,
 * `clearExternalCaches`).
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
  getExtensionAssetUrl,
  isSyncStorageAvailable,
  loadPdfLib,
  loadHhrLogoDataUrl,
  loadNeutralLogoDataUrl,
  openOrFocusEloisaTab,
} from "./bridge.js";
import { createLazyModal } from "./lazy-modal.js";
import { createAccountFeatures } from "./account-features.js";
import { createExternalBridgesRegistry } from "./external-bridges-registry.js";
import { createLabOrderModal } from "./lab-order-modal.js";
import { createImagingOrderModal } from "./imaging-order-modal.js";
import { createDocumentGenerator } from "./document-generator.js";
import { createDocumentSigningStore } from "./document-signing-assets.js";
import { createAiAssistantModal } from "./ai-assistant-modal.js";
import { createAnamnesisEditorModal } from "./anamnesis-editor-modal.js";
import { createRxTextModal } from "./rx-text-modal.js";
import { createRxScheduleModal } from "./rx-schedule-modal.js";
import { createPatientSummaryModal } from "./patient-summary-modal.js";
import { createRecordExportModal } from "./record-export-modal.js";
import { createReferralReportAction } from "./referral-report.js";
import { createClinicalSnippetsStore } from "./snippet-picker.js";
import { createRayenDirectModals } from "./rayen-direct-registry.js";
import { createSettingsCenterModal } from "./settings-center-modal.js";
import { themeToast, densityToast } from "./topbar-menu.js";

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
 *   getCommandPalette: () => { open?: () => void, close: () => void } | null,
 *   onAccountApplied?: (itemIds: string[]) => void,
 *   onPreconsultNavigate?: (att: Attention) => void,
 *   onCopyDiagnostics?: () => void,
 *   onHospitalizationsChanged?: (() => void) | null,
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
  onHospitalizationsChanged = null,
  onAttentionMutated = () => {},
}) {
  const { state } = store;
  const signingStore = createDocumentSigningStore();
  const snippetsStore = createClinicalSnippetsStore({ loadSyncedValue, saveSyncedValue });

  const labOrderModal = createLazyModal(() =>
    createLabOrderModal({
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
    })
  );

  const imagingOrderModal = createLazyModal(() =>
    createImagingOrderModal({
      modalEl: /** @type {HTMLElement} */ (dom.imagingOrderModal),
      clinical,
      pdfViewer,
      getAssetUrl: getExtensionAssetUrl,
      loadPdfLib,
      signingStore,
      getClinicianScope: () => computeClinicianScope(state.session),
      showToast,
    })
  );

  const documentGenerator = createLazyModal(() =>
    createDocumentGenerator({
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
    })
  );

  const anamnesisEditorModal = createLazyModal(() =>
    createAnamnesisEditorModal({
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
        if (state.mode === "mine") onScheduleSessionCacheSync();
      },
      showToast,
    })
  );

  /** @param {Attention} att @param {string} draftText @param {string} [draftSourceLabel] */
  const sendDraftToAnamnesis = (att, draftText, draftSourceLabel) => {
    closeAllModals({ except: anamnesisEditorModal });
    anamnesisEditorModal.open(att, state.session, { draftText, draftSourceLabel });
  };

  const {
    mmradModal,
    syslabModal,
    exalabModal,
    fichaMedicoModal,
    fichaMedicoClient,
    openHospitalizationReportPdf,
    urgenciaModal,
    urgenciaClient,
    openUrgenciaDauPdf,
    unifiedResultsModal,
    clinicalSources,
    bridgeStatus,
    openVisorSsmo,
    clearExternalCaches,
    getConnectionHealthSummary,
  } = createExternalBridgesRegistry({
    dom,
    store,
    clinical,
    LruCache,
    pdfViewer,
    pdfBundler,
    callEloisaBridge,
    openUrlInNewTab,
    copyWithToast,
    showToast,
    onSessionLost,
    onCopyDiagnostics,
    onHospitalizationsChanged,
    sendDraftToAnamnesis,
    closeAllModals: (opts) => closeAllModals(opts),
  });

  const aiAssistantModal = createLazyModal(() =>
    createAiAssistantModal({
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
    })
  );

  const rxScheduleModal = createLazyModal(() =>
    createRxScheduleModal({
      modalEl: dom.rxScheduleModal || null,
      clinical,
      onPreviewHtml: (doc) => pdfViewer.openHtmlString(doc),
      onPrintHtml: (doc) => pdfViewer.printHtmlString(doc),
      showToast,
    })
  );

  const rxTextModal = createLazyModal(() =>
    createRxTextModal({
      modalEl: dom.rxTextModal,
      clinical,
      onCopy: copyWithToast,
      onPrintPdf: (docs) => pdfViewer.openDocs(docs, 0),
      onOpenSchedule: (att) => handleClinicalAction(att, "rx-schedule"),
      getLatestAttention: (attId) => store.findAttentionById(attId),
    })
  );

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

  const patientSummaryModal = createLazyModal(() =>
    createPatientSummaryModal({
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
    })
  );

  const {
    encounterControlModal,
    prescriptionRenewalModal,
    sicInterconsultModal,
    rayenOrdersModal,
    exportDrugArsenalExcel,
  } = createRayenDirectModals({
    dom,
    clinical,
    callEloisaBridge,
    aiAssistantModal: {
      runQuickZeroPhiPrompt: (opts) => aiAssistantModal.get().runQuickZeroPhiPrompt(opts),
    },
    onOpenEncounterControl: (att) => handleClinicalAction(att, "encounter-control"),
    onAttentionMutated: (payload) => {
      onAttentionMutated(payload);
      if (state.mode === "mine") onScheduleSessionCacheSync();
    },
    onFocusEloisaTab: () => void openOrFocusEloisaTab(),
    onSessionLost,
    showToast,
  });

  const recordExportModal = createLazyModal(() =>
    createRecordExportModal({
      modalEl: dom.recordExportModal,
      clinical,
      store,
      callBridge: callEloisaBridge,
      pdfViewer,
      pdfBundler,
      patientExtras,
      clinicalSources,
      onSessionLost,
    })
  );

  const {
    account,
    accountModal,
    preconsultDrafts,
    preconsultGenerator,
    preconsultModal,
    clinicalTasksStore,
    clinicalTasksModal,
    clinicalTasksIndicator,
    followAccount: followAccountForDrafts,
    tick: tickPreconsult,
  } = createAccountFeatures({
    dom,
    store,
    clinical,
    patientExtras,
    clinicalSources,
    signingStore,
    snippetsStore,
    computeClinicianScope,
    callEloisaBridge,
    showToast,
    onSessionLost,
    onAccountApplied,
    onOpenFullHistory,
    onPreconsultNavigate,
    onOpenAccount: () => openAccount(),
    onOpenClinicalTasks: (att) => openClinicalTasks(att),
    onOpenAiAssistant: (att) => handleClinicalAction(att, "ai"),
  });

  const settingsCenterModal = createLazyModal(() =>
    createSettingsCenterModal({
      modalEl: dom.settingsCenterModal || null,
      getAppearance: () => ({
        theme: state.theme || "light",
        density: state.density || "compact",
        readerExpanded: Boolean(state.readerExpanded),
        canExpand: !(state.mode === "patientHistory" && state.patientHistoryView === "timeline"),
        privacyMode: Boolean(state.privacyMode),
      }),
      onSetTheme: (theme) => {
        store.setTheme(theme);
        showToast(themeToast(state.theme));
      },
      onSetDensity: (density) => {
        store.setDensity(density);
        showToast(densityToast(state.density));
      },
      onToggleExpand: () => store.toggleReaderExpanded(),
      onTogglePrivacy: () => {
        store.togglePrivacyMode();
        showToast(
          state.privacyMode
            ? "Modo privacidad activado (pasa el cursor para revelar)"
            : "Modo privacidad desactivado"
        );
      },
      getAccountStatus: () => account.getStatus(),
      getTasksSummary: () => clinicalTasksStore.getSummary(),
      onOpenAccount: () => openAccount(),
      onSyncAccount: async () => {
        await account.syncNow();
        if (clinicalTasksStore.isLoaded()) await clinicalTasksStore.sync().catch(() => {});
      },
      onSetSyncDrafts: (enabled) => account.setSyncDrafts(enabled),
      onOpenClinicalTasks: () => openClinicalTasks(null),
      onOpenAiAssistant: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        if (att) {
          handleClinicalAction(att, "ai");
        } else {
          closeAllModals({ except: aiAssistantModal });
          aiAssistantModal.open(
            /** @type {Attention} */ (/** @type {unknown} */ ({ id: 0, flags: {} })),
            state.session
          );
        }
      },
      getBridgeHealth: () => getConnectionHealthSummary(),
      onProbeBridges: () => bridgeStatus.probe({ silent: false }),
      onOpenSyslabConfig: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        closeAllModals({ except: syslabModal });
        void syslabModal.open(att, state.session, { openConfig: true });
      },
      onOpenExalabConfig: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        closeAllModals({ except: exalabModal });
        exalabModal.open(att, state.session, { openConfig: true });
      },
      onOpenFichaMedicoConfig: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        closeAllModals({ except: fichaMedicoModal });
        void fichaMedicoModal.open(att, state.session, { openConfig: true });
      },
      onOpenUrgenciaConfig: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        closeAllModals({ except: urgenciaModal });
        void urgenciaModal.open(att, state.session, { openConfig: true });
      },
      onCopyDiagnostics,
      onExportDrugArsenal: exportDrugArsenalExcel,
      getSigningSummary: async () => {
        const scope = computeClinicianScope(state.session);
        if (!scope) return null;
        const profile = await signingStore.load(scope).catch(() => null);
        if (!profile) return null;
        const assets = Array.isArray(profile.assets) ? profile.assets : [];
        return {
          signatureCount: assets.filter((a) => a.kind === "signature").length,
          stampCount: assets.filter((a) => a.kind === "stamp").length,
          subtitle: String(profile.professionalSubtitle || ""),
          variant: String(profile.preferredVariant || "hhr"),
          pageSize: String(profile.preferredPageSize || "a4"),
        };
      },
      onOpenDocumentSigning: () => {
        const id = store.getDisplayedAttentionId();
        const att = id != null ? store.findAttentionById(id) : null;
        closeAllModals({ except: documentGenerator });
        documentGenerator.open(
          att || /** @type {Attention} */ (/** @type {unknown} */ ({ id: 0, patientName: "", flags: {} })),
          state.session
        );
      },
      showToast,
    })
  );

  const clinicalModals = [
    labOrderModal,
    imagingOrderModal,
    documentGenerator,
    aiAssistantModal,
    anamnesisEditorModal,
    rxTextModal,
    rxScheduleModal,
    patientSummaryModal,
    mmradModal,
    syslabModal,
    exalabModal,
    fichaMedicoModal,
    urgenciaModal,
    unifiedResultsModal,
    encounterControlModal,
    prescriptionRenewalModal,
    sicInterconsultModal,
    rayenOrdersModal,
    clinicalTasksModal,
    settingsCenterModal,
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
    fichamedico: fichaMedicoModal,
    urgencia: urgenciaModal,
    "unified-results": unifiedResultsModal,
    ai: aiAssistantModal,
    "edit-anamnesis": anamnesisEditorModal,
    "encounter-control": encounterControlModal,
    "prescription-renewal": prescriptionRenewalModal,
    "sic-interconsult": sicInterconsultModal,
    "rayen-orders": rayenOrdersModal,
    "rx-schedule": rxScheduleModal,
    "record-export": recordExportModal,
  };

  /** @param {Attention | null | undefined} att @param {string} action */
  function handleClinicalAction(att, action) {
    if (!att) return;
    if (action === "preconsult") return openPreconsult(att);
    if (action === "clinical-tasks") return openClinicalTasks(att);
    if (action === "visor-ssmo") return void openVisorSsmo(att);
    if (action === "command-palette") return void getCommandPalette?.()?.open?.();
    if (action === "patient-summary") {
      closeAllModals({ except: patientSummaryModal });
      patientSummaryModal.open(att);
      return void patientExtras.load(att).catch(() => {});
    }
    if (action === "rayen-lab" || action === "rayen-oap") {
      closeAllModals({ except: rayenOrdersModal });
      return void rayenOrdersModal.open(att, state.session, { tab: action === "rayen-oap" ? "oap" : "lab" });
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

  /** @param {Attention | null} [att] */
  function openClinicalTasks(att = null) {
    closeAllModals({ except: clinicalTasksModal });
    clinicalTasksModal.open(att);
  }

  /** @param {import("./settings-center-modal.js").SettingsTabId} [tab] */
  function openSettingsCenter(tab = "appearance") {
    closeAllModals({ except: settingsCenterModal });
    settingsCenterModal.open(tab);
  }

  return {
    modals: {
      labOrderModal,
      imagingOrderModal,
      documentGenerator,
      anamnesisEditorModal,
      aiAssistantModal,
      rxTextModal,
      rxScheduleModal,
      patientSummaryModal,
      mmradModal,
      syslabModal,
      exalabModal,
      fichaMedicoModal,
      urgenciaModal,
      unifiedResultsModal,
      encounterControlModal,
      prescriptionRenewalModal,
      sicInterconsultModal,
      rayenOrdersModal,
      clinicalTasksModal,
      settingsCenterModal,
      recordExportModal,
      accountModal,
      preconsultModal,
    },
    account,
    clinicalTasks: { store: clinicalTasksStore, open: openClinicalTasks, indicator: clinicalTasksIndicator },
    openClinicalTasks,
    openSettingsCenter,
    exportDrugArsenal: exportDrugArsenalExcel,
    preconsult: {
      drafts: preconsultDrafts,
      generator: preconsultGenerator,
      open: openPreconsult,
      tick: tickPreconsult,
      followAccount: followAccountForDrafts,
    },
    sendDraftToAnamnesis,
    clinicalSources,
    fichaMedicoClient,
    openHospitalizationReportPdf,
    urgenciaClient,
    openUrgenciaDauPdf,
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
