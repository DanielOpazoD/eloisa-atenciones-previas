/**
 * Extra clinical sources for the AI context beyond the encounter fields:
 * longitudinal drugs in use, recent lab results (SYSLAB) and imaging reports (MMRAD).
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

function clip(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trim()}… [truncado]`;
}

/** Timestamp of the first `dd-mm-yyyy` / `yyyy-mm-dd` date in free text, or 0. */
function parseSourceDate(text) {
  const value = String(text || "");
  const dmy = value.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])).getTime();
  const ymd = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])).getTime();
  return 0;
}

const relative = (ts, refTs) => (ts > 0 ? formatRelativeClinicalOffset(ts, refTs) : "fecha no registrada");

/** Drops the `Lab HHR (04-11-2026): ` lead of the compact lab text (facility + absolute date). */
function stripLabLead(summary) {
  return cleanText(summary).replace(/^Lab\b[^:(]*(?:\([^)]*\))?\s*:\s*/i, "");
}

/**
 * De-identified Markdown sections for the selected extra sources.
 *
 * @param {{
 *   sources?: {
 *     farmacosEnUso?: Array<{ descripcion?: string, fechaTs?: number, isExternal?: boolean }> | null,
 *     labs?: Array<{ date?: string, summary?: string, abnormal?: string[] }> | null,
 *     imaging?: Array<{ date?: string, label?: string, findings?: string, impression?: string }> | null,
 *   } | null,
 *   knownIds?: any,
 *   refTs?: number,
 *   counters?: Record<string, number>,
 * }} opts
 * @returns {Array<{ id: string, title: string, markdown: string, items: string[] }>}
 */
export function buildAiExtraSections({ sources = null, knownIds = null, refTs = 0, counters = {} } = {}) {
  if (!sources) return [];
  const scrub = (text) => scrubFreeTextPhi(String(text || "").replace(/\s*\n\s*/g, " "), knownIds, counters);
  const limits = AI_SOURCE_LIMITS;
  /** @type {Array<{ id: string, title: string, markdown: string, items: string[] }>} */
  const sections = [];
  const push = (id, title, items) => {
    if (!items.length) return;
    sections.push({ id, title, markdown: [`## ${title}`, ...items.map((item) => `- ${item}`)].join("\n"), items });
  };

  if (Array.isArray(sources.farmacosEnUso)) {
    const seen = new Set();
    const lines = [];
    for (const item of toArray(sources.farmacosEnUso)) {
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
    for (const entry of toArray(sources.labs).slice(0, limits.labOrders)) {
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
    for (const entry of toArray(sources.imaging).slice(0, limits.imagingReports)) {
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

  return sections;
}
