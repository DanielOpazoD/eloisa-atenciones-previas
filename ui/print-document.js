/**
 * Pure, XSS-safe clinical print document builder for multi-encounter exports
 * ("Todas las atenciones médicas" and "Toda la ficha clínica").
 * Uses ONLY createElement/textContent — zero innerHTML/outerHTML/document.write.
 */

const PRINT_STYLES = `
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

function node(doc, tag, className, text, children) {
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

function collectConsolidatedAntecedentes(attentions, clinical) {
  const buckets = {
    alergias: new Map(),
    medicos: new Map(),
    quirurgicos: new Map(),
    familiares: new Map(),
    habitos: new Map(),
  };

  for (const att of attentions) {
    const ant = att?.antecedentes;
    if (!ant) continue;
    for (const key of Object.keys(buckets)) {
      for (const item of ant[key] || []) {
        const label = clinical.cleanText(item?.text);
        if (!label) continue;
        const norm = clinical.stripAccents(label);
        if (!buckets[key].has(norm)) buckets[key].set(norm, label);
      }
    }
  }

  return {
    alergias: Array.from(buckets.alergias.values()),
    medicos: Array.from(buckets.medicos.values()),
    quirurgicos: Array.from(buckets.quirurgicos.values()),
    familiares: Array.from(buckets.familiares.values()),
    habitos: Array.from(buckets.habitos.values()),
  };
}

function buildSectionBlock(doc, label, contentNodes) {
  const block = node(doc, "div", "sec", null, [
    node(doc, "div", "sec-label", label),
    ...contentNodes,
  ]);
  block.setAttribute("data-sec", label);
  return block;
}

/**
 * Printable section labels per reader section (`data-section-kind`), used by the
 * per-section printer menu to print only that part of an encounter.
 */
export const PRINT_SECTION_LABELS = Object.freeze({
  rx: ["Recetas"],
  plan: ["Indicaciones y controles", "Interconsultas emitidas"],
  exams: ["Exámenes y pruebas diagnósticas"],
});

/**
 * @param {Document} doc
 * @param {any} att
 * @param {any} clinical
 * @param {string[] | null} [onlySections] printable labels to keep; `null` keeps all
 */
function buildEncounterCard(doc, att, clinical, onlySections = null) {
  const providerText = (att.funcionarios || [])
    .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
    .join(", ");

  const badges = [];
  if (att.flags?.esUrgencia) badges.push(node(doc, "span", "badge badge-red", "Urgencia"));
  if (att.flags?.esENO) badges.push(node(doc, "span", "badge badge-amber", "ENO"));
  if (att.flags?.enmendada) badges.push(node(doc, "span", "badge badge-amber", "Enmendada"));
  if (att.flags?.abierta) badges.push(node(doc, "span", "badge badge-amber", "Abierta"));

  const head = node(doc, "div", "enc-head", null, [
    node(doc, "div", "enc-head-left", null, [
      node(doc, "span", "enc-date", att.fechaDisplay || "Sin fecha"),
      att.tipoDeAtencion && node(doc, "span", "enc-type", `· ${att.tipoDeAtencion}`),
      providerText && node(doc, "span", "enc-provider", `· ${providerText}`),
    ]),
    badges.length > 0 && node(doc, "div", "enc-badges", null, badges),
  ]);

  const sections = [];

  if (att.diagnosticos?.length) {
    const items = att.diagnosticos.map((d) => {
      const label = clinical.getPrimaryDiagnosisLabel(d);
      return node(doc, "li", "", `${label}${d.esENO ? " (ENO)" : ""}`);
    });
    sections.push(buildSectionBlock(doc, "Diagnósticos", [node(doc, "ul", "plain-list", null, items)]));
  }

  if (att.anamnesis?.length) {
    const anamNodes = [];
    for (const a of att.anamnesis) {
      if (a.motivo) {
        anamNodes.push(
          node(doc, "div", "mc-line", null, [
            node(doc, "strong", "", "MC: "),
            a.motivo,
          ])
        );
      }
      if (a.etapa) anamNodes.push(node(doc, "div", "enc-provider", a.etapa));
      if (a.historia) anamNodes.push(node(doc, "p", "prose", a.historia));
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
      rxItems.push(node(doc, "li", p.suspendido ? "suspended" : "", `${text}${suffix}`));
    }
    for (const tp of att.tratamientoPaciente || []) {
      rxItems.push(node(doc, "li", "", [tp.text, tp.extra].filter(Boolean).join(": ")));
    }
    sections.push(
      buildSectionBlock(doc, "Recetas", [node(doc, "ul", "plain-list", null, rxItems)])
    );
  }

  const controls = clinical.getCleanIndicationsAndControls(att);
  if (controls.length) {
    const items = controls.map((c) =>
      node(doc, "li", "", [c.main, c.sub ? `(${c.sub})` : ""].filter(Boolean).join(" "))
    );
    sections.push(
      buildSectionBlock(doc, "Indicaciones y controles", [node(doc, "ul", "plain-list", null, items)])
    );
  }

  if (att.especialidadesDerivadas?.length) {
    const items = att.especialidadesDerivadas.map((ic) =>
      node(
        doc,
        "li",
        "",
        `${ic.descripcion}${ic.tieneContrarreferencias ? " (con contrarreferencia)" : ""}`
      )
    );
    sections.push(
      buildSectionBlock(doc, "Interconsultas emitidas", [node(doc, "ul", "plain-list", null, items)])
    );
  }

  if (
    att.examenesSolicitados?.length ||
    att.ordenesLaboratorio?.length ||
    att.pruebasDiagnosticas?.length
  ) {
    const items = [];
    for (const ex of att.examenesSolicitados || []) {
      items.push(node(doc, "li", "", [ex.text, ex.extra].filter(Boolean).join(" · ")));
    }
    for (const lab of att.ordenesLaboratorio || []) {
      items.push(node(doc, "li", "", typeof lab === "string" ? lab : lab.descripcion));
    }
    for (const pd of att.pruebasDiagnosticas || []) {
      items.push(node(doc, "li", "", [pd.descripcion, pd.estado].filter(Boolean).join(" · ")));
    }
    sections.push(
      buildSectionBlock(doc, "Exámenes y pruebas diagnósticas", [node(doc, "ul", "plain-list", null, items)])
    );
  }

  if (att.examenesFisicos?.length) {
    const items = att.examenesFisicos.map((ef) =>
      node(doc, "li", "", [ef.text, ef.extra].filter(Boolean).join(" · "))
    );
    sections.push(buildSectionBlock(doc, "Examen físico", [node(doc, "ul", "plain-list", null, items)]));
  }

  if (att.categorizacionUrgencia?.length || att.evolucionUrgencia?.length) {
    const urgNodes = [];
    for (const cat of att.categorizacionUrgencia || []) {
      urgNodes.push(
        node(doc, "div", "prose", [cat.nivel, cat.fecha, cat.motivo].filter(Boolean).join(" · "))
      );
    }
    for (const ev of att.evolucionUrgencia || []) {
      urgNodes.push(
        node(doc, "p", "prose", [ev.fecha, ev.funcionario, ev.texto].filter(Boolean).join(" · "))
      );
    }
    sections.push(buildSectionBlock(doc, "Urgencia", urgNodes));
  }

  if (att.licencias?.length) {
    const items = att.licencias.map((l) => node(doc, "li", "", l));
    sections.push(buildSectionBlock(doc, "Licencias médicas", [node(doc, "ul", "plain-list", null, items)]));
  }

  if (att.observacionPostCierre) {
    sections.push(
      buildSectionBlock(doc, "Observación post-cierre", [
        node(
          doc,
          "p",
          "prose",
          [att.fechaPostCierre, att.observacionPostCierre].filter(Boolean).join(" · ")
        ),
      ])
    );
  }

  const shown = onlySections
    ? sections.filter((block) => onlySections.includes(block.getAttribute("data-sec")))
    : sections;
  if (!shown.length) {
    shown.push(node(doc, "div", "enc-provider", "Sin texto clínico adicional registrado."));
  }

  return node(doc, "article", "enc-card", null, [
    head,
    node(doc, "div", "enc-body", null, shown),
  ]);
}

/**
 * Builds a complete, standalone printable HTML Document with zero innerHTML.
 *
 * @param {{
 *   doc: Document,
 *   title: string,
 *   subtitle?: string,
 *   patient: { patientName?: string, rutFormatted?: string, ageText?: string, sexLabel?: string },
 *   attentions: any[],
 *   clinical: any,
 *   nodeName?: string,
 *   doctorName?: string,
 *   generatedAt?: string,
 *   onlySections?: string[] | null,
 * }} opts
 */
export function populatePrintableClinicalDocument({
  doc,
  title,
  subtitle = "",
  patient,
  attentions,
  clinical,
  nodeName = "Hospital Hanga Roa",
  doctorName = "",
  generatedAt = "",
  onlySections = null,
}) {
  const list = Array.isArray(attentions) ? attentions : [];

  const metaCharset = doc.createElement("meta");
  metaCharset.setAttribute("charset", "UTF-8");
  const titleEl = doc.createElement("title");
  titleEl.textContent = title || "Ficha Clínica";
  const styleEl = doc.createElement("style");
  styleEl.textContent = PRINT_STYLES;

  if (doc.head) {
    doc.head.replaceChildren(metaCharset, titleEl, styleEl);
  }

  const header = node(doc, "header", "doc-header", null, [
    node(doc, "div", "", null, [
      node(doc, "p", "doc-kicker", `${nodeName} · Eloísa`),
      node(doc, "h1", "doc-title", title),
      subtitle && node(doc, "p", "doc-subtitle", subtitle),
    ]),
    node(doc, "div", "doc-meta", null, [
      generatedAt && node(doc, "div", "", `Generado: ${generatedAt}`),
      doctorName && node(doc, "div", "", `Emitido por: ${doctorName}`),
      node(
        doc,
        "div",
        "",
        `${list.length} atenci${list.length === 1 ? "ón" : "ones"} incluida${list.length === 1 ? "" : "s"}`
      ),
    ]),
  ]);

  const patientBox = node(doc, "section", "patient-box", null, [
    patient?.patientName &&
      node(doc, "div", "patient-field", null, [
        node(doc, "strong", "", "Paciente:"),
        patient.patientName,
      ]),
    patient?.rutFormatted &&
      node(doc, "div", "patient-field", null, [
        node(doc, "strong", "", "RUN:"),
        patient.rutFormatted,
      ]),
    patient?.ageText &&
      node(doc, "div", "patient-field", null, [
        node(doc, "strong", "", "Edad:"),
        patient.ageText,
      ]),
    patient?.sexLabel &&
      node(doc, "div", "patient-field", null, [
        node(doc, "strong", "", "Sexo:"),
        patient.sexLabel,
      ]),
  ]);

  const ant = collectConsolidatedAntecedentes(list, clinical);
  const antRows = [];
  if (ant.alergias.length) {
    antRows.push(
      node(doc, "div", "summary-row danger", null, [
        node(doc, "strong", "", "Alergias: "),
        ant.alergias.join(" · "),
      ])
    );
  }
  if (ant.medicos.length) {
    antRows.push(
      node(doc, "div", "summary-row", null, [
        node(doc, "strong", "", "Mórbidos médicos: "),
        ant.medicos.join(" · "),
      ])
    );
  }
  if (ant.quirurgicos.length) {
    antRows.push(
      node(doc, "div", "summary-row", null, [
        node(doc, "strong", "", "Quirúrgicos: "),
        ant.quirurgicos.join(" · "),
      ])
    );
  }
  if (ant.familiares.length) {
    antRows.push(
      node(doc, "div", "summary-row", null, [
        node(doc, "strong", "", "Familiares: "),
        ant.familiares.join(" · "),
      ])
    );
  }
  if (ant.habitos.length) {
    antRows.push(
      node(doc, "div", "summary-row", null, [
        node(doc, "strong", "", "Hábitos: "),
        ant.habitos.join(" · "),
      ])
    );
  }

  const summaryBox =
    antRows.length > 0 && !onlySections
      ? node(doc, "section", "summary-box", null, [
          node(doc, "h2", "summary-title", "Antecedentes consolidados"),
          ...antRows,
        ])
      : null;

  const encounterNodes =
    list.length > 0
      ? list.map((att) => buildEncounterCard(doc, att, clinical, onlySections))
      : [node(doc, "div", "empty-msg", "No se encontraron atenciones para imprimir.")];

  const sheet = node(doc, "main", "sheet", null, [
    header,
    patientBox,
    summaryBox,
    ...encounterNodes,
  ]);

  if (doc.body) {
    doc.body.replaceChildren(sheet);
  }
  return doc;
}

/**
 * Generates a serialized HTML string for a standalone printable clinical report
 * using browser DOM + XMLSerializer (strictly zero innerHTML/outerHTML).
 */
export function buildPrintableHtmlString(opts) {
  const htmlDoc = document.implementation.createHTMLDocument(opts.title || "Ficha Clínica");
  populatePrintableClinicalDocument({ ...opts, doc: htmlDoc });
  const serialized = new XMLSerializer().serializeToString(htmlDoc);
  return serialized.startsWith("<!DOCTYPE") ? serialized : `<!DOCTYPE html>\n${serialized}`;
}

/**
 * Orchestrates the 3 print menu options:
 * - "current": Eloísa's official ImpresionAtencion PDF
 * - "medical": All medical encounters of the patient (formatted A4 clinical report)
 * - "full": Complete clinical record of the patient (formatted A4 clinical report)
 */
export function createPrintController({
  store,
  pdfViewer,
  callBridge,
  clinical,
  onSessionExpired,
  buildHtml = buildPrintableHtmlString,
}) {
  const { ACTIONS, ERROR_CODES } = clinical;

  function handlePrintOption(att, mode) {
    if (!att) return;
    const { state } = store;

    if (mode === "current") {
      pdfViewer.openDocs(
        [
          {
            kind: "atencion",
            id: att.id,
            attId: att.id,
            label: `Atención ${att.fechaDisplay}`,
            patientName: att.patientName,
            fileName: `Atencion_${att.id}.pdf`,
          },
        ],
        0
      );
      return;
    }

    const isMedicalOnly = mode === "medical";
    const scopeLabel = isMedicalOnly
      ? "Todas las atenciones médicas"
      : "Ficha clínica completa";
    const nameSlug = clinical.sanitizeFilePart(att.patientName || "paciente");
    const fileName = isMedicalOnly
      ? `Atenciones_Medicas_${nameSlug}.html`
      : `Ficha_Clinica_${nameSlug}.html`;

    return pdfViewer.openAsyncHtmlReport({
      title: `${scopeLabel} · ${att.patientName}`,
      loadingMessage: isMedicalOnly
        ? "Obteniendo todas las atenciones médicas del paciente desde Eloísa…"
        : "Obteniendo toda la ficha clínica del paciente desde Eloísa…",
      loadReport: async () => {
        const range = store.computeDateRange(5840);
        const res = await callBridge({
          action: ACTIONS.FETCH_PATIENT_HISTORY,
          idUsuario: att.idUsuario || state.patientContext?.idUsuario || 0,
          attentionId: att.id,
          idCita: att.idCita,
          fromDate: range.fromDate,
          toDate: range.toDate,
          abortKey: "printHistory",
        });

        if (!res || !res.ok) {
          if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
            onSessionExpired(res.error);
          }
          return {
            ok: false,
            error:
              (res && res.error) ||
              "No se pudo obtener el historial clínico del paciente desde Eloísa.",
          };
        }

        const rawList = Array.isArray(res.attentions) ? res.attentions : [];
        const allNormalized = rawList
          .map((raw) => {
            const norm = clinical.normalizeAttention(raw);
            if (!norm) return null;
            if (state.detailCache.has(norm.id)) {
              const cached = state.detailCache.get(norm.id);
              return clinical.mergeAttentionDetail(norm, cached.detail, cached.idUsuario);
            }
            return norm;
          })
          .filter(Boolean)
          .sort((a, b) => b.fechaTs - a.fechaTs);

        const selected = isMedicalOnly
          ? allNormalized.filter((a) => clinical.isMedicalAttention(a))
          : allNormalized;

        if (!selected.length) {
          return {
            ok: false,
            error: isMedicalOnly
              ? "No se encontraron atenciones médicas registradas para este paciente."
              : "No se encontraron atenciones registradas en la ficha clínica.",
          };
        }

        const generatedAt = clinical.formatDisplayDateTime(new Date());
        const html = buildHtml({
          title: scopeLabel,
          subtitle: isMedicalOnly
            ? `Filtrado por atenciones médicas (${selected.length} de ${allNormalized.length} atenciones totales)`
            : `Historial clínico completo (${selected.length} atenciones registradas)`,
          patient: {
            patientName: att.patientName,
            rutFormatted: att.rutFormatted,
            ageText: att.ageText,
            sexLabel: att.sexLabel,
          },
          attentions: selected,
          clinical,
          nodeName: state.session?.nodeName || "Hospital Hanga Roa",
          doctorName: state.session?.doctorName || "",
          generatedAt,
        });

        return {
          ok: true,
          title: `${scopeLabel} (${selected.length}) · ${att.patientName}`,
          fileName,
          html,
        };
      },
    });
  }

  /**
   * Prints one reader section (Recetas, Indicaciones, Exámenes) of a single encounter
   * as a formatted A4 sheet, without the rest of the clinical text.
   * @param {any} att
   * @param {keyof typeof PRINT_SECTION_LABELS} kind
   */
  function printSection(att, kind) {
    const labels = PRINT_SECTION_LABELS[kind];
    if (!att || !labels) return false;
    const { state } = store;
    const title = labels[0];
    const html = buildHtml({
      title,
      subtitle: [att.fechaDisplay, att.tipoDeAtencion].filter(Boolean).join(" · "),
      patient: {
        patientName: att.patientName,
        rutFormatted: att.rutFormatted,
        ageText: att.ageText,
        sexLabel: att.sexLabel,
      },
      attentions: [att],
      clinical,
      nodeName: state.session?.nodeName || "Hospital Hanga Roa",
      doctorName: state.session?.doctorName || "",
      generatedAt: clinical.formatDisplayDateTime(new Date()),
      onlySections: [...labels],
    });
    pdfViewer.openHtmlString({
      html,
      title: `${title} · ${att.patientName}`,
      fileName: `${clinical.sanitizeFilePart(title)}_${clinical.sanitizeFilePart(att.patientName || "paciente")}.html`,
    });
    return true;
  }

  return { handlePrintOption, printSection };
}
