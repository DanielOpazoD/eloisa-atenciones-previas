// @ts-check
/**
 * Pure DOM section renderers for `ui/rayen-orders-modal.js`:
 *  - Tab 1: Internal Lab Orders (`Laboratorio interno`)
 *  - Tab 2: Diagnostic Procedures / Endoscopy (EDA) / Imaging (`OAP`, re-exported from `ui/rayen-orders-oap-section.js`)
 */
import { el } from "./dom.js";
import { svgIcon } from "./icons.js";
import { findRecentDuplicateExams } from "../lib/clinical/rayen-lab-oap.js";
export { buildOapOrdersSection } from "./rayen-orders-oap-section.js";

/**
 * @import {
 *   LabGroupOption,
 *   LabExamOption,
 *   ExamHistoryItem,
 *   LiveLabOrderItem,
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
 *   groups: readonly LabGroupOption[],
 *   activeGroupId: number,
 *   examsInGroup: readonly LabExamOption[],
 *   selectedExams: ReadonlyMap<number, LabExamOption>,
 *   existingOrders: readonly LiveLabOrderItem[],
 *   history: readonly ExamHistoryItem[],
 *   diagnoses: readonly LiveAttentionDiagnosis[],
 *   searchQuery: string,
 *   observaciones: string,
 *   esUrgente: boolean,
 *   loadingExams: boolean,
 *   submitting: boolean,
 *   confirmDeleteId: number,
 *   deletingId: number,
 *   onSelectGroup: (groupId: number) => void,
 *   onToggleExam: (exam: LabExamOption) => void,
 *   onSelectAllVisible: (exams: readonly LabExamOption[]) => void,
 *   onClearSelection: () => void,
 *   onSearchChange: (q: string) => void,
 *   onObservacionesChange: (val: string) => void,
 *   onUrgenteChange: (val: boolean) => void,
 *   onEmit: () => void,
 *   onAskDelete: (id: number) => void,
 *   onConfirmDelete: (id: number) => void,
 *   onCancelDelete: () => void,
 * }} props
 */
export function buildLabOrdersSection(props) {
  const frag = el("div", { className: "ro-body" });

  if (props.existingOrders.length > 0) {
    frag.appendChild(
      el("section", { className: "ro-card" }, [
        el("div", { className: "ro-card-head" }, [
          el("span", {
            className: "ro-card-title",
            text: `Órdenes Lab emitidas (${props.existingOrders.length})`,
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
                  text:
                    ord.examNames.length > 0
                      ? ord.examNames.slice(0, 4).join(", ") +
                        (ord.examNames.length > 4 ? ` (+${ord.examNames.length - 4})` : "")
                      : `${ord.examCount} examen(es) de laboratorio`,
                }),
                el("span", {
                  className: "ro-existing-meta",
                  text: `Folio #${ord.id}${ord.esUrgente ? " · Urgente" : ""}${ord.observaciones ? ` · ${ord.observaciones}` : ""}`,
                }),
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
                    title: "Eliminar orden de laboratorio en Eloísa",
                    "aria-label": `Eliminar orden de laboratorio #${ord.id}`,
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

  const selectedList = [...props.selectedExams.values()];
  const duplicates = findRecentDuplicateExams(selectedList, props.history, 30);
  if (duplicates.length > 0) {
    frag.appendChild(
      el("div", { className: "ro-alert", role: "status" }, [
        svgIcon("shield", 14),
        el("div", { className: "ro-alert-body" }, [
          el("span", {
            className: "ro-alert-title",
            text: `Posible duplicación reciente (${duplicates.length})`,
          }),
          el("span", {
            text: duplicates
              .slice(0, 4)
              .map((d) => `${d.examName} (${d.lastDate || "reciente"})`)
              .join(" · "),
          }),
        ]),
      ])
    );
  }

  const hasDx = props.diagnoses.length > 0;
  if (!hasDx) {
    frag.appendChild(
      el("div", { className: "ro-alert" }, [
        svgIcon("shield", 14),
        el("div", {
          className: "ro-alert-body",
          text: "Registra al menos un diagnóstico en la atención abierta para emitir exámenes.",
        }),
      ])
    );
  }

  const listWrap = el("div", { className: "ro-exam-list" });
  const renderExamRows = (/** @type {string} */ q) => {
    listWrap.textContent = "";
    if (props.loadingExams) {
      listWrap.appendChild(el("div", { className: "ro-empty", text: "Cargando exámenes del grupo…" }));
      return;
    }
    const fq = normFold(q);
    const filtered = fq
      ? props.examsInGroup.filter((ex) => normFold(`${ex.nombre} ${ex.codigoFonasa}`).includes(fq))
      : props.examsInGroup;
    if (filtered.length === 0) {
      listWrap.appendChild(
        el("div", {
          className: "ro-empty",
          text: props.activeGroupId > 0 ? "Sin exámenes coincidentes." : "Elige un combo o grupo arriba.",
        })
      );
      return;
    }
    for (const ex of filtered) {
      const checked = props.selectedExams.has(ex.id);
      const cb = /** @type {HTMLInputElement} */ (
        el("input", {
          type: "checkbox",
          onChange: () => props.onToggleExam(ex),
        })
      );
      cb.checked = checked;
      listWrap.appendChild(
        el("label", { className: `ro-exam-row${checked ? " is-selected" : ""}` }, [
          cb,
          el("span", { text: ex.nombre }),
          ex.codigoFonasa && el("span", { className: "ro-exam-code", text: ex.codigoFonasa }),
        ])
      );
    }
  };
  renderExamRows(props.searchQuery);

  const searchInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "search",
      className: "ro-input",
      placeholder: "Filtrar exámenes del grupo (ej: creatinina, TSH, perfil)…",
      onInput: (/** @type {Event} */ ev) => {
        const val = /** @type {HTMLInputElement} */ (ev.target).value;
        props.onSearchChange(val);
        renderExamRows(val);
      },
    })
  );
  searchInput.value = props.searchQuery;

  const obsInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "text",
      className: "ro-input",
      placeholder: "Indicaciones o contexto breve (ej: ayunas 12h, control PSCV)…",
      onInput: (/** @type {Event} */ ev) => {
        props.onObservacionesChange(/** @type {HTMLInputElement} */ (ev.target).value);
      },
    })
  );
  obsInput.value = props.observaciones;

  const urgCb = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      onChange: (/** @type {Event} */ ev) => {
        props.onUrgenteChange(/** @type {HTMLInputElement} */ (ev.target).checked);
      },
    })
  );
  urgCb.checked = props.esUrgente;

  const formCard = el("section", { className: "ro-card" }, [
    el("div", { className: "ro-card-head" }, [
      el("span", { className: "ro-card-title", text: "Combos / Grupos de Laboratorio" }),
      selectedList.length > 0 &&
        el("span", { className: "ro-badge is-ok", text: `${selectedList.length} selec.` }),
    ]),
    el(
      "div",
      { className: "ro-chips" },
      props.groups.map((g) =>
        el("button", {
          type: "button",
          className: `ro-chip${g.id === props.activeGroupId ? " is-active" : ""}`,
          text: g.nombre,
          onClick: () => props.onSelectGroup(g.id),
        })
      )
    ),
    searchInput,
    el("div", { className: "ro-actions" }, [
      props.examsInGroup.length > 0 &&
        el("button", {
          type: "button",
          className: "ro-btn-inline",
          text: "Marcar grupo",
          onClick: () => props.onSelectAllVisible(props.examsInGroup),
        }),
      selectedList.length > 0 &&
        el("button", {
          type: "button",
          className: "ro-btn-inline",
          text: "Limpiar selección",
          onClick: () => props.onClearSelection(),
        }),
    ]),
    listWrap,
    el("label", { className: "ro-field" }, [
      el("span", { className: "ro-field-label", text: "Observaciones clínicas (opcional)" }),
      obsInput,
    ]),
    el("label", { className: "ro-exam-row" }, [urgCb, el("span", { text: "Marcar orden como Urgente" })]),
    el("div", { className: "ro-actions" }, [
      el("button", {
        type: "button",
        className: "pdf-btn primary",
        disabled: props.submitting || !hasDx || selectedList.length === 0,
        iconText: [
          "flask",
          props.submitting ? "Emitiendo…" : `Emitir Lab (${selectedList.length}) en Eloísa`,
          12,
        ],
        onClick: () => props.onEmit(),
      }),
    ]),
  ]);

  frag.appendChild(formCard);

  if (props.history.length > 0) {
    frag.appendChild(
      el("section", { className: "ro-card" }, [
        el("div", { className: "ro-card-head" }, [
          el("span", {
            className: "ro-card-title",
            text: `Historial reciente Lab (90d · ${props.history.length})`,
          }),
        ]),
        el("div", { className: "ro-existing-meta" }, [
          props.history
            .slice(0, 6)
            .map((h) => `${h.nombre}${h.fechaDisplay ? ` (${h.fechaDisplay})` : ""}`)
            .join(" · "),
        ]),
      ])
    );
  }

  return frag;
}
