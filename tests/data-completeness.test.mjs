import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDataLoader } from "../ui/data-loader.js";
import { buildListDataWarnings } from "../ui/list-warnings.js";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createContentBridge } = require("../content.js");
const { LruCache, RequestGate } = require("../lib/lru.js");

function makeSessionStorage() {
  const payload = JSON.stringify({
    accessToken: "synthetic-token",
    nombre: "Profesional",
    apellidoPaterno: "Prueba",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
    funcionarioPrestador: JSON.stringify({ id: 100001, instrumentos: [{ Nombre: "Médico" }] }),
  });
  return { getItem: (key) => (key === "userSession" ? payload : null) };
}

function makeJsonResponse(status, body) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: new Map([["content-type", "application/json"]]),
    text: async () => text,
    json: async () => body,
  };
}

function makeBridge(fetchImpl) {
  return createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl,
  });
}

test("FETCH_MY_ATTENTIONS flags a partial history when one 90-day window keeps failing", async () => {
  const failingFrom = new Set();
  let firstFrom = "";
  const bridge = makeBridge(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (!firstFrom) {
      firstFrom = body.FechaInicio;
      failingFrom.add(firstFrom);
    }
    // Every attempt for that window fails (standard, lightweight fallback, retries).
    if (failingFrom.has(body.FechaInicio)) return makeJsonResponse(500, { Message: "Error interno" });
    return makeJsonResponse(200, [{ Id: Number(body.FechaInicio.slice(0, 8)), Fecha: "20261001 100000" }]);
  });

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20260606 000000",
    toDate: "20261203 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(res.partial, true);
  assert.equal(res.attentions.length, 2);
});

test("FETCH_MY_ATTENTIONS reports partial=false when every window answers", async () => {
  let n = 0;
  const bridge = makeBridge(async () => makeJsonResponse(200, [{ Id: 700 + (n += 1) }]));

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20260606 000000",
    toDate: "20261203 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(res.partial, false);
});

test("FETCH_PATIENT_HISTORY propagates partial when a chunk of the auto-chunked range fails", async () => {
  let calls = 0;
  let failingFrom = "";
  const bridge = makeBridge(async (_url, init) => {
    const body = JSON.parse(init.body);
    calls += 1;
    if (calls === 1) return makeJsonResponse(400, { Message: "Rango de fechas supera los 100 días." });
    if (!failingFrom) failingFrom = body.FechaInicio;
    if (body.FechaInicio === failingFrom) return makeJsonResponse(500, { Message: "Error interno" });
    return makeJsonResponse(200, [{ Id: 800 + calls }]);
  });

  const res = await bridge.handleAction({
    action: "FETCH_PATIENT_HISTORY",
    idUsuario: 99901,
    fromDate: "20260606 000000",
    toDate: "20261203 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(res.partial, true);
  assert.equal(res.attentions.length, 2);
});

function makeLoaderHarness({ cached = null, bridgeReply }) {
  const store = createStore({ LruCache, RequestGate, clinical });
  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" };
  store.setSession(session);
  const written = [];
  const toasts = [];
  const loader = createDataLoader({
    store,
    clinical,
    sessionCache: {
      readRange: async () => cached,
      writeRange: async (payload) => {
        written.push(payload);
        return true;
      },
      purge: async () => {},
    },
    hydrator: { cancel() {}, hydrateVisible() {}, hydrateAllRemaining() {}, enqueueTargets() {} },
    showWorkspace: () => {},
    showToast: (msg) => toasts.push(msg),
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
    callBridge: async (msg) => bridgeReply(msg, session),
  });
  return { store, loader, written, toasts, session };
}

const RAW_ATTENTION = {
  Id: 301,
  IdCita: 401,
  Fecha: "20261120 100000",
  RutPaciente: "123456785",
  NombreCompleto: "Paciente Sintetico Prueba",
  EstadoAtencion: 2,
};

test("data-loader keeps a partial load out of the session cache and marks the store", async () => {
  const { store, loader, written } = makeLoaderHarness({
    bridgeReply: (msg, session) =>
      msg.action === clinical.ACTIONS.FETCH_MY_ATTENTIONS
        ? { ok: true, session, activePatient: null, hitCap: false, partial: true, attentions: [RAW_ATTENTION] }
        : { ok: true },
  });

  await loader.loadMyAttentions();

  assert.equal(store.state.myAttentions.length, 1);
  assert.equal(store.state.myPartial, true);
  assert.equal(written.length, 0, "a list with a known date gap must not be cached");
});

test("data-loader flags the cached list as stale when revalidation fails, and clears it on a full reload", async () => {
  const cachedAtt = { ...clinical.normalizeAttention(RAW_ATTENTION), docsHydrated: true };
  let failing = true;
  const { store, loader, toasts } = makeLoaderHarness({
    cached: { attentions: [cachedAtt], rawCount: 1, hitCap: false },
    bridgeReply: (msg, session) => {
      if (msg.action !== clinical.ACTIONS.FETCH_MY_ATTENTIONS) return { ok: true };
      if (failing) return { ok: false, code: "NETWORK_ERROR", error: "Sin conexión" };
      return { ok: true, session, activePatient: null, hitCap: false, attentions: [RAW_ATTENTION] };
    },
  });

  await loader.loadMyAttentions();
  assert.equal(store.state.myAttentions.length, 1, "cached rows stay on screen");
  assert.equal(store.state.myStale, true);
  assert.equal(toasts.length, 1);

  failing = false;
  await loader.loadMyAttentions({ forceFull: true });
  assert.equal(store.state.myStale, false);
  assert.equal(store.state.myPartial, false);
});

test("store resets completeness flags on logout memory purge and patient history exit", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: { loggedIn: true }, rawAttentions: [RAW_ATTENTION], partial: true });
  store.setMyStale(true);
  assert.equal(store.state.myPartial, true);
  assert.equal(store.state.myStale, true);

  store.applyPatientHistoryResult({ idUsuario: 0, rawAttentions: [RAW_ATTENTION], partial: true });
  assert.equal(store.state.patientPartial, true);

  store.clearClinicalMemory();
  assert.equal(store.state.myPartial, false);
  assert.equal(store.state.myStale, false);
  assert.equal(store.state.patientPartial, false);
});

test("buildListDataWarnings names every reason the list may be incomplete, most severe first", () => {
  assert.deepEqual(buildListDataWarnings(), []);
  assert.deepEqual(buildListDataWarnings({ hitCap: false, partial: false, stale: false }), []);

  const all = buildListDataWarnings({ hitCap: true, partial: true, stale: true });
  assert.equal(all.length, 3);
  assert.match(all[0], /Historial incompleto/);
  assert.match(all[1], /Tope de 600/);
  assert.match(all[2], /caché/);

  assert.match(buildListDataWarnings({ stale: true })[0], /no se pudo actualizar/);
});
