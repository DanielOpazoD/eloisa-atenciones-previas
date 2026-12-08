/**
 * Pure ESM facade for the Exalab Mac Mini bridge transport helpers (`lib/exalab-bridge.js`).
 * - In Chrome Side Panel, `lib/exalab-bridge.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */

/** @type {EloisaExalabBridgeApi} */
let transport = globalThis.EloisaExalabBridge;

if (!transport && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  transport = createRequire(import.meta.url)("../exalab-bridge.js");
}

export const DEFAULT_EXALAB_BRIDGE_BASE_URL = transport.DEFAULT_EXALAB_BRIDGE_BASE_URL;
export const DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN = transport.DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN;
export const EXALAB_BRIDGE_MIN_TOKEN_LENGTH = transport.EXALAB_BRIDGE_MIN_TOKEN_LENGTH;
export const EXALAB_BRIDGE_MAX_PDF_BYTES = transport.EXALAB_BRIDGE_MAX_PDF_BYTES;
export const normalizeExalabBridgeBaseUrl = transport.normalizeExalabBridgeBaseUrl;
export const getExalabBridgeOriginPattern = transport.getExalabBridgeOriginPattern;
export const validateExalabBridgeToken = transport.validateExalabBridgeToken;
export const sanitizeExalabBridgeError = transport.sanitizeExalabBridgeError;
export const normalizeExalabRutParam = transport.normalizeExalabRutParam;

const EXALAB_BOILERPLATE_LINE_RE =
  /^(?:p[aá]gina\s+\d+(?:\s*(?:de|\/)\s*\d+)?|https?:\/\/\S+|impreso\s+el\b|fecha\s+impresi[oó]n\b|servicio\s+de\s+salud\s+metropolitano\s+oriente\b|hospital\s+del\s+salvador\b|exalab\b|r\.?u\.?t\.?\s*[:#]|run\s*[:#]|paciente\s*[:#]|nombre\s*[:#]|edad\s*[:#]|sexo\s*[:#]|previsi[oó]n\s*[:#]|procedencia\s*[:#]|m[eé]dico\s+solicitante\s*[:#]|fecha\s+(?:toma|ingreso|emisi[oó]n|validaci[oó]n)\s*[:#])/i;

/**
 * Formats RUT-verified Exalab PDF text into a clean, compact clinical excerpt
 * ready to copy or stage into the open Anamnesis editor.
 * @param {{ id?: string, date?: string, time?: string, laboratory?: string, exams?: string } | null | undefined} exam
 * @param {string | null | undefined} pdfText
 * @param {{ maxChars?: number }} [opts]
 * @returns {string}
 */
export function buildExalabAnamnesisExcerpt(exam, pdfText, { maxChars = 1600 } = {}) {
  const rawDate = String(exam?.date || "").trim();
  const dateDisplay = /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
    ? rawDate.split("-").reverse().join("-")
    : rawDate;
  const lab = String(exam?.laboratory || "").trim();
  const id = String(exam?.id || "").trim();
  const meta = [dateDisplay, lab].filter(Boolean).join(" · ");
  const heading = `Exalab SSMO${meta ? ` (${meta})` : ""}${id ? ` · Folio ${id}` : ""}:`;

  const rawLines = String(pdfText || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => {
      if (!line || line.length <= 1) return false;
      if (/^[-_=·•*]{3,}$/.test(line)) return false;
      if (EXALAB_BOILERPLATE_LINE_RE.test(line)) return false;
      return true;
    });

  /** @type {string[]} */
  const deduped = [];
  for (const line of rawLines) {
    if (deduped[deduped.length - 1] !== line) deduped.push(line);
  }

  let body = deduped.join("\n").trim();
  if (!body) {
    body = String(exam?.exams || "").replace(/\s+/g, " ").trim();
  }
  const budget = Math.max(120, Number(maxChars) || 1600);
  if (body.length > budget) {
    body = `${body.slice(0, budget - 1).trimEnd()}…`;
  }
  return body ? `${heading}\n${body}` : heading;
}

export default transport;
