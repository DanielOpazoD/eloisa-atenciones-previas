// @ts-check
/**
 * Pure DOM section renderer for `ui/rayen-orders-modal.js` Tab 2:
 * Diagnostic Procedures / Endoscopy (EDA) / Imaging (`OAP`).
 */
import { el } from "./dom.js";
import { svgIcon } from "./icons.js";
import {
  OAP_TEST_TYPES,
  OAP_PRIORITIES,
  findRecentDuplicateExams,
  evaluateOapClinicalSafety,
} from "../lib/clinical/rayen-lab-oap.js";

/**
 * @import {
 *   ExamHistoryItem,
 *   OapSectionOption,
 *   OapExamOption,
 *   OapDestinationOption,
 *   LiveOapOrderItem,
 * } from "../lib/clinical/rayen-lab-oap.js"
 * @import { LiveAttentionDiagnosis } from "../lib/clinical/activity-ges.js"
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
 * @param {{
 *   activeTestType: number,
 *   sections: readonly OapSectionOption[],
 *   activeSectionId: number,
 *   exams: readonly OapExamOption[],
 *   selectedExam: OapExamOption | null,
 *   destinations: readonly OapDestinationOption[],
 *   selectedDestinoId: number,
 *   existingOrders: readonly LiveOapOrderItem[],
 *   history: readonly ExamHistoryItem[],
 *   diagnoses: readonly LiveAttentionDiagnosis[],
 *   searchQuery: string,
 *   prioridad: number,
 *   fundamentos: string,
 *   loadingExams: boolean,
 *   loadingDestino: boolean,
 *   polishingAi: boolean,
 *   submitting: boolean,
 *   confirmDeleteId: number,
 *   deletingId: number,
 *   canPolishAi: boolean,
 *   onSelectTestType: (typeId: number) => void,
 *   onSelectSection: (sectionId: number) => void,
 *   onSelectExam: (exam: OapExamOption) => void,
 *   onSelectDestino: (destId: number) => void,
 *   onSearchChange: (q: string) => void,
 *   onPrioridadChange: (prio: number) => void,
 *   onFundamentosChange: (val: string) => void,
 *   onRebuildDraft: () => void,
 *   onPolishAi: () => void,
 *   onEmit: () => void,
 *   onAskDelete: (id: number) => void,
 *   onConfirmDelete: (id: number) => void,
 *   onCancelDelete: () => void,
 * }} props
 */
export function buildOapOrdersSection(props) {
  const frag = el("div", { className: "ro-body" });

  if (props.existingOrders.length > 0) {
    frag.appendChild(
      el("section", { className: "ro-card" }, [
        el("div", { className: "ro-card-head" }, [
          el("span", {
            className: "ro-card-title",
            text: `Órdenes EDA / Imágenes emitidas (${props.existingOrders.length})`,
          }),
        ]),
        el(
          "div",
          { className: "ro-existing-list" },
          props.existingOrders.map((ord) =>
            el("div", { className: "ro-existing-item" }, [
              el("div", { className: "ro-existing-main" }, [
                el("span", {
                  className: "ro-existing-title",
                  text: ord.examNames.join(", ") || `Orden diagnóstica #${ord.id}`,
                }),
                el("span", {
                  className: "ro-existing-meta",
                  text: `Folio #${ord.id} · Prioridad ${ord.prioridadLabel}`,
                }),
                ord.fundamentos && el("span", { className: "ro-existing-excerpt", text: ord.fundamentos }),
              ]),
              props.confirmDeleteId === ord.id
                ? el("div", { className: "ro-actions" }, [
                    el("button", {
                      type: "button",
                      className: "ro-btn-inline is-danger",
                      disabled: props.deletingId > 0,
                      text: props.deletingId === ord.id ? "Eliminando…" : "Confirmar",
                      onClick: () => props.onConfirmDelete(ord.id),
                    }),
                    el("button", {
                      type: "button",
                      className: "ro-btn-inline",
                      text: "No",
                      onClick: () => props.onCancelDelete(),
                    }),
                  ])
                : el("button", {
                    type: "button",
                    className: "ro-btn-inline is-danger",
                    title: "Eliminar orden diagnóstica en Eloísa",
                    "aria-label": `Eliminar orden diagnóstica #${ord.id}`,
                    disabled: props.deletingId > 0,
                    iconText: ["trash", "Eliminar", 11],
                    onClick: () => props.onAskDelete(ord.id),
                  }),
            ])
          )
        ),
      ])
    );
  }

  const activeDest =
    props.destinations.find((d) => d.id === props.selectedDestinoId) || props.destinations[0] || null;
  const safety = evaluateOapClinicalSafety(props.selectedExam, activeDest);
  if (props.selectedExam && (safety.needsAsa || safety.needsConsent)) {
    frag.appendChild(
      el("div", { className: "ro-alert", role: "alert" }, [
        svgIcon("shield", 14),
        el("div", { className: "ro-alert-body" }, [
          el("span", {
            className: "ro-alert-title",
            text: safety.needsAsa
              ? "Requiere evaluación ASA y consentimiento"
              : "Verificación de consentimiento / preparación",
          }),
          el("span", { text: safety.summary }),
        ]),
      ])
    );
  }

  const dupes = props.selectedExam
    ? findRecentDuplicateExams([props.selectedExam], props.history, 90)
    : [];
  if (dupes.length > 0) {
    frag.appendChild(
      el("div", { className: "ro-alert", role: "status" }, [
        svgIcon("shield", 14),
        el("div", { className: "ro-alert-body" }, [
          el("span", { className: "ro-alert-title", text: "Estudio solicitado recientemente" }),
          el("span", { text: `${dupes[0].examName} · último registro: ${dupes[0].lastDate || "reciente"}` }),
        ]),
      ])
    );
  }

  const typeMeta = OAP_TEST_TYPES.find((t) => t.id === props.activeTestType) || OAP_TEST_TYPES[0];
  const filteredSections = props.sections.filter((s) => s.tipoDePrueba === props.activeTestType);

  const sectionSelect = typeMeta.usesSections
    ? /** @type {HTMLSelectElement} */ (
        el("select", {
          className: "ro-select",
          "aria-label": "Sección de procedimiento o imagen",
          onChange: (/** @type {Event} */ ev) => {
            props.onSelectSection(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0));
          },
        })
      )
    : null;
  if (sectionSelect) {
    sectionSelect.appendChild(
      el("option", {
        value: "0",
        text:
          filteredSections.length > 0
            ? `Selecciona sección (${filteredSections.length})…`
            : "Sin secciones disponibles",
      })
    );
    for (const sec of filteredSections) {
      const opt = /** @type {HTMLOptionElement} */ (
        el("option", { value: String(sec.id), text: sec.nombre })
      );
      if (sec.id === props.activeSectionId) opt.selected = true;
      sectionSelect.appendChild(opt);
    }
  }

  const examListWrap = el("div", { className: "ro-exam-list" });
  const renderOapRows = (/** @type {string} */ q) => {
    examListWrap.textContent = "";
    if (props.loadingExams) {
      examListWrap.appendChild(el("div", { className: "ro-empty", text: "Cargando catálogo desde Eloísa…" }));
      return;
    }
    const fq = normFold(q);
    const byType = !typeMeta.usesSections
      ? props.exams.filter(
          (e) =>
            e.tipoDePrueba === props.activeTestType ||
            (props.activeTestType === 1 && /endoscop|colonoscop|gastro/i.test(e.nombre))
        )
      : props.exams;
    const pool = byType.length > 0 ? byType : props.exams;
    const filtered = fq
      ? pool.filter((e) => normFold(`${e.nombre} ${e.codigoFonasa} ${e.codigoInterno}`).includes(fq))
      : pool;
    if (filtered.length === 0) {
      examListWrap.appendChild(
        el("div", {
          className: "ro-empty",
          text:
            typeMeta.usesSections && props.activeSectionId <= 0
              ? "Elige una sección para ver exámenes."
              : "Sin procedimientos coincidentes.",
        })
      );
      return;
    }
    for (const ex of filtered) {
      const selected = props.selectedExam?.id === ex.id;
      const radio = /** @type {HTMLInputElement} */ (
        el("input", {
          type: "radio",
          name: "oapExamPick",
          onChange: () => props.onSelectExam(ex),
        })
      );
      radio.checked = selected;
      examListWrap.appendChild(
        el("label", { className: `ro-exam-row${selected ? " is-selected" : ""}` }, [
          radio,
          el("span", { text: ex.nombre }),
          (ex.codigoFonasa || ex.codigoInterno) &&
            el("span", { className: "ro-exam-code", text: ex.codigoFonasa || ex.codigoInterno }),
        ])
      );
    }
  };
  renderOapRows(props.searchQuery);

  const searchInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "search",
      className: "ro-input",
      placeholder: "Filtrar estudio (ej: gastroduodenoscopía, ecografía, TAC)…",
      onInput: (/** @type {Event} */ ev) => {
        const val = /** @type {HTMLInputElement} */ (ev.target).value;
        props.onSearchChange(val);
        renderOapRows(val);
      },
    })
  );
  searchInput.value = props.searchQuery;

  const prioSelect = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "ro-select",
      "aria-label": "Prioridad orden diagnóstica",
      onChange: (/** @type {Event} */ ev) => {
        props.onPrioridadChange(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 2));
      },
    })
  );
  for (const p of OAP_PRIORITIES) {
    const opt = /** @type {HTMLOptionElement} */ (el("option", { value: String(p.value), text: p.label }));
    if (p.value === props.prioridad) opt.selected = true;
    prioSelect.appendChild(opt);
  }

  const destSelect = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "ro-select",
      "aria-label": "Destino OAP",
      disabled: props.loadingDestino || props.destinations.length === 0,
      onChange: (/** @type {Event} */ ev) => {
        props.onSelectDestino(Number(/** @type {HTMLSelectElement} */ (ev.target).value || 0));
      },
    })
  );
  if (props.loadingDestino) {
    destSelect.appendChild(el("option", { value: "0", text: "Consultando DestinoOAP…" }));
  } else if (!props.selectedExam) {
    destSelect.appendChild(el("option", { value: "0", text: "Elige un procedimiento primero" }));
  } else if (props.destinations.length === 0) {
    destSelect.appendChild(el("option", { value: "0", text: "Sin destino habilitado para este examen" }));
  } else {
    for (const d of props.destinations) {
      const opt = /** @type {HTMLOptionElement} */ (
        el("option", {
          value: String(d.id),
          text: `Nodo destino #${d.idNodoDestino}${d.requiereAsa ? " (Requiere ASA)" : ""}`,
        })
      );
      if (d.id === activeDest?.id) opt.selected = true;
      destSelect.appendChild(opt);
    }
  }

  let currentFundamentos = props.fundamentos;
  const hasDx = props.diagnoses.length > 0;
  const computeCanEmit = () =>
    !props.submitting &&
    !props.loadingDestino &&
    hasDx &&
    Boolean(props.selectedExam) &&
    Boolean(activeDest) &&
    currentFundamentos.trim().length > 0;

  const emitBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      type: "button",
      className: "pdf-btn primary",
      disabled: !computeCanEmit(),
      iconText: ["scan", props.submitting ? "Emitiendo…" : "Emitir orden en Eloísa", 12],
      onClick: () => props.onEmit(),
    })
  );

  const fundTa = /** @type {HTMLTextAreaElement} */ (
    el("textarea", {
      className: "ro-textarea",
      placeholder: "Fundamentos clínicos e hipótesis diagnóstica para el procedimiento…",
      onInput: (/** @type {Event} */ ev) => {
        currentFundamentos = /** @type {HTMLTextAreaElement} */ (ev.target).value;
        props.onFundamentosChange(currentFundamentos);
        emitBtn.disabled = !computeCanEmit();
      },
    })
  );
  fundTa.value = props.fundamentos;

  const formCard = el("section", { className: "ro-card" }, [
    el("div", { className: "ro-card-head" }, [
      el("span", { className: "ro-card-title", text: "Tipo de estudio" }),
    ]),
    el(
      "div",
      { className: "ro-chips" },
      OAP_TEST_TYPES.map((t) =>
        el("button", {
          type: "button",
          className: `ro-chip${t.id === props.activeTestType ? " is-active" : ""}`,
          text: t.shortLabel,
          title: t.label,
          onClick: () => props.onSelectTestType(t.id),
        })
      )
    ),
    sectionSelect &&
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Sección" }),
        sectionSelect,
      ]),
    searchInput,
    examListWrap,
    el("div", { className: "ro-row-2" }, [
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Destino OAP" }),
        destSelect,
      ]),
      el("label", { className: "ro-field" }, [
        el("span", { className: "ro-field-label", text: "Prioridad" }),
        prioSelect,
      ]),
    ]),
    el("div", { className: "ro-field" }, [
      el("div", { className: "ro-card-head" }, [
        el("span", { className: "ro-field-label", text: "Fundamentos clínicos" }),
        el("div", { className: "ro-actions" }, [
          el("button", {
            type: "button",
            className: "ro-btn-inline",
            iconText: ["refresh", "Desde ficha", 11],
            onClick: () => props.onRebuildDraft(),
          }),
          props.canPolishAi &&
            el("button", {
              type: "button",
              className: "ro-btn-inline",
              disabled: props.polishingAi || !currentFundamentos.trim(),
              iconText: ["spark", props.polishingAi ? "Puliendo…" : "Pulir con IA", 11],
              onClick: () => props.onPolishAi(),
            }),
        ]),
      ]),
      fundTa,
    ]),
    el("div", { className: "ro-actions" }, [emitBtn]),
  ]);

  frag.appendChild(formCard);

  if (props.history.length > 0) {
    frag.appendChild(
      el("section", { className: "ro-card" }, [
        el("div", { className: "ro-card-head" }, [
          el("span", {
            className: "ro-card-title",
            text: `Historial Imágenes / PDI (${props.history.length})`,
          }),
        ]),
        el("div", { className: "ro-existing-meta" }, [
          props.history
            .slice(0, 5)
            .map((h) => `${h.nombre}${h.fechaDisplay ? ` (${h.fechaDisplay})` : ""}`)
            .join(" · "),
        ]),
      ])
    );
  }

  return frag;
}
