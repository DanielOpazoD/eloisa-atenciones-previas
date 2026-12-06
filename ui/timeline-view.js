/**
 * Longitudinal patient timeline renderer (reverse-chronological continuous view)
 * with subtle year dividers, a "Solo médicas" toggle, and calm visual hierarchy.
 */
import { el, createDropdownMenu, buildHighlightedNodes } from "./dom.js";
import {
  resolveEncounterAttachments,
  buildRxMenuItems,
  buildDocGroupMenuItems,
  buildAttachmentMenuItems,
} from "./doc-menus.js";

function extractYearLabel(att) {
  const raw = String(att?.fechaRaw || "");
  const m = raw.match(/^(\d{4})/);
  if (m) return m[1];
  const disp = String(att?.fechaDisplay || "");
  const m2 = disp.match(/\b(20\d{2}|19\d{2})\b/);
  return m2 ? m2[1] : "";
}

/**
 * Builds the DOM nodes for the patient's longitudinal timeline view.
 *
 * @param {{
 *   state: any,
 *   visible: any[],
 *   clinical: any,
 *   actionsMenuNode: HTMLElement | null,
 *   registerOpenMenu?: ((entry: { wrap: HTMLElement, close: () => void } | null) => void) | null,
 *   callbacks: {
 *     onCopy: (text: string, msg: string) => void,
 *     onSelectFromTimeline: (att: any) => void,
 *     onOpenDoc: (doc: any, mode: string) => void,
 *     onOpenDocGroup?: (docs: any[]) => void,
 *     onOpenRxText?: (att: any, docs: any[]) => void,
 *     onOpenAttachment?: (att: any, doc: any) => void,
 *     getPatientExtras?: (att: any) => any,
 *     onToggleTimelineOnlyMedical?: () => void,
 *   },
 * }} opts
 * @returns {HTMLElement[]}
 */
export function buildTimelineNodes({
  state,
  visible,
  clinical,
  actionsMenuNode,
  registerOpenMenu = null,
  callbacks,
}) {
  const query = state.searchQuery;

  if (!visible.length) {
    return [
      el("div", {
        className: "list-empty",
        text: state.patientLoading
          ? "Cargando cronología clínica del paciente…"
          : "No hay atenciones registradas en este rango.",
      }),
    ];
  }

  const isMedFn =
    typeof clinical?.isMedicalAttention === "function"
      ? (att) => clinical.isMedicalAttention(att)
      : () => true;

  const medicalCount = visible.filter(isMedFn).length;
  const onlyMedical = Boolean(state.timelineOnlyMedical);
  const shown = onlyMedical ? visible.filter(isMedFn) : visible;

  const patientDisplayName =
    (typeof clinical?.formatOrderPatientName === "function" &&
      clinical.formatOrderPatientName(state.patientContext?.patientName || visible[0].patientName)) ||
    state.patientContext?.patientName ||
    visible[0].patientName;

  const header = el("div", { className: "timeline-header" }, [
    el("div", { className: "timeline-title" }, [
      el("strong", {
        className: "phi",
        text: patientDisplayName,
        title: state.patientContext?.patientName || visible[0].patientName,
      }),
      el("span", {
        className: "timeline-sub",
        text: onlyMedical
          ? ` · ${shown.length} médicas de ${visible.length}`
          : ` · ${visible.length} atenci${visible.length === 1 ? "ón" : "ones"}`,
      }),
    ]),
    el("div", { className: "timeline-header-actions" }, [
      callbacks.onToggleTimelineOnlyMedical &&
        medicalCount > 0 &&
        medicalCount < visible.length &&
        el("button", {
          className: `chip-btn timeline-med-toggle${onlyMedical ? " active" : ""}`,
          type: "button",
          "aria-pressed": String(onlyMedical),
          dataset: { timelineAction: "toggle-medical" },
          title: "Mostrar solo atenciones médicas en la cronología",
          text: `Solo médicas (${medicalCount})`,
          onClick: () => callbacks.onToggleTimelineOnlyMedical(),
        }),
      actionsMenuNode,
      el("button", {
        className: "action-chip",
        type: "button",
        text: "Copiar últimas 5",
        onClick: () =>
          callbacks.onCopy(
            clinical.buildTimelineTextSummary(shown, 5),
            "Cronología clínica copiada"
          ),
      }),
    ]),
  ]);

  if (!shown.length) {
    return [
      header,
      el("div", {
        className: "list-empty",
        text: "No hay atenciones médicas en este rango. Desactiva «Solo médicas» para ver todas.",
      }),
    ];
  }

  const listNodes = [];
  let currentYear = "";

  for (const att of shown) {
    const year = extractYearLabel(att);
    if (year && year !== currentYear) {
      currentYear = year;
      listNodes.push(
        el("div", { className: "timeline-year-sep", dataset: { timelineYear: year } }, [
          el("span", { text: year }),
        ])
      );
    }

    const isMedical = isMedFn(att);
    const diagText = att.diagnosticos
      .map((d) => clinical.getPrimaryDiagnosisLabel(d))
      .filter(Boolean)
      .join(" · ");
    const activeRx = att.prescripciones
      .filter((p) => !p.suspendido)
      .map((p) => clinical.formatSimplifiedPrescription(p));
    const docs = clinical.getEmittedDocuments(att);
    const rxDocs = docs.filter((d) => d.kind === "receta");
    const nonRxDocs = docs.filter((d) => d.kind !== "receta");
    const docActionNodes = [];

    if (rxDocs.length > 0 && (typeof callbacks.onOpenRxText === "function" || rxDocs.length > 1)) {
      const isMultiRx = rxDocs.length > 1;
      docActionNodes.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: `doc-act-btn doc-icon-rx doc-rx-menu-trigger${isMultiRx ? " doc-group-menu-trigger" : ""}`,
          menuClass: isMultiRx ? "print-menu doc-group-menu" : "print-menu doc-rx-menu",
          triggerTitle: isMultiRx
            ? `Recetas (${rxDocs.length} · texto rápido o elegir PDF): ${rxDocs.map((g) => g.label).join(" | ")}`
            : `Receta (texto rápido o PDF): ${rxDocs.map((g) => g.label).join(" | ")}`,
          triggerAriaLabel: isMultiRx ? `Ver ${rxDocs.length} recetas` : "Opciones de receta",
          menuAriaLabel: isMultiRx ? `Recetas (${rxDocs.length})` : "Opciones de receta",
          triggerChildren: [
            el("span", { text: isMultiRx ? `Rx (${rxDocs.length})` : "Rx" }),
            el("span", { className: "print-caret", text: "▾" }),
          ],
          items: buildRxMenuItems(att, rxDocs, {
            onOpenRxText: callbacks.onOpenRxText || null,
            onOpenSingleDoc: (doc) => callbacks.onOpenDoc(doc, "preview"),
            onOpenAllDocs: (docsList) =>
              callbacks.onOpenDocGroup
                ? callbacks.onOpenDocGroup(docsList)
                : callbacks.onOpenDoc(docsList[0], "preview"),
          }),
          registerOpenMenu,
        })
      );
    } else if (rxDocs.length === 1) {
      const doc = rxDocs[0];
      docActionNodes.push(
        el("button", {
          className: "doc-act-btn doc-icon-rx",
          type: "button",
          text: `${doc.code} PDF`,
          title: `Ver / imprimir ${doc.label}`,
          onClick: () => callbacks.onOpenDoc(doc, "preview"),
        })
      );
    }

    const nonRxByKind = new Map();
    for (const doc of nonRxDocs) {
      if (!nonRxByKind.has(doc.kind)) nonRxByKind.set(doc.kind, []);
      nonRxByKind.get(doc.kind).push(doc);
    }

    const kindCls = {
      orden: "doc-icon-oa",
      interconsulta: "doc-icon-ic",
      examen: "doc-icon-ex",
    };
    const kindNames = {
      orden: "Orden de atención",
      interconsulta: "Interconsulta",
      examen: "Exámenes",
    };

    for (const [kind, group] of nonRxByKind.entries()) {
      const code = kind === "examen" ? "Ex" : group[0]?.code || "Doc";
      const cls = kindCls[kind] || "doc-icon-ex";
      const fallbackName = kindNames[kind] || code;
      if (group.length > 1) {
        docActionNodes.push(
          createDropdownMenu({
            wrapClass: "print-menu-wrap doc-rx-menu-wrap",
            triggerClass: `doc-act-btn ${cls} doc-group-menu-trigger`,
            menuClass: "print-menu doc-group-menu",
            triggerTitle: `${code} (${group.length}): ${group.map((g) => g.label).join(" | ")}`,
            triggerAriaLabel: `Ver ${group.length} ${code}`,
            menuAriaLabel: `Detalle de ${code}`,
            triggerChildren: [
              el("span", { text: `${code} (${group.length})` }),
              el("span", { className: "print-caret", text: "▾" }),
            ],
            items: buildDocGroupMenuItems(group, {
              kind,
              fallbackName,
              onOpenSingleDoc: (doc) => callbacks.onOpenDoc(doc, "preview"),
              onOpenAllDocs: (docsList) =>
                callbacks.onOpenDocGroup
                  ? callbacks.onOpenDocGroup(docsList)
                  : callbacks.onOpenDoc(docsList[0], "preview"),
            }),
            registerOpenMenu,
          })
        );
      } else {
        const doc = group[0];
        docActionNodes.push(
          el("button", {
            className: `doc-act-btn ${cls}`,
            type: "button",
            text: `${doc.code} PDF`,
            title: `Ver / imprimir ${doc.label}`,
            onClick: () => callbacks.onOpenDoc(doc, "preview"),
          })
        );
      }
    }

    const attAttachments = resolveEncounterAttachments(
      att,
      clinical,
      callbacks.getPatientExtras || null
    );
    if (attAttachments.length === 1 && typeof callbacks.onOpenAttachment === "function") {
      const a = attAttachments[0];
      const tag = a.studyType?.isSpecific ? `Adj · ${a.studyType.shortLabel}` : "Adjunto";
      docActionNodes.push(
        el("button", {
          className: "doc-act-btn doc-icon-adj",
          type: "button",
          disabled: Boolean(a.restricted),
          text: `${tag} ↗`,
          title: `Abrir archivo adjunto (${a.studyType?.label || "Adjunto"}): ${a.fileName}`,
          onClick: () => callbacks.onOpenAttachment(att, a),
        })
      );
    } else if (attAttachments.length > 1 && typeof callbacks.onOpenAttachment === "function") {
      docActionNodes.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: "doc-act-btn doc-icon-adj doc-group-menu-trigger",
          menuClass: "print-menu doc-group-menu",
          triggerTitle: `Archivos adjuntos (${attAttachments.length})`,
          triggerAriaLabel: `Ver ${attAttachments.length} archivos adjuntos`,
          menuAriaLabel: "Archivos adjuntos",
          triggerChildren: [
            el("span", { text: `Adj (${attAttachments.length})` }),
            el("span", { className: "print-caret", text: "▾" }),
          ],
          items: buildAttachmentMenuItems(att, attAttachments, {
            onOpenAttachment: callbacks.onOpenAttachment,
          }),
          registerOpenMenu,
        })
      );
    }

    listNodes.push(
      el(
        "div",
        { className: `timeline-entry${isMedical ? "" : " is-non-medical"}` },
        [
          el("div", { className: "timeline-entry-head" }, [
            el("div", { className: "timeline-meta" }, [
              el("span", {
                className: `badge ${isMedical ? "badge-teal" : "badge-slate"}`,
                text: att.fechaDisplay,
              }),
              att.tipoDeAtencion &&
                el("span", { className: "timeline-type", text: att.tipoDeAtencion }),
              att.funcionarios[0]?.nombre &&
                el("span", { className: "timeline-doc", text: `· ${att.funcionarios[0].nombre}` }),
            ]),
            el("button", {
              className: "mini-link-btn",
              type: "button",
              text: "Abrir",
              title: "Abrir detalle completo de esta atención",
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
          docActionNodes.length > 0 &&
            el("div", { className: "item-badges" }, docActionNodes),
        ]
      )
    );
  }

  return [header, el("div", { className: "timeline-list" }, listNodes)];
}
