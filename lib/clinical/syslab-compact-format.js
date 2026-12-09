/**
 * SYSLAB ultra-compact HHR narrative synthesis, multi-order formatting,
 * and shared order/detail timestamp coercion helpers (pure ESM domain module).
 */
import {
  orderKey,
  parseSyslabMeasurement,
  prepareOrderFindings,
} from "./syslab-clinical.js";

/**
 * @import {
 *   SyslabOrderLike,
 *   SyslabDetailLike,
 * } from "./syslab-clinical.js"
 */

/**
 * @typedef {Map<string, unknown> | { get: (key: string) => unknown } | Record<string, unknown> | null | undefined} SyslabDetailsLookup
 */

/** @param {unknown} val @returns {SyslabOrderLike | null} */
export function asSyslabOrder(val) {
  return val && typeof val === "object" ? /** @type {SyslabOrderLike} */ (val) : null;
}

/** @param {unknown} val @returns {SyslabDetailLike | null} */
export function asSyslabDetail(val) {
  return val && typeof val === "object" ? /** @type {SyslabDetailLike} */ (val) : null;
}

/** @param {SyslabDetailsLookup} detailsByLink @param {string} key @returns {SyslabDetailLike | null} */
export function lookupSyslabDetail(detailsByLink, key) {
  if (!detailsByLink || !key) return null;
  const raw =
    "get" in detailsByLink && typeof detailsByLink.get === "function"
      ? detailsByLink.get(key)
      : /** @type {Record<string, unknown>} */ (detailsByLink)[key];
  return asSyslabDetail(raw);
}

/** @param {SyslabOrderLike | null | undefined} order */
export function parseSyslabOrderTimestamp(order) {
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

/** @param {SyslabOrderLike | null | undefined} order */
export function formatHhrFullDate(order) {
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
export function formatCompactOrderDate(order, now = new Date()) {
  const d = String(order?.date || "").trim();
  const m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  if (m) {
    const yr = Number(m[3]);
    if (yr === now.getFullYear()) return `${m[1]}/${m[2]}`;
    return `${m[1]}/${m[2]}/${m[3].slice(-2)}`;
  }
  return d;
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

/**
 * Builds a crisp 1-paragraph ultra-compact clinical lab summary in exact HHR format:
 * `Lab HHR (27-09-2026): HTO 40% Hb 13 VCM 70 RGB 7800 PMN 70% Linf 1400 Plaquetas 300.000 ...`
 * Preserves units strictly on unit-sensitive markers (`PCR`, `Troponina US`, `Dímero D`, `RAC/RPC`).
 * @param {SyslabOrderLike | null | undefined} order
 * @param {unknown} detail
 */
export function buildSyslabUltraCompactText(order, detail) {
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
export function buildSyslabMultiOrderUltraCompactText(orders, detailsByLink) {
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
