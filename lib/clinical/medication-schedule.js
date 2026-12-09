// @ts-check
/**
 * Easy-read Visual Medication Schedule ("Recetario gráfico de horarios")
 * designed for older adults and polypharmacy patients, with crisp vector sun/moon
 * icons, large print typography, and optional Español / Rapa Nui bilingual support.
 *
 * Strictly pure, XSS-safe (escapes every dynamic field), zero DOM/network.
 */
import { stripAccents, cleanText } from "./formatters.js";
import { formatCompactPrescription } from "./prescriptions.js";

/** @param {unknown} raw */
function escapeHtml(raw) {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** @import { Attention, Prescription } from "./types.js" */

/**
 * @typedef {"es" | "es-rap"} ScheduleLanguageMode
 * @typedef {{ morning: boolean, noon: boolean, afternoon: boolean, night: boolean }} ScheduleSlots
 * @typedef {{
 *   id: string,
 *   drug: string,
 *   dose: string,
 *   slots: ScheduleSlots,
 *   note: string,
 * }} MedicationScheduleRow
 * @typedef {{
 *   id: string,
 *   es: string,
 *   rap: string,
 * }} ScheduleSupportPhrase
 */

export const SCHEDULE_TIME_SLOTS = Object.freeze([
  { key: /** @type {const} */ ("morning"), es: "Mañana", rap: "Poʼa", hour: "08:00" },
  { key: /** @type {const} */ ("noon"), es: "Mediodía", rap: "Avatea", hour: "13:00" },
  { key: /** @type {const} */ ("afternoon"), es: "Tarde", rap: "Ahiahi", hour: "18:00" },
  { key: /** @type {const} */ ("night"), es: "Noche", rap: "Pō", hour: "21:00" },
]);

/** @type {readonly ScheduleSupportPhrase[]} */
export const SCHEDULE_SUPPORT_PHRASES = Object.freeze([
  {
    id: "no-stop",
    es: "No suspenda sus remedios sin consultar antes con su médico.",
    rap: "Ko taʼe haka oti i tōʼou rāʼau mo taʼe uʼi ki te taote.",
  },
  {
    id: "water",
    es: "Tome cada remedio con un vaso de agua limpia.",
    rap: "Ka unu i te rāʼau me te vai mā.",
  },
  {
    id: "no-double",
    es: "Si olvida una toma, no tome el doble la siguiente vez.",
    rap: "Mō nini te rāʼau, ko taʼe unu e rua.",
  },
  {
    id: "bring-sheet",
    es: "Traiga esta hoja a su próximo control en el Hospital.",
    rap: "Ka maʼu mai i te pepa nei ki te uʼi hou i te Hare Maʼi.",
  },
]);

const NIGHT_PREFER_DRUGS_RE =
  /\b(atorvastatina|simvastatina|rosuvastatina|pravastatina|quetiapina|zolpidem|zopiclona|trazodona|amitriptilina|melatonina|montelukast|tamsulosina|doxazosina)\b/i;

const MORNING_FASTING_DRUGS_RE = /\b(levotiroxina|omeprazol|esomeprazol|lansoprazol|pantoprazol|alendronato)\b/i;

/**
 * Extracts a concise patient-friendly dose string (e.g. `"1 comp."`, `"½ comp."`, `"2 puffs"`).
 * @param {string} text
 * @returns {string}
 */
export function extractSimpleDoseLabel(text) {
  const s = cleanText(text);
  if (!s) return "1";
  const m = s.match(
    /\b(1\/2|½|1\/4|¼|3\/4|\d+(?:[.,]\d+)?)\s*(comprimidos?|comp\.?|c[aá]psulas?|c[aá]ps?\.?|gotas?|puffs?|inhalaci[oó]n(?:es)?|sobres?|cucharadas?|cucharaditas?|ml|unidades?|UI|U|parches?|aplicaci[oó]n(?:es)?|supositorios?)\b/i
  );
  if (!m) return "1";
  const qty = m[1] === "1/2" ? "½" : m[1] === "1/4" ? "¼" : m[1];
  const unitRaw = stripAccents(m[2]).replace(/\.$/, "");
  let unit = m[2];
  if (/^comp/.test(unitRaw)) unit = "comp.";
  else if (/^caps?/.test(unitRaw)) unit = "cáps.";
  else if (/^gota/.test(unitRaw)) unit = qty === "1" ? "gota" : "gotas";
  else if (/^(puff|inhalac)/.test(unitRaw)) unit = qty === "1" ? "puff" : "puffs";
  else if (/^sobre/.test(unitRaw)) unit = qty === "1" ? "sobre" : "sobres";
  else if (/^cucharadita/.test(unitRaw)) unit = "cdta.";
  else if (/^cucharada/.test(unitRaw)) unit = "cda.";
  else if (/^unidad/.test(unitRaw)) unit = "U";
  return `${qty} ${unit}`.trim();
}

/**
 * Infers daily schedule slots (`morning`, `noon`, `afternoon`, `night`) and a plain-language
 * helper note from Chilean clinical prescription posology text.
 * @param {string} drugName
 * @param {string} posologyText
 * @returns {{ slots: ScheduleSlots, note: string }}
 */
export function inferScheduleFromPosology(drugName, posologyText) {
  const drugNorm = stripAccents(drugName);
  const norm = stripAccents(posologyText);
  /** @type {ScheduleSlots} */
  const slots = { morning: false, noon: false, afternoon: false, night: false };
  /** @type {string[]} */
  const notes = [];

  if (/\ben\s+ayunas?\b/.test(norm) || MORNING_FASTING_DRUGS_RE.test(drugNorm)) {
    notes.push("En ayunas, antes del desayuno");
  } else if (/\bcon\s+(?:las?\s+)?(?:comidas?|alimentos?|desayuno|almuerzo)\b/.test(norm)) {
    notes.push("Tomar con comida");
  }
  if (/\b(?:sos|s\.o\.s\.|segun\s+dolor|si\s+tiene\s+dolor|en\s+caso\s+de)\b/.test(norm)) {
    notes.push("Solo si presenta molestia");
  }

  // Explicit time-of-day mentions take highest priority
  if (/\b(manana|desayuno|ayunas?|am)\b/.test(norm)) slots.morning = true;
  if (/\b(mediodia|almuerzo)\b/.test(norm)) slots.noon = true;
  if (/\b(tarde|once|merienda)\b/.test(norm)) slots.afternoon = true;
  if (/\b(noche|dormir|acostar|cena|nocturn[ao]|pm)\b/.test(norm)) slots.night = true;

  const hasExplicit = slots.morning || slots.noon || slots.afternoon || slots.night;

  if (!hasExplicit) {
    if (/\b(?:cada\s*6\s*(?:h|hrs?|horas?)|c\/6\s*h|4\s*veces\s*(?:al|por)\s*dia)\b/.test(norm)) {
      slots.morning = true;
      slots.noon = true;
      slots.afternoon = true;
      slots.night = true;
    } else if (/\b(?:cada\s*8\s*(?:h|hrs?|horas?)|c\/8\s*h|3\s*veces\s*(?:al|por)\s*dia)\b/.test(norm)) {
      slots.morning = true;
      slots.noon = true;
      slots.night = true;
    } else if (/\b(?:cada\s*12\s*(?:h|hrs?|horas?)|c\/12\s*h|2\s*veces\s*(?:al|por)\s*dia)\b/.test(norm)) {
      slots.morning = true;
      slots.night = true;
    } else if (
      /\b(?:cada\s*24\s*(?:h|hrs?|horas?)|c\/24\s*h|1\s*vez\s*(?:al|por)\s*dia|al\s*dia|diario|una\s+vez)\b/.test(
        norm
      )
    ) {
      if (NIGHT_PREFER_DRUGS_RE.test(drugNorm)) slots.night = true;
      else slots.morning = true;
    } else if (NIGHT_PREFER_DRUGS_RE.test(drugNorm)) {
      slots.night = true;
    } else {
      slots.morning = true;
    }
  }

  if (slots.night && !slots.morning && !slots.noon && !slots.afternoon && !notes.length) {
    notes.push("Antes de acostarse");
  }

  return { slots, note: notes.join(" · ") };
}

/**
 * Extracts editable visual schedule rows from an Attention's active prescriptions.
 * @param {Partial<Attention> | null | undefined} att
 * @returns {MedicationScheduleRow[]}
 */
export function extractMedicationScheduleRows(att) {
  if (!att || typeof att !== "object") return [];
  const presc = Array.isArray(att.prescripciones)
    ? att.prescripciones.filter((p) => p && !p.suspendido)
    : [];

  /** @type {MedicationScheduleRow[]} */
  const rows = [];
  const seen = new Set();

  for (let i = 0; i < presc.length; i += 1) {
    const p = /** @type {Prescription} */ (presc[i]);
    const rawDesc = cleanText(p.descripcion);
    const rawObs = cleanText(p.observacion);
    const fullText = [rawDesc, rawObs].filter(Boolean).join(" — ");
    if (!fullText) continue;

    // Extract clean drug title (before dosage/frequency clause)
    const compact = formatCompactPrescription(p) || rawDesc;
    const drug =
      cleanText(rawDesc.split(/\b(?:tomar|administrar|aplicar|inhalar|cada\s+\d+|c\/\d+|\d+\s*(?:comp|cap|gota|puff))\b/i)[0])
        .replace(/[,;:\-–—]+$/, "")
        .trim() || compact.slice(0, 60);

    const key = stripAccents(drug);
    if (!drug || seen.has(key)) continue;
    seen.add(key);

    const dose = extractSimpleDoseLabel(fullText);
    const { slots, note } = inferScheduleFromPosology(drug, fullText);
    rows.push({
      id: `med_${i + 1}`,
      drug,
      dose,
      slots,
      note,
    });
  }

  if (!rows.length && Array.isArray(att.tratamientoPaciente)) {
    for (let i = 0; i < att.tratamientoPaciente.length; i += 1) {
      const line = cleanText(att.tratamientoPaciente[i]);
      if (!line) continue;
      const dose = extractSimpleDoseLabel(line);
      const { slots, note } = inferScheduleFromPosology(line, line);
      rows.push({
        id: `tx_${i + 1}`,
        drug: line.slice(0, 64),
        dose,
        slots,
        note,
      });
    }
  }

  return rows;
}

/** Crisp inline monochrome+accent SVG icons that print reliably on both color and B&W hospital printers. */
const SLOT_SVG = Object.freeze({
  morning:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#b45309" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v3M4.93 7.93l2.12 2.12M19.07 7.93l-2.12 2.12M2 18h20M6 18a6 6 0 0 1 12 0"/></svg>',
  noon:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#c2410c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/></svg>',
  afternoon:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#0369a1" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v2M5.6 7.6l1.4 1.4M18.4 7.6l-1.4 1.4M7 15a5 5 0 0 1 9.5-2"/><path d="M5 19h13a3 3 0 0 0 .5-5.96A4.5 4.5 0 0 0 9.6 11a3.5 3.5 0 0 0-4.6 8z"/></svg>',
  night:
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#3730a3" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
});

/**
 * Generates a self-contained, high-contrast, easy-read printable HTML sheet for the patient.
 * @param {{
 *   patientName: string,
 *   rutFormatted?: string,
 *   dateLabel?: string,
 *   doctorName?: string,
 *   facilityName?: string,
 *   rows: readonly MedicationScheduleRow[],
 *   languageMode?: ScheduleLanguageMode,
 *   supportPhraseIds?: readonly string[],
 *   customNote?: string,
 * }} opts
 * @returns {string}
 */
export function buildVisualMedicationScheduleHtml({
  patientName,
  rutFormatted = "",
  dateLabel = "",
  doctorName = "",
  facilityName = "Hospital Hanga Roa",
  rows,
  languageMode = "es",
  supportPhraseIds = ["no-stop", "water", "bring-sheet"],
  customNote = "",
}) {
  const bilingual = languageMode === "es-rap";
  const safePatient = escapeHtml(cleanText(patientName) || "Paciente");
  const safeRut = escapeHtml(cleanText(rutFormatted));
  const safeDate = escapeHtml(cleanText(dateLabel));
  const safeDoctor = escapeHtml(cleanText(doctorName));
  const safeFacility = escapeHtml(cleanText(facilityName) || "Hospital Hanga Roa");
  const safeCustomNote = escapeHtml(cleanText(customNote));

  const activeRows = (Array.isArray(rows) ? rows : []).filter((r) => r && cleanText(r.drug));
  const showAfternoon = activeRows.some((r) => Boolean(r.slots?.afternoon));
  const visibleSlots = SCHEDULE_TIME_SLOTS.filter((s) => s.key !== "afternoon" || showAfternoon);

  const selectedPhrases = SCHEDULE_SUPPORT_PHRASES.filter((p) =>
    Array.isArray(supportPhraseIds) && supportPhraseIds.includes(p.id)
  );

  const headerCells = visibleSlots
    .map(
      (slot) => `<th class="slot-col">
        <div class="slot-head">
          ${SLOT_SVG[slot.key]}
          <div class="slot-label">${escapeHtml(slot.es)}</div>
          ${bilingual ? `<div class="slot-rap">${escapeHtml(slot.rap)}</div>` : ""}
          <div class="slot-hour">${escapeHtml(slot.hour)}</div>
        </div>
      </th>`
    )
    .join("");

  const bodyRowsHtml = activeRows.length
    ? activeRows
        .map((row) => {
          const drugHtml = escapeHtml(cleanText(row.drug));
          const noteHtml = escapeHtml(cleanText(row.note));
          const doseHtml = escapeHtml(cleanText(row.dose) || "1");
          const slotCells = visibleSlots
            .map((slot) => {
              const active = Boolean(row.slots?.[slot.key]);
              if (!active) return `<td class="slot-cell is-empty"><span class="empty-dash">—</span></td>`;
              return `<td class="slot-cell is-active">
                <div class="dose-badge">${doseHtml}</div>
                <div class="check-box" aria-hidden="true"></div>
              </td>`;
            })
            .join("");
          return `<tr>
            <td class="med-cell">
              <div class="med-name">${drugHtml}</div>
              ${noteHtml ? `<div class="med-note">${noteHtml}</div>` : ""}
            </td>
            ${slotCells}
          </tr>`;
        })
        .join("")
    : `<tr><td colspan="${visibleSlots.length + 1}" class="empty-row">Sin medicamentos agregados.</td></tr>`;

  const phrasesHtml =
    selectedPhrases.length > 0
      ? `<section class="support-box">
          <div class="support-title">${
            bilingual
              ? "Recordatorios importantes · Haka maʼa riva-riva"
              : "Recordatorios importantes"
          }</div>
          <ul class="support-list">
            ${selectedPhrases
              .map(
                (p) =>
                  `<li><strong>${escapeHtml(p.es)}</strong>${
                    bilingual ? `<span class="rap-line">${escapeHtml(p.rap)}</span>` : ""
                  }</li>`
              )
              .join("")}
          </ul>
        </section>`
      : "";

  const customNoteHtml = safeCustomNote
    ? `<section class="custom-note">
        <div class="custom-note-label">${bilingual ? "Indicaciones adicionales · Haka tikeʼa" : "Indicaciones adicionales"}</div>
        <div class="custom-note-text">${safeCustomNote.replace(/\n/g, "<br>")}</div>
      </section>`
    : "";

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>${bilingual ? "Horario de mis remedios · Te hora o te rāʼau" : "Horario de mis remedios"} — ${safePatient}</title>
  <style>
    @page { size: auto; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px 20px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      background: #ffffff;
      line-height: 1.35;
    }
    .sheet { max-width: 820px; margin: 0 auto; }
    .hero {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 12px;
      margin-bottom: 14px;
      border-bottom: 3px solid #0f766e;
    }
    .kicker {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #0f766e;
    }
    h1 {
      margin: 3px 0 2px;
      font-size: 24px;
      font-weight: 800;
      color: #0f172a;
    }
    .subtitle-rap {
      font-size: 16px;
      font-weight: 700;
      color: #115e59;
    }
    .patient-box {
      text-align: right;
      font-size: 14px;
    }
    .patient-name {
      font-size: 18px;
      font-weight: 800;
      color: #0f172a;
    }
    .patient-meta {
      font-size: 13px;
      color: #475569;
      margin-top: 2px;
    }
    .lead {
      margin: 0 0 14px;
      padding: 10px 14px;
      border-radius: 8px;
      background: #f0fdfa;
      border: 1.5px solid #99f6e4;
      font-size: 15px;
      font-weight: 600;
      color: #115e59;
    }
    .lead .rap-line {
      display: block;
      font-size: 14px;
      font-weight: 600;
      color: #0f766e;
      margin-top: 2px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 16px;
    }
    th, td {
      border: 1.5px solid #cbd5e1;
      padding: 10px 8px;
      vertical-align: middle;
    }
    thead th {
      background: #f8fafc;
      text-align: center;
    }
    th.med-col {
      text-align: left;
      font-size: 15px;
      font-weight: 800;
      color: #0f172a;
      width: 42%;
    }
    th.slot-col { width: ${Math.floor(58 / visibleSlots.length)}%; }
    .slot-head {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
    }
    .slot-label { font-size: 15px; font-weight: 800; color: #0f172a; }
    .slot-rap { font-size: 13px; font-weight: 700; color: #0f766e; }
    .slot-hour { font-size: 12px; font-weight: 600; color: #64748b; }
    .med-name {
      font-size: 18px;
      font-weight: 800;
      color: #0f172a;
    }
    .med-note {
      margin-top: 4px;
      font-size: 14px;
      font-weight: 600;
      color: #334155;
    }
    .slot-cell { text-align: center; }
    .slot-cell.is-active {
      background: #ecfdf5;
    }
    .dose-badge {
      display: inline-block;
      padding: 5px 10px;
      border-radius: 999px;
      border: 2px solid #0f766e;
      background: #ffffff;
      color: #0f172a;
      font-size: 16px;
      font-weight: 800;
      white-space: nowrap;
    }
    .check-box {
      width: 18px;
      height: 18px;
      margin: 6px auto 0;
      border-radius: 4px;
      border: 1.5px solid #64748b;
      background: #ffffff;
    }
    .empty-dash { font-size: 18px; color: #cbd5e1; font-weight: 700; }
    .empty-row { text-align: center; padding: 20px; font-size: 15px; color: #64748b; }
    .custom-note {
      margin-bottom: 14px;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1.5px solid #94a3b8;
      background: #f8fafc;
    }
    .custom-note-label {
      font-size: 13px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #334155;
      margin-bottom: 4px;
    }
    .custom-note-text { font-size: 15px; font-weight: 600; color: #0f172a; }
    .support-box {
      padding: 12px 14px;
      border-radius: 8px;
      border: 1.5px solid #cbd5e1;
      background: #f8fafc;
    }
    .support-title {
      font-size: 14px;
      font-weight: 800;
      color: #0f172a;
      margin-bottom: 6px;
    }
    .support-list {
      margin: 0;
      padding-left: 20px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 14px;
    }
    .support-list .rap-line {
      display: block;
      color: #0f766e;
      font-weight: 600;
      font-size: 13px;
    }
    .footer {
      margin-top: 14px;
      padding-top: 8px;
      border-top: 1px solid #cbd5e1;
      display: flex;
      justify-content: space-between;
      font-size: 12px;
      color: #475569;
    }
    @media print {
      body { padding: 0; }
      .slot-cell.is-active { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .lead { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    <header class="hero">
      <div>
        <div class="kicker">${safeFacility}</div>
        <h1>Horario de mis remedios</h1>
        ${bilingual ? '<div class="subtitle-rap">Iorana · Te hora o te rāʼau</div>' : ""}
      </div>
      <div class="patient-box">
        <div class="patient-name">${safePatient}</div>
        <div class="patient-meta">${[safeRut, safeDate].filter(Boolean).join(" · ")}</div>
      </div>
    </header>
    <p class="lead">
      Marque el recuadro al tomar cada dosis según el momento del día.
      ${bilingual ? '<span class="rap-line">Ka unu i tōʼou rāʼau i te mahana tāʼatoʼa, ka haka riva i te hora.</span>' : ""}
    </p>
    <table>
      <thead>
        <tr>
          <th class="med-col">${bilingual ? "Medicamento · Rāʼau" : "Medicamento"}</th>
          ${headerCells}
        </tr>
      </thead>
      <tbody>
        ${bodyRowsHtml}
      </tbody>
    </table>
    ${customNoteHtml}
    ${phrasesHtml}
    <footer class="footer">
      <span>${safeDoctor ? `Indicado por: ${safeDoctor}` : safeFacility}</span>
      <span>Hoja de apoyo educativo — no reemplaza la receta oficial</span>
    </footer>
  </main>
</body>
</html>`;
}
