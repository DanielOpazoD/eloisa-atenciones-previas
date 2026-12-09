/**
 * Minimal text-flow writer over pdf-lib for generated A4 pages (cover, index,
 * clinical text). Pure: receives `pdfLib` and a target `PDFDocument`; zero DOM, zero network.
 * Every string passes through `sanitizePdfText` so WinAnsi-only StandardFonts never throw.
 */
import { sanitizePdfText } from "./orders-common.js";

export const PDF_PAGE_A4 = Object.freeze({ width: 595.28, height: 841.89 });

/** Space kept free at the bottom of generated pages for the running footer. */
const PDF_FOOTER_RESERVE = 22;

/**
 * @typedef {{ widthOfTextAtSize: (text: string, size: number) => number }} PdfFontLike
 * @typedef {{ width: number, height: number }} PdfSizeLike
 * @typedef {{ x: number, y: number, width: number, height: number }} PdfCropBoxLike
 * @typedef {{
 *   setSize: (width: number, height: number) => void,
 *   getSize: () => PdfSizeLike,
 *   getCropBox?: () => PdfCropBoxLike,
 *   drawText: (text: string, opts: { x: number, y: number, size: number, font: PdfFontLike, color?: unknown }) => void,
 *   drawRectangle: (opts: { x: number, y: number, width: number, height: number, color?: unknown }) => void,
 * }} PdfPageLike
 * @typedef {{
 *   embedFont: (fontName: unknown) => Promise<PdfFontLike>,
 *   addPage: () => PdfPageLike,
 *   getPages: () => PdfPageLike[],
 * }} PdfDocumentLike
 * @typedef {{
 *   StandardFonts: { Helvetica: unknown, HelveticaBold: unknown },
 *   rgb: (r: number, g: number, b: number) => unknown,
 * }} PdfLibLike
 */

/**
 * Greedy word-wrap measured with the real font metrics. Tokens wider than the
 * line (long URLs, codes) are hard-split so nothing is ever drawn off the page.
 * @param {PdfFontLike} font
 * @param {unknown} text
 * @param {number} size
 * @param {number} maxWidth
 * @returns {string[]}
 */
export function wrapPdfText(font, text, size, maxWidth) {
  const clean = sanitizePdfText(text);
  if (!clean) return [];
  const fits = (/** @type {string} */ candidate) => font.widthOfTextAtSize(candidate, size) <= maxWidth;
  /** @type {string[]} */
  const lines = [];
  let current = "";
  for (const word of clean.split(" ")) {
    const candidate = current ? `${current} ${word}` : word;
    if (fits(candidate)) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    let rest = word;
    while (rest.length > 1 && !fits(rest)) {
      let cut = rest.length - 1;
      while (cut > 1 && !fits(rest.slice(0, cut))) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Splits clinical prose into paragraphs before sanitizing (the sanitizer
 * collapses line breaks, which would glue separate paragraphs together).
 * @param {unknown} text
 */
export function splitPdfParagraphs(text) {
  return String(text ?? "")
    .split(/\r?\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * @param {{ pdfLib: unknown, doc: unknown, margin?: number, pageSize?: { width: number, height: number } }} opts
 */
export async function createPdfTextFlow({ pdfLib, doc, margin = 48, pageSize = PDF_PAGE_A4 }) {
  const { StandardFonts, rgb } = /** @type {PdfLibLike} */ (pdfLib);
  const pdfDoc = /** @type {PdfDocumentLike} */ (doc);
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.09, 0.12, 0.16);
  const muted = rgb(0.36, 0.41, 0.47);
  const accent = rgb(0.06, 0.4, 0.42);
  const hairline = rgb(0.8, 0.83, 0.86);
  const maxWidth = pageSize.width - margin * 2;
  const floor = margin + PDF_FOOTER_RESERVE;

  /** @type {PdfPageLike[]} */
  const pages = [];
  /** @type {PdfPageLike | null} */
  let page = null;
  let y = 0;

  function newPage() {
    // `addPage()` + `setSize()` instead of `addPage([w, h])`: pdf-lib type-checks the
    // array with `instanceof`, which fails across realms (Node VM tests, iframes).
    page = pdfDoc.addPage();
    page.setSize(pageSize.width, pageSize.height);
    pages.push(page);
    y = pageSize.height - margin;
    return page;
  }

  /** @param {number} space @returns {PdfPageLike} */
  function ensure(space) {
    if (!page || y - space < floor) return newPage();
    return page;
  }

  /** @param {string[]} lines */
  function drawLines(lines, { font = regular, size = 9.5, color = ink, indent = 0, leading = 3.5 } = {}) {
    for (const line of lines) {
      const activePage = ensure(size + leading);
      y -= size;
      activePage.drawText(line, { x: margin + indent, y, size, font, color });
      y -= leading;
    }
  }

  function gap(points = 6) {
    if (page) y -= points;
  }

  function rule() {
    const activePage = ensure(6);
    y -= 2;
    // A thin rectangle instead of `drawLine`: its `{ x, y }` point objects are
    // `instanceof`-checked by pdf-lib and fail across realms like `addPage([w, h])`.
    activePage.drawRectangle({ x: margin, y, width: maxWidth, height: 0.6, color: hairline });
    y -= 6;
  }

  /** @param {unknown} text */
  function title(text, { size = 18 } = {}) {
    drawLines(wrapPdfText(bold, text, size, maxWidth), { font: bold, size, leading: 6 });
  }

  /** @param {unknown} text */
  function heading(text) {
    ensure(34);
    gap(4);
    drawLines(wrapPdfText(bold, text, 11.5, maxWidth), { font: bold, size: 11.5, color: accent });
    rule();
  }

  /** @param {unknown} text */
  function label(text) {
    ensure(24);
    gap(2);
    drawLines(wrapPdfText(bold, String(text || "").toUpperCase(), 7.5, maxWidth), {
      font: bold,
      size: 7.5,
      color: muted,
      leading: 3,
    });
  }

  /** @param {unknown} text */
  function paragraph(text, { size = 9.5, indent = 0, color = ink, font = regular } = {}) {
    for (const part of splitPdfParagraphs(text)) {
      drawLines(wrapPdfText(font, part, size, maxWidth - indent), { font, size, indent, color });
    }
  }

  /** @param {unknown} text */
  function note(text) {
    paragraph(text, { size: 8.5, color: muted });
  }

  /** @param {unknown} text */
  function bullet(text, { size = 9.5 } = {}) {
    const lines = wrapPdfText(regular, text, size, maxWidth - 12);
    if (!lines.length) return;
    const activePage = ensure(size + 3.5);
    activePage.drawText("-", { x: margin + 2, y: y - size, size, font: regular, color: muted });
    drawLines(lines, { size, indent: 12 });
  }

  /**
   * Draws `left` and a right-aligned `right` on one row (index entries, key/value facts).
   * A long `left` wraps under itself; `right` stays on the first row.
   * @param {unknown} left
   * @param {unknown} right
   */
  function row(left, right, { size = 9.5, font = regular, indent = 0 } = {}) {
    const rightText = sanitizePdfText(right);
    const rightWidth = rightText ? regular.widthOfTextAtSize(rightText, size) + 10 : 0;
    const lines = wrapPdfText(font, left, size, maxWidth - indent - rightWidth);
    if (!lines.length) return;
    const activePage = ensure(size + 3.5);
    if (rightText) {
      activePage.drawText(rightText, {
        x: pageSize.width - margin - rightWidth + 10,
        y: y - size,
        size,
        font: regular,
        color: muted,
      });
    }
    drawLines(lines, { font, size, indent });
  }

  return {
    pages,
    fonts: { regular, bold },
    newPage,
    gap,
    rule,
    title,
    heading,
    label,
    paragraph,
    note,
    bullet,
    row,
  };
}

/**
 * Stamps a discreet centered running footer (`label · Página X de Y`) on every page.
 * Positions against each page's CropBox so official PDFs with shifted boxes stay aligned;
 * a page whose content stream rejects drawing is skipped instead of failing the merge.
 * @param {{ pdfLib: unknown, doc: unknown, label?: string }} opts
 */
export async function stampPdfPageNumbers({ pdfLib, doc, label = "" }) {
  const { StandardFonts, rgb } = /** @type {PdfLibLike} */ (pdfLib);
  const pdfDoc = /** @type {PdfDocumentLike} */ (doc);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();
  const cleanLabel = sanitizePdfText(label);
  const size = 7.5;
  pages.forEach((page, index) => {
    const text = [cleanLabel, `Página ${index + 1} de ${pages.length}`].filter(Boolean).join(" · ");
    try {
      const box = typeof page.getCropBox === "function" ? page.getCropBox() : { x: 0, y: 0, ...page.getSize() };
      const width = font.widthOfTextAtSize(text, size);
      page.drawText(text, {
        x: box.x + Math.max(4, (box.width - width) / 2),
        y: box.y + 12,
        size,
        font,
        color: rgb(0.36, 0.41, 0.47),
      });
    } catch {
      // Leave the official page untouched rather than abort the whole bundle.
    }
  });
  return pages.length;
}
