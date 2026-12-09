// @ts-check
/**
 * Pure text normalization, accent-insensitive in-PDF search, highlight segmentation,
 * and geometry/viewport helpers for the next-generation PDF viewer.
 * Zero DOM, zero network, zero third-party imports.
 */

export const PDF_ZOOM_STEPS = Object.freeze([0.6, 0.75, 0.9, 1.0, 1.2, 1.4, 1.65, 2.0, 2.4]);
export const PDF_MIN_ZOOM = 0.5;
export const PDF_MAX_ZOOM = 2.5;

/**
 * @typedef {{ str?: string, hasEOL?: boolean }} PdfRawTextItem
 * @typedef {{ index: number, text: string }} PdfIndexedTextItem
 * @typedef {{ pageNumber: number, items: PdfIndexedTextItem[] }} PdfSearchPage
 * @typedef {{ itemIndex: number, start: number, end: number }} PdfMatchSegment
 * @typedef {{
 *   id: number,
 *   pageNumber: number,
 *   segments: PdfMatchSegment[],
 * }} PdfSearchMatch
 * @typedef {{ start: number, end: number, isCurrent: boolean }} PdfHighlightRange
 * @typedef {{ text: string, hit: boolean, isCurrent: boolean }} PdfTextSegmentPart
 */

const LIST_LINE_START_RE = /^(?:[-•*·▪‣]|(?:\d{1,3}[.)])|(?:[A-ZÁÉÍÓÚÑ]{2,14}:))\s+/;

/**
 * Cleans raw PDF text selections or extracted page text for clinical pasting:
 *  - Rejoins hyphenated line breaks (`hiper-\ntensión` → `hipertensión`)
 *  - Preserves paragraph breaks (`\n\n`) and bullet/numbered/heading lines
 *  - Joins mid-sentence PDF soft wraps into single spaces
 *  - Strips zero-width chars and normalizes non-breaking spaces
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizePdfSelectionText(raw) {
  let text = String(raw || "")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\r\n?/g, "\n");

  // Rejoin soft-hyphenated words split across PDF lines (e.g. "cardio-\nvascular")
  text = text.replace(/([A-Za-zÁÉÍÓÚáéíóúÑñÜü]{2,})-\s*\n\s*([a-záéíóúñü]{2,})/g, "$1$2");

  const rawParagraphs = text.split(/\n{2,}/);
  /** @type {string[]} */
  const cleanParagraphs = [];

  for (const para of rawParagraphs) {
    const lines = para
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .filter(Boolean);
    if (!lines.length) continue;

    /** @type {string[]} */
    const rebuilt = [];
    for (const line of lines) {
      if (!rebuilt.length) {
        rebuilt.push(line);
        continue;
      }
      const prev = rebuilt[rebuilt.length - 1];
      if (LIST_LINE_START_RE.test(line) || /[:;]$/.test(prev)) {
        rebuilt.push(line);
      } else {
        rebuilt[rebuilt.length - 1] = `${prev} ${line}`;
      }
    }
    cleanParagraphs.push(rebuilt.join("\n"));
  }

  return cleanParagraphs.join("\n\n").trim();
}

/**
 * Formats a page's `pdf.js` `getTextContent().items` into clean copyable prose.
 * @param {readonly PdfRawTextItem[]} items
 * @returns {string}
 */
export function formatPdfPageText(items) {
  if (!Array.isArray(items) || !items.length) return "";
  let out = "";
  for (const item of items) {
    const chunk = String(item?.str || "");
    if (chunk) out += chunk;
    if (item?.hasEOL) out += "\n";
    else if (chunk && !chunk.endsWith(" ")) out += " ";
  }
  return normalizePdfSelectionText(out);
}

/**
 * Accent- and case-insensitive fold that preserves an exact index map from every
 * folded character back to its index in the original string.
 * @param {string} text
 * @returns {{ folded: string, origIndex: number[] }}
 */
export function foldSearchTextWithMap(text) {
  const src = String(text || "");
  let folded = "";
  /** @type {number[]} */
  const origIndex = [];

  for (let i = 0; i < src.length; i += 1) {
    const base = src[i]
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (let j = 0; j < base.length; j += 1) {
      folded += base[j];
      origIndex.push(i);
    }
  }
  return { folded, origIndex };
}

/**
 * Finds all accent-insensitive occurrences of `query` across multi-page PDF text items.
 * Matches even when a phrase spans adjacent `pdf.js` text items on the same page.
 * @param {readonly PdfSearchPage[]} pages
 * @param {string} query
 * @returns {PdfSearchMatch[]}
 */
export function findPdfTextMatches(pages, query) {
  const { folded: needle } = foldSearchTextWithMap(String(query || "").trim());
  if (!needle) return [];

  /** @type {PdfSearchMatch[]} */
  const matches = [];
  let nextId = 0;

  for (const page of pages) {
    if (!page || !Array.isArray(page.items) || !page.items.length) continue;

    // Build concatenated page text + per-char ownership table (`itemIndex`, `charOffset`)
    let concat = "";
    /** @type {Array<{ itemIndex: number, offset: number } | null>} */
    const owners = [];

    for (let idx = 0; idx < page.items.length; idx += 1) {
      const item = page.items[idx];
      const str = String(item?.text || "");
      if (!str) continue;
      if (concat.length > 0 && !concat.endsWith(" ") && !str.startsWith(" ")) {
        concat += " ";
        owners.push(null);
      }
      for (let c = 0; c < str.length; c += 1) {
        concat += str[c];
        owners.push({ itemIndex: item.index, offset: c });
      }
    }

    if (!concat) continue;
    const { folded, origIndex } = foldSearchTextWithMap(concat);
    let pos = 0;

    while (pos <= folded.length - needle.length) {
      const found = folded.indexOf(needle, pos);
      if (found === -1) break;
      const startOrig = origIndex[found];
      const endOrig = origIndex[found + needle.length - 1] + 1;

      /** @type {Map<number, { start: number, end: number }>} */
      const byItem = new Map();
      for (let k = startOrig; k < endOrig; k += 1) {
        const owner = owners[k];
        if (!owner) continue;
        const existing = byItem.get(owner.itemIndex);
        if (!existing) {
          byItem.set(owner.itemIndex, { start: owner.offset, end: owner.offset + 1 });
        } else {
          if (owner.offset < existing.start) existing.start = owner.offset;
          if (owner.offset + 1 > existing.end) existing.end = owner.offset + 1;
        }
      }

      if (byItem.size > 0) {
        /** @type {PdfMatchSegment[]} */
        const segments = [];
        for (const [itemIndex, range] of byItem) {
          segments.push({ itemIndex, start: range.start, end: range.end });
        }
        matches.push({ id: nextId, pageNumber: page.pageNumber, segments });
        nextId += 1;
      }

      pos = found + needle.length;
    }
  }

  return matches;
}

/**
 * Splits a single text item's string into plain and highlighted segments (sorted, merged).
 * @param {string} text
 * @param {readonly PdfHighlightRange[]} ranges
 * @returns {PdfTextSegmentPart[]}
 */
export function buildItemHighlightParts(text, ranges) {
  const str = String(text || "");
  if (!str) return [];
  if (!Array.isArray(ranges) || !ranges.length) {
    return [{ text: str, hit: false, isCurrent: false }];
  }

  const normalized = ranges
    .map((r) => ({
      start: Math.max(0, Math.min(str.length, Math.trunc(r.start))),
      end: Math.max(0, Math.min(str.length, Math.trunc(r.end))),
      isCurrent: Boolean(r.isCurrent),
    }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start || (a.isCurrent ? -1 : 1));

  if (!normalized.length) return [{ text: str, hit: false, isCurrent: false }];

  /** @type {PdfTextSegmentPart[]} */
  const parts = [];
  let cursor = 0;

  for (const r of normalized) {
    const start = Math.max(cursor, r.start);
    if (start >= r.end) continue;
    if (start > cursor) {
      parts.push({ text: str.slice(cursor, start), hit: false, isCurrent: false });
    }
    parts.push({ text: str.slice(start, r.end), hit: true, isCurrent: r.isCurrent });
    cursor = r.end;
  }

  if (cursor < str.length) {
    parts.push({ text: str.slice(cursor), hit: false, isCurrent: false });
  }
  return parts;
}

/**
 * Steps clockwise/counter-clockwise rotation cleanly into `{0, 90, 180, 270}`.
 * @param {number} current
 * @param {number} [delta]
 * @returns {0 | 90 | 180 | 270}
 */
export function stepPdfRotation(current, delta = 90) {
  const base = Number.isFinite(current) ? Math.trunc(current) : 0;
  const step = Number.isFinite(delta) ? Math.trunc(delta) : 90;
  const mod = (((base + step) % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

/**
 * Clamps zoom factor into `[PDF_MIN_ZOOM, PDF_MAX_ZOOM]`.
 * @param {number} zoom
 */
export function clampPdfZoom(zoom) {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(PDF_MIN_ZOOM, Math.min(PDF_MAX_ZOOM, Math.round(zoom * 100) / 100));
}

/**
 * Steps zoom up or down along `PDF_ZOOM_STEPS`.
 * @param {number} current
 * @param {"in" | "out"} direction
 */
export function stepPdfZoom(current, direction) {
  const cur = clampPdfZoom(current);
  if (direction === "in") {
    for (const step of PDF_ZOOM_STEPS) {
      if (step > cur + 0.02) return step;
    }
    return PDF_MAX_ZOOM;
  }
  for (let i = PDF_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (PDF_ZOOM_STEPS[i] < cur - 0.02) return PDF_ZOOM_STEPS[i];
  }
  return PDF_MIN_ZOOM;
}

/**
 * Multiplies two PDF 2D affine transform matrices `[a, b, c, d, e, f]`.
 * Used to place transparent selectable text runs accurately over rendered PDF canvases.
 * @param {readonly number[]} m1
 * @param {readonly number[]} m2
 * @returns {[number, number, number, number, number, number]}
 */
export function multiplyAffine2D(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}
