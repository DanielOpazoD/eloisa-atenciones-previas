// Tests for Clinician Signature & Stamp (`Firma y Timbre`) across all 4 official HHR order forms:
// 1. Solicitud de exámenes de laboratorio (HTML)
// 2. Solicitud de imagenología (PDF)
// 3. Encuesta de medio de contraste (PDF)
// 4. Consentimiento informado (PDF)
// 100% synthetic data — ZERO PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as clinical from "../lib/clinical/index.js";
import {
  createDocumentSigningStore,
  emptySigningProfile,
  findOpaqueContentBounds,
  normalizeSigningProfile,
  removeNearWhiteBackground,
} from "../ui/document-signing-assets.js";
import { createOrderSigningPanel, resolveOrderClinicianScope } from "../ui/order-signing-panel.js";
import { createLabOrderModal } from "../ui/lab-order-modal.js";
import { createImagingOrderModal } from "../ui/imaging-order-modal.js";
import { createSigningSyncItem } from "../ui/account-sync-items.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { loadBundledPdfLib, TINY_PNG } from "./helpers/pdf-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const PNG_BASE64 = Buffer.from(TINY_PNG).toString("base64");
const SYNTHETIC_SIG_URL = `data:image/png;base64,${PNG_BASE64}`;
const SYNTHETIC_STAMP_URL = `data:image/png;base64,${PNG_BASE64}`;

function makeFakeIdb() {
  const store = new Map();
  return {
    open() {
      /** @type {any} */
      const req = {};
      queueMicrotask(() => {
        req.result = {
          createObjectStore() {},
          close() {},
          transaction(_name, _mode) {
            /** @type {any} */
            const tx = {
              objectStore() {
                return {
                  get(key) {
                    /** @type {any} */
                    const getReq = {};
                    queueMicrotask(() => {
                      getReq.result = store.has(key) ? structuredClone(store.get(key)) : undefined;
                      getReq.onsuccess?.();
                      queueMicrotask(() => tx.oncomplete?.());
                    });
                    return getReq;
                  },
                  put(val, key) {
                    store.set(key, structuredClone(val));
                  },
                };
              },
              abort() {
                queueMicrotask(() => tx.onabort?.());
              },
            };
            return tx;
          },
        };
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

function makeSampleAttention() {
  return clinical.normalizeAttention({
    Id: 990101,
    IdCita: 880101,
    IdNodo: 5576,
    Fecha: "20261205 093000",
    RutPaciente: "152345678",
    NombreCompleto: "Camila Andrea Soto Pérez",
    FechaNacimiento: "19850320 000000",
    IdSexo: 2,
    TipoDeAtencion: "Consulta Morbilidad",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Profesional Prueba", Instrumento: "Médico" }],
    Diagnosticos: [{ DescripcionDiagnostico: "Cefalea tensional (Confirmada)", EsAuge: false }],
  });
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

test("lib/clinical/order-signing validates data URLs, decodes bytes, resolves fallbacks, and computes exact PDF rects", () => {
  assert.equal(clinical.isSafeSigningDataUrl(SYNTHETIC_SIG_URL), true);
  assert.equal(clinical.isSafeSigningDataUrl("data:image/jpeg;base64,/9j/4AAQ"), true);
  assert.equal(clinical.isSafeSigningDataUrl("data:image/svg+xml;base64,PHN2Zz4="), false);
  assert.equal(clinical.isSafeSigningDataUrl("javascript:alert(1)"), false);
  assert.equal(clinical.isSafeSigningDataUrl("https://evil.example/sig.png"), false);
  assert.equal(clinical.isSafeSigningDataUrl(""), false);

  const decoded = clinical.decodeSigningImageDataUrl(SYNTHETIC_SIG_URL);
  assert.ok(decoded);
  assert.equal(decoded.format, "png");
  assert.equal(decoded.bytes.length, TINY_PNG.length);
  assert.equal(decoded.bytes[0], 137);
  assert.equal(decoded.bytes[1], 80);
  assert.equal(clinical.decodeSigningImageDataUrl("data:image/svg+xml;base64,AA=="), null);

  // Bounds clamping per form
  const clampedImg = clinical.normalizeOrderSigningBox({ x: 250, y: -15, width: 999 }, "solicitud", "signature");
  assert.deepEqual(clampedImg, { x: 98, y: 2, width: 55 });
  const clampedLab = clinical.normalizeOrderSigningBox({ x: -10, y: 400, width: 2 }, "lab", "stamp");
  assert.deepEqual(clampedLab, { x: 5, y: 140, width: 8 });

  // Asset resolution: prefers explicit ID -> HHR default -> neutralStamp fallback -> first valid; ignores invalid URLs
  const profile = {
    assets: [
      { id: "bad-sig", kind: "signature", name: "Mala", neutral: false, dataUrl: "javascript:bad" },
      { id: "sig-1", kind: "signature", name: "Firma 1", neutral: false, dataUrl: SYNTHETIC_SIG_URL },
      { id: "st-neu", kind: "stamp", name: "Timbre Neutro", neutral: true, dataUrl: SYNTHETIC_STAMP_URL },
    ],
    defaults: { neutralStamp: "st-neu" },
    orderSigning: { enabled: { signature: true, stamp: true } },
  };
  assert.equal(clinical.resolveOrderSigningAsset(profile, "signature")?.id, "sig-1");
  assert.equal(clinical.resolveOrderSigningAsset(profile, "stamp")?.id, "st-neu");
  assert.equal(clinical.resolveOrderSigningAsset(profile, "signature", ""), null);

  const resolved = clinical.resolveOrderSigningForDoc(profile, "encuesta", { includeStamp: false });
  assert.equal(resolved.signature?.id, "sig-1");
  assert.deepEqual(resolved.signature?.placement, clinical.ORDER_SIGNING_DEFAULTS.encuesta.signature);
  assert.equal(resolved.stamp, null);

  // PDF rect calculation: maps top-left % center to bottom-left PDF points and clamps tall images to maxHeightPct
  const wideRect = clinical.computeOrderSigningPdfRect({
    box: { x: 50, y: 80, width: 20 },
    docId: "solicitud",
    kind: "signature",
    pageWidth: 600,
    pageHeight: 900,
    imgWidth: 400,
    imgHeight: 100, // 4:1 wide signature
    maxHeightPct: 11,
  });
  assert.ok(wideRect);
  assert.equal(wideRect.width, 120);
  assert.equal(wideRect.height, 30);
  assert.equal(wideRect.x, 240); // center 300 - 60
  assert.equal(wideRect.y, 165); // center 180 (20% from bottom) - 15

  const tallRect = clinical.computeOrderSigningPdfRect({
    box: { x: 80, y: 85, width: 30 },
    docId: "solicitud",
    kind: "stamp",
    pageWidth: 600,
    pageHeight: 900,
    imgWidth: 100,
    imgHeight: 200, // 1:2 tall stamp -> hits 11% height cap (99pt) when explicit maxHeightPct=11
    maxHeightPct: 11,
  });
  assert.ok(tallRect);
  assert.equal(tallRect.height, 99);
  assert.equal(tallRect.width, 49.5);

  // Square 1:1 stamp scales freely across 10% -> 25% -> 40% under default ORDER_SIGNING_MAX_HEIGHT_PCT on all 3 PDF forms
  /** @type {readonly ["solicitud" | "encuesta" | "consentimiento", number, number][]} */
  const pdfCases = [
    ["solicitud", 612, 936],
    ["encuesta", 612, 792],
    ["consentimiento", 595.3, 841.9],
  ];
  for (const [docId, pageWidth, pageHeight] of pdfCases) {
    const rSmall = clinical.computeOrderSigningPdfRect({
      box: { x: 50, y: 80, width: 10 },
      docId,
      kind: "stamp",
      pageWidth,
      pageHeight,
      imgWidth: 300,
      imgHeight: 300,
    });
    const rMid = clinical.computeOrderSigningPdfRect({
      box: { x: 50, y: 80, width: 25 },
      docId,
      kind: "stamp",
      pageWidth,
      pageHeight,
      imgWidth: 300,
      imgHeight: 300,
    });
    const rLarge = clinical.computeOrderSigningPdfRect({
      box: { x: 50, y: 80, width: 40 },
      docId,
      kind: "stamp",
      pageWidth,
      pageHeight,
      imgWidth: 300,
      imgHeight: 300,
    });
    assert.ok(rSmall && rMid && rLarge);
    assert.ok(rSmall.width < rMid.width && rMid.width < rLarge.width, `${docId} square stamp width grows linearly`);
    assert.ok(rSmall.height < rMid.height && rMid.height < rLarge.height, `${docId} square stamp height grows linearly`);
  }
  assert.equal(clinical.parseAspectRatio("612 / 936"), 612 / 936);
});

test("findOpaqueContentBounds trims excess transparent margins around ink while leaving tight/blank images alone", () => {
  // 20x20 image with ink only in the center 4x4 box (x: 8..11, y: 8..11)
  const w = 20;
  const h = 20;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 8; y <= 11; y += 1) {
    for (let x = 8; x <= 11; x += 1) {
      rgba[(y * w + x) * 4 + 3] = 255;
    }
  }
  const crop = findOpaqueContentBounds(rgba, w, h, 2);
  assert.deepEqual(crop, { sx: 6, sy: 6, sw: 8, sh: 8 });

  // Blank image returns null
  assert.equal(findOpaqueContentBounds(new Uint8ClampedArray(w * h * 4), w, h, 2), null);

  // Already tight image returns null
  const full = new Uint8ClampedArray(w * h * 4);
  for (let i = 3; i < full.length; i += 4) full[i] = 255;
  assert.equal(findOpaqueContentBounds(full, w, h, 2), null);
});

test("removeNearWhiteBackground strips white paper, preserves dark/colored ink, and leaves transparent PNGs untouched", () => {
  // Opaque white-paper image: [pure white, soft gray edge, dark blue ink, red stamp]
  const opaque = new Uint8ClampedArray([
    255, 255, 255, 255,
    225, 225, 225, 255,
    18, 35, 130, 255,
    190, 25, 40, 255,
  ]);
  assert.equal(removeNearWhiteBackground(opaque), true);
  assert.equal(opaque[3], 0, "pure white pixel becomes fully transparent");
  assert.ok(opaque[7] > 0 && opaque[7] < 255, "soft near-white edge gets smooth anti-aliased alpha");
  assert.equal(opaque[11], 255, "dark blue handwriting ink stays fully opaque");
  assert.equal(opaque[15], 255, "colored stamp ink stays fully opaque");

  // Already transparent PNG (>5% transparent pixels) must be left untouched
  const alreadyTransparent = new Uint8ClampedArray([
    255, 255, 255, 0,
    255, 255, 255, 255,
    15, 15, 15, 255,
    250, 250, 250, 255,
  ]);
  assert.equal(removeNearWhiteBackground(alreadyTransparent), false);
  assert.equal(alreadyTransparent[7], 255);
});

test("buildLabRequestPrintHtml embeds validated signature and stamp on every copy and ignores unsafe URLs", () => {
  const html = clinical.buildLabRequestPrintHtml(
    {
      copies: 2,
      patient: { name: "Camila Soto Pérez", run: "15.234.567-8", birthDate: "1985-03-20" },
      diagnosis: "Control",
      procedencia: "Policlínico",
      selected: ["bioquimica|CREATININA"],
      medico: "Dr. Profesional Prueba",
      signing: {
        signature: { dataUrl: SYNTHETIC_SIG_URL, placement: { x: 35, y: 14, width: 30 } },
        stamp: { dataUrl: SYNTHETIC_STAMP_URL, placement: { x: 75, y: 10, width: 26 } },
      },
    },
    new Date(2026, 11, 5)
  );
  assert.equal((html.match(/class="lab-signing-img is-signature"/g) || []).length, 2);
  assert.equal((html.match(/class="lab-signing-img is-stamp"/g) || []).length, 2);
  assert.ok(html.includes('style="left:35%;top:14%;width:30%"'));
  assert.ok(html.includes('style="left:75%;top:10%;width:26%"'));

  const unsafeHtml = clinical.buildLabRequestPrintHtml({
    copies: 1,
    patient: { name: "Camila Soto Pérez", run: "15.234.567-8" },
    signing: {
      signature: { dataUrl: "javascript:alert(1)" },
      stamp: { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
    },
  });
  assert.equal(unsafeHtml.includes('<img class="lab-signing-img'), false);
  assert.equal(unsafeHtml.includes("javascript:"), false);
});

test("fillImagingPdf and mergeImagingPdfs embed real signature & stamp PNGs onto all 3 official HHR PDFs", async () => {
  const pdfLib = loadBundledPdfLib();
  const view = clinical.buildImagingPatientView(
    { name: "Camila Soto Pérez", run: "15.234.567-8", birthDate: "1985-03-20", diagnosis: "Cefalea" },
    new Date(2026, 11, 5)
  );
  /** @type {Record<string, Uint8Array>} */
  const buffersByDocId = {};
  /** @type {Record<string, any>} */
  const signingByDoc = {};

  for (const docId of clinical.IMAGING_DOC_ORDER) {
    const template = clinical.IMAGING_DOCUMENTS[docId];
    const templateBytes = fs.readFileSync(path.join(ROOT_DIR, template.pdf));
    buffersByDocId[docId] = templateBytes;
    const signing = {
      signature: {
        dataUrl: SYNTHETIC_SIG_URL,
        placement: clinical.ORDER_SIGNING_DEFAULTS[docId].signature,
      },
      stamp: {
        dataUrl: SYNTHETIC_STAMP_URL,
        placement: clinical.ORDER_SIGNING_DEFAULTS[docId].stamp,
      },
    };
    signingByDoc[docId] = signing;

    const unsignedBytes = await clinical.fillImagingPdf({
      pdfLib,
      template,
      templateBytes,
      view,
      physician: "Dr. Profesional Prueba",
    });
    const signedBytes = await clinical.fillImagingPdf({
      pdfLib,
      template,
      templateBytes,
      view,
      physician: "Dr. Profesional Prueba",
      signing,
    });
    assert.equal(Buffer.from(signedBytes.slice(0, 4)).toString("ascii"), "%PDF");
    assert.ok(
      signedBytes.length > unsignedBytes.length,
      `${docId} signed PDF (${signedBytes.length}B) should embed image streams over unsigned (${unsignedBytes.length}B)`
    );
    const reloaded = await pdfLib.PDFDocument.load(signedBytes);
    assert.equal(reloaded.getPageCount(), 1);
  }

  const mergedSigned = await clinical.mergeImagingPdfs({
    pdfLib,
    docIds: clinical.IMAGING_DOC_ORDER,
    buffersByDocId,
    view,
    physician: "Dr. Profesional Prueba",
    signingByDoc,
  });
  const mergedUnsigned = await clinical.mergeImagingPdfs({
    pdfLib,
    docIds: clinical.IMAGING_DOC_ORDER,
    buffersByDocId,
    view,
    physician: "Dr. Profesional Prueba",
  });
  const mergedDoc = await pdfLib.PDFDocument.load(mergedSigned);
  assert.equal(mergedDoc.getPageCount(), 3);
  assert.ok(mergedSigned.length > mergedUnsigned.length);
});

test("ui/lab-order-modal & ui/imaging-order-modal isolate signatures per clinician, support upload/toggle/drag, and print signed forms", async () => {
  const domEnv = installFakeDom();
  const signingStore = createDocumentSigningStore(/** @type {any} */ (makeFakeIdb()));
  const att = makeSampleAttention();
  const pdfLib = loadBundledPdfLib();
  const templateBytesByPath = Object.fromEntries(
    clinical.IMAGING_DOC_ORDER.map((id) => {
      const rel = clinical.IMAGING_DOCUMENTS[id].pdf;
      return [rel, fs.readFileSync(path.join(ROOT_DIR, rel))];
    })
  );

  try {
    // 1) Pre-populate Dr. A (5576:100001) only via store, keep Dr. B (5576:200002) empty
    await signingStore.add("5576:100001", {
      id: "sig-doc-a",
      kind: "signature",
      name: "Firma Dra A",
      neutral: false,
      dataUrl: SYNTHETIC_SIG_URL,
    });
    await signingStore.add("5576:100001", {
      id: "st-doc-a",
      kind: "stamp",
      name: "Timbre Dra A",
      neutral: false,
      dataUrl: SYNTHETIC_STAMP_URL,
    });

    // Save custom placement for one doc and verify sibling docs stay intact
    const savedPrefs = await signingStore.savePreferences("5576:100001", {
      orderSigning: { placements: { encuesta: { signature: { x: 26, y: 84, width: 18 } } } },
    });
    assert.equal(savedPrefs.orderSigning.placements.encuesta.signature.x, 26);
    assert.deepEqual(
      savedPrefs.orderSigning.placements.solicitud.signature,
      clinical.ORDER_SIGNING_DEFAULTS.solicitud.signature
    );

    // 2) Lab Order Modal: Dr. A sees signature + stamp active, prints signed HTML, toggles stamp off
    const printedHtmlPayloads = [];
    const labModalEl = createFakeElement("div");
    labModalEl.classList.add("hidden");
    const labModal = createLabOrderModal({
      modalEl: /** @type {any} */ (labModalEl),
      clinical,
      pdfViewer: {
        printHtmlString: (p) => printedHtmlPayloads.push(p),
        openHtmlString: (p) => printedHtmlPayloads.push(p),
      },
      loadLogoDataUrl: async () => "",
      loadStoredGroups: async () => [],
      saveStoredGroups: () => {},
      signingStore,
      getClinicianScope: (session) => resolveOrderClinicianScope(null, session),
      readSigningImageImpl: async (file, kind) => ({
        id: `up-${kind}`,
        kind,
        name: file.name,
        neutral: false,
        dataUrl: kind === "signature" ? SYNTHETIC_SIG_URL : SYNTHETIC_STAMP_URL,
      }),
    });

    await labModal.open(att, { nodeId: 5576, fnpId: 100001, doctorName: "Dra. A" });
    await flushMicrotasks();

    // Live FIRMA preview should be visible with both overlays and scale freely via slider & corner resize handle
    assert.equal(labModalEl.querySelectorAll("[data-signing-overlay]").length, 2);
    const labExpandBtn = labModalEl.querySelector('[data-signing-expand="1"]');
    assert.ok(labExpandBtn);
    labExpandBtn.click();
    const labSigSliderW = /** @type {any} */ (labModalEl.querySelector('input[aria-label="Tamaño de firma"]'));
    assert.ok(labSigSliderW);
    labSigSliderW.value = "62";
    labSigSliderW.dispatch("input");
    const labSigOverlay = /** @type {any} */ (labModalEl.querySelector('[data-signing-overlay="signature"]'));
    assert.equal(labSigOverlay.style.width, "62%", "Lab signature overlay scales immediately from Tamaño slider");

    // Click Print -> HTML contains both signature & stamp with resized width=62%
    const labPrintBtn = labModalEl.querySelector('[data-order-action="print"]');
    assert.ok(labPrintBtn);
    labPrintBtn.click();
    await flushMicrotasks();
    assert.equal(printedHtmlPayloads.length, 1);
    assert.ok(printedHtmlPayloads[0].html.includes('class="lab-signing-img is-signature"'));
    assert.ok(printedHtmlPayloads[0].html.includes("width:62%"));
    assert.ok(printedHtmlPayloads[0].html.includes('class="lab-signing-img is-stamp"'));

    // Quick-toggle stamp OFF in 1 click -> preview updates to 1 overlay & next print omits stamp
    const stampQuickToggle = /** @type {any} */ (labModalEl.querySelector('[data-signing-toggle="stamp"]'));
    assert.ok(stampQuickToggle);
    stampQuickToggle.checked = false;
    stampQuickToggle.dispatch("change");
    assert.equal(labModalEl.querySelectorAll("[data-signing-overlay]").length, 1);

    labPrintBtn.click();
    await flushMicrotasks();
    assert.equal(printedHtmlPayloads.length, 2);
    assert.ok(printedHtmlPayloads[1].html.includes('class="lab-signing-img is-signature"'));
    assert.equal(printedHtmlPayloads[1].html.includes('class="lab-signing-img is-stamp"'), false);
    labModal.close();

    // Re-enable stamp for Dr. A before testing Imaging Modal
    await signingStore.savePreferences("5576:100001", {
      orderSigning: { enabled: { signature: true, stamp: true } },
    });

    // 3) Clinician isolation: Dr. B opens Lab Modal -> sees 0 overlays & uploads own signature cleanly
    await labModal.open(att, { nodeId: 5576, fnpId: 200002, doctorName: "Dr. B" });
    await flushMicrotasks();
    assert.equal(labModalEl.querySelectorAll("[data-signing-overlay]").length, 0);
    assert.ok(collectText(labModalEl).includes("Sin firma"));

    // Expand drawer and upload a signature for Dr. B
    const expandBtn = labModalEl.querySelector('[data-signing-expand="1"]');
    assert.ok(expandBtn);
    expandBtn.click();
    const sigFileInput = /** @type {any} */ (labModalEl.querySelector('[data-signing-upload="signature"]'));
    assert.ok(sigFileInput);
    sigFileInput.files = [{ name: "mi_firma_b.png", size: 64 }];
    sigFileInput.dispatch("change");
    await flushMicrotasks();
    assert.equal(labModalEl.querySelectorAll("[data-signing-overlay]").length, 1);
    const drBProfile = await signingStore.load("5576:200002");
    assert.equal(drBProfile.assets.length, 1);
    assert.equal(drBProfile.assets[0].name, "mi_firma_b.png");
    labModal.close();

    // 4) Imaging Order Modal: Dr. A sees live overlays across all 3 forms, click does not drop X, drag updates placement, 3-in-1 signs all 3 pages
    const printedPdfs = [];
    const imgModalEl = createFakeElement("div");
    imgModalEl.classList.add("hidden");
    const imgModal = createImagingOrderModal({
      modalEl: /** @type {any} */ (imgModalEl),
      clinical,
      pdfViewer: {
        printPdfBlob: async (p) => printedPdfs.push(p),
        openPdfBlob: (p) => printedPdfs.push(p),
      },
      getAssetUrl: (rel) => rel,
      loadPdfLib: async () => pdfLib,
      fetchImpl: /** @type {any} */ (async (url) => ({
        ok: true,
        arrayBuffer: async () => {
          const buf = templateBytesByPath[String(url)];
          return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
        },
      })),
      signingStore,
      getClinicianScope: (session) => resolveOrderClinicianScope(null, session),
    });

    imgModal.open(att, { nodeId: 5576, fnpId: 100001, doctorName: "Dra. A" });
    await flushMicrotasks();

    // All 3 tabs show signature & stamp live overlays
    assert.equal(imgModalEl.querySelectorAll("[data-signing-overlay]").length, 2, "Solicitud shows sig + stamp");
    const encuestaTab = imgModalEl.querySelector('[data-doc="encuesta"]');
    assert.ok(encuestaTab);
    encuestaTab.click();
    assert.equal(imgModalEl.querySelectorAll("[data-signing-overlay]").length, 2, "Encuesta shows sig + stamp");
    const consentTab = imgModalEl.querySelector('[data-doc="consentimiento"]');
    assert.ok(consentTab);
    consentTab.click();
    assert.equal(imgModalEl.querySelectorAll("[data-signing-overlay]").length, 2, "Consentimiento shows sig + stamp");

    // Clicking a signing overlay must NOT drop a stray X mark on the canvas
    const sigOverlay = /** @type {any} */ (imgModalEl.querySelector('[data-signing-overlay="signature"]'));
    assert.ok(sigOverlay);
    sigOverlay.click();
    assert.equal(imgModalEl.querySelectorAll(".imaging-mark").length, 0);

    // Dragging the signature overlay shifts its position without dropping any X mark
    const dispatchWin = (type, evt) => {
      for (const fn of domEnv.winListeners.get(type) || []) fn(evt);
    };
    const initialLeft = sigOverlay.style.left;
    sigOverlay.dispatch("pointerdown", { button: 0, clientX: 100, clientY: 100 });
    dispatchWin("pointermove", { clientX: 140, clientY: 70 });
    dispatchWin("pointerup", { clientX: 140, clientY: 70 });
    const updatedSigOverlay = /** @type {any} */ (
      imgModalEl.querySelector('[data-signing-overlay="signature"]')
    );
    assert.notEqual(updatedSigOverlay.style.left, initialLeft, "drag updates overlay coordinates");
    assert.equal(imgModalEl.querySelectorAll(".imaging-mark").length, 0);

    // Dragging the corner resize handle scales overlay width linearly without dropping X marks
    const resizeHandle = /** @type {any} */ (imgModalEl.querySelector('[data-signing-resize="signature"]'));
    assert.ok(resizeHandle);
    const widthBeforeResize = parseFloat(updatedSigOverlay.style.width);
    resizeHandle.dispatch("pointerdown", { button: 0, clientX: 200, clientY: 200 });
    dispatchWin("pointermove", { clientX: 240, clientY: 220 });
    dispatchWin("pointerup", { clientX: 240, clientY: 220 });
    const resizedSigOverlay = /** @type {any} */ (
      imgModalEl.querySelector('[data-signing-overlay="signature"]')
    );
    assert.ok(
      parseFloat(resizedSigOverlay.style.width) > widthBeforeResize,
      "corner resize handle grows signature width cleanly"
    );
    assert.equal(imgModalEl.querySelectorAll(".imaging-mark").length, 0);

    // Expanding drawer and clicking "Restablecer posición" restores calibrated default for Consentimiento
    const imgExpandBtn = imgModalEl.querySelector('[data-signing-expand="1"]');
    assert.ok(imgExpandBtn);
    imgExpandBtn.click();
    const resetBtn = imgModalEl.querySelector('button[title*="posición calibrada"]');
    assert.ok(resetBtn);
    resetBtn.click();
    const resetSigOverlay = /** @type {any} */ (
      imgModalEl.querySelector('[data-signing-overlay="signature"]')
    );
    assert.equal(resetSigOverlay.style.left, initialLeft, "reset restores calibrated default X");

    // 3-in-1 prints a valid 3-page signed PDF
    const printAllBtn = imgModalEl.querySelector('[data-order-action="print-all"]');
    assert.ok(printAllBtn);
    const pdfReady = new Promise((resolve) => {
      const origPrint = printedPdfs.push.bind(printedPdfs);
      printedPdfs.push = (...args) => {
        const res = origPrint(...args);
        resolve(args[0]);
        return res;
      };
    });
    printAllBtn.click();
    let timer;
    try {
      await Promise.race([
        pdfReady,
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `Timed out waiting for 3-in-1 PDF. Feedback: ${imgModalEl.querySelector(".order-feedback")?.textContent}`
                )
              ),
            3000
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    assert.equal(printedPdfs.length, 1);
    const loadedMerged = await pdfLib.PDFDocument.load(printedPdfs[0].bytes);
    assert.equal(loadedMerged.getPageCount(), 3);
    imgModal.close();

    // 5) Unauthenticated panel shows notice and disables upload buttons
    const noSessionPanel = createOrderSigningPanel({
      clinical,
      signingStore,
      initialDocId: "lab",
    });
    await noSessionPanel.load("");
    assert.equal(noSessionPanel.el.querySelector(".order-signing-notice").classList.contains("hidden"), false);
    noSessionPanel.destroy();
  } finally {
    domEnv.restore();
  }
});

test("Account Sync preserves orderSigning toggles and calibrated per-form placements across computers", async () => {
  const profilesA = new Map();
  const profilesB = new Map();
  const makeStore = (map) => ({
    load: async (scope) => normalizeSigningProfile(map.get(scope)),
    replace: async (scope, next) => void map.set(scope, normalizeSigningProfile(next)),
  });

  const scope = "5576:100001";
  const initial = normalizeSigningProfile({
    ...emptySigningProfile(),
    assets: [
      { id: "firma-sync-01", kind: "signature", name: "Firma Sync", neutral: false, dataUrl: SYNTHETIC_SIG_URL },
    ],
    defaults: { signature: "firma-sync-01" },
    orderSigning: {
      enabled: { signature: true, stamp: false },
      placements: {
        consentimiento: { signature: { x: 61.5, y: 78.5, width: 21 } },
      },
    },
  });
  profilesA.set(scope, initial);

  const itemA = createSigningSyncItem({ signingStore: makeStore(profilesA), getScope: () => scope });
  const itemB = createSigningSyncItem({ signingStore: makeStore(profilesB), getScope: () => scope });

  const doc = await itemA.read();
  const blob = await itemA.readBlob("firma-sync-01");
  await itemB.write(doc, { "firma-sync-01": blob });

  const syncedOnB = profilesB.get(scope);
  assert.ok(syncedOnB);
  assert.equal(syncedOnB.assets.length, 1);
  assert.equal(syncedOnB.orderSigning.enabled.signature, true);
  assert.equal(syncedOnB.orderSigning.enabled.stamp, false);
  assert.deepEqual(syncedOnB.orderSigning.placements.consentimiento.signature, {
    x: 61.5,
    y: 78.5,
    width: 21,
  });
});
