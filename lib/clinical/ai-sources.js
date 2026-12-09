/**
 * Extra clinical sources for the AI context beyond the encounter fields:
 * longitudinal drugs in use, recent lab results (SYSLAB), imaging reports (MMRAD)
 * and the result rows of Exalab's original lab reports.
 *
 * Pure: zero DOM, zero network. Every string goes through the same de-identifier as
 * the encounters (`scrubFreeTextPhi`) and absolute dates become relative offsets;
 * the caller still runs the independent fail-closed verifier over the final prompt.
 */
import { cleanText, toArray } from "./formatters.js";
import { scrubFreeTextPhi, formatRelativeClinicalOffset } from "./deidentify.js";

/**
 * Sources the clinician can tick in the AI assistant. `external` ones leave Eloísa
 * (optional services) and stay off until chosen.
 */
export const AI_CONTEXT_SOURCES = Object.freeze([
  Object.freeze({ id: "antecedentes", label: "Antecedentes", hint: "Alergias y antecedentes consolidados de las atenciones", defaultOn: true }),
  Object.freeze({ id: "farmacos", label: "Fármacos en uso", hint: "Registro longitudinal de fármacos en uso de la ficha", defaultOn: true }),
  Object.freeze({ id: "laboratorio", label: "Laboratorio", hint: "Últimas órdenes validadas de SYSLAB", defaultOn: false, external: true }),
  Object.freeze({ id: "imagenes", label: "Imágenes", hint: "Hallazgos e impresión de informes de MMRAD", defaultOn: false, external: true }),
]);

export const AI_SOURCES_STORAGE_KEY = "eloisa_ap_ai_sources_v1";

/** Caps that keep the extra sources inside a predictable token budget. */
export const AI_SOURCE_LIMITS = Object.freeze({
  farmacos: 25,
  labOrders: 5,
  labChars: 900,
  imagingReports: 3,
  imagingFindingsChars: 900,
  imagingImpressionChars: 700,
  exalabReports: 4,
  exalabExamsChars: 160,
  exalabChars: 900,
  exalabLines: 60,
});

const SOURCE_IDS = AI_CONTEXT_SOURCES.map((source) => source.id);

/**
 * Valid source ids from a saved selection; anything unreadable falls back to the defaults.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function normalizeAiSourceSelection(raw) {
  if (!Array.isArray(raw)) {
    return AI_CONTEXT_SOURCES.filter((source) => source.defaultOn).map((source) => source.id);
  }
  const wanted = new Set(raw.map((id) => String(id)));
  return SOURCE_IDS.filter((id) => wanted.has(id));
}

/** @param {string} text @param {number} max */
function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trim()}… [truncado]`;
}

/** Timestamp of the first `dd-mm-yyyy` / `yyyy-mm-dd` date in free text, or 0. @param {unknown} text */
function parseSourceDate(text) {
  const value = String(text || "");
  const dmy = value.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])).getTime();
  const ymd = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])).getTime();
  return 0;
}

/** @param {number} ts @param {number} refTs */
const relative = (ts, refTs) => (ts > 0 ? formatRelativeClinicalOffset(ts, refTs) : "fecha no registrada");

/** Drops the `Lab HHR (04-11-2026): ` lead of the compact lab text (facility + absolute date). @param {unknown} summary */
function stripLabLead(summary) {
  return cleanText(summary).replace(/^Lab\b[^:(]*(?:\([^)]*\))?\s*:\s*/i, "");
}

// Lines of a lab report that describe the person, the requester, the place or the
// signature instead of a result. Tested on lowercase text without accents.
const REPORT_HEADER_LINE = new RegExp(
  [
    "\\b(?:paciente|nombres?|apellidos?|rut|run|identificacion|ficha|edad|sexo|genero|nacimiento",
    "direccion|domicilio|comuna|telefono|fono|celular|correo|email|medic[oa]|dra?|doctora?",
    "solicitante|solicitad[oa]|profesional|procedencia|servicio|prevision|validad[oa]|validacion",
    "responsable|tecnolog[oa]|tm|qf|bq|firma|folio|orden|solicitud|pagina|fecha|hora|recepcion",
    "impres[oa]|impresion|laboratorio|hospital|clinica|cesfam|consultorio|directora?)\\b",
    "\\bn[°º]|www|https?:|@",
  ].join("|")
);
const REPORT_QUALITATIVE =
  /\b(?:positiv[oa]|negativ[oa]|reactiv[oa]|normal|ausentes?|presentes?|escas[oa]s?|abundantes?|regular|trazas|indetectable|detectable|sensible|resistente|intermedi[oa])\b/;
const REPORT_RUT_LIKE = /\d{1,2}\.?\d{3}\.?\d{3}\s*[-–]\s*[\dkK]\b/;
const REPORT_DATE_TOKEN = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b/g;
const REPORT_TIME_TOKEN = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:hrs?|h))?\b/gi;

/**
 * Result rows of a lab report's text (one row per line). Allow-list: a row needs an
 * analyte name plus a number or a qualitative result, and any line that names a
 * person, an identifier, a place, a date label or a signature is dropped whole. A
 * report whose text has no line breaks yields nothing rather than a guess.
 * @param {unknown} text
 * @param {{ maxLines?: number }} [opts]
 * @returns {string[]}
 */
export function extractLabReportResultLines(text, { maxLines = AI_SOURCE_LIMITS.exalabLines } = {}) {
  const rows = [];
  const seen = new Set();
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line.length < 3 || line.length > 200) continue;
    const plain = line.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (REPORT_HEADER_LINE.test(plain) || REPORT_HEADER_LINE.test(plain.replace(/\./g, ""))) continue;
    if (REPORT_RUT_LIKE.test(line)) continue;
    const row = line
      .replace(REPORT_DATE_TOKEN, "")
      .replace(REPORT_TIME_TOKEN, "")
      .replace(/\(\s*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!/[A-Za-zÁÉÍÓÚÑáéíóúñ]{2}/.test(row)) continue;
    if (!/\d/.test(row) && !REPORT_QUALITATIVE.test(plain)) continue;
    const key = row.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
    if (rows.length >= maxLines) break;
  }
  return rows;
}

/**
 * @typedef {{
 *   farmacosEnUso?: readonly unknown[] | null,
 *   labs?: readonly unknown[] | null,
 *   imaging?: readonly unknown[] | null,
 *   exalab?: readonly unknown[] | null,
 * }} AiExtraSourcesInput
 */

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function asSourceRecord(value) {
  return value && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : null;
}

/**
 * De-identified Markdown sections for the selected extra sources.
 *
 * @param {{
 *   sources?: AiExtraSourcesInput | null,
 *   knownIds?: ReturnType<typeof import("./deidentify.js").extractKnownIdentifiers> | null,
 *   refTs?: number,
 *   counters?: Record<string, number>,
 * }} [opts]
 * @returns {Array<{ id: string, title: string, markdown: string, items: string[] }>}
 */
export function buildAiExtraSections({ sources = null, knownIds = null, refTs = 0, counters = {} } = {}) {
  if (!sources) return [];
  const scrub = (/** @type {unknown} */ text) => scrubFreeTextPhi(String(text || "").replace(/\s*\n\s*/g, " "), knownIds, counters);
  const limits = AI_SOURCE_LIMITS;
  /** @type {Array<{ id: string, title: string, markdown: string, items: string[] }>} */
  const sections = [];
  /** @param {string} id @param {string} title @param {string[]} items */
  const push = (id, title, items) => {
    if (!items.length) return;
    sections.push({ id, title, markdown: [`## ${title}`, ...items.map((item) => `- ${item}`)].join("\n"), items });
  };

  if (Array.isArray(sources.farmacosEnUso)) {
    const seen = new Set();
    const lines = [];
    for (const rawItem of toArray(sources.farmacosEnUso)) {
      const item = asSourceRecord(rawItem);
      const desc = scrub(item?.descripcion);
      const key = desc.toLowerCase();
      if (!desc || seen.has(key)) continue;
      seen.add(key);
      const meta = [relative(Number(item?.fechaTs || 0), refTs), item?.isExternal ? "receta externa" : ""]
        .filter(Boolean)
        .join(", ");
      lines.push(`${desc} (${meta})`);
      if (lines.length >= limits.farmacos) break;
    }
    push("farmacos", "Fármacos en uso (registro longitudinal)", lines);
  }

  if (Array.isArray(sources.labs)) {
    const lines = [];
    for (const rawEntry of toArray(sources.labs).slice(0, limits.labOrders)) {
      const entry = asSourceRecord(rawEntry);
      const values = clip(scrub(stripLabLead(entry?.summary)), limits.labChars);
      const abnormal = toArray(entry?.abnormal).map((line) => scrub(line)).filter(Boolean);
      if (!values && !abnormal.length) continue;
      const parts = [values, abnormal.length ? `Fuera de rango: ${abnormal.join("; ")}` : ""].filter(Boolean);
      lines.push(`${relative(parseSourceDate(entry?.date), refTs)}: ${parts.join(" | ")}`);
    }
    push("laboratorio", "Laboratorio reciente (resultados validados)", lines);
  }

  if (Array.isArray(sources.imaging)) {
    const lines = [];
    for (const rawEntry of toArray(sources.imaging).slice(0, limits.imagingReports)) {
      const entry = asSourceRecord(rawEntry);
      // Only the structured clinical body: headers and signatures of the report never go out.
      const findings = clip(scrub(entry?.findings), limits.imagingFindingsChars);
      const impression = clip(scrub(entry?.impression), limits.imagingImpressionChars);
      if (!findings && !impression) continue;
      const body = [findings ? `Hallazgos: ${findings}` : "", impression ? `Impresión: ${impression}` : ""]
        .filter(Boolean)
        .join(" ");
      const head = [relative(parseSourceDate(entry?.date), refTs), scrub(entry?.label)].filter(Boolean).join(" · ");
      lines.push(`${head}: ${body}`);
    }
    push("imagenes", "Informes de imágenes", lines);
  }

  if (Array.isArray(sources.exalab)) {
    const lines = [];
    for (const rawEntry of toArray(sources.exalab).slice(0, limits.exalabReports)) {
      const entry = asSourceRecord(rawEntry);
      // Only the result rows of the report: its header, requester and signature never go out.
      const exams = clip(scrub(entry?.exams), limits.exalabExamsChars);
      const values = clip(scrub(extractLabReportResultLines(entry?.text).join("; ")), limits.exalabChars);
      if (!exams && !values) continue;
      const body = values || "resultados no leídos (revisar el informe original)";
      lines.push(`${relative(parseSourceDate(entry?.date), refTs)}: ${[exams, body].filter(Boolean).join(" — ")}`);
    }
    push("exalab", "Laboratorio Exalab (informes originales)", lines);
  }

  return sections;
}
