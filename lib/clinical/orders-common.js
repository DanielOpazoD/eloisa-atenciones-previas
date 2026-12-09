/**
 * Shared patient-order helpers for all Hospital Hanga Roa clinical orders
 * (Laboratory, Imaging, Contrast Survey, Informed Consent, and future orders):
 * - Canonical order patient naming (First Name + Paternal + Maternal, strictly no middle name)
 * - Chilean date/age formatting
 * - Pre-populated editable order drafts
 * - PDF WinAnsi sanitization and standard Named Print OpenAction injection
 */
import {
  cleanText,
  stripAccents,
  formatRut,
  parseRayenDate,
  formatInputDate,
  getPrimaryDiagnosisLabel,
  toArray,
  SURNAME_PARTICLES,
  stripPatientNamePlaceholders,
} from "./formatters.js";

/** @param {string[]} parts @param {number} endIdx @param {number} minRemainingTokens */
function takeTrailingSurname(parts, endIdx, minRemainingTokens) {
  let startIdx = endIdx;
  while (
    startIdx > minRemainingTokens &&
    SURNAME_PARTICLES.has(stripAccents(parts[startIdx - 1]))
  ) {
    startIdx -= 1;
  }
  return {
    text: parts.slice(startIdx, endIdx + 1).join(" "),
    nextEnd: startIdx - 1,
  };
}

/**
 * Splits a Chilean legal name into `[primerNombre, primerApellido, segundoApellido]`,
 * strictly omitting any middle/second given names while preserving compound surname
 * particles ("De La", "Del", "San", "Van", etc.).
 * @param {unknown} fullName
 * @returns {[string, string, string]}
 */
export function splitPatientName(fullName) {
  if (!fullName) return ["", "", ""];
  const rawParts = cleanText(fullName).split(/\s+/).filter(Boolean);
  if (rawParts.length === 0) return ["", "", ""];
  if (rawParts.length === 1) return [rawParts[0], "", ""];
  if (rawParts.length === 2) return [rawParts[0], rawParts[1], ""];

  const { parts, strippedTrailing } = stripPatientNamePlaceholders(rawParts);
  if (parts.length === 0) return ["", "", ""];
  if (parts.length === 1) return [parts[0], "", ""];
  if (parts.length === 2) return [parts[0], parts[1], ""];

  const trailing = takeTrailingSurname(parts, parts.length - 1, 1);
  if (strippedTrailing || trailing.nextEnd < 1) {
    return [parts[0], trailing.text, ""];
  }

  const paternal = takeTrailingSurname(parts, trailing.nextEnd, 1);
  return [parts[0], paternal.text, trailing.text];
}

/**
 * Canonical patient name format for ALL clinical orders (Laboratory, Imaging,
 * Contrast Survey, Informed Consent, and future orders): First Name + Paternal + Maternal,
 * strictly without middle/second given names.
 * @param {unknown} fullName
 * @returns {string}
 */
export function formatOrderPatientName(fullName) {
  return splitPatientName(fullName).filter(Boolean).join(" ");
}

/** @param {unknown} dateStr @returns {string} */
export function formatDateCL(dateStr) {
  if (!dateStr) return "";
  const value = String(dateStr).trim();
  if (/^\d{2}-\d{2}-\d{4}$/.test(value)) return value;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split("-");
    return `${d}-${m}-${y}`;
  }
  const parsed = parseRayenDate(value);
  if (parsed) {
    return `${String(parsed.getDate()).padStart(2, "0")}-${String(
      parsed.getMonth() + 1
    ).padStart(2, "0")}-${parsed.getFullYear()}`;
  }
  return value;
}

/** @param {unknown} dateStr @returns {string} */
export function toIsoBirthDate(dateStr) {
  if (!dateStr) return "";
  const value = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const cl = value.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (cl) return `${cl[3]}-${cl[2]}-${cl[1]}`;
  const parsed = parseRayenDate(value);
  return parsed ? formatInputDate(parsed) : "";
}

export function todayCL(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  return `${String(date.getDate()).padStart(2, "0")}-${String(
    date.getMonth() + 1
  ).padStart(2, "0")}-${date.getFullYear()}`;
}

/**
 * @param {unknown} birthDate
 * @param {string} [fallbackAge]
 * @param {Date | string | number} [now]
 * @returns {string}
 */
export function calculateCurrentAge(birthDate, fallbackAge = "", now = new Date()) {
  const iso = toIsoBirthDate(birthDate);
  if (iso) {
    const [year, month, day] = iso.split("-").map(Number);
    const birth = new Date(year, month - 1, day);
    if (
      birth.getFullYear() === year &&
      birth.getMonth() === month - 1 &&
      birth.getDate() === day
    ) {
      const today = now instanceof Date ? now : new Date(now);
      let years = today.getFullYear() - birth.getFullYear();
      const m = today.getMonth() - birth.getMonth();
      if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) years -= 1;
      if (years >= 1) return `${years} años`;
      if (years === 0) {
        let months = (today.getFullYear() - birth.getFullYear()) * 12 + m;
        if (today.getDate() < birth.getDate()) months -= 1;
        if (months >= 1) return `${months} meses`;
        const days = Math.max(0, Math.floor((today.getTime() - birth.getTime()) / 86400000));
        return `${days} días`;
      }
    }
  }
  return cleanText(fallbackAge);
}

/** @import { Attention, SanitizedSession, OrderPatientDraft } from "./types.js" */

/**
 * Extracts a clean, editable prefill snapshot from the selected Eloísa attention and active session.
 * Never mutates the underlying historical encounter.
 *
 * @param {Attention | null | undefined} att
 * @param {SanitizedSession | null} [session]
 * @returns {OrderPatientDraft}
 */
export function buildOrderPatientDraft(att, session = null) {
  const diagLabels = [];
  const seenDiag = new Set();
  for (const d of toArray(att?.diagnosticos)) {
    const label = getPrimaryDiagnosisLabel(d);
    if (!label) continue;
    const key = stripAccents(label);
    if (seenDiag.has(key)) continue;
    seenDiag.add(key);
    diagLabels.push(label);
  }

  const run =
    cleanText(att?.rutFormatted) ||
    (att?.rutRaw ? formatRut(att.rutRaw) : "");
  const birthDate = toIsoBirthDate(att?.birthDateRaw || att?.birthDateDisplay || "");
  const physician =
    cleanText(session?.doctorName) ||
    cleanText(att?.funcionarios?.[0]?.nombre) ||
    "";

  return {
    attentionId: Number(att?.id || 0),
    name: formatOrderPatientName(att?.patientName),
    run,
    birthDate,
    fallbackAge: cleanText(att?.ageText),
    sexLabel: cleanText(att?.sexLabel),
    ficha: "",
    diagnosis: diagLabels.join(", ").slice(0, 180),
    physician: physician.slice(0, 120),
    procedencia: att?.flags?.esUrgencia ? "Urgencia" : "Policlínico",
  };
}

/**
 * Normalizes strings for PDF StandardFonts.Helvetica (WinAnsi encoding) so
 * unusual punctuation or invisible characters in clinical prose never cause pdf-lib to throw.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizePdfText(value) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\u00A0/g, " ")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2026]/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @typedef {{
 *   context: {
 *     obj: (dict: Record<string, unknown>) => unknown,
 *     register: (obj: unknown) => unknown,
 *   },
 *   catalog: {
 *     set: (key: unknown, value: unknown) => void,
 *   },
 *   save: () => Promise<Uint8Array>,
 * }} AutoPrintPdfDocLike
 * @typedef {{
 *   PDFDocument: {
 *     load: (bytes: ArrayBuffer | Uint8Array, opts?: { ignoreEncryption?: boolean }) => Promise<AutoPrintPdfDocLike>,
 *   },
 *   PDFName: {
 *     of: (name: string) => unknown,
 *   },
 * }} AutoPrintPdfLibLike
 */

/** @param {unknown} value @returns {value is AutoPrintPdfLibLike} */
function isAutoPrintPdfLib(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    "PDFDocument" in value &&
    Boolean(/** @type {{ PDFDocument?: unknown }} */ (value).PDFDocument)
  );
}

/**
 * Adds a standard PDF Named Print OpenAction (`<< /Type /Action /S /Named /N /Print >>`)
 * to an ephemeral print copy so Chromium/Opera full-tab PDF viewers can trigger the
 * print dialog automatically without modifying the original downloadable PDF.
 *
 * @param {{ pdfLib: unknown, pdfBytes: ArrayBuffer | Uint8Array }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function addAutoPrintActionToPdf({ pdfLib, pdfBytes }) {
  if (!isAutoPrintPdfLib(pdfLib) || !pdfBytes) {
    if (pdfBytes instanceof Uint8Array) return pdfBytes;
    return pdfBytes ? new Uint8Array(pdfBytes) : new Uint8Array(0);
  }
  const pdfDoc = await pdfLib.PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const printAction = pdfDoc.context.obj({
    Type: pdfLib.PDFName.of("Action"),
    S: pdfLib.PDFName.of("Named"),
    N: pdfLib.PDFName.of("Print"),
  });
  const printActionRef = pdfDoc.context.register(printAction);
  pdfDoc.catalog.set(pdfLib.PDFName.of("OpenAction"), printActionRef);
  return pdfDoc.save();
}
