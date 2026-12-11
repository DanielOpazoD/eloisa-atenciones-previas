/**
 * Pure stateless panel builders for the SYSLAB modal:
 *  - `buildSyslabConfigDrawer`: Mac Mini tunnel URL, Bearer token & persistence controls
 *  - `buildSyslabComparisonPanel`: 2–3 order chronological side-by-side comparison table
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only), zero extension APIs, zero explicit `any`.
 */
import { el, svgIcon } from "./dom.js";
import {
  resolveMacBridgeTokenBadge,
  buildMacBridgeFields,
  buildMacBridgeConfigCard,
} from "./mac-bridge-config-card.js";
import {
  DEFAULT_SYSLAB_BASE_URL,
  SYSLAB_MIN_TOKEN_LENGTH,
  validateSyslabToken,
  orderKey,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabComparisonModel,
  buildSyslabComparisonClipboardText,
} from "../lib/clinical/syslab.js";

/**
 * @typedef {{
 *   configExpanded?: boolean,
 *   tokenValue?: string,
 *   baseUrl?: string,
 *   storageMode?: "session" | "local" | string,
 *   healthBusy?: boolean,
 *   loading?: boolean,
 *   healthMsg?: string,
 *   healthTone?: string,
 * }} SyslabConfigView
 * @typedef {{
 *   onTokenChange?: (val: string) => void,
 *   onBaseUrlChange?: (val: string) => void,
 *   onStorageModeChange?: (mode: "session" | "local") => void,
 *   onRestoreDefaultUrl?: () => void,
 *   onSaveAndConnect?: () => void,
 *   onTestHealth?: () => void,
 *   onClearToken?: () => void,
 *   [key: string]: unknown,
 * }} SyslabConfigActions
 * @typedef {{
 *   comparisonOpen?: boolean,
 *   comparisonLoading?: boolean,
 *   comparisonError?: string,
 *   orders: Array<Record<string, unknown>>,
 *   selectedKeys: Set<string>,
 *   omittedLinks: Set<string>,
 *   detailsCache: { get: (key: string) => unknown },
 *   compareViewFilter?: string,
 *   canSendToAnamnesis?: boolean,
 * }} SyslabComparisonView
 * @typedef {{
 *   onCopy?: (text: string, toast: string) => void,
 *   onSendToAnamnesis?: (text: string) => void,
 *   onCloseComparison?: () => void,
 *   onCompareFilterChange?: (mode: string) => void,
 * }} SyslabComparisonActions
 * @typedef {(
 *   activeMode: string,
 *   counts: { totalCount: number, essentialCount: number, abnormalCount: number },
 *   onChange: (mode: string) => void
 * ) => HTMLElement} BuildFilterPillsFn
 */

/**
 * @param {string} currentMode
 * @param {{ totalCount: number, essentialCount: number, abnormalCount: number }} counts
 * @param {(mode: "essential" | "abnormal" | "all") => void} onChange
 */
export function buildSyslabFilterPills(
  currentMode,
  { totalCount, essentialCount, abnormalCount },
  onChange
) {
  /** @param {"essential" | "abnormal" | "all"} mode @param {string} label */
  const makePill = (mode, label) =>
    el("button", {
      className: `syslab-seg-btn${currentMode === mode ? " is-active" : ""}`,
      type: "button",
      dataset: { syslabFilterMode: mode },
      text: label,
      onClick: () => onChange(mode),
    });

  return el(
    "div",
    { className: "syslab-seg-group", role: "group", "aria-label": "Filtrar resultados" },
    [
      makePill("essential", `Esenciales (${essentialCount})`),
      makePill("abnormal", `Alterados (${abnormalCount})`),
      makePill("all", `Todos (${totalCount})`),
    ]
  );
}

/**
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   currentPatientName: string,
 *   currentRutDisplay: string,
 *   currentRutBody: string,
 *   loading: boolean,
 *   configExpanded: boolean,
 * }} view
 * @param {{ onClose: () => void, onRefresh: () => void, onToggleConfig: () => void }} actions
 */
export function buildSyslabHeader(view, actions) {
  const subParts = [
    view.currentPatientName ? view.clinical.formatShortPatientName(view.currentPatientName) : "",
    view.currentRutDisplay || view.currentRutBody,
  ].filter(Boolean);

  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { syslabAction: "close" },
      title: "Volver a la vista anterior (Esc)",
      iconText: ["arrowLeft", "Volver"],
      onClick: actions.onClose,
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
        disabled: view.loading,
        dataset: { syslabAction: "refresh" },
        title: "Actualizar órdenes y renovar enlaces temporales (vigencia 30 min)",
        "aria-label": "Actualizar órdenes SYSLAB",
        icon: "refresh",
        onClick: actions.onRefresh,
      }),
      el("button", {
        className: `pdf-btn${view.configExpanded ? " primary" : ""}`,
        type: "button",
        dataset: { syslabAction: "toggle-config" },
        title: "Configurar puente Mac Mini y token SYSLAB",
        iconText: ["settings", "Config"],
        onClick: actions.onToggleConfig,
      }),
    ]),
  ]);
}

/** @param {SyslabConfigView} view @param {SyslabConfigActions} actions */
export function buildSyslabConfigDrawer(view, actions) {
  if (!view.configExpanded) return null;
  const tokenValue = view.tokenValue || "";
  const baseUrl = view.baseUrl || DEFAULT_SYSLAB_BASE_URL;
  const storageMode = view.storageMode === "local" ? "local" : "session";
  const badge = resolveMacBridgeTokenBadge({
    tokenValue,
    tokenValid: validateSyslabToken(tokenValue).ok,
  });

  return buildMacBridgeConfigCard({
    prefix: "syslab",
    title: "Puente SYSLAB (Mac Mini)",
    badgeText: badge.text,
    badgeClass: badge.badgeClass,
    bodyNodes: buildMacBridgeFields({
      prefix: "syslab",
      tokenEnvName: "SYSLAB_EXTENSION_TOKEN",
      minTokenLength: SYSLAB_MIN_TOKEN_LENGTH,
      defaultBaseUrl: DEFAULT_SYSLAB_BASE_URL,
      note: "El token nunca se sincroniza ni se guarda en código. Puedes rotarlo en el Mac Mini sin reiniciar.",
      saveLabel: "Guardar y conectar",
      tokenValue,
      baseUrl,
      storageMode,
      saveDisabled: Boolean(view.healthBusy || view.loading),
      healthDisabled: Boolean(view.healthBusy),
      healthBusy: Boolean(view.healthBusy),
      onTokenChange: (val) => actions.onTokenChange?.(val),
      onBaseUrlChange: (val) => actions.onBaseUrlChange?.(val),
      onStorageModeChange: (mode) => actions.onStorageModeChange?.(mode),
      onRestoreDefaultUrl: () => actions.onRestoreDefaultUrl?.(),
      onSave: () => actions.onSaveAndConnect?.(),
      onTestHealth: () => actions.onTestHealth?.(),
      onClearToken: () => actions.onClearToken?.(),
    }),
    healthMsg: view.healthMsg || "",
    healthTone: view.healthTone || "info",
  });
}

/**
 * @param {SyslabComparisonView} view
 * @param {SyslabComparisonActions} actions
 * @param {BuildFilterPillsFn} [buildFilterPills]
 */
export function buildSyslabComparisonPanel(view, actions, buildFilterPills = buildSyslabFilterPills) {
  if (!view.comparisonOpen) return null;

  if (view.comparisonLoading) {
    return el("div", { className: "syslab-compare-box", dataset: { syslabCompare: "loading" } }, [
      el("div", { className: "mmrad-inline-loading" }, [
        el("span", { className: "spinner spinner-xs" }),
        el("span", { text: "Cargando y alineando resultados seleccionados…" }),
      ]),
    ]);
  }

  if (view.comparisonError) {
    return el("div", { className: "syslab-compare-box inline-error" }, [
      el("div", { text: view.comparisonError }),
    ]);
  }

  const selectedOrders = view.orders.filter((o) => view.selectedKeys.has(orderKey(o)));
  const pendingSelected = selectedOrders.filter((o) => view.omittedLinks.has(orderKey(o)));
  const model = buildSyslabComparisonModel(selectedOrders, view.detailsCache);
  const essentialRows = model.rows.filter((r) => r.essential);
  const abnormalRows = model.rows.filter((r) => r.hasAbnormal);
  const visibleRows =
    view.compareViewFilter === "abnormal"
      ? abnormalRows
      : view.compareViewFilter === "essential" && essentialRows.length > 0
        ? essentialRows
        : model.rows;

  const multiParagraphText = buildSyslabMultiOrderUltraCompactText(selectedOrders, view.detailsCache);
  const copyText = buildSyslabComparisonClipboardText(model, {
    onlyEssential: view.compareViewFilter !== "all",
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
            iconText: ["copy", "Copiar párrafos", 11],
            onClick: () =>
              actions.onCopy?.(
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
            onClick: () => actions.onCopy?.(copyText, "Evolución de laboratorio copiada"),
          }),
        (multiParagraphText || copyText) &&
          view.canSendToAnamnesis &&
          el("button", {
            className: "syslab-mini-btn is-accent",
            type: "button",
            dataset: { syslabAction: "send-compare-anamnesis" },
            iconText: ["edit", "A Anamnesis", 10],
            onClick: () => actions.onSendToAnamnesis?.(multiParagraphText || copyText || ""),
          }),
        el("button", {
          className: "syslab-mini-btn",
          type: "button",
          dataset: { syslabAction: "close-compare" },
          icon: ["close", 11],
          title: "Cerrar comparador",
          "aria-label": "Cerrar comparador",
          onClick: () => actions.onCloseComparison?.(),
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
        view.compareViewFilter || "essential",
        {
          totalCount: model.rows.length,
          essentialCount: essentialRows.length || model.rows.length,
          abnormalCount: abnormalRows.length,
        },
        (mode) => actions.onCompareFilterChange?.(mode)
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
