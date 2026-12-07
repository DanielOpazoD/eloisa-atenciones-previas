/**
 * SYSLAB Laboratory Results Modal (connected via Mac Mini Express bridge + ngrok HTTPS tunnel).
 * - Uses optional_host_permissions + Bearer SYSLAB_EXTENSION_TOKEN (never mirrored to browser sync storage).
 * - Minimalist clinical presentation: compact scannable order cards, 1-click ultra-compact paragraph
 *   copy (`HTO 44% RGB 8900 PMN 70% BUN 30 Creat 1.2 ... PCR 50 mg/L Troponina US ...`), optional
 *   1-click send to open Eloísa Anamnesis editor, deduplicated Esenciales/Alterados/Todos table,
 *   chronological 2–3 order comparison, and official PDF viewer integration.
 * - Bounded in-memory RAM cache purged on logout/clinician switch.
 */
import { createFocusRestorer } from "./dom.js";
import { sanitizeDownloadFileName } from "./binary.js";
import { buildSyslabHeader, buildSyslabBody, getVisibleSyslabOrders } from "./syslab-results-view.js";
import {
  buildSyslabPdfBundleRequest,
  describeSyslabOrder,
  fetchSyslabOrderPdf,
  isSyslabAuthError,
} from "./syslab-pdf-menu.js";
import {
  DEFAULT_SYSLAB_BASE_URL,
  SYSLAB_DETAILS_MAX_BATCH,
  normalizeSyslabBaseUrl,
  getSyslabOriginPattern,
  validateSyslabToken,
  extractRutBodyForSyslab,
  orderKey,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabOrderClipboardText,
} from "../lib/clinical/syslab.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

export const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";
export const SYSLAB_TOKEN_KEY = "eloisa_ap_syslab_token_v1";

function sanitizeFileName(raw) {
  return sanitizeDownloadFileName(raw, "laboratorio_syslab");
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   LruCache: any,
 *   clinical: any,
 *   hasPermission: (originPattern?: string) => Promise<boolean>,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   checkHealth: (payload: any) => Promise<any>,
 *   searchExams: (payload: any) => Promise<any>,
 *   fetchDetails: (payload: any) => Promise<any>,
 *   fetchPdf: (payload: any) => Promise<any>,
 *   loadStoredValue?: (key: string) => Promise<any>,
 *   saveStoredValue?: (key: string, val: any) => any,
 *   removeStoredValue?: (key: string) => Promise<any>,
 *   loadSessionValue?: (key: string) => Promise<any>,
 *   saveSessionValue?: (key: string, val: any) => Promise<any>,
 *   removeSessionValue?: (key: string) => Promise<any>,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: any) => any) | null,
 *   onSendToAnamnesisEditor?: ((att: any, draftText: string, sourceLabel?: string) => void) | null,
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
  onCopy,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  const ordersCache = new LruCache(30);
  const detailsCache = new LruCache(60);

  let openFlag = false;
  let requestSeq = 0;

  // Active patient & session context (enables direct send-to-Anamnesis on own open encounters)
  /** @type {any} */
  let currentAtt = null;
  /** @type {any} */
  let currentSession = null;
  let currentRutBody = "";
  let currentRutDisplay = "";
  let currentPatientName = "";

  // Bridge config (token NEVER goes to browser sync storage)
  let baseUrl = DEFAULT_SYSLAB_BASE_URL;
  let tokenValue = "";
  /** @type {"session"|"local"} */
  let storageMode = "session";
  let configLoaded = false;
  let configExpanded = false;
  let healthBusy = false;
  let healthMsg = "";
  /** @type {"info"|"ok"|"error"} */
  let healthTone = "info";

  // Search & detail view state
  let loading = false;
  let needsPermission = false;
  let needsConfig = false;
  let errorMsg = "";
  let filterText = "";
  /** @type {"essential"|"abnormal"|"all"} */
  let detailViewFilter = "essential";
  /** @type {any[]} */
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
  let omittedLinks = new Set();
  /** @type {Map<string, string>} */
  let detailErrors = new Map();

  // Multi-order comparison state (max 3 selected = 1 server batch)
  /** @type {Set<string>} */
  let selectedKeys = new Set();
  let comparisonOpen = false;
  let comparisonLoading = false;
  let multiCopyLoading = false;
  let comparisonError = "";
  /** @type {"essential"|"abnormal"|"all"} */
  let compareViewFilter = "essential";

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

  function getActiveOriginPattern() {
    return getSyslabOriginPattern(baseUrl) || getSyslabOriginPattern(DEFAULT_SYSLAB_BASE_URL);
  }

  function clearCache() {
    requestSeq += 1;
    ordersCache.clear();
    detailsCache.clear();
    orders = [];
    expandedOrderKeys = new Set();
    expandedTableKeys = new Set();
    loadingDetailKeys = new Set();
    loadingQuickCopyKeys = new Set();
    loadingPdfKeys = new Set();
    omittedLinks = new Set();
    detailErrors = new Map();
    selectedKeys = new Set();
    comparisonOpen = false;
    comparisonLoading = false;
    comparisonError = "";
    filterText = "";
    errorMsg = "";
    healthMsg = "";
    if (storageMode === "session") {
      tokenValue = "";
      configLoaded = false;
    }
  }

  function close() {
    if (!openFlag) return;
    requestSeq += 1;
    openFlag = false;
    loading = false;
    comparisonLoading = false;
    healthBusy = false;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    focusRestorer.restore();
  }

  async function loadSavedConfig() {
    try {
      const [meta, sessionTok, localTok] = await Promise.all([
        loadStoredValue(SYSLAB_CONFIG_META_KEY),
        loadSessionValue(SYSLAB_TOKEN_KEY),
        loadStoredValue(SYSLAB_TOKEN_KEY),
      ]);
      if (meta && typeof meta === "object") {
        const clean = normalizeSyslabBaseUrl(meta.baseUrl);
        if (clean) baseUrl = clean;
        if (meta.storageMode === "local" || meta.storageMode === "session") {
          storageMode = meta.storageMode;
        }
      }
      const resolvedTok = String(sessionTok || localTok || "").trim();
      tokenValue = resolvedTok;
      configLoaded = true;
    } catch {
      configLoaded = true;
    }
  }

  async function persistConfig({ showFeedback = true } = {}) {
    const cleanUrl = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanUrl) {
      healthTone = "error";
      healthMsg = "URL inválida. Usa https://… (o http://127.0.0.1 / localhost).";
      render();
      return false;
    }
    const tokCheck = validateSyslabToken(tokenValue);
    if (!tokCheck.ok) {
      healthTone = "error";
      healthMsg = tokCheck.error || "Token SYSLAB inválido.";
      render();
      return false;
    }

    baseUrl = cleanUrl;
    tokenValue = tokCheck.token;
    saveStoredValue(SYSLAB_CONFIG_META_KEY, {
      baseUrl,
      storageMode,
    });

    if (storageMode === "local") {
      saveStoredValue(SYSLAB_TOKEN_KEY, tokenValue);
      await removeSessionValue(SYSLAB_TOKEN_KEY);
    } else {
      await saveSessionValue(SYSLAB_TOKEN_KEY, tokenValue);
      await removeStoredValue(SYSLAB_TOKEN_KEY);
    }

    if (showFeedback) {
      showToast(
        storageMode === "local"
          ? "Token SYSLAB guardado en este navegador"
          : "Token SYSLAB guardado solo en RAM de sesión"
      );
    }
    return true;
  }

  async function handleClearToken() {
    tokenValue = "";
    await Promise.all([
      removeSessionValue(SYSLAB_TOKEN_KEY),
      removeStoredValue(SYSLAB_TOKEN_KEY),
    ]);
    ordersCache.clear();
    detailsCache.clear();
    orders = [];
    selectedKeys = new Set();
    comparisonOpen = false;
    needsConfig = true;
    configExpanded = true;
    errorMsg = "";
    healthTone = "info";
    healthMsg = "Token SYSLAB eliminado.";
    showToast("Token SYSLAB eliminado");
    render();
  }

  async function ensureHostPermission({ interactive = false } = {}) {
    const originPattern = getActiveOriginPattern();
    if (!originPattern) return false;
    const already = await hasPermission(originPattern);
    if (already) return true;
    if (!interactive) return false;
    const granted = await requestPermission(originPattern);
    if (!granted) {
      showToast(`Permiso para ${originPattern} no otorgado`);
    }
    return granted;
  }

  async function handleTestHealth() {
    const cleanUrl = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanUrl) {
      healthTone = "error";
      healthMsg = "URL inválida. Usa https://… (o http://127.0.0.1 / localhost).";
      render();
      return;
    }
    const tokCheck = validateSyslabToken(tokenValue);
    if (!tokCheck.ok) {
      healthTone = "error";
      healthMsg = tokCheck.error || "Token SYSLAB inválido.";
      render();
      return;
    }
    baseUrl = cleanUrl;
    tokenValue = tokCheck.token;

    const granted = await ensureHostPermission({ interactive: true });
    if (!granted) {
      healthTone = "error";
      healthMsg = `Autoriza primero el acceso opcional a ${getActiveOriginPattern()}.`;
      render();
      return;
    }

    healthBusy = true;
    healthTone = "info";
    healthMsg = "Probando GET /health en el Mac Mini…";
    render();

    const seq = requestSeq;
    try {
      const res = await checkHealth({ baseUrl, token: tokenValue });
      if (seq !== requestSeq) return;
      healthBusy = false;
      if (res && res.ok && res.connected) {
        healthTone = "ok";
        const label = [res.service, res.version].filter(Boolean).join(" v");
        healthMsg = `Conectado (${label || "puente SYSLAB activo"}).`;
      } else {
        healthTone = "error";
        healthMsg = (res && res.error) || "El puente SYSLAB no respondió connected: true.";
      }
      render();
    } catch (err) {
      if (seq !== requestSeq) return;
      healthBusy = false;
      healthTone = "error";
      healthMsg = `Error de red: ${err && err.message ? err.message : err}`;
      render();
    }
  }

  async function handleSaveAndConnect() {
    const saved = await persistConfig({ showFeedback: true });
    if (!saved) return;
    const granted = await ensureHostPermission({ interactive: true });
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
    if (!currentRutBody) {
      errorMsg = "Este paciente no tiene un RUT válido (5–9 dígitos) para consultar SYSLAB.";
      needsConfig = false;
      needsPermission = false;
      loading = false;
      render();
      return;
    }

    const tokCheck = validateSyslabToken(tokenValue);
    if (!tokCheck.ok || !normalizeSyslabBaseUrl(baseUrl)) {
      needsConfig = true;
      configExpanded = true;
      needsPermission = false;
      loading = false;
      errorMsg = "";
      render();
      focusTokenInput();
      return;
    }

    const seq = ++requestSeq;
    const cacheKey = `${baseUrl}|${currentRutBody}`;
    if (!forceRefresh && ordersCache.has(cacheKey)) {
      orders = ordersCache.get(cacheKey) || [];
      needsConfig = false;
      needsPermission = false;
      errorMsg = "";
      loading = false;
      render();
      return;
    }

    const granted = await ensureHostPermission({ interactive: false });
    if (seq !== requestSeq) return;
    if (!granted) {
      needsPermission = true;
      needsConfig = false;
      loading = false;
      errorMsg = "";
      render();
      return;
    }

    needsPermission = false;
    needsConfig = false;
    errorMsg = "";
    loading = true;
    render();

    try {
      const res = await searchExams({
        baseUrl,
        token: tokenValue,
        rut: currentRutBody,
      });
      if (seq !== requestSeq) return;
      loading = false;

      if (!res || !res.ok) {
        if (res?.code === ERROR_CODES.SYSLAB_PERMISSION_DENIED) {
          needsPermission = true;
        } else if (
          res?.code === ERROR_CODES.SYSLAB_AUTH_ERROR ||
          res?.code === ERROR_CODES.SYSLAB_INVALID_CONFIG
        ) {
          configExpanded = true;
          healthTone = "error";
          const doubleHint =
            tokenValue.length > 100
              ? ` (${tokenValue.length} caracteres: revisa si se pegó dos veces).`
              : "";
          healthMsg = `${res.error || "Credencial SYSLAB rechazada."}${doubleHint}`;
          errorMsg = "";
        } else {
          errorMsg = (res && res.error) || "No se pudieron consultar los exámenes en SYSLAB.";
        }
        render();
        return;
      }

      orders = Array.isArray(res.data) ? res.data : [];
      ordersCache.set(cacheKey, orders);
      const liveKeys = new Set(orders.map(orderKey));
      selectedKeys = new Set([...selectedKeys].filter((k) => liveKeys.has(k)));
      if (selectedKeys.size < 2) comparisonOpen = false;
      render();
    } catch (err) {
      if (seq !== requestSeq) return;
      loading = false;
      errorMsg = `Error al consultar SYSLAB: ${err && err.message ? err.message : err}`;
      render();
    }
  }

  async function handleGrantPermission() {
    const granted = await ensureHostPermission({ interactive: true });
    if (!granted) return;
    needsPermission = false;
    await runSearch({ forceRefresh: true });
  }

  async function fetchMissingDetails(linksToLoad) {
    const unique = [...new Set(linksToLoad.filter(Boolean))];
    const missing = unique.filter((l) => !detailsCache.has(l) && !omittedLinks.has(l));
    if (!missing.length) return { ok: true };

    const seq = requestSeq;
    const res = await fetchDetails({
      baseUrl,
      token: tokenValue,
      links: missing,
    });
    if (seq !== requestSeq) return { ok: false, stale: true };

    if (!res || !res.ok) {
      if (res?.code === ERROR_CODES.SYSLAB_AUTH_ERROR) {
        configExpanded = true;
        healthTone = "error";
        healthMsg = res.error || "Token SYSLAB rechazado.";
      }
      return {
        ok: false,
        error: (res && res.error) || "No se pudieron leer los resultados de laboratorio.",
      };
    }

    for (const item of res.data || []) {
      if (item && item.url) {
        detailsCache.set(item.url, item);
        omittedLinks.delete(item.url);
      }
    }
    for (const omitted of res.omittedUrls || []) {
      if (omitted) omittedLinks.add(omitted);
    }
    return { ok: true };
  }

  async function handleToggleOrderDetails(order) {
    const k = orderKey(order);
    if (!k) return;
    if (expandedOrderKeys.has(k)) {
      expandedOrderKeys.delete(k);
      render();
      return;
    }

    expandedOrderKeys.add(k);
    if (detailsCache.has(k) || omittedLinks.has(k) || !order.link) {
      render();
      return;
    }

    loadingDetailKeys.add(k);
    detailErrors.delete(k);
    render();

    try {
      const outcome = await fetchMissingDetails([order.link]);
      if (outcome.stale) return;
      loadingDetailKeys.delete(k);
      if (!outcome.ok) {
        detailErrors.set(k, outcome.error || "No se pudieron cargar los resultados.");
      }
      render();
    } catch (err) {
      loadingDetailKeys.delete(k);
      detailErrors.set(k, `Error al leer resultados: ${err && err.message ? err.message : err}`);
      render();
    }
  }

  /**
   * 1-click fast path: fetches order details if needed and immediately copies the
   * ultra-compact clinical paragraph without even having to expand the card.
   */
  async function handleQuickCopyCompact(order) {
    const k = orderKey(order);
    if (!k || !order.link || loadingQuickCopyKeys.has(k)) return;

    if (!detailsCache.has(k) && !omittedLinks.has(k)) {
      loadingQuickCopyKeys.add(k);
      render();
      try {
        const outcome = await fetchMissingDetails([order.link]);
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

    if (omittedLinks.has(k)) {
      showToast("Orden pendiente de validación en SYSLAB");
      return;
    }

    const detail = detailsCache.get(k);
    const compactText = buildSyslabUltraCompactText(order, detail);
    if (!compactText) {
      showToast("Sin resultados resumibles en esta orden");
      return;
    }
    await onCopy(compactText, "Párrafo clínico ultra-resumido copiado");
  }

  function handleToggleSelect(order) {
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
    comparisonOpen = true;
    comparisonError = "";
    comparisonLoading = true;
    render();

    try {
      const outcome = await fetchMissingDetails(chosen.map((o) => o.link));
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

  /**
   * 1-click multi-order ultra-compact copy: fetches any uncached selected orders (max 3)
   * and copies consecutive `Lab HHR (DD-MM-YYYY): ...` paragraphs separated by blank lines.
   */
  async function handleCopySelectedParagraphs({ sendToAnamnesis = false } = {}) {
    const chosen = orders.filter((o) => selectedKeys.has(orderKey(o)) && o.link);
    if (chosen.length < 2 || multiCopyLoading) return;

    const needsFetch = chosen.some(
      (o) => !detailsCache.has(orderKey(o)) && !omittedLinks.has(orderKey(o))
    );
    if (needsFetch) {
      multiCopyLoading = true;
      render();
      try {
        const outcome = await fetchMissingDetails(chosen.map((o) => o.link));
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

    const text = buildSyslabMultiOrderUltraCompactText(chosen, detailsCache);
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

  async function handleOpenPdf(order) {
    if (!order.link) return;
    const k = orderKey(order);
    if (loadingPdfKeys.has(k)) return;
    loadingPdfKeys.add(k);
    render();

    const seq = requestSeq;
    try {
      const file = await fetchSyslabOrderPdf({ fetchPdf, baseUrl, token: tokenValue, order });
      if (seq !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();
      openPdfBytes({ bytes: file.bytes, title: describeSyslabOrder(order), fileName: file.fileName });
    } catch (err) {
      if (seq !== requestSeq) return;
      loadingPdfKeys.delete(k);
      if (isSyslabAuthError(err)) {
        configExpanded = true;
        healthTone = "error";
        healthMsg = err.message || "Token SYSLAB rechazado.";
        render();
        return;
      }
      render();
      showToast(err && err.message ? err.message : "No se pudo descargar el PDF de SYSLAB");
    }
  }

  /** @param {"selected" | "visible" | "recent" | "abnormal"} mode */
  function handleOpenPdfBundle(mode) {
    if (typeof openMergedPdf !== "function") return;
    openMergedPdf(
      buildSyslabPdfBundleRequest({
        mode,
        orders,
        selectedKeys,
        visibleOrders: getVisibleSyslabOrders(buildViewSnapshot()),
        patientName: currentPatientName,
        getDetail: (o) => detailsCache.get(orderKey(o)),
        ensureDetails: (links) => fetchMissingDetails(links),
        fetchOrderBytes: async (order) =>
          (await fetchSyslabOrderPdf({ fetchPdf, baseUrl, token: tokenValue, order })).bytes,
      })
    );
  }

  function focusTokenInput() {
    if (!modalEl) return;
    const tokInput = modalEl.querySelector('[data-syslab-input="token"]');
    if (tokInput && typeof /** @type {HTMLElement} */ (tokInput).focus === "function") {
      /** @type {HTMLElement} */ (tokInput).focus();
    }
  }

  function buildViewSnapshot() {
    return {
      clinical,
      currentAtt,
      currentPatientName,
      currentRutDisplay,
      currentRutBody,
      baseUrl,
      tokenValue,
      storageMode,
      configExpanded,
      needsConfig,
      needsPermission,
      activeOriginPattern: getActiveOriginPattern(),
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
      omittedLinks,
      detailErrors,
      detailsCache,
      selectedKeys,
      comparisonOpen,
      comparisonLoading,
      comparisonError,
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
      if (configExpanded && !validateSyslabToken(tokenValue).ok) focusTokenInput();
    },
    onTokenChange: (val) => {
      tokenValue = val;
    },
    onBaseUrlChange: (val) => {
      baseUrl = val;
    },
    onStorageModeChange: (mode) => {
      storageMode = mode;
    },
    onRestoreDefaultUrl: () => {
      baseUrl = DEFAULT_SYSLAB_BASE_URL;
      render();
    },
    onSaveAndConnect: () => handleSaveAndConnect(),
    onTestHealth: () => handleTestHealth(),
    onClearToken: () => handleClearToken(),
    onGrantPermission: () => handleGrantPermission(),
    onRetry: () => runSearch({ forceRefresh: true }),
    onCopySelectedParagraphs: () => handleCopySelectedParagraphs({ sendToAnamnesis: false }),
    onOpenComparison: () => handleOpenComparison(),
    onClearSelection: () => {
      selectedKeys.clear();
      comparisonOpen = false;
      render();
    },
    onCloseComparison: () => {
      comparisonOpen = false;
      render();
    },
    onCompareFilterChange: (nextMode) => {
      compareViewFilter = nextMode;
      render();
    },
    onDetailFilterChange: (nextMode) => {
      detailViewFilter = nextMode;
      render();
    },
    onFilterChange: (val) => {
      filterText = val;
      render();
    },
    onToggleSelect: (order) => handleToggleSelect(order),
    onQuickCopy: (order) => handleQuickCopyCompact(order),
    onToggleOrderDetails: (order) => handleToggleOrderDetails(order),
    onOpenPdf: (order) => handleOpenPdf(order),
    onOpenPdfBundle: typeof openMergedPdf === "function" ? handleOpenPdfBundle : null,
    onToggleTable: (k) => {
      if (expandedTableKeys.has(k)) expandedTableKeys.delete(k);
      else expandedTableKeys.add(k);
      render();
    },
    onOpenTableAbnormal: (k) => {
      expandedTableKeys.add(k);
      detailViewFilter = "abnormal";
      render();
    },
    onCopy: (text, msg) => onCopy(text, msg),
    onSendToAnamnesis: (text) =>
      onSendToAnamnesisEditor?.(currentAtt, text, "Laboratorio SYSLAB"),
  };

  function render() {
    if (!openFlag || !modalEl) return;
    const prevBody = modalEl.querySelector?.(".mmrad-body");
    const prevScrollTop = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {any} */ (document.activeElement) : null;
    const filterWasFocused = Boolean(activeEl?.dataset?.syslabInput === "filter");
    const filterSelStart = filterWasFocused ? activeEl.selectionStart : null;
    const filterSelEnd = filterWasFocused ? activeEl.selectionEnd : null;

    const view = buildViewSnapshot();
    const nextBody = buildSyslabBody(view, viewActions);
    modalEl.replaceChildren(buildSyslabHeader(view, viewActions), nextBody);

    if (prevScrollTop > 0 && nextBody && typeof nextBody.scrollTop === "number") {
      nextBody.scrollTop = prevScrollTop;
    }
    if (filterWasFocused) {
      const nextFilter = /** @type {any} */ (
        nextBody?.querySelector?.('[data-syslab-input="filter"]')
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

  async function open(att, session = null) {
    if (!modalEl || !att) return;
    if (!openFlag) focusRestorer.capture();
    const formatted = att.rutFormatted || (att.rutRaw ? clinical.formatRut(att.rutRaw) : "");
    const nextRutBody = extractRutBodyForSyslab(formatted || att.rutRaw || "");
    const rutChanged = nextRutBody !== currentRutBody;

    currentAtt = att;
    currentSession = session || currentSession;
    currentRutBody = nextRutBody;
    currentRutDisplay = formatted;
    currentPatientName = att.patientName || "";

    if (rutChanged) {
      orders = [];
      expandedOrderKeys = new Set();
      expandedTableKeys = new Set();
      loadingDetailKeys = new Set();
      loadingQuickCopyKeys = new Set();
      loadingPdfKeys = new Set();
      omittedLinks = new Set();
      detailErrors = new Map();
      selectedKeys = new Set();
      comparisonOpen = false;
      comparisonLoading = false;
      comparisonError = "";
      filterText = "";
      errorMsg = "";
    }

    openFlag = true;
    modalEl.classList.remove("hidden");
    if (!configLoaded) {
      await loadSavedConfig();
    }
    render();

    if (!validateSyslabToken(tokenValue).ok) {
      focusTokenInput();
    } else {
      const closeBtn = modalEl.querySelector('[data-syslab-action="close"]');
      if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
        /** @type {HTMLElement} */ (closeBtn).focus();
      }
    }

    await runSearch({ forceRefresh: false });
  }

  /** Saved bridge config for headless exports (never prompts; token may be empty). */
  async function getExportConfig() {
    if (!configLoaded) await loadSavedConfig();
    return { baseUrl, token: tokenValue, originPattern: getActiveOriginPattern() };
  }

  return {
    open,
    close,
    isOpen,
    clearCache,
    getExportConfig,
  };
}
