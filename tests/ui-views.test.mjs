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
import { createCommandPalette } from "../ui/command-palette.js";
import { bindKeyboardShortcuts } from "../ui/shortcuts.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function installUiEnv() {
  return installFakeDom({ mockBlobUrls: true });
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
      onSessionLost: () => {},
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

    // 1. Ephemeral HTML report creates blob, moves focus to close button, and restores opener focus on close()
    const openerBtn = createFakeElement("button");
    openerBtn.isConnected = true;
    openerBtn.focus = () => {
      env.fakeDoc.activeElement = openerBtn;
    };
    dom.btnPdfClose.isConnected = true;
    dom.btnPdfClose.focus = () => {
      env.fakeDoc.activeElement = dom.btnPdfClose;
    };
    document.body.appendChild(openerBtn);
    openerBtn.focus();
    assert.equal(env.fakeDoc.activeElement, openerBtn);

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
    assert.equal(env.fakeDoc.activeElement, dom.btnPdfClose);
    assert.equal(dom.pdfFrame.src, "blob:test-1");
    assert.equal(dom.pdfFrame.classList.contains("is-html-report"), true);
    assert.equal(collectText(dom.btnPdfDownload), "HTML");

    pdfViewer.close();
    assert.equal(pdfViewer.isOpen(), false);
    assert.equal(env.fakeDoc.activeElement, openerBtn);
    assert.deepEqual(env.revokedBlobs, ["blob:test-1"]);

    // 2. Failed Rayen PDF renders retry button, keeps original opener focus across retry, and succeeds when clicked
    openerBtn.focus();
    const doc = { kind: "receta", id: 901, attId: 100, label: "Crónica", fileName: "Receta_1.pdf" };
    await pdfViewer.openDocs([doc], 0);
    assert.equal(dom.pdfError.classList.contains("hidden"), false);

    const retryBtn = dom.pdfError.querySelector(".pdf-retry-btn");
    assert.ok(retryBtn, "Expected Reintentar button on PDF error");
    env.fakeDoc.activeElement = retryBtn;
    retryBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(calls, 2);
    assert.equal(dom.pdfFrame.src, "blob:test-2");
    assert.equal(dom.btnPdfPrint.disabled, false);

    pdfViewer.clearCache();
    assert.equal(env.fakeDoc.activeElement, openerBtn);
    assert.ok(env.revokedBlobs.includes("blob:test-2"));
  } finally {
    env.restore();
  }
});

test("detail-view copies pure RUTCONDV on RUT click, opens 4-option print menu, and defers hydration re-render while menu is open", () => {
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
        "Ficha completa en un PDF…",
        "Informes de hospitalización (PDF)…",
        "Informes de urgencia DAU (PDF)…",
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

    // Active openOnlyFilter with 0 matching encounters reports active-filter empty state
    store.setOpenOnlyFilter(true);
    listView.render();
    assert.ok(
      collectText(dom.attentionList).includes("Sin atenciones que coincidan con los filtros activos.")
    );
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

test("filter-bar bind wires dates, options drawer and lazy IC hydration", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: [],
      hitCap: false,
    });
    const names = [
      "selectDatePreset", "btnToggleOptions", "btnApplyDates", "inputFromDate", "inputToDate",
      "optionsDrawer", "customDateRow", "btnViewChrono", "btnViewPatients", "selectStatusFilter",
      "selectAttentionType", "selectIcFilter", "btnClearFilters", "activeFiltersStrip",
      "icHydrationHint",
    ];
    const dom = Object.fromEntries(names.map((n) => [n, createFakeElement("div")]));
    dom.optionsDrawer.classList.add("hidden");
    dom.customDateRow.classList.add("hidden");

    const calls = { reload: 0, hydrateAll: 0, visible: 0 };
    const toasts = [];
    const hydrator = {
      hydrateVisible: () => calls.visible++,
      hydrateAllRemaining: () => calls.hydrateAll++,
      getHydrationProgress: () => ({ pending: 2, hydrated: 1, total: 3, active: true }),
    };
    const filterBar = createFilterBar({ dom, store });
    filterBar.bind({ hydrator, reloadMine: () => calls.reload++, showToast: (m) => toasts.push(m) });

    // "Custom range" preset opens the drawer and the date row without reloading.
    dom.selectDatePreset.value = "-1";
    dom.selectDatePreset.dispatch("change");
    assert.equal(dom.optionsDrawer.classList.contains("hidden"), false);
    assert.equal(dom.customDateRow.classList.contains("hidden"), false);
    assert.equal(calls.reload, 0);

    // An inverted range is refused with a toast; a valid one closes the drawer and reloads.
    dom.inputFromDate.value = "2026-12-05";
    dom.inputToDate.value = "2026-12-01";
    dom.btnApplyDates.click();
    assert.equal(toasts.length, 1);
    assert.equal(calls.reload, 0);
    dom.inputToDate.value = "2026-12-06";
    dom.btnApplyDates.click();
    assert.equal(calls.reload, 1);
    assert.equal(store.state.datePresetDays, -1);
    assert.equal(dom.optionsDrawer.classList.contains("hidden"), true);

    // Touching the IC filter in "mine" mode hydrates the rest of the list and shows the hint.
    dom.selectIcFilter.dispatch("focus");
    assert.equal(calls.hydrateAll, 1);
    dom.selectIcFilter.value = "__ANY__";
    dom.selectIcFilter.dispatch("change");
    assert.equal(store.state.icFilter, "__ANY__");
    assert.equal(calls.hydrateAll, 2);
    assert.equal(dom.icHydrationHint.classList.contains("hidden"), false);

    dom.btnClearFilters.click();
    assert.equal(store.state.icFilter, "");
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
    onSessionLost: () => {},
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

test("minimalist detail hides empty docs bar, shows the Lista back button when expanded, separates history split ratio, and renders timeline year dividers + Solo médicas", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });

    // Separate split ratio per mode
    store.setSplitRatio(0.42, { persist: true });
    assert.equal(store.getActiveSplitRatio(), 0.42);
    assert.equal(store.serializePreferences().historySplitRatio, 0.30);

    const med2026 = clinical.normalizeAttention({
      Id: 601,
      IdUsuario: 901,
      Fecha: "20261110 100000",
      RutPaciente: "123456785",
      NombreCompleto: "María José González Pérez",
      EdadTexto: "58 años 3 meses",
      IdSexo: 2,
      TipoDeAtencion: "Control Medicina Interna",
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Test", IdInstrumento: 7, Instrumento: "Médico" }],
      Diagnosticos: [{ DescripcionClasificacion: "HTA" }],
    });
    const enf2025 = clinical.normalizeAttention({
      Id: 602,
      IdUsuario: 901,
      Fecha: "20250915 090000",
      RutPaciente: "123456785",
      NombreCompleto: "María José González Pérez",
      TipoDeAtencion: "Control Enfermería",
      FuncionariosPrestadores: [{ Id: 200002, NombreCompleto: "Enf. Prueba", IdInstrumento: 3, Instrumento: "Enfermero(a)" }],
    });

    store.state.myAttentions = [med2026];
    store.pinAttention(601);

    const dom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("article"),
    };

    let collapsed = 0;
    const detailView = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
        onCollapseReader: () => {
          collapsed += 1;
          store.setReaderExpanded(false);
        },
        onToggleTimelineOnlyMedical: () => store.toggleTimelineOnlyMedical(),
      },
    });

    detailView.render();

    // 1. Zero documents -> NO .docs-bar rendered at all (no "Sin receta" noise!)
    assert.equal(dom.detailBody.querySelector(".docs-bar"), null);
    // 2. Clean name omits 2nd given name ("María González Pérez") & no Lista back button while not expanded
    assert.equal(dom.detailBody.querySelector(".patient-banner-name")?.textContent, "María González Pérez");
    assert.equal(dom.detailBody.querySelector(".banner-back-list-btn"), null);

    // 3. Expanding reader shows the Lista back button in patient banner; clicking it collapses cleanly
    store.setReaderExpanded(true);
    detailView.render();
    const backBtn = dom.detailBody.querySelector(".banner-back-list-btn");
    assert.equal(collectText(backBtn), "Lista");
    assert.ok(backBtn.querySelector('[data-icon-name="arrowLeft"]'));
    backBtn.click();
    assert.equal(collapsed, 1);
    assert.equal(store.state.readerExpanded, false);

    // 4. Enter patient history -> uses independent historySplitRatio (0.30) and preserves mine ratio (0.42)
    store.enterPatientHistory(med2026);
    assert.equal(store.getActiveSplitRatio(), 0.30);
    store.setSplitRatio(0.28);
    assert.equal(store.state.historySplitRatio, 0.28);
    assert.equal(store.state.splitRatio, 0.42);

    store.state.patientAttentions = [med2026, enf2025];
    store.setPatientHistoryView("timeline");
    detailView.render();

    // 5. Timeline renders year dividers (2026 & 2025), dims non-medical entry, and filters with Solo médicas
    const years = dom.detailBody.querySelectorAll(".timeline-year-sep").map((n) => n.dataset.timelineYear);
    assert.deepEqual(years, ["2026", "2025"]);
    assert.equal(dom.detailBody.querySelectorAll(".timeline-entry.is-non-medical").length, 1);

    const medToggle = dom.detailBody.querySelector('[data-timeline-action="toggle-medical"]');
    assert.ok(medToggle);
    medToggle.click();
    detailView.render();
    assert.equal(dom.detailBody.querySelectorAll(".timeline-entry").length, 1);
    assert.deepEqual(
      dom.detailBody.querySelectorAll(".timeline-year-sep").map((n) => n.dataset.timelineYear),
      ["2026"]
    );

    // 6. Sticky patient safety bar stays hidden at scrollTop=0, appears past 56px with Allergies, and scrolls back to top
    store.setPatientHistoryView("individual");
    const attWithAllergy = {
      ...med2026,
      antecedentes: {
        ...med2026.antecedentes,
        alergias: [{ id: 1, text: "Penicilina", extra: "", fecha: "" }],
      },
    };
    store.state.patientAttentions = [attWithAllergy];
    store.pinAttention(attWithAllergy.id);
    detailView.render();

    const stickyBar = dom.detailContentWrap.querySelector('[data-sticky-bar="1"]');
    assert.ok(stickyBar, "sticky identity strip mounts inside detailContentWrap");
    assert.equal(stickyBar.classList.contains("is-visible"), false);
    assert.match(collectText(stickyBar), /Alergia/);

    dom.detailBody.scrollTop = 120;
    dom.detailBody.dispatch("scroll");
    assert.equal(stickyBar.classList.contains("is-visible"), true);

    stickyBar.querySelector(".detail-sticky-top-btn").click();
    assert.equal(dom.detailBody.scrollTop, 0);
    assert.equal(stickyBar.classList.contains("is-visible"), false);

    // 7. Timeline 3-tier visual hierarchy: urgent vs clinical vs compact collapsible administrative/non-medical
    const urg2026 = clinical.normalizeAttention({
      Id: 5003,
      Fecha: "20261202 221000",
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Crono",
      TipoDeAtencion: "Urgencia Adulto",
      EsUrgencia: true,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Urgencia", Instrumento: "Médico" }],
      Diagnosticos: [{ DescripcionDiagnostico: "Dolor torácico" }],
    });
    const adminStub2026 = clinical.normalizeAttention({
      Id: 5004,
      Fecha: "20261115 090000",
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Crono",
      TipoDeAtencion: "Atención Administrativa - Renovación receta",
      EsAdministrativa: true,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
    });
    store.state.patientAttentions = [attWithAllergy, urg2026, adminStub2026, enf2025];
    store.state.timelineOnlyMedical = false;
    store.setPatientHistoryView("timeline");
    detailView.render();

    assert.equal(dom.detailBody.querySelectorAll('.timeline-entry[data-timeline-tier="urgent"]').length, 1);
    assert.equal(dom.detailBody.querySelectorAll('.timeline-entry[data-timeline-tier="clinical"]').length, 1);
    const compactEntries = dom.detailBody.querySelectorAll('details.timeline-entry.is-compact');
    assert.equal(compactEntries.length, 2, "administrative stub + non-medical collapse to compact details");
    assert.equal(compactEntries.every((d) => !d.open), true);

    const expandAllBtn = dom.detailBody.querySelector('[data-timeline-action="toggle-compact"]');
    assert.ok(expandAllBtn);
    expandAllBtn.click();
    assert.equal(compactEntries.every((d) => d.open), true);
    expandAllBtn.click();
    assert.equal(compactEntries.every((d) => !d.open), true);

    detailView.destroy();
  } finally {
    env.restore();
  }
});

test("Side Panel command palette (Ctrl/Cmd+K) filters commands accent-insensitively and executes via keyboard", () => {
  const env = installUiEnv();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const ran = [];

    const palette = createCommandPalette({
      modalEl,
      getCommands: () => [
        { id: "lab", icon: "flask", title: "Orden de laboratorio", keywords: "examenes", run: () => ran.push("lab") },
        { id: "img", icon: "scan", title: "Orden de imágenes", keywords: "tac rx", run: () => ran.push("img") },
        { id: "ai", icon: "spark", title: "Asistente IA (sin ID)", keywords: "resumen", run: () => ran.push("ai") },
      ],
    });

    assert.equal(palette.isOpen(), false);
    palette.open();
    assert.equal(palette.isOpen(), true);
    assert.equal(modalEl.querySelectorAll("[data-palette-cmd]").length, 3);

    // Filter accent-insensitively ("imagenes" matches "Orden de imágenes")
    const input = modalEl.querySelector('[data-palette-input="1"]');
    assert.ok(input);
    input.value = "imagenes";
    input.dispatch("input", { target: input });
    const filtered = modalEl.querySelectorAll("[data-palette-cmd]");
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].dataset.paletteCmd, "img");

    // Enter executes command and closes palette cleanly
    input.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    assert.deepEqual(ran, ["img"]);
    assert.equal(palette.isOpen(), false);

    // Toggle open + ArrowDown + Enter executes 2nd item
    palette.toggle();
    const input2 = modalEl.querySelector('[data-palette-input="1"]');
    input2.dispatch("keydown", { key: "ArrowDown", preventDefault: () => {} });
    input2.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    assert.deepEqual(ran, ["img", "img"]);

    // Escape closes cleanly
    palette.open();
    const input3 = modalEl.querySelector('[data-palette-input="1"]');
    input3.dispatch("keydown", { key: "Escape", preventDefault: () => {} });
    assert.equal(palette.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("Alt+P keyboard shortcut toggles discreet Privacy Mode cleanly", () => {
  const env = installFakeDom();
  try {
    let privacyToggles = 0;
    bindKeyboardShortcuts({
      dom: {
        searchInput: createFakeElement("input"),
        optionsDrawer: createFakeElement("div"),
        btnToggleOptions: createFakeElement("button"),
      },
      getState: () => ({ mode: "mine", readerExpanded: false }),
      pdfViewer: { isOpen: () => false, close: () => {} },
      detailView: { closeMenus: () => false },
      onStepSelection: () => {},
      onExitTimeline: () => {},
      onCollapseReader: () => {},
      onTogglePrivacyMode: () => {
        privacyToggles += 1;
      },
    });

    let prevented = false;
    env.fakeDoc.dispatch("keydown", {
      key: "p",
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      target: env.fakeDoc.body,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(privacyToggles, 1);
  } finally {
    env.restore();
  }
});

test("list-view and detail-view show OA ▾ dropdown menu for multiple OAs (without OA OA duplication) and render clinical attachments with study tags", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: [
        {
          Id: 501,
          IdCita: 601,
          IdNodo: 5576,
          IdUsuario: 99001,
          Fecha: "20261204 104700",
          RutPaciente: "123456780",
          NombreCompleto: "Paciente Sintetico Prueba",
          TipoDeAtencion: "Control Medicina Interna",
          OrdenAtencionInterna: [
            { Id: 7001, IdAtencion: 501, Motivo: "Control Medicina Interna", CuantosDiasMas: 30, FechaSugerida: "20270104 000000" },
            { Id: 7002, IdAtencion: 501, Motivo: "Control Enfermería CV", CuantosDiasMas: 15, FechaSugerida: "20261219 000000" },
          ],
          ArchivosAdjunto: [
            { NombreArchivo: "HOLTER DE RITMO PACIENTE SINTETICO.pdf", PathAzure: "att_holter.pdf" },
            { NombreArchivo: "INFORME_ECOCARDIOGRAMA_TT.pdf", PathAzure: "att_ecocg.pdf" },
          ],
        },
      ],
      hitCap: false,
    });
    store.pinAttention(501);

    const listDom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const openedGroups = [];
    const openedAttachments = [];

    const listView = createListView({
      dom: listDom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: (_att, group) => openedGroups.push(group),
        onOpenAttachment: (_att, doc) => openedAttachments.push(doc),
        onTogglePatientGroup: () => {},
      },
    });
    listView.render();

    // 1. Left list shows OA ▾ and Adj ▾ with popover menus
    const oaListBtn = listDom.attentionList.querySelector('[data-doc-list-trigger="orden:501"]');
    assert.ok(oaListBtn, "List row with 2 OAs must render OA dropdown trigger");
    assert.equal(oaListBtn.textContent, "OA ▾");
    oaListBtn.click();
    const oaPopover = env.fakeDoc.body.querySelector(".list-doc-popover");
    assert.ok(oaPopover, "Clicking OA ▾ must open popover listing both OAs");
    assert.ok(collectText(oaPopover).includes("Control Medicina Interna"));
    assert.ok(collectText(oaPopover).includes("Control Enfermería CV"));
    assert.ok(collectText(oaPopover).includes("Imprimir todos (2)"));
    oaPopover.querySelector('[data-doc-menu-item="7002"]').click();
    assert.equal(openedGroups.length, 1);
    assert.equal(openedGroups[0].length, 1);
    assert.equal(openedGroups[0][0].id, 7002);

    const adjListBtn = listDom.attentionList.querySelector('[data-attach-list-trigger="501"]');
    assert.ok(adjListBtn, "List row with 2 attachments must render Adj ▾ trigger");
    assert.equal(adjListBtn.textContent, "Adj ▾");
    adjListBtn.click();
    const adjPopover = env.fakeDoc.body.querySelector(".list-doc-popover");
    assert.ok(adjPopover);
    assert.ok(collectText(adjPopover).includes("Holter de ritmo"));
    assert.ok(collectText(adjPopover).includes("Ecocardiograma"));
    adjPopover.querySelector('[data-attach-menu-item="att_holter.pdf"]').click();
    assert.equal(openedAttachments.length, 1);
    assert.equal(openedAttachments[0].pathAzure, "att_holter.pdf");

    // 2. Detail view renders OA (2) ▾ (no duplicate "OA OA (2)") + Attachments section with EDA from patientExtras
    const detailDom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("div"),
    };
    const openedSingleDocs = [];
    const detailView = createDetailView({
      dom: detailDom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: () => {},
        onOpenDoc: (doc) => openedSingleDocs.push(doc),
        onOpenDocGroup: (docs) => openedGroups.push(docs),
        onOpenAttachment: (_att, doc) => openedAttachments.push(doc),
        getPatientExtras: () => ({
          attachments: clinical.normalizePatientAttachments([
            {
              Id: 901,
              IdAtencion: 0,
              IdNodo: 5576,
              IdUsuario: 99001,
              NombreArchivo: "INFORME_COLONOSCOPIA_2026.pdf",
              PathAzure: "att_colono.pdf",
              Fecha: "20261015 090000",
              Origen: "Endoscopía",
              TamanoArchivo: 410,
            },
          ]),
        }),
        onSelectFromTimeline: () => {},
      },
    });
    detailView.render();

    const detailText = collectText(detailDom.detailBody);
    assert.equal(detailText.includes("OA OA"), false, "Must never duplicate OA label as OA OA (2)");
    const oaDetailTrigger = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-oa");
    assert.ok(oaDetailTrigger, "Detail view must render OA dropdown menu trigger with ▾");
    assert.ok(collectText(oaDetailTrigger).includes("OA"));
    assert.ok(collectText(oaDetailTrigger).includes("(2)"));
    assert.ok(collectText(oaDetailTrigger).includes("▾"));

    // Click OA dropdown in detail view -> pick 1st OA directly
    oaDetailTrigger.click();
    const oaItem1 = detailDom.detailBody.querySelector('[data-doc-menu-item="7001"]');
    assert.ok(oaItem1);
    oaItem1.click();
    assert.equal(openedSingleDocs.length, 1);
    assert.equal(openedSingleDocs[0].id, 7001);

    // Dedicated clinical attachments section renders common tag + detected study types
    const attachSec = detailDom.detailBody.querySelector('[data-section-kind="attachments"]');
    assert.ok(attachSec, "Clinical viewer must include Archivos adjuntos section");
    const attachText = collectText(attachSec);
    assert.ok(attachText.includes("Archivos adjuntos (3)"));
    assert.ok(attachText.includes("Archivo adjunto"));
    assert.ok(attachText.includes("Holter de ritmo"));
    assert.ok(attachText.includes("Ecocardiograma"));
    assert.ok(attachText.includes("Colonoscopía"));

    attachSec.querySelector('[data-open-attachment="att_colono.pdf"]').click();
    assert.equal(openedAttachments.length, 2);
    assert.equal(openedAttachments[1].pathAzure, "att_colono.pdf");

    listView.destroy();
    detailView.destroy();
  } finally {
    env.restore();
  }
});

test("All 5 tags (Rx, OA, IC, Ex, Adj) render individual-print dropdowns when >1 file across list, detail, and timeline", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: [
        {
          Id: 601,
          IdCita: 6010,
          IdNodo: 5576,
          IdUsuario: 88001,
          Fecha: "20261205 112000",
          Paciente: "PACIENTE SINTETICO MULTI",
          Rut: "12345678-5",
          Edad: "54 años",
          Recetas: [
            { Id: 8101, Tipo: "Otras Crónicas", Estado: "Emitida", EsExterna: false },
            { Id: 8102, Tipo: "Otras Crónicas", Estado: "Emitida", EsExterna: false },
          ],
          OrdenAtencionInterna: [
            { Id: 8201, Motivo: "Control Medicina Interna", FechaSugerida: "20270110" },
            { Id: 8202, Motivo: "Control Nutrición", FechaSugerida: "20270120" },
          ],
          EspecialidadesDerivadas: [
            { Id: 8301, Descripcion: "Cardiología" },
            { Id: 8302, Descripcion: "Gastroenterología" },
          ],
          ExamenesSolicitados: [
            { Id: 8401, Descripcion: "Perfil bioquímico" },
            { Id: 8402, Descripcion: "Hemograma completo" },
          ],
          ArchivosAdjunto: [
            { NombreArchivo: "INFORME_EDA_2026.pdf", PathAzure: "att_eda_601.pdf" },
          ],
        },
      ],
      hitCap: false,
    });
    store.pinAttention(601);

    // Patient extras include 1 encounter-matched GestorDocumento attachment (IdAtencion: 601)
    // AND 1 patient-wide ficha attachment (IdAtencion: 0)
    const cachedExtras = {
      attachments: clinical.normalizePatientAttachments([
        {
          Id: 951,
          IdAtencion: 601,
          IdNodo: 5576,
          IdUsuario: 88001,
          NombreArchivo: "HOLTER_DE_PRESION_MAPA.pdf",
          PathAzure: "att_mapa_601.pdf",
          Fecha: "20261205 110000",
          Origen: "Cardiología",
          TamanoArchivo: 220,
        },
        {
          Id: 952,
          IdAtencion: 0,
          IdNodo: 5576,
          IdUsuario: 88001,
          NombreArchivo: "INFORME_ECOCARDIOGRAMA_2026.pdf",
          PathAzure: "att_eco_ficha.pdf",
          Fecha: "20261110 093000",
          Origen: "Cardiología",
          TamanoArchivo: 380,
        },
      ]),
    };

    const listDom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const listOpenedGroups = [];
    const listRxTexts = [];
    const listOpenedAttachments = [];

    const listView = createListView({
      dom: listDom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: (_att, docs) => listOpenedGroups.push(docs),
        onOpenRxText: (_att, docs) => listRxTexts.push(docs),
        onOpenAttachment: (_att, doc) => listOpenedAttachments.push(doc),
        getPatientExtras: () => cachedExtras,
        onTogglePatientGroup: () => {},
      },
    });
    listView.render();

    // List view: ALL 5 tags show dropdown triggers with ▾
    const rxListBtn = listDom.attentionList.querySelector('[data-rx-list-trigger="601"]');
    const oaListBtn = listDom.attentionList.querySelector('[data-doc-list-trigger="orden:601"]');
    const icListBtn = listDom.attentionList.querySelector('[data-doc-list-trigger="interconsulta:601"]');
    const exListBtn = listDom.attentionList.querySelector('[data-doc-list-trigger="examen:601"]');
    const adjListBtn = listDom.attentionList.querySelector('[data-attach-list-trigger="601"]');
    assert.equal(rxListBtn?.textContent, "Rx ▾");
    assert.equal(oaListBtn?.textContent, "OA ▾");
    assert.equal(icListBtn?.textContent, "IC ▾");
    assert.equal(exListBtn?.textContent, "Ex ▾");
    assert.equal(adjListBtn?.textContent, "Adj ▾");

    // Multi-Rx popover lists quick text, disambiguated individual recipes (#1 / #2), and Imprimir todas (2)
    rxListBtn.click();
    const rxPop = env.fakeDoc.body.querySelector(".list-doc-popover");
    assert.ok(rxPop, "Multi-Rx list popover must open");
    const rxPopText = collectText(rxPop);
    assert.ok(rxPopText.includes("Ver texto rápido (sin PDF)"));
    assert.ok(rxPopText.includes("#1"));
    assert.ok(rxPopText.includes("#2"));
    assert.ok(rxPopText.includes("Imprimir todas (2)"));
    rxPop.querySelector('[data-rx-menu-item="8102"]').click();
    assert.equal(listOpenedGroups.length, 1);
    assert.equal(listOpenedGroups[0].length, 1);
    assert.equal(listOpenedGroups[0][0].id, 8102);

    // Multi-IC & Multi-Ex popovers open single doc cleanly
    icListBtn.click();
    const icPop = env.fakeDoc.body.querySelector(".list-doc-popover");
    assert.ok(collectText(icPop).includes("Gastroenterología"));
    icPop.querySelector('[data-doc-menu-item="8302"]').click();
    assert.equal(listOpenedGroups.length, 2);
    assert.equal(listOpenedGroups[1][0].id, 8302);

    exListBtn.click();
    const exPop = env.fakeDoc.body.querySelector(".list-doc-popover");
    assert.ok(collectText(exPop).includes("Hemograma completo"));
    exPop.querySelector('[data-doc-menu-item="8402"]').click();
    assert.equal(listOpenedGroups.length, 3);
    assert.equal(listOpenedGroups[2][0].id, 8402);

    // List Adj popover includes encounter-matched GestorDocumento attachment (Holter de presión) + EDA, NOT ficha IdAtencion=0
    adjListBtn.click();
    const adjPop = env.fakeDoc.body.querySelector(".list-doc-popover");
    const adjPopText = collectText(adjPop);
    assert.ok(adjPopText.includes("Endoscopía alta (EDA)"));
    assert.ok(adjPopText.includes("Holter de presión"));
    assert.equal(adjPopText.includes("Ecocardiograma"), false, "Encounter row must not claim ficha-only attachment");
    adjPop.querySelector('[data-attach-menu-item="att_mapa_601.pdf"]').click();
    assert.equal(listOpenedAttachments.length, 1);
    assert.equal(listOpenedAttachments[0].pathAzure, "att_mapa_601.pdf");

    // Detail view: ALL 5 tags show uniform (N) ▾ chips including Rx (2) ▾ and Adj (3) ▾ (with ficha attachment!)
    const detailDom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("div"),
    };
    const detailSingleDocs = [];
    const detailDocGroups = [];
    const detailRxTexts = [];
    const detailAttachments = [];
    const detailView = createDetailView({
      dom: detailDom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: () => {},
        onOpenDoc: (doc) => detailSingleDocs.push(doc),
        onOpenDocGroup: (docs) => detailDocGroups.push(docs),
        onOpenRxText: (_att, docs) => detailRxTexts.push(docs),
        onOpenAttachment: (_att, doc) => detailAttachments.push(doc),
        getPatientExtras: () => cachedExtras,
        onSelectFromTimeline: () => {},
      },
    });
    detailView.render();

    const rxChip = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-rx");
    const oaChip = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-oa");
    const icChip = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-ic");
    const exChip = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-ex");
    const adjChip = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-adj");
    assert.ok(rxChip && collectText(rxChip).includes("Rx") && collectText(rxChip).includes("(2)") && collectText(rxChip).includes("▾"));
    assert.ok(oaChip && collectText(oaChip).includes("OA") && collectText(oaChip).includes("(2)") && collectText(oaChip).includes("▾"));
    assert.ok(icChip && collectText(icChip).includes("IC") && collectText(icChip).includes("(2)") && collectText(icChip).includes("▾"));
    assert.ok(exChip && collectText(exChip).includes("Ex") && collectText(exChip).includes("(2)") && collectText(exChip).includes("▾"));
    assert.ok(adjChip && collectText(adjChip).includes("Adj") && collectText(adjChip).includes("(3)") && collectText(adjChip).includes("▾"));

    // Pick individual recipe #1 from detail Rx (2) ▾ dropdown
    rxChip.click();
    detailDom.detailBody.querySelector('[data-rx-menu-item="8101"]').click();
    assert.equal(detailSingleDocs.length, 1);
    assert.equal(detailSingleDocs[0].id, 8101);

    // Pick Imprimir todas (2) from detail Rx (2) ▾ dropdown
    rxChip.click();
    rxChip.parentNode.querySelector('[data-doc-menu-action="all"]').click();
    assert.equal(detailDocGroups.length, 1);
    assert.equal(detailDocGroups[0].length, 2);

    // Pick ficha attachment from detail top-bar Adj (3) ▾ dropdown (marked "En ficha")
    adjChip.click();
    const adjMenuEl = adjChip.parentNode.querySelector('[role="menu"]');
    assert.ok(collectText(adjMenuEl).includes("En ficha"));
    assert.ok(collectText(adjMenuEl).includes("Ecocardiograma"));
    adjMenuEl.querySelector('[data-attach-menu-item="att_eco_ficha.pdf"]').click();
    assert.equal(detailAttachments.length, 1);
    assert.equal(detailAttachments[0].pathAzure, "att_eco_ficha.pdf");

    // Timeline view: multi-Rx and multi-Adj dropdowns also list individual files
    store.enterPatientHistory(store.findAttentionById(601));
    store.applyPatientHistoryResult({
      idUsuario: 88001,
      rawAttentions: [
        {
          Id: 601,
          IdCita: 6010,
          IdNodo: 5576,
          IdUsuario: 88001,
          Fecha: "20261205 112000",
          Paciente: "PACIENTE SINTETICO MULTI",
          Rut: "12345678-5",
          Edad: "54 años",
          Recetas: [
            { Id: 8101, Tipo: "Otras Crónicas", Estado: "Emitida", EsExterna: false },
            { Id: 8102, Tipo: "Retenida", Estado: "Emitida", EsExterna: true },
          ],
          ArchivosAdjunto: [
            { NombreArchivo: "INFORME_EDA_2026.pdf", PathAzure: "att_eda_601.pdf" },
          ],
        },
      ],
      hitCap: false,
    });
    store.togglePatientHistoryView(); // switch to timeline
    detailView.render();

    const tlRxTrigger = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-rx");
    const tlAdjTrigger = detailDom.detailBody.querySelector(".doc-group-menu-trigger.doc-icon-adj");
    assert.ok(tlRxTrigger && collectText(tlRxTrigger).includes("Rx (2)") && collectText(tlRxTrigger).includes("▾"));
    assert.ok(tlAdjTrigger && collectText(tlAdjTrigger).includes("Adj (2)") && collectText(tlAdjTrigger).includes("▾"));

    tlRxTrigger.click();
    const tlRxItem = detailDom.detailBody.querySelector('[data-rx-menu-item="8102"]');
    assert.ok(tlRxItem, "Timeline Rx (2) ▾ dropdown must expose individual recipe items");
    tlRxItem.click();
    assert.equal(detailSingleDocs.length, 2);
    assert.equal(detailSingleDocs[1].id, 8102);

    listView.destroy();
    detailView.destroy();
  } finally {
    env.restore();
  }
});

test("Single-recipe Rx dropdown shows recipe type, emission date, and duration (never Próx. despacho)", () => {
  const env = installUiEnv();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.applyMyAttentionsResult({
      session: { loggedIn: true, fnpId: 100001 },
      activePatient: null,
      rawAttentions: [
        {
          Id: 701,
          IdCita: 7010,
          IdNodo: 5576,
          IdUsuario: 88011,
          Fecha: "20261203 144300",
          Paciente: "PACIENTE SINTETICO CRONICO",
          Rut: "12345678-5",
          Edad: "53 años",
          Recetas: [
            {
              Id: 9101,
              IdAtencion: 701,
              TipoReceta: "Crónica",
              EstadoReceta: "Por Despachar",
              FechaGeneracion: "20261203 144300",
              FechaProximoDespacho: "20270102 000000",
              EsExterna: false,
            },
          ],
          Prescripciones: [
            {
              Id: 1,
              IdReceta: 9101,
              Descripcion: "Enalapril 10 mg Comprimidos: 1 comp cada 12 horas por 6 meses",
            },
          ],
        },
      ],
      hitCap: false,
    });
    store.pinAttention(701);

    const listDom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const openedGroups = [];
    const listView = createListView({
      dom: listDom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: (_att, docs) => openedGroups.push(docs),
        onOpenRxText: () => {},
        onTogglePatientGroup: () => {},
      },
    });
    listView.render();

    const rxBtn = listDom.attentionList.querySelector('[data-rx-list-trigger="701"]');
    assert.ok(rxBtn);
    rxBtn.click();
    const pop = env.fakeDoc.body.querySelector(".list-rx-popover");
    assert.ok(pop);
    const popText = collectText(pop);
    assert.ok(popText.includes("Ver texto rápido (sin PDF)"));
    assert.ok(popText.includes("Crónica · PDF"));
    assert.ok(popText.includes("Emitida: 03-12-2026 · Duración: 6 meses"));
    assert.equal(popText.includes("despacho"), false);

    pop.querySelector('[data-rx-menu-action="pdf"]').click();
    assert.equal(openedGroups.length, 1);
    assert.equal(openedGroups[0][0].id, 9101);

    listView.destroy();
  } finally {
    env.restore();
  }
});
