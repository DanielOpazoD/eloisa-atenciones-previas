import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const AiProviders = require("../lib/ai/providers.js");
const {
  rankCandidateTabs,
  createBackgroundController,
  INPAGE_CSS_FILES,
  INPAGE_SCRIPT_FILES,
} = require("../background.js");

test("rankCandidateTabs prioritizes focused active /main tab cleanly", () => {
  const ranked = rankCandidateTabs(
    [
      { id: 1, windowId: 20, active: true, url: "https://clinicohangaroa.eloisa.cl/login", lastAccessed: 900 },
      { id: 2, windowId: 10, active: false, url: "https://clinicohangaroa.eloisa.cl/main", lastAccessed: 800 },
      { id: 3, windowId: 10, active: true, url: "https://clinicohangaroa.eloisa.cl/main", lastAccessed: 500 },
      { id: 4, windowId: 10, active: false, url: "https://clinicohangaroa.eloisa.cl/main", lastAccessed: 950 },
    ],
    10
  );

  assert.deepEqual(
    ranked.map((t) => t.id),
    [3, 4, 2, 1]
  );
});

test("handleBridgeCall returns NO_ELOISA_TAB when no Eloísa tabs are open", async () => {
  const ctrl = createBackgroundController({
    contracts: Contracts,
    delay: async () => {},
    chromeApi: {
      tabs: { query: async () => [] },
      windows: { getLastFocused: async () => ({ id: 1 }) },
    },
  });

  const res = await ctrl.handleBridgeCall({ action: Contracts.ACTIONS.GET_SESSION });
  assert.equal(res.ok, false);
  assert.equal(res.code, Contracts.ERROR_CODES.NO_ELOISA_TAB);
});

test("handleBridgeCall auto-injects contracts + content.js when receiving end does not exist", async () => {
  const injectedScripts = [];
  const injectedCss = [];
  let sendCount = 0;

  const ctrl = createBackgroundController({
    contracts: Contracts,
    delay: async () => {},
    chromeApi: {
      tabs: {
        query: async () => [
          { id: 42, windowId: 1, active: true, url: "https://clinicohangaroa.eloisa.cl/main" },
        ],
        sendMessage: async (tabId, payload) => {
          sendCount += 1;
          if (sendCount === 1) {
            throw new Error("Could not establish connection. Receiving end does not exist.");
          }
          return { ok: true, echoed: payload.action, fromTab: tabId };
        },
      },
      windows: { getLastFocused: async () => ({ id: 1 }) },
      scripting: {
        insertCSS: async (opts) => injectedCss.push(opts),
        executeScript: async (opts) => injectedScripts.push(opts),
      },
    },
  });

  const res = await ctrl.handleBridgeCall({ action: Contracts.ACTIONS.PING });
  assert.equal(res.ok, true);
  assert.equal(res.tabId, 42);
  assert.equal(sendCount, 2);
  assert.deepEqual(injectedCss[0].files, [...INPAGE_CSS_FILES]);
  assert.deepEqual(injectedScripts[0].files, [...INPAGE_SCRIPT_FILES]);
});

test("handleBridgeCall tries next tab only on NOT_LOGGED_IN, not on SESSION_EXPIRED", async () => {
  const triedTabs = [];
  const ctrl = createBackgroundController({
    contracts: Contracts,
    delay: async () => {},
    chromeApi: {
      tabs: {
        query: async () => [
          { id: 1, windowId: 1, active: true, url: "https://clinicohangaroa.eloisa.cl/main?tab=1" },
          { id: 2, windowId: 1, active: false, url: "https://clinicohangaroa.eloisa.cl/main?tab=2" },
        ],
        sendMessage: async (tabId) => {
          triedTabs.push(tabId);
          if (tabId === 1) {
            return { ok: false, code: Contracts.ERROR_CODES.NOT_LOGGED_IN };
          }
          return { ok: true, session: { loggedIn: true } };
        },
      },
      windows: { getLastFocused: async () => ({ id: 1 }) },
    },
  });

  const okRes = await ctrl.handleBridgeCall({ action: Contracts.ACTIONS.GET_SESSION });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.tabId, 2);
  assert.deepEqual(triedTabs, [1, 2]);

  // Now verify SESSION_EXPIRED stops immediately without falling through
  const expiredTried = [];
  const ctrl2 = createBackgroundController({
    contracts: Contracts,
    delay: async () => {},
    chromeApi: {
      tabs: {
        query: async () => [
          { id: 1, windowId: 1, active: true, url: "https://clinicohangaroa.eloisa.cl/main" },
          { id: 2, windowId: 1, active: false, url: "https://clinicohangaroa.eloisa.cl/main" },
        ],
        sendMessage: async (tabId) => {
          expiredTried.push(tabId);
          return { ok: false, code: Contracts.ERROR_CODES.SESSION_EXPIRED };
        },
      },
      windows: { getLastFocused: async () => ({ id: 1 }) },
    },
  });

  const expRes = await ctrl2.handleBridgeCall({ action: Contracts.ACTIONS.FETCH_MY_ATTENTIONS });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.code, Contracts.ERROR_CODES.SESSION_EXPIRED);
  assert.deepEqual(expiredTried, [1]);
});

test("onMessage purges session RAM cache on logout SESSION_CHANGED even when side panel is closed", () => {
  let cleared = 0;
  const broadcasts = [];
  const ctrl = createBackgroundController({
    contracts: Contracts,
    chromeApi: {
      storage: {
        session: {
          clear: async () => {
            cleared += 1;
          },
        },
      },
      runtime: {
        sendMessage: async (msg) => {
          broadcasts.push(msg);
          throw new Error("Side panel closed");
        },
      },
    },
  });

  // Logged-in broadcast should NOT clear cache
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: true, fnpId: 10 } },
    { tab: { id: 5 } },
    () => {}
  );
  assert.equal(cleared, 0);

  // Logout broadcast MUST immediately purge session RAM cache
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } },
    { tab: { id: 5 } },
    () => {}
  );
  assert.equal(cleared, 1);
  assert.equal(broadcasts.length, 2);
});

test("handleBridgeCall(GET_SESSION) continues past non-logged-in tabs and rankCandidateTabs penalizes /login and discarded tabs", async () => {
  const ranked = rankCandidateTabs(
    [
      { id: 1, windowId: 10, active: true, discarded: true, url: "https://clinicohangaroa.eloisa.cl/main", lastAccessed: 999 },
      { id: 2, windowId: 10, active: true, discarded: false, url: "https://clinicohangaroa.eloisa.cl/login", lastAccessed: 950 },
      { id: 3, windowId: 10, active: false, discarded: false, url: "https://clinicohangaroa.eloisa.cl/main", lastAccessed: 900 },
    ],
    10
  );
  // Live /main beats both active /login and discarded /main; discarded tab is strictly last
  assert.deepEqual(
    ranked.map((t) => t.id),
    [3, 2, 1]
  );

  // Even when /login is queried first (e.g. non-/main URL without /login penalty), GET_SESSION falls through
  const tried = [];
  const ctrl = createBackgroundController({
    contracts: Contracts,
    delay: async () => {},
    chromeApi: {
      tabs: {
        query: async () => [
          { id: 10, windowId: 1, active: true, url: "https://clinicohangaroa.eloisa.cl/main?empty" },
          { id: 11, windowId: 1, active: false, url: "https://clinicohangaroa.eloisa.cl/main" },
        ],
        sendMessage: async (tabId) => {
          tried.push(tabId);
          if (tabId === 10) {
            return { ok: true, session: { loggedIn: false, url: "https://clinicohangaroa.eloisa.cl/main?empty" } };
          }
          return { ok: true, session: { loggedIn: true, nodeId: 5576, fnpId: 100001 } };
        },
      },
      windows: { getLastFocused: async () => ({ id: 1 }) },
    },
  });

  const res = await ctrl.handleBridgeCall({ action: Contracts.ACTIONS.GET_SESSION });
  assert.equal(res.ok, true);
  assert.equal(res.session.loggedIn, true);
  assert.equal(res.tabId, 11);
  assert.deepEqual(tried, [10, 11]);
});

test("handleAiRequest enforces optional_host_permissions, blocks raw PHI, and dispatches directly from service worker", async () => {
  let fetchCount = 0;
  const fakeFetch = async () => {
    fetchCount += 1;
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          model: "claude-sonnet-4-5",
          content: [{ type: "text", text: "Resumen seguro generado." }],
          usage: { input_tokens: 100, output_tokens: 40 },
        }),
    };
  };

  let permissionGranted = false;
  const ctrl = createBackgroundController({
    contracts: Contracts,
    aiProviders: AiProviders,
    fetchImpl: fakeFetch,
    chromeApi: {
      permissions: {
        contains: async () => permissionGranted,
      },
    },
  });

  // 1. Permission not yet granted -> AI_PERMISSION_DENIED without calling fetch
  const denied = await ctrl.handleAiRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-1234",
    model: "claude-sonnet-4-5",
    systemPrompt: "Sys",
    userPrompt: "Paciente 52 años con HTA.",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.AI_PERMISSION_DENIED);
  assert.equal(fetchCount, 0);

  // 2. Permission granted, but raw RUT present -> AI_PHI_BLOCKED without calling fetch
  permissionGranted = true;
  const phiBlocked = await ctrl.handleAiRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-1234",
    model: "claude-sonnet-4-5",
    systemPrompt: "Sys",
    userPrompt: "Paciente 12.345.678-9 con HTA.",
  });
  assert.equal(phiBlocked.ok, false);
  assert.equal(phiBlocked.code, Contracts.ERROR_CODES.AI_PHI_BLOCKED);
  assert.equal(fetchCount, 0);

  // 3. Clean de-identified prompt -> dispatches directly and succeeds
  const ok = await ctrl.handleAiRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-1234",
    model: "claude-sonnet-4-5",
    systemPrompt: "Sys",
    userPrompt: "Paciente 52 años, Mujer, HTA controlada con Losartán 50 mg c12h.",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.text, "Resumen seguro generado.");
  assert.equal(fetchCount, 1);
});

test("background INPAGE_CSS_FILES & INPAGE_SCRIPT_FILES match manifest.json exactly and injectCompatIntoOpenEloisaTabs injects full suite", async () => {
  const manifest = JSON.parse(
    fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8")
  );
  const manifestCss = (manifest.content_scripts || []).flatMap((cs) => cs.css || []);
  const manifestJs = (manifest.content_scripts || []).flatMap((cs) => cs.js || []);

  assert.deepEqual([...INPAGE_CSS_FILES], manifestCss);
  assert.deepEqual([...INPAGE_SCRIPT_FILES], manifestJs);

  const injectedCss = [];
  const injectedScripts = [];
  const ctrl = createBackgroundController({
    contracts: Contracts,
    chromeApi: {
      tabs: {
        query: async () => [{ id: 77, url: "https://clinicohangaroa.eloisa.cl/main" }],
      },
      scripting: {
        insertCSS: async (opts) => injectedCss.push(opts),
        executeScript: async (opts) => injectedScripts.push(opts),
      },
    },
  });

  await ctrl.injectCompatIntoOpenEloisaTabs();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(injectedCss.length, 1);
  assert.deepEqual(injectedCss[0].files, manifestCss);
  assert.equal(injectedScripts.length, 1);
  assert.deepEqual(injectedScripts[0].files, manifestJs);
});

test("VAULT_DB_NAME single source of truth matches encrypted-vault and background logout purge", async () => {
  const { VAULT_DB_NAME } = await import("../ui/encrypted-vault.js");
  assert.equal(VAULT_DB_NAME, Contracts.VAULT_DB_NAME);

  const deletedDbs = [];
  const origIndexedDb = globalThis.indexedDB;
  globalThis.indexedDB = {
    deleteDatabase: (name) => {
      deletedDbs.push(name);
      return {};
    },
  };
  try {
    const ctrl = createBackgroundController({
      contracts: Contracts,
      chromeApi: {
        runtime: { sendMessage: async () => {} },
        storage: { session: { clear: async () => {} } },
      },
    });
    ctrl.onMessage(
      { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } },
      { tab: { id: 5, url: "https://clinicohangaroa.eloisa.cl/main" } },
      () => {}
    );
    assert.deepEqual(deletedDbs, [Contracts.VAULT_DB_NAME]);
  } finally {
    if (origIndexedDb === undefined) delete globalThis.indexedDB;
    else globalThis.indexedDB = origIndexedDb;
  }
});

test("background onMessage enforces sender.tab privilege separation between extension pages and Eloísa tabs", async () => {
  let cleared = 0;
  let fetched = 0;
  const broadcasts = [];
  const ctrl = createBackgroundController({
    contracts: Contracts,
    aiProviders: AiProviders,
    fetchImpl: async () => {
      fetched += 1;
      return { status: 200, text: async () => "{}" };
    },
    chromeApi: {
      runtime: {
        id: "ext-own-id",
        sendMessage: async (msg) => {
          broadcasts.push(msg);
        },
      },
      storage: {
        session: {
          clear: async () => {
            cleared += 1;
          },
        },
      },
      permissions: { contains: async () => true },
    },
  });

  const tabSender = {
    id: "ext-own-id",
    tab: { id: 9, url: "https://clinicohangaroa.eloisa.cl/main" },
  };
  const foreignTabSender = {
    id: "ext-own-id",
    tab: { id: 10, url: "https://evil.example/phish" },
  };

  // 1. Content scripts in any tab must be rejected from privileged extension gateways
  for (const type of [
    Contracts.RUNTIME_EVENTS.BRIDGE_CALL,
    Contracts.RUNTIME_EVENTS.OPEN_OR_FOCUS_TAB,
    Contracts.RUNTIME_EVENTS.AI_COMPLETE,
    Contracts.RUNTIME_EVENTS.MMRAD_SEARCH,
    Contracts.RUNTIME_EVENTS.SYSLAB_SEARCH,
  ]) {
    let reply = null;
    const isAsync = ctrl.onMessage({ type, payload: {} }, tabSender, (res) => {
      reply = res;
    });
    assert.equal(isAsync, false, `${type} from content tab must reject synchronously`);
    assert.equal(reply?.ok, false);
    assert.match(reply?.error || "", /no autorizado/i);
  }
  assert.equal(fetched, 0);

  // 2. Non-Eloísa tab cannot trigger session purge or broadcasts
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } },
    foreignTabSender,
    () => {}
  );
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED },
    foreignTabSender,
    () => {}
  );
  assert.equal(cleared, 0);
  assert.equal(broadcasts.length, 0);

  // 3. Legitimate Eloísa tab CAN emit SESSION_CHANGED & ACTIVE_PATIENT_CHANGED
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } },
    tabSender,
    () => {}
  );
  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED },
    tabSender,
    () => {}
  );
  assert.equal(cleared, 1);
  assert.equal(broadcasts.length, 2);
});

test("privileged gateways fail closed without a sender and when the AI permission check throws", async () => {
  let fetched = 0;
  const ctrl = createBackgroundController({
    contracts: Contracts,
    aiProviders: AiProviders,
    fetchImpl: async () => {
      fetched += 1;
      return { status: 200, text: async () => "{}" };
    },
    chromeApi: {
      runtime: { id: "ext-own-id", sendMessage: async () => {} },
      storage: { session: { clear: async () => {} } },
      permissions: {
        contains: async () => {
          throw new Error("permissions API unavailable");
        },
      },
    },
  });

  // 1. A message with no sender metadata cannot be proven to come from an extension page
  for (const sender of [undefined, null, "ext-own-id"]) {
    let reply = null;
    const isAsync = ctrl.onMessage(
      { type: Contracts.RUNTIME_EVENTS.BRIDGE_CALL, payload: { action: "GET_SESSION" } },
      sender,
      (res) => {
        reply = res;
      }
    );
    assert.equal(isAsync, false);
    assert.equal(reply?.ok, false);
    assert.match(reply?.error || "", /no autorizado/i);
  }

  // 2. An unverifiable host permission is treated as not granted (same as MMRAD / SYSLAB)
  const aiReply = await new Promise((resolve) => {
    ctrl.onMessage(
      {
        type: Contracts.RUNTIME_EVENTS.AI_COMPLETE,
        payload: { provider: "anthropic", apiKey: "synthetic-key", prompt: "Caso sintetico" },
      },
      { id: "ext-own-id" },
      resolve
    );
  });
  assert.equal(aiReply.ok, false);
  assert.equal(aiReply.code, Contracts.ERROR_CODES.AI_PERMISSION_DENIED);
  assert.equal(fetched, 0, "no request may leave the service worker without a verified permission");
});
