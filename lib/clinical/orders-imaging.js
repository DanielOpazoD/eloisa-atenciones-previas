/**
 * Pure domain logic for Hospital Hanga Roa Imaging Orders (3 official forms):
 * - Solicitud de Imagenología
 * - Encuesta Medio Contraste
 * - Consentimiento Informado
 * Calibrated screen % overlays and pdf-lib coordinate filling + 3-in-1 merging.
 */
import { isPlainRecord } from "./coercion.js";
import { cleanText, toArray } from "./formatters.js";
import {
  splitPatientName,
  formatDateCL,
  todayCL,
  calculateCurrentAge,
  sanitizePdfText,
} from "./orders-common.js";
import {
  ORDER_SIGNING_MAX_HEIGHT_PCT,
  computeOrderSigningPdfRect,
  decodeSigningImageDataUrl,
  normalizeOrderSigningDocId,
} from "./order-signing.js";

/**
 * @typedef {{
 *   name?: unknown,
 *   run?: unknown,
 *   birthDate?: string,
 *   fallbackAge?: string,
 *   diagnosis?: unknown,
 * }} ImagingPatientInput
 * @typedef {{
 *   nombres: string,
 *   primerApellido: string,
 *   segundoApellido: string,
 *   rut: string,
 *   edad: string,
 *   nacimiento: string,
 *   diagnostico: string,
 *   hoy: string,
 * }} ImagingPatientView
 * @typedef {{ x: number, y: number, maxWidth: number }} ImagingPdfCoord
 * @typedef {{ text: string, left: string, top: string, bold?: boolean, small?: boolean }} ImagingOverlaySpec
 * @typedef {{ coord: ImagingPdfCoord, text: string | undefined }} ImagingPdfFieldSpec
 * @typedef {{
 *   id: string,
 *   title: string,
 *   tabLabel: string,
 *   filePrefix: string,
 *   image: string,
 *   pdf: string,
 *   aspectRatio: string,
 *   coords: Readonly<Record<string, ImagingPdfCoord>>,
 *   overlays: (view: ImagingPatientView, physician: string) => ImagingOverlaySpec[],
 *   pdfFields: (view: Partial<ImagingPatientView>, physician: string) => ImagingPdfFieldSpec[],
 * }} ImagingDocumentTemplate
 * @typedef {{
 *   widthOfTextAtSize: (text: string, size: number) => number,
 * }} ImagingPdfFontLike
 * @typedef {{ width: number, height: number }} ImagingPdfImageLike
 * @typedef {{
 *   getWidth: () => number,
 *   getHeight: () => number,
 *   drawText: (text: string, opts: { x: number, y: number, size: number, font: ImagingPdfFontLike }) => void,
 *   drawImage: (img: ImagingPdfImageLike, rect: { x: number, y: number, width: number, height: number }) => void,
 * }} ImagingPdfPageLike
 * @typedef {{
 *   embedFont: (fontName: unknown) => Promise<ImagingPdfFontLike>,
 *   embedJpg: (bytes: Uint8Array) => Promise<ImagingPdfImageLike>,
 *   embedPng: (bytes: Uint8Array) => Promise<ImagingPdfImageLike>,
 *   getPage: (index: number) => ImagingPdfPageLike,
 *   getPageIndices: () => number[],
 *   copyPages: (doc: ImagingPdfDocumentLike, indices: number[]) => Promise<ImagingPdfPageLike[]>,
 *   addPage: (page: ImagingPdfPageLike) => void,
 *   save: () => Promise<Uint8Array>,
 * }} ImagingPdfDocumentLike
 * @typedef {{
 *   PDFDocument: {
 *     load: (bytes: ArrayBuffer | Uint8Array) => Promise<ImagingPdfDocumentLike>,
 *     create: () => Promise<ImagingPdfDocumentLike>,
 *   },
 *   StandardFonts: { Helvetica: unknown },
 * }} ImagingPdfLibLike
 */

/** @param {unknown} value @returns {value is ImagingPdfLibLike} */
function isImagingPdfLib(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    "PDFDocument" in value &&
    Boolean(/** @type {{ PDFDocument?: unknown }} */ (value).PDFDocument)
  );
}

/**
 * Normalized field view for the 3 official imaging forms (strictly omits middle names).
 * @param {ImagingPatientInput | null | undefined} patient
 * @param {Date} [now]
 * @returns {ImagingPatientView}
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

const SOLICITUD_FIELD_COORDS = Object.freeze({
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

const ENCUESTA_FIELD_COORDS = Object.freeze({
  nombres: { x: 99.57, y: 646.73, maxWidth: 50.58 },
  primerApellido: { x: 166.44, y: 646.73, maxWidth: 69.16 },
  segundoApellido: { x: 255.46, y: 646.73, maxWidth: 66.01 },
  edad: { x: 359.08, y: 646.73, maxWidth: 52.39 },
  rut: { x: 423.13, y: 646.73, maxWidth: 135.01 },
  fechaNacimiento: { x: 164.95, y: 586.44, maxWidth: 88.68 },
  diagnostico: { x: 112.31, y: 486.26, maxWidth: 206.24 },
  medicoTratante: { x: 409.0, y: 615.4, maxWidth: 150.02 },
});

const CONSENTIMIENTO_FIELD_COORDS = Object.freeze({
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

/** @type {Readonly<Record<string, ImagingDocumentTemplate>>} */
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
    overlays: (/** @type {ImagingPatientView} */ view, /** @type {string} */ physician) => [
      { text: view.nombres, left: "19.21%", top: "16.87%" },
      { text: view.primerApellido, left: "32.86%", top: "16.87%" },
      { text: view.segundoApellido, left: "45.01%", top: "16.87%" },
      { text: view.rut, left: "9.88%", top: "18.38%" },
      { text: view.edad, left: "37.54%", top: "18.38%" },
      { text: view.nacimiento, left: "77.28%", top: "18.38%" },
      { text: view.diagnostico, left: "21.51%", top: "20.24%", bold: true },
      { text: view.hoy, left: "22.72%", top: "14.71%" },
      { text: physician, left: "51.47%", top: "87.35%", bold: true },
    ],
    pdfFields: (/** @type {Partial<ImagingPatientView>} */ view, /** @type {string} */ physician) => [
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
    overlays: (/** @type {ImagingPatientView} */ view, /** @type {string} */ physician) => [
      { text: view.nombres, left: "16.27%", top: "17.12%" },
      { text: view.primerApellido, left: "27.20%", top: "17.12%" },
      { text: view.segundoApellido, left: "41.74%", top: "17.12%" },
      { text: view.rut, left: "69.14%", top: "17.12%" },
      { text: view.edad, left: "58.67%", top: "17.12%" },
      { text: view.nacimiento, left: "26.95%", top: "24.52%" },
      { text: view.diagnostico, left: "18.35%", top: "37.24%", bold: true },
      { text: physician, left: "66.83%", top: "20.80%", bold: true },
    ],
    pdfFields: (/** @type {Partial<ImagingPatientView>} */ view, /** @type {string} */ physician) => [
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
    overlays: (/** @type {ImagingPatientView} */ view, /** @type {string} */ physician) => [
      { text: view.nombres, left: "31.65%", top: "21.7%", small: true },
      { text: view.primerApellido, left: "48.67%", top: "21.7%", small: true },
      { text: view.segundoApellido, left: "62.72%", top: "21.7%", small: true },
      { text: view.rut, left: "21.99%", top: "24.4%", small: true },
      { text: view.edad, left: "52.79%", top: "24.4%", small: true },
      { text: view.diagnostico, left: "23.98%", top: "27.92%", small: true, bold: true },
      { text: view.hoy, left: "69.81%", top: "16.76%", small: true },
      { text: physician, left: "24.45%", top: "80.07%", small: true, bold: true },
    ],
    pdfFields: (/** @type {Partial<ImagingPatientView>} */ view, /** @type {string} */ physician) => [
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

/** @param {unknown} marks */
function sanitizeImagingMarks(marks) {
  return toArray(marks)
    .slice(0, 80)
    .map((rawMark) => {
      const mark = isPlainRecord(rawMark) ? rawMark : null;
      return {
        x: Number(mark && mark.x),
        y: Number(mark && mark.y),
        text: mark && mark.text ? sanitizePdfText(mark.text).slice(0, 80) : "",
      };
    })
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
 * Embeds validated clinician signature and/or stamp images directly onto an imaging PDF page.
 * @param {{
 *   pdfDoc: ImagingPdfDocumentLike,
 *   page: ImagingPdfPageLike,
 *   docId?: string,
 *   signing?: import("./order-signing.js").OrderSigningPayload | null,
 * }} opts
 */
async function drawOrderSigningOnPdfPage({ pdfDoc, page, docId, signing }) {
  if (!signing || typeof signing !== "object") return;
  const pageWidth = page.getWidth();
  const pageHeight = page.getHeight();
  const safeDocId = normalizeOrderSigningDocId(docId);

  /** @type {readonly ("stamp" | "signature")[]} */
  const order = ["stamp", "signature"];
  for (const kind of order) {
    const item = signing[kind];
    if (!item || typeof item.dataUrl !== "string") continue;
    const decoded = decodeSigningImageDataUrl(item.dataUrl);
    if (!decoded) continue;
    const embedded =
      decoded.format === "jpeg"
        ? await pdfDoc.embedJpg(decoded.bytes)
        : await pdfDoc.embedPng(decoded.bytes);
    const rect = computeOrderSigningPdfRect({
      box: item.placement || {},
      docId: safeDocId,
      kind,
      pageWidth,
      pageHeight,
      imgWidth: embedded.width,
      imgHeight: embedded.height,
      maxHeightPct: ORDER_SIGNING_MAX_HEIGHT_PCT,
    });
    if (!rect) continue;
    page.drawImage(embedded, rect);
  }
}

/**
 * Fills one official imaging PDF template with patient metadata, user-placed marks,
 * and optional clinician signature / stamp images.
 * @param {{
 *   pdfLib: unknown,
 *   template: ImagingDocumentTemplate,
 *   templateBytes: ArrayBuffer | Uint8Array,
 *   view: Partial<ImagingPatientView> | null | undefined,
 *   physician?: string,
 *   marks?: Array<{ x: number, y: number, text?: string }>,
 *   signing?: import("./order-signing.js").OrderSigningPayload | null,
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
  signing = null,
}) {
  if (!isImagingPdfLib(pdfLib)) {
    throw new Error("pdf-lib no está disponible para generar el formulario PDF.");
  }
  const physicianName = sanitizePdfText(physician).slice(0, 120);
  const safeMarks = sanitizeImagingMarks(marks);
  const pdfDoc = await pdfLib.PDFDocument.load(templateBytes);
  const font = await pdfDoc.embedFont(pdfLib.StandardFonts.Helvetica);
  const page = pdfDoc.getPage(0);

  /** @param {ImagingPdfFieldSpec} field */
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

  await drawOrderSigningOnPdfPage({
    pdfDoc,
    page,
    docId: template?.id,
    signing,
  });

  return pdfDoc.save();
}

/**
 * Generates and merges multiple official imaging forms (e.g. all 3: Solicitud + Encuesta + Consentimiento)
 * into a single multi-page PDF ready to print in one dialog.
 * @param {{
 *   pdfLib: unknown,
 *   docIds?: readonly string[],
 *   buffersByDocId: Record<string, ArrayBuffer | Uint8Array>,
 *   view: Partial<ImagingPatientView> | null | undefined,
 *   physician?: string,
 *   marksByDoc?: Record<string, Array<{ x: number, y: number, text?: string }>>,
 *   signingByDoc?: Record<string, import("./order-signing.js").OrderSigningPayload | null>,
 * }} opts
 */
export async function mergeImagingPdfs({
  pdfLib,
  docIds = IMAGING_DOC_ORDER,
  buffersByDocId,
  view,
  physician = "",
  marksByDoc = {},
  signingByDoc = {},
}) {
  if (!isImagingPdfLib(pdfLib)) {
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
      signing: signingByDoc?.[docId] || null,
    });
    const partDoc = await pdfLib.PDFDocument.load(filledBytes);
    const copied = await merged.copyPages(partDoc, partDoc.getPageIndices());
    for (const p of copied) merged.addPage(p);
  }
  return merged.save();
}
