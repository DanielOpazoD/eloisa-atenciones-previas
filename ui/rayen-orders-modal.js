// @ts-check
/**
 * Unified Direct Rayen Orders Modal (Internal Lab + Procedures / Endoscopy EDA / Imaging OAP).
 *
 * Clinical safety guarantees:
 *  - Strictly restricted to the logged-in clinician's own open encounters (`Estado === 1`).
 *  - Fetches recent Lab & Imaging/PDI histories to warn before duplicating recent orders.
 *  - Queries `PdiEstablecimientoOrigen` -> `DestinoOAP` per procedure and prominently surfaces
 *    `RequiereASA` + endoscopic/contrast informed consent reminders.
 *  - Supports 2-step confirmed `DELETE` on already-emitted Lab & OAP orders.
 */
import { el, createModalShell } from "./dom.js";
import { svgIcon } from "./icons.js";
import {
  OAP_TEST_TYPES,
  normalizeRayenLabGroups,
  normalizeLabExams,
  normalizeExamHistory,
  normalizeExistingLabOrder,
  buildCreateLabOrderPayload,
  normalizeOapSections,
  normalizeOapExams,
  normalizeOapDestinations,
  normalizeExistingOapOrder,
  buildCreateOapOrderPayload,
} from "../lib/clinical/rayen-lab-oap.js";
import { buildSicFundamentosDraft } from "../lib/clinical/sic-interconsult.js";
import { normalizeLiveDiagnosis } from "../lib/clinical/activity-ges.js";
import { buildLabOrdersSection, buildOapOrdersSection } from "./rayen-orders-sections.js";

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
 */

/** @param {Date} [d] */
function formatWireNow(d = new Date()) {
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge: (msg: Record<string, unknown>) => Promise<RayenOrdersBridgeResponse | null | undefined>,
 *   onPolishFundamentos?: ((opts: { att: Attention, examName: string, draft: string }) => Promise<{ ok: boolean, text?: string, error?: string }>) | null,
 *   onAttentionMutated?: (payload: { att: Attention | null }) => void,
 *   onSessionLost?: (msg?: string) => void,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createRayenOrdersModal({
  modalEl,
  clinical,
  callBridge,
  onPolishFundamentos = null,
  onAttentionMutated = () => {},
  onSessionLost = () => {},
  showToast = () => {},
}) {
  const { ACTIONS } = clinical;
  const shell = createModalShell(modalEl);

  /** @type {RayenOrdersTab} */
  let activeTab = "lab";
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {Record<string, unknown> | null} */
  let liveRecord = null;
  /** @type {LiveAttentionDiagnosis[]} */
  let diagnoses = [];

  // Lab tab state
  let labLoaded = false;
  let labLoading = false;
  let labLoadingExams = false;
  /** @type {LabGroupOption[]} */
  let labGroups = [];
  let activeLabGroupId = 0;
  /** @type {LabExamOption[]} */
  let labExamsInGroup = [];
  /** @type {Map<number, LabExamOption>} */
  const selectedLabExams = new Map();
  /** @type {LiveLabOrderItem[]} */
  let existingLabOrders = [];
  /** @type {ExamHistoryItem[]} */
  let labHistory = [];
  let labSearch = "";
  let labObservaciones = "";
  let labUrgente = false;

  // OAP tab state
  let oapLoaded = false;
  let oapLoading = false;
  let oapLoadingExams = false;
  let oapLoadingDest = false;
  let activeTestType = 1; // Default: Endoscopía (EDA)
  /** @type {OapSectionOption[]} */
  let oapSections = [];
  let activeSectionId = 0;
  /** @type {OapExamOption[]} */
  let oapExams = [];
  /** @type {OapExamOption | null} */
  let selectedOapExam = null;
  /** @type {OapDestinationOption[]} */
  let oapDestinations = [];
  let selectedOapDestId = 0;
  /** @type {LiveOapOrderItem[]} */
  let existingOapOrders = [];
  /** @type {ExamHistoryItem[]} */
  let oapHistory = [];
  let oapSearch = "";
  let oapPrioridad = 2;
  let oapFundamentos = "";
  let oapFundamentosDirty = false;
  let oapPolishingAi = false;
  let oapDestSeq = 0;

  let submitting = false;
  let confirmDeleteId = 0;
  let deletingId = 0;
  let errorMsg = "";
  let statusMsg = "";
  let statusTone = "info";

  function rebuildOapDraft() {
    if (!currentAtt) return;
    const attExam = Array.isArray(currentAtt.examenesFisicos)
      ? currentAtt.examenesFisicos.map((e) => e.text).filter(Boolean).join("; ")
      : "";
    oapFundamentos = buildSicFundamentosDraft({
      anamnesis: String(liveRecord?.anamnesis || currentAtt.anamnesis || ""),
      examenFisico: String(liveRecord?.examenFisico || attExam),
      diagnoses: diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      specialtyName: selectedOapExam?.nombre || "",
      ageLabel: currentAtt.ageText || "",
    });
    oapFundamentosDirty = false;
  }

  /** @param {number} groupId */
  async function loadLabGroupExams(groupId) {
    activeLabGroupId = groupId;
    labLoadingExams = true;
    labExamsInGroup = [];
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_LAB_GROUP_EXAMS,
        groupId,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo cargar los exámenes del grupo.";
      } else {
        labExamsInGroup = normalizeLabExams(res.exams);
      }
    } finally {
      labLoadingExams = false;
      render();
    }
  }

  async function loadLabContext() {
    if (!currentAtt) return;
    labLoading = true;
    errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_LAB_CONTEXT,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita,
        idUsuario: currentAtt.idUsuario,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo cargar laboratorio interno desde Eloísa.";
        labLoading = false;
        render();
        return;
      }
      liveRecord = res.record || liveRecord;
      diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
        .map((d) => normalizeLiveDiagnosis(d))
        .filter(/** @returns {d is LiveAttentionDiagnosis} */ (d) => Boolean(d));
      labGroups = normalizeRayenLabGroups(res.groups);
      existingLabOrders = (Array.isArray(res.existingLabOrders) ? res.existingLabOrders : [])
        .map((o) => normalizeExistingLabOrder(o))
        .filter(/** @returns {o is LiveLabOrderItem} */ (o) => Boolean(o));
      labHistory = normalizeExamHistory(res.history);
      labLoaded = true;
      labLoading = false;
      render();
      if (labGroups.length > 0 && activeLabGroupId <= 0) {
        void loadLabGroupExams(labGroups[0].id);
      }
    } catch (err) {
      if (!shell.isOpen()) return;
      labLoading = false;
      errorMsg = err instanceof Error ? err.message : "Error cargando laboratorio interno.";
      render();
    }
  }

  /** @param {number} sectionId @param {number} testType */
  async function loadOapExams(sectionId, testType) {
    oapLoadingExams = true;
    oapExams = [];
    selectedOapExam = null;
    oapDestinations = [];
    selectedOapDestId = 0;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_EXAMS,
        sectionId,
        testType,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo cargar el catálogo de procedimientos.";
      } else {
        oapExams = normalizeOapExams(res.exams);
      }
    } finally {
      oapLoadingExams = false;
      render();
    }
  }

  /** @param {OapExamOption} exam */
  async function loadOapDestinoForExam(exam) {
    selectedOapExam = exam;
    oapDestinations = [];
    selectedOapDestId = 0;
    if (!oapFundamentosDirty) rebuildOapDraft();
    const seq = ++oapDestSeq;
    oapLoadingDest = true;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_DESTINO,
        pruebaId: exam.id,
      });
      if (seq !== oapDestSeq || !shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo consultar destino OAP.";
      } else {
        oapDestinations = normalizeOapDestinations(res.destinations);
        selectedOapDestId = oapDestinations[0]?.id || 0;
      }
    } finally {
      if (seq === oapDestSeq) {
        oapLoadingDest = false;
        render();
      }
    }
  }

  async function loadOapContext() {
    if (!currentAtt) return;
    oapLoading = true;
    errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_CONTEXT,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita,
        idUsuario: currentAtt.idUsuario,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo cargar procedimientos/imágenes desde Eloísa.";
        oapLoading = false;
        render();
        return;
      }
      liveRecord = res.record || liveRecord;
      diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
        .map((d) => normalizeLiveDiagnosis(d))
        .filter(/** @returns {d is LiveAttentionDiagnosis} */ (d) => Boolean(d));
      oapSections = normalizeOapSections(res.sections);
      existingOapOrders = (Array.isArray(res.existingOapOrders) ? res.existingOapOrders : [])
        .map((o) => normalizeExistingOapOrder(o))
        .filter(/** @returns {o is LiveOapOrderItem} */ (o) => Boolean(o));
      oapHistory = normalizeExamHistory(res.history);
      if (!oapFundamentosDirty) rebuildOapDraft();
      oapLoaded = true;
      oapLoading = false;
      render();

      const typeMeta = OAP_TEST_TYPES.find((t) => t.id === activeTestType) || OAP_TEST_TYPES[0];
      if (!typeMeta.usesSections) {
        void loadOapExams(-1, activeTestType);
      } else {
        const firstSec = oapSections.find((s) => s.tipoDePrueba === activeTestType);
        if (firstSec) {
          activeSectionId = firstSec.id;
          void loadOapExams(firstSec.id, activeTestType);
        }
      }
    } catch (err) {
      if (!shell.isOpen()) return;
      oapLoading = false;
      errorMsg = err instanceof Error ? err.message : "Error cargando procedimientos/imágenes.";
      render();
    }
  }

  async function handleEmitLabOrder() {
    if (!currentAtt || !liveRecord || submitting || selectedLabExams.size === 0) return;
    const principal = diagnoses.find((d) => d.esPrincipal) || diagnoses[0] || null;
    const payload = buildCreateLabOrderPayload({
      idAtencion: Number(liveRecord.id || currentAtt.id || 0),
      idUsuario: Number(liveRecord.idUsuarioAps || currentAtt.idUsuario || 0),
      idFuncionario: Number(currentSession?.fnpId || liveRecord.idFuncionarioPrestador || 0),
      idInstrumento: 7,
      idNodoOrigen: Number(currentSession?.nodeId || liveRecord.idNodo || 0),
      diagnoses: diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      exams: [...selectedLabExams.values()],
      observacionesClinicas: labObservaciones,
      esUrgente: labUrgente,
      esGes: Boolean(principal?.esAuge),
      idProblemaSalud: principal?.esAuge ? principal.idProblemaSalud : null,
      fechaHora: formatWireNow(),
    });
    if (!payload) {
      errorMsg = "Selecciona al menos un examen y verifica que la atención tenga diagnóstico.";
      render();
      return;
    }
    submitting = true;
    errorMsg = "";
    statusMsg = "Emitiendo orden de laboratorio en Eloísa…";
    statusTone = "info";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_RAYEN_LAB_ORDER,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        payload,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "Eloísa rechazó la orden de laboratorio.";
        statusMsg = "";
      } else {
        const count = selectedLabExams.size;
        selectedLabExams.clear();
        labObservaciones = "";
        labUrgente = false;
        showToast(`Orden Lab emitida (${count} exámenes) en Eloísa`);
        onAttentionMutated({ att: currentAtt });
        await loadLabContext();
        statusTone = "ok";
        statusMsg = `Orden de laboratorio emitida (${count} exámenes).`;
      }
    } finally {
      submitting = false;
      render();
    }
  }

  /** @param {number} orderId */
  async function handleDeleteLabOrder(orderId) {
    if (!currentAtt || !liveRecord || deletingId > 0) return;
    deletingId = orderId;
    confirmDeleteId = 0;
    errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_RAYEN_LAB_ORDER,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        orderId,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo eliminar la orden de laboratorio.";
      } else {
        showToast("Orden de laboratorio eliminada en Eloísa");
        onAttentionMutated({ att: currentAtt });
        await loadLabContext();
      }
    } finally {
      deletingId = 0;
      render();
    }
  }

  async function handleEmitOapOrder() {
    if (!currentAtt || !liveRecord || submitting || !selectedOapExam) return;
    const dest =
      oapDestinations.find((d) => d.id === selectedOapDestId) || oapDestinations[0] || null;
    if (!dest) return;
    const principal = diagnoses.find((d) => d.esPrincipal) || diagnoses[0] || null;
    const payload = buildCreateOapOrderPayload({
      idAtencion: Number(liveRecord.id || currentAtt.id || 0),
      idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
      idUsuario: Number(liveRecord.idUsuarioAps || currentAtt.idUsuario || 0),
      idFuncionario: Number(currentSession?.fnpId || liveRecord.idFuncionarioPrestador || 0),
      idNodoOrigen: Number(currentSession?.nodeId || liveRecord.idNodo || 0),
      idSector: Number(principal?.idSector || liveRecord.idSector || 0),
      exam: selectedOapExam,
      destino: dest,
      diagnoses: diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      prioridad: oapPrioridad,
      fundamentosClinicos: oapFundamentos,
      esGes: Boolean(principal?.esAuge),
      idProblemaSalud: principal?.esAuge ? principal.idProblemaSalud : null,
      fechaHora: formatWireNow(),
    });
    if (!payload) {
      errorMsg = "Completa procedimiento, destino y fundamentos clínicos antes de emitir.";
      render();
      return;
    }
    const examName = selectedOapExam.nombre;
    submitting = true;
    errorMsg = "";
    statusMsg = "Emitiendo orden diagnóstica en Eloísa…";
    statusTone = "info";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_RAYEN_OAP_ORDER,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        payload,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "Eloísa rechazó la orden diagnóstica.";
        statusMsg = "";
      } else {
        selectedOapExam = null;
        oapDestinations = [];
        selectedOapDestId = 0;
        oapFundamentosDirty = false;
        showToast(`Orden emitida: ${examName}`);
        onAttentionMutated({ att: currentAtt });
        await loadOapContext();
        statusTone = "ok";
        statusMsg = `Orden diagnóstica emitida correctamente (${examName}).`;
      }
    } finally {
      submitting = false;
      render();
    }
  }

  /** @param {number} orderId */
  async function handleDeleteOapOrder(orderId) {
    if (!currentAtt || !liveRecord || deletingId > 0) return;
    deletingId = orderId;
    confirmDeleteId = 0;
    errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_RAYEN_OAP_ORDER,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        orderId,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo eliminar la orden diagnóstica.";
      } else {
        showToast("Orden diagnóstica eliminada en Eloísa");
        onAttentionMutated({ att: currentAtt });
        await loadOapContext();
      }
    } finally {
      deletingId = 0;
      render();
    }
  }

  async function handlePolishOapAi() {
    if (!currentAtt || !onPolishFundamentos || oapPolishingAi) return;
    oapPolishingAi = true;
    statusTone = "info";
    statusMsg = "Puliendo fundamentos con IA (0 PHI)…";
    render();
    try {
      const res = await onPolishFundamentos({
        att: currentAtt,
        examName: selectedOapExam?.nombre || "",
        draft: oapFundamentos,
      });
      if (!shell.isOpen()) return;
      if (!res?.ok || !res.text) {
        statusTone = "error";
        statusMsg = res?.error || "No se pudo pulir con IA.";
      } else {
        oapFundamentos = res.text.trim();
        oapFundamentosDirty = true;
        statusTone = "ok";
        statusMsg = "Fundamentos pulidos (0 PHI). Revisa antes de emitir.";
      }
    } finally {
      oapPolishingAi = false;
      render();
    }
  }

  /** @param {RayenOrdersTab} tab */
  function switchTab(tab) {
    activeTab = tab;
    confirmDeleteId = 0;
    errorMsg = "";
    statusMsg = "";
    render();
    if (tab === "lab" && !labLoaded && !labLoading) void loadLabContext();
    if (tab === "oap" && !oapLoaded && !oapLoading) void loadOapContext();
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    modalEl.textContent = "";

    const patientSub = [currentAtt?.patientName, currentAtt?.rutFormatted]
      .filter(Boolean)
      .join(" · ");
    const bar = el("div", { className: "order-modal-bar" }, [
      el("button", {
        type: "button",
        className: "pdf-btn back-nav-btn",
        title: "Volver (Esc)",
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: () => shell.hide(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Órdenes Rayen (Eloísa)" }),
        patientSub && el("span", { className: "order-modal-patient phi", text: patientSub }),
      ]),
      el("button", {
        type: "button",
        className: "pdf-btn",
        title: "Recargar catálogo desde Eloísa",
        "aria-label": "Recargar catálogo desde Eloísa",
        disabled: labLoading || oapLoading || submitting,
        icon: ["refresh", 12],
        onClick: () => {
          if (activeTab === "lab") void loadLabContext();
          else void loadOapContext();
        },
      }),
    ]);

    const body = el("div", { className: "order-modal-body ro-body" });
    body.appendChild(
      el("div", { className: "ro-tabs", role: "tablist" }, [
        el("button", {
          type: "button",
          role: "tab",
          className: `ro-tab${activeTab === "lab" ? " is-active" : ""}`,
          "aria-selected": activeTab === "lab" ? "true" : "false",
          iconText: ["flask", "Laboratorio interno", 12],
          onClick: () => switchTab("lab"),
        }),
        el("button", {
          type: "button",
          role: "tab",
          className: `ro-tab${activeTab === "oap" ? " is-active" : ""}`,
          "aria-selected": activeTab === "oap" ? "true" : "false",
          iconText: ["scan", "EDA / Imágenes / Proced.", 12],
          onClick: () => switchTab("oap"),
        }),
      ])
    );

    if (errorMsg) {
      body.appendChild(
        el("div", { className: "ro-alert is-error", role: "alert" }, [
          svgIcon("shield", 14),
          el("div", { className: "ro-alert-body", text: errorMsg }),
        ])
      );
    }
    if (statusMsg) {
      body.appendChild(
        el("div", { className: `ro-alert is-${statusTone}`, role: "status" }, [
          svgIcon(statusTone === "ok" ? "check" : "spark", 14),
          el("div", { className: "ro-alert-body", text: statusMsg }),
        ])
      );
    }

    const isLoadingTab = activeTab === "lab" ? labLoading : oapLoading;
    if (isLoadingTab) {
      body.appendChild(
        el("div", { className: "pdf-status" }, [
          el("span", { className: "spinner", "aria-hidden": "true" }),
          el("span", {
            text:
              activeTab === "lab"
                ? "Cargando grupos e historial de laboratorio desde Eloísa…"
                : "Cargando procedimientos, EDA, imágenes e historial desde Eloísa…",
          }),
        ])
      );
      modalEl.append(bar, body);
      return;
    }

    if (activeTab === "lab") {
      body.appendChild(
        buildLabOrdersSection({
          groups: labGroups,
          activeGroupId: activeLabGroupId,
          examsInGroup: labExamsInGroup,
          selectedExams: selectedLabExams,
          existingOrders: existingLabOrders,
          history: labHistory,
          diagnoses,
          searchQuery: labSearch,
          observaciones: labObservaciones,
          esUrgente: labUrgente,
          loadingExams: labLoadingExams,
          submitting,
          confirmDeleteId,
          deletingId,
          onSelectGroup: (gid) => void loadLabGroupExams(gid),
          onToggleExam: (ex) => {
            if (selectedLabExams.has(ex.id)) selectedLabExams.delete(ex.id);
            else selectedLabExams.set(ex.id, ex);
            render();
          },
          onSelectAllVisible: (exams) => {
            for (const ex of exams) selectedLabExams.set(ex.id, ex);
            render();
          },
          onClearSelection: () => {
            selectedLabExams.clear();
            render();
          },
          onSearchChange: (q) => { labSearch = q; },
          onObservacionesChange: (val) => { labObservaciones = val; },
          onUrgenteChange: (val) => { labUrgente = val; },
          onEmit: () => void handleEmitLabOrder(),
          onAskDelete: (id) => { confirmDeleteId = id; render(); },
          onConfirmDelete: (id) => void handleDeleteLabOrder(id),
          onCancelDelete: () => { confirmDeleteId = 0; render(); },
        })
      );
    } else {
      body.appendChild(
        buildOapOrdersSection({
          activeTestType,
          sections: oapSections,
          activeSectionId,
          exams: oapExams,
          selectedExam: selectedOapExam,
          destinations: oapDestinations,
          selectedDestinoId: selectedOapDestId,
          existingOrders: existingOapOrders,
          history: oapHistory,
          diagnoses,
          searchQuery: oapSearch,
          prioridad: oapPrioridad,
          fundamentos: oapFundamentos,
          loadingExams: oapLoadingExams,
          loadingDestino: oapLoadingDest,
          polishingAi: oapPolishingAi,
          submitting,
          confirmDeleteId,
          deletingId,
          canPolishAi: Boolean(onPolishFundamentos),
          onSelectTestType: (typeId) => {
            activeTestType = typeId;
            activeSectionId = 0;
            oapSearch = "";
            const meta = OAP_TEST_TYPES.find((t) => t.id === typeId);
            if (!meta?.usesSections) {
              void loadOapExams(-1, typeId);
            } else {
              const firstSec = oapSections.find((s) => s.tipoDePrueba === typeId);
              if (firstSec) {
                activeSectionId = firstSec.id;
                void loadOapExams(firstSec.id, typeId);
              } else {
                oapExams = [];
                render();
              }
            }
          },
          onSelectSection: (secId) => {
            activeSectionId = secId;
            if (secId > 0) void loadOapExams(secId, activeTestType);
            else { oapExams = []; render(); }
          },
          onSelectExam: (ex) => void loadOapDestinoForExam(ex),
          onSelectDestino: (did) => { selectedOapDestId = did; render(); },
          onSearchChange: (q) => { oapSearch = q; },
          onPrioridadChange: (p) => { oapPrioridad = p; },
          onFundamentosChange: (val) => {
            oapFundamentos = val;
            oapFundamentosDirty = true;
          },
          onRebuildDraft: () => { rebuildOapDraft(); render(); },
          onPolishAi: () => void handlePolishOapAi(),
          onEmit: () => void handleEmitOapOrder(),
          onAskDelete: (id) => { confirmDeleteId = id; render(); },
          onConfirmDelete: (id) => void handleDeleteOapOrder(id),
          onCancelDelete: () => { confirmDeleteId = 0; render(); },
        })
      );
    }

    modalEl.append(bar, body);
  }

  /** @param {RayenOrdersBridgeResponse | null | undefined} res */
  function guardSession(res) {
    if (!clinical.isSessionLost(res)) return false;
    shell.hide();
    onSessionLost(res?.error);
    return true;
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] @param {{ tab?: RayenOrdersTab }} [opts] */
  function open(att, session = null, opts = {}) {
    if (!att || !modalEl) return;
    currentAtt = att;
    currentSession = session;
    activeTab = opts?.tab === "oap" ? "oap" : "lab";
    liveRecord = null;
    diagnoses = [];
    labLoaded = false; oapLoaded = false;
    labGroups = []; activeLabGroupId = 0; labExamsInGroup = [];
    selectedLabExams.clear(); existingLabOrders = []; labHistory = [];
    labSearch = ""; labObservaciones = ""; labUrgente = false;
    oapSections = []; activeSectionId = 0; oapExams = [];
    selectedOapExam = null; oapDestinations = []; selectedOapDestId = 0;
    existingOapOrders = []; oapHistory = [];
    oapSearch = ""; oapPrioridad = 2; oapFundamentos = ""; oapFundamentosDirty = false;
    confirmDeleteId = 0; deletingId = 0; errorMsg = ""; statusMsg = "";
    shell.show();
    if (activeTab === "lab") void loadLabContext();
    else void loadOapContext();
  }

  return {
    open,
    close: () => shell.hide(),
    isOpen: () => shell.isOpen(),
  };
}
