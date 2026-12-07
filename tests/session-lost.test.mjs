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
