/**
 * Pure clinical domain helpers for Rayen Urgencias DAU (`urgencia.saludenred.cl`).
 * Zero DOM, zero network, zero PHI persistence.
 */
import { cleanText, sanitizeFilePart } from "./formatters.js";

/**
 * @typedef {{
 *   admissionId: string,
 *   attentionId: string,
 *   patientId: string,
 *   facilityId: string,
 *   admissionDate: string,
 *   dischargeDate: string,
 *   dateOnly: string,
 *   reason: string,
 *   esiLevel: number | null,
 *   active: boolean,
 *   sameFacility: boolean,
 *   patientName: string,
 * }} UrgenciaDauEpisode
 */

export const URGENCIA_HOME_URL = "https://urgencia.saludenred.cl/Authentication/#/authentication";
export const DEFAULT_URGENCIA_DOMAIN = "Hangaroa";

/** @param {unknown} raw @returns {string} */
export function normalizeUrgenciaRun(raw) {
  return String(raw == null ? "" : raw)
    .toUpperCase()
    .replace(/[.\s-]/g, "");
}

/** @param {string} raw @returns {string} */
export function formatDauDate(raw) {
  const iso = String(raw || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return iso ? `${iso[3]}-${iso[2]}-${iso[1]}` : String(raw || "").trim();
}

/** @param {string} raw @returns {string} */
export function formatDauDateTime(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}`;
  return formatDauDate(s);
}

/** @param {number | null | undefined} level */
export function formatDauEsiLabel(level) {
  const n = Number(level);
  if (!Number.isFinite(n) || n < 1 || n > 5) return "";
  return `ESI ${n}`;
}

/**
 * Compact display summary for one DAU episode.
 * @param {Pick<UrgenciaDauEpisode, "admissionDate" | "dateOnly" | "reason" | "esiLevel" | "active">} ep
 */
export function formatDauEpisodeSummary(ep) {
  const dt = formatDauDateTime(ep.admissionDate || ep.dateOnly);
  const esi = formatDauEsiLabel(ep.esiLevel);
  const reason = cleanText(ep.reason);
  return [dt, esi, reason].filter(Boolean).join(" · ") || "Atención de urgencia";
}

/**
 * Short title for PDF viewer, inline DAU chip, and Full-Record export index.
 * @param {Pick<UrgenciaDauEpisode, "attentionId" | "admissionDate" | "dateOnly" | "reason" | "esiLevel">} ep
 */
export function describeDauDocument(ep) {
  const dateRef = formatDauDate(ep.dateOnly || ep.admissionDate);
  const reason = cleanText(ep.reason);
  const shortReason = reason.length > 48 ? `${reason.slice(0, 47).trim()}…` : reason;
  const parts = ["DAU", dateRef ? `(${dateRef})` : `#${ep.attentionId}`];
  const base = parts.join(" ");
  return shortReason ? `${base} · ${shortReason}` : base;
}

/**
 * Safe download filename for an official DAU PDF.
 * @param {Pick<UrgenciaDauEpisode, "attentionId" | "dateOnly" | "admissionDate"> & { patientName?: string }} ep
 * @param {string} [patientName]
 */
export function buildDauFileName(ep, patientName = "") {
  const dateTag = (ep.dateOnly || String(ep.admissionDate || "").slice(0, 10) || ep.attentionId).replace(
    /[^0-9-]/g,
    ""
  );
  const namePart = sanitizeFilePart(patientName || ep.patientName || "");
  return ["DAU_Urgencia", namePart, dateTag].filter(Boolean).join("_").slice(0, 96) + ".pdf";
}

/**
 * Formats extracted text from an official DAU PDF into a concise clinical excerpt
 * suitable for clipboard copy or Anamnesis insertion.
 * @param {Pick<UrgenciaDauEpisode, "admissionDate" | "dateOnly" | "reason" | "esiLevel" | "active">} ep
 * @param {string} rawText
 */
export function buildDauClipboardText(ep, rawText) {
  const header = `DAU Urgencias (${formatDauEpisodeSummary(ep)}):`;
  const cleaned = cleanText(rawText)
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return header;
  return `${header}\n${cleaned.slice(0, 3500)}`;
}
