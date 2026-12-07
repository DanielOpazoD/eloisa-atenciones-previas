import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDataLoader } from "../ui/data-loader.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

test("data-loader paints RAM cache instantly, revalidates recent 7d, and deduplicates detail fetches", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" };
  store.setSession(session);

  const cachedAtt = {
    ...clinical.normalizeAttention({
      Id: 101,
      IdCita: 201,
      Fecha: "20261115 100000",
      RutPaciente: "111111111",
      NombreCompleto: "Paciente Cacheado",
      EstadoAtencion: 2,
      Recetas: [{ Id: 500, TipoReceta: "Crónica" }],
    }),
    docsHydrated: true,
  };

  const bridgeCalls = [];
  const writtenRanges = [];
  let workspaceShown = 0;
  const refreshStates = [];

  const sessionCache = {
    readRange: async () => ({ attentions: [cachedAtt], rawCount: 1, hitCap: false }),
    writeRange: async (payload) => {
      writtenRanges.push(payload);
      return true;
    },
    purge: async () => {},
  };

  const hydrator = {
    cancel() {},
    hydrateVisible() {},
    hydrateAllRemaining() {},
    enqueueTargets() {},
  };

  const loader = createDataLoader({
    store,
    clinical,
    sessionCache,
    hydrator,
    showWorkspace: () => {
      workspaceShown += 1;
    },
    showToast: () => {},
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: (s) => refreshStates.push(s),
    syncCustomDateInputs: () => {},
    callBridge: async (msg) => {
      bridgeCalls.push(msg);
      if (msg.action === clinical.ACTIONS.FETCH_MY_ATTENTIONS) {
        return {
          ok: true,
          session,
          activePatient: null,
          hitCap: false,
          attentions: [
            {
              Id: 102,
              IdCita: 202,
              Fecha: clinical.formatRayenDateParam(new Date(), false),
              RutPaciente: "222222222",
              NombreCompleto: "Paciente Nuevo Hoy",
              EstadoAtencion: 1,
            },
          ],
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_ATTENTION_DETAIL) {
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          idUsuario: 999,
          detail: { Indicaciones: [{ IndicacionesGenerales: "Control en 30 días" }] },
        };
      }
      return { ok: false };
    },
  });

  await loader.loadMyAttentions();
  assert.equal(workspaceShown, 1);
  assert.equal(store.state.myAttentions.length, 2);
  assert.equal(bridgeCalls.length, 1);
  assert.deepEqual(refreshStates, [true, false]);
  assert.equal(writtenRanges.length, 1);

  // Parallel calls to ensureAttentionDetail must deduplicate into 1 single network call
  const target = store.findAttentionById(102);
  await Promise.all([
    loader.ensureAttentionDetail(target),
    loader.ensureAttentionDetail(target),
  ]);
  const detailCalls = bridgeCalls.filter(
    (c) => c.action === clinical.ACTIONS.FETCH_ATTENTION_DETAIL
  );
  assert.equal(detailCalls.length, 1);
  assert.equal(store.findAttentionById(102).detailLoaded, true);
});

test("data-loader: any lost session returns to the connect screen, other failures stay in the list", async () => {
  const outcomes = [];
  for (const code of ["NO_ELOISA_TAB", "NOT_LOGGED_IN", "SESSION_EXPIRED", "API_ERROR"]) {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.setSession({ loggedIn: true, nodeId: 5576, fnpId: 100001 });
    const lost = [];
    const loader = createDataLoader({
      store,
      clinical,
      sessionCache: { readRange: async () => null, writeRange: async () => true, purge: async () => {} },
      hydrator: { cancel() {}, hydrateVisible() {}, hydrateAllRemaining() {}, enqueueTargets() {} },
      showWorkspace: () => {},
      showToast: () => {},
      onSessionLost: (msg) => lost.push(msg),
      onRowUpdated: () => {},
      onRenderDetail: () => {},
      setRefreshing: () => {},
      syncCustomDateInputs: () => {},
      callBridge: async () => ({ ok: false, code, error: `falla ${code}` }),
    });
    await loader.loadMyAttentions({ forceFull: true });
    outcomes.push({ code, lost: lost.length, listError: store.state.myError || "" });
  }
  assert.deepEqual(outcomes, [
    { code: "NO_ELOISA_TAB", lost: 1, listError: "" },
    { code: "NOT_LOGGED_IN", lost: 1, listError: "" },
    { code: "SESSION_EXPIRED", lost: 1, listError: "" },
    { code: "API_ERROR", lost: 0, listError: "falla API_ERROR" },
  ]);
  assert.equal(clinical.isSessionLost(null), false);
  assert.equal(clinical.isSessionLost({ code: "ABORTED" }), false);
});
