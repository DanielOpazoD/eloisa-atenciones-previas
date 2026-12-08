import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { EXALAB_ORIGIN_PATTERN } from "../ui/exalab-client.js";
import { DEFAULT_SYSLAB_ORIGIN_PATTERN } from "../lib/clinical/syslab.js";
import { createStore } from "../ui/store.js";
import { createPatientExtrasManager } from "../ui/patient-extras.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";
import { buildExtensionHealthReport, createNetTelemetry } from "../ui/health-status.js";
import { createEncryptedVault } from "../ui/encrypted-vault.js";
import { createMemoryVaultBackend } from "./helpers/memory-vault-backend.mjs";
import {
  resolvePrintableOrderPatient,
  applyOrderFeedback,
  buildOrderModalTopbar,
} from "../ui/order-patient-card.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");
const inPageDom = require("../inpage/dom.js");

test("createPatientExtrasManager coalesces in-flight fetches, guards against post-logout races, and opens SAS attachments", async () => {
  let loggedIn = true;
  let sessionLostCalls = 0;
  let bridgeCalls = 0;
  let resolveFetch = null;
  const openedUrls = [];
  const toasts = [];
  let updates = 0;

  const extras = createPatientExtrasManager({
    LruCache,
    clinical,
    callBridge: (payload) => {
      if (payload.action === clinical.ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS) {
        bridgeCalls += 1;
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      }
      if (payload.action === clinical.ACTIONS.RESOLVE_ATTACHMENT_URL) {
        return Promise.resolve({
          ok: true,
          url: "https://storage.example.blob.core.windows.net/docs/78001/informe.pdf?sig=ok",
        });
      }
      return Promise.resolve({ ok: false });
    },
    openUrl: (u) => openedUrls.push(u),
    getSession: () => (loggedIn ? { loggedIn: true, nodeId: 5576 } : null),
    onSessionLost: () => {
      sessionLostCalls += 1;
    },
    onUpdated: () => {
      updates += 1;
    },
    showToast: (m) => toasts.push(m),
  });

  const att = { id: 901, idUsuario: 78001, rutRaw: "111111111" };

  // 1. Concurrent calls coalesce into a single bridge request
  const p1 = extras.load(att);
  const p2 = extras.load(att);
  assert.equal(bridgeCalls, 1);
  assert.equal(extras.isLoading(att), true);

  resolveFetch({
    ok: true,
    idUsuario: 78001,
    userAps: { InstitucionPrevisional: { Nombre: "Fonasa" }, ConvenioPrevisional: { Nombre: "Fonasa B" } },
    attachments: [],
    farmacosEnUso: [
      {
        Id: 10,
        IdReceta: 55,
        FechaReceta: "20261101 090000",
        Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
      },
    ],
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1, r2);
  assert.equal(r1.profile.fonasaLevel, "B");
  assert.equal(r1.farmacosEnUso.length, 1);
  assert.equal(extras.isLoading(att), false);
  assert.equal(extras.getCached(att).profile.fonasaLevel, "B");
  assert.ok(updates >= 2);

  // 2. Subsequent load hits RAM cache with 0 bridge calls
  const r3 = await extras.load(att);
  assert.equal(bridgeCalls, 1);
  assert.equal(r3, r1);

  // 3. Epoch guard ignores stale response resolving after clear() (logout race)
  const att2 = { id: 902, idUsuario: 78002, rutRaw: "222222222" };
  const stalePromise = extras.load(att2);
  assert.equal(bridgeCalls, 2);
  extras.clear();
  resolveFetch({
    ok: true,
    idUsuario: 78002,
    userAps: { InstitucionPrevisional: { Nombre: "Fonasa" }, ConvenioPrevisional: { Nombre: "Fonasa D" } },
    attachments: [],
    farmacosEnUso: [],
  });
  const staleResult = await stalePromise;
  assert.equal(staleResult, null);
  assert.equal(extras.getCached(att2), null);

  // 4. openAttachment opens active doc and skips restricted doc
  const opened = await extras.openAttachment(
    { idUsuario: 78001, idNodo: 5576, pathAzure: "docs/informe.pdf", fileName: "informe.pdf", restricted: false },
    0
  );
  assert.equal(opened, true);
  assert.equal(openedUrls.length, 1);
  assert.equal(
    await extras.openAttachment({ pathAzure: "docs/priv.pdf", restricted: true }),
    false
  );
  assert.equal(sessionLostCalls, 0);
  loggedIn = false;
  assert.equal(await extras.load(att), null);
});

test("buildSidePanelCommands and store.togglePrivacyMode expose consistent commands across modes", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.setSession({ loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" });

  assert.equal(store.state.privacyMode, false);
  store.togglePrivacyMode();
  assert.equal(store.state.privacyMode, true);
  // Privacy mode stays ephemeral (never serialized into synced preferences)
  assert.equal("privacyMode" in store.serializePreferences(), false);

  const triggered = [];
  const actions = {
    openSummary: () => triggered.push("summary"),
    clinicalAction: (_att, a) => triggered.push(`action:${a}`),
    openRxText: () => triggered.push("rx"),
    openFullHistory: () => triggered.push("history"),
    printOption: (_att, m) => triggered.push(`print:${m}`),
    copyRut: (r) => triggered.push(`rut:${r}`),
    toggleTimeline: () => triggered.push("timeline"),
    backToMine: () => triggered.push("back"),
    toggleOpenOnly: () => triggered.push("openOnly"),
    toggleFollowPatient: () => triggered.push("follow"),
    focusSearch: () => triggered.push("search"),
    togglePrivacyMode: () => triggered.push("privacy"),
    toggleExpand: () => triggered.push("expand"),
    toggleFilters: () => triggered.push("filters"),
    refresh: () => triggered.push("refresh"),
  };

  const att = clinical.normalizeAttention({
    Id: 930001,
    IdCita: 830001,
    IdUsuarioAps: 78001,
    EstadoAtencion: 1,
    Fecha: "20261204 090000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba",
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Test", Instrumento: "Médico" }],
    Prescripciones: [{ Id: 1, Descripcion: "Losartán 50 mg: 1 comp/d" }],
  });

  const cmds = buildSidePanelCommands({
    state: store.state,
    activeAttention: att,
    openCount: 2,
    clinical,
    actions,
  });

  const ids = cmds.map((c) => c.id);
  assert.ok(ids.includes("patient-summary"));
  assert.ok(ids.includes("rx-text"));
  assert.ok(ids.includes("edit-anamnesis"));
  assert.ok(ids.includes("toggle-open-only"));
  assert.ok(ids.includes("toggle-follow-patient"));
  assert.ok(ids.includes("toggle-privacy"));

  const privacyCmd = cmds.find((c) => c.id === "toggle-privacy");
  assert.equal(privacyCmd.title, "Desactivar modo privacidad");
  privacyCmd.run();
  cmds.find((c) => c.id === "toggle-open-only").run();
  assert.deepEqual(triggered, ["privacy", "openOnly"]);
});

test("inpage/dom.js auto-tears down shared MutationObserver and registered controllers on MV3 context invalidation", () => {
  const mockChrome = { runtime: { id: "active-ext-id" } };
  assert.equal(inPageDom.isExtensionContextInvalidated(mockChrome), false);
  assert.equal(inPageDom.isExtensionContextInvalidated(null), false);

  let triggerMutation = null;
  let disconnectCount = 0;
  class FakeObserver {
    constructor(cb) {
      triggerMutation = cb;
    }
    observe() {}
    disconnect() {
      disconnectCount += 1;
    }
  }

  const fakeDoc = { body: {} };
  const fakeWin = { MutationObserver: FakeObserver };
  let syncCalls = 0;
  let stopA = 0;
  let stopB = 0;

  inPageDom.registerContextTeardown(() => {
    stopA += 1;
  });
  inPageDom.registerContextTeardown(() => {
    stopB += 1;
  });
  inPageDom.registerDomSync(
    fakeDoc,
    fakeWin,
    () => {
      syncCalls += 1;
    },
    { debounceMs: 0, chromeApi: mockChrome }
  );

  assert.equal(inPageDom.getActiveDomObserverCount(fakeDoc), 1);

  // Simulate MV3 extension reload: chrome.runtime.id becomes undefined
  mockChrome.runtime.id = undefined;
  assert.equal(inPageDom.isExtensionContextInvalidated(mockChrome), true);

  // Next DOM mutation triggers automatic cleanup instead of zombie callback execution
  triggerMutation();
  assert.equal(disconnectCount, 1);
  assert.equal(inPageDom.getActiveDomObserverCount(fakeDoc), 0);
  assert.equal(stopA, 1);
  assert.equal(stopB, 1);
  assert.equal(syncCalls, 0);

  // Idempotent on repeat teardown call
  inPageDom.teardownInvalidatedContext(fakeDoc);
  assert.equal(stopA, 1);
  assert.equal(stopB, 1);
});

test("shared order helpers resolve printable patient, update feedback, and wire topbar actions", () => {
  const env = installFakeDom();
  try {
    assert.deepEqual(
      resolvePrintableOrderPatient({
        draft: { name: "  Ana Prueba  ", run: "11.111.111-1", ficha: "" },
        blankMode: false,
        fields: ["name", "run", "ficha"],
        cleanText: clinical.cleanText,
      }),
      { name: "Ana Prueba", run: "11.111.111-1", ficha: "" }
    );
    assert.deepEqual(
      resolvePrintableOrderPatient({
        draft: { name: "Ana Prueba" },
        blankMode: true,
        fields: ["name", "run"],
        cleanText: clinical.cleanText,
      }),
      { name: "", run: "" }
    );
    assert.equal(
      resolvePrintableOrderPatient({
        draft: { name: "   ", run: "" },
        blankMode: false,
        fields: ["name", "run"],
        cleanText: clinical.cleanText,
      }),
      null
    );

    const fb = createFakeElement("div");
    fb.classList.add("hidden");
    applyOrderFeedback(fb, "Error de prueba", true);
    assert.equal(fb.textContent, "Error de prueba");
    assert.equal(fb.classList.contains("hidden"), false);
    assert.equal(fb.classList.contains("is-error"), true);
    applyOrderFeedback(fb, "", false);
    assert.equal(fb.classList.contains("hidden"), true);
    assert.equal(fb.classList.contains("is-error"), false);

    const clicks = [];
    const { topbar, previewBtn, printBtn } = buildOrderModalTopbar({
      icon: "flask",
      title: "Orden de prueba",
      backAriaLabel: "Volver",
      headerPatient: createFakeElement("span"),
      previewTitle: "Vista previa",
      printTitle: "Imprimir",
      onClose: () => clicks.push("close"),
      onPreview: () => clicks.push("preview"),
      onPrint: () => clicks.push("print"),
    });
    assert.ok(topbar);
    previewBtn.click();
    printBtn.click();
    topbar.querySelector(".back-nav-btn").click();
    assert.deepEqual(clicks, ["preview", "print", "close"]);
  } finally {
    env.restore();
  }
});

test("buildExtensionHealthReport and encryptedVault.getStats produce strictly zero-PHI diagnostics and wire into Ctrl/Cmd+K", async () => {
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({
    backend,
    now: () => Date.parse("2026-12-05T12:00:00Z"),
  });
  const session = { loggedIn: true, nodeId: 5576, fnpId: 101, professionalName: "Dr. Secreto" };
  await vault.ensureClinicianScope(session);
  await vault.putClosedEncounter(
    session,
    {
      id: 9501,
      idCita: 19501,
      idUsuario: 777,
      fechaRaw: "20261201 100000",
      fechaTs: Date.parse("2026-12-01T10:00:00Z"),
      estadoAtencion: 2,
      isScheduledOnly: false,
      enmendaciones: [],
      fechaPostCierre: "",
      flags: { abierta: false, enmendada: false, esIntegracion: false, esVacuna: false },
    },
    { detail: { IdAtencion: 9501 }, idUsuario: 777 }
  );

  const stats = await vault.getStats();
  assert.equal(stats.available, true);
  assert.equal(stats.scopeActive, true);
  assert.equal(stats.entries, 1);

  const tel = createNetTelemetry({ now: () => Date.parse("2026-12-05T15:04:05Z") });
  for (const ms of [120, 180, 210, 240, 260, 310, 420, 500, 620, 950]) {
    tel.record({ service: "eloisa", op: "FETCH_MY_ATTENTIONS", ok: true, durationMs: ms, status: 200 });
  }
  tel.record({ service: "eloisa", op: "FETCH_MY_ATTENTIONS", ok: false, durationMs: 50, code: "ABORTED" });
  tel.record({
    service: "syslab",
    op: "SEARCH",
    ok: false,
    durationMs: 1200,
    status: 503,
    code: "SYSLAB_ERROR",
  });
  tel.record({
    service: "unknown-host.evil",
    op: "weird op/123",
    ok: false,
    durationMs: 300,
    status: 999,
    code: "BAD_CODE",
  });
  const snap = tel.getSnapshot();
  assert.equal(snap.totalCalls, 12, "ABORTED must not count as a call/error");
  assert.equal(snap.totalErrors, 2);
  assert.equal(snap.p50Ms, 300);
  assert.equal(snap.p95Ms, 1200);
  assert.equal(snap.services.other.calls, 1, "Unrecognized services collapse to allowlisted 'other'");
  assert.equal(snap.recentErrors[1].status, 0, "Out-of-range HTTP status clamped to 0");

  const report = buildExtensionHealthReport({
    version: "4.9.0",
    connected: true,
    nodeId: 5576,
    loadedCount: 42,
    openCount: 2,
    datePresetDays: 30,
    vaultStats: stats,
    syncAvailable: true,
    followActivePatient: true,
    privacyMode: false,
    connections: { syslab: "Mac mini OK", exalab: "Mac mini OK", mmrad: "Permiso OK" },
    telemetry: snap,
  });

  assert.equal(report.text.includes("Versión: v4.9.0"), true);
  assert.equal(report.text.includes("Conectada (Nodo #5576)"), true);
  assert.equal(report.text.includes("42 (2 abiertas)"), true);
  assert.equal(report.text.includes("Activa (1 cerradas cifradas)"), true);
  assert.equal(report.text.includes("Sincronización de preferencias: Disponible"), true);
  assert.equal(report.text.includes("Seguir paciente=Sí"), true);
  assert.equal(report.text.includes("Integraciones: SYSLAB=Mac mini OK · Exalab=Mac mini OK · MMRAD=Permiso OK"), true);
  assert.equal(report.text.includes("Red (RAM): 12 llamadas · p50 300 ms · p95 1200 ms · errores 2"), true);
  assert.equal(report.text.includes("syslab/SEARCH SYSLAB_ERROR HTTP 503 (1200 ms)"), true);
  assert.equal(report.text.includes("unknown-host.evil"), false);
  assert.equal(report.text.includes("Dr. Secreto"), false);
  assert.equal(report.toast.includes("v4.9.0"), true);
  assert.equal(report.toast.includes("Bóveda: 1"), true);

  tel.clear();
  assert.equal(tel.getSnapshot().totalCalls, 0);

  // Command palette exposes health-status, theme, and density when callbacks are provided
  let healthTriggered = 0;
  let themeTriggered = 0;
  let densityTriggered = 0;
  const cmds = buildSidePanelCommands({
    state: {
      mode: "mine",
      session,
      followActivePatient: true,
      privacyMode: false,
      theme: "dark",
      density: "comfortable",
      readerExpanded: false,
      openOnlyFilter: false,
    },
    activeAttention: null,
    openCount: 0,
    clinical,
    actions: {
      openSummary: () => {},
      clinicalAction: () => {},
      openRxText: () => {},
      openFullHistory: () => {},
      printOption: () => {},
      copyRut: () => {},
      toggleTimeline: () => {},
      backToMine: () => {},
      toggleOpenOnly: () => {},
      toggleFollowPatient: () => {},
      focusSearch: () => {},
      togglePrivacyMode: () => {},
      cycleTheme: () => {
        themeTriggered += 1;
      },
      toggleDensity: () => {
        densityTriggered += 1;
      },
      toggleExpand: () => {},
      toggleFilters: () => {},
      refresh: () => {},
      showHealthStatus: () => {
        healthTriggered += 1;
      },
    },
  });
  const healthCmd = cmds.find((c) => c.id === "health-status");
  assert.ok(healthCmd);
  healthCmd.run();
  assert.equal(healthTriggered, 1);

  const themeCmd = cmds.find((c) => c.id === "cycle-theme");
  const densityCmd = cmds.find((c) => c.id === "toggle-density");
  assert.ok(themeCmd && themeCmd.title.includes("Oscuro"));
  assert.ok(densityCmd && densityCmd.title.includes("Compacta"));
  themeCmd.run();
  densityCmd.run();
  assert.equal(themeTriggered, 1);
  assert.equal(densityTriggered, 1);
});

test("manifest optional_host_permissions covers AI, MMRAD, Exalab, and rotated ngrok SYSLAB origins, and sidepanel wiring matches sidepanel.html", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const html = fs.readFileSync(new URL("../sidepanel.html", import.meta.url), "utf8");
  const sidepanelSrc = fs.readFileSync(new URL("../sidepanel.js", import.meta.url), "utf8");

  const optionalPatterns = manifest.optional_host_permissions || [];
  const matchesPattern = (pattern, originUrl) => {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`).test(originUrl);
  };
  const isCovered = (originUrl) => optionalPatterns.some((p) => matchesPattern(p, originUrl));

  const AiProviders = require("../lib/ai/providers.js");
  const Mmrad = require("../lib/mmrad.js");
  for (const prov of AiProviders.AI_PROVIDER_LIST) {
    assert.ok(isCovered(prov.originPattern), `AI provider ${prov.id} must be covered by optional_host_permissions`);
  }
  assert.ok(isCovered(Mmrad.MMRAD_ORIGIN_PATTERN), "MMRAD origin must be covered");
  assert.ok(isCovered(EXALAB_ORIGIN_PATTERN), "Exalab origin must be covered");
  assert.ok(isCovered(DEFAULT_SYSLAB_ORIGIN_PATTERN), "Default SYSLAB ngrok origin must be covered");
  assert.ok(
    isCovered("https://rotated-tunnel-example.ngrok-free.dev/*"),
    "Rotated ngrok-free.dev subdomains must be covered without manifest edits"
  );

  // Every $("id") referenced in sidepanel.js must exist in sidepanel.html
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missingIds = [...sidepanelSrc.matchAll(/\$\("([^"]+)"\)/g)]
    .map((m) => m[1])
    .filter((id) => !htmlIds.has(id));
  assert.deepEqual(missingIds, []);

  // Every Side Panel stylesheet in styles/ must be loaded in parallel via <link> in sidepanel.html
  const linkedSheets = new Set([...html.matchAll(/<link\s+rel="stylesheet"\s+href="styles\/([^"]+)"\s*\/?>/g)].map((m) => m[1]));
  const diskSheets = fs.readdirSync(new URL("../styles/", import.meta.url)).filter((n) => n.endsWith(".css")).sort();
  assert.deepEqual([...linkedSheets].sort(), diskSheets, "All styles/*.css files must be linked in sidepanel.html");

  // Every clinical action key must be wired in the modal registry (sidepanel.js or ui/modal-registry.js)
  const modalRegistryPath = new URL("../ui/modal-registry.js", import.meta.url);
  const registrySrc = fs.existsSync(modalRegistryPath)
    ? fs.readFileSync(modalRegistryPath, "utf8")
    : sidepanelSrc;
  const requiredActions = [
    "lab",
    "imaging",
    "generate-document",
    "mmrad",
    "syslab",
    "exalab",
    "ai",
    "edit-anamnesis",
  ];
  for (const action of requiredActions) {
    assert.ok(
      registrySrc.includes(`"${action}":`) || registrySrc.includes(`${action}:`),
      `Clinical action "${action}" must be wired into modal registry`
    );
  }
});

test("CSS dark/auto tokens stay in exact parity and Side Panel stylesheets avoid hardcoded hex colors", () => {
  const tokensCss = fs.readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
  const extractVars = (block) => {
    const map = new Map();
    for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      map.set(m[1], m[2].trim());
    }
    return map;
  };

  const darkBlock = tokensCss.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/);
  const autoBlock = tokensCss.match(
    /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\[data-theme="auto"\]\s*\{([^}]+)\}/
  );
  assert.ok(darkBlock && autoBlock, "Both dark and auto-dark token blocks must exist");

  const darkVars = extractVars(darkBlock[1]);
  const autoVars = extractVars(autoBlock[1]);
  assert.deepEqual([...darkVars.keys()].sort(), [...autoVars.keys()].sort());
  for (const [k, v] of darkVars.entries()) {
    assert.equal(autoVars.get(k), v, `Token ${k} must match between data-theme=dark and auto-dark`);
  }

  // Zero hardcoded hex colors across ALL tokenized Side Panel stylesheets (auto-discovered so
  // new CSS files cannot silently bypass the guard; tokens.css defines tokens and
  // document-generator.css / orders.css style white printable paper surfaces).
  const paperOrTokenSheets = new Set(["tokens.css", "document-generator.css", "orders.css"]);
  const strictZeroHexSheets = fs
    .readdirSync(new URL("../styles/", import.meta.url))
    .filter((name) => name.endsWith(".css") && !paperOrTokenSheets.has(name))
    .sort()
    .map((name) => `../styles/${name}`);
  assert.ok(strictZeroHexSheets.length >= 14, "Scanner must cover all tokenized Side Panel CSS files");
  for (const rel of strictZeroHexSheets) {
    const css = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    const hexHits = css.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    assert.deepEqual(hexHits, [], `${rel} must use semantic CSS tokens instead of hardcoded hexes`);
  }
});
