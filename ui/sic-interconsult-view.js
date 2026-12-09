// @ts-check
/**
 * Pure DOM view builders for `ui/sic-interconsult-modal.js`:
 * modal topbar, status/error banners, emitted SIC history card (with inline delete confirm),
 * missing-principal-diagnosis banner, and the new SIC form card.
 */
import { el } from "./dom.js";
import { svgIcon } from "./icons.js";
import { SIC_PRIORITIES } from "../lib/clinical/sic-interconsult.js";

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import {
 *   SicSpecialtyOption,
 *   SicDestinationOption,
 *   SicMotivoOption,
 *   LiveSicItem,
 * } from "../lib/clinical/sic-interconsult.js"
 * @import { LiveAttentionDiagnosis } from "../lib/clinical/activity-ges.js"
 *
 * @typedef {{
 *   currentAtt: Attention | null,
 *   loading: boolean,
 *   loadingDest: boolean,
 *   submitting: boolean,
 *   polishingAi: boolean,
 *   deletingId: number,
 *   confirmDeleteId: number,
 *   errorMsg: string,
 *   statusMsg: string,
 *   statusTone: string,
 *   existingSics: LiveSicItem[],
 *   principal: LiveAttentionDiagnosis | null,
 *   specialties: SicSpecialtyOption[],
 *   motivos: SicMotivoOption[],
 *   destinations: SicDestinationOption[],
 *   specialtyQuery: string,
 *   selectedSpecialtyId: number,
 *   selectedSpecialty: SicSpecialtyOption | null,
 *   selectedDestinationId: number,
 *   selectedDestination: SicDestinationOption | null,
 *   selectedMotivoId: number,
 *   observacionMotivo: string,
 *   selectedPrioridad: number,
 *   fundamentosText: string,
 *   examenesText: string,
 *   hasPolishAi: boolean,
 *   hasOpenEncounterControl: boolean,
 * }} SicModalViewState
 *
 * @typedef {{
 *   onClose: () => void,
 *   onReload: () => void,
 *   onRequestDelete: (sicId: number) => void,
 *   onCancelDelete: () => void,
 *   onConfirmDelete: (sicId: number) => void,
 *   onOpenEncounterControl: () => void,
 *   onSpecialtyQueryInput: (val: string) => void,
 *   onSelectSpecialty: (specialtyId: number) => void,
 *   onSelectDestination: (destId: number) => void,
 *   onSelectMotivo: (motivoId: number) => void,
 *   onSelectPrioridad: (prio: number) => void,
 *   onObservacionMotivoInput: (val: string) => void,
 *   onRebuildDraft: () => void,
 *   onPolishWithAi: () => void,
 *   onFundamentosInput: (val: string) => void,
 *   onExamenesInput: (val: string) => void,
 *   onSubmit: () => void,
 * }} SicModalViewActions
 */

/** @param {string} raw */
function normFold(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Builds the emitted SICs history card with inline delete confirmation.
 *
 * @param {SicModalViewState} view
 * @param {SicModalViewActions} actions
 */
function buildExistingSicsCard(view, actions) {
  return el("section", { className: "ro-card" }, [
    el("div", { className: "ro-card-head" }, [
      el("span", { className: "ro-card-title", text: `SICs emitidas (${view.existingSics.length})` }),
    ]),
    el(
      "div",
      { className: "ro-existing-list" },
      view.existingSics.map((sic) =>
        el("div", { className: "ro-existing-item" }, [
          el("div", { className: "ro-existing-main" }, [
            el("span", { className: "ro-existing-title", text: sic.specialtyName }),
            el("span", {
              className: "ro-existing-meta",
              text: `${sic.motivoLabel} · Prioridad ${sic.prioridadLabel}${sic.esGes ? " · GES" : ""}`,
            }),
            sic.fundamentos && el("span", { className: "ro-existing-excerpt", text: sic.fundamentos }),
          ]),
          view.confirmDeleteId === sic.id
            ? el("div", { className: "ro-actions" }, [
                el("button", {
                  type: "button",
                  className: "ro-btn-inline is-danger",
                  disabled: view.deletingId > 0,
                  text: view.deletingId === sic.id ? "Eliminando…" : "Confirmar",
                  onClick: () => actions.onConfirmDelete(sic.id),
                }),
                el("button", {
                  type: "button",
                  className: "ro-btn-inline",
                  text: "No",
                  onClick: actions.onCancelDelete,
                }),
              ])
            : el("button", {
                type: "button",
                className: "ro-btn-inline is-danger",
                title: "Eliminar interconsulta en Eloísa",
                "aria-label": `Eliminar interconsulta ${sic.specialtyName}`,
                disabled: view.deletingId > 0,
                iconText: ["trash", "Eliminar", 11],
                onClick: () => actions.onRequestDelete(sic.id),
              }),
        ])
      )
    ),
  ]);
}

/**
 * Builds the new Solicitud de Interconsulta form card.
 *
 * @param {SicModalViewState} view
 * @param {SicModalViewActions} actions
 */
function buildNewSicFormCard(view, actions) {
  let liveSpecialtyQuery = view.specialtyQuery;
  let liveFundamentos = view.fundamentosText;
  let liveObservacionMotivo = view.observacionMotivo;

  const specSelect = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "ro-select",
      "aria-label": "Especialidad destino SIC",
      disabled: view.submitting || !view.principal,
      onChange: (/** @type {Event} */ ev) => {
        const val = Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0);
        actions.onSelectSpecialty(val);
      },
    })
  );

  const populateSpecOptions = () => {
    const foldQ = normFold(liveSpecialtyQuery);
    const filteredSpecs = foldQ
      ? view.specialties.filter((s) => normFold(`${s.nombre} ${s.codigoDeis}`).includes(foldQ))
      : view.specialties;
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
      if (s.idEspecialidad === view.selectedSpecialtyId) opt.selected = true;
      specSelect.appendChild(opt);
    }
  };
  populateSpecOptions();

  const destSelect = el("select", {
    className: "ro-select",
    "aria-label": "Establecimiento destino SSMO",
    disabled: view.submitting || view.loadingDest || view.destinations.length === 0,
    onChange: (/** @type {Event} */ ev) => {
      actions.onSelectDestination(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0));
    },
  });
  if (view.loadingDest) {
    destSelect.appendChild(el("option", { value: "0", text: "Consultando destinos SSMO…" }));
  } else if (view.selectedSpecialtyId <= 0) {
    destSelect.appendChild(el("option", { value: "0", text: "Elige primero la especialidad" }));
  } else if (view.destinations.length === 0) {
    destSelect.appendChild(
      el("option", { value: "0", text: "Sin establecimientos destino habilitados" })
    );
  } else {
    for (const d of view.destinations) {
      const opt = el("option", {
        value: String(d.id),
        text: d.codigoCentro ? `${d.centro} (${d.codigoCentro})` : d.centro,
      });
      if (d.id === view.selectedDestinationId) {
        /** @type {HTMLOptionElement} */ (opt).selected = true;
      }
      destSelect.appendChild(opt);
    }
  }

  const motivoSelect = el("select", {
    className: "ro-select",
    "aria-label": "Motivo de interconsulta",
    disabled: view.submitting,
    onChange: (/** @type {Event} */ ev) => {
      actions.onSelectMotivo(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 1));
    },
  });
  for (const m of view.motivos) {
    const opt = el("option", { value: String(m.id), text: m.descripcion });
    if (m.id === view.selectedMotivoId) /** @type {HTMLOptionElement} */ (opt).selected = true;
    motivoSelect.appendChild(opt);
  }

  const prioSelect = el("select", {
    className: "ro-select",
    "aria-label": "Prioridad clínica",
    disabled: view.submitting,
    onChange: (/** @type {Event} */ ev) => {
      actions.onSelectPrioridad(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 2));
    },
  });
  for (const p of SIC_PRIORITIES) {
    const opt = el("option", { value: String(p.value), text: p.label });
    if (p.value === view.selectedPrioridad) /** @type {HTMLOptionElement} */ (opt).selected = true;
    prioSelect.appendChild(opt);
  }

  const needsOtherMotivo = view.selectedMotivoId === 5;
  const computeCanSubmit = () =>
    !view.submitting &&
    !view.loadingDest &&
    Boolean(view.principal) &&
    Boolean(view.selectedSpecialty) &&
    Boolean(view.selectedDestination) &&
    liveFundamentos.trim().length > 0 &&
    (!needsOtherMotivo || liveObservacionMotivo.trim().length > 0);

  const submitBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      type: "button",
      className: "pdf-btn primary",
      disabled: !computeCanSubmit(),
      iconText: ["arrowRight", view.submitting ? "Emitiendo…" : "Emitir SIC en Eloísa", 12],
      onClick: actions.onSubmit,
    })
  );
  const polishBtn = view.hasPolishAi
    ? /** @type {HTMLButtonElement} */ (
        el("button", {
          type: "button",
          className: "ro-btn-inline",
          disabled: view.submitting || view.polishingAi || !liveFundamentos.trim(),
          iconText: ["spark", view.polishingAi ? "Puliendo…" : "Pulir con IA", 11],
          onClick: actions.onPolishWithAi,
        })
      )
    : null;
  const syncButtonStates = () => {
    submitBtn.disabled = !computeCanSubmit();
    if (polishBtn) polishBtn.disabled = view.submitting || view.polishingAi || !liveFundamentos.trim();
  };

  const fundamentosTa = /** @type {HTMLTextAreaElement} */ (
    el("textarea", {
      className: "ro-textarea",
      placeholder: "Resumen clínico, motivo de derivación y hallazgos relevantes…",
      onInput: (/** @type {Event} */ ev) => {
        liveFundamentos = /** @type {HTMLTextAreaElement} */ (ev.target).value;
        actions.onFundamentosInput(liveFundamentos);
        syncButtonStates();
      },
    })
  );
  fundamentosTa.value = liveFundamentos;

  return el("section", { className: "ro-card" }, [
    el("div", { className: "ro-card-head" }, [
      el("span", { className: "ro-card-title", text: "Nueva Solicitud de Interconsulta" }),
      view.principal &&
        el("span", {
          className: "ro-badge is-ok",
          text: `Dx: ${view.principal.nombre.slice(0, 34)}${view.principal.nombre.length > 34 ? "…" : ""}`,
        }),
    ]),
    el("label", { className: "ro-field" }, [
      el("span", { className: "ro-field-label", text: "Filtrar especialidad" }),
      el("input", {
        type: "search",
        className: "ro-input",
        value: liveSpecialtyQuery,
        placeholder: "Ej: Cardiología, Gastroenterología, Cirugía…",
        onInput: (/** @type {Event} */ ev) => {
          liveSpecialtyQuery = /** @type {HTMLInputElement} */ (ev.target).value;
          actions.onSpecialtyQueryInput(liveSpecialtyQuery);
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
    view.selectedDestination?.requiereAsa &&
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
          value: liveObservacionMotivo,
          placeholder: "Describe brevemente el motivo de la derivación…",
          onInput: (/** @type {Event} */ ev) => {
            liveObservacionMotivo = /** @type {HTMLInputElement} */ (ev.target).value;
            actions.onObservacionMotivoInput(liveObservacionMotivo);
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
            disabled: view.submitting || view.polishingAi,
            iconText: ["refresh", "Desde ficha", 11],
            onClick: actions.onRebuildDraft,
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
        value: view.examenesText,
        placeholder: "Ej: Hemograma, creatinina, ecografía abdominal…",
        onInput: (/** @type {Event} */ ev) => {
          actions.onExamenesInput(/** @type {HTMLInputElement} */ (ev.target).value);
        },
      }),
    ]),
    el("div", { className: "ro-actions" }, [submitBtn]),
  ]);
}

/**
 * Renders the complete SIC Interconsulta modal DOM into `modalEl`.
 *
 * @param {HTMLElement} modalEl
 * @param {SicModalViewState} view
 * @param {SicModalViewActions} actions
 */
export function renderSicInterconsultView(modalEl, view, actions) {
  modalEl.textContent = "";

  const patientSub = [view.currentAtt?.patientName, view.currentAtt?.rutFormatted]
    .filter(Boolean)
    .join(" · ");
  const bar = el("div", { className: "order-modal-bar" }, [
    el("button", {
      type: "button",
      className: "pdf-btn back-nav-btn",
      title: "Volver (Esc)",
      "aria-label": "Volver",
      iconText: ["arrowLeft", "Volver", 12],
      onClick: actions.onClose,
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
      disabled: view.loading || view.submitting,
      icon: ["refresh", 12],
      onClick: actions.onReload,
    }),
  ]);

  const body = el("div", { className: "order-modal-body ro-body" });

  if (view.loading) {
    body.appendChild(
      el("div", { className: "pdf-status" }, [
        el("span", { className: "spinner", "aria-hidden": "true" }),
        el("span", { text: "Cargando especialidades SIC y diagnósticos desde Eloísa…" }),
      ])
    );
    modalEl.append(bar, body);
    return;
  }

  if (view.errorMsg) {
    body.appendChild(
      el("div", { className: "ro-alert is-error", role: "alert" }, [
        svgIcon("shield", 14),
        el("div", { className: "ro-alert-body", text: view.errorMsg }),
      ])
    );
  }

  if (view.statusMsg) {
    body.appendChild(
      el("div", { className: `ro-alert is-${view.statusTone}`, role: "status" }, [
        svgIcon(view.statusTone === "ok" ? "check" : "spark", 14),
        el("div", { className: "ro-alert-body", text: view.statusMsg }),
      ])
    );
  }

  if (view.existingSics.length > 0) {
    body.appendChild(buildExistingSicsCard(view, actions));
  }

  if (!view.principal) {
    body.appendChild(
      el("div", { className: "ro-alert" }, [
        svgIcon("shield", 14),
        el("div", { className: "ro-alert-body" }, [
          el("span", { className: "ro-alert-title", text: "Falta diagnóstico principal para emitir SIC" }),
          el("span", { text: "Eloísa exige un diagnóstico marcado como Principal en la atención abierta." }),
          view.hasOpenEncounterControl &&
            view.currentAtt &&
            el("div", { className: "ro-actions" }, [
              el("button", {
                type: "button",
                className: "ro-btn-inline",
                text: "Marcar en Actividad y GES",
                onClick: actions.onOpenEncounterControl,
              }),
            ]),
        ]),
      ])
    );
  }

  body.appendChild(buildNewSicFormCard(view, actions));
  modalEl.append(bar, body);
}
