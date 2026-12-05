import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as C from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createListView } from "../ui/list-view.js";
import { createDetailView } from "../ui/detail-view.js";
import { createRxTextModal } from "../ui/rx-text-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function buildSampleRxAttention() {
  return C.normalizeAttention({
    Id: 4410,
    IdCita: 9410,
    IdUsuarioAps: 333,
    EstadoAtencion: 2,
    Fecha: "20261204 101500",
    NombreCompleto: "Persona Ejemplo Prueba",
    RutPaciente: "111111111",
    TipoDeAtencion: "Control crónico",
    Recetas: [
      {
        Id: 701,
        IdAtencion: 4410,
        TipoReceta: "Crónica",
        EsExterna: false,
        FechaProximoDespacho: "20270104 000000",
      },
    ],
    Prescripciones: [
      {
        IdReceta: 701,
        Descripcion: "Losartán 50 mg comprimido recubierto: 1 comprimido cada 24 horas",
        Observacion: "",
        Suspendido: false,
      },
      {
        IdReceta: 701,
        Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
        Observacion: "",
        Suspendido: false,
      },
      {
        IdReceta: 701,
        Descripcion: "Ibuprofeno 400 mg comprimido: 1 comprimido cada 8 horas",
        Observacion: "",
        Suspendido: true,
      },
    ],
  });
}

test("buildSimplifiedPrescriptionText outputs clean inline and bulleted lists excluding suspended meds by default", () => {
  const att = buildSampleRxAttention();

  const inline = C.buildSimplifiedPrescriptionText(att, { mode: "inline" });
  assert.equal(inline, "Losartán 50 mg: 1 comp/d, Metformina 850 mg: 1 comp c12h");
  assert.equal(inline.includes("Ibuprofeno"), false);

  const list = C.buildSimplifiedPrescriptionText(att, { mode: "list" });
  assert.equal(list, "- Losartán 50 mg: 1 comp/d\n- Metformina 850 mg: 1 comp c12h");

  const withSusp = C.buildSimplifiedPrescriptionText(att, {
    mode: "list",
    includeSuspended: true,
  });
  assert.ok(withSusp.includes("Suspendidos:"));
  assert.ok(withSusp.includes("- Ibuprofeno 400 mg: 1 comp c8h"));
});

test("rx-text-modal displays prescriptions without PDF, toggles 1 línea/Lista, copies simplified text, and opens PDF on demand", () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    env.fakeDoc.body.appendChild(modalEl);

    const att = buildSampleRxAttention();
    const docs = C.getEmittedDocuments(att).filter((d) => d.kind === "receta");
    const copied = [];
    let printedDocs = null;

    const modal = createRxTextModal({
      modalEl,
      clinical: C,
      onCopy: (text, msg) => copied.push({ text, msg }),
      onPrintPdf: (d) => {
        printedDocs = d;
      },
    });

    modal.open(att, docs);
    assert.equal(modal.isOpen(), true);

    // Inline simplified text is shown by default
    const preview1 = modalEl.querySelector('[data-rx-simplified-preview="1"]');
    assert.ok(preview1);
    assert.equal(preview1.value, "Losartán 50 mg: 1 comp/d, Metformina 850 mg: 1 comp c12h");

    // Copy simplified text (1 línea)
    modalEl.querySelector('[data-rx-action="copy-simplified"]').click();
    assert.equal(copied.length, 1);
    assert.equal(copied[0].text, "Losartán 50 mg: 1 comp/d, Metformina 850 mg: 1 comp c12h");

    // Switch to Lista mode and copy again
    modalEl.querySelector('[data-rx-mode="list"]').click();
    const preview2 = modalEl.querySelector('[data-rx-simplified-preview="1"]');
    assert.equal(preview2.value, "- Losartán 50 mg: 1 comp/d\n- Metformina 850 mg: 1 comp c12h");
    modalEl.querySelector('[data-rx-action="copy-simplified"]').click();
    assert.equal(copied[1].text, "- Losartán 50 mg: 1 comp/d\n- Metformina 850 mg: 1 comp c12h");

    // Clicking PDF button closes text dialog and opens official PDF viewer
    modalEl.querySelector('[data-rx-action="open-pdf"]').click();
    assert.equal(modal.isOpen(), false);
    assert.equal(printedDocs.length, 1);
    assert.equal(printedDocs[0].id, 701);

    // Live refresh when detail finishes loading asynchronously
    const partialAtt = { ...att, prescripciones: [], detailLoading: true };
    modal.open(partialAtt, docs);
    assert.ok(modalEl.querySelector(".rx-text-loading"));
    modal.refreshIfOpen(att);
    assert.equal(modalEl.querySelector(".rx-text-loading"), null);
    assert.ok(modalEl.querySelector('[data-rx-simplified-preview="1"]'));

    // ← Volver closes dialog cleanly
    modalEl.querySelector('[data-rx-action="close"]').click();
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("detail-view and list-view expose Rx ▾ dropdown with quick text dialog and PDF printing options", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ clinical: C, LruCache, RequestGate });
    const rawAtt = {
      Id: 4410,
      IdCita: 9410,
      IdUsuarioAps: 333,
      EstadoAtencion: 2,
      Fecha: "20261204 101500",
      NombreCompleto: "Persona Ejemplo Prueba",
      RutPaciente: "111111111",
      TipoDeAtencion: "Control crónico",
      Recetas: [{ Id: 701, IdAtencion: 4410, TipoReceta: "Crónica", EsExterna: false }],
      Prescripciones: [
        { IdReceta: 701, Descripcion: "Losartán 50 mg comprimido: 1 comprimido cada 24 horas" },
      ],
    };
    store.applyMyAttentionsResult({
      session: { loggedIn: true, nodeId: 5576, fnpId: 101 },
      rawAttentions: [rawAtt],
      hitCap: false,
    });
    store.pinAttention(4410);

    // 1. Detail view Rx ▾ dropdown
    const detailEmpty = createFakeElement("div");
    const detailContentWrap = createFakeElement("div");
    const detailBody = createFakeElement("article");
    env.fakeDoc.body.appendChild(detailBody);

    let detailTextCalls = 0;
    let detailPdfCalls = 0;
    const detailView = createDetailView({
      dom: { detailEmpty, detailContentWrap, detailBody },
      store,
      clinical: C,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onOpenDoc: () => {
          detailPdfCalls += 1;
        },
        onOpenDocGroup: () => {
          detailPdfCalls += 1;
        },
        onOpenRxText: () => {
          detailTextCalls += 1;
        },
      },
    });
    detailView.render();

    const rxChipTrigger = detailBody.querySelector(".doc-rx-menu-trigger");
    assert.ok(rxChipTrigger);
    rxChipTrigger.click();
    const rxTextItem = detailBody.querySelector('[data-rx-menu-action="text"]');
    const rxPdfItem = detailBody.querySelector('[data-rx-menu-action="pdf"]');
    assert.ok(rxTextItem && rxPdfItem);

    rxTextItem.click();
    assert.equal(detailTextCalls, 1);
    assert.equal(detailPdfCalls, 0);

    rxChipTrigger.click();
    rxPdfItem.click();
    assert.equal(detailPdfCalls, 1);
    detailView.destroy();

    // 2. List view Rx ▾ floating popover menu
    const attentionList = createFakeElement("div");
    const listLoading = createFakeElement("div");
    const listLoadingText = createFakeElement("span");
    const listCapWarning = createFakeElement("div");
    const listError = createFakeElement("div");
    const resultCount = createFakeElement("span");
    env.fakeDoc.body.appendChild(attentionList);

    let listTextCalls = 0;
    let listPdfCalls = 0;
    const listView = createListView({
      dom: {
        attentionList,
        listLoading,
        listLoadingText,
        listCapWarning,
        listError,
        resultCount,
      },
      store,
      clinical: C,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: () => {
          listPdfCalls += 1;
        },
        onOpenRxText: () => {
          listTextCalls += 1;
        },
        onTogglePatientGroup: () => {},
      },
    });
    listView.render();

    const listRxBtn = attentionList.querySelector('[data-rx-list-trigger="4410"]');
    assert.ok(listRxBtn);
    assert.equal(listRxBtn.textContent, "Rx ▾");

    listRxBtn.click();
    const popTextBtn = env.fakeDoc.body.querySelector('.list-rx-popover [data-rx-menu-action="text"]');
    assert.ok(popTextBtn);
    popTextBtn.click();
    assert.equal(listTextCalls, 1);
    assert.equal(listPdfCalls, 0);
    assert.equal(env.fakeDoc.body.querySelector(".list-rx-popover"), null);

    listRxBtn.click();
    const popPdfBtn = env.fakeDoc.body.querySelector('.list-rx-popover [data-rx-menu-action="pdf"]');
    assert.ok(popPdfBtn);
    popPdfBtn.click();
    assert.equal(listPdfCalls, 1);

    // closeMenus closes open popover cleanly
    listRxBtn.click();
    assert.ok(env.fakeDoc.body.querySelector(".list-rx-popover"));
    assert.equal(listView.closeMenus(), true);
    assert.equal(env.fakeDoc.body.querySelector(".list-rx-popover"), null);
    listView.destroy();

    // 3. Timeline view renders unified Rx ▾ dropdown with text & PDF actions
    store.enterPatientHistory(store.findAttentionById(4410));
    store.applyPatientHistoryResult({
      rawAttentions: [rawAtt],
      hitCap: false,
    });
    store.togglePatientHistoryView();
    let tlTextCalls = 0;
    let tlPdfCalls = 0;
    const tlDetailView = createDetailView({
      dom: { detailEmpty, detailContentWrap, detailBody },
      store,
      clinical: C,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onOpenDoc: () => {
          tlPdfCalls += 1;
        },
        onOpenDocGroup: () => {
          tlPdfCalls += 1;
        },
        onOpenRxText: () => {
          tlTextCalls += 1;
        },
        onSelectFromTimeline: () => {},
      },
    });
    tlDetailView.render();

    const tlRxTrigger = detailBody.querySelector(".timeline-entry .doc-rx-menu-trigger");
    assert.ok(tlRxTrigger);
    tlRxTrigger.click();
    detailBody.querySelector('.timeline-entry [data-rx-menu-action="text"]').click();
    assert.equal(tlTextCalls, 1);
    assert.equal(tlPdfCalls, 0);

    tlRxTrigger.click();
    detailBody.querySelector('.timeline-entry [data-rx-menu-action="pdf"]').click();
    assert.equal(tlPdfCalls, 1);
    tlDetailView.destroy();
  } finally {
    env.restore();
  }
});
