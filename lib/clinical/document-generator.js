import { cleanText, formatRut, isLikelyRutQuery, normalizeRut } from "./formatters.js";
import { calculateCurrentAge, formatDateCL, toIsoBirthDate } from "./orders-common.js";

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

export const DOCUMENT_IMAGE_PLACEMENT = {
  signature: { x: 86, y: 64, width: 46 },
  stamp: { x: 8, y: 30, width: 37 },
};

/** @param {any} attention */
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

/** @param {ReturnType<typeof getDocumentPatient>} patient @param {any} attention */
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

/** @param {{ dataUrl?: string, kind?: string, neutral?: boolean } | null} asset */
export function isDocumentImageAllowed(asset, kind, variant) {
  return Boolean(
    asset &&
      asset.kind === kind &&
      /^data:image\/(?:png|jpeg);base64,[a-z0-9+/]+={0,2}$/i.test(asset.dataUrl || "") &&
      (kind !== "stamp" || variant !== "neutral" || asset.neutral === true)
  );
}

export function isEmbeddedDocumentLogo(url) {
  return /^data:image\/svg\+xml;charset=utf-8,%3C/i.test(url);
}

const ESCAPED = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ESCAPED[char]);

const SHEET_STYLE = [
  "@page{size:A4;margin:16mm}",
  "*{box-sizing:border-box}",
  "html{background:#edf0f2;color:#18212b;font:11pt/1.48 Arial,Helvetica,sans-serif}",
  "body{margin:0}",
  "main{max-inline-size:210mm;min-block-size:calc(100vh - 2rem);margin:1rem auto;padding:clamp(0.9rem,5vw,16mm);background:white;overflow-wrap:anywhere}",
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
  ".signing-images{position:relative;block-size:25mm}",
  ".signing-images img{position:absolute;display:block;block-size:65%;object-fit:contain}",
  "@media screen and (max-width:520px){main{margin:0;min-block-size:100vh}}",
  "@media print{html,body{background:white;-webkit-print-color-adjust:exact;print-color-adjust:exact}main{min-block-size:0;max-inline-size:none;margin:0;padding:0}}",
].join("\n");

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function placedImage(asset, placement, kind, variant) {
  if (!isDocumentImageAllowed(asset, kind, variant)) return "";
  const defaults = DOCUMENT_IMAGE_PLACEMENT[kind];
  const width = clampNumber(placement?.width, 18, 75, defaults.width);
  const left = clampNumber(placement?.x, 0, 100, defaults.x) * (100 - width) / 100;
  const top = clampNumber(placement?.y, 0, 100, defaults.y) * 0.35;
  const alt = kind === "signature" ? "Firma" : "Timbre";
  return '<img alt="' + alt + '" src="' + escape(asset.dataUrl) + '" style="inline-size:' +
    width + '%;inset-inline-start:' + left + '%;inset-block-start:' + top + '%">';
}

/**
 * Produces one self-contained, script-free snapshot for preview and printing.
 * @param {{
 *   type: string, variant: "hhr" | "neutral", patient: NonNullable<ReturnType<typeof getDocumentPatient>>,
 *   fields: Record<string,string>, professional: string, date: string, logoUrl: string,
 *   signature?: any, stamp?: any, placement?: any,
 * }} document
 */
export function buildGeneratedDocumentHtml(document) {
  const { type, variant, patient, fields, professional, date, logoUrl, signature, stamp, placement } =
    document;
  const template = GENERATED_DOCUMENTS[type];
  if (!Object.hasOwn(GENERATED_DOCUMENTS, type) || (variant !== "hhr" && variant !== "neutral")) {
    throw new Error("Selecciona un tipo y una versión de documento válidos.");
  }
  if (!isEmbeddedDocumentLogo(logoUrl)) {
    throw new Error("El logotipo del encabezado no está disponible.");
  }

  const institutional = variant === "hhr";
  const institution = institutional
    ? "<p>Servicio de Salud Metropolitano Oriente<strong>Hospital Hanga Roa</strong></p>"
    : "";
  const logoAlt = institutional ? "Hospital Hanga Roa" : "Moái";
  const age = date && patient.birthDate
    ? calculateCurrentAge(patient.birthDate, "", new Date(date + "T12:00:00"))
    : "";
  const patientFields = [
    ["Nombre", patient.name],
    ["RUN", patient.run],
    ["Fecha de nacimiento", formatDateCL(patient.birthDate)],
    ["Edad", age],
  ].map(([label, value]) => "<div><dt>" + label + "</dt><dd>" + escape(value) + "</dd></div>");
  const sections = template.fields.map(({ key, label }) =>
    '<section class="clinical-section"><h2>' + escape(label) + "</h2><p>" +
      escape(fields[key]?.trim()) + "</p></section>"
  );
  const images = placedImage(stamp, placement?.stamp, "stamp", variant) +
    placedImage(signature, placement?.signature, "signature", variant);

  return [
    '<!doctype html><html lang="es-CL"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">',
    "<title>" + escape(template.title) + "</title><style>" + SHEET_STYLE + "</style></head>",
    '<body><main><header class="paper-header">' + institution,
    '<img class="paper-logo" alt="' + logoAlt + '" src="' + escape(logoUrl) + '"></header>',
    "<h1>" + escape(template.title.toLocaleUpperCase("es-CL")) + "</h1>",
    '<dl class="patient" aria-label="Identificación del paciente">' + patientFields.join("") + "</dl>",
    sections.join(""),
    '<footer class="signoff"><div class="signing-images">' + images + "</div>",
    '<p class="professional"><strong>' + escape(professional) + "</strong></p>",
    "<p>Fecha de emisión: " + escape(formatDateCL(date)) + "</p></footer>",
    "</main></body></html>",
  ].join("\n");
}
