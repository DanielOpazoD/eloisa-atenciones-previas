// @ts-check
/**
 * Quick Clinical Slash Snippets (`/hta`, `/dm2`, `/erc`, `/ef`, `/plan`, custom)
 * for the Anamnesis Editor and Document Generator.
 *
 * Privacy & sync invariants (hueso):
 *  - Snippets are strictly generic clinical templates (ZERO PHI, ZERO secrets).
 *  - Dynamic patient placeholders (`{edad}`, `{sexo}`, `{dx}`, `{farmacos}`, `{fecha}`)
 *    are expanded only in RAM at insertion time from the active encounter.
 *  - Slash triggers activate only at text start or after whitespace/opening punctuation,
 *    never inside URLs (`https://...`), units (`mg/dL`), or dates (`12/2026`).
 */
import Contracts from "./contracts.js";
import { stripAccents, getPrimaryDiagnosisLabel } from "./formatters.js";
import { formatCompactPrescription } from "./prescriptions.js";

export const CLINICAL_SNIPPETS_STORAGE_KEY = "eloisa_ap_clinical_snippets_v1";
const MAX_CLINICAL_SNIPPETS = 40;
const MAX_SNIPPET_BODY_CHARS = 1200;

/** @typedef {{ trigger: string, label: string, body: string }} ClinicalSnippet */

/** @type {readonly ClinicalSnippet[]} */
export const DEFAULT_CLINICAL_SNIPPETS = Object.freeze([
  Object.freeze({
    trigger: "hta",
    label: "Control HTA",
    body:
      "Control de hipertensión arterial esencial. Refiere adherencia regular a tratamiento antihipertensivo. Sin cefalea, disnea de esfuerzos, dolor torácico ni edema de extremidades inferiores.\n\nPlan: mantener esquema habitual ({farmacos}), automonitoreo de presión arterial y control en policlínico.",
  }),
  Object.freeze({
    trigger: "dm2",
    label: "Control DM2",
    body:
      "Control de diabetes mellitus tipo 2. Sin polidipsia, poliuria ni episodios sugerentes de hipoglicemia. Se refuerzan medidas dietéticas, actividad física, adherencia a fármacos y cuidado de pies.\n\nPlan: mantener terapia ({farmacos}), revisar HbA1c, función renal y fondo de ojo según vigencia.",
  }),
  Object.freeze({
    trigger: "erc",
    label: "Seguimiento ERC",
    body:
      "Seguimiento de enfermedad renal crónica. Sin síntomas urémicos, disnea ni signos de sobrecarga de volumen. Se evalúa evolución de creatinina, VFG (CKD-EPI 2021) y relación albúmina/creatinina.\n\nPlan: nefroprotección, evitar AINEs/nefrotóxicos y ajustar dosis farmacológicas según VFG.",
  }),
  Object.freeze({
    trigger: "ef",
    label: "Examen físico normal",
    body:
      "Examen físico: vigil, orientado, hemodinámicamente estable, afebril. Cardiopulmonar: RR2T sin soplos; MP(+) SRA. Abdomen: blando, depresible, indoloro, RHA(+). Extremidades: sin edemas ni signos de TVP.",
  }),
  Object.freeze({
    trigger: "plan",
    label: "Plan e indicaciones",
    body:
      "Plan ({fecha}):\n- Mantener tratamiento crónico habitual ({farmacos}).\n- Solicitar exámenes de control.\n- Educación sobre signos de alarma y reconsulta en caso de deterioro.\n- Control ambulatorio según evolución.",
  }),
  Object.freeze({
    trigger: "resumen",
    label: "Encabezado clínico",
    body: "Paciente de {edad}, en seguimiento por {dx}, con tratamiento habitual: {farmacos}.",
  }),
]);

const TRIGGER_BOUNDARY_RE = /(?:^|[\s([{\n])/;
const VALID_TRIGGER_RE = /^[a-z0-9_-]{1,24}$/;

/**
 * Normalizes a user-supplied slash trigger into lowercase ASCII (`a-z0-9_-`, max 24 chars).
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeSlashTrigger(raw) {
  const clean = stripAccents(String(raw || ""))
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[^a-z0-9_-]+/g, "")
    .slice(0, 24);
  return VALID_TRIGGER_RE.test(clean) ? clean : "";
}

/**
 * Validates that a snippet contains valid fields and ZERO PHI/secrets before storage/sync.
 * @param {unknown} raw
 * @returns {{ ok: true, snippet: ClinicalSnippet } | { ok: false, error: string }}
 */
export function validateClinicalSnippet(raw) {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Plantilla inválida." };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const trigger = normalizeSlashTrigger(obj.trigger);
  if (!trigger) {
    return {
      ok: false,
      error: "El atajo debe usar solo letras, números, guion o guion bajo (ej: hta, ef_resp).",
    };
  }
  const label = String(obj.label || "").replace(/\s+/g, " ").trim().slice(0, 60) || `/${trigger}`;
  const body = String(obj.body || "").replace(/\r\n/g, "\n").trim();
  if (!body) {
    return { ok: false, error: "Escribe el texto clínico de la plantilla." };
  }
  if (body.length > MAX_SNIPPET_BODY_CHARS) {
    return {
      ok: false,
      error: `La plantilla supera el límite de ${MAX_SNIPPET_BODY_CHARS} caracteres.`,
    };
  }

  const candidate = { trigger, label, body };
  const safety = Contracts.canSyncPreferenceSafely(CLINICAL_SNIPPETS_STORAGE_KEY, [candidate]);
  if (!safety.ok) {
    return {
      ok: false,
      error:
        safety.reason === "sensitive"
          ? "Por seguridad clínica, las plantillas no pueden incluir RUN/RUT, correos ni claves."
          : "La plantilla supera el límite permitido para almacenamiento sincronizado.",
    };
  }

  return { ok: true, snippet: candidate };
}

/**
 * Normalizes a persisted snippets payload (`null`/`undefined` returns built-in defaults).
 * @param {unknown} stored
 * @returns {ClinicalSnippet[]}
 */
export function normalizeClinicalSnippets(stored) {
  if (stored == null) {
    return DEFAULT_CLINICAL_SNIPPETS.map((s) => ({ ...s }));
  }
  const storedItems =
    typeof stored === "object" ? /** @type {Record<string, unknown>} */ (stored).items : null;
  const rawList = Array.isArray(stored)
    ? stored
    : Array.isArray(storedItems)
      ? storedItems
      : null;
  if (!rawList) {
    return DEFAULT_CLINICAL_SNIPPETS.map((s) => ({ ...s }));
  }

  /** @type {ClinicalSnippet[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const item of rawList) {
    if (out.length >= MAX_CLINICAL_SNIPPETS) break;
    const checked = validateClinicalSnippet(item);
    if (!checked.ok) continue;
    if (seen.has(checked.snippet.trigger)) continue;
    seen.add(checked.snippet.trigger);
    out.push(checked.snippet);
  }
  return out;
}

/**
 * Wraps normalized snippets in a versioned storage envelope so an intentionally empty
 * user list is distinguishable from "never customized yet".
 * @param {ClinicalSnippet[]} items
 */
export function serializeClinicalSnippets(items) {
  return {
    version: 1,
    items: normalizeClinicalSnippets(items),
  };
}

/**
 * Detects an active `/query` slash command immediately preceding `caretPos`.
 * Never fires mid-word (`mg/dL`, `12/2026`, `https://...`).
 * @param {string} text
 * @param {number} caretPos
 * @returns {{ start: number, end: number, query: string } | null}
 */
export function findSlashTrigger(text, caretPos) {
  const src = String(text || "");
  const pos = Math.max(0, Math.min(src.length, Number(caretPos) || 0));
  const before = src.slice(0, pos);
  const m = before.match(/(?:^|[\s([{\n])(\/([a-zA-Z0-9_-]{0,24}))$/);
  if (!m) return null;
  const fullSlashToken = m[1];
  const query = m[2] || "";
  const start = pos - fullSlashToken.length;
  if (start > 0 && !TRIGGER_BOUNDARY_RE.test(src.charAt(start - 1))) {
    return null;
  }
  return { start, end: pos, query: query.toLowerCase() };
}

/**
 * Filters snippets accent-insensitively by trigger prefix, trigger substring, label, or body.
 * @param {readonly ClinicalSnippet[]} snippets
 * @param {string} query
 * @returns {ClinicalSnippet[]}
 */
export function filterClinicalSnippets(snippets, query) {
  const list = Array.isArray(snippets) ? snippets : [];
  const q = stripAccents(String(query || "")).toLowerCase().trim();
  if (!q) return [...list];

  /** @type {Array<{ item: ClinicalSnippet, rank: number }>} */
  const scored = [];
  for (const item of list) {
    const trig = stripAccents(item.trigger).toLowerCase();
    const label = stripAccents(item.label).toLowerCase();
    const body = stripAccents(item.body).toLowerCase();
    if (trig === q) scored.push({ item, rank: 0 });
    else if (trig.startsWith(q)) scored.push({ item, rank: 1 });
    else if (trig.includes(q)) scored.push({ item, rank: 2 });
    else if (label.includes(q)) scored.push({ item, rank: 3 });
    else if (body.includes(q)) scored.push({ item, rank: 4 });
  }
  scored.sort((a, b) => a.rank - b.rank || a.item.trigger.localeCompare(b.item.trigger));
  return scored.map((s) => s.item);
}

/**
 * Formats today's date as `DD-MM-YYYY` (Chilean clinical standard).
 * @param {Date} [now]
 */
function formatTodayCl(now = new Date()) {
  const d = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}-${mm}-${d.getFullYear()}`;
}

/**
 * Extracts safe transient clinical placeholders from an active normalized attention.
 * Never persisted — used purely in RAM when expanding a `/` snippet into the editor.
 * @param {unknown} att
 * @param {Date} [now]
 */
export function buildSnippetContextFromAttention(att, now = new Date()) {
  const fecha = formatTodayCl(now);
  if (!att || typeof att !== "object") {
    return { edad: "", sexo: "", dx: "", farmacos: "", fecha };
  }
  const rec = /** @type {Record<string, unknown>} */ (att);
  const edad = String(rec.ageText || "").trim();
  const sexo = String(rec.sexLabel || "").trim();
  const dxList = Array.isArray(rec.diagnosticos)
    ? rec.diagnosticos
        .map((d) =>
          d && typeof d === "object"
            ? getPrimaryDiagnosisLabel(/** @type {{ descripcion?: unknown, clasificacion?: unknown }} */ (d))
            : ""
        )
        .filter(Boolean)
    : [];
  const rxList = Array.isArray(rec.prescripciones)
    ? rec.prescripciones
        .filter((p) => Boolean(p && typeof p === "object" && !/** @type {Record<string, unknown>} */ (p).suspendido))
        .map((p) => {
          const rx = /** @type {{ descripcion?: unknown, observacion?: unknown }} */ (p);
          return formatCompactPrescription(rx) || String(rx.descripcion || "").trim();
        })
        .filter(Boolean)
        .slice(0, 6)
    : [];

  return {
    edad,
    sexo,
    dx: dxList.slice(0, 4).join(", "),
    farmacos: rxList.join("; "),
    fecha,
  };
}

/**
 * Expands `{edad}`, `{sexo}`, `{dx}`, `{farmacos}`, `{fecha}` placeholders cleanly.
 * @param {string} body
 * @param {{ edad?: string, sexo?: string, dx?: string, farmacos?: string, fecha?: string }} [ctx]
 * @returns {string}
 */
export function expandSnippetBody(body, ctx = {}) {
  const map = {
    edad: String(ctx?.edad || "").trim() || "edad según ficha",
    sexo: String(ctx?.sexo || "").trim() || "sexo según ficha",
    dx: String(ctx?.dx || "").trim() || "patología en control",
    farmacos: String(ctx?.farmacos || "").trim() || "según indicación vigente",
    fecha: String(ctx?.fecha || "").trim() || formatTodayCl(),
  };

  return String(body || "").replace(/\{(edad|sexo|dx|farmacos|fecha)\}/gi, (_, key) => {
    const k = /** @type {keyof typeof map} */ (String(key).toLowerCase());
    return map[k] ?? "";
  });
}

/**
 * Replaces the active `/query` token with `expandedText` and returns updated text + caret offset.
 * @param {string} text
 * @param {{ start: number, end: number }} triggerMatch
 * @param {string} expandedText
 * @returns {{ nextText: string, nextCaret: number }}
 */
export function applySnippetAtTrigger(text, triggerMatch, expandedText) {
  const src = String(text || "");
  const start = Math.max(0, Math.min(src.length, triggerMatch.start));
  const end = Math.max(start, Math.min(src.length, triggerMatch.end));
  const inserted = String(expandedText || "");
  const nextText = src.slice(0, start) + inserted + src.slice(end);
  return { nextText, nextCaret: start + inserted.length };
}
