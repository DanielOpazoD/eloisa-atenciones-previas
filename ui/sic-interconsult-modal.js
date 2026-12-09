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
import { el, createModalShell } from "./dom.js";
import { svgIcon } from "./icons.js";
import {
  SIC_PRIORITIES,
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

/** @param {string} raw */
function normFold(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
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
        el("h2", { className: "order-modal-title", text: "Interconsulta (SIC) en Eloísa" }),
        patientSub && el("span", { className: "order-modal-patient phi", text: patientSub }),
      ]),
      el("button", {
        type: "button",
        className: "pdf-btn",
        title: "Recargar datos desde Eloísa",
        "aria-label": "Recargar datos desde Eloísa",
        disabled: loading || submitting,
        icon: ["refresh", 12],
        onClick: () => void loadContext(),
      }),
    ]);

    const body = el("div", { className: "order-modal-body ro-body" });

    if (loading) {
      body.appendChild(
        el("div", { className: "pdf-status" }, [
          el("span", { className: "spinner", "aria-hidden": "true" }),
          el("span", { text: "Cargando especialidades SIC y diagnósticos desde Eloísa…" }),
        ])
      );
      modalEl.append(bar, body);
      return;
    }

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

    if (existingSics.length > 0) {
      body.appendChild(
        el("section", { className: "ro-card" }, [
          el("div", { className: "ro-card-head" }, [
            el("span", { className: "ro-card-title", text: `SICs emitidas (${existingSics.length})` }),
          ]),
          el(
            "div",
            { className: "ro-existing-list" },
            existingSics.map((sic) =>
              el("div", { className: "ro-existing-item" }, [
                el("div", { className: "ro-existing-main" }, [
                  el("span", { className: "ro-existing-title", text: sic.specialtyName }),
                  el("span", {
                    className: "ro-existing-meta",
                    text: `${sic.motivoLabel} · Prioridad ${sic.prioridadLabel}${sic.esGes ? " · GES" : ""}`,
                  }),
                  sic.fundamentos && el("span", { className: "ro-existing-excerpt", text: sic.fundamentos }),
                ]),
                confirmDeleteId === sic.id
                  ? el("div", { className: "ro-actions" }, [
                      el("button", {
                        type: "button",
                        className: "ro-btn-inline is-danger",
                        disabled: deletingId > 0,
                        text: deletingId === sic.id ? "Eliminando…" : "Confirmar",
                        onClick: () => void handleDeleteSic(sic.id),
                      }),
                      el("button", {
                        type: "button",
                        className: "ro-btn-inline",
                        text: "No",
                        onClick: () => { confirmDeleteId = 0; render(); },
                      }),
                    ])
                  : el("button", {
                      type: "button",
                      className: "ro-btn-inline is-danger",
                      title: "Eliminar interconsulta en Eloísa",
                      "aria-label": `Eliminar interconsulta ${sic.specialtyName}`,
                      disabled: deletingId > 0,
                      iconText: ["trash", "Eliminar", 11],
                      onClick: () => { confirmDeleteId = sic.id; render(); },
                    }),
              ])
            )
          ),
        ])
      );
    }

    const principal = getPrincipalDiagnosis();
    if (!principal) {
      body.appendChild(
        el("div", { className: "ro-alert" }, [
          svgIcon("shield", 14),
          el("div", { className: "ro-alert-body" }, [
            el("span", { className: "ro-alert-title", text: "Falta diagnóstico principal para emitir SIC" }),
            el("span", { text: "Eloísa exige un diagnóstico marcado como Principal en la atención abierta." }),
            onOpenEncounterControl && currentAtt &&
              el("div", { className: "ro-actions" }, [
                el("button", {
                  type: "button",
                  className: "ro-btn-inline",
                  text: "Marcar en Actividad y GES",
                  onClick: () => { const att = currentAtt; shell.hide(); if (att) onOpenEncounterControl(att); },
                }),
              ]),
          ]),
        ])
      );
    }

    const specSelect = /** @type {HTMLSelectElement} */ (
      el("select", {
        className: "ro-select",
        "aria-label": "Especialidad destino SIC",
        disabled: submitting || !principal,
        onChange: (/** @type {Event} */ ev) => {
          const val = Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0);
          selectedSpecialtyId = val;
          if (!fundamentosDirty) rebuildDeterministicDraft();
          void loadDestinationsForSelected();
        },
      })
    );
    const populateSpecOptions = () => {
      const foldQ = normFold(specialtyQuery);
      const filteredSpecs = foldQ
        ? specialties.filter((s) => normFold(`${s.nombre} ${s.codigoDeis}`).includes(foldQ))
        : specialties;
      specSelect.textContent = "";
      specSelect.appendChild(
        el("option", {
          value: "0",
          text:
            filteredSpecs.length > 0
              ? `Selecciona especialidad (${filteredSpecs.length})…`
              : "Sin especialidades coincidentes",
        })
      );
      for (const s of filteredSpecs) {
        const opt = /** @type {HTMLOptionElement} */ (
          el("option", {
            value: String(s.idEspecialidad),
            text: s.codigoDeis ? `${s.nombre} (${s.codigoDeis})` : s.nombre,
          })
        );
        if (s.idEspecialidad === selectedSpecialtyId) opt.selected = true;
        specSelect.appendChild(opt);
      }
    };
    populateSpecOptions();

    const destSelect = el("select", {
      className: "ro-select",
      "aria-label": "Establecimiento destino SSMO",
      disabled: submitting || loadingDest || destinations.length === 0,
      onChange: (/** @type {Event} */ ev) => {
        selectedDestinationId = Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0);
        render();
      },
    });
    if (loadingDest) {
      destSelect.appendChild(el("option", { value: "0", text: "Consultando destinos SSMO…" }));
    } else if (selectedSpecialtyId <= 0) {
      destSelect.appendChild(el("option", { value: "0", text: "Elige primero la especialidad" }));
    } else if (destinations.length === 0) {
      destSelect.appendChild(
        el("option", { value: "0", text: "Sin establecimientos destino habilitados" })
      );
    } else {
      for (const d of destinations) {
        const opt = el("option", {
          value: String(d.id),
          text: d.codigoCentro ? `${d.centro} (${d.codigoCentro})` : d.centro,
        });
        if (d.id === selectedDestinationId) {
          /** @type {HTMLOptionElement} */ (opt).selected = true;
        }
        destSelect.appendChild(opt);
      }
    }

    const motivoSelect = el("select", {
      className: "ro-select",
      "aria-label": "Motivo de interconsulta",
      disabled: submitting,
      onChange: (/** @type {Event} */ ev) => {
        selectedMotivoId = Number(/** @type {HTMLSelectElement} */ (ev.target).value || 1);
        render();
      },
    });
    for (const m of motivos) {
      const opt = el("option", { value: String(m.id), text: m.descripcion });
      if (m.id === selectedMotivoId) /** @type {HTMLOptionElement} */ (opt).selected = true;
      motivoSelect.appendChild(opt);
    }

    const prioSelect = el("select", {
      className: "ro-select",
      "aria-label": "Prioridad clínica",
      disabled: submitting,
      onChange: (/** @type {Event} */ ev) => {
        selectedPrioridad = Number(/** @type {HTMLSelectElement} */ (ev.target).value || 2);
      },
    });
    for (const p of SIC_PRIORITIES) {
      const opt = el("option", { value: String(p.value), text: p.label });
      if (p.value === selectedPrioridad) /** @type {HTMLOptionElement} */ (opt).selected = true;
      prioSelect.appendChild(opt);
    }

    const selectedDest = getSelectedDestination();
    const needsOtherMotivo = selectedMotivoId === 5;
    const computeCanSubmit = () =>
      !submitting &&
      !loadingDest &&
      Boolean(principal) &&
      Boolean(getSelectedSpecialty()) &&
      Boolean(selectedDest) &&
      fundamentosText.trim().length > 0 &&
      (!needsOtherMotivo || observacionMotivo.trim().length > 0);

    const submitBtn = /** @type {HTMLButtonElement} */ (
      el("button", {
        type: "button",
        className: "pdf-btn primary",
        disabled: !computeCanSubmit(),
        iconText: ["arrowRight", submitting ? "Emitiendo…" : "Emitir SIC en Eloísa", 12],
        onClick: () => void handleEmitSic(),
      })
    );
    const polishBtn = onPolishFundamentos
      ? /** @type {HTMLButtonElement} */ (
          el("button", {
            type: "button",
            className: "ro-btn-inline",
            disabled: submitting || polishingAi || !fundamentosText.trim(),
            iconText: ["spark", polishingAi ? "Puliendo…" : "Pulir con IA", 11],
            onClick: () => void handlePolishWithAi(),
          })
        )
      : null;
    const syncButtonStates = () => {
      submitBtn.disabled = !computeCanSubmit();
      if (polishBtn) polishBtn.disabled = submitting || polishingAi || !fundamentosText.trim();
    };

    const fundamentosTa = /** @type {HTMLTextAreaElement} */ (
      el("textarea", {
        className: "ro-textarea",
        placeholder: "Resumen clínico, motivo de derivación y hallazgos relevantes…",
        onInput: (/** @type {Event} */ ev) => {
          fundamentosText = /** @type {HTMLTextAreaElement} */ (ev.target).value;
          fundamentosDirty = true;
          syncButtonStates();
        },
      })
    );
    fundamentosTa.value = fundamentosText;

    const formCard = el("section", { className: "ro-card" }, [
      el("div", { className: "ro-card-head" }, [
        el("span", { className: "ro-card-title", text: "Nueva Solicitud de Interconsulta" }),
        principal &&
          el("span", {
            className: "ro-badge is-ok",
            text: `Dx: ${principal.nombre.slice(0, 34)}${principal.nombre.length > 34 ? "…" : ""}`,
          }),
      ]),
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Filtrar especialidad" }),
        el("input", {
          type: "search",
          className: "ro-input",
          value: specialtyQuery,
          placeholder: "Ej: Cardiología, Gastroenterología, Cirugía…",
          onInput: (/** @type {Event} */ ev) => {
            specialtyQuery = /** @type {HTMLInputElement} */ (ev.target).value;
            populateSpecOptions();
          },
        }),
      ]),
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Especialidad destino" }),
        specSelect,
      ]),
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Establecimiento destino (Red SSMO)" }),
        destSelect,
      ]),
      selectedDest?.requiereAsa &&
        el("div", { className: "ro-alert" }, [
          svgIcon("shield", 14),
          el("div", {
            className: "ro-alert-body",
            text: "Este destino indica evaluación ASA. Verifica clasificación preoperatoria.",
          }),
        ]),
      el("div", { className: "ro-row-2" }, [
        el("label", { className: "ro-field" }, [
          el("span", { className: "ro-field-label", text: "Motivo" }),
          motivoSelect,
        ]),
        el("label", { className: "ro-field" }, [
          el("span", { className: "ro-field-label", text: "Prioridad" }),
          prioSelect,
        ]),
      ]),
      needsOtherMotivo &&
        el("label", { className: "ro-field" }, [
          el("span", { className: "ro-field-label", text: "Especificar motivo (obligatorio)" }),
          el("input", {
            type: "text",
            className: "ro-input",
            value: observacionMotivo,
            placeholder: "Describe brevemente el motivo de la derivación…",
            onInput: (/** @type {Event} */ ev) => {
              observacionMotivo = /** @type {HTMLInputElement} */ (ev.target).value;
              syncButtonStates();
            },
          }),
        ]),
      el("div", { className: "ro-field" }, [
        el("div", { className: "ro-card-head" }, [
          el("span", { className: "ro-field-label", text: "Fundamentos clínicos" }),
          el("div", { className: "ro-actions" }, [
            el("button", {
              type: "button",
              className: "ro-btn-inline",
              disabled: submitting || polishingAi,
              iconText: ["refresh", "Desde ficha", 11],
              onClick: () => {
                rebuildDeterministicDraft();
                render();
              },
            }),
            polishBtn,
          ]),
        ]),
        fundamentosTa,
      ]),
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Exámenes realizados (opcional)" }),
        el("input", {
          type: "text",
          className: "ro-input",
          value: examenesText,
          placeholder: "Ej: Hemograma, creatinina, ecografía abdominal…",
          onInput: (/** @type {Event} */ ev) => {
            examenesText = /** @type {HTMLInputElement} */ (ev.target).value;
          },
        }),
      ]),
      el("div", { className: "ro-actions" }, [submitBtn]),
    ]);

    body.appendChild(formCard);
    modalEl.append(bar, body);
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
