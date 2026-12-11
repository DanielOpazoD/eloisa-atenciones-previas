import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { bindSplitResize, bindKeyboardShortcuts } from "../ui/shortcuts.js";
import { createModalRegistry } from "../ui/modal-registry.js";
import { createLazyModal } from "../ui/lazy-modal.js";
import {
  emptySigningProfile,
  normalizeSigningProfile,
  signingAssetSlot,
  readSigningImage,
  createDocumentSigningStore,
} from "../ui/document-signing-assets.js";
import * as bridge from "../ui/bridge.js";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function makeFakeIdb() {
  const stores = new Map();
  return {
    open(name) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (!stores.has(name)) stores.set(name, new Map());
        const storeMap = stores.get(name);
        const db = {
          createObjectStore() {
            return {};
          },
          close() {},
          transaction(_storeName, _mode) {
            const tx = {
              error: null,
              oncomplete: null,
              onabort: null,
              _aborted: false,
              abort() {
                this._aborted = true;
                queueMicrotask(() => this.onabort?.());
              },
              objectStore() {
                return {
                  get(key) {
                    const getReq = { result: storeMap.get(key), onsuccess: null };
                    queueMicrotask(() => {
                      getReq.onsuccess?.();
                      if (!tx._aborted) queueMicrotask(() => tx.oncomplete?.());
                    });
                    return getReq;
                  },
                  put(val, key) {
                    storeMap.set(key, structuredClone(val));
                  },
                };
              },
            };
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
}

function buildExalabModalShell() {
  const modalEl = createFakeElement("div");
  modalEl.classList.add("order-modal", "hidden");
  const closeBtn = createFakeElement("button");
  closeBtn.dataset.exalabClose = "";
  const patientSpan = createFakeElement("span");
  patientSpan.dataset.exalabPatient = "";
  const searchWrap = createFakeElement("search");
  const form = createFakeElement("form");
  const fromInput = createFakeElement("input");
  fromInput.setAttribute("name", "from");
  const toInput = createFakeElement("input");
  toInput.setAttribute("name", "to");
  const submitBtn = createFakeElement("button");
  submitBtn.setAttribute("type", "submit");
  form.append(fromInput, toInput, submitBtn);
  searchWrap.append(form);
  const portalBtn = createFakeElement("button");
  portalBtn.dataset.exalabPortal = "";
  const checkBtn = createFakeElement("button");
  checkBtn.dataset.exalabCheck = "";
  const statusEl = createFakeElement("p");
  statusEl.setAttribute("role", "status");
  const resultsList = createFakeElement("ul");
  modalEl.append(closeBtn, patientSpan, searchWrap, portalBtn, checkBtn, statusEl, resultsList);
  return modalEl;
}

test("ui/shortcuts handles split resize (wide & narrow) and full keyboard Escape/navigation precedence", () => {
  const domEnv = installFakeDom();
  try {
    const splitHandle = createFakeElement("div");
    let capturedId = null;
    splitHandle.setPointerCapture = (id) => {
      capturedId = id;
    };
    const workspace = createFakeElement("main");
    workspace.getBoundingClientRect = () => ({ left: 10, top: 20, width: 500, height: 400 });
    const searchInput = createFakeElement("input");
    let focused = 0;
    let selected = 0;
    searchInput.focus = () => {
      focused += 1;
    };
    searchInput.select = () => {
      selected += 1;
    };
    const optionsDrawer = createFakeElement("div");
    const btnToggleOptions = createFakeElement("button");

    const ratios = [];
    let commits = 0;
    let resizes = 0;
    domEnv.fakeWin.innerWidth = 800;

    bindSplitResize({
      dom: { splitHandle, workspace },
      onDragRatio: (r) => ratios.push(Number(r.toFixed(2))),
      onCommit: () => {
        commits += 1;
      },
      onWindowResize: () => {
        resizes += 1;
      },
    });

    // Wide horizontal drag
    splitHandle.dispatch("pointerdown", { pointerId: 7 });
    assert.equal(capturedId, 7);
    assert.equal(splitHandle.classList.contains("dragging"), true);
    splitHandle.dispatch("pointermove", { clientX: 260, clientY: 120 });
    splitHandle.dispatch("pointerup", {});
    assert.equal(splitHandle.classList.contains("dragging"), false);
    assert.equal(ratios[0], 0.5);
    assert.equal(commits, 1);

    // Narrow vertical drag + pointercancel
    domEnv.fakeWin.innerWidth = 380;
    splitHandle.dispatch("pointerdown", { pointerId: 8 });
    splitHandle.dispatch("pointermove", { clientX: 260, clientY: 220 });
    splitHandle.dispatch("pointercancel", {});
    assert.equal(ratios[1], 0.5);
    assert.equal(commits, 2);

    for (const fn of domEnv.winListeners.get("resize") || []) fn();
    assert.equal(resizes, 1);

    // Keyboard shortcuts & Escape precedence
    let privacyToggles = 0;
    let paletteOpen = false;
    let paletteToggles = 0;
    let pdfOpen = true;
    let modalOpen = true;
    let listMenusOpen = true;
    let detailMenusOpen = true;
    let exitedTimeline = 0;
    let collapsedReader = 0;
    const steps = [];
    const jumps = [];
    const quickActions = [];
    let expandCalls = 0;
    const currentState = { mode: "patientHistory", patientHistoryView: "timeline", readerExpanded: true };

    bindKeyboardShortcuts({
      dom: { searchInput, optionsDrawer, btnToggleOptions },
      getState: () => currentState,
      pdfViewer: {
        isOpen: () => pdfOpen,
        close: () => {
          pdfOpen = false;
        },
      },
      commandPalette: {
        isOpen: () => paletteOpen,
        toggle: () => {
          paletteToggles += 1;
          paletteOpen = !paletteOpen;
        },
        close: () => {
          paletteOpen = false;
        },
      },
      orderModals: [
        {
          isOpen: () => modalOpen,
          close: () => {
            modalOpen = false;
          },
        },
      ],
      listView: {
        closeMenus: () => {
          if (!listMenusOpen) return false;
          listMenusOpen = false;
          return true;
        },
      },
      detailView: {
        closeMenus: () => {
          if (!detailMenusOpen) return false;
          detailMenusOpen = false;
          return true;
        },
      },
      onStepSelection: (dir) => steps.push(dir),
      onJumpSelection: (where) => jumps.push(where),
      onExpandSelected: () => {
        expandCalls += 1;
      },
      onQuickAction: (act) => quickActions.push(act),
      onExitTimeline: () => {
        exitedTimeline += 1;
        currentState.patientHistoryView = "cards";
      },
      onCollapseReader: () => {
        collapsedReader += 1;
        currentState.readerExpanded = false;
      },
      onTogglePrivacyMode: () => {
        privacyToggles += 1;
      },
    });

    const fireKey = (evt) =>
      domEnv.dispatchDoc("keydown", {
        preventDefault() {},
        ...evt,
      });

    // Alt+P toggles privacy
    fireKey({ key: "p", altKey: true });
    assert.equal(privacyToggles, 1);

    // Escape cascade in strict priority order:
    // 1. PDF viewer
    fireKey({ key: "Escape" });
    assert.equal(pdfOpen, false);
    // 2. Open order modal
    fireKey({ key: "Escape" });
    assert.equal(modalOpen, false);
    // 3. List dropdown menu
    fireKey({ key: "Escape" });
    assert.equal(listMenusOpen, false);
    // 4. Detail dropdown menu
    fireKey({ key: "Escape" });
    assert.equal(detailMenusOpen, false);
    // 5. Options drawer
    fireKey({ key: "Escape" });
    assert.equal(optionsDrawer.classList.contains("hidden"), true);
    assert.equal(btnToggleOptions.getAttribute("aria-expanded"), "false");
    // 6. Patient history timeline
    fireKey({ key: "Escape" });
    assert.equal(exitedTimeline, 1);
    // 7. Expanded reader
    fireKey({ key: "Escape" });
    assert.equal(collapsedReader, 1);

    // 8. Full keyboard navigation (Home/End, Enter, h/l/m/e) and contenteditable/button safety
    fireKey({ key: "Home" });
    fireKey({ key: "End" });
    assert.deepEqual(jumps, ["start", "end"]);

    fireKey({ key: "Enter", target: { tagName: "DIV" } });
    fireKey({ key: "Enter", target: { tagName: "BUTTON" } });
    assert.equal(expandCalls, 1, "Enter expands on list/div but never hijacks focused buttons");

    fireKey({ key: "h" });
    fireKey({ key: "l" });
    fireKey({ key: "m" });
    fireKey({ key: "e" });
    assert.deepEqual(quickActions, ["history", "syslab", "mmrad", "edit-anamnesis"]);

    // Ignored while typing inside input or contenteditable live sheet
    fireKey({ key: "h", target: { tagName: "DIV", isContentEditable: true } });
    fireKey({ key: "l", target: { tagName: "INPUT" } });
    fireKey({ key: "m", ctrlKey: true });
    assert.equal(quickActions.length, 4);

    // Ctrl/Cmd+K opens command palette and Esc closes it
    fireKey({ key: "k", ctrlKey: true });
    assert.equal(paletteToggles, 1);
    assert.equal(paletteOpen, true);
    fireKey({ key: "Escape" });
    assert.equal(paletteOpen, false);

    // "/" focuses search when not typing; ignored inside INPUT
    fireKey({ key: "/", target: { tagName: "INPUT" } });
    assert.equal(focused, 0);
    fireKey({ key: "/", target: { tagName: "DIV" } });
    assert.equal(focused, 1);
    assert.equal(selected, 1);

    // ArrowDown / ArrowUp step selection when idle
    fireKey({ key: "ArrowDown", target: { tagName: "DIV" } });
    fireKey({ key: "ArrowUp", target: { tagName: "DIV" } });
    assert.deepEqual(steps, [1, -1]);
  } finally {
    domEnv.restore();
  }
});

test("ui/document-signing-assets persists clinician graphics/preferences in IDB and validates uploaded files", async () => {
  assert.equal(signingAssetSlot("signature", "hhr"), "signature");
  assert.equal(signingAssetSlot("signature", "neutral"), "signature");
  assert.equal(signingAssetSlot("stamp", "hhr"), "stamp");
  assert.equal(signingAssetSlot("stamp", "neutral"), "neutralStamp");

  const norm = normalizeSigningProfile({
    professionalSubtitle: "  Medicina   Interna  ",
    preferredVariant: "neutral",
    preferredPageSize: "letter",
  });
  assert.equal(norm.professionalSubtitle, "Medicina Interna");
  assert.equal(norm.preferredVariant, "neutral");
  assert.equal(norm.preferredPageSize, "letter");
  assert.deepEqual(normalizeSigningProfile(null), emptySigningProfile());

  // File validation guards (>5 MB and invalid magic bytes)
  await assert.rejects(
    () => readSigningImage(/** @type {any} */ ({ size: 0 }), "signature", false),
    /hasta 5 MB/i
  );
  await assert.rejects(
    () =>
      readSigningImage(
        /** @type {any} */ ({
          size: 16,
          name: "not-image.txt",
          slice: () => ({ arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer }),
        }),
        "signature",
        false
      ),
    /PNG o JPG/i
  );

  const store = createDocumentSigningStore(/** @type {any} */ (makeFakeIdb()));
  await assert.rejects(() => store.load(""), /Inicia sesión/i);

  const scope = "5576:100001";
  const initial = await store.load(scope);
  assert.equal(initial.assets.length, 0);

  const sig = {
    id: "sig-1",
    kind: /** @type {"signature"} */ ("signature"),
    name: "Firma",
    neutral: false,
    dataUrl: "data:image/png;base64,AA==",
  };
  const hhrStamp = {
    id: "st-hhr",
    kind: /** @type {"stamp"} */ ("stamp"),
    name: "Timbre HHR",
    neutral: false,
    dataUrl: "data:image/png;base64,BB==",
  };
  const neutralStamp = {
    id: "st-neu",
    kind: /** @type {"stamp"} */ ("stamp"),
    name: "Timbre Neutro",
    neutral: true,
    dataUrl: "data:image/png;base64,CC==",
  };

  await store.add(scope, sig);
  await store.add(scope, hhrStamp);
  const afterNeutral = await store.add(scope, neutralStamp);
  assert.equal(afterNeutral.defaults.signature, "sig-1");
  assert.equal(afterNeutral.defaults.stamp, "st-hhr");
  assert.equal(afterNeutral.defaults.neutralStamp, "st-neu");

  // Non-neutral stamp must be rejected as neutral default
  await assert.rejects(
    () => store.setDefault(scope, "stamp", "neutral", "st-hhr"),
    /no está disponible/i
  );
  const updatedDef = await store.setDefault(scope, "stamp", "hhr", "st-neu");
  assert.equal(updatedDef.defaults.stamp, "st-neu");

  const withPrefs = await store.savePreferences(scope, {
    professionalSubtitle: "  Medicina Interna · HHR ",
    preferredVariant: "neutral",
    preferredPageSize: "letter",
    placement: { signature: { x: 20, y: 30, width: 40 }, stamp: { x: 75, y: 25, width: 35 } },
  });
  assert.equal(withPrefs.professionalSubtitle, "Medicina Interna · HHR");
  assert.equal(withPrefs.preferredVariant, "neutral");
  assert.equal(withPrefs.preferredPageSize, "letter");
  assert.equal(withPrefs.placement.signature.x, 20);

  // Removing asset cleans up all dangling default references
  const afterRemove = await store.remove(scope, "st-neu");
  assert.equal(afterRemove.defaults.stamp, undefined);
  assert.equal(afterRemove.defaults.neutralStamp, undefined);
  assert.equal(afterRemove.assets.length, 2);
});

test("ui/modal-registry wires all 10 modals, enforces mutual exclusion, blocks exalab when logged out, and tracks blocking state", () => {
  const domEnv = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const docDialog = createFakeElement("dialog");
    docDialog.open = false;
    docDialog.showModal = () => {
      docDialog.open = true;
    };
    docDialog.close = () => {
      docDialog.open = false;
    };

    const dom = {
      labOrderModal: createFakeElement("div"),
      imagingOrderModal: createFakeElement("div"),
      documentGenerator: docDialog,
      anamnesisEditorModal: createFakeElement("div"),
      aiAssistantModal: createFakeElement("div"),
      rxTextModal: createFakeElement("div"),
      patientSummaryModal: createFakeElement("div"),
      mmradModal: createFakeElement("div"),
      syslabModal: createFakeElement("div"),
      exalabModal: buildExalabModalShell(),
      fichaMedicoModal: createFakeElement("div"),
      urgenciaModal: createFakeElement("div"),
      recordExportModal: createFakeElement("div"),
      accountModal: createFakeElement("div"),
      preconsultModal: createFakeElement("div"),
    };
    for (const key of Object.keys(dom)) {
      if (key !== "documentGenerator") dom[key].classList.add("hidden");
    }

    let paletteClosed = 0;
    let pdfOpen = false;
    let pdfCacheCleared = 0;

    const registry = createModalRegistry({
      dom,
      store,
      clinical,
      LruCache,
      pdfViewer: {
        isOpen: () => pdfOpen,
        clearCache: () => {
          pdfCacheCleared += 1;
        },
        openPdfBlob: () => {},
        openDocs: () => {},
        printHtmlString: () => true,
      },
      patientExtras: {
        load: async () => null,
        getCached: () => null,
        isLoading: () => false,
        openAttachment: async () => false,
      },
      computeClinicianScope: (s) => (s?.loggedIn ? `${s.nodeId}:${s.fnpId}` : ""),
      callEloisaBridge: async () => ({ ok: false }),
      openUrlInNewTab: () => {},
      copyWithToast: () => {},
      showToast: () => {},
      onSessionLost: () => {},
      onScheduleSessionCacheSync: () => {},
      onOpenFullHistory: () => {},
      getCommandPalette: () => ({
        close: () => {
          paletteClosed += 1;
        },
      }),
    });

    assert.equal(registry.clinicalModals.length, 23);
    assert.equal(
      registry.clinicalModals.every((m) => m.isInstantiated() === false),
      true,
      "all 23 clinical modals stay dormant at boot until first open"
    );
    assert.equal(registry.hasBlockingModalOpen(), false);
    registry.closeAllModals();
    registry.clearExternalCaches();
    paletteClosed = 0;
    assert.equal(
      registry.clinicalModals.every((m) => m.isInstantiated() === false),
      true,
      "passive lifecycle hooks never wake dormant modals"
    );

    const att = {
      id: 501,
      idUsuario: 9001,
      patientName: "Paciente Sintetico",
      rutRaw: "123456785",
      rutFormatted: "12.345.678-5",
      birthDateRaw: "1980-05-10",
    };

    // Exalab is blocked while session is logged out (and remains dormant)
    registry.handleClinicalAction(att, "exalab");
    assert.equal(registry.modals.exalabModal.isOpen(), false);
    assert.equal(registry.modals.exalabModal.isInstantiated(), false);

    // Log in and open Exalab -> instantiates ONLY exalabModal
    store.setSession({ loggedIn: true, nodeId: 5576, fnpId: 100001, doctorName: "Dr. Prueba" });
    registry.handleClinicalAction(att, "exalab");
    assert.equal(registry.modals.exalabModal.isInstantiated(), true);
    assert.equal(registry.modals.exalabModal.isOpen(), true);
    assert.equal(registry.hasBlockingModalOpen(), true);
    assert.equal(paletteClosed, 1);

    // Opening another action closes Exalab automatically and wakes only labOrderModal
    registry.handleClinicalAction(att, "lab");
    assert.equal(registry.modals.exalabModal.isOpen(), false);
    assert.equal(registry.modals.labOrderModal.isInstantiated(), true);
    assert.equal(registry.modals.labOrderModal.isOpen(), true);

    // The full-record export dialog is a routed clinical action like the rest
    registry.handleClinicalAction(att, "record-export");
    assert.equal(registry.modals.labOrderModal.isOpen(), false);
    assert.equal(registry.modals.recordExportModal.isInstantiated(), true);
    assert.equal(registry.modals.recordExportModal.isOpen(), true);
    assert.equal(
      registry.clinicalModals.filter((m) => m.isInstantiated()).length,
      3,
      "only the 3 opened modals were instantiated; the other 20 stay dormant"
    );
    assert.equal(typeof registry.clinicalSources.getLabResults, "function");

    // closeAllModals with includePdf clears PDF cache and closes all modals
    registry.closeAllModals({ includePdf: true });
    assert.equal(registry.hasBlockingModalOpen(), false);
    assert.equal(pdfCacheCleared, 1);

    // PDF open counts as blocking modal
    pdfOpen = true;
    assert.equal(registry.hasBlockingModalOpen(), true);
    registry.clearExternalCaches();
  } finally {
    domEnv.restore();
  }
});

test("createLazyModal defers construction until first open/get and keeps passive calls zero-cost", () => {
  let builds = 0;
  let openFlag = false;
  let cleared = 0;
  let refreshed = 0;
  /** @type {unknown[]} */
  let lastArgs = [];
  const lazy = createLazyModal(() => {
    builds += 1;
    return {
      open: (a, b) => {
        openFlag = true;
        lastArgs = [a, b];
        return `${a}:${b}`;
      },
      close: () => {
        openFlag = false;
      },
      isOpen: () => openFlag,
      clearCache: () => {
        cleared += 1;
      },
      refreshIfOpen: () => {
        refreshed += 1;
      },
      closeIfAttentionChanged: () => true,
    };
  });

  assert.equal(builds, 0);
  assert.equal(lazy.isInstantiated(), false);
  assert.equal(lazy.isOpen(), false);
  lazy.close();
  lazy.clearCache();
  lazy.refreshIfOpen();
  lazy.refreshContext();
  assert.equal(lazy.closeIfAttentionChanged({}), false);
  assert.equal(builds, 0);

  assert.equal(lazy.open("rut", 42), "rut:42");
  assert.equal(builds, 1);
  assert.equal(lazy.isInstantiated(), true);
  assert.equal(lazy.isOpen(), true);
  assert.deepEqual(lastArgs, ["rut", 42]);

  lazy.clearCache();
  lazy.refreshIfOpen();
  assert.equal(lazy.closeIfAttentionChanged({}), true);
  assert.equal(cleared, 1);
  assert.equal(refreshed, 1);

  lazy.close();
  assert.equal(lazy.isOpen(), false);
  assert.equal(lazy.open("next", 99), "next:99");
  assert.equal(builds, 1);
});

test("ui/bridge wraps runtime RPC, session storage, permissions, broadcasts, and packaged logo data URLs cleanly", async () => {
  const prevChrome = globalThis.chrome;
  const prevFetch = globalThis.fetch;
  const sentMessages = [];
  const listeners = new Set();
  const sessionMap = new Map();
  const openedTabs = [];
  let permissionGranted = true;

  globalThis.chrome = /** @type {any} */ ({
    runtime: {
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        return { ok: true, echo: msg.type };
      },
      onMessage: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
      getURL: (p) => `chrome-extension://testid/${p}`,
      getManifest: () => ({ version: "6.0.0" }),
    },
    tabs: {
      create: async (opts) => {
        openedTabs.push(opts.url);
      },
    },
    permissions: {
      contains: async () => permissionGranted,
      request: async () => permissionGranted,
    },
    storage: {
      sync: { get: async () => ({}) },
      session: {
        get: async (k) => ({ [k]: sessionMap.get(k) }),
        set: async (obj) => {
          for (const [k, v] of Object.entries(obj)) sessionMap.set(k, v);
        },
        remove: async (k) => sessionMap.delete(k),
        clear: async () => sessionMap.clear(),
      },
    },
  });

  globalThis.fetch = /** @type {any} */ (async (url) => {
    if (String(url).endsWith(".svg")) {
      return { ok: true, text: async () => "<svg><rect/></svg>" };
    }
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2]);
    return { ok: true, arrayBuffer: async () => pngBytes.buffer };
  });

  try {
    await bridge.callEloisaBridge({ action: "PING" });
    await bridge.openOrFocusEloisaTab();
    await bridge.callAiCompletion({ provider: "anthropic" });
    await bridge.testAiConnection({ provider: "anthropic" });
    await bridge.searchMmradExams({ rut: "12345678-5" });
    await bridge.fetchMmradReport({ id: 1 });
    await bridge.fetchMmradPdf({ id: 1 });
    await bridge.checkSyslabHealth({});
    await bridge.searchSyslabExams({ rut: "12345678" });
    await bridge.fetchSyslabDetails({ links: [] });
    await bridge.fetchSyslabPdf({ link: "x" });
    assert.equal(sentMessages.length, 11);

    bridge.openUrlInNewTab("https://example.org/doc");
    assert.deepEqual(openedTabs, ["https://example.org/doc"]);

    assert.equal(await bridge.saveSessionValue("k1", { a: 1 }), true);
    assert.deepEqual(await bridge.loadSessionValue("k1"), { a: 1 });
    await bridge.removeSessionValue("k1");
    assert.equal(await bridge.loadSessionValue("k1"), undefined);
    await bridge.saveSessionValue("k2", 2);
    await bridge.clearSessionStorage();
    assert.equal(await bridge.loadSessionValue("k2"), undefined);

    assert.equal(await bridge.hasAiHostPermission("https://api.anthropic.com/*"), true);
    assert.equal(await bridge.requestAiHostPermission("https://api.anthropic.com/*"), true);
    assert.equal(await bridge.hasMmradPermission(), true);
    assert.equal(await bridge.requestMmradPermission(), true);
    assert.equal(await bridge.hasSyslabPermission(), true);
    assert.equal(await bridge.requestSyslabPermission(), true);
    assert.equal(await bridge.requestExalabPermission(), true);
    assert.equal(await bridge.hasAiHostPermission(""), false);

    const seenSession = [];
    const seenPatient = [];
    const unsub1 = bridge.subscribeSessionBroadcast((s, tabId) => seenSession.push({ s, tabId }));
    const unsub2 = bridge.subscribeActivePatientBroadcast((tabId) => seenPatient.push(tabId));
    for (const fn of listeners) {
      fn({ type: clinical.RUNTIME_EVENTS.SESSION_BROADCAST, session: { loggedIn: true }, tabId: 3 });
      fn({ type: clinical.RUNTIME_EVENTS.ACTIVE_PATIENT_BROADCAST, tabId: 4 });
    }
    assert.deepEqual(seenSession, [{ s: { loggedIn: true }, tabId: 3 }]);
    assert.deepEqual(seenPatient, [4]);
    unsub1();
    unsub2();
    assert.equal(listeners.size, 0);

    assert.equal(bridge.getExtensionAssetUrl("/icons/hhr-logo.svg"), "chrome-extension://testid/icons/hhr-logo.svg");
    assert.equal(bridge.getExtensionVersion(), "6.0.0");
    assert.equal(bridge.isSyncStorageAvailable(), true);

    const svgData = await bridge.loadHhrLogoDataUrl();
    assert.ok(svgData.startsWith("data:image/svg+xml;charset=utf-8,"));
    const pngData = await bridge.loadNeutralLogoDataUrl();
    assert.ok(pngData.startsWith("data:image/png;base64,"));
  } finally {
    globalThis.chrome = prevChrome;
    globalThis.fetch = prevFetch;
  }
});
