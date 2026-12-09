/**
 * Pure, XSS-safe clinical print document builder for multi-encounter exports
 * ("Todas las atenciones médicas" and "Toda la ficha clínica").
 * Uses ONLY createElement/textContent — zero HTML string injection.
 */
import { collectConsolidatedAntecedentes } from "../lib/clinical/record-export.js";
import { fetchFullPatientHistory } from "./patient-history-fetch.js";
import {
  PRINT_STYLES,
  buildEncounterCard,
  printNode,
} from "./print-document-templates.js";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {import("./print-document-templates.js").PrintChild} PrintChild
 */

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
 * Builds a complete, standalone printable HTML Document using DOM nodes only.
 *
 * @param {{
 *   doc: Document,
 *   title: string,
 *   subtitle?: string,
 *   patient: { patientName?: string, rutFormatted?: string, ageText?: string, sexLabel?: string },
 *   attentions: Attention[],
 *   clinical: ClinicalDomainApi,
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

  const header = printNode(doc, "header", "doc-header", null, [
    printNode(doc, "div", "", null, [
      printNode(doc, "p", "doc-kicker", `${nodeName} · Eloísa`),
      printNode(doc, "h1", "doc-title", title),
      subtitle && printNode(doc, "p", "doc-subtitle", subtitle),
    ]),
    printNode(doc, "div", "doc-meta", null, [
      generatedAt && printNode(doc, "div", "", `Generado: ${generatedAt}`),
      doctorName && printNode(doc, "div", "", `Emitido por: ${doctorName}`),
      printNode(
        doc,
        "div",
        "",
        `${list.length} atenci${list.length === 1 ? "ón" : "ones"} incluida${list.length === 1 ? "" : "s"}`
      ),
    ]),
  ]);

  const patientBox = printNode(doc, "section", "patient-box", null, [
    patient?.patientName &&
      printNode(doc, "div", "patient-field", null, [
        printNode(doc, "strong", "", "Paciente:"),
        patient.patientName,
      ]),
    patient?.rutFormatted &&
      printNode(doc, "div", "patient-field", null, [
        printNode(doc, "strong", "", "RUN:"),
        patient.rutFormatted,
      ]),
    patient?.ageText &&
      printNode(doc, "div", "patient-field", null, [
        printNode(doc, "strong", "", "Edad:"),
        patient.ageText,
      ]),
    patient?.sexLabel &&
      printNode(doc, "div", "patient-field", null, [
        printNode(doc, "strong", "", "Sexo:"),
        patient.sexLabel,
      ]),
  ]);

  const ant = collectConsolidatedAntecedentes(list);
  const antRows = [];
  if (ant.alergias.length) {
    antRows.push(
      printNode(doc, "div", "summary-row danger", null, [
        printNode(doc, "strong", "", "Alergias: "),
        ant.alergias.join(" · "),
      ])
    );
  }
  if (ant.medicos.length) {
    antRows.push(
      printNode(doc, "div", "summary-row", null, [
        printNode(doc, "strong", "", "Mórbidos médicos: "),
        ant.medicos.join(" · "),
      ])
    );
  }
  if (ant.quirurgicos.length) {
    antRows.push(
      printNode(doc, "div", "summary-row", null, [
        printNode(doc, "strong", "", "Quirúrgicos: "),
        ant.quirurgicos.join(" · "),
      ])
    );
  }
  if (ant.familiares.length) {
    antRows.push(
      printNode(doc, "div", "summary-row", null, [
        printNode(doc, "strong", "", "Familiares: "),
        ant.familiares.join(" · "),
      ])
    );
  }
  if (ant.habitos.length) {
    antRows.push(
      printNode(doc, "div", "summary-row", null, [
        printNode(doc, "strong", "", "Hábitos: "),
        ant.habitos.join(" · "),
      ])
    );
  }

  const summaryBox =
    antRows.length > 0 && !onlySections
      ? printNode(doc, "section", "summary-box", null, [
          printNode(doc, "h2", "summary-title", "Antecedentes consolidados"),
          ...antRows,
        ])
      : null;

  const encounterNodes =
    list.length > 0
      ? list.map((att) => buildEncounterCard(doc, att, clinical, onlySections))
      : [printNode(doc, "div", "empty-msg", "No se encontraron atenciones para imprimir.")];

  const sheet = printNode(doc, "main", "sheet", null, [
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
 * using browser DOM + XMLSerializer.
 * @param {Omit<Parameters<typeof populatePrintableClinicalDocument>[0], "doc">} opts
 */
function buildPrintableHtmlString(opts) {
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
 * @param {{
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   pdfViewer: ReturnType<typeof import("./pdf-viewer.js").createPdfViewer>,
 *   callBridge: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *   clinical: ClinicalDomainApi,
 *   onSessionLost: (msg?: string) => void,
 *   buildHtml?: typeof buildPrintableHtmlString,
 * }} deps
 */
export function createPrintController({
  store,
  pdfViewer,
  callBridge,
  clinical,
  onSessionLost,
  buildHtml = buildPrintableHtmlString,
}) {
  /** @param {Attention | null | undefined} att @param {string} mode */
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
        const history = await fetchFullPatientHistory({
          store,
          callBridge,
          clinical,
          att,
          abortKey: "printHistory",
          onSessionLost,
        });
        if (!history.ok) return { ok: false, error: history.error };
        const allNormalized = history.attentions || [];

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
   * @param {Attention | null | undefined} att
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
