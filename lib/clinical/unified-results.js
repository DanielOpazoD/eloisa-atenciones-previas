// @ts-check
/**
 * Pure chronological aggregator for Unified Patient Results
 * (SYSLAB + Exalab SSMO + MMRAD + Ficha Médico Hospitalizaciones).
 * Zero DOM, zero network, zero PHI persistence.
 */
import { stripAccentsUpper, orderKey, prepareOrderFindings } from "./syslab-clinical.js";
import { getMmradCtReportItems } from "./mmrad.js";
import {
  describeHospitalizationDocument,
  formatHospitalizationPeriod,
} from "./fichamedico.js";
import {
  describeDauDocument,
  formatDauEpisodeSummary,
} from "./urgencia.js";

/**
 * @typedef {"all" | "syslab" | "exalab" | "mmrad" | "fichamedico" | "urgencia"} UnifiedSourceTab
 * @typedef {"syslab" | "exalab" | "mmrad" | "fichamedico" | "urgencia"} UnifiedSourceKind
 * @typedef {{
 *   id: string,
 *   source: UnifiedSourceKind,
 *   sourceLabel: string,
 *   ts: number,
 *   dateDisplay: string,
 *   title: string,
 *   subtitle: string,
 *   modality?: string,
 *   abnormalFindings: string[],
 *   hasPdf: boolean,
 *   hasReportHtml: boolean,
 *   searchableText: string,
 *   raw: Record<string, unknown>,
 * }} UnifiedResultItem
 */

/** @param {unknown} raw */
export function parseUnifiedDateTs(raw) {
  const s = String(raw || "").trim();
  if (!s) return 0;
  const iso = s.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const dt = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])).getTime();
    return Number.isFinite(dt) ? dt : 0;
  }
  const dmy = s.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) {
    const dt = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])).getTime();
    return Number.isFinite(dt) ? dt : 0;
  }
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (compact) {
    const dt = new Date(Number(compact[1]), Number(compact[2]) - 1, Number(compact[3])).getTime();
    return Number.isFinite(dt) ? dt : 0;
  }
  return 0;
}

/** @param {unknown} raw @param {number} ts */
export function formatUnifiedDate(raw, ts) {
  if (ts > 0) {
    const d = new Date(ts);
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
  }
  return String(raw || "").trim() || "Sin fecha";
}

/** @param {unknown} detail */
function extractAbnormalStrings(detail) {
  const rec = /** @type {{ findings?: unknown[] } | null | undefined} */ (detail);
  if (!rec || !Array.isArray(rec.findings)) return [];
  return prepareOrderFindings(rec.findings)
    .filter((f) => !f.suppressed && (f.status === "high" || f.status === "low"))
    .map((f) => {
      const val = [String(f.result || "").trim(), f.cleanUnit].filter(Boolean).join(" ");
      return `${f.canonicalAnalysis} ${val} (${f.status === "high" ? "alto" : "bajo"})`;
    });
}

/**
 * Merges SYSLAB orders, Exalab folios, MMRAD imaging studies, and Ficha Médico hospitalizations
 * into one reverse-chronological list.
 * @param {{
 *   syslabOrders?: Array<Record<string, unknown>>,
 *   syslabDetailsByKey?: Map<string, Record<string, unknown>> | null,
 *   exalabFolios?: Array<Record<string, unknown>>,
 *   mmradExams?: Array<Record<string, unknown>>,
 *   hospitalizations?: Array<Record<string, unknown>>,
 *   urgencias?: Array<Record<string, unknown>>,
 * }} input
 * @returns {UnifiedResultItem[]}
 */
export function normalizeUnifiedResults({
  syslabOrders = [],
  syslabDetailsByKey = null,
  exalabFolios = [],
  mmradExams = [],
  hospitalizations = [],
  urgencias = [],
} = {}) {
  /** @type {UnifiedResultItem[]} */
  const items = [];

  for (let i = 0; i < syslabOrders.length; i += 1) {
    const order = syslabOrders[i];
    if (!order || typeof order !== "object") continue;
    const key = orderKey(order) || String(order.orderNumber || i);
    const ts = parseUnifiedDateTs(order.date);
    const dateDisplay = formatUnifiedDate(order.date, ts);
    const exams = Array.isArray(order.exams)
      ? order.exams.map((e) => String(e || "").trim()).filter(Boolean)
      : [];
    const title = exams.length
      ? exams.slice(0, 4).join(", ") + (exams.length > 4 ? ` (+${exams.length - 4})` : "")
      : `Orden SYSLAB ${String(order.orderNumber || "").trim() || `#${i + 1}`}`;
    const subtitle = [
      order.orderNumber ? `Orden ${String(order.orderNumber).trim()}` : "",
      String(order.origin || "").trim(),
    ]
      .filter(Boolean)
      .join(" · ");
    const detail = syslabDetailsByKey?.get(key) || null;
    const abnormalFindings = extractAbnormalStrings(detail);
    items.push({
      id: `syslab:${key}`,
      source: "syslab",
      sourceLabel: "Lab HHR",
      ts,
      dateDisplay,
      title,
      subtitle,
      abnormalFindings,
      hasPdf: Boolean(order.link),
      hasReportHtml: Boolean(order.link),
      searchableText: stripAccentsUpper(
        [title, subtitle, dateDisplay, "SYSLAB LAB HHR", ...exams, ...abnormalFindings].join(" ")
      ),
      raw: order,
    });
  }

  for (let i = 0; i < exalabFolios.length; i += 1) {
    const folio = exalabFolios[i];
    if (!folio || typeof folio !== "object") continue;
    const folioId = String(folio.id || i);
    const ts = parseUnifiedDateTs(folio.date);
    const dateDisplay = formatUnifiedDate(folio.date, ts);
    const examsText = String(folio.exams || "").trim();
    const title = examsText || `Folio Exalab ${folioId}`;
    const subtitle = [
      `Folio ${folioId}`,
      String(folio.time || "").trim(),
      String(folio.laboratory || "").trim(),
    ]
      .filter(Boolean)
      .join(" · ");
    items.push({
      id: `exalab:${folioId}:${String(folio.date || "")}`,
      source: "exalab",
      sourceLabel: "Exalab SSMO",
      ts,
      dateDisplay,
      title,
      subtitle,
      abnormalFindings: [],
      hasPdf: Boolean(folio.source),
      hasReportHtml: false,
      searchableText: stripAccentsUpper([title, subtitle, dateDisplay, "EXALAB SSMO"].join(" ")),
      raw: folio,
    });
  }

  for (let i = 0; i < mmradExams.length; i += 1) {
    const exam = mmradExams[i];
    if (!exam || typeof exam !== "object") continue;
    const ts = parseUnifiedDateTs(exam.fecha_examen);
    const dateDisplay = formatUnifiedDate(exam.fecha_examen, ts);
    const mod = String(exam.mod || "").trim().toUpperCase();
    const title = String(exam.nombre_examen || "Estudio radiológico").trim();
    const ctReports = getMmradCtReportItems(exam);
    const primaryReport = ctReports[0] || null;
    const subtitle = [
      mod || "IMG",
      String(exam.estado || "").trim(),
      ctReports.length > 1 ? `${ctReports.length} informes` : primaryReport ? "Con informe" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    items.push({
      id: `mmrad:${String(exam.id || exam.accession || i)}`,
      source: "mmrad",
      sourceLabel: "Imágenes",
      ts,
      dateDisplay,
      title,
      subtitle,
      modality: mod,
      abnormalFindings: [],
      hasPdf: Boolean(primaryReport?.pdf_url),
      hasReportHtml: Boolean(primaryReport?.informe_html_url || primaryReport?.preloadedReport),
      searchableText: stripAccentsUpper([title, subtitle, mod, dateDisplay, "MMRAD IMAGENES"].join(" ")),
      raw: { exam, primaryReport, ctReports },
    });
  }

  for (let i = 0; i < hospitalizations.length; i += 1) {
    const ep = hospitalizations[i];
    if (!ep || typeof ep !== "object") continue;
    const encId = String(ep.encId || i).trim();
    const rawDate = String(ep.endDate || ep.startDate || "").trim();
    const ts = parseUnifiedDateTs(rawDate);
    const dateDisplay = formatUnifiedDate(rawDate, ts);
    const epShape = {
      encId,
      startDate: String(ep.startDate || "").trim(),
      endDate: String(ep.endDate || "").trim(),
      active: Boolean(ep.active),
    };
    const title = describeHospitalizationDocument(epShape, "epicrisis");
    const periodText = formatHospitalizationPeriod(epShape);
    const subtitle = [periodText, epShape.active ? "En curso" : "Alta registrada"]
      .filter(Boolean)
      .join(" · ");
    items.push({
      id: `fichamedico:${encId}`,
      source: "fichamedico",
      sourceLabel: "Hospitalización",
      ts,
      dateDisplay,
      title,
      subtitle,
      abnormalFindings: [],
      hasPdf: true,
      hasReportHtml: false,
      searchableText: stripAccentsUpper(
        [title, subtitle, dateDisplay, "HOSPITALIZACION EPICRISIS ALTA FICHAMEDICO"].join(" ")
      ),
      raw: ep,
    });
  }

  for (let i = 0; i < urgencias.length; i += 1) {
    const ep = urgencias[i];
    if (!ep || typeof ep !== "object") continue;
    const attentionId = String(ep.attentionId || i).trim();
    const rawDate = String(ep.dateOnly || ep.admissionDate || "").trim();
    const ts = parseUnifiedDateTs(rawDate);
    const dateDisplay = formatUnifiedDate(rawDate, ts);
    const epShape = {
      attentionId,
      admissionDate: String(ep.admissionDate || "").trim(),
      dateOnly: String(ep.dateOnly || "").trim(),
      reason: String(ep.reason || "").trim(),
      esiLevel: ep.esiLevel != null ? Number(ep.esiLevel) : null,
      active: Boolean(ep.active),
    };
    const title = describeDauDocument(epShape);
    const subtitle = [
      formatDauEpisodeSummary(epShape),
      epShape.active ? "En atención" : "Alta urgencia",
    ]
      .filter(Boolean)
      .join(" · ");
    items.push({
      id: `urgencia:${attentionId}`,
      source: "urgencia",
      sourceLabel: "Urgencia DAU",
      ts,
      dateDisplay,
      title,
      subtitle,
      abnormalFindings: [],
      hasPdf: ep.sameFacility !== false,
      hasReportHtml: false,
      searchableText: stripAccentsUpper(
        [title, subtitle, dateDisplay, "URGENCIA DAU SALUDENRED EMERGENCIA"].join(" ")
      ),
      raw: ep,
    });
  }

  items.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    return a.id.localeCompare(b.id);
  });
  return items;
}

/**
 * Counts items per source tab.
 * @param {UnifiedResultItem[]} items
 */
export function countUnifiedBySource(items) {
  let syslab = 0;
  let exalab = 0;
  let mmrad = 0;
  let fichamedico = 0;
  let urgencia = 0;
  for (const item of items) {
    if (item.source === "syslab") syslab += 1;
    else if (item.source === "exalab") exalab += 1;
    else if (item.source === "mmrad") mmrad += 1;
    else if (item.source === "fichamedico") fichamedico += 1;
    else if (item.source === "urgencia") urgencia += 1;
  }
  return { all: items.length, syslab, exalab, mmrad, fichamedico, urgencia };
}

/**
 * Filters unified items by source tab and free-text query.
 * @param {UnifiedResultItem[]} items
 * @param {{ tab?: UnifiedSourceTab, query?: string }} [opts]
 */
export function filterUnifiedResults(items, { tab = "all", query = "" } = {}) {
  const qTokens = stripAccentsUpper(query)
    .split(/\s+/)
    .filter(Boolean);
  return items.filter((item) => {
    if (tab !== "all" && item.source !== tab) return false;
    if (!qTokens.length) return true;
    return qTokens.every((tok) => item.searchableText.includes(tok));
  });
}

/**
 * Combines selected/resolved result excerpts into one clean clinical summary block.
 * @param {UnifiedResultItem[]} items
 * @param {Map<string, string>} resolvedTexts
 * @returns {string}
 */
export function buildCombinedUnifiedText(items, resolvedTexts) {
  /** @type {string[]} */
  const blocks = [];
  for (const item of items) {
    const resolved = String(resolvedTexts.get(item.id) || "").trim();
    if (resolved) {
      blocks.push(resolved);
      continue;
    }
    const fallbackLines = [
      `${item.sourceLabel} (${item.dateDisplay}): ${item.title}`,
      item.abnormalFindings.length ? `Alterados: ${item.abnormalFindings.join("; ")}` : "",
    ].filter(Boolean);
    blocks.push(fallbackLines.join("\n"));
  }
  return blocks.join("\n\n").trim();
}
