// @ts-check
/**
 * Internal Control Order (`OrdenAtencionInterna`) & Encounter Close Modal.
 *
 * Clinical safety guarantees:
 *  - Strictly restricted to the logged-in clinician's own open encounters (`Estado === 1`).
 *  - Reads fresh live attention + `RecuperarAtencion` before every workflow.
 *  - Supports create (`POST`), edit (`PUT` with `TimeStamp`), and delete (`DELETE`) of internal control orders.
 *  - Requires explicit double-confirmation checkbox before invoking encounter close.
 *  - Never spoofs Eloísa headers; if the portal requires UI close, preserves saved state and focuses Eloísa.
 */
import { el, createModalShell } from "./dom.js";
import {
  CONTROL_INTERVAL_UNITS,
  CONTROL_INTERVAL_PRESETS,
  CONTROL_MOTIVO_PRESETS,
  computeSuggestedControlDate,
  formatControlDateDisplay,
  formatControlIntervalLabel,
  summarizeCloseChecklist,
} from "../lib/clinical/encounter-control.js";
import {
  normalizeRayenActivityCatalog,
  normalizeLiveActivity,
  normalizeLiveDiagnosis,
  summarizeActivityAndGesChecks,
} from "../lib/clinical/activity-ges.js";
import {
  buildActivitySection,
  buildDiagnosesGesSection,
} from "./encounter-activity-ges-section.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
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
 * @typedef {{
 *   ok?: boolean,
 *   code?: string,
 *   error?: string,
 *   record?: Record<string, unknown>,
 *   attentionOrders?: LiveControlOrder[],
 *   diagnoses?: unknown[],
 *   activities?: unknown[],
 *   diagnosesCount?: number,
 *   prescriptionsCount?: number,
 *   activitiesCount?: number,
 *   order?: LiveControlOrder,
 *   activity?: unknown,
 *   diagnosis?: unknown,
 *   created?: boolean,
 *   deletedId?: number,
 *   closed?: boolean,
 *   savedAttention?: boolean,
 *   requiresEloisaUiClose?: boolean,
 * }} EncounterBridgeResponse
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge: (msg: Record<string, unknown>) => Promise<EncounterBridgeResponse | null | undefined>,
 *   onAttentionMutated?: (payload: { att: Attention | null, closed?: boolean }) => void,
 *   onFocusEloisaTab?: () => void,
 *   onSessionLost?: (msg?: string) => void,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createEncounterControlModal({
  modalEl,
  clinical,
  callBridge,
  onAttentionMutated = () => {},
  onFocusEloisaTab = () => {},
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
  /** @type {Record<string, unknown> | null} */
  let liveRecord = null;
  /** @type {LiveControlOrder[]} */
  let orders = [];
  /** @type {import("../lib/clinical/activity-ges.js").LiveAttentionDiagnosis[]} */
  let diagnoses = [];
  /** @type {import("../lib/clinical/activity-ges.js").LiveAttentionActivity[]} */
  let activities = [];
  /** @type {import("../lib/clinical/activity-ges.js").RayenActivityOption[]} */
  let activityCatalog = [];
  let selectedActivityId = 0;
  let diagnosesCount = 0;
  let prescriptionsCount = 0;
  let activitiesCount = 0;

  // OA editor state
  /** @type {LiveControlOrder | null} */
  let editingOrder = null;
  let amount = 3;
  let idIntervalo = 2; // 2 = months
  let motivo = "Control crónico";
  let prioridadAlta = false;

  // Close workflow state
  let closeConfirmed = false;
  let requiresEloisaUiClose = false;
  let loading = false;
  let busy = false;
  let errorMsg = "";
  let noticeMsg = "";

  function resetFormToNew() {
    editingOrder = null;
    amount = 3;
    idIntervalo = 2;
    motivo = "Control crónico";
    prioridadAlta = false;
  }

  /** @param {LiveControlOrder} order */
  function startEditOrder(order) {
    editingOrder = order;
    amount = Math.max(1, Number(order.cuantosDiasMas || 1));
    idIntervalo = Number(order.idIntervalo) === 2 ? 2 : 0;
    motivo = order.motivo || "";
    prioridadAlta = Boolean(order.prioridadAlta);
    errorMsg = "";
    render();
  }

  async function loadLiveState() {
    if (!currentAtt) return;
    const seq = ++loadSeq;
    loading = true;
    errorMsg = "";
    requiresEloisaUiClose = false;
    render();
    try {
      const [res, catRes] = await Promise.all([
        callBridge({
          action: ACTIONS.FETCH_OPEN_ATTENTION_STATE,
          attentionId: currentAtt.id,
          idCita: currentAtt.idCita || 0,
        }),
        activityCatalog.length
          ? Promise.resolve(null)
          : callBridge({ action: ACTIONS.FETCH_ACTIVITY_CATALOG }).catch(() => null),
      ]);
      if (seq !== loadSeq) return;
      if (catRes && catRes.ok && Array.isArray(catRes.activities)) {
        activityCatalog = normalizeRayenActivityCatalog(catRes.activities);
      }
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo leer el estado actual de la atención abierta.";
        liveRecord = null;
      } else {
        liveRecord = res.record || null;
        orders = Array.isArray(res.attentionOrders) ? res.attentionOrders : [];
        const catalogById = new Map(activityCatalog.map((a) => [a.id, a]));
        diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
          .map((d) => normalizeLiveDiagnosis(d))
          .filter((d) => d !== null);
        activities = (Array.isArray(res.activities) ? res.activities : [])
          .map((a) => normalizeLiveActivity(a, catalogById))
          .filter((a) => a !== null);
        diagnosesCount = Math.max(diagnoses.length, Number(res.diagnosesCount || 0));
        prescriptionsCount = Number(res.prescriptionsCount || 0);
        activitiesCount = Math.max(activities.length, Number(res.activitiesCount || 0));
      }
    } catch {
      if (seq !== loadSeq) return;
      errorMsg = "Error al consultar la atención abierta en Eloísa.";
    } finally {
      if (seq === loadSeq) {
        loading = false;
        render();
      }
    }
  }

  /** @param {import("../lib/clinical/activity-ges.js").RayenActivityOption} act */
  async function handleRegisterActivity(act) {
    if (!currentAtt || !act || busy) return;
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.REGISTER_ATTENTION_ACTIVITY,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita || 0,
        activity: act,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo registrar la actividad en Eloísa.";
        return;
      }
      noticeMsg = `Actividad registrada: ${act.name}.`;
      showToast(`Actividad registrada (${act.name})`);
      onAttentionMutated({ att: currentAtt, closed: false });
      await loadLiveState();
    } finally {
      busy = false;
      render();
    }
  }

  /**
   * @param {import("../lib/clinical/activity-ges.js").LiveAttentionDiagnosis} dx
   * @param {Partial<{ esPrincipal: boolean, esAuge: boolean, notifGes: boolean, estadoDiagnostico: number }>} patch
   */
  async function handleUpdateDiagnosis(dx, patch) {
    if (!currentAtt || !dx || busy) return;
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.UPDATE_ATTENTION_DIAGNOSIS,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita || 0,
        diagnosis: dx,
        patch,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo actualizar el diagnóstico en Eloísa.";
        return;
      }
      noticeMsg = `Diagnóstico actualizado: ${dx.nombre}.`;
      showToast("Diagnóstico actualizado en Eloísa");
      onAttentionMutated({ att: currentAtt, closed: false });
      await loadLiveState();
    } finally {
      busy = false;
      render();
    }
  }

  async function handleSaveOrder() {
    if (busy || !currentAtt || !liveRecord) return;
    const cleanMotivo = motivo.trim();
    if (!cleanMotivo) {
      errorMsg = "Ingresa el motivo del control interno.";
      render();
      return;
    }
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.SAVE_ORDEN_ATENCION_INTERNA,
        attentionId: Number(liveRecord.id || currentAtt.id),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        oaId: editingOrder ? editingOrder.id : 0,
        timeStamp: editingOrder ? editingOrder.timeStamp : "",
        fechaEmision: editingOrder ? editingOrder.fechaEmision : "",
        cuantosDiasMas: amount,
        idIntervalo,
        motivo: cleanMotivo,
        prioridadAlta,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo guardar la orden de control interno.";
      } else {
        const verb = res.created ? "Orden de control emitida en Eloísa" : "Orden de control actualizada";
        noticeMsg = verb;
        showToast(verb);
        resetFormToNew();
        onAttentionMutated({ att: currentAtt, closed: false });
        await loadLiveState();
      }
    } finally {
      busy = false;
      render();
    }
  }

  /** @param {LiveControlOrder} order */
  async function handleDeleteOrder(order) {
    if (busy || !currentAtt || !liveRecord || !(order.id > 0)) return;
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_ORDEN_ATENCION_INTERNA,
        attentionId: Number(liveRecord.id || currentAtt.id),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        oaId: order.id,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo eliminar la orden de control.";
      } else {
        if (editingOrder?.id === order.id) resetFormToNew();
        noticeMsg = "Orden de control eliminada.";
        showToast("Orden de control eliminada");
        onAttentionMutated({ att: currentAtt, closed: false });
        await loadLiveState();
      }
    } finally {
      busy = false;
      render();
    }
  }

  async function handleCloseAttention() {
    if (busy || !currentAtt || !liveRecord || !closeConfirmed) return;
    busy = true;
    errorMsg = "";
    noticeMsg = "";
    requiresEloisaUiClose = false;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CLOSE_OPEN_ATTENTION,
        attentionId: Number(liveRecord.id || currentAtt.id),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        confirmed: true,
      });
      if (!res || !res.ok) {
        if (clinical.isSessionLost(res)) {
          close();
          onSessionLost(res?.error);
          return;
        }
        errorMsg = res?.error || "No se pudo cerrar la atención en Eloísa.";
      } else if (res.closed) {
        showToast("Atención cerrada en Eloísa");
        const closedAtt = currentAtt;
        close();
        onAttentionMutated({ att: closedAtt, closed: true });
      } else if (res.requiresEloisaUiClose) {
        requiresEloisaUiClose = true;
        noticeMsg =
          res.error ||
          "Atención guardada en Eloísa. Completa el cierre desde el botón oficial en la pestaña de Eloísa.";
        onAttentionMutated({ att: currentAtt, closed: false });
      }
    } finally {
      busy = false;
      render();
    }
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const patientText = [
      currentAtt?.patientName,
      currentAtt?.rutFormatted || (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : ""),
    ]
      .filter(Boolean)
      .join(" · ");
    const suggestedPreview = formatControlDateDisplay(
      computeSuggestedControlDate(new Date(), amount, idIntervalo)
    );
    const checklist = summarizeCloseChecklist({
      motivoConsulta: String(liveRecord?.motivoConsulta || ""),
      historiaEnfermedad: String(liveRecord?.historiaEnfermedad || ""),
      diagnosesCount,
      prescriptionsCount,
      attentionOrdersCount: orders.length,
      activitiesCount,
    });

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { ecClose: "1" },
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: close,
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
        onClick: () => void loadLiveState(),
      }),
    ]);

    const bodyChildren = [];
    if (errorMsg) {
      bodyChildren.push(el("div", { className: "ec-banner is-error", role: "alert", text: errorMsg }));
    }
    if (noticeMsg) {
      bodyChildren.push(
        el("div", { className: `ec-banner ${requiresEloisaUiClose ? "is-warn" : "is-ok"}`, role: "status" }, [
          el("span", { text: noticeMsg }),
          requiresEloisaUiClose &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              dataset: { ecFocusEloisa: "1" },
              text: "Ir a Eloísa",
              onClick: () => onFocusEloisaTab(),
            }),
        ])
      );
    }

    if (loading && !liveRecord) {
      bodyChildren.push(
        el("p", { className: "ur-empty", text: "Leyendo atención abierta desde Eloísa…" })
      );
    } else if (liveRecord) {
      const actGesCheck = summarizeActivityAndGesChecks({ activities, diagnoses });
      bodyChildren.push(
        buildActivitySection({
          activities,
          catalog: activityCatalog,
          selectedActivityId,
          busy,
          onSelectActivityId: (id) => {
            selectedActivityId = id;
          },
          onRegisterActivity: (act) => void handleRegisterActivity(act),
        }),
        buildDiagnosesGesSection({
          diagnoses,
          busy,
          onUpdateDiagnosis: (dx, patch) => void handleUpdateDiagnosis(dx, patch),
        })
      );

      // Section 3: Internal Control Orders (OA)
      bodyChildren.push(
        el("section", { className: "order-card ec-card" }, [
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
                      onClick: () => startEditOrder(order),
                    }),
                    el("button", {
                      className: "syslab-mini-btn",
                      type: "button",
                      disabled: busy,
                      dataset: { ecOaAction: "delete", oaId: String(order.id) },
                      text: "Eliminar",
                      onClick: () => void handleDeleteOrder(order),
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
                  onClick: () => {
                    amount = preset.amount;
                    idIntervalo = preset.idIntervalo;
                    render();
                  },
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
                  if (n >= 1) amount = Math.min(3650, n);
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
                    idIntervalo = Number(e?.target?.value) === 2 ? 2 : 0;
                    render();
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
                  onClick: () => {
                    motivo = m;
                    render();
                  },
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
                motivo = String(e?.target?.value ?? "");
              },
            }),
            el("label", { className: "ec-check-row" }, [
              el("input", {
                type: "checkbox",
                checked: prioridadAlta,
                disabled: busy,
                dataset: { ecInput: "priority" },
                onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
                  prioridadAlta = Boolean(e?.target?.checked);
                  render();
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
                onClick: () => void handleSaveOrder(),
              }),
              editingOrder &&
                el("button", {
                  className: "pdf-btn",
                  type: "button",
                  disabled: busy,
                  text: "Cancelar edición",
                  onClick: () => {
                    resetFormToNew();
                    render();
                  },
                }),
            ]),
          ]),
        ])
      );

      // Section 2: Encounter Close with explicit double confirmation
      bodyChildren.push(
        el("section", { className: "order-card ec-card" }, [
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
          [...checklist.warnings, ...actGesCheck.warnings].length > 0 &&
            el(
              "div",
              { className: "ec-banner is-warn" },
              [...new Set([...checklist.warnings, ...actGesCheck.warnings])].map((w) => el("div", { text: w }))
            ),
          el("label", { className: "ec-check-row" }, [
            el("input", {
              type: "checkbox",
              checked: closeConfirmed,
              disabled: busy,
              dataset: { ecInput: "confirm-close" },
              onChange: (/** @type {{ target?: { checked?: boolean } }} */ e) => {
                closeConfirmed = Boolean(e?.target?.checked);
                render();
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
              onClick: () => void handleCloseAttention(),
            }),
          ]),
        ])
      );
    }

    modalEl.replaceChildren(header, el("div", { className: "order-modal-body" }, bodyChildren));
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  async function open(att, session = null) {
    if (!modalEl || !att) return;
    if (!clinical.canEditAttentionAnamnesis(att, session)) {
      showToast("Solo disponible en tus propias atenciones abiertas.");
      return;
    }
    currentAtt = att;
    currentSession = session;
    liveRecord = null;
    orders = [];
    diagnoses = [];
    activities = [];
    diagnosesCount = 0;
    prescriptionsCount = 0;
    activitiesCount = 0;
    closeConfirmed = false;
    requiresEloisaUiClose = false;
    errorMsg = "";
    noticeMsg = "";
    resetFormToNew();
    shell.show();
    render();
    await loadLiveState();
  }

  function close() {
    if (!shell.isOpen()) return;
    loadSeq += 1;
    busy = false;
    loading = false;
    closeConfirmed = false;
    shell.hide();
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
  };
}
