// @ts-check
/**
 * Hospital Drug Arsenal ("Arsenal Farmacológico") normalizer, clinical name simplifier,
 * and zero-dependency real Excel (`.xlsx` OOXML) generator.
 *
 * Strictly pure, zero DOM, zero network, zero PHI.
 */
import { cleanText } from "./formatters.js";
import { lookupHhrShortDrugName } from "./drug-arsenal-hhr.js";

/**
 * @typedef {{
 *   id: number,
 *   idGenerico: number,
 *   codigoAtc: string,
 *   codigoInterno: string,
 *   nombreEloisa: string,
 *   shortName: string,
 *   patientName: string,
 *   stockActual: number,
 *   stockMinimo: number,
 *   esGes: boolean,
 *   controlado: boolean,
 *   psicotropico: boolean,
 *   aplicaUrgencia: boolean,
 * }} ArsenalDrugItem
 */

const SALT_WORDS_RE =
  /(?<=\p{L}\s+)(?:(?:di)?clorhidrato|s[oó]dic[oa]|pot[aá]sic[oa]|c[aá]lcic[oa]|magn[eé]sic[oa]|maleato|tartrato|mesilato|fumarato|besilato|succinato|hemihidrato|monohidrato|dihidrato|trihidrato|pentahidrato|anhidro|anhidra|lisinato|bromhidrato|valerato|propionato|dipropionato|furoato|dis[oó]dic[oa]|trometamol|pivoxilo|cilexetilo|medoxomilo|axetilo|etexilato|micronizad[oa]|enantato|decanoato|metilsulfato)\b/giu;

const ORAL_TABLET_BOILERPLATE_RE =
  /\b(?:comprimidos?\s+(?:recubiertos?|masticables?|dispersables?|efervescentes?|ranurados?|sublinguales?|de\s+liberaci[oó]n\s+(?:prolongada|modificada|retardada)|gastrorresistentes?)|comprimidos?|c[aá]psulas?\s+(?:duras?|blandas?|gastrorresistentes?|con\s+microgr[aá]nulos|con\s+gr[aá]nulos(?:\s+con\s+recubrimiento\s+ent[eé]rico)?|de\s+liberaci[oó]n\s+prolongada)|c[aá]psulas?|grageas?)\b/gi;

const KEEP_FORM_HINTS = [
  { re: /\bung[uü]ento\s+oft[aá]lm/i, tag: "ungüento oft" },
  { re: /\bsoluci[oó]n\s+oft[aá]lm|\bgotas?\s+oft[aá]lm|\bcolirio\b/i, tag: "colirio" },
  { re: /\bsoluci[oó]n\s+[oó]tica|\bgotas?\s+[oó]tic/i, tag: "gotas óticas" },
  { re: /\bspray\s+nasal|nebulizaci[oó]n\s+nasal/i, tag: "spray nasal" },
  { re: /\bnebulizad|para\s+nebulizaci[oó]n/i, tag: "NBZ" },
  { re: /\binhalador|\baerosol\b|\bpuff\b|polvo\s+para\s+inhal|l[ií]quido\s+para\s+inhal/i, tag: "inh" },
  { re: /\bgotas?\s+(?:orales?|pedi[aá]tr)|para\s+gotas\b|\bgotas?\b/i, tag: "gotas" },
  { re: /\bjarabe\b/i, tag: "jarabe" },
  { re: /\bsuspensi[oó]n\s+oral\b/i, tag: "susp" },
  { re: /\bsoluci[oó]n\s+oral\b/i, tag: "sol oral" },
  { re: /\bsoluci[oó]n\s+para\s+(?:perfusi[oó]n|infusi[oó]n)|polvo\s+liofilizado\s+para\s+soluci[oó]n\s+inyectable|polvo\s+para\s+soluci[oó]n\s+inyectable|\bmatraz\b/i, tag: "EV" },
  { re: /\bampolla|jeringa\s+prellenada|soluci[oó]n\s+inyectable|suspensi[oó]n\s+inyectable|emulsi[oó]n\s+inyectable|polvo\s+liofilizado\b/i, tag: "iny" },
  { re: /\bsupositorios?\b/i, tag: "sup" },
  { re: /\b[oó]vulos?\b/i, tag: "óvulo" },
  { re: /\bcrema\b/i, tag: "crema" },
  { re: /\bung[uü]ento|\bpomada\b/i, tag: "ungüento" },
  { re: /\bgel\b/i, tag: "gel" },
  { re: /\bparche\b/i, tag: "parche" },
  { re: /\bsobre\b|granulado/i, tag: "sobre" },
  { re: /\bsublingual(?:es)?\b/i, tag: "SL" },
  { re: /\bliberaci[oó]n\s+(?:prolongada|modificada|retardada)|\bXR\b|\bLP\b|\bCR\b/i, tag: "LP" },
];

/**
 * Resolves a clean unified clinical/patient drug name:
 *  1) Curated Hospital Hanga Roa (383-drug) formulary dictionary by normalized name
 *  2) Clean rule-based fallback for external or newly added drugs.
 * @param {unknown} rawName
 * @returns {string}
 */
export function simplifyClinicalDrugName(rawName) {
  const original = cleanText(rawName);
  if (!original) return "";

  const curated = lookupHhrShortDrugName(original);
  if (curated) return curated;

  // Never strip leading galenic nouns (e.g. "Solución fisiológica 0,9%", "Suero ringer")
  if (/^(?:soluci[oó]n|suero|suspensi[oó]n|crema|gel|jarabe|gotas|l[aá]grimas)\b/i.test(original)) {
    return original
      .replace(/\s+,/g, ",")
      .replace(/\s{2,}/g, " ")
      .replace(/[,;:\s]+$/, "")
      .trim();
  }

  // Detect any clinically distinguishing presentation (EV, iny, inh, gotas, susp, crema, LP, etc.)
  const formTag = KEEP_FORM_HINTS.find((h) => h.re.test(original))?.tag || "";

  let base = original
    .replace(/\([^)]*\)/g, " ")
    .replace(/,\s*(?:frasco|ampolla|matraz|caja|bl[ií]ster|tubo|pomo|jeringa|envase|sobre|bolsa|sachet|\d+\s*dosis)\b.*$/i, "")
    .replace(/:\s*\d+(?:[.,]\d+)?\s*(?:comprimidos?|c[aá]psulas?|gotas?|ml)\b.*$/i, "")
    .replace(SALT_WORDS_RE, " ")
    .replace(ORAL_TABLET_BOILERPLATE_RE, " ")
    .replace(
      /\b(?:polvo\s+(?:granulado|liofilizado)?\s*para\s+(?:soluci[oó]n|suspensi[oó]n)\s+(?:oral|inyectable)|polvo\s+(?:para\s+(?:soluci[oó]n|suspensi[oó]n)\s*(?:oral|inyectable)?|liofilizado)|soluci[oó]n\s+(?:para\s+(?:gotas\s+orales?|perfusi[oó]n|infusi[oó]n|inhalaci[oó]n(?:\s+por\s+nebulizador)?|nebulizaci[oó]n)|inyectable|oral|oft[aá]lmic[ao]|[oó]tic[ao])|suspensi[oó]n\s+(?:para\s+(?:gotas\s+orales?|nebulizaci[oó]n\s+nasal)|oral|inyectable)|emulsi[oó]n\s+(?:para\s+perfusi[oó]n|inyectable)|aerosol\s+para\s+inhalaci[oó]n(?:\s*,?\s*\d+\s*dosis)?)\b/gi,
      " "
    )
    .replace(
      /\b(?:ampollas?|frascos?|matraz|supositorios?|[oó]vulos?|crema(?:\s+t[oó]pic[ao])?|ung[uü]ento(?:\s+(?:oft[aá]lmic[ao]|t[oó]pic[ao]))?|pomada|jarabe|colirio|inhalador|aerosol|parche|sobre|gel(?:\s+transd[eé]rmic[ao])?|gotas?\s+(?:orales?|oft[aá]lmicas?)|gotas?|\d+\s*dosis|\/dosis)\b/gi,
      " "
    )
    .replace(/\b(?:para|de\s+liberaci[oó]n\s+(?:prolongada|modificada|retardada))\s*$/gi, " ")
    .replace(/\s*[,;:/]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Normalize spacing around units (`125mg` -> `125 mg`, `100 mg/1 ml` -> `100 mg/ml`, `0,05 %` -> `0,05%`)
  base = base
    .replace(/(\d)(mg|mcg|ug|g|gr|ml|ui|meq|%)\b/gi, "$1 $2")
    .replace(/(\d)\s+%/g, "$1%")
    .replace(/\s*\/\s*1\s*(ml|g|l)\b/gi, "/$1")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s*,\s*$/g, "")
    .replace(/\s*[,;:/]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!base || base.length < 3) base = original;

  // Normalize shouting ALL-CAPS Rayen strings ("LOSARTAN 50 MG" -> "Losartan 50 mg")
  if (base === base.toUpperCase() && /[A-ZÁÉÍÓÚÑ]{4,}/.test(base)) {
    base = base.toLowerCase().replace(/\bu\.?i\.?\b/gi, "UI");
  }

  // Capitalize first letter cleanly
  base = base.charAt(0).toUpperCase() + base.slice(1);

  return formTag && !new RegExp(`\\b${formTag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(base)
    ? `${base} ${formTag}`
    : base;
}

/**
 * Generates the unified clean clinical & patient drug name from a raw Rayen `NombreGenerico`
 * string (using the curated 383-item Hospital Hanga Roa dictionary first, then rule fallback).
 * @param {string} rawName
 * @returns {{ shortName: string, patientName: string }}
 */
export function suggestSimplifiedDrugNames(rawName) {
  const unified = simplifyClinicalDrugName(rawName);
  return { shortName: unified, patientName: unified };
}

/** @param {unknown} raw @returns {ArsenalDrugItem | null} */
export function normalizeArsenalDrugItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (rec.EsBorrado === true || rec.Activo === false) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  const nombreEloisa = cleanText(rec.NombreGenerico ?? rec.nombreGenerico ?? rec.Nombre ?? "");
  if (!(id > 0) || !nombreEloisa) return null;
  const { shortName, patientName } = suggestSimplifiedDrugNames(nombreEloisa);
  const codes = Array.isArray(rec.CodigosArticulos) ? rec.CodigosArticulos : [];
  /** @param {number} kind */
  const pickCode = (kind) => {
    const match = codes.find(
      (c) => c && typeof c === "object" && Number(/** @type {Record<string, unknown>} */ (c).TipoCodigosArticulos) === kind
    );
    return match ? cleanText(/** @type {Record<string, unknown>} */ (match).Codigo) : "";
  };
  const rawInternal = cleanText(rec.CodigoInterno ?? rec.CodigoEstandar ?? "");
  const cleanInternal = /^no\s+informado$/i.test(rawInternal) ? "" : rawInternal;
  return {
    id: Math.trunc(id),
    idGenerico: Math.trunc(Number(rec.IdArticuloGenerico ?? 0) || 0),
    codigoAtc: pickCode(2),
    codigoInterno: cleanInternal || pickCode(3) || pickCode(1),
    nombreEloisa,
    shortName,
    patientName,
    stockActual: Number(rec.StockActual ?? 0) || 0,
    stockMinimo: Number(rec.StockMinimo ?? 0) || 0,
    esGes: Boolean(rec.EsGes || rec.Auge),
    controlado: Boolean(rec.Controlado),
    psicotropico: Boolean(rec.Psicotropico),
    aplicaUrgencia: Boolean(rec.AplicaUrgencia),
  };
}

/** @param {unknown} rawList @returns {ArsenalDrugItem[]} */
export function normalizeDrugArsenalList(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, ArsenalDrugItem>} */
  const byId = new Map();
  for (const item of rawList) {
    const norm = normalizeArsenalDrugItem(item);
    if (norm && !byId.has(norm.id)) {
      byId.set(norm.id, norm);
    }
  }
  return [...byId.values()].sort((a, b) => a.nombreEloisa.localeCompare(b.nombreEloisa, "es"));
}

/** @param {unknown} v */
function xmlEscape(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // Strip illegal XML 1.0 control chars
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

/** @param {number} colIdx 0-based column index -> A, B, ... */
function colLetter(colIdx) {
  let n = colIdx + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Standard IEEE 802.3 CRC-32 table for valid PKZIP `.xlsx` archives. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** @param {Uint8Array} bytes */
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Packs named UTF-8 files into a spec-compliant uncompressed PKZIP archive (`STORE` method 0).
 * @param {ReadonlyArray<{ name: string, content: string }>} entries
 * @returns {Uint8Array}
 */
function buildStoredZip(entries) {
  const enc = new TextEncoder();
  /** @type {Array<{ nameBytes: Uint8Array, data: Uint8Array, crc: number, offset: number }>} */
  const records = [];
  /** @type {Uint8Array[]} */
  const chunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = enc.encode(entry.content);
    const crc = crc32(data);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression method 0 (STORE)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    records.push({ nameBytes, data, crc, offset });
    chunks.push(localHeader, data);
    offset += localHeader.length + data.length;
  }

  const cdStart = offset;
  for (const r of records) {
    const cd = new Uint8Array(46 + r.nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, r.crc, true);
    cv.setUint32(20, r.data.length, true);
    cv.setUint32(24, r.data.length, true);
    cv.setUint16(28, r.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, r.offset, true);
    cd.set(r.nameBytes, 46);
    chunks.push(cd);
    offset += cd.length;
  }

  const cdSize = offset - cdStart;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, records.length, true);
  ev.setUint16(10, records.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);
  chunks.push(eocd);

  const out = new Uint8Array(offset + eocd.length);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

/**
 * Generates a genuine Microsoft Excel `.xlsx` workbook containing the full hospital drug
 * formulary plus pre-suggested clinical (`Nombre_Ficha_Sugerido`) and patient-friendly
 * (`Nombre_Paciente_Sugerido`) abbreviations ready to review/edit in Excel.
 * @param {readonly ArsenalDrugItem[]} items
 * @returns {Uint8Array}
 */
export function buildDrugArsenalXlsx(items) {
  const headers = [
    "Id",
    "Codigo_ATC",
    "Codigo_Interno",
    "Nombre_Eloisa",
    "Nombre_Ficha_Sugerido",
    "Nombre_Paciente_Sugerido",
    "Stock_Actual",
    "GES_AUGE",
    "Controlado",
    "Psicotropico",
    "Urgencia",
  ];
  const colWidths = [10, 12, 13, 54, 34, 36, 13, 11, 12, 13, 11];

  const headerCells = headers
    .map((h, i) => `<c r="${colLetter(i)}1" t="inlineStr" s="1"><is><t>${xmlEscape(h)}</t></is></c>`)
    .join("");
  const rowXmls = [`<row r="1" ht="22" customHeight="1">${headerCells}</row>`];

  for (let idx = 0; idx < items.length; idx += 1) {
    const it = items[idx];
    const r = idx + 2;
    /** @type {Array<{ type: "n" | "s", val: string | number }>} */
    const vals = [
      { type: "n", val: it.id },
      { type: "s", val: it.codigoAtc },
      { type: "s", val: it.codigoInterno },
      { type: "s", val: it.nombreEloisa },
      { type: "s", val: it.shortName },
      { type: "s", val: it.patientName },
      { type: "n", val: it.stockActual },
      { type: "s", val: it.esGes ? "Sí" : "No" },
      { type: "s", val: it.controlado ? "Sí" : "No" },
      { type: "s", val: it.psicotropico ? "Sí" : "No" },
      { type: "s", val: it.aplicaUrgencia ? "Sí" : "No" },
    ];
    const cells = vals
      .map((cell, ci) => {
        const ref = `${colLetter(ci)}${r}`;
        if (cell.type === "n") return `<c r="${ref}"><v>${Number(cell.val) || 0}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(cell.val)}</t></is></c>`;
      })
      .join("");
    rowXmls.push(`<row r="${r}">${cells}</row>`);
  }

  const lastRow = Math.max(1, items.length + 1);
  const colsXml = colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowXmls.join("")}</sheetData>` +
    `<autoFilter ref="A1:K${lastRow}"/>` +
    `</worksheet>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font></fonts>` +
    `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE0F2F1"/><bgColor indexed="64"/></patternFill></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>` +
    `</styleSheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="Arsenal Farmacologico" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`;

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  return buildStoredZip([
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
  ]);
}
