import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import { createReferralReportAction } from "../ui/referral-report.js";
import { createPatientSummaryModal } from "../ui/patient-summary-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { loadBundledPdfLib } from "./helpers/pdf-lib.mjs";

function makeAttention(overrides = {}) {
  return clinical.normalizeAttention({
    Id: 7701,
    IdCita: 8801,
    IdNodo: 5576,
    Fecha: "20261203 140000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Prueba",
    TipoDeAtencion: "Consulta Morbilidad",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico", Instrumento: "Médico" }],
    Diagnosticos: [
      { DescripcionDiagnostico: "Hipertensión arterial (Confirmada)" },
      { DescripcionDiagnostico: "Diabetes mellitus tipo 2 (Confirmada)" },
    ],
    Anamnesis: [{ MotivoConsulta: "Control crónico", HistoriaEnfermedadActual: "Evolución favorable" }],
    Recetas: [{ Id: 801, TipoReceta: "Crónica" }],
    Prescripciones: [
      { Id: 1, IdReceta: 801, Descripcion: "Losartán 50 mg Comprimidos: 1 Comprimido cada 12 horas por 30 días" },
      { Id: 2, IdReceta: 801, Descripcion: "Metformina 850 mg Comprimidos: 1 Comprimido cada 12 horas por 30 días" },
    ],
    OrdenAtencionInterna: [{ Id: 502, Motivo: "Control cardiovascular" }],
    EspecialidadesDerivadas: [{ Id: 901, Descripcion: "Cardiología" }],
    ...overrides,
  });
}

function makeSummary(attentions = [makeAttention()]) {
  const withAllergy = attentions.map((att) => ({
    ...att,
    antecedentes: { ...att.antecedentes, alergias: [{ text: "Penicilina" }], medicos: [{ text: "Asma" }] },
  }));
  return clinical.buildPatientLongitudinalSummary(withAllergy, { isFullHistory: true });
}

const LABS = {
  ok: true,
  entries: [
    {
      date: "01/12/2026",
      label: "01/12/2026 · Urg · SYSLAB",
      abnormal: ["Creatinina 1,8 mg/dL (alto; ref 0,60 - 1,10)", "Hemoglobina 10,1 g/dL (bajo; ref 12,0 - 16,0)"],
    },
    { date: "10/10/2026", label: "10/10/2026 · SYSLAB", abnormal: [] },
  ],
};

const IMAGING = {
  ok: true,
  entries: [
    {
      date: "05-11-2026 10:00",
      label: "TAC de Tórax",
      text: "TAC de Tórax (05-11-2026).\n\nHallazgos: Sin nódulos.\n\nImpresión: Estudio normal.",
      impression: "Estudio normal.",
    },
  ],
};

test("referral report model gathers diagnoses, medications, allergies, altered labs and imaging", () => {
  const model = clinical.buildReferralReportModel({
    summary: makeSummary(),
    labs: LABS,
    imaging: IMAGING,
    nodeName: "Hospital Sintetico",
    doctorName: "Dr. Sintetico",
    generatedAt: "06-12-2026 10:00",
  });
  assert.equal(model.title, "Informe de derivación");
  assert.equal(model.subtitle, "Hospital Sintetico · Eloísa");
  const facts = Object.fromEntries(model.facts);
  assert.equal(facts.Paciente, "Paciente Sintetico Prueba");
  assert.equal(facts.RUN, "12.345.678-5");
  assert.equal(facts["Emitido por"], "Dr. Sintetico");

  const byId = Object.fromEntries(model.sections.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(byId), [
    "alergias",
    "antecedentes",
    "diagnosticos",
    "farmacos",
    "laboratorio",
    "imagenes",
    "seguimiento",
  ]);
  assert.deepEqual(byId.alergias.items, ["Penicilina"]);
  assert.deepEqual(byId.antecedentes.items, ["Mórbidos: Asma"]);
  assert.equal(byId.diagnosticos.items.length, 2);
  assert.match(byId.diagnosticos.items[0], /^Hipertensión arterial · últ\. 03-12-2026$/);
  assert.equal(byId.farmacos.items.length, 2);
  assert.match(byId.farmacos.items[0], /Losartán/);
  // Only orders with out-of-range values are listed.
  assert.deepEqual(byId.laboratorio.items, [
    "01/12/2026: Creatinina 1,8 mg/dL (alto; ref 0,60 - 1,10); Hemoglobina 10,1 g/dL (bajo; ref 12,0 - 16,0)",
  ]);
  assert.deepEqual(byId.imagenes.items, ["TAC de Tórax (05-11-2026 10:00): Estudio normal."]);
  assert.ok(byId.seguimiento.items.some((line) => /^Control indicado · Control cardiovascular/.test(line)));
  assert.ok(byId.seguimiento.items.some((line) => /^Interconsultas previas: Cardiología/.test(line)));
  assert.match(model.notes.at(-1), /^Resumen automático de 1 atención registrada en Eloísa \(03-12-2026\)\. Verificar/);

  const text = clinical.formatReferralReportText(model);
  assert.match(text, /^INFORME DE DERIVACIÓN\nPaciente: Paciente Sintetico Prueba/);
  assert.match(text, /\nFármacos vigentes:\n- .*Losartán/);
  assert.match(text, /\nAlergias:\nPenicilina/);
  assert.equal(clinical.formatReferralReportText(null), "");
  assert.equal(
    clinical.buildReferralReportFileName("Paciente Sintetico Prueba"),
    "Informe_Derivacion_paciente_sintetico_prueba.pdf"
  );
});

test("referral report states what is missing instead of inventing it", () => {
  const empty = clinical.buildPatientLongitudinalSummary([makeAttention({ Diagnosticos: [], Prescripciones: [], Recetas: [] })], {});
  const model = clinical.buildReferralReportModel({
    summary: empty,
    labs: { ok: false, reason: "SYSLAB sin configurar (abre Laboratorio SYSLAB e ingresa tu token)" },
    imaging: { ok: true, entries: [] },
    reason: "Evaluación por especialidad",
  });
  const byId = Object.fromEntries(model.sections.map((s) => [s.id, s]));
  assert.deepEqual(byId.motivo.items, ["Evaluación por especialidad"]);
  assert.equal(byId.alergias.note, "Sin alergias registradas en las atenciones revisadas.");
  assert.equal(byId.diagnosticos, undefined);
  assert.equal(byId.farmacos, undefined);
  assert.equal(byId.laboratorio, undefined);
  assert.equal(byId.imagenes.note, "Sin estudios con informe radiológico.");
  assert.ok(model.notes.some((note) => /^Laboratorio no incluido: SYSLAB sin configurar/.test(note)));
  assert.ok(model.notes.some((note) => /solo las atenciones cargadas en el panel/.test(note)));

  const normalLabs = clinical.buildReferralReportModel({
    summary: empty,
    labs: { ok: true, entries: [{ date: "10/10/2026", label: "x", abnormal: [] }] },
  });
  assert.equal(
    normalLabs.sections.find((s) => s.id === "laboratorio").note,
    "Sin valores fuera de rango en la última orden de laboratorio (10/10/2026)."
  );

  // Long lists are capped and the remainder is counted, never silently dropped.
  const manyDx = Array.from({ length: 20 }, (_, i) => ({ DescripcionDiagnostico: `Diagnostico sintetico ${i + 1}` }));
  const capped = clinical.buildReferralReportModel({
    summary: clinical.buildPatientLongitudinalSummary([makeAttention({ Diagnosticos: manyDx })], {}),
  });
  const dx = capped.sections.find((s) => s.id === "diagnosticos");
  assert.equal(dx.items.length, clinical.REFERRAL_LIMITS.diagnoses);
  assert.equal(dx.note, "y 8 diagnósticos más en la ficha");

  const longImpression = clinical.buildReferralReportModel({
    summary: empty,
    imaging: { ok: true, entries: [{ date: "", label: "TAC", text: "", impression: "palabra ".repeat(200) }] },
  });
  const imagingItem = longImpression.sections.find((s) => s.id === "imagenes").items[0];
  assert.ok(imagingItem.length <= clinical.REFERRAL_LIMITS.imagingChars + 8);
  assert.ok(imagingItem.endsWith("…"));
});

test("referral report renders as a single A4 PDF page in the common case", async () => {
  const PDFLib = loadBundledPdfLib();
  const model = clinical.buildReferralReportModel({
    summary: makeSummary(),
    labs: LABS,
    imaging: IMAGING,
    nodeName: "Hospital Sintetico",
    doctorName: "Dr. Sintetico",
    generatedAt: "06-12-2026 10:00",
  });
  const { bytes, pageCount } = await clinical.renderReferralReportPdf({ pdfLib: PDFLib, model });
  assert.equal(pageCount, 1);
  assert.equal(clinical.detectBinaryKind(bytes), "pdf");
  const reopened = await PDFLib.PDFDocument.load(bytes);
  assert.equal(reopened.getTitle(), "Informe de derivación");
  const size = reopened.getPage(0).getSize();
  assert.equal(Math.round(size.width), 595);
  await assert.rejects(() => clinical.renderReferralReportPdf({ pdfLib: null, model }), /pdf-lib no está disponible/);
});

test("referral action reads the external sources best-effort and opens the PDF in the viewer", async () => {
  const PDFLib = loadBundledPdfLib();
  const opened = [];
  const asked = [];
  const action = createReferralReportAction({
    pdfViewer: {
      openAsyncPdf: async (opts) => {
        const result = await opts.loadPdf({ setProgress: () => {}, isCurrent: () => true });
        opened.push({ title: opts.title, result });
      },
    },
    loadPdfLib: async () => PDFLib,
    clinical,
    clinicalSources: {
      getLabResults: async (att, opts) => {
        asked.push(["lab", opts.maxOrders]);
        return LABS;
      },
      getImagingReports: async () => {
        throw new Error("red caída");
      },
    },
    getSession: () => ({ nodeName: "Hospital Sintetico", doctorName: "Dr. Sintetico" }),
  });

  assert.equal(action.open(makeAttention(), null), undefined);
  await action.open(makeAttention(), makeSummary());
  assert.equal(opened.length, 1);
  assert.match(opened[0].title, /^Informe de derivación · /);
  assert.equal(opened[0].result.ok, true);
  assert.equal(opened[0].result.fileName, "Informe_Derivacion_paciente_sintetico_prueba.pdf");
  assert.equal(clinical.detectBinaryKind(opened[0].result.bytes), "pdf");
  assert.deepEqual(asked, [["lab", clinical.REFERRAL_LIMITS.labOrders]]);
});

test("Resumen clínico offers the referral report and hands over the live summary", () => {
  const domEnv = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const calls = [];
    const att = makeAttention();
    const modal = createPatientSummaryModal({
      modalEl,
      clinical,
      onCopy: () => {},
      onOpenReferral: (target, summary) => calls.push([target.id, summary.diagnoses.length]),
    });
    modal.open(att, [att]);
    const btn = modalEl.querySelector('[data-ps-action="referral"]');
    assert.ok(btn);
    assert.match(collectText(btn), /Informe de derivación/);
    assert.equal(btn.disabled, false);
    btn.click();
    assert.deepEqual(calls, [[7701, 2]]);
    // The summary sits above the viewer, so it closes before the PDF opens.
    assert.equal(modal.isOpen(), false);

    const bare = makeAttention({ Diagnosticos: [], Prescripciones: [], Recetas: [], Anamnesis: [] });
    modal.open(bare, [bare]);
    assert.equal(modalEl.querySelector('[data-ps-action="referral"]').disabled, true);
    modal.close();

    // Without the action wired, the summary keeps its previous footer.
    const plain = createPatientSummaryModal({ modalEl, clinical, onCopy: () => {} });
    plain.open(att, [att]);
    assert.equal(modalEl.querySelector('[data-ps-action="referral"]'), null);
    plain.close();
  } finally {
    domEnv.restore?.();
  }
});
