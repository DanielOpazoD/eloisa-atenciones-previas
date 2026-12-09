/**
 * Single source of truth for joining several documents into one PDF:
 * official Eloísa PDFs (recetas, órdenes, interconsultas), SYSLAB / Exalab lab
 * reports, MMRAD reports, scanned images and generated text sections.
 *
 * Pure: receives `pdfLib`; zero DOM, zero network. A part that cannot be read
 * (missing bytes, protected or corrupt PDF, unsupported format) is reported in
 * `skipped` and listed in the index instead of failing the whole bundle.
 */
import { sanitizePdfText } from "./orders-common.js";
import { PDF_PAGE_A4, createPdfTextFlow, stampPdfPageNumbers } from "./pdf-text.js";

/**
 * @typedef {Awaited<ReturnType<typeof createPdfTextFlow>>} PdfTextFlow
 * @typedef {{ width: number, height: number }} PdfMergeImageLike
 * @typedef {import("./pdf-text.js").PdfPageLike & {
 *   drawImage: (image: PdfMergeImageLike, opts: { x: number, y: number, width: number, height: number }) => void,
 * }} PdfMergePageLike
 * @typedef {{
 *   embedFont: (fontName: unknown) => Promise<import("./pdf-text.js").PdfFontLike>,
 *   embedPng: (bytes: Uint8Array | ArrayBuffer) => Promise<PdfMergeImageLike>,
 *   embedJpg: (bytes: Uint8Array | ArrayBuffer) => Promise<PdfMergeImageLike>,
 *   addPage: (page?: PdfMergePageLike) => PdfMergePageLike,
 *   getPages: () => PdfMergePageLike[],
 *   getPageCount: () => number,
 *   getPageIndices: () => number[],
 *   copyPages: (source: PdfMergeDocumentLike, indices: number[]) => Promise<PdfMergePageLike[]>,
 *   setCreator: (creator: string) => void,
 *   save: () => Promise<Uint8Array>,
 * }} PdfMergeDocumentLike
 * @typedef {{
 *   PDFDocument: {
 *     create: () => Promise<PdfMergeDocumentLike>,
 *     load: (bytes: Uint8Array | ArrayBuffer, opts?: { ignoreEncryption?: boolean }) => Promise<PdfMergeDocumentLike>,
 *   },
 *   StandardFonts: { Helvetica: unknown, HelveticaBold: unknown },
 *   rgb: (r: number, g: number, b: number) => unknown,
 * }} PdfMergeLibLike
 * @typedef {{
 *   bytes?: Uint8Array | ArrayBuffer | null,
 *   label?: string,
 *   group?: string,
 *   detail?: string,
 *   error?: string,
 *   write?: ((flow: PdfTextFlow) => void | Promise<void>) | null,
 * }} PdfMergePart
 * @typedef {{ title: string, subtitle?: string, facts?: Array<[string, string]>, notes?: string[] }} PdfMergeCover
 * @typedef {{ part: PdfMergePart, label: string, group: string, kind: "pdf", source: PdfMergeDocumentLike, pages: number }} LoadedPdfMergePart
 * @typedef {{ part: PdfMergePart, label: string, group: string, kind: "jpeg" | "png", bytes: Uint8Array, pages: number }} LoadedImageMergePart
 * @typedef {LoadedPdfMergePart | LoadedImageMergePart} LoadedMergePart
 */

/** @param {unknown} value @returns {value is PdfMergeLibLike} */
function isPdfMergeLib(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    "PDFDocument" in value &&
    Boolean(/** @type {{ PDFDocument?: unknown }} */ (value).PDFDocument)
  );
}

/** @param {unknown} bytes */
function toUint8(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return null;
}

/**
 * Sniffs the real format from magic bytes (attachment extensions and MIME types lie).
 * @param {unknown} input
 * @returns {"pdf" | "jpeg" | "png" | ""}
 */
export function detectBinaryKind(input) {
  const bytes = toUint8(input);
  if (!bytes || bytes.length < 4) return "";
  // `%PDF` may be preceded by a BOM or stray whitespace in scanner output.
  const head = bytes.subarray(0, Math.min(bytes.length, 1024));
  for (let i = 0; i + 3 < head.length; i += 1) {
    if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46) {
      return "pdf";
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  return "";
}

/** @param {{ pdfLib: PdfMergeLibLike, doc: PdfMergeDocumentLike, bytes: Uint8Array, kind: "jpeg" | "png", caption?: string }} opts */
async function addImagePage({ pdfLib, doc, bytes, kind, caption }) {
  const image = kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const margin = 36;
  const captionSpace = caption ? 20 : 0;
  const page = doc.addPage();
  page.setSize(PDF_PAGE_A4.width, PDF_PAGE_A4.height);
  const maxW = PDF_PAGE_A4.width - margin * 2;
  const maxH = PDF_PAGE_A4.height - margin * 2 - captionSpace - 14;
  const scale = Math.min(maxW / image.width, maxH / image.height, 1);
  const width = image.width * scale;
  const height = image.height * scale;
  page.drawImage(image, {
    x: (PDF_PAGE_A4.width - width) / 2,
    y: PDF_PAGE_A4.height - margin - captionSpace - height,
    width,
    height,
  });
  if (caption) {
    const font = await doc.embedFont(pdfLib.StandardFonts.Helvetica);
    page.drawText(sanitizePdfText(caption).slice(0, 110), {
      x: margin,
      y: PDF_PAGE_A4.height - margin - 9,
      size: 9,
      font,
      color: pdfLib.rgb(0.36, 0.41, 0.47),
    });
  }
}

/** @param {{ pdfLib: PdfMergeLibLike, doc: PdfMergeDocumentLike, cover: PdfMergeCover, entries: Array<{ label: string, group: string, detail: string, pages: number }>, skipped: Array<{ label: string, group: string, reason: string }>, firstContentPage: number }} opts */
async function writeFrontMatter({ pdfLib, doc, cover, entries, skipped, firstContentPage }) {
  const flow = await createPdfTextFlow({ pdfLib, doc });
  flow.newPage();
  flow.gap(40);
  flow.title(cover.title);
  if (cover.subtitle) {
    flow.gap(2);
    flow.paragraph(cover.subtitle, { size: 11 });
  }
  flow.gap(10);
  flow.rule();
  for (const [key, value] of cover.facts || []) {
    if (!value) continue;
    flow.row(`${key}: ${value}`, "", { size: 10 });
  }
  for (const line of cover.notes || []) {
    flow.gap(2);
    flow.note(line);
  }

  flow.gap(14);
  flow.heading("Contenido");
  let lastGroup = "";
  let cursor = firstContentPage;
  for (const entry of entries) {
    if (entry.group && entry.group !== lastGroup) {
      flow.label(entry.group);
      lastGroup = entry.group;
    }
    const text = [entry.label, entry.detail].filter(Boolean).join(" · ");
    flow.row(text, `pág. ${cursor}`, { indent: entry.group ? 8 : 0 });
    cursor += entry.pages;
  }
  if (skipped.length) {
    flow.gap(8);
    flow.label("No incluidos en este PDF");
    for (const item of skipped) {
      flow.bullet([item.label, item.reason].filter(Boolean).join(": "), { size: 8.5 });
    }
  }
  return flow.pages.length;
}

/**
 * @param {{
 *   pdfLib: unknown,
 *   parts: PdfMergePart[],
 *   cover?: PdfMergeCover | null,
 *   pageNumbers?: boolean,
 *   footerLabel?: string,
 * }} opts
 * @returns {Promise<{
 *   bytes: Uint8Array,
 *   pageCount: number,
 *   included: Array<{ label: string, group: string, pages: number, startPage: number }>,
 *   skipped: Array<{ label: string, group: string, reason: string }>,
 * }>}
 */
export async function mergePdfParts({ pdfLib, parts, cover = null, pageNumbers = false, footerLabel = "" }) {
  if (!isPdfMergeLib(pdfLib)) {
    throw new Error("pdf-lib no está disponible para unir documentos PDF.");
  }
  const { PDFDocument } = pdfLib;

  /** @type {LoadedMergePart[]} */
  const loaded = [];
  /** @type {Array<{ label: string, group: string, reason: string }>} */
  const skipped = [];

  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part) continue;
    const label = String(part.label || "Documento").trim();
    const group = String(part.group || "").trim();
    const skip = (/** @type {string} */ reason) => skipped.push({ label, group, reason });

    if (typeof part.write === "function") {
      // Generated text section: render once into a scratch document to learn its length.
      try {
        const scratch = await PDFDocument.create();
        const flow = await createPdfTextFlow({ pdfLib, doc: scratch });
        await part.write(flow);
        if (!scratch.getPageCount()) throw new Error("sin páginas");
        loaded.push({ part, label, group, kind: "pdf", source: scratch, pages: scratch.getPageCount() });
      } catch {
        skip("No se pudo generar esta sección");
      }
      continue;
    }

    const bytes = toUint8(part.bytes);
    if (!bytes || !bytes.length) {
      skip(part.error || "No se pudo obtener el documento");
      continue;
    }
    const kind = detectBinaryKind(bytes);
    if (kind === "pdf") {
      try {
        const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
        if (!source.getPageCount()) throw new Error("sin páginas");
        loaded.push({ part, label, group, kind, source, pages: source.getPageCount() });
      } catch {
        skip("PDF ilegible o protegido");
      }
    } else if (kind === "jpeg" || kind === "png") {
      loaded.push({ part, label, group, kind, bytes, pages: 1 });
    } else {
      skip("Formato no compatible para unir (solo PDF, JPG o PNG)");
    }
  }

  if (!loaded.length) {
    const reason = skipped[0]?.reason ? ` (${skipped[0].reason})` : "";
    throw new Error(`No hay documentos válidos para unir${reason}.`);
  }

  const merged = await PDFDocument.create();
  merged.setCreator("Atenciones previas Eloísa");

  let frontPages = 0;
  if (cover) {
    const entries = loaded.map((item) => ({
      label: item.label,
      group: item.group,
      detail: String(item.part.detail || ""),
      pages: item.pages,
    }));
    // Pass 1 (scratch) only measures how many pages the cover and index need,
    // so pass 2 can print final page numbers.
    const scratch = await PDFDocument.create();
    frontPages = await writeFrontMatter({
      pdfLib,
      doc: scratch,
      cover,
      entries,
      skipped,
      firstContentPage: 1,
    });
    await writeFrontMatter({
      pdfLib,
      doc: merged,
      cover,
      entries,
      skipped,
      firstContentPage: frontPages + 1,
    });
  }

  /** @type {Array<{ label: string, group: string, pages: number, startPage: number }>} */
  const included = [];
  for (const item of loaded) {
    const startPage = merged.getPageCount() + 1;
    if (item.kind === "pdf") {
      const copied = await merged.copyPages(item.source, item.source.getPageIndices());
      for (const page of copied) merged.addPage(page);
    } else {
      try {
        await addImagePage({ pdfLib, doc: merged, bytes: item.bytes, kind: item.kind, caption: item.label });
      } catch {
        skipped.push({ label: item.label, group: item.group, reason: "Imagen ilegible" });
        continue;
      }
    }
    included.push({ label: item.label, group: item.group, pages: item.pages, startPage });
  }

  if (!included.length) {
    throw new Error("No hay documentos válidos para unir.");
  }
  if (pageNumbers) {
    await stampPdfPageNumbers({ pdfLib, doc: merged, label: footerLabel });
  }

  return {
    bytes: await merged.save(),
    pageCount: merged.getPageCount(),
    included,
    skipped,
  };
}

/**
 * One-line human summary of a merge result for toasts and viewer notices.
 * @param {{ pageCount: number, included: readonly unknown[], skipped: readonly unknown[] }} result
 */
export function describeMergeResult(result) {
  const docs = result.included.length;
  const base = `${docs} ${docs === 1 ? "documento" : "documentos"} · ${result.pageCount} pág.`;
  if (!result.skipped.length) return base;
  const n = result.skipped.length;
  return `${base} · ${n} no ${n === 1 ? "incluido" : "incluidos"}`;
}
