/**
 * Clinical PHI De-Identification Engine (HIPAA Safe Harbor + Chilean Ley 19.628 / 20.584).
 *
 * Two-layer zero-PHI pipeline:
 *  1. Structural stripping: removes direct identifiers (names, RUT/RUN, DOB, IDs, exact dates),
 *     caps ages > 89, and maps encounter timestamps to relative clinical offsets (T-0d, T-14d...).
 *  2. Contextual free-text scrubbing: redacts known patient/clinician tokens (preserving clinical
 *     vocabulary) plus universal Chilean/international PII (RUT, phones, emails, addresses, fichas).
 *  3. Independent fail-closed verifier (`verifyDeidentifiedText`): inspects serialized payloads
 *     before any external AI dispatch or clipboard export.
 *
 * Pure ES module — zero DOM, zero Chrome APIs, zero network, zero runtime dependencies.
 */
import {
  SURNAME_PARTICLES,
  cleanText,
  stripAccents,
  normalizeRut,
  formatRut,
  parseRayenDate,
  parseInputDate,
  getPrimaryDiagnosisLabel,
  toArray,
} from "./formatters.js";
import {
  formatCompactPrescription,
  getCleanIndicationsAndControls,
} from "./prescriptions.js";

/**
 * Common Spanish / clinical words that also occur as Chilean names or surnames.
 * When a patient/clinician carries one of these tokens, single-token scrubbing only
 * redacts it when capitalized mid-sentence or paired with an honorific/other name token,
 * so clinical prose like "eritema en palma derecha" or "lesión rosa pálido" stays intact.
 */
const AMBIGUOUS_CLINICAL_WORDS = new Set([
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

const KNOWN_PLACEHOLDER_RE =
  /\[(?:PACIENTE|PROFESIONAL|PERSONA|RUT|EMAIL|TELÉFONO|FECHA_NAC|FICHA|DIRECCIÓN|ESTABLECIMIENTO)\]/g;

const PLACEHOLDER_TOKENS = new Set([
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
function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds an accent-insensitive regex source fragment for a Latin token/phrase.
 * E.g. "nuñez" -> "n[uúü]ñ?[eé]z" (exact diacritic classes per character).
 * @param {string} raw
 */
function toAccentInsensitivePattern(raw) {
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
function bumpCounter(counters, key, delta = 1) {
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

/** @param {string} whole @param {number} start @param {number} end */
function isInsideKnownPlaceholder(whole, start, end) {
  KNOWN_PLACEHOLDER_RE.lastIndex = 0;
  let m;
  while ((m = KNOWN_PLACEHOLDER_RE.exec(whole)) !== null) {
    const pStart = m.index;
    const pEnd = pStart + m[0].length;
    if (start >= pStart && end <= pEnd) return true;
    if (pStart > end) break;
  }
  return false;
}

/**
 * Replaces regex matches while never mutating our own `[PLACEHOLDER]` tags
 * (yet still redacting real PHI written inside clinical brackets like `[Juan Pérez]`).
 * @param {string} input
 * @param {RegExp} regex
 * @param {string | ((...args: any[]) => string)} replacer
 * @param {Record<string, number>} counters
 * @param {string} category
 */
function replaceWithAudit(input, regex, replacer, counters, category) {
  let count = 0;
  const result = input.replace(regex, (...args) => {
    const match = args[0];
    const offset = args[args.length - 2];
    const whole = args[args.length - 1];
    if (isInsideKnownPlaceholder(whole, offset, offset + match.length)) {
      return match;
    }
    const replacement = typeof replacer === "function" ? replacer(...args) : replacer;
    if (replacement !== match) count += 1;
    return replacement;
  });
  bumpCounter(counters, category, count);
  return result;
}

/**
 * Returns true if the token at `offset` sits immediately after sentence-ending punctuation
 * or at the beginning of a line (so initial capitalization could be normal prose, not a name).
 * @param {string} text
 * @param {number} offset
 */
function isSentenceStart(text, offset) {
  const before = text.slice(0, offset);
  if (!before.trim()) return true;
  return /(?:^|[\n.!?:;])\s*$/.test(before);
}

/**
 * Scrubs free clinical text using both dynamic known identifiers and universal Chilean/general PII patterns.
 *
 * @param {string} rawText
 * @param {ReturnType<typeof extractKnownIdentifiers> | null} [knownIds]
 * @param {Record<string, number>} [counters]
 * @returns {string}
 */
export function scrubFreeTextPhi(rawText, knownIds = null, counters = {}) {
  const cleaned = cleanText(rawText);
  if (!cleaned) return "";

  let text = cleaned;
  const ids = knownIds || {
    patientPhrases: [],
    patientTokens: [],
    patientStrictTokens: [],
    clinicianPhrases: [],
    clinicianTokens: [],
    rutFormatted: [],
    rutNormalized: [],
    rutBodies: [],
    dobVariants: [],
    facilityNames: [],
  };

  // 1. Exact known full/multi-word patient & clinician names (accent-insensitive)
  for (const phrase of ids.patientPhrases) {
    const re = new RegExp(`(?<![A-Za-zÁÉÍÓÚÑáéíóúñ])${toAccentInsensitivePattern(phrase)}(?![A-Za-zÁÉÍÓÚÑáéíóúñ])`, "gi");
    text = replaceWithAudit(text, re, "[PACIENTE]", counters, "patientName");
  }
  for (const phrase of ids.clinicianPhrases) {
    const re = new RegExp(`(?<![A-Za-zÁÉÍÓÚÑáéíóúñ])${toAccentInsensitivePattern(phrase)}(?![A-Za-zÁÉÍÓÚÑáéíóúñ])`, "gi");
    text = replaceWithAudit(text, re, "[PROFESIONAL]", counters, "clinicianName");
  }

  // 2. Exact known RUTs (formatted, raw normalized, and labeled body)
  for (const rutF of ids.rutFormatted) {
    const re = new RegExp(`(?<![0-9])${escapeRegExp(rutF).replace(/\\-/g, "\\s*[-–]\\s*")}(?![0-9A-Za-z])`, "gi");
    text = replaceWithAudit(text, re, "[RUT]", counters, "rut");
  }
  for (const rutN of ids.rutNormalized) {
    const body = rutN.slice(0, -1);
    const dv = rutN.slice(-1);
    const re = new RegExp(`(?<![0-9])${escapeRegExp(body)}\\s*[-–]?\\s*${escapeRegExp(dv)}(?![0-9A-Za-z])`, "gi");
    text = replaceWithAudit(text, re, "[RUT]", counters, "rut");
  }
  for (const body of ids.rutBodies) {
    const re = new RegExp(`\\b(?:RUT|RUN|R\\.U\\.T\\.?|R\\.U\\.N\\.?)\\s*[:#]?\\s*${escapeRegExp(body)}\\b`, "gi");
    text = replaceWithAudit(text, re, "[RUT]", counters, "rut");
  }

  // 3. Exact known birth date strings
  for (const dob of ids.dobVariants) {
    const re = new RegExp(`(?<![0-9])${escapeRegExp(dob)}(?![0-9])`, "g");
    text = replaceWithAudit(text, re, "[FECHA_NAC]", counters, "birthDate");
  }

  // 4. Known establishment/node name
  for (const facility of ids.facilityNames) {
    const re = new RegExp(`(?<![A-Za-zÁÉÍÓÚÑáéíóúñ])${toAccentInsensitivePattern(facility)}(?![A-Za-zÁÉÍÓÚÑáéíóúñ])`, "gi");
    text = replaceWithAudit(text, re, "[ESTABLECIMIENTO]", counters, "facility");
  }

  // 5. Universal Chilean RUT / RUN patterns
  text = replaceWithAudit(
    text,
    /(?<![0-9])\d{1,2}\.\d{3}\.\d{3}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/g,
    "[RUT]",
    counters,
    "rut"
  );
  text = replaceWithAudit(
    text,
    /(?<![0-9])\d{7,8}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/g,
    "[RUT]",
    counters,
    "rut"
  );
  text = replaceWithAudit(
    text,
    /\b(?:RUT|RUN|R\.U\.T\.?|R\.U\.N\.?)\s*[:#]?\s*\d{6,8}\s*[-–]?\s*[0-9kK]\b/gi,
    "[RUT]",
    counters,
    "rut"
  );

  // 6. Email addresses
  text = replaceWithAudit(
    text,
    /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    "[EMAIL]",
    counters,
    "email"
  );

  // 7. Phone numbers (Chilean mobile/landline + explicitly labeled phone numbers)
  text = replaceWithAudit(
    text,
    /\b(?:tel[eé]fono|tel\.?|fono|cel(?:ular)?|whatsapp|wsp|contacto)\s*[:#]?\s*\+?\d[\d\s().-]{6,15}\d\b/gi,
    "[TELÉFONO]",
    counters,
    "phone"
  );
  text = replaceWithAudit(
    text,
    /(?:\+56\s*9|\+56\s*[2-7]\d?|(?<![0-9])9)\s*[-]?\s*\d{4}[\s.-]?\d{4}(?![0-9])/g,
    "[TELÉFONO]",
    counters,
    "phone"
  );

  // 8. Labeled birth date mentions
  text = replaceWithAudit(
    text,
    /\b(?:F\.?\s*Nac\.?|fecha\s+de\s+nacimiento|nacid[oa]\s+el)\s*[:#]?\s*\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/gi,
    "[FECHA_NAC]",
    counters,
    "birthDate"
  );

  // 9. Clinical chart / ficha / folio numbers (only when alphanumeric code has >= 3 digits)
  text = replaceWithAudit(
    text,
    /\b(?:ficha(?:\s+cl[ií]nica)?|n[°ºo.]?\s*ficha|historia\s+cl[ií]nica|folio)\s*[:#n°º.]*\s*(?=[A-Za-z0-9-]*\d[A-Za-z0-9-]*\d[A-Za-z0-9-]*\d)[A-Za-z0-9-]{3,16}\b/gi,
    "[FICHA]",
    counters,
    "recordId"
  );

  // 10. Chilean street addresses (strict pattern to avoid clinical phrases like "camino 20 min")
  text = replaceWithAudit(
    text,
    /\b(?:domicilio|direcci[oó]n)\s*[:#]\s*[^\n;]{4,70}/gi,
    "[DIRECCIÓN]",
    counters,
    "address"
  );
  text = replaceWithAudit(
    text,
    /\b(?:[Aa]v(?:da)?\.?|[Aa]venida|[Pp]asaje|[Pp]je\.?|[Pp]oblaci[oó]n|[Pp]ob\.?)\s+[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑ0-9.'°º\s-]{2,45}(?=[,.;\n]|$)/g,
    "[DIRECCIÓN]",
    counters,
    "address"
  );
  text = replaceWithAudit(
    text,
    /\b(?:[Cc]alle|[Vv]illa|[Pp]arcela|[Cc]amino)\s+[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑ.'\s-]{2,35}\s+(?:[Nn][°º]?\s*|#\s*)?\d{1,5}[A-Za-z]?\b/g,
    "[DIRECCIÓN]",
    counters,
    "address"
  );

  // 11. Clinician & personal honorifics + proper names in free text
  text = replaceWithAudit(
    text,
    /\b(?:Dr\.?|Dra\.?|Doctor|Doctora|Klgo\.?|Klga\.?|Matr(?:ona)?\.?|QF)\s+[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑ]+){0,2}\b/g,
    "[PROFESIONAL]",
    counters,
    "clinicianName"
  );
  text = replaceWithAudit(
    text,
    /\b(?:Don|Do[ñn]a|Sr\.?|Sra\.?|Srta\.?)\s+[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑ]+(?:\s+[A-ZÁÉÍÓÚÑ][a-zA-ZÁÉÍÓÚÑ]+){0,2}\b/g,
    "[PERSONA]",
    counters,
    "personName"
  );

  // 12. Known individual patient & clinician name tokens (with ambiguous-word protection)
  /** @param {string[]} tokens @param {string} placeholder @param {string} category */
  const scrubTokenList = (tokens, placeholder, category) => {
    for (const tok of tokens) {
      const pattern = toAccentInsensitivePattern(tok);
      const isAmbiguous = AMBIGUOUS_CLINICAL_WORDS.has(tok);
      const re = new RegExp(`(?<![A-Za-zÁÉÍÓÚÑáéíóúñ])${pattern}(?![A-Za-zÁÉÍÓÚÑáéíóúñ])`, "gi");
      text = replaceWithAudit(
        text,
        re,
        (match, offset, whole) => {
          if (!isAmbiguous) return placeholder;
          const isTitleCase = /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+$/.test(match);
          const before = whole.slice(Math.max(0, offset - 28), offset);
          const hasRelationalCue =
            /\b(?:paciente|pcte\.?|hija?|madre|padre|espos[oa]|pareja|hermano|hermana|sr\.?|sra\.?|don|do[ñn]a|dr\.?|dra\.?)\s*[:,-]?\s*$/i.test(
              before
            );
          if (hasRelationalCue) return placeholder;
          if (isTitleCase && !isSentenceStart(whole, offset)) {
            return placeholder;
          }
          return match;
        },
        counters,
        category
      );
    }
  };

  scrubTokenList(ids.patientTokens, "[PACIENTE]", "patientName");
  scrubTokenList(ids.clinicianTokens, "[PROFESIONAL]", "clinicianName");

  // 13. Collapse adjacent duplicate placeholders produced by multi-token redactions
  text = text
    .replace(/(?:\[PACIENTE\]\s*){2,}/g, "[PACIENTE] ")
    .replace(/(?:\[PROFESIONAL\]\s*){2,}/g, "[PROFESIONAL] ")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  return text;
}

/**
 * Scrubs an array of text items (`{ text, extra }`) and drops empty entries.
 * @param {Array<{text?:string, extra?:string}>} items
 * @param {ReturnType<typeof extractKnownIdentifiers>} knownIds
 * @param {Record<string, number>} counters
 */
function scrubTextItemList(items, knownIds, counters) {
  const out = [];
  const seen = new Set();
  for (const item of toArray(items)) {
    const text = scrubFreeTextPhi(item?.text || "", knownIds, counters);
    const extra = scrubFreeTextPhi(item?.extra || "", knownIds, counters);
    const combined = [text, extra].filter(Boolean).join(" — ");
    if (!combined) continue;
    const key = stripAccents(combined);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(combined);
  }
  return out;
}

/**
 * Extracts de-identified clinical roles/instruments from an encounter without clinician names.
 * @param {import("./types.js").Attention} att
 * @returns {string[]}
 */
function extractClinicalRoles(att) {
  const roles = [];
  const seen = new Set();
  for (const f of toArray(att?.funcionarios)) {
    const role = cleanText(f?.instrumento);
    if (!role) continue;
    const key = stripAccents(role);
    if (seen.has(key)) continue;
    seen.add(key);
    roles.push(role);
  }
  return roles;
}

/**
 * De-identifies a single normalized `Attention` record into a clean, identifier-free clinical object.
 *
 * @param {import("./types.js").Attention} att
 * @param {{
 *   encounterCode?: string,
 *   refTs?: number,
 *   knownIds?: ReturnType<typeof extractKnownIdentifiers>,
 *   counters?: Record<string, number>,
 *   session?: import("./types.js").SanitizedSession | null,
 * }} [options]
 */
export function deidentifyAttention(att, options = {}) {
  if (!att) return null;
  const counters = options.counters || {};
  const knownIds = options.knownIds || extractKnownIdentifiers([att], options.session || null);
  const refTs = options.refTs || att.fechaTs || Date.now();
  const encounterCode = options.encounterCode || "E1";

  // Count structural removals explicitly so the clinician sees full privacy transparency
  if (att.patientName) bumpCounter(counters, "structuralDirectId", 1);
  if (att.rutRaw || att.rutFormatted) bumpCounter(counters, "structuralDirectId", 1);
  if (att.birthDateRaw || att.birthDateDisplay) bumpCounter(counters, "structuralDirectId", 1);
  if (att.fechaDisplay || att.fechaRaw) bumpCounter(counters, "structuralDate", 1);
  if (toArray(att.funcionarios).some((f) => cleanText(f?.nombre))) {
    bumpCounter(counters, "structuralClinicianName", 1);
  }

  const scrub = (/** @type {any} */ s) => scrubFreeTextPhi(s, knownIds, counters);

  const diagnoses = toArray(att.diagnosticos)
    .map((d) => {
      const label = scrub(getPrimaryDiagnosisLabel(d));
      if (!label) return null;
      const tags = [];
      if (d.esAuge) tags.push("GES");
      if (d.esENO) tags.push("ENO");
      return tags.length ? `${label} [${tags.join(", ")}]` : label;
    })
    .filter(Boolean);

  const anamnesis = toArray(att.anamnesis)
    .map((a) => ({
      motivo: scrub(a.motivo),
      historia: scrub(a.historia),
      etapa: scrub(a.etapa),
    }))
    .filter((a) => a.motivo || a.historia || a.etapa);

  const activeMeds = [];
  const suspendedMeds = [];
  for (const p of toArray(att.prescripciones)) {
    const compact = scrub(formatCompactPrescription(p));
    if (!compact) continue;
    if (p.suspendido) suspendedMeds.push(compact);
    else activeMeds.push(compact);
  }

  const controlsAndIndications = getCleanIndicationsAndControls(att)
    .map((item) => {
      const main = scrub(item.main);
      const timing = item.cuantosDiasMas ? `Control en ${item.cuantosDiasMas} días` : "";
      const priority = item.prioridadAlta ? "[Prioridad alta]" : "";
      // Omit exact calendar `fechaSugerida`; keep relative interval (`cuantosDiasMas`) and scrubbed text
      const extra = item.kind === "control" ? timing : scrub(item.sub);
      return [priority, main, extra].filter(Boolean).join(" · ");
    })
    .filter(Boolean);

  const examsRequested = [
    ...scrubTextItemList(att.examenesSolicitados, knownIds, counters),
    ...toArray(att.ordenesLaboratorio)
      .map((o) => scrub(typeof o === "string" ? o : o?.descripcion || ""))
      .filter(Boolean),
    ...toArray(att.pruebasDiagnosticas)
      .map((p) => {
        const desc = scrub(p?.descripcion || "");
        const st = scrub(p?.estado || "");
        return [desc, st].filter(Boolean).join(" — ");
      })
      .filter(Boolean),
  ];

  const referrals = toArray(att.especialidadesDerivadas)
    .map((d) => {
      const label = scrub(d?.descripcion || "");
      if (!label) return "";
      return d.tieneContrarreferencias ? `${label} (con contrarreferencia)` : label;
    })
    .filter(Boolean);

  const physicalExam = scrubTextItemList(att.examenesFisicos, knownIds, counters);

  const forms = toArray(att.formulariosRealizados)
    .map((f) => {
      const name = scrub(f?.nombre || "");
      const sections = toArray(f?.secciones)
        .map((sec) => {
          const title = scrub(sec?.titulo || "");
          const items = toArray(sec?.items)
            .map((it) => {
              const label = scrub(it?.label || "");
              const value = scrub(it?.valor || "");
              return label && value ? `${label}: ${value}` : label || value;
            })
            .filter(Boolean);
          if (!title && !items.length) return "";
          return title ? `${title}: ${items.join("; ")}` : items.join("; ");
        })
        .filter(Boolean);
      if (!name && !sections.length) return "";
      return sections.length ? `${name} (${sections.join(" | ")})` : name;
    })
    .filter(Boolean);

  const flags = [];
  if (att.flags?.esUrgencia) flags.push("Urgencia");
  if (att.flags?.esAuge) flags.push("GES/AUGE");
  if (att.flags?.esENO) flags.push("ENO");
  if (att.flags?.enmendada) flags.push("Enmendada");
  if (att.flags?.abierta) flags.push("Atención abierta");

  return {
    encounterCode,
    relativeTime: formatRelativeClinicalOffset(att.fechaTs, refTs),
    tipoDeAtencion: scrub(att.tipoDeAtencion),
    roles: extractClinicalRoles(att),
    flags,
    diagnosticos: diagnoses,
    anamnesis,
    examenFisico: physicalExam,
    medicamentosActivos: activeMeds,
    medicamentosSuspendidos: suspendedMeds,
    tratamientoTexto: scrubTextItemList(att.tratamientoPaciente, knownIds, counters),
    indicacionesYControles: controlsAndIndications,
    examenesSolicitados: examsRequested,
    interconsultas: referrals,
    formularios: forms,
    observacionPostCierre: scrub(att.observacionPostCierre),
  };
}

/**
 * Consolidates de-identified patient antecedents across encounters without duplicates.
 * @param {import("./types.js").Attention[]} sortedAttentions
 * @param {ReturnType<typeof extractKnownIdentifiers>} knownIds
 * @param {Record<string, number>} counters
 */
function consolidateAntecedentes(sortedAttentions, knownIds, counters) {
  const keys = [
    "alergias",
    "medicos",
    "quirurgicos",
    "familiares",
    "habitos",
    "factoresRiesgo",
    "acuerdos",
  ];
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const key of keys) {
    const merged = [];
    const seen = new Set();
    for (const att of sortedAttentions) {
      const ant = /** @type {Record<string, any> | undefined} */ (att?.antecedentes);
      const list = toArray(ant?.[key]);
      for (const entry of scrubTextItemList(list, knownIds, counters)) {
        const norm = stripAccents(entry);
        if (seen.has(norm)) continue;
        seen.add(norm);
        merged.push(entry);
      }
    }
    if (merged.length) out[key] = merged;
  }
  return out;
}

/**
 * De-identifies a single encounter or longitudinal patient history (multiple encounters)
 * into a unified, zero-PHI clinical structure plus an audit report.
 *
 * @param {import("./types.js").Attention | import("./types.js").Attention[]} attentionsInput
 * @param {{
 *   session?: import("./types.js").SanitizedSession | null,
 *   refTs?: number,
 * }} [options]
 */
export function deidentifyPatientHistory(attentionsInput, options = {}) {
  const rawList = Array.isArray(attentionsInput)
    ? attentionsInput.filter(Boolean)
    : attentionsInput
      ? [attentionsInput]
      : [];

  // Sort most recent first so E1 is always the reference encounter (T-0d)
  const sorted = [...rawList].sort((a, b) => (b.fechaTs || 0) - (a.fechaTs || 0));
  const refTs = options.refTs || sorted[0]?.fechaTs || Date.now();
  const knownIds = extractKnownIdentifiers(sorted, options.session || null);
  /** @type {Record<string, number>} */
  const counters = {};

  const primary = sorted[0] || null;
  const ageRaw = primary?.ageText || sorted.find((a) => a.ageText)?.ageText || "";
  const sexRaw = primary?.sexLabel || sorted.find((a) => a.sexLabel)?.sexLabel || "";

  const patient = {
    edad: generalizeAge(ageRaw) || "No registrada",
    sexo: cleanText(sexRaw) || "No registrado",
  };

  const encounters = sorted.map((att, idx) =>
    deidentifyAttention(att, {
      encounterCode: `E${idx + 1}`,
      refTs,
      knownIds,
      counters,
    })
  );

  const antecedentes = consolidateAntecedentes(sorted, knownIds, counters);

  // Most recent active medication list (from latest encounter that lists prescriptions)
  const latestWithMeds = encounters.find((e) => e && e.medicamentosActivos.length > 0);
  const activeMedications = latestWithMeds ? [...latestWithMeds.medicamentosActivos] : [];

  const redactionsCount = Object.values(counters).reduce((sum, n) => sum + n, 0);

  /** @type {import("./types.js").DeidentificationAudit} */
  const audit = {
    safe: true,
    redactionsCount,
    byCategory: counters,
    warnings: [],
  };

  return {
    patient,
    antecedentes,
    activeMedications,
    encounters: encounters.filter(Boolean),
    knownIds,
    audit,
  };
}

/**
 * Independent fail-closed verifier that scans a final serialized text (Markdown or JSON)
 * for any residual RUT, email, known DOB, full patient name, or unambiguous patient name token.
 * NEVER echoes raw PHI in its violation descriptions.
 *
 * @param {string} serializedText
 * @param {ReturnType<typeof extractKnownIdentifiers> | null} [knownIds]
 * @returns {{ safe: boolean, violations: string[] }}
 */
export function verifyDeidentifiedText(serializedText, knownIds = null) {
  const text = String(serializedText || "");
  /** @type {string[]} */
  const violations = [];

  // 1. Residual Chilean RUT pattern (dotted or 7-8 digits with check digit)
  if (
    /(?<![0-9])\d{1,2}\.\d{3}\.\d{3}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/.test(text) ||
    /(?<![0-9])\d{7,8}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/.test(text)
  ) {
    violations.push("Se detectó un patrón compatible con RUT/RUN en el texto saliente.");
  }

  // 2. Residual email address
  if (/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(text)) {
    violations.push("Se detectó un correo electrónico residual en el texto saliente.");
  }

  if (knownIds) {
    const normText = stripAccents(text);

    // 3. Known patient RUT (formatted or raw normalized)
    for (const rutN of knownIds.rutNormalized || []) {
      const body = rutN.slice(0, -1);
      const dv = rutN.slice(-1);
      const re = new RegExp(`(?<![0-9])${escapeRegExp(body)}\\s*[-–]?\\s*${escapeRegExp(dv)}(?![0-9a-z])`, "i");
      if (re.test(text)) {
        violations.push("Se detectó el RUN/RUT del paciente en el texto saliente.");
        break;
      }
    }

    // 4. Known exact birth date
    for (const dob of knownIds.dobVariants || []) {
      if (text.includes(dob)) {
        violations.push("Se detectó la fecha de nacimiento exacta del paciente en el texto saliente.");
        break;
      }
    }

    // 5. Known full/multi-word patient name phrases
    for (const phrase of knownIds.patientPhrases || []) {
      const normPhrase = stripAccents(phrase);
      if (!normPhrase) continue;
      const re = new RegExp(`(?<![a-z])${escapeRegExp(normPhrase).replace(/\s+/g, "\\s+")}(?![a-z])`, "i");
      if (re.test(normText)) {
        violations.push("Se detectó el nombre del paciente en el texto saliente.");
        break;
      }
    }

    // 6. Known unambiguous single patient name tokens (>= 4 chars)
    if (!violations.some((v) => v.includes("nombre del paciente"))) {
      for (const tok of knownIds.patientStrictTokens || []) {
        const re = new RegExp(`(?<![a-z])${escapeRegExp(tok)}(?![a-z])`, "i");
        if (re.test(normText)) {
          violations.push("Se detectó un identificador nominal del paciente en el texto saliente.");
          break;
        }
      }
    }
  }

  return {
    safe: violations.length === 0,
    violations,
  };
}
