// @ts-check
/**
 * Smart Chronic Prescription Renewal & Expiry Alerts Modal.
 *
 * Clinical safety guarantees:
 *  - Shows historical chronic prescriptions & `TerminoVigencia` expiry alerts on any encounter.
 *  - Direct emission (`POST Farmacia/Recetas/`) and deletion (`DELETE Farmacia/Receta/<Id>/0`)
 *    are strictly restricted to the logged-in clinician's own open encounter (`canEmit === true`).
 *  - Shows an explicit Antes vs. Después diff for every adjusted drug and requires clinician
 *    confirmation before emitting.
 *  - Fail-closed formulary verification runs live against the hospital's `ArticuloValidado` catalog.
 */
import { el, createModalShell } from "./dom.js";
import {
  DEFAULT_RECIPE_TYPES,
  classifyRecipeExpiry,
  isChronicRecipeType,
  computePrescriptionTotals,
  diffRenewalItem,
} from "../lib/clinical/prescription-renewal.js";
import { formatControlDateDisplay } from "../lib/clinical/encounter-control.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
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
 * Deduplicates recent prescription lines by article ID (newest recipe wins).
 * @param {Array<Record<string, unknown>>} previousRecipes
 * @param {Map<number, string>} typeLabelById
 * @returns {EditableRenewalRow[]}
 */
export function buildRenewalRowsFromRecipes(previousRecipes, typeLabelById) {
  /** @type {EditableRenewalRow[]} */
  const rows = [];
  const seenKeys = new Set();

  const sorted = [...previousRecipes].sort((a, b) =>
    String(b.FechaGeneracion || "").localeCompare(String(a.FechaGeneracion || ""))
  );

  for (const rawRec of sorted) {
    const rec = asRec(rawRec);
    if (!rec || rec.EsBorrado) continue;
    const recId = Number(rec.Id || 0);
    const tipoId = Number(rec.IdTipoReceta || 0);
    const tipoLabel = typeLabelById.get(tipoId) || (tipoId === 2 ? "Crónica" : tipoId === 1 ? "Morbilidad" : `Tipo ${tipoId}`);
    const isChronic = isChronicRecipeType(tipoId, tipoLabel) && !rec.EsExterna;
    const terminoVigencia = String(rec.TerminoVigencia || "");
    const fechaDisplay = formatControlDateDisplay(String(rec.FechaGeneracion || ""));
    const prescs = Array.isArray(rec.Prescripciones) ? rec.Prescripciones : [];

    for (const rawP of prescs) {
      const p = asRec(rawP);
      if (!p || p.EsBorrado || p.SuspenderTratamiento) continue;
      const idArticulo = Number(p.IdArticulo || 0);
      const desc = String(p.DescripcionArticulo || "").trim();
      if (!desc) continue;
      const dedupeKey = idArticulo > 0 ? `art:${idArticulo}` : `desc:${desc.toUpperCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      /** @type {RenewalDrugItem} */
      const item = {
        key: dedupeKey,
        idArticulo,
        idArticuloGenerico: Number(p.IdArticuloGenerico || 0),
        idUnidadAdministracion: Number(p.IdUnidadAdministracion || 0),
        idDiagnostico: Number(p.IdDiagnostico || 0),
        descripcionArticulo: desc,
        dosisUnitaria: Math.max(0.25, Number(p.DosisUnitaria || 1)),
        intervalo: Math.max(1, Number(p.Intervalo || 24)),
        tipoUnidadIntervalo: Number(p.TipoUnidadIntervalo) === 4 ? 4 : 3,
        duracion: Math.max(1, Math.round(Number(p.Duracion || (isChronic ? 3 : 7)))),
        tipoUnidadDuracion: [4, 5, 6].includes(Number(p.TipoUnidadDuracion))
          ? Number(p.TipoUnidadDuracion)
          : isChronic
            ? 6
            : 4,
        observacion: String(p.Observacion || "").trim(),
        sourceRecetaId: recId,
        sourceTipoId: tipoId,
        sourceTipoLabel: tipoLabel,
        sourceTerminoVigencia: terminoVigencia,
        sourceFechaDisplay: fechaDisplay,
      };
      rows.push({
        key: dedupeKey,
        original: { ...item },
        edited: { ...item },
        isChronic,
        selected: false,
      });
    }
  }
  return rows;
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge: (msg: Record<string, unknown>) => Promise<Record<string, unknown> | null | undefined>,
 *   onAttentionMutated?: (payload: { att: Attention | null, closed?: boolean }) => void,
 *   onSessionLost?: (msg?: string) => void,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createPrescriptionRenewalModal({
  modalEl,
  clinical,
  callBridge,
  onAttentionMutated = () => {},
  onSessionLost = () => {},
  showToast = () => {},
}) {
  const { ACTIONS } = clinical;
  const shell = createModalShell(modalEl);

  let loadSeq = 0;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;

  let canEmit = false;
  /** @type {RecipeTypeOption[]} */
  let recipeTypes = [...DEFAULT_RECIPE_TYPES];
  /** @type {Array<Record<string, unknown>>} */
  let openRecipes = [];
  /** @type {Array<{ id: number, label: string }>} */
  let openDiagnoses = [];
  /** @type {EditableRenewalRow[]} */
  let rows = [];

  let onlyChronicFilter = false;
  let selectedTipoReceta = 2;
  let esExterna = false;
  let confirmed = false;

  let loading = false;
  let busy = false;
  let errorMsg = "";
  let noticeMsg = "";

  async function loadContext() {
    if (!currentAtt) return;
    const seq = ++loadSeq;
    loading = true;
    errorMsg = "";
    render();
    try {
      const prevRes = await callBridge({
        action: ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT,
        idUsuario: Number(currentAtt.idUsuario || 0),
        rutRaw: currentAtt.rutRaw || currentAtt.rutFormatted || "",
        patientName: currentAtt.patientName || "",
      });
      if (seq !== loadSeq) return;
      if (prevRes && clinical.isSessionLost(prevRes)) {
        close();
        onSessionLost(String(prevRes.error || ""));
        return;
      }
      const prevList = Array.isArray(prevRes?.recipes) ? prevRes.recipes : [];
      const recipeIds = prevList
        .map((r) => Number(asRec(r)?.idReceta ?? asRec(r)?.Id ?? 0))
        .filter((id) => id > 0);

      const ctx = await callBridge({
        action: ACTIONS.FETCH_RECIPE_RENEWAL_CONTEXT,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita || 0,
        recipeIds,
      });
      if (seq !== loadSeq) return;
      if (!ctx || !ctx.ok) {
        if (clinical.isSessionLost(ctx)) {
          close();
          onSessionLost(String(ctx?.error || ""));
          return;
        }
        errorMsg = String(ctx?.error || "No se pudieron cargar las recetas del paciente.");
        return;
      }

      const rawTypes = Array.isArray(ctx.recipeTypes) ? ctx.recipeTypes : [];
      recipeTypes = rawTypes.length
        ? rawTypes.map((t) => ({
            id: Number(asRec(t)?.id || 0),
            label: String(asRec(t)?.label || ""),
          }))
        : [...DEFAULT_RECIPE_TYPES];
      const typeMap = new Map(recipeTypes.map((t) => [t.id, t.label]));
      if (!typeMap.has(selectedTipoReceta)) {
        selectedTipoReceta = typeMap.has(2) ? 2 : recipeTypes[0]?.id || 2;
      }

      canEmit = Boolean(
        ctx.canEmit && clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
      );
      openRecipes = Array.isArray(ctx.openRecipes)
        ? /** @type {Array<Record<string, unknown>>} */ (ctx.openRecipes)
        : [];
      openDiagnoses = Array.isArray(ctx.openDiagnoses)
        ? /** @type {Array<{ id: number, label: string }>} */ (ctx.openDiagnoses)
        : [];
      const rawPrevRecipes = Array.isArray(ctx.previousRecipes)
        ? /** @type {Array<Record<string, unknown>>} */ (ctx.previousRecipes)
        : [];
      rows = buildRenewalRowsFromRecipes(rawPrevRecipes, typeMap);
      onlyChronicFilter = rows.some((r) => r.isChronic);
    } catch {
      if (seq !== loadSeq) return;
      errorMsg = "Error al consultar recetas previas en Eloísa.";
    } finally {
      if (seq === loadSeq) {
        loading = false;
        render();
      }
    }
  }

  async function handleEmitRecipe() {
    if (busy || !canEmit || !confirmed || !currentAtt) return;
    const selectedRows = rows.filter((r) => r.selected);
    if (!selectedRows.length) return;
    const chosenType = recipeTypes.find((t) => t.id === selectedTipoReceta);
    const periodicidad =
      !esExterna && isChronicRecipeType(selectedTipoReceta, chosenType?.label || "") ? 30 : 1;

    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_RENEWED_RECIPE,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita || 0,
        confirmed: true,
        idTipoReceta: selectedTipoReceta,
        esExterna,
        periodicidad,
        patientName: currentAtt.patientName || "",
        patientRut: String(currentAtt.rutRaw || "").replace(/[^0-9kK]/g, ""),
        defaultDiagnosticoId: openDiagnoses[0]?.id || 0,
        items: selectedRows.map((r) => r.edited),
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(String(res?.error || ""));
          return;
        }
        errorMsg = String(res?.error || "No se pudo emitir la receta en Eloísa.");
      } else {
        const msg = `Receta emitida en Eloísa (${selectedRows.length} fármaco${selectedRows.length === 1 ? "" : "s"})`;
        noticeMsg = msg;
        confirmed = false;
        for (const r of rows) r.selected = false;
        showToast(msg);
        onAttentionMutated({ att: currentAtt, closed: false });
        await loadContext();
      }
    } finally {
      busy = false;
      render();
    }
  }

  /** @param {number} recetaId */
  async function handleDeleteOpenRecipe(recetaId) {
    if (busy || !canEmit || !currentAtt || !(recetaId > 0)) return;
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_OPEN_RECIPE,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita || 0,
        recetaId,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(String(res?.error || ""));
          return;
        }
        errorMsg = String(res?.error || "No se pudo eliminar la receta.");
      } else {
        noticeMsg = "Receta eliminada de la atención abierta.";
        showToast("Receta eliminada");
        onAttentionMutated({ att: currentAtt, closed: false });
        await loadContext();
      }
    } finally {
      busy = false;
      render();
    }
  }

  /** @param {EditableRenewalRow} row @param {number} periodicidad */
  function buildDrugCard(row, periodicidad) {
    const expiry = classifyRecipeExpiry(row.original.sourceTerminoVigencia);
    const diff = diffRenewalItem(row.original, row.edited);
    const totals = computePrescriptionTotals({
      ...row.edited,
      periodicidad,
    });
    const expClass =
      expiry.tone === "expired" ? "is-error" : expiry.tone === "expiring" ? "is-warn" : expiry.tone === "active" ? "is-ok" : "";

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
              onChange: () => {
                row.selected = !row.selected;
                confirmed = false;
                render();
              },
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
                    confirmed = false;
                    render();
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
                      confirmed = false;
                      render();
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
                      confirmed = false;
                      render();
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
                      confirmed = false;
                      render();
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
                      confirmed = false;
                      render();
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

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const patientText = [
      currentAtt?.patientName,
      currentAtt?.rutFormatted || (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : ""),
    ]
      .filter(Boolean)
      .join(" · ");
    const visibleRows = onlyChronicFilter ? rows.filter((r) => r.isChronic) : rows;
    const selectedRows = rows.filter((r) => r.selected);
    const chosenType = recipeTypes.find((t) => t.id === selectedTipoReceta);
    const periodicidad =
      !esExterna && isChronicRecipeType(selectedTipoReceta, chosenType?.label || "") ? 30 : 1;

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { prClose: "1" },
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: close,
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
        onClick: () => void loadContext(),
      }),
    ]);

    const bodyChildren = [];
    if (errorMsg) bodyChildren.push(el("div", { className: "ec-banner is-error", role: "alert", text: errorMsg }));
    if (noticeMsg) bodyChildren.push(el("div", { className: "ec-banner is-ok", role: "status", text: noticeMsg }));
    if (!loading && !canEmit) {
      bodyChildren.push(
        el("div", {
          className: "ec-banner is-warn",
          text: "Vista de vigencia (solo lectura). Para emitir o eliminar recetas abre una atención propia vigente.",
        })
      );
    }

    if (loading && !rows.length && !openRecipes.length) {
      bodyChildren.push(el("p", { className: "ur-empty", text: "Cargando vigencia de recetas desde Eloísa…" }));
    } else {
      // Open-attention recipes (with safe delete)
      if (openRecipes.length > 0) {
        bodyChildren.push(
          el("section", { className: "order-card ec-card" }, [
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
                      onClick: () => void handleDeleteOpenRecipe(rid),
                    }),
                ]);
              })
            ),
          ])
        );
      }

      // Historical chronic prescriptions + expiry alerts
      bodyChildren.push(
        el("section", { className: "order-card ec-card" }, [
          el("div", { className: "ec-card-head" }, [
            el("strong", { text: `Fármacos previos y vigencia (${visibleRows.length})` }),
            el("div", { className: "ec-oa-actions" }, [
              el("button", {
                className: `ec-chip${onlyChronicFilter ? " is-active" : ""}`,
                type: "button",
                dataset: { prFilter: "chronic" },
                text: onlyChronicFilter ? "Solo crónicos" : "Todos",
                onClick: () => {
                  onlyChronicFilter = !onlyChronicFilter;
                  render();
                },
              }),
              canEmit &&
                rows.some((r) => r.isChronic) &&
                el("button", {
                  className: "ec-chip",
                  type: "button",
                  disabled: busy,
                  dataset: { prAction: "select-chronic" },
                  text: "Seleccionar crónicos",
                  onClick: () => {
                    for (const r of rows) {
                      if (r.isChronic) r.selected = true;
                    }
                    confirmed = false;
                    render();
                  },
                }),
            ]),
          ]),
          visibleRows.length > 0
            ? el(
                "div",
                { className: "pr-drug-list" },
                visibleRows.map((row) => buildDrugCard(row, periodicidad))
              )
            : el("p", {
                className: "ur-empty",
                text: onlyChronicFilter
                  ? "Sin fármacos crónicos previos registrados. Cambia el filtro a «Todos» para revisar morbilidad."
                  : "Sin recetas previas estructuradas para este paciente.",
              }),
        ])
      );

      // Direct emission panel with Antes vs Después diff & double confirmation
      if (canEmit && selectedRows.length > 0) {
        bodyChildren.push(
          el("section", { className: "order-card ec-card", dataset: { prEmitPanel: "1" } }, [
            el("div", { className: "ec-card-head" }, [
              el("strong", { text: `Vista previa Antes → Después (${selectedRows.length})` }),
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
                      ? `Antes: ${diff.beforeText} → Ahora: ${diff.afterText}`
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
                    selectedTipoReceta = Number(e?.target?.value) || 2;
                    confirmed = false;
                    render();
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
                    esExterna = Boolean(e?.target?.checked);
                    confirmed = false;
                    render();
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
                  confirmed = Boolean(e?.target?.checked);
                  render();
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
                onClick: () => void handleEmitRecipe(),
              }),
            ]),
          ])
        );
      }
    }

    modalEl.replaceChildren(header, el("div", { className: "order-modal-body" }, bodyChildren));
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  async function open(att, session = null) {
    if (!modalEl || !att) return;
    currentAtt = att;
    currentSession = session;
    canEmit = false;
    openRecipes = [];
    openDiagnoses = [];
    rows = [];
    esExterna = false;
    confirmed = false;
    errorMsg = "";
    noticeMsg = "";
    shell.show();
    render();
    await loadContext();
  }

  function close() {
    if (!shell.isOpen()) return;
    loadSeq += 1;
    busy = false;
    loading = false;
    confirmed = false;
    shell.hide();
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
  };
}
