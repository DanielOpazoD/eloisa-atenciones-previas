/**
 * Pure text, RUT, date, patient name, age, and diagnosis label formatters.
 */
import Contracts from "./contracts.js";

export const SURNAME_PARTICLES = new Set([
  "de",
  "del",
  "la",
  "las",
  "lo",
  "los",
  "da",
  "do",
  "dos",
  "das",
  "san",
  "santa",
  "santo",
  "mc",
  "mac",
  "van",
  "von",
  "y",
]);

/**
 * @template T
 * @param {T} val
 * @returns {NonNullable<T> extends readonly (infer U)[] ? U[] : unknown[]}
 */
export function toArray(val) {
  return /** @type {NonNullable<T> extends readonly (infer U)[] ? U[] : unknown[]} */ (
    Array.isArray(val) ? val : []
  );
}

/** @param {unknown} val @returns {string} */
export function cleanText(val) {
  if (val == null) return "";
  return String(val).trim();
}

/** @param {unknown} str @returns {string} */
export function stripAccents(str) {
  return cleanText(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** @param {unknown} str @returns {string} */
export function sanitizeFilePart(str) {
  return stripAccents(str)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

/** @param {unknown} raw @returns {string} */
export function normalizeRut(raw) {
  return cleanText(raw).replace(/[^0-9kK]/g, "").toUpperCase();
}

/**
 * The one rule for "is this record the patient open in Eloísa?": the RUN decides when both
 * sides carry one; otherwise the full name must match exactly (accents and case ignored).
 * @param {{ rutRaw?: string, rutFormatted?: string, patientName?: string } | null | undefined} record
 * @param {{ rutRaw?: string, name?: string } | null | undefined} activePatient
 */
export function isSamePatient(record, activePatient) {
  if (!record || !activePatient) return false;
  const targetRut = normalizeRut(activePatient.rutRaw);
  const recordRut = normalizeRut(record.rutRaw || record.rutFormatted);
  if (targetRut && recordRut) return targetRut === recordRut;
  const targetName = stripAccents(activePatient.name);
  return Boolean(targetName && targetName === stripAccents(record.patientName));
}

/** @param {unknown} raw @returns {string} */
export function formatRut(raw) {
  const clean = normalizeRut(raw);
  if (clean.length < 2) return cleanText(raw);
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  const formattedBody = body.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${formattedBody}-${dv}`;
}

/**
 * Computes the official Chilean RUN/RUT Modulo-11 check digit ("0".."9" or "K").
 * @param {unknown} bodyStr
 * @returns {string}
 */
export function computeChileanRutDv(bodyStr) {
  const digits = cleanText(bodyStr).replace(/\D/g, "");
  if (!digits) return "";
  let sum = 0;
  let factor = 2;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    sum += Number(digits[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const rem = 11 - (sum % 11);
  if (rem === 11) return "0";
  if (rem === 10) return "K";
  return String(rem);
}

/**
 * Returns true if the input looks like a Chilean RUN/RUT (7–9 chars, digits/dots/single-hyphen,
 * optional trailing K) and does NOT look like a date (DD-MM-YYYY / YYYY-MM-DD) or free text.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isLikelyRutQuery(raw) {
  const s = cleanText(raw);
  if (!s) return false;
  // Reject multi-hyphen inputs (dates like 04-12-2026 or phone ranges)
  if ((s.match(/-/g) || []).length > 1) return false;
  // Only allow digits, dots, spaces, one optional hyphen, and optional trailing K
  if (!/^[0-9.\s]+-?[0-9kK]$/.test(s)) return false;
  const clean = normalizeRut(s);
  return /^\d{6,8}[0-9K]$/.test(clean);
}

/**
 * Validates both syntax and official Chilean Modulo-11 check digit.
 * @param {unknown} raw
 * @returns {boolean}
 */
export function isValidChileanRut(raw) {
  if (!isLikelyRutQuery(raw)) return false;
  const clean = normalizeRut(raw);
  return computeChileanRutDv(clean.slice(0, -1)) === clean.slice(-1);
}

/** @param {unknown} str @returns {boolean} */
export function isEmptyRayenDate(str) {
  const s = cleanText(str);
  return !s || s.startsWith("00010101") || s.startsWith("0001-01-01");
}

/** @param {unknown} str @returns {Date | null} */
export function parseRayenDate(str) {
  if (isEmptyRayenDate(str)) return null;
  const s = cleanText(str);

  const compact = s.match(/^(\d{4})(\d{2})(\d{2})(?:\s+(\d{2})(\d{2})(\d{2}))?$/);
  if (compact) {
    const d = new Date(
      Number(compact[1]),
      Number(compact[2]) - 1,
      Number(compact[3]),
      Number(compact[4] || 0),
      Number(compact[5] || 0),
      Number(compact[6] || 0)
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const iso = new Date(s);
  return Number.isNaN(iso.getTime()) ? null : iso;
}

/** @param {number} n */
function pad2(n) {
  return String(n).padStart(2, "0");
}

/** @param {Date | string | number} date */
export function formatInputDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** @param {unknown} yyyyMmDd @returns {Date | null} */
export function parseInputDate(yyyyMmDd) {
  const m = cleanText(yyyyMmDd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** @param {unknown} str @returns {string} */
export function formatDisplayDate(str) {
  const d = str instanceof Date ? str : parseRayenDate(str);
  if (!d) return "";
  return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
}

/** @param {unknown} str @returns {string} */
export function formatDisplayTime(str) {
  const d = str instanceof Date ? str : parseRayenDate(str);
  if (!d) return "";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** @param {unknown} str @returns {string} */
export function formatDisplayDateTime(str) {
  const d = str instanceof Date ? str : parseRayenDate(str);
  if (!d) return "";
  return `${formatDisplayDate(d)} ${formatDisplayTime(d)}`;
}

/** @param {unknown} str @param {Date} [now] @returns {string} */
export function formatCompactDateTime(str, now = new Date()) {
  const d = str instanceof Date ? str : parseRayenDate(str);
  if (!d) return "";
  const startOf = (/** @type {Date} */ x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  const hm = formatDisplayTime(d);
  if (diffDays === 0) return `Hoy ${hm}`;
  if (diffDays === 1) return `Ayer ${hm}`;
  const dm = `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}`;
  if (d.getFullYear() === now.getFullYear()) return `${dm} ${hm}`;
  return `${dm}-${String(d.getFullYear()).slice(-2)} ${hm}`;
}

/** Multi-word registry placeholders entered in Eloísa when a surname/name is absent. */
const NAME_PLACEHOLDER_PAIRS = new Set([
  "no refiere",
  "no registra",
  "no informado",
  "no informada",
  "no informa",
  "no aplica",
  "no tiene",
  "sin apellido",
  "sin datos",
  "sin dato",
  "sin informacion",
  "sin registro",
]);

/** Single-token trailing placeholders (only stripped at the end when real name tokens remain). */
const TRAILING_NAME_PLACEHOLDERS = new Set(["s/a", "s/i", "n/a", "n/r", "nn", "-", "."]);

/**
 * Removes Chilean/Rayen empty-field placeholders (e.g. "No Refiere", "Sin Apellido", "S/A")
 * from tokenized patient names and reports whether a trailing maternal surname placeholder
 * was stripped (so callers know only one trailing surname remains).
 * @param {string[]} rawParts
 * @returns {{ parts: string[], strippedTrailing: boolean }}
 */
export function stripPatientNamePlaceholders(rawParts) {
  let parts = rawParts.slice();
  let strippedTrailing = false;

  let changed = true;
  while (changed && parts.length >= 3) {
    changed = false;
    const pair = `${stripAccents(parts[parts.length - 2])} ${stripAccents(parts[parts.length - 1])}`;
    if (NAME_PLACEHOLDER_PAIRS.has(pair)) {
      parts = parts.slice(0, -2);
      strippedTrailing = true;
      changed = true;
      continue;
    }
    const last = stripAccents(parts[parts.length - 1]);
    if (TRAILING_NAME_PLACEHOLDERS.has(last)) {
      parts = parts.slice(0, -1);
      strippedTrailing = true;
      changed = true;
    }
  }

  if (parts.length >= 4) {
    /** @type {string[]} */
    const cleaned = [];
    for (let i = 0; i < parts.length; i += 1) {
      if (i + 1 < parts.length) {
        const pair = `${stripAccents(parts[i])} ${stripAccents(parts[i + 1])}`;
        if (NAME_PLACEHOLDER_PAIRS.has(pair)) {
          i += 1;
          continue;
        }
      }
      cleaned.push(parts[i]);
    }
    if (cleaned.length >= 2) parts = cleaned;
  }

  return { parts, strippedTrailing };
}

/**
 * Shortens Chilean legal full names for compact list rows by dropping the
 * 2nd (maternal) surname while keeping compound particles intact.
 * @param {unknown} fullName
 * @returns {string}
 */
export function formatShortPatientName(fullName) {
  const rawParts = cleanText(fullName).split(/\s+/).filter(Boolean);
  if (rawParts.length <= 2) return rawParts.join(" ");

  const { parts, strippedTrailing } = stripPatientNamePlaceholders(rawParts);
  if (parts.length <= 2 || strippedTrailing) return parts.join(" ");

  let cutIdx = parts.length - 1;
  while (cutIdx > 1 && SURNAME_PARTICLES.has(stripAccents(parts[cutIdx - 1]))) {
    cutIdx -= 1;
  }

  if (cutIdx < 2) return parts.join(" ");
  return parts.slice(0, cutIdx).join(" ");
}

/** @param {unknown} ageText @returns {string} */
export function formatCompactAge(ageText) {
  const s = cleanText(ageText);
  if (!s) return "";
  return s
    .replace(/\s+años?\b/gi, "a")
    .replace(/\s+meses?\b/gi, "m")
    .replace(/\s+m\b/gi, "m")
    .replace(/\s+d[ií]as?\b/gi, "d");
}

/** @param {unknown} fechaNacimientoStr @param {unknown} refDateStr @param {unknown} [edadExacta] @returns {string} */
export function calculateAgeText(fechaNacimientoStr, refDateStr, edadExacta) {
  const birth = parseRayenDate(fechaNacimientoStr);
  const ref = parseRayenDate(refDateStr) || new Date();
  if (birth && ref >= birth) {
    let years = ref.getFullYear() - birth.getFullYear();
    let months = ref.getMonth() - birth.getMonth();
    let days = ref.getDate() - birth.getDate();
    if (days < 0) {
      months -= 1;
      const prevMonthDays = new Date(ref.getFullYear(), ref.getMonth(), 0).getDate();
      days += prevMonthDays;
    }
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    if (years >= 2) return `${years} años`;
    if (years === 1) return months > 0 ? `1 año ${months} m` : "1 año";
    if (months >= 1) return `${months} meses`;
    return `${Math.max(0, days)} días`;
  }

  if (typeof edadExacta === "number" && edadExacta > 0) {
    const years = Math.floor(edadExacta / 1000000);
    if (years > 0) return `${years} años`;
  }
  return "";
}

/** @param {unknown} text @returns {string} */
export function stripDiagnosisStatus(text) {
  const s = cleanText(text);
  if (!s) return "";
  return Contracts.stripDxStatusTags(s);
}

/** @param {{ descripcion?: unknown, clasificacion?: unknown } | null | undefined} d @returns {string} */
export function getPrimaryDiagnosisLabel(d) {
  if (!d) return "";
  const desc = stripDiagnosisStatus(d.descripcion);
  const clasif = stripDiagnosisStatus(d.clasificacion);
  return desc || clasif || "";
}
