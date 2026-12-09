/**
 * Interactive order, comparison, trends, multi-copy, and PDF action handlers plus
 * initial UI-state helpers for `ui/syslab-modal.js`.
 */
import {
  SYSLAB_DETAILS_MAX_BATCH,
  orderKey,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
} from "../lib/clinical/syslab.js";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").SanitizedSession} SanitizedSession
 * @typedef {import("./syslab-results-view.js").SyslabOrder} SyslabOrder
 * @typedef {import("./syslab-results-view.js").SyslabFilterMode} SyslabFilterMode
 * @typedef {ReturnType<typeof import("./syslab-data-controller.js").createSyslabDataController>} SyslabDataController
 * @typedef {ReturnType<typeof createInitialSyslabUiState>} SyslabModalUiState
 */

/** @param {unknown} err */
function formatErrorDetail(err) {
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

/** Creates the mutable UI state container owned by `createSyslabModal`. */
export function createInitialSyslabUiState() {
  return {
    /** @type {Attention | null} */
    currentAtt: null,
    /** @type {SanitizedSession | null} */
    currentSession: null,
    currentRutBody: "",
    currentRutDisplay: "",
    currentPatientName: "",
    configExpanded: false,
    healthBusy: false,
    healthMsg: "",
    /** @type {"info" | "ok" | "error"} */
    healthTone: "info",
    loading: false,
    needsPermission: false,
    needsConfig: false,
    errorMsg: "",
    filterText: "",
    /** @type {SyslabFilterMode} */
    detailViewFilter: "essential",
    /** @type {SyslabOrder[]} */
    orders: [],
    /** @type {Set<string>} */
    expandedOrderKeys: new Set(),
    /** @type {Set<string>} */
    expandedTableKeys: new Set(),
    /** @type {Set<string>} */
    loadingDetailKeys: new Set(),
    /** @type {Set<string>} */
    loadingQuickCopyKeys: new Set(),
    /** @type {Set<string>} */
    loadingPdfKeys: new Set(),
    /** @type {Set<string>} */
    selectedKeys: new Set(),
    comparisonOpen: false,
    comparisonLoading: false,
    multiCopyLoading: false,
    comparisonError: "",
    /** @type {"essential" | "abnormal" | "all"} */
    compareViewFilter: "essential",
    trendsOpen: false,
    trendsLoading: false,
    trendsError: "",
    trendsAgeOverride: "",
    trendsSexOverride: "",
  };
}

/**
 * Resets per-patient view state when switching RUT or clearing caches.
 *
 * @param {SyslabModalUiState} ui
 */
export function resetSyslabPatientUiState(ui) {
  ui.orders = [];
  ui.expandedOrderKeys = new Set();
  ui.expandedTableKeys = new Set();
  ui.loadingDetailKeys = new Set();
  ui.loadingQuickCopyKeys = new Set();
  ui.loadingPdfKeys = new Set();
  ui.selectedKeys = new Set();
  ui.comparisonOpen = false;
  ui.comparisonLoading = false;
  ui.comparisonError = "";
  ui.trendsOpen = false;
  ui.trendsLoading = false;
  ui.trendsError = "";
  ui.trendsAgeOverride = "";
  ui.trendsSexOverride = "";
  ui.filterText = "";
  ui.errorMsg = "";
}

/**
 * Creates the order-detail, quick-copy, multi-select, comparison, trends,
 * multi-order copy, and PDF action handlers for `createSyslabModal`.
 *
 * @param {{
 *   ui: SyslabModalUiState,
 *   data: SyslabDataController,
 *   getVisibleOrders: () => SyslabOrder[],
 *   canSendToAnamnesis: () => boolean,
 *   flagAuthError: (msg?: string) => void,
 *   render: () => void,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   onSendToAnamnesisEditor: ((att: Attention | null, draftText: string, sourceLabel?: string) => void) | null,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createSyslabModalActions({
  ui,
  data,
  getVisibleOrders,
  canSendToAnamnesis,
  flagAuthError,
  render,
  onCopy,
  onSendToAnamnesisEditor,
  showToast,
}) {
  /** @param {string[]} links */
  async function ensureLinksLoaded(links) {
    const outcome = await data.fetchMissingDetails(links);
    if (outcome.authError) flagAuthError(outcome.error);
    return outcome;
  }

  /** @param {SyslabOrder} order */
  async function handleToggleOrderDetails(order) {
    const k = orderKey(order);
    if (!k) return;
    if (ui.expandedOrderKeys.has(k)) {
      ui.expandedOrderKeys.delete(k);
      render();
      return;
    }
    ui.expandedOrderKeys.add(k);
    if (data.detailsCache.has(k) || data.getOmittedLinks().has(k) || !order.link) {
      render();
      return;
    }
    ui.loadingDetailKeys.add(k);
    data.getDetailErrors().delete(k);
    render();

    try {
      const outcome = await ensureLinksLoaded([order.link]);
      if (outcome.stale) return;
      ui.loadingDetailKeys.delete(k);
      if (!outcome.ok) {
        data.getDetailErrors().set(k, outcome.error || "No se pudieron cargar los resultados.");
      }
      render();
    } catch (err) {
      ui.loadingDetailKeys.delete(k);
      data.getDetailErrors().set(k, `Error al leer resultados: ${formatErrorDetail(err)}`);
      render();
    }
  }

  /** @param {SyslabOrder} order */
  async function handleQuickCopyCompact(order) {
    const k = orderKey(order);
    if (!k || !order.link || ui.loadingQuickCopyKeys.has(k)) return;

    if (!data.detailsCache.has(k) && !data.getOmittedLinks().has(k)) {
      ui.loadingQuickCopyKeys.add(k);
      render();
      try {
        const outcome = await ensureLinksLoaded([order.link]);
        if (outcome.stale) return;
        ui.loadingQuickCopyKeys.delete(k);
        render();
        if (!outcome.ok) {
          showToast(outcome.error || "No se pudo leer la orden para resumir");
          return;
        }
      } catch (err) {
        ui.loadingQuickCopyKeys.delete(k);
        render();
        showToast(`Error al resumir orden: ${formatErrorDetail(err)}`);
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

  /** @param {SyslabOrder} order */
  function handleToggleSelect(order) {
    const k = orderKey(order);
    if (!k || !order.link) return;
    if (ui.selectedKeys.has(k)) {
      ui.selectedKeys.delete(k);
      if (ui.selectedKeys.size < 2) ui.comparisonOpen = false;
    } else {
      if (ui.selectedKeys.size >= SYSLAB_DETAILS_MAX_BATCH) {
        showToast(`Puedes comparar hasta ${SYSLAB_DETAILS_MAX_BATCH} órdenes a la vez`);
        return;
      }
      ui.selectedKeys.add(k);
    }
    render();
  }

  async function handleOpenComparison() {
    const chosen = ui.orders.filter((o) => ui.selectedKeys.has(orderKey(o)) && o.link);
    if (chosen.length < 2) return;
    ui.trendsOpen = false;
    ui.comparisonOpen = true;
    ui.comparisonError = "";
    ui.comparisonLoading = true;
    render();

    try {
      const outcome = await ensureLinksLoaded(chosen.map((o) => o.link).filter((link) => typeof link === "string"));
      if (outcome.stale) return;
      ui.comparisonLoading = false;
      if (!outcome.ok) {
        ui.comparisonError = outcome.error || "No se pudieron comparar las órdenes seleccionadas.";
      }
      render();
    } catch (err) {
      ui.comparisonLoading = false;
      ui.comparisonError = `Error al comparar resultados: ${formatErrorDetail(err)}`;
      render();
    }
  }

  async function handleToggleTrends() {
    if (ui.trendsOpen) {
      ui.trendsOpen = false;
      ui.trendsLoading = false;
      ui.trendsError = "";
      render();
      return;
    }
    const candidates = ui.orders.filter((o) => o && o.link).slice(0, 6);
    ui.trendsOpen = true;
    ui.comparisonOpen = false;
    ui.trendsError = "";

    const missing = /** @type {string[]} */ (
      candidates
        .map((o) => o.link)
        .filter(
          (link) => typeof link === "string" && !data.detailsCache.has(link) && !data.getOmittedLinks().has(link)
        )
    );
    if (!missing.length) {
      ui.trendsLoading = false;
      render();
      return;
    }

    ui.trendsLoading = true;
    render();
    try {
      const outcome = await ensureLinksLoaded(missing);
      if (outcome.stale) return;
      ui.trendsLoading = false;
      if (!outcome.ok) {
        ui.trendsError = outcome.error || "No se pudieron cargar los resultados para tendencias.";
      }
      render();
    } catch (err) {
      ui.trendsLoading = false;
      ui.trendsError = `Error al cargar tendencias: ${formatErrorDetail(err)}`;
      render();
    }
  }

  async function handleCopySelectedParagraphs({ sendToAnamnesis = false } = {}) {
    const chosen = ui.orders.filter((o) => ui.selectedKeys.has(orderKey(o)) && o.link);
    if (chosen.length < 2 || ui.multiCopyLoading) return;

    const needsFetch = chosen.some(
      (o) => !data.detailsCache.has(orderKey(o)) && !data.getOmittedLinks().has(orderKey(o))
    );
    if (needsFetch) {
      ui.multiCopyLoading = true;
      render();
      try {
        const outcome = await ensureLinksLoaded(chosen.map((o) => o.link).filter((link) => typeof link === "string"));
        if (outcome.stale) return;
        ui.multiCopyLoading = false;
        render();
        if (!outcome.ok) {
          showToast(outcome.error || "No se pudieron leer las órdenes seleccionadas");
          return;
        }
      } catch (err) {
        ui.multiCopyLoading = false;
        render();
        showToast(`Error al leer órdenes: ${formatErrorDetail(err)}`);
        return;
      }
    }

    const text = buildSyslabMultiOrderUltraCompactText(chosen, data.detailsCache);
    if (!text) {
      showToast("Sin resultados validados para resumir en las órdenes seleccionadas");
      return;
    }
    if (sendToAnamnesis && canSendToAnamnesis()) {
      onSendToAnamnesisEditor?.(ui.currentAtt, text, "Laboratorio SYSLAB");
      return;
    }
    await onCopy(text, `${chosen.length} párrafos Lab HHR copiados`);
  }

  /** @param {SyslabOrder} order */
  async function handleOpenPdf(order) {
    if (!order.link) return;
    const k = orderKey(order);
    if (ui.loadingPdfKeys.has(k)) return;
    ui.loadingPdfKeys.add(k);
    render();

    const outcome = await data.fetchAndOpenPdf(order);
    if (outcome.stale) return;
    ui.loadingPdfKeys.delete(k);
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
      orders: ui.orders,
      selectedKeys: ui.selectedKeys,
      visibleOrders: getVisibleOrders(),
      patientName: ui.currentPatientName,
    });
  }

  return {
    handleToggleOrderDetails,
    handleQuickCopyCompact,
    handleToggleSelect,
    handleOpenComparison,
    handleToggleTrends,
    handleCopySelectedParagraphs,
    handleOpenPdf,
    handleOpenPdfBundle,
  };
}

/**
 * Replaces the SYSLAB modal header/body DOM while preserving scroll position
 * and filter input focus/selection range across re-renders.
 *
 * @param {HTMLElement} modalEl
 * @param {HTMLElement} headerNode
 * @param {HTMLElement} nextBody
 */
export function mountSyslabModalPreservingFocus(modalEl, headerNode, nextBody) {
  const prevBody = modalEl.querySelector?.(".mmrad-body");
  const prevScrollTop = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
  const activeEl =
    typeof document !== "undefined" ? /** @type {HTMLInputElement | null} */ (document.activeElement) : null;
  const filterWasFocused = Boolean(activeEl?.dataset?.syslabInput === "filter");
  const filterSelStart = filterWasFocused && activeEl ? activeEl.selectionStart : null;
  const filterSelEnd = filterWasFocused && activeEl ? activeEl.selectionEnd : null;

  modalEl.replaceChildren(headerNode, nextBody);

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
