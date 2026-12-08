/**
 * SYSLAB clinical formatting, ultra-compact HHR narrative synthesis,
 * validation signature parsing, exam chips, clipboard, and longitudinal
 * multi-order comparison (pure ESM domain module).
 */
import {
  stripAccentsUpper,
  orderKey,
  normalizeSyslabUnit,
  parseSyslabMeasurement,
  evaluateFindingRange,
  fixSyslabEncodingGlitches,
  normalizeSyslabAnalysisName,
  specimenDedupeBucket,
  prepareOrderFindings,
} from "./syslab-clinical.js";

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

/** @param {unknown} val @returns {SyslabOrderLike | null} */
function asSyslabOrder(val) {
  return val && typeof val === "object" ? /** @type {SyslabOrderLike} */ (val) : null;
}

/** @param {unknown} val @returns {SyslabDetailLike | null} */
function asSyslabDetail(val) {
  return val && typeof val === "object" ? /** @type {SyslabDetailLike} */ (val) : null;
}

/** @param {SyslabDetailsLookup} detailsByLink @param {string} key @returns {SyslabDetailLike | null} */
function lookupSyslabDetail(detailsByLink, key) {
  if (!detailsByLink || !key) return null;
  const raw =
    "get" in detailsByLink && typeof detailsByLink.get === "function"
      ? detailsByLink.get(key)
      : /** @type {Record<string, unknown>} */ (detailsByLink)[key];
  return asSyslabDetail(raw);
}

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

/** @param {unknown} rawResult */
function formatCompactNumberString(rawResult, { multiplyThousand = false, useThousandsDot = false, unit = "", refValue = "" } = {}) {
  const parsed = parseSyslabMeasurement(rawResult, { unit, refValue });
  if (!parsed) return String(rawResult || "").trim();
  const prefix = parsed.comparator === "=" ? "" : parsed.comparator;

  if (multiplyThousand && /(?:x|×)?1[0oO]\s*\^?\s*3/i.test(String(unit || ""))) {
    const scaled = Math.round(parsed.value * 1000);
    if (useThousandsDot && Math.abs(scaled) >= 10000) {
      return `${prefix}${String(scaled).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
    }
    return `${prefix}${scaled}`;
  }

  // Strip cosmetic trailing zeros (e.g. "36,0" -> "36", "6,00" -> "6", "0,77" -> "0.77")
  const str = String(parsed.value);
  return `${prefix}${str}`;
}

/**
 * Canonical ultra-compact clinical abbreviation specs matching Chilean HHR clinical evolution notes.
 * Order here defines exact paragraph output sequence:
 * `Lab HHR (DD-MM-YYYY): HTO 40% Hb 13 VCM 70 RGB 7800 PMN 70% Linf 1400 Plaquetas 300.000 ...`
 * @type {Array<{
 *   match: RegExp,
 *   abbr: string,
 *   suffix?: string,
 *   multiplyThousand?: boolean,
 *   useThousandsDot?: boolean,
 *   onlyIfPositive?: boolean,
 *   onlyIfAbnormal?: boolean,
 *   onlyIfBelow?: number,
 *   computeAbsoluteFromRgb?: boolean,
 *   showUnit?: boolean,
 *   showUnitIfPresent?: boolean,
 *   allowRatioSpecimen?: boolean,
 *   skipIfAbbrPresent?: string,
 * }>}
 */
const ULTRA_COMPACT_SPECS = [
  // Hemograma
  { match: /^Hematocrito$/i, abbr: "HTO", suffix: "%" },
  { match: /^Hemoglobina$/i, abbr: "Hb" },
  { match: /^VCM$/i, abbr: "VCM" },
  { match: /^Recuento Leucocitos$/i, abbr: "RGB", multiplyThousand: true },
  { match: /^Segmentados$/i, abbr: "PMN", suffix: "%" },
  { match: /^Baciliformes$/i, abbr: "Bacilif", suffix: "%", onlyIfPositive: true },
  { match: /^Linfocitos(?:\s+Absolutos)?$/i, abbr: "Linf", computeAbsoluteFromRgb: true },
  { match: /^Recuento de Plaquetas$/i, abbr: "Plaquetas", multiplyThousand: true, useThousandsDot: true },
  { match: /^VHS$/i, abbr: "VHS" },
  // Función renal & ELP (solo BUN, sin Uremia)
  { match: /^BUN$/i, abbr: "BUN" },
  { match: /^Creatinina$/i, abbr: "Creat" },
  { match: /^VFG$/i, abbr: "VFG", onlyIfBelow: 60 },
  { match: /^Potasio$/i, abbr: "K" },
  { match: /^Sodio$/i, abbr: "Na" },
  { match: /^Cloro$/i, abbr: "Cl" },
  { match: /^Calcio(?:\s+Total)?$/i, abbr: "Ca" },
  { match: /^Calcio\s+I[oó]nico$/i, abbr: "Ca ión" },
  { match: /^F[oó]sforo$/i, abbr: "P" },
  { match: /^Magnesio$/i, abbr: "Mg" },
  { match: /^[ÁA]cido\s+[ÚU]rico$/i, abbr: "Ac. úrico" },
  // Metabólico & Lípidos
  { match: /^Glicemia$/i, abbr: "Glic" },
  { match: /^Colesterol\s+Total$/i, abbr: "Col total" },
  { match: /^LDL$/i, abbr: "LDL" },
  { match: /^HDL$/i, abbr: "HDL" },
  { match: /^Triglic[eé]ridos$/i, abbr: "TG" },
  { match: /^Hb\s+glicosilada$/i, abbr: "Hb glic", suffix: "%" },
  // Nefro / Orina ratios clave
  { match: /^RAC$/i, abbr: "RAC", showUnitIfPresent: true, allowRatioSpecimen: true },
  { match: /^RPC$/i, abbr: "RPC", showUnitIfPresent: true, allowRatioSpecimen: true },
  // Tiroides / Endocrino / Fierro / Vitaminas
  { match: /^TSH$/i, abbr: "TSH" },
  { match: /^T4\s+Libre$|^T4L$/i, abbr: "T4L" },
  { match: /^T3(?:\s+Libre)?$/i, abbr: "T3" },
  { match: /^PTH$/i, abbr: "PTH", showUnit: true },
  { match: /^Ferritina$/i, abbr: "Ferritina", showUnit: true },
  { match: /^Vitamina\s+B12$/i, abbr: "Vit B12", showUnit: true },
  { match: /^Vitamina\s+D/i, abbr: "Vit D", showUnit: true },
  { match: /^PSA/i, abbr: "PSA", showUnit: true },
  // Hepático & Proteínas
  { match: /^Bilirrubina\s+Total$/i, abbr: "BT" },
  { match: /^Bilirrubina\s+Directa$/i, abbr: "BD" },
  { match: /^GOT$/i, abbr: "GOT" },
  { match: /^GPT$/i, abbr: "GPT" },
  { match: /^GGT$/i, abbr: "GGT" },
  { match: /^Fosfatasa\s+Alcalina$/i, abbr: "FA" },
  { match: /^Alb[úu]mina$/i, abbr: "Alb" },
  { match: /^Prote[ií]nas\s+Totales$/i, abbr: "Prot tot" },
  { match: /^LDH$/i, abbr: "LDH" },
  { match: /^Lipasa$/i, abbr: "Lipasa" },
  // Coagulación
  { match: /^Protrombina$/i, abbr: "TP", suffix: "%" },
  { match: /^INR$/i, abbr: "INR" },
  { match: /^TTPK$|^TTPA$/i, abbr: "TTPK" },
  { match: /^D[ií]mero\s+D$/i, abbr: "Dímero D", showUnit: true },
  // Inflamatorio & Cardíaco (siempre con unidad!)
  { match: /^Prote[ií]na\s+C\s+Reactiva$/i, abbr: "PCR", showUnit: true },
  { match: /^Procalcitonina$/i, abbr: "PCT", showUnit: true },
  { match: /^Troponina/i, abbr: "Troponina US", showUnit: true },
  { match: /^(?:NT-?pro)?BNP$/i, abbr: "NT-proBNP", showUnit: true },
  { match: /^CK\s+Total$/i, abbr: "CK", showUnit: true },
  { match: /^CK-?MB$/i, abbr: "CK-MB", showUnit: true },
  // Gases & Lactato
  { match: /^pH$/i, abbr: "pH" },
  { match: /^pCO2$/i, abbr: "pCO2" },
  { match: /^pO2$/i, abbr: "pO2" },
  { match: /^HCO3$/i, abbr: "HCO3" },
  { match: /^Lactato$/i, abbr: "Lactato", showUnit: true },
];

/** @param {SyslabOrderLike | null | undefined} order */
function formatHhrFullDate(order) {
  const d = String(order?.date || "").trim();
  const m = d.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) {
    return `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}-${m[3]}`;
  }
  const iso = d.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (iso) {
    return `${iso[3].padStart(2, "0")}-${iso[2].padStart(2, "0")}-${iso[1]}`;
  }
  return d;
}

/** @param {SyslabOrderLike | null | undefined} order @param {Date} [now] */
function formatCompactOrderDate(order, now = new Date()) {
  const d = String(order?.date || "").trim();
  const m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  if (m) {
    const yr = Number(m[3]);
    if (yr === now.getFullYear()) return `${m[1]}/${m[2]}`;
    return `${m[1]}/${m[2]}/${m[3].slice(-2)}`;
  }
  return d;
}

/**
 * Builds a crisp 1-paragraph ultra-compact clinical lab summary in exact HHR format:
 * `Lab HHR (27-09-2026): HTO 40% Hb 13 VCM 70 RGB 7800 PMN 70% Linf 1400 Plaquetas 300.000 ...`
 * Preserves units strictly on unit-sensitive markers (`PCR`, `Troponina US`, `Dímero D`, `RAC/RPC`).
 * @param {SyslabOrderLike | null | undefined} order
 * @param {unknown} detail
 */
function buildSyslabUltraCompactText(order, detail) {
  const detailRec = asSyslabDetail(detail);
  const prepared = prepareOrderFindings(detailRec?.findings || []);
  if (!prepared.length) return null;

  // Resolve blood RGB absolute count once so % Lymphocytes can render as absolute count (e.g. Linf 1400)
  const rgbFinding = prepared.find(
    (f) =>
      !f.qualitative &&
      f.specimen !== "urine" &&
      f.specimen !== "other-fluid" &&
      /^Recuento Leucocitos$/i.test(f.canonicalAnalysis)
  );
  /** @type {number | null} */
  let rgbAbsolute = null;
  if (rgbFinding) {
    const mRgb = parseSyslabMeasurement(rgbFinding.result, {
      unit: rgbFinding.cleanUnit,
      refValue: rgbFinding.refValue,
    });
    if (mRgb && mRgb.value > 0) {
      rgbAbsolute = /(?:x|×)?1[0oO]\s*\^?\s*3/i.test(String(rgbFinding.cleanUnit || ""))
        ? Math.round(mRgb.value * 1000)
        : Math.round(mRgb.value);
    }
  }

  const parts = [];
  const emittedAbbrs = new Set();
  const usedKeys = new Set();

  for (const spec of ULTRA_COMPACT_SPECS) {
    if (spec.skipIfAbbrPresent && emittedAbbrs.has(spec.skipIfAbbrPresent)) continue;

    const found = prepared.find((f) => {
      if (f.suppressed) return false;
      if (usedKeys.has(`${f.specimen}||${f.canonicalAnalysis}`)) return false;
      if (f.qualitative) return false;
      if (!spec.allowRatioSpecimen && (f.specimen === "urine" || f.specimen === "other-fluid")) {
        return false;
      }
      return spec.match.test(f.canonicalAnalysis);
    });
    if (!found) continue;

    if (spec.onlyIfAbnormal && found.status !== "high" && found.status !== "low") continue;
    if (spec.onlyIfPositive) {
      const num = parseSyslabMeasurement(found.result, {
        unit: found.cleanUnit,
        refValue: found.refValue,
      })?.value;
      if (num == null || !(num > 0)) continue;
    }
    if (typeof spec.onlyIfBelow === "number") {
      const num = parseSyslabMeasurement(found.result, {
        unit: found.cleanUnit,
        refValue: found.refValue,
      })?.value;
      if (num == null || num >= spec.onlyIfBelow) continue;
    }

    usedKeys.add(`${found.specimen}||${found.canonicalAnalysis}`);
    emittedAbbrs.add(spec.abbr);

    if (spec.computeAbsoluteFromRgb && found.cleanUnit === "%") {
      const pct = parseSyslabMeasurement(found.result, {
        unit: found.cleanUnit,
        refValue: found.refValue,
      })?.value;
      if (pct != null && rgbAbsolute != null && rgbAbsolute > 0) {
        const absLinf = Math.round((rgbAbsolute * pct) / 100);
        parts.push(`${spec.abbr} ${absLinf}`);
        continue;
      }
      const pctClean = formatCompactNumberString(found.result, {
        unit: found.cleanUnit,
        refValue: found.refValue,
      });
      parts.push(`${spec.abbr} ${pctClean}%`);
      continue;
    }

    const val = formatCompactNumberString(found.result, {
      multiplyThousand: Boolean(spec.multiplyThousand),
      useThousandsDot: Boolean(spec.useThousandsDot),
      unit: found.cleanUnit,
      refValue: found.refValue,
    });
    const suffix = spec.suffix && !val.endsWith(spec.suffix) ? spec.suffix : "";
    const unitOut =
      (spec.showUnit || spec.showUnitIfPresent) && found.cleanUnit
        ? ` ${found.cleanUnit}`
        : "";
    parts.push(`${spec.abbr} ${val}${suffix}${unitOut}`);
  }

  // Fallback for purely microbiological / serology / urinalysis orders
  if (!parts.length) {
    const fallbackItems = prepared.filter((f) => f.essential && !f.suppressed).slice(0, 10);
    for (const f of fallbackItems) {
      const val = f.qualitative
        ? f.result
        : formatCompactNumberString(f.result, { unit: f.cleanUnit, refValue: f.refValue });
      const unitOut =
        f.cleanUnit && f.cleanUnit !== "%" ? ` ${f.cleanUnit}` : f.cleanUnit === "%" ? "%" : "";
      parts.push(`${f.canonicalAnalysis} ${val}${unitOut}`);
    }
  }

  if (!parts.length) return null;
  const dateTag = formatHhrFullDate(order);
  const prefix = dateTag ? `Lab HHR (${dateTag}): ` : "Lab HHR: ";
  return `${prefix}${parts.join(" ")}`;
}

/**
 * Formats multiple selected SYSLAB orders as consecutive ultra-compact paragraphs
 * separated by a blank line (newest first, matching HHR clinical evolution convention):
 *
 * `Lab HHR (27-09-2026): HTO 40% Hb 13 ...`
 *
 * `Lab HHR (01-05-2026): HTO 39% ...`
 * @param {readonly unknown[] | null | undefined} orders
 * @param {SyslabDetailsLookup} detailsByLink
 */
function buildSyslabMultiOrderUltraCompactText(orders, detailsByLink) {
  /** @type {Array<{ order: SyslabOrderLike, detail: SyslabDetailLike }>} */
  const valid = [];
  for (const rawOrder of Array.isArray(orders) ? orders : []) {
    const order = asSyslabOrder(rawOrder);
    if (!order) continue;
    const detail = lookupSyslabDetail(detailsByLink, orderKey(order));
    if (detail && Array.isArray(detail.findings) && detail.findings.length > 0) {
      valid.push({ order, detail });
    }
  }
  valid.sort((a, b) => parseSyslabOrderTimestamp(b.order) - parseSyslabOrderTimestamp(a.order));

  const paragraphs = valid
    .map(({ order, detail }) => buildSyslabUltraCompactText(order, detail))
    .filter(Boolean);

  return paragraphs.length ? paragraphs.join("\n\n") : null;
}

/** @param {SyslabOrderLike | null | undefined} order */
function parseSyslabOrderTimestamp(order) {
  const d = String(order?.date || "").trim();
  const t = String(order?.time || "").trim();
  let year = 0;
  let month = 0;
  let day = 0;
  let m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  if (m) {
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
  } else {
    m = d.match(/^(\d{4})[/.-](\d{2})[/.-](\d{2})$/);
    if (m) {
      year = Number(m[1]);
      month = Number(m[2]);
      day = Number(m[3]);
    }
  }
  if (!year) return 0;
  const tm = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const hh = tm ? Number(tm[1]) : 0;
  const mm = tm ? Number(tm[2]) : 0;
  const ss = tm && tm[3] ? Number(tm[3]) : 0;
  const dt = new Date(year, month - 1, day, hh, mm, ss);
  return Number.isNaN(dt.getTime()) ? 0 : dt.getTime();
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
