// Every Eloísa read in the panel treats a lost session the same way: no Eloísa tab,
// logged out or expired all return to the connect screen (onSessionLost); any other
// failure stays where it happened. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDataLoader } from "../ui/data-loader.js";
import { createHydrator } from "../ui/hydrator.js";
import { createPatientExtrasManager } from "../ui/patient-extras.js";
import { createPdfViewer } from "../ui/pdf-viewer.js";
import { createPreconsultGenerator } from "../ui/preconsult-generator.js";
import { fetchFullPatientHistory } from "../ui/patient-history-fetch.js";
import { createUpcomingAgenda } from "../ui/upcoming-agenda.js";
import { createAiAssistantModal } from "../ui/ai-assistant-modal.js";
import { createSessionController } from "../ui/session-controller.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

const CODES = ["NO_ELOISA_TAB", "NOT_LOGGED_IN", "SESSION_EXPIRED", "API_ERROR"];
const EXPECTED = { NO_ELOISA_TAB: 1, NOT_LOGGED_IN: 1, SESSION_EXPIRED: 1, API_ERROR: 0 };
const SESSION = { loggedIn: true, nodeId: 5576, fnpId: 100001 };

const att = clinical.normalizeAttention({
  Id: 4101,
  IdCita: 5101,
  Fecha: "20261203 100000",
  RutPaciente: "123456785",
  NombreCompleto: "Paciente Sintetico Prueba",
  EstadoAtencion: 0,
});

function loggedInStore() {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.setSession(SESSION);
  return store;
}

/** @param {any} store @param {(msg: any) => Promise<any>} callBridge @param {(m?: string) => void} onSessionLost */
function makeLoader(store, callBridge, onSessionLost) {
  return createDataLoader({
    store,
    clinical,
    sessionCache: { readRange: async () => null, writeRange: async () => true, purge: async () => {} },
    hydrator: { cancel() {}, hydrateVisible() {}, hydrateAllRemaining() {}, enqueueTargets() {} },
    showWorkspace: () => {},
    showToast: () => {},
    onSessionLost,
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
    callBridge,
  });
}

/** Each reader receives a bridge that fails with one code and the session-lost callback. */
const READERS = {
  "detalle de la atención": async (fail, onSessionLost) => {
    const store = loggedInStore();
    store.state.myAttentions = [{ ...att }];
    await makeLoader(store, fail, onSessionLost).ensureAttentionDetail(store.findAttentionById(att.id));
  },
  "historial del paciente": async (fail, onSessionLost) => {
    const store = loggedInStore();
    store.enterPatientHistory({ ...att, idUsuario: 77001 });
    await makeLoader(store, fail, onSessionLost).loadPatientHistory();
  },
  "hidratación (lote de ids)": async (fail, onSessionLost) => {
    const store = loggedInStore();
    store.state.mode = "mine";
    store.state.myAttentions = [{ ...att }];
    // Only the batch sees the lost session: it must stop there, not leave it to a later step.
    const callBridge = async (msg) =>
      msg.action === clinical.ACTIONS.BATCH_RESOLVE_USER_IDS ? fail(msg) : { ok: false, code: "API_ERROR" };
    await createHydrator({ store, clinical, RequestGate, onSessionLost, callBridge }).hydrateVisible(10);
  },
  "hidratación (por paciente)": async (fail, onSessionLost) => {
    const store = loggedInStore();
    store.state.mode = "mine";
    store.state.myAttentions = [{ ...att }];
    const callBridge = async (msg) =>
      msg.action === clinical.ACTIONS.BATCH_RESOLVE_USER_IDS
        ? { ok: true, byAttentionId: { [att.id]: 77001 }, byCitaId: {}, estadoByAttentionId: {}, estadoByCitaId: {} }
        : fail(msg);
    await createHydrator({ store, clinical, RequestGate, onSessionLost, callBridge }).hydrateVisible(10);
  },
  "datos del paciente": async (fail, onSessionLost) => {
    const extras = createPatientExtrasManager({
      LruCache, clinical, callBridge: fail, openUrl: () => {}, getSession: () => SESSION, onSessionLost,
    });
    await extras.load({ ...att, idUsuario: 77001 });
  },
  "adjunto": async (fail, onSessionLost) => {
    const extras = createPatientExtrasManager({
      LruCache, clinical, callBridge: fail, openUrl: () => {}, getSession: () => SESSION, onSessionLost,
    });
    await extras.resolveAttachmentUrl({ pathAzure: "5576/a/eco.pdf", idUsuario: 77001 }, att);
  },
  "PDF de Eloísa": async (fail, onSessionLost) => {
    const viewer = createPdfViewer({
      dom: {}, LruCache, RequestGate, callBridge: fail, onSessionLost, showToast: () => {},
    });
    await viewer.fetchDocBytes({ kind: "receta", id: 9001, attId: att.id }).catch(() => {});
  },
  "historial para imprimir": async (fail, onSessionLost) => {
    await fetchFullPatientHistory({ store: loggedInStore(), callBridge: fail, clinical, att, onSessionLost });
  },
  "precontrol IA": async (fail, onSessionLost) => {
    const generator = createPreconsultGenerator({
      clinical, callBridge: fail, callAiCompletion: async () => ({ ok: false }), aiConfig: {}, onSessionLost,
    });
    await generator.collect(att, { deep: false });
  },
  "agenda futura (refresh)": async (fail, onSessionLost) => {
    const store = loggedInStore();
    const t0 = new Date(2026, 11, 4, 10, 0, 0).getTime();
    store.applyUpcomingAppointments([], { fromTs: t0 + 86400000, throughTs: t0 + 15 * 86400000 });
    const agenda = createUpcomingAgenda({
      dom: {},
      store,
      clinical,
      callBridge: fail,
      onSessionLost,
      showToast: () => {},
      now: () => new Date(t0),
    });
    await agenda.refresh();
  },
  "asistente IA (historial longitudinal)": async (fail, onSessionLost) => {
    const env = installFakeDom();
    try {
      const modalEl = createFakeElement("div");
      const noop = async () => null;
      const modal = createAiAssistantModal({
        modalEl,
        clinical,
        callBridge: fail,
        callAiCompletion: async () => ({ ok: false }),
        testAiConnection: async () => ({ ok: false }),
        hasAiHostPermission: async () => false,
        requestAiHostPermission: async () => false,
        loadStoredValue: noop,
        saveStoredValue: noop,
        removeStoredValue: noop,
        loadSyncedValue: noop,
        saveSyncedValue: noop,
        removeSyncedValue: noop,
        isSyncStorageAvailable: () => false,
        loadSessionValue: noop,
        saveSessionValue: noop,
        removeSessionValue: noop,
        onSessionLost,
        showToast: () => {},
      });
      await modal.open({ ...att, idUsuario: 77001, isScheduledOnly: true }, SESSION);
      modal.close();
    } finally {
      env.restore();
    }
  },
  "polling paciente activo": async (fail, onSessionLost) => {
    const store = loggedInStore();
    const dom = {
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
    const ctrl = createSessionController({
      dom,
      store,
      callBridge: fail,
      dataLoader: {
        resetTransientState: () => {},
        loadMyAttentions: async () => {},
        getActiveRangeBounds: () => ({ fromTs: 0, toTs: Number.MAX_SAFE_INTEGER }),
        scheduleSessionCacheSync: () => {},
      },
      hydrator: { cancel: () => {} },
      sessionCache: { purge: async () => {} },
      encryptedVault: { purge: async () => {}, ensureClinicianScope: async () => {} },
      patientExtras: { clear: () => {} },
      followPatientController: { reset: () => {}, applyActivePatient: () => {} },
      closeAllModals: () => {},
      showToast: () => {},
      nav: { onLine: true },
      doc: { visibilityState: "visible" },
    });
    await ctrl.syncActivePatientOnce();
    if (!store.state.session) onSessionLost(dom.gateMessage.textContent);
  },
};

for (const [name, read] of Object.entries(READERS)) {
  test(`${name}: sin pestaña, sin sesión o vencida vuelve a la pantalla de conexión; otro error no`, async () => {
    const lost = {};
    for (const code of CODES) {
      const messages = [];
      await read(async () => ({ ok: false, code, error: `falla ${code}` }), (msg) => messages.push(msg));
      lost[code] = messages.length;
      if (messages.length) assert.equal(messages[0], `falla ${code}`);
    }
    assert.deepEqual(lost, EXPECTED);
  });
}
