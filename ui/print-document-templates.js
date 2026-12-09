/**
 * Printable clinical document stylesheet and XSS-safe DOM builders for
 * `ui/print-document.js`. Uses ONLY createElement/textContent — zero HTML injection.
 */

export const PRINT_STYLES = `
@page {
  size: A4;
  margin: 14mm 13mm;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 11px;
  line-height: 1.42;
  color: #0f172a;
  background: #ffffff;
}
.sheet {
  max-width: 820px;
  margin: 0 auto;
  padding: 18px 20px 32px;
}
@media print {
  .sheet {
    max-width: none;
    padding: 0;
  }
}
.doc-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 10px;
  border-bottom: 2px solid #00796b;
  margin-bottom: 12px;
}
.doc-kicker {
  font-size: 9.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #00796b;
  margin: 0 0 2px;
}
.doc-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: #0f172a;
}
.doc-subtitle {
  margin: 2px 0 0;
  font-size: 10.5px;
  color: #475569;
}
.doc-meta {
  text-align: right;
  font-size: 9.5px;
  color: #475569;
  line-height: 1.45;
  flex-shrink: 0;
}
.patient-box {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  padding: 8px 11px;
  background: #f0faf9;
  border: 1px solid #cce7e4;
  border-radius: 6px;
  margin-bottom: 12px;
}
.patient-field {
  font-size: 10.5px;
}
.patient-field strong {
  color: #00695c;
  margin-right: 4px;
}
.summary-box {
  padding: 8px 11px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #f8fafc;
  margin-bottom: 14px;
  break-inside: avoid;
}
.summary-title {
  margin: 0 0 5px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #334155;
}
.summary-row {
  margin: 3px 0;
  font-size: 10.5px;
}
.summary-row.danger strong {
  color: #b91c1c;
}
.enc-card {
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  margin-bottom: 11px;
  background: #ffffff;
}
.enc-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: #f1f5f9;
  border-bottom: 1px solid #cbd5e1;
  border-radius: 5px 5px 0 0;
  break-after: avoid;
}
.enc-head-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.enc-date {
  font-weight: 700;
  color: #00695c;
  font-size: 11px;
}
.enc-type {
  font-weight: 600;
  color: #0f172a;
}
.enc-provider {
  font-size: 10px;
  color: #475569;
}
.enc-badges {
  display: inline-flex;
  gap: 4px;
}
.badge {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 9px;
  font-weight: 700;
  background: #e2e8f0;
  color: #334155;
}
.badge-red { background: #fee2e2; color: #b91c1c; }
.badge-amber { background: #fef3c7; color: #92400e; }
.enc-body {
  padding: 7px 10px;
}
.sec {
  margin-bottom: 6px;
}
.sec:last-child {
  margin-bottom: 0;
}
.sec-label {
  font-size: 9.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #475569;
  margin: 0 0 2px;
}
.mc-line {
  background: #f8fafc;
  border-left: 3px solid #00796b;
  padding: 3px 7px;
  margin: 0 0 4px;
  font-size: 10.5px;
}
.prose {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 10.5px;
}
.plain-list {
  margin: 0;
  padding-left: 16px;
}
.plain-list li {
  margin: 1px 0;
  font-size: 10.5px;
}
.suspended {
  text-decoration: line-through;
  color: #64748b;
}
.empty-msg {
  padding: 20px;
  text-align: center;
  color: #64748b;
  border: 1px dashed #cbd5e1;
  border-radius: 6px;
}
`;

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {Node | string | false | null | undefined} PrintChild
 */

/**
 * @param {Document} doc
 * @param {string} tag
 * @param {string} [className]
 * @param {string | number | null} [text]
 * @param {PrintChild[]} [children]
 */
export function printNode(doc, tag, className, text, children) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text != null && text !== "") el.textContent = String(text);
  if (Array.isArray(children)) {
    for (const child of children) {
      if (!child) continue;
      el.appendChild(typeof child === "string" ? doc.createTextNode(child) : child);
    }
  }
  return el;
}

/** @param {Document} doc @param {string} label @param {PrintChild[]} contentNodes */
export function buildSectionBlock(doc, label, contentNodes) {
  const block = printNode(doc, "div", "sec", null, [
    printNode(doc, "div", "sec-label", label),
    ...contentNodes,
  ]);
  block.setAttribute("data-sec", label);
  return block;
}

/**
 * @param {Document} doc
 * @param {Attention} att
 * @param {ClinicalDomainApi} clinical
 * @param {string[] | null} [onlySections] printable labels to keep; `null` keeps all
 */
export function buildEncounterCard(doc, att, clinical, onlySections = null) {
  const providerText = (att.funcionarios || [])
    .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
    .join(", ");

  const badges = [];
  if (att.flags?.esUrgencia) badges.push(printNode(doc, "span", "badge badge-red", "Urgencia"));
  if (att.flags?.esENO) badges.push(printNode(doc, "span", "badge badge-amber", "ENO"));
  if (att.flags?.enmendada) badges.push(printNode(doc, "span", "badge badge-amber", "Enmendada"));
  if (att.flags?.abierta) badges.push(printNode(doc, "span", "badge badge-amber", "Abierta"));

  const head = printNode(doc, "div", "enc-head", null, [
    printNode(doc, "div", "enc-head-left", null, [
      printNode(doc, "span", "enc-date", att.fechaDisplay || "Sin fecha"),
      att.tipoDeAtencion && printNode(doc, "span", "enc-type", `· ${att.tipoDeAtencion}`),
      providerText && printNode(doc, "span", "enc-provider", `· ${providerText}`),
    ]),
    badges.length > 0 && printNode(doc, "div", "enc-badges", null, badges),
  ]);

  const sections = [];

  if (att.diagnosticos?.length) {
    const items = att.diagnosticos.map((d) => {
      const label = clinical.getPrimaryDiagnosisLabel(d);
      return printNode(doc, "li", "", `${label}${d.esENO ? " (ENO)" : ""}`);
    });
    sections.push(buildSectionBlock(doc, "Diagnósticos", [printNode(doc, "ul", "plain-list", null, items)]));
  }

  if (att.anamnesis?.length) {
    const anamNodes = [];
    for (const a of att.anamnesis) {
      if (a.motivo) {
        anamNodes.push(
          printNode(doc, "div", "mc-line", null, [
            printNode(doc, "strong", "", "MC: "),
            a.motivo,
          ])
        );
      }
      if (a.etapa) anamNodes.push(printNode(doc, "div", "enc-provider", a.etapa));
      if (a.historia) anamNodes.push(printNode(doc, "p", "prose", a.historia));
    }
    if (anamNodes.length) {
      sections.push(buildSectionBlock(doc, "Anamnesis / Evolución", anamNodes));
    }
  }

  if (att.prescripciones?.length || att.tratamientoPaciente?.length) {
    const rxItems = [];
    for (const p of att.prescripciones || []) {
      const text = clinical.formatSimplifiedPrescription(p);
      const suffix = p.suspendido ? " [SUSPENDIDO]" : "";
      rxItems.push(printNode(doc, "li", p.suspendido ? "suspended" : "", `${text}${suffix}`));
    }
    for (const tp of att.tratamientoPaciente || []) {
      rxItems.push(printNode(doc, "li", "", [tp.text, tp.extra].filter(Boolean).join(": ")));
    }
    sections.push(
      buildSectionBlock(doc, "Recetas", [printNode(doc, "ul", "plain-list", null, rxItems)])
    );
  }

  const controls = clinical.getCleanIndicationsAndControls(att);
  if (controls.length) {
    const items = controls.map((c) =>
      printNode(doc, "li", "", [c.main, c.sub ? `(${c.sub})` : ""].filter(Boolean).join(" "))
    );
    sections.push(
      buildSectionBlock(doc, "Indicaciones y controles", [printNode(doc, "ul", "plain-list", null, items)])
    );
  }

  if (att.especialidadesDerivadas?.length) {
    const items = att.especialidadesDerivadas.map((ic) =>
      printNode(
        doc,
        "li",
        "",
        `${ic.descripcion}${ic.tieneContrarreferencias ? " (con contrarreferencia)" : ""}`
      )
    );
    sections.push(
      buildSectionBlock(doc, "Interconsultas emitidas", [printNode(doc, "ul", "plain-list", null, items)])
    );
  }

  if (
    att.examenesSolicitados?.length ||
    att.ordenesLaboratorio?.length ||
    att.pruebasDiagnosticas?.length
  ) {
    const items = [];
    for (const ex of att.examenesSolicitados || []) {
      items.push(printNode(doc, "li", "", [ex.text, ex.extra].filter(Boolean).join(" · ")));
    }
    for (const lab of att.ordenesLaboratorio || []) {
      items.push(printNode(doc, "li", "", typeof lab === "string" ? lab : lab.descripcion));
    }
    for (const pd of att.pruebasDiagnosticas || []) {
      items.push(printNode(doc, "li", "", [pd.descripcion, pd.estado].filter(Boolean).join(" · ")));
    }
    sections.push(
      buildSectionBlock(doc, "Exámenes y pruebas diagnósticas", [printNode(doc, "ul", "plain-list", null, items)])
    );
  }

  if (att.examenesFisicos?.length) {
    const items = att.examenesFisicos.map((ef) =>
      printNode(doc, "li", "", [ef.text, ef.extra].filter(Boolean).join(" · "))
    );
    sections.push(buildSectionBlock(doc, "Examen físico", [printNode(doc, "ul", "plain-list", null, items)]));
  }

  if (att.categorizacionUrgencia?.length || att.evolucionUrgencia?.length) {
    const urgNodes = [];
    for (const cat of att.categorizacionUrgencia || []) {
      urgNodes.push(
        printNode(doc, "div", "prose", [cat.nivel, cat.fecha, cat.motivo].filter(Boolean).join(" · "))
      );
    }
    for (const ev of att.evolucionUrgencia || []) {
      urgNodes.push(
        printNode(doc, "p", "prose", [ev.fecha, ev.funcionario, ev.texto].filter(Boolean).join(" · "))
      );
    }
    sections.push(buildSectionBlock(doc, "Urgencia", urgNodes));
  }

  if (att.licencias?.length) {
    const items = att.licencias.map((l) => printNode(doc, "li", "", l));
    sections.push(buildSectionBlock(doc, "Licencias médicas", [printNode(doc, "ul", "plain-list", null, items)]));
  }

  if (att.observacionPostCierre) {
    sections.push(
      buildSectionBlock(doc, "Observación post-cierre", [
        printNode(
          doc,
          "p",
          "prose",
          [att.fechaPostCierre, att.observacionPostCierre].filter(Boolean).join(" · ")
        ),
      ])
    );
  }

  const shown = onlySections
    ? sections.filter((block) => onlySections.includes(block.getAttribute("data-sec") || ""))
    : sections;
  if (!shown.length) {
    shown.push(printNode(doc, "div", "enc-provider", "Sin texto clínico adicional registrado."));
  }

  return printNode(doc, "article", "enc-card", null, [
    head,
    printNode(doc, "div", "enc-body", null, shown),
  ]);
}
