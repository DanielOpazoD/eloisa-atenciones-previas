import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import { createAiSourcePicker } from "../ui/ai-source-picker.js";
import { createAiAssistantModal } from "../ui/ai-assistant-modal.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

function makeAttention(overrides = {}) {
  return clinical.normalizeAttention({
    Id: 9101,
    IdCita: 9201,
    IdUsuario: 88001,
    Fecha: "20261125 110000",
    NombreCompleto: "LORENA PATRICIA CONTRERAS VILLALOBOS",
    RutPaciente: "153456782",
    FechaNacimiento: "19790822",
    IdSexo: 2,
    TipoDeAtencion: "Control Medicina Interna",
    FuncionariosPrestadores: [{ Id: 1, NombreCompleto: "DR PABLO ESPINOZA", Instrumento: "Médico Cirujano" }],
    Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipotiroidismo primario (Confirmada)" }],
    Anamnesis: [{ Id: 1, MotivoConsulta: "Control tiroideo", HistoriaEnfermedadActual: "Eutiroidea con levotiroxina." }],
    Prescripciones: [
      { Id: 1, IdReceta: 510, Descripcion: "Levotiroxina Sodica 75 mcg Comprimidos: 1 comprimido cada 24 horas" },
    ],
    Alergias: [{ Id: 1, Descripcion: "Penicilina" }],
    ...overrides,
  });
}

const FARMACOS = [
  { descripcion: "Levotiroxina 75 mcg Comprimidos", fechaTs: new Date(2026, 9, 26).getTime(), isExternal: false },
  { descripcion: "Atorvastatina 20 mg Comprimidos", fechaTs: new Date(2026, 10, 25).getTime(), isExternal: true },
  { descripcion: "levotiroxina 75 mcg comprimidos", fechaTs: 0 },
];

const LABS = [
  {
    date: "20/11/2026",
    summary: "Lab HHR (20-11-2026): TSH 5 T4L 1.2 Creat 1.8",
    abnormal: ["TSH 5,0 uUI/mL (alto; ref 0,27 - 4,20)"],
  },
  { date: "sin fecha", summary: "", abnormal: [] },
];

const IMAGING = [
  {
    date: "05-11-2026 10:00",
    label: "TAC de Tórax",
    text: "TAC de Tórax (05-11-2026).\n\nInformado para Lorena Contreras, RUT 15.345.678-2",
    findings: "Paciente Lorena Contreras, RUT 15.345.678-2.\nSin nódulos pulmonares.",
    impression: "Estudio normal. Informa Dr. Radiologo Sintetico.",
  },
  { date: "01-01-2020", label: "TAC sin cuerpo", text: "Texto libre con cabecera", findings: "", impression: "" },
];

test("normalizeAiSourceSelection keeps valid ids and falls back to privacy-first defaults", () => {
  assert.deepEqual(clinical.normalizeAiSourceSelection(undefined), ["antecedentes", "farmacos"]);
  assert.deepEqual(clinical.normalizeAiSourceSelection("laboratorio"), ["antecedentes", "farmacos"]);
  assert.deepEqual(clinical.normalizeAiSourceSelection(["imagenes", "x", "antecedentes"]), ["antecedentes", "imagenes"]);
  assert.deepEqual(clinical.normalizeAiSourceSelection([]), []);
  // Sources that leave Eloísa are opt-in.
  assert.deepEqual(
    clinical.AI_CONTEXT_SOURCES.filter((s) => s.external).map((s) => [s.id, s.defaultOn]),
    [["laboratorio", false], ["imagenes", false]]
  );
});

test("buildAiExtraSections de-identifies every source and uses relative dates only", () => {
  const att = makeAttention();
  const knownIds = clinical.extractKnownIdentifiers([att], null);
  const counters = {};
  const sections = clinical.buildAiExtraSections({
    sources: { farmacosEnUso: FARMACOS, labs: LABS, imaging: IMAGING },
    knownIds,
    refTs: att.fechaTs,
    counters,
  });
  assert.deepEqual(sections.map((s) => s.id), ["farmacos", "laboratorio", "imagenes"]);

  const [farmacos, labs, imaging] = sections;
  assert.deepEqual(farmacos.items, [
    "Levotiroxina 75 mcg Comprimidos (T-30d)",
    "Atorvastatina 20 mg Comprimidos (T-0d, receta externa)",
  ]);
  assert.match(farmacos.markdown, /^## Fármacos en uso \(registro longitudinal\)\n- Levotiroxina/);

  // Facility lead and absolute date are dropped; out-of-range values are appended.
  assert.deepEqual(labs.items, [
    "T-5d: TSH 5 T4L 1.2 Creat 1.8 | Fuera de rango: TSH 5,0 uUI/mL (alto; ref 0,27 - 4,20)",
  ]);

  // Only the structured body goes out, and it is scrubbed like encounter text.
  assert.equal(imaging.items.length, 1);
  assert.match(imaging.items[0], /^T-20d · TAC de Tórax: Hallazgos: /);
  assert.match(imaging.items[0], /Sin nódulos pulmonares\. Impresión: Estudio normal\./);
  const all = sections.map((s) => s.markdown).join("\n");
  assert.doesNotMatch(all, /Lorena|Contreras|15\.345\.678|Radiologo|HHR|2026/i);
  assert.match(all, /\[PACIENTE\]/);
  assert.match(all, /\[RUT\]/);
  assert.match(all, /\[PROFESIONAL\]/);
  assert.ok(counters.patientName >= 1 && counters.rut >= 1);
  assert.equal(clinical.verifyDeidentifiedText(all, knownIds).safe, true);

  assert.deepEqual(clinical.buildAiExtraSections({ sources: null }), []);
  assert.deepEqual(clinical.buildAiExtraSections({ sources: { farmacosEnUso: [], labs: null, imaging: [] } }), []);

  const many = Array.from({ length: 40 }, (_, i) => ({ descripcion: `Farmaco sintetico ${i + 1}`, fechaTs: 0 }));
  const capped = clinical.buildAiExtraSections({ sources: { farmacosEnUso: many } });
  assert.equal(capped[0].items.length, clinical.AI_SOURCE_LIMITS.farmacos);
  assert.match(capped[0].items[0], /\(fecha no registrada\)$/);
});

test("buildAiPromptBundle appends the ticked sources, counts their tokens and stays fail-closed", () => {
  const att = makeAttention();
  const base = clinical.buildAiPromptBundle({ attentions: att });
  assert.equal(base.verification.safe, true);
  assert.match(base.contextMarkdown, /## Antecedentes consolidados/);
  assert.ok(base.sourceTokens.antecedentes > 0);
  assert.equal(base.sourceTokens.laboratorio, undefined);
  assert.equal(base.caseJson.additionalSources, undefined);

  const full = clinical.buildAiPromptBundle({
    attentions: [att],
    extraSources: { farmacosEnUso: FARMACOS, labs: LABS, imaging: IMAGING },
  });
  assert.equal(full.verification.safe, true);
  assert.match(full.userPrompt, /## Fármacos en uso \(registro longitudinal\)/);
  assert.match(full.userPrompt, /## Laboratorio reciente \(resultados validados\)\n- T-5d: TSH 5/);
  assert.match(full.userPrompt, /## Informes de imágenes\n- T-20d · TAC de Tórax/);
  assert.doesNotMatch(full.userPrompt, /Lorena|Contreras|15\.345\.678|153456782/i);
  assert.ok(full.tokenEstimate > base.tokenEstimate);
  for (const id of ["antecedentes", "farmacos", "laboratorio", "imagenes"]) {
    assert.ok(full.sourceTokens[id] > 0, `tokens for ${id}`);
  }
  assert.deepEqual(full.caseJson.additionalSources.map((s) => s.id), ["farmacos", "laboratorio", "imagenes"]);
  assert.equal(clinical.verifyDeidentifiedText(JSON.stringify(full.caseJson), null).safe, true);
  // The audit counts what was masked inside the extra sources too.
  assert.ok(full.audit.redactionsCount > base.audit.redactionsCount);

  const withoutAnt = clinical.buildAiPromptBundle({ attentions: att, includeAntecedentes: false });
  assert.doesNotMatch(withoutAnt.contextMarkdown, /## Antecedentes consolidados/);
  assert.equal(withoutAnt.sourceTokens.antecedentes, 0);
  assert.deepEqual(withoutAnt.caseJson.antecedentes, {});
  assert.ok(withoutAnt.tokenEstimate < base.tokenEstimate);
});

test("source picker loads ticked sources lazily, reports unavailable ones and remembers the choice", async () => {
  const domEnv = installFakeDom();
  try {
    const saved = new Map();
    const changes = [];
    const calls = [];
    const att = makeAttention();
    const picker = createAiSourcePicker({
      clinical,
      loadExtras: async () => {
        calls.push("extras");
        return { farmacosEnUso: FARMACOS };
      },
      clinicalSources: {
        getLabResults: async (target, opts) => {
          calls.push(`lab:${opts.maxOrders}`);
          return { ok: true, entries: LABS };
        },
        getImagingReports: async () => {
          calls.push("imaging");
          return { ok: false, reason: "MMRAD sin permiso de acceso en este navegador" };
        },
      },
      loadStoredValue: async (key) => saved.get(key),
      saveStoredValue: (key, value) => saved.set(key, value),
      onChange: (info) => changes.push(info.userToggled),
    });
    const bundleFor = () => clinical.buildAiPromptBundle({ attentions: att, ...picker.getBundleOptions() });

    await picker.loadPreferences();
    picker.setPatient(att, "u:88001");
    assert.deepEqual(picker.getBundleOptions(), {
      includeAntecedentes: true,
      extraSources: { farmacosEnUso: null, labs: null, imaging: null },
    });

    const loading = picker.ensureLoaded();
    assert.equal(picker.isLoading(), true);
    let row = picker.buildRow(bundleFor());
    assert.match(collectText(row), /Fármacos en uso cargando…/);
    await loading;
    assert.equal(picker.isLoading(), false);
    assert.deepEqual(calls, ["extras"]);
    assert.equal(picker.getBundleOptions().extraSources.farmacosEnUso.length, 3);

    row = picker.buildRow(bundleFor());
    assert.match(collectText(row), /Fuentes/);
    assert.match(collectText(row), /Antecedentes ~\d+/);
    assert.match(collectText(row), /Fármacos en uso ~\d+/);
    assert.match(collectText(row), /~[\d.]+ tok/);
    assert.equal(row.querySelector('[data-ai-source="laboratorio"]').checked, false);
    assert.equal(row.querySelector('[data-ai-source="farmacos"]').checked, true);

    // Ticking the optional services reads them once and persists the selection.
    for (const id of ["laboratorio", "imagenes"]) {
      const box = row.querySelector(`[data-ai-source="${id}"]`);
      box.checked = true;
      box.dispatch("change");
    }
    await picker.whenSettled();
    assert.deepEqual(calls, ["extras", `lab:${clinical.AI_SOURCE_LIMITS.labOrders}`, "imaging"]);
    assert.deepEqual(saved.get(clinical.AI_SOURCES_STORAGE_KEY), ["antecedentes", "farmacos", "laboratorio", "imagenes"]);
    assert.ok(changes.includes(true));

    const bundle = bundleFor();
    assert.match(bundle.contextMarkdown, /## Laboratorio reciente/);
    assert.doesNotMatch(bundle.contextMarkdown, /## Informes de imágenes/);
    row = picker.buildRow(bundle);
    assert.match(collectText(row), /Laboratorio ~\d+/);
    assert.match(collectText(row), /Imágenes no disponible/);
    assert.match(collectText(row), /Imágenes: MMRAD sin permiso de acceso en este navegador/);

    // Unticking removes the source from the context without another request.
    const antBox = row.querySelector('[data-ai-source="antecedentes"]');
    antBox.checked = false;
    antBox.dispatch("change");
    assert.equal(picker.getBundleOptions().includeAntecedentes, false);
    assert.deepEqual(saved.get(clinical.AI_SOURCES_STORAGE_KEY), ["farmacos", "laboratorio", "imagenes"]);
    assert.equal(calls.length, 3);

    // Another patient never reuses what was read for the previous one.
    picker.setPatient(makeAttention({ Id: 9102, IdUsuario: 88002 }), "u:88002");
    assert.deepEqual(picker.getBundleOptions().extraSources, { farmacosEnUso: null, labs: null, imaging: null });

    // A saved selection is restored on the next panel session.
    const restored = createAiSourcePicker({
      clinical,
      loadStoredValue: async (key) => saved.get(key),
    });
    await restored.loadPreferences();
    assert.equal(restored.getBundleOptions().includeAntecedentes, false);
  } finally {
    domEnv.restore?.();
  }
});

test("AI assistant sends the ticked sources de-identified and waits for sources still loading", async () => {
  const domEnv = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const localStore = new Map([[clinical.AI_SOURCES_STORAGE_KEY, ["antecedentes", "farmacos", "laboratorio", "imagenes"]]]);
    const aiCalls = [];
    let releaseLabs = () => {};
    const labsGate = new Promise((resolve) => {
      releaseLabs = resolve;
    });
    const modal = createAiAssistantModal({
      modalEl,
      clinical,
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      loadSessionValue: async () => ({ anthropic: "sk-ant-test-key" }),
      callAiCompletion: async (payload) => {
        aiCalls.push(payload);
        return { ok: true, text: "Resumen sintético.", model: payload.model };
      },
      testAiConnection: async () => ({ ok: true }),
      loadPatientExtras: async () => ({ farmacosEnUso: FARMACOS }),
      clinicalSources: {
        getLabResults: async () => {
          await labsGate;
          return { ok: true, entries: LABS };
        },
        getImagingReports: async () => ({ ok: true, entries: IMAGING }),
      },
    });

    await modal.open(makeAttention(), { loggedIn: true, doctorName: "DR PABLO ESPINOZA" });
    assert.ok(modalEl.querySelector('[data-ai-sources="1"]'));
    assert.equal(modalEl.querySelector('[data-ai-source="laboratorio"]').checked, true);

    // Running while a ticked source is still loading waits instead of sending without it.
    modalEl.querySelector('[data-ai-action="run"]').dispatch("click");
    await tick();
    assert.equal(aiCalls.length, 0);
    assert.match(collectText(modalEl), /Leyendo las fuentes marcadas/);
    releaseLabs();
    await tick(30);

    assert.equal(aiCalls.length, 1);
    const sent = aiCalls[0].userPrompt;
    assert.match(sent, /## Fármacos en uso \(registro longitudinal\)/);
    assert.match(sent, /## Laboratorio reciente \(resultados validados\)/);
    assert.match(sent, /## Informes de imágenes/);
    assert.doesNotMatch(sent, /Lorena|Contreras|15\.345\.678|153456782|Espinoza/i);
    assert.equal(modal.getLastBundle().verification.safe, true);
    assert.match(collectText(modalEl.querySelector('[data-ai-sources="1"]')), /Laboratorio ~\d+/);
    modal.close();
  } finally {
    domEnv.restore?.();
  }
});
