import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import { createDetailView } from "../ui/detail-view.js";
import { createLabOrderModal } from "../ui/lab-order-modal.js";
import { createImagingOrderModal } from "../ui/imaging-order-modal.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function loadBundledPdfLib() {
  const code = fs.readFileSync(path.join(ROOT_DIR, "vendor/pdf-lib.min.js"), "utf8");
  const sandbox = {
    self: {},
    window: {},
    console,
    setTimeout,
    clearTimeout,
    Uint8Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.PDFLib;
}

function createClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) {
      for (const n of names) if (n) set.add(n);
    },
    remove(...names) {
      for (const n of names) set.delete(n);
    },
    toggle(name, force) {
      if (force === undefined) {
        if (set.has(name)) {
          set.delete(name);
          return false;
        }
        set.add(name);
        return true;
      }
      if (force) set.add(name);
      else set.delete(name);
      return Boolean(force);
    },
    contains(name) {
      return set.has(name);
    },
    toArray() {
      return [...set];
    },
  };
}

function createFakeElement(tag) {
  const listeners = new Map();
  let _className = "";
  const classList = createClassList();

  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    get className() {
      return _className || classList.toArray().join(" ");
    },
    set className(val) {
      _className = String(val || "");
      const parts = _className.split(/\s+/).filter(Boolean);
      for (const existing of classList.toArray()) classList.remove(existing);
      for (const p of parts) classList.add(p);
    },
    classList,
    textContent: "",
    value: "",
    checked: false,
    src: "",
    alt: "",
    disabled: false,
    scrollTop: 0,
    dataset: {},
    attributes: {},
    children: [],
    parentNode: null,
    style: {
      setProperty(k, v) {
        this[k] = v;
      },
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === "value") this.value = String(v);
      if (k === "checked") this.checked = true;
      if (k === "disabled") this.disabled = true;
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      const event = { target: node, stopPropagation() {}, preventDefault() {}, ...evt };
      for (const fn of listeners.get(type) || []) fn(event);
    },
    click(evt = {}) {
      this.dispatch("click", evt);
    },
    focus() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 400, height: 600 };
    },
    closest(selector) {
      const cls = selector.startsWith(".") ? selector.slice(1) : null;
      let cur = node;
      while (cur) {
        if (cls && cur.classList?.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    replaceChildren(...items) {
      this.children = [];
      for (const it of items) this.appendChild(it);
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => typeof c.contains === "function" && c.contains(target));
    },
    querySelectorAll(sel) {
      const out = [];
      const matchSingle = (n, token) => {
        if (n.nodeType !== 1) return false;
        if (token.startsWith(".")) {
          const classes = token.split(".").filter(Boolean);
          return classes.every((c) => n.classList.contains(c));
        }
        if (token.startsWith("[") && token.endsWith("]")) {
          const inner = token.slice(1, -1);
          const eqIdx = inner.indexOf("=");
          if (eqIdx === -1) return inner in n.attributes;
          const k = inner.slice(0, eqIdx);
          const v = inner.slice(eqIdx + 1).replace(/^"|"$/g, "");
          if (k.startsWith("data-")) {
            const camel = k
              .slice(5)
              .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            if (n.dataset && n.dataset[camel] === v) return true;
          }
          return n.attributes[k] === v;
        }
        return n.tagName === token.toUpperCase();
      };
      const parts = sel.trim().split(/\s+/);
      const walk = (n, ancestors) => {
        for (const c of n.children || []) {
          if (c.nodeType === 1) {
            if (matchSingle(c, parts[parts.length - 1])) {
              let ok = true;
              if (parts.length > 1) {
                let aIdx = ancestors.length - 1;
                for (let pIdx = parts.length - 2; pIdx >= 0; pIdx -= 1) {
                  let found = false;
                  while (aIdx >= 0) {
                    if (matchSingle(ancestors[aIdx], parts[pIdx])) {
                      found = true;
                      aIdx -= 1;
                      break;
                    }
                    aIdx -= 1;
                  }
                  if (!found) {
                    ok = false;
                    break;
                  }
                }
              }
              if (ok) out.push(c);
            }
            walk(c, [...ancestors, c]);
          }
        }
      };
      walk(this, [this]);
      return out;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
  };

  return node;
}

function installFakeDom() {
  const docListeners = new Map();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;

  const fakeDoc = {
    createElement: (tag) => createFakeElement(tag),
    createElementNS: (_ns, tag) => createFakeElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    body: createFakeElement("body"),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of docListeners.get(type) || []) fn(evt);
    },
  };

  const fakeWin = {
    addEventListener() {},
    removeEventListener() {},
    open() {},
  };

  globalThis.document = /** @type {any} */ (fakeDoc);
  globalThis.window = /** @type {any} */ (fakeWin);

  return {
    fakeDoc,
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    },
  };
}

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

test("detail-view green patient banner renders Actions dropdown with Lab and Imaging options", () => {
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
    assert.equal(items.length, 2);
    assert.equal(items[0].dataset.clinicalAction, "lab");
    assert.equal(items[1].dataset.clinicalAction, "imaging");

    items[0].click();
    assert.deepEqual(triggered, [{ id: att.id, action: "lab" }]);
    assert.equal(view.isMenuOpen(), false);

    // Re-open and trigger imaging
    const trigger2 = dom.detailBody.querySelector(".actions-menu-trigger");
    const menu2 = dom.detailBody.querySelector(".actions-menu");
    trigger2.click();
    menu2.querySelectorAll(".actions-menu-item")[1].click();
    assert.deepEqual(triggered, [
      { id: att.id, action: "lab" },
      { id: att.id, action: "imaging" },
    ]);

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
      onSessionExpired: () => {},
      showToast: () => {},
    });

    viewer.openHtmlString({ html: "<html></html>", title: "Lab", fileName: "lab.html" });
    assert.equal(viewer.isOpen(), true);
    assert.equal(dom.pdfFrame.src, "blob:test-1");
    assert.equal(dom.btnPdfDownload.textContent, "⬇ HTML");

    viewer.openPdfBlob({ bytes: new Uint8Array([37, 80, 68, 70]), title: "Img", fileName: "img.pdf" });
    assert.deepEqual(revoked, ["blob:test-1"]);
    assert.equal(dom.pdfFrame.src, "blob:test-2");
    assert.equal(dom.btnPdfDownload.textContent, "⬇ PDF");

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
      onSessionExpired: () => {},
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
