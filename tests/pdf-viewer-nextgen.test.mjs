import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizePdfSelectionText,
  formatPdfPageText,
  foldSearchTextWithMap,
  findPdfTextMatches,
  buildItemHighlightParts,
  stepPdfRotation,
  stepPdfZoom,
  multiplyAffine2D,
} from "../lib/clinical/pdf-viewer-text.js";
import { createPdfCanvasStage } from "../ui/pdf-canvas-stage.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

/** Builds a minimal deterministic pdf.js mock without requiring real Canvas/Worker in Node. */
function createMockPdfJs({ pages, failParse = false } = {}) {
  let destroyed = 0;
  /** @type {Array<{ pageNumber: number, scale: number, rotation: number }>} */
  const viewportCalls = [];

  const pdfjs = {
    getDocument: () => ({
      promise: failParse
        ? Promise.reject(new Error("Invalid PDF structure"))
        : Promise.resolve({
            numPages: pages.length,
            getPage: async (pageNumber) => {
              const spec = pages[pageNumber - 1];
              return {
                rotate: spec.rotate || 0,
                getViewport: ({ scale, rotation = 0 }) => {
                  viewportCalls.push({ pageNumber, scale, rotation });
                  const swapped = rotation === 90 || rotation === 270;
                  const baseW = swapped ? spec.height || 842 : spec.width || 595;
                  const baseH = swapped ? spec.width || 595 : spec.height || 842;
                  return {
                    width: baseW * scale,
                    height: baseH * scale,
                    scale,
                    transform: [scale, 0, 0, -scale, 0, baseH * scale],
                  };
                },
                render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
                getTextContent: async () => ({ items: spec.items || [] }),
              };
            },
            destroy: async () => {
              destroyed += 1;
            },
          }),
    }),
  };

  return { pdfjs, viewportCalls, getDestroyed: () => destroyed };
}

test("pdf-viewer-text cleans hyphenated PDF wraps, finds accent-insensitive cross-item matches, and splits highlights", () => {
  const raw =
    "Paciente evoluciona con hiper-\ntensión arterial controlada.\nSin síntomas respiratorios.\n\nIndicaciones:\n- Losartán 50 mg cada 12 horas\n- Control en 30 días";
  const clean = normalizePdfSelectionText(raw);
  assert.equal(
    clean,
    "Paciente evoluciona con hipertensión arterial controlada. Sin síntomas respiratorios.\n\nIndicaciones:\n- Losartán 50 mg cada 12 horas\n- Control en 30 días"
  );

  const formatted = formatPdfPageText([
    { str: "Epicrisis", hasEOL: true },
    { str: "Diagnóstico: neumonía", hasEOL: false },
    { str: "basal derecha", hasEOL: true },
  ]);
  assert.equal(formatted, "Epicrisis Diagnóstico: neumonía basal derecha");

  const folded = foldSearchTextWithMap("Hipertensión");
  assert.equal(folded.folded, "hipertension");
  assert.equal(folded.origIndex.length, "hipertension".length);

  // Cross-item phrase search + accent-insensitivity across 2 pages
  const pages = [
    {
      pageNumber: 1,
      items: [
        { index: 0, text: "Paciente con insuficiencia" },
        { index: 1, text: "cardíaca compensada." },
      ],
    },
    {
      pageNumber: 2,
      items: [
        { index: 0, text: "Control de Insuficiencia Cardiaca en policlínico." },
      ],
    },
  ];
  const hits = findPdfTextMatches(pages, "insuficiencia cardiaca");
  assert.equal(hits.length, 2);
  assert.equal(hits[0].pageNumber, 1);
  assert.equal(hits[0].segments.length, 2);
  assert.equal(hits[1].pageNumber, 2);
  assert.equal(hits[1].segments.length, 1);

  const parts = buildItemHighlightParts("Control de Insuficiencia Cardiaca hoy", [
    { start: 11, end: 33, isCurrent: true },
  ]);
  assert.deepEqual(parts, [
    { text: "Control de ", hit: false, isCurrent: false },
    { text: "Insuficiencia Cardiaca", hit: true, isCurrent: true },
    { text: " hoy", hit: false, isCurrent: false },
  ]);

  assert.equal(stepPdfRotation(0, 90), 90);
  assert.equal(stepPdfRotation(270, 90), 0);
  assert.equal(stepPdfRotation(0, -90), 270);
  assert.ok(stepPdfZoom(1.0, "in") > 1.0);
  assert.ok(stepPdfZoom(1.0, "out") < 1.0);

  const m = multiplyAffine2D([2, 0, 0, -2, 0, 200], [12, 0, 0, 12, 10, 50]);
  assert.deepEqual(m, [24, 0, 0, -24, 20, 100]);
});

test("pdf-canvas-stage renders pages, handles Ctrl+F search/highlights/Esc, rotates 90 deg, copies clean text, and cleans up", async () => {
  const env = installFakeDom();
  try {
    const stageEl = createFakeElement("div");
    stageEl.classList.add("hidden");
    /** @type {string[]} */
    const toasts = [];
    /** @type {string[]} */
    const copied = [];

    const mock = createMockPdfJs({
      pages: [
        {
          width: 595,
          height: 842,
          rotate: 0,
          items: [
            { str: "EPICRISIS", hasEOL: true, width: 80, transform: [12, 0, 0, 12, 40, 760] },
            { str: "Diagnóstico: neumonía", hasEOL: false, width: 150, transform: [11, 0, 0, 11, 40, 730] },
            { str: "adquirida en la comunidad", hasEOL: true, width: 160, transform: [11, 0, 0, 11, 200, 730] },
          ],
        },
        {
          width: 595,
          height: 842,
          rotate: 0,
          items: [
            { str: "Evolución favorable de neumonia sin oxígeno.", hasEOL: true, width: 220, transform: [11, 0, 0, 11, 40, 720] },
          ],
        },
      ],
    });

    const stage = createPdfCanvasStage({
      stageEl,
      showToast: (msg) => toasts.push(msg),
      copyText: async (text) => {
        copied.push(text);
      },
      loadPdfJs: async () => mock.pdfjs,
    });

    const pdfBlob = new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: "application/pdf" });
    const ok = await stage.openBlob(pdfBlob);
    assert.equal(ok, true);
    assert.equal(stage.isActive(), true);
    assert.equal(stageEl.classList.contains("hidden"), false);
    assert.equal(stageEl.querySelectorAll(".pdf-page-shell").length, 2);
    assert.ok(stageEl.querySelector("[data-pdf-floating-bar]"));

    // Ctrl+F opens in-PDF find bar
    let prevented = false;
    const consumedFind = stage.handleKeydown({
      key: "f",
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(consumedFind, true);
    assert.equal(prevented, true);
    assert.equal(stage.isFindOpen(), true);

    // Accent-insensitive search across both pages highlights <mark> hits
    stage.runSearch("neumonia");
    assert.equal(stage.getState().matchCount, 2);
    assert.equal(stage.getState().activeMatchIdx, 0);
    assert.equal(stageEl.querySelectorAll("mark.pdf-find-hit").length, 2);
    assert.equal(stageEl.querySelectorAll("mark.pdf-find-hit.is-current").length, 1);
    assert.equal(stageEl.querySelector("[data-pdf-find-count]")?.textContent, "1 / 2");

    // Step to next match -> jumps to page 2
    stage.stepMatch(1);
    assert.equal(stage.getState().activeMatchIdx, 1);
    assert.equal(stage.getState().currentPage, 2);
    assert.equal(stageEl.querySelector("[data-pdf-find-count]")?.textContent, "2 / 2");

    // First Escape closes find bar without closing the PDF modal
    const consumedEsc = stage.handleKeydown({
      key: "Escape",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {},
    });
    assert.equal(consumedEsc, true);
    assert.equal(stage.isFindOpen(), false);
    assert.equal(stageEl.querySelectorAll("mark.pdf-find-hit").length, 0);

    // Second Escape returns false so outer modal closes
    const secondEsc = stage.handleKeydown({
      key: "Escape",
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault: () => {},
    });
    assert.equal(secondEsc, false);

    // Rotate 90 degrees -> re-renders with rotation=90
    await stage.rotateClockwise();
    assert.equal(stage.getState().extraRotation, 90);
    assert.ok(mock.viewportCalls.some((c) => c.rotation === 90));
    assert.ok(toasts.some((t) => /90°/.test(t)));

    // Clean copy of active page when no browser selection exists
    const copiedPage = await stage.copyCleanText();
    assert.equal(copiedPage, "Evolución favorable de neumonia sin oxígeno.");
    assert.equal(copied.at(-1), copiedPage);

    // Clear destroys pdf.js document cleanly
    stage.clear();
    assert.equal(mock.getDestroyed(), 1);
    assert.equal(stage.isActive(), false);
  } finally {
    env.restore();
  }
});

test("pdf-viewer uses interactive canvas stage when available and falls back to iframe if pdf.js rejects", async () => {
  const env = installFakeDom();
  try {
    const dom = {
      pdfModal: createFakeElement("div"),
      pdfModalTitle: createFakeElement("span"),
      pdfDocTabs: createFakeElement("div"),
      pdfLoading: createFakeElement("div"),
      pdfError: createFakeElement("div"),
      pdfStage: createFakeElement("div"),
      pdfFrame: createFakeElement("iframe"),
      pdfImageWrap: createFakeElement("div"),
      pdfImage: createFakeElement("img"),
      btnPdfPrint: createFakeElement("button"),
      btnPdfDownload: createFakeElement("button"),
      btnPdfNewTab: createFakeElement("button"),
      btnPdfClose: createFakeElement("button"),
    };
    dom.pdfModal.classList.add("hidden");
    dom.pdfStage.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");

    const failingMock = createMockPdfJs({ pages: [], failParse: true });
    class SimpleCache {
      constructor() { this.m = new Map(); }
      has(k) { return this.m.has(k); }
      get(k) { return this.m.get(k); }
      set(k, v) { this.m.set(k, v); }
      clear() { this.m.clear(); }
    }
    class SimpleGate {
      constructor() { this.n = 0; }
      next() { this.n += 1; return this.n; }
      isCurrent(t) { return t === this.n; }
      invalidate() { this.n += 1; }
    }

    const viewer = createPdfViewer({
      dom,
      LruCache: SimpleCache,
      RequestGate: SimpleGate,
      callBridge: async () => ({ ok: false }),
      onSessionLost: () => {},
      showToast: () => {},
      loadPdfJs: async () => failingMock.pdfjs,
    });

    viewer.openPdfBlob({
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      title: "Prueba fallback",
      fileName: "prueba.pdf",
    });
    await new Promise((r) => setTimeout(r, 20));

    // When pdf.js rejects, iframe fallback is shown cleanly
    assert.equal(dom.pdfStage.classList.contains("hidden"), true);
    assert.equal(dom.pdfFrame.classList.contains("hidden"), false);
    assert.ok(dom.pdfFrame.src.startsWith("blob:"));
    viewer.close();
  } finally {
    env.restore();
  }
});
