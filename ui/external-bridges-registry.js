/**
 * External diagnostic bridges & lazy modals sub-registry:
 *  - Eager lightweight config/session stores (`syslabConfigStore`, `exalabConfigStore`, `exalabClient`)
 *  - Headless `clinicalSources` aggregator and topbar `bridgeStatus` indicator
 *  - Lazy UI modals (`mmradModal`, `syslabModal`, `exalabModal`, `unifiedResultsModal`)
 *  - 1-click Rayen Visor Clínico SSMO opener (`openVisorSsmo`)
 *
 * Keeping the config stores eager while deferring the 4 heavy modal controllers ensures
 * health probing, auto-reconnect, and AI/export source aggregation never wake dormant UI.
 */
import {
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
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
  hasExalabCookiePermission,
  checkExalabBridgeHealth,
  searchExalabBridgeExams,
  fetchExalabBridgePdf,
  syncExalabBridgeSession,
  subscribeExalabSessionSynced,
  hasFichaMedicoPermission,
  requestFichaMedicoPermission,
  probeFichaMedicoSession,
  loginFichaMedico,
  selectFichaMedicoFacility,
  validateFichaMedicoMfa,
  searchFichaMedicoEpisodes,
  fetchFichaMedicoPdf,
  hasUrgenciaPermission,
  requestUrgenciaPermission,
  loginUrgencia,
  validateUrgenciaOtp,
  selectUrgenciaProfile,
  searchUrgenciaEpisodes,
  fetchUrgenciaDauPdf,
} from "./bridge.js";
import { createLazyModal } from "./lazy-modal.js";
import { createMmradModal } from "./mmrad-modal.js";
import { createSyslabModal } from "./syslab-modal.js";
import { createSyslabConfigStore } from "./syslab-config-store.js";
import { createExalabModal } from "./exalab-modal.js";
import { createExalabClient } from "./exalab-client.js";
import { createExalabConfigStore } from "./exalab-config-store.js";
import { createFichaMedicoVault } from "./fichamedico-vault.js";
import { createFichaMedicoClient } from "./fichamedico-client.js";
import { createFichaMedicoModal } from "./fichamedico-modal.js";
import { createUrgenciaVault } from "./urgencia-vault.js";
import { createUrgenciaClient } from "./urgencia-client.js";
import { createUrgenciaModal } from "./urgencia-modal.js";
import { createClinicalSources } from "./clinical-sources.js";
import { createUnifiedResultsModal } from "./unified-results-modal.js";
import {
  createBridgeStatusIndicator,
  createMacMiniBridgeProber,
  buildConnectionHealthSummary,
} from "./bridge-status-indicator.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<typeof import("./pdf-viewer.js").createPdfViewer>} SidePanelPdfViewer
 * @typedef {ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>} SidePanelPdfBundler
 */

/**
 * @param {{
 *   dom: Record<string, HTMLElement | null>,
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   LruCache: Window["EloisaReliability"]["LruCache"],
 *   pdfViewer: SidePanelPdfViewer,
 *   pdfBundler?: SidePanelPdfBundler | null,
 *   callEloisaBridge: typeof import("./bridge.js").callEloisaBridge,
 *   openUrlInNewTab: (url: string) => void,
 *   copyWithToast: (text: string, msg: string) => Promise<void> | void,
 *   showToast: (msg: string) => void,
 *   onSessionLost: (msg?: string) => void,
 *   onCopyDiagnostics: () => void,
 *   onHospitalizationsChanged?: (() => void) | null,
 *   sendDraftToAnamnesis: (att: Attention | null | undefined, draftText: string, draftSourceLabel?: string) => void,
 *   closeAllModals: (opts?: { except?: unknown, includePdf?: boolean }) => void,
 * }} deps
 */
export function createExternalBridgesRegistry({
  dom,
  store,
  clinical,
  LruCache,
  pdfViewer,
  pdfBundler = null,
  callEloisaBridge,
  openUrlInNewTab,
  copyWithToast,
  showToast,
  onSessionLost,
  onCopyDiagnostics,
  onHospitalizationsChanged = null,
  sendDraftToAnamnesis,
  closeAllModals,
}) {
  const { state } = store;

  const syslabConfigStore = createSyslabConfigStore({
    hasPermission: hasSyslabPermission,
    requestPermission: requestSyslabPermission,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
    showToast,
  });

  async function getSyslabExportConfig() {
    if (!syslabConfigStore.getSnapshot().loaded) await syslabConfigStore.load();
    const cfg = syslabConfigStore.getSnapshot();
    return { baseUrl: cfg.baseUrl, token: cfg.tokenValue, originPattern: cfg.originPattern };
  }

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
    syncBridgeSession: syncExalabBridgeSession,
    hasDirectPermission: () => hasExalabPermission(),
    hasCookiePermission: hasExalabCookiePermission,
    isAutoSyncEnabled: () => exalabConfigStore.isAutoSyncEnabled(),
  });

  /** Lazy local pdf.js text extraction for official Ficha Médico epicrisis PDFs. @param {Uint8Array} bytes */
  async function extractLocalPdfText(bytes) {
    const modUrl = new URL("../vendor/pdfjs/pdf.mjs", import.meta.url).href;
    const { getDocument, GlobalWorkerOptions } = await import(modUrl);
    GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.mjs", import.meta.url).href;
    const task = getDocument({
      data: bytes.slice(),
      useWasm: false,
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    try {
      const doc = await task.promise;
      /** @type {string[]} */
      const lines = [];
      for (let i = 1; i <= doc.numPages; i += 1) {
        const page = await doc.getPage(i);
        const content = /** @type {{ items: Array<{ str?: string, hasEOL?: boolean }> }} */ (
          await page.getTextContent()
        );
        lines.push(content.items.map((item) => `${item.str || ""}${item.hasEOL ? "\n" : " "}`).join(""));
        page.cleanup();
      }
      return lines.join("\n");
    } finally {
      await task.destroy().catch(() => {});
    }
  }

  const fichaMedicoVault = createFichaMedicoVault({
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
  });

  const fichaMedicoClient = createFichaMedicoClient({
    LruCache,
    vault: fichaMedicoVault,
    hasPermission: hasFichaMedicoPermission,
    requestPermission: requestFichaMedicoPermission,
    probeSession: probeFichaMedicoSession,
    login: loginFichaMedico,
    selectFacility: selectFichaMedicoFacility,
    validateMfa: validateFichaMedicoMfa,
    searchEpisodes: searchFichaMedicoEpisodes,
    fetchPdf: fetchFichaMedicoPdf,
    extractPdfText: extractLocalPdfText,
  });

  const urgenciaVault = createUrgenciaVault({
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
  });

  const urgenciaClient = createUrgenciaClient({
    LruCache,
    vault: urgenciaVault,
    hasPermission: hasUrgenciaPermission,
    requestPermission: requestUrgenciaPermission,
    login: loginUrgencia,
    validateOtp: validateUrgenciaOtp,
    selectProfile: selectUrgenciaProfile,
    searchEpisodes: searchUrgenciaEpisodes,
    fetchPdf: fetchUrgenciaDauPdf,
    extractPdfText: extractLocalPdfText,
  });

  const clinicalSources = createClinicalSources({
    LruCache,
    getSyslabConfig: getSyslabExportConfig,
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
    fichaMedicoClient,
    urgenciaClient,
  });

  /** @type {ReturnType<typeof createBridgeStatusIndicator> | null} */
  let bridgeStatusRef = null;

  const mmradModal = createLazyModal(() =>
    createMmradModal({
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
    })
  );

  const syslabModal = createLazyModal(() =>
    createSyslabModal({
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
      configStore: syslabConfigStore,
      openPdfBytes: ({ bytes, title, fileName }) =>
        pdfViewer.openPdfBlob({ bytes, title, fileName }),
      openMergedPdf: pdfBundler ? pdfBundler.openMerged : null,
      onSendToAnamnesisEditor: sendDraftToAnamnesis,
      onBridgeEvent: (ev) => bridgeStatusRef?.recordEvent("syslab", ev),
      onCopy: copyWithToast,
      showToast,
    })
  );

  const exalabModal = createLazyModal(() =>
    createExalabModal({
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
    })
  );

  const fichaMedicoModal = createLazyModal(() =>
    createFichaMedicoModal({
      modalEl: dom.fichaMedicoModal || null,
      client: fichaMedicoClient,
      clinical,
      openPdfBytes: (report) => pdfViewer.openPdfBlob(report),
      openExternalUrl: openUrlInNewTab,
      onSendToAnamnesisEditor: sendDraftToAnamnesis,
      onCopy: copyWithToast,
      onConnected: () => onHospitalizationsChanged?.(),
      showToast,
    })
  );

  const urgenciaModal = createLazyModal(() =>
    createUrgenciaModal({
      modalEl: dom.urgenciaModal || null,
      client: urgenciaClient,
      clinical,
      openPdfBytes: (report) => pdfViewer.openPdfBlob(report),
      openExternalUrl: openUrlInNewTab,
      onSendToAnamnesisEditor: sendDraftToAnamnesis,
      onCopy: copyWithToast,
      onConnected: () => onHospitalizationsChanged?.(),
      showToast,
    })
  );

  /**
   * 1-click official DAU PDF opener used by the inline `DAU` chip in the Detail View.
   * @param {Attention} att
   * @param {import("../lib/clinical/urgencia.js").UrgenciaDauEpisode} episode
   */
  async function openUrgenciaDauPdf(att, episode) {
    showToast("Obteniendo DAU oficial desde Urgencias…");
    const res = await urgenciaClient.downloadDauPdf(episode, {
      patientName: att?.patientName || episode.patientName || "",
    });
    if (!res.ok) {
      showToast(res.error);
      if (res.code === "URGENCIA_AUTH_REQUIRED" || res.code === "URGENCIA_PERMISSION_DENIED") {
        closeAllModals({ except: urgenciaModal });
        void urgenciaModal.open(att, state.session, { openConfig: true });
      }
      return;
    }
    pdfViewer.openPdfBlob({ bytes: res.bytes, title: res.title, fileName: res.fileName });
  }

  /**
   * 1-click official hospitalization PDF opener used by the inline `Hosp` chip in the Detail View.
   * @param {Attention} att
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationEpisode} episode
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationReportType} [reportType]
   */
  async function openHospitalizationReportPdf(att, episode, reportType = "epicrisis") {
    showToast("Obteniendo informe oficial desde Ficha Médico…");
    const res = await fichaMedicoClient.downloadReportPdf(episode, reportType, {
      patientName: att?.patientName || episode.patientName || "",
    });
    if (!res.ok) {
      showToast(res.error);
      if (res.code === "FICHAMEDICO_AUTH_REQUIRED" || res.code === "FICHAMEDICO_PERMISSION_DENIED") {
        closeAllModals({ except: fichaMedicoModal });
        void fichaMedicoModal.open(att, state.session, { openConfig: true });
      }
      return;
    }
    pdfViewer.openPdfBlob({ bytes: res.bytes, title: res.title, fileName: res.fileName });
  }

  const bridgeStatus = createBridgeStatusIndicator({
    mount: dom.bridgeStatusSlot || null,
    probeBridges: createMacMiniBridgeProber({
      getSyslabConfig: getSyslabExportConfig,
      hasSyslabPermission,
      checkSyslabHealth,
      getExalabConfig: () =>
        exalabConfigStore.ensureLoaded().catch(() => exalabConfigStore.getSnapshot()),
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
      exalabModal.open(att, state.session, { autoReconnect: true });
    },
    onCopyDiagnostics,
    showToast,
  });
  bridgeStatusRef = bridgeStatus;

  subscribeExalabSessionSynced((ev) => {
    if (ev?.ok) {
      bridgeStatus.recordEvent("exalab", {
        ok: true,
        configured: true,
        code: "OK",
        detail: "Sesión activa",
      });
      if (!exalabModal.isOpen()) showToast("Puente Exalab reconectado automáticamente");
    }
  });

  /** Opens Rayen's authenticated Visor Clínico SSMO link for a patient in 1 click. @param {Attention | null | undefined} att */
  async function openVisorSsmo(att) {
    if (!att) return;
    if (!state.session?.loggedIn) {
      showToast("Inicia sesión en Eloísa para abrir el Visor SSMO");
      return;
    }
    const rutRaw = clinical.normalizeVisorRut(att.rutRaw || att.rutFormatted || "");
    if (!rutRaw) {
      showToast("Este paciente no tiene un RUN válido para el Visor SSMO");
      return;
    }
    showToast("Consultando Visor Clínico SSMO…");
    const res = await callEloisaBridge({
      action: clinical.ACTIONS.FETCH_VISOR_SSMO_URL,
      rutRaw,
      idUsuario: Number(att.idUsuario || 0),
    }).catch(() => null);
    if (res && clinical.isSessionLost(res)) {
      onSessionLost(typeof res.error === "string" ? res.error : undefined);
      return;
    }
    const safeUrl = res?.ok ? clinical.validateVisorSsmoUrl(res.url) : "";
    if (!safeUrl) {
      showToast(
        (res && typeof res.error === "string" && res.error) ||
          "No se pudo abrir el Visor Clínico SSMO"
      );
      return;
    }
    openUrlInNewTab(safeUrl);
    showToast("Visor Clínico SSMO abierto en nueva pestaña");
  }

  const unifiedResultsModal = createLazyModal(() =>
    createUnifiedResultsModal({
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
        } else if (source === "fichamedico") {
          closeAllModals({ except: fichaMedicoModal });
          void fichaMedicoModal.open(att, state.session, opts);
        } else if (source === "urgencia") {
          closeAllModals({ except: urgenciaModal });
          void urgenciaModal.open(att, state.session, opts);
        }
      },
      onOpenVisorSsmo: (att) => openVisorSsmo(att),
      onSendToAnamnesisEditor: sendDraftToAnamnesis,
      onCopy: copyWithToast,
      showToast,
    })
  );

  function clearExternalCaches() {
    mmradModal.clearCache();
    syslabModal.clearCache();
    fichaMedicoModal.clearCache();
    urgenciaModal.clearCache();
    unifiedResultsModal.clearCache();
    syslabConfigStore.clearSessionTokenIfVolatile();
    exalabConfigStore.clearSessionTokenIfVolatile();
    fichaMedicoClient.clearCache(true);
    urgenciaClient.clearCache(true);
    clinicalSources.clear();
  }

  const getConnectionHealthSummary = async () => {
    const [base, fmReady, urgReady] = await Promise.all([
      buildConnectionHealthSummary({
        getSyslabConfig: getSyslabExportConfig,
        getExalabConfig: () =>
          exalabConfigStore.ensureLoaded().catch(() => exalabConfigStore.getSnapshot()),
        hasSyslabPermission,
        hasExalabPermission,
        hasMmradPermission,
      }),
      fichaMedicoClient.checkReadiness().catch(() => ({ status: "Sin configurar" })),
      urgenciaClient.checkReadiness().catch(() => ({ status: "Sin configurar" })),
    ]);
    return { ...base, fichamedico: fmReady.status, urgencia: urgReady.status };
  };

  return {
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
  };
}
