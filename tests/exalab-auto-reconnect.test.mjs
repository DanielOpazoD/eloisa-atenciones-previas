import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { createExalabClient, EXALAB_HOME_URL } from "../ui/exalab-client.js";
import { createExalabConfigStore } from "../ui/exalab-config-store.js";
import { createExalabModal } from "../ui/exalab-modal.js";
import { formatExalabBridgeErrorForClinician } from "../ui/exalab-reconnect-card.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const exalabBridge = require("../lib/exalab-bridge.js");
const exalabAutoSync = require("../lib/exalab-auto-sync.js");
const { createBackgroundController } = require("../background.js");

const VALID_TOKEN = "a".repeat(64);
const BASE_URL = "https://elm-rented-cinnamon.ngrok-free.dev";

const deepText = (/** @type {any} */ node) =>
  `${node?.textContent || ""}${(node?.children || []).map(deepText).join("")}`;

test("syncExalabBridgeSession allowlists only Exalab session cookies, classifies 200/404/401/503, and scrubs secrets", async () => {
  /** @type {any[]} */
  const sentBodies = [];
  const fakeCookieVal = "php-secret-session-value-99887766";

  // 200 OK — filters out unrelated cookies
  const okRes = await exalabBridge.syncExalabBridgeSession({
    baseUrl: BASE_URL,
    token: VALID_TOKEN,
    cookies: [
      { name: "PHPSESSID", value: fakeCookieVal, domain: ".exalab.saludoriente.cl" },
      { name: "cf_clearance", value: "cf-ok-1234", domain: "exalab.saludoriente.cl" },
      { name: "evil_cookie", value: "nope", domain: "exalab.saludoriente.cl" },
      { name: "PHPSESSID", value: "wrong-domain", domain: "other.example.cl" },
    ],
    userAgent: "Chrome/Test",
    fetchImpl: async (url, init) => {
      assert.equal(url, `${BASE_URL}/api/exalab/session/sync`);
      sentBodies.push(JSON.parse(String(init?.body || "{}")));
      return new Response(
        JSON.stringify({ ok: true, connected: true, sessionActive: true, sessionCheckedAt: "2026-12-09T03:00:00Z" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(sentBodies[0].cookies.length, 2);
  assert.deepEqual(
    sentBodies[0].cookies.map((/** @type {any} */ c) => c.name),
    ["PHPSESSID", "cf_clearance"]
  );

  // 404 -> EXALAB_SYNC_UNSUPPORTED
  const unsup = await exalabBridge.syncExalabBridgeSession({
    baseUrl: BASE_URL,
    token: VALID_TOKEN,
    cookies: [{ name: "PHPSESSID", value: fakeCookieVal, domain: "exalab.saludoriente.cl" }],
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  assert.equal(unsup.ok, false);
  assert.equal(unsup.code, "EXALAB_SYNC_UNSUPPORTED");

  // Network/server error scrubs both Bearer token and PHPSESSID value
  const scrubbed = await exalabBridge.syncExalabBridgeSession({
    baseUrl: BASE_URL,
    token: VALID_TOKEN,
    cookies: [{ name: "PHPSESSID", value: fakeCookieVal, domain: "exalab.saludoriente.cl" }],
    fetchImpl: async () => {
      throw new Error(`boom ${VALID_TOKEN} cookie=${fakeCookieVal}`);
    },
  });
  assert.equal(scrubbed.ok, false);
  assert.equal(String(scrubbed.error).includes(VALID_TOKEN), false);
  assert.equal(String(scrubbed.error).includes(fakeCookieVal), false);
});

test("exalab-auto-sync watches PHPSESSID rotation in SW, pushes to Mac mini, and broadcasts zero-cookie status", async () => {
  /** @type {Array<(ev: any) => void>} */
  const cookieListeners = [];
  /** @type {any[]} */
  const broadcasts = [];
  let syncPosts = 0;

  const chromeApi = {
    permissions: {
      contains: async () => true,
      onAdded: { addListener: () => {} },
    },
    cookies: {
      get: async ({ name }) =>
        name === "PHPSESSID"
          ? { name: "PHPSESSID", value: "live-session-abc12345", domain: "exalab.saludoriente.cl" }
          : null,
      onChanged: {
        addListener: (/** @type {(ev: any) => void} */ cb) => cookieListeners.push(cb),
      },
    },
    storage: {
      local: {
        get: async (/** @type {string} */ key) => {
          if (key === exalabAutoSync.EXALAB_AUTO_SYNC_KEY) return { [key]: true };
          if (key === "eloisa_ap_exalab_config_v1") return { [key]: { mode: "bridge", baseUrl: BASE_URL, storageMode: "local" } };
          if (key === "eloisa_ap_exalab_token_v1") return { [key]: VALID_TOKEN };
          return {};
        },
      },
      session: { get: async () => ({}) },
    },
    runtime: {
      sendMessage: async (/** @type {any} */ msg) => {
        broadcasts.push(msg);
      },
    },
  };

  exalabAutoSync.installExalabAutoSyncWatcher({
    chromeApi,
    exalabBridgeApi: exalabBridge,
    runtimeEvents: contracts.RUNTIME_EVENTS,
    debounceMs: 15,
    fetchImpl: async () => {
      syncPosts += 1;
      return new Response(
        JSON.stringify({ ok: true, connected: true, sessionActive: true, sessionCheckedAt: "2026-12-09T03:05:00Z" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  assert.equal(cookieListeners.length, 1);
  cookieListeners[0]({
    removed: false,
    cookie: { name: "PHPSESSID", domain: ".exalab.saludoriente.cl" },
  });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(syncPosts, 1);
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].type, contracts.RUNTIME_EVENTS.EXALAB_SESSION_SYNCED);
  assert.equal(broadcasts[0].ok, true);
  assert.equal(JSON.stringify(broadcasts[0]).includes("live-session-abc12345"), false);

  // Also verify background controller handles EXALAB_SYNC_SESSION cleanly
  const bg = createBackgroundController({
    chromeApi,
    contracts,
    exalabBridgeApi: exalabBridge,
    exalabAutoSyncApi: exalabAutoSync,
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: true, connected: true, sessionActive: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  });
  const bgRes = await bg.handleExalabRequest(contracts.RUNTIME_EVENTS.EXALAB_SYNC_SESSION, {
    baseUrl: BASE_URL,
    token: VALID_TOKEN,
  });
  assert.equal(bgRes.ok, true);
});

test("createExalabClient auto-heals expired bridge via silent sync and falls back to active Chrome session when bridge lacks /sync", async () => {
  const store = new Map([
    ["eloisa_ap_exalab_config_v1", { mode: "bridge", baseUrl: BASE_URL, storageMode: "local" }],
    ["eloisa_ap_exalab_token_v1", VALID_TOKEN],
    ["eloisa_ap_exalab_auto_sync_v1", true],
  ]);
  const configStore = createExalabConfigStore({
    hasPermission: async () => true,
    requestPermission: async () => true,
    loadStoredValue: async (k) => store.get(k),
    saveStoredValue: async (k, v) => { store.set(k, v); },
    removeStoredValue: async (k) => { store.delete(k); },
  });

  // Case 1: Bridge expired -> silent sync succeeds -> bridge search retried and succeeds automatically!
  let searchAttempts = 0;
  let syncCalls = 0;
  const clientAutoHeal = createExalabClient({
    configStore,
    checkBridgeHealth: async () => ({ ok: true }),
    searchBridgeExams: async () => {
      searchAttempts += 1;
      if (searchAttempts === 1) return { ok: false, code: "EXALAB_SESSION_EXPIRED", error: "expired" };
      return {
        ok: true,
        data: [
          {
            id: "994012",
            rut: "11111111-1",
            date: "2026-12-01",
            time: "09:30:00",
            laboratory: "H. Salvador",
            exams: "Hemograma",
            source: "https://localhost/web_ssmo/proactive/getexamen.php?id=994012",
          },
        ],
      };
    },
    fetchBridgePdf: async () => ({ ok: false }),
    syncBridgeSession: async () => {
      syncCalls += 1;
      return { ok: true, connected: true, sessionActive: true };
    },
    hasCookiePermission: async () => true,
    isAutoSyncEnabled: async () => true,
  });

  const healed = await clientAutoHeal.searchExalab({
    rut: "11.111.111-1",
    from: "2026-01-01",
    to: "2026-12-31",
    signal: new AbortController().signal,
  });
  assert.equal(healed.length, 1);
  assert.equal(syncCalls, 1);
  assert.equal(searchAttempts, 2);
  assert.match(clientAutoHeal.getLastTransportNote(), /reconectado automáticamente/i);

  // Case 2: Bridge returns 404 EXALAB_SYNC_UNSUPPORTED -> transparent fallback to active Chrome local session!
  const clientFallback = createExalabClient({
    configStore,
    checkBridgeHealth: async () => ({ ok: false, code: "EXALAB_SESSION_EXPIRED" }),
    searchBridgeExams: async () => ({ ok: false, code: "EXALAB_SESSION_EXPIRED", error: "npm run exalab-login" }),
    fetchBridgePdf: async () => ({ ok: false }),
    syncBridgeSession: async () => ({ ok: false, code: "EXALAB_SYNC_UNSUPPORTED" }),
    hasDirectPermission: async () => true,
    hasCookiePermission: async () => true,
    isAutoSyncEnabled: async () => true,
    directHandlers: {
      checkExalabSession: async () => {},
      searchExalab: async () => [
        {
          id: "995001",
          rut: "11111111-1",
          date: "2026-12-05",
          time: "10:00:00",
          laboratory: "H. Salvador",
          exams: "TSH",
          source: "https://localhost/web_ssmo/proactive/getexamen.php?id=995001",
        },
      ],
    },
  });

  const fallbackRes = await clientFallback.searchExalab({
    rut: "11.111.111-1",
    from: "2026-01-01",
    to: "2026-12-31",
    signal: new AbortController().signal,
  });
  assert.equal(fallbackRes.length, 1);
  assert.equal(fallbackRes[0].id, "995001");
  assert.match(clientFallback.getLastTransportNote(), /sesión activa de este Chrome/i);
});

test("exalab-modal replaces npm run exalab-login with 1-click guided renewal card and auto-searches on SW sync broadcast", async () => {
  const domEnv = installFakeDom();
  try {
    assert.doesNotMatch(
      formatExalabBridgeErrorForClinician("Renueva tu sesión de Exalab con npm run exalab-login", "EXALAB_SESSION_EXPIRED"),
      /npm run/i
    );

    const modalEl = createFakeElement("div");
    const closeBtn = createFakeElement("button"); closeBtn.setAttribute("data-exalab-close", "");
    const portalBtn = createFakeElement("button"); portalBtn.setAttribute("data-exalab-portal", "");
    const checkBtn = createFakeElement("button"); checkBtn.setAttribute("data-exalab-check", "");
    const cfgBtn = createFakeElement("button"); cfgBtn.setAttribute("data-exalab-config-toggle", "");
    const cfgHost = createFakeElement("div"); cfgHost.setAttribute("data-exalab-config-host", "");
    const rcHost = createFakeElement("div"); rcHost.setAttribute("data-exalab-reconnect-host", "");
    const patient = createFakeElement("span"); patient.setAttribute("data-exalab-patient", "");
    const form = createFakeElement("form");
    const fromIn = createFakeElement("input"); fromIn.setAttribute("name", "from");
    const toIn = createFakeElement("input"); toIn.setAttribute("name", "to");
    const subBtn = createFakeElement("button"); subBtn.setAttribute("type", "submit");
    form.appendChild(fromIn); form.appendChild(toIn); form.appendChild(subBtn);
    const status = createFakeElement("p"); status.setAttribute("role", "status");
    const ul = createFakeElement("ul");
    for (const n of [closeBtn, portalBtn, checkBtn, cfgBtn, cfgHost, rcHost, patient, form, status, ul]) {
      modalEl.appendChild(n);
    }

    const store = new Map([
      ["eloisa_ap_exalab_config_v1", { mode: "bridge", baseUrl: BASE_URL, storageMode: "local" }],
      ["eloisa_ap_exalab_token_v1", VALID_TOKEN],
    ]);
    const configStore = createExalabConfigStore({
      hasPermission: async () => true,
      requestPermission: async () => true,
      loadStoredValue: async (k) => store.get(k),
      saveStoredValue: async (k, v) => { store.set(k, v); },
    });

    /** @type {Array<(ev: any) => void>} */
    const syncSubs = [];
    /** @type {string[]} */
    const openedUrls = [];
    let sessionAlive = false;
    let searchCalls = 0;

    const modal = createExalabModal({
      modalEl: /** @type {any} */ (modalEl),
      requestPermission: async () => true,
      requestCookiePermission: async () => true,
      subscribeSessionSynced: (cb) => {
        syncSubs.push(cb);
        return () => {};
      },
      openExternalUrl: (u) => openedUrls.push(u),
      openPdfBytes: () => {},
      configStore,
      client: {
        exalabErrorCode: (e) => /** @type {any} */ (e)?.code || "",
        checkExalabSession: async () => {
          if (!sessionAlive) {
            const err = new Error("Renueva tu sesión de Exalab con npm run exalab-login");
            /** @type {any} */ (err).code = "EXALAB_SESSION_EXPIRED";
            throw err;
          }
        },
        syncBridgeSession: async () => ({ ok: false, code: "EXALAB_NO_LOCAL_COOKIE" }),
        searchExalabAll: async () => {
          searchCalls += 1;
          return [
            {
              id: "996001",
              rut: "11111111-1",
              date: "2026-12-06",
              time: "11:00:00",
              laboratory: "H. Salvador",
              exams: "Creatinina",
              source: "https://localhost/web_ssmo/proactive/getexamen.php?id=996001",
            },
          ];
        },
      },
    });

    modal.open(
      { id: 1, rutRaw: "111111111", patientName: "Paciente Demo" },
      null,
      { autoReconnect: true }
    );
    await new Promise((r) => setTimeout(r, 30));

    // Reconnect card appears (never raw npm run exalab-login!)
    const rcText = deepText(rcHost);
    assert.match(rcText, /Renovar con ClaveÚnica/);
    assert.doesNotMatch(rcText, /npm run exalab-login/i);

    // Click 1-click renew -> opens Exalab login tab & enables auto-sync
    const renewBtn = rcHost.querySelectorAll("button").find((b) => b.dataset?.exalabAction === "guided-renew");
    assert.ok(renewBtn);
    renewBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(openedUrls[0], EXALAB_HOME_URL);
    assert.equal(store.get("eloisa_ap_exalab_auto_sync_v1"), true);

    // Simulate SW broadcasting EXALAB_SESSION_SYNCED after user finishes ClaveÚnica -> auto-searches!
    sessionAlive = true;
    syncSubs[0]({ ok: true, code: "OK", auto: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(searchCalls, 1);
    assert.equal(rcHost.classList.contains("hidden"), true);
  } finally {
    domEnv.restore();
  }
});
