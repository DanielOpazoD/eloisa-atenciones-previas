import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { installFakeDom } from "./helpers/fake-dom.mjs";
import {
  loadSyncedValue,
  saveSyncedValue,
  subscribeSyncedChanges,
} from "../ui/bridge.js";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const DomHelper = require("../inpage/dom.js");
const {
  createClinicalAcceleratorsController,
  FAV_ACTIVITIES_KEY,
} = require("../inpage/clinical-accelerators.js");
const {
  createEloisaUxController,
  SNIPPETS_STORAGE_KEY,
} = require("../inpage/encounter-ux.js");

function createFakeLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _map: map,
  };
}

function createFakeChromeStorage({ localInit = {}, syncInit = {}, runtimeId = "ext-test-id" } = {}) {
  const localData = new Map(Object.entries(localInit));
  const syncData = new Map(Object.entries(syncInit));
  const listeners = new Set();

  const makeArea = (store) => ({
    async get(key) {
      return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items || {})) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(key) {
      store.delete(key);
    },
  });

  const chromeApi = {
    runtime: { id: runtimeId },
    storage: {
      local: makeArea(localData),
      sync: makeArea(syncData),
      onChanged: {
        addListener(fn) {
          listeners.add(fn);
        },
        removeListener(fn) {
          listeners.delete(fn);
        },
      },
    },
    _localData: localData,
    _syncData: syncData,
    _listeners: listeners,
    _emitChange(areaName, changes) {
      for (const fn of [...listeners]) {
        fn(changes, areaName);
      }
    },
  };

  return chromeApi;
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 15));

test("canSyncPreferenceSafely allows clean generic clinical prefs and blocks PHI, secrets, and oversized payloads", () => {
  const { canSyncPreferenceSafely } = Contracts;

  assert.equal(
    canSyncPreferenceSafely("eloisa_ap_prefs_v1", {
      datePresetDays: 30,
      viewMode: "chrono",
      splitRatio: 0.44,
      historySplitRatio: 0.4,
    }).ok,
    true
  );

  assert.equal(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [
      { id: "control", trigger: "/control", label: "Control", text: "Acude a control ambulatorio HTA/DM2. PA 120/80 mmHg." },
    ]).ok,
    true
  );

  // Reject formatted RUT
  assert.deepEqual(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [
      { label: "Nota", text: "Paciente 12.345.678-9 control" },
    ]).reason,
    "sensitive"
  );

  // Reject unformatted RUT with dash
  assert.equal(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [
      { label: "Nota", text: "Control 9876543-K" },
    ]).reason,
    "sensitive"
  );

  // Reject explicit RUN/RUT label without dash
  assert.equal(
    canSyncPreferenceSafely(FAV_ACTIVITIES_KEY, ["RUN 15444333"]).reason,
    "sensitive"
  );

  // Reject email addresses
  assert.equal(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [{ label: "Mail", text: "enviar a usuario@hospital.cl" }]).reason,
    "sensitive"
  );

  // Reject API key strings and sensitive storage key names
  assert.equal(
    canSyncPreferenceSafely("eloisa_ap_ai_api_key_v1", "anything").reason,
    "invalid_key"
  );
  assert.equal(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [{ label: "K", text: "sk-proj-abcdefghijklmnopqrstuvwxyz1234" }]).reason,
    "sensitive"
  );

  // Reject over-quota payload (> 7000 UTF-8 bytes)
  assert.equal(
    canSyncPreferenceSafely(SNIPPETS_STORAGE_KEY, [{ label: "Big", text: "a".repeat(7500) }]).reason,
    "quota"
  );
});

test("bridge loadSyncedValue migrates existing local preferences to sync and prefers sync when present", async () => {
  // Case 1: local exists, sync empty -> returns local & auto-migrates to sync
  const chromeMigrate = createFakeChromeStorage({
    localInit: {
      eloisa_ap_lab_groups_v1: [{ name: "Perfil HTA", keys: ["creatinina", "elp"] }],
    },
  });
  const migrated = await loadSyncedValue("eloisa_ap_lab_groups_v1", { chromeApi: chromeMigrate });
  assert.deepEqual(migrated, [{ name: "Perfil HTA", keys: ["creatinina", "elp"] }]);
  await flushMicrotasks();
  assert.deepEqual(chromeMigrate._syncData.get("eloisa_ap_lab_groups_v1"), migrated);

  // Case 2: sync exists -> prefers sync over stale local and refreshes local mirror
  const chromePreferSync = createFakeChromeStorage({
    localInit: { eloisa_ap_prefs_v1: { datePresetDays: 7 } },
    syncInit: { eloisa_ap_prefs_v1: { datePresetDays: 30, splitRatio: 0.48 } },
  });
  const loaded = await loadSyncedValue("eloisa_ap_prefs_v1", { chromeApi: chromePreferSync });
  assert.deepEqual(loaded, { datePresetDays: 30, splitRatio: 0.48 });
  await flushMicrotasks();
  assert.deepEqual(chromePreferSync._localData.get("eloisa_ap_prefs_v1"), {
    datePresetDays: 30,
    splitRatio: 0.48,
  });
});

test("bridge saveSyncedValue writes safe prefs to local+sync and blocks PHI from sync while preserving local", async () => {
  const chromeApi = createFakeChromeStorage();

  const okRes = await saveSyncedValue(
    "eloisa_ap_prefs_v1",
    { datePresetDays: 14, viewMode: "patients" },
    { chromeApi }
  );
  assert.equal(okRes.localSaved, true);
  assert.equal(okRes.synced, true);
  assert.deepEqual(chromeApi._syncData.get("eloisa_ap_prefs_v1"), {
    datePresetDays: 14,
    viewMode: "patients",
  });

  const blockedRes = await saveSyncedValue(
    "eloisa_ap_lab_groups_v1",
    [{ name: "Paciente 11.222.333-4", keys: ["hemograma"] }],
    { chromeApi }
  );
  assert.equal(blockedRes.localSaved, true);
  assert.equal(blockedRes.synced, false);
  assert.equal(blockedRes.reason, "sensitive");
  assert.equal(chromeApi._syncData.has("eloisa_ap_lab_groups_v1"), false);
  assert.equal(chromeApi._localData.has("eloisa_ap_lab_groups_v1"), true);
});

test("bridge subscribeSyncedChanges updates local mirror on sync changes and unsubscribes cleanly", async () => {
  const chromeApi = createFakeChromeStorage();
  const seen = [];
  const unsub = subscribeSyncedChanges(
    ["eloisa_ap_prefs_v1"],
    (key, val) => seen.push({ key, val }),
    { chromeApi }
  );

  chromeApi._emitChange("local", { eloisa_ap_prefs_v1: { newValue: { datePresetDays: 1 } } });
  chromeApi._emitChange("sync", { other_key: { newValue: 123 } });
  assert.equal(seen.length, 0);

  chromeApi._emitChange("sync", {
    eloisa_ap_prefs_v1: { newValue: { datePresetDays: 90, splitRatio: 0.5 } },
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].val, { datePresetDays: 90, splitRatio: 0.5 });
  await flushMicrotasks();
  assert.deepEqual(chromeApi._localData.get("eloisa_ap_prefs_v1"), {
    datePresetDays: 90,
    splitRatio: 0.5,
  });

  unsub();
  assert.equal(chromeApi._listeners.size, 0);
});

test("inpage encounter-ux & clinical-accelerators hydrate, sync, and live-refresh macros and favorite activities", async () => {
  const env = installFakeDom();
  try {
    const { fakeDoc, fakeWin } = env;

    // Build an open Anamnesis textarea + an open Activity drawer
    const anamCard = DomHelper.makeEl(fakeDoc, "div", { className: "card" }, [
      DomHelper.makeEl(fakeDoc, "textarea", { id: "historiaEnfermedad" }),
    ]);
    const actDrawer = DomHelper.makeEl(fakeDoc, "div", { className: "attention-forms" }, [
      DomHelper.makeEl(fakeDoc, "textarea", { id: "activity" }),
    ]);
    fakeDoc.body.appendChild(anamCard);
    fakeDoc.body.appendChild(actDrawer);

    const storage = createFakeLocalStorage();
    const chromeApi = createFakeChromeStorage({
      syncInit: {
        [SNIPPETS_STORAGE_KEY]: [
          { id: "synced_1", trigger: "/alta", label: "Alta", text: "Alta ambulatoria con indicaciones." },
        ],
        [FAV_ACTIVITIES_KEY]: ["Control cardiovascular", "Telemedicina"],
      },
    });

    const ux = createEloisaUxController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc: fakeDoc,
      win: fakeWin,
      storage,
      chromeApi,
    });
    const acc = createClinicalAcceleratorsController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc: fakeDoc,
      win: fakeWin,
      storage,
      chromeApi,
    });

    ux.start();
    acc.start();
    await flushMicrotasks();

    // Synced snippets and activities should now be hydrated into localStorage AND visible in DOM
    assert.equal(ux.loadSnippets()[0].trigger, "/alta");
    assert.ok(fakeDoc.querySelector('[data-eap-ux-snippet="/alta"]'));
    assert.deepEqual(acc.loadFavoriteActivities(), ["Control cardiovascular", "Telemedicina"]);
    assert.ok(fakeDoc.querySelector('[data-eap-act-fav="Control cardiovascular"]'));

    // Saving a new clean favorite activity syncs to chrome.storage.sync
    acc.saveFavoriteActivities(["Control cardiovascular", "Telemedicina", "Visita domiciliaria"]);
    await flushMicrotasks();
    assert.deepEqual(chromeApi._syncData.get(FAV_ACTIVITIES_KEY), [
      "Control cardiovascular",
      "Telemedicina",
      "Visita domiciliaria",
    ]);

    // Saving a macro containing a RUT keeps localStorage intact but NEVER writes PHI to sync
    const syncBefore = structuredClone(chromeApi._syncData.get(SNIPPETS_STORAGE_KEY));
    ux.saveSnippets([
      { id: "bad", trigger: "/pac", label: "Pac", text: "Control paciente 14.555.666-7" },
    ]);
    await flushMicrotasks();
    assert.deepEqual(chromeApi._syncData.get(SNIPPETS_STORAGE_KEY), syncBefore);

    // Live cross-PC sync update via onChanged refreshes the rendered bar immediately
    chromeApi._emitChange("sync", {
      [SNIPPETS_STORAGE_KEY]: {
        newValue: [{ id: "pc2", trigger: "/resp", label: "Resp", text: "Control respiratorio sin sibilancias." }],
      },
    });
    assert.equal(ux.loadSnippets()[0].trigger, "/resp");
    assert.ok(fakeDoc.querySelector('[data-eap-ux-snippet="/resp"]'));

    // stop() removes chrome.storage.onChanged listeners cleanly
    ux.stop();
    acc.stop();
    assert.equal(chromeApi._listeners.size, 0);
  } finally {
    env.restore();
  }
});
