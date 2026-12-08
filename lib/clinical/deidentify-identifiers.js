/**
 * Known-identifier extraction, HIPAA age generalization, and relative offset
 * helpers for `lib/clinical/deidentify.js`.
 * Pure ESM, zero DOM/Chrome dependencies, zero explicit `any`.
 */
import {
  SURNAME_PARTICLES,
  cleanText,
  stripAccents,
  normalizeRut,
  formatRut,
  parseRayenDate,
  parseInputDate,
  toArray,
} from "./formatters.js";

/**
 * Common Spanish / clinical words that also occur as Chilean names or surnames.
 * When a patient/clinician carries one of these tokens, single-token scrubbing only
 * redacts it when capitalized mid-sentence or paired with an honorific/other name token,
 * so clinical prose like "eritema en palma derecha" or "lesión rosa pálido" stays intact.
 */
export const AMBIGUOUS_CLINICAL_WORDS = new Set([
  "ada",
  "agua",
  "aire",
  "alerta",
  "alma",
  "alta",
  "alto",
  "amargo",
  "ana",
  "ara",
  "baja",
  "bajo",
  "base",
  "boca",
  "blando",
  "blanco",
  "bravo",
  "bueno",
  "buena",
  "cabeza",
  "calor",
  "campo",
  "campos",
  "cara",
  "caro",
  "caso",
  "claro",
  "cortes",
  "cruz",
  "cuello",
  "cuerpo",
  "dato",
  "debil",
  "dolor",
  "dulce",
  "duro",
  "edad",
  "eva",
  "fino",
  "firme",
  "flor",
  "flores",
  "foco",
  "frio",
  "fuente",
  "fuentes",
  "fuerte",
  "grado",
  "gris",
  "guerra",
  "hora",
  "lago",
  "largo",
  "leon",
  "leve",
  "libre",
  "linea",
  "luna",
  "luz",
  "malo",
  "mano",
  "mar",
  "marca",
  "mayor",
  "media",
  "menor",
  "moral",
  "morales",
  "negro",
  "nuevo",
  "ojo",
  "palma",
  "pared",
  "paredes",
  "paz",
  "peso",
  "pico",
  "pie",
  "piel",
  "plan",
  "plano",
  "puente",
  "pulso",
  "reyes",
  "rio",
  "rios",
  "rojo",
  "rosa",
  "sala",
  "salas",
  "sana",
  "sangre",
  "sano",
  "seco",
  "sierra",
  "silva",
  "sol",
  "solo",
  "soto",
  "talla",
  "tipo",
  "torre",
  "torres",
  "vena",
  "vera",
  "verde",
  "via",
  "vida",
  "zona",
]);

export const KNOWN_PLACEHOLDER_RE =
  /\[(?:PACIENTE|PROFESIONAL|PERSONA|RUT|EMAIL|TELÉFONO|FECHA_NAC|FICHA|DIRECCIÓN|ESTABLECIMIENTO)\]/g;

export const PLACEHOLDER_TOKENS = new Set([
  "paciente",
  "profesional",
  "persona",
  "rut",
  "email",
  "telefono",
  "fecha_nac",
  "ficha",
  "direccion",
  "establecimiento",
]);

/**
 * Escapes a literal string for RegExp construction.
 * @param {string} value
 */
export function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds an accent-insensitive regex source fragment for a Latin token/phrase.
 * E.g. "nuñez" -> "n[uúü]ñ?[eé]z" (exact diacritic classes per character).
 * @param {string} raw
 */
export function toAccentInsensitivePattern(raw) {
  const norm = stripAccents(raw);
  /** @type {Record<string, string>} */
  const map = {
    a: "[aáàäâ]",
    e: "[eéèëê]",
    i: "[iíìïî]",
    o: "[oóòöô]",
    u: "[uúùüû]",
    n: "[nñ]",
  };
  let out = "";
  for (const ch of norm) {
    if (map[ch]) {
      out += map[ch];
    } else if (/\s/.test(ch)) {
      out += "\\s+";
    } else {
      out += escapeRegExp(ch);
    }
  }
  return out;
}

/**
 * @param {Record<string, number>} counters
 * @param {string} key
 * @param {number} [delta]
 */
export function bumpCounter(counters, key, delta = 1) {
  if (!counters || delta <= 0) return;
  counters[key] = (counters[key] || 0) + delta;
}

/**
 * Splits a full name into normalized candidate tokens (>= 3 chars, excluding surname particles).
 * @param {string} fullName
 * @returns {string[]}
 */
function extractNameTokens(fullName) {
  const clean = cleanText(fullName);
  if (!clean) return [];
  const rawParts = clean.split(/[\s,;/()]+/).filter(Boolean);
  const tokens = [];
  for (const part of rawParts) {
    const norm = stripAccents(part).replace(/[^a-z]/g, "");
    if (norm.length < 3) continue;
    if (SURNAME_PARTICLES.has(norm)) continue;
    if (PLACEHOLDER_TOKENS.has(norm)) continue;
    tokens.push(norm);
  }
  return tokens;
}

/**
 * Generates multi-word name phrases (full name, adjacent pairs) to scrub before individual tokens.
 * @param {string} fullName
 * @returns {string[]}
 */
function extractNamePhrases(fullName) {
  const parts = cleanText(fullName)
    .split(/\s+/)
    .map((p) => p.replace(/^[^A-Za-zÁÉÍÓÚÑáéíóúñ]+|[^A-Za-zÁÉÍÓÚÑáéíóúñ]+$/g, ""))
    .filter(Boolean);
  if (parts.length < 2) return [];
  const phrases = new Set();
  phrases.add(parts.join(" "));
  for (let i = 0; i < parts.length - 1; i += 1) {
    const a = stripAccents(parts[i]);
    const b = stripAccents(parts[i + 1]);
    if (a.length >= 2 && b.length >= 2 && !(SURNAME_PARTICLES.has(a) && SURNAME_PARTICLES.has(b))) {
      phrases.add(`${parts[i]} ${parts[i + 1]}`);
    }
  }
  if (parts.length >= 3) {
    // First name + first surname (skips middle name, common in Chilean notes)
    phrases.add(`${parts[0]} ${parts[parts.length - 2]}`);
    phrases.add(`${parts[0]} ${parts[parts.length - 1]}`);
  }
  return [...phrases].sort((a, b) => b.length - a.length);
}

/**
 * Extracts exact DOB string variants so any mention in free text is scrubbed cleanly.
 * @param {string} rawBirth
 * @param {string} displayBirth
 * @returns {string[]}
 */
function extractBirthDateVariants(rawBirth, displayBirth) {
  const out = new Set();
  const parsed =
    (() => {
      const m = cleanText(displayBirth).match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
      if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return null;
    })() ||
    parseInputDate(rawBirth) ||
    parseRayenDate(rawBirth);
  if (!parsed || Number.isNaN(parsed.getTime())) return [];

  const dd = String(parsed.getDate()).padStart(2, "0");
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const yyyy = String(parsed.getFullYear());
  const dNoPad = String(parsed.getDate());
  const mNoPad = String(parsed.getMonth() + 1);

  out.add(`${dd}-${mm}-${yyyy}`);
  out.add(`${dd}/${mm}/${yyyy}`);
  out.add(`${dd}.${mm}.${yyyy}`);
  out.add(`${yyyy}-${mm}-${dd}`);
  out.add(`${yyyy}/${mm}/${dd}`);
  out.add(`${yyyy}${mm}${dd}`);
  if (dNoPad !== dd || mNoPad !== mm) {
    out.add(`${dNoPad}/${mNoPad}/${yyyy}`);
    out.add(`${dNoPad}-${mNoPad}-${yyyy}`);
  }
  return [...out];
}

/**
 * Builds the dynamic dictionary of known patient, clinician, and facility identifiers
 * from one or more normalized attentions plus optional session metadata.
 *
 * @param {import("./types.js").Attention | import("./types.js").Attention[]} attentionsInput
 * @param {import("./types.js").SanitizedSession | null} [session]
 */
export function extractKnownIdentifiers(attentionsInput, session = null) {
  const list = Array.isArray(attentionsInput)
    ? attentionsInput.filter(Boolean)
    : attentionsInput
      ? [attentionsInput]
      : [];

  const patientPhrases = new Set();
  const patientTokens = new Set();
  const patientStrictTokens = new Set();
  const clinicianPhrases = new Set();
  const clinicianTokens = new Set();
  const rutFormattedSet = new Set();
  const rutNormalizedSet = new Set();
  const rutBodySet = new Set();
  const dobVariants = new Set();
  const facilityNames = new Set();

  for (const att of list) {
    if (att.patientName) {
      for (const phrase of extractNamePhrases(att.patientName)) {
        patientPhrases.add(phrase);
      }
      for (const tok of extractNameTokens(att.patientName)) {
        patientTokens.add(tok);
        if (!AMBIGUOUS_CLINICAL_WORDS.has(tok) && tok.length >= 4) {
          patientStrictTokens.add(tok);
        }
      }
    }

    const rutNorm = normalizeRut(att.rutRaw || att.rutFormatted);
    if (rutNorm.length >= 7) {
      rutNormalizedSet.add(rutNorm);
      rutFormattedSet.add(formatRut(rutNorm));
      const body = rutNorm.slice(0, -1);
      if (body.length >= 7) rutBodySet.add(body);
    }

    for (const v of extractBirthDateVariants(att.birthDateRaw || "", att.birthDateDisplay || "")) {
      dobVariants.add(v);
    }

    for (const f of toArray(att.funcionarios)) {
      if (!f?.nombre) continue;
      for (const phrase of extractNamePhrases(f.nombre)) clinicianPhrases.add(phrase);
      for (const tok of extractNameTokens(f.nombre)) clinicianTokens.add(tok);
    }

    for (const e of toArray(att.enmendaciones)) {
      if (!e?.funcionario) continue;
      for (const phrase of extractNamePhrases(e.funcionario)) clinicianPhrases.add(phrase);
      for (const tok of extractNameTokens(e.funcionario)) clinicianTokens.add(tok);
    }
  }

  if (session?.doctorName) {
    for (const phrase of extractNamePhrases(session.doctorName)) clinicianPhrases.add(phrase);
    for (const tok of extractNameTokens(session.doctorName)) clinicianTokens.add(tok);
  }
  if (session?.nodeName && cleanText(session.nodeName).length >= 4) {
    facilityNames.add(cleanText(session.nodeName));
  }

  // Ensure tokens belonging to the patient always get tagged [PACIENTE] rather than [PROFESIONAL]
  for (const tok of patientTokens) {
    clinicianTokens.delete(tok);
  }

  return {
    patientPhrases: [...patientPhrases].sort((a, b) => b.length - a.length),
    patientTokens: [...patientTokens].sort((a, b) => b.length - a.length),
    patientStrictTokens: [...patientStrictTokens].sort((a, b) => b.length - a.length),
    clinicianPhrases: [...clinicianPhrases].sort((a, b) => b.length - a.length),
    clinicianTokens: [...clinicianTokens].sort((a, b) => b.length - a.length),
    rutFormatted: [...rutFormattedSet],
    rutNormalized: [...rutNormalizedSet],
    rutBodies: [...rutBodySet],
    dobVariants: [...dobVariants].sort((a, b) => b.length - a.length),
    facilityNames: [...facilityNames].sort((a, b) => b.length - a.length),
  };
}

/**
 * Caps ages > 89 years to ">89 años" per HIPAA Safe Harbor while preserving exact pediatric/adult ages.
 * @param {string} ageText
 * @returns {string}
 */
export function generalizeAge(ageText) {
  const clean = cleanText(ageText);
  if (!clean) return "";
  const m = clean.match(/^(\d{1,3})\s*(?:a[ñn]os?|a\b)/i);
  if (m && Number(m[1]) >= 90) {
    return ">89 años";
  }
  return clean;
}

/**
 * Converts an encounter timestamp into a relative clinical offset (T-0d, T-14d, T-125d (~4m))
 * anchored to `refTs`, preserving exact clinical intervals without exposing calendar dates.
 *
 * @param {number} fechaTs
 * @param {number} refTs
 * @returns {string}
 */
export function formatRelativeClinicalOffset(fechaTs, refTs) {
  if (!Number.isFinite(fechaTs) || fechaTs <= 0) return "T-?";
  const anchor = Number.isFinite(refTs) && refTs > 0 ? refTs : fechaTs;
  const startOfDay = (/** @type {number} */ ts) => {
    const d = new Date(ts);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  const diffDays = Math.round((startOfDay(anchor) - startOfDay(fechaTs)) / 86400000);
  if (diffDays === 0) return "T-0d";
  if (diffDays < 0) return `T+${Math.abs(diffDays)}d`;
  if (diffDays < 60) return `T-${diffDays}d`;
  if (diffDays < 365) {
    const months = Math.max(1, Math.round(diffDays / 30));
    return `T-${diffDays}d (~${months}m)`;
  }
  const years = (diffDays / 365).toFixed(1).replace(/\.0$/, "");
  return `T-${diffDays}d (~${years}a)`;
}
