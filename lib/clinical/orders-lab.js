/**
 * Pure domain logic for Hospital Hanga Roa Laboratory Exam Requests:
 * - Official HHR catalog, tube headers, search aliases, saved groups
 * - Printable HTML replica of the official HHR Laboratory Request sheet
 */
import { isPlainRecord } from "./coercion.js";
import { cleanText, stripAccents, toArray } from "./formatters.js";
import { formatOrderPatientName, formatDateCL, todayCL } from "./orders-common.js";
import { isSafeSigningDataUrl, normalizeOrderSigningBox } from "./order-signing.js";

export const LAB_GROUPS_STORAGE_KEY = "eloisa_ap_lab_groups_v1";
const LAB_MAX_SAVED_GROUPS = 20;
export const LAB_MAX_COPIES = 99;

export const PROCEDENCIA_OPTIONS = Object.freeze([
  "Infantil",
  "Adulto",
  "Maternal",
  "Policlínico",
  "Hospitalización",
  "Urgencia",
]);

export const FONASA_LEVELS = Object.freeze(["A", "B", "C", "D"]);

export const EXAM_CATEGORIES = Object.freeze([
  {
    id: "bioquimica",
    name: "BIOQUIMICA",
    tube: "TUBO AMARILLO – ROJO",
    exams: [
      "GLICEMIA",
      "P.T.G.O",
      "UREMIA",
      "CREATININA",
      "FOSFATASA ALCALINA",
      "GOT – GPT",
      "GGT",
      "AMILASA",
      "PROTEINA TOTAL",
      "ALBUMINA",
      "BILIRRUBINA DIRECTA Y TOTAL",
      "LDH",
      "LIPASA",
      "URICEMIA",
      "COLESTEROL",
      "COLESTEROL HDL",
      "TRIGLICERIDOS",
      "CK",
      "CK-MB",
      "GASES ARTERIALES (JERINGA HEPARINIZADA)",
      "GASES VENOSOS (JERINGA HEPARINIZADA)",
    ],
  },
  {
    id: "hematologia",
    name: "HEMATOLOGIA",
    tube: "TUBO LILA",
    exams: [
      "HEMOGRAMA",
      "VHS",
      "RCTO.LEUCOCITOS",
      "RCTO. PLAQUETAS",
      "HEMATOCRITO",
      "HEMOGLOBINA",
      "HEMOGLOBINA GLICOSILADA",
      "GRUPO SANGUINEO ABO-RH",
    ],
  },
  {
    id: "coagulacion",
    name: "COAGULACION",
    tube: "TUBO CELESTE",
    exams: ["PROTROMBINA/ INR", "TTPK", "TIEMPO DE SANGRÍA", "FIBRINOGENO", "DIMERO - D"],
  },
  {
    id: "hormonas",
    name: "HORMONAS",
    tube: "TUBO AMARILLO – ROJO",
    exams: [
      "H. TIROESTIMULANTE (TSH)",
      "TIROXINA LIBRE (T4L)",
      "TROPONINA",
      "ANT. PROST-ESPECIF. (PSA)",
      "SUB. UND Β- HCG",
    ],
  },
  {
    id: "microbiologicos",
    name: "MICROBIOLOGICOS",
    tube: "",
    exams: [
      "UROCULTIVO",
      "HEMOCULTIVO",
      "COPROCULTIVO",
      "MYCOPLASMA-UREAPLASMA",
      "FLUJO VAGINAL",
      "TINCION BAAR",
      "SECRECIONES",
    ],
  },
  {
    id: "orina",
    name: "ORINA",
    tube: "",
    exams: ["SEDIMENTO URINARIO", "ORINA COMPLETA", "TEST DE EMBARAZO"],
  },
  {
    id: "parasitologia",
    name: "PARASITOLOGIA",
    tube: "",
    exams: ["COPROPARASITARO", "TEST DE GRAHAM", "ACAROTEST"],
  },
  {
    id: "virologia",
    name: "VIROLOGIA",
    tube: "",
    exams: ["ROTAVIRUS", "ADENOVIRUS", "SARS-COV-2", "DENGUE/ZIKA/CHIKUNGUNYA"],
  },
  {
    id: "inmunologia",
    name: "INMUNOLOGIA/SEROLOGÍA",
    tube: "TUBO AMARILLO – ROJO",
    exams: ["PROTEINA C REACTIVA", "FACTOR REUMATOIDEO", "R.P.R.", "IGM DENGUE"],
  },
  {
    id: "tubo-verde",
    name: "TUBO VERDE",
    tube: "",
    exams: ["ELECTROLITOS PLASMATICOS", "LACTATO"],
  },
  {
    id: "otros-panel",
    name: "OTROS",
    tube: "",
    exams: [
      "TEST DE WEBER (HEMORRAGIAS OCULTAS)",
      "CITOLOGICO (MICROTUBO LILA 0.5CC)",
      "FISICO QUIMICO (JERINGA)",
      "LEUCOCITOS FECALES",
      "MICOLOGICO DIRECTO",
    ],
  },
]);

/** Official 3-column layout of the printed and interactive laboratory form. */
export const LAB_FORM_COLUMNS = Object.freeze([
  ["bioquimica", "tubo-verde"],
  ["hematologia", "coagulacion", "microbiologicos"],
  ["hormonas", "orina", "parasitologia", "virologia", "inmunologia", "otros-panel"],
]);

/** Common Chilean clinical abbreviations mapped to normalized exam labels. @type {Readonly<Record<string, string>>} */
const LAB_EXAM_ALIASES = Object.freeze({
  hemograma: "cbc hemograma completo",
  creatinina: "crea creat funcion renal",
  "proteina c reactiva": "pcr proteina c reactiva",
  "hemoglobina glicosilada": "hba1c hb a1c glicosilada",
  "electrolitos plasmaticos": "elp sodio potasio cloro na k cl",
  "protrombina inr": "tp inr tiempo protrombina",
  "tiroxina libre t4l": "t4 libre ft4 tiroides",
  "h tiroestimulante tsh": "tsh tirotropina tiroides",
  "sedimento urinario": "sedimento de orina",
  "orina completa": "oc examen de orina",
  "got gpt": "transaminasas ast alt perfil hepatico",
  "bilirrubina directa y total": "bili perfil hepatico",
  "fosfatasa alcalina": "fa fal perfil hepatico",
  "ant prost especif psa": "psa antigeno prostatico",
  "sub und hcg": "bhcg beta hcg embarazo",
  "colesterol hdl": "perfil lipidico hdl",
  colesterol: "perfil lipidico col",
  trigliceridos: "perfil lipidico tg",
});

/** Valid set of canonical exam keys (`categoryId|EXAM_LABEL`). */
const VALID_LAB_EXAM_KEYS = new Set(
  EXAM_CATEGORIES.flatMap((cat) => cat.exams.map((label) => `${cat.id}|${label}`))
);

/**
 * @typedef {import("./order-signing.js").OrderSigningItem} LabSigningItem
 * @typedef {import("./order-signing.js").OrderSigningPayload} LabSigningPayload
 * @typedef {{
 *   name?: string,
 *   run?: string,
 *   birthDate?: string,
 * }} LabRequestPatient
 * @typedef {{
 *   copies?: number,
 *   patient?: LabRequestPatient | null,
 *   diagnosis?: string,
 *   ficha?: string,
 *   procedencia?: string,
 *   fonasaLevel?: string,
 *   prais?: boolean,
 *   selected?: Iterable<string> | readonly string[] | null,
 *   otros?: string,
 *   medico?: string,
 *   logoUrl?: string,
 *   signing?: LabSigningPayload | null,
 * }} LabRequestPrintState
 */

/** @param {unknown} value @returns {string} */
export function normalizeLabSearchText(value) {
  return stripAccents(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** @param {string} examLabel @param {unknown} query @returns {boolean} */
export function matchesLabExamSearch(examLabel, query) {
  const tokens = normalizeLabSearchText(query).split(" ").filter(Boolean);
  if (!tokens.length) return true;
  const normLabel = normalizeLabSearchText(examLabel);
  const searchable = `${normLabel} ${LAB_EXAM_ALIASES[normLabel] || ""}`;
  return tokens.every((word) => searchable.includes(word));
}

/** @param {unknown} name @returns {string} */
export function labGroupKey(name) {
  return cleanText(name).normalize("NFC").toLocaleLowerCase("es");
}

/**
 * Sanitizes saved laboratory exam groups (zero PHI — stores only group names and known exam keys).
 * @param {unknown} rawGroups
 * @returns {Array<{ name: string, keys: string[] }>}
 */
export function normalizeLabGroups(rawGroups) {
  const byKey = new Map();
  for (const group of toArray(rawGroups)) {
    if (!isPlainRecord(group) || typeof group.name !== "string" || !Array.isArray(group.keys)) continue;
    const name = cleanText(group.name).slice(0, 48);
    if (!name) continue;
    const keys = [
      ...new Set(
        group.keys.filter((k) => typeof k === "string" && VALID_LAB_EXAM_KEYS.has(k))
      ),
    ].slice(0, 100);
    if (!keys.length) continue;
    byKey.set(labGroupKey(name), { name, keys });
  }
  return [...byKey.values()]
    .sort((a, b) => a.name.localeCompare(b.name, "es"))
    .slice(0, LAB_MAX_SAVED_GROUPS);
}

/** @param {unknown} value @returns {string} */
function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Generates the official Hospital Hanga Roa Laboratory Exam Request printable HTML document
 * (exact 3-column layout, tube headers, cross boxes, letter portrait, multi-copy page breaks).
 * Pure string builder with strict HTML escaping — zero innerHTML/document.write.
 * @param {LabRequestPrintState} state
 * @param {Date} [now]
 * @returns {string}
 */
export function buildLabRequestPrintHtml(state, now = new Date()) {
  const copies = state.copies ?? 1;
  if (!Number.isInteger(copies) || copies < 1 || copies > LAB_MAX_COPIES) {
    throw new RangeError(`Elige entre 1 y ${LAB_MAX_COPIES} copias.`);
  }

  const selected = new Set(
    Array.isArray(state.selected) ? state.selected : Array.from(state.selected || [])
  );
  const byId = Object.fromEntries(EXAM_CATEGORIES.map((category) => [category.id, category]));
  const box = (/** @type {boolean} */ isOn) => `<span class="box${isOn ? " on" : ""}">${isOn ? "&times;" : ""}</span>`;
  const exam = (/** @type {string} */ categoryId, /** @type {string} */ label) =>
    `<div class="exam">${box(selected.has(`${categoryId}|${label}`))}<span>${escapeHtml(
      label
    )}</span></div>`;
  const examList = (/** @type {string[]} */ categoryIds) =>
    categoryIds.map((id) => byId[id].exams.map((label) => exam(id, label)).join("")).join("");
  const header = (/** @type {string} */ title, /** @type {string} */ tube = "") =>
    `<div class="section-title">${escapeHtml(title)}${
      tube ? `<small>(${escapeHtml(tube)})</small>` : ""
    }</div>`;

  const col1 = `
      <div class="section">
        ${header("BIOQUIMICA", byId.bioquimica.tube)}
        ${examList(["bioquimica"])}
        <div class="subsection-title">TUBO VERDE</div>
        ${examList(["tubo-verde"])}
      </div>`;
  const col2 = `
      <div class="section">
        ${header("HEMATOLOGIA", byId.hematologia.tube)}
        <div class="two-cols">${examList(["hematologia"])}</div>
      </div>
      <div class="section">
        ${header("COAGULACION", byId.coagulacion.tube)}
        ${examList(["coagulacion"])}
      </div>
      <div class="section">
        ${header("MICROBIOLOGICOS")}
        ${examList(["microbiologicos"])}
      </div>`;
  const col3 = `
      <div class="section">
        ${header("HORMONAS", byId.hormonas.tube)}
        ${examList(["hormonas"])}
      </div>
      <div class="section">
        ${header("ORINA / PARÁSITOS")}
        ${examList(["orina", "parasitologia"])}
      </div>
      <div class="section">
        ${header("VIROLOGÍA / OTROS")}
        ${examList(["virologia", "otros-panel"])}
      </div>`;

  const procedencia = [
    ["Infantil", "Policlínico"],
    ["Adulto", "Hospitalización"],
    ["Maternal", "Urgencia"],
  ]
    .map(
      (pair) =>
        `<span class="proc-pair">${pair
          .map(
            (option) =>
              `<span class="proc-item">${escapeHtml(option)} ${box(
                state.procedencia === option
              )}</span>`
          )
          .join("")}</span>`
    )
    .join("");

  const fonasa = FONASA_LEVELS.map(
    (level) =>
      `<span class="prev-item">${escapeHtml(level)} ${box(state.fonasaLevel === level)}</span>`
  ).join("");

  const patient = state.patient || {};
  const formattedPatientName = formatOrderPatientName(patient.name || "");
  const formattedBirth = formatDateCL(patient.birthDate || "");
  const formattedToday = todayCL(now);

  /** @param {LabSigningItem | null | undefined} item @param {"signature" | "stamp"} kind */
  const renderSigningImg = (item, kind) => {
    if (!item || !isSafeSigningDataUrl(item.dataUrl)) return "";
    const box = normalizeOrderSigningBox(item.placement, "lab", kind);
    const alt = kind === "signature" ? "Firma" : "Timbre";
    return `<img class="lab-signing-img is-${kind}" alt="${alt}" src="${escapeHtml(
      item.dataUrl
    )}" style="left:${box.x}%;top:${box.y}%;width:${box.width}%">`;
  };
  const signingMarkup =
    renderSigningImg(state.signing?.stamp, "stamp") +
    renderSigningImg(state.signing?.signature, "signature");

  const documentStart = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Solicitud de Exámenes de Laboratorio</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; color: #111; font: 11px/1.3 Arial, Helvetica, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; background: #fff; }
  .lab-order-copy { padding: 3mm 4mm; max-width: 820px; margin: 0 auto; }
  .lab-order-copy + .lab-order-copy { break-before: page; }
  .head { display: flex; align-items: center; gap: 12px; padding-bottom: 6px; }
  .head img { width: 50px; height: 46px; object-fit: contain; }
  .head .brand { font-weight: 700; font-size: 12.5px; line-height: 1.15; white-space: nowrap; }
  .head .brand small { display: block; font-weight: 600; font-size: 8.5px; letter-spacing: .02em; }
  .head h1 { flex: 1; margin: 0; text-align: center; font-size: 18px; }
  .head .network { font-size: 8.5px; font-weight: 700; text-align: right; white-space: nowrap; }
  .box { display: inline-flex; align-items: center; justify-content: center; vertical-align: -1px; width: 11px; height: 11px; border: 1.2px solid #111; border-radius: 1px; color: #111; font-size: 13px; font-weight: 900; line-height: 1; }
  .box.on { background: #fff; border-color: #111; }
  .meta { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 5px 0; border-top: 2px solid #111; border-bottom: 1.5px solid #111; }
  .meta b { font-size: 9.5px; }
  .proc { display: flex; align-items: center; gap: 10px; }
  .proc-pair { display: inline-flex; flex-direction: column; gap: 2px; }
  .proc-item { display: inline-flex; align-items: center; gap: 4px; font-size: 9.8px; }
  .prev { font-size: 9.8px; text-align: right; }
  .prev-item { margin-left: 4px; }
  .patient { border-bottom: 1.5px solid #111; padding: 4px 0 7px; }
  .patient .row { display: flex; gap: 16px; margin-top: 5px; }
  .patient .field { flex: 1; display: flex; gap: 5px; align-items: baseline; }
  .patient .field b { font-size: 9px; white-space: nowrap; }
  .patient .field span { flex: 1; border-bottom: 1px solid #111; padding: 0 3px 1px; font-size: 12.2px; font-weight: 700; text-transform: uppercase; min-height: 15px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 7px; padding-top: 7px; align-items: start; }
  .section { border: 2px solid #111; border-radius: 2px; margin-bottom: 7px; background: #fff; }
  .section-title { border-bottom: 1.5px solid #111; padding: 4px 5px 3px; text-align: center; font-weight: 800; font-size: 10.3px; letter-spacing: .02em; }
  .section-title small { display: block; font-weight: 600; font-size: 7px; }
  .subsection-title { margin: 6px 8px 3px; color: #0f766e; font-weight: 700; font-size: 8.5px; letter-spacing: .04em; text-decoration: underline; }
  .exam { display: flex; align-items: flex-start; gap: 6px; padding: 3px 7px; font-size: 10.2px; }
  .exam .box { flex: 0 0 auto; margin-top: 1px; }
  .two-cols { display: grid; grid-template-columns: 1fr 1fr; }
  .bottom { display: grid; grid-template-columns: 1fr 2fr; gap: 0; border: 2px solid #111; border-radius: 2px; margin-top: 2px; }
  .bottom .left { border-right: 1.5px solid #111; }
  .bottom .left .section-title { border-bottom: 1.5px solid #111; }
  .bottom .right { display: grid; align-content: space-evenly; gap: 9px; padding: 12px 14px; }
  .bottom .line { display: flex; gap: 6px; align-items: baseline; font-size: 10px; }
  .bottom .line b { white-space: nowrap; font-size: 9.5px; }
  .bottom .line span { flex: 1; border-bottom: 1px solid #111; min-height: 12px; padding: 0 3px; font-weight: 700; text-transform: uppercase; }
  .bottom .line span.two-lines { border-bottom: 0; min-height: 30px; line-height: 15px; background: repeating-linear-gradient(transparent 0 14px, #111 14px 15px); }
  .bottom .line span.two-lines::before { content: '\\200b'; }
  .bottom .line.line-firma { align-items: flex-end; }
  .bottom .line.line-firma .firma-slot { position: relative; display: block; min-height: 28px; overflow: visible; }
  .lab-signing-img { position: absolute; transform: translate(-50%, -50%); max-height: 150px; height: auto; object-fit: contain; mix-blend-mode: multiply; pointer-events: none; }
  @media print { .lab-order-copy { max-width: none; } }
  @page { size: letter portrait; margin: 4mm; }
</style></head><body>`;

  const page = `<section class="lab-order-copy">
  <div class="head">
    ${state.logoUrl ? `<img src="${escapeHtml(state.logoUrl)}" alt="">` : ""}
    <div class="brand">HOSPITAL HANGA ROA<small>UNIDAD DE LABORATORIO</small></div>
    <h1>Solicitud de Exámenes de Laboratorio</h1>
    <div class="network">RED SALUD ORIENTE</div>
  </div>
  <div class="meta">
    <span class="proc"><b>PROCEDENCIA:</b>${procedencia}</span>
    <span class="prev"><b>PREVISION:</b> FONASA: ${fonasa}<br>ISAPRE ________ &nbsp; PRAIS ${box(
    Boolean(state.prais)
  )}</span>
  </div>
  <div class="patient">
    <div class="row"><div class="field"><b>NOMBRES Y APELLIDOS:</b><span>${escapeHtml(
      formattedPatientName
    )}</span></div><div class="field" style="max-width:140px"><b>FICHA:</b><span>${escapeHtml(
    state.ficha || ""
  )}</span></div></div>
    <div class="row"><div class="field"><b>RUT:</b><span>${escapeHtml(
      patient.run || ""
    )}</span></div><div class="field"><b>FECHA DE NACIMIENTO:</b><span>${escapeHtml(
    formattedBirth
  )}</span></div><div class="field"><b>FECHA:</b><span>${escapeHtml(
    formattedToday
  )}</span></div></div>
    <div class="row"><div class="field"><b>DIAGNOSTICO:</b><span>${escapeHtml(
      state.diagnosis || ""
    )}</span></div></div>
  </div>
  <div class="grid">
    <div class="column">${col1}</div>
    <div class="column">${col2}</div>
    <div class="column">${col3}</div>
  </div>
  <div class="bottom">
    <div class="left">
      ${header("INMUNOLOGIA/SEROLOGÍA", byId.inmunologia.tube)}
      ${examList(["inmunologia"])}
    </div>
    <div class="right">
      <div class="line"><b>OTROS:</b><span class="two-lines">${escapeHtml(
        state.otros || ""
      )}</span></div>
      <div class="line"><b>MEDICO TRATANTE:</b><span>${escapeHtml(
        state.medico || ""
      )}</span></div>
      <div class="line line-firma"><b>FIRMA:</b><span class="firma-slot">${signingMarkup}</span></div>
    </div>
  </div>
</section>`;

  return `${documentStart}${page.repeat(copies)}</body></html>`;
}
