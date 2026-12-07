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

test("hydrator halts and notifies onSessionLost on SESSION_EXPIRED", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001 };
  store.state.mode = "mine";
  store.state.myAttentions = [makeBulkAtt(20, 120)];

  let expiredMsg = "";
  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    onSessionLost: (msg) => {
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

test("hydrator promotes scheduled-only Iniciado appointments to full open encounters with Rx, OA, IC and open padlock", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001, nodeId: 5576 };
  store.state.mode = "mine";

  const initiatedAppt = clinical.normalizeScheduledAppointment(
    {
      Id: 8801,
      FechaHoraInicio: "20261204 113000",
      NombreUsuarioAps: "PACIENTE ABIERTA PRUEBA",
      UsuarioAps: { Id: 9901, Rut: "145556667", FechaDeNacimiento: "19660410", IdSexo: 2 },
      EstadoCita: { Id: 4, EsComenzado: true, Nombre: "Iniciado" },
      TipoDeAtencion: { Nombre: "Medicina Interna CAE - Control" },
      Razon: { Nombre: "Control" },
    },
    store.state.session
  );
  const agendadoAppt = clinical.normalizeScheduledAppointment(
    {
      Id: 8802,
      FechaHoraInicio: "20261204 120000",
      NombreUsuarioAps: "PACIENTE AGENDADA PRUEBA",
      UsuarioAps: { Id: 9902, Rut: "156667778" },
      EstadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendado" },
    },
    store.state.session
  );

  assert.equal(initiatedAppt.id, -8801);
  assert.equal(initiatedAppt.docsHydrated, false, "Iniciado appointments must queue for open-encounter hydration");
  assert.equal(agendadoAppt.docsHydrated, true, "Agendado appointments must NOT queue for hydration");

  store.state.myAttentions = [initiatedAppt, agendadoAppt];
  store.pinAttention(initiatedAppt.id);

  const slicesSeen = [];
  store.subscribe((slices) => slicesSeen.push([...slices]));

  const bridgeCalls = [];
  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    callBridge: async (msg) => {
      bridgeCalls.push(msg);
      if (msg.action === "HYDRATE_PATIENT_ATTENTIONS") {
        assert.equal(msg.includeOpenByCita, true);
        assert.deepEqual(msg.scheduledCitaIds, [8801]);
        assert.equal(msg.attentionId, 0, "Negative synthetic ID must not be sent as attentionId");
        return {
          ok: true,
          idUsuario: 9901,
          attentions: [
            {
              Id: 759901,
              IdCita: 8801,
              IdUsuarioAps: 9901,
              Fecha: "20261204 113800",
              RutPaciente: "145556667",
              NombreCompleto: "PACIENTE ABIERTA PRUEBA",
              EstadoAtencion: 1,
              IdEstadoPacienteCita: 4,
              Anamnesis: [{ MotivoConsulta: "Control patologías", HistoriaEnfermedadActual: "Evolución sintética guardada." }],
              Diagnosticos: [{ Id: 11, DescripcionDiagnostico: "Hipotiroidismo (Confirmada)" }],
              Recetas: [{ Id: 61001, IdAtencion: 759901, TipoReceta: "Morbilidad", EsExterna: true }],
              Prescripciones: [{ Id: 71001, IdReceta: 61001, Descripcion: "Levotiroxina 50 mcg: 1 comp/día" }],
              OrdenAtencionInterna: [{ Id: 81001, IdAtencion: 759901, Motivo: "Control en 3 meses", FechaSugerida: "20270304 000000" }],
              EspecialidadesDerivadas: [{ Id: 91001, Descripcion: "Neurología adulto" }],
            },
          ],
        };
      }
      return { ok: true };
    },
  });

  await hydrator.hydrateVisible(25);

  assert.equal(bridgeCalls.length, 1, "Only the Iniciado appointment triggers hydration (Agendado skipped)");
  assert.equal(store.findAttentionById(-8801), null, "Synthetic row replaced by real Eloísa attention");
  const promoted = store.findAttentionById(759901);
  assert.ok(promoted);
  assert.equal(promoted.isScheduledOnly, false);
  assert.equal(promoted.flags.abierta, true, "Open padlock must remain active");
  assert.equal(promoted.appointmentStatus, "iniciado");
  assert.equal(promoted.razonCita, "Control", "Agenda metadata preserved on promotion");
  assert.equal(promoted.anamnesis[0]?.motivo, "Control patologías");
  assert.equal(promoted.diagnosticos.length, 1);
  assert.deepEqual(
    clinical.getEmittedDocuments(promoted).map((d) => d.code),
    ["Rx", "OA", "IC"],
    "Promoted open encounter emits Rx, OA and IC chips"
  );
  assert.equal(store.state.pinnedId, 759901, "Pinned selection migrates from synthetic ID to real ID");
  assert.ok(slicesSeen.some((s) => s.includes("list") && s.includes("detail")));
});

test("hydrator promotes scheduled-only Iniciado via openFallbacks when HistorialAtencion omits it", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.state.session = { loggedIn: true, fnpId: 100001, nodeId: 5576 };
  store.state.mode = "mine";

  const initiatedAppt = clinical.normalizeScheduledAppointment(
    {
      Id: 8899,
      FechaHoraInicio: "20261204 113000",
      NombreUsuarioAps: "PACIENTE FALLBACK PRUEBA",
      UsuarioAps: { Id: 9999, Rut: "145556667" },
      EstadoCita: { Id: 4, EsComenzado: true, Nombre: "Iniciado" },
    },
    store.state.session
  );
  store.state.myAttentions = [initiatedAppt];

  const hydrator = createHydrator({
    store,
    clinical,
    RequestGate,
    callBridge: async (msg) => {
      if (msg.action === "HYDRATE_PATIENT_ATTENTIONS") {
        return {
          ok: true,
          idUsuario: 9999,
          attentions: [],
          openFallbacks: [
            {
              idCita: 8899,
              fullAttention: {
                Id: 760100,
                IdCita: 8899,
                IdUsuarioAps: 9999,
                Fecha: "20261204 113500",
                EstadoAtencion: 1,
                IdEstadoPacienteCita: 4,
                Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedad: "Anamnesis desde Atencion." }],
              },
              detail: {
                Diagnosticos: [{ Id: 5, DescripcionDiagnostico: "Cefalea crónica" }],
                Recetas: [{ Id: 62001, TipoReceta: "Morbilidad", EsExterna: true }],
                OrdenAtencionInterna: [{ Id: 82001, Motivo: "Control médico", FechaSugerida: "20270304" }],
                DerivacionesSolicitadas: [{ Id: 92001, Solicitud: "Neurología adulto" }],
              },
            },
          ],
        };
      }
      return { ok: true };
    },
  });

  await hydrator.hydrateVisible(10);
  const promoted = store.findAttentionById(760100);
  assert.ok(promoted);
  assert.equal(promoted.isScheduledOnly, false);
  assert.equal(promoted.flags.abierta, true);
  assert.equal(promoted.detailLoaded, true);
  assert.equal(promoted.anamnesis[0]?.historia, "Anamnesis desde Atencion.");
  assert.deepEqual(
    clinical.getEmittedDocuments(promoted).map((d) => d.code),
    ["Rx", "OA", "IC"]
  );
});
