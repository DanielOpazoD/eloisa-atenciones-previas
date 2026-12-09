// @ts-check
/**
 * Pure DOM view builders for `ui/encounter-control-modal.js`:
 *  - modal topbar header & status banners
 *  - Internal Control Orders (`OrdenAtencionInterna`) list + form card
 *  - Encounter Close checklist & double-confirmation card
 *
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`, zero explicit `any`).
 */
import { el } from "./dom.js";
import {
  CONTROL_INTERVAL_UNITS,
  CONTROL_INTERVAL_PRESETS,
  CONTROL_MOTIVO_PRESETS,
  formatControlDateDisplay,
  formatControlIntervalLabel,
} from "../lib/clinical/encounter-control.js";

/**
 * @typedef {{
 *   id: number,
 *   idAtencion: number,
 *   fechaEmision: string,
 *   cuantosDiasMas: number,
 *   idIntervalo: number,
 *   fechaSugerida: string,
 *   prioridadAlta: boolean,
 *   motivo: string,
 *   timeStamp: string,
 * }} LiveControlOrder
 * @typedef {ReturnType<typeof import("../lib/clinical/encounter-control.js").summarizeCloseChecklist>} CloseChecklistSummary
 */

/**
 * Renders the top navigation bar of the encounter control & close modal.
 * @param {{
 *   patientText: string,
 *   loading: boolean,
 *   busy: boolean,
 *   onClose: () => void,
 *   onReload: () => void,
 * }} props
 */
export function buildEncounterControlHeader({ patientText, loading, busy, onClose, onReload }) {
  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { ecClose: "1" },
      "aria-label": "Volver",
      iconText: ["arrowLeft", "Volver", 12],
      onClick: onClose,
    }),
    el("div", { className: "order-modal-title-wrap" }, [
      el("h2", { className: "order-modal-title", text: "Control y cierre de atención" }),
      patientText && el("span", { className: "order-modal-patient phi", text: patientText }),
    ]),
    el("button", {
      className: "pdf-btn",
      type: "button",
      disabled: loading || busy,
      dataset: { ecReload: "1" },
      title: "Recargar estado vivo desde Eloísa",
      "aria-label": "Recargar atención desde Eloísa",
      iconText: ["refresh", loading ? "…" : "Recargar", 12],
      onClick: onReload,
    }),
  ]);
}

/**
 * Builds error and status banners (including "Ir a Eloísa" fallback focus action).
 * @param {{
 *   errorMsg: string,
 *   noticeMsg: string,
 *   requiresEloisaUiClose: boolean,
 *   onFocusEloisaTab: () => void,
 * }} props
 * @returns {HTMLElement[]}
 */
export function buildEncounterStatusBanners({
  errorMsg,
  noticeMsg,
  requiresEloisaUiClose,
  onFocusEloisaTab,
}) {
  /** @type {HTMLElement[]} */
  const banners = [];
  if (errorMsg) {
    banners.push(el("div", { className: "ec-banner is-error", role: "alert", text: errorMsg }));
  }
  if (noticeMsg) {
    banners.push(
      el(
        "div",
        { className: `ec-banner ${requiresEloisaUiClose ? "is-warn" : "is-ok"}`, role: "status" },
        [
          el("span", { text: noticeMsg }),
          requiresEloisaUiClose &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              dataset: { ecFocusEloisa: "1" },
              text: "Ir a Eloísa",
              onClick: onFocusEloisaTab,
            }),
        ]
      )
    );
  }
  return banners;
}

/**
 * Renders Section 3: Internal Control Orders (`OrdenAtencionInterna`) list + form.
 * @param {{
 *   orders: LiveControlOrder[],
 *   editingOrder: LiveControlOrder | null,
 *   amount: number,
 *   idIntervalo: number,
 *   motivo: string,
 *   prioridadAlta: boolean,
 *   suggestedPreview: string,
 *   busy: boolean,
 *   onStartEdit: (order: LiveControlOrder) => void,
 *   onDeleteOrder: (order: LiveControlOrder) => void,
 *   onSelectIntervalPreset: (amount: number, idIntervalo: number) => void,
 *   onInputAmount: (amount: number) => void,
 *   onChangeUnit: (idIntervalo: number) => void,
 *   onSelectMotivoPreset: (motivo: string) => void,
 *   onInputMotivo: (motivo: string) => void,
 *   onTogglePriority: (checked: boolean) => void,
 *   onSaveOrder: () => void,
 *   onCancelEdit: () => void,
 * }} props
 */
export function buildControlOrdersSection({
  orders,
  editingOrder,
  amount,
  idIntervalo,
  motivo,
  prioridadAlta,
  suggestedPreview,
  busy,
  onStartEdit,
  onDeleteOrder,
  onSelectIntervalPreset,
  onInputAmount,
  onChangeUnit,
  onSelectMotivoPreset,
  onInputMotivo,
  onTogglePriority,
  onSaveOrder,
  onCancelEdit,
}) {
  return el("section", { className: "order-card ec-card" }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Órdenes de control interno (${orders.length})` }),
    ]),
    orders.length > 0 &&
      el(
        "div",
        { className: "ec-oa-list" },
        orders.map((order) =>
          el("div", { className: "ec-oa-row", dataset: { ecOaId: String(order.id) } }, [
            el("div", { className: "ec-oa-info" }, [
              el("div", { className: "ec-oa-title", text: order.motivo || "Control interno" }),
              el("div", {
                className: "ec-oa-meta",
                text: [
                  formatControlIntervalLabel(order.cuantosDiasMas, order.idIntervalo),
                  order.fechaSugerida ? `Sugerida: ${formatControlDateDisplay(order.fechaSugerida)}` : "",
                  order.prioridadAlta ? "Prioridad alta" : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
              }),
            ]),
            el("div", { className: "ec-oa-actions" }, [
              el("button", {
                className: "syslab-mini-btn",
                type: "button",
                disabled: busy,
                dataset: { ecOaAction: "edit", oaId: String(order.id) },
                text: "Editar",
                onClick: () => onStartEdit(order),
              }),
              el("button", {
                className: "syslab-mini-btn",
                type: "button",
                disabled: busy,
                dataset: { ecOaAction: "delete", oaId: String(order.id) },
                text: "Eliminar",
                onClick: () => onDeleteOrder(order),
              }),
            ]),
          ])
        )
      ),
    el("div", { className: "ec-form-block" }, [
      el("div", {
        className: "ec-subhead",
        text: editingOrder ? `Editando orden #${editingOrder.id}` : "Nueva orden de control",
      }),
      el(
        "div",
        { className: "ec-chip-row" },
        CONTROL_INTERVAL_PRESETS.map((preset) =>
          el("button", {
            className: `ec-chip${amount === preset.amount && idIntervalo === preset.idIntervalo ? " is-active" : ""}`,
            type: "button",
            disabled: busy,
            dataset: { ecPreset: preset.id },
            text: preset.label,
            onClick: () => onSelectIntervalPreset(preset.amount, preset.idIntervalo),
          })
        )
      ),
      el("div", { className: "ec-interval-row" }, [
        el("input", {
          className: "ec-input ec-num-input",
          type: "number",
          min: "1",
          max: "3650",
          value: String(amount),
          disabled: busy,
          "aria-label": "Cantidad de intervalo",
          dataset: { ecInput: "amount" },
          onInput: (/** @type {{ target?: { value?: string } }} */ e) => {
            const n = Math.round(Number(e?.target?.value || 0));
            if (n >= 1) onInputAmount(Math.min(3650, n));
          },
        }),
        el(
          "select",
          {
            className: "ec-input",
            disabled: busy,
            "aria-label": "Unidad de intervalo",
            dataset: { ecInput: "unit" },
            onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
              onChangeUnit(Number(e?.target?.value) === 2 ? 2 : 0);
            },
          },
          CONTROL_INTERVAL_UNITS.map((u) =>
            el("option", {
              value: String(u.code),
              selected: idIntervalo === u.code,
              text: u.label,
            })
          )
        ),
        el("span", { className: "ec-suggested-tag", text: `Sugerida: ${suggestedPreview}` }),
      ]),
      el(
        "div",
        { className: "ec-chip-row" },
        CONTROL_MOTIVO_PRESETS.map((m) =>
          el("button", {
            className: `ec-chip${motivo === m ? " is-active" : ""}`,
            type: "button",
            disabled: busy,
            dataset: { ecMotivoPreset: m },
            text: m,
            onClick: () => onSelectMotivoPreset(m),
          })
        )
      ),
      el("input", {
        className: "ec-input",
        type: "text",
        value: motivo,
        maxLength: 300,
        disabled: busy,
        placeholder: "Motivo del control interno…",
        "aria-label": "Motivo del control interno",
        dataset: { ecInput: "motivo" },
        onInput: (/** @type {{ target?: { value?: string } }} */ e) => {
          onInputMotivo(String(e?.target?.value ?? ""));
        },
      }),
      el("label", { className: "ec-check-row" }, [
        el("input", {
          type: "checkbox",
          checked: prioridadAlta,
          disabled: busy,
          dataset: { ecInput: "priority" },
          onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
            onTogglePriority(Boolean(e?.target?.checked));
          },
        }),
        el("span", { text: "Marcar como Prioridad alta" }),
      ]),
      el("div", { className: "ec-actions-row" }, [
        el("button", {
          className: "pdf-btn primary",
          type: "button",
          disabled: busy,
          dataset: { ecAction: "save-oa" },
          text: busy ? "Guardando…" : editingOrder ? "Actualizar control" : "Emitir control en Eloísa",
          onClick: onSaveOrder,
        }),
        editingOrder &&
          el("button", {
            className: "pdf-btn",
            type: "button",
            disabled: busy,
            text: "Cancelar edición",
            onClick: onCancelEdit,
          }),
      ]),
    ]),
  ]);
}

/**
 * Renders the Encounter Close card with checklist pills, warnings, and double confirmation.
 * @param {{
 *   checklist: CloseChecklistSummary,
 *   activitiesCount: number,
 *   actGesWarnings: string[],
 *   closeConfirmed: boolean,
 *   busy: boolean,
 *   onToggleConfirm: (checked: boolean) => void,
 *   onCloseAttention: () => void,
 * }} props
 */
export function buildEncounterCloseSection({
  checklist,
  activitiesCount,
  actGesWarnings,
  closeConfirmed,
  busy,
  onToggleConfirm,
  onCloseAttention,
}) {
  const mergedWarnings = [...new Set([...checklist.warnings, ...actGesWarnings])];
  return el("section", { className: "order-card ec-card" }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: "Cerrar atención en Eloísa" }),
    ]),
    el("div", { className: "ec-summary-grid" }, [
      el("span", {
        className: `ec-stat-pill ${checklist.hasAnamnesis ? "is-ok" : "is-warn"}`,
        text: checklist.hasAnamnesis ? "Anamnesis: OK" : "Anamnesis: vacía",
      }),
      el("span", {
        className: `ec-stat-pill ${activitiesCount > 0 ? "is-ok" : "is-warn"}`,
        text: `Actividades: ${activitiesCount}`,
      }),
      el("span", {
        className: `ec-stat-pill ${checklist.diagnosesCount > 0 ? "is-ok" : "is-warn"}`,
        text: `Diagnósticos: ${checklist.diagnosesCount}`,
      }),
      el("span", {
        className: "ec-stat-pill",
        text: `Recetas: ${checklist.prescriptionsCount}`,
      }),
      el("span", {
        className: "ec-stat-pill",
        text: `Controles: ${checklist.attentionOrdersCount}`,
      }),
    ]),
    mergedWarnings.length > 0 &&
      el(
        "div",
        { className: "ec-banner is-warn" },
        mergedWarnings.map((w) => el("div", { text: w }))
      ),
    el("label", { className: "ec-check-row" }, [
      el("input", {
        type: "checkbox",
        checked: closeConfirmed,
        disabled: busy,
        dataset: { ecInput: "confirm-close" },
        onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
          onToggleConfirm(Boolean(e?.target?.checked));
        },
      }),
      el("span", { text: "Confirmo que revisé la ficha y deseo cerrar esta atención en Eloísa." }),
    ]),
    el("div", { className: "ec-actions-row" }, [
      el("button", {
        className: "pdf-btn primary",
        type: "button",
        disabled: busy || !closeConfirmed,
        dataset: { ecAction: "close-attention" },
        text: busy ? "Cerrando…" : "Guardar y cerrar atención",
        onClick: onCloseAttention,
      }),
    ]),
  ]);
}
