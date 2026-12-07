/**
 * Modular clinical content renderer for a single encounter (small, focused section builders).
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";
import { buildSectionPrintMenu } from "./section-print.js";
import { buildTimelineNodes } from "./timeline-view.js";
import { renderPatientBanner, buildActionsMenuWrap } from "./detail-header.js";
import { renderEmittedDocumentsSection } from "./detail-docs-bar.js";

/**
 * @param {string} title
 * @param {any[]} contentNodes
 * @param {{
 *   variant?: string,
 *   kind?: string,
 *   collapsible?: boolean,
 *   open?: boolean,
 *   onCopyAction?: (() => any) | null,
 *   copyLabel?: string,
 *   headerActions?: any[],
 * }} [opts]
 */
function makeSection(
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

  const actionNodes = [...(headerActions || []).filter(Boolean)];
  if (onCopyAction) {
    actionNodes.push(
      el("button", {
        className: "section-copy-btn",
        type: "button",
        text: copyLabel,
        title: `Copiar ${title.toLowerCase()}`,
        onClick: (e) => {
          e.stopPropagation();
          onCopyAction();
        },
      })
    );
  }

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

function renderScheduledAppointmentSection(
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

  const statusHints = {
    agendado: "Cita agendada sin atención clínica iniciada aún en Eloísa.",
    espera: "Paciente en espera / recepcionado, pendiente de iniciar atención.",
    iniciado: "Atención marcada como iniciada en Pacientes citados (aún sin texto clínico guardado).",
    inasistente: "Paciente registrado como inasistente a esta citación.",
    cancelado: "Citación cancelada o anulada.",
    pendiente: "Citación pendiente de atención.",
  };

  const rows = details.map(([label, val]) =>
    el("tr", {}, [
      el("td", { className: "kv-key", text: label }),
      el("td", { className: "kv-val", text: val }),
    ])
  );

  const canEdit =
    onClinicalAction &&
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  const actionButtons = [
    canEdit &&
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

  return makeSection("Cita programada", [
    el("p", {
      className: "scheduled-hint",
      text: statusHints[att.appointmentStatus] || statusHints.agendado,
    }),
    rows.length ? el("table", { className: "kv-table" }, [el("tbody", {}, rows)]) : null,
    actionButtons.length ? el("div", { className: "scheduled-actions" }, actionButtons) : null,
  ]);
}

function renderAmendedSection(att) {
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

function renderAnamnesisSection(att, query, { state, clinical, onCopy, onClinicalAction }) {
  const canEdit =
    Boolean(onClinicalAction) &&
    !att?.isScheduledOnly &&
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  if (!att.anamnesis.length) {
    if (!canEdit) return null;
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
  const headerActions = canEdit
    ? [
        el("button", {
          className: "section-copy-btn section-edit-btn",
          type: "button",
          iconText: ["edit", "Editar", 10],
          title: "Editar y guardar anamnesis directo en Eloísa",
          dataset: { detailAction: "edit-anamnesis" },
          onClick: (e) => {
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

function renderDiagnosesSection(att, query, { clinical, onCopy }) {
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

function renderIndicationsSection(att, query, { clinical, sectionPrint = /** @type {any} */ (null) }) {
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

function renderPrescriptionsSection(att, query, { clinical, onCopy, sectionPrint = /** @type {any} */ (null) }) {
  if (!att.prescripciones.length && !att.tratamientoPaciente.length && !att.recetas.length) {
    return null;
  }
  const emittedRecetaById = new Map();
  const emittedRecetaTipos = new Set();
  for (const r of att.recetas || []) {
    if (r && r.id > 0) {
      emittedRecetaById.set(r.id, r);
      if (r.tipo) emittedRecetaTipos.add(clinical.stripAccents(r.tipo));
    }
  }

  const list = [];
  for (const p of att.prescripciones) {
    const badges = [];
    const emittedReceta = p.idReceta > 0 ? emittedRecetaById.get(p.idReceta) || null : null;
    const tipoNorm = clinical.stripAccents(p.receta?.tipo || "");
    const tipoAlreadyShownInReceta = Boolean(
      emittedReceta || (tipoNorm && emittedRecetaTipos.has(tipoNorm))
    );
    const safeEstado = clinical.sanitizeRecetaEstado(p.receta?.estado);
    if (p.receta?.tipo && !tipoAlreadyShownInReceta) {
      badges.push(el("span", { className: "badge badge-teal", text: p.receta.tipo }));
    }
    if (safeEstado && !emittedReceta) {
      badges.push(el("span", { className: "badge badge-slate", text: safeEstado }));
    }
    if (p.esExterna && !emittedReceta?.esExterna) {
      badges.push(el("span", { className: "badge badge-blue", text: "Externa" }));
    }
    if (p.receta?.esHearts && !emittedReceta?.esHearts) {
      badges.push(el("span", { className: "badge badge-red", text: "HEARTS" }));
    }
    if (p.suspendido) badges.push(el("span", { className: "badge badge-red", text: "Suspendido" }));

    const cleanLine = clinical.formatSimplifiedPrescription(p);
    list.push(
      el("li", { className: "item-row" }, [
        el(
          "div",
          { className: `item-main phi ${p.suspendido ? "suspended" : ""}`.trim() },
          buildHighlightedNodes(cleanLine, query)
        ),
        badges.length > 0 && el("div", { className: "item-badges" }, badges),
      ])
    );
  }
  for (const tp of att.tratamientoPaciente) {
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(tp.text, query)),
        tp.extra && el("div", { className: "item-sub phi", text: tp.extra }),
        el("div", { className: "item-badges" }, [
          el("span", { className: "badge badge-slate", text: "Tratamiento paciente" }),
        ]),
      ])
    );
  }
  if (!att.prescripciones.length && att.recetas.length) {
    for (const r of att.recetas) {
      const safeEstado = clinical.sanitizeRecetaEstado(r.estado);
      list.push(
        el("li", { className: "item-row" }, [
          el("div", {
            className: "item-main",
            text: `${r.tipo || "Receta"}${safeEstado ? ` (${safeEstado})` : ""}`,
          }),
          r.fechaProximoDespacho &&
            el("div", { className: "item-sub", text: `Próximo despacho: ${r.fechaProximoDespacho}` }),
        ])
      );
    }
  }
  const activeRxText = clinical.buildSectionPlainText(att, "prescripciones");
  return makeSection(
    "Recetas",
    [el("ul", { className: "item-list" }, list)],
    {
      variant: "section-recetas",
      kind: "rx",
      headerActions: [sectionPrint && buildSectionPrintMenu(att, "rx", sectionPrint)],
      onCopyAction: activeRxText
        ? () => onCopy(activeRxText, "Fármacos activos copiados")
        : null,
      copyLabel: "Copiar activos",
    }
  );
}

function renderExamsSection(att, query, clinical, sectionPrint = /** @type {any} */ (null)) {
  if (!att.examenesSolicitados.length && !att.ordenesLaboratorio.length && !att.pruebasDiagnosticas.length) {
    return null;
  }
  const list = [];
  for (const ex of att.examenesSolicitados) {
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(ex.text, query)),
        ex.extra && el("div", { className: "item-sub phi", text: ex.extra }),
      ])
    );
  }
  for (const lab of att.ordenesLaboratorio) {
    const labText = typeof lab === "string" ? lab : lab.descripcion;
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(labText, query)),
      ])
    );
  }
  for (const pd of att.pruebasDiagnosticas) {
    const safeEstado = clinical.sanitizeRecetaEstado(pd.estado);
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(pd.descripcion, query)),
        safeEstado &&
          el("div", { className: "item-badges" }, [
            el("span", { className: "badge badge-slate", text: safeEstado }),
          ]),
      ])
    );
  }
  return makeSection("Exámenes y pruebas diagnósticas", [el("ul", { className: "item-list" }, list)], {
    kind: "exams",
    headerActions: [sectionPrint && buildSectionPrintMenu(att, "exams", sectionPrint)],
  });
}

function renderAttachmentsSection(
  att,
  { clinical, mergedAttachments, onOpenAttachment, sectionPrint = /** @type {any} */ (null) }
) {
  const merged = mergedAttachments || { encounter: [], other: [], all: [] };
  if (!merged.all.length) return null;
  const previewAttachments = sectionPrint?.actions?.previewAttachments || null;

  const buildRow = (doc) => {
    const study =
      doc.studyType ||
      (typeof clinical?.classifyClinicalAttachment === "function"
        ? clinical.classifyClinicalAttachment(doc)
        : null);
    const metaParts = [doc.fechaShort, doc.origen, doc.sizeLabel].filter(Boolean);
    const subLine = [metaParts.join(" · "), doc.comentario].filter(Boolean).join(" — ");

    return el("li", { className: "item-row attach-row", dataset: { attachRow: doc.pathAzure } }, [
      el("div", { className: "attach-row-copy" }, [
        el("div", { className: "attach-tags-row" }, [
          el("span", { className: "attach-tag tone-common", text: "Archivo adjunto" }),
          study?.isSpecific &&
            el("span", {
              className: `attach-tag tone-${study.tone || "slate"}`,
              dataset: { attachCategory: study.category },
              text: study.label,
            }),
        ]),
        el("div", {
          className: "item-main attach-filename phi",
          title: doc.fileName,
          text: doc.fileName,
        }),
        subLine && el("div", { className: "item-sub phi", text: subLine }),
      ]),
      doc.restricted
        ? el("span", { className: "badge badge-slate", text: "Restringido" })
        : el("div", { className: "attach-row-actions" }, [
            typeof previewAttachments === "function" &&
              el("button", {
                className: "attach-open-btn attach-preview-btn",
                type: "button",
                dataset: { previewAttachment: doc.pathAzure },
                title: `Ver «${doc.fileName}» aquí, sin abrir otra pestaña`,
                iconText: ["eye", "Ver", 10],
                onClick: (e) => {
                  e.stopPropagation();
                  previewAttachments(att, merged.all, doc);
                },
              }),
            typeof onOpenAttachment === "function" &&
              el("button", {
                className: "attach-open-btn",
                type: "button",
                dataset: { openAttachment: doc.pathAzure },
                title: `Abrir «${doc.fileName}» en pestaña nueva`,
                iconText: ["external", "Abrir", 10, true],
                onClick: (e) => {
                  e.stopPropagation();
                  onOpenAttachment(att, doc);
                },
              }),
          ]),
    ]);
  };

  const content = [];
  if (merged.encounter.length > 0) {
    if (merged.other.length > 0) {
      content.push(el("div", { className: "sub-heading", text: "De esta atención" }));
    }
    content.push(el("ul", { className: "item-list" }, merged.encounter.map(buildRow)));
  }

  if (merged.other.length > 0) {
    if (merged.encounter.length > 0) {
      content.push(
        el("details", { className: "attach-other-details" }, [
          el("summary", {
            className: "attach-other-summary",
            text: `Otros adjuntos del paciente (${merged.other.length})`,
          }),
          el("ul", { className: "item-list" }, merged.other.map(buildRow)),
        ])
      );
    } else {
      content.push(
        el("div", { className: "sub-heading", text: "Adjuntos registrados en la ficha del paciente" }),
        el("ul", { className: "item-list" }, merged.other.map(buildRow))
      );
    }
  }

  return makeSection(`Archivos adjuntos (${merged.all.length})`, content, {
    kind: "attachments",
    variant: "section-attachments",
    headerActions: [
      sectionPrint &&
        buildSectionPrintMenu(att, "attachments", { ...sectionPrint, attachments: merged.all }),
    ],
  });
}

function renderPhysicalExamSection(att) {
  if (!att.examenesFisicos.length) return null;
  const list = att.examenesFisicos.map((ef) =>
    el("li", { className: "item-row" }, [
      el("div", { className: "item-main phi", text: ef.text }),
      ef.extra && el("div", { className: "item-sub phi", text: ef.extra }),
    ])
  );
  return makeSection("Examen físico", [el("ul", { className: "item-list" }, list)]);
}

function renderUrgencySection(att) {
  if (!att.categorizacionUrgencia.length && !att.evolucionUrgencia.length) return null;
  const nodes = [];
  for (const cat of att.categorizacionUrgencia) {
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
  for (const ev of att.evolucionUrgencia) {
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

function renderFormSubcats(subcats) {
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

function renderFormsSection(att) {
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

function renderAntecedentesSection(att, clinical) {
  if (!clinical.hasAnyAntecedentes(att.antecedentes)) return null;
  const blocks = [];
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

export function createDetailView({ dom, store, clinical, callbacks }) {
  /** @type {number|"TIMELINE"|null} */
  let lastRenderedDetailId = null;
  /** @type {{ wrap: HTMLElement, close: () => void }|null} */
  let openPrintMenu = null;
  let pendingRenderAfterMenuClose = false;

  /** Ultra-compact sticky identity strip shown only when detailBody scrolls past the banner. */
  const stickyBarEl = el("div", {
    className: "detail-sticky-bar",
    dataset: { stickyBar: "1" },
    "aria-hidden": "true",
  });
  let stickyBarMounted = false;
  let stickyBarHasContent = false;

  function ensureStickyBarMounted() {
    if (stickyBarMounted) return;
    if (
      dom.detailContentWrap &&
      dom.detailBody &&
      dom.detailContentWrap !== dom.detailBody
    ) {
      if (typeof dom.detailContentWrap.insertBefore === "function") {
        dom.detailContentWrap.insertBefore(stickyBarEl, dom.detailBody);
        stickyBarMounted = true;
      } else if (typeof dom.detailContentWrap.appendChild === "function") {
        dom.detailContentWrap.appendChild(stickyBarEl);
        stickyBarMounted = true;
      }
    }
  }

  function syncStickyVisibility() {
    if (!stickyBarMounted) return;
    const scrolled = stickyBarHasContent && Number(dom.detailBody?.scrollTop || 0) > 56;
    stickyBarEl.classList.toggle("is-visible", scrolled);
    stickyBarEl.setAttribute("aria-hidden", String(!scrolled));
  }

  function updateStickyBar(att) {
    ensureStickyBarMounted();
    if (!stickyBarMounted) return;
    if (!att) {
      stickyBarHasContent = false;
      stickyBarEl.replaceChildren();
      syncStickyVisibility();
      return;
    }
    const cleanName =
      (typeof clinical?.formatOrderPatientName === "function" &&
        clinical.formatOrderPatientName(att.patientName)) ||
      att.patientName ||
      "Paciente";
    const rutConDv = att.rutRaw || clinical?.normalizeRut?.(att.rutFormatted) || "";
    const rutLabel = att.rutFormatted || rutConDv;
    const compactAge =
      typeof clinical?.formatCompactAge === "function"
        ? clinical.formatCompactAge(att.ageText)
        : att.ageText || "";
    const alergias = Array.isArray(att.antecedentes?.alergias) ? att.antecedentes.alergias : [];
    const allergyList = alergias.map((a) => a.text || a.extra).filter(Boolean);

    stickyBarEl.replaceChildren(
      el("div", { className: "detail-sticky-identity" }, [
        el("span", { className: "detail-sticky-name phi", text: cleanName, title: att.patientName }),
        rutLabel &&
          el("button", {
            className: "rut-copy-btn detail-sticky-meta phi",
            type: "button",
            text: rutLabel,
            title: `Clic para copiar RUT (${rutConDv})`,
            onClick: (e) => {
              e.stopPropagation();
              callbacks.onCopy?.(rutConDv, `RUT copiado (${rutConDv})`);
            },
          }),
        compactAge &&
          el("span", { className: "detail-sticky-meta", text: `· ${compactAge}` }),
        allergyList.length > 0 &&
          el("span", {
            className: "detail-sticky-allergy",
            text: allergyList.length === 1 ? "Alergia" : `Alergias (${allergyList.length})`,
            title: `Alergias registradas: ${allergyList.join(" · ")}`,
          }),
      ]),
      el("button", {
        className: "detail-sticky-top-btn",
        type: "button",
        title: "Volver arriba",
        "aria-label": "Volver arriba",
        icon: ["arrowUp", 11],
        onClick: () => {
          if (dom.detailBody) dom.detailBody.scrollTop = 0;
          syncStickyVisibility();
        },
      })
    );
    stickyBarHasContent = true;
    syncStickyVisibility();
  }

  function onDetailBodyScroll() {
    syncStickyVisibility();
  }

  if (dom.detailBody && typeof dom.detailBody.addEventListener === "function") {
    dom.detailBody.addEventListener("scroll", onDetailBodyScroll, { passive: true });
  }

  function isMenuOpen() {
    return Boolean(openPrintMenu);
  }

  function closeMenus({ flushDeferred = true } = {}) {
    if (!openPrintMenu) return false;
    openPrintMenu.close();
    openPrintMenu = null;
    if (flushDeferred && pendingRenderAfterMenuClose) {
      pendingRenderAfterMenuClose = false;
      render();
    }
    return true;
  }

  function registerOpenMenu(next) {
    if (openPrintMenu && openPrintMenu !== next) {
      openPrintMenu.close();
    }
    openPrintMenu = next;
    if (!openPrintMenu && pendingRenderAfterMenuClose) {
      pendingRenderAfterMenuClose = false;
      render();
    }
  }

  function onDocumentPointerDown(e) {
    if (!openPrintMenu) return;
    const target = /** @type {Node|null} */ (e.target);
    if (target && openPrintMenu.wrap && openPrintMenu.wrap.contains(target)) return;
    closeMenus();
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", onDocumentPointerDown);
  }

  function destroy() {
    closeMenus({ flushDeferred: false });
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("pointerdown", onDocumentPointerDown);
    }
    if (dom.detailBody && typeof dom.detailBody.removeEventListener === "function") {
      dom.detailBody.removeEventListener("scroll", onDetailBodyScroll);
    }
    if (stickyBarMounted && typeof stickyBarEl.remove === "function") {
      stickyBarEl.remove();
      stickyBarMounted = false;
    }
  }

  function renderTimelineView() {
    pendingRenderAfterMenuClose = false;
    closeMenus({ flushDeferred: false });
    const { state } = store;
    const visible = store.getVisibleAttentions();

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const actionsMenuNode = visible.length
      ? buildActionsMenuWrap(visible[0], {
          state,
          clinical,
          onClinicalAction: callbacks.onClinicalAction,
          registerOpenMenu,
          labelled: false,
        })
      : null;

    const nodes = buildTimelineNodes({
      state,
      visible,
      clinical,
      actionsMenuNode,
      registerOpenMenu,
      callbacks,
    });
    if (visible.length) lastRenderedDetailId = "TIMELINE";
    dom.detailBody.replaceChildren(...nodes);
    updateStickyBar(visible[0] || state.patientContext || null);
  }

  function render({ deferIfMenuOpen = false } = {}) {
    const { state } = store;

    if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
      renderTimelineView();
      return;
    }

    const displayId = store.getDisplayedAttentionId();
    if (deferIfMenuOpen && openPrintMenu && displayId === lastRenderedDetailId) {
      pendingRenderAfterMenuClose = true;
      return;
    }

    pendingRenderAfterMenuClose = false;
    closeMenus({ flushDeferred: false });

    const att = store.findAttentionById(displayId);

    if (!att) {
      lastRenderedDetailId = null;
      updateStickyBar(null);
      dom.detailEmpty.classList.remove("hidden");
      dom.detailContentWrap.classList.add("hidden");
      return;
    }

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const query = state.searchQuery;
    const sectionPrint = callbacks.exportActions
      ? { clinical, actions: callbacks.exportActions, registerOpenMenu }
      : null;
    const copyCtx = {
      state,
      clinical,
      onCopy: callbacks.onCopy,
      onClinicalAction: callbacks.onClinicalAction,
      sectionPrint,
    };

    const nodes = [
      renderPatientBanner(att, {
        state,
        clinical,
        onCopy: callbacks.onCopy,
        onOpenHistory: callbacks.onOpenHistory,
        onPrintOption: callbacks.onPrintOption,
        onClinicalAction: callbacks.onClinicalAction,
        onCollapseReader: callbacks.onCollapseReader,
        registerOpenMenu,
      }),
    ];

    if (att.detailLoading) {
      nodes.push(
        el("div", { className: "detail-skeleton", "aria-busy": "true", "aria-live": "polite" }, [
          el("div", { className: "detail-loading-pill" }, [
            el("span", { className: "spinner" }),
            el("span", { text: "Cargando detalle completo…" }),
          ]),
          el("div", { className: "skeleton-line is-w60", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w95", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w78", "aria-hidden": "true" }),
        ])
      );
    } else if (att.detailError) {
      nodes.push(
        el("div", {
          className: "inline-error",
          text: `Mostrando resumen base. Detalle complementario no disponible: ${att.detailError}`,
        })
      );
    }

    const extras =
      typeof callbacks.getPatientExtras === "function" ? callbacks.getPatientExtras(att) : null;
    const mergedAttachments =
      typeof clinical?.mergeClinicalAttachments === "function"
        ? clinical.mergeClinicalAttachments(att, extras?.attachments || [])
        : {
            encounter: Array.isArray(att.archivosAdjuntos) ? att.archivosAdjuntos : [],
            other: [],
            all: Array.isArray(att.archivosAdjuntos) ? att.archivosAdjuntos : [],
          };

    const sections = [
      renderScheduledAppointmentSection(att, {
        state,
        clinical,
        onOpenHistory: callbacks.onOpenHistory,
        onClinicalAction: callbacks.onClinicalAction,
      }),
      renderAmendedSection(att),
      renderEmittedDocumentsSection(att, {
        clinical,
        mergedAttachments,
        onOpenDoc: callbacks.onOpenDoc,
        onOpenDocGroup: callbacks.onOpenDocGroup,
        onOpenRxText: callbacks.onOpenRxText,
        onOpenAttachment: callbacks.onOpenAttachment,
        registerOpenMenu,
      }),
      renderDiagnosesSection(att, query, copyCtx),
      renderAnamnesisSection(att, query, copyCtx),
      renderPrescriptionsSection(att, query, copyCtx),
      renderIndicationsSection(att, query, copyCtx),
      renderExamsSection(att, query, clinical, sectionPrint),
      renderAttachmentsSection(att, {
        clinical,
        mergedAttachments,
        onOpenAttachment: callbacks.onOpenAttachment,
        sectionPrint,
      }),
      renderPhysicalExamSection(att),
      renderUrgencySection(att),
      att.observacionPostCierre
        ? makeSection("Observación post-cierre", [
            att.fechaPostCierre && el("div", { className: "item-sub", text: att.fechaPostCierre }),
            el("p", { className: "clinical-prose phi", text: att.observacionPostCierre }),
          ])
        : null,
      att.observacionGrupal
        ? makeSection("Observación grupal", [
            el("p", { className: "clinical-prose phi", text: att.observacionGrupal }),
          ])
        : null,
      att.licencias.length
        ? makeSection(
            "Licencias médicas",
            [
              el(
                "ul",
                { className: "item-list" },
                att.licencias.map((l) =>
                  el("li", { className: "item-row" }, [el("div", { className: "item-main phi", text: l })])
                )
              ),
            ],
            { kind: "leave" }
          )
        : null,
      renderFormsSection(att),
      renderAntecedentesSection(att, clinical),
    ].filter(Boolean);

    nodes.push(...sections);

    if (sections.length === 0 && !att.detailLoading) {
      nodes.push(
        el("div", {
          className: "list-empty",
          text: "Esta atención no tiene texto clínico adicional registrado.",
        })
      );
    }

    const isSameAttention = lastRenderedDetailId === att.id;
    const savedScrollTop = isSameAttention ? dom.detailBody.scrollTop : 0;
    lastRenderedDetailId = att.id;
    dom.detailBody.replaceChildren(...nodes);
    dom.detailBody.scrollTop = savedScrollTop;
    updateStickyBar(att);
  }

  return { render, closeMenus, isMenuOpen, destroy };
}
