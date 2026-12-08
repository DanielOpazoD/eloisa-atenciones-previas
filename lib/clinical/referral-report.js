/**
 * One-page referral report ("Informe de derivación") built from the longitudinal
 * patient summary plus the optional external sources (latest abnormal lab values,
 * imaging impressions). Pure: zero DOM, zero network; the PDF is drawn with the
 * shared text flow (`lib/clinical/pdf-text.js`).
 */
import { cleanText, sanitizeFilePart } from "./formatters.js";
import { createPdfTextFlow } from "./pdf-text.js";

/** Row caps that keep the report on a single A4 page in the common case. */
export const REFERRAL_LIMITS = Object.freeze({
  diagnoses: 12,
  medications: 14,
  antecedentes: 8,
  labOrders: 3,
  imaging: 3,
  imagingChars: 420,
  interconsultations: 5,
});

/**
 * @typedef {{
 *   patient?: {
 *     fullName?: string,
 *     cleanName?: string,
 *     rutFormatted?: string,
 *     ageText?: string,
 *     compactAge?: string,
 *     sexLabel?: string,
 *   },
 *   meta?: {
 *     totalEncounters?: number,
 *     oldestDate?: string,
 *     newestDate?: string,
 *     isFullHistory?: boolean,
 *   },
 *   allergies?: Array<{ text: string }>,
 *   antecedentes?: {
 *     medicos?: Array<{ text: string }>,
 *     quirurgicos?: Array<{ text: string }>,
 *   },
 *   diagnoses?: Array<{
 *     label: string,
 *     esAuge?: boolean,
 *     esENO?: boolean,
 *     lastDate?: string,
 *   }>,
 *   medications?: {
 *     active?: Array<{ full?: string, compact?: string }>,
 *   },
 *   followUp?: {
 *     latestMedical?: {
 *       fechaShort?: string,
 *       tipoDeAtencion?: string,
 *       motivo?: string,
 *       plan?: string,
 *     } | null,
 *     latestControl?: {
 *       fechaSugerida?: string,
 *       cuantosDiasMas: number,
 *       motivo?: string,
 *     } | null,
 *     interconsultations?: Array<{ descripcion: string, fecha?: string }>,
 *   },
 * }} ReferralSummaryInput
 * @typedef {{
 *   setTitle: (title: string) => void,
 *   setCreator: (creator: string) => void,
 *   save: () => Promise<Uint8Array>,
 *   getPageCount: () => number,
 * }} ReferralPdfDocumentLike
 * @typedef {{
 *   PDFDocument: { create: () => Promise<ReferralPdfDocumentLike> },
 * }} ReferralPdfLibLike
 */

/** @param {unknown} value @returns {value is ReferralPdfLibLike} */
function isReferralPdfLib(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    "PDFDocument" in value &&
    Boolean(/** @type {{ PDFDocument?: unknown }} */ (value).PDFDocument)
  );
}

/** @param {unknown} text @param {number} max */
function clip(text, max) {
  const clean = cleanText(String(text || "").replace(/\s*\n\s*/g, " "));
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trim()}…`;
}

/** @param {number} total @param {number} shown @param {string} noun */
function overflowNote(total, shown, noun) {
  return total > shown ? `y ${total - shown} ${noun} más en la ficha` : "";
}

/**
 * @param {{
 *   summary: ReferralSummaryInput | null | undefined,
 *   labs?: { ok: boolean, reason?: string, entries?: Array<{ date: string, label: string, abnormal: string[] }> } | null,
 *   imaging?: { ok: boolean, reason?: string, entries?: Array<{ date: string, label: string, text: string, impression?: string }> } | null,
 *   nodeName?: string,
 *   doctorName?: string,
 *   generatedAt?: string,
 *   reason?: string,
 * }} opts
 * @returns {{
 *   title: string,
 *   subtitle: string,
 *   facts: Array<[string, string]>,
 *   sections: Array<{ id: string, label: string, items: string[], note?: string, inline?: boolean }>,
 *   notes: string[],
 * }}
 */
export function buildReferralReportModel({
  summary,
  labs = null,
  imaging = null,
  nodeName = "",
  doctorName = "",
  generatedAt = "",
  reason = "",
}) {
  const patient = summary?.patient || {};
  const meta = summary?.meta || {};
  const limits = REFERRAL_LIMITS;
  /** @type {Array<{ id: string, label: string, items: string[], note?: string, inline?: boolean }>} */
  const sections = [];
  /** @type {string[]} */
  const notes = [];
  /** @param {{ id: string, label: string, items: string[], note?: string, inline?: boolean }} section */
  const add = (section) => {
    if (section.items.length || section.note) sections.push(section);
  };

  if (cleanText(reason)) add({ id: "motivo", label: "Motivo de derivación", items: [cleanText(reason)] });

  const allergies = (summary?.allergies || []).map((a) => a.text).filter(Boolean);
  add({
    id: "alergias",
    label: "Alergias",
    items: allergies.length ? [allergies.join(", ")] : [],
    note: allergies.length ? "" : "Sin alergias registradas en las atenciones revisadas.",
    inline: true,
  });

  const morbid = (summary?.antecedentes?.medicos || []).map((a) => a.text).filter(Boolean);
  const surgical = (summary?.antecedentes?.quirurgicos || []).map((a) => a.text).filter(Boolean);
  add({
    id: "antecedentes",
    label: "Antecedentes",
    items: [
      morbid.length ? `Mórbidos: ${morbid.slice(0, limits.antecedentes).join(", ")}` : "",
      surgical.length ? `Quirúrgicos: ${surgical.slice(0, limits.antecedentes).join(", ")}` : "",
    ].filter(Boolean),
    inline: true,
  });

  const diagnoses = summary?.diagnoses || [];
  add({
    id: "diagnosticos",
    label: "Diagnósticos",
    items: diagnoses.slice(0, limits.diagnoses).map((d) => {
      const flags = [d.esAuge ? "GES" : "", d.esENO ? "ENO" : ""].filter(Boolean).join(", ");
      return [`${d.label}${flags ? ` (${flags})` : ""}`, d.lastDate ? `últ. ${d.lastDate}` : ""]
        .filter(Boolean)
        .join(" · ");
    }),
    note: overflowNote(diagnoses.length, limits.diagnoses, "diagnósticos"),
  });

  const meds = summary?.medications?.active || [];
  add({
    id: "farmacos",
    label: "Fármacos vigentes",
    items: meds.slice(0, limits.medications).map((m) => m.full || m.compact || ""),
    note: overflowNote(meds.length, limits.medications, "fármacos"),
  });

  if (labs && labs.ok) {
    const entries = (labs.entries || []).slice(0, limits.labOrders);
    const altered = entries.filter((entry) => entry.abnormal?.length);
    add({
      id: "laboratorio",
      label: "Exámenes alterados recientes",
      items: altered.map((entry) => `${entry.date || entry.label}: ${entry.abnormal.join("; ")}`),
      note: altered.length
        ? ""
        : entries.length
        ? `Sin valores fuera de rango en ${entries.length === 1 ? "la última orden" : `las últimas ${entries.length} órdenes`} de laboratorio (${entries[0].date || "sin fecha"}).`
        : "Sin órdenes de laboratorio validadas.",
    });
  } else if (labs && labs.reason) {
    notes.push(`Laboratorio no incluido: ${labs.reason}.`);
  }

  if (imaging && imaging.ok) {
    const entries = (imaging.entries || []).slice(0, limits.imaging);
    add({
      id: "imagenes",
      label: "Imágenes informadas",
      items: entries.map((entry) =>
        [
          [entry.label, entry.date ? `(${cleanText(entry.date)})` : ""].filter(Boolean).join(" "),
          clip(entry.impression || entry.text, limits.imagingChars),
        ]
          .filter(Boolean)
          .join(": ")
      ),
      note: entries.length ? "" : "Sin estudios con informe radiológico.",
    });
  } else if (imaging && imaging.reason) {
    notes.push(`Imágenes no incluidas: ${imaging.reason}.`);
  }

  const followUp = summary?.followUp || {};
  const followItems = [];
  if (followUp.latestMedical) {
    const last = followUp.latestMedical;
    followItems.push(
      [
        `Última atención médica ${last.fechaShort || ""}`.trim(),
        last.tipoDeAtencion,
        last.motivo ? `MC: ${last.motivo}` : "",
        last.plan ? `Plan: ${clip(last.plan, 220)}` : "",
      ]
        .filter(Boolean)
        .join(" · ")
    );
  }
  if (followUp.latestControl) {
    const c = followUp.latestControl;
    const when = c.fechaSugerida ? `sugerido ${c.fechaSugerida}` : c.cuantosDiasMas > 0 ? `en ${c.cuantosDiasMas} días` : "";
    followItems.push(["Control indicado", c.motivo, when].filter(Boolean).join(" · "));
  }
  const ics = (followUp.interconsultations || []).slice(0, limits.interconsultations);
  if (ics.length) {
    followItems.push(
      `Interconsultas previas: ${ics.map((ic) => (ic.fecha ? `${ic.descripcion} (${ic.fecha})` : ic.descripcion)).join(", ")}`
    );
  }
  add({ id: "seguimiento", label: "Seguimiento", items: followItems });

  const span =
    meta.oldestDate && meta.newestDate && meta.oldestDate !== meta.newestDate
      ? `${meta.oldestDate} a ${meta.newestDate}`
      : meta.newestDate || "";
  notes.push(
    `Resumen automático de ${meta.totalEncounters || 0} ${meta.totalEncounters === 1 ? "atención registrada" : "atenciones registradas"} en Eloísa${span ? ` (${span})` : ""}${meta.isFullHistory ? "" : "; solo las atenciones cargadas en el panel"}. Verificar con la ficha antes de derivar.`
  );

  const demo = [patient.ageText || patient.compactAge, patient.sexLabel].filter(Boolean).join(" · ");
  return {
    title: "Informe de derivación",
    subtitle: [nodeName, "Eloísa"].filter(Boolean).join(" · "),
    facts: /** @type {Array<[string, string]>} */ (
      [
        ["Paciente", cleanText(patient.fullName || patient.cleanName)],
        ["RUN", cleanText(patient.rutFormatted)],
        ["Edad / sexo", demo],
        ["Fecha", cleanText(generatedAt)],
        ["Emitido por", cleanText(doctorName)],
      ].filter(([, value]) => value)
    ),
    sections,
    notes,
  };
}

/** Plain-text version (clipboard / paste into the referral form). @param {ReturnType<typeof buildReferralReportModel> | null} model */
export function formatReferralReportText(model) {
  if (!model) return "";
  const lines = [model.title.toUpperCase(), ...model.facts.map(([key, value]) => `${key}: ${value}`)];
  for (const section of model.sections) {
    lines.push("", `${section.label}:`);
    for (const item of section.items) lines.push(section.inline ? item : `- ${item}`);
    if (section.note) lines.push(section.note);
  }
  return lines.join("\n").trim();
}

/**
 * Draws the report as an A4 PDF.
 * @param {{ pdfLib: unknown, model: ReturnType<typeof buildReferralReportModel> }} opts
 * @returns {Promise<{ bytes: Uint8Array, pageCount: number }>}
 */
export async function renderReferralReportPdf({ pdfLib, model }) {
  if (!isReferralPdfLib(pdfLib)) {
    throw new Error("pdf-lib no está disponible para generar el informe.");
  }
  const doc = await pdfLib.PDFDocument.create();
  doc.setTitle(model.title);
  doc.setCreator("Atenciones previas Eloísa");
  const flow = await createPdfTextFlow({ pdfLib, doc, margin: 44 });
  flow.newPage();
  if (model.subtitle) flow.note(model.subtitle);
  flow.title(model.title, { size: 16 });
  flow.rule();
  for (const [key, value] of model.facts) flow.row(`${key}: ${value}`, "", { size: 9.5 });
  flow.gap(4);
  for (const section of model.sections) {
    flow.label(section.label);
    for (const item of section.items) {
      if (section.inline) flow.paragraph(item, { size: 9 });
      else flow.bullet(item, { size: 9 });
    }
    if (section.note) flow.note(section.note);
  }
  flow.gap(8);
  flow.rule();
  for (const note of model.notes) flow.note(note);
  return { bytes: await doc.save(), pageCount: doc.getPageCount() };
}

/** @param {unknown} patientName */
export function buildReferralReportFileName(patientName) {
  return `Informe_Derivacion_${sanitizeFilePart(patientName || "paciente")}.pdf`;
}
