// @ts-check
/**
 * Assisted Direct Interconsulta (SIC) Modal for Eloísa.
 *
 * Clinical safety guarantees:
 *  - Strictly restricted to the logged-in clinician's own open encounters (`Estado === 1`).
 *  - Queries live `EspecialidadSICEstablecimientoOrigen` and `DestinoSICEstablecimiento`
 *    so only valid SSMO network specialties and destination establishments can be emitted.
 *  - Pre-drafts `FundamentosClinicos` deterministically from the patient's chart and supports
 *    optional zero-PHI AI polishing via the clinician's configured AI provider.
 *  - Supports 1-click deletion (`DELETE ReferenciaYContrarreferencia/SolicitudInterconsulta/<ID>`)
 *    with inline confirmation to prevent accidental removal.
 */
import { createModalShell } from "./dom.js";
import { renderSicInterconsultView } from "./sic-interconsult-view.js";
import {
  buildSpecialtyLookupMap,
  normalizeSicSpecialties,
  normalizeSicMotivos,
  normalizeSicDestinations,
  normalizeExistingSic,
  buildSicFundamentosDraft,
  buildCreateSicPayload,
} from "../lib/clinical/sic-interconsult.js";
import { normalizeLiveDiagnosis } from "../lib/clinical/activity-ges.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import {
 *   SicSpecialtyOption,
 *   SicDestinationOption,
 *   SicMotivoOption,
 *   LiveSicItem,
 * } from "../lib/clinical/sic-interconsult.js"
 * @import { LiveAttentionDiagnosis } from "../lib/clinical/activity-ges.js"
 *
 * @typedef {{
 *   ok?: boolean,
 *   code?: string,
 *   error?: string,
 *   record?: Record<string, unknown>,
 *   diagnoses?: unknown[],
 *   existingSics?: unknown[],
 *   sicSpecialtiesOrigin?: unknown[],
 *   originSpecialties?: Array<{ Id?: number, id?: number, Nombre?: string }>,
 *   specialtyCatalog?: unknown[],
 *   motivosCatalog?: unknown[],
 *   codigoDeisOrigen?: string,
 *   destinations?: unknown[],
 *   sic?: unknown,
 *   deletedId?: number,
 * }} SicBridgeResponse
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
 *   callBridge: (msg: Record<string, unknown>) => Promise<SicBridgeResponse | null | undefined>,
 *   onPolishFundamentos?: ((opts: { att: Attention, specialtyName: string, draft: string }) => Promise<{ ok: boolean, text?: string, error?: string }>) | null,
 *   onOpenEncounterControl?: ((att: Attention) => void) | null,
 *   onAttentionMutated?: (payload: { att: Attention | null }) => void,
 *   onSessionLost?: (msg?: string) => void,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createSicInterconsultModal({
  modalEl,
  clinical,
  callBridge,
  onPolishFundamentos = null,
  onOpenEncounterControl = null,
  onAttentionMutated = () => {},
  onSessionLost = () => {},
  showToast = () => {},
}) {
  const { ACTIONS } = clinical;
  const shell = createModalShell(modalEl);

  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {Record<string, unknown> | null} */
  let liveRecord = null;
  /** @type {LiveAttentionDiagnosis[]} */
  let diagnoses = [];
  /** @type {LiveSicItem[]} */
  let existingSics = [];
  /** @type {SicSpecialtyOption[]} */
  let specialties = [];
  /** @type {SicMotivoOption[]} */
  let motivos = [];
  /** @type {SicDestinationOption[]} */
  let destinations = [];
  let especialidadOrigenId = 0;
  let codigoDeisOrigen = "";

  let loading = false;
  let loadingDest = false;
  let submitting = false;
  let polishingAi = false;
  let deletingId = 0;
  let confirmDeleteId = 0;
  let errorMsg = "";
  let statusMsg = "";
  let statusTone = "info";

  let specialtyQuery = "";
  let selectedSpecialtyId = 0;
  let selectedDestinationId = 0;
  let selectedMotivoId = 1;
  let observacionMotivo = "";
  let selectedPrioridad = 2;
  let fundamentosText = "";
  let examenesText = "";
  let fundamentosDirty = false;
  let destRequestSeq = 0;

  function getPrincipalDiagnosis() {
    return diagnoses.find((d) => d.esPrincipal) || null;
  }

  function getSelectedSpecialty() {
    return specialties.find((s) => s.idEspecialidad === selectedSpecialtyId) || null;
  }

  function getSelectedDestination() {
    return destinations.find((d) => d.id === selectedDestinationId) || destinations[0] || null;
  }

  function rebuildDeterministicDraft() {
    if (!currentAtt) return;
    const spec = getSelectedSpecialty();
    const attExam = Array.isArray(currentAtt.examenesFisicos)
      ? currentAtt.examenesFisicos.map((e) => e.text).filter(Boolean).join("; ")
      : "";
    fundamentosText = buildSicFundamentosDraft({
      anamnesis: String(liveRecord?.anamnesis || currentAtt.anamnesis || ""),
      examenFisico: String(liveRecord?.examenFisico || attExam),
      diagnoses: diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
      })),
      specialtyName: spec?.nombre || "",
      ageLabel: currentAtt.ageText || "",
    });
    fundamentosDirty = false;
  }

  async function loadDestinationsForSelected() {
    const spec = getSelectedSpecialty();
    const principal = getPrincipalDiagnosis();
    const idUsuario = Number(liveRecord?.idUsuarioAps || currentAtt?.idUsuario || 0);
    destinations = [];
    selectedDestinationId = 0;
    if (!spec || !principal || !(idUsuario > 0)) {
      render();
      return;
    }
    const seq = ++destRequestSeq;
    loadingDest = true;
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_SIC_DESTINATIONS,
        idEspecialidadSic: spec.idSic,
        idUsuario,
        idDiagnostico: principal.idDiagnostico,
        idProblemaSalud: principal.esAuge ? principal.idProblemaSalud : 0,
        esGes: principal.esAuge,
      });
      if (seq !== destRequestSeq || !shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo consultar establecimientos destino.";
      } else {
        destinations = normalizeSicDestinations(res.destinations);
        selectedDestinationId = destinations[0]?.id || 0;
        errorMsg = "";
      }
    } finally {
      if (seq === destRequestSeq) {
        loadingDest = false;
        render();
      }
    }
  }

  async function loadContext() {
    if (!currentAtt) return;
    loading = true;
    errorMsg = "";
    statusMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.FETCH_SIC_CONTEXT,
        attentionId: currentAtt.id,
        idCita: currentAtt.idCita,
      });
      if (!shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo cargar la atención abierta para emitir SIC.";
        loading = false;
        render();
        return;
      }
      liveRecord = res.record || null;
      codigoDeisOrigen = String(res.codigoDeisOrigen || currentSession?.codigoDeis || "").trim();
      const origArr = Array.isArray(res.originSpecialties) ? res.originSpecialties : [];
      especialidadOrigenId = Number(origArr[0]?.Id ?? origArr[0]?.id ?? 0) || 0;

      const specLookup = buildSpecialtyLookupMap(res.specialtyCatalog);
      motivos = normalizeSicMotivos(res.motivosCatalog);
      const motivoById = new Map(motivos.map((m) => [m.id, m.descripcion]));
      diagnoses = (Array.isArray(res.diagnoses) ? res.diagnoses : [])
        .map((d) => normalizeLiveDiagnosis(d))
        .filter(/** @returns {d is LiveAttentionDiagnosis} */ (d) => Boolean(d));
      existingSics = (Array.isArray(res.existingSics) ? res.existingSics : [])
        .map((s) => normalizeExistingSic(s, specLookup, motivoById))
        .filter(/** @returns {s is LiveSicItem} */ (s) => Boolean(s));

      const ageMatch = String(currentAtt.ageText || "").match(/^(\d+)\s*a/i);
      const ageYears = ageMatch ? Number(ageMatch[1]) : null;
      specialties = normalizeSicSpecialties(res.sicSpecialtiesOrigin, specLookup, ageYears);
      if (!motivos.some((m) => m.id === selectedMotivoId)) {
        selectedMotivoId = motivos[0]?.id || 1;
      }
      if (!fundamentosDirty) {
        rebuildDeterministicDraft();
      }
      loading = false;
      render();
      if (selectedSpecialtyId > 0) {
        void loadDestinationsForSelected();
      }
    } catch (err) {
      if (!shell.isOpen()) return;
      loading = false;
      errorMsg = err instanceof Error ? err.message : "Error inesperado al cargar SIC.";
      render();
    }
  }

  async function handlePolishWithAi() {
    if (!currentAtt || !onPolishFundamentos || polishingAi) return;
    const spec = getSelectedSpecialty();
    polishingAi = true;
    statusMsg = "Puliendo fundamentos con IA (0 PHI)…";
    statusTone = "info";
    render();
    try {
      const res = await onPolishFundamentos({
        att: currentAtt,
        specialtyName: spec?.nombre || "",
        draft: fundamentosText,
      });
      if (!shell.isOpen()) return;
      if (!res?.ok || !res.text) {
        statusTone = "error";
        statusMsg = res?.error || "No se pudo pulir con IA. Revisa tu configuración en Asistente IA.";
      } else {
        fundamentosText = res.text.trim();
        fundamentosDirty = true;
        statusTone = "ok";
        statusMsg = "Fundamentos pulidos (0 PHI). Revisa antes de emitir.";
      }
    } finally {
      polishingAi = false;
      render();
    }
  }

  async function handleEmitSic() {
    if (!currentAtt || !liveRecord || submitting) return;
    const spec = getSelectedSpecialty();
    const dest = getSelectedDestination();
    const principal = getPrincipalDiagnosis();
    if (!spec || !dest || !principal) return;

    const payload = buildCreateSicPayload({
      idAtencion: Number(liveRecord.id || currentAtt.id || 0),
      idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
      idUsuario: Number(liveRecord.idUsuarioAps || currentAtt.idUsuario || 0),
      idFuncionario: Number(currentSession?.fnpId || liveRecord.idFuncionarioPrestador || 0),
      idNodoOrigen: Number(currentSession?.nodeId || liveRecord.idNodo || 0),
      idSector: Number(principal.idSector || liveRecord.idSector || 0),
      codigoEstablecimientoOrigen: codigoDeisOrigen,
      especialidadOrigenId,
      specialty: spec,
      destination: dest,
      diagnoses: diagnoses.map((d) => ({
        idDiagnostico: d.idDiagnostico,
        nombre: d.nombre,
        esPrincipal: d.esPrincipal,
        esAuge: d.esAuge,
        idProblemaSalud: d.idProblemaSalud,
        fecha: d.fecha,
      })),
      idMotivoInterconsulta: selectedMotivoId,
      observacionMotivoInterconsulta: observacionMotivo,
      prioridad: selectedPrioridad,
      fundamentosClinicos: fundamentosText,
      examenesRealizados: examenesText,
      esGes: principal.esAuge,
      idProblemaSalud: principal.idProblemaSalud,
      fechaHora: formatWireNow(),
    });
    if (!payload) {
      errorMsg = "Completa especialidad, destino, motivo y fundamentos clínicos antes de emitir.";
      render();
      return;
    }

    submitting = true;
    errorMsg = "";
    statusMsg = "Emitiendo interconsulta en Eloísa…";
    statusTone = "info";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.CREATE_SIC,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        payload,
      });
      if (!shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        errorMsg = res?.error || "Eloísa rechazó la interconsulta.";
        statusMsg = "";
      } else {
        showToast(`SIC emitida a ${spec.nombre} (${dest.centro})`);
        onAttentionMutated({ att: currentAtt });
        selectedSpecialtyId = 0;
        selectedDestinationId = 0;
        destinations = [];
        observacionMotivo = "";
        fundamentosDirty = false;
        await loadContext();
        statusTone = "ok";
        statusMsg = `Interconsulta emitida correctamente a ${spec.nombre}.`;
      }
    } finally {
      submitting = false;
      render();
    }
  }

  /** @param {number} sicId */
  async function handleDeleteSic(sicId) {
    if (!currentAtt || !liveRecord || deletingId > 0) return;
    deletingId = sicId;
    confirmDeleteId = 0;
    errorMsg = "";
    render();
    try {
      const res = await callBridge({
        action: ACTIONS.DELETE_SIC,
        attentionId: Number(liveRecord.id || currentAtt.id || 0),
        idCita: Number(liveRecord.idCita || currentAtt.idCita || 0),
        sicId,
      });
      if (!shell.isOpen()) return;
      if (clinical.isSessionLost(res)) {
        shell.hide();
        onSessionLost(res?.error);
        return;
      }
      if (!res?.ok) {
        errorMsg = res?.error || "No se pudo eliminar la interconsulta.";
      } else {
        showToast("Interconsulta eliminada en Eloísa");
        onAttentionMutated({ att: currentAtt });
        await loadContext();
      }
    } finally {
      deletingId = 0;
      render();
    }
  }

  const viewActions = {
    onClose: () => shell.hide(),
    onReload: () => void loadContext(),
    onRequestDelete: (/** @type {number} */ sicId) => {
      confirmDeleteId = sicId;
      render();
    },
    onCancelDelete: () => {
      confirmDeleteId = 0;
      render();
    },
    onConfirmDelete: (/** @type {number} */ sicId) => void handleDeleteSic(sicId),
    onOpenEncounterControl: () => {
      const att = currentAtt;
      shell.hide();
      if (att && onOpenEncounterControl) onOpenEncounterControl(att);
    },
    onSpecialtyQueryInput: (/** @type {string} */ val) => {
      specialtyQuery = val;
    },
    onSelectSpecialty: (/** @type {number} */ specialtyId) => {
      selectedSpecialtyId = specialtyId;
      if (!fundamentosDirty) rebuildDeterministicDraft();
      void loadDestinationsForSelected();
    },
    onSelectDestination: (/** @type {number} */ destId) => {
      selectedDestinationId = destId;
      render();
    },
    onSelectMotivo: (/** @type {number} */ motivoId) => {
      selectedMotivoId = motivoId;
      render();
    },
    onSelectPrioridad: (/** @type {number} */ prio) => {
      selectedPrioridad = prio;
    },
    onObservacionMotivoInput: (/** @type {string} */ val) => {
      observacionMotivo = val;
    },
    onRebuildDraft: () => {
      rebuildDeterministicDraft();
      render();
    },
    onPolishWithAi: () => void handlePolishWithAi(),
    onFundamentosInput: (/** @type {string} */ val) => {
      fundamentosText = val;
      fundamentosDirty = true;
    },
    onExamenesInput: (/** @type {string} */ val) => {
      examenesText = val;
    },
    onSubmit: () => void handleEmitSic(),
  };

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    renderSicInterconsultView(
      modalEl,
      {
        currentAtt,
        loading,
        loadingDest,
        submitting,
        polishingAi,
        deletingId,
        confirmDeleteId,
        errorMsg,
        statusMsg,
        statusTone,
        existingSics,
        principal: getPrincipalDiagnosis(),
        specialties,
        motivos,
        destinations,
        specialtyQuery,
        selectedSpecialtyId,
        selectedSpecialty: getSelectedSpecialty(),
        selectedDestinationId,
        selectedDestination: getSelectedDestination(),
        selectedMotivoId,
        observacionMotivo,
        selectedPrioridad,
        fundamentosText,
        examenesText,
        hasPolishAi: Boolean(onPolishFundamentos),
        hasOpenEncounterControl: Boolean(onOpenEncounterControl),
      },
      viewActions
    );
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  function open(att, session = null) {
    if (!att || !modalEl) return;
    currentAtt = att;
    currentSession = session;
    liveRecord = null;
    diagnoses = [];
    existingSics = [];
    specialties = [];
    destinations = [];
    specialtyQuery = "";
    selectedSpecialtyId = 0;
    selectedDestinationId = 0;
    selectedMotivoId = 1;
    observacionMotivo = "";
    selectedPrioridad = 2;
    fundamentosText = "";
    examenesText = "";
    fundamentosDirty = false;
    confirmDeleteId = 0;
    deletingId = 0;
    errorMsg = "";
    statusMsg = "";
    shell.show();
    void loadContext();
  }

  return {
    open,
    close: () => shell.hide(),
    isOpen: () => shell.isOpen(),
  };
}
