// @ts-check
/**
 * Next-generation interactive PDF.js canvas stage for the Side Panel PDF Viewer:
 *  - Minimalist floating toolbar (page counter, zoom/fit, 90° rotation, Ctrl+F search, clean copy)
 *  - Accent-insensitive in-PDF text search (Ctrl/Cmd+F) with visual `<mark>` match highlights
 *  - 90°/180°/270° page rotation for skewed hospital scans
 *  - Positioned transparent selectable text layer + clean clinical text copy
 *
 * Uses the already-bundled `vendor/pdfjs/pdf.mjs` + `vendor/pdfjs/pdf.worker.mjs`
 * (zero build step, zero remote CDN calls). Strictly XSS-safe (`el` + `textContent` only).
 */
import { el, svgIcon, copyTextToClipboard } from "./dom.js";
import {
  normalizePdfSelectionText,
  formatPdfPageText,
  findPdfTextMatches,
  buildItemHighlightParts,
  stepPdfRotation,
  stepPdfZoom,
  clampPdfZoom,
  multiplyAffine2D,
} from "../lib/clinical/pdf-viewer-text.js";

/**
 * @typedef {{
 *   str?: string,
 *   hasEOL?: boolean,
 *   width?: number,
 *   height?: number,
 *   transform?: number[],
 * }} PdfJsTextItem
 *
 * @typedef {{
 *   width: number,
 *   height: number,
 *   scale: number,
 *   transform: number[],
 * }} PdfJsViewport
 *
 * @typedef {{
 *   rotate?: number,
 *   getViewport: (opts: { scale: number, rotation?: number }) => PdfJsViewport,
 *   render: (opts: { canvasContext: CanvasRenderingContext2D, viewport: PdfJsViewport, transform?: number[] }) => { promise: Promise<void>, cancel?: () => void },
 *   getTextContent: () => Promise<{ items: PdfJsTextItem[] }>,
 *   cleanup?: () => void,
 * }} PdfJsPageProxy
 *
 * @typedef {{
 *   numPages: number,
 *   getPage: (pageNumber: number) => Promise<PdfJsPageProxy>,
 *   destroy: () => Promise<void>,
 * }} PdfJsDocumentProxy
 *
 * @typedef {{
 *   getDocument: (params: Record<string, unknown>) => { promise: Promise<PdfJsDocumentProxy>, destroy?: () => Promise<void> },
 *   GlobalWorkerOptions?: { workerSrc?: string },
 * }} PdfJsModuleLike
 *
 * @typedef {{
 *   pageNumber: number,
 *   baseRotation: number,
 *   shellEl: HTMLElement,
 *   canvasEl: HTMLCanvasElement,
 *   textLayerEl: HTMLElement,
 *   rawItems: PdfJsTextItem[],
 *   spanEls: HTMLElement[],
 *   cleanText: string,
 * }} RenderedPageEntry
 */

/** @type {Promise<PdfJsModuleLike> | null} */
let cachedPdfJsPromise = null;

/** Lazy-loads the bundled local `vendor/pdfjs/pdf.mjs` module once. */
export async function loadBundledPdfJs() {
  if (!cachedPdfJsPromise) {
    cachedPdfJsPromise = (async () => {
      const modUrl = new URL("../vendor/pdfjs/pdf.mjs", import.meta.url).href;
      const mod = /** @type {PdfJsModuleLike} */ (await import(modUrl));
      if (mod.GlobalWorkerOptions) {
        mod.GlobalWorkerOptions.workerSrc = new URL(
          "../vendor/pdfjs/pdf.worker.mjs",
          import.meta.url
        ).href;
      }
      return mod;
    })().catch((err) => {
      cachedPdfJsPromise = null;
      throw err;
    });
  }
  return cachedPdfJsPromise;
}

/**
 * @param {{
 *   stageEl: HTMLElement | null | undefined,
 *   showToast: (msg: string) => void,
 *   copyText?: (text: string) => Promise<unknown> | unknown,
 *   loadPdfJs?: () => Promise<PdfJsModuleLike>,
 * }} deps
 */
export function createPdfCanvasStage({
  stageEl,
  showToast,
  copyText = copyTextToClipboard,
  loadPdfJs = loadBundledPdfJs,
}) {
  let docSeq = 0;
  let renderSeq = 0;
  /** @type {PdfJsDocumentProxy | null} */
  let activeDoc = null;
  /** @type {RenderedPageEntry[]} */
  let renderedPages = [];
  /** @type {Array<{ cancel?: () => void }>} */
  let activeRenderTasks = [];

  let activeFlag = false;
  let numPages = 0;
  let currentPage = 1;
  let zoomMode = /** @type {"fit" | "manual"} */ ("fit");
  let zoomFactor = 1.0;
  /** @type {0 | 90 | 180 | 270} */
  let extraRotation = 0;

  let findOpen = false;
  let findQuery = "";
  /** @type {ReturnType<typeof findPdfTextMatches>} */
  let matches = [];
  let activeMatchIdx = -1;

  /** @type {HTMLElement | null} */
  let scrollEl = null;
  /** @type {HTMLElement | null} */
  let pagesEl = null;
  /** @type {HTMLElement | null} */
  let findBarEl = null;
  /** @type {HTMLInputElement | null} */
  let findInputEl = null;
  /** @type {HTMLElement | null} */
  let findCountEl = null;
  /** @type {HTMLElement | null} */
  let floatingBarEl = null;

  function cancelActiveRenders() {
    for (const task of activeRenderTasks) {
      try {
        task.cancel?.();
      } catch {
        // Ignore already finished render tasks
      }
    }
    activeRenderTasks = [];
  }

  /** Destroys current pdf.js document and clears stage DOM cleanly. */
  function clear() {
    docSeq += 1;
    renderSeq += 1;
    cancelActiveRenders();
    const docToClose = activeDoc;
    activeDoc = null;
    if (docToClose) {
      Promise.resolve(docToClose.destroy?.()).catch(() => {});
    }
    renderedPages = [];
    activeFlag = false;
    numPages = 0;
    currentPage = 1;
    zoomMode = "fit";
    zoomFactor = 1.0;
    extraRotation = 0;
    findOpen = false;
    findQuery = "";
    matches = [];
    activeMatchIdx = -1;
    scrollEl = null;
    pagesEl = null;
    findBarEl = null;
    findInputEl = null;
    findCountEl = null;
    floatingBarEl = null;
    if (stageEl) {
      stageEl.classList.add("hidden");
      stageEl.replaceChildren();
    }
  }

  function updateCurrentPageFromScroll() {
    if (!scrollEl || !renderedPages.length) return;
    const midY = (scrollEl.scrollTop || 0) + (scrollEl.clientHeight || 400) * 0.35;
    let bestPage = 1;
    for (const entry of renderedPages) {
      const top = entry.shellEl.offsetTop || 0;
      if (top <= midY) bestPage = entry.pageNumber;
      else break;
    }
    if (bestPage !== currentPage) {
      currentPage = bestPage;
      renderFloatingBar();
    }
  }

  function renderFindBar() {
    if (!findBarEl) return;
    findBarEl.classList.toggle("hidden", !findOpen);
    if (!findOpen) return;

    if (findCountEl) {
      if (!findQuery.trim()) findCountEl.textContent = "";
      else if (!matches.length) findCountEl.textContent = "0 / 0";
      else findCountEl.textContent = `${activeMatchIdx + 1} / ${matches.length}`;
      findCountEl.classList.toggle("is-empty", Boolean(findQuery.trim() && !matches.length));
    }
  }

  function renderFloatingBar() {
    if (!floatingBarEl) return;
    const zoomPct = `${Math.round(zoomFactor * 100)}%`;
    const rotLabel = extraRotation > 0 ? `${extraRotation}°` : "";

    floatingBarEl.replaceChildren(
      el("span", {
        className: "pdf-float-page",
        dataset: { pdfPageIndicator: "1" },
        text: `${currentPage} / ${Math.max(1, numPages)}`,
      }),
      el("span", { className: "pdf-float-sep", "aria-hidden": "true" }),
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfAction: "zoom-out" },
          title: "Alejar zoom",
          "aria-label": "Alejar zoom",
          onClick: () => void setZoom(stepPdfZoom(zoomFactor, "out")),
        },
        [svgIcon("minus", 11)]
      ),
      el("button", {
        type: "button",
        className: `pdf-float-btn pdf-float-zoom${zoomMode === "fit" ? " is-active" : ""}`,
        dataset: { pdfAction: "zoom-fit" },
        title: zoomMode === "fit" ? "Cambiar a escala 100%" : "Ajustar al ancho del panel",
        text: zoomMode === "fit" ? "Ajustar" : zoomPct,
        onClick: () => {
          if (zoomMode === "fit") void setZoom(1.0);
          else {
            zoomMode = "fit";
            void rerenderAllPages();
          }
        },
      }),
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfAction: "zoom-in" },
          title: "Acercar zoom",
          "aria-label": "Acercar zoom",
          onClick: () => void setZoom(stepPdfZoom(zoomFactor, "in")),
        },
        [svgIcon("plus", 11)]
      ),
      el("span", { className: "pdf-float-sep", "aria-hidden": "true" }),
      el(
        "button",
        {
          type: "button",
          className: `pdf-float-btn${extraRotation > 0 ? " is-active" : ""}`,
          dataset: { pdfAction: "rotate", pdfRotation: String(extraRotation) },
          title: "Rotar páginas 90° (escaneos chuecos)",
          "aria-label": "Rotar páginas 90 grados",
          onClick: () => void rotateClockwise(),
        },
        [svgIcon("rotateCw", 12), rotLabel && el("span", { className: "pdf-float-deg", text: rotLabel })]
      ),
      el(
        "button",
        {
          type: "button",
          className: `pdf-float-btn${findOpen ? " is-active" : ""}`,
          dataset: { pdfAction: "find" },
          title: "Buscar texto en el PDF (Ctrl+F)",
          "aria-label": "Buscar texto en el PDF",
          onClick: () => toggleFindBar(),
        },
        [svgIcon("search", 12)]
      ),
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfAction: "copy-clean" },
          title: "Copiar texto seleccionado limpio (o página actual)",
          "aria-label": "Copiar texto limpio del PDF",
          onClick: () => void copyCleanText(),
        },
        [svgIcon("copy", 12)]
      )
    );
  }

  /** Rewrites each text span's children with `<mark>` highlights for the current search query. */
  function applyHighlights() {
    /** @type {Map<string, Array<{ start: number, end: number, isCurrent: boolean }>>} */
    const rangeMap = new Map();
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i];
      const isCurrent = i === activeMatchIdx;
      for (const seg of m.segments) {
        const key = `${m.pageNumber}:${seg.itemIndex}`;
        const list = rangeMap.get(key) || [];
        list.push({ start: seg.start, end: seg.end, isCurrent });
        rangeMap.set(key, list);
      }
    }

    /** @type {HTMLElement | null} */
    let currentMarkEl = null;

    for (const page of renderedPages) {
      for (let idx = 0; idx < page.spanEls.length; idx += 1) {
        const span = page.spanEls[idx];
        const rawText = String(page.rawItems[idx]?.str || "");
        const ranges = rangeMap.get(`${page.pageNumber}:${idx}`);
        if (!ranges || !ranges.length) {
          if (span.children?.length > 0 || span.textContent !== rawText) {
            span.textContent = rawText;
          }
          continue;
        }
        const parts = buildItemHighlightParts(rawText, ranges);
        const nodes = parts.map((part) => {
          if (!part.hit) return document.createTextNode(part.text);
          const mark = el("mark", {
            className: `pdf-find-hit${part.isCurrent ? " is-current" : ""}`,
            text: part.text,
          });
          if (part.isCurrent && !currentMarkEl) currentMarkEl = mark;
          return mark;
        });
        span.replaceChildren(...nodes);
      }
    }

    const targetMark = /** @type {HTMLElement | null} */ (currentMarkEl);
    if (targetMark && typeof targetMark.scrollIntoView === "function") {
      try {
        targetMark.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        targetMark.scrollIntoView();
      }
    }
    renderFindBar();
  }

  /** @param {string} nextQuery */
  function runSearch(nextQuery) {
    findQuery = String(nextQuery || "");
    const searchPages = renderedPages.map((p) => ({
      pageNumber: p.pageNumber,
      items: p.rawItems.map((item, index) => ({ index, text: String(item?.str || "") })),
    }));
    matches = findPdfTextMatches(searchPages, findQuery);
    activeMatchIdx = matches.length ? 0 : -1;
    if (matches.length) {
      currentPage = matches[0].pageNumber;
      renderFloatingBar();
    }
    applyHighlights();
  }

  /** @param {number} delta */
  function stepMatch(delta) {
    if (!matches.length) return;
    activeMatchIdx = ((activeMatchIdx + delta) % matches.length + matches.length) % matches.length;
    currentPage = matches[activeMatchIdx].pageNumber;
    renderFloatingBar();
    applyHighlights();
  }

  /** @param {boolean} [forceOpen] */
  function toggleFindBar(forceOpen) {
    if (!activeFlag) return;
    findOpen = typeof forceOpen === "boolean" ? forceOpen : !findOpen;
    if (!findOpen) {
      findQuery = "";
      matches = [];
      activeMatchIdx = -1;
      if (findInputEl) findInputEl.value = "";
      applyHighlights();
    }
    renderFindBar();
    renderFloatingBar();
    if (findOpen && findInputEl && typeof findInputEl.focus === "function") {
      findInputEl.focus();
      findInputEl.select?.();
    }
  }

  async function rotateClockwise() {
    if (!activeFlag || !activeDoc) return;
    extraRotation = stepPdfRotation(extraRotation, 90);
    await rerenderAllPages();
    showToast(extraRotation === 0 ? "Orientación original (0°)" : `PDF rotado ${extraRotation}°`);
  }

  /** @param {number} nextZoom */
  async function setZoom(nextZoom) {
    if (!activeFlag || !activeDoc) return;
    zoomMode = "manual";
    zoomFactor = clampPdfZoom(nextZoom);
    await rerenderAllPages();
  }

  /** Reads user selection inside the PDF stage, or falls back to clean text of current page. */
  async function copyCleanText() {
    if (!activeFlag) return "";
    let selectedRaw = "";
    try {
      const sel = typeof window !== "undefined" && typeof window.getSelection === "function"
        ? window.getSelection()
        : null;
      if (sel && sel.rangeCount > 0 && stageEl) {
        const anchor = sel.anchorNode;
        const focus = sel.focusNode;
        const inside =
          (anchor && typeof stageEl.contains === "function" && stageEl.contains(anchor)) ||
          (focus && typeof stageEl.contains === "function" && stageEl.contains(focus));
        if (inside) selectedRaw = String(sel.toString() || "");
      }
    } catch {
      selectedRaw = "";
    }

    const cleanedSelection = normalizePdfSelectionText(selectedRaw);
    if (cleanedSelection) {
      await Promise.resolve(copyText(cleanedSelection));
      showToast("Texto seleccionado copiado limpio");
      return cleanedSelection;
    }

    const pageEntry = renderedPages.find((p) => p.pageNumber === currentPage) || renderedPages[0];
    const pageText = pageEntry ? pageEntry.cleanText : "";
    if (!pageText) {
      showToast("Esta página no contiene texto seleccionable (imagen escaneada)");
      return "";
    }
    await Promise.resolve(copyText(pageText));
    showToast(`Texto limpio de pág. ${pageEntry.pageNumber} copiado`);
    return pageText;
  }

  /**
   * Computes CSS render scale for a page given fit-width or manual zoom mode.
   * @param {PdfJsPageProxy} page
   * @param {number} totalRotation
   */
  function computeScaleForPage(page, totalRotation) {
    const baseVp = page.getViewport({ scale: 1, rotation: totalRotation });
    if (zoomMode === "fit") {
      const containerW = Math.max(260, (scrollEl?.clientWidth || 380) - 24);
      const fit = clampPdfZoom(containerW / Math.max(1, baseVp.width));
      zoomFactor = fit;
      return fit;
    }
    return clampPdfZoom(zoomFactor);
  }

  /**
   * Renders positioned transparent selectable spans over a single PDF page canvas.
   * @param {RenderedPageEntry} entry
   * @param {PdfJsViewport} viewport
   */
  function populateTextLayer(entry, viewport) {
    entry.textLayerEl.replaceChildren();
    entry.textLayerEl.style.width = `${Math.round(viewport.width)}px`;
    entry.textLayerEl.style.height = `${Math.round(viewport.height)}px`;
    entry.spanEls = [];

    for (let i = 0; i < entry.rawItems.length; i += 1) {
      const item = entry.rawItems[i];
      const str = String(item?.str || "");
      const span = el("span", {
        className: "pdf-text-span",
        dataset: { itemIndex: String(i) },
        text: str,
      });

      let angleRad = 0;
      let targetW = 0;
      if (Array.isArray(item?.transform) && item.transform.length >= 6 && Array.isArray(viewport.transform)) {
        const tx = multiplyAffine2D(viewport.transform, item.transform);
        const fontHeight = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 11);
        angleRad = Math.atan2(tx[1], tx[0]);
        span.style.left = `${tx[4].toFixed(2)}px`;
        span.style.top = `${(tx[5] - fontHeight * 0.85).toFixed(2)}px`;
        span.style.fontSize = `${fontHeight.toFixed(2)}px`;
        if (typeof item.width === "number" && item.width > 0) {
          targetW = item.width * viewport.scale;
        }
      }

      entry.spanEls.push(span);
      entry.textLayerEl.appendChild(span);

      if (targetW > 0 && typeof span.getBoundingClientRect === "function") {
        const measuredW = span.getBoundingClientRect().width;
        if (measuredW > 0) {
          const sx = Math.max(0.55, Math.min(1.5, targetW / measuredW));
          span.style.transform =
            Math.abs(angleRad) > 0.01
              ? `rotate(${angleRad.toFixed(4)}rad) scaleX(${sx.toFixed(4)})`
              : `scaleX(${sx.toFixed(4)})`;
        }
      } else if (Math.abs(angleRad) > 0.01) {
        span.style.transform = `rotate(${angleRad.toFixed(4)}rad)`;
      }
    }
  }

  /**
   * Renders one page onto its HiDPI canvas and aligns its text layer.
   * @param {PdfJsPageProxy} page
   * @param {RenderedPageEntry} entry
   * @param {number} myRenderSeq
   */
  async function renderSinglePage(page, entry, myRenderSeq) {
    const totalRotation = (((entry.baseRotation + extraRotation) % 360) + 360) % 360;
    const scale = computeScaleForPage(page, totalRotation);
    const viewport = page.getViewport({ scale, rotation: totalRotation });
    const dpr = Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1);

    entry.shellEl.style.width = `${Math.round(viewport.width)}px`;
    entry.shellEl.style.height = `${Math.round(viewport.height)}px`;

    entry.canvasEl.width = Math.max(1, Math.floor(viewport.width * dpr));
    entry.canvasEl.height = Math.max(1, Math.floor(viewport.height * dpr));
    entry.canvasEl.style.width = `${Math.round(viewport.width)}px`;
    entry.canvasEl.style.height = `${Math.round(viewport.height)}px`;

    const ctx = typeof entry.canvasEl.getContext === "function" ? entry.canvasEl.getContext("2d") : null;
    if (ctx) {
      const renderTask = page.render({
        canvasContext: ctx,
        viewport,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      activeRenderTasks.push(renderTask);
      try {
        await renderTask.promise;
      } catch {
        // Cancelled or superseded render
      }
    }

    if (renderSeq !== myRenderSeq) return;
    populateTextLayer(entry, viewport);
  }

  async function rerenderAllPages() {
    if (!activeDoc || !renderedPages.length) return;
    cancelActiveRenders();
    renderSeq += 1;
    const mySeq = renderSeq;
    for (const entry of renderedPages) {
      if (renderSeq !== mySeq || !activeDoc) return;
      const page = await activeDoc.getPage(entry.pageNumber);
      if (renderSeq !== mySeq) return;
      await renderSinglePage(page, entry, mySeq);
    }
    if (renderSeq !== mySeq) return;
    renderFloatingBar();
    if (findQuery.trim()) applyHighlights();
  }

  function mountStageChrome() {
    if (!stageEl) return;
    findInputEl = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "search",
        className: "pdf-find-input",
        placeholder: "Buscar en el PDF…",
        "aria-label": "Buscar texto dentro del PDF",
        dataset: { pdfFindInput: "1" },
        onInput: (/** @type {Event} */ e) => {
          runSearch(String(/** @type {HTMLInputElement} */ (e.target).value || ""));
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            stepMatch(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            toggleFindBar(false);
          }
        },
      })
    );
    findCountEl = el("span", { className: "pdf-find-count", dataset: { pdfFindCount: "1" }, text: "" });

    const findBar = el("div", { className: "pdf-find-bar hidden", dataset: { pdfFindBar: "1" } }, [
      findInputEl,
      findCountEl,
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfFindPrev: "1" },
          title: "Coincidencia anterior (Shift+Enter)",
          "aria-label": "Coincidencia anterior",
          onClick: () => stepMatch(-1),
        },
        [svgIcon("arrowUp", 11)]
      ),
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfFindNext: "1" },
          title: "Siguiente coincidencia (Enter)",
          "aria-label": "Siguiente coincidencia",
          onClick: () => stepMatch(1),
        },
        [svgIcon("arrowDown", 11)]
      ),
      el(
        "button",
        {
          type: "button",
          className: "pdf-float-btn",
          dataset: { pdfFindClose: "1" },
          title: "Cerrar búsqueda (Esc)",
          "aria-label": "Cerrar búsqueda en PDF",
          onClick: () => toggleFindBar(false),
        },
        [svgIcon("close", 11)]
      ),
    ]);
    findBarEl = findBar;

    const pages = el("div", { className: "pdf-pages-stack" });
    pagesEl = pages;
    const scroll = el(
      "div",
      {
        className: "pdf-canvas-scroll",
        onScroll: () => updateCurrentPageFromScroll(),
      },
      [pages]
    );
    scrollEl = scroll;

    scroll.addEventListener("copy", (/** @type {Event} */ e) => {
      try {
        const sel = typeof window !== "undefined" ? window.getSelection?.() : null;
        const cleaned = normalizePdfSelectionText(sel ? sel.toString() : "");
        if (cleaned && /** @type {ClipboardEvent} */ (e).clipboardData) {
          /** @type {ClipboardEvent} */ (e).clipboardData?.setData("text/plain", cleaned);
          e.preventDefault();
        }
      } catch {
        // Allow default browser copy fallback
      }
    });

    const floatingBar = el("div", {
      className: "pdf-floating-bar",
      role: "toolbar",
      "aria-label": "Controles del visor PDF",
      dataset: { pdfFloatingBar: "1" },
    });
    floatingBarEl = floatingBar;

    stageEl.replaceChildren(findBar, scroll, floatingBar);
    stageEl.classList.remove("hidden");
  }

  /**
   * Loads a PDF Blob into the interactive pdf.js stage. Returns `true` on success,
   * or `false` if unavailable/unparseable so the caller can fall back to iframe preview.
   * @param {Blob | null} blob
   * @returns {Promise<boolean>}
   */
  async function openBlob(blob) {
    if (!stageEl || !blob || typeof blob.arrayBuffer !== "function") return false;
    clear();
    const myDocSeq = docSeq;
    const myRenderSeq = renderSeq;

    try {
      const [pdfjs, rawBuf] = await Promise.all([loadPdfJs(), blob.arrayBuffer()]);
      if (docSeq !== myDocSeq) return true;
      const bytes = new Uint8Array(rawBuf);
      const loadingTask = pdfjs.getDocument({
        data: bytes.slice(),
        useWasm: false,
        useSystemFonts: true,
        verbosity: 0,
      });
      const pdfDoc = await loadingTask.promise;
      if (docSeq !== myDocSeq) {
        Promise.resolve(pdfDoc.destroy?.()).catch(() => {});
        return true;
      }

      activeDoc = pdfDoc;
      numPages = Math.max(1, Number(pdfDoc.numPages || 1));
      currentPage = 1;
      activeFlag = true;
      mountStageChrome();
      renderFloatingBar();

      for (let pageNumber = 1; pageNumber <= numPages; pageNumber += 1) {
        if (docSeq !== myDocSeq || renderSeq !== myRenderSeq) return true;
        const page = await pdfDoc.getPage(pageNumber);
        if (docSeq !== myDocSeq || renderSeq !== myRenderSeq) return true;
        const textContent = await page.getTextContent().catch(() => ({ items: [] }));
        const rawItems = Array.isArray(textContent?.items) ? textContent.items : [];

        const canvasEl = /** @type {HTMLCanvasElement} */ (
          el("canvas", { className: "pdf-page-canvas" })
        );
        const textLayerEl = el("div", { className: "pdf-text-layer" });
        const shellEl = el(
          "div",
          { className: "pdf-page-shell", dataset: { pageNumber: String(pageNumber) } },
          [canvasEl, textLayerEl]
        );
        pagesEl?.appendChild(shellEl);

        /** @type {RenderedPageEntry} */
        const entry = {
          pageNumber,
          baseRotation: Number(page.rotate || 0),
          shellEl,
          canvasEl,
          textLayerEl,
          rawItems,
          spanEls: [],
          cleanText: formatPdfPageText(rawItems),
        };
        renderedPages.push(entry);
        await renderSinglePage(page, entry, myRenderSeq);
      }

      if (docSeq === myDocSeq) renderFloatingBar();
      return true;
    } catch {
      if (docSeq === myDocSeq) clear();
      return false;
    }
  }

  /**
   * Handles keyboard shortcuts while the PDF modal is open.
   * Returns `true` when consumed (preventing outer modal shortcuts / Escape close).
   * @param {KeyboardEvent} e
   * @returns {boolean}
   */
  function handleKeydown(e) {
    if (!activeFlag) return false;
    const mod = Boolean(e.metaKey || e.ctrlKey) && !e.altKey;
    const key = String(e.key || "").toLowerCase();

    if (mod && key === "f") {
      e.preventDefault();
      toggleFindBar(true);
      return true;
    }
    if (e.key === "Escape" && findOpen) {
      e.preventDefault();
      toggleFindBar(false);
      return true;
    }
    return false;
  }

  return {
    openBlob,
    clear,
    isActive: () => activeFlag,
    isFindOpen: () => findOpen,
    getState: () => ({
      active: activeFlag,
      numPages,
      currentPage,
      zoomMode,
      zoomFactor,
      extraRotation,
      findOpen,
      findQuery,
      matchCount: matches.length,
      activeMatchIdx,
    }),
    toggleFindBar,
    runSearch,
    stepMatch,
    rotateClockwise,
    setZoom,
    copyCleanText,
    handleKeydown,
  };
}
