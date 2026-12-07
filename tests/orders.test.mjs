import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import {
  initPrintHost,
  parsePrintHash,
  isSameOriginBlobUrl,
} from "../ui/print-host.js";
import { createDetailView } from "../ui/detail-view.js";
import { createLabOrderModal } from "../ui/lab-order-modal.js";
import { createImagingOrderModal } from "../ui/imaging-order-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { loadBundledPdfLib } from "./helpers/pdf-lib.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function makeSampleAttention(overrides = {}) {
  return clinical.normalizeAttention({
    Id: 910001,
    IdCita: 810001,
    IdNodo: 5576,
    Fecha: "20261203 101500",
    RutPaciente: "152345678",
    NombreCompleto: "María José Ñúñez Pérez",
    FechaNacimiento: "19810514 000000",
    IdSexo: 2,
    TipoDeAtencion: "Consulta Morbilidad",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" }],
    Diagnosticos: [
      { DescripcionDiagnostico: "Hipertensión arterial (Confirmada)", EsAuge: true },
      { DescripcionDiagnostico: "Hipotiroidismo (Sospecha)", EsAuge: false },
    ],
    ...overrides,
  });
}

test("normalizeAttention preserves birthDateRaw and birthDateDisplay and builds ambulatory order draft", () => {
  const att = makeSampleAttention();
  assert.equal(att.birthDateRaw, "1981-05-14");
  assert.equal(att.birthDateDisplay, "14-05-1981");

  const draft = clinical.buildOrderPatientDraft(att, { doctorName: "Dr. Sesion Activa" });
  assert.equal(draft.name, "María Ñúñez Pérez");
  assert.equal(draft.run, "15.234.567-8");
  assert.equal(draft.birthDate, "1981-05-14");
  assert.equal(draft.diagnosis, "Hipertensión arterial, Hipotiroidismo");
  assert.equal(draft.physician, "Dr. Sesion Activa");
  assert.equal(draft.procedencia, "Policlínico");

  const urgAtt = makeSampleAttention({ EsUrgencia: true });
  const urgDraft = clinical.buildOrderPatientDraft(urgAtt, null);
  assert.equal(urgDraft.procedencia, "Urgencia");
  assert.equal(urgDraft.physician, "Dr. Clinico Prueba");

  const view = clinical.buildImagingPatientView(draft, new Date(2026, 11, 4));
  assert.equal(view.nombres, "María");
  assert.equal(view.primerApellido, "Ñúñez");
  assert.equal(view.segundoApellido, "Pérez");
  assert.equal(view.rut, "15.234.567-8");
  assert.equal(view.edad, "45 años");
  assert.equal(view.nacimiento, "14-05-1981");
  assert.equal(view.hoy, "04-12-2026");

  // Direct order-name formatting omits middle names and preserves compound surname particles
  assert.equal(clinical.formatOrderPatientName("Sofía Elena Vargas Soto"), "Sofía Vargas Soto");
  assert.equal(
    clinical.formatOrderPatientName("Juan Carlos Alberto Pérez González"),
    "Juan Pérez González"
  );
  assert.equal(clinical.formatOrderPatientName("Pedro Rojas Silva"), "Pedro Rojas Silva");
  assert.deepEqual(clinical.splitPatientName("Juan Carlos Pérez De La Cruz"), [
    "Juan",
    "Pérez",
    "De La Cruz",
  ]);
  assert.deepEqual(clinical.splitPatientName("María José De La Fuente Rojas"), [
    "María",
    "De La Fuente",
    "Rojas",
  ]);
  assert.deepEqual(clinical.splitPatientName("Juan De La Cruz"), ["Juan", "De La Cruz", ""]);
  assert.equal(clinical.formatOrderPatientName("Ana Pérez"), "Ana Pérez");

  // Chilean/Eloísa empty-surname placeholders ("No Refiere", "No Registra", "Sin Información", "S/A")
  assert.deepEqual(clinical.splitPatientName("Juan Segundo Morales No Refiere"), [
    "Juan",
    "Morales",
    "",
  ]);
  assert.equal(clinical.formatOrderPatientName("Juan Segundo Morales No Refiere"), "Juan Morales");
  assert.equal(clinical.formatOrderPatientName("Juan Morales No Refiere"), "Juan Morales");
  assert.equal(
    clinical.formatOrderPatientName("Ana María De La Cruz No Refiere"),
    "Ana De La Cruz"
  );
  assert.equal(clinical.formatOrderPatientName("Pedro Soto No Registra"), "Pedro Soto");
  assert.equal(clinical.formatOrderPatientName("María Elena Rojas Sin Información"), "María Rojas");
  assert.equal(clinical.formatOrderPatientName("Carlos Vera S/A"), "Carlos Vera");
  assert.equal(clinical.formatOrderPatientName("Juan No Refiere Morales"), "Juan Morales");
  assert.equal(
    clinical.formatOrderPatientName("Juan Carlos No Refiere Pérez Soto"),
    "Juan Pérez Soto"
  );
  const noMaternalView = clinical.buildImagingPatientView(
    { name: "Juan Segundo Morales No Refiere", run: "12.345.678-5" },
    new Date(2026, 11, 4)
  );
  assert.equal(noMaternalView.nombres, "Juan");
  assert.equal(noMaternalView.primerApellido, "Morales");
  assert.equal(noMaternalView.segundoApellido, "");
});

test("lab search aliases, group normalization, and official HTML print builder enforce security and copies bounds", () => {
  assert.equal(clinical.matchesLabExamSearch("HEMOGRAMA", "cbc"), true);
  assert.equal(clinical.matchesLabExamSearch("ELECTROLITOS PLASMATICOS", "elp"), true);
  assert.equal(clinical.matchesLabExamSearch("HEMOGLOBINA GLICOSILADA", "hba1c"), true);
  assert.equal(clinical.matchesLabExamSearch("CREATININA", "pcr"), false);

  const groups = clinical.normalizeLabGroups([
    { name: "Control crónico", keys: ["bioquimica|CREATININA", "hematologia|HEMOGRAMA", "invalid|NOPE"] },
    { name: "  ", keys: ["bioquimica|GLICEMIA"] },
    { name: "Vacío", keys: ["not|valid"] },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].keys, ["bioquimica|CREATININA", "hematologia|HEMOGRAMA"]);

  const html = clinical.buildLabRequestPrintHtml(
    {
      copies: 2,
      patient: {
        name: "Paciente <script>alert(1)</script>",
        run: "15.234.567-8",
        birthDate: "1981-05-14",
      },
      diagnosis: "HTA & DM2",
      ficha: "1234",
      procedencia: "Policlínico",
      fonasaLevel: "B",
      prais: true,
      selected: ["bioquimica|CREATININA", "hematologia|HEMOGRAMA"],
      otros: "Vitamina D <img onerror=x>",
      medico: "Dr. Prueba",
      logoUrl: "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E",
    },
    new Date(2026, 11, 4)
  );

  assert.equal((html.match(/class="lab-order-copy"/g) || []).length, 2);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
  assert.equal(html.includes("14-05-1981"), true);
  assert.equal(html.includes("04-12-2026"), true);
  assert.equal(html.includes("HOSPITAL HANGA ROA"), true);

  assert.throws(
    () => clinical.buildLabRequestPrintHtml({ copies: 0, patient: {} }),
    RangeError
  );
  assert.throws(
    () => clinical.buildLabRequestPrintHtml({ copies: 100, patient: {} }),
    RangeError
  );
});

test("fillImagingPdf and mergeImagingPdfs produce valid PDFs against all 3 real official HHR templates", async () => {
  const PDFLib = loadBundledPdfLib();
  assert.ok(PDFLib && PDFLib.PDFDocument, "Bundled pdf-lib must expose PDFDocument");

  const view = clinical.buildImagingPatientView(
    {
      name: "María José Ñúñez Pérez",
      run: "15.234.567-8",
      birthDate: "1981-05-14",
      diagnosis: "Dolor abdominal — estudio “TAC”\ncon contraste 🩺",
    },
    new Date(2026, 11, 4)
  );

  const buffersByDocId = {};
  for (const docId of clinical.IMAGING_DOC_ORDER) {
    const template = clinical.IMAGING_DOCUMENTS[docId];
    const templateBytes = fs.readFileSync(path.join(ROOT_DIR, template.pdf));
    buffersByDocId[docId] = templateBytes;

    const filled = await clinical.fillImagingPdf({
      pdfLib: PDFLib,
      template,
      templateBytes,
      view,
      physician: "Dr. Daniel Prueba — Policlínico",
      marks: [
        { x: 25, y: 40 },
        { x: 50, y: 60, text: "Sin alergias — ayuno 6h" },
        { x: 999, y: -5 }, // out-of-bounds must be filtered
      ],
    });

    assert.ok(filled instanceof Uint8Array && filled.length > 1000);
    assert.equal(Buffer.from(filled.slice(0, 5)).toString("ascii"), "%PDF-");
    const parsed = await PDFLib.PDFDocument.load(filled);
    assert.equal(parsed.getPageCount(), 1);
  }

  const combined = await clinical.mergeImagingPdfs({
    pdfLib: PDFLib,
    docIds: clinical.IMAGING_DOC_ORDER,
    buffersByDocId,
    view,
    physician: "Dr. Prueba",
    marksByDoc: {
      solicitud: [{ x: 20, y: 30 }],
      encuesta: [{ x: 40, y: 50, text: "CREA 0.8" }],
      consentimiento: [{ x: 15, y: 55 }],
    },
  });

  assert.equal(Buffer.from(combined.slice(0, 5)).toString("ascii"), "%PDF-");
  const combinedParsed = await PDFLib.PDFDocument.load(combined);
  assert.equal(combinedParsed.getPageCount(), 3);
});

test("detail-view patient banner opens the document generator, orders and Exalab for the selected attention", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const att = makeSampleAttention();
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 42, doctorName: "Dr. Clinico Prueba", nodeName: "HHR" },
      activePatient: null,
      rawAttentions: [],
      hitCap: false,
    });
    store.state.myAttentions = [att];
    store.pinAttention(att.id);

    const dom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("article"),
    };

    const triggered = [];
    const view = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: (a, action) => triggered.push({ id: a.id, action }),
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });

    view.render();

    const trigger = dom.detailBody.querySelector(".actions-menu-trigger");
    const menu = dom.detailBody.querySelector(".actions-menu");
    assert.ok(trigger && menu, "Actions trigger and menu must render inside green patient banner");
    assert.equal(menu.classList.contains("hidden"), true);

    trigger.click();
    assert.equal(menu.classList.contains("hidden"), false);
    assert.equal(view.isMenuOpen(), true);

    // Hydration re-render must NOT close the Actions menu under the cursor
    view.render({ deferIfMenuOpen: true });
    assert.equal(view.isMenuOpen(), true);

    const items = menu.querySelectorAll(".actions-menu-item");
    assert.deepEqual(Array.from(items, (item) => item.dataset.clinicalAction), [
      "generate-document", "lab", "imaging", "mmrad", "syslab", "exalab", "ai",
    ]);

    menu.querySelector('[data-clinical-action="generate-document"]').click();
    assert.deepEqual(triggered, [{ id: att.id, action: "generate-document" }]);
    assert.equal(view.isMenuOpen(), false);

    dom.detailBody.querySelector(".actions-menu-trigger").click();
    dom.detailBody.querySelector('[data-clinical-action="lab"]').click();
    dom.detailBody.querySelector(".actions-menu-trigger").click();
    dom.detailBody.querySelector('[data-clinical-action="imaging"]').click();
    assert.deepEqual(triggered, [
      { id: att.id, action: "generate-document" },
      { id: att.id, action: "lab" },
      { id: att.id, action: "imaging" },
    ]);
    dom.detailBody.querySelector(".actions-menu-trigger").click();
    dom.detailBody.querySelector('[data-clinical-action="exalab"]').click();
    assert.deepEqual(triggered.at(-1), { id: att.id, action: "exalab" });

    view.destroy();
  } finally {
    env.restore();
  }
});

test("lab-order-modal prefills patient data, selects exams, saves groups, and prints via pdfViewer", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const openedHtml = [];
    let resolveNextHtml = null;
    const waitNextHtml = () => new Promise((r) => { resolveNextHtml = r; });
    let storedGroups = [{ name: "Básico", keys: ["bioquimica|GLICEMIA", "bioquimica|CREATININA"] }];

    const labModal = createLabOrderModal({
      modalEl,
      clinical,
      pdfViewer: {
        openHtmlString: (payload) => {
          openedHtml.push(payload);
          if (resolveNextHtml) {
            const fn = resolveNextHtml;
            resolveNextHtml = null;
            fn(payload);
          }
        },
      },
      loadLogoDataUrl: async () => "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E",
      loadStoredGroups: async () => storedGroups,
      saveStoredGroups: (g) => {
        storedGroups = g;
      },
    });

    const att = makeSampleAttention();
    await labModal.open(att, { doctorName: "Dr. Ambulatorio" });

    assert.equal(labModal.isOpen(), true);
    const summaryText = modalEl.querySelector(".order-patient-summary").textContent;
    assert.ok(summaryText.includes("María Ñúñez Pérez"));
    assert.equal(summaryText.includes("José"), false);
    assert.ok(summaryText.includes("15.234.567-8"));
    assert.ok(summaryText.includes("14-05-1981"));

    // Select an exam checkbox and print
    const examCheckbox = modalEl.querySelector('[data-exam-key="hematologia|HEMOGRAMA"]');
    assert.ok(examCheckbox);
    examCheckbox.checked = true;
    examCheckbox.dispatch("change");

    assert.equal(modalEl.querySelector(".order-count-pill").textContent, "1 examen");

    const printBtn = modalEl.querySelector(".pdf-btn.primary");
    const printedPromise = waitNextHtml();
    printBtn.click();
    await printedPromise;

    assert.equal(openedHtml.length, 1);
    assert.ok(openedHtml[0].html.includes("HEMOGRAMA"));
    assert.ok(openedHtml[0].html.includes("15.234.567-8"));
    assert.ok(openedHtml[0].html.includes("Dr. Ambulatorio"));
    assert.ok(openedHtml[0].title.includes("Orden de laboratorio"));

    labModal.close();
    assert.equal(labModal.isOpen(), false);
    assert.equal(modalEl.children.length, 0);
  } finally {
    env.restore();
  }
});

test("imaging-order-modal autofills all 3 forms, preserves per-tab marks, and generates PDFs", async () => {
  const env = installFakeDom();
  const PDFLib = loadBundledPdfLib();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const openedPdfs = [];
    let resolveNextPdf = null;
    const waitNextPdf = () => new Promise((r) => { resolveNextPdf = r; });

    const imagingModal = createImagingOrderModal({
      modalEl,
      clinical,
      pdfViewer: {
        openPdfBlob: (payload) => {
          openedPdfs.push(payload);
          if (resolveNextPdf) {
            const fn = resolveNextPdf;
            resolveNextPdf = null;
            fn(payload);
          }
        },
      },
      getAssetUrl: (p) => p,
      loadPdfLib: async () => PDFLib,
      fetchImpl: /** @type {any} */ (async (relPath) => {
        const buf = fs.readFileSync(path.join(ROOT_DIR, String(relPath)));
        return {
          ok: true,
          async arrayBuffer() {
            return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
          },
        };
      }),
    });

    const att = makeSampleAttention();
    imagingModal.open(att, { doctorName: "Dr. Imagenes" });

    assert.equal(imagingModal.isOpen(), true);
    const tabs = modalEl.querySelectorAll(".imaging-tab-btn");
    assert.equal(tabs.length, 3);
    assert.equal(tabs[0].dataset.doc, "solicitud");
    assert.equal(tabs[1].dataset.doc, "encuesta");
    assert.equal(tabs[2].dataset.doc, "consentimiento");

    // Verify auto-filled overlays on Solicitud (strictly without middle name)
    const overlaysSolicitud = modalEl.querySelectorAll(".imaging-overlay");
    assert.ok(overlaysSolicitud.some((n) => n.textContent === "MARÍA"));
    assert.equal(overlaysSolicitud.some((n) => n.textContent.includes("JOSÉ")), false);
    assert.ok(overlaysSolicitud.some((n) => n.textContent.includes("15.234.567-8")));
    assert.ok(overlaysSolicitud.some((n) => n.textContent.includes("DR. IMAGENES")));

    // Place a mark on Solicitud
    const canvas = modalEl.querySelector(".imaging-canvas");
    canvas.click({ clientX: 100, clientY: 150 });
    assert.equal(modalEl.querySelectorAll(".imaging-mark").length, 1);

    // Switch to Encuesta contraste -> should have 0 marks but full auto-filled overlays
    tabs[1].click();
    assert.equal(modalEl.querySelectorAll(".imaging-mark").length, 0);
    assert.ok(modalEl.querySelectorAll(".imaging-overlay").some((n) => n.textContent.includes("15.234.567-8")));

    // Switch to Consentimiento and place a mark
    tabs[2].click();
    canvas.click({ clientX: 80, clientY: 300 });
    assert.equal(modalEl.querySelectorAll(".imaging-mark").length, 1);

    // Switch back to Solicitud -> mark preserved!
    tabs[0].click();
    assert.equal(modalEl.querySelectorAll(".imaging-mark").length, 1);

    // Generate single PDF (Solicitud)
    const printBtn = modalEl.querySelector(".pdf-btn.primary");
    const singleDone = waitNextPdf();
    printBtn.click();
    await singleDone;

    assert.equal(openedPdfs.length, 1);
    assert.equal(Buffer.from(openedPdfs[0].bytes.slice(0, 5)).toString("ascii"), "%PDF-");
    assert.ok(openedPdfs[0].fileName.startsWith("Solicitud_Imagenologia_"));

    // Generate combined 3-in-1 PDF
    const printAllBtn = modalEl.querySelectorAll(".order-modal-actions .pdf-btn")[0];
    const combinedDone = waitNextPdf();
    printAllBtn.click();
    await combinedDone;

    assert.equal(openedPdfs.length, 2);
    const mergedDoc = await PDFLib.PDFDocument.load(openedPdfs[1].bytes);
    assert.equal(mergedDoc.getPageCount(), 3);

    imagingModal.close();
    assert.equal(imagingModal.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("pdf-viewer openHtmlString and openPdfBlob create and revoke ephemeral Blob URLs cleanly", () => {
  const env = installFakeDom();
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  const created = [];
  const revoked = [];
  URL.createObjectURL = () => {
    const u = `blob:test-${created.length + 1}`;
    created.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => revoked.push(u);

  try {
    const dom = {
      pdfModal: createFakeElement("div"),
      pdfModalTitle: createFakeElement("span"),
      pdfDocTabs: createFakeElement("div"),
      pdfLoading: createFakeElement("div"),
      pdfError: createFakeElement("div"),
      pdfFrame: createFakeElement("iframe"),
      btnPdfPrint: createFakeElement("button"),
      btnPdfDownload: createFakeElement("button"),
      btnPdfNewTab: createFakeElement("button"),
      btnPdfClose: createFakeElement("button"),
    };
    dom.pdfModal.classList.add("hidden");

    const viewer = createPdfViewer({
      dom,
      LruCache,
      RequestGate,
      callBridge: async () => ({ ok: true }),
      onSessionLost: () => {},
      showToast: () => {},
    });

    viewer.openHtmlString({ html: "<html></html>", title: "Lab", fileName: "lab.html" });
    assert.equal(viewer.isOpen(), true);
    assert.equal(dom.pdfFrame.src, "blob:test-1");
    assert.equal(collectText(dom.btnPdfDownload), "HTML");
    assert.ok(dom.btnPdfDownload.querySelector('[data-icon-name="download"]'));

    viewer.openPdfBlob({ bytes: new Uint8Array([37, 80, 68, 70]), title: "Img", fileName: "img.pdf" });
    assert.deepEqual(revoked, ["blob:test-1"]);
    assert.equal(dom.pdfFrame.src, "blob:test-2");
    assert.equal(collectText(dom.btnPdfDownload), "PDF");

    viewer.close();
    assert.deepEqual(revoked, ["blob:test-1", "blob:test-2"]);
    assert.equal(viewer.isOpen(), false);
  } finally {
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
    env.restore();
  }
});

test("Opera PDF printing injects /OpenAction /Named /Print and opens a detached full tab surviving modal close", async () => {
  const env = installFakeDom();
  const PDFLib = loadBundledPdfLib();
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  const created = [];
  const revoked = [];
  URL.createObjectURL = () => {
    const u = `blob:opera-${created.length + 1}`;
    created.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => revoked.push(u);

  try {
    // 1. Verify addAutoPrintActionToPdf emits valid /OpenAction /Named /Print on real HHR template
    const templateBytes = fs.readFileSync(path.join(ROOT_DIR, "forms/encuesta-contraste.pdf"));
    const autoPrintBytes = await clinical.addAutoPrintActionToPdf({
      pdfLib: PDFLib,
      pdfBytes: templateBytes,
    });
    assert.equal(Buffer.from(autoPrintBytes.slice(0, 5)).toString("ascii"), "%PDF-");
    const parsedAuto = await PDFLib.PDFDocument.load(autoPrintBytes);
    const openActionRef = parsedAuto.catalog.get(PDFLib.PDFName.of("OpenAction"));
    assert.ok(openActionRef, "Catalog must include OpenAction reference");
    const openActionDict = parsedAuto.context.lookup(openActionRef);
    assert.equal(openActionDict.get(PDFLib.PDFName.of("S")).toString(), "/Named");
    assert.equal(openActionDict.get(PDFLib.PDFName.of("N")).toString(), "/Print");

    // 2. Verify pdf-viewer in Opera opens a detached print tab without revoking it on close()
    const dom = {
      pdfModal: createFakeElement("div"),
      pdfModalTitle: createFakeElement("span"),
      pdfDocTabs: createFakeElement("div"),
      pdfLoading: createFakeElement("div"),
      pdfError: createFakeElement("div"),
      pdfFrame: createFakeElement("iframe"),
      btnPdfPrint: createFakeElement("button"),
      btnPdfDownload: createFakeElement("button"),
      btnPdfNewTab: createFakeElement("button"),
      btnPdfClose: createFakeElement("button"),
    };
    dom.pdfModal.classList.add("hidden");

    const openedTabs = [];
    let resolveTab = null;
    const waitTab = () => new Promise((r) => { resolveTab = r; });
    const toasts = [];

    const viewer = createPdfViewer({
      dom,
      LruCache,
      RequestGate,
      callBridge: async () => ({ ok: true }),
      onSessionLost: () => {},
      showToast: (m) => toasts.push(m),
      loadPdfLib: async () => PDFLib,
      addAutoPrintActionToPdf: clinical.addAutoPrintActionToPdf,
      openNewTab: (url) => {
        openedTabs.push(url);
        if (resolveTab) {
          const fn = resolveTab;
          resolveTab = null;
          fn(url);
        }
      },
      isOpera: () => true,
    });
    viewer.bindEvents();

    viewer.openPdfBlob({
      bytes: new Uint8Array(templateBytes),
      title: "Encuesta Medio Contraste · Sofía Vargas Soto",
      fileName: "Encuesta_Contraste_sofia_vargas_soto.pdf",
    });
    assert.equal(dom.pdfFrame.src, "blob:opera-1");

    const tabDone = waitTab();
    dom.btnPdfPrint.click();
    const printTabUrl = await tabDone;

    assert.equal(printTabUrl, "blob:opera-2");
    assert.deepEqual(openedTabs, ["blob:opera-2"]);
    assert.ok(toasts.some((m) => m.includes("pestaña")));

    // Closing the modal revokes ONLY the modal preview URL, keeping the Opera print tab alive!
    viewer.close();
    assert.deepEqual(revoked, ["blob:opera-1"]);
    assert.equal(revoked.includes("blob:opera-2"), false);

    // clearCache() (logout / pagehide) revokes the detached print tab URL too
    viewer.clearCache();
    assert.ok(revoked.includes("blob:opera-2"));
  } finally {
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
    env.restore();
  }
});

test("Chrome printing opens detached full tab for PDFs and packaged print.html host for HTML Lab Orders", async () => {
  const env = installFakeDom();
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  let seq = 0;
  const createdBlobs = new Map();
  const revoked = [];
  URL.createObjectURL = (blob) => {
    seq += 1;
    const u = `blob:chrome-extension://test-ext-id/doc-${seq}`;
    createdBlobs.set(u, blob);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    revoked.push(u);
  };

  try {
    const dom = {
      pdfModal: createFakeElement("div"),
      pdfModalTitle: createFakeElement("span"),
      pdfDocTabs: createFakeElement("div"),
      pdfLoading: createFakeElement("div"),
      pdfError: createFakeElement("div"),
      pdfFrame: createFakeElement("iframe"),
      btnPdfPrint: createFakeElement("button"),
      btnPdfDownload: createFakeElement("button"),
      btnPdfNewTab: createFakeElement("button"),
      btnPdfClose: createFakeElement("button"),
    };
    dom.pdfModal.classList.add("hidden");

    const openedTabs = [];
    let resolveNextTab = null;
    const waitTab = () => new Promise((r) => { resolveNextTab = r; });

    // Explicitly Chrome (isOpera: false)
    const viewer = createPdfViewer({
      dom,
      LruCache,
      RequestGate,
      callBridge: async () => ({ ok: true }),
      onSessionLost: () => {},
      showToast: () => {},
      loadPdfLib: async () => PDFLib,
      addAutoPrintActionToPdf: clinical.addAutoPrintActionToPdf,
      getAssetUrl: (p) => `chrome-extension://test-ext-id/${p}`,
      openNewTab: (url) => {
        openedTabs.push(url);
        if (resolveNextTab) {
          const fn = resolveNextTab;
          resolveNextTab = null;
          fn(url);
        }
      },
      isOpera: () => false,
    });
    viewer.bindEvents();

    // 1. HTML Lab Order in Chrome opens print.html full tab (never silent Side Panel iframe print)
    viewer.openHtmlString({
      html: "<!doctype html><html><body><h1>Orden Lab</h1></body></html>",
      title: "Orden de laboratorio · Paciente Test",
      fileName: "Orden_Laboratorio_paciente.html",
    });
    dom.btnPdfPrint.click();
    assert.equal(openedTabs.length, 1);
    assert.ok(openedTabs[0].startsWith("chrome-extension://test-ext-id/print.html#"));

    const hashPart = openedTabs[0].slice(openedTabs[0].indexOf("#"));
    const parsed = parsePrintHash(hashPart);
    assert.equal(isSameOriginBlobUrl(parsed.src, "chrome-extension://test-ext-id"), true);
    assert.equal(isSameOriginBlobUrl("https://evil.example/x.html", "chrome-extension://test-ext-id"), false);
    assert.equal(parsed.fileName, "Orden_Laboratorio_paciente.html");

    // 2. Imaging / Consent PDF in Chrome ALSO opens detached full tab with /OpenAction /Print
    const templateBytes = fs.readFileSync(
      path.join(ROOT_DIR, clinical.IMAGING_DOCUMENTS.consentimiento.pdf)
    );
    viewer.openPdfBlob({
      bytes: new Uint8Array(templateBytes),
      title: "Consentimiento Informado · Paciente Test",
      fileName: "Consentimiento_paciente.pdf",
    });
    const pdfTabPromise = waitTab();
    dom.btnPdfPrint.click();
    const pdfTabUrl = await pdfTabPromise;
    assert.ok(pdfTabUrl.startsWith("blob:chrome-extension://test-ext-id/doc-"));

    // 3. Packaged ui/print-host.js clones blob locally, loads iframe, and triggers frame print()
    const printTitle = createFakeElement("span");
    printTitle.id = "printTitle";
    const printStatus = createFakeElement("div");
    printStatus.id = "printStatus";
    const printFrame = createFakeElement("iframe");
    printFrame.id = "printFrame";
    let framePrintCount = 0;
    printFrame.contentWindow = {
      focus() {},
      print() {
        framePrintCount += 1;
      },
    };
    const btnHostPrint = createFakeElement("button");
    btnHostPrint.id = "btnHostPrint";
    const btnHostDownload = createFakeElement("button");
    btnHostDownload.id = "btnHostDownload";
    const btnHostClose = createFakeElement("button");
    btnHostClose.id = "btnHostClose";

    const byId = {
      printTitle,
      printStatus,
      printFrame,
      btnHostPrint,
      btnHostDownload,
      btnHostClose,
    };
    const hostWinListeners = new Map();
    const hostDoc = {
      title: "",
      body: env.fakeDoc.body,
      createElement: (t) => env.fakeDoc.createElement(t),
      getElementById: (id) => byId[id] || null,
    };
    const hostWin = {
      location: { origin: "chrome-extension://test-ext-id", hash: hashPart },
      addEventListener(type, fn) {
        hostWinListeners.set(type, fn);
      },
      close() {},
      focus() {},
      print() {},
    };

    const hostRes = await initPrintHost({
      doc: /** @type {any} */ (hostDoc),
      win: /** @type {any} */ (hostWin),
      fetchImpl: async (url) => ({
        ok: createdBlobs.has(url),
        blob: async () => createdBlobs.get(url),
      }),
      urlApi: URL,
      printDelayMs: 0,
    });
    assert.equal(hostRes.ok, true);
    assert.equal(btnHostPrint.disabled, false);

    // Trigger frame load event -> auto-prints HTML order inside real tab!
    printFrame.dispatch("load", {});
    assert.equal(framePrintCount, 1);

    // Reject cross-origin/invalid src cleanly
    const badRes = await initPrintHost({
      doc: /** @type {any} */ (hostDoc),
      win: /** @type {any} */ ({
        ...hostWin,
        location: { origin: "chrome-extension://test-ext-id", hash: "#src=https://evil.example/a" },
      }),
      fetchImpl: async () => ({ ok: true, blob: async () => new Blob([]) }),
      urlApi: URL,
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.reason, "invalid_source");

    viewer.clearCache();
    assert.ok(revoked.length >= 2);
  } finally {
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
    env.restore();
  }
});

test("Lab & Imaging orders print directly in 1 click and open preview modal via discreet eye button", async () => {
  const env = installFakeDom();
  const PDFLib = loadBundledPdfLib();
  try {
    const labModalEl = createFakeElement("div");
    labModalEl.classList.add("hidden");
    const directHtml = [];
    const previewHtml = [];
    let resolveNext = null;
    const waitNext = () => new Promise((r) => { resolveNext = r; });

    const labModal = createLabOrderModal({
      modalEl: labModalEl,
      clinical,
      pdfViewer: {
        printHtmlString: (p) => {
          directHtml.push(p);
          if (resolveNext) { const fn = resolveNext; resolveNext = null; fn(p); }
        },
        openHtmlString: (p) => {
          previewHtml.push(p);
          if (resolveNext) { const fn = resolveNext; resolveNext = null; fn(p); }
        },
      },
      loadLogoDataUrl: async () => "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      loadStoredGroups: async () => [],
      saveStoredGroups: () => {},
      showToast: () => {},
    });

    const att = makeSampleAttention();
    await labModal.open(att, { doctorName: "Dr. Clinico Prueba" });

    // Primary Imprimir sends directly to 1-click print
    const p1 = waitNext();
    labModalEl.querySelector('[data-order-action="print"]').click();
    await p1;
    assert.equal(directHtml.length, 1);
    assert.equal(previewHtml.length, 0);

    // Discreet eye button opens preview modal instead
    const p2 = waitNext();
    labModalEl.querySelector('[data-order-action="preview"]').click();
    await p2;
    assert.equal(previewHtml.length, 1);
    labModal.close();

    // Imaging modal: primary Imprimir -> printPdfBlob, eye button -> openPdfBlob
    const imgModalEl = createFakeElement("div");
    imgModalEl.classList.add("hidden");
    const directPdf = [];
    const previewPdf = [];
    let resolveImg = null;
    const waitImg = () => new Promise((r) => { resolveImg = r; });

    const imgModal = createImagingOrderModal({
      modalEl: imgModalEl,
      clinical,
      pdfViewer: {
        printPdfBlob: async (p) => {
          directPdf.push(p);
          if (resolveImg) { const fn = resolveImg; resolveImg = null; fn(p); }
        },
        openPdfBlob: (p) => {
          previewPdf.push(p);
          if (resolveImg) { const fn = resolveImg; resolveImg = null; fn(p); }
        },
      },
      getAssetUrl: (rel) => path.join(ROOT_DIR, rel),
      loadPdfLib: async () => PDFLib,
      fetchImpl: async (filePath) => {
        const buf = fs.readFileSync(String(filePath));
        return /** @type {any} */ ({
          ok: true,
          arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        });
      },
      showToast: () => {},
    });

    imgModal.open(att, { doctorName: "Dr. Clinico Prueba" });
    const ip1 = waitImg();
    imgModalEl.querySelector('[data-order-action="print"]').click();
    await ip1;
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(directPdf.length, 1);
    assert.equal(previewPdf.length, 0);

    const ip2 = waitImg();
    imgModalEl.querySelector('[data-order-action="preview"]').click();
    await ip2;
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(previewPdf.length, 1);
    imgModal.close();
  } finally {
    env.restore();
  }
});
