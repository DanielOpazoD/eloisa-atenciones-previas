/**
 * Pure stateless panel builders for the SYSLAB modal:
 *  - `buildSyslabConfigDrawer`: Mac Mini tunnel URL, Bearer token & persistence controls
 *  - `buildSyslabComparisonPanel`: 2–3 order chronological side-by-side comparison table
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only) and zero extension APIs.
 */
import { el } from "./dom.js";
import {
  DEFAULT_SYSLAB_BASE_URL,
  SYSLAB_MIN_TOKEN_LENGTH,
  validateSyslabToken,
  orderKey,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabComparisonModel,
  buildSyslabComparisonClipboardText,
} from "../lib/clinical/syslab.js";

/** @param {any} view @param {any} actions */
export function buildSyslabConfigDrawer(view, actions) {
  if (!view.configExpanded) return null;

  const tokLen = String(view.tokenValue || "").trim().length;
  const tokValid = validateSyslabToken(view.tokenValue).ok;
  const looksDuplicated = tokLen > 100;

  const tokenInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "syslab-input",
      type: "password",
      placeholder: `Pega SYSLAB_EXTENSION_TOKEN (≥ ${SYSLAB_MIN_TOKEN_LENGTH} caracteres)`,
      autocomplete: "off",
      spellcheck: "false",
      dataset: { syslabInput: "token" },
      value: view.tokenValue,
      onInput: (/** @type {any} */ e) => actions.onTokenChange(e.target.value),
    })
  );
  tokenInput.value = view.tokenValue;

  const urlInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "syslab-input",
      type: "url",
      placeholder: DEFAULT_SYSLAB_BASE_URL,
      autocomplete: "off",
      spellcheck: "false",
      dataset: { syslabInput: "base-url" },
      value: view.baseUrl,
      onInput: (/** @type {any} */ e) => actions.onBaseUrlChange(e.target.value),
    })
  );
  urlInput.value = view.baseUrl;

  const storageSelect = /** @type {HTMLSelectElement} */ (
    el(
      "select",
      {
        className: "syslab-select",
        dataset: { syslabInput: "storage-mode" },
        onChange: (/** @type {any} */ e) =>
          actions.onStorageModeChange(e.target.value === "local" ? "local" : "session"),
      },
      [
        el("option", { value: "session", text: "Solo RAM de sesión (recomendado)" }),
        el("option", { value: "local", text: "Guardar en este navegador (local)" }),
      ]
    )
  );
  storageSelect.value = view.storageMode;

  const badgeText = !tokValid
    ? "Sin token"
    : looksDuplicated
      ? `${tokLen} car. · ¿duplicado?`
      : `${tokLen} car. · OK`;
  const badgeClass = !tokValid || looksDuplicated ? "badge-amber" : "badge-teal";
  const hostLabel = String(view.baseUrl || DEFAULT_SYSLAB_BASE_URL).replace(/^https?:\/\//i, "");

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
        open: view.baseUrl !== DEFAULT_SYSLAB_BASE_URL ? true : undefined,
      },
      [
        el("summary", {
          className: "syslab-adv-summary",
          text: `Avanzado · ${hostLabel}`,
        }),
        el("label", { className: "syslab-field", style: "margin-top:6px" }, [
          el("span", { className: "syslab-field-label" }, [
            "URL del puente",
            view.baseUrl !== DEFAULT_SYSLAB_BASE_URL &&
              el("button", {
                className: "syslab-link-btn",
                type: "button",
                text: "Restaurar predeterminada",
                onClick: actions.onRestoreDefaultUrl,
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
        disabled: view.healthBusy || view.loading,
        dataset: { syslabAction: "save-config" },
        text: "Guardar y conectar",
        onClick: actions.onSaveAndConnect,
      }),
      el("button", {
        className: "chip-btn",
        type: "button",
        disabled: view.healthBusy,
        dataset: { syslabAction: "test-health" },
        text: view.healthBusy ? "Probando…" : "Probar /health",
        onClick: actions.onTestHealth,
      }),
      view.tokenValue &&
        el("button", {
          className: "chip-btn",
          type: "button",
          dataset: { syslabAction: "clear-token" },
          text: "Borrar token",
          onClick: actions.onClearToken,
        }),
    ]),
    view.healthMsg &&
      el("div", {
        className: `syslab-health-status is-${view.healthTone}`,
        dataset: { syslabHealthTone: view.healthTone },
        text: view.healthMsg,
      }),
  ]);
}

/** @param {any} view @param {any} actions @param {Function} buildFilterPills */
export function buildSyslabComparisonPanel(view, actions, buildFilterPills) {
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

  const selectedOrders = view.orders.filter((/** @type {any} */ o) => view.selectedKeys.has(orderKey(o)));
  const pendingSelected = selectedOrders.filter((/** @type {any} */ o) => view.omittedLinks.has(orderKey(o)));
  const model = buildSyslabComparisonModel(selectedOrders, view.detailsCache);
  const essentialRows = model.rows.filter((/** @type {any} */ r) => r.essential);
  const abnormalRows = model.rows.filter((/** @type {any} */ r) => r.hasAbnormal);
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
              actions.onCopy(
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
            onClick: () => actions.onCopy(copyText, "Evolución de laboratorio copiada"),
          }),
        (multiParagraphText || copyText) &&
          view.canSendToAnamnesis &&
          el("button", {
            className: "syslab-mini-btn is-accent",
            type: "button",
            dataset: { syslabAction: "send-compare-anamnesis" },
            iconText: ["edit", "A Anamnesis", 10],
            onClick: () => actions.onSendToAnamnesis(multiParagraphText || copyText),
          }),
        el("button", {
          className: "syslab-mini-btn",
          type: "button",
          dataset: { syslabAction: "close-compare" },
          icon: ["close", 11],
          title: "Cerrar comparador",
          "aria-label": "Cerrar comparador",
          onClick: actions.onCloseComparison,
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
        view.compareViewFilter,
        {
          totalCount: model.rows.length,
          essentialCount: essentialRows.length || model.rows.length,
          abnormalCount: abnormalRows.length,
        },
        actions.onCompareFilterChange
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
                ...model.columns.map((/** @type {any} */ c) => el("th", { text: c.label || c.date })),
              ]),
            ]),
            el(
              "tbody",
              {},
              visibleRows.map((/** @type {any} */ row) =>
                el("tr", { className: row.hasAbnormal ? "is-altered-row" : "" }, [
                  el("td", {
                    className: "syslab-col-name",
                    text: row.unit ? `${row.analysis} (${row.unit})` : row.analysis,
                  }),
                  ...model.columns.map((/** @type {any} */ col) => {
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
