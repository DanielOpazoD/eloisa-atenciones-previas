// @ts-check
/**
 * Floating toolbar, Ctrl/Cmd+F search bar, and text-layer `<mark>` highlight renderer
 * for `ui/pdf-canvas-stage.js`. Strictly XSS-safe (`el` + `textContent` only).
 */
import { el, svgIcon } from "./dom.js";
import {
  buildItemHighlightParts,
  stepPdfZoom,
} from "../lib/clinical/pdf-viewer-text.js";

/**
 * @typedef {import("./pdf-canvas-stage.js").RenderedPageEntry} RenderedPageEntry
 * @typedef {ReturnType<typeof import("../lib/clinical/pdf-viewer-text.js").findPdfTextMatches>} PdfTextMatchList
 */

/**
 * Rewrites each text span's children with `<mark>` highlights for the current search query
 * and scrolls the active match into view.
 * @param {RenderedPageEntry[]} renderedPages
 * @param {PdfTextMatchList} matches
 * @param {number} activeMatchIdx
 */
export function applyTextLayerHighlights(renderedPages, matches, activeMatchIdx) {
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
}

/**
 * Builds and updates the PDF canvas stage's floating controls toolbar and Ctrl+F find bar.
 * @param {{
 *   onSearch: (query: string) => void,
 *   onStepMatch: (delta: number) => void,
 *   onCloseFind: () => void,
 *   onZoomTo: (nextZoom: number) => void,
 *   onFitWidth: () => void,
 *   onRotate: () => void,
 *   onToggleFind: () => void,
 *   onCopyClean: () => void,
 * }} handlers
 */
export function createPdfStageToolbar({
  onSearch,
  onStepMatch,
  onCloseFind,
  onZoomTo,
  onFitWidth,
  onRotate,
  onToggleFind,
  onCopyClean,
}) {
  /** @type {HTMLElement | null} */
  let findBarEl = null;
  /** @type {HTMLInputElement | null} */
  let findInputEl = null;
  /** @type {HTMLElement | null} */
  let findCountEl = null;
  /** @type {HTMLElement | null} */
  let floatingBarEl = null;

  function mount() {
    findInputEl = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "search",
        className: "pdf-find-input",
        placeholder: "Buscar en el PDF…",
        "aria-label": "Buscar texto dentro del PDF",
        dataset: { pdfFindInput: "1" },
        onInput: (/** @type {Event} */ e) => {
          onSearch(String(/** @type {HTMLInputElement} */ (e.target).value || ""));
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onStepMatch(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCloseFind();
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
          onClick: () => onStepMatch(-1),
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
          onClick: () => onStepMatch(1),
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
          onClick: () => onCloseFind(),
        },
        [svgIcon("close", 11)]
      ),
    ]);
    findBarEl = findBar;

    const floatingBar = el("div", {
      className: "pdf-floating-bar",
      role: "toolbar",
      "aria-label": "Controles del visor PDF",
      dataset: { pdfFloatingBar: "1" },
    });
    floatingBarEl = floatingBar;

    return { findBar, floatingBar };
  }

  /**
   * @param {{
   *   open: boolean,
   *   query: string,
   *   matchCount: number,
   *   activeMatchIdx: number,
   * }} state
   */
  function renderFindBar({ open, query, matchCount, activeMatchIdx }) {
    if (!findBarEl) return;
    findBarEl.classList.toggle("hidden", !open);
    if (!open) return;

    if (findCountEl) {
      if (!query.trim()) findCountEl.textContent = "";
      else if (!matchCount) findCountEl.textContent = "0 / 0";
      else findCountEl.textContent = `${activeMatchIdx + 1} / ${matchCount}`;
      findCountEl.classList.toggle("is-empty", Boolean(query.trim() && !matchCount));
    }
  }

  /**
   * @param {{
   *   currentPage: number,
   *   numPages: number,
   *   zoomMode: "fit" | "manual",
   *   zoomFactor: number,
   *   extraRotation: 0 | 90 | 180 | 270,
   *   findOpen: boolean,
   * }} state
   */
  function renderFloatingBar({
    currentPage,
    numPages,
    zoomMode,
    zoomFactor,
    extraRotation,
    findOpen,
  }) {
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
          onClick: () => onZoomTo(stepPdfZoom(zoomFactor, "out")),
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
          if (zoomMode === "fit") onZoomTo(1.0);
          else onFitWidth();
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
          onClick: () => onZoomTo(stepPdfZoom(zoomFactor, "in")),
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
          onClick: () => onRotate(),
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
          onClick: () => onToggleFind(),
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
          onClick: () => onCopyClean(),
        },
        [svgIcon("copy", 12)]
      )
    );
  }

  function clearFindInput() {
    if (findInputEl) findInputEl.value = "";
  }

  function focusFindInput() {
    if (findInputEl && typeof findInputEl.focus === "function") {
      findInputEl.focus();
      findInputEl.select?.();
    }
  }

  function reset() {
    findBarEl = null;
    findInputEl = null;
    findCountEl = null;
    floatingBarEl = null;
  }

  return {
    mount,
    renderFindBar,
    renderFloatingBar,
    clearFindInput,
    focusFindInput,
    reset,
  };
}
