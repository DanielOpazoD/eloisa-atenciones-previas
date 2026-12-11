// Unit tests for PR 1 gold-standard foundations:
//  - WAI-ARIA Tab/Shift+Tab focus trap inside createModalShell (ui/dom.js)
//  - Zero-PHI diagnostic ring buffer (ui/health-status.js) & report integration
import test from "node:test";
import assert from "node:assert/strict";
import { createModalShell } from "../ui/dom.js";
import {
  createDiagnosticLog,
  buildExtensionHealthReport,
} from "../ui/health-status.js";

test("createModalShell traps Tab and Shift+Tab within modal focusables and restores previous focus on hide", () => {
  const listeners = new Map();
  let focusedEl = null;

  const makeBtn = (id) => ({
    id,
    hidden: false,
    isConnected: true,
    classList: { contains: () => false },
    closest: () => null,
    focus() {
      focusedEl = this;
      globalThis.document.activeElement = this;
    },
  });

  const triggerBtn = makeBtn("trigger");
  const firstBtn = makeBtn("first");
  const lastBtn = makeBtn("last");
  const modalClasses = new Set(["hidden"]);

  const modalEl = {
    classList: {
      add: (c) => modalClasses.add(c),
      remove: (c) => modalClasses.delete(c),
      contains: (c) => modalClasses.has(c),
    },
    replaceChildren: () => {},
    querySelectorAll: () => [firstBtn, lastBtn],
    contains: (node) => node === firstBtn || node === lastBtn,
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
  };

  const prevDoc = globalThis.document;
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({
    body: {},
    activeElement: triggerBtn,
  }));

  try {
    const shell = createModalShell(/** @type {HTMLElement} */ (/** @type {unknown} */ (modalEl)));
    shell.show();
    assert.equal(shell.isOpen(), true);
    assert.equal(listeners.has("keydown"), true);

    // Tab from last focusable wraps around to first
    lastBtn.focus();
    let prevented = false;
    listeners.get("keydown")({
      key: "Tab",
      shiftKey: false,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(focusedEl, firstBtn);

    // Shift+Tab from first focusable wraps around to last
    prevented = false;
    listeners.get("keydown")({
      key: "Tab",
      shiftKey: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(focusedEl, lastBtn);

    // Hiding removes trap listener and restores trigger button focus
    shell.hide();
    assert.equal(shell.isOpen(), false);
    assert.equal(listeners.has("keydown"), false);
    assert.equal(focusedEl, triggerBtn);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("createDiagnosticLog enforces strict zero-PHI allowlisted scopes, token codes, ring cap, and health report rendering", () => {
  let tick = 1_700_000_000_000;
  const log = createDiagnosticLog({ maxEvents: 3, now: () => (tick += 1000) });

  log.record("vault", "decrypt_failed");
  log.record("unknown-scope", "patient 12.345.678-5 error!!!");
  log.record("sync", "ACCOUNT_SYNC_FAILED");
  log.record("prefs", "SYNC_PREFS_SAVE_FAILED");

  const snap = log.getSnapshot();
  // Ring cap drops oldest entry
  assert.equal(snap.length, 3);
  assert.equal(snap[0].scope, "other");
  assert.match(snap[0].code, /^[A-Z0-9_]+$/);
  assert.equal(snap[1].scope, "sync");
  assert.equal(snap[2].scope, "prefs");

  const report = buildExtensionHealthReport({
    version: "6.28.2",
    connected: true,
    diagnostics: snap,
  });
  assert.match(report.text, /Eventos internos recientes \(sin PHI\):/);
  assert.match(report.text, /sync\/ACCOUNT_SYNC_FAILED/);
  assert.match(report.text, /prefs\/SYNC_PREFS_SAVE_FAILED/);

  log.clear();
  assert.deepEqual(log.getSnapshot(), []);
});
