import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const DomHelper = require("../inpage/dom.js");
const { createEloisaUxController, SNIPPETS_STORAGE_KEY } = require("../inpage/encounter-ux.js");
const { createAgendaUxController } = require("../inpage/agenda-ux.js");

const { makeEl } = DomHelper;

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeAttentionDrawer(doc, { headerTitle, buttonText = "Guardar", closed = false, bodyChildren = [] }) {
  const saveBtn = makeEl(doc, "button", {
    className: "add-header-button",
    text: buttonText,
  });
  const header = makeEl(doc, "div", { className: "attention-form-header" }, [
    makeEl(doc, "label", { text: headerTitle }),
    saveBtn,
  ]);
  const body = makeEl(doc, "div", { className: "attention-forms-card-body" }, bodyChildren);
  const drawer = makeEl(
    doc,
    "div",
    { className: closed ? "attention-forms attention-form-anim-close" : "attention-forms" },
    [header, body]
  );
  doc.body.appendChild(drawer);
  return { drawer, saveBtn, body };
}

test("snippets bar attaches to Anamnesis & Indicaciones, inserts active meds, expands /macros, and persists custom macros", async () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  const storage = makeMemoryStorage();

  try {
    // 1. Mount Anamnesis textarea (#historiaEnfermedad)
    const historiaTa = makeEl(doc, "textarea", { id: "historiaEnfermedad" });
    const anamGroup = makeEl(doc, "div", { className: "form-group" }, [historiaTa]);
    doc.body.appendChild(anamGroup);

    // 2. Mount an open Indicaciones drawer with a textarea
    const indTa = makeEl(doc, "textarea", { id: "indicacionesText" });
    const indGroup = makeEl(doc, "div", { className: "form-group" }, [indTa]);
    makeAttentionDrawer(doc, { headerTitle: "Indicaciones", bodyChildren: [indGroup] });

    let medsCalls = 0;
    const bridge = {
      handleAction: async (msg) => {
        if (msg.action === Contracts.ACTIONS.FETCH_ACTIVE_MEDS_BRIEF) {
          medsCalls += 1;
          return {
            ok: true,
            activeCount: 2,
            text: "Losartán 50 mg 1 comp c/24h · Metformina 850 mg 1 comp c/12h",
          };
        }
        return { ok: false, error: "Unexpected action" };
      },
    };

    const ctrl = createEloisaUxController({
      contracts: Contracts,
      bridge,
      domHelper: DomHelper,
      doc,
      win,
      storage,
      timing: { toastMs: 5 },
    });

    assert.equal(ctrl.syncSnippetBars(), 2);
    // Idempotent across repeated syncs
    assert.equal(ctrl.syncSnippetBars(), 2);
    assert.equal(doc.querySelectorAll('[data-eap-ux-snippets="1"]').length, 2);

    // Click "Control" snippet chip on Anamnesis
    const controlChip = anamGroup.querySelector('[data-eap-ux-snippet="/control"]');
    assert.ok(controlChip);
    controlChip.click();
    assert.match(historiaTa.value, /Acude a control ambulatorio/);

    // Click "💊 Fármacos activos" chip on Anamnesis
    const medsBtn = anamGroup.querySelector('[data-eap-ux-action="insert-meds"]');
    assert.ok(medsBtn);
    medsBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(medsCalls, 1);
    assert.match(historiaTa.value, /Fármacos en uso: Losartán 50 mg/);

    // Inline `/ef ` slash macro expansion inside Indicaciones textarea
    indTa.value = "Paciente estable. /ef ";
    indTa.selectionStart = indTa.value.length;
    indTa.selectionEnd = indTa.value.length;
    indTa.dispatch("input");
    assert.match(indTa.value, /Paciente estable\. Examen físico: vigil, orientado/);

    // Inline `/meds ` slash macro expansion
    indTa.value = "Esquema: /meds ";
    indTa.selectionStart = indTa.value.length;
    indTa.selectionEnd = indTa.value.length;
    indTa.dispatch("input");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(medsCalls, 2);
    assert.match(indTa.value, /Esquema: Fármacos en uso: Losartán 50 mg/);

    // Open custom macro editor, save custom macro `/alta`, expand it, then delete it
    const toggleBtn = anamGroup.querySelector('[data-eap-ux-action="toggle-snippet-editor"]');
    assert.ok(toggleBtn);
    toggleBtn.click();

    const lblInput = anamGroup.querySelector('[data-eap-ux-new="label"]');
    const trgInput = anamGroup.querySelector('[data-eap-ux-new="trigger"]');
    const txtInput = anamGroup.querySelector('[data-eap-ux-new="text"]');
    const saveMacroBtn = anamGroup.querySelector('[data-eap-ux-action="save-snippet"]');
    assert.ok(lblInput && trgInput && txtInput && saveMacroBtn);

    lblInput.value = "Alta clínica";
    trgInput.value = "/alta";
    txtInput.value = "Se indica alta con control en atención primaria.";
    saveMacroBtn.click();

    const stored = JSON.parse(storage.getItem(SNIPPETS_STORAGE_KEY));
    const altaItem = stored.find((s) => s.trigger === "/alta");
    assert.ok(altaItem);

    indTa.value = "/alta ";
    indTa.selectionStart = indTa.value.length;
    indTa.selectionEnd = indTa.value.length;
    indTa.dispatch("input");
    assert.match(indTa.value, /Se indica alta con control en atención primaria\./);

    // Delete custom macro from editor
    const delBtn = anamGroup.querySelector(`[data-eap-ux-del-snippet="${altaItem.id}"]`);
    assert.ok(delBtn);
    delBtn.click();
    const afterDel = JSON.parse(storage.getItem(SNIPPETS_STORAGE_KEY));
    assert.equal(afterDel.some((s) => s.trigger === "/alta"), false);

    ctrl.stop();
  } finally {
    restore();
  }
});

test("Ctrl/Cmd + S triggers Guardar/Agregar on topmost open drawer only and respects open overlays", () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    const clicks = [];
    const { saveBtn: firstBtn } = makeAttentionDrawer(doc, {
      headerTitle: "Anamnesis",
      buttonText: "Guardar",
    });
    firstBtn.addEventListener("click", () => clicks.push("anamnesis"));

    const { saveBtn: secondBtn } = makeAttentionDrawer(doc, {
      headerTitle: "Agregar diagnóstico",
      buttonText: "Agregar",
    });
    secondBtn.addEventListener("click", () => clicks.push("dx"));

    // Closed drawer on top should be ignored
    const { saveBtn: closedBtn } = makeAttentionDrawer(doc, {
      headerTitle: "Actividad cerrada",
      buttonText: "Agregar",
      closed: true,
    });
    closedBtn.addEventListener("click", () => clicks.push("closed"));

    const ctrl = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc,
      win,
      storage: makeMemoryStorage(),
      timing: { toastMs: 5 },
    });
    ctrl.start();

    let prevented = false;
    doc.dispatch("keydown", {
      key: "s",
      metaKey: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.deepEqual(clicks, ["dx"]);

    // When Quick Nav overlay is open, Ctrl+S must NOT trigger drawer save
    ctrl.openQuickNav();
    assert.equal(ctrl.triggerTopDrawerSave(), false);
    assert.deepEqual(clicks, ["dx"]);

    // When button is disabled, triggerTopDrawerSave returns false
    ctrl.closeQuickNav();
    secondBtn.disabled = true;
    assert.equal(ctrl.triggerTopDrawerSave(), false);
    assert.deepEqual(clicks, ["dx"]);

    ctrl.stop();
  } finally {
    restore();
  }
});

test("Ctrl/Cmd + K opens Quick Navigation palette, filters commands, supports keyboard nav, and jumps/runs actions", () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    let scrolledTo = null;
    const makeSection = (title, id) => {
      const card = makeEl(doc, "div", { className: "card", id }, [
        makeEl(doc, "div", { className: "card-header", text: title }),
      ]);
      card.scrollIntoView = () => {
        scrolledTo = title;
      };
      doc.body.appendChild(card);
      return card;
    };

    const anamCard = makeSection("Anamnesis", "sec-anam");
    const recCard = makeSection("Recetas", "recetas");
    const oaCard = makeSection("Orden de atención", "attentionOrders");

    let recipeTriggerClicked = false;
    const recipeTrigger = makeEl(doc, "button", {
      text: "Copiar receta previa",
      dataset: { eapRcTrigger: "1" },
      onClick: () => {
        recipeTriggerClicked = true;
      },
    });
    doc.body.appendChild(recipeTrigger);

    const ctrl = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc,
      win,
      storage: makeMemoryStorage(),
      timing: { toastMs: 5 },
    });
    ctrl.start();

    // Open with Ctrl+K
    let prevented = false;
    doc.dispatch("keydown", {
      key: "k",
      ctrlKey: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(ctrl.isQuickNavOpen(), true);

    // Filter to "receta" -> should include both "Copiar fármacos de receta previa" and "Ir a Recetas"
    const searchInput = doc.querySelector('[data-eap-nav-input="1"]');
    assert.ok(searchInput);
    searchInput.value = "receta";
    searchInput.dispatch("input");

    const items = doc.querySelectorAll("[data-eap-nav-cmd]");
    assert.equal(items.length, 2);
    assert.equal(items[0].dataset.eapNavCmd, "act-copy-recipe");
    assert.equal(items[1].dataset.eapNavCmd, "sec-recetas");

    // ArrowDown -> select second item ("Ir a Recetas") -> Enter
    searchInput.dispatch("keydown", { key: "ArrowDown", preventDefault: () => {} });
    searchInput.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    assert.equal(ctrl.isQuickNavOpen(), false);
    assert.equal(scrolledTo, "Recetas");
    assert.ok(recCard.classList.contains("eap-ux-flash-target"));

    // Open again, execute contextual recipe trigger with Enter
    ctrl.openQuickNav();
    const input2 = doc.querySelector('[data-eap-nav-input="1"]');
    input2.value = "copiar";
    input2.dispatch("input");
    input2.dispatch("keydown", { key: "Enter", preventDefault: () => {} });
    assert.equal(recipeTriggerClicked, true);

    // Open again and verify Escape closes cleanly
    ctrl.openQuickNav();
    assert.equal(ctrl.isQuickNavOpen(), true);
    doc.dispatch("keydown", { key: "Escape", preventDefault: () => {} });
    assert.equal(ctrl.isQuickNavOpen(), false);
    assert.ok(anamCard && oaCard);

    ctrl.stop();
  } finally {
    restore();
  }
});

test("non-blocking pre-close readiness strip renders before Cerrar atención, updates live, and jumps on click", () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    let jumped = null;
    const makeCard = (title, id, itemsCount = 0) => {
      const children = [makeEl(doc, "div", { className: "card-header", text: title })];
      for (let i = 0; i < itemsCount; i += 1) {
        children.push(makeEl(doc, "div", { className: "list-group-item", text: `Item ${i + 1}` }));
      }
      const card = makeEl(doc, "div", { className: "card", id }, children);
      card.scrollIntoView = () => {
        jumped = title;
      };
      doc.body.appendChild(card);
      return card;
    };

    const anamCard = makeCard("Anamnesis", "sec-anam", 0);
    makeCard("Diagnósticos", "sec-dx", 1);
    makeCard("Actividades", "sec-act", 0);
    makeCard("Recetas", "recetas", 1);
    makeCard("Orden de atención", "attentionOrders", 0);

    const closeBtn = makeEl(doc, "button", { text: "Cerrar atención" });
    const footerBar = makeEl(doc, "div", { className: "encounter-actions" }, [closeBtn]);
    doc.body.appendChild(footerBar);

    const ctrl = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc,
      win,
      storage: makeMemoryStorage(),
      timing: { toastMs: 5 },
    });

    assert.equal(ctrl.syncPreCloseIndicator(), true);

    // Close button remains completely untouched and enabled (strictly non-blocking)
    assert.equal(Boolean(closeBtn.disabled), false);

    const strip = doc.querySelector('[data-eap-preclose="1"]');
    assert.ok(strip);
    assert.equal(strip.parentNode, footerBar);

    const anamPill = strip.querySelector('[data-eap-preclose-item="anamnesis"]');
    const dxPill = strip.querySelector('[data-eap-preclose-item="dx"]');
    const actPill = strip.querySelector('[data-eap-preclose-item="actividad"]');
    const rxPill = strip.querySelector('[data-eap-preclose-item="rx"]');
    assert.equal(anamPill.dataset.eapPrecloseOk, "false");
    assert.equal(dxPill.dataset.eapPrecloseOk, "true");
    assert.equal(actPill.dataset.eapPrecloseOk, "false");
    assert.equal(rxPill.dataset.eapPrecloseOk, "true");

    // Clicking missing Anamnesis pill jumps to Anamnesis card
    anamPill.click();
    assert.equal(jumped, "Anamnesis");
    assert.ok(anamCard.classList.contains("eap-ux-flash-target"));

    // Adding anamnesis content updates readiness to true
    anamCard.appendChild(makeEl(doc, "p", { text: "Paciente en buen estado general." }));
    ctrl.syncPreCloseIndicator();
    const updatedAnamPill = doc.querySelector('[data-eap-preclose-item="anamnesis"]');
    assert.equal(updatedAnamPill.dataset.eapPrecloseOk, "true");

    ctrl.stop();
  } finally {
    restore();
  }
});

test("Tier 3: Pacientes citados adds React-safe state classes, live counters, non-destructive filter, and updates dynamically", () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    const makeRow = (hora, estado, nombre, razon = "Control", tipo = "Medicina Interna") => {
      const cells = [hora, estado, nombre, razon, tipo].map((txt) => makeEl(doc, "td", { text: txt }));
      return {
        tr: makeEl(doc, "tr", {}, cells),
        statusTd: cells[1],
      };
    };

    const thead = makeEl(doc, "thead", {}, [
      makeEl(doc, "tr", {}, [
        makeEl(doc, "th", { text: "Hora cita" }),
        makeEl(doc, "th", { text: "Estado" }),
        makeEl(doc, "th", { text: "Nombre" }),
        makeEl(doc, "th", { text: "Razón de la cita" }),
        makeEl(doc, "th", { text: "Tipo de atención" }),
      ]),
    ]);

    const r1 = makeRow("09:00", "Iniciado", "Paciente Uno Prueba");
    const r2 = makeRow("09:30", "Agendado", "Paciente Dos Prueba", "Ingreso");
    const r3 = makeRow("10:00", "Completado", "Paciente Tres Prueba");
    const r4 = makeRow("10:30", "Inasistente", "Paciente Cuatro Prueba");
    const rEmpty = makeRow("", "", "", "", "");

    const tbody = makeEl(doc, "tbody", {}, [r1.tr, r2.tr, r3.tr, r4.tr, rEmpty.tr]);
    const table = makeEl(doc, "table", { className: "table" }, [thead, tbody]);
    const wrapper = makeEl(doc, "div", { className: "table-responsive" }, [table]);
    const page = makeEl(doc, "div", { className: "agenda-page" }, [wrapper]);
    doc.body.appendChild(page);

    const ctrl = createAgendaUxController({
      contracts: Contracts,
      domHelper: DomHelper,
      doc,
      win,
      timing: { toastMs: 5 },
    });

    const counts = ctrl.syncAgendaErgonomics();
    assert.equal(counts.total, 4);
    assert.equal(counts.iniciado, 1);
    assert.equal(counts.agendado, 1);
    assert.equal(counts.completado, 1);
    assert.equal(counts.inasistente, 1);

    // Strictly React-safe: textContent untouched, only semantic CSS classes added
    assert.equal(r1.statusTd.textContent, "Iniciado");
    assert.ok(r1.statusTd.classList.contains("eap-ag-status-cell"));
    assert.ok(r1.statusTd.classList.contains("eap-ag-st-iniciado"));
    assert.ok(r2.statusTd.classList.contains("eap-ag-st-agendado"));
    assert.ok(r3.statusTd.classList.contains("eap-ag-st-completado"));
    assert.ok(r4.statusTd.classList.contains("eap-ag-st-inasistente"));
    assert.equal(rEmpty.statusTd.classList.contains("eap-ag-status-cell"), false);

    // Summary bar mounted right before .table-responsive
    const bar = doc.querySelector('[data-eap-agenda-bar="1"]');
    assert.ok(bar);
    assert.equal(bar.parentNode, page);

    // Filter by "Por atender" -> keeps Iniciado & Agendado, hides Completado & Inasistente via CSS only
    const pendingBtn = bar.querySelector('[data-eap-ag-filter="pending"]');
    assert.ok(pendingBtn);
    pendingBtn.click();
    assert.equal(r1.tr.classList.contains("eap-ag-row-hidden"), false);
    assert.equal(r2.tr.classList.contains("eap-ag-row-hidden"), false);
    assert.equal(r3.tr.classList.contains("eap-ag-row-hidden"), true);
    assert.equal(r4.tr.classList.contains("eap-ag-row-hidden"), true);
    // All <tr> nodes remain mounted in tbody (zero DOM removal)
    assert.equal(tbody.children.length, 5);

    // Reset to "Todos" and filter by text search ("ingreso")
    bar.querySelector('[data-eap-ag-filter="all"]').click();
    const searchInput = bar.querySelector('[data-eap-ag-search="1"]');
    assert.ok(searchInput);
    searchInput.value = "ingreso";
    searchInput.dispatch("input");
    assert.equal(r1.tr.classList.contains("eap-ag-row-hidden"), true);
    assert.equal(r2.tr.classList.contains("eap-ag-row-hidden"), false);
    assert.equal(r3.tr.classList.contains("eap-ag-row-hidden"), true);

    // Escape clears search
    searchInput.dispatch("keydown", { key: "Escape", preventDefault: () => {} });
    assert.equal(searchInput.value, "");
    assert.equal(r1.tr.classList.contains("eap-ag-row-hidden"), false);

    // Simulate live Eloísa state update on row 2 (Agendado -> Completado)
    r2.statusTd.textContent = "Completado";
    const nextCounts = ctrl.syncAgendaErgonomics();
    assert.equal(nextCounts.completado, 2);
    assert.equal(nextCounts.agendado, 0);
    assert.equal(r2.statusTd.classList.contains("eap-ag-st-agendado"), false);
    assert.ok(r2.statusTd.classList.contains("eap-ag-st-completado"));

    // Leaving Pacientes citados removes the injected bar cleanly
    wrapper.remove();
    assert.equal(ctrl.syncAgendaErgonomics(), null);
    assert.equal(doc.querySelector('[data-eap-agenda-bar="1"]'), null);

    ctrl.stop();
  } finally {
    restore();
  }
});

test("Tier 3: 1-click Copiar RUN injects into blue alert banner, updates on row change, and copies pure RUTCONDV", async () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    const copied = [];
    win.navigator = {
      clipboard: {
        writeText: async (txt) => {
          copied.push(txt);
        },
      },
    };

    const banner = makeEl(doc, "div", {
      className: "alert alert-info",
      text: "Paciente de 58 años 2 meses 0 día, pertenece al sector Norte y su run es 12.345.678-5",
    });
    doc.body.appendChild(banner);

    const agendaCtrl = createAgendaUxController({
      contracts: Contracts,
      domHelper: DomHelper,
      doc,
      win,
      timing: { toastMs: 5 },
    });
    const encounterCtrl = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc,
      win,
      storage: makeMemoryStorage(),
      timing: { toastMs: 5 },
    });

    assert.equal(agendaCtrl.syncCopyRunButton(), "123456785");
    const btn = doc.querySelector('[data-eap-ag-copy-run="1"]');
    assert.ok(btn);
    assert.equal(btn.parentNode, banner);

    btn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copied, ["123456785"]);

    // Verify Ctrl/Cmd+K in encounter-ux discovers agenda-ux's Copy RUN button via DOM contract
    encounterCtrl.openQuickNav();
    assert.ok(doc.querySelector('[data-eap-nav-cmd="act-copy-run"]'));
    encounterCtrl.closeQuickNav();

    // Simulate user clicking another patient row in Eloísa -> banner RUN changes
    banner.textContent = "Paciente de 42 años 1 mes 0 día, pertenece al sector Sur y su run es 9876543k";
    assert.equal(agendaCtrl.syncCopyRunButton(), "9876543K");
    const updatedBtn = doc.querySelector('[data-eap-ag-copy-run="1"]');
    assert.ok(updatedBtn);
    updatedBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copied, ["123456785", "9876543K"]);

    agendaCtrl.stop();
    encounterCtrl.stop();
  } finally {
    restore();
  }
});

test("registerDomSync coalesces multiple in-page modules onto 1 shared MutationObserver and disconnects on last unsubscribe", async () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    let created = 0;
    let disconnected = 0;
    let triggerMutation = null;

    class FakeMutationObserver {
      constructor(cb) {
        created += 1;
        triggerMutation = cb;
      }
      observe() {}
      disconnect() {
        disconnected += 1;
      }
    }
    win.MutationObserver = FakeMutationObserver;

    const hits = [];
    const u1 = DomHelper.registerDomSync(doc, win, () => hits.push("m1"), { debounceMs: 10 });
    const u2 = DomHelper.registerDomSync(doc, win, () => hits.push("m2"), { debounceMs: 10 });
    const u3 = DomHelper.registerDomSync(doc, win, () => hits.push("m3"), { debounceMs: 10 });

    assert.equal(created, 1);
    assert.equal(DomHelper.getActiveDomObserverCount(doc), 1);

    triggerMutation();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(hits, ["m1", "m2", "m3"]);

    u1();
    u2();
    assert.equal(disconnected, 0);
    assert.equal(DomHelper.getActiveDomObserverCount(doc), 1);

    u3();
    assert.equal(disconnected, 1);
    assert.equal(DomHelper.getActiveDomObserverCount(doc), 0);
  } finally {
    restore();
  }
});

test("hot-reload resilience: purgeStaleInPageNodes sweeps orphan DOM nodes and WeakSet allows clean macro rebinding", () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    // Simulate orphan nodes left in Eloísa DOM from a previously unloaded extension world
    const ta = makeEl(doc, "textarea", { id: "historiaEnfermedad" });
    const orphanSnippets = makeEl(doc, "div", { dataset: { eapUxSnippets: "1" } });
    const orphanCopyRun = makeEl(doc, "button", { dataset: { eapAgCopyRun: "1" } });
    const orphanTrigger = makeEl(doc, "button", { dataset: { eapRcTrigger: "1" } });
    const anamGroup = makeEl(doc, "div", { className: "form-group" }, [orphanSnippets, ta]);
    doc.body.appendChild(anamGroup);
    doc.body.appendChild(orphanCopyRun);
    doc.body.appendChild(orphanTrigger);

    // Native Eloísa element must never be touched
    const nativeBtn = makeEl(doc, "button", { text: "Guardar" });
    doc.body.appendChild(nativeBtn);

    const removed = DomHelper.purgeStaleInPageNodes(doc);
    assert.equal(removed, 3);
    assert.equal(doc.querySelector('[data-eap-ux-snippets="1"]'), null);
    assert.equal(doc.querySelector('[data-eap-ag-copy-run="1"]'), null);
    assert.equal(doc.querySelector('[data-eap-rc-trigger="1"]'), null);
    assert.equal(nativeBtn.parentNode, doc.body);

    // Fresh controller re-attaches live snippet bar and /macro expansion onto the same textarea
    const ctrl = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc,
      win,
      storage: makeMemoryStorage(),
      timing: { toastMs: 5 },
    });
    assert.equal(ctrl.syncSnippetBars(), 1);
    ta.value = "/ef ";
    ta.selectionStart = ta.value.length;
    ta.selectionEnd = ta.value.length;
    ta.dispatch("input");
    assert.match(ta.value, /Examen físico: vigil, orientado/);

    ctrl.stop();
  } finally {
    restore();
  }
});

test("registerDomSync ignores extension-owned mutations, defers hidden tabs, discards self-writes via takeRecords, and caches open drawers per flush", async () => {
  const { fakeDoc: doc, fakeWin: win, restore } = installFakeDom();
  try {
    let triggerMutation = null;
    let takeRecordsCalls = 0;
    win.MutationObserver = class MockObserver {
      constructor(cb) {
        triggerMutation = cb;
      }
      observe() {}
      disconnect() {}
      takeRecords() {
        takeRecordsCalls += 1;
        return [];
      }
    };

    const drawer = makeEl(doc, "div", { className: "attention-forms" });
    doc.body.appendChild(drawer);
    let qsaCount = 0;
    const origQsa = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = (sel) => {
      if (sel === ".attention-forms") qsaCount += 1;
      return origQsa(sel);
    };

    let runsA = 0;
    let runsB = 0;
    const u1 = DomHelper.registerDomSync(
      doc,
      win,
      () => {
        runsA += 1;
        DomHelper.findOpenAttentionDrawers(doc);
      },
      { debounceMs: 5 }
    );
    const u2 = DomHelper.registerDomSync(
      doc,
      win,
      () => {
        runsB += 1;
        DomHelper.findOpenAttentionDrawers(doc);
      },
      { debounceMs: 5 }
    );

    // 1. Extension-owned UI mutation must NOT trigger callbacks
    const ownNode = makeEl(doc, "div", { dataset: { eapAgendaBar: "1" } });
    doc.body.appendChild(ownNode);
    triggerMutation([{ target: doc.body, addedNodes: [ownNode], removedNodes: [] }]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runsA, 0);
    assert.equal(runsB, 0);

    // 2. Hidden Eloísa tab defers scans until visibilityState becomes visible
    doc.visibilityState = "hidden";
    const nativeNode = makeEl(doc, "div", { className: "eloisa-row" });
    triggerMutation([{ target: doc.body, addedNodes: [nativeNode], removedNodes: [] }]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runsA, 0, "hidden tab should not scan DOM");

    // 3. Returning to visible flushes once, shares open-drawer scan (qsaCount === 1), and discards self-records
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
    assert.equal(runsA, 1);
    assert.equal(runsB, 1);
    assert.equal(qsaCount, 1, "both subscribers should share a single .attention-forms scan per flush");
    assert.equal(takeRecordsCalls, 1, "takeRecords discards synchronous writes from callbacks");

    // 4. Outside a flush, cache is invalidated immediately (never stale)
    DomHelper.findOpenAttentionDrawers(doc);
    assert.equal(qsaCount, 2);

    u1();
    u2();
  } finally {
    restore();
  }
});
