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

function renderPatientBanner(
  att,
  { state, clinical, onCopy, onOpenHistory, onGoToEloisaWithRut, onOpenDoc }
) {
  const isMine = clinical.isOwnAttention(att, state.session?.fnpId);
  const otherProviders = isMine
    ? ""
    : att.funcionarios
        .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
        .join(", ");

  const metaParts = [];
  if (att.rutFormatted) metaParts.push(el("span", { className: "phi", text: att.rutFormatted }));
  if (att.ageText) metaParts.push(el("span", { text: `· ${att.ageText}` }));
  if (att.sexLabel) metaParts.push(el("span", { text: `· ${att.sexLabel[0]}` }));
  if (att.tipoDeAtencion) metaParts.push(el("span", { text: `· ${att.tipoDeAtencion}` }));
  if (otherProviders) metaParts.push(el("span", { text: `· ${otherProviders}` }));

  const encBadges = [];
  if (att.flags.abierta) {
    encBadges.push(
      el(
        "span",
        {
          className: "badge badge-amber open-lock-badge",
          title: "Esta atención sigue abierta (no completada)",
        },
        [svgIcon("unlock", 10), el("span", { text: "Abierta" })]
      )
    );
  }
  if (att.flags.esUrgencia) encBadges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
  if (att.flags.esENO) encBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
  if (att.flags.enmendada) encBadges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));

  const actions = [
    att.rutFormatted &&
      el("button", {
        className: "icon-act-btn text-pill",
        type: "button",
        text: "RUN",
        title: "Copiar RUN",
        onClick: () => onCopy(att.rutFormatted, "RUN copiado"),
      }),
    att.rutFormatted &&
      onGoToEloisaWithRut &&
      el(
        "button",
        {
          className: "icon-act-btn",
          type: "button",
          title: "Copiar RUN e ir a Eloísa",
          onClick: () => onGoToEloisaWithRut(att.rutFormatted),
        },
        [svgIcon("external", 12)]
      ),
    onOpenDoc &&
      el(
        "button",
        {
          className: "icon-act-btn",
          type: "button",
          title: "Imprimir PDF de esta atención",
          onClick: () =>
            onOpenDoc(
              {
                kind: "atencion",
                id: att.id,
                attId: att.id,
                label: `Atención ${att.fechaDisplay}`,
                patientName: att.patientName,
                fileName: `Atencion_${att.id}.pdf`,
              },
              "preview"
            ),
        },
        [svgIcon("printer", 13)]
      ),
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
      const countTxt = group.length > 1 ? ` (${group.length})` : "";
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
            el("span", { text: `${def.name}${countTxt}` }),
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

function renderIndicationsSection(att, query) {
  if (
    !att.indicaciones.length &&
    !att.ordenAtencionInterna.length &&
    !att.ordenesAtencion.length
  ) {
    return null;
  }
  const list = [];
  for (const ind of att.indicaciones) {
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(ind.text, query)),
        ind.extra && el("div", { className: "item-sub phi", text: ind.extra }),
      ])
    );
  }
  for (const o of att.ordenAtencionInterna) {
    const timing = [
      o.cuantosDiasMas ? `Control en ${o.cuantosDiasMas} días` : "",
      o.fechaSugerida ? `Sugerido: ${o.fechaSugerida}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    list.push(
      el("li", { className: "item-row" }, [
        el("div", {
          className: "item-main phi",
          text: `Orden de atención interna${o.motivo ? `: ${o.motivo}` : ""}`,
        }),
        timing && el("div", { className: "item-sub", text: timing }),
        o.prioridadAlta &&
          el("div", { className: "item-badges" }, [
            el("span", { className: "badge badge-red", text: "Prioridad alta" }),
          ]),
      ])
    );
  }
  for (const oa of att.ordenesAtencion) {
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi", text: oa.text }),
        oa.extra && el("div", { className: "item-sub phi", text: oa.extra }),
      ])
    );
  }
  return makeSection("Indicaciones y controles", [el("ul", { className: "item-list" }, list)]);
}

function renderPrescriptionsSection(att, query, { clinical, onCopy }) {
  if (!att.prescripciones.length && !att.tratamientoPaciente.length && !att.recetas.length) {
    return null;
  }
  const list = [];
  for (const p of att.prescripciones) {
    const badges = [];
    if (p.receta?.tipo) badges.push(el("span", { className: "badge badge-teal", text: p.receta.tipo }));
    if (p.receta?.estado) badges.push(el("span", { className: "badge badge-slate", text: p.receta.estado }));
    if (p.esExterna) badges.push(el("span", { className: "badge badge-blue", text: "Externa" }));
    if (p.receta?.esHearts) badges.push(el("span", { className: "badge badge-red", text: "HEARTS" }));
    if (p.suspendido) badges.push(el("span", { className: "badge badge-red", text: "Suspendido" }));

    list.push(
      el("li", { className: "item-row" }, [
        el(
          "div",
          { className: `item-main phi ${p.suspendido ? "suspended" : ""}`.trim() },
          buildHighlightedNodes(p.descripcion, query)
        ),
        p.observacion &&
          el("div", { className: "item-sub phi" }, buildHighlightedNodes(p.observacion, query)),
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
      list.push(
        el("li", { className: "item-row" }, [
          el("div", {
            className: "item-main",
            text: `${r.tipo || "Receta"}${r.estado ? ` (${r.estado})` : ""}`,
          }),
          r.fechaProximoDespacho &&
            el("div", { className: "item-sub", text: `Próximo despacho: ${r.fechaProximoDespacho}` }),
        ])
      );
    }
  }
  const activeRxText = clinical.buildSectionPlainText(att, "prescripciones");
  return makeSection(
    "Recetas y prescripciones",
    [el("ul", { className: "item-list" }, list)],
    {
      onCopyAction: activeRxText
        ? () => onCopy(activeRxText, "Fármacos activos copiados")
        : null,
      copyLabel: "Copiar activos",
    }
  );
}

function renderExamsSection(att, query) {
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
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(pd.descripcion, query)),
        pd.estado &&
          el("div", { className: "item-badges" }, [
            el("span", { className: "badge badge-slate", text: pd.estado }),
          ]),
      ])
    );
  }
  return makeSection("Exámenes y pruebas diagnósticas", [el("ul", { className: "item-list" }, list)]);
}

function renderReferralsSection(att) {
  if (!att.especialidadesDerivadas.length) return null;
  const list = att.especialidadesDerivadas.map((d) =>
    el("li", { className: "item-row" }, [
      el("div", { className: "item-main phi", text: d.descripcion }),
      d.tieneContrarreferencias &&
        el("div", { className: "item-badges" }, [
          el("span", { className: "badge badge-blue", text: "Con contrarreferencia" }),
        ]),
    ])
  );
  return makeSection("Derivaciones / Interconsultas", [el("ul", { className: "item-list" }, list)]);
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

let lastRenderedDetailId = null;

export function renderTimelineView({ dom, store, clinical, callbacks }) {
  const { state } = store;
  const visible = store.getVisibleAttentions();
  const query = state.searchQuery;

  dom.detailEmpty.classList.add("hidden");
  dom.detailContentWrap.classList.remove("hidden");
  dom.readerModePill.textContent = `📜 Cronología continua (${visible.length} at.)`;
  dom.readerModePill.className = "mode-pill pinned";
  dom.btnUnpin.classList.add("hidden");
  dom.btnPrevAtt.disabled = true;
  dom.btnNextAtt.disabled = true;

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
  ]);

  const entries = visible.map((att) => {
    const diagText = att.diagnosticos
      .map((d) => clinical.getPrimaryDiagnosisLabel(d))
      .filter(Boolean)
      .join(" · ");
    const activeRx = att.prescripciones
      .filter((p) => !p.suspendido)
      .map((p) => p.descripcion);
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

export function renderDetailView({ dom, store, clinical, callbacks }) {
  const { state } = store;

  if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
    renderTimelineView({ dom, store, clinical, callbacks });
    return;
  }

  const displayId = store.getDisplayedAttentionId();
  const att = store.findAttentionById(displayId);

  if (!att) {
    lastRenderedDetailId = null;
    dom.detailEmpty.classList.remove("hidden");
    dom.detailContentWrap.classList.add("hidden");
    return;
  }

  dom.detailEmpty.classList.add("hidden");
  dom.detailContentWrap.classList.remove("hidden");

  const isPinned = state.pinnedId === att.id;
  dom.readerModePill.textContent = isPinned ? "📌 Fijada" : "👁 Hover · Clic fijar";
  dom.readerModePill.className = `mode-pill ${isPinned ? "pinned" : "preview"}`;
  dom.btnUnpin.classList.toggle("hidden", !isPinned || !state.hoverPreviewEnabled);

  const visible = store.getVisibleAttentions();
  const idx = visible.findIndex((a) => a.id === att.id);
  dom.btnPrevAtt.disabled = idx <= 0;
  dom.btnNextAtt.disabled = idx === -1 || idx >= visible.length - 1;

  const query = state.searchQuery;
  const copyCtx = { clinical, onCopy: callbacks.onCopy };

  const nodes = [
    renderPatientBanner(att, {
      state,
      clinical,
      onCopy: callbacks.onCopy,
      onOpenHistory: callbacks.onOpenHistory,
      onGoToEloisaWithRut: callbacks.onGoToEloisaWithRut,
      onOpenDoc: callbacks.onOpenDoc,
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
    renderIndicationsSection(att, query),
    renderExamsSection(att, query),
    renderReferralsSection(att),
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
