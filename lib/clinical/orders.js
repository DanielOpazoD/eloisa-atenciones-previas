/**
 * Pure domain logic for Hospital Hanga Roa ambulatory clinical orders:
 * - Laboratory Exam Request (official HHR catalog, search aliases, saved groups, printable HTML replica)
 * - Imaging Exam Request (3 official HHR templates: Solicitud, Encuesta Medio Contraste, Consentimiento Informado,
 *   screen % overlays and pdf-lib coordinate filling).
 *
 * Ported cleanly from Extensión HHR Hospitalizados (hhr-request-forms.js, hhr-imaging-print.js,
 * hhr-lab-selection-runtime.js) and adapted for ambulatory care (Policlínico default) in Eloísa.
 * Zero DOM/Chrome dependencies — 100% unit-testable in Node.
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
} from "./formatters.js";

export const LAB_GROUPS_STORAGE_KEY = "eloisa_ap_lab_groups_v1";
export const LAB_MAX_SAVED_GROUPS = 20;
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

/** Common Chilean clinical abbreviations mapped to normalized exam labels. */
export const LAB_EXAM_ALIASES = Object.freeze({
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
export const VALID_LAB_EXAM_KEYS = new Set(
  EXAM_CATEGORIES.flatMap((cat) => cat.exams.map((label) => `${cat.id}|${label}`))
);

export function normalizeLabSearchText(value) {
  return stripAccents(value)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function matchesLabExamSearch(examLabel, query) {
  const tokens = normalizeLabSearchText(query).split(" ").filter(Boolean);
  if (!tokens.length) return true;
  const normLabel = normalizeLabSearchText(examLabel);
  const searchable = `${normLabel} ${LAB_EXAM_ALIASES[normLabel] || ""}`;
  return tokens.every((word) => searchable.includes(word));
}

export function labGroupKey(name) {
  return cleanText(name).normalize("NFC").toLocaleLowerCase("es");
}

/**
 * Sanitizes saved laboratory exam groups (zero PHI — stores only group names and known exam keys).
 * @param {any} rawGroups
 * @returns {Array<{ name: string, keys: string[] }>}
 */
export function normalizeLabGroups(rawGroups) {
  const byKey = new Map();
  for (const group of toArray(rawGroups)) {
    if (!group || typeof group.name !== "string" || !Array.isArray(group.keys)) continue;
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

// --- Patient Name / Date / Age helpers (calibrated to official HHR forms) ---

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
 */
export function splitPatientName(fullName) {
  if (!fullName) return ["", "", ""];
  const parts = cleanText(fullName).split(/\s+/).filter(Boolean);
  if (parts.length === 0) return ["", "", ""];
  if (parts.length === 1) return [parts[0], "", ""];
  if (parts.length === 2) return [parts[0], parts[1], ""];

  const trailing = takeTrailingSurname(parts, parts.length - 1, 1);
  if (trailing.nextEnd < 1) {
    return [parts[0], trailing.text, ""];
  }

  const paternal = takeTrailingSurname(parts, trailing.nextEnd, 1);
  return [parts[0], paternal.text, trailing.text];
}

/**
 * Canonical patient name format for ALL clinical orders (Laboratory, Imaging,
 * Contrast Survey, Informed Consent, and future orders): First Name + Paternal + Maternal,
 * strictly without middle/second given names.
 */
export function formatOrderPatientName(fullName) {
  return splitPatientName(fullName).filter(Boolean).join(" ");
}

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

/**
 * Extracts a clean, editable prefill snapshot from the selected Eloísa attention and active session.
 * Never mutates the underlying historical encounter.
 *
 * @param {any} att
 * @param {any} [session]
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
 * Normalized field view for the 3 official imaging forms.
 */
export function buildImagingPatientView(patient, now = new Date()) {
  const [nombres, primerApellido, segundoApellido] = splitPatientName(patient?.name);
  return {
    nombres,
    primerApellido,
    segundoApellido,
    rut: cleanText(patient?.run),
    edad: calculateCurrentAge(patient?.birthDate, patient?.fallbackAge || "", now),
    nacimiento: formatDateCL(patient?.birthDate),
    diagnostico: cleanText(patient?.diagnosis),
    hoy: todayCL(now),
  };
}

// --- Official Imaging Documents (exact HHR coordinates & screen % overlays) ---

export const SOLICITUD_FIELD_COORDS = Object.freeze({
  nombres: { x: 117.57, y: 766.71, maxWidth: 78.58 },
  primerApellido: { x: 201.1, y: 766.71, maxWidth: 69.16 },
  segundoApellido: { x: 275.46, y: 766.71, maxWidth: 88.68 },
  rut: { x: 60.47, y: 750.58, maxWidth: 135.01 },
  edad: { x: 229.74, y: 750.58, maxWidth: 52.39 },
  fechaNacimiento: { x: 472.95, y: 750.58, maxWidth: 88.68 },
  diagnostico: { x: 131.64, y: 733.82, maxWidth: 206.24 },
  fechaSolicitud: { x: 139.04, y: 786.2, maxWidth: 59.79 },
  medicoTratante: { x: 315.0, y: 108.0, maxWidth: 145.33 },
});

export const ENCUESTA_FIELD_COORDS = Object.freeze({
  nombres: { x: 99.57, y: 646.73, maxWidth: 50.58 },
  primerApellido: { x: 166.44, y: 646.73, maxWidth: 69.16 },
  segundoApellido: { x: 255.46, y: 646.73, maxWidth: 66.01 },
  edad: { x: 359.08, y: 646.73, maxWidth: 52.39 },
  rut: { x: 423.13, y: 646.73, maxWidth: 135.01 },
  fechaNacimiento: { x: 164.95, y: 586.44, maxWidth: 88.68 },
  diagnostico: { x: 112.31, y: 486.26, maxWidth: 206.24 },
  medicoTratante: { x: 409.0, y: 615.4, maxWidth: 150.02 },
});

export const CONSENTIMIENTO_FIELD_COORDS = Object.freeze({
  nombres: { x: 188.4, y: 649.0, maxWidth: 76.43 },
  primerApellido: { x: 289.71, y: 649.0, maxWidth: 67.26 },
  segundoApellido: { x: 373.35, y: 649.0, maxWidth: 86.25 },
  rut: { x: 130.87, y: 624.51, maxWidth: 131.31 },
  edad: { x: 314.21, y: 624.51, maxWidth: 50.95 },
  diagnostico: { x: 142.75, y: 595.5, maxWidth: 200.6 },
  fecha: { x: 415.53, y: 690.05, maxWidth: 58.16 },
  medicoTratante: { x: 145.52, y: 155.19, maxWidth: 152.03 },
});

export const IMAGING_DOC_ORDER = Object.freeze(["solicitud", "encuesta", "consentimiento"]);

export const IMAGING_DOCUMENTS = Object.freeze({
  solicitud: {
    id: "solicitud",
    title: "Solicitud de Imagenología",
    tabLabel: "Solicitud",
    filePrefix: "Solicitud_Imagenologia",
    image: "forms/solicitud_imagenologia.png",
    pdf: "forms/solicitud-imagen.pdf",
    aspectRatio: "612 / 936",
    coords: SOLICITUD_FIELD_COORDS,
    overlays: (view, physician) => [
      { text: view.nombres, left: "19.21%", top: "16.87%" },
      { text: view.primerApellido, left: "32.86%", top: "16.87%" },
      { text: view.segundoApellido, left: "45.01%", top: "16.87%" },
      { text: view.rut, left: "9.88%", top: "18.38%" },
      { text: view.edad, left: "37.54%", top: "18.38%" },
      { text: view.nacimiento, left: "77.28%", top: "18.38%" },
      { text: view.diagnostico, left: "21.51%", top: "20.24%", bold: true },
      { text: view.hoy, left: "22.72%", top: "14.71%" },
      { text: physician, left: "51.47%", top: "85.61%", bold: true },
    ],
    pdfFields: (view, physician) => [
      { coord: SOLICITUD_FIELD_COORDS.nombres, text: view.nombres },
      { coord: SOLICITUD_FIELD_COORDS.primerApellido, text: view.primerApellido },
      { coord: SOLICITUD_FIELD_COORDS.segundoApellido, text: view.segundoApellido },
      { coord: SOLICITUD_FIELD_COORDS.rut, text: view.rut },
      { coord: SOLICITUD_FIELD_COORDS.edad, text: view.edad },
      { coord: SOLICITUD_FIELD_COORDS.fechaNacimiento, text: view.nacimiento },
      { coord: SOLICITUD_FIELD_COORDS.diagnostico, text: view.diagnostico },
      { coord: SOLICITUD_FIELD_COORDS.fechaSolicitud, text: view.hoy },
      { coord: SOLICITUD_FIELD_COORDS.medicoTratante, text: physician },
    ],
  },
  encuesta: {
    id: "encuesta",
    title: "Encuesta Medio Contraste",
    tabLabel: "Encuesta contraste",
    filePrefix: "Encuesta_Contraste",
    image: "forms/encuesta_imagenologia.png",
    pdf: "forms/encuesta-contraste.pdf",
    aspectRatio: "612 / 792",
    coords: ENCUESTA_FIELD_COORDS,
    overlays: (view, physician) => [
      { text: view.nombres, left: "16.27%", top: "17.12%" },
      { text: view.primerApellido, left: "27.20%", top: "17.12%" },
      { text: view.segundoApellido, left: "41.74%", top: "17.12%" },
      { text: view.rut, left: "69.14%", top: "17.12%" },
      { text: view.edad, left: "58.67%", top: "17.12%" },
      { text: view.nacimiento, left: "26.95%", top: "24.52%" },
      { text: view.diagnostico, left: "18.35%", top: "37.24%", bold: true },
      { text: physician, left: "66.83%", top: "20.80%", bold: true },
    ],
    pdfFields: (view, physician) => [
      { coord: ENCUESTA_FIELD_COORDS.nombres, text: view.nombres },
      { coord: ENCUESTA_FIELD_COORDS.primerApellido, text: view.primerApellido },
      { coord: ENCUESTA_FIELD_COORDS.segundoApellido, text: view.segundoApellido },
      { coord: ENCUESTA_FIELD_COORDS.edad, text: view.edad },
      { coord: ENCUESTA_FIELD_COORDS.rut, text: view.rut },
      { coord: ENCUESTA_FIELD_COORDS.fechaNacimiento, text: view.nacimiento },
      { coord: ENCUESTA_FIELD_COORDS.diagnostico, text: view.diagnostico },
      { coord: ENCUESTA_FIELD_COORDS.medicoTratante, text: physician },
    ],
  },
  consentimiento: {
    id: "consentimiento",
    title: "Consentimiento Informado",
    tabLabel: "Consentimiento",
    filePrefix: "Consentimiento_Informado",
    image: "forms/consentimiento.png",
    pdf: "forms/consentimiento.pdf",
    aspectRatio: "1588 / 2246",
    coords: CONSENTIMIENTO_FIELD_COORDS,
    overlays: (view, physician) => [
      { text: view.nombres, left: "31.65%", top: "21.7%", small: true },
      { text: view.primerApellido, left: "48.67%", top: "21.7%", small: true },
      { text: view.segundoApellido, left: "62.72%", top: "21.7%", small: true },
      { text: view.rut, left: "21.99%", top: "24.4%", small: true },
      { text: view.edad, left: "52.79%", top: "24.4%", small: true },
      { text: view.diagnostico, left: "23.98%", top: "27.92%", small: true, bold: true },
      { text: view.hoy, left: "69.81%", top: "16.76%", small: true },
      { text: physician, left: "24.45%", top: "80.07%", small: true, bold: true },
    ],
    pdfFields: (view, physician) => [
      { coord: CONSENTIMIENTO_FIELD_COORDS.nombres, text: view.nombres },
      { coord: CONSENTIMIENTO_FIELD_COORDS.primerApellido, text: view.primerApellido },
      { coord: CONSENTIMIENTO_FIELD_COORDS.segundoApellido, text: view.segundoApellido },
      { coord: CONSENTIMIENTO_FIELD_COORDS.rut, text: view.rut },
      { coord: CONSENTIMIENTO_FIELD_COORDS.edad, text: view.edad },
      { coord: CONSENTIMIENTO_FIELD_COORDS.diagnostico, text: view.diagnostico },
      { coord: CONSENTIMIENTO_FIELD_COORDS.fecha, text: view.hoy },
      { coord: CONSENTIMIENTO_FIELD_COORDS.medicoTratante, text: physician },
    ],
  },
});

// --- Official Laboratory Request Printable HTML Builder ---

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
  const box = (isOn) => `<span class="box${isOn ? " on" : ""}">${isOn ? "&times;" : ""}</span>`;
  const exam = (categoryId, label) =>
    `<div class="exam">${box(selected.has(`${categoryId}|${label}`))}<span>${escapeHtml(
      label
    )}</span></div>`;
  const examList = (categoryIds) =>
    categoryIds.map((id) => byId[id].exams.map((label) => exam(id, label)).join("")).join("");
  const header = (title, tube) =>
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
      <div class="line"><b>FIRMA:</b><span></span></div>
    </div>
  </div>
</section>`;

  return `${documentStart}${page.repeat(copies)}</body></html>`;
}

// --- Official Imaging PDF Filler (pdf-lib, WinAnsi-safe) ---

/**
 * Normalizes strings for PDF StandardFonts.Helvetica (WinAnsi encoding) so
 * unusual punctuation or invisible characters in clinical prose never cause pdf-lib to throw.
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

export function sanitizeImagingMarks(marks) {
  return toArray(marks)
    .slice(0, 80)
    .map((mark) => ({
      x: Number(mark && mark.x),
      y: Number(mark && mark.y),
      text: mark && mark.text ? sanitizePdfText(mark.text).slice(0, 80) : "",
    }))
    .filter(
      (mark) =>
        Number.isFinite(mark.x) &&
        Number.isFinite(mark.y) &&
        mark.x >= 0 &&
        mark.x <= 100 &&
        mark.y >= 0 &&
        mark.y <= 100
    );
}

/**
 * Fills one official imaging PDF template with patient metadata and user-placed marks.
 * @param {{
 *   pdfLib: any,
 *   template: any,
 *   templateBytes: ArrayBuffer | Uint8Array,
 *   view: any,
 *   physician?: string,
 *   marks?: Array<{ x: number, y: number, text?: string }>,
 * }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function fillImagingPdf({
  pdfLib,
  template,
  templateBytes,
  view,
  physician = "",
  marks = [],
}) {
  if (!pdfLib || !pdfLib.PDFDocument) {
    throw new Error("pdf-lib no está disponible para generar el formulario PDF.");
  }
  const physicianName = sanitizePdfText(physician).slice(0, 120);
  const safeMarks = sanitizeImagingMarks(marks);
  const pdfDoc = await pdfLib.PDFDocument.load(templateBytes);
  const font = await pdfDoc.embedFont(pdfLib.StandardFonts.Helvetica);
  const page = pdfDoc.getPage(0);

  const drawField = ({ coord, text }) => {
    const value = sanitizePdfText(text).toUpperCase();
    if (!value || !coord) return;
    let size = 10;
    if (coord.maxWidth) {
      while (size > 5 && font.widthOfTextAtSize(value, size) > coord.maxWidth) {
        size -= 0.5;
      }
    }
    page.drawText(value, { x: coord.x, y: coord.y, size, font });
  };

  template.pdfFields(view || {}, physicianName).forEach(drawField);

  const pageWidth = page.getWidth();
  const pageHeight = page.getHeight();
  for (const mark of safeMarks) {
    const xPos = pageWidth * (mark.x / 100);
    const yPos = pageHeight * (1 - mark.y / 100);
    if (mark.text) {
      page.drawText(mark.text.toUpperCase(), { x: xPos, y: yPos - 3, size: 10, font });
    } else {
      page.drawText("X", { x: xPos - 4, y: yPos - 4, size: 14, font });
    }
  }

  return pdfDoc.save();
}

/**
 * Generates and merges multiple official imaging forms (e.g. all 3: Solicitud + Encuesta + Consentimiento)
 * into a single multi-page PDF ready to print in one dialog.
 */
export async function mergeImagingPdfs({
  pdfLib,
  docIds = IMAGING_DOC_ORDER,
  buffersByDocId,
  view,
  physician = "",
  marksByDoc = {},
}) {
  if (!pdfLib || !pdfLib.PDFDocument) {
    throw new Error("pdf-lib no está disponible para combinar formularios PDF.");
  }
  const merged = await pdfLib.PDFDocument.create();
  for (const docId of docIds) {
    const template = IMAGING_DOCUMENTS[docId];
    const buffer = buffersByDocId?.[docId];
    if (!template || !buffer) continue;
    const filledBytes = await fillImagingPdf({
      pdfLib,
      template,
      templateBytes: buffer,
      view,
      physician,
      marks: marksByDoc[docId] || [],
    });
    const partDoc = await pdfLib.PDFDocument.load(filledBytes);
    const copied = await merged.copyPages(partDoc, partDoc.getPageIndices());
    for (const p of copied) merged.addPage(p);
  }
  return merged.save();
}

/**
 * Adds a standard PDF Named Print OpenAction (`<< /Type /Action /S /Named /N /Print >>`)
 * to an ephemeral print copy so Chromium/Opera full-tab PDF viewers can trigger the
 * print dialog automatically without modifying the original downloadable PDF.
 *
 * @param {{ pdfLib: any, pdfBytes: ArrayBuffer | Uint8Array }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function addAutoPrintActionToPdf({ pdfLib, pdfBytes }) {
  if (!pdfLib?.PDFDocument || !pdfBytes) {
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
