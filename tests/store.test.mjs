import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createStore } from "../ui/store.js";

const require = createRequire(import.meta.url);
const clinical = require("../lib/clinical.js");
const { LruCache, RequestGate } = require("../lib/lru.js");

test("store filters, replaces, and clears clinical memory cleanly", () => {
  const store = createStore({ LruCache, RequestGate, clinical });

  const a1 = clinical.normalizeAttention({
    Id: 101,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Alfa",
    Anamnesis: [{ MotivoConsulta: "Tos", HistoriaEnfermedadActual: "Bronquitis" }],
  });
  const a2 = clinical.normalizeAttention({
    Id: 102,
    Fecha: "20261202 100000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Beta",
    Anamnesis: [],
  });

  store.state.myAttentions = [a1, a2];
  store.state.detailCache.set(101, { detail: { Indicaciones: [] }, idUsuario: 55 });

  assert.equal(store.getVisibleAttentions().length, 2);
  store.state.onlyWithAnamnesis = true;
  assert.equal(store.getVisibleAttentions().length, 1);
  assert.equal(store.getVisibleAttentions()[0].id, 101);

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
  assert.equal(store.state.splitRatio, 0.44);
});
