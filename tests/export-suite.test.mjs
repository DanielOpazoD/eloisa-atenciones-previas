import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDetailView } from "../ui/detail-view.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import { createPatientExtrasManager } from "../ui/patient-extras.js";
import { createPrintController, populatePrintableClinicalDocument } from "../ui/print-document.js";
import { buildSectionPrintItems, buildSectionPrintMenu } from "../ui/section-print.js";
import { createExportActions, toAttachmentViewerDocs } from "../ui/export-actions.js";
import { classifyPreviewMedia } from "../ui/binary.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { TINY_PNG } from "./helpers/pdf-lib.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makeAttention(overrides = {}) {
  return clinical.normalizeAttention({
    Id: 7701,
    IdCita: 8801,
    IdNodo: 5576,
    Fecha: "20261203 140000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Prueba",
    TipoDeAtencion: "Consulta Morbilidad",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico", Instrumento: "Médico" }],
    Diagnosticos: [{ DescripcionDiagnostico: "Hipertensión arterial (Confirmada)" }],
    Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedadActual: "Evolución favorable" }],
    Recetas: [
      { Id: 801, TipoReceta: "Crónica" },
      { Id: 802, TipoReceta: "Aguda" },
    ],
    Prescripciones: [
      { Id: 1, IdReceta: 801, Descripcion: "Losartán 50 mg Comprimidos: 1 Comprimido cada 12 horas por 30 días" },
    ],
    Indicaciones: [{ IndicacionesGenerales: "Control en 14 días" }],
    OrdenAtencionInterna: [{ Id: 502, Motivo: "Control enfermería" }],
    EspecialidadesDerivadas: [{ Id: 901, Descripcion: "Cardiología" }],
    ExamenesSolicitados: [{ Id: 301, Descripcion: "Hemograma" }],
    ArchivosAdjuntos: [
      { PathAzure: "5576/a/eco_abdominal.pdf", NombreArchivo: "eco_abdominal.pdf" },
      { PathAzure: "5576/a/rx_torax.jpg", NombreArchivo: "rx_torax.jpg" },
      { PathAzure: "5576/a/informe.docx", NombreArchivo: "informe.docx" },
    ],
    ...overrides,
  });
}

function makeActionSpies() {
  const log = [];
  return {
    log,
    actions: {
      printSection: (att, kind) => log.push(["print", att.id, kind]),
      openJoinedDocs: (att, docs, label) => log.push(["docs", label, docs.map((d) => d.id)]),
      previewAttachments: (att, list, start) => log.push(["preview", list.length, start?.fileName || ""]),
      joinAttachments: (att, list) => log.push(["join", list.length]),
    },
  };
}

function makeViewerDom() {
  const pdfLoading = createFakeElement("div");
  pdfLoading.appendChild(createFakeElement("span"));
  const dom = {
    pdfModal: createFakeElement("div"),
    pdfModalTitle: createFakeElement("span"),
    pdfDocTabs: createFakeElement("div"),
    pdfLoading,
    pdfError: createFakeElement("div"),
    pdfFrame: createFakeElement("iframe"),
    pdfImageWrap: createFakeElement("div"),
    pdfImage: createFakeElement("img"),
    btnPdfPrint: createFakeElement("button"),
    btnPdfDownload: createFakeElement("button"),
    btnPdfNewTab: createFakeElement("button"),
    btnPdfClose: createFakeElement("button"),
  };
  dom.pdfModal.classList.add("hidden");
  dom.pdfImageWrap.classList.add("hidden");
  return dom;
}

test("classifyPreviewMedia tells previewable attachments from the rest by file name", () => {
  assert.equal(classifyPreviewMedia("Eco_Abdominal.PDF"), "pdf");
  assert.equal(classifyPreviewMedia("rx_torax.jpeg"), "image");
  assert.equal(classifyPreviewMedia("foto.PNG"), "image");
  assert.equal(classifyPreviewMedia("informe.docx"), "other");
  assert.equal(classifyPreviewMedia(""), "other");
  assert.equal(classifyPreviewMedia(null), "other");
});

test("section printer items offer the section text and its official documents, joined when several", () => {
  const env = installFakeDom();
  try {
    const att = makeAttention();
    const { log, actions } = makeActionSpies();
    const labels = (kind, extra = {}) =>
      buildSectionPrintItems(att, kind, { clinical, actions, ...extra }).map((item) => [
        item.dataset.sectionPrint,
        collectText(item.children[1]),
      ]);

    assert.deepEqual(labels("rx"), [
      ["text", "Imprimir esta sección Solo su texto, en una hoja"],
      ["docs-receta", "Recetas oficiales en un PDF (2) Documentos oficiales unidos"],
    ]);
    assert.deepEqual(labels("plan"), [
      ["text", "Imprimir esta sección Solo su texto, en una hoja"],
      ["docs-orden", "Orden de atención · PDF"],
      ["docs-interconsulta", "Interconsulta · PDF"],
    ]);
    assert.deepEqual(labels("exams"), [
      ["text", "Imprimir esta sección Solo su texto, en una hoja"],
      ["docs-examen", "Orden de examen · PDF"],
    ]);
    assert.deepEqual(labels("attachments", { attachments: att.archivosAdjuntos }), [
      ["preview", "Vista previa en el panel (3) Con anterior y siguiente"],
      ["join-attachments", "Adjuntos en un PDF (3) PDF, JPG y PNG; el resto queda fuera"],
    ]);

    // Restricted attachments are never offered; a single one needs no join.
    const restricted = [{ ...att.archivosAdjuntos[0], restricted: true }, att.archivosAdjuntos[1]];
    assert.deepEqual(labels("attachments", { attachments: restricted }), [
      ["preview", "Vista previa en el panel (1)"],
    ]);

    for (const item of buildSectionPrintItems(att, "rx", { clinical, actions })) item.onSelect();
    assert.deepEqual(log, [
      ["print", 7701, "rx"],
      ["docs", "Recetas oficiales", [801, 802]],
    ]);

    assert.deepEqual(buildSectionPrintItems(att, "rx", { clinical, actions: null }), []);
    assert.deepEqual(buildSectionPrintItems(att, "otra", { clinical, actions }), []);
    assert.equal(buildSectionPrintMenu(att, "attachments", { clinical, actions, attachments: [] }), null);
  } finally {
    env.restore();
  }
});

test("detail view shows a printer menu on Recetas, Indicaciones, Exámenes and Adjuntos plus in-panel preview per attachment", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const att = makeAttention();
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 42, doctorName: "Dr. Sintetico", nodeName: "HHR" },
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
    const { log, actions } = makeActionSpies();
    const opened = [];
    const view = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: () => {},
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onOpenAttachment: (a, doc) => opened.push(doc.fileName),
        onSelectFromTimeline: () => {},
        exportActions: actions,
      },
    });
    view.render();

    for (const kind of ["rx", "plan", "exams", "attachments"]) {
      const section = dom.detailBody.querySelector(`[data-section-kind="${kind}"]`);
      assert.ok(section, `section ${kind} rendered`);
      const trigger = section.querySelector(".section-print-trigger");
      assert.ok(trigger, `printer trigger in ${kind}`);
      assert.ok(trigger.querySelector('[data-icon-name="printer"]'));
      assert.match(trigger.getAttribute("aria-label"), /^Imprimir /);
      assert.equal(trigger.getAttribute("title"), trigger.getAttribute("aria-label"));
    }

    // Opening one menu registers it so Escape / outside click close it like the others.
    const rx = dom.detailBody.querySelector('[data-section-kind="rx"]');
    rx.querySelector(".section-print-trigger").click();
    assert.equal(view.isMenuOpen(), true);
    rx.querySelector('[data-section-print="docs-receta"]').click();
    assert.equal(view.isMenuOpen(), false);
    assert.deepEqual(log.at(-1), ["docs", "Recetas oficiales", [801, 802]]);

    const attachments = dom.detailBody.querySelector('[data-section-kind="attachments"]');
    const previewBtn = attachments.querySelector('[data-preview-attachment="5576/a/rx_torax.jpg"]');
    assert.equal(collectText(previewBtn), "Ver");
    previewBtn.click();
    assert.deepEqual(log.at(-1), ["preview", 3, "rx_torax.jpg"]);
    attachments.querySelector('[data-open-attachment="5576/a/rx_torax.jpg"]').click();
    assert.deepEqual(opened, ["rx_torax.jpg"], "opening in a new tab is still available");

    // Without export actions the reader is exactly as before.
    const plain = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: () => {},
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });
    plain.render();
    assert.equal(dom.detailBody.querySelector(".section-print-trigger"), null);
    assert.equal(dom.detailBody.querySelector("[data-preview-attachment]"), null);
    view.destroy();
    plain.destroy();
  } finally {
    env.restore();
  }
});

test("printable sheet can be limited to one section, without the consolidated summary", () => {
  const fakeDoc = {
    head: createFakeElement("head"),
    body: createFakeElement("body"),
    createElement: createFakeElement,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };
  const att = makeAttention({ Alergias: [{ Descripcion: "Penicilina" }] });
  const base = {
    doc: /** @type {any} */ (fakeDoc),
    title: "Recetas",
    patient: { patientName: att.patientName, rutFormatted: att.rutFormatted },
    attentions: [att],
    clinical,
  };

  populatePrintableClinicalDocument({ ...base, onlySections: ["Recetas"] });
  const only = collectText(fakeDoc.body);
  assert.ok(only.includes("Losartán 50 mg"));
  assert.ok(only.includes("Paciente Sintetico Prueba"));
  assert.equal(only.includes("Evolución favorable"), false);
  assert.equal(only.includes("Control en 14 días"), false);
  assert.equal(only.includes("Antecedentes consolidados"), false);

  populatePrintableClinicalDocument({ ...base, onlySections: ["Indicaciones y controles", "Interconsultas emitidas"] });
  const plan = collectText(fakeDoc.body);
  assert.ok(plan.includes("Control en 14 días"));
  assert.ok(plan.includes("Cardiología"));
  assert.equal(plan.includes("Losartán"), false);

  populatePrintableClinicalDocument(base);
  const full = collectText(fakeDoc.body);
  assert.ok(full.includes("Evolución favorable") && full.includes("Losartán") && full.includes("Penicilina"));
});

test("print controller prints a single section through the viewer", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, nodeName: "Hospital Hanga Roa", doctorName: "Dr. Sintetico" };
  const htmlCalls = [];
  const opened = [];
  const controller = createPrintController({
    store,
    pdfViewer: { openHtmlString: (opts) => opened.push(opts) },
    callBridge: async () => ({ ok: false }),
    clinical,
    onSessionExpired: () => {},
    buildHtml: (opts) => {
      htmlCalls.push(opts);
      return "<html></html>";
    },
  });
  const att = makeAttention();

  assert.equal(controller.printSection(att, "plan"), true);
  assert.deepEqual(htmlCalls[0].onlySections, ["Indicaciones y controles", "Interconsultas emitidas"]);
  assert.equal(htmlCalls[0].title, "Indicaciones y controles");
  assert.deepEqual(htmlCalls[0].attentions, [att]);
  assert.equal(htmlCalls[0].doctorName, "Dr. Sintetico");
  assert.equal(opened[0].title, "Indicaciones y controles · Paciente Sintetico Prueba");
  assert.match(opened[0].fileName, /^indicaciones_y_controles_paciente_sintetico_prueba\.html$/);

  assert.equal(controller.printSection(att, "desconocida"), false);
  assert.equal(controller.printSection(null, "rx"), false);
  assert.equal(opened.length, 1);
});

test("export actions open one official document as-is, join several, and route attachments", async () => {
  const att = makeAttention();
  const openedDocs = [];
  const merged = [];
  const fetched = [];
  const actions = createExportActions({
    pdfViewer: {
      openDocs: (docs, index) => openedDocs.push({ docs, index }),
      fetchDocBytes: async (doc) => {
        fetched.push(doc.id);
        return new Uint8Array([1, 2, 3]);
      },
    },
    pdfBundler: { openMerged: (request) => merged.push(request) },
    printController: { printSection: (a, kind) => `${a.id}:${kind}` },
    clinical,
  });

  assert.equal(actions.printSection(att, "rx"), "7701:rx");

  const recetas = clinical.getEmittedDocuments(att).filter((d) => d.kind === "receta");
  actions.openJoinedDocs(att, [recetas[0]], "Recetas oficiales");
  assert.equal(openedDocs.length, 1);
  assert.equal(merged.length, 0);

  actions.openJoinedDocs(att, recetas, "Recetas oficiales");
  assert.equal(merged[0].title, "Recetas oficiales · Paciente Sintetico Prueba");
  assert.equal(merged[0].fileName, "recetas_oficiales_paciente_sintetico_prueba.pdf");
  assert.deepEqual(merged[0].items.map((i) => i.label), ["Crónica", "Aguda"]);
  assert.deepEqual([...(await merged[0].items[1].load())], [1, 2, 3]);
  assert.deepEqual(fetched, [802]);
  actions.openJoinedDocs(att, [], "Recetas oficiales");
  assert.equal(merged.length, 1);

  const viewerDocs = toAttachmentViewerDocs(att, [...att.archivosAdjuntos, { pathAzure: "x", restricted: true }]);
  assert.deepEqual(viewerDocs.map((d) => [d.kind, d.id, d.label]), [
    ["adjunto", "5576/a/eco_abdominal.pdf", "Eco 1"],
    ["adjunto", "5576/a/rx_torax.jpg", "Adjunto 2"],
    ["adjunto", "5576/a/informe.docx", "Adjunto 3"],
  ]);
  assert.equal(viewerDocs[0].title, "Eco · eco_abdominal.pdf · 03-12-2026");
  assert.equal(viewerDocs[0].context, att);

  actions.previewAttachments(att, att.archivosAdjuntos, att.archivosAdjuntos[1]);
  assert.equal(openedDocs.at(-1).index, 1);
  assert.equal(openedDocs.at(-1).docs.length, 3);
  actions.previewAttachments(att, att.archivosAdjuntos);
  assert.equal(openedDocs.at(-1).index, 0);

  actions.joinAttachments(att, att.archivosAdjuntos);
  assert.equal(merged[1].title, "Adjuntos · Paciente Sintetico Prueba");
  assert.deepEqual(merged[1].items.map((i) => i.label), ["eco_abdominal.pdf", "rx_torax.jpg", "informe.docx"]);
});

test("patient extras read attachment bytes when storage allows it and fall back to the signed link", async () => {
  const bridgeCalls = [];
  const fetchCalls = [];
  let fetchMode = "ok";
  const extras = createPatientExtrasManager({
    LruCache,
    clinical,
    callBridge: async (payload) => {
      bridgeCalls.push(payload);
      if (payload.pathAzure === "5576/a/roto.pdf") return { ok: false, error: "Faltan datos del documento adjunto para abrirlo." };
      return { ok: true, url: `https://storage.example.test/${payload.patientId}/${payload.pathAzure}?sig=synthetic` };
    },
    openUrl: () => {},
    getSession: () => ({ loggedIn: true, nodeId: 5576 }),
    onSessionExpired: () => {},
    fetchImpl: /** @type {any} */ (
      async (url, init) => {
        fetchCalls.push({ url, init });
        if (fetchMode === "cors") throw new TypeError("Failed to fetch");
        if (fetchMode === "403") return { ok: false, status: 403, blob: async () => new Blob([]) };
        return { ok: true, blob: async () => new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])]) };
      }
    ),
  });
  const att = { id: 7701, idUsuario: 99, idCita: 8801 };
  const doc = { pathAzure: "5576/a/eco.pdf", fileName: "eco.pdf" };

  const ok = await extras.loadAttachment(doc, att);
  assert.equal(ok.ok, true);
  assert.equal(ok.blob.size, 4);
  assert.match(ok.url, /^https:\/\/storage\.example\.test\/99\/5576\/a\/eco\.pdf\?sig=synthetic$/);
  assert.equal(bridgeCalls[0].action, clinical.ACTIONS.RESOLVE_ATTACHMENT_URL);
  assert.deepEqual(fetchCalls[0].init, { credentials: "omit", cache: "no-store" });

  fetchMode = "cors";
  const linkOnly = await extras.loadAttachment(doc, att);
  assert.deepEqual([linkOnly.ok, linkOnly.blob], [true, null]);
  assert.ok(linkOnly.url);

  fetchMode = "403";
  assert.equal((await extras.loadAttachment(doc, att)).blob, null);

  const broken = await extras.loadAttachment({ pathAzure: "5576/a/roto.pdf" }, att);
  assert.deepEqual(broken, { ok: false, error: "Faltan datos del documento adjunto para abrirlo." });
  assert.equal((await extras.loadAttachment({ pathAzure: "x", restricted: true }, att)).ok, false);
  assert.equal((await extras.resolveAttachmentUrl(null, att)).ok, false);
});

test("viewer previews attachments in place with previous/next: image bytes, link-only PDF and non-previewable files", async () => {
  const env = installFakeDom({ mockBlobUrls: true });
  try {
    const dom = makeViewerDom();
    const att = makeAttention();
    const opened = [];
    const loads = [];
    const viewer = createPdfViewer({
      dom,
      LruCache,
      RequestGate,
      callBridge: async () => ({ ok: false }),
      onSessionExpired: () => {},
      showToast: () => {},
      openNewTab: (url) => opened.push(url),
      detectBinaryKind: clinical.detectBinaryKind,
      loadAttachment: async (doc, context) => {
        loads.push(doc.fileName);
        assert.equal(context, att);
        if (doc.fileName === "rx_torax.jpg") return { ok: true, url: "https://storage.example.test/rx", blob: new Blob([TINY_PNG]) };
        if (doc.fileName === "eco_abdominal.pdf") return { ok: true, url: "https://storage.example.test/eco?sig=synthetic", blob: null };
        if (doc.fileName === "informe.docx") return { ok: true, url: "https://storage.example.test/docx?sig=synthetic", blob: null };
        return { ok: false, error: "No se pudo abrir el documento adjunto." };
      },
    });
    viewer.bindEvents();
    const docs = toAttachmentViewerDocs(att, att.archivosAdjuntos);

    // 1. Link-only PDF: embedded from its signed link; print/download need local bytes.
    await viewer.openDocs(docs, 0);
    assert.equal(viewer.isOpen(), true);
    assert.equal(dom.pdfModalTitle.textContent, "Eco · eco_abdominal.pdf · 03-12-2026 · Paciente Sintetico Prueba");
    assert.equal(dom.pdfFrame.src, "https://storage.example.test/eco?sig=synthetic");
    assert.equal(dom.pdfFrame.classList.contains("hidden"), false);
    assert.equal(dom.pdfImageWrap.classList.contains("hidden"), true);
    assert.deepEqual([dom.btnPdfPrint.disabled, dom.btnPdfDownload.disabled, dom.btnPdfNewTab.disabled], [true, true, false]);
    dom.btnPdfNewTab.dispatch("click", {});
    assert.deepEqual(opened, ["https://storage.example.test/eco?sig=synthetic"]);

    // Previous / next strip
    const prev = dom.pdfDocTabs.querySelector('[data-pdf-nav="prev"]');
    const next = dom.pdfDocTabs.querySelector('[data-pdf-nav="next"]');
    assert.equal(prev.disabled, true);
    assert.equal(next.disabled, false);
    assert.equal(next.getAttribute("aria-label"), "Documento siguiente");
    assert.equal(collectText(dom.pdfDocTabs.querySelector(".pdf-doc-count")), "1 / 3");
    assert.equal(dom.pdfDocTabs.querySelectorAll(".pdf-doc-tab").length, 3);

    // 2. Next → image whose bytes were readable (sniffed as PNG despite the .jpg name)
    next.click();
    await tick();
    assert.equal(collectText(dom.pdfDocTabs.querySelector(".pdf-doc-count")), "2 / 3");
    assert.equal(dom.pdfImageWrap.classList.contains("hidden"), false);
    assert.match(dom.pdfImage.src, /^blob:test-/);
    assert.equal(dom.pdfImage.alt, "rx_torax.jpg");
    assert.equal(dom.pdfFrame.classList.contains("hidden"), true);
    assert.deepEqual([dom.btnPdfPrint.disabled, dom.btnPdfDownload.disabled, dom.btnPdfNewTab.disabled], [true, false, false]);

    // 3. Next → DOCX: neutral notice with an "open in new tab" way out
    dom.pdfDocTabs.querySelector('[data-pdf-nav="next"]').click();
    await tick();
    assert.equal(dom.pdfDocTabs.querySelector('[data-pdf-nav="next"]').disabled, true);
    assert.equal(dom.pdfImageWrap.classList.contains("hidden"), true);
    assert.equal(dom.pdfFrame.classList.contains("hidden"), true);
    assert.equal(dom.pdfError.classList.contains("is-notice"), true);
    assert.match(collectText(dom.pdfError), /no se puede previsualizar en el panel/);
    dom.pdfError.querySelector(".pdf-retry-btn").click();
    assert.equal(opened.at(-1), "https://storage.example.test/docx?sig=synthetic");

    // Readable bytes are cached; link-only entries are resolved again (the link expires).
    await viewer.openDocs(docs, 1);
    await viewer.openDocs(docs, 0);
    assert.deepEqual(loads, ["eco_abdominal.pdf", "rx_torax.jpg", "informe.docx", "eco_abdominal.pdf"]);

    // Joining needs bytes: link-only attachments are reported, not silently dropped.
    assert.equal((await viewer.fetchDocBytes(docs[1])).length, TINY_PNG.length);
    await assert.rejects(() => viewer.fetchDocBytes(docs[0]), /Solo disponible por enlace/);

    // Closing clears the image stage and the neutral notice.
    viewer.close();
    assert.equal(dom.pdfImageWrap.classList.contains("hidden"), true);
    assert.equal(dom.pdfError.classList.contains("is-notice"), false);
    assert.equal(dom.pdfImage.getAttribute("src"), null);
  } finally {
    env.restore();
  }
});
