/**
 * Longitudinal patient timeline renderer (reverse-chronological continuous view).
 */
import { el, buildHighlightedNodes } from "./dom.js";

/**
 * Builds the DOM nodes for the patient's longitudinal timeline view.
 *
 * @param {{
 *   state: any,
 *   visible: any[],
 *   clinical: any,
 *   actionsMenuNode: HTMLElement | null,
 *   callbacks: {
 *     onCopy: (text: string, msg: string) => void,
 *     onSelectFromTimeline: (att: any) => void,
 *     onOpenDoc: (doc: any, mode: string) => void,
 *   },
 * }} opts
 * @returns {HTMLElement[]}
 */
export function buildTimelineNodes({ state, visible, clinical, actionsMenuNode, callbacks }) {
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
      actionsMenuNode,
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

  return [header, el("div", { className: "timeline-list" }, entries)];
}
