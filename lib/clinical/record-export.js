/**
 * "Ficha completa en un PDF": pure planning of the single-PDF clinical record —
 * which sources go in, the period, the clinical text of each encounter and the
 * official documents to join. Zero DOM, zero network: the Side Panel supplies the
 * byte loaders and `lib/clinical/pdf-merge.js` assembles cover, index and pages.
 */
import { cleanText, stripAccents, sanitizeFilePart, getPrimaryDiagnosisLabel } from "./formatters.js";
import { formatSimplifiedPrescription, getCleanIndicationsAndControls } from "./prescriptions.js";
import { getEmittedDocuments } from "./documents.js";

/** @import { Attention, EmittedDocument } from "./types.js" */

/**
 * @typedef {"alergias" | "medicos" | "quirurgicos" | "familiares" | "habitos"} ConsolidatedAntecedenteKey
 * @typedef {Awaited<ReturnType<typeof import("./pdf-text.js").createPdfTextFlow>>} RecordExportTextFlow
 */

/**
 * Sources offered by the export dialog, in the order they appear in the PDF.
 * `docKind` maps to `getEmittedDocuments` kinds; `external` marks optional services.
 */
export const RECORD_EXPORT_SOURCES = Object.freeze([
  { id: "evoluciones", label: "Evoluciones y atenciones", hint: "Texto clínico de cada atención" },
  { id: "recetas", label: "Recetas", hint: "PDF oficial de Eloísa", docKind: "receta" },
  { id: "ordenes", label: "Órdenes de atención", hint: "PDF oficial de Eloísa", docKind: "orden" },
  { id: "interconsultas", label: "Interconsultas", hint: "PDF oficial de Eloísa", docKind: "interconsulta" },
  { id: "examenes", label: "Órdenes de examen", hint: "PDF oficial de Eloísa", docKind: "examen" },
  { id: "laboratorio", label: "Laboratorio", hint: "Informes validados de SYSLAB", external: "syslab" },
  { id: "exalab", label: "Laboratorio Exalab", hint: "Informes originales de Exalab SSMO", external: "exalab" },
  { id: "imagenes", label: "Informes de imágenes", hint: "Informes radiológicos de MMRAD", external: "mmrad" },
  {
    id: "hospitalizaciones",
    label: "Epicrisis de hospitalización",
    hint: "Epicrisis médicas oficiales de Ficha Médico",
    external: "fichamedico",
  },
  {
    id: "urgencias",
    label: "Atenciones de urgencia (DAU)",
    hint: "DAU oficiales en PDF de Urgencias SaludEnRed",
    external: "urgencia",
  },
  { id: "adjuntos", label: "Archivos adjuntos", hint: "PDF e imágenes escaneadas" },
]);

export const RECORD_EXPORT_PERIODS = Object.freeze([
  { id: "1y", label: "Último año", days: 365 },
  { id: "3y", label: "3 años", days: 1095 },
  { id: "all", label: "Toda la ficha", days: 0 },
]);

/** Most recent documents joined per family (keeps bridge calls and RAM bounded). */
export const RECORD_EXPORT_LIMITS = Object.freeze({
  documentos: 40,
  laboratorio: 10,
  exalab: 10,
  imagenes: 10,
  hospitalizaciones: 10,
  urgencias: 10,
  adjuntos: 15,
});

const DAY_MS = 24 * 60 * 60 * 1000;
const sourceById = (/** @type {string} */ id) => RECORD_EXPORT_SOURCES.find((source) => source.id === id) || null;

/**
 * @param {string} periodId
 * @param {number} [now]
 * @returns {{ id: string, label: string, days: number, sinceTs: number }}
 */
export function resolveRecordExportPeriod(periodId, now = Date.now()) {
  const period = RECORD_EXPORT_PERIODS.find((item) => item.id === periodId) || RECORD_EXPORT_PERIODS[0];
  return { ...period, sinceTs: period.days > 0 ? now - period.days * DAY_MS : 0 };
}

/** Keeps the valid source ids of a selection, in PDF order. @param {unknown} selection */
export function normalizeRecordExportSelection(selection) {
  const wanted = new Set(Array.isArray(selection) ? selection : []);
  return RECORD_EXPORT_SOURCES.filter((source) => wanted.has(source.id)).map((source) => source.id);
}

/**
 * Encounters on/after `sinceTs`, newest first (undated ones are kept).
 * @param {readonly Attention[] | null | undefined} attentions
 * @param {number} [sinceTs]
 * @returns {Attention[]}
 */
export function selectRecordAttentions(attentions, sinceTs = 0) {
  return (Array.isArray(attentions) ? attentions : [])
    .filter((att) => att && (!(sinceTs > 0) || !(att.fechaTs > 0) || att.fechaTs >= sinceTs))
    .sort((a, b) => (b.fechaTs || 0) - (a.fechaTs || 0));
}

/**
 * Deduplicated antecedentes across encounters (allergies, medical, surgical, family, habits).
 * @param {readonly Attention[] | null | undefined} attentions
 * @returns {Record<ConsolidatedAntecedenteKey, string[]>}
 */
export function collectConsolidatedAntecedentes(attentions) {
  const keys = /** @type {const} */ (["alergias", "medicos", "quirurgicos", "familiares", "habitos"]);
  /** @type {Record<ConsolidatedAntecedenteKey, Map<string, string>>} */
  const buckets = {
    alergias: new Map(),
    medicos: new Map(),
    quirurgicos: new Map(),
    familiares: new Map(),
    habitos: new Map(),
  };
  for (const att of Array.isArray(attentions) ? attentions : []) {
    const ant = att?.antecedentes;
    if (!ant) continue;
    for (const key of keys) {
      for (const item of ant[key] || []) {
        const label = cleanText(item?.text);
        if (!label) continue;
        const norm = stripAccents(label);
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

/** @type {ReadonlyArray<readonly [ConsolidatedAntecedenteKey, string]>} */
const ANTECEDENTES_LABELS = [
  ["alergias", "Alergias"],
  ["medicos", "Mórbidos médicos"],
  ["quirurgicos", "Quirúrgicos"],
  ["familiares", "Familiares"],
  ["habitos", "Hábitos"],
];

/**
 * Clinical text sections of one encounter, shared by every plain-text rendering.
 * @param {Attention | null | undefined} att
 * @returns {Array<{ label: string, lines: string[], prose?: boolean }>}
 */
export function getEncounterTextSections(att) {
  if (!att) return [];
  /** @type {Array<{ label: string, lines: string[], prose?: boolean }>} */
  const sections = [];
  /** @param {string} label @param {readonly unknown[]} lines @param {boolean} [prose] */
  const push = (label, lines, prose = false) => {
    const clean = lines.map((line) => cleanText(line)).filter(Boolean);
    if (clean.length) sections.push(prose ? { label, lines: clean, prose } : { label, lines: clean });
  };

  push(
    "Diagnósticos",
    (att.diagnosticos || []).map((d) => `${getPrimaryDiagnosisLabel(d)}${d.esENO ? " (ENO)" : ""}`)
  );

  const anamnesis = [];
  for (const a of att.anamnesis || []) {
    if (a.motivo) anamnesis.push(`MC: ${a.motivo}`);
    if (a.etapa) anamnesis.push(a.etapa);
    if (a.historia) anamnesis.push(...String(a.historia).split(/\r?\n+/));
  }
  push("Anamnesis / Evolución", anamnesis, true);

  push("Recetas", [
    ...(att.prescripciones || []).map(
      (p) => `${formatSimplifiedPrescription(p)}${p.suspendido ? " [SUSPENDIDO]" : ""}`
    ),
    ...(att.tratamientoPaciente || []).map((tp) => [tp.text, tp.extra].filter(Boolean).join(": ")),
  ]);

  push(
    "Indicaciones y controles",
    getCleanIndicationsAndControls(att).map((c) => [c.main, c.sub ? `(${c.sub})` : ""].filter(Boolean).join(" "))
  );

  push(
    "Interconsultas emitidas",
    (att.especialidadesDerivadas || []).map(
      (ic) => `${ic.descripcion}${ic.tieneContrarreferencias ? " (con contrarreferencia)" : ""}`
    )
  );

  push("Exámenes y pruebas diagnósticas", [
    ...(att.examenesSolicitados || []).map((ex) => [ex.text, ex.extra].filter(Boolean).join(" · ")),
    ...(att.ordenesLaboratorio || []).map((lab) => (typeof lab === "string" ? lab : lab?.descripcion)),
    ...(att.pruebasDiagnosticas || []).map((pd) => [pd.descripcion, pd.estado].filter(Boolean).join(" · ")),
  ]);

  push(
    "Examen físico",
    (att.examenesFisicos || []).map((ef) => [ef.text, ef.extra].filter(Boolean).join(" · "))
  );

  push(
    "Urgencia",
    [
      ...(att.categorizacionUrgencia || []).map((cat) =>
        [cat.nivel, cat.fecha, cat.motivo].filter(Boolean).join(" · ")
      ),
      ...(att.evolucionUrgencia || []).map((ev) =>
        [ev.fecha, ev.funcionario, ev.texto].filter(Boolean).join(" · ")
      ),
    ],
    true
  );

  push("Licencias médicas", att.licencias || []);

  if (att.observacionPostCierre) {
    push(
      "Observación post-cierre",
      [[att.fechaPostCierre, att.observacionPostCierre].filter(Boolean).join(" · ")],
      true
    );
  }
  return sections;
}

/** `01-12-2026 10:30 · Consulta médica · Dra. Sintética (Médico) · Urgencia` @param {Attention | null | undefined} att */
export function describeEncounterHeading(att) {
  const providers = (att?.funcionarios || [])
    .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
    .filter(Boolean)
    .join(", ");
  const flags = [
    att?.flags?.esUrgencia ? "Urgencia" : "",
    att?.flags?.esENO ? "ENO" : "",
    att?.flags?.enmendada ? "Enmendada" : "",
    att?.flags?.abierta ? "Abierta" : "",
  ].filter(Boolean);
  return [att?.fechaDisplay || "Sin fecha", att?.tipoDeAtencion, providers, ...flags].filter(Boolean).join(" · ");
}

/** Writes one encounter into a PDF text flow (`lib/clinical/pdf-text.js`). @param {RecordExportTextFlow} flow @param {Attention} att */
function writeEncounterText(flow, att) {
  flow.heading(describeEncounterHeading(att));
  const sections = getEncounterTextSections(att);
  if (!sections.length) {
    flow.note("Sin texto clínico adicional registrado.");
    return;
  }
  for (const section of sections) {
    flow.label(section.label);
    for (const line of section.lines) {
      if (section.prose) flow.paragraph(line);
      else flow.bullet(line);
    }
  }
}

/**
 * Text parts of the export: consolidated antecedentes plus one part per calendar
 * year of encounters (so the index stays short on long records).
 * @param {readonly Attention[]} attentions newest first
 * @param {{ group?: string }} [opts]
 */
export function buildEncounterTextParts(attentions, { group = "Evoluciones y atenciones" } = {}) {
  const list = Array.isArray(attentions) ? attentions.filter(Boolean) : [];
  if (!list.length) return [];
  const parts = [];

  const ant = collectConsolidatedAntecedentes(list);
  const antRows = ANTECEDENTES_LABELS.filter(([key]) => ant[key].length);
  if (antRows.length) {
    parts.push({
      label: "Antecedentes consolidados",
      group,
      detail: "",
      write: (/** @type {RecordExportTextFlow} */ flow) => {
        flow.newPage();
        flow.title("Antecedentes consolidados", { size: 14 });
        flow.gap(4);
        for (const [key, label] of antRows) {
          flow.label(label);
          flow.paragraph(ant[key].join(" · "));
        }
      },
    });
  }

  /** @type {Map<string, Attention[]>} */
  const byYear = new Map();
  for (const att of list) {
    const year = att.fechaTs > 0 ? String(new Date(att.fechaTs).getFullYear()) : "Sin fecha";
    let groupItems = byYear.get(year);
    if (!groupItems) {
      groupItems = [];
      byYear.set(year, groupItems);
    }
    groupItems.push(att);
  }
  for (const [year, items] of byYear) {
    parts.push({
      label: year === "Sin fecha" ? "Atenciones sin fecha" : `Atenciones ${year}`,
      group,
      detail: `${items.length} ${items.length === 1 ? "atención" : "atenciones"}`,
      write: (/** @type {RecordExportTextFlow} */ flow) => {
        flow.newPage();
        flow.title(year === "Sin fecha" ? "Atenciones sin fecha" : `Atenciones ${year}`, { size: 14 });
        for (const att of items) writeEncounterText(flow, att);
      },
    });
  }
  return parts;
}

/**
 * Official Eloísa documents of the selected sources, newest first and capped.
 * @param {readonly Attention[] | null | undefined} attentions
 * @param {readonly string[] | null | undefined} selection source ids
 * @param {{ maxDocs?: number }} [opts]
 * @returns {{ entries: Array<{ sourceId: string, group: string, label: string, detail: string, doc: EmittedDocument }>, total: number, omitted: number }}
 */
export function planRecordDocuments(attentions, selection, { maxDocs = RECORD_EXPORT_LIMITS.documentos } = {}) {
  const wanted = RECORD_EXPORT_SOURCES.filter(
    (source) => source.docKind && (selection || []).includes(source.id)
  );
  if (!wanted.length) return { entries: [], total: 0, omitted: 0 };
  const byKind = new Map(wanted.map((source) => [source.docKind, source]));
  const seen = new Set();
  const found = [];
  for (const att of selectRecordAttentions(attentions)) {
    for (const doc of getEmittedDocuments(att)) {
      const source = byKind.get(doc.kind);
      if (!source) continue;
      const key = `${doc.kind}:${doc.subkind || ""}:${doc.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        sourceId: source.id,
        group: source.label,
        label: doc.label || source.label,
        detail: cleanText(doc.fechaEmision || att.fechaShort),
        doc,
      });
    }
  }
  const kept = found.slice(0, Math.max(0, maxDocs));
  const order = new Map(RECORD_EXPORT_SOURCES.map((source, index) => [source.id, index]));
  // Stable sort: grouped by source, still newest first inside each group.
  kept.sort((a, b) => (order.get(a.sourceId) || 0) - (order.get(b.sourceId) || 0));
  return { entries: kept, total: found.length, omitted: found.length - kept.length };
}

/**
 * Index entry of one Exalab folio: `Folio 1002 · HEMOGRAMA, CREATININA` and
 * `01-12-2026 · Laboratorio Sintetico`.
 * @param {{ id?: string, date?: string, laboratory?: string, exams?: string }} folio
 */
export function describeExalabFolio(folio) {
  const exams = cleanText(folio?.exams);
  const short = exams.length > 60 ? `${exams.slice(0, 59).trim()}…` : exams;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(folio?.date || "")) ? String(folio?.date).split("-").reverse().join("-") : "";
  return {
    label: [`Folio ${cleanText(folio?.id)}`, short].filter(Boolean).join(" · "),
    detail: [day, cleanText(folio?.laboratory)].filter(Boolean).join(" · "),
  };
}

/** `Se incluyeron los 40 más recientes de 57.` or `""` when nothing was left out. @param {string} label @param {number} kept @param {number} total */
export function describeRecordTruncation(label, kept, total) {
  if (!(total > kept)) return "";
  return `${label}: se incluyeron los ${kept} más recientes de ${total}.`;
}

/**
 * Cover page of the exported record.
 * @param {{
 *   patient: { patientName?: string, rutFormatted?: string, ageText?: string, sexLabel?: string },
 *   nodeName?: string,
 *   doctorName?: string,
 *   generatedAt?: string,
 *   periodLabel?: string,
 *   selection?: string[],
 *   attentionCount?: number,
 *   notes?: string[],
 * }} opts
 */
export function buildRecordCover({
  patient,
  nodeName = "",
  doctorName = "",
  generatedAt = "",
  periodLabel = "",
  selection = [],
  attentionCount = 0,
  notes = [],
}) {
  const sources = normalizeRecordExportSelection(selection)
    .map((id) => sourceById(id)?.label || "")
    .filter(Boolean);
  /** @type {Array<[string, string]>} */
  const facts = [
    ["Paciente", cleanText(patient?.patientName)],
    ["RUN", cleanText(patient?.rutFormatted)],
    ["Edad", cleanText(patient?.ageText)],
    ["Sexo", cleanText(patient?.sexLabel)],
    ["Período", periodLabel],
    ["Atenciones en el período", attentionCount > 0 ? String(attentionCount) : ""],
    ["Incluye", sources.join(", ")],
    ["Generado", generatedAt],
    ["Emitido por", cleanText(doctorName)],
  ];
  return {
    title: "Ficha clínica",
    subtitle: [nodeName, "Eloísa"].filter(Boolean).join(" · "),
    facts: /** @type {Array<[string, string]>} */ (facts.filter(([, value]) => value)),
    notes: [
      "Documento generado por la extensión Atenciones previas a partir de la ficha Eloísa. Los documentos oficiales se incluyen sin modificar.",
      ...notes.filter(Boolean),
    ],
  };
}

/** @param {unknown} patientName */
export function buildRecordExportFileName(patientName) {
  return `Ficha_Clinica_${sanitizeFilePart(patientName || "paciente")}.pdf`;
}
