import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createHydrator } from "../ui/hydrator.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

function makeBulkAtt(id, idCita, fecha = "20261203 100000", name = `Paciente ${id}`) {
  return clinical.normalizeAttention({
    Id: id,
    IdCita: idCita,
    Fecha: fecha,
    RutPaciente: `${10000000 + id}1`,
    NombreCompleto: name,
    EstadoAtencion: 0,
    IdEstadoPacienteCita: 0,
    Recetas: [],
    Prescripciones: [],
  });
}

test("hydrator enforces concurrency <= 3, groups multi-visit patients, and patches open locks", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001 };
  store.state.mode = "mine";

  // 8 encounters across 7 unique patients (ids 1 & 2 share idUsuario 501!)
  store.state.myAttentions = [
    makeBulkAtt(1, 101, "20261203 120000"),
    makeBulkAtt(2, 102, "20261128 120000"),
    makeBulkAtt(3, 103, "20261127 120000"),
    makeBulkAtt(4, 104, "20261126 120000"),
    makeBulkAtt(5, 105, "20261125 120000"),
    makeBulkAtt(6, 106, "20261124 120000"),
    makeBulkAtt(7, 107, "20261123 120000"),
    makeBulkAtt(8, 108, "20261122 120000"),
  ];

  let active = 0;
  let maxConcurrent = 0;
  const hydrateCalls = [];
  const updatedIds = [];

  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    maxConcurrency: 3,
    onRowUpdated: (att) => updatedIds.push(att.id),
    callBridge: async (msg) => {
      if (msg.action === "BATCH_RESOLVE_USER_IDS") {
        return {
          ok: true,
          byAttentionId: { 1: 501, 2: 501, 3: 503, 4: 504, 5: 505, 6: 506, 7: 507, 8: 508 },
          byCitaId: {},
          estadoByAttentionId: { 1: 1, 2: 2 },
          estadoByCitaId: {},
        };
      }
      if (msg.action === "HYDRATE_PATIENT_ATTENTIONS") {
        hydrateCalls.push(msg.idUsuario);
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;

        if (msg.idUsuario === 501) {
          return {
            ok: true,
            idUsuario: 501,
            attentions: [
              { Id: 1, EstadoAtencion: 1, Recetas: [{ Id: 9001, TipoReceta: "Crónica" }] },
              { Id: 2, EstadoAtencion: 2, Recetas: [] },
            ],
          };
        }
        return { ok: true, idUsuario: msg.idUsuario, attentions: [] };
      }
      return { ok: false };
    },
  });

  await hydrator.hydrateVisible(25);

  assert.ok(maxConcurrent <= 3, `Expected concurrency <= 3, got ${maxConcurrent}`);
  // 7 unique patients (ids 1 & 2 merged into ONE call for user 501)
  assert.equal(hydrateCalls.length, 7);
  assert.equal(store.findAttentionById(1).flags.abierta, true);
  assert.equal(store.findAttentionById(1).recetas.length, 1);
  assert.equal(store.findAttentionById(1).docsHydrated, true);
  assert.equal(store.findAttentionById(2).docsHydrated, true);
  assert.equal(store.findAttentionById(8).docsHydrated, true);
  assert.ok(updatedIds.includes(1));
});

test("hydrator.cancel discards stale in-flight results cleanly", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001 };
  store.state.mode = "mine";
  store.state.myAttentions = [makeBulkAtt(10, 110)];

  let resolveBatch;
  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    callBridge: async (msg) => {
      if (msg.action === "BATCH_RESOLVE_USER_IDS") {
        return await new Promise((r) => {
          resolveBatch = r;
        });
      }
      throw new Error("Should not call HYDRATE after cancel");
    },
  });

  const runPromise = hydrator.hydrateVisible(10);
  await new Promise((r) => setTimeout(r, 5));
  hydrator.cancel();
  resolveBatch({
    ok: true,
    byAttentionId: { 10: 700 },
    byCitaId: {},
    estadoByAttentionId: { 10: 1 },
    estadoByCitaId: {},
  });
  await runPromise;

  assert.equal(store.findAttentionById(10).docsHydrated, false);
  assert.equal(store.findAttentionById(10).flags.abierta, false);
});

test("hydrator halts and notifies onSessionExpired on SESSION_EXPIRED", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001 };
  store.state.mode = "mine";
  store.state.myAttentions = [makeBulkAtt(20, 120)];

  let expiredMsg = "";
  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    onSessionExpired: (msg) => {
      expiredMsg = msg;
    },
    callBridge: async () => ({
      ok: false,
      code: "SESSION_EXPIRED",
      error: "Sesión vencida",
    }),
  });

  await hydrator.hydrateVisible(10);
  assert.equal(expiredMsg, "Sesión vencida");
});

test("hydrator.hydrateAllRemaining hydrates remaining encounters and reports progress", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001 };
  store.state.mode = "mine";
  store.state.myAttentions = [makeBulkAtt(31, 131), makeBulkAtt(32, 132), makeBulkAtt(33, 133)];

  const progressEvents = [];
  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    onProgress: (p) => progressEvents.push(p),
    callBridge: async (msg) => {
      if (msg.action === "BATCH_RESOLVE_USER_IDS") {
        return {
          ok: true,
          byAttentionId: { 31: 631, 32: 632, 33: 633 },
          byCitaId: {},
          estadoByAttentionId: {},
          estadoByCitaId: {},
        };
      }
      if (msg.action === "HYDRATE_PATIENT_ATTENTIONS") {
        return {
          ok: true,
          idUsuario: msg.idUsuario,
          attentions: [
            {
              Id: msg.attentionId,
              EspecialidadesDerivadas:
                msg.attentionId === 32 ? [{ Id: 88, Descripcion: "Reumatología" }] : [],
            },
          ],
        };
      }
      return { ok: false };
    },
  });

  await hydrator.hydrateAllRemaining();
  const finalProgress = hydrator.getHydrationProgress();
  assert.equal(finalProgress.total, 3);
  assert.equal(finalProgress.hydrated, 3);
  assert.equal(finalProgress.pending, 0);
  assert.equal(finalProgress.active, false);
  assert.ok(progressEvents.length >= 2);
  assert.equal(store.findAttentionById(32).especialidadesDerivadas.length, 1);
});
