import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createSessionController } from "../ui/session-controller.js";
import { createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");
const Contracts = require("../lib/rayen-contracts.js");

function makeDom() {
  return {
    gateIcon: createFakeElement("div"),
    gateTitle: createFakeElement("h2"),
    gateMessage: createFakeElement("p"),
    btnOpenEloisa: createFakeElement("button"),
    gateView: createFakeElement("section"),
    workspace: createFakeElement("main"),
    filtersSection: createFakeElement("section"),
    patientHistoryBar: createFakeElement("div"),
    activePatientBar: createFakeElement("div"),
  };
}

function makeEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, evt = {}) {
      for (const fn of listeners.get(type) || []) fn(evt);
    },
  };
}

function buildHarness(overrides = {}) {
  const dom = makeDom();
  const store = createStore({ LruCache, RequestGate, clinical });
  const toasts = [];
  const calls = {
    hydratorCancel: 0,
    resetTransient: 0,
    extrasClear: 0,
    followReset: 0,
    followApplied: [],
    sessionCachePurge: 0,
    vaultPurge: 0,
    vaultScopes: [],
    loadMyAttentions: 0,
    closeModals: [],
    bridge: [],
    pageHide: 0,
    clinicianScopes: [],
  };
  const win = makeEventTarget();
  const doc = { ...makeEventTarget(), visibilityState: "visible" };
  const nav = { onLine: true };
  let nowTs = 10000;

  const ctrl = createSessionController({
    dom,
    store,
    callBridge: async (msg) => {
      calls.bridge.push(msg);
      return overrides.callBridge ? overrides.callBridge(msg, calls.bridge.length) : { ok: false };
    },
    dataLoader: {
      resetTransientState: () => {
        calls.resetTransient += 1;
      },
      loadMyAttentions: async () => {
        calls.loadMyAttentions += 1;
      },
      getActiveRangeBounds: () => ({ fromTs: 0, toTs: Number.MAX_SAFE_INTEGER }),
      scheduleSessionCacheSync: () => {},
    },
    hydrator: {
      cancel: () => {
        calls.hydratorCancel += 1;
      },
    },
    sessionCache: {
      purge: async () => {
        calls.sessionCachePurge += 1;
      },
    },
    encryptedVault: {
      purge: async () => {
        calls.vaultPurge += 1;
      },
      ensureClinicianScope: async (s) => {
        calls.vaultScopes.push(s);
      },
    },
    patientExtras: {
      clear: () => {
        calls.extrasClear += 1;
      },
    },
    followPatientController: {
      reset: () => {
        calls.followReset += 1;
      },
      applyActivePatient: (ap, opts) => {
        calls.followApplied.push({ ap, opts });
      },
    },
    closeAllModals: (opts) => {
      calls.closeModals.push(opts);
    },
    onClinicianScopeChanged: (scope) => {
      calls.clinicianScopes.push(scope);
    },
    showToast: (msg) => toasts.push(msg),
    delay: async () => {},
    now: () => nowTs,
    win,
    doc,
    nav,
    ...overrides.extra,
  });

  return {
    dom,
    store,
    ctrl,
    toasts,
    calls,
    win,
    doc,
    nav,
    advanceNow: (ms) => {
      nowTs += ms;
    },
  };
}

test("session-controller initializes cleanly with 1 wake-up retry, skips retry on NO_ELOISA_TAB, and scopes vault", async () => {
  // 1. NO_ELOISA_TAB -> does NOT retry, shows login gate and purges caches
  const h1 = buildHarness({
    callBridge: async () => ({
      ok: false,
      code: Contracts.ERROR_CODES.NO_ELOISA_TAB,
      error: "Abre Eloísa.",
    }),
  });
  await h1.ctrl.initializeConnection();
  assert.equal(h1.calls.bridge.length, 1);
  assert.equal(h1.dom.gateView.classList.contains("hidden"), false);
  assert.equal(h1.dom.workspace.classList.contains("hidden"), true);
  assert.equal(h1.calls.sessionCachePurge, 1);
  assert.equal(h1.calls.vaultPurge, 1);

  // 2. First attempt not logged in (tab waking), second attempt succeeds -> opens workspace & scopes vault
  let attempt = 0;
  const session = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Test" };
  const activePatient = { rutRaw: "12345678-9", name: "Paciente Activo" };
  const h2 = buildHarness({
    callBridge: async () => {
      attempt += 1;
      if (attempt === 1) return { ok: true, session: { loggedIn: false } };
      return { ok: true, session, activePatient };
    },
  });
  h2.store.toggleFollowActivePatient();
  await h2.ctrl.initializeConnection();

  assert.equal(attempt, 2);
  assert.equal(h2.dom.gateView.classList.contains("hidden"), true);
  assert.equal(h2.dom.workspace.classList.contains("hidden"), false);
  assert.equal(h2.calls.vaultScopes.length, 1);
  assert.equal(h2.calls.vaultScopes[0].fnpId, 100001);
  assert.equal(h2.calls.loadMyAttentions, 1);
  assert.equal(h2.calls.followApplied.length, 1);
  assert.equal(h2.calls.followApplied[0].ap.rutRaw, "12345678-9");
});

test("session-controller handles clinician switch, logout broadcast, offline/online recovery, unhandledrejection, and pagehide cleanup", async () => {
  const sessionA = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. A" };
  const sessionB = { loggedIn: true, fnpId: 200002, nodeId: 5576, doctorName: "Dr. B" };
  let activeCalls = 0;
  let clearedTimers = 0;
  const fakeTimerToken = /** @type {any} */ (777);

  const h = buildHarness({
    callBridge: async (msg) => {
      if (msg.action === Contracts.ACTIONS.GET_ACTIVE_PATIENT) {
        activeCalls += 1;
        return { ok: true, activePatient: { rutRaw: "11111111-1", name: "Paciente X" } };
      }
      return { ok: true, session: sessionA };
    },
    extra: {
      setIntervalFn: /** @type {any} */ (() => fakeTimerToken),
      clearIntervalFn: /** @type {any} */ ((t) => {
        if (t === fakeTimerToken) clearedTimers += 1;
      }),
    },
  });

  h.ctrl.bindLifecycleEvents({
    onPageHide: () => {
      h.calls.pageHide += 1;
    },
  });
  h.ctrl.startPolling(8000);

  // Login broadcast from logged-out state
  await h.ctrl.handleSessionBroadcast(sessionA);
  assert.equal(h.store.state.session.fnpId, 100001);
  assert.equal(h.calls.loadMyAttentions, 1);
  assert.equal(h.calls.vaultScopes.length, 1);
  assert.equal(h.calls.vaultPurge, 0);

  // Clinician switch purges persistent caches and re-scopes vault
  await h.ctrl.handleSessionBroadcast(sessionB);
  assert.equal(h.store.state.session.fnpId, 200002);
  assert.equal(h.calls.vaultPurge, 1);
  assert.equal(h.calls.sessionCachePurge, 1);
  assert.equal(h.calls.vaultScopes.length, 2);
  assert.equal(h.calls.loadMyAttentions, 2);

  // Offline pauses polling cleanly; online resumes and syncs active patient
  h.win.emit("offline");
  assert.equal(h.ctrl.isOffline(), true);
  await h.ctrl.syncActivePatientOnce();
  assert.equal(activeCalls, 0);

  h.win.emit("online");
  assert.equal(h.ctrl.isOffline(), false);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(activeCalls, 1);
  assert.ok(h.toasts.some((t) => t.includes("Sin conexión")));
  assert.ok(h.toasts.some((t) => t.includes("Conexión restablecida")));

  // Unhandledrejection ignores AbortError and rate-limits neutral zero-PHI toast
  let prevented = false;
  h.win.emit("unhandledrejection", {
    reason: Object.assign(new Error("aborted"), { name: "AbortError" }),
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);

  const beforeToasts = h.toasts.length;
  h.win.emit("unhandledrejection", { reason: new Error("Sensitive 12.345.678-9 detail") });
  h.win.emit("unhandledrejection", { reason: new Error("Burst second error") });
  assert.equal(h.toasts.length, beforeToasts + 1);
  assert.equal(h.toasts[h.toasts.length - 1].includes("12.345.678-9"), false);
  h.advanceNow(5000);
  h.win.emit("unhandledrejection", { reason: new Error("Later error") });
  assert.equal(h.toasts.length, beforeToasts + 2);

  // Logout broadcast clears clinical state, purges caches, closes PDF modal too
  await h.ctrl.handleSessionBroadcast({ loggedIn: false });
  assert.equal(h.store.state.session, null);
  assert.equal(h.dom.gateView.classList.contains("hidden"), false);
  assert.equal(h.calls.closeModals[h.calls.closeModals.length - 1]?.includePdf, true);

  // Pagehide stops polling timer and triggers caller cleanup
  h.win.emit("pagehide");
  assert.equal(clearedTimers, 1);
  assert.equal(h.calls.pageHide, 1);
  assert.deepEqual(h.calls.clinicianScopes, ["5576:100001", "", "5576:200002", ""]);
});

test("session-controller syncActivePatientOnce routes session-lost codes to login gate and ignores transient API errors", async () => {
  const sessionA = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. A" };
  let nextRes = { ok: false, code: Contracts.ERROR_CODES.API_ERROR, error: "Error transitorio" };
  const h = buildHarness({
    callBridge: async () => nextRes,
  });
  await h.ctrl.handleSessionBroadcast(sessionA);
  assert.equal(h.dom.gateView.classList.contains("hidden"), true);

  // Transient API error keeps session open
  await h.ctrl.syncActivePatientOnce();
  assert.equal(h.store.state.session?.fnpId, 100001);
  assert.equal(h.dom.gateView.classList.contains("hidden"), true);

  // SESSION_EXPIRED routes to login gate and notifies empty clinician scope
  nextRes = { ok: false, code: Contracts.ERROR_CODES.SESSION_EXPIRED, error: "Sesión vencida." };
  await h.ctrl.syncActivePatientOnce();
  assert.equal(h.store.state.session, null);
  assert.equal(h.dom.gateView.classList.contains("hidden"), false);
  assert.equal(h.dom.gateMessage.textContent, "Sesión vencida.");
  assert.equal(h.calls.clinicianScopes.at(-1), "");
});
