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

test("data-loader covers custom date ranges, historical/partial cache rules, revalidation failures, vault hits, history, and RUT lookup", async () => {
  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" };

  function makeHarness({ readRange = async () => null, callBridge, encryptedVault = null } = {}) {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.setSession(session);
    const written = [];
    const toasts = [];
    const lost = [];
    const rowsUpdated = [];
    let detailRenders = 0;
    const hydratorCalls = [];
    const rutStates = [];

    const loader = createDataLoader({
      store,
      clinical,
      encryptedVault,
      sessionCache: {
        readRange,
        writeRange: async (p) => {
          written.push(p);
          return true;
        },
        purge: async () => {},
      },
      hydrator: {
        cancel: () => hydratorCalls.push("cancel"),
        hydrateVisible: (n) => hydratorCalls.push(`visible:${n}`),
        hydrateAllRemaining: () => hydratorCalls.push("all"),
        enqueueTargets: (t) => hydratorCalls.push(`enqueue:${t.length}`),
      },
      showWorkspace: () => {},
      showToast: (m) => toasts.push(m),
      onSessionLost: (m) => lost.push(m),
      onRowUpdated: (a) => rowsUpdated.push(a.id),
      onRenderDetail: () => {
        detailRenders += 1;
      },
      setRefreshing: () => {},
      syncCustomDateInputs: () => {},
      onRutLookupState: (s) => rutStates.push(s),
      callBridge,
    });

    return { store, loader, written, toasts, lost, rowsUpdated, getDetailRenders: () => detailRenders, hydratorCalls, rutStates };
  }

  // 1. Historical custom date range strictly older than 7d -> cache hit skips revalidation & exposes range bounds
  const oldAtt = clinical.normalizeAttention({
    Id: 301,
    IdCita: 401,
    Fecha: "20240110 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Historico",
    EstadoAtencion: 1,
  });
  let bridgeCalls = 0;
  const h1 = makeHarness({
    readRange: async () => ({ attentions: [oldAtt], rawCount: 1, hitCap: false }),
    callBridge: async () => {
      bridgeCalls += 1;
      return { ok: true };
    },
  });
  assert.deepEqual(h1.loader.getActiveRangeBounds(), { rangeFromTs: 0, rangeToTs: Infinity });
  h1.store.state.datePresetDays = -1;
  h1.store.setCustomDateInputs("2024-01-01", "2024-01-31");
  await h1.loader.loadMyAttentions();
  assert.equal(bridgeCalls, 0);
  assert.ok(h1.loader.getActiveRangeBounds().rangeFromTs > 0);
  assert.ok(h1.hydratorCalls.includes("enqueue:1"));

  // icFilter forces hydrateAllRemaining
  h1.store.state.icFilter = true;
  await h1.loader.loadMyAttentions();
  assert.ok(h1.hydratorCalls.includes("all"));
  h1.loader.resetTransientState();
  assert.deepEqual(h1.loader.getActiveRangeBounds(), { rangeFromTs: 0, rangeToTs: Infinity });

  // 2. Cached revalidation failure modes (non-session error -> stale, ABORTED -> silent, SESSION_EXPIRED -> onSessionLost, throw -> stale)
  const recentAtt = clinical.normalizeAttention({
    Id: 302,
    IdCita: 402,
    Fecha: clinical.formatRayenDateParam(new Date(), false),
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Reciente",
    EstadoAtencion: 2,
  });
  for (const mode of ["error", "abort", "session", "throw"]) {
    const h = makeHarness({
      readRange: async () => ({ attentions: [recentAtt], rawCount: 1, hitCap: false }),
      callBridge: async () => {
        if (mode === "throw") throw new Error("network down");
        if (mode === "abort") return { ok: false, code: "ABORTED" };
        if (mode === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Expiró" };
        return { ok: false, code: "API_ERROR", error: "502" };
      },
    });
    h.store.state.datePresetDays = 7; // exercises <= revalidateRecentDays branch
    await h.loader.loadMyAttentions();
    if (mode === "error" || mode === "throw") {
      assert.equal(h.store.state.myStale, true);
      assert.equal(h.toasts.length, 1);
    } else if (mode === "session") {
      assert.equal(h.lost.length, 1);
    } else {
      assert.equal(h.store.state.myStale, false);
      assert.equal(h.lost.length, 0);
    }
  }

  // 3. Full fetch partial result must NOT overwrite session cache; ABORTED & throw handled cleanly
  const hPartial = makeHarness({
    callBridge: async () => ({
      ok: true,
      session,
      partial: true,
      attentions: [
        { Id: 303, IdCita: 403, Fecha: "20261201 100000", RutPaciente: "111111111", NombreCompleto: "Parcial", EstadoAtencion: 2 },
      ],
    }),
  });
  await hPartial.loader.loadMyAttentions({ forceFull: true });
  assert.equal(hPartial.store.state.myPartial, true);
  assert.equal(hPartial.written.length, 0, "Partial range must not persist to sessionCache");

  const hFullErr = makeHarness({
    callBridge: async () => {
      throw new Error("boom");
    },
  });
  await hFullErr.loader.loadMyAttentions({ forceFull: true });
  assert.match(hFullErr.store.state.myError, /boom/);

  const hFullAbort = makeHarness({
    callBridge: async () => ({ ok: false, code: "ABORTED" }),
  });
  await hFullAbort.loader.loadMyAttentions({ forceFull: true });
  assert.equal(hFullAbort.store.state.myError, "");

  // 4. ensureAttentionDetail: early returns, RAM cache hit, encryptedVault full & partial hits, errors
  const vaultPuts = [];
  let vaultMode = "full";
  let detailBridgeCalls = 0;
  let detailBehavior = "ok";
  const hDetail = makeHarness({
    encryptedVault: {
      getClosedEncounter: async () => {
        if (vaultMode === "full") {
          return {
            detail: { Indicaciones: [{ IndicacionesGenerales: "Desde bóveda" }] },
            fullAttention: { Id: 501, Recetas: [{ Id: 11, TipoReceta: "Crónica" }] },
            idUsuario: 700,
          };
        }
        if (vaultMode === "partial") {
          return {
            detail: null,
            fullAttention: { Id: 502, Recetas: [{ Id: 12, TipoReceta: "Crónica" }] },
            idUsuario: 701,
          };
        }
        return null;
      },
      putClosedEncounter: async (_s, att, data) => {
        vaultPuts.push({ id: att.id, data });
      },
    },
    callBridge: async (msg) => {
      detailBridgeCalls += 1;
      if (detailBehavior === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Sesión expirada" };
      if (detailBehavior === "error") return { ok: false, code: "API_ERROR", error: "Falla detalle" };
      if (detailBehavior === "throw") throw new Error("timeout detail");
      return { ok: true, idUsuario: 701, detail: { Indicaciones: [{ IndicacionesGenerales: "Fresh" }] }, msg };
    },
  });

  // Early returns (null, scheduledOnly, integration, vaccine, already hydrated)
  await hDetail.loader.ensureAttentionDetail(null);
  await hDetail.loader.ensureAttentionDetail({ id: -1, isScheduledOnly: true, flags: {} });
  await hDetail.loader.ensureAttentionDetail({ id: 1, flags: { esIntegracion: true } });
  await hDetail.loader.ensureAttentionDetail({ id: 2, flags: { esVacuna: true } });
  await hDetail.loader.ensureAttentionDetail({ id: 3, detailLoaded: true, docsHydrated: true, flags: {} });
  assert.equal(detailBridgeCalls, 0);

  // Full vault hit -> 0 bridge calls
  const closedAtt1 = clinical.normalizeAttention({
    Id: 501, IdCita: 601, Fecha: "20261101 100000", RutPaciente: "111111111", NombreCompleto: "Cerrada 1", EstadoAtencion: 2,
  });
  const closedAtt2 = clinical.normalizeAttention({
    Id: 502, IdCita: 602, Fecha: "20261102 100000", RutPaciente: "111111111", NombreCompleto: "Cerrada 2", EstadoAtencion: 2,
  });
  const closedAtt3 = clinical.normalizeAttention({
    Id: 503, IdCita: 603, Fecha: "20261103 100000", RutPaciente: "111111111", NombreCompleto: "Cerrada 3", EstadoAtencion: 2,
  });
  hDetail.store.state.myAttentions = [closedAtt1, closedAtt2, closedAtt3];
  hDetail.store.pinAttention(501);
  await hDetail.loader.ensureAttentionDetail(closedAtt1);
  assert.equal(detailBridgeCalls, 0);
  assert.equal(hDetail.store.findAttentionById(501).detailLoaded, true);

  // RAM detailCache + fullAttCache hit (fresh unhydrated copy referencing cached id)
  await hDetail.loader.ensureAttentionDetail({ ...closedAtt1, detailLoaded: false, docsHydrated: false });
  assert.equal(detailBridgeCalls, 0);

  // Partial vault hit (fullAttention only) -> hydrates docs then calls bridge once and writes to vault
  vaultMode = "partial";
  hDetail.store.pinAttention(502);
  await hDetail.loader.ensureAttentionDetail(closedAtt2);
  assert.equal(detailBridgeCalls, 1);
  assert.equal(vaultPuts.length, 1);

  // Detail bridge error, throw, and session lost
  vaultMode = "none";
  hDetail.store.pinAttention(503);
  detailBehavior = "error";
  await hDetail.loader.ensureAttentionDetail(closedAtt3);
  assert.equal(hDetail.store.findAttentionById(503).detailError, "Falla detalle");

  detailBehavior = "throw";
  await hDetail.loader.ensureAttentionDetail(closedAtt3);
  assert.match(hDetail.store.findAttentionById(503).detailError, /timeout detail/);

  detailBehavior = "session";
  await hDetail.loader.ensureAttentionDetail(closedAtt3);
  assert.equal(hDetail.lost.length, 1);

  // Clicking an unhydrated Iniciado scheduled-only row probes HYDRATE_PATIENT_ATTENTIONS and promotes it
  const openBridgeCalls = [];
  const hOpen = makeHarness({
    callBridge: async (msg) => {
      openBridgeCalls.push(msg.action);
      if (msg.action === clinical.ACTIONS.HYDRATE_PATIENT_ATTENTIONS) {
        return {
          ok: true,
          idUsuario: 7701,
          attentions: [
            {
              Id: 770001,
              IdCita: 88001,
              IdUsuarioAps: 7701,
              Fecha: "20261204 114000",
              RutPaciente: "145556667",
              NombreCompleto: "PACIENTE INICIADO CLICK",
              EstadoAtencion: 1,
              IdEstadoPacienteCita: 4,
              Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedadActual: "Nota abierta." }],
              Recetas: [{ Id: 66001, IdAtencion: 770001, TipoReceta: "Morbilidad", EsExterna: true }],
              OrdenAtencionInterna: [{ Id: 86001, IdAtencion: 770001, Motivo: "Control 3m" }],
            },
          ],
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_ATTENTION_DETAIL) {
        return { ok: true, idUsuario: 7701, detail: { Indicaciones: [{ IndicacionesGenerales: "Control" }] } };
      }
      return { ok: false };
    },
  });
  const initSched = clinical.normalizeScheduledAppointment(
    {
      Id: 88001,
      FechaHoraInicio: "20261204 113000",
      NombreUsuarioAps: "PACIENTE INICIADO CLICK",
      UsuarioAps: { Id: 7701, Rut: "145556667" },
      EstadoCita: { Id: 4, EsComenzado: true, Nombre: "Iniciado" },
    },
    hOpen.store.state.session
  );
  hOpen.store.state.myAttentions = [initSched];
  hOpen.store.pinAttention(initSched.id);
  await hOpen.loader.ensureAttentionDetail(initSched);
  assert.deepEqual(openBridgeCalls, [
    clinical.ACTIONS.HYDRATE_PATIENT_ATTENTIONS,
    clinical.ACTIONS.FETCH_ATTENTION_DETAIL,
  ]);
  const promotedClick = hOpen.store.findAttentionById(770001);
  assert.ok(promotedClick);
  assert.equal(promotedClick.isScheduledOnly, false);
  assert.equal(promotedClick.flags.abierta, true);
  assert.equal(promotedClick.detailLoaded, true);
  assert.deepEqual(
    clinical.getEmittedDocuments(promotedClick).map((d) => d.code),
    ["Rx", "OA"]
  );
  assert.equal(hOpen.store.state.pinnedId, 770001);

  // 5. loadPatientHistory & lookupPatientByRut branches
  let histBehavior = "ok";
  let rutBehavior = "ok";
  const hPat = makeHarness({
    callBridge: async (msg) => {
      if (msg.action === clinical.ACTIONS.LOOKUP_PATIENT_BY_RUT) {
        if (rutBehavior === "abort") return { ok: false, code: "ABORTED" };
        if (rutBehavior === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Sesión perdida" };
        if (rutBehavior === "notfound") return { ok: false, code: "USER_ID_NOT_FOUND" };
        if (rutBehavior === "throw") throw new Error("lookup boom");
        return {
          ok: true,
          patient: { idUsuario: 888, rutRaw: "123456785", patientName: "Paciente Buscado", birthDateRaw: "19900101" },
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_PATIENT_HISTORY) {
        if (histBehavior === "abort") return { ok: false, code: "ABORTED" };
        if (histBehavior === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Sin sesión" };
        if (histBehavior === "error") return { ok: false, code: "API_ERROR", error: "Falla historial" };
        if (histBehavior === "throw") throw new Error("hist boom");
        return {
          ok: true,
          idUsuario: 888,
          attentions: [
            { Id: 901, IdCita: 9901, Fecha: "20261201 100000", RutPaciente: "123456785", NombreCompleto: "Paciente Buscado", EstadoAtencion: 2 },
          ],
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_ATTENTION_DETAIL) {
        return { ok: true, idUsuario: 888, detail: { Indicaciones: [] } };
      }
      return { ok: false };
    },
  });

  // No context -> no-op
  await hPat.loader.loadPatientHistory();

  // Invalid RUN
  const badRut = await hPat.loader.lookupPatientByRut("123");
  assert.equal(badRut.ok, false);

  rutBehavior = "abort";
  assert.equal((await hPat.loader.lookupPatientByRut("12.345.678-5")).aborted, true);

  rutBehavior = "session";
  assert.equal((await hPat.loader.lookupPatientByRut("12.345.678-5")).ok, false);
  assert.equal(hPat.lost.length, 1);

  rutBehavior = "notfound";
  assert.equal((await hPat.loader.lookupPatientByRut("12.345.678-5")).ok, false);

  rutBehavior = "throw";
  assert.equal((await hPat.loader.lookupPatientByRut("12.345.678-5")).ok, false);

  // Full RUT lookup -> enters patient history & loads attentions
  rutBehavior = "ok";
  histBehavior = "ok";
  const found = await hPat.loader.lookupPatientByRut("12.345.678-5");
  assert.equal(found.ok, true);
  assert.equal(hPat.store.state.mode, "patientHistory");
  assert.equal(hPat.store.state.patientAttentions.length, 1);

  // Patient history error paths
  histBehavior = "abort";
  await hPat.loader.loadPatientHistory();
  assert.equal(hPat.store.state.patientError, "");

  histBehavior = "error";
  await hPat.loader.loadPatientHistory();
  assert.equal(hPat.store.state.patientError, "Falla historial");

  histBehavior = "throw";
  await hPat.loader.loadPatientHistory();
  assert.match(hPat.store.state.patientError, /hist boom/);

  histBehavior = "session";
  await hPat.loader.loadPatientHistory();
  assert.equal(hPat.lost.length, 2);
});
