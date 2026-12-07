// Visual system guards (phase 1): type scale, secondary-data contrast and the stroke icon set.
// 100% static/synthetic: reads the Side Panel sources and renders icons on the fake DOM. 0 PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";
import { el } from "../ui/dom.js";
import { ICON_NAMES, hasIcon, hydrateIconSlots, iconLabel, setIconSlot, svgIcon } from "../ui/icons.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { declaration, parseCssRules } from "./helpers/css-rules.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

const ROOT = new URL("../", import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), "utf8");
const listDir = (rel, ext) =>
  fs
    .readdirSync(new URL(rel, ROOT))
    .filter((name) => name.endsWith(ext))
    .sort()
    .map((name) => `${rel}${name}`);

const UI_SOURCES = ["sidepanel.js", ...listDir("ui/", ".js")];
const STYLE_SHEETS = listDir("styles/", ".css");
// Printable paper (document sheet) and the imaging canvas scale with the page, not with the panel.
const PAPER_SELECTOR = /\.document-paper|\.paper-|\.imaging-(overlay|mark)/;
const TYPE_SCALE = { "--fs-2xs": 10, "--fs-xs": 11, "--fs-sm": 12, "--fs-md": 13, "--fs-lg": 14 };

function tokenBlocks() {
  const css = read("styles/tokens.css");
  const vars = (block) => new Map([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)].map((m) => [m[1], m[2].trim()]));
  const light = css.match(/:root\s*\{([^}]+)\}/);
  const dark = css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/);
  assert.ok(light && dark, "tokens.css must declare the light and dark token blocks");
  const lightVars = vars(light[1]);
  return { light: lightVars, dark: new Map([...lightVars, ...vars(dark[1])]) };
}

function contrastRatio(hexA, hexB) {
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(hexA), luminance(hexB)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every icon name referenced by the Side Panel sources, as `{ name, where }`. */
function collectIconUsages() {
  const usages = [];
  const push = (name, where) => usages.push({ name, where });
  for (const m of read("sidepanel.html").matchAll(/data-icon="([^"]*)"/g)) push(m[1], "sidepanel.html");
  for (const rel of UI_SOURCES) {
    const src = read(rel).replace(/\/\*[\s\S]*?\*\//g, ""); // JSDoc examples are not usages
    const patterns = [
      /\b(?:svgIcon|iconLabel)\(\s*"([^"]+)"/g,
      /\bsetIconSlot\([^,()]+,\s*"([^"]+)"/g,
      /\bicon:\s*\[?\s*"([^"]+)"/g,
    ];
    for (const re of patterns) for (const m of src.matchAll(re)) push(m[1], rel);
    // Ternaries: svgIcon(cond ? "a" : "b", 12), icon: x === "k" ? "a" : y ? "b" : "c", iconName = …
    for (const m of src.matchAll(/(?:\bsvgIcon\(|\bicon:|\biconName\s*=)([^\n]*\?[^\n]*)/g)) {
      const head = m[1].split(/(?<=")\s*[,)]/)[0];
      for (const lit of head.matchAll(/[?:]\s*"([A-Za-z][A-Za-z0-9]*)"/g)) push(lit[1], rel);
    }
    // iconText: ["name", "Label", …] — also inside ternary branches on the same line
    for (const m of src.matchAll(/\biconText:[^\n]*/g)) {
      for (const lit of m[0].matchAll(/\[\s*"([^"]+)"\s*,/g)) push(lit[1], rel);
    }
  }
  return usages;
}

/** Attribute object literal of every `el("button", { … })` call plus the text that follows it. */
function buttonCalls(src) {
  const calls = [];
  const marker = 'el("button", {';
  for (let at = src.indexOf(marker); at !== -1; at = src.indexOf(marker, at + 1)) {
    let depth = 1;
    let i = at + marker.length;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth += 1;
      else if (src[i] === "}") depth -= 1;
      i += 1;
    }
    calls.push({ attrs: src.slice(at + marker.length, i - 1), rest: src.slice(i, i + 160) });
  }
  return calls;
}

test("type scale: tokens exist and no Side Panel text falls below 11px (10px only for bold chips/badges)", () => {
  const { light } = tokenBlocks();
  for (const [name, px] of Object.entries(TYPE_SCALE)) {
    assert.equal(light.get(name), `${px}px`, `${name} must be ${px}px in styles/tokens.css`);
  }

  let microLabels = 0;
  for (const rel of STYLE_SHEETS) {
    for (const { selector, body } of parseCssRules(read(rel))) {
      const value = declaration(body, "font-size");
      if (!value) continue;
      const where = `${rel} → ${selector}`;
      const token = value.match(/^var\((--fs-[a-z0-9]+)\)$/);
      if (token) {
        assert.ok(token[1] in TYPE_SCALE, `${where}: unknown type-scale token ${token[1]}`);
        if (token[1] === "--fs-2xs") {
          microLabels += 1;
          const weight = Number(declaration(body, "font-weight"));
          assert.ok(weight >= 600, `${where}: --fs-2xs (10px) is reserved for chips/badges with font-weight >= 600`);
        }
        continue;
      }
      if (PAPER_SELECTOR.test(selector)) continue;
      const px = /^[\d.]+px$/.test(value) ? parseFloat(value) : /^[\d.]+rem$/.test(value) ? parseFloat(value) * 12 : null;
      assert.notEqual(px, null, `${where}: font-size "${value}" must be px, rem or a --fs-* token`);
      assert.ok(px >= 11, `${where}: font-size ${value} is below 11px — use var(--fs-xs) (or --fs-2xs for bold chips)`);
    }
  }
  assert.ok(microLabels >= 10, "Scanner must actually see the chip/badge rules");
});

test("secondary clinical data (date, RUN, age, sub-items, date tags) keeps >= 4.5:1 contrast in light and dark", () => {
  const rules = STYLE_SHEETS.flatMap((rel) => parseCssRules(read(rel)));
  const colorOf = (selector) => {
    const rule = rules.find((r) => r.selector.split(",").some((s) => s.trim() === selector) && declaration(r.body, "color"));
    assert.ok(rule, `${selector} must declare its own color`);
    return declaration(rule.body, "color");
  };
  const secondary = [".att-date", ".att-rut", ".att-meta", ".att-sub-item", ".ps-date-tag", ".timeline-year-sep", ".patient-banner-context"];
  for (const selector of secondary) {
    assert.equal(colorOf(selector), "var(--slate-600)", `${selector} must use --slate-600 (not the lighter --slate-400/500)`);
  }

  const themes = tokenBlocks();
  for (const [theme, vars] of Object.entries(themes)) {
    for (const surface of ["--white", "--slate-50", "--surface-hover", "--surface-active"]) {
      const ratio = contrastRatio(vars.get("--slate-600"), vars.get(surface));
      assert.ok(ratio >= 4.5, `--slate-600 on ${surface} (${theme}) is ${ratio.toFixed(2)}:1, needs >= 4.5:1`);
    }
    // Search highlight (matched RUN / diagnosis) sits on --mark-bg instead of the row surface.
    const hit = contrastRatio(vars.get("--slate-900"), vars.get("--mark-bg"));
    assert.ok(hit >= 4.5, `.search-hit text on --mark-bg (${theme}) is ${hit.toFixed(2)}:1, needs >= 4.5:1`);

    // Active topbar toggle pills (Seguir / Privacidad) must stay WCAG AA in both light and dark.
    for (const pillBg of ["--topbar-pill-active-bg", "--topbar-pill-active-hover-bg"]) {
      const pillRatio = contrastRatio(vars.get("--topbar-pill-active-fg"), vars.get(pillBg));
      assert.ok(
        pillRatio >= 4.5,
        `--topbar-pill-active-fg on ${pillBg} (${theme}) is ${pillRatio.toFixed(2)}:1, needs >= 4.5:1`
      );
    }
  }
  assert.equal(colorOf(".search-hit"), "var(--slate-900)", "Search highlight must not inherit a lighter text color");
  for (const pillSelector of ['.follow-toggle-btn[aria-pressed="true"]', '.privacy-toggle-btn[aria-pressed="true"]']) {
    const rule = rules.find((r) => r.selector.split(",").some((s) => s.trim() === pillSelector));
    assert.ok(rule, `${pillSelector} must exist`);
    assert.equal(declaration(rule.body, "color"), "var(--topbar-pill-active-fg)");
    assert.equal(declaration(rule.body, "background"), "var(--topbar-pill-active-bg)");
  }
});

test("icon set: every icon name used by the Side Panel exists in ui/icons.js", () => {
  const usages = collectIconUsages();
  assert.ok(usages.length >= 120, `Scanner found only ${usages.length} icon usages`);
  for (const { name, where } of usages) {
    assert.ok(hasIcon(name), `${where} uses unknown icon "${name}" (add it to ui/icons.js)`);
  }
  const used = new Set(usages.map((u) => u.name));
  for (const required of ["search", "refresh", "expand", "collapse", "menu", "lock", "unlock", "copy", "filter", "clipboard", "xray", "close"]) {
    assert.ok(hasIcon(required), `ui/icons.js must define "${required}"`);
  }
  const unused = ICON_NAMES.filter((name) => !used.has(name));
  assert.deepEqual(unused, [], "ui/icons.js must not carry icons nobody renders");

  // Command palette icons are resolved at runtime: check both branches of every toggle.
  const store = createStore({ LruCache, RequestGate, clinical });
  store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });
  const att = clinical.normalizeAttention({
    Id: 930001,
    IdCita: 830001,
    IdUsuarioAps: 78001,
    EstadoAtencion: 1,
    Fecha: "20261204 090000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Prueba",
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Test", Instrumento: "Médico" }],
    Prescripciones: [{ Id: 1, Descripcion: "Paracetamol 500 mg: 1 comp c/8h" }],
  });
  const noop = () => {};
  const actions = new Proxy({}, { get: () => noop });
  for (const privacy of [false, true]) {
    if (store.state.privacyMode !== privacy) store.togglePrivacyMode();
    const cmds = buildSidePanelCommands({ state: store.state, activeAttention: att, openCount: 1, clinical, actions });
    assert.ok(cmds.length >= 15);
    for (const cmd of cmds) assert.ok(hasIcon(cmd.icon), `Palette command ${cmd.id} has unknown icon "${cmd.icon}"`);
  }
});

test("no emoji or text glyphs are used as icons in sidepanel.html, sidepanel.js and ui/*.js", () => {
  // Arrows, technical, box/geometric, symbols, dingbats, braille, supplemental arrows/symbols + emoji.
  const glyphs =
    /[←-⇿⌀-⏿─-⟿⠀-⣿⤀-⥿⬀-⯿≡☰️]|\p{Extended_Pictographic}/gu;
  // Typography that stays as text: dropdown/disclosure carets, lab high/low flags, prose arrows, bullets.
  const allowed = new Set(["▾", "▸", "↑", "↓", "→", "↔", "●"]);
  for (const rel of ["sidepanel.html", ...UI_SOURCES]) {
    const hits = [...new Set(read(rel).match(glyphs) || [])].filter((ch) => !allowed.has(ch));
    assert.deepEqual(hits, [], `${rel} still uses glyphs as icons — render them with svgIcon()/data-icon instead`);
  }
});

test("icon-only buttons keep both title and aria-label (static markup and el() call sites)", () => {
  const html = read("sidepanel.html");
  let iconOnly = 0;
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const [, attrs, inner] = m;
    if (!/data-icon=/.test(inner) || inner.replace(/<[^>]+>/g, "").trim()) continue;
    iconOnly += 1;
    const id = (attrs.match(/id="([^"]+)"/) || [])[1];
    assert.match(attrs, /\btitle="[^"]+"/, `#${id} is icon-only and needs a title`);
    assert.match(attrs, /\baria-label="[^"]+"/, `#${id} is icon-only and needs an aria-label`);
  }
  assert.ok(iconOnly >= 6, "Scanner must see the icon-only top bar and toolbar buttons");

  let dynamicIconOnly = 0;
  for (const rel of UI_SOURCES) {
    for (const { attrs, rest } of buttonCalls(read(rel))) {
      const hasIconAttr = /\bicon:/.test(attrs);
      const svgOnlyChildren = /^\s*,\s*\[\s*svgIcon\([^\]]*\)\s*\]\s*\)/.test(rest);
      if (!(hasIconAttr || svgOnlyChildren) || /\b(text|iconText):/.test(attrs)) continue;
      if (hasIconAttr && /^\s*,\s*\[?\s*[a-z"`]/i.test(rest) && !svgOnlyChildren) continue; // icon + labelled children
      dynamicIconOnly += 1;
      const snippet = attrs.replace(/\s+/g, " ").slice(0, 90);
      assert.match(attrs, /\btitle:/, `${rel}: icon-only button needs a title → ${snippet}`);
      assert.match(attrs, /"aria-label":/, `${rel}: icon-only button needs an aria-label → ${snippet}`);
    }
  }
  assert.ok(dynamicIconOnly >= 8, `Scanner found only ${dynamicIconOnly} dynamic icon-only buttons`);
});

test("svgIcon, iconLabel, el({ icon, iconText }) and icon slots build decorative, labelled DOM", () => {
  const env = installFakeDom();
  try {
    const icon = svgIcon("search", 14);
    assert.equal(icon.getAttribute("aria-hidden"), "true");
    assert.equal(icon.getAttribute("stroke"), "currentColor");
    assert.equal(icon.getAttribute("width"), "14");
    assert.equal(icon.getAttribute("data-icon-name"), "search");
    assert.ok(icon.children.length >= 1);
    assert.equal(svgIcon("no-such-icon").children.length, 0, "Unknown names render an empty svg, never throw");

    const [leadIcon, leadLabel] = iconLabel("copy", "Copiar");
    assert.equal(leadIcon.getAttribute("data-icon-name"), "copy");
    assert.equal(leadLabel.className, "icon-label-text");
    assert.equal(leadLabel.textContent, "Copiar");
    const [trailLabel, trailIcon] = iconLabel("external", "Abrir", 10, true);
    assert.equal(trailLabel.textContent, "Abrir");
    assert.equal(trailIcon.getAttribute("data-icon-name"), "external");

    const labelled = el("button", { type: "button", iconText: ["edit", "Editar", 10] });
    assert.equal(collectText(labelled), "Editar");
    assert.equal(labelled.children[0].getAttribute("data-icon-name"), "edit");

    const iconOnly = el("button", { type: "button", icon: ["close", 11], title: "Cerrar", "aria-label": "Cerrar" }, [
      el("span", { className: "tail", text: "x" }),
    ]);
    assert.equal(iconOnly.children[0].getAttribute("data-icon-name"), "close");
    assert.equal(iconOnly.children[0].getAttribute("width"), "11");
    assert.equal(iconOnly.children[1].className, "tail", "Icon nodes are inserted before children");
    assert.equal(iconOnly.getAttribute("aria-label"), "Cerrar");

    const root = createFakeElement("div");
    const slot = createFakeElement("span");
    slot.dataset.icon = "refresh";
    slot.dataset.iconSize = "12";
    const unknownSlot = createFakeElement("span");
    unknownSlot.dataset.icon = "no-such-icon";
    root.appendChild(slot);
    root.appendChild(unknownSlot);
    assert.equal(hydrateIconSlots(root), 1);
    assert.equal(slot.children[0].getAttribute("data-icon-name"), "refresh");
    assert.equal(slot.children[0].getAttribute("width"), "12");
    assert.equal(unknownSlot.children.length, 0);
    assert.equal(hydrateIconSlots(null), 0);

    setIconSlot(slot, "collapse", 12);
    assert.equal(slot.dataset.icon, "collapse");
    assert.equal(slot.children.length, 1);
    assert.equal(slot.children[0].getAttribute("data-icon-name"), "collapse");
    assert.doesNotThrow(() => setIconSlot(null, "collapse"));
  } finally {
    env.restore();
  }
});

test("attachment buttons, chips, and section chrome use calm light neutral tokens (never rose/red)", () => {
  const detailRules = parseCssRules(read("styles/detail.css"));
  const listRules = parseCssRules(read("styles/list.css"));
  const findRule = (rules, selector) =>
    rules.find((r) => r.selector.split(",").some((s) => s.trim() === selector));

  for (const [rules, selector] of [
    [detailRules, ".section-attachments .section-header"],
    [detailRules, ".attach-open-btn"],
    [detailRules, ".attach-open-btn:hover"],
    [detailRules, '.section-card[data-section-kind="attachments"]'],
    [listRules, ".doc-icon-adj"],
    [listRules, ".doc-icon-adj:hover"],
  ]) {
    const rule = findRule(rules, selector);
    assert.ok(rule, `${selector} must be defined`);
    assert.equal(/--tone-rose|--red-|--tone-err/i.test(rule.body), false, `${selector} must not use red/rose tones`);
  }

  const themes = tokenBlocks();
  for (const [theme, vars] of Object.entries(themes)) {
    const btnContrast = contrastRatio(vars.get("--slate-700"), vars.get("--white"));
    assert.ok(btnContrast >= 4.5, `.attach-open-btn contrast (${theme}) is ${btnContrast.toFixed(2)}:1, needs >= 4.5:1`);
    const hoverContrast = contrastRatio(vars.get("--slate-900"), vars.get("--slate-100"));
    assert.ok(hoverContrast >= 4.5, `.attach-open-btn:hover contrast (${theme}) is ${hoverContrast.toFixed(2)}:1, needs >= 4.5:1`);
  }
});
