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
  computeSuggestedControlDate,
  formatControlDateDisplay,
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
import {
  buildEncounterControlHeader,
  buildEncounterStatusBanners,
  buildControlOrdersSection,
  buildEncounterCloseSection,
} from "./encounter-control-view.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { LiveControlOrder } from "./encounter-control-view.js"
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

    const header = buildEncounterControlHeader({
      patientText,
      loading,
      busy,
      onClose: close,
      onReload: () => void loadLiveState(),
    });

    const bodyChildren = buildEncounterStatusBanners({
      errorMsg,
      noticeMsg,
      requiresEloisaUiClose,
      onFocusEloisaTab,
    });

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
        }),
        buildControlOrdersSection({
          orders,
          editingOrder,
          amount,
          idIntervalo,
          motivo,
          prioridadAlta,
          suggestedPreview,
          busy,
          onStartEdit: startEditOrder,
          onDeleteOrder: (order) => void handleDeleteOrder(order),
          onSelectIntervalPreset: (nextAmount, nextUnit) => {
            amount = nextAmount;
            idIntervalo = nextUnit;
            render();
          },
          onInputAmount: (nextAmount) => {
            amount = nextAmount;
          },
          onChangeUnit: (nextUnit) => {
            idIntervalo = nextUnit;
            render();
          },
          onSelectMotivoPreset: (nextMotivo) => {
            motivo = nextMotivo;
            render();
          },
          onInputMotivo: (nextMotivo) => {
            motivo = nextMotivo;
          },
          onTogglePriority: (checked) => {
            prioridadAlta = checked;
            render();
          },
          onSaveOrder: () => void handleSaveOrder(),
          onCancelEdit: () => {
            resetFormToNew();
            render();
          },
        }),
        buildEncounterCloseSection({
          checklist,
          activitiesCount,
          actGesWarnings: actGesCheck.warnings,
          closeConfirmed,
          busy,
          onToggleConfirm: (checked) => {
            closeConfirmed = checked;
            render();
          },
          onCloseAttention: () => void handleCloseAttention(),
        })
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
