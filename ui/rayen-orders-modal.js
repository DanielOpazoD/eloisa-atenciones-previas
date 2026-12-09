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
  normalizeOapSections,
  normalizeOapExams,
  normalizeOapDestinations,
  normalizeExistingOapOrder,
} from "../lib/clinical/rayen-lab-oap.js";
import { normalizeLiveDiagnosis } from "../lib/clinical/activity-ges.js";
import { buildLabOrdersSection, buildOapOrdersSection } from "./rayen-orders-sections.js";
import {
  createInitialRayenOrdersUiState,
  resetRayenOrdersUiState,
  createRayenOrdersActions,
} from "./rayen-orders-actions.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   LiveLabOrderItem,
 *   OapExamOption,
 *   LiveOapOrderItem,
 * } from "../lib/clinical/rayen-lab-oap.js"
 * @import { LiveAttentionDiagnosis } from "../lib/clinical/activity-ges.js"
 * @import { RayenOrdersTab, RayenOrdersBridgeResponse } from "./rayen-orders-actions.js"
 */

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
  const ui = createInitialRayenOrdersUiState();

  /** @param {RayenOrdersBridgeResponse | null | undefined} res */
  function guardSession(res) {
    if (!clinical.isSessionLost(res)) return false;
    shell.hide();
    onSessionLost(res?.error);
    return true;
  }

  /** @param {number} groupId */
  async function loadLabGroupExams(groupId) {
    ui.activeLabGroupId = groupId;
    ui.labLoadingExams = true;
    ui.labExamsInGroup = [];
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_LAB_GROUP_EXAMS,
        groupId,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo cargar los exámenes del grupo.";
      } else {
        ui.labExamsInGroup = normalizeLabExams(res.exams);
      }
    } finally {
      ui.labLoadingExams = false;
      render();
    }
  }

  async function loadLabContext() {
    if (!ui.currentAtt) return;
    ui.labLoading = true;
    ui.errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_LAB_CONTEXT,
        attentionId: ui.currentAtt.id,
        idCita: ui.currentAtt.idCita,
        idUsuario: ui.currentAtt.idUsuario,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo cargar laboratorio interno desde Eloísa.";
        ui.labLoading = false;
        render();
        return;
      }
      ui.liveRecord = res.record || ui.liveRecord;
      ui.diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
        .map((d) => normalizeLiveDiagnosis(d))
        .filter(/** @returns {d is LiveAttentionDiagnosis} */ (d) => Boolean(d));
      ui.labGroups = normalizeRayenLabGroups(res.groups);
      ui.existingLabOrders = (Array.isArray(res.existingLabOrders) ? res.existingLabOrders : [])
        .map((o) => normalizeExistingLabOrder(o))
        .filter(/** @returns {o is LiveLabOrderItem} */ (o) => Boolean(o));
      ui.labHistory = normalizeExamHistory(res.history);
      ui.labLoaded = true;
      ui.labLoading = false;
      render();
      if (ui.labGroups.length > 0 && ui.activeLabGroupId <= 0) {
        void loadLabGroupExams(ui.labGroups[0].id);
      }
    } catch (err) {
      if (!shell.isOpen()) return;
      ui.labLoading = false;
      ui.errorMsg = err instanceof Error ? err.message : "Error cargando laboratorio interno.";
      render();
    }
  }

  /** @param {number} sectionId @param {number} testType */
  async function loadOapExams(sectionId, testType) {
    ui.oapLoadingExams = true;
    ui.oapExams = [];
    ui.selectedOapExam = null;
    ui.oapDestinations = [];
    ui.selectedOapDestId = 0;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_EXAMS,
        sectionId,
        testType,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo cargar el catálogo de procedimientos.";
      } else {
        ui.oapExams = normalizeOapExams(res.exams);
      }
    } finally {
      ui.oapLoadingExams = false;
      render();
    }
  }

  /** @param {OapExamOption} exam */
  async function loadOapDestinoForExam(exam) {
    ui.selectedOapExam = exam;
    ui.oapDestinations = [];
    ui.selectedOapDestId = 0;
    if (!ui.oapFundamentosDirty) orderActions.rebuildOapDraft();
    const seq = ++ui.oapDestSeq;
    ui.oapLoadingDest = true;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_DESTINO,
        pruebaId: exam.id,
      });
      if (seq !== ui.oapDestSeq || !shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo consultar destino OAP.";
      } else {
        ui.oapDestinations = normalizeOapDestinations(res.destinations);
        ui.selectedOapDestId = ui.oapDestinations[0]?.id || 0;
      }
    } finally {
      if (seq === ui.oapDestSeq) {
        ui.oapLoadingDest = false;
        render();
      }
    }
  }

  async function loadOapContext() {
    if (!ui.currentAtt) return;
    ui.oapLoading = true;
    ui.errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_RAYEN_OAP_CONTEXT,
        attentionId: ui.currentAtt.id,
        idCita: ui.currentAtt.idCita,
        idUsuario: ui.currentAtt.idUsuario,
      });
      if (!shell.isOpen() || guardSession(res)) return;
      if (!res?.ok) {
        ui.errorMsg = res?.error || "No se pudo cargar procedimientos/imágenes desde Eloísa.";
        ui.oapLoading = false;
        render();
        return;
      }
      ui.liveRecord = res.record || ui.liveRecord;
      ui.diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
        .map((d) => normalizeLiveDiagnosis(d))
        .filter(/** @returns {d is LiveAttentionDiagnosis} */ (d) => Boolean(d));
      ui.oapSections = normalizeOapSections(res.sections);
      ui.existingOapOrders = (Array.isArray(res.existingOapOrders) ? res.existingOapOrders : [])
        .map((o) => normalizeExistingOapOrder(o))
        .filter(/** @returns {o is LiveOapOrderItem} */ (o) => Boolean(o));
      ui.oapHistory = normalizeExamHistory(res.history);
      if (!ui.oapFundamentosDirty) orderActions.rebuildOapDraft();
      ui.oapLoaded = true;
      ui.oapLoading = false;
      render();

      const typeMeta = OAP_TEST_TYPES.find((t) => t.id === ui.activeTestType) || OAP_TEST_TYPES[0];
      if (!typeMeta.usesSections) {
        void loadOapExams(-1, ui.activeTestType);
      } else {
        const firstSec = ui.oapSections.find((s) => s.tipoDePrueba === ui.activeTestType);
        if (firstSec) {
          ui.activeSectionId = firstSec.id;
          void loadOapExams(firstSec.id, ui.activeTestType);
        }
      }
    } catch (err) {
      if (!shell.isOpen()) return;
      ui.oapLoading = false;
      ui.errorMsg = err instanceof Error ? err.message : "Error cargando procedimientos/imágenes.";
      render();
    }
  }

  const orderActions = createRayenOrdersActions({
    ui,
    ACTIONS,
    callBridge,
    guardSession,
    isOpen: () => shell.isOpen(),
    loadLabContext,
    loadOapContext,
    onPolishFundamentos,
    onAttentionMutated,
    showToast,
    render,
  });

  /** @param {RayenOrdersTab} tab */
  function switchTab(tab) {
    ui.activeTab = tab;
    ui.confirmDeleteId = 0;
    ui.errorMsg = "";
    ui.statusMsg = "";
    render();
    if (tab === "lab" && !ui.labLoaded && !ui.labLoading) void loadLabContext();
    if (tab === "oap" && !ui.oapLoaded && !ui.oapLoading) void loadOapContext();
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    modalEl.textContent = "";

    const patientSub = [ui.currentAtt?.patientName, ui.currentAtt?.rutFormatted]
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
        disabled: ui.labLoading || ui.oapLoading || ui.submitting,
        icon: ["refresh", 12],
        onClick: () => {
          if (ui.activeTab === "lab") void loadLabContext();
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
          className: `ro-tab${ui.activeTab === "lab" ? " is-active" : ""}`,
          "aria-selected": ui.activeTab === "lab" ? "true" : "false",
          iconText: ["flask", "Laboratorio interno", 12],
          onClick: () => switchTab("lab"),
        }),
        el("button", {
          type: "button",
          role: "tab",
          className: `ro-tab${ui.activeTab === "oap" ? " is-active" : ""}`,
          "aria-selected": ui.activeTab === "oap" ? "true" : "false",
          iconText: ["scan", "EDA / Imágenes / Proced.", 12],
          onClick: () => switchTab("oap"),
        }),
      ])
    );

    if (ui.errorMsg) {
      body.appendChild(
        el("div", { className: "ro-alert is-error", role: "alert" }, [
          svgIcon("shield", 14),
          el("div", { className: "ro-alert-body", text: ui.errorMsg }),
        ])
      );
    }
    if (ui.statusMsg) {
      body.appendChild(
        el("div", { className: `ro-alert is-${ui.statusTone}`, role: "status" }, [
          svgIcon(ui.statusTone === "ok" ? "check" : "spark", 14),
          el("div", { className: "ro-alert-body", text: ui.statusMsg }),
        ])
      );
    }

    const isLoadingTab = ui.activeTab === "lab" ? ui.labLoading : ui.oapLoading;
    if (isLoadingTab) {
      body.appendChild(
        el("div", { className: "pdf-status" }, [
          el("span", { className: "spinner", "aria-hidden": "true" }),
          el("span", {
            text:
              ui.activeTab === "lab"
                ? "Cargando grupos e historial de laboratorio desde Eloísa…"
                : "Cargando procedimientos, EDA, imágenes e historial desde Eloísa…",
          }),
        ])
      );
      modalEl.append(bar, body);
      return;
    }

    if (ui.activeTab === "lab") {
      body.appendChild(
        buildLabOrdersSection({
          groups: ui.labGroups,
          activeGroupId: ui.activeLabGroupId,
          examsInGroup: ui.labExamsInGroup,
          selectedExams: ui.selectedLabExams,
          existingOrders: ui.existingLabOrders,
          history: ui.labHistory,
          diagnoses: ui.diagnoses,
          searchQuery: ui.labSearch,
          observaciones: ui.labObservaciones,
          esUrgente: ui.labUrgente,
          loadingExams: ui.labLoadingExams,
          submitting: ui.submitting,
          confirmDeleteId: ui.confirmDeleteId,
          deletingId: ui.deletingId,
          onSelectGroup: (gid) => void loadLabGroupExams(gid),
          onToggleExam: (ex) => {
            if (ui.selectedLabExams.has(ex.id)) ui.selectedLabExams.delete(ex.id);
            else ui.selectedLabExams.set(ex.id, ex);
            render();
          },
          onSelectAllVisible: (exams) => {
            for (const ex of exams) ui.selectedLabExams.set(ex.id, ex);
            render();
          },
          onClearSelection: () => {
            ui.selectedLabExams.clear();
            render();
          },
          onSearchChange: (q) => { ui.labSearch = q; },
          onObservacionesChange: (val) => { ui.labObservaciones = val; },
          onUrgenteChange: (val) => { ui.labUrgente = val; },
          onEmit: () => void orderActions.handleEmitLabOrder(),
          onAskDelete: (id) => { ui.confirmDeleteId = id; render(); },
          onConfirmDelete: (id) => void orderActions.handleDeleteLabOrder(id),
          onCancelDelete: () => { ui.confirmDeleteId = 0; render(); },
        })
      );
    } else {
      body.appendChild(
        buildOapOrdersSection({
          activeTestType: ui.activeTestType,
          sections: ui.oapSections,
          activeSectionId: ui.activeSectionId,
          exams: ui.oapExams,
          selectedExam: ui.selectedOapExam,
          destinations: ui.oapDestinations,
          selectedDestinoId: ui.selectedOapDestId,
          existingOrders: ui.existingOapOrders,
          history: ui.oapHistory,
          diagnoses: ui.diagnoses,
          searchQuery: ui.oapSearch,
          prioridad: ui.oapPrioridad,
          fundamentos: ui.oapFundamentos,
          loadingExams: ui.oapLoadingExams,
          loadingDestino: ui.oapLoadingDest,
          polishingAi: ui.oapPolishingAi,
          submitting: ui.submitting,
          confirmDeleteId: ui.confirmDeleteId,
          deletingId: ui.deletingId,
          canPolishAi: Boolean(onPolishFundamentos),
          onSelectTestType: (typeId) => {
            ui.activeTestType = typeId;
            ui.activeSectionId = 0;
            ui.oapSearch = "";
            const meta = OAP_TEST_TYPES.find((t) => t.id === typeId);
            if (!meta?.usesSections) {
              void loadOapExams(-1, typeId);
            } else {
              const firstSec = ui.oapSections.find((s) => s.tipoDePrueba === typeId);
              if (firstSec) {
                ui.activeSectionId = firstSec.id;
                void loadOapExams(firstSec.id, typeId);
              } else {
                ui.oapExams = [];
                render();
              }
            }
          },
          onSelectSection: (secId) => {
            ui.activeSectionId = secId;
            if (secId > 0) void loadOapExams(secId, ui.activeTestType);
            else { ui.oapExams = []; render(); }
          },
          onSelectExam: (ex) => void loadOapDestinoForExam(ex),
          onSelectDestino: (did) => { ui.selectedOapDestId = did; render(); },
          onSearchChange: (q) => { ui.oapSearch = q; },
          onPrioridadChange: (p) => { ui.oapPrioridad = p; },
          onFundamentosChange: (val) => {
            ui.oapFundamentos = val;
            ui.oapFundamentosDirty = true;
          },
          onRebuildDraft: () => { orderActions.rebuildOapDraft(); render(); },
          onPolishAi: () => void orderActions.handlePolishOapAi(),
          onEmit: () => void orderActions.handleEmitOapOrder(),
          onAskDelete: (id) => { ui.confirmDeleteId = id; render(); },
          onConfirmDelete: (id) => void orderActions.handleDeleteOapOrder(id),
          onCancelDelete: () => { ui.confirmDeleteId = 0; render(); },
        })
      );
    }

    modalEl.append(bar, body);
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] @param {{ tab?: RayenOrdersTab }} [opts] */
  function open(att, session = null, opts = {}) {
    if (!att || !modalEl) return;
    resetRayenOrdersUiState(ui, att, session, opts?.tab === "oap" ? "oap" : "lab");
    shell.show();
    if (ui.activeTab === "lab") void loadLabContext();
    else void loadOapContext();
  }

  return {
    open,
    close: () => shell.hide(),
    isOpen: () => shell.isOpen(),
  };
}
