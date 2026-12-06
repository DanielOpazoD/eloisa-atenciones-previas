/**
 * SYSLAB Laboratory Results Modal (connected via Mac Mini Express bridge + ngrok HTTPS tunnel).
 * - Uses optional_host_permissions + Bearer SYSLAB_EXTENSION_TOKEN (never mirrored to browser sync storage).
 * - Minimalist clinical presentation: compact scannable order cards, 1-click ultra-compact paragraph
 *   copy (`HTO 44% RGB 8900 PMN 70% BUN 30 Creat 1.2 ... PCR 50 mg/L Troponina US ...`), optional
 *   1-click send to open Eloísa Anamnesis editor, deduplicated Esenciales/Alterados/Todos table,
 *   chronological 2–3 order comparison, and official PDF viewer integration.
 * - Bounded in-memory RAM cache purged on logout/clinician switch.
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";
import {
  DEFAULT_SYSLAB_BASE_URL,
  SYSLAB_MIN_TOKEN_LENGTH,
  SYSLAB_DETAILS_MAX_BATCH,
  normalizeSyslabBaseUrl,
  getSyslabOriginPattern,
  validateSyslabToken,
  extractRutBodyForSyslab,
  orderKey,
  prepareOrderFindings,
  parseValidationSignature,
  formatSyslabExamChip,
  formatSyslabOrigin,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabOrderClipboardText,
  buildSyslabComparisonModel,
  buildSyslabComparisonClipboardText,
} from "../lib/clinical/syslab.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

export const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";
export const SYSLAB_TOKEN_KEY = "eloisa_ap_syslab_token_v1";

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sanitizeFileName(raw) {
  return String(raw || "laboratorio_syslab")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

function formatCompactOrderDateLabel(order) {
  const d = String(order?.date || "").trim();
  const t = String(order?.time || "").trim().slice(0, 5);
  const m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  const shortDate = m ? `${m[1]}/${m[2]}/${m[3].slice(-2)}` : d;
  return [shortDate, t].filter(Boolean).join(" · ") || "Sin fecha";
}

function originBadgeTone(shortOrigin) {
  if (shortOrigin === "Urg") return "badge-amber";
  if (shortOrigin === "Hosp") return "badge-blue";
  if (shortOrigin === "Poli") return "badge-teal";
  return "badge-slate";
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
    const label = [order.date, order.origin || "SYSLAB"].filter(Boolean).join("_");
    const fileName = `${sanitizeFileName(`syslab_${label}`)}.pdf`;

    try {
      const res = await fetchPdf({
        baseUrl,
        token: tokenValue,
        link: order.link,
        fileName,
      });
      if (seq !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();

      if (!res || !res.ok || !res.base64) {
        if (res?.code === ERROR_CODES.SYSLAB_AUTH_ERROR) {
          configExpanded = true;
          healthTone = "error";
          healthMsg = res.error || "Token SYSLAB rechazado.";
          render();
          return;
        }
        showToast((res && res.error) || "No se pudo descargar el PDF de SYSLAB");
        return;
      }

      const bytes = base64ToUint8Array(res.base64);
      openPdfBytes({
        bytes,
        title:
          [order.date, formatSyslabOrigin(order.origin), "SYSLAB"].filter(Boolean).join(" · ") ||
          "Laboratorio SYSLAB",
        fileName: res.fileName || fileName,
      });
    } catch (err) {
      if (seq !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();
      showToast(`Error al descargar PDF SYSLAB: ${err && err.message ? err.message : err}`);
    }
  }

  function focusTokenInput() {
    if (!modalEl) return;
    const tokInput = modalEl.querySelector('[data-syslab-input="token"]');
    if (tokInput && typeof /** @type {HTMLElement} */ (tokInput).focus === "function") {
      /** @type {HTMLElement} */ (tokInput).focus();
    }
  }

  function buildHeader() {
    const subParts = [
      currentPatientName ? clinical.formatShortPatientName(currentPatientName) : "",
      currentRutDisplay || currentRutBody,
    ].filter(Boolean);

    return el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { syslabAction: "close" },
        title: "Volver a la vista anterior (Esc)",
        text: "← Volver",
        onClick: close,
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("flask", 13)]),
        el("span", { className: "order-modal-title", text: "Laboratorio SYSLAB" }),
        subParts.length > 0 &&
          el("span", {
            className: "order-count-pill phi",
            title: subParts.join(" · "),
            text: subParts.join(" · "),
          }),
      ]),
      el("div", { className: "mmrad-bar-actions" }, [
        el("button", {
          className: "pdf-btn",
          type: "button",
          disabled: loading,
          dataset: { syslabAction: "refresh" },
          title: "Actualizar órdenes y renovar enlaces temporales (vigencia 30 min)",
          text: "↻",
          onClick: () => runSearch({ forceRefresh: true }),
        }),
        el("button", {
          className: `pdf-btn${configExpanded ? " primary" : ""}`,
          type: "button",
          dataset: { syslabAction: "toggle-config" },
          title: "Configurar puente Mac Mini y token SYSLAB",
          text: "⚙ Config",
          onClick: () => {
            configExpanded = !configExpanded;
            render();
            if (configExpanded && !validateSyslabToken(tokenValue).ok) focusTokenInput();
          },
        }),
      ]),
    ]);
  }

  function buildConfigDrawer() {
    if (!configExpanded) return null;

    const tokLen = String(tokenValue || "").trim().length;
    const tokValid = validateSyslabToken(tokenValue).ok;
    const looksDuplicated = tokLen > 100;

    const tokenInput = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "syslab-input",
        type: "password",
        placeholder: `Pega SYSLAB_EXTENSION_TOKEN (≥ ${SYSLAB_MIN_TOKEN_LENGTH} caracteres)`,
        autocomplete: "off",
        spellcheck: "false",
        dataset: { syslabInput: "token" },
        value: tokenValue,
        onInput: (e) => {
          tokenValue = e.target.value;
        },
      })
    );
    tokenInput.value = tokenValue;

    const urlInput = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "syslab-input",
        type: "url",
        placeholder: DEFAULT_SYSLAB_BASE_URL,
        autocomplete: "off",
        spellcheck: "false",
        dataset: { syslabInput: "base-url" },
        value: baseUrl,
        onInput: (e) => {
          baseUrl = e.target.value;
        },
      })
    );
    urlInput.value = baseUrl;

    const storageSelect = /** @type {HTMLSelectElement} */ (
      el(
        "select",
        {
          className: "syslab-select",
          dataset: { syslabInput: "storage-mode" },
          onChange: (e) => {
            storageMode = e.target.value === "local" ? "local" : "session";
          },
        },
        [
          el("option", { value: "session", text: "Solo RAM de sesión (recomendado)" }),
          el("option", { value: "local", text: "Guardar en este navegador (local)" }),
        ]
      )
    );
    storageSelect.value = storageMode;

    const badgeText = !tokValid
      ? "Sin token"
      : looksDuplicated
        ? `${tokLen} car. · ¿duplicado?`
        : `${tokLen} car. ✓`;
    const badgeClass = !tokValid || looksDuplicated ? "badge-amber" : "badge-teal";
    const hostLabel = String(baseUrl || DEFAULT_SYSLAB_BASE_URL).replace(/^https?:\/\//i, "");

    return el("section", { className: "syslab-config-card", dataset: { syslabConfig: "1" } }, [
      el("div", { className: "syslab-config-head" }, [
        el("span", { className: "syslab-config-title", text: "Puente SYSLAB (Mac Mini)" }),
        el("span", { className: `badge ${badgeClass}`, text: badgeText }),
      ]),
      el("p", {
        className: "syslab-config-note",
        text: "El token nunca se sincroniza ni se guarda en código. Puedes rotarlo en el Mac Mini sin reiniciar.",
      }),
      el("label", { className: "syslab-field" }, [
        el("span", { className: "syslab-field-label", text: "Token Bearer (SYSLAB_EXTENSION_TOKEN)" }),
        tokenInput,
      ]),
      el("label", { className: "syslab-field" }, [
        el("span", { className: "syslab-field-label", text: "Persistencia del token" }),
        storageSelect,
      ]),
      el(
        "details",
        {
          className: "syslab-adv-details",
          open: baseUrl !== DEFAULT_SYSLAB_BASE_URL ? true : undefined,
        },
        [
          el("summary", {
            className: "syslab-adv-summary",
            text: `Avanzado · ${hostLabel}`,
          }),
          el("label", { className: "syslab-field", style: "margin-top:6px" }, [
            el("span", { className: "syslab-field-label" }, [
              "URL del puente",
              baseUrl !== DEFAULT_SYSLAB_BASE_URL &&
                el("button", {
                  className: "syslab-link-btn",
                  type: "button",
                  text: "Restaurar predeterminada",
                  onClick: () => {
                    baseUrl = DEFAULT_SYSLAB_BASE_URL;
                    render();
                  },
                }),
            ]),
            urlInput,
          ]),
        ]
      ),
      el("div", { className: "syslab-config-actions" }, [
        el("button", {
          className: "primary-sm-btn",
          type: "button",
          disabled: healthBusy || loading,
          dataset: { syslabAction: "save-config" },
          text: "Guardar y conectar",
          onClick: () => handleSaveAndConnect(),
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          disabled: healthBusy,
          dataset: { syslabAction: "test-health" },
          text: healthBusy ? "Probando…" : "Probar /health",
          onClick: () => handleTestHealth(),
        }),
        tokenValue &&
          el("button", {
            className: "chip-btn",
            type: "button",
            dataset: { syslabAction: "clear-token" },
            text: "Borrar token",
            onClick: () => handleClearToken(),
          }),
      ]),
      healthMsg &&
        el("div", {
          className: `syslab-health-status is-${healthTone}`,
          dataset: { syslabHealthTone: healthTone },
          text: healthMsg,
        }),
    ]);
  }

  function buildFilterPills(currentMode, { totalCount, essentialCount, abnormalCount }, onChange) {
    const makePill = (mode, label) =>
      el("button", {
        className: `syslab-seg-btn${currentMode === mode ? " is-active" : ""}`,
        type: "button",
        dataset: { syslabFilterMode: mode },
        text: label,
        onClick: () => onChange(mode),
      });

    return el("div", { className: "syslab-seg-group", role: "group", "aria-label": "Filtrar resultados" }, [
      makePill("essential", `Esenciales (${essentialCount})`),
      makePill("abnormal", `Alterados (${abnormalCount})`),
      makePill("all", `Todos (${totalCount})`),
    ]);
  }

  function buildOrderFindingsBox(order, k) {
    if (!expandedOrderKeys.has(k)) return null;

    if (loadingDetailKeys.has(k)) {
      return el("div", { className: "syslab-detail-box" }, [
        el("div", { className: "mmrad-inline-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Leyendo resultados desde SYSLAB…" }),
        ]),
      ]);
    }

    const err = detailErrors.get(k);
    if (err) {
      return el("div", { className: "syslab-detail-box inline-error", text: err });
    }

    if (omittedLinks.has(k)) {
      return el("div", {
        className: "syslab-detail-box syslab-pending-note",
        dataset: { syslabState: "pending-validation" },
        text: "Informe pendiente de validación en SYSLAB (sin resultados definitivos aún).",
      });
    }

    const detail = detailsCache.get(k);
    const prepared = prepareOrderFindings(detail?.findings || []);
    if (!prepared.length) {
      return el("div", {
        className: "syslab-detail-box mmrad-empty-note",
        text: "Esta orden no contiene resultados estructurados disponibles.",
      });
    }

    const compactText = buildSyslabUltraCompactText(order, detail);
    const detailedListText = buildSyslabOrderClipboardText(order, detail);
    const essentialList = prepared.filter((f) => f.essential && !f.suppressed);
    const nonSuppressedList = prepared.filter((f) => !f.suppressed);
    const abnormalList = prepared.filter(
      (f) => !f.suppressed && (f.status === "high" || f.status === "low")
    );
    const hasUrineRatio = prepared.some(
      (f) => f.canonicalAnalysis === "RAC" || f.canonicalAnalysis === "RPC"
    );
    const hasOnlySuppressedUrine =
      !compactText &&
      nonSuppressedList.length === 0 &&
      !hasUrineRatio &&
      prepared.some((f) => f.suppressed && f.specimen === "urine");
    const tableExpanded = (!compactText && !hasOnlySuppressedUrine) || expandedTableKeys.has(k);

    const visibleRows =
      detailViewFilter === "abnormal"
        ? abnormalList
        : detailViewFilter === "essential"
          ? essentialList.length > 0
            ? essentialList
            : nonSuppressedList
          : prepared;

    const summaryCard = compactText
      ? el("div", { className: "syslab-summary-card", dataset: { syslabCompactBox: "1" } }, [
          el("div", { className: "syslab-summary-head" }, [
            el("span", { className: "syslab-summary-label", text: "Párrafo ultra-resumido" }),
            el("div", { className: "syslab-summary-actions" }, [
              el("button", {
                className: "syslab-copy-primary-btn",
                type: "button",
                dataset: { syslabAction: "copy-compact" },
                text: "📋 Copiar párrafo",
                onClick: () => onCopy(compactText, "Párrafo clínico ultra-resumido copiado"),
              }),
              canSendToAnamnesis() &&
                el("button", {
                  className: "syslab-mini-btn is-accent",
                  type: "button",
                  dataset: { syslabAction: "send-anamnesis" },
                  title: "Llevar este párrafo al editor de Anamnesis abierta en Eloísa",
                  text: "✎ A Anamnesis",
                  onClick: () =>
                    onSendToAnamnesisEditor?.(currentAtt, compactText, "Laboratorio SYSLAB"),
                }),
              detailedListText &&
                el("button", {
                  className: "syslab-mini-btn",
                  type: "button",
                  dataset: { syslabAction: "copy-order" },
                  title: "Copiar lista completa con rangos de referencia",
                  text: "Lista",
                  onClick: () => onCopy(detailedListText, "Lista detallada SYSLAB copiada"),
                }),
            ]),
          ]),
          el("p", { className: "syslab-summary-text", text: compactText }),
        ])
      : null;

    const urinePdfHint = hasOnlySuppressedUrine
      ? el("div", {
          className: "syslab-pending-note",
          dataset: { syslabUrinePdfHint: "1" },
          text: "Relación RAC / RPC no viene en el resumen estructurado de SYSLAB — revisa el botón PDF para ver el informe oficial.",
        })
      : null;

    const tableToggleBar =
      compactText || hasOnlySuppressedUrine
        ? el("div", { className: "syslab-table-toggle-bar" }, [
            el("button", {
              className: `syslab-table-toggle-btn${tableExpanded ? " is-open" : ""}`,
              type: "button",
              dataset: { syslabAction: "toggle-table" },
              "aria-expanded": String(tableExpanded),
              text: tableExpanded
                ? "▾ Ocultar tabla de resultados"
                : `▸ Ver tabla de resultados (${essentialList.length || nonSuppressedList.length || prepared.length})`,
              onClick: () => {
                if (expandedTableKeys.has(k)) expandedTableKeys.delete(k);
                else expandedTableKeys.add(k);
                render();
              },
            }),
            !tableExpanded &&
              abnormalList.length > 0 &&
              el("button", {
                className: "syslab-abnormal-chip",
                type: "button",
                dataset: { syslabAction: "open-table-abnormal" },
                title: "Desplegar únicamente los resultados fuera de rango",
                text: `↑↓ ${abnormalList.length} alterado${abnormalList.length === 1 ? "" : "s"}`,
                onClick: () => {
                  expandedTableKeys.add(k);
                  detailViewFilter = "abnormal";
                  render();
                },
              }),
          ])
        : null;

    const tableSectionNodes = [];
    if (tableExpanded) {
      const tableRows = visibleRows.map((f) => {
        const flagText = f.status === "high" ? " ↑" : f.status === "low" ? " ↓" : "";
        const unitOut = f.cleanUnit === "%" ? "%" : f.cleanUnit ? ` ${f.cleanUnit}` : "";
        const valDisplay = `${f.result}${unitOut}${flagText}`.trim();
        const rowTone = f.status === "high" || f.status === "low" ? `is-${f.status}` : "";
        const nameExtra =
          f.specimen === "urine" && !/orina/i.test(f.canonicalAnalysis) ? " (orina)" : "";

        return el("tr", { className: rowTone }, [
          el("td", {
            className: "syslab-col-name",
            text: `${f.canonicalAnalysis}${nameExtra}`,
            title: f.section || undefined,
          }),
          el("td", {
            className: `syslab-col-val${rowTone ? ` ${rowTone}` : ""}`,
            text: valDisplay || "—",
          }),
          el("td", { className: "syslab-col-ref" }, [
            f.qualitative
              ? el("span", { className: "badge badge-slate", text: f.refValue || "Cualit." })
              : f.refValue || "—",
          ]),
        ]);
      });

      tableSectionNodes.push(
        el("div", { className: "syslab-detail-toolbar" }, [
          buildFilterPills(
            detailViewFilter,
            {
              totalCount: prepared.length,
              essentialCount: essentialList.length || nonSuppressedList.length,
              abnormalCount: abnormalList.length,
            },
            (nextMode) => {
              detailViewFilter = nextMode;
              render();
            }
          ),
        ]),
        visibleRows.length === 0
          ? el("div", {
              className: "mmrad-empty-note",
              text:
                detailViewFilter === "abnormal"
                  ? "Todos los resultados de esta orden están dentro de rango."
                  : "Sin parámetros esenciales visibles (usa 'Todos' para ver filas ocultas).",
            })
          : el("table", { className: "syslab-table", dataset: { syslabTable: "1" } }, [
              el("thead", {}, [
                el("tr", {}, [
                  el("th", { text: "Parámetro" }),
                  el("th", { text: "Resultado" }),
                  el("th", { text: "Ref." }),
                ]),
              ]),
              el("tbody", {}, tableRows),
            ])
      );
    }

    return el("div", { className: "syslab-detail-box", dataset: { syslabDetail: "1" } }, [
      summaryCard,
      urinePdfHint,
      tableToggleBar,
      ...tableSectionNodes,
    ]);
  }

  function buildComparisonPanel() {
    if (!comparisonOpen) return null;

    if (comparisonLoading) {
      return el("div", { className: "syslab-compare-box", dataset: { syslabCompare: "loading" } }, [
        el("div", { className: "mmrad-inline-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Cargando y alineando resultados seleccionados…" }),
        ]),
      ]);
    }

    if (comparisonError) {
      return el("div", { className: "syslab-compare-box inline-error" }, [
        el("div", { text: comparisonError }),
      ]);
    }

    const selectedOrders = orders.filter((o) => selectedKeys.has(orderKey(o)));
    const pendingSelected = selectedOrders.filter((o) => omittedLinks.has(orderKey(o)));
    const model = buildSyslabComparisonModel(selectedOrders, detailsCache);
    const essentialRows = model.rows.filter((r) => r.essential);
    const abnormalRows = model.rows.filter((r) => r.hasAbnormal);
    const visibleRows =
      compareViewFilter === "abnormal"
        ? abnormalRows
        : compareViewFilter === "essential" && essentialRows.length > 0
          ? essentialRows
          : model.rows;

    const multiParagraphText = buildSyslabMultiOrderUltraCompactText(selectedOrders, detailsCache);
    const copyText = buildSyslabComparisonClipboardText(model, {
      onlyEssential: compareViewFilter !== "all",
    });

    return el("section", { className: "syslab-compare-box", dataset: { syslabCompare: "1" } }, [
      el("div", { className: "mmrad-report-head" }, [
        el("span", {
          className: "mmrad-report-title",
          text: `Evolución (${model.columns.length} órdenes)`,
        }),
        el("div", { className: "mmrad-bar-actions" }, [
          multiParagraphText &&
            el("button", {
              className: "syslab-copy-primary-btn",
              type: "button",
              dataset: { syslabAction: "copy-compare-paragraphs" },
              title: "Copiar cada orden como párrafo ultra-resumido Lab HHR (DD-MM-YYYY)",
              text: "📋 Copiar párrafos",
              onClick: () =>
                onCopy(
                  multiParagraphText,
                  `${model.columns.length} párrafos Lab HHR copiados`
                ),
            }),
          copyText &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              dataset: { syslabAction: "copy-compare" },
              title: "Copiar tabla de evolución con flechas (->)",
              text: "Evolución",
              onClick: () => onCopy(copyText, "Evolución de laboratorio copiada"),
            }),
          (multiParagraphText || copyText) &&
            canSendToAnamnesis() &&
            el("button", {
              className: "syslab-mini-btn is-accent",
              type: "button",
              dataset: { syslabAction: "send-compare-anamnesis" },
              text: "✎ A Anamnesis",
              onClick: () =>
                onSendToAnamnesisEditor?.(
                  currentAtt,
                  multiParagraphText || copyText,
                  "Laboratorio SYSLAB"
                ),
            }),
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { syslabAction: "close-compare" },
            text: "×",
            title: "Cerrar comparador",
            onClick: () => {
              comparisonOpen = false;
              render();
            },
          }),
        ]),
      ]),
      pendingSelected.length > 0 &&
        el("div", {
          className: "syslab-pending-note",
          text: `${pendingSelected.length} orden(es) omitida(s) por estar pendiente(s) de validación.`,
        }),
      model.rows.length > 0 &&
        buildFilterPills(
          compareViewFilter,
          {
            totalCount: model.rows.length,
            essentialCount: essentialRows.length || model.rows.length,
            abnormalCount: abnormalRows.length,
          },
          (nextMode) => {
            compareViewFilter = nextMode;
            render();
          }
        ),
      visibleRows.length === 0
        ? el("div", {
            className: "mmrad-empty-note",
            text:
              model.rows.length === 0
                ? "No hay resultados validados disponibles para comparar."
                : "Sin parámetros alterados en las órdenes seleccionadas.",
          })
        : el("div", { className: "syslab-compare-scroll" }, [
            el("table", { className: "syslab-table syslab-compare-table" }, [
              el("thead", {}, [
                el("tr", {}, [
                  el("th", { text: "Parámetro" }),
                  ...model.columns.map((c) => el("th", { text: c.label || c.date })),
                ]),
              ]),
              el(
                "tbody",
                {},
                visibleRows.map((row) =>
                  el("tr", { className: row.hasAbnormal ? "is-altered-row" : "" }, [
                    el("td", {
                      className: "syslab-col-name",
                      text: row.unit ? `${row.analysis} (${row.unit})` : row.analysis,
                    }),
                    ...model.columns.map((col) => {
                      const cell = row.cells[col.key];
                      if (!cell) return el("td", { className: "syslab-col-val is-empty", text: "—" });
                      const flag = cell.status === "high" ? " ↑" : cell.status === "low" ? " ↓" : "";
                      const tone = cell.status === "high" || cell.status === "low" ? ` is-${cell.status}` : "";
                      return el("td", {
                        className: `syslab-col-val${tone}`,
                        title: cell.refValue ? `Ref: ${cell.refValue}` : undefined,
                        text: `${cell.result}${flag}`,
                      });
                    }),
                  ])
                )
              ),
            ]),
          ]),
    ]);
  }

  function buildOrderCard(order) {
    const k = orderKey(order);
    const expanded = expandedOrderKeys.has(k);
    const pdfBusy = loadingPdfKeys.has(k);
    const quickBusy = loadingQuickCopyKeys.has(k);
    const checked = selectedKeys.has(k);
    const isOmitted = omittedLinks.has(k);
    const selectDisabled = !order.link || (!checked && selectedKeys.size >= SYSLAB_DETAILS_MAX_BATCH);

    const checkbox = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "syslab-check",
        type: "checkbox",
        disabled: selectDisabled,
        title: `Seleccionar para comparar (máx. ${SYSLAB_DETAILS_MAX_BATCH})`,
        dataset: { syslabSelect: k },
        onChange: () => handleToggleSelect(order),
      })
    );
    checkbox.checked = checked;

    const shortOrigin = formatSyslabOrigin(order.origin);
    const sigInfo = parseValidationSignature(order.validationSignature);
    const pendingSet = new Set(sigInfo.pendingExams.map((x) => x.toLowerCase()));

    // Deduplicate clean exam labels for calm visual scannability
    const rawCleanLabels = [];
    const seenExam = new Set();
    for (const rawEx of order.exams || []) {
      const label = formatSyslabExamChip(rawEx);
      if (!label) continue;
      const low = label.toLowerCase();
      if (seenExam.has(low)) continue;
      seenExam.add(low);
      rawCleanLabels.push({ label, low, pending: pendingSet.has(low) });
    }
    const hasCreatVfg = seenExam.has("creat + vfg");
    const cleanExamLabels = hasCreatVfg
      ? rawCleanLabels.filter((x) => x.low !== "creatinina")
      : rawCleanLabels;

    const examNodes = [];
    cleanExamLabels.forEach((item, idx) => {
      if (idx > 0) examNodes.push(el("span", { className: "syslab-exam-sep", text: "·" }));
      examNodes.push(
        el("span", {
          className: `syslab-exam-token${item.pending ? " is-pending" : ""}`,
          title: item.pending ? `${item.label} (pendiente de validación)` : undefined,
          text: item.pending ? `● ${item.label}` : item.label,
        })
      );
    });

    return el(
      "article",
      {
        className: `syslab-order-card${checked ? " is-selected" : ""}${expanded ? " is-expanded" : ""}`,
        dataset: { syslabOrder: "1" },
      },
      [
        el("div", { className: "syslab-order-head" }, [
          el("div", { className: "syslab-order-meta" }, [
            checkbox,
            el("span", { className: "syslab-order-date", text: formatCompactOrderDateLabel(order) }),
            shortOrigin &&
              el("span", {
                className: `badge ${originBadgeTone(shortOrigin)}`,
                title: order.origin,
                text: shortOrigin,
              }),
            (isOmitted || sigInfo.pendingCount > 0) &&
              el("span", {
                className: "badge badge-amber",
                title: sigInfo.pendingExams.length
                  ? `Pendiente validación: ${sigInfo.pendingExams.join(", ")}`
                  : "Pendiente de validación",
                text:
                  sigInfo.pendingCount > 0
                    ? `${sigInfo.pendingCount} pend.`
                    : "Pendiente",
              }),
          ]),
          el("div", { className: "syslab-order-actions" }, [
            order.link &&
              el("button", {
                className: "syslab-mini-btn is-accent",
                type: "button",
                disabled: quickBusy,
                dataset: { syslabOrderAction: "quick-copy" },
                title: "Copiar párrafo clínico ultra-resumido en 1 clic",
                text: quickBusy ? "…" : "⚡ Párrafo",
                onClick: () => handleQuickCopyCompact(order),
              }),
            order.link &&
              el("button", {
                className: `syslab-mini-btn${expanded ? " is-active" : ""}`,
                type: "button",
                dataset: { syslabOrderAction: "details" },
                text: expanded ? "Ocultar" : "Ver",
                onClick: () => handleToggleOrderDetails(order),
              }),
            order.link &&
              el("button", {
                className: "syslab-mini-btn",
                type: "button",
                disabled: pdfBusy,
                dataset: { syslabOrderAction: "pdf" },
                title: "Abrir PDF oficial de SYSLAB",
                text: pdfBusy ? "…" : "PDF",
                onClick: () => handleOpenPdf(order),
              }),
          ]),
        ]),
        examNodes.length > 0 && el("div", { className: "syslab-exam-line" }, examNodes),
        buildOrderFindingsBox(order, k),
      ]
    );
  }

  function buildBody() {
    const nodes = [];
    const configNode = buildConfigDrawer();
    if (configNode) nodes.push(configNode);

    if (needsConfig) {
      return el("div", { className: "mmrad-body", dataset: { syslabState: "config" } }, nodes);
    }

    if (needsPermission) {
      const origin = getActiveOriginPattern();
      nodes.push(
        el("div", { className: "mmrad-gate-card", dataset: { syslabState: "permission" } }, [
          el("div", { className: "mmrad-gate-title", text: "Autorizar acceso opcional al puente SYSLAB" }),
          el("p", {
            className: "mmrad-gate-text",
            text: `Permite a la extensión consultar ${origin} mediante tu token personal (SYSLAB_EXTENSION_TOKEN).`,
          }),
          el("button", {
            className: "primary-btn",
            type: "button",
            dataset: { syslabAction: "grant-permission" },
            text: `Autorizar ${origin}`,
            onClick: () => handleGrantPermission(),
          }),
        ])
      );
      return el("div", { className: "mmrad-body" }, nodes);
    }

    if (loading) {
      nodes.push(
        el("div", { className: "detail-skeleton", "aria-busy": "true" }, [
          el("div", { className: "detail-loading-pill" }, [
            el("span", { className: "spinner" }),
            el("span", { text: "Consultando órdenes de laboratorio en SYSLAB…" }),
          ]),
          el("div", { className: "skeleton-line is-w60", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w95", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w78", "aria-hidden": "true" }),
        ])
      );
      return el("div", { className: "mmrad-body" }, nodes);
    }

    if (errorMsg) {
      nodes.push(
        el("div", { className: "inline-error", dataset: { syslabState: "error" } }, [
          el("div", { text: errorMsg }),
          el("button", {
            className: "chip-btn",
            type: "button",
            style: "margin-top:6px",
            dataset: { syslabAction: "retry" },
            text: "Reintentar",
            onClick: () => runSearch({ forceRefresh: true }),
          }),
        ])
      );
    }

    const toolbarItems = [
      el("span", {
        className: "mmrad-count-label",
        text: `${orders.length} ${orders.length === 1 ? "orden" : "órdenes"} en SYSLAB`,
      }),
    ];
    if (selectedKeys.size >= 2) {
      toolbarItems.push(
        el("div", { className: "mmrad-bar-actions" }, [
          el("button", {
            className: "primary-sm-btn",
            type: "button",
            disabled: multiCopyLoading || comparisonLoading,
            dataset: { syslabAction: "copy-selected-paragraphs" },
            title: "Copiar las órdenes seleccionadas como párrafos Lab HHR (DD-MM-YYYY)",
            text: multiCopyLoading
              ? "Copiando…"
              : `📋 Párrafos (${selectedKeys.size})`,
            onClick: () => handleCopySelectedParagraphs({ sendToAnamnesis: false }),
          }),
          el("button", {
            className: "chip-btn",
            type: "button",
            disabled: comparisonLoading || multiCopyLoading,
            dataset: { syslabAction: "compare" },
            text: `Comparar (${selectedKeys.size}/${SYSLAB_DETAILS_MAX_BATCH})`,
            onClick: () => handleOpenComparison(),
          }),
          el("button", {
            className: "chip-btn",
            type: "button",
            dataset: { syslabAction: "clear-selection" },
            text: "Limpiar",
            onClick: () => {
              selectedKeys.clear();
              comparisonOpen = false;
              render();
            },
          }),
        ])
      );
    } else if (orders.length >= 2) {
      toolbarItems.push(
        el("span", {
          className: "syslab-hint-label",
          text: "Marca 2–3 para copiar párrafos o comparar",
        })
      );
    }
    nodes.push(el("div", { className: "mmrad-toolbar" }, toolbarItems));

    const compareNode = buildComparisonPanel();
    if (compareNode) nodes.push(compareNode);

    if (orders.length > 4) {
      const searchInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "mmrad-filter-input",
          type: "search",
          placeholder: "Filtrar por examen o procedencia (ej: hemograma, TSH, urg)…",
          dataset: { syslabInput: "filter" },
          value: filterText,
          onInput: (e) => {
            filterText = e.target.value;
            render();
          },
        })
      );
      searchInput.value = filterText;
      nodes.push(searchInput);
    }

    const q = clinical.stripAccents(filterText || "").toLowerCase().trim();
    const visibleOrders = q
      ? orders.filter((o) => {
          const cleanLabels = (o.exams || []).map(formatSyslabExamChip).join(" ");
          const hay = clinical
            .stripAccents(`${o.date || ""} ${o.origin || ""} ${(o.exams || []).join(" ")} ${cleanLabels}`)
            .toLowerCase();
          return hay.includes(q);
        })
      : orders;

    if (!errorMsg && !healthMsg && visibleOrders.length === 0) {
      nodes.push(
        el("div", {
          className: "mmrad-empty-note",
          text:
            orders.length === 0
              ? "No se encontraron órdenes de laboratorio en SYSLAB para este RUT."
              : "Ninguna orden coincide con el filtro actual.",
        })
      );
    } else if (visibleOrders.length > 0) {
      for (const order of visibleOrders) {
        nodes.push(buildOrderCard(order));
      }
    }

    return el("div", { className: "mmrad-body" }, nodes);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const prevBody = modalEl.querySelector?.(".mmrad-body");
    const prevScrollTop = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {any} */ (document.activeElement) : null;
    const filterWasFocused = Boolean(activeEl?.dataset?.syslabInput === "filter");
    const filterSelStart = filterWasFocused ? activeEl.selectionStart : null;
    const filterSelEnd = filterWasFocused ? activeEl.selectionEnd : null;

    const nextBody = buildBody();
    modalEl.replaceChildren(buildHeader(), nextBody);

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

  return {
    open,
    close,
    isOpen,
    clearCache,
  };
}
