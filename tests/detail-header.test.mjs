// Encounter reader header (visual phase 3): banner, documents strip, section chrome.
// Synthetic data only, 0 PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDetailView } from "../ui/detail-view.js";
import { buildActionsMenuWrap, buildBannerStatusNode } from "../ui/detail-header.js";
import { truncateChipLabel } from "../ui/detail-docs-bar.js";
import { DOC_KIND_META } from "../ui/doc-menus.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
/** Declarations of one top-level rule, by exact selector. */
const ruleBody = (css, selector) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.notEqual(at, -1, `rule ${selector} not found`);
  return css.slice(at, css.indexOf("}", at));
};

const SESSION = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Clinico Prueba" };
const PROVIDER = [{ Id: 100001, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" }];
const BASE = {
  IdUsuarioAps: 72001,
  RutPaciente: "123456785",
  NombreCompleto: "PACIENTE SEGUNDO SINTETICO PRUEBA",
  FechaNacimiento: "19680101",
  FuncionariosPrestadores: PROVIDER,
};

const RAW = {
  completedWithDocs: {
    ...BASE,
    Id: 5001,
    IdCita: 9001,
    EstadoAtencion: 2,
    Fecha: "20261204 100000",
    Recetas: [
      { Id: 301, TipoReceta: "Crónica", EsExterna: false },
      { Id: 302, TipoReceta: "Morbilidad", EsExterna: true },
    ],
    OrdenAtencionInterna: [{ Id: 401, Motivo: "Control con exámenes", EsBorrado: false }],
    EspecialidadesDerivadas: [
      { Id: 501, Descripcion: "Cardiología" },
      { Id: 502, Descripcion: "Hematología" },
    ],
    HistorialLicenciasOtorgadas: [{ Descripcion: "Licencia médica 3 días" }],
    Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipertensión arterial esencial" }],
  },
  open: { ...BASE, Id: 5002, IdCita: 9002, EstadoAtencion: 1, Fecha: "20261204 091500" },
  singleRx: {
    ...BASE,
    Id: 5003,
    IdCita: 9003,
    EstadoAtencion: 2,
    Fecha: "20261203 083000",
    Recetas: [{ Id: 303, TipoReceta: "Crónica", EsExterna: false }],
  },
};

function mountDetail(raw, callbacks = {}) {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: SESSION, rawAttentions: [raw] });
  store.pinAttention(raw.Id);
  const dom = {
    detailEmpty: createFakeElement("div"),
    detailContentWrap: createFakeElement("div"),
    detailBody: createFakeElement("article"),
  };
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
      onOpenRxText: () => {},
      onSelectFromTimeline: () => {},
      ...callbacks,
    },
  });
  view.render();
  return { store, dom, view, banner: dom.detailBody.querySelector(".patient-banner") };
}

test("banner: a completed attention is silent and the second line starts with the RUN", () => {
  const env = installFakeDom();
  try {
    const { banner, view } = mountDetail(RAW.completedWithDocs);
    assert.equal(banner.querySelector(".banner-status-badge"), null, "no check mark for Completado");
    assert.equal(banner.querySelector('[data-status="completado"]'), null);

    const meta = banner.querySelector(".patient-banner-meta");
    assert.ok(meta.children[0].classList.contains("rut-copy-btn"), "line two always starts with the RUN");
    assert.equal(collectText(meta.children[0]), "12.345.678-5");
    view.destroy();
  } finally {
    env.restore();
  }
});

test("banner: an exception keeps its icon on the name line, like the list row", () => {
  const env = installFakeDom();
  try {
    const { banner, view } = mountDetail(RAW.open);
    const nameWrap = banner.querySelector(".patient-name-wrap");
    const badge = nameWrap.querySelector(".banner-status-badge");
    assert.ok(badge && badge.querySelector("svg"), "open attention shows its icon next to the name");
    assert.ok(badge.classList.contains("badge-icon"));
    assert.equal(badge.dataset.status, "iniciado");
    assert.equal(badge.attributes["aria-label"], "Iniciado");
    assert.ok(badge.attributes.title, "and explains itself on hover");
    assert.equal(nameWrap.querySelector(".open-lock-icon"), null, "one open indicator, not two");

    const meta = banner.querySelector(".patient-banner-meta");
    assert.equal(meta.querySelector(".badge-icon"), null);
    assert.ok(meta.children[0].classList.contains("rut-copy-btn"));
    view.destroy();
  } finally {
    env.restore();
  }

  assert.equal(buildBannerStatusNode(null), null);
  assert.equal(buildBannerStatusNode({ key: "completado", label: "Completado" }), null);
});

test("banner actions: 'Acciones' is labelled, the icon-only buttons carry title and aria-label", () => {
  const env = installFakeDom();
  try {
    const { banner, view, store } = mountDetail(RAW.completedWithDocs);
    const actions = banner.querySelector(".patient-banner-actions");

    const trigger = actions.querySelector(".actions-menu-trigger");
    assert.equal(collectText(trigger.querySelector(".actions-menu-trigger-label")), "Acciones");
    assert.ok(trigger.classList.contains("is-labelled"));

    // The timeline header has no room for the label: same menu, icon only.
    const compact = buildActionsMenuWrap(store.findAttentionById(5001), {
      state: store.state,
      clinical,
      onClinicalAction: () => {},
      registerOpenMenu: () => {},
      labelled: false,
    });
    const compactTrigger = compact.querySelector(".actions-menu-trigger");
    assert.equal(compactTrigger.querySelector(".actions-menu-trigger-label"), null);
    assert.equal(compactTrigger.attributes["aria-label"], "Acciones clínicas");
    assert.ok(compactTrigger.querySelector("svg"));
    assert.equal(trigger.attributes["aria-label"], "Acciones clínicas");
    assert.ok(trigger.attributes.title);

    const iconOnly = actions
      .querySelectorAll("button")
      .filter((b) => b !== trigger && b.classList.contains("icon-act-btn"));
    assert.equal(iconOnly.length, 2, "print menu and patient history");
    for (const btn of iconOnly) {
      assert.ok(btn.attributes.title, "icon-only button needs a title");
      assert.ok(btn.attributes["aria-label"], "icon-only button needs an aria-label");
    }
    view.destroy();
  } finally {
    env.restore();
  }
});

test("documents strip: one chip per kind and a chip-like toggle for the per-document list", () => {
  const env = installFakeDom();
  try {
    const { dom, view } = mountDetail(RAW.completedWithDocs);
    const bar = dom.detailBody.querySelector(".docs-bar");
    const chips = bar.querySelector(".doc-status-strip").querySelectorAll(".doc-status-chip");
    assert.deepEqual(
      chips.map((c) => collectText(c.querySelector(".doc-chip-code"))),
      ["Rx", "OA", "IC"]
    );
    for (const chip of chips) {
      assert.ok(
        DOC_KIND_META.some((meta) => chip.classList.contains(meta.cls)),
        "every chip carries its tone class, which paints the outline"
      );
      assert.ok(chip.attributes.title);
    }
    assert.match(collectText(chips[0]), /\(2\)/);
    assert.match(collectText(chips[1]), /Control con exámenes/);

    assert.equal(bar.querySelector(".doc-disclosure-caret"), null, "no loose caret at the far edge");
    const toggle = bar.querySelector(".doc-disclosure-toggle");
    assert.ok(toggle && toggle.querySelector("svg"));
    assert.equal(toggle.dataset.docDetailToggle, "5");
    assert.match(toggle.attributes.title, /5 documentos/);

    const rows = bar.querySelectorAll(".doc-row");
    assert.equal(rows.length, 5);
    for (const btn of bar.querySelector(".doc-list").querySelectorAll("button")) {
      assert.ok(btn.attributes.title && btn.attributes["aria-label"]);
    }
    view.destroy();
  } finally {
    env.restore();
  }
});

test("documents strip: a single prescription stays one chip, with nothing to expand", () => {
  const env = installFakeDom();
  try {
    const { dom, view } = mountDetail(RAW.singleRx);
    const bar = dom.detailBody.querySelector(".docs-bar");
    assert.equal(bar.querySelectorAll(".doc-status-chip").length, 1);
    assert.equal(bar.querySelector(".doc-disclosure-toggle"), null);
    assert.equal(bar.querySelector("details"), null);
    view.destroy();
  } finally {
    env.restore();
  }
});

test("sections: medical leave gets its own accent and every section lines up", () => {
  const env = installFakeDom();
  try {
    const { dom, view } = mountDetail(RAW.completedWithDocs);
    // Attribute-only selector: the fake DOM ignores an attribute glued to a class token.
    const leave = dom.detailBody.querySelector('[data-section-kind="leave"]');
    assert.ok(leave && leave.classList.contains("section-card"));
    assert.match(collectText(leave), /Licencias médicas/);
    assert.match(collectText(leave), /Licencia médica 3 días/);
    view.destroy();
  } finally {
    env.restore();
  }

  const detailCss = read("styles/detail.css");
  assert.match(ruleBody(detailCss, ".section-card:not(.warning)"), /border-left:\s*2\.5px solid var\(--slate-300\)/);
  assert.match(ruleBody(detailCss, '.section-card[data-section-kind="leave"]'), /var\(--accent-leave\)/);
  const tokens = read("styles/tokens.css");
  assert.equal(tokens.match(/--accent-leave:/g).length, 2, "light and canonical dark blocks");
});

test("header styles: 24 px targets, outlined chips and an always legible 'Copiar'", () => {
  assert.match(read("sidepanel.html"), /<link\s+rel="stylesheet"\s+href="styles\/detail-header\.css"\s*\/?>/);
  assert.equal(fs.existsSync(new URL("../sidepanel.css", import.meta.url)), false, "serial @import wrapper sidepanel.css should stay removed");
  const headerCss = read("styles/detail-header.css");

  const iconBtn = ruleBody(headerCss, ".icon-act-btn");
  assert.match(iconBtn, /height:\s*24px/);
  assert.match(iconBtn, /min-width:\s*24px/);

  const chip = ruleBody(headerCss, ".doc-status-chip");
  assert.match(chip, /height:\s*24px/);
  assert.doesNotMatch(chip, /border:\s*1px solid transparent/, "the tone class must be able to paint the outline");
  assert.doesNotMatch(chip, /border-color/);
  assert.match(ruleBody(headerCss, ".doc-disclosure-toggle"), /height:\s*24px/);

  const copyBtn = ruleBody(read("styles/detail.css"), ".section-copy-btn");
  assert.doesNotMatch(copyBtn, /opacity/, "Copiar is not dimmed at rest");
  assert.match(copyBtn, /color:\s*var\(--slate-600\)/);
});

test("truncateChipLabel uses clean ellipsis and never leaves an unclosed parenthesis", () => {
  assert.equal(truncateChipLabel("Cardiología"), "Cardiología");
  assert.equal(truncateChipLabel("Oftalmología (fondo de ojo y agudeza)", 26), "Oftalmología…");
  assert.equal(truncateChipLabel("Control con exámenes de laboratorio pendientes", 26), "Control con exámenes de l…");
  assert.equal(truncateChipLabel("Neurología (estudio)", 26), "Neurología (estudio)");
});

test("compact single-line banner omits duplicated date pill and attachments omit redundant subtitle", () => {
  const env = installFakeDom();
  try {
    const { banner, dom, view } = mountDetail(RAW.completedWithDocs);
    assert.ok(banner.querySelector(".patient-banner-row"), "identity and actions share one row");
    assert.equal(banner.querySelector(".banner-date-pill"), null, "duplicated date/time chip removed");
    assert.ok(banner.querySelector(".patient-banner-identity"), "identity wraps name + meta");
    assert.ok(banner.querySelector(".patient-banner-actions"), "actions sit on the same row");
    assert.doesNotMatch(
      collectText(dom.detailBody),
      /Adjuntos registrados en la ficha del paciente/i,
      "redundant attachments subtitle removed"
    );
    view.destroy();
  } finally {
    env.restore();
  }
});

test("Acciones menu groups by clinical intent, prioritizes open-encounter writes on top, and keeps every quick-pill accessible", () => {
  const env = installFakeDom();
  try {
    /** @type {string[]} */
    const triggered = [];
    const openView = mountDetail(RAW.open, {
      onClinicalAction: (_att, action) => triggered.push(action),
    });
    const openMenu = openView.banner.querySelector(".actions-menu");
    const openSections = openMenu.querySelectorAll(".menu-section-head").map((n) => collectText(n));
    assert.deepEqual(openSections, [
      "En esta atención abierta",
      "Consulta y resultados",
      "Recetas y seguimiento",
      "Documentos e IA",
    ]);

    const openItems = openMenu.querySelectorAll('[role="menuitem"]');
    assert.equal(openItems[0].dataset.clinicalAction, "edit-anamnesis");
    const pillActions = openMenu.querySelectorAll(".menu-quick-pill").map((n) => n.dataset.clinicalAction);
    assert.deepEqual(pillActions, [
      "syslab",
      "exalab",
      "mmrad",
      "visor-ssmo",
      "lab",
      "imaging",
      "command-palette",
    ]);
    const summaryBtn = openMenu.querySelector('[data-clinical-action="patient-summary"]');
    assert.ok(summaryBtn);
    summaryBtn.click();
    assert.deepEqual(triggered, ["patient-summary"]);
    openView.view.destroy();

    const closedView = mountDetail(RAW.completedWithDocs);
    const closedMenu = closedView.banner.querySelector(".actions-menu");
    const closedSections = closedMenu.querySelectorAll(".menu-section-head").map((n) => collectText(n));
    assert.deepEqual(closedSections, [
      "Consulta y resultados",
      "Recetas y seguimiento",
      "Documentos e IA",
    ]);
    closedView.view.destroy();
  } finally {
    env.restore();
  }
});
