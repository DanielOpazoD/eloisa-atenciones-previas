/**
 * SYSLAB Laboratory Results Modal Controller (connected via Mac Mini Express bridge).
 * - Thin UI state & interaction coordinator delegating persistence to `ui/syslab-config-store.js`,
 *   bounded RAM caches + network calls to `ui/syslab-data-controller.js`, and stateless rendering
 *   to `ui/syslab-results-view.js`, `ui/syslab-panels-view.js`, and `ui/lab-trends-view.js`.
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
  SYSLAB_DETAILS_MAX_BATCH,
  validateSyslabToken,
  extractRutBodyForSyslab,
  orderKey,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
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
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: Record<string, unknown>) => unknown) | null,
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
  openPdfBytes,
  openMergedPdf = null,
  onSendToAnamnesisEditor = null,
  onBridgeEvent = null,
  onCopy,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  const configStore = createSyslabConfigStore({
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
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  let currentRutBody = "";
  let currentRutDisplay = "";
  let currentPatientName = "";

  // Config drawer & health banner UI state
  let configExpanded = false;
  let healthBusy = false;
  let healthMsg = "";
  /** @type {"info"|"ok"|"error"} */
  let healthTone = "info";

  // Search, selection, comparison & trends UI state
  let loading = false;
  let needsPermission = false;
  let needsConfig = false;
  let errorMsg = "";
  let filterText = "";
  /** @type {SyslabFilterMode} */
  let detailViewFilter = "essential";
  /** @type {SyslabOrder[]} */
  let orders = [];
  /** @type {Set<string>} */
  let expandedOrderKeys = new Set();
  /** @type {Set<string>} */
  let expandedTableKeys = new Set();
  /** @type {Set<string>} */
  let loadingDetailKeys = new Set();
  /** @type {Set<string>} */
  let loadingQuickCopyKeys = new Set();
  /** @type {Set<string>} */
  let loadingPdfKeys = new Set();
  /** @type {Set<string>} */
  let selectedKeys = new Set();
  let comparisonOpen = false;
  let comparisonLoading = false;
  let multiCopyLoading = false;
  let comparisonError = "";
  /** @type {"essential"|"abnormal"|"all"} */
  let compareViewFilter = "essential";

  let trendsOpen = false;
  let trendsLoading = false;
  let trendsError = "";
  let trendsAgeOverride = "";
  let trendsSexOverride = "";

  function isOpen() {
    return openFlag;
  }

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
    );
  }

  function resetPatientViewState() {
    orders = [];
    expandedOrderKeys = new Set();
    expandedTableKeys = new Set();
    loadingDetailKeys = new Set();
    loadingQuickCopyKeys = new Set();
    loadingPdfKeys = new Set();
    selectedKeys = new Set();
    comparisonOpen = false;
    comparisonLoading = false;
    comparisonError = "";
    trendsOpen = false;
    trendsLoading = false;
    trendsError = "";
    trendsAgeOverride = "";
    trendsSexOverride = "";
    filterText = "";
    errorMsg = "";
    data.resetTransientState();
  }

  function clearCache() {
    data.clearCaches();
    resetPatientViewState();
    healthMsg = "";
    configStore.clearSessionTokenIfVolatile();
  }

  function close() {
    if (!openFlag) return;
    data.cancelPending();
    openFlag = false;
    loading = false;
    comparisonLoading = false;
    trendsLoading = false;
    healthBusy = false;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    focusRestorer.restore();
  }

  function flagAuthError(/** @type {string | undefined} */ msg) {
    configExpanded = true;
    healthTone = "error";
    healthMsg = msg || "Token SYSLAB rechazado.";
  }

  async function handleClearToken() {
    await configStore.clearToken();
    data.clearCaches();
    resetPatientViewState();
    needsConfig = true;
    configExpanded = true;
    healthTone = "info";
    healthMsg = "Token SYSLAB eliminado.";
    showToast("Token SYSLAB eliminado");
    render();
  }

  async function handleTestHealth() {
    const valid = configStore.validateCurrent();
    if (!valid.ok) {
      healthTone = "error";
      healthMsg = valid.error || "Configuración SYSLAB inválida.";
      render();
      return;
    }
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) {
      healthTone = "error";
      healthMsg = `Autoriza primero el acceso opcional a ${configStore.getActiveOriginPattern()}.`;
      render();
      return;
    }
    healthBusy = true;
    healthTone = "info";
    healthMsg = "Probando GET /health en el Mac Mini…";
    render();

    const res = await data.runHealthCheck();
    if (res.stale) return;
    healthBusy = false;
    healthTone = res.ok ? "ok" : "error";
    healthMsg = res.message;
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
      healthTone = "error";
      healthMsg = saved.error || "Configuración SYSLAB inválida.";
      render();
      return;
    }
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) {
      needsPermission = true;
      needsConfig = false;
      render();
      return;
    }
    needsConfig = false;
    needsPermission = false;
    configExpanded = false;
    healthMsg = "";
    errorMsg = "";
    await runSearch({ forceRefresh: true });
  }

  async function runSearch({ forceRefresh = false } = {}) {
    const plan = await data.queryOrders({ rutBody: currentRutBody, forceRefresh });
    if (plan.kind === "stale") return;
    if (plan.kind === "error") {
      errorMsg = plan.error || "";
      needsConfig = false;
      needsPermission = false;
      loading = false;
      render();
      return;
    }
    if (plan.kind === "needsConfig") {
      needsConfig = true;
      configExpanded = true;
      needsPermission = false;
      loading = false;
      errorMsg = "";
      render();
      focusTokenInput();
      return;
    }
    if (plan.kind === "needsPermission") {
      needsPermission = true;
      needsConfig = false;
      loading = false;
      errorMsg = "";
      render();
      return;
    }
    if (plan.kind === "ok") {
      orders = plan.orders || [];
      needsConfig = false;
      needsPermission = false;
      errorMsg = "";
      loading = false;
      render();
      return;
    }

    needsPermission = false;
    needsConfig = false;
    errorMsg = "";
    loading = true;
    render();

    const res = await data.executeOrdersFetch({
      seq: /** @type {number} */ (plan.seq),
      cacheKey: /** @type {string} */ (plan.cacheKey),
      cfg: plan.cfg,
      rutBody: currentRutBody,
    });
    if (res.kind === "stale") return;
    loading = false;

    if (res.kind === "needsPermission") {
      needsPermission = true;
      onBridgeEvent?.({ ok: false, configured: true, code: "PERMISSION_MISSING", detail: "Sin permiso de host" });
    } else if (res.kind === "authError") {
      flagAuthError(res.message);
      errorMsg = "";
      onBridgeEvent?.({ ok: false, configured: true, code: "SYSLAB_AUTH_ERROR", detail: "Token inválido" });
    } else if (res.kind === "error") {
      errorMsg = res.error || "No se pudieron consultar los exámenes en SYSLAB.";
      onBridgeEvent?.({ ok: false, configured: true, code: "SYSLAB_ERROR", detail: "Sin conexión" });
    } else {
      orders = res.orders || [];
      const liveKeys = new Set(orders.map(orderKey));
      selectedKeys = new Set([...selectedKeys].filter((k) => liveKeys.has(k)));
      if (selectedKeys.size < 2) comparisonOpen = false;
      onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Conectado" });
    }
    render();
  }

  async function handleGrantPermission() {
    const granted = await configStore.ensureHostPermission({ interactive: true });
    if (!granted) return;
    needsPermission = false;
    await runSearch({ forceRefresh: true });
  }

  async function ensureLinksLoaded(/** @type {string[]} */ links) {
    const outcome = await data.fetchMissingDetails(links);
    if (outcome.authError) flagAuthError(outcome.error);
    return outcome;
  }

  async function handleToggleOrderDetails(/** @type {SyslabOrder} */ order) {
    const k = orderKey(order);
    if (!k) return;
    if (expandedOrderKeys.has(k)) {
      expandedOrderKeys.delete(k);
      render();
      return;
    }
    expandedOrderKeys.add(k);
    if (data.detailsCache.has(k) || data.getOmittedLinks().has(k) || !order.link) {
      render();
      return;
    }
    loadingDetailKeys.add(k);
    data.getDetailErrors().delete(k);
    render();

    try {
      const outcome = await ensureLinksLoaded([order.link]);
      if (outcome.stale) return;
      loadingDetailKeys.delete(k);
      if (!outcome.ok) {
        data.getDetailErrors().set(k, outcome.error || "No se pudieron cargar los resultados.");
      }
      render();
    } catch (err) {
      loadingDetailKeys.delete(k);
      data.getDetailErrors().set(k, `Error al leer resultados: ${err && err.message ? err.message : err}`);
      render();
    }
  }

  async function handleQuickCopyCompact(/** @type {SyslabOrder} */ order) {
    const k = orderKey(order);
    if (!k || !order.link || loadingQuickCopyKeys.has(k)) return;

    if (!data.detailsCache.has(k) && !data.getOmittedLinks().has(k)) {
      loadingQuickCopyKeys.add(k);
      render();
      try {
        const outcome = await ensureLinksLoaded([order.link]);
        if (outcome.stale) return;
        loadingQuickCopyKeys.delete(k);
        render();
        if (!outcome.ok) {
          showToast(outcome.error || "No se pudo leer la orden para resumir");
          return;
        }
      } catch (err) {
        loadingQuickCopyKeys.delete(k);
        render();
        showToast(`Error al resumir orden: ${err && err.message ? err.message : err}`);
        return;
      }
    }

    if (data.getOmittedLinks().has(k)) {
      showToast("Orden pendiente de validación en SYSLAB");
      return;
    }
    const compactText = buildSyslabUltraCompactText(order, data.detailsCache.get(k));
    if (!compactText) {
      showToast("Sin resultados resumibles en esta orden");
      return;
    }
    await onCopy(compactText, "Párrafo clínico ultra-resumido copiado");
  }

  function handleToggleSelect(/** @type {SyslabOrder} */ order) {
    const k = orderKey(order);
    if (!k || !order.link) return;
    if (selectedKeys.has(k)) {
      selectedKeys.delete(k);
      if (selectedKeys.size < 2) comparisonOpen = false;
    } else {
      if (selectedKeys.size >= SYSLAB_DETAILS_MAX_BATCH) {
        showToast(`Puedes comparar hasta ${SYSLAB_DETAILS_MAX_BATCH} órdenes a la vez`);
        return;
      }
      selectedKeys.add(k);
    }
    render();
  }

  async function handleOpenComparison() {
    const chosen = orders.filter((o) => selectedKeys.has(orderKey(o)) && o.link);
    if (chosen.length < 2) return;
    trendsOpen = false;
    comparisonOpen = true;
    comparisonError = "";
    comparisonLoading = true;
    render();

    try {
      const outcome = await ensureLinksLoaded(chosen.map((o) => o.link).filter((link) => typeof link === "string"));
      if (outcome.stale) return;
      comparisonLoading = false;
      if (!outcome.ok) {
        comparisonError = outcome.error || "No se pudieron comparar las órdenes seleccionadas.";
      }
      render();
    } catch (err) {
      comparisonLoading = false;
      comparisonError = `Error al comparar resultados: ${err && err.message ? err.message : err}`;
      render();
    }
  }

  async function handleToggleTrends() {
    if (trendsOpen) {
      trendsOpen = false;
      trendsLoading = false;
      trendsError = "";
      render();
      return;
    }
    const candidates = orders.filter((o) => o && o.link).slice(0, 6);
    trendsOpen = true;
    comparisonOpen = false;
    trendsError = "";

    const missing = /** @type {string[]} */ (
      candidates
        .map((o) => o.link)
        .filter(
          (link) => typeof link === "string" && !data.detailsCache.has(link) && !data.getOmittedLinks().has(link)
        )
    );
    if (!missing.length) {
      trendsLoading = false;
      render();
      return;
    }

    trendsLoading = true;
    render();
    try {
      const outcome = await ensureLinksLoaded(missing);
      if (outcome.stale) return;
      trendsLoading = false;
      if (!outcome.ok) {
        trendsError = outcome.error || "No se pudieron cargar los resultados para tendencias.";
      }
      render();
    } catch (err) {
      trendsLoading = false;
      trendsError = `Error al cargar tendencias: ${err && err.message ? err.message : err}`;
      render();
    }
  }

  async function handleCopySelectedParagraphs({ sendToAnamnesis = false } = {}) {
    const chosen = orders.filter((o) => selectedKeys.has(orderKey(o)) && o.link);
    if (chosen.length < 2 || multiCopyLoading) return;

    const needsFetch = chosen.some(
      (o) => !data.detailsCache.has(orderKey(o)) && !data.getOmittedLinks().has(orderKey(o))
    );
    if (needsFetch) {
      multiCopyLoading = true;
      render();
      try {
        const outcome = await ensureLinksLoaded(chosen.map((o) => o.link).filter((link) => typeof link === "string"));
        if (outcome.stale) return;
        multiCopyLoading = false;
        render();
        if (!outcome.ok) {
          showToast(outcome.error || "No se pudieron leer las órdenes seleccionadas");
          return;
        }
      } catch (err) {
        multiCopyLoading = false;
        render();
        showToast(`Error al leer órdenes: ${err && err.message ? err.message : err}`);
        return;
      }
    }

    const text = buildSyslabMultiOrderUltraCompactText(chosen, data.detailsCache);
    if (!text) {
      showToast("Sin resultados validados para resumir en las órdenes seleccionadas");
      return;
    }
    if (sendToAnamnesis && canSendToAnamnesis()) {
      onSendToAnamnesisEditor?.(currentAtt, text, "Laboratorio SYSLAB");
      return;
    }
    await onCopy(text, `${chosen.length} párrafos Lab HHR copiados`);
  }

  async function handleOpenPdf(/** @type {SyslabOrder} */ order) {
    if (!order.link) return;
    const k = orderKey(order);
    if (loadingPdfKeys.has(k)) return;
    loadingPdfKeys.add(k);
    render();

    const outcome = await data.fetchAndOpenPdf(order);
    if (outcome.stale) return;
    loadingPdfKeys.delete(k);
    if (!outcome.ok) {
      if (outcome.authError) {
        flagAuthError(outcome.error);
      } else {
        showToast(outcome.error || "No se pudo descargar el PDF de SYSLAB");
      }
    }
    render();
  }

  /** @param {"selected" | "visible" | "recent" | "abnormal"} mode */
  function handleOpenPdfBundle(mode) {
    data.openPdfBundle({
      mode,
      orders,
      selectedKeys,
      visibleOrders: getVisibleSyslabOrders(buildViewSnapshot()),
      patientName: currentPatientName,
    });
  }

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
      currentAtt,
      currentPatientName,
      currentRutDisplay,
      currentRutBody,
      baseUrl: cfg.baseUrl,
      tokenValue: cfg.tokenValue,
      storageMode: cfg.storageMode,
      configExpanded,
      needsConfig,
      needsPermission,
      activeOriginPattern: cfg.originPattern,
      loading,
      errorMsg,
      healthBusy,
      healthMsg,
      healthTone,
      orders,
      expandedOrderKeys,
      expandedTableKeys,
      loadingDetailKeys,
      loadingQuickCopyKeys,
      loadingPdfKeys,
      omittedLinks: data.getOmittedLinks(),
      detailErrors: data.getDetailErrors(),
      detailsCache: data.detailsCache,
      selectedKeys,
      comparisonOpen,
      comparisonLoading,
      comparisonError,
      trendsOpen,
      trendsLoading,
      trendsError,
      trendsAgeOverride,
      trendsSexOverride,
      multiCopyLoading,
      detailViewFilter,
      compareViewFilter,
      filterText,
      canSendToAnamnesis: canSendToAnamnesis(),
    };
  }

  const viewActions = {
    onClose: close,
    onRefresh: () => runSearch({ forceRefresh: true }),
    onToggleConfig: () => {
      configExpanded = !configExpanded;
      render();
      if (configExpanded && !validateSyslabToken(configStore.getSnapshot().tokenValue).ok) {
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
    onCopySelectedParagraphs: () => handleCopySelectedParagraphs({ sendToAnamnesis: false }),
    onOpenComparison: () => handleOpenComparison(),
    onToggleTrends: () => handleToggleTrends(),
    onCloseTrends: () => {
      trendsOpen = false;
      trendsLoading = false;
      trendsError = "";
      render();
    },
    onTrendsAgeChange: (/** @type {string} */ val) => {
      trendsAgeOverride = String(val || "").replace(/[^\d]/g, "").slice(0, 3);
      render();
    },
    onTrendsSexChange: (/** @type {string} */ val) => {
      trendsSexOverride = val === "Mujer" || val === "Hombre" ? val : "";
      render();
    },
    onClearSelection: () => {
      selectedKeys.clear();
      comparisonOpen = false;
      render();
    },
    onCloseComparison: () => {
      comparisonOpen = false;
      render();
    },
    onCompareFilterChange: (/** @type {SyslabFilterMode} */ nextMode) => {
      compareViewFilter = nextMode;
      render();
    },
    onDetailFilterChange: (/** @type {SyslabFilterMode} */ nextMode) => {
      detailViewFilter = nextMode;
      render();
    },
    onFilterChange: (/** @type {string} */ val) => {
      filterText = val;
      render();
    },
    onToggleSelect: (/** @type {SyslabOrder} */ order) => handleToggleSelect(order),
    onQuickCopy: (/** @type {SyslabOrder} */ order) => handleQuickCopyCompact(order),
    onToggleOrderDetails: (/** @type {SyslabOrder} */ order) => handleToggleOrderDetails(order),
    onOpenPdf: (/** @type {SyslabOrder} */ order) => handleOpenPdf(order),
    onOpenPdfBundle: typeof openMergedPdf === "function" ? handleOpenPdfBundle : null,
    onToggleTable: (/** @type {string} */ k) => {
      if (expandedTableKeys.has(k)) expandedTableKeys.delete(k);
      else expandedTableKeys.add(k);
      render();
    },
    onOpenTableAbnormal: (/** @type {string} */ k) => {
      expandedTableKeys.add(k);
      detailViewFilter = "abnormal";
      render();
    },
    onCopy: (/** @type {string} */ text, /** @type {string} */ msg) => onCopy(text, msg),
    onSendToAnamnesis: (/** @type {string} */ text) =>
      onSendToAnamnesisEditor?.(currentAtt, text, "Laboratorio SYSLAB"),
  };

  function render() {
    if (!openFlag || !modalEl) return;
    const prevBody = modalEl.querySelector?.(".mmrad-body");
    const prevScrollTop = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {HTMLInputElement | null} */ (document.activeElement) : null;
    const filterWasFocused = Boolean(activeEl?.dataset?.syslabInput === "filter");
    const filterSelStart = filterWasFocused && activeEl ? activeEl.selectionStart : null;
    const filterSelEnd = filterWasFocused && activeEl ? activeEl.selectionEnd : null;

    const view = buildViewSnapshot();
    const nextBody = buildSyslabBody(view, viewActions);
    modalEl.replaceChildren(buildSyslabHeader(view, viewActions), nextBody);

    if (prevScrollTop > 0 && nextBody && typeof nextBody.scrollTop === "number") {
      nextBody.scrollTop = prevScrollTop;
    }
    if (filterWasFocused) {
      const nextFilter = /** @type {HTMLInputElement | null} */ (
        nextBody?.querySelector?.('[data-syslab-input="filter"]') ?? null
      );
      if (nextFilter && typeof nextFilter.focus === "function") {
        nextFilter.focus();
        if (
          typeof filterSelStart === "number" &&
          typeof filterSelEnd === "number" &&
          typeof nextFilter.setSelectionRange === "function"
        ) {
          nextFilter.setSelectionRange(filterSelStart, filterSelEnd);
        }
      }
    }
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
      const rutChanged = nextRutBody !== currentRutBody;

      currentAtt = att;
      currentSession = session || currentSession;
      currentRutBody = nextRutBody;
      currentRutDisplay = formatted;
      currentPatientName = att.patientName || "";

      if (rutChanged) resetPatientViewState();
    } else {
      currentAtt = null;
      currentSession = session || currentSession;
      currentRutBody = "";
      currentRutDisplay = "";
      currentPatientName = "";
    }

    if (openConfig) configExpanded = true;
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
