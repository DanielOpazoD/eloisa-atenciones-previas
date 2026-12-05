/**
 * Longitudinal patient timeline renderer (reverse-chronological continuous view)
 * with subtle year dividers, a "Solo médicas" toggle, and calm visual hierarchy.
 */
import { el, svgIcon, createDropdownMenu, buildHighlightedNodes } from "./dom.js";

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

    if (rxDocs.length > 0 && typeof callbacks.onOpenRxText === "function") {
      docActionNodes.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: "doc-act-btn doc-icon-rx doc-rx-menu-trigger",
          menuClass: "print-menu doc-rx-menu",
          triggerTitle: `Receta (texto rápido o PDF): ${rxDocs.map((g) => g.label).join(" | ")}`,
          triggerAriaLabel: "Opciones de receta",
          menuAriaLabel: "Opciones de receta",
          triggerChildren: [
            el("span", { text: rxDocs.length > 1 ? `Rx (${rxDocs.length})` : "Rx" }),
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
              onSelect: () => callbacks.onOpenRxText(att, rxDocs),
            },
            {
              className: "print-menu-item doc-rx-menu-item",
              dataset: { rxMenuAction: "pdf" },
              children: [
                svgIcon("printer", 12),
                el("span", { text: "Imprimir / ver PDF" }),
              ],
              onSelect: () =>
                callbacks.onOpenDocGroup
                  ? callbacks.onOpenDocGroup(rxDocs)
                  : callbacks.onOpenDoc(rxDocs[0], "preview"),
            },
          ],
          registerOpenMenu,
        })
      );
    } else {
      for (const doc of rxDocs) {
        docActionNodes.push(
          el("button", {
            className: "doc-act-btn",
            type: "button",
            text: `${doc.code} PDF`,
            title: `Ver / imprimir ${doc.label}`,
            onClick: () => callbacks.onOpenDoc(doc, "preview"),
          })
        );
      }
    }

    for (const doc of nonRxDocs) {
      docActionNodes.push(
        el("button", {
          className: "doc-act-btn",
          type: "button",
          text: `${doc.code} PDF`,
          title: `Ver / imprimir ${doc.label}`,
          onClick: () => callbacks.onOpenDoc(doc, "preview"),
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
