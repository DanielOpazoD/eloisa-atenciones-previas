import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../lib/clinical/index.js";
import { createPatientSummaryModal } from "../ui/patient-summary-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

function makeSampleHistory() {
  const visitNewest = C.normalizeAttention({
    Id: 9103,
    IdCita: 19103,
    IdUsuarioAps: 500,
    EstadoAtencion: 2,
    Fecha: "20261202 103000",
    FechaNacimiento: "19570410 000000",
    IdSexo: 1,
    NombreCompleto: "Juan Carlos Ejemplo Prueba",
    RutPaciente: "111111111",
    TipoDeAtencion: "Morbilidad médica",
    FuncionariosPrestadores: [{ Id: 101, NombreCompleto: "Dr. Uno", IdInstrumento: 7, Instrumento: "Médico" }],
    Diagnosticos: [
      { DescripcionDiagnostico: "Hipertensión esencial (primaria)", EsAuge: true },
      { DescripcionDiagnostico: "Bronquitis aguda", EsAuge: false },
    ],
    Prescripciones: [
      {
        IdReceta: 801,
        Descripcion: "Amoxicilina 500 mg cápsula: 1 cápsula cada 8 horas",
        EsExterna: true,
        Suspendido: false,
      },
      {
        IdReceta: 801,
        Descripcion: "Enalapril 10 mg comprimido: 1 comprimido cada 24 horas",
        Suspendido: true,
      },
    ],
    OrdenAtencionInterna: [
      { Id: 41, IdAtencion: 9103, Motivo: "Control con exámenes", FechaSugerida: "20270302 000000" },
    ],
  });

  const visitChronic = C.normalizeAttention({
    Id: 9102,
    IdCita: 19102,
    IdUsuarioAps: 500,
    EstadoAtencion: 2,
    Fecha: "20261101 090000",
    FechaNacimiento: "19570410 000000",
    IdSexo: 1,
    NombreCompleto: "Juan Carlos Ejemplo Prueba",
    RutPaciente: "111111111",
    TipoDeAtencion: "Control crónico",
    FuncionariosPrestadores: [{ Id: 101, NombreCompleto: "Dr. Uno", IdInstrumento: 7, Instrumento: "Médico" }],
    Alergias: [{ Descripcion: "Penicilina" }],
    MorbidosPersonalesMedicos: [{ Descripcion: "HTA crónica" }],
    Diagnosticos: [
      { DescripcionDiagnostico: "Hipertensión esencial (primaria)", EsAuge: true },
      { DescripcionDiagnostico: "Diabetes mellitus tipo 2", EsAuge: true },
    ],
    Prescripciones: [
      {
        IdReceta: 750,
        Descripcion: "Losartán 100 mg comprimido: 1 comprimido cada 24 horas",
        Suspendido: false,
      },
      {
        IdReceta: 750,
        Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
        Suspendido: false,
      },
    ],
    EspecialidadesDerivadas: [
      { Id: 15, Descripcion: "Cardiología", TieneContrarreferencias: true },
    ],
  });

  const visitOlder = C.normalizeAttention({
    Id: 9101,
    IdCita: 19101,
    IdUsuarioAps: 500,
    EstadoAtencion: 2,
    Fecha: "20260601 083000",
    FechaNacimiento: "19570410 000000",
    IdSexo: 1,
    NombreCompleto: "Juan Carlos Ejemplo Prueba",
    RutPaciente: "111111111",
    TipoDeAtencion: "Control crónico",
    Alergias: [{ Descripcion: "penicilina" }],
    Prescripciones: [
      {
        IdReceta: 610,
        Descripcion: "Losartán 50 mg comprimido: 1 comprimido cada 24 horas",
        Suspendido: false,
      },
      {
        IdReceta: 610,
        Descripcion: "Enalapril 10 mg comprimido: 1 comprimido cada 24 horas",
        Suspendido: false,
      },
    ],
  });

  const scheduledOnly = {
    ...visitNewest,
    id: -19999,
    isScheduledOnly: true,
    diagnosticos: [{ label: "No debe contarse" }],
  };

  return [scheduledOnly, visitOlder, visitNewest, visitChronic];
}

test("buildPatientLongitudinalSummary consolidates allergies, deduplicated Dx, latest med doses, exclusions, OA and IC", () => {
  const history = makeSampleHistory();
  const summary = C.buildPatientLongitudinalSummary(history, { isFullHistory: true, rangeDays: 365 });

  assert.equal(summary.meta.totalEncounters, 3);
  assert.equal(summary.patient.cleanName, "Juan Ejemplo Prueba");

  // Allergies deduplicated case/accent-insensitively
  assert.equal(summary.allergies.length, 1);
  assert.equal(summary.allergies[0].text, "Penicilina");

  // Diagnoses consolidated without duplicates and counting recurrences
  const hta = summary.diagnoses.find((d) => d.label.includes("Hipertensión"));
  assert.ok(hta);
  assert.equal(hta.count, 2);
  assert.equal(hta.esAuge, true);
  assert.equal(summary.diagnoses.some((d) => d.label.includes("No debe contarse")), false);

  // Dose escalation keeps newest Losartán 100 mg (not old 50 mg)
  const losartanEntries = summary.medications.active.filter((m) =>
    m.compact.toLowerCase().includes("losart")
  );
  assert.equal(losartanEntries.length, 1);
  assert.ok(losartanEntries[0].compact.includes("100 mg"));

  // Explicitly suspended Enalapril is excluded from active meds and tracked in suspended
  assert.equal(
    summary.medications.active.some((m) => m.compact.toLowerCase().includes("enalapril")),
    false
  );
  assert.equal(
    summary.medications.suspended.some((m) => m.compact.toLowerCase().includes("enalapril")),
    true
  );

  // External acute script is clearly flagged
  const amox = summary.medications.active.find((m) => m.compact.toLowerCase().includes("amoxicilina"));
  assert.ok(amox);
  assert.equal(amox.isExternal, true);

  // Latest OA & deduplicated IC
  assert.equal(summary.followUp.latestControl?.motivo, "Control con exámenes");
  assert.equal(summary.followUp.interconsultations.length, 1);
  assert.equal(summary.followUp.interconsultations[0].tieneContrarreferencias, true);

  // Formatted clinical & brief text outputs
  const clinicalTxt = C.formatPatientSummaryText(summary, { format: "clinical" });
  assert.ok(clinicalTxt.includes("RESUMEN CLÍNICO — Juan Ejemplo Prueba"));
  assert.ok(clinicalTxt.includes("Alergias: Penicilina"));
  assert.ok(clinicalTxt.includes("Losartán 100 mg: 1 comp/d"));
  assert.equal(clinicalTxt.includes("Enalapril"), false);
  assert.ok(clinicalTxt.includes("Cardiología"));
  assert.ok(clinicalTxt.includes("Control con exámenes"));

  const briefTxt = C.formatPatientSummaryText(summary, { format: "brief" });
  assert.ok(briefTxt.includes("Alergias: Penicilina."));
  assert.ok(briefTxt.includes("Fármacos:"));
});

test("patient-summary-modal renders longitudinal sections, switches Clínico/Ultra-breve, copies cleanly, and triggers full history", () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    env.fakeDoc.body.appendChild(modalEl);

    const history = makeSampleHistory();
    let isFull = false;
    let loadFullHistoryCalls = 0;
    const copied = [];

    const modal = createPatientSummaryModal({
      modalEl,
      clinical: C,
      onCopy: (text, msg) => copied.push({ text, msg }),
      onOpenFullHistory: () => {
        loadFullHistoryCalls += 1;
        isFull = true;
      },
      getLiveContext: () => ({
        attentions: history,
        patientContext: history[2],
        isFullHistory: isFull,
        rangeDays: isFull ? 365 : 30,
        loading: false,
      }),
    });

    modal.open(history[2]);
    assert.equal(modal.isOpen(), true);

    // Highlights allergies, diagnoses, medications, and follow-up
    assert.ok(modalEl.querySelector('[data-ps-section="allergies"]'));
    assert.ok(modalEl.querySelector('[data-ps-section="diagnoses"]'));
    assert.ok(modalEl.querySelector('[data-ps-section="medications"]'));
    assert.ok(modalEl.querySelector('[data-ps-section="followup"]'));

    // Copy section shortcuts work
    modalEl.querySelector('[data-ps-action="copy-dx"]').click();
    assert.ok(copied[0].text.includes("Hipertensión esencial"));
    modalEl.querySelector('[data-ps-action="copy-meds"]').click();
    assert.ok(copied[1].text.includes("Losartán 100 mg: 1 comp/d"));

    // Partial history mode shows "Historial" CTA and refreshes cleanly after click
    const loadFullBtn = modalEl.querySelector('[data-ps-action="load-full-history"]');
    assert.ok(loadFullBtn);
    loadFullBtn.click();
    assert.equal(loadFullHistoryCalls, 1);
    assert.equal(modalEl.querySelector('[data-ps-action="load-full-history"]'), null);

    // Format switch Clínico <-> Ultra-breve updates preview and copy output
    const previewClinical = modalEl.querySelector('[data-ps-preview="1"]').value;
    assert.ok(previewClinical.startsWith("RESUMEN CLÍNICO"));
    // The copy preview repeats name + RUN, so privacy mode must cover it
    assert.ok(modalEl.querySelector('[data-ps-preview="1"]').classList.contains("pii"));
    modalEl.querySelector('[data-ps-format="brief"]').click();
    const previewBrief = modalEl.querySelector('[data-ps-preview="1"]').value;
    assert.ok(previewBrief.includes("Alergias: Penicilina."));
    modalEl.querySelector('[data-ps-action="copy-summary"]').click();
    assert.equal(copied[copied.length - 1].text, previewBrief);

    // ← Volver closes dialog cleanly
    modalEl.querySelector('[data-ps-action="close"]').click();
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});
