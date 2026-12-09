// @ts-check
/**
 * Pure DOM view builders for `ui/prescription-renewal-modal.js`:
 *  - modal topbar header
 *  - open-attention recipes card with delete button
 *  - historical prescription drug card with expiry badge & inline posology editor
 *  - Antes / Despues diff preview & double-confirmation emission card
 *
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`, zero explicit `any`).
 */
import { el } from "./dom.js";
import {
  classifyRecipeExpiry,
  computePrescriptionTotals,
  diffRenewalItem,
} from "../lib/clinical/prescription-renewal.js";

/**
 * @import { RenewalDrugItem } from "../lib/clinical/prescription-renewal.js"
 * @typedef {{ id: number, label: string }} RecipeTypeOption
 * @typedef {{
 *   key: string,
 *   original: RenewalDrugItem,
 *   edited: RenewalDrugItem,
 *   isChronic: boolean,
 *   selected: boolean,
 * }} EditableRenewalRow
 */

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRec(v) {
  return v && typeof v === "object" && !Array.isArray(v)
    ? /** @type {Record<string, unknown>} */ (v)
    : null;
}

/**
 * Renders the top navigation bar of the prescription renewal modal.
 * @param {{
 *   patientText: string,
 *   loading: boolean,
 *   busy: boolean,
 *   onClose: () => void,
 *   onReload: () => void,
 * }} props
 */
export function buildRenewalModalHeader({ patientText, loading, busy, onClose, onReload }) {
  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { prClose: "1" },
      "aria-label": "Volver",
      iconText: ["arrowLeft", "Volver", 12],
      onClick: onClose,
    }),
    el("div", { className: "order-modal-title-wrap" }, [
      el("h2", { className: "order-modal-title", text: "Recetas crónicas y renovación" }),
      patientText && el("span", { className: "order-modal-patient phi", text: patientText }),
    ]),
    el("button", {
      className: "pdf-btn",
      type: "button",
      disabled: loading || busy,
      dataset: { prReload: "1" },
      title: "Actualizar recetas desde Eloísa",
      "aria-label": "Actualizar recetas",
      iconText: ["refresh", loading ? "…" : "Actualizar", 12],
      onClick: onReload,
    }),
  ]);
}

/**
 * Renders the card listing recipes already emitted in the currently open encounter.
 * @param {{
 *   openRecipes: Array<Record<string, unknown>>,
 *   canEmit: boolean,
 *   busy: boolean,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onDeleteRecipe: (recetaId: number) => void,
 * }} props
 */
export function buildOpenRecipesSection({ openRecipes, canEmit, busy, clinical, onDeleteRecipe }) {
  return el("section", { className: "order-card ec-card" }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Recetas en esta atención abierta (${openRecipes.length})` }),
    ]),
    el(
      "div",
      { className: "ec-oa-list" },
      openRecipes.map((rec) => {
        const rid = Number(rec.Id || 0);
        const prescs = Array.isArray(rec.Prescripciones) ? rec.Prescripciones : [];
        const names = prescs
          .map((p) => {
            const raw = String(asRec(p)?.DescripcionArticulo || "").trim();
            return raw ? clinical.compactDrugName(raw) || raw : "";
          })
          .filter(Boolean);
        return el("div", { className: "ec-oa-row", dataset: { prOpenRecipeId: String(rid) } }, [
          el("div", { className: "ec-oa-info" }, [
            el("div", { className: "ec-oa-title", text: `Receta #${rid} (${prescs.length} fárm.)` }),
            names.length > 0 && el("div", { className: "ec-oa-meta", text: names.join(", ") }),
          ]),
          canEmit &&
            rid > 0 &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              disabled: busy,
              dataset: { prDeleteRecipe: String(rid) },
              text: "Eliminar",
              onClick: () => onDeleteRecipe(rid),
            }),
        ]);
      })
    ),
  ]);
}

/**
 * Renders a single historical drug card with expiry badge and inline posology controls.
 * @param {EditableRenewalRow} row
 * @param {{
 *   periodicidad: number,
 *   canEmit: boolean,
 *   busy: boolean,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onToggleSelect: (row: EditableRenewalRow) => void,
 *   onRowFieldChanged: (rerender?: boolean) => void,
 * }} opts
 */
export function buildRenewalDrugCard(
  row,
  { periodicidad, canEmit, busy, clinical, onToggleSelect, onRowFieldChanged }
) {
  const expiry = classifyRecipeExpiry(row.original.sourceTerminoVigencia);
  const diff = diffRenewalItem(row.original, row.edited);
  const totals = computePrescriptionTotals({
    ...row.edited,
    periodicidad,
  });
  const expClass =
    expiry.tone === "expired"
      ? "is-error"
      : expiry.tone === "expiring"
        ? "is-warn"
        : expiry.tone === "active"
          ? "is-ok"
          : "";

  const displayDrugName =
    clinical.compactDrugName(row.edited.descripcionArticulo) || row.edited.descripcionArticulo;

  return el(
    "article",
    {
      className: `pr-drug-card${row.selected ? " is-selected" : ""}`,
      dataset: { prDrugKey: row.key },
    },
    [
      el("div", { className: "pr-drug-head" }, [
        canEmit &&
          el("input", {
            className: "ur-check",
            type: "checkbox",
            checked: row.selected,
            disabled: busy,
            "aria-label": `Renovar ${displayDrugName}`,
            onChange: () => onToggleSelect(row),
          }),
        el("div", { className: "pr-drug-meta" }, [
          el("div", {
            className: "pr-drug-name phi",
            text: displayDrugName,
            title:
              row.edited.descripcionArticulo !== displayDrugName
                ? row.edited.descripcionArticulo
                : undefined,
          }),
          el("div", { className: "pr-drug-badges" }, [
            el("span", { className: "ec-stat-pill", text: row.original.sourceTipoLabel }),
            el("span", { className: `ec-stat-pill ${expClass}`.trim(), text: expiry.label }),
            diff.changed &&
              el("span", {
                className: "ec-stat-pill is-warn",
                text: `Ajustado: ${diff.changes.join(" · ")}`,
              }),
          ]),
          el("div", {
            className: "ec-oa-meta",
            text: `${diff.afterText} · Total: ${totals.totalRecetado}${totals.cantidadPorPrescripcion ? ` (${totals.cantidadPorPrescripcion}/mes)` : ""}`,
          }),
        ]),
      ]),
      canEmit &&
        row.selected &&
        el("div", { className: "pr-edit-grid", dataset: { prEditGrid: row.key } }, [
          el("label", { className: "pr-field" }, [
            el("span", { text: "Dosis" }),
            el("input", {
              className: "ec-input pr-mini-num",
              type: "number",
              step: "0.5",
              min: "0.25",
              value: String(row.edited.dosisUnitaria),
              disabled: busy,
              dataset: { prField: "dosis" },
              onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                const n = Number(e?.target?.value || 0);
                if (n > 0) {
                  row.edited.dosisUnitaria = n;
                  onRowFieldChanged(true);
                }
              },
            }),
          ]),
          el("label", { className: "pr-field" }, [
            el("span", { text: "Cada" }),
            el("div", { className: "pr-inline" }, [
              el("input", {
                className: "ec-input pr-mini-num",
                type: "number",
                min: "1",
                value: String(row.edited.intervalo),
                disabled: busy,
                dataset: { prField: "intervalo" },
                onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                  const n = Math.round(Number(e?.target?.value || 0));
                  if (n >= 1) {
                    row.edited.intervalo = n;
                    onRowFieldChanged(true);
                  }
                },
              }),
              el(
                "select",
                {
                  className: "ec-input",
                  disabled: busy,
                  "aria-label": "Unidad de intervalo",
                  onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                    row.edited.tipoUnidadIntervalo = Number(e?.target?.value) === 4 ? 4 : 3;
                    onRowFieldChanged(true);
                  },
                },
                [
                  el("option", { value: "3", selected: row.edited.tipoUnidadIntervalo === 3, text: "h" }),
                  el("option", { value: "4", selected: row.edited.tipoUnidadIntervalo === 4, text: "d" }),
                ]
              ),
            ]),
          ]),
          el("label", { className: "pr-field" }, [
            el("span", { text: "Duración" }),
            el("div", { className: "pr-inline" }, [
              el("input", {
                className: "ec-input pr-mini-num",
                type: "number",
                min: "1",
                value: String(row.edited.duracion),
                disabled: busy,
                dataset: { prField: "duracion" },
                onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                  const n = Math.round(Number(e?.target?.value || 0));
                  if (n >= 1) {
                    row.edited.duracion = n;
                    onRowFieldChanged(true);
                  }
                },
              }),
              el(
                "select",
                {
                  className: "ec-input",
                  disabled: busy,
                  "aria-label": "Unidad de duración",
                  onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
                    row.edited.tipoUnidadDuracion = Number(e?.target?.value) || 6;
                    onRowFieldChanged(true);
                  },
                },
                [
                  el("option", { value: "6", selected: row.edited.tipoUnidadDuracion === 6, text: "meses" }),
                  el("option", { value: "4", selected: row.edited.tipoUnidadDuracion === 4, text: "días" }),
                  el("option", { value: "5", selected: row.edited.tipoUnidadDuracion === 5, text: "sem" }),
                ]
              ),
            ]),
          ]),
          el("label", { className: "pr-field pr-field-wide" }, [
            el("span", { text: "Observación" }),
            el("input", {
              className: "ec-input",
              type: "text",
              value: row.edited.observacion,
              disabled: busy,
              placeholder: "Indicaciones adicionales…",
              dataset: { prField: "observacion" },
              onInput: (/** @type {{ target?: { value?: string } }} */ e) => {
                row.edited.observacion = String(e?.target?.value ?? "");
              },
            }),
          ]),
        ]),
    ]
  );
}

/**
 * Renders the historical medications & expiry list card with chronic filter toggles.
 * @param {{
 *   rows: EditableRenewalRow[],
 *   visibleRows: EditableRenewalRow[],
 *   onlyChronicFilter: boolean,
 *   periodicidad: number,
 *   canEmit: boolean,
 *   busy: boolean,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onToggleFilter: () => void,
 *   onSelectAllChronic: () => void,
 *   onToggleSelect: (row: EditableRenewalRow) => void,
 *   onRowFieldChanged: (rerender?: boolean) => void,
 * }} props
 */
export function buildPreviousDrugsSection({
  rows,
  visibleRows,
  onlyChronicFilter,
  periodicidad,
  canEmit,
  busy,
  clinical,
  onToggleFilter,
  onSelectAllChronic,
  onToggleSelect,
  onRowFieldChanged,
}) {
  return el("section", { className: "order-card ec-card" }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Fármacos previos y vigencia (${visibleRows.length})` }),
      el("div", { className: "ec-oa-actions" }, [
        el("button", {
          className: `ec-chip${onlyChronicFilter ? " is-active" : ""}`,
          type: "button",
          dataset: { prFilter: "chronic" },
          text: onlyChronicFilter ? "Solo crónicos" : "Todos",
          onClick: onToggleFilter,
        }),
        canEmit &&
          rows.some((r) => r.isChronic) &&
          el("button", {
            className: "ec-chip",
            type: "button",
            disabled: busy,
            dataset: { prAction: "select-chronic" },
            text: "Seleccionar crónicos",
            onClick: onSelectAllChronic,
          }),
      ]),
    ]),
    visibleRows.length > 0
      ? el(
          "div",
          { className: "pr-drug-list" },
          visibleRows.map((row) =>
            buildRenewalDrugCard(row, {
              periodicidad,
              canEmit,
              busy,
              clinical,
              onToggleSelect,
              onRowFieldChanged,
            })
          )
        )
      : el("p", {
          className: "ur-empty",
          text: onlyChronicFilter
            ? "Sin fármacos crónicos previos registrados. Cambia el filtro a «Todos» para revisar morbilidad."
            : "Sin recetas previas estructuradas para este paciente.",
        }),
  ]);
}

/**
 * Renders the before/after diff preview and double-confirmation emit panel.
 * @param {{
 *   selectedRows: EditableRenewalRow[],
 *   recipeTypes: RecipeTypeOption[],
 *   selectedTipoReceta: number,
 *   esExterna: boolean,
 *   confirmed: boolean,
 *   busy: boolean,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onChangeTipoReceta: (nextTypeId: number) => void,
 *   onToggleExternal: (checked: boolean) => void,
 *   onToggleConfirm: (checked: boolean) => void,
 *   onEmit: () => void,
 * }} props
 */
export function buildEmitPreviewSection({
  selectedRows,
  recipeTypes,
  selectedTipoReceta,
  esExterna,
  confirmed,
  busy,
  clinical,
  onChangeTipoReceta,
  onToggleExternal,
  onToggleConfirm,
  onEmit,
}) {
  return el("section", { className: "order-card ec-card", dataset: { prEmitPanel: "1" } }, [
    el("div", { className: "ec-card-head" }, [
      el("strong", { text: `Vista previa Antes \u2192 Después (${selectedRows.length})` }),
    ]),
    el(
      "div",
      { className: "pr-diff-list" },
      selectedRows.map((r) => {
        const diff = diffRenewalItem(r.original, r.edited);
        return el("div", { className: "pr-diff-row" }, [
          el("strong", {
            className: "phi",
            text:
              clinical.compactDrugName(r.edited.descripcionArticulo) ||
              r.edited.descripcionArticulo,
            title: r.edited.descripcionArticulo,
          }),
          el("span", {
            className: "ec-oa-meta",
            text: diff.changed
              ? `Antes: ${diff.beforeText} \u2192 Ahora: ${diff.afterText}`
              : `Sin cambios: ${diff.afterText}`,
          }),
        ]);
      })
    ),
    el("div", { className: "ec-interval-row" }, [
      el(
        "select",
        {
          className: "ec-input",
          disabled: busy,
          "aria-label": "Tipo de receta en Eloísa",
          dataset: { prSelect: "type" },
          onChange: (/** @type {{ target?: { value?: string } }} */ e) => {
            onChangeTipoReceta(Number(e?.target?.value) || 2);
          },
        },
        recipeTypes.map((t) =>
          el("option", {
            value: String(t.id),
            selected: selectedTipoReceta === t.id,
            text: t.label,
          })
        )
      ),
      el("label", { className: "ec-check-row" }, [
        el("input", {
          type: "checkbox",
          checked: esExterna,
          disabled: busy,
          dataset: { prInput: "external" },
          onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
            onToggleExternal(Boolean(e?.target?.checked));
          },
        }),
        el("span", { text: "Receta externa" }),
      ]),
    ]),
    el("label", { className: "ec-check-row" }, [
      el("input", {
        type: "checkbox",
        checked: confirmed,
        disabled: busy,
        dataset: { prInput: "confirm-emit" },
        onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
          onToggleConfirm(Boolean(e?.target?.checked));
        },
      }),
      el("span", { text: "Confirmo fármacos, dosis y vigencia a emitir en Eloísa." }),
    ]),
    el("div", { className: "ec-actions-row" }, [
      el("button", {
        className: "pdf-btn primary",
        type: "button",
        disabled: busy || !confirmed,
        dataset: { prAction: "emit" },
        text: busy ? "Validando y emitiendo…" : "Emitir receta en Eloísa",
        onClick: onEmit,
      }),
    ]),
  ]);
}
