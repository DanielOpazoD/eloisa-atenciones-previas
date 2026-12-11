/**
 * Pure clinical encounter section renderers extracted from `ui/detail-view.js`.
 * Prescriptions, exams, and attachments are delegated to `ui/detail-rx-section.js`.
 * Strictly XSS-safe (`el()` / `textContent` only), zero explicit `any`.
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";
import { buildSectionPrintMenu } from "./section-print.js";
import {
  buildPrescriptionsSection,
  buildExamsSection,
  buildAttachmentsSection,
} from "./detail-rx-section.js";

/** @import { Attention, ClinicalFormSubcategory, TextClinicalItem } from "../lib/clinical/types.js" */

/**
 * @typedef {ReturnType<typeof import("../lib/clinical/patient-profile.js").mergeClinicalAttachments>} MergedClinicalAttachments
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachmentItem
 * @typedef {ReturnType<typeof import("./store.js").createStore>["state"]} StoreState
 * @typedef {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   actions: {
 *     printSection?: (att: Attention, kind: keyof typeof import("./print-document.js").PRINT_SECTION_LABELS) => unknown,
 *     openJoinedDocs?: (att: Attention, docs: import("../lib/clinical/types.js").EmittedDocument[], label: string) => void,
 *     previewAttachments?: (att: Attention, all: ClinicalAttachmentItem[], doc?: ClinicalAttachmentItem) => void,
 *     joinAttachments?: (att: Attention, all: ClinicalAttachmentItem[]) => void,
 *   },
 *   registerOpenMenu: (entry: { wrap: HTMLElement, close: () => void } | null) => void,
 * }} SectionPrintContext
 * @typedef {{
 *   state: StoreState,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onCopy: (text: string, msg: string) => void,
 *   onClinicalAction?: ((att: Attention, action: string) => void) | null,
 *   sectionPrint?: SectionPrintContext | null,
 * }} SectionRenderContext
 */

/** @type {Readonly<Record<string, string>>} */
const SCHEDULED_STATUS_HINTS = Object.freeze({
  agendado: "Cita agendada sin atención clínica iniciada aún en Eloísa.",
  espera: "Paciente en espera / recepcionado, pendiente de iniciar atención.",
  iniciado: "Atención marcada como iniciada en Pacientes citados (aún sin texto clínico guardado).",
  inasistente: "Paciente registrado como inasistente a esta citación.",
  cancelado: "Citación cancelada o anulada.",
  pendiente: "Citación pendiente de atención.",
});

/**
 * @param {string} title
 * @param {Array<Node | string | false | null | undefined>} contentNodes
 * @param {{
 *   variant?: string,
 *   kind?: string,
 *   collapsible?: boolean,
 *   open?: boolean,
 *   onCopyAction?: (() => unknown) | null,
 *   copyLabel?: string,
 *   headerActions?: Array<Node | false | null | undefined>,
 * }} [opts]
 * @returns {HTMLElement}
 */
export function makeSection(
  title,
  contentNodes,
  {
    variant = "",
    kind = "",
    collapsible = false,
    open = false,
    onCopyAction = null,
    copyLabel = "Copiar",
    headerActions = [],
  } = {}
) {
  const dataset = kind ? { sectionKind: kind } : undefined;
  if (collapsible) {
    return el(
      "details",
      {
        className: `section-card ${variant}`.trim(),
        dataset,
        open: open ? true : null,
      },
      [
        el("summary", { className: "section-header", text: title }),
        el("div", { className: "section-content" }, contentNodes),
      ]
    );
  }

  /** @type {Node[]} */
  const actionNodes = [];
  for (const node of headerActions || []) {
    if (node) actionNodes.push(node);
  }
  if (onCopyAction) {
    actionNodes.push(
      el("button", {
        className: "section-copy-btn",
        type: "button",
        text: copyLabel,
        title: `Copiar ${title.toLowerCase()}`,
        onClick: (/** @type {MouseEvent} */ e) => {
          e.stopPropagation();
          onCopyAction();
        },
      })
    );
  }

  /** @type {Node[]} */
  const headerChildren = [el("span", { text: title })];
  if (actionNodes.length === 1) {
    headerChildren.push(actionNodes[0]);
  } else if (actionNodes.length > 1) {
    headerChildren.push(el("div", { className: "section-header-actions" }, actionNodes));
  }

  return el("section", { className: `section-card ${variant}`.trim(), dataset }, [
    el("div", { className: "section-header" }, headerChildren),
    el("div", { className: "section-content" }, contentNodes),
  ]);
}

/**
 * @param {Attention} att
 * @param {{
 *   state: StoreState,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onOpenHistory?: ((att: Attention) => void) | null,
 *   onClinicalAction?: ((att: Attention, action: string) => void) | null,
 * }} opts
 * @returns {HTMLElement | null}
 */
export function renderScheduledAppointmentSection(
  att,
  { state, clinical, onOpenHistory, onClinicalAction }
) {
  if (!att?.isScheduledOnly) return null;

  const details = [
    ["Estado de cita", att.appointmentStatusLabel || "Agendado"],
    ["Fecha y hora", att.fechaDisplay],
    ["Tipo de atención", att.tipoDeAtencion],
    ["Razón de la cita", att.razonCita],
    ["Tipo de cupo", att.tipoCupo],
    ["Llegada", att.horaLlegada],
    ["Llamada", att.horaLlamada],
  ].filter(([, val]) => Boolean(val));

  const rows = details.map(([label, val]) =>
    el("tr", {}, [
      el("td", { className: "kv-key", text: label }),
      el("td", { className: "kv-val", text: val }),
    ])
  );

  const canEdit =
    Boolean(onClinicalAction) &&
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  const actionButtons = [
    canEdit &&
      onClinicalAction &&
      el(
        "button",
        {
          className: "primary-sm-btn scheduled-action-btn",
          type: "button",
          dataset: { detailAction: "edit-anamnesis" },
          onClick: () => onClinicalAction(att, "edit-anamnesis"),
        },
        [svgIcon("edit", 12), el("span", { text: "Redactar anamnesis" })]
      ),
    onOpenHistory &&
      el(
        "button",
        {
          className: `${canEdit ? "chip-btn" : "primary-sm-btn"} scheduled-action-btn`,
          type: "button",
          onClick: () => onOpenHistory(att),
        },
        [svgIcon("history", 12), el("span", { text: "Ver historial completo" })]
      ),
    onClinicalAction &&
      el(
        "button",
        {
          className: "chip-btn scheduled-action-btn",
          type: "button",
          onClick: () => onClinicalAction(att, "ai"),
        },
        [svgIcon("spark", 12), el("span", { text: "Asistente IA (sin ID)" })]
      ),
  ].filter(Boolean);

  const statusKey = att.appointmentStatus || "agendado";
  return makeSection("Cita programada", [
    el("p", {
      className: "scheduled-hint",
      text: SCHEDULED_STATUS_HINTS[statusKey] || SCHEDULED_STATUS_HINTS.agendado,
    }),
    rows.length ? el("table", { className: "kv-table" }, [el("tbody", {}, rows)]) : null,
    actionButtons.length ? el("div", { className: "scheduled-actions" }, actionButtons) : null,
  ]);
}

/** @param {Attention} att @returns {HTMLElement | null} */
export function renderAmendedSection(att) {
  if (!att.enmendaciones.length) return null;
  const items = att.enmendaciones.map((en) =>
    el("div", { className: "item-row" }, [
      el("div", {
        className: "item-main",
        text: `Enmendada por ${en.funcionario || "funcionario"} ${en.fecha ? `(${en.fecha})` : ""}`,
      }),
      en.motivo && el("div", { className: "item-sub phi", text: `Motivo: ${en.motivo}` }),
      en.justificacion &&
        el("div", { className: "item-sub phi", text: `Justificación: ${en.justificacion}` }),
    ])
  );
  return makeSection("Atención enmendada", items, { variant: "warning" });
}

/**
 * @param {Attention} att
 * @param {string} query
 * @param {SectionRenderContext} ctx
 * @returns {HTMLElement | null}
 */
export function renderAnamnesisSection(att, query, { state, clinical, onCopy, onClinicalAction }) {
  const canEdit =
    Boolean(onClinicalAction) &&
    !att?.isScheduledOnly &&
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  if (!att.anamnesis.length) {
    if (!canEdit || !onClinicalAction) return null;
    return makeSection(
      "Anamnesis / Evolución",
      [
        el("div", { className: "anam-empty-edit" }, [
          el("span", {
            className: "item-sub",
            text: "Atención abierta sin anamnesis guardada aún.",
          }),
          el("button", {
            className: "primary-sm-btn",
            type: "button",
            dataset: { detailAction: "edit-anamnesis" },
            onClick: () => onClinicalAction(att, "edit-anamnesis"),
            iconText: ["edit", "Redactar en Eloísa", 11],
          }),
        ]),
      ],
      { kind: "anamnesis" }
    );
  }

  const nodes = [];
  for (const a of att.anamnesis) {
    if (a.motivo) {
      nodes.push(
        el("div", { className: "motivo-inline" }, [
          el("strong", { className: "mc-tag", text: "MC: " }),
          el("span", { className: "phi" }, buildHighlightedNodes(a.motivo, query)),
        ])
      );
    }
    if (a.etapa) {
      nodes.push(el("div", { className: "badge badge-blue", text: a.etapa }));
    }
    if (a.historia) {
      nodes.push(
        el("p", { className: "clinical-prose phi" }, buildHighlightedNodes(a.historia, query))
      );
    }
  }
  const text = clinical.buildSectionPlainText(att, "anamnesis");
  const headerActions =
    canEdit && onClinicalAction
      ? [
          el("button", {
            className: "section-copy-btn section-edit-btn",
            type: "button",
            iconText: ["edit", "Editar", 10],
            title: "Editar y guardar anamnesis directo en Eloísa",
            dataset: { detailAction: "edit-anamnesis" },
            onClick: (/** @type {MouseEvent} */ e) => {
              e.stopPropagation();
              onClinicalAction(att, "edit-anamnesis");
            },
          }),
        ]
      : [];

  return makeSection("Anamnesis / Evolución", nodes, {
    kind: "anamnesis",
    onCopyAction: text ? () => onCopy(text, "Anamnesis copiada") : null,
    headerActions,
  });
}

/**
 * @param {Attention} att
 * @param {string} query
 * @param {{ clinical: typeof import("../lib/clinical/index.js"), onCopy: (text: string, msg: string) => void }} ctx
 * @returns {HTMLElement | null}
 */
export function renderDiagnosesSection(att, query, { clinical, onCopy }) {
  if (!att.diagnosticos.length) return null;
  const items = att.diagnosticos.map((d) => {
    const label = clinical.getPrimaryDiagnosisLabel(d);
    const inlineFlags = [];
    if (d.esENO) inlineFlags.push(el("span", { className: "badge badge-amber", text: "ENO" }));

    return el("li", { className: "dx-row" }, [
      el("span", { className: "item-main phi" }, buildHighlightedNodes(label, query)),
      inlineFlags.length > 0 && el("span", { className: "dx-flags" }, inlineFlags),
    ]);
  });
  const text = clinical.buildSectionPlainText(att, "diagnosticos");
  return makeSection("Diagnósticos", [el("ul", { className: "item-list" }, items)], {
    kind: "dx",
    onCopyAction: text ? () => onCopy(text, "Diagnósticos copiados") : null,
  });
}

/**
 * @param {Attention} att
 * @param {string} query
 * @param {{ clinical: typeof import("../lib/clinical/index.js"), sectionPrint?: SectionPrintContext | null }} ctx
 * @returns {HTMLElement | null}
 */
export function renderIndicationsSection(att, query, { clinical, sectionPrint = null }) {
  const items = clinical.getCleanIndicationsAndControls(att);
  if (!items.length) return null;

  const list = items.map((it) =>
    el("li", { className: "item-row" }, [
      el("div", { className: "item-main phi" }, buildHighlightedNodes(it.main, query)),
      it.sub && el("div", { className: "item-sub phi", text: it.sub }),
      it.prioridadAlta &&
        el("div", { className: "item-badges" }, [
          el("span", { className: "badge badge-red", text: "Prioridad alta" }),
        ]),
    ])
  );
  return makeSection("Indicaciones y controles", [el("ul", { className: "item-list" }, list)], {
    kind: "plan",
    headerActions: [sectionPrint && buildSectionPrintMenu(att, "plan", sectionPrint)],
  });
}

/**
 * @param {Attention} att
 * @param {string} query
 * @param {{ clinical: typeof import("../lib/clinical/index.js"), onCopy: (text: string, msg: string) => void, sectionPrint?: SectionPrintContext | null }} ctx
 * @returns {HTMLElement | null}
 */
export function renderPrescriptionsSection(att, query, ctx) {
  return buildPrescriptionsSection(att, query, ctx, makeSection);
}

/**
 * @param {Attention} att
 * @param {string} query
 * @param {typeof import("../lib/clinical/index.js")} clinical
 * @param {SectionPrintContext | null} [sectionPrint]
 * @returns {HTMLElement | null}
 */
export function renderExamsSection(att, query, clinical, sectionPrint = null) {
  return buildExamsSection(att, query, clinical, sectionPrint, makeSection);
}

/**
 * @param {Attention} att
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   mergedAttachments?: MergedClinicalAttachments | null,
 *   onOpenAttachment?: ((att: Attention, doc: ClinicalAttachmentItem) => void) | null,
 *   sectionPrint?: SectionPrintContext | null,
 * }} ctx
 * @returns {HTMLElement | null}
 */
export function renderAttachmentsSection(att, ctx) {
  return buildAttachmentsSection(att, ctx, makeSection);
}

/** @param {Attention} att @returns {HTMLElement | null} */
export function renderPhysicalExamSection(att) {
  if (!att.examenesFisicos.length) return null;
  const list = att.examenesFisicos.map((ef) =>
    el("li", { className: "item-row" }, [
      el("div", { className: "item-main phi", text: ef.text }),
      ef.extra && el("div", { className: "item-sub phi", text: ef.extra }),
    ])
  );
  return makeSection("Examen físico", [el("ul", { className: "item-list" }, list)]);
}

/** @param {Attention} att @returns {HTMLElement | null} */
export function renderUrgencySection(att) {
  const catList = att.categorizacionUrgencia || [];
  const evoList = att.evolucionUrgencia || [];
  if (!catList.length && !evoList.length) return null;
  const nodes = [];
  for (const cat of catList) {
    nodes.push(
      el("div", { className: "item-row" }, [
        el("div", { className: "item-badges" }, [
          el("span", { className: "badge badge-red", text: cat.nivel }),
          cat.fecha && el("span", { className: "badge badge-slate", text: cat.fecha }),
        ]),
        cat.motivo && el("div", { className: "item-main phi", text: cat.motivo }),
        cat.funcionario && el("div", { className: "item-sub", text: cat.funcionario }),
      ])
    );
  }
  for (const ev of evoList) {
    nodes.push(
      el("div", { className: "item-row" }, [
        el("div", {
          className: "item-sub",
          text: [ev.fecha, ev.funcionario].filter(Boolean).join(" · "),
        }),
        el("p", { className: "clinical-prose phi", text: ev.texto }),
      ])
    );
  }
  return makeSection("Urgencia (Categorización / Evolución)", nodes);
}

/** @param {ClinicalFormSubcategory[]} subcats @returns {HTMLElement[]} */
function renderFormSubcats(subcats) {
  /** @type {HTMLElement[]} */
  const nodes = [];
  for (const sc of subcats) {
    if (sc.nombre) {
      nodes.push(el("div", { className: "form-subcat-title", text: sc.nombre }));
    }
    if (sc.campos.length) {
      const rows = sc.campos.map((c) =>
        el("tr", {}, [
          el("td", { className: "kv-key", text: c.etiqueta }),
          el("td", { className: "kv-val phi", text: c.valor || "—" }),
        ])
      );
      nodes.push(el("table", { className: "kv-table" }, [el("tbody", {}, rows)]));
    }
    if (sc.subcategorias.length) {
      nodes.push(...renderFormSubcats(sc.subcategorias));
    }
  }
  return nodes;
}

/** @param {Attention} att @returns {HTMLElement | null} */
export function renderFormsSection(att) {
  if (!att.formulariosRealizados.length) return null;
  const formNodes = att.formulariosRealizados.map((f) =>
    el("div", { className: "form-block" }, [
      el("div", { className: "form-title", text: f.nombre }),
      f.fechas && el("div", { className: "form-dates", text: f.fechas }),
      ...renderFormSubcats(f.secciones),
    ])
  );
  return makeSection(
    `Formularios clínicos (${att.formulariosRealizados.length})`,
    formNodes,
    { collapsible: true, open: true }
  );
}

/**
 * @param {Attention} att
 * @param {typeof import("../lib/clinical/index.js")} clinical
 * @returns {HTMLElement | null}
 */
export function renderAntecedentesSection(att, clinical) {
  if (!clinical.hasAnyAntecedentes(att.antecedentes)) return null;
  /** @type {HTMLElement[]} */
  const blocks = [];
  /** @param {string} label @param {TextClinicalItem[]} items @param {boolean} [isDanger] */
  const addGroup = (label, items, isDanger = false) => {
    if (!items || !items.length) return;
    blocks.push(
      el("div", {}, [
        el("div", {
          className: `sub-heading ${isDanger ? "danger" : ""}`.trim(),
          text: label,
        }),
        el(
          "ul",
          { className: "item-list" },
          items.map((it) =>
            el("li", { className: "item-row" }, [
              el("div", {
                className: "item-main phi",
                text: [it.fecha, it.text].filter(Boolean).join(" · "),
              }),
              it.extra && el("div", { className: "item-sub phi", text: it.extra }),
            ])
          )
        ),
      ])
    );
  };

  addGroup("Alergias", att.antecedentes.alergias, true);
  addGroup("Antecedentes médicos", att.antecedentes.medicos);
  addGroup("Antecedentes quirúrgicos", att.antecedentes.quirurgicos);
  addGroup("Antecedentes familiares", att.antecedentes.familiares);
  addGroup("Hábitos", att.antecedentes.habitos);
  addGroup("Factores de riesgo", att.antecedentes.factoresRiesgo);
  addGroup("Acuerdos", att.antecedentes.acuerdos);

  return makeSection("Antecedentes registrados", blocks, {
    collapsible: true,
    open: att.antecedentes.alergias.length > 0,
  });
}
