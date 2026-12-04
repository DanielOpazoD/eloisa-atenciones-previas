import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import { createDetailView } from "../ui/detail-view.js";
import { createListView, INITIAL_RENDER_LIMIT } from "../ui/list-view.js";
import { createFilterBar } from "../ui/filter-bar.js";
import { createPrintController } from "../ui/print-document.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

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
    src: "",
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    dataset: {},
    attributes: {},
    children: [],
    parentNode: null,
    style: {},
    setAttribute(k, v) {
      this.attributes[k] = String(v);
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
    click() {
      this.dispatch("click");
    },
    appendChild(child) {
      if (!child) return child;
      if (child.nodeType === 11) {
        for (const c of child.children) this.appendChild(c);
        child.children = [];
        return child;
      }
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
    querySelector(sel) {
      return findAll(this, sel)[0] || null;
    },
    querySelectorAll(sel) {
      return findAll(this, sel);
    },
  };
  return node;
}

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  if (sel === "span:last-child") return el.tagName === "SPAN";
  if (sel.startsWith(".")) {
    const cls = sel.slice(1).split("[")[0];
    return el.classList.contains(cls);
  }
  return el.tagName === sel.toUpperCase();
}

function findAll(root, sel, out = []) {
  for (const child of root.children || []) {
    if (matchesSimpleSelector(child, sel)) out.push(child);
    if (child.children?.length) findAll(child, sel, out);
  }
  return out;
}

function collectText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return node.textContent;
  return [node.textContent || "", ...(node.children || []).map(collectText)]
    .filter(Boolean)
    .join(" ");
}

function installUiEnv() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevCreateObj = URL.createObjectURL;
  const prevRevokeObj = URL.revokeObjectURL;

  const docListeners = new Map();
  const winListeners = new Map();
  const createdBlobs = [];
  const revokedBlobs = [];
  let blobSeq = 0;

  globalThis.document = {
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    createElement: createFakeElement,
    createElementNS: (_ns, tag) => createFakeElement(tag),
    createDocumentFragment: () => ({
      nodeType: 11,
      children: [],
      appendChild(c) {
        this.children.push(c);
        return c;
      },
    }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  globalThis.window = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  URL.createObjectURL = () => {
    blobSeq += 1;
    const url = `blob:test-${blobSeq}`;
    createdBlobs.push(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revokedBlobs.push(url);
  };

  return {
    docListeners,
    winListeners,
    createdBlobs,
    revokedBlobs,
    dispatchDoc(type, evt = {}) {
      for (const fn of docListeners.get(type) || []) fn(evt);
    },
    restore() {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
      URL.createObjectURL = prevCreateObj;
      URL.revokeObjectURL = prevRevokeObj;
    },
  };
}

test("pdf-viewer revokes ephemeral HTML blob URLs on close and retries failed PDF fetches", async () => {
  const env = installUiEnv();
  try {
    const loadingSpan = createFakeElement("span");
    const pdfLoading = createFakeElement("div");
    pdfLoading.appendChild(loadingSpan);

    const dom = {
      pdfModal: createFakeElement("div"),
      pdfModalTitle: createFakeElement("span"),
      pdfDocTabs: createFakeElement("div"),
      pdfLoading,
      pdfError: createFakeElement("div"),
      pdfFrame: createFakeElement("iframe"),
      btnPdfPrint: createFakeElement("button"),
      btnPdfDownload: createFakeElement("button"),
      btnPdfNewTab: createFakeElement("button"),
      btnPdfClose: createFakeElement("button"),
    };
    dom.pdfModal.classList.add("hidden");

    let calls = 0;
    const pdfViewer = createPdfViewer({
      dom,
      LruCache,
      RequestGate,
      onSessionExpired: () => {},
      showToast: () => {},
      callBridge: async () => {
        calls += 1;
        if (calls === 1) return { ok: false, error: "Error temporal de red" };
        return {
          ok: true,
          base64: Buffer.from("%PDF-1.4").toString("base64"),
          mimeType: "application/pdf",
          fileName: "Receta_1.pdf",
        };
      },
    });

    // 1. Ephemeral HTML report creates blob and revokes it cleanly on close()
    await pdfViewer.openAsyncHtmlReport({
      title: "Ficha clínica completa",
      loadingMessage: "Cargando…",
      loadReport: async () => ({
        ok: true,
        title: "Ficha clínica completa (3)",
        fileName: "Ficha.html",
        html: "<!DOCTYPE html><html><body>OK</body></html>",
      }),
    });

    assert.equal(pdfViewer.isOpen(), true);
    assert.equal(dom.pdfFrame.src, "blob:test-1");
    assert.equal(dom.pdfFrame.classList.contains("is-html-report"), true);
    assert.equal(dom.btnPdfDownload.textContent, "⬇ HTML");

    pdfViewer.close();
    assert.equal(pdfViewer.isOpen(), false);
    assert.deepEqual(env.revokedBlobs, ["blob:test-1"]);

    // 2. Failed Rayen PDF renders retry button and succeeds when clicked
    const doc = { kind: "receta", id: 901, attId: 100, label: "Crónica", fileName: "Receta_1.pdf" };
    await pdfViewer.openDocs([doc], 0);
    assert.equal(dom.pdfError.classList.contains("hidden"), false);

    const retryBtn = dom.pdfError.querySelector(".pdf-retry-btn");
    assert.ok(retryBtn, "Expected Reintentar button on PDF error");
    retryBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(calls, 2);
    assert.equal(dom.pdfFrame.src, "blob:test-2");
    assert.equal(dom.btnPdfPrint.disabled, false);

    pdfViewer.clearCache();
    assert.ok(env.revokedBlobs.includes("blob:test-2"));
  } finally {
    env.restore();
  }
});

test("detail-view copies pure RUTCONDV on RUT click, opens 3-option print menu, and defers hydration re-render while menu is open", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const att = clinical.normalizeAttention({
      Id: 501,
      Fecha: "20261203 143000",
      RutPaciente: "12.345.678-K",
      NombreCompleto: "Paciente Prueba Clínico",
      TipoDeAtencion: "TLM Reumatología",
      Diagnosticos: [{ DescripcionClasificacion: "Artritis reumatoide" }],
    });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" },
      activePatient: null,
      rawAttentions: [],
      hitCap: false,
    });
    store.state.myAttentions = [att];
    store.pinAttention(501);

    const dom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("article"),
    };

    const copied = [];
    const printCalls = [];
    const detailView = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: (text, msg) => copied.push({ text, msg }),
        onOpenHistory: () => {},
        onPrintOption: (a, mode) => printCalls.push({ id: a.id, mode }),
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });

    detailView.render();

    // 1. Clicking RUT button copies pure RUTCONDV (no dots, no hyphen)
    const rutBtn = dom.detailBody.querySelector(".rut-copy-btn");
    assert.ok(rutBtn);
    assert.equal(rutBtn.textContent, "12.345.678-K");
    rutBtn.click();
    assert.equal(copied.length, 1);
    assert.equal(copied[0].text, "12345678K");

    // 2. Clicking printer trigger opens 3-option menu
    const trigger = dom.detailBody.querySelector(".print-menu-trigger");
    const menu = dom.detailBody.querySelector(".print-menu");
    assert.ok(trigger && menu);
    assert.equal(menu.classList.contains("hidden"), true);

    trigger.click();
    assert.equal(detailView.isMenuOpen(), true);
    assert.equal(menu.classList.contains("hidden"), false);

    // 3. Deferred hydration re-render must NOT close the open menu under the user's cursor
    store.applyFullAttention(
      501,
      {
        Id: 501,
        Fecha: "20261203 143000",
        RutPaciente: "12345678K",
        NombreCompleto: "Paciente Prueba Clínico",
        Recetas: [{ Id: 8001, TipoReceta: "Crónica", EstadoReceta: "Pendiente" }],
      },
      999
    );
    detailView.render({ deferIfMenuOpen: true });
    assert.equal(detailView.isMenuOpen(), true);
    assert.equal(menu.classList.contains("hidden"), false);

    // 4. Selecting "Imprimir todas las atenciones médicas" fires callback, closes menu, and flushes deferred render
    const items = dom.detailBody.querySelectorAll(".print-menu-item");
    assert.deepEqual(
      items.map((i) => i.textContent),
      [
        "Imprimir atención actual",
        "Imprimir todas las atenciones médicas",
        "Imprimir toda la ficha clínica",
      ]
    );
    items[1].click();
    assert.deepEqual(printCalls, [{ id: 501, mode: "medical" }]);
    assert.equal(detailView.isMenuOpen(), false);
    // Deferred hydration render has now flushed: Rx chip appears without "Pendiente"
    const renderedText = collectText(dom.detailBody);
    assert.ok(renderedText.includes("Crónica"));
    assert.equal(/pendiente/i.test(renderedText), false);

    // 5. destroy() removes global pointerdown listener cleanly
    assert.equal(env.docListeners.get("pointerdown")?.size, 1);
    detailView.destroy();
    assert.equal(env.docListeners.get("pointerdown")?.size, 0);
  } finally {
    env.restore();
  }
});

test("detail-view renders Recetas cleanly without redundant per-drug labels or recipe download button", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const att = clinical.normalizeAttention({
      Id: 502,
      Fecha: "20261204 100000",
      RutPaciente: "12345678K",
      NombreCompleto: "Paciente Recetas Limpias",
      Recetas: [
        { Id: 7001, TipoReceta: "Crónica", EstadoReceta: "Pendiente", EsIniciativaHearts: true },
        { Id: 7002, TipoReceta: "Morbilidad", EstadoReceta: "Por Despachar" },
      ],
      Prescripciones: [
        {
          Id: 1,
          IdReceta: 7001,
          Descripcion: "Espironolactona 25 mg Comprimidos: 1.5 Comprimidos cada 24 horas",
        },
        {
          Id: 2,
          IdReceta: 7002,
          Descripcion: "Paracetamol 500 mg Comprimidos: 2 Comprimidos cada 12 horas",
        },
        {
          Id: 3,
          IdReceta: 7001,
          Descripcion: "Enalapril 10 mg Comprimidos: 1 Comprimido cada 12 horas",
          Suspendido: true,
        },
      ],
      EspecialidadesDerivadas: [{ Id: 8001, Descripcion: "Reumatología" }],
    });
    store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });
    store.state.myAttentions = [att];
    store.pinAttention(502);

    const dom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("article"),
    };
    const copied = [];
    const detailView = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: (text, msg) => copied.push({ text, msg }),
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });

    detailView.render();

    // 1. Section title is "Recetas" with semantic .section-recetas class
    const rxSection = dom.detailBody.querySelector(".section-recetas");
    assert.ok(rxSection, "Expected .section-recetas card");
    const rxTitle = rxSection.querySelector(".section-header").querySelector("span").textContent;
    assert.equal(rxTitle, "Recetas");

    // 2. No redundant Crónica / Morbilidad / HEARTS badges beneath individual drugs,
    //    while drug-level "Suspendido" badge is preserved
    const rxBadges = rxSection.querySelectorAll(".badge").map((b) => b.textContent);
    assert.deepEqual(rxBadges, ["Suspendido"]);

    // 3. Emitted recipe rows only show print button (no download button), while IC still has 2 actions
    const docRows = dom.detailBody.querySelectorAll(".doc-row");
    assert.equal(docRows.length, 3);
    assert.equal(docRows[0].querySelectorAll("button").length, 1);
    assert.equal(docRows[1].querySelectorAll("button").length, 1);
    assert.equal(docRows[2].querySelectorAll("button").length, 2);

    // 4. "Copiar activos" copies compact inline comma-separated list excluding suspended drugs
    const copyBtn = rxSection.querySelector(".section-copy-btn");
    assert.ok(copyBtn);
    copyBtn.click();
    assert.equal(
      copied[0].text,
      "Espironolactona 25 mg: 1.5 comp/d, Paracetamol 500 mg: 2 comp c12h"
    );

    detailView.destroy();
  } finally {
    env.restore();
  }
});

test("list-view renders progressively in 80-row slices and expands on ensureRendered()", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const rawItems = Array.from({ length: 105 }, (_, i) => ({
      Id: 1000 + i,
      Fecha: `202611${String((i % 28) + 1).padStart(2, "0")} 100000`,
      RutPaciente: `${10000000 + i}1`,
      NombreCompleto: `Nombre${i} ApellidoP${i} ApellidoM${i}`,
      TipoDeAtencion: "Medicina Interna CAE",
    }));
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: rawItems,
      hitCap: false,
    });

    const dom = {
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
      attentionList: createFakeElement("div"),
    };

    const listView = createListView({
      dom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: () => {},
        onTogglePatientGroup: () => {},
      },
    });

    listView.render();
    assert.equal(dom.attentionList.querySelectorAll(".att-card").length, INITIAL_RENDER_LIMIT);
    const loadMoreBtn = dom.attentionList.querySelector(".list-load-more");
    assert.ok(loadMoreBtn);
    assert.equal(loadMoreBtn.textContent, "Mostrar más (25 restantes)");

    // Ensure the very last sorted item gets rendered automatically
    const lastAtt = store.getVisibleAttentions()[104];
    listView.ensureRendered(lastAtt.id);
    assert.equal(dom.attentionList.querySelectorAll(".att-card").length, 105);
    assert.equal(dom.attentionList.querySelector(".list-load-more"), null);
  } finally {
    env.restore();
  }
});

test("filter-bar renders dynamic Telemedicina/IC optgroups and removable active pills", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: [
        {
          Id: 1,
          Fecha: "20261203 100000",
          RutPaciente: "111111111",
          NombreCompleto: "Paciente A",
          TipoDeAtencion: "TLM Reumatología",
          EspecialidadesDerivadas: [{ Id: 10, Descripcion: "Reumatología" }],
        },
        {
          Id: 2,
          Fecha: "20261202 100000",
          RutPaciente: "222222222",
          NombreCompleto: "Paciente B",
          TipoDeAtencion: "Pre-TLM Gastroenterología Adulto",
          EspecialidadesDerivadas: [],
        },
      ],
      hitCap: false,
    });

    const dom = {
      selectAttentionType: createFakeElement("select"),
      selectIcFilter: createFakeElement("select"),
      activeFiltersStrip: createFakeElement("div"),
      btnClearFilters: createFakeElement("button"),
      optionsDrawer: createFakeElement("div"),
      icHydrationHint: createFakeElement("div"),
    };

    const filterBar = createFilterBar({ dom, store });
    filterBar.sync();

    assert.equal(dom.activeFiltersStrip.classList.contains("hidden"), true);
    assert.equal(dom.btnClearFilters.classList.contains("hidden"), true);
    assert.ok(collectText(dom.selectAttentionType).includes("Telereumatología (1)"));
    assert.ok(collectText(dom.selectAttentionType).includes("Telegastroenterología (1)"));
    assert.ok(collectText(dom.selectIcFilter).includes("IC · Reumatología (1)"));

    // Activate both clinical filters and verify removable pills clear store state on click
    store.setAttentionTypeFilter("tlm:reumatologia");
    store.setIcFilter("ic:reumatologia");
    filterBar.sync();

    assert.equal(dom.activeFiltersStrip.classList.contains("hidden"), false);
    assert.equal(dom.btnClearFilters.classList.contains("hidden"), false);
    const pills = dom.activeFiltersStrip.querySelectorAll(".active-filter-pill");
    assert.equal(pills.length, 2);

    pills[0].click();
    assert.equal(store.state.attentionTypeFilter, "");
    assert.equal(store.state.icFilter, "ic:reumatologia");
  } finally {
    env.restore();
  }
});

test("createPrintController dispatches current PDF, medical-only filter, and full record cleanly", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });

  const openedDocs = [];
  let lastHtmlReport = null;
  const pdfViewer = {
    openDocs: (docs) => openedDocs.push(docs),
    openAsyncHtmlReport: async ({ loadReport }) => {
      lastHtmlReport = await loadReport();
    },
  };

  const bridgeCalls = [];
  const controller = createPrintController({
    store,
    pdfViewer,
    clinical,
    onSessionExpired: () => {},
    buildHtml: (opts) => `REPORT:${opts.title}:${opts.attentions.length}`,
    callBridge: async (msg) => {
      bridgeCalls.push(msg);
      return {
        ok: true,
        idUsuario: 777,
        attentions: [
          {
            Id: 1,
            Fecha: "20261203 100000",
            RutPaciente: "123456785",
            NombreCompleto: "Paciente Test",
            FuncionariosPrestadores: [{ Id: 10, NombreCompleto: "Dr. A", IdInstrumento: 7, Instrumento: "Médico" }],
          },
          {
            Id: 2,
            Fecha: "20261201 100000",
            RutPaciente: "123456785",
            NombreCompleto: "Paciente Test",
            FuncionariosPrestadores: [{ Id: 20, NombreCompleto: "Enf. B", IdInstrumento: 3, Instrumento: "Enfermero(a)" }],
          },
        ],
      };
    },
  });

  const att = clinical.normalizeAttention({
    Id: 1,
    IdCita: 99,
    IdUsuarioAps: 777,
    Fecha: "20261203 100000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Test",
  });

  controller.handlePrintOption(att, "current");
  assert.equal(openedDocs.length, 1);
  assert.equal(openedDocs[0][0].kind, "atencion");

  await controller.handlePrintOption(att, "medical");
  assert.equal(bridgeCalls[0].abortKey, "printHistory");
  assert.equal(lastHtmlReport.ok, true);
  assert.equal(lastHtmlReport.html, "REPORT:Todas las atenciones médicas:1");

  await controller.handlePrintOption(att, "full");
  assert.equal(lastHtmlReport.ok, true);
  assert.equal(lastHtmlReport.html, "REPORT:Ficha clínica completa:2");
});
