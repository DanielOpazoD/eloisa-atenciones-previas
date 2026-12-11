/**
 * SYSLAB Laboratory Results Modal Controller (connected via Mac Mini Express bridge).
 * - Thin UI state & interaction coordinator delegating persistence to `ui/syslab-config-store.js`,
 *   bounded RAM caches + network calls to `ui/syslab-data-controller.js`, order/comparison/trends
 *   actions to `ui/syslab-modal-actions.js`, and stateless rendering to `ui/syslab-results-view.js`,
 *   `ui/syslab-panels-view.js`, and `ui/lab-trends-view.js`.
 */
import { createFocusRestorer } from "./dom.js";
import { buildSyslabHeader, buildSyslabBody, getVisibleSyslabOrders } from "./syslab-results-view.js";
import {
  createSyslabConfigStore,
  SYSLAB_CONFIG_META_KEY,
  SYSLAB_TOKEN_KEY,
} from "./syslab-config-store.js";
import { createSyslabDataController } from "./syslab-data-controller.js";
import {
  createInitialSyslabUiState,
  resetSyslabPatientUiState,
  createSyslabModalActions,
  mountSyslabModalPreservingFocus,
} from "./syslab-modal-actions.js";
import {
  validateSyslabToken,
  extractRutBodyForSyslab,
  orderKey,
} from "../lib/clinical/syslab.js";

export { SYSLAB_CONFIG_META_KEY, SYSLAB_TOKEN_KEY };

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").SanitizedSession} SanitizedSession
 * @typedef {import("./syslab-results-view.js").SyslabOrder} SyslabOrder
 * @typedef {import("./syslab-results-view.js").SyslabFilterMode} SyslabFilterMode
 * @typedef {import("./bridge-config-store.js").BridgeTokenStorageMode} BridgeTokenStorageMode
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   LruCache: new (maxEntries?: number) => { has: (key: string) => boolean, get: (key: string) => unknown, set: (key: string, value: unknown) => void, clear: () => void },
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   hasPermission: (originPattern?: string) => Promise<boolean>,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   checkHealth: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
 *   searchExams: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
 *   fetchDetails: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
 *   fetchPdf: (payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   configStore?: ReturnType<typeof createSyslabConfigStore> | null,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: Parameters<ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>["openMerged"]>[0]) => unknown) | null,
 *   onSendToAnamnesisEditor?: ((att: Attention | null, draftText: string, sourceLabel?: string) => void) | null,
 *   onBridgeEvent?: ((event: { ok: boolean, configured?: boolean, code?: string, detail?: string }) => void) | null,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createSyslabModal({
  modalEl,
  LruCache,
  clinical,
  hasPermission,
  requestPermission,
  checkHealth,
  searchExams,
  fetchDetails,
  fetchPdf,
  loadStoredValue = async () => undefined,
  saveStoredValue = () => {},
  removeStoredValue = async () => {},
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  configStore: providedConfigStore = null,
  openPdfBytes,
  openMergedPdf = null,
  onSendToAnamnesisEditor = null,
  onBridgeEvent = null,
  onCopy,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  const configStore =
    providedConfigStore ||
    createSyslabConfigStore({
      hasPermission,
      requestPermission,
      loadStoredValue,
      saveStoredValue,
      removeStoredValue,
      loadSessionValue,
      saveSessionValue,
      removeSessionValue,
      showToast,
    });
  const data = createSyslabDataController({
    LruCache,
    configStore,
    checkHealth,
    searchExams,
    fetchDetails,
    fetchPdf,
    openPdfBytes,
    openMergedPdf,
  });

  let openFlag = false;
  const ui = createInitialSyslabUiState();

  function isOpen() {
    return openFlag;
  }

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        ui.currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(ui.currentAtt, ui.currentSession)
    );
  }

  function resetPatientViewState() {
    resetSyslabPatientUiState(ui);
    data.resetTransientState();
  }

  function clearCache() {
    data.clearCaches();
    resetPatientViewState();
    ui.healthMsg = "";
    configStore.clearSessionTokenIfVolatile();
  }

  function close() {
    if (!openFlag) return;
    data.cancelPending();
    openFlag = false;
    ui.loading = false;
    ui.comparisonLoading = false;
    ui.trendsLoading = false;
    ui.healthBusy = false;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    focusRestorer.restore();
  }

  function flagAuthError(/** @type {string | undefined} */ msg) {
    ui.configExpanded = true;
    ui.healthTone = "error";
    ui.healthMsg = msg || "Token SYSLAB rechazado.";
  }

  async function handleClearToken() {
    await configStore.clearToken();
    data.clearCaches();
    resetPatientViewState();
    ui.needsConfig = true;
    ui.configExpanded = true;
    ui.healthTone = "info";
    ui.healthMsg = "Token SYSLAB eliminado.";
    showToast("Token SYSLAB eliminado");
    render();
  }

  async function handleTestHealth() {
    const valid = configStore.validateCurrent();
    if (!valid.ok) {
      ui.healthTone = "error";
      ui.healthMsg = valid.error || "Configuración SYSLAB inválida.";
      render();
      return;
    }
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) {
      ui.healthTone = "error";
      ui.healthMsg = `Autoriza primero el acceso opcional a ${configStore.getActiveOriginPattern()}.`;
      render();
      return;
    }
    ui.healthBusy = true;
    ui.healthTone = "info";
    ui.healthMsg = "Probando GET /health en el Mac Mini…";
    render();

    const res = await data.runHealthCheck();
    if (res.stale) return;
    ui.healthBusy = false;
    ui.healthTone = res.ok ? "ok" : "error";
    ui.healthMsg = res.message;
    onBridgeEvent?.({
      ok: Boolean(res.ok),
      configured: true,
      code: res.ok ? "OK" : "SYSLAB_ERROR",
      detail: res.ok ? "Conectado" : "Sin conexión",
    });
    render();
  }

  async function handleSaveAndConnect() {
    const saved = await configStore.persist({ showFeedback: true });
    if (!saved.ok) {
      ui.healthTone = "error";
      ui.healthMsg = saved.error || "Configuración SYSLAB inválida.";
      render();
      return;
    }
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) {
      ui.needsPermission = true;
      ui.needsConfig = false;
      render();
      return;
    }
    ui.needsConfig = false;
    ui.needsPermission = false;
    ui.configExpanded = false;
    ui.healthMsg = "";
    ui.errorMsg = "";
    await runSearch({ forceRefresh: true });
  }

  async function runSearch({ forceRefresh = false } = {}) {
    const plan = await data.queryOrders({ rutBody: ui.currentRutBody, forceRefresh });
    if (plan.kind === "stale") return;
    if (plan.kind === "error") {
      ui.errorMsg = plan.error || "";
      ui.needsConfig = false;
      ui.needsPermission = false;
      ui.loading = false;
      render();
      return;
    }
    if (plan.kind === "needsConfig") {
      ui.needsConfig = true;
      ui.configExpanded = true;
      ui.needsPermission = false;
      ui.loading = false;
      ui.errorMsg = "";
      render();
      focusTokenInput();
      return;
    }
    if (plan.kind === "needsPermission") {
      ui.needsPermission = true;
      ui.needsConfig = false;
      ui.loading = false;
      ui.errorMsg = "";
      render();
      return;
    }
    if (plan.kind === "ok") {
      ui.orders = plan.orders || [];
      ui.needsConfig = false;
      ui.needsPermission = false;
      ui.errorMsg = "";
      ui.loading = false;
      render();
      return;
    }

    ui.needsPermission = false;
    ui.needsConfig = false;
    ui.errorMsg = "";
    ui.loading = true;
    render();

    const res = await data.executeOrdersFetch({
      seq: /** @type {number} */ (plan.seq),
      cacheKey: /** @type {string} */ (plan.cacheKey),
      cfg: plan.cfg,
      rutBody: ui.currentRutBody,
    });
    if (res.kind === "stale") return;
    ui.loading = false;

    if (res.kind === "needsPermission") {
      ui.needsPermission = true;
      onBridgeEvent?.({ ok: false, configured: true, code: "PERMISSION_MISSING", detail: "Sin permiso de host" });
    } else if (res.kind === "authError") {
      flagAuthError(res.message);
      ui.errorMsg = "";
      onBridgeEvent?.({ ok: false, configured: true, code: "SYSLAB_AUTH_ERROR", detail: "Token inválido" });
    } else if (res.kind === "error") {
      ui.errorMsg = res.error || "No se pudieron consultar los exámenes en SYSLAB.";
      onBridgeEvent?.({ ok: false, configured: true, code: "SYSLAB_ERROR", detail: "Sin conexión" });
    } else {
      ui.orders = res.orders || [];
      const liveKeys = new Set(ui.orders.map(orderKey));
      ui.selectedKeys = new Set([...ui.selectedKeys].filter((k) => liveKeys.has(k)));
      if (ui.selectedKeys.size < 2) ui.comparisonOpen = false;
      onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Conectado" });
    }
    render();
  }

  async function handleGrantPermission() {
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) return;
    ui.needsPermission = false;
    await runSearch({ forceRefresh: true });
  }

  const orderActions = createSyslabModalActions({
    ui,
    data,
    getVisibleOrders: () => getVisibleSyslabOrders(buildViewSnapshot()),
    canSendToAnamnesis,
    flagAuthError,
    render,
    onCopy,
    onSendToAnamnesisEditor,
    showToast,
  });

  function focusTokenInput() {
    if (!modalEl) return;
    const tokInput = modalEl.querySelector('[data-syslab-input="token"]');
    if (tokInput && typeof /** @type {HTMLElement} */ (tokInput).focus === "function") {
      /** @type {HTMLElement} */ (tokInput).focus();
    }
  }

  function buildViewSnapshot() {
    const cfg = configStore.getSnapshot();
    return {
      clinical,
      ...ui,
      baseUrl: cfg.baseUrl,
      tokenValue: cfg.tokenValue,
      storageMode: cfg.storageMode,
      activeOriginPattern: cfg.originPattern,
      omittedLinks: data.getOmittedLinks(),
      detailErrors: data.getDetailErrors(),
      detailsCache: data.detailsCache,
      canSendToAnamnesis: canSendToAnamnesis(),
    };
  }

  const viewActions = {
    onClose: close,
    onRefresh: () => runSearch({ forceRefresh: true }),
    onToggleConfig: () => {
      ui.configExpanded = !ui.configExpanded;
      render();
      if (ui.configExpanded && !validateSyslabToken(configStore.getSnapshot().tokenValue).ok) {
        focusTokenInput();
      }
    },
    onTokenChange: (/** @type {string} */ val) => configStore.setTokenValue(val),
    onBaseUrlChange: (/** @type {string} */ val) => configStore.setBaseUrl(val),
    onStorageModeChange: (/** @type {BridgeTokenStorageMode} */ mode) => configStore.setStorageMode(mode),
    onRestoreDefaultUrl: () => {
      configStore.restoreDefaultUrl();
      render();
    },
    onSaveAndConnect: () => handleSaveAndConnect(),
    onTestHealth: () => handleTestHealth(),
    onClearToken: () => handleClearToken(),
    onGrantPermission: () => handleGrantPermission(),
    onRetry: () => runSearch({ forceRefresh: true }),
    onCopySelectedParagraphs: () => orderActions.handleCopySelectedParagraphs({ sendToAnamnesis: false }),
    onOpenComparison: () => orderActions.handleOpenComparison(),
    onToggleTrends: () => orderActions.handleToggleTrends(),
    onCloseTrends: () => {
      ui.trendsOpen = false;
      ui.trendsLoading = false;
      ui.trendsError = "";
      render();
    },
    onTrendsAgeChange: (/** @type {string} */ val) => {
      ui.trendsAgeOverride = String(val || "").replace(/[^\d]/g, "").slice(0, 3);
      render();
    },
    onTrendsSexChange: (/** @type {string} */ val) => {
      ui.trendsSexOverride = val === "Mujer" || val === "Hombre" ? val : "";
      render();
    },
    onClearSelection: () => {
      ui.selectedKeys.clear();
      ui.comparisonOpen = false;
      render();
    },
    onCloseComparison: () => {
      ui.comparisonOpen = false;
      render();
    },
    onCompareFilterChange: (/** @type {SyslabFilterMode} */ nextMode) => {
      ui.compareViewFilter = nextMode;
      render();
    },
    onDetailFilterChange: (/** @type {SyslabFilterMode} */ nextMode) => {
      ui.detailViewFilter = nextMode;
      render();
    },
    onFilterChange: (/** @type {string} */ val) => {
      ui.filterText = val;
      render();
    },
    onToggleSelect: (/** @type {SyslabOrder} */ order) => orderActions.handleToggleSelect(order),
    onQuickCopy: (/** @type {SyslabOrder} */ order) => orderActions.handleQuickCopyCompact(order),
    onToggleOrderDetails: (/** @type {SyslabOrder} */ order) => orderActions.handleToggleOrderDetails(order),
    onOpenPdf: (/** @type {SyslabOrder} */ order) => orderActions.handleOpenPdf(order),
    onOpenPdfBundle: typeof openMergedPdf === "function" ? orderActions.handleOpenPdfBundle : null,
    onToggleTable: (/** @type {string} */ k) => {
      if (ui.expandedTableKeys.has(k)) ui.expandedTableKeys.delete(k);
      else ui.expandedTableKeys.add(k);
      render();
    },
    onOpenTableAbnormal: (/** @type {string} */ k) => {
      ui.expandedTableKeys.add(k);
      ui.detailViewFilter = "abnormal";
      render();
    },
    onCopy: (/** @type {string} */ text, /** @type {string} */ msg) => onCopy(text, msg),
    onSendToAnamnesis: (/** @type {string} */ text) =>
      onSendToAnamnesisEditor?.(ui.currentAtt, text, "Laboratorio SYSLAB"),
  };

  function render() {
    if (!openFlag || !modalEl) return;
    const view = buildViewSnapshot();
    mountSyslabModalPreservingFocus(modalEl, buildSyslabHeader(view, viewActions), buildSyslabBody(view, viewActions));
  }

  /**
   * @param {Attention | null | undefined} att
   * @param {SanitizedSession | null} [session]
   * @param {{ openConfig?: boolean }} [opts]
   */
  async function open(att, session = null, { openConfig = false } = {}) {
    if (!modalEl || (!att && !openConfig)) return;
    if (!openFlag) focusRestorer.capture();
    if (att) {
      const formatted = att.rutFormatted || (att.rutRaw ? clinical.formatRut(att.rutRaw) : "");
      const nextRutBody = extractRutBodyForSyslab(formatted || att.rutRaw || "");
      const rutChanged = nextRutBody !== ui.currentRutBody;

      ui.currentAtt = att;
      ui.currentSession = session || ui.currentSession;
      ui.currentRutBody = nextRutBody;
      ui.currentRutDisplay = formatted;
      ui.currentPatientName = att.patientName || "";

      if (rutChanged) resetPatientViewState();
    } else {
      ui.currentAtt = null;
      ui.currentSession = session || ui.currentSession;
      ui.currentRutBody = "";
      ui.currentRutDisplay = "";
      ui.currentPatientName = "";
    }

    if (openConfig) ui.configExpanded = true;
    openFlag = true;
    modalEl.classList.remove("hidden");
    if (!configStore.getSnapshot().loaded) {
      await configStore.load();
    }
    render();

    if (!validateSyslabToken(configStore.getSnapshot().tokenValue).ok) {
      focusTokenInput();
    } else {
      const closeBtn = modalEl.querySelector('[data-syslab-action="close"]');
      if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
        /** @type {HTMLElement} */ (closeBtn).focus();
      }
    }

    if (att) await runSearch({ forceRefresh: false });
  }

  async function getExportConfig() {
    if (!configStore.getSnapshot().loaded) await configStore.load();
    const cfg = configStore.getSnapshot();
    return { baseUrl: cfg.baseUrl, token: cfg.tokenValue, originPattern: cfg.originPattern };
  }

  return { open, close, isOpen, clearCache, getExportConfig };
}
