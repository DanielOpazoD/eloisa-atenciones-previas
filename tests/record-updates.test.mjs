import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { sanitizePreferences, serializePreferences, nextTheme } from "../ui/preferences.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

// Synthetic data only (0 PHI).
const SESSION = { loggedIn: true, fnpId: 439550, nodeId: 5576 };
const raw = (over = {}) => ({
  Id: 4001,
  IdCita: 7001,
  Fecha: "20261204 090000",
  NombreCompleto: "PACIENTE SINTETICO PRUEBA",
  RutPaciente: "123456785",
  EstadoAtencion: 2,
  ...over,
});
const att = (over = {}, extra = {}) => ({ ...clinical.normalizeAttention(raw(over)), ...extra });

test("a refetched record keeps what was hydrated and adopts what changed in Eloísa", () => {
  const fresh = att({ IdUsuario: 0 });
  assert.equal(clinical.reconcileRevalidatedAttention(undefined, fresh), fresh, "new record: the fresh copy");

  const wasOpen = att({ EstadoAtencion: 1 }, { idUsuario: 77, docsHydrated: true });
  const reopened = clinical.reconcileRevalidatedAttention(wasOpen, fresh);
  assert.equal(reopened.docsHydrated, false, "an open attention reads its documents again");
  assert.equal(reopened.idUsuario, 77, "the resolved user id is never lost");

  const notHydrated = att({}, { idUsuario: 77 });
  assert.equal(clinical.reconcileRevalidatedAttention(notHydrated, fresh).idUsuario, 77);

  const hydrated = att(
    { Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Diagnostico sintetico A" }] },
    { docsHydrated: true, recetas: [{ id: 700 }] }
  );
  const amended = att({
    Enmendacion: [{ MotivoEnmendacion: "Enmienda sintetica", FuncionarioEnmendacion: "Profesional Prueba" }],
    ObservacionPostCierre: "Nota sintetica posterior",
    Diagnosticos: [],
  });
  const merged = clinical.reconcileRevalidatedAttention(hydrated, amended);
  assert.deepEqual(merged.recetas, [{ id: 700 }], "hydrated documents stay");
  assert.equal(merged.diagnosticos.length, 1, "the longer diagnosis list wins");
  assert.equal(merged.enmendaciones.length, 1);
  assert.equal(merged.flags.enmendada, true);
  assert.equal(merged.observacionPostCierre, "Nota sintetica posterior");
  assert.match(merged.searchIndex, /enmienda sintetica|nota sintetica/i);
  assert.equal(hydrated.enmendaciones.length, 0, "inputs are never mutated");
});

test("attention meta only fills the user id and moves the padlock with the attention state", () => {
  const closed = att({ EstadoAtencion: 2 }, { idUsuario: 55 });
  const same = clinical.withAttentionMeta(closed, { idUsuario: 99 });
  assert.equal(same.changed, false, "a resolved user id is not replaced");
  assert.equal(same.updated, closed);

  const scheduled = att({ EstadoAtencion: 0, IdEstadoPacienteCita: 0 });
  const opened = clinical.withAttentionMeta(scheduled, { idUsuario: 99, estadoAtencion: 1 });
  assert.equal(opened.changed, true);
  assert.equal(opened.visualChanged, true);
  assert.equal(opened.updated.idUsuario, 99);
  assert.equal(opened.updated.flags.abierta, true);
  assert.equal(scheduled.flags.abierta, false);
});

test("a saved anamnesis opens the record and turns an appointment into its new attention", () => {
  const appointmentOnly = att({}, { isScheduledOnly: true, id: -7001, estadoAtencion: 0 });
  const saved = clinical.withSavedAnamnesis(appointmentOnly, {
    attId: 4555,
    motivo: "  Control sintetico ",
    historia: "Texto sintetico",
  });
  assert.equal(saved.id, 4555);
  assert.equal(saved.isScheduledOnly, false);
  assert.equal(saved.estadoAtencion, 1);
  assert.equal(saved.flags.abierta, true);
  assert.equal(saved.anamnesis[0].motivo, "Control sintetico");
  assert.match(saved.searchIndex, /control sintetico/);

  const cleared = clinical.withSavedAnamnesis(att(), { attId: 4001 });
  assert.deepEqual(cleared.anamnesis, [], "empty text leaves no empty anamnesis block");
});

test("regression: a saved anamnesis shows at once while the future agenda is on screen", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: SESSION, rawAttentions: [raw({ EstadoAtencion: 1 })] });
  store.applyUpcomingAppointments(
    [
      {
        Id: 9001,
        FechaHoraInicio: "20261207 093000",
        NombreUsuarioAps: "PACIENTE SINTETICO UNO",
        UsuarioAps: { Id: 1, Rut: "111111111" },
        EstadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendada" },
      },
    ],
    { fromTs: new Date(2026, 11, 5).getTime(), throughTs: new Date(2026, 11, 19).getTime() }
  );
  assert.equal(store.getActiveSourceList().length, 2, "agenda above the list");
  const facetsBefore = store.getFilterFacets();
  assert.equal(store.getFilterFacets(), facetsBefore, "derived values are reused while nothing changes");

  store.applySavedAnamnesis({ attId: 4001, idCita: 7001, motivo: "Control sintetico", historia: "Texto" });
  assert.equal(store.findAttentionById(4001).anamnesis[0]?.motivo, "Control sintetico");
  assert.equal(
    store.getVisibleAttentions().find((a) => a.id === 4001).anamnesis[0]?.motivo,
    "Control sintetico",
    "the list shows the saved text, not the cached merged copy"
  );
  assert.notEqual(store.getFilterFacets(), facetsBefore, "facets follow the new record");
});

test("view preferences: only valid values are adopted and privacy mode is never stored", () => {
  assert.deepEqual(sanitizePreferences(null), {});
  assert.deepEqual(
    sanitizePreferences({
      datePresetDays: 7,
      viewMode: "grid",
      splitRatio: 0.5,
      historySplitRatio: 0.95,
      followActivePatient: "yes",
      theme: "auto",
      density: "huge",
      privacyMode: true,
    }),
    { datePresetDays: 7, splitRatio: 0.5, theme: "auto" }
  );
  assert.equal("privacyMode" in serializePreferences({ privacyMode: true }), false);
  assert.deepEqual(["light", "dark", "auto", "other"].map(nextTheme), ["dark", "auto", "light", "light"]);
});

test("HYDRATE_PATIENT_ATTENTIONS falls back to open Atencion + HistorialAtencionDetalle when HistorialAtencion omits an Iniciado cita", async () => {
  const { createContentBridge } = require("../content.js");
  const Contracts = require("../lib/rayen-contracts.js");
  const calls = [];
  const sessionJson = JSON.stringify({
    accessToken: "tok-synthetic",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
    funcionarioPrestador: JSON.stringify({ id: 439550 }),
    nombre: "Dr.",
    apellidoPaterno: "Prueba",
  });
  const storage = { getItem: (k) => (k === "userSession" ? sessionJson : null) };
  const jsonResp = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
  const bridge = createContentBridge({
    contracts: Contracts,
    storage,
    origin: "https://example.invalid",
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("FichaClinica/HistorialAtencionDetalle")) {
        return jsonResp({
          Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Cefalea" }],
          Recetas: [{ Id: 5001, TipoReceta: "Morbilidad", EsExterna: true }],
          OrdenAtencionInterna: [{ Id: 6001, Motivo: "Control 3 meses" }],
          DerivacionesSolicitadas: [{ Id: 7001, Solicitud: "Neurología adulto" }],
        });
      }
      if (url.includes("FichaClinica/HistorialAtencion")) {
        return jsonResp([]);
      }
      if (url.includes("FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=8801")) {
        return jsonResp([
          {
            Id: 759999,
            IdCita: 8801,
            IdUsuarioAps: 9901,
            IdNodo: 5576,
            Estado: 1,
            FechaYHoraInicio: "20261204 113500",
            Anamnesis: { MotivoConsulta: "Control patologías", HistoriaEnfermedad: "Anamnesis abierta." },
          },
        ]);
      }
      return jsonResp([]);
    },
  });

  const res = await bridge.handleAction({
    action: Contracts.ACTIONS.HYDRATE_PATIENT_ATTENTIONS,
    idUsuario: 9901,
    idCita: 8801,
    fechaRaw: "20261204 113000",
    includeOpenByCita: true,
    scheduledCitaIds: [8801],
  });

  assert.equal(res.ok, true);
  assert.equal(res.attentions.length, 0);
  assert.equal(res.openFallbacks.length, 1);
  assert.equal(res.openFallbacks[0].fullAttention.Id, 759999);
  assert.equal(res.openFallbacks[0].fullAttention.Anamnesis[0].MotivoConsulta, "Control patologías");
  assert.equal(res.openFallbacks[0].detail.Recetas[0].Id, 5001);
  assert.equal(res.openFallbacks[0].detail.OrdenAtencionInterna[0].Id, 6001);
  assert.ok(calls.some((u) => u.includes("IdCita=8801;EsPacientesCitados=true")));
  assert.ok(calls.some((u) => u.includes("HistorialAtencionDetalle")));
});
