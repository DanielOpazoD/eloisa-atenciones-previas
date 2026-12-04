import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

test("store filters, replaces, and clears clinical memory cleanly", () => {
  const store = createStore({ LruCache, RequestGate, clinical });

  const a1 = clinical.normalizeAttention({
    Id: 101,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Alfa",
    TipoDeAtencion: "TLM Reumatología",
    EspecialidadesDerivadas: [{ Id: 901, Descripcion: "Reumatología" }],
    Anamnesis: [{ MotivoConsulta: "Tos", HistoriaEnfermedadActual: "Bronquitis" }],
  });
  const a2 = clinical.normalizeAttention({
    Id: 102,
    Fecha: "20261202 100000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Beta",
    TipoDeAtencion: "Medicina Interna CAE - Consulta Nueva",
    Anamnesis: [],
  });

  store.state.myAttentions = [a1, a2];
  store.state.detailCache.set(101, { detail: { Indicaciones: [] }, idUsuario: 55 });

  assert.equal(store.getVisibleAttentions().length, 2);
  store.setAttentionTypeFilter("tlm:reumatologia");
  assert.equal(store.getVisibleAttentions().length, 1);
  assert.equal(store.getVisibleAttentions()[0].id, 101);

  store.setIcFilter("__ANY__");
  assert.equal(store.getVisibleAttentions().length, 1);
  store.clearClinicalFilters();
  assert.equal(store.getVisibleAttentions().length, 2);
  assert.equal(store.getFilterFacets().tlmTotal, 1);
  assert.equal(store.getFilterFacets().icTotal, 1);

  const enriched = clinical.mergeAttentionDetail(a1, {
    Indicaciones: [{ IndicacionesGenerales: "Reposo e hidratación" }],
  });
  store.replaceAttention(enriched);
  assert.equal(store.findAttentionById(101).indicaciones.length, 1);

  const tok = store.patientGate.next();
  store.clearClinicalMemory();
  assert.equal(store.state.myAttentions.length, 0);
  assert.equal(store.state.detailCache.size, 0);
  assert.equal(store.patientGate.isCurrent(tok), false);
});

test("store applyPreferences validates bounds and ignores invalid values", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyPreferences({
    hoverPreviewEnabled: false,
    datePresetDays: 90,
    viewMode: "patients",
    splitRatio: 0.99, // out of bounds, should be ignored
  });

  assert.equal(store.state.hoverPreviewEnabled, false);
  assert.equal(store.state.datePresetDays, 90);
  assert.equal(store.state.viewMode, "patients");
  assert.equal(store.state.splitRatio, 0.36);
});

test("store patchAttentionMeta and applyFullAttention update state immutably", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  const orig = clinical.normalizeAttention({
    Id: 201,
    IdCita: 301,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Inmutable",
    EstadoAtencion: 0,
    IdEstadoPacienteCita: 0,
  });
  store.state.myAttentions = [orig];

  const { updated, visualChanged } = store.patchAttentionMeta(201, {
    idUsuario: 999,
    estadoAtencion: 1,
  });

  assert.equal(visualChanged, true);
  assert.equal(updated.idUsuario, 999);
  assert.equal(updated.flags.abierta, true);
  // Original snapshot must NOT be mutated
  assert.equal(orig.idUsuario, 0);
  assert.equal(orig.flags.abierta, false);

  const hydrated = store.applyFullAttention(
    201,
    {
      Id: 201,
      Fecha: "20261203 100000",
      RutPaciente: "111111111",
      NombreCompleto: "Paciente Inmutable",
      Recetas: [{ Id: 4001, TipoReceta: "Crónica", EstadoReceta: "Activa" }],
    },
    999
  );
  assert.equal(hydrated.docsHydrated, true);
  assert.equal(hydrated.recetas.length, 1);
  assert.equal(store.state.fullAttCache.has(201), true);
});

test("reactive store actions emit exact dirty slices without external state writes", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  const emitted = [];
  const unsub = store.subscribe((slices) => emitted.push([...slices].sort()));

  store.setSearchQuery("hipertension");
  store.setAttentionTypeFilter("tlm:nefrologia");
  store.setIcFilter("__ANY__");
  store.clearClinicalFilters();
  store.togglePin(501);
  store.setSplitRatio(0.45);
  store.commitSplitRatio();
  store.toggleHoverPreview();
  store.setPrivacyMode(true);
  store.exitPatientHistory();

  unsub();
  store.setPrivacyMode(false); // unsubscribed: must not fire

  assert.deepEqual(emitted, [
    ["detail", "list"],
    ["header", "list"],
    ["header", "list"],
    ["header", "list"],
    ["detail", "selection"],
    ["split"],
    ["prefs"],
    ["header", "prefs"],
    ["header"],
    ["detail", "header", "list"],
  ]);
  assert.equal(store.state.privacyMode, false);
});
