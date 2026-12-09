// List row, list counter and top bar "more" menu (visual phase 2). Synthetic data only, 0 PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createListView, formatResultCount } from "../ui/list-view.js";
import { createTopbarMenu, describeTopbarMenu } from "../ui/topbar-menu.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

const SESSION = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Clinico Prueba" };
const PROVIDER = [{ Id: 100001, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" }];

const RAW = {
  completed: {
    Id: 4001,
    IdUsuarioAps: 71001,
    EstadoAtencion: 2,
    Fecha: "20261204 100000",
    RutPaciente: "123456785",
    NombreCompleto: "PACIENTE SEGUNDO SINTETICO PRUEBA",
    FechaNacimiento: "19680101",
    FuncionariosPrestadores: PROVIDER,
    Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipertensión arterial esencial" }],
  },
  open: {
    Id: 4002,
    IdUsuarioAps: 71002,
    EstadoAtencion: 1,
    Fecha: "20261204 091500",
    RutPaciente: "111111111",
    NombreCompleto: "PERSONA EJEMPLO DEMOSTRACION",
    FuncionariosPrestadores: PROVIDER,
  },
  amended: {
    Id: 4003,
    IdUsuarioAps: 71003,
    EstadoAtencion: 2,
    Fecha: "20261203 083000",
    RutPaciente: "222222222",
    NombreCompleto: "ADULTA MAYOR INVENTADA",
    FuncionariosPrestadores: PROVIDER,
    Diagnosticos: [{ Id: 2, DescripcionDiagnostico: "EPOC" }],
    Enmendacion: [{ FuncionarioEnmendacion: "Dr. Clinico Prueba", MotivoEnmendacion: "Corrección" }],
  },
};

function mountList(rawAttentions) {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: SESSION, rawAttentions });
  const dom = {
    attentionList: createFakeElement("div"),
    listLoading: createFakeElement("div"),
    listLoadingText: createFakeElement("span"),
    listError: createFakeElement("div"),
    listCapWarning: createFakeElement("div"),
    resultCount: createFakeElement("span"),
  };
  const listView = createListView({
    dom,
    store,
    clinical,
    callbacks: { onPin: () => {}, onExpand: () => {}, onOpenDocGroup: () => {}, onTogglePatientGroup: () => {} },
  });
  listView.render();
  const row = (id) => dom.attentionList.querySelectorAll(".att-card").find((c) => String(c.dataset.id) === String(id));
  return { store, dom, listView, row };
}

test("list row: completed stays silent, exceptions keep their icon next to the name", () => {
  const env = installFakeDom();
  try {
    const { dom, row } = mountList([RAW.completed, RAW.open]);

    const completedSlot = dom.attentionList.querySelector('[data-status-slot="4001"]');
    assert.ok(completedSlot, "completed row keeps a status slot for later updates");
    assert.equal(completedSlot.children.length, 0, "no check mark on a completed attention");
    assert.equal(row(4001).querySelectorAll(".att-status-badge").length, 0);

    const openBadge = row(4002).querySelector('.att-status-badge.is-icon[data-status="iniciado"]');
    assert.ok(openBadge && openBadge.querySelector("svg"), "an open attention still shows its icon");
    const nameWrap = row(4002).querySelector(".att-name-wrap");
    assert.ok(nameWrap.contains(openBadge), "state icons sit on the name line, so line two always starts with the RUN");
    assert.equal(row(4002).querySelector(".att-meta-left").querySelectorAll(".att-status-badge").length, 0);
  } finally {
    env.restore();
  }
});

test("list row: the main list shows name and RUN · age only, never the diagnosis", () => {
  const env = installFakeDom();
  try {
    const { dom, row } = mountList([RAW.completed]);
    const card = row(4001);

    // Given name + both surnames, the same format the detail banner and printed orders use.
    const expectedName = clinical.formatOrderPatientName("PACIENTE SEGUNDO SINTETICO PRUEBA");
    assert.equal(expectedName, "PACIENTE SINTETICO PRUEBA");
    assert.equal(collectText(card.querySelector(".att-patient")), expectedName);
    assert.equal(card.querySelector(".att-patient").attributes.title, "PACIENTE SEGUNDO SINTETICO PRUEBA");

    const line = card.querySelector(".att-meta-left");
    const parts = line.children.map((c) => collectText(c)).filter(Boolean);
    assert.equal(parts[0], "12.345.678-5");
    assert.match(parts.join(" "), /^12\.345\.678-5 · \d+a$/, "RUN · age and nothing else");
    assert.equal(card.querySelector(".att-dx"), null, "no diagnosis in the navigation list");
    assert.equal(dom.attentionList.querySelector("[data-dx-slot]"), null, "and no slot waiting for one");
    assert.doesNotMatch(collectText(card), /Hipertensión/);
  } finally {
    env.restore();
  }
});

function mountHistory(rawAttentions) {
  const mounted = mountList([RAW.completed]);
  mounted.store.enterPatientHistory(mounted.store.findAttentionById(4001));
  mounted.store.applyPatientHistoryResult({ idUsuario: 71001, rawAttentions });
  mounted.listView.render();
  return mounted;
}

test("history row: provider · primary diagnosis tells one attention of the same patient from the next", () => {
  const env = installFakeDom();
  try {
    const { row } = mountHistory([RAW.completed]);
    const line = row(4001).querySelector(".att-meta-left");
    const parts = line.children.map((c) => collectText(c)).filter(Boolean);
    assert.equal(parts.join(" "), "Propia · Hipertensión arterial esencial");
    assert.equal(line.querySelector(".att-rut"), null, "the RUN is not repeated on every row of one patient");
    const dx = line.querySelector(".att-dx");
    assert.ok(dx.classList.contains("phi"));
    assert.equal(dx.attributes.title, "Hipertensión arterial esencial", "full diagnosis on hover when truncated");
  } finally {
    env.restore();
  }
});

test("history row: a diagnosis that arrives with hydration fills the empty slot without a full re-render", () => {
  const env = installFakeDom();
  try {
    const withoutDx = { ...RAW.completed, Id: 4005, Fecha: "20261120 100000", Diagnosticos: [] };
    const { store, dom, listView } = mountHistory([withoutDx]);
    const slot = dom.attentionList.querySelector('[data-dx-slot="4005"]');
    assert.ok(slot);
    assert.equal(slot.children.length, 0);

    const att = store.findAttentionById(4005);
    att.diagnosticos.push({ id: 9, label: "Lumbago", descripcion: "Lumbago", clasificacion: "" });
    listView.updateRow(att);
    assert.match(collectText(slot), /· ?Lumbago$/);

    // A second update must not duplicate it.
    listView.updateRow(att);
    assert.equal(slot.querySelectorAll(".att-dx").length, 1);
  } finally {
    env.restore();
  }
});

test("list row: an amended attention shows an 'Enmendada' badge instead of a struck-through, dimmed name", () => {
  const env = installFakeDom();
  try {
    const { row } = mountList([RAW.completed, RAW.amended]);
    const badge = row(4003).querySelector(".att-flag-badge.is-amended");
    assert.ok(badge);
    assert.equal(collectText(badge), "Enmendada");
    assert.ok(row(4003).classList.contains("is-amended"));
    assert.equal(row(4001).querySelector(".att-flag-badge"), null);
  } finally {
    env.restore();
  }

  const css = read("styles/list.css");
  assert.doesNotMatch(css, /line-through/, "the patient name is never struck through");
  assert.doesNotMatch(css, /\.att-card\.is-amended\s*\{[^}]*opacity/, "amended rows keep full contrast");
});

test("list counter is written in full and follows the list", () => {
  assert.equal(formatResultCount(10, 6, false), "10 atenciones · 6 pacientes");
  assert.equal(formatResultCount(1, 1, false), "1 atención · 1 paciente");
  assert.equal(formatResultCount(0, 0, false), "0 atenciones · 0 pacientes");
  assert.equal(formatResultCount(12, 1, true), "12 atenciones");
  assert.equal(formatResultCount(1, 1, true), "1 atención");

  const env = installFakeDom();
  try {
    const { dom } = mountList([RAW.completed, RAW.open, RAW.amended]);
    assert.equal(dom.resultCount.textContent, "3 atenciones · 3 pacientes");
  } finally {
    env.restore();
  }
});

test("sidepanel.html: top bar keeps follow and refresh (no privacy button); the counter shares one line with the filter pills", () => {
  const html = read("sidepanel.html");
  const topbar = html.slice(html.indexOf('<header class="topbar">'), html.indexOf("</header>"));
  const buttonIds = [...topbar.matchAll(/<button[^>]*?\sid="([^"]+)"/gs)].map((m) => m[1]);
  assert.deepEqual(buttonIds, ["btnFollowPatient", "btnRefresh"]);
  assert.doesNotMatch(topbar, /btnPrivacyMode/);
  assert.match(topbar, /id="topbarMenuSlot"/);
  assert.doesNotMatch(html, /btnThemeToggle|btnToggleExpand|expandGlyph/);

  const statusRow = html.match(/<div class="list-status-row">([\s\S]*?)<\/div>\s*\n\s*<div id="optionsDrawer"/);
  assert.ok(statusRow, "status row sits right above the options drawer");
  assert.match(statusRow[1], /id="activeFiltersStrip"/);
  assert.match(statusRow[1], /id="resultCount"/);
  const controlRow = html.slice(html.indexOf('<div class="control-row">'), html.indexOf('id="rutLookupBar"'));
  assert.doesNotMatch(controlRow, /resultCount/, "the search box gets the room the counter used");
});

test("describeTopbarMenu: expand entry follows the reader, theme and density are radio groups", () => {
  const split = describeTopbarMenu({ theme: "light", density: "compact", readerExpanded: false, canExpand: true });
  assert.deepEqual(
    split.map((e) => e.id),
    ["expand", "theme:light", "theme:dark", "theme:auto", "density:compact", "density:comfortable", "account"]
  );
  assert.equal(split[0].label, "Ampliar visor clínico");
  assert.equal(split[0].icon, "expand");
  assert.deepEqual(split.filter((e) => e.checked).map((e) => e.id), ["theme:light", "density:compact"]);
  assert.deepEqual(split.filter((e) => e.groupStart).map((e) => e.id), ["theme:light", "density:compact", "account"]);
  assert.ok(split.slice(1, -1).every((e) => e.radio) && !split[0].radio && !split.at(-1).radio);
  assert.equal(split.at(-1).label, "Cuenta y sincronización");

  const expanded = describeTopbarMenu({ theme: "dark", density: "comfortable", readerExpanded: true, canExpand: true });
  assert.equal(expanded[0].label, "Volver a vista dividida");
  assert.equal(expanded[0].icon, "collapse");
  assert.deepEqual(expanded.filter((e) => e.checked).map((e) => e.id), ["theme:dark", "density:comfortable"]);

  // The timeline already uses the whole panel: no expand entry, and theme leads without a separator.
  const timeline = describeTopbarMenu({ theme: "auto", density: "compact", readerExpanded: false, canExpand: false });
  assert.equal(timeline.some((e) => e.id === "expand"), false);
  assert.equal(timeline[0].id, "theme:light");
  assert.equal(timeline[0].groupStart, false);
});

test("createTopbarMenu: labelled trigger, radio state, actions, and no rebuild while nothing changed", () => {
  const env = installFakeDom();
  try {
    const mount = createFakeElement("div");
    const menuState = { theme: "light", density: "compact", readerExpanded: false, canExpand: true };
    const calls = [];
    const menu = createTopbarMenu({
      mount,
      getState: () => menuState,
      actions: {
        toggleExpand: () => calls.push("expand"),
        setTheme: (t) => calls.push(`theme:${t}`),
        setDensity: (d) => calls.push(`density:${d}`),
      },
    });
    menu.sync();

    const trigger = mount.querySelector(".topbar-menu-trigger");
    assert.ok(trigger.attributes.title && trigger.attributes["aria-label"], "icon-only trigger keeps title + aria-label");
    assert.equal(trigger.attributes["aria-haspopup"], "menu");
    assert.equal(trigger.querySelector("svg").attributes["data-icon-name"], "more");

    const item = (id) => mount.querySelectorAll(".topbar-menu-item").find((n) => n.dataset.topbarMenuItem === id);
    assert.equal(item("expand").attributes.role, "menuitem");
    assert.equal(item("theme:light").attributes.role, "menuitemradio");
    assert.equal(item("theme:light").attributes["aria-checked"], "true");
    assert.equal(item("theme:dark").attributes["aria-checked"], "false");
    assert.ok(item("theme:light").querySelector(".topbar-menu-check"));
    assert.equal(item("theme:dark").querySelector(".topbar-menu-check"), null);

    item("expand").click();
    item("theme:dark").click();
    item("density:comfortable").click();
    assert.deepEqual(calls, ["expand", "theme:dark", "density:comfortable"]);

    // Unrelated header refreshes must not replace (and so close) an open menu.
    const wrapBefore = mount.children[0];
    menu.sync();
    assert.equal(mount.children[0], wrapBefore);

    menuState.theme = "dark";
    menuState.readerExpanded = true;
    menu.sync();
    assert.notEqual(mount.children[0], wrapBefore);
    assert.equal(item("theme:dark").attributes["aria-checked"], "true");
    assert.equal(collectText(item("expand")), "Volver a vista dividida");
  } finally {
    env.restore();
  }
});
