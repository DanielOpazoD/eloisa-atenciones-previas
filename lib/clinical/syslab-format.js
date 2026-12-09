/**
 * SYSLAB clinical formatting, ultra-compact HHR narrative synthesis,
 * validation signature parsing, exam chips, clipboard, and longitudinal
 * multi-order comparison (pure ESM domain module).
 */
import {
  stripAccentsUpper,
  orderKey,
  normalizeSyslabUnit,
  evaluateFindingRange,
  fixSyslabEncodingGlitches,
  normalizeSyslabAnalysisName,
  specimenDedupeBucket,
  prepareOrderFindings,
} from "./syslab-clinical.js";
import {
  asSyslabOrder,
  asSyslabDetail,
  lookupSyslabDetail,
  formatCompactOrderDate,
  parseSyslabOrderTimestamp,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
} from "./syslab-compact-format.js";

/**
 * @import {
 *   SyslabOrderLike,
 *   SyslabFindingLike,
 *   SyslabDetailLike,
 *   SyslabSpecimen,
 *   SyslabRangeStatus,
 *   PreparedSyslabFinding,
 * } from "./syslab-clinical.js"
 */

/**
 * @typedef {Map<string, unknown> | { get: (key: string) => unknown } | Record<string, unknown> | null | undefined} SyslabDetailsLookup
 * @typedef {{
 *   key: string,
 *   date: string,
 *   time: string,
 *   origin: string,
 *   label: string,
 * }} SyslabComparisonColumn
 * @typedef {{
 *   result: string,
 *   unit: string,
 *   refValue: string,
 *   qualitative: boolean,
 *   status: SyslabRangeStatus,
 * }} SyslabComparisonCell
 * @typedef {{
 *   key: string,
 *   section: string,
 *   analysis: string,
 *   unit: string,
 *   refValue: string,
 *   specimen: SyslabSpecimen,
 *   rank: number,
 *   essential: boolean,
 *   hasAbnormal: boolean,
 *   cells: Record<string, SyslabComparisonCell>,
 * }} SyslabComparisonRow
 * @typedef {{
 *   columns: SyslabComparisonColumn[],
 *   rows: SyslabComparisonRow[],
 * }} SyslabComparisonModel
 */

/**
 * Parses SYSLAB's `validationSignature` pipe string (`EXAM.(V)|OTHER.(P)`) into clean counts.
 * @param {unknown} signature
 */
function parseValidationSignature(signature) {
  const raw = String(signature || "").trim();
  if (!raw) {
    return { validatedCount: 0, pendingCount: 0, pendingExams: [], validatedExams: [] };
  }
  const parts = raw
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const pendingExams = [];
  const validatedExams = [];
  for (const part of parts) {
    const m = part.match(/^(.+?)\s*\(([VP])\)\s*(.*)$/i);
    if (m) {
      const label = formatSyslabExamChip(m[1]);
      if (m[2].toUpperCase() === "P") pendingExams.push(label);
      else validatedExams.push(label);
    }
  }
  return {
    validatedCount: validatedExams.length,
    pendingCount: pendingExams.length,
    pendingExams,
    validatedExams,
  };
}

/** @type {Array<[RegExp, string]>} */
const EXAM_CHIP_RULES = [
  [/^PROTEINA\s+C\s+REACTIVA/i, "PCR"],
  [/^HEMOGRAMA/i, "Hemograma"],
  [/^ELECTROLITOS\s+PLASMATICOS/i, "ELP"],
  [/^UREMIA\s*-?\s*BUN|^NITROGENO\s+UREICO/i, "BUN"],
  [/^CREA\s*\+\s*VFG/i, "Creat + VFG"],
  [/^CREATININA\b/i, "Creatinina"],
  [/^PERFIL\s+HEPATICO/i, "Perfil Hepático"],
  [/^PERFIL\s+LIPIDICO/i, "Perfil Lipídico"],
  [/^PERFIL\s+BIOQUIMICO/i, "Perfil Bioquímico"],
  [/^HEMOGLOBINA\s+GLICOSILADA/i, "HbA1c"],
  [/^PROTR?OMBINA\s*-?\s*INR/i, "TP / INR"],
  [/^TTPK|^TTPA/i, "TTPK"],
  [/^GASES\s+ARTERIALES/i, "Gases Art."],
  [/^GASES\s+VENOSOS/i, "Gases Ven."],
  [/^ORINA\s+FISICO/i, "Orina F-Q"],
  [/^SEDIMENTO\s+URINARIO/i, "Sed. Urinario"],
  [/^UROCULTIVO/i, "Urocultivo"],
  [/^TROPONINA\s*I\b/i, "Troponina I"],
  [/^TROPONINA\s*T\b/i, "Troponina T"],
  [/^TROPONINA/i, "Troponina"],
  [/^DIMERO\s*D/i, "Dímero D"],
  [/^T4\s+LIBRE/i, "T4L"],
  [/^TSH\b/i, "TSH"],
  [/^V\.?\s*H\.?\s*S\b/i, "VHS"],
  [/^CK[\s-]+TOTAL/i, "CK Total"],
  [/^(?:(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE)\s+)?(?:MICRO)?ALBUMIN(?:A|URIA)\s*\/\s*CREAT/i, "RAC"],
  [/^(?:(?:REL(?:AC(?:ION)?)?\.?|RAZON|INDICE|COCIENTE)\s+)?PROTEIN(?:A|URIA)S?\s*\/\s*CREAT/i, "RPC"],
  [/^RAZON\s+ALBUMINA\s*\/\s*GLOB/i, "Razón A/G"],
  [/^IGA\s+TOTAL/i, "IgA Total"],
  [/^IGG\s+TOTAL/i, "IgG Total"],
  [/^IGM\s+TOTAL/i, "IgM Total"],
  [/^GLICEMIA/i, "Glicemia"],
  [/^ALBUMINA\b/i, "Albúmina"],
  [/^URICEMIA|^ACIDO\s+URICO/i, "Ác. Úrico"],
  [/^CALCIO\s+IONICO/i, "Ca Iónico"],
  [/^CALCIO\b/i, "Calcio"],
  [/^FOSFORO\b/i, "Fósforo"],
  [/^PROTEINAS\s+TOTALES/i, "Prot. Totales"],
  [/^LACTATO\b/i, "Lactato"],
  [/^VIH\b/i, "VIH"],
  [/^VIRUS\s+HEPATITIS\s+B/i, "VHB"],
  [/^VIRUS\s+HEPATITIS\s+C/i, "VHC"],
  [/^RPR\b/i, "RPR"],
  [/^VDRL\b/i, "VDRL"],
];

const PRESERVE_ACRONYMS = new Set([
  "PCR",
  "ELP",
  "BUN",
  "VFG",
  "TP",
  "INR",
  "TTPK",
  "TTPA",
  "TSH",
  "T4L",
  "T3",
  "RAC",
  "RPC",
  "VIH",
  "VHB",
  "VHC",
  "RPR",
  "VDRL",
  "CK",
  "GOT",
  "GPT",
  "FA",
  "LDH",
  "GGT",
  "VHS",
  "PTH",
  "PSA",
  "LDL",
  "HDL",
  "TG",
  "ATB",
  "SARS",
  "ANA",
  "ENA",
  "ANCA",
  "DNA",
  "RF",
]);

/** @param {unknown} rawExamName */
function formatSyslabExamChip(rawExamName) {
  let s = fixSyslabEncodingGlitches(rawExamName)
    .replace(/\s+SOLO\s+DISPONIBLE\s+PARA\s+USUARIOS\s+HABILITADOS.*$/i, "")
    .replace(/\s*#\s*(?:NUEVO|N|\d+)\b/gi, "")
    .replace(/\.+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";

  const norm = stripAccentsUpper(s);
  for (const [pat, label] of EXAM_CHIP_RULES) {
    if (pat.test(norm)) return label;
  }

  return s
    .split(" ")
    .map((w) => {
      const up = w.toUpperCase();
      if (PRESERVE_ACRONYMS.has(up)) return up;
      const low = w.toLocaleLowerCase("es-CL");
      return low.charAt(0).toLocaleUpperCase("es-CL") + low.slice(1);
    })
    .join(" ");
}

/** @param {unknown} rawOrigin */
function formatSyslabOrigin(rawOrigin) {
  const up = stripAccentsUpper(rawOrigin);
  if (!up) return "";
  if (up.includes("HOSP")) return "Hosp";
  if (up.includes("URG")) return "Urg";
  if (up.includes("POLI") || up.includes("CONSULT") || up.includes("AMBUL")) return "Poli";
  if (up.includes("PABELL")) return "Pabellón";
  const low = String(rawOrigin).trim().toLocaleLowerCase("es-CL");
  return low.charAt(0).toLocaleUpperCase("es-CL") + low.slice(1);
}

/** @param {SyslabFindingLike} finding */
function formatFindingLine(finding) {
  const cleanUnit = normalizeSyslabUnit(finding.unit);
  const status = evaluateFindingRange(finding.result, finding.refValue, finding.qualitative, cleanUnit);
  const flag = status === "high" ? " [↑]" : status === "low" ? " [↓]" : "";
  const valWithUnit = [finding.result, cleanUnit].filter(Boolean).join(" ").trim();
  const refPart = finding.refValue ? ` (Ref: ${finding.refValue})` : "";
  const label = normalizeSyslabAnalysisName(finding.analysis, finding.section) || finding.analysis;
  return `- ${label}: ${valWithUnit}${flag}${refPart}`;
}

/**
 * Formats a single SYSLAB order's validated findings as a detailed bullet list with reference ranges.
 * @param {SyslabOrderLike | null | undefined} order
 * @param {unknown} detail
 */
function buildSyslabOrderClipboardText(order, detail) {
  const detailRec = asSyslabDetail(detail);
  const prepared = prepareOrderFindings(detailRec?.findings || []).filter((f) => !f.suppressed);
  if (!prepared.length) return null;

  const headerParts = [order?.date, order?.time].filter(Boolean).join(" ");
  const originPart = order?.origin ? ` · ${order.origin}` : "";
  const heading = `Laboratorio SYSLAB${headerParts ? ` (${headerParts}${originPart})` : ""}:`;

  /** @type {Map<string, PreparedSyslabFinding[]>} */
  const grouped = new Map();
  for (const f of prepared) {
    const sec = f.section ? formatSyslabExamChip(f.section) : "Resultados";
    let list = grouped.get(sec);
    if (!list) {
      list = [];
      grouped.set(sec, list);
    }
    list.push(f);
  }

  const lines = [heading];
  const showSections = grouped.size > 1;
  for (const [sec, items] of grouped.entries()) {
    if (showSections) lines.push(`[${sec}]`);
    for (const f of items) {
      lines.push(formatFindingLine(f));
    }
  }
  return lines.join("\n");
}

/**
 * Builds a deduplicated, clinically sorted multi-date longitudinal lab comparison table
 * (oldest -> newest) across 2–3 orders.
 * @param {readonly unknown[] | null | undefined} orders
 * @param {SyslabDetailsLookup} detailsByLink
 * @returns {SyslabComparisonModel}
 */
function buildSyslabComparisonModel(orders, detailsByLink) {
  /** @type {Array<{ order: SyslabOrderLike, detail: SyslabDetailLike }>} */
  const validEntries = [];
  for (const rawOrder of Array.isArray(orders) ? orders : []) {
    const order = asSyslabOrder(rawOrder);
    if (!order) continue;
    const detail = lookupSyslabDetail(detailsByLink, orderKey(order));
    if (detail && Array.isArray(detail.findings) && detail.findings.length > 0) {
      validEntries.push({ order, detail });
    }
  }
  validEntries.sort((a, b) => parseSyslabOrderTimestamp(a.order) - parseSyslabOrderTimestamp(b.order));

  const columns = validEntries.map(({ order: o }) => ({
    key: orderKey(o),
    date: String(o.date || o.id || ""),
    time: o.time || "",
    origin: formatSyslabOrigin(o.origin),
    label: [formatCompactOrderDate(o), o.time ? o.time.slice(0, 5) : ""].filter(Boolean).join(" "),
  }));

  /** @type {Map<string, SyslabComparisonRow>} */
  const rowMap = new Map();
  for (const { order: o, detail } of validEntries) {
    const colKey = orderKey(o);
    const prepared = prepareOrderFindings(detail.findings).filter((f) => !f.suppressed);
    for (const f of prepared) {
      const rk = `${specimenDedupeBucket(f.specimen, f.canonicalAnalysis)}||${stripAccentsUpper(f.canonicalAnalysis)}`;
      let row = rowMap.get(rk);
      if (!row) {
        row = {
          key: rk,
          section: f.section || "Resultados",
          analysis: f.canonicalAnalysis,
          unit: f.cleanUnit || "",
          refValue: f.refValue || "",
          specimen: f.specimen,
          rank: f.rank,
          essential: f.essential,
          hasAbnormal: f.status === "high" || f.status === "low",
          cells: {},
        };
        rowMap.set(rk, row);
      }
      if (!row.unit && f.cleanUnit) row.unit = f.cleanUnit;
      if (!row.refValue && f.refValue) row.refValue = f.refValue;
      if (f.essential) row.essential = true;
      if (f.status === "high" || f.status === "low") {
        row.hasAbnormal = true;
        row.essential = true;
      }
      row.cells[colKey] = {
        result: f.result,
        unit: f.cleanUnit,
        refValue: f.refValue || "",
        qualitative: Boolean(f.qualitative),
        status: f.status,
      };
    }
  }

  const rows = [...rowMap.values()].sort((a, b) => a.rank - b.rank);
  return { columns, rows };
}

/**
 * Formats a compact longitudinal trend string (oldest -> newest) for pasting into Eloísa.
 * @param {SyslabComparisonModel | null | undefined} model
 * @param {{ onlyEssential?: boolean }} [opts]
 */
function buildSyslabComparisonClipboardText(model, { onlyEssential = true } = {}) {
  if (
    !model ||
    !Array.isArray(model.columns) ||
    !model.columns.length ||
    !Array.isArray(model.rows) ||
    !model.rows.length
  ) {
    return null;
  }
  const filteredRows = onlyEssential
    ? model.rows.filter((r) => r.essential !== false)
    : model.rows;
  const rowsToEmit = filteredRows.length ? filteredRows : model.rows;

  const datesHeader = model.columns.map((c) => c.label || c.date).join(" -> ");
  const lines = [`Evolución Lab (${datesHeader}):`];
  for (const row of rowsToEmit) {
    const vals = model.columns.map((col) => {
      const cell = row.cells[col.key];
      if (!cell || !cell.result) return "—";
      const flag = cell.status === "high" ? "↑" : cell.status === "low" ? "↓" : "";
      return `${cell.result}${flag}`;
    });
    const unitPart = row.unit ? ` ${row.unit}` : "";
    lines.push(`- ${row.analysis}: ${vals.join(" -> ")}${unitPart}`);
  }
  return lines.join("\n");
}

export {
  parseValidationSignature,
  formatSyslabExamChip,
  formatSyslabOrigin,
  buildSyslabUltraCompactText,
  buildSyslabMultiOrderUltraCompactText,
  buildSyslabOrderClipboardText,
  buildSyslabComparisonModel,
  buildSyslabComparisonClipboardText,
};
