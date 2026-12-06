/**
 * SYSLAB Laboratory Results Modal (connected via Mac Mini Express bridge + ngrok HTTPS tunnel).
 * - Uses optional_host_permissions + Bearer SYSLAB_EXTENSION_TOKEN (never mirrored to browser sync storage).
 * - Lists patient lab orders by RUT body (5–9 digits), expands structured findings grouped by section
 *   with conservative out-of-range indicators and 1-click HHR evolution copy, opens official PDFs in
 *   `pdfViewer`, and compares 2–3 selected orders side-by-side chronologically.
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
  evaluateFindingRange,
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
  onCopy,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  const ordersCache = new LruCache(30);
  const detailsCache = new LruCache(60);

  let openFlag = false;
  let requestSeq = 0;

  // Patient context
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
  /** @type {any[]} */
  let orders = [];
  /** @type {Set<string>} */
  let expandedOrderKeys = new Set();
  /** @type {Set<string>} */
  let loadingDetailKeys = new Set();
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
  let comparisonError = "";

  function isOpen() {
    return openFlag;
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
    loadingDetailKeys = new Set();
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
    healthTone = "info";
    healthMsg = "Token SYSLAB eliminado de la extensión.";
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
          healthMsg = res.error || "Verifica el token SYSLAB en Configuración.";
          errorMsg = res.error || "Credencial SYSLAB inválida o revocada.";
        } else {
          errorMsg = (res && res.error) || "No se pudieron consultar los exámenes en SYSLAB.";
        }
        render();
        return;
      }

      orders = Array.isArray(res.data) ? res.data : [];
      ordersCache.set(cacheKey, orders);
      // Drop selections that no longer exist after refresh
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
        title: [order.date, order.origin, "SYSLAB"].filter(Boolean).join(" · ") || "Laboratorio SYSLAB",
        fileName: res.fileName || fileName,
      });
    } catch (err) {
      if (seq !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();
      showToast(`Error al descargar PDF SYSLAB: ${err && err.message ? err.message : err}`);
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
          title: "Configurar URL del puente Mac Mini y token SYSLAB",
          text: "⚙ Config",
          onClick: () => {
            configExpanded = !configExpanded;
            render();
          },
        }),
      ]),
    ]);
  }

  function buildConfigDrawer() {
    if (!configExpanded) return null;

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

    const tokValid = validateSyslabToken(tokenValue).ok;

    return el("section", { className: "syslab-config-card", dataset: { syslabConfig: "1" } }, [
      el("div", { className: "syslab-config-head" }, [
        el("span", { className: "syslab-config-title", text: "Puente SYSLAB (Mac Mini)" }),
        el("span", {
          className: `badge ${tokValid ? "badge-teal" : "badge-amber"}`,
          text: tokValid ? "Token listo" : "Sin token",
        }),
      ]),
      el("p", {
        className: "syslab-config-note",
        text: "El token nunca se sincroniza con tu cuenta Google ni se guarda en código. Puedes rotarlo en el Mac Mini sin reiniciar.",
      }),
      el("label", { className: "syslab-field" }, [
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
      el("label", { className: "syslab-field" }, [
        el("span", { className: "syslab-field-label", text: "Token Bearer (SYSLAB_EXTENSION_TOKEN)" }),
        tokenInput,
      ]),
      el("label", { className: "syslab-field" }, [
        el("span", { className: "syslab-field-label", text: "Persistencia del token" }),
        storageSelect,
      ]),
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

  function buildOrderFindingsBox(order, k) {
    if (!expandedOrderKeys.has(k)) return null;

    if (loadingDetailKeys.has(k)) {
      return el("div", { className: "mmrad-report-box" }, [
        el("div", { className: "mmrad-inline-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Leyendo resultados desde SYSLAB…" }),
        ]),
      ]);
    }

    const err = detailErrors.get(k);
    if (err) {
      return el("div", { className: "mmrad-report-box inline-error", text: err });
    }

    if (omittedLinks.has(k)) {
      return el("div", {
        className: "mmrad-report-box syslab-pending-note",
        dataset: { syslabState: "pending-validation" },
        text: "Informe pendiente de validación en SYSLAB (sin resultados definitivos aún).",
      });
    }

    const detail = detailsCache.get(k);
    const findings = Array.isArray(detail?.findings) ? detail.findings : [];
    if (!findings.length) {
      return el("div", {
        className: "mmrad-report-box mmrad-empty-note",
        text: "Esta orden no contiene resultados estructurados disponibles.",
      });
    }

    const grouped = new Map();
    for (const f of findings) {
      const sec = f.section || "Resultados";
      if (!grouped.has(sec)) grouped.set(sec, []);
      grouped.get(sec).push(f);
    }

    const copyText = buildSyslabOrderClipboardText(order, detail);
    const tableBlocks = [];
    for (const [sectionName, items] of grouped.entries()) {
      const rows = items.map((f) => {
        const status = evaluateFindingRange(f.result, f.refValue, f.qualitative);
        const flagText = status === "high" ? " ↑" : status === "low" ? " ↓" : "";
        const valDisplay = [f.result, f.unit].filter(Boolean).join(" ").trim() + flagText;
        return el("tr", { className: status === "high" || status === "low" ? `is-${status}` : "" }, [
          el("td", { className: "syslab-col-name", text: f.analysis }),
          el("td", {
            className: `syslab-col-val${status === "high" || status === "low" ? ` is-${status}` : ""}`,
            text: valDisplay || "—",
          }),
          el("td", { className: "syslab-col-ref" }, [
            f.qualitative
              ? el("span", { className: "badge badge-slate", text: f.refValue || "Cualitativo" })
              : f.refValue || "—",
          ]),
        ]);
      });

      tableBlocks.push(
        el("div", { className: "syslab-sec-block" }, [
          grouped.size > 1 && el("div", { className: "syslab-sec-title", text: sectionName }),
          el("table", { className: "syslab-table" }, [
            el("thead", {}, [
              el("tr", {}, [
                el("th", { text: "Análisis" }),
                el("th", { text: "Resultado" }),
                el("th", { text: "Referencia" }),
              ]),
            ]),
            el("tbody", {}, rows),
          ]),
        ])
      );
    }

    return el("div", { className: "mmrad-report-box", dataset: { syslabDetail: "1" } }, [
      el("div", { className: "mmrad-report-head" }, [
        el("span", {
          className: "mmrad-report-title",
          text: `${findings.length} resultado${findings.length === 1 ? "" : "s"} validado${findings.length === 1 ? "" : "s"}`,
        }),
        copyText &&
          el("button", {
            className: "rx-row-copy-btn",
            type: "button",
            dataset: { syslabAction: "copy-order" },
            text: "📋 Copiar resultados",
            onClick: () => onCopy(copyText, "Resultados SYSLAB copiados (formato ficha)"),
          }),
      ]),
      ...tableBlocks,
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
    const copyText = buildSyslabComparisonClipboardText(model);

    return el("section", { className: "syslab-compare-box", dataset: { syslabCompare: "1" } }, [
      el("div", { className: "mmrad-report-head" }, [
        el("span", {
          className: "mmrad-report-title",
          text: `Evolución comparativa (${model.columns.length} órdenes)`,
        }),
        el("div", { className: "mmrad-bar-actions" }, [
          copyText &&
            el("button", {
              className: "rx-row-copy-btn",
              type: "button",
              dataset: { syslabAction: "copy-compare" },
              text: "📋 Copiar evolución",
              onClick: () => onCopy(copyText, "Evolución de laboratorio copiada"),
            }),
          el("button", {
            className: "chip-btn",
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
      model.rows.length === 0
        ? el("div", {
            className: "mmrad-empty-note",
            text: "No hay resultados validados disponibles para comparar en las órdenes seleccionadas.",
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
                model.rows.map((row) =>
                  el("tr", {}, [
                    el("td", {
                      className: "syslab-col-name",
                      text: row.unit ? `${row.analysis} (${row.unit})` : row.analysis,
                    }),
                    ...model.columns.map((col) => {
                      const cell = row.cells[col.key];
                      if (!cell) return el("td", { className: "syslab-col-val is-empty", text: "—" });
                      const flag = cell.status === "high" ? " ↑" : cell.status === "low" ? " ↓" : "";
                      return el("td", {
                        className: `syslab-col-val${cell.status === "high" || cell.status === "low" ? ` is-${cell.status}` : ""}`,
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
    const checked = selectedKeys.has(k);
    const isPending = omittedLinks.has(k);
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

    const dateLabel = [order.date, order.time ? order.time.slice(0, 5) : ""].filter(Boolean).join(" ");

    return el(
      "article",
      { className: `mmrad-exam-card${checked ? " is-selected" : ""}`, dataset: { syslabOrder: "1" } },
      [
        el("div", { className: "mmrad-exam-top" }, [
          checkbox,
          el("span", { className: "ps-date-tag", text: dateLabel || "Sin fecha" }),
          order.origin && el("span", { className: "badge badge-teal", text: order.origin }),
          isPending && el("span", { className: "badge badge-amber", text: "Pendiente validación" }),
        ]),
        order.exams.length > 0 &&
          el(
            "div",
            { className: "syslab-exam-pills" },
            order.exams.map((ex) => el("span", { className: "syslab-exam-pill", text: ex }))
          ),
        order.validationSignature &&
          el("div", { className: "syslab-sig-line", text: `Validación: ${order.validationSignature}` }),
        el("div", { className: "mmrad-exam-actions" }, [
          order.link &&
            el("button", {
              className: `mmrad-act-btn${expanded ? " is-active" : ""}`,
              type: "button",
              dataset: { syslabOrderAction: "details" },
              text: expanded ? "Ocultar resultados" : "📊 Ver resultados",
              onClick: () => handleToggleOrderDetails(order),
            }),
          order.link &&
            el("button", {
              className: "mmrad-act-btn is-primary",
              type: "button",
              disabled: pdfBusy,
              dataset: { syslabOrderAction: "pdf" },
              text: pdfBusy ? "Descargando PDF…" : "⬇ PDF oficial",
              onClick: () => handleOpenPdf(order),
            }),
        ]),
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
        text: `${orders.length} orden${orders.length === 1 ? "" : "es"} en SYSLAB`,
      }),
    ];
    if (selectedKeys.size >= 2) {
      toolbarItems.push(
        el("div", { className: "mmrad-bar-actions" }, [
          el("button", {
            className: "primary-sm-btn",
            type: "button",
            disabled: comparisonLoading,
            dataset: { syslabAction: "compare" },
            text: `📊 Comparar (${selectedKeys.size}/${SYSLAB_DETAILS_MAX_BATCH})`,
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
          text: "Marca 2–3 órdenes para comparar",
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
          placeholder: "Filtrar por examen o procedencia (ej: hemograma, TSH, urgencia)…",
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
          const hay = clinical
            .stripAccents(`${o.date || ""} ${o.origin || ""} ${(o.exams || []).join(" ")}`)
            .toLowerCase();
          return hay.includes(q);
        })
      : orders;

    if (!errorMsg && visibleOrders.length === 0) {
      nodes.push(
        el("div", {
          className: "mmrad-empty-note",
          text:
            orders.length === 0
              ? "No se encontraron órdenes de laboratorio en SYSLAB para este RUT."
              : "Ninguna orden coincide con el filtro actual.",
        })
      );
    } else {
      for (const order of visibleOrders) {
        nodes.push(buildOrderCard(order));
      }
    }

    return el("div", { className: "mmrad-body" }, nodes);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    modalEl.replaceChildren(buildHeader(), buildBody());
  }

  async function open(att) {
    if (!modalEl || !att) return;
    if (!openFlag) focusRestorer.capture();
    const formatted = att.rutFormatted || (att.rutRaw ? clinical.formatRut(att.rutRaw) : "");
    const nextRutBody = extractRutBodyForSyslab(formatted || att.rutRaw || "");
    const rutChanged = nextRutBody !== currentRutBody;

    currentRutBody = nextRutBody;
    currentRutDisplay = formatted;
    currentPatientName = att.patientName || "";

    if (rutChanged) {
      orders = [];
      expandedOrderKeys = new Set();
      loadingDetailKeys = new Set();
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

    const closeBtn = modalEl.querySelector('[data-syslab-action="close"]');
    if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
      /** @type {HTMLElement} */ (closeBtn).focus();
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
