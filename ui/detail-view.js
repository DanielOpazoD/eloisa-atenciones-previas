/**
 * Modular clinical content renderer for a single encounter (small, focused section builders).
 */
import { el, svgIcon, buildHighlightedNodes, createDropdownMenu } from "./dom.js";
import { buildTimelineNodes } from "./timeline-view.js";

function makeSection(
  title,
  contentNodes,
  {
    variant = "",
    collapsible = false,
    open = false,
    onCopyAction = null,
    copyLabel = "Copiar",
    headerActions = [],
  } = {}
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

  return el("section", { className: `section-card ${variant}`.trim() }, [
    el("div", { className: "section-header" }, headerChildren),
    el("div", { className: "section-content" }, contentNodes),
  ]);
}

function buildActionsMenuWrap(att, { state, clinical, onClinicalAction, registerOpenMenu }) {
  if (!onClinicalAction || !att) return null;

  const makeActionItem = ({ icon, label, sub, action }) => ({
    className: "print-menu-item actions-menu-item",
    dataset: { clinicalAction: action },
    children: [
      el("span", { className: "actions-menu-icon" }, [svgIcon(icon, 14)]),
      el("span", { className: "actions-menu-copy" }, [
        el("span", { className: "actions-menu-label", text: label }),
        sub && el("span", { className: "actions-menu-sub", text: sub }),
      ]),
    ],
    onSelect: () => onClinicalAction(att, action),
  });

  const canEditAnamnesis =
    typeof clinical?.canEditAttentionAnamnesis === "function" &&
    clinical.canEditAttentionAnamnesis(att, state?.session);

  const items = [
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
    makeActionItem({
      icon: "spark",
      label: "Asistente IA (sin ID)",
      sub: "Resumen · Evolución · Fármacos · API",
      action: "ai",
    }),
  ];

  if (canEditAnamnesis) {
    items.push(
      makeActionItem({
        icon: "edit",
        label: "Editar anamnesis (Eloísa)",
        sub: "Guardar directo · atención abierta",
        action: "edit-anamnesis",
      })
    );
  }

  return createDropdownMenu({
    wrapClass: "print-menu-wrap actions-menu-wrap",
    triggerClass: "icon-act-btn primary print-menu-trigger actions-menu-trigger",
    menuClass: "print-menu actions-menu",
    triggerTitle: "Acciones: Laboratorio, Imágenes, Asistente IA o Editar anamnesis",
    triggerAriaLabel: "Acciones clínicas",
    menuAriaLabel: "Acciones clínicas",
    triggerChildren: [svgIcon("actions", 13), el("span", { className: "print-caret", text: "▾" })],
    items,
    registerOpenMenu,
  });
}

function renderPatientBanner(
  att,
  {
    state,
    clinical,
    onCopy,
    onOpenHistory,
    onPrintOption,
    onClinicalAction,
    onCollapseReader,
    registerOpenMenu,
  }
) {
  const isMine = clinical.isOwnAttention(att, state.session?.fnpId);
  const otherProviders = isMine
    ? ""
    : att.funcionarios
        .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
        .join(", ");

  const STATUS_ICON_META = {
    completado: { icon: "check", size: 11.5, title: "Completado" },
    iniciado: { icon: "unlock", size: 11, title: "Iniciado (atención abierta)" },
    inasistente: { icon: "userX", size: 11.5, title: "Inasistente" },
    agendado: { icon: "calendar", size: 11, title: "Agendado" },
    espera: { icon: "clock", size: 11, title: "En espera" },
    pendiente: { icon: "clock", size: 11, title: "Pendiente" },
    cancelado: { icon: "ban", size: 11, title: "Cancelado" },
  };
  const STATUS_BADGE_CLASS = {
    agendado: "badge-blue",
    espera: "badge-amber",
    iniciado: "badge-amber",
    completado: "badge-teal",
    inasistente: "badge-red",
    cancelado: "badge-slate",
    pendiente: "badge-slate",
  };
  const resolvedStatus =
    att.appointmentStatus && att.appointmentStatusLabel
      ? { key: att.appointmentStatus, label: att.appointmentStatusLabel }
      : typeof clinical?.classifyAppointmentStatus === "function"
        ? clinical.classifyAppointmentStatus({
            idEstadoPacienteCita: att.idEstadoPacienteCita,
            estadoAtencion: att.estadoAtencion,
            isOpen: Boolean(att.flags?.abierta),
            hasAttention: !att.isScheduledOnly,
          })
        : null;

  const metaParts = [];
  if (resolvedStatus?.label) {
    const iconMeta = STATUS_ICON_META[resolvedStatus.key];
    if (iconMeta) {
      metaParts.push(
        el(
          "span",
          {
            className: `badge badge-icon status-${resolvedStatus.key}`,
            title: iconMeta.title,
            "aria-label": resolvedStatus.label,
            dataset: { status: resolvedStatus.key },
          },
          [svgIcon(iconMeta.icon, iconMeta.size)]
        )
      );
    } else {
      metaParts.push(
        el("span", {
          className: `badge ${STATUS_BADGE_CLASS[resolvedStatus.key] || "badge-blue"}`,
          title: resolvedStatus.label,
          dataset: { status: resolvedStatus.key },
          text: resolvedStatus.label,
        })
      );
    }
  }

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
  const compactAge =
    typeof clinical?.formatCompactAge === "function"
      ? clinical.formatCompactAge(att.ageText)
      : att.ageText;
  if (compactAge) {
    metaParts.push(el("span", { text: `· ${compactAge}`, title: att.ageText || compactAge }));
  }
  if (att.sexLabel) metaParts.push(el("span", { text: `· ${att.sexLabel[0]}` }));

  const encBadges = [];
  if (att.flags.esUrgencia) encBadges.push(el("span", { className: "badge badge-red", text: "Urgencia" }));
  if (att.flags.esENO) encBadges.push(el("span", { className: "badge badge-amber", text: "ENO" }));
  if (att.flags.enmendada) encBadges.push(el("span", { className: "badge badge-amber", text: "Enmendada" }));

  const printItems = [];
  if (!att.isScheduledOnly && att.id > 0) {
    printItems.push({
      text: "Imprimir atención actual",
      onSelect: () => onPrintOption(att, "current"),
    });
  }
  printItems.push(
    {
      text: "Imprimir todas las atenciones médicas",
      onSelect: () => onPrintOption(att, "medical"),
    },
    { text: "Imprimir toda la ficha clínica", onSelect: () => onPrintOption(att, "full") }
  );

  const printMenuWrap = onPrintOption
    ? createDropdownMenu({
        triggerTitle: "Opciones de impresión",
        menuAriaLabel: "Opciones de impresión",
        triggerChildren: [svgIcon("printer", 13), el("span", { className: "print-caret", text: "▾" })],
        items: printItems,
        registerOpenMenu,
      })
    : null;

  const actionsMenuWrap = buildActionsMenuWrap(att, {
    state,
    clinical,
    onClinicalAction,
    registerOpenMenu,
  });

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

  const cleanName =
    (typeof clinical?.formatOrderPatientName === "function" &&
      clinical.formatOrderPatientName(att.patientName)) ||
    att.patientName;
  const compactDate =
    (typeof clinical?.formatCompactDateTime === "function" &&
      att.fechaRaw &&
      clinical.formatCompactDateTime(att.fechaRaw)) ||
    att.fechaDisplay;

  // Discreet contextual 3rd line only when it adds distinct clinical context
  const showContextSubline = Boolean(
    otherProviders ||
      state.mode === "patientHistory" ||
      att.flags.esUrgencia ||
      (att.tipoDeAtencion && /tlm|telemed|urgenc|hosp|proced/i.test(att.tipoDeAtencion))
  );
  const contextParts = [att.tipoDeAtencion, otherProviders].filter(Boolean);
  const contextLine =
    showContextSubline && contextParts.length > 0
      ? el("div", {
          className: "patient-banner-context",
          title: contextParts.join(" · "),
          text: contextParts.join(" · "),
        })
      : null;

  const backToListBtn =
    state.readerExpanded && onCollapseReader
      ? el("button", {
          className: "banner-back-list-btn",
          type: "button",
          title: "Volver a vista dividida con la lista (Esc)",
          text: "← Lista",
          onClick: (e) => {
            e.stopPropagation();
            onCollapseReader();
          },
        })
      : null;

  return el("div", { className: "patient-banner" }, [
    el("div", { className: "patient-banner-top" }, [
      backToListBtn,
      el("div", { className: "patient-name-wrap" }, [
        el("h2", {
          className: "patient-banner-name phi",
          text: cleanName,
          title: att.patientName,
        }),
        att.flags.abierta &&
          resolvedStatus?.key !== "iniciado" &&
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
      el("span", {
        className: "badge badge-teal banner-date-pill",
        text: compactDate,
        title: [att.fechaDisplay, att.tipoDeAtencion].filter(Boolean).join(" · "),
      }),
    ]),
    el("div", { className: "patient-banner-bottom" }, [
      el("div", { className: "patient-banner-meta" }, [...metaParts, ...encBadges]),
      el("div", { className: "patient-banner-actions" }, actions),
    ]),
    contextLine,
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

function renderEmittedDocumentsSection(
  att,
  { clinical, onOpenDoc, onOpenDocGroup, onOpenRxText = null, registerOpenMenu = null }
) {
  if (att?.isScheduledOnly) return null;
  const docs = clinical.getEmittedDocuments(att);

  if (docs.length === 0) {
    if (att.detailLoading && !att.docsHydrated) {
      return el("section", { className: "docs-bar is-minimal" }, [
        el("div", { className: "doc-status-strip" }, [
          el("span", { className: "doc-status-chip loading" }, [
            el("span", { className: "spinner spinner-xs" }),
            el("span", { text: "Verificando documentos emitidos…" }),
          ]),
        ]),
      ]);
    }
    // Visual silence when no documents were emitted (saves ~55px and lifts Anamnesis)
    return null;
  }

  const byKind = new Map();
  for (const d of docs) {
    if (!byKind.has(d.kind)) byKind.set(d.kind, []);
    byKind.get(d.kind).push(d);
  }

  const kindDefs = [
    { kind: "receta", code: "Rx", name: "Receta", cls: "doc-icon-rx" },
    { kind: "orden", code: "OA", name: "OA", cls: "doc-icon-oa" },
    { kind: "interconsulta", code: "IC", name: "IC", cls: "doc-icon-ic" },
    { kind: "examen", code: "Ex", name: "Exámenes", cls: "doc-icon-ex" },
  ];

  const statusChips = [];
  for (const def of kindDefs) {
    const group = byKind.get(def.kind) || [];
    if (!group.length) continue;

    const chipLabel =
      group.length === 1 && group[0].label
        ? group[0].label.replace(/^Receta\s+/i, "").slice(0, 26)
        : `${def.name} (${group.length})`;

    if (def.kind === "receta" && typeof onOpenRxText === "function") {
      statusChips.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: `doc-status-chip active ${def.cls} doc-rx-menu-trigger`,
          menuClass: "print-menu doc-rx-menu",
          triggerTitle: `Receta (texto rápido o PDF): ${group.map((g) => g.label).join(" | ")}`,
          triggerAriaLabel: "Opciones de receta",
          menuAriaLabel: "Opciones de receta",
          triggerChildren: [
            el("span", { className: "doc-chip-code", text: def.code }),
            el("span", { text: chipLabel }),
            el("span", { className: "print-caret", text: "▾" }),
          ],
          items: [
            {
              className: "print-menu-item doc-rx-menu-item",
              dataset: { rxMenuAction: "text" },
              children: [
                svgIcon("fileText", 12),
                el("span", { text: "Ver texto rápido (sin PDF)" }),
              ],
              onSelect: () => onOpenRxText(att, group),
            },
            {
              className: "print-menu-item doc-rx-menu-item",
              dataset: { rxMenuAction: "pdf" },
              children: [
                svgIcon("printer", 12),
                el("span", { text: "Imprimir / ver PDF" }),
              ],
              onSelect: () =>
                onOpenDocGroup ? onOpenDocGroup(group) : onOpenDoc(group[0], "preview"),
            },
          ],
          registerOpenMenu,
        })
      );
      continue;
    }

    statusChips.push(
      el(
        "button",
        {
          className: `doc-status-chip active ${def.cls}`,
          type: "button",
          title: `Imprimir ${def.name}: ${group.map((g) => g.label).join(" | ")}`,
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (onOpenDocGroup) onOpenDocGroup(group);
            else onOpenDoc(group[0], "preview");
          },
        },
        [
          el("span", { className: "doc-chip-code", text: def.code }),
          el("span", { text: chipLabel }),
          svgIcon("printer", 11),
        ]
      )
    );
  }

  const clsByKind = {
    receta: "doc-icon-rx",
    orden: "doc-icon-oa",
    interconsulta: "doc-icon-ic",
    examen: "doc-icon-ex",
  };

  const hasExpandableDetails = docs.length > 1 || docs.some((d) => d.kind !== "receta");

  if (!hasExpandableDetails) {
    return el("section", { className: "docs-bar is-minimal" }, [
      el("div", { className: "doc-status-strip" }, statusChips),
    ]);
  }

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
        doc.kind === "receta" &&
          typeof onOpenRxText === "function" &&
          el(
            "button",
            {
              className: "icon-act-btn",
              type: "button",
              title: "Ver receta en texto rápido (sin PDF)",
              onClick: () => onOpenRxText(att, [doc]),
            },
            [svgIcon("fileText", 12)]
          ),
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

  // Collapsed native <details> keeps 1 clean line by default while preserving per-doc download/detail on ▾
  return el("section", { className: "docs-bar is-minimal" }, [
    el("details", { className: "doc-disclosure" }, [
      el("summary", { className: "doc-disclosure-summary" }, [
        el("div", { className: "doc-status-strip" }, statusChips),
        el("span", {
          className: "doc-disclosure-caret",
          title: "Ver detalle y descarga individual",
          text: "▾",
        }),
      ]),
      el("ul", { className: "doc-list" }, rows),
    ]),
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
    return makeSection("Anamnesis / Evolución", [
      el("div", { className: "anam-empty-edit" }, [
        el("span", {
          className: "item-sub",
          text: "Atención abierta sin anamnesis guardada aún.",
        }),
        el(
          "button",
          {
            className: "primary-sm-btn",
            type: "button",
            dataset: { detailAction: "edit-anamnesis" },
            onClick: () => onClinicalAction(att, "edit-anamnesis"),
          },
          [svgIcon("edit", 11), el("span", { text: "Redactar en Eloísa" })]
        ),
      ]),
    ]);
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
          text: "✎ Editar",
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

    dom.detailEmpty.classList.add("hidden");
    dom.detailContentWrap.classList.remove("hidden");

    const actionsMenuNode = visible.length
      ? buildActionsMenuWrap(visible[0], {
          state,
          clinical,
          onClinicalAction: callbacks.onClinicalAction,
          registerOpenMenu,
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
    const copyCtx = {
      state,
      clinical,
      onCopy: callbacks.onCopy,
      onClinicalAction: callbacks.onClinicalAction,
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
      renderScheduledAppointmentSection(att, {
        state,
        clinical,
        onOpenHistory: callbacks.onOpenHistory,
        onClinicalAction: callbacks.onClinicalAction,
      }),
      renderAmendedSection(att),
      renderEmittedDocumentsSection(att, {
        clinical,
        onOpenDoc: callbacks.onOpenDoc,
        onOpenDocGroup: callbacks.onOpenDocGroup,
        onOpenRxText: callbacks.onOpenRxText,
        registerOpenMenu,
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
