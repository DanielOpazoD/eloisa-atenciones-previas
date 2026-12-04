/**
 * Modular clinical content renderer for a single encounter (small, focused section builders).
 */
import { el, svgIcon, buildHighlightedNodes } from "./dom.js";

function makeSection(
  title,
  contentNodes,
  { variant = "", collapsible = false, open = false, onCopyAction = null, copyLabel = "Copiar" } = {}
) {
  if (collapsible) {
    return el(
      "details",
      {
        className: `section-card ${variant}`.trim(),
        open: open ? true : null,
      },
      [
        el("summary", { className: "section-header", text: title }),
        el("div", { className: "section-content" }, contentNodes),
      ]
    );
  }

  const headerChildren = [el("span", { text: title })];
  if (onCopyAction) {
    headerChildren.push(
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

  return el("section", { className: `section-card ${variant}`.trim() }, [
    el("div", { className: "section-header" }, headerChildren),
    el("div", { className: "section-content" }, contentNodes),
  ]);
}

function buildActionsMenuWrap(att, { onClinicalAction, registerOpenMenu }) {
  if (!onClinicalAction || !att) return null;
  let menuEl = null;
  let triggerBtn = null;
  let wrapEl = null;

  const closeThisMenu = () => {
    if (menuEl) menuEl.classList.add("hidden");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
  };

  const makeActionItem = ({ icon, label, sub, action }) =>
    el(
      "button",
      {
        className: "print-menu-item actions-menu-item",
        type: "button",
        role: "menuitem",
        dataset: { clinicalAction: action },
        onClick: (e) => {
          e.stopPropagation();
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
          onClinicalAction(att, action);
        },
      },
      [
        el("span", { className: "actions-menu-icon" }, [svgIcon(icon, 14)]),
        el("span", { className: "actions-menu-copy" }, [
          el("span", { className: "actions-menu-label", text: label }),
          sub && el("span", { className: "actions-menu-sub", text: sub }),
        ]),
      ]
    );

  menuEl = el(
    "div",
    {
      className: "print-menu actions-menu hidden",
      role: "menu",
      "aria-label": "Acciones clínicas",
    },
    [
      makeActionItem({
        icon: "flask",
        label: "Orden de laboratorio",
        sub: "Autocompletada · exámenes HHR",
        action: "lab",
      }),
      makeActionItem({
        icon: "scan",
        label: "Orden de imágenes",
        sub: "Solicitud · Contraste · Consentimiento",
        action: "imaging",
      }),
    ]
  );

  triggerBtn = el(
    "button",
    {
      className: "icon-act-btn primary print-menu-trigger actions-menu-trigger",
      type: "button",
      title: "Acciones: Orden de laboratorio u Orden de imágenes",
      "aria-label": "Acciones clínicas",
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      onClick: (e) => {
        e.stopPropagation();
        const opening = menuEl.classList.contains("hidden");
        if (opening) {
          menuEl.classList.remove("hidden");
          triggerBtn.setAttribute("aria-expanded", "true");
          if (registerOpenMenu) registerOpenMenu({ wrap: wrapEl, close: closeThisMenu });
        } else {
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
        }
      },
    },
    [svgIcon("actions", 13), el("span", { className: "print-caret", text: "▾" })]
  );

  wrapEl = el("div", { className: "print-menu-wrap actions-menu-wrap" }, [triggerBtn, menuEl]);
  return wrapEl;
}

function renderPatientBanner(
  att,
  { state, clinical, onCopy, onOpenHistory, onPrintOption, onClinicalAction, registerOpenMenu }
) {
  const isMine = clinical.isOwnAttention(att, state.session?.fnpId);
  const otherProviders = isMine
    ? ""
    : att.funcionarios
        .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
        .join(", ");

  const metaParts = [];
  const rutConDv = att.rutRaw || clinical.normalizeRut(att.rutFormatted);
  if (att.rutFormatted || rutConDv) {
    metaParts.push(
      el("button", {
        className: "rut-copy-btn phi",
        type: "button",
        text: att.rutFormatted || rutConDv,
        title: `Clic para copiar RUT sin puntos ni guion (${rutConDv})`,
        onClick: (e) => {
          e.stopPropagation();
          onCopy(rutConDv, `RUT copiado (${rutConDv})`);
        },
      })
    );
  }
  if (att.ageText) metaParts.push(el("span", { text: `· ${att.ageText}` }));
  if (att.sexLabel) metaParts.push(el("span", { text: `· ${att.sexLabel[0]}` }));
  if (att.tipoDeAtencion) metaParts.push(el("span", { text: `· ${att.tipoDeAtencion}` }));
  if (otherProviders) metaParts.push(el("span", { text: `· ${otherProviders}` }));

  const encBadges = [];
  if (att.flags.esUrgencia) encBadges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
  if (att.flags.esENO) encBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
  if (att.flags.enmendada) encBadges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));

  let printMenuWrap = null;
  if (onPrintOption) {
    let menuEl = null;
    let triggerBtn = null;

    const closeThisMenu = () => {
      if (menuEl) menuEl.classList.add("hidden");
      if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
    };

    const makeMenuItem = (label, mode) =>
      el("button", {
        className: "print-menu-item",
        type: "button",
        role: "menuitem",
        text: label,
        onClick: (e) => {
          e.stopPropagation();
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
          onPrintOption(att, mode);
        },
      });

    menuEl = el(
      "div",
      { className: "print-menu hidden", role: "menu", "aria-label": "Opciones de impresión" },
      [
        makeMenuItem("Imprimir atención actual", "current"),
        makeMenuItem("Imprimir todas las atenciones médicas", "medical"),
        makeMenuItem("Imprimir toda la ficha clínica", "full"),
      ]
    );

    triggerBtn = el(
      "button",
      {
        className: "icon-act-btn print-menu-trigger",
        type: "button",
        title: "Opciones de impresión",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        onClick: (e) => {
          e.stopPropagation();
          const opening = menuEl.classList.contains("hidden");
          if (opening) {
            menuEl.classList.remove("hidden");
            triggerBtn.setAttribute("aria-expanded", "true");
            if (registerOpenMenu) registerOpenMenu({ wrap: printMenuWrap, close: closeThisMenu });
          } else {
            closeThisMenu();
            if (registerOpenMenu) registerOpenMenu(null);
          }
        },
      },
      [svgIcon("printer", 13), el("span", { className: "print-caret", text: "▾" })]
    );

    printMenuWrap = el("div", { className: "print-menu-wrap" }, [triggerBtn, menuEl]);
  }

  const actionsMenuWrap = buildActionsMenuWrap(att, { onClinicalAction, registerOpenMenu });

  const actions = [
    actionsMenuWrap,
    printMenuWrap,
    state.mode !== "patientHistory" &&
      el(
        "button",
        {
          className: "icon-act-btn",
          type: "button",
          title: "Historial completo del paciente",
          onClick: () => onOpenHistory(att),
        },
        [svgIcon("history", 13)]
      ),
  ].filter(Boolean);

  return el("div", { className: "patient-banner" }, [
    el("div", { className: "patient-banner-top" }, [
      el("div", { className: "patient-name-wrap" }, [
        el("h2", { className: "patient-banner-name phi", text: att.patientName }),
        att.flags.abierta &&
          el(
            "span",
            {
              className: "open-lock-icon",
              title: "Atención abierta (aún no cerrada)",
              "aria-label": "Atención abierta",
            },
            [svgIcon("unlock", 11)]
          ),
        isMine &&
          el(
            "span",
            {
              className: "mine-indicator",
              title: "Atención realizada por ti",
            },
            [svgIcon("mine", 12)]
          ),
      ]),
      el("span", { className: "badge badge-teal", text: att.fechaDisplay }),
    ]),
    el("div", { className: "patient-banner-bottom" }, [
      el("div", { className: "patient-banner-meta" }, [...metaParts, ...encBadges]),
      el("div", { className: "patient-banner-actions" }, actions),
    ]),
  ]);
}

function renderEmittedDocumentsSection(att, { clinical, onOpenDoc, onOpenDocGroup }) {
  const docs = clinical.getEmittedDocuments(att);

  if (docs.length === 0 && att.detailLoading && !att.docsHydrated) {
    return el("section", { className: "docs-bar" }, [
      el("div", { className: "doc-status-strip" }, [
        el("span", { className: "doc-status-chip loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Verificando receta, orden de atención e interconsulta…" }),
        ]),
      ]),
    ]);
  }

  const byKind = new Map();
  for (const d of docs) {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push(d);
  }

  const kindDefs = [
    { kind: "receta", code: "Rx", name: "Receta", cls: "doc-icon-rx", alwaysShow: true },
    { kind: "orden", code: "OA", name: "Orden atención", cls: "doc-icon-oa", alwaysShow: true },
    { kind: "interconsulta", code: "IC", name: "Interconsulta", cls: "doc-icon-ic", alwaysShow: true },
    { kind: "examen", code: "Ex", name: "Exámenes", cls: "doc-icon-ex", alwaysShow: false },
  ];

  const statusChips = [];
  for (const def of kindDefs) {
    const group = byKind.get(def.kind) || [];
    if (!group.length && !def.alwaysShow) continue;

    if (group.length > 0) {
      statusChips.push(
        el(
          "button",
          {
            className: `doc-status-chip active ${def.cls}`,
            type: "button",
            title: `Imprimir ${def.name}: ${group.map((g) => g.label).join(" | ")}`,
            onClick: () =>
              onOpenDocGroup ? onOpenDocGroup(group) : onOpenDoc(group[0], "preview"),
          },
          [
            el("span", { className: "doc-chip-code", text: def.code }),
            el("span", { text: def.name }),
            svgIcon("printer", 11),
          ]
        )
      );
    } else {
      statusChips.push(
        el(
          "span",
          {
            className: "doc-status-chip empty",
            title: `Sin ${def.name.toLowerCase()} en esta atención`,
          },
          [el("span", { text: `Sin ${def.name.toLowerCase()}` })]
        )
      );
    }
  }

  const clsByKind = {
    receta: "doc-icon-rx",
    orden: "doc-icon-oa",
    interconsulta: "doc-icon-ic",
    examen: "doc-icon-ex",
  };

  const bodyNodes = [el("div", { className: "doc-status-strip" }, statusChips)];

  if (docs.length > 0) {
    const rows = docs.map((doc) =>
      el("li", { className: "doc-row" }, [
        el("span", {
          className: `doc-pill ${clsByKind[doc.kind] || "doc-icon-ex"}`,
          text: doc.code,
        }),
        el("div", { className: "doc-row-text" }, [
          el("div", { className: "doc-row-label phi", text: doc.label }),
          doc.sublabel && el("div", { className: "doc-row-sub", text: doc.sublabel }),
        ]),
        el("div", { className: "doc-row-actions" }, [
          el(
            "button",
            {
              className: "icon-act-btn primary",
              type: "button",
              title: `Imprimir ${doc.label}`,
              onClick: () => onOpenDoc(doc, "preview"),
            },
            [svgIcon("printer", 12)]
          ),
          doc.kind !== "receta" &&
            el(
              "button",
              {
                className: "icon-act-btn",
                type: "button",
                title: `Descargar ${doc.fileName}`,
                onClick: () => onOpenDoc(doc, "download"),
              },
              [svgIcon("download", 12)]
            ),
        ]),
      ])
    );
    bodyNodes.push(el("ul", { className: "doc-list" }, rows));
  }

  return el("section", { className: "docs-bar" }, bodyNodes);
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

function renderAnamnesisSection(att, query, { clinical, onCopy }) {
  if (!att.anamnesis.length) return null;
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
  return makeSection("Anamnesis / Evolución", nodes, {
    onCopyAction: text ? () => onCopy(text, "Anamnesis copiada") : null,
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
    onCopyAction: text ? () => onCopy(text, "Diagnósticos copiados") : null,
  });
}

function renderIndicationsSection(att, query, { clinical }) {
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
  return makeSection("Indicaciones y controles", [el("ul", { className: "item-list" }, list)]);
}

function renderPrescriptionsSection(att, query, { clinical, onCopy }) {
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
      onCopyAction: activeRxText
        ? () => onCopy(activeRxText, "Fármacos activos copiados")
        : null,
      copyLabel: "Copiar activos",
    }
  );
}

function renderExamsSection(att, query, clinical) {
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
  return makeSection("Exámenes y pruebas diagnósticas", [el("ul", { className: "item-list" }, list)]);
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
  }

  function renderTimelineView() {
    pendingRenderAfterMenuClose = false;
    closeMenus({ flushDeferred: false });
    const { state } = store;
    const visible = store.getVisibleAttentions();
    const query = state.searchQuery;

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    if (!visible.length) {
      dom.detailBody.replaceChildren(
        el("div", {
          className: "list-empty",
          text: state.patientLoading
            ? "Cargando cronología clínica del paciente…"
            : "No hay atenciones registradas en este rango.",
        })
      );
      return;
    }

    const timelineActionsMenu = buildActionsMenuWrap(visible[0], {
      onClinicalAction: callbacks.onClinicalAction,
      registerOpenMenu,
    });

    const header = el("div", { className: "timeline-header" }, [
      el("div", { className: "timeline-title" }, [
        el("strong", {
          className: "phi",
          text: state.patientContext?.patientName || visible[0].patientName,
        }),
        el("span", {
          className: "timeline-sub",
          text: ` · ${visible.length} atenci${visible.length === 1 ? "ón" : "ones"} en orden cronológico inverso`,
        }),
      ]),
      el("div", { className: "timeline-header-actions" }, [
        timelineActionsMenu,
        el("button", {
          className: "action-chip",
          type: "button",
          text: "Copiar últimas 5",
          onClick: () =>
            callbacks.onCopy(
              clinical.buildTimelineTextSummary(visible, 5),
              "Cronología clínica copiada"
            ),
        }),
      ]),
    ]);

    const entries = visible.map((att) => {
      const diagText = att.diagnosticos
        .map((d) => clinical.getPrimaryDiagnosisLabel(d))
        .filter(Boolean)
        .join(" · ");
      const activeRx = att.prescripciones
        .filter((p) => !p.suspendido)
        .map((p) => clinical.formatSimplifiedPrescription(p));
      const docs = clinical.getEmittedDocuments(att);

      return el("div", { className: "timeline-entry" }, [
        el("div", { className: "timeline-entry-head" }, [
          el("div", { className: "timeline-meta" }, [
            el("span", { className: "badge badge-teal", text: att.fechaDisplay }),
            att.tipoDeAtencion &&
              el("span", { className: "timeline-type", text: att.tipoDeAtencion }),
            att.funcionarios[0]?.nombre &&
              el("span", { className: "timeline-doc", text: `· ${att.funcionarios[0].nombre}` }),
          ]),
          el("button", {
            className: "mini-link-btn",
            type: "button",
            text: "Abrir completa",
            onClick: () => callbacks.onSelectFromTimeline(att),
          }),
        ]),
        diagText &&
          el(
            "div",
            { className: "timeline-diag phi" },
            buildHighlightedNodes(diagText, query)
          ),
        att.anamnesis[0]?.motivo &&
          el("div", { className: "motivo-inline" }, [
            el("strong", { className: "mc-tag", text: "MC: " }),
            el("span", { className: "phi" }, buildHighlightedNodes(att.anamnesis[0].motivo, query)),
          ]),
        att.anamnesis[0]?.historia &&
          el(
            "p",
            { className: "clinical-prose phi" },
            buildHighlightedNodes(att.anamnesis[0].historia, query)
          ),
        activeRx.length > 0 &&
          el("div", { className: "timeline-rx phi" }, [
            el("strong", { text: "Fármacos: " }),
            ...buildHighlightedNodes(activeRx.join(" · "), query),
          ]),
        docs.length > 0 &&
          el(
            "div",
            { className: "item-badges" },
            docs.map((doc) =>
              el("button", {
                className: "doc-act-btn",
                type: "button",
                text: `${doc.code} PDF`,
                title: `Ver / imprimir ${doc.label}`,
                onClick: () => callbacks.onOpenDoc(doc, "preview"),
              })
            )
          ),
      ]);
    });

    lastRenderedDetailId = "TIMELINE";
    dom.detailBody.replaceChildren(
      header,
      el("div", { className: "timeline-list" }, entries)
    );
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
      dom.detailEmpty.classList.remove("hidden");
      dom.detailContentWrap.classList.add("hidden");
      return;
    }

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const query = state.searchQuery;
    const copyCtx = { clinical, onCopy: callbacks.onCopy };

    const nodes = [
      renderPatientBanner(att, {
        state,
        clinical,
        onCopy: callbacks.onCopy,
        onOpenHistory: callbacks.onOpenHistory,
        onPrintOption: callbacks.onPrintOption,
        onClinicalAction: callbacks.onClinicalAction,
        registerOpenMenu,
      }),
    ];

    if (att.detailLoading) {
      nodes.push(
        el("div", { className: "detail-loading-pill" }, [
          el("span", { className: "spinner" }),
          el("span", { text: "Cargando detalle completo…" }),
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

    const sections = [
      renderAmendedSection(att),
      renderEmittedDocumentsSection(att, {
        clinical,
        onOpenDoc: callbacks.onOpenDoc,
        onOpenDocGroup: callbacks.onOpenDocGroup,
      }),
      renderDiagnosesSection(att, query, copyCtx),
      renderAnamnesisSection(att, query, copyCtx),
      renderPrescriptionsSection(att, query, copyCtx),
      renderIndicationsSection(att, query, copyCtx),
      renderExamsSection(att, query, clinical),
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
        ? makeSection("Licencias médicas", [
            el(
              "ul",
              { className: "item-list" },
              att.licencias.map((l) =>
                el("li", { className: "item-row" }, [el("div", { className: "item-main phi", text: l })])
              )
            ),
          ])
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
  }

  return { render, closeMenus, isMenuOpen, destroy };
}
