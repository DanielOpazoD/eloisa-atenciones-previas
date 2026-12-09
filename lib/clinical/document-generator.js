import {
  cleanText,
  formatRut,
  getPrimaryDiagnosisLabel,
  isLikelyRutQuery,
  normalizeRut,
  stripAccents,
  toArray,
} from "./formatters.js";
import { calculateCurrentAge, formatDateCL, toIsoBirthDate } from "./orders-common.js";
import {
  buildSimplifiedPrescriptionText,
  extractAttentionPlan,
  getCleanIndicationsAndControls,
} from "./prescriptions.js";

/** @type {Record<string, { title: string, fields: Array<{ key: string, label: string, rows: number }> }>} */
export const GENERATED_DOCUMENTS = {
  orden_externa: {
    title: "Orden externa",
    fields: [
      { key: "solicitud", label: "Exámenes o procedimientos", rows: 4 },
      { key: "indicacion", label: "Indicación clínica", rows: 3 },
      { key: "observaciones", label: "Observaciones", rows: 2 },
    ],
  },
  receta_externa: {
    title: "Receta externa",
    fields: [{ key: "prescripcion", label: "Rp.", rows: 7 }],
  },
  informe_medico: {
    title: "Informe médico",
    fields: [
      { key: "historia", label: "Historia clínica", rows: 4 },
      { key: "examen", label: "Examen y resultados", rows: 4 },
      { key: "diagnostico", label: "Diagnóstico", rows: 3 },
      { key: "plan", label: "Plan", rows: 4 },
    ],
  },
};

/** @type {Record<string, { key: string, label: string, cssSize: string, widthMm: number, heightMm: number, marginMm: number }>} */
export const DOCUMENT_PAGE_SIZES = {
  a4: {
    key: "a4",
    label: "A4",
    cssSize: "A4",
    widthMm: 210,
    heightMm: 297,
    marginMm: 16,
  },
  letter: {
    key: "letter",
    label: "Carta",
    cssSize: "letter",
    widthMm: 215.9,
    heightMm: 279.4,
    marginMm: 16,
  },
};

export const DOCUMENT_IMAGE_PLACEMENT = {
  signature: { x: 86, y: 64, width: 46 },
  stamp: { x: 8, y: 30, width: 37 },
};

const MAX_SECTION_LABEL_LEN = 120;
const MAX_SECTION_VALUE_LEN = 8000;
const MAX_PATIENT_NAME_LEN = 160;
const MAX_PROFESSIONAL_SUBTITLE_LEN = 160;

/**
 * @param {string | null | undefined} pageSize
 */
export function resolveDocumentPageSize(pageSize) {
  return pageSize && Object.hasOwn(DOCUMENT_PAGE_SIZES, pageSize)
    ? DOCUMENT_PAGE_SIZES[pageSize]
    : DOCUMENT_PAGE_SIZES.a4;
}

/**
 * @typedef {{
 *   id?: unknown,
 *   idUsuario?: unknown,
 *   patientName?: unknown,
 *   rutFormatted?: unknown,
 *   rutRaw?: unknown,
 *   birthDateRaw?: unknown,
 *   birthDateDisplay?: unknown,
 * }} DocumentAttentionInput
 * @typedef {{ dataUrl?: string, kind?: string, neutral?: boolean }} DocumentSigningAssetInput
 * @typedef {{ x?: number, y?: number, width?: number }} DocumentImageBoxInput
 * @typedef {{
 *   signature?: DocumentImageBoxInput | null,
 *   stamp?: DocumentImageBoxInput | null,
 * }} DocumentImagePlacementInput
 */

/** @param {DocumentAttentionInput | null | undefined} attention */
export function getDocumentPatient(attention) {
  const attentionId = Number(attention?.id);
  const patientId = Number(attention?.idUsuario) || 0;
  const name = cleanText(attention?.patientName);
  const runSource = cleanText(attention?.rutFormatted) || cleanText(attention?.rutRaw);
  const run = isLikelyRutQuery(runSource) ? formatRut(runSource) : "";
  if (!Number.isSafeInteger(attentionId) || !attentionId || !name || !(patientId > 0 || run)) {
    return null;
  }
  return {
    attentionId,
    patientId,
    name,
    run,
    birthDate: toIsoBirthDate(attention?.birthDateRaw || attention?.birthDateDisplay),
  };
}

/**
 * Returns the visual patient name for display/printing without ever altering the
 * canonical Eloísa identity record used by `matchesDocumentAttention`.
 * @param {{ name?: string } | null} patient
 * @param {string | null | undefined} [patientNameOverride]
 */
export function resolveDocumentPatientName(patient, patientNameOverride) {
  const override = cleanText(patientNameOverride).slice(0, MAX_PATIENT_NAME_LEN);
  if (override) return override;
  return cleanText(patient?.name).slice(0, MAX_PATIENT_NAME_LEN);
}

/** @param {ReturnType<typeof getDocumentPatient>} patient @param {DocumentAttentionInput | null | undefined} attention */
export function matchesDocumentAttention(patient, attention) {
  const current = getDocumentPatient(attention);
  if (!patient || !current || patient.attentionId !== current.attentionId) return false;
  const bothHaveId = patient.patientId > 0 && current.patientId > 0;
  const bothHaveRun = Boolean(patient.run && current.run);
  if (bothHaveId && patient.patientId !== current.patientId) return false;
  if (bothHaveRun && normalizeRut(patient.run) !== normalizeRut(current.run)) return false;
  return bothHaveId || bothHaveRun;
}

/** @param {{ rutRaw?: string, name?: string } | null} patient */
export function getScreenPatientKey(patient) {
  const run = normalizeRut(patient?.rutRaw);
  if (run) return "run:" + run;
  const name = cleanText(patient?.name).toLocaleLowerCase("es-CL");
  return name ? "name:" + name : "";
}

/** @param {DocumentSigningAssetInput | null | undefined} asset @param {string} kind @param {string} variant */
export function isDocumentImageAllowed(asset, kind, variant) {
  return Boolean(
    asset &&
      asset.kind === kind &&
      /^data:image\/(?:png|jpeg);base64,[a-z0-9+/]+={0,2}$/i.test(asset.dataUrl || "") &&
      (kind !== "stamp" || variant !== "neutral" || asset.neutral === true)
  );
}

/** @param {string | null | undefined} url */
export function isEmbeddedDocumentLogo(url) {
  const value = String(url || "");
  return (
    /^data:image\/svg\+xml;charset=utf-8,%3C/i.test(value) ||
    /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(value)
  );
}

/** @param {unknown} value @param {number} min @param {number} max @param {number} fallback */
function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

/** @param {unknown} value @returns {Record<string, unknown> | null} */
function asPlacementRecord(value) {
  return value && typeof value === "object" ? /** @type {Record<string, unknown>} */ (value) : null;
}

/**
 * Normalizes signature & stamp placement coordinates to safe bounds.
 * @param {unknown} [placement]
 */
export function normalizeImagePlacement(placement) {
  const root = asPlacementRecord(placement);
  const sig = asPlacementRecord(root?.signature);
  const stp = asPlacementRecord(root?.stamp);
  return {
    signature: {
      x: Math.round(clampNumber(sig?.x, 0, 100, DOCUMENT_IMAGE_PLACEMENT.signature.x)),
      y: Math.round(clampNumber(sig?.y, 0, 100, DOCUMENT_IMAGE_PLACEMENT.signature.y)),
      width: Math.round(
        clampNumber(sig?.width, 18, 75, DOCUMENT_IMAGE_PLACEMENT.signature.width)
      ),
    },
    stamp: {
      x: Math.round(clampNumber(stp?.x, 0, 100, DOCUMENT_IMAGE_PLACEMENT.stamp.x)),
      y: Math.round(clampNumber(stp?.y, 0, 100, DOCUMENT_IMAGE_PLACEMENT.stamp.y)),
      width: Math.round(
        clampNumber(stp?.width, 18, 75, DOCUMENT_IMAGE_PLACEMENT.stamp.width)
      ),
    },
  };
}

/**
 * Computes exact CSS percentage geometry shared by both the live editable sheet
 * and the printable HTML snapshot so screen and print stay 1:1 aligned.
 * @param {{ x?: number, y?: number, width?: number } | null | undefined} placement
 * @param {"signature" | "stamp"} kind
 */
export function computePlacedImageBox(placement, kind) {
  const defaults = DOCUMENT_IMAGE_PLACEMENT[kind];
  const width = clampNumber(placement?.width, 18, 75, defaults.width);
  const left = (clampNumber(placement?.x, 0, 100, defaults.x) * (100 - width)) / 100;
  const top = clampNumber(placement?.y, 0, 100, defaults.y) * 0.35;
  return { width, left, top };
}

/**
 * Builds the default mutable sections list for one of the three document templates.
 * @param {string} type
 * @returns {Array<{ id: string, key: string, label: string, value: string, rows: number }>}
 */
export function createDefaultDocumentSections(type) {
  const template = Object.hasOwn(GENERATED_DOCUMENTS, type) ? GENERATED_DOCUMENTS[type] : null;
  if (!template) return [];
  return template.fields.map((field) => ({
    id: `${type}:${field.key}`,
    key: field.key,
    label: field.label,
    value: "",
    rows: field.rows,
  }));
}

/**
 * Resolves sections from either explicit mutable `sections` or legacy `fields` map.
 * @param {string} type
 * @param {Array<{ id?: string, key?: string, label?: string, value?: string }> | null | undefined} [sections]
 * @param {Record<string, string> | null | undefined} [fields]
 */
function normalizeDocumentSections(type, sections, fields) {
  if (Array.isArray(sections)) {
    return sections.map((section, index) => ({
      id: cleanText(section?.id) || `section-${index + 1}`,
      key: cleanText(section?.key),
      label: cleanText(section?.label).slice(0, MAX_SECTION_LABEL_LEN),
      value: String(section?.value ?? "").slice(0, MAX_SECTION_VALUE_LEN),
    }));
  }
  const template = Object.hasOwn(GENERATED_DOCUMENTS, type) ? GENERATED_DOCUMENTS[type] : null;
  if (!template) return [];
  const map = fields || {};
  return template.fields.map((field) => ({
    id: `${type}:${field.key}`,
    key: field.key,
    label: field.label,
    value: String(map[field.key] ?? "").slice(0, MAX_SECTION_VALUE_LEN),
  }));
}

/**
 * Omits empty sections on print when at least one section has content so blank
 * headings never clutter the printed sheet; keeps all sections if printing a blank sheet.
 * @param {Array<{ id?: string, key?: string, label: string, value: string }>} sections
 */
export function resolvePrintableSections(sections) {
  const list = Array.isArray(sections) ? sections : [];
  const populated = list.filter((section) => String(section?.value || "").trim().length > 0);
  if (populated.length > 0) return populated;
  return list.filter((section) => cleanText(section?.label).length > 0);
}

/**
 * Appends a clinical snippet to existing section text without overwriting what
 * the clinician already wrote, avoiding exact duplicate inserts.
 * @param {string | null | undefined} existing
 * @param {string | null | undefined} snippet
 */
export function appendSnippetToText(existing, snippet) {
  const current = String(existing ?? "").trimEnd();
  const addition = String(snippet ?? "").trim();
  if (!addition) return current;
  if (!current.trim()) return addition;
  const normCurrent = stripAccents(current);
  const normAddition = stripAccents(addition);
  if (normAddition && normCurrent.includes(normAddition)) return current;
  return `${current}\n\n${addition}`;
}

/**
 * Extracts structured, 1-click clinical prefill snippets from the currently open
 * Eloísa attention so clinicians can pull diagnoses, evolution, plan, or active
 * prescriptions into the live document sheet without retyping.
 * @param {import("./types.js").Attention | null | undefined} attention
 * @returns {Array<{ key: string, label: string, preferredSectionKeys: string[], fallbackTitle: string, text: string }>}
 */
export function extractDocumentPrefillSnippets(attention) {
  if (!attention) return [];
  const snippets = [];

  const diagLabels = [];
  const seenDiag = new Set();
  for (const dx of toArray(attention.diagnosticos)) {
    const label = getPrimaryDiagnosisLabel(dx);
    if (!label) continue;
    const norm = stripAccents(label);
    if (seenDiag.has(norm)) continue;
    seenDiag.add(norm);
    diagLabels.push(label);
  }
  if (diagLabels.length > 0) {
    snippets.push({
      key: "diagnosticos",
      label: "Diagnósticos",
      preferredSectionKeys: ["diagnostico", "indicacion"],
      fallbackTitle: "Diagnóstico",
      text: diagLabels.length === 1 ? diagLabels[0] : diagLabels.map((d) => `- ${d}`).join("\n"),
    });
  }

  const anamBlocks = [];
  for (const entry of toArray(attention.anamnesis)) {
    const parts = [];
    const motivo = cleanText(entry?.motivo);
    const historia = String(entry?.historia ?? "").trim();
    if (motivo) parts.push(`Motivo de consulta: ${motivo}`);
    if (historia) parts.push(historia);
    if (parts.length > 0) anamBlocks.push(parts.join("\n"));
  }
  if (anamBlocks.length > 0) {
    snippets.push({
      key: "anamnesis",
      label: "Evolución",
      preferredSectionKeys: ["historia", "indicacion"],
      fallbackTitle: "Historia clínica",
      text: anamBlocks.join("\n\n"),
    });
  }

  const planParts = [];
  const seenPlan = new Set();
  const extractedPlan = extractAttentionPlan(attention);
  if (extractedPlan) {
    seenPlan.add(stripAccents(extractedPlan));
    planParts.push(extractedPlan);
  }
  for (const item of getCleanIndicationsAndControls(attention)) {
    const line = [cleanText(item?.main), cleanText(item?.sub) ? `(${cleanText(item.sub)})` : ""]
      .filter(Boolean)
      .join(" ");
    if (!line) continue;
    const norm = stripAccents(line);
    if (seenPlan.has(norm)) continue;
    seenPlan.add(norm);
    planParts.push(`- ${line}`);
  }
  if (planParts.length > 0) {
    snippets.push({
      key: "indicaciones",
      label: "Indicaciones / Plan",
      preferredSectionKeys: ["plan", "observaciones", "indicacion"],
      fallbackTitle: "Plan",
      text: planParts.join("\n"),
    });
  }

  const rxText = buildSimplifiedPrescriptionText(attention, { mode: "list" });
  if (rxText) {
    snippets.push({
      key: "recetas",
      label: "Recetas",
      preferredSectionKeys: ["prescripcion", "plan"],
      fallbackTitle: "Rp.",
      text: rxText,
    });
  }

  return snippets;
}

/** @type {Record<string, string>} */
const ESCAPED = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (/** @type {unknown} */ value) => String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPED[char]);

/** @param {{ cssSize: string, widthMm: number, marginMm: number }} pageSpec */
function buildSheetStyle(pageSpec) {
  return [
    `@page{size:${pageSpec.cssSize};margin:${pageSpec.marginMm}mm}`,
    "*{box-sizing:border-box}",
    "html{background:#edf0f2;color:#18212b;font:11pt/1.48 Arial,Helvetica,sans-serif}",
    "body{margin:0}",
    `main{max-inline-size:${pageSpec.widthMm}mm;min-block-size:calc(100vh - 2rem);margin:1rem auto;padding:clamp(0.9rem,5vw,${pageSpec.marginMm}mm);background:white;overflow-wrap:anywhere}`,
    "h1,h2,p,dl,dt,dd{margin:0}",
    ".paper-header{display:flex;align-items:center;justify-content:space-between;gap:0.8rem;border-block-end:1px solid #596672;padding-block-end:0.65rem;min-block-size:16mm;break-inside:avoid}",
    ".paper-header p{font-size:9.5pt}.paper-header strong{display:block;font-size:13pt}",
    ".paper-logo{display:block;inline-size:15mm;block-size:15mm;object-fit:contain;flex:none;margin-inline-start:auto}",
    "h1{margin:1rem 0 0.8rem;text-align:center;font-size:15pt;line-height:1.25;break-after:avoid}",
    ".patient{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,9rem),1fr));gap:0.38rem 0.7rem;border-block:1px solid #c3cbd2;padding-block:0.55rem;margin-block-end:1.05rem;font-size:10.5pt;break-inside:avoid}",
    ".patient div:first-child{grid-column:1 / -1}dt{font-weight:700}dd{min-block-size:1.35em}",
    ".clinical-section{margin-block-end:0.85rem}",
    ".clinical-section h2{font-size:11pt;line-height:1.3;margin-block-end:0.22rem;break-after:avoid}",
    ".clinical-section p{white-space:pre-wrap;min-block-size:1.35em;orphans:2;widows:2}",
    ".signoff{inline-size:min(100%,86mm);margin:1.6rem 0 0 auto;text-align:center;break-inside:avoid}",
    ".signoff p{font-size:10.5pt}.signoff .professional{border-block-start:1px solid #596672;padding-block-start:0.32rem}",
    ".signoff .professional-subtitle{font-size:9.5pt;color:#41505e;margin-block-start:0.12rem}",
    ".signoff .issue-date{margin-block-start:0.22rem}",
    ".signing-images{position:relative;block-size:25mm}",
    ".signing-images img{position:absolute;display:block;block-size:65%;object-fit:contain}",
    "@media screen and (max-width:520px){main{margin:0;min-block-size:100vh}}",
    "@media print{html,body{background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}main{min-block-size:0;max-inline-size:none;margin:0;padding:0}}",
  ].join("\n");
}

/** @param {DocumentSigningAssetInput | null | undefined} asset @param {DocumentImageBoxInput | null | undefined} placement @param {"signature" | "stamp"} kind @param {string} variant */
function placedImage(asset, placement, kind, variant) {
  if (!asset || !isDocumentImageAllowed(asset, kind, variant)) return "";
  const { width, left, top } = computePlacedImageBox(placement, kind);
  const alt = kind === "signature" ? "Firma" : "Timbre";
  return (
    '<img alt="' +
    alt +
    '" src="' +
    escape(asset.dataUrl) +
    '" style="inline-size:' +
    width +
    "%;inset-inline-start:" +
    left +
    "%;inset-block-start:" +
    top +
    '%">'
  );
}

/**
 * Produces one self-contained, script-free snapshot for clean printing (A4 or Carta).
 * @param {{
 *   type: string,
 *   variant: "hhr" | "neutral",
 *   pageSize?: "a4" | "letter",
 *   patient: NonNullable<ReturnType<typeof getDocumentPatient>>,
 *   patientNameOverride?: string,
 *   sections?: Array<{ id?: string, key?: string, label?: string, value?: string }>,
 *   fields?: Record<string, string>,
 *   professional: string,
 *   professionalSubtitle?: string,
 *   date: string,
 *   logoUrl: string,
 *   signature?: DocumentSigningAssetInput | null,
 *   stamp?: DocumentSigningAssetInput | null,
 *   placement?: DocumentImagePlacementInput | null,
 * }} document
 */
export function buildGeneratedDocumentHtml(document) {
  const {
    type,
    variant,
    pageSize = "a4",
    patient,
    patientNameOverride = "",
    sections,
    fields,
    professional,
    professionalSubtitle = "",
    date,
    logoUrl,
    signature,
    stamp,
    placement,
  } = document;
  const template = GENERATED_DOCUMENTS[type];
  if (!Object.hasOwn(GENERATED_DOCUMENTS, type) || (variant !== "hhr" && variant !== "neutral")) {
    throw new Error("Selecciona un tipo y una versión de documento válidos.");
  }
  if (!isEmbeddedDocumentLogo(logoUrl)) {
    throw new Error("El logotipo del encabezado no está disponible.");
  }

  const pageSpec = resolveDocumentPageSize(pageSize);
  const institutional = variant === "hhr";
  const institution = institutional
    ? "<p>Servicio de Salud Metropolitano Oriente<strong>Hospital Hanga Roa</strong></p>"
    : "";
  const logoAlt = institutional ? "Hospital Hanga Roa" : "Tangata Manu";
  const age =
    date && patient.birthDate
      ? calculateCurrentAge(patient.birthDate, "", new Date(date + "T12:00:00"))
      : "";
  const displayName = resolveDocumentPatientName(patient, patientNameOverride);
  const patientFields = [
    ["Nombre", displayName],
    ["RUN", patient.run],
    ["Fecha de nacimiento", formatDateCL(patient.birthDate)],
    ["Edad", age],
  ].map(([label, value]) => "<div><dt>" + label + "</dt><dd>" + escape(value) + "</dd></div>");

  const resolvedSections = resolvePrintableSections(normalizeDocumentSections(type, sections, fields));
  const sectionMarkup = resolvedSections.map(({ label, value }) => {
    const heading = label ? "<h2>" + escape(label) + "</h2>" : "";
    return '<section class="clinical-section">' + heading + "<p>" + escape(value.trim()) + "</p></section>";
  });

  const normalizedPlacement = normalizeImagePlacement(placement);
  const images =
    placedImage(stamp, normalizedPlacement.stamp, "stamp", variant) +
    placedImage(signature, normalizedPlacement.signature, "signature", variant);
  const subtitle = cleanText(professionalSubtitle).slice(0, MAX_PROFESSIONAL_SUBTITLE_LEN);
  const subtitleMarkup = subtitle
    ? '<p class="professional-subtitle">' + escape(subtitle) + "</p>"
    : "";

  return [
    '<!doctype html><html lang="es-CL"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
    "<title>" + escape(template.title) + "</title><style>" + buildSheetStyle(pageSpec) + "</style></head>",
    '<body><main><header class="paper-header">' + institution,
    '<img class="paper-logo" alt="' + logoAlt + '" src="' + escape(logoUrl) + '"></header>',
    "<h1>" + escape(template.title.toLocaleUpperCase("es-CL")) + "</h1>",
    '<dl class="patient" aria-label="Identificación del paciente">' + patientFields.join("") + "</dl>",
    sectionMarkup.join(""),
    '<footer class="signoff"><div class="signing-images">' + images + "</div>",
    '<p class="professional"><strong>' + escape(professional) + "</strong></p>",
    subtitleMarkup,
    '<p class="issue-date">Fecha de emisión: ' + escape(formatDateCL(date)) + "</p></footer>",
    "</main></body></html>",
  ].join("\n");
}
