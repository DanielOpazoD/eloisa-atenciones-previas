import test from "node:test";
import assert from "node:assert/strict";

import * as clinical from "../lib/clinical/index.js";
import {
  extractSimpleDoseLabel,
  inferScheduleFromPosology,
  extractMedicationScheduleRows,
  buildVisualMedicationScheduleHtml,
} from "../lib/clinical/medication-schedule.js";
import { createRxScheduleModal } from "../ui/rx-schedule-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

test("medication-schedule parses Chilean posology into daily slots, doses, and plain notes", () => {
  assert.equal(extractSimpleDoseLabel("Tomar 1/2 comprimido cada 24 horas"), "½ comp.");
  assert.equal(extractSimpleDoseLabel("Inhalar 2 puffs cada 12 horas"), "2 puffs");
  assert.equal(extractSimpleDoseLabel("Tomar 10 gotas SOS"), "10 gotas");

  const losartan = inferScheduleFromPosology("Losartán 50 mg", "1 comprimido cada 12 horas");
  assert.deepEqual(losartan.slots, { morning: true, noon: false, afternoon: false, night: true });

  const atorva = inferScheduleFromPosology("Atorvastatina 20 mg", "1 comprimido cada 24 horas");
  assert.deepEqual(atorva.slots, { morning: false, noon: false, afternoon: false, night: true });
  assert.match(atorva.note, /acostarse/i);

  const levo = inferScheduleFromPosology("Levotiroxina 50 mcg", "1 comprimido cada 24 horas");
  assert.deepEqual(levo.slots, { morning: true, noon: false, afternoon: false, night: false });
  assert.match(levo.note, /ayunas/i);

  const amox = inferScheduleFromPosology("Amoxicilina 500 mg", "1 cápsula cada 8 horas");
  assert.deepEqual(amox.slots, { morning: true, noon: true, afternoon: false, night: true });
});

test("buildVisualMedicationScheduleHtml outputs XSS-safe large-print Español and Bilingual Rapa Nui sheets", () => {
  const rows = extractMedicationScheduleRows({
    prescripciones: [
      {
        id: 1,
        idReceta: 10,
        descripcion: "Losartán 50 mg tomar 1 comprimido cada 12 horas",
        observacion: "",
        duracion: 30,
        tipoUnidadDuracion: 1,
        suspendido: false,
        esExterna: false,
        receta: null,
      },
      {
        id: 2,
        idReceta: 10,
        descripcion: "Atorvastatina 20 mg 1 comprimido cada 24 horas",
        observacion: "Noche",
        duracion: 30,
        tipoUnidadDuracion: 1,
        suspendido: false,
        esExterna: false,
        receta: null,
      },
      {
        id: 3,
        idReceta: 10,
        descripcion: "Suspendido 10 mg",
        observacion: "",
        duracion: 30,
        tipoUnidadDuracion: 1,
        suspendido: true,
        esExterna: false,
        receta: null,
      },
    ],
  });
  assert.equal(rows.length, 2);

  // Real Rayen HHR formulary strings with colon + dosage strip cleanly to curated short names
  const hhrRows = extractMedicationScheduleRows({
    prescripciones: [
      {
        id: 11,
        idReceta: 20,
        descripcion: "Metformina Clorhidrato 850 mg Comprimidos: 1 Comprimido cada 12 horas",
        observacion: "",
        duracion: 90,
        tipoUnidadDuracion: 4,
        suspendido: false,
        esExterna: false,
        receta: null,
      },
      {
        id: 12,
        idReceta: 20,
        descripcion: "Levotiroxina Sodico 50 mcg Comprimidos : 0.5 Comprimidos cada 24 horas",
        observacion: "",
        duracion: 90,
        tipoUnidadDuracion: 4,
        suspendido: false,
        esExterna: false,
        receta: null,
      },
      {
        id: 13,
        idReceta: 20,
        descripcion: "Salbutamol 100 mcg/dosis Aerosol Para Inhalacion , 200 dosis (prescribe dosis): 2 Inhalaciones cada 8 horas",
        observacion: "",
        duracion: 30,
        tipoUnidadDuracion: 4,
        suspendido: false,
        esExterna: false,
        receta: null,
      },
    ],
  });
  assert.deepEqual(
    hhrRows.map((r) => r.drug),
    ["Metformina 850 mg", "Levotiroxina 50 mcg", "Salbutamol 100 mcg inh"]
  );
  assert.deepEqual(
    hhrRows.map((r) => r.dose),
    ["1 comp.", "0.5 comp.", "2 puffs"]
  );

  const htmlEs = buildVisualMedicationScheduleHtml({
    patientName: "Paciente <script>alert(1)</script>",
    rutFormatted: "12.345.678-5",
    dateLabel: "08-12-2026",
    doctorName: "Dr. Prueba",
    rows,
    languageMode: "es",
  });
  assert.equal(htmlEs.includes("<script>"), false, "Patient name must be HTML-escaped");
  assert.ok(htmlEs.includes("&lt;script&gt;"));
  assert.ok(htmlEs.includes("Horario de mis remedios"));
  assert.ok(htmlEs.includes("Mañana"));
  assert.ok(htmlEs.includes("Noche"));
  assert.equal(htmlEs.includes("Te hora o te rāʼau"), false);
  assert.equal(htmlEs.includes("Marque el recuadro"), false);
  assert.equal(htmlEs.includes("vaso de agua limpia"), false);
  assert.equal(htmlEs.includes("check-box"), false);

  const htmlRap = buildVisualMedicationScheduleHtml({
    patientName: "Paciente Rapa Nui Demo",
    rows,
    languageMode: "es-rap",
    customNote: "Control en 30 días",
  });
  assert.ok(htmlRap.includes("Iorana · Te hora o te rāʼau"));
  assert.ok(htmlRap.includes("Poʼa"));
  assert.ok(htmlRap.includes("Avatea"));
  assert.ok(htmlRap.includes("Pō"));
  assert.ok(htmlRap.includes("Hare Maʼi"));
  assert.ok(htmlRap.includes("Control en 30 días"));
});

test("createRxScheduleModal lets clinician switch to Español / Rapa Nui, toggle slots, add row, preview and print", () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    /** @type {Array<{ html: string, title: string }>} */
    const printed = [];
    /** @type {Array<{ html: string, title: string }>} */
    const previewed = [];

    const modal = createRxScheduleModal({
      modalEl,
      clinical,
      onPreviewHtml: (doc) => previewed.push(doc),
      onPrintHtml: (doc) => printed.push(doc),
      showToast: () => {},
    });

    modal.open({
      id: 1,
      idUsuario: 9001,
      patientName: "Paciente Horario Demo",
      rutFormatted: "12.345.678-5",
      prescripciones: [
        {
          id: 1,
          idReceta: 10,
          descripcion: "Metformina 850 mg 1 comprimido cada 12 horas con comidas",
          observacion: "",
          duracion: 30,
          tipoUnidadDuracion: 1,
          suspendido: false,
          esExterna: false,
          receta: null,
        },
      ],
      flags: {},
    });

    assert.equal(modal.isOpen(), true);
    assert.equal(modalEl.querySelectorAll(".rxs-row-card").length, 1);

    // Switch to Bilingual Rapa Nui
    modalEl.querySelector('[data-rxs-lang="es-rap"]').click();

    // Add a manual row & preview
    modalEl.querySelector("[data-rxs-add-row]").click();
    assert.equal(modalEl.querySelectorAll(".rxs-row-card").length, 2);

    modalEl.querySelector("[data-rxs-preview]").click();
    assert.equal(previewed.length, 1);
    assert.ok(previewed[0].html.includes("Te hora o te rāʼau"));

    modalEl.querySelector("[data-rxs-print]").click();
    assert.equal(printed.length, 1);
    assert.ok(printed[0].html.includes("Metformina 850 mg"));
    modal.close();
  } finally {
    env.restore();
  }
});
