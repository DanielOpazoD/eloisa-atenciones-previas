/**
 * Pure clinical domain helpers for Rayen Ficha Médico hospitalization reports
 * (`fichamedico.rayensalud.cl`). Zero DOM, zero network, zero PHI persistence.
 */
import { cleanText, sanitizeFilePart } from "./formatters.js";

/**
 * @typedef {"epicrisis" | "nursing-epicrisis" | "history" | "pharmacological"} HospitalizationReportType
 * @typedef {{
 *   encId: string,
 *   startDate: string,
 *   endDate: string,
 *   startPeriod: string,
 *   endPeriod: string,
 *   active: boolean,
 *   facilityId: string,
 *   patientName: string,
 * }} HospitalizationEpisode
 */

export const FICHAMEDICO_HOME_URL = "https://fichamedico.rayensalud.cl/";

/** @type {ReadonlyArray<{ id: HospitalizationReportType, label: string, shortLabel: string, description: string, filePrefix: string }>} */
export const HOSPITALIZATION_REPORT_TYPES = Object.freeze([
  {
    id: "epicrisis",
    label: "Epicrisis médica",
    shortLabel: "Epicrisis",
    description: "Informe oficial de alta médica (PDF)",
    filePrefix: "Epicrisis_medica",
  },
  {
    id: "nursing-epicrisis",
    label: "Epicrisis enfermería",
    shortLabel: "Enfermería",
    description: "Informe de alta de enfermería (PDF)",
    filePrefix: "Epicrisis_enfermeria",
  },
  {
    id: "history",
    label: "Historial completo",
    shortLabel: "Historial",
    description: "Evoluciones y registros de la hospitalización (PDF)",
    filePrefix: "Historial_hosp",
  },
  {
    id: "pharmacological",
    label: "Cuidados farmacológicos",
    shortLabel: "Fármacos",
    description: "Reporte de cuidados farmacológicos y otros (PDF)",
    filePrefix: "Cuidados_farmacologicos",
  },
]);

/** @param {HospitalizationReportType | string} reportType */
export function getHospitalizationReportMeta(reportType) {
  return (
    HOSPITALIZATION_REPORT_TYPES.find((r) => r.id === reportType) ||
    HOSPITALIZATION_REPORT_TYPES[0]
  );
}

/** @param {unknown} raw @returns {string} */
export function normalizeHospitalizationRun(raw) {
  return String(raw == null ? "" : raw)
    .toUpperCase()
    .replace(/[.\s-]/g, "");
}

/** @param {string} isoDate @returns {string} */
export function formatHospitalizationDate(isoDate) {
  const m = String(isoDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(isoDate || "").trim();
}

/** @param {Pick<HospitalizationEpisode, "startDate" | "endDate" | "active"> | null | undefined} ep */
export function computeHospitalizationDays(ep) {
  if (!ep?.startDate) return null;
  const start = Date.parse(`${ep.startDate}T12:00:00Z`);
  if (!Number.isFinite(start)) return null;
  const endStr = ep.endDate || "";
  const end = endStr ? Date.parse(`${endStr}T12:00:00Z`) : Date.now();
  if (!Number.isFinite(end) || end < start) return null;
  return Math.max(1, Math.round((end - start) / 86_400_000));
}

/**
 * Human-readable hospitalization period without arrow glyphs.
 * Example: "14-08-2026 al 19-08-2026 (5 d)" or "Desde 02-12-2026 (en curso)".
 * @param {Pick<HospitalizationEpisode, "startDate" | "endDate" | "active"> | null | undefined} ep
 */
export function formatHospitalizationPeriod(ep) {
  if (!ep) return "Hospitalización";
  const start = formatHospitalizationDate(ep.startDate);
  const end = formatHospitalizationDate(ep.endDate);
  const days = computeHospitalizationDays(ep);
  const daysSuffix = days != null ? ` (${days} d)` : "";
  if (start && end) return `${start} al ${end}${daysSuffix}`;
  if (start && ep.active) return `Desde ${start} · En curso`;
  if (start) return `Ingreso ${start}`;
  if (end) return `Alta ${end}`;
  return ep.active ? "Hospitalización en curso" : "Hospitalización";
}

/**
 * Short title for PDF viewer, chip menus, and Unified Results.
 * @param {Pick<HospitalizationEpisode, "encId" | "startDate" | "endDate" | "active">} ep
 * @param {HospitalizationReportType} [reportType]
 */
export function describeHospitalizationDocument(ep, reportType = "epicrisis") {
  const meta = getHospitalizationReportMeta(reportType);
  const dateRef = formatHospitalizationDate(ep.endDate || ep.startDate);
  return dateRef ? `${meta.label} (${dateRef})` : `${meta.label} #${ep.encId}`;
}

/**
 * Builds a clean, safe download filename for an official hospitalization PDF.
 * @param {Pick<HospitalizationEpisode, "encId" | "startDate" | "endDate"> & { patientName?: string }} ep
 * @param {HospitalizationReportType} [reportType]
 * @param {string} [patientName]
 */
export function buildHospitalizationFileName(ep, reportType = "epicrisis", patientName = "") {
  const meta = getHospitalizationReportMeta(reportType);
  const dateTag = ep.endDate || ep.startDate || ep.encId;
  const namePart = sanitizeFilePart(patientName || ep.patientName || "");
  return [meta.filePrefix, namePart, dateTag].filter(Boolean).join("_").slice(0, 96) + ".pdf";
}

/**
 * Direct web URL to open the hospitalization history inside `fichamedico.rayensalud.cl`.
 * @param {Pick<HospitalizationEpisode, "encId" | "startPeriod" | "endPeriod">} ep
 * @param {Date} [now]
 */
export function buildHospitalizationHistoryWebUrl(ep, now = new Date()) {
  if (!ep?.encId || !/^\d+$/.test(ep.encId) || !ep.startPeriod) return FICHAMEDICO_HOME_URL;
  const params = JSON.stringify({
    enc_id: ep.encId,
    start_date: ep.startPeriod,
    end_date: ep.endPeriod || now.toISOString(),
  });
  const url = new URL("/dashboard/reports", FICHAMEDICO_HOME_URL);
  url.searchParams.set("isReportServer", "true");
  url.searchParams.set("report", "GetHospitalizedEncounterHistory");
  url.searchParams.set("params", params);
  return url.toString();
}

/**
 * Formats extracted text from an official hospitalization report PDF into a clean,
 * concise clinical excerpt suitable for clipboard or Anamnesis insertion.
 * @param {Pick<HospitalizationEpisode, "encId" | "startDate" | "endDate" | "active">} ep
 * @param {string} rawText
 * @param {HospitalizationReportType} [reportType]
 */
export function buildHospitalizationClipboardText(ep, rawText, reportType = "epicrisis") {
  const meta = getHospitalizationReportMeta(reportType);
  const header = `${meta.label} (${formatHospitalizationPeriod(ep)}):`;
  const cleaned = cleanText(rawText)
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return header;
  return `${header}\n${cleaned.slice(0, 3500)}`;
}
