// @ts-check
/**
 * State container and mutation/AI-draft action handlers for `ui/rayen-orders-modal.js`:
 *  - Lab order creation & 2-step confirmed deletion
 *  - OAP diagnostic/procedure order creation, deletion, deterministic draft builder, and AI polish
 */
import {
  buildCreateLabOrderPayload,
  buildCreateOapOrderPayload,
} from "../lib/clinical/rayen-lab-oap.js";
import { buildSicFundamentosDraft } from "../lib/clinical/sic-interconsult.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   LabGroupOption,
 *   LabExamOption,
 *   ExamHistoryItem,
 *   LiveLabOrderItem,
 *   OapSectionOption,
 *   OapExamOption,
 *   OapDestinationOption,
 *   LiveOapOrderItem,
 * } from "../lib/clinical/rayen-lab-oap.js"
 * @import { LiveAttentionDiagnosis } from "../lib/clinical/activity-ges.js"
 *
 * @typedef {"lab" | "oap"} RayenOrdersTab
 * @typedef {{
 *   ok?: boolean,
 *   code?: string,
 *   error?: string,
 *   record?: Record<string, unknown>,
 *   diagnoses?: unknown[],
 *   existingLabOrders?: unknown[],
 *   existingOapOrders?: unknown[],
 *   groups?: unknown[],
 *   sections?: unknown[],
 *   exams?: unknown[],
 *   destinations?: unknown[],
 *   history?: unknown[],
 *   order?: unknown,
 *   deletedId?: number,
 * }} RayenOrdersBridgeResponse
 * @typedef {ReturnType<typeof createInitialRayenOrdersUiState>} RayenOrdersUiState
 */

/** @param {Date} [d] */
function formatWireNow(d = new Date()) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Creates the mutable UI state container owned by `createRayenOrdersModal`. */
export function createInitialRayenOrdersUiState() {
  return {
    /** @type {RayenOrdersTab} */
    activeTab: "lab",
    /** @type {Attention | null} */
    currentAtt: null,
    /** @type {SanitizedSession | null} */
    currentSession: null,
    /** @type {Record<string, unknown> | null} */
    liveRecord: null,
    /** @type {LiveAttentionDiagnosis[]} */
    diagnoses: [],

    // Lab tab state
    labLoaded: false,
    labLoading: false,
    labLoadingExams: false,
    /** @type {LabGroupOption[]} */
    labGroups: [],
    activeLabGroupId: 0,
    /** @type {LabExamOption[]} */
    labExamsInGroup: [],
    /** @type {Map<number, LabExamOption>} */
    selectedLabExams: new Map(),
    /** @type {LiveLabOrderItem[]} */
    existingLabOrders: [],
    /** @type {ExamHistoryItem[]} */
    labHistory: [],
    labSearch: "",
    labObservaciones: "",
    labUrgente: false,

    // OAP tab state
    oapLoaded: false,
    oapLoading: false,
    oapLoadingExams: false,
    oapLoadingDest: false,
    activeTestType: 1, // Default: Endoscopía (EDA)
    /** @type {OapSectionOption[]} */
    oapSections: [],
    activeSectionId: 0,
    /** @type {OapExamOption[]} */
    oapExams: [],
    /** @type {OapExamOption | null} */
    selectedOapExam: null,
    /** @type {OapDestinationOption[]} */
    oapDestinations: [],
    selectedOapDestId: 0,
    /** @type {LiveOapOrderItem[]} */
    existingOapOrders: [],
    /** @type {ExamHistoryItem[]} */
    oapHistory: [],
    oapSearch: "",
    oapPrioridad: 2,
    oapFundamentos: "",
    oapFundamentosDirty: false,
    oapPolishingAi: false,
    oapDestSeq: 0,

    submitting: false,
    confirmDeleteId: 0,
    deletingId: 0,
    errorMsg: "",
    statusMsg: "",
    statusTone: "info",
  };
}

/**
 * Resets modal UI state for a newly opened attention and initial tab.
 *
 * @param {RayenOrdersUiState} ui
 * @param {Attention} att
 * @param {SanitizedSession | null} session
 * @param {RayenOrdersTab} tab
 */
export function resetRayenOrdersUiState(ui, att, session, tab) {
  ui.currentAtt = att;
  ui.currentSession = session;
  ui.activeTab = tab;
  ui.liveRecord = null;
  ui.diagnoses = [];
  ui.labLoaded = false;
  ui.oapLoaded = false;
  ui.labGroups = [];
  ui.activeLabGroupId = 0;
  ui.labExamsInGroup = [];
  ui.selectedLabExams.clear();
  ui.existingLabOrders = [];
  ui.labHistory = [];
  ui.labSearch = "";
  ui.labObservaciones = "";
  ui.labUrgente = false;
  ui.oapSections = [];
  ui.activeSectionId = 0;
  ui.oapExams = [];
  ui.selectedOapExam = null;
  ui.oapDestinations = [];
  ui.selectedOapDestId = 0;
  ui.existingOapOrders = [];
  ui.oapHistory = [];
  ui.oapSearch = "";
  ui.oapPrioridad = 2;
  ui.oapFundamentos = "";
  ui.oapFundamentosDirty = false;
  ui.confirmDeleteId = 0;
  ui.deletingId = 0;
  ui.errorMsg = "";
  ui.statusMsg = "";
}

/**
 * Creates submit, delete, deterministic draft, and AI polish handlers for `createRayenOrdersModal`.
 *
 * @param {{
 *   ui: RayenOrdersUiState,
 *   ACTIONS: typeof import("../lib/clinical/index.js").ACTIONS,
 *   callBridge: (msg: Record<string, unknown>) => Promise<RayenOrdersBridgeResponse | null | undefined>,
 *   guardSession: (res: RayenOrdersBridgeResponse | null | undefined) => boolean,
 *   isOpen: () => boolean,
 *   loadLabContext: () => Promise<void>,
 *   loadOapContext: () => Promise<void>,
 *   onPolishFundamentos: ((opts: { att: Attention, examName: string, draft: string }) => Promise<{ ok: boolean, text?: string, error?: string }>) | null,
 *   onAttentionMutated: (payload: { att: Attention | null }) => void,
 *   showToast: (msg: string) => void,
 *   render: () => void,
 * }} deps
 */
export function createRayenOrdersActions({
  ui,
  ACTIONS,
  callBridge,
  guardSession,
  isOpen,
  loadLabContext,
  loadOapContext,
  onPolishFundamentos,
  onAttentionMutated,
  showToast,
  render,
}) {
  function rebuildOapDraft() {
    if (!ui.currentAtt) return;
    const attExam = Array.isArray(ui.currentAtt.examenesFisicos)
      ? ui.currentAtt.examenesFisicos.map((e) => e.text).filter(Boolean).join("; ")
      : "";
    ui.oapFundamentos = buildSicFundamentosDraft({
      anamnesis: String(ui.liveRecord?.anamnesis || ui.currentAtt.anamnesis || ""),
      examenFisico: String(ui.liveRecord?.examenFisico || attExam),
      diagnoses: ui.diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      specialtyName: ui.selectedOapExam?.nombre || "",
      ageLabel: ui.currentAtt.ageText || "",
    });
    ui.oapFundamentosDirty = false;
  }

  async function handleEmitLabOrder() {
    if (!ui.currentAtt || !ui.liveRecord || ui.submitting || ui.selectedLabExams.size === 0) return;
    const principal = ui.diagnoses.find((d) => d.esPrincipal) || ui.diagnoses[0] || null;
    const payload = buildCreateLabOrderPayload({
      idAtencion: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
      idUsuario: Number(ui.liveRecord.idUsuarioAps || ui.currentAtt.idUsuario || 0),
      idFuncionario: Number(ui.currentSession?.fnpId || ui.liveRecord.idFuncionarioPrestador || 0),
      idInstrumento: 7,
      idNodoOrigen: Number(ui.currentSession?.nodeId || ui.liveRecord.idNodo || 0),
      diagnoses: ui.diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      exams: [...ui.selectedLabExams.values()],
      observacionesClinicas: ui.labObservaciones,
      esUrgente: ui.labUrgente,
      esGes: Boolean(principal?.esAuge),
      idProblemaSalud: principal?.esAuge ? principal.idProblemaSalud : null,
      fechaHora: formatWireNow(),
    });
    if (!payload) {
      ui.errorMsg = "Selecciona al menos un examen y verifica que la atención tenga diagnóstico.";
      render();
      return;
    }
    ui.submitting = true;
    ui.errorMsg = "";
    ui.statusMsg = "Emitiendo orden de laboratorio en Eloísa…";
    ui.statusTone = "info";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_RAYEN_LAB_ORDER,
        attentionId: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
        idCita: Number(ui.liveRecord.idCita || ui.currentAtt.idCita || 0),
        payload,
      });
      if (!isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "Eloísa rechazó la orden de laboratorio.";
        ui.statusMsg = "";
      } else {
        const count = ui.selectedLabExams.size;
        ui.selectedLabExams.clear();
        ui.labObservaciones = "";
        ui.labUrgente = false;
        showToast(`Orden Lab emitida (${count} exámenes) en Eloísa`);
        onAttentionMutated({ att: ui.currentAtt });
        await loadLabContext();
        ui.statusTone = "ok";
        ui.statusMsg = `Orden de laboratorio emitida (${count} exámenes).`;
      }
    } finally {
      ui.submitting = false;
      render();
    }
  }

  /** @param {number} orderId */
  async function handleDeleteLabOrder(orderId) {
    if (!ui.currentAtt || !ui.liveRecord || ui.deletingId > 0) return;
    ui.deletingId = orderId;
    ui.confirmDeleteId = 0;
    ui.errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_RAYEN_LAB_ORDER,
        attentionId: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
        idCita: Number(ui.liveRecord.idCita || ui.currentAtt.idCita || 0),
        orderId,
      });
      if (!isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo eliminar la orden de laboratorio.";
      } else {
        showToast("Orden de laboratorio eliminada en Eloísa");
        onAttentionMutated({ att: ui.currentAtt });
        await loadLabContext();
      }
    } finally {
      ui.deletingId = 0;
      render();
    }
  }

  async function handleEmitOapOrder() {
    if (!ui.currentAtt || !ui.liveRecord || ui.submitting || !ui.selectedOapExam) return;
    const dest =
      ui.oapDestinations.find((d) => d.id === ui.selectedOapDestId) || ui.oapDestinations[0] || null;
    if (!dest) return;
    const principal = ui.diagnoses.find((d) => d.esPrincipal) || ui.diagnoses[0] || null;
    const payload = buildCreateOapOrderPayload({
      idAtencion: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
      idCita: Number(ui.liveRecord.idCita || ui.currentAtt.idCita || 0),
      idUsuario: Number(ui.liveRecord.idUsuarioAps || ui.currentAtt.idUsuario || 0),
      idFuncionario: Number(ui.currentSession?.fnpId || ui.liveRecord.idFuncionarioPrestador || 0),
      idNodoOrigen: Number(ui.currentSession?.nodeId || ui.liveRecord.idNodo || 0),
      idSector: Number(principal?.idSector || ui.liveRecord.idSector || 0),
      exam: ui.selectedOapExam,
      destino: dest,
      diagnoses: ui.diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      prioridad: ui.oapPrioridad,
      fundamentosClinicos: ui.oapFundamentos,
      esGes: Boolean(principal?.esAuge),
      idProblemaSalud: principal?.esAuge ? principal.idProblemaSalud : null,
      fechaHora: formatWireNow(),
    });
    if (!payload) {
      ui.errorMsg = "Completa procedimiento, destino y fundamentos clínicos antes de emitir.";
      render();
      return;
    }
    const examName = ui.selectedOapExam.nombre;
    ui.submitting = true;
    ui.errorMsg = "";
    ui.statusMsg = "Emitiendo orden diagnóstica en Eloísa…";
    ui.statusTone = "info";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_RAYEN_OAP_ORDER,
        attentionId: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
        idCita: Number(ui.liveRecord.idCita || ui.currentAtt.idCita || 0),
        payload,
      });
      if (!isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "Eloísa rechazó la orden diagnóstica.";
        ui.statusMsg = "";
      } else {
        ui.selectedOapExam = null;
        ui.oapDestinations = [];
        ui.selectedOapDestId = 0;
        ui.oapFundamentosDirty = false;
        showToast(`Orden emitida: ${examName}`);
        onAttentionMutated({ att: ui.currentAtt });
        await loadOapContext();
        ui.statusTone = "ok";
        ui.statusMsg = `Orden diagnóstica emitida correctamente (${examName}).`;
      }
    } finally {
      ui.submitting = false;
      render();
    }
  }

  /** @param {number} orderId */
  async function handleDeleteOapOrder(orderId) {
    if (!ui.currentAtt || !ui.liveRecord || ui.deletingId > 0) return;
    ui.deletingId = orderId;
    ui.confirmDeleteId = 0;
    ui.errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_RAYEN_OAP_ORDER,
        attentionId: Number(ui.liveRecord.id || ui.currentAtt.id || 0),
        idCita: Number(ui.liveRecord.idCita || ui.currentAtt.idCita || 0),
        orderId,
      });
      if (!isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo eliminar la orden diagnóstica.";
      } else {
        showToast("Orden diagnóstica eliminada en Eloísa");
        onAttentionMutated({ att: ui.currentAtt });
        await loadOapContext();
      }
    } finally {
      ui.deletingId = 0;
      render();
    }
  }

  async function handlePolishOapAi() {
    if (!ui.currentAtt || !onPolishFundamentos || ui.oapPolishingAi) return;
    ui.oapPolishingAi = true;
    ui.statusTone = "info";
    ui.statusMsg = "Puliendo fundamentos con IA (0 PHI)…";
    render();
    try {
      const res = await onPolishFundamentos({
        att: ui.currentAtt,
        examName: ui.selectedOapExam?.nombre || "",
        draft: ui.oapFundamentos,
      });
      if (!isOpen()) return;
      if (!res?.ok || !res.text) {
        ui.statusTone = "error";
        ui.statusMsg = res?.error || "No se pudo pulir con IA.";
      } else {
        ui.oapFundamentos = res.text.trim();
        ui.oapFundamentosDirty = true;
        ui.statusTone = "ok";
        ui.statusMsg = "Fundamentos pulidos (0 PHI). Revisa antes de emitir.";
      }
    } finally {
      ui.oapPolishingAi = false;
      render();
    }
  }

  return {
    rebuildOapDraft,
    handleEmitLabOrder,
    handleDeleteLabOrder,
    handleEmitOapOrder,
    handleDeleteOapOrder,
    handlePolishOapAi,
  };
}
