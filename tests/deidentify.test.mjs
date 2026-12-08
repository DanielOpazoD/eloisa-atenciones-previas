import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeAttention,
  mergeAttentionDetail,
  extractKnownIdentifiers,
  generalizeAge,
  formatRelativeClinicalOffset,
  scrubFreeTextPhi,
  deidentifyAttention,
  deidentifyPatientHistory,
  verifyDeidentifiedText,
} from "../lib/clinical/index.js";

function makeSyntheticAttention(overrides = {}) {
  const base = normalizeAttention({
    Id: 5001,
    IdCita: 8001,
    IdNodo: 12,
    IdUsuario: 99001,
    Fecha: "20261120 103000",
    NombreCompleto: "CAROLINA BEATRIZ FUENZALIDA VALDIVIESO",
    RutPaciente: "14567890K",
    FechaNacimiento: "19740518",
    IdSexo: 2,
    TipoDeAtencion: "Control Medicina Interna",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [
      { Id: 1, NombreCompleto: "ROBERTO ALEJANDRO MUÑOZ VERGARA", Instrumento: "Médico Cirujano" },
      { Id: 2, NombreCompleto: "PAULA ANDREA RIVAS", Instrumento: "Enfermera" },
    ],
    Diagnosticos: [
      { Id: 1, DescripcionDiagnostico: "Hipertensión esencial (Confirmada)", EsAuge: true, EsENO: false },
      { Id: 2, DescripcionDiagnostico: "Diabetes mellitus tipo 2 (Confirmada)", EsAuge: true, EsENO: false },
    ],
    Anamnesis: [
      {
        Id: 1,
        MotivoConsulta: "Control crónico de Carolina Fuenzalida",
        HistoriaEnfermedadActual:
          "Paciente CAROLINA BEATRIZ FUENZALIDA VALDIVIESO (RUT 14.567.890-K, F. Nac: 18-05-1974, Ficha: 458921) acude desde Av. Libertad 450. " +
          "Tel: +56 9 8765 4321, correo carolina.fuenzalida@ejemplo.cl. " +
          "Enf. renal crónica etapa 3a estable, PA 128/76 mmHg, camino 30 minutos diarios sin disnea. " +
          "Evaluada previamente por Dr. Roberto Muñoz en Hospital Ejemplo Norte y acompaña Doña Teresa Lagos. " +
          "Nota en corchetes [Fuenzalida 14567890-K].",
      },
    ],
    Prescripciones: [
      {
        Id: 11,
        IdReceta: 301,
        Descripcion: "Losartan Potasico 50 mg Comprimidos: 1 comprimido cada 12 horas",
        Suspendido: false,
      },
      {
        Id: 12,
        IdReceta: 301,
        Descripcion: "Metformina Clorhidrato 850 mg Comprimidos: 1 comprimido cada 12 horas",
        Suspendido: false,
      },
      {
        Id: 13,
        IdReceta: 302,
        Descripcion: "Amlodipino 5 mg Comprimidos: 1 comprimido cada 24 horas",
        Suspendido: true,
      },
    ],
    OrdenAtencionInterna: [
      {
        Id: 7,
        Motivo: "Control con exámenes en 90 días",
        CuantosDiasMas: 90,
        FechaSugerida: "20270218",
        PrioridadAlta: false,
      },
    ],
    EspecialidadesDerivadas: [
      { Id: 9, Descripcion: "Telenefrología", TieneContrarreferencias: true },
    ],
    Alergias: [{ Id: 1, Descripcion: "Alergia a penicilina" }],
    MorbidosPersonalesMedicos: [{ Id: 2, Descripcion: "HTA, DM2, ERC G3a" }],
  });
  return { ...base, ...overrides };
}

test("generalizeAge preserves <=89 and caps >=90 to >89 años (HIPAA Safe Harbor)", () => {
  assert.equal(generalizeAge("52 años"), "52 años");
  assert.equal(generalizeAge("89 años"), "89 años");
  assert.equal(generalizeAge("90 años"), ">89 años");
  assert.equal(generalizeAge("96 años"), ">89 años");
  assert.equal(generalizeAge("1 año 4 m"), "1 año 4 m");
  assert.equal(generalizeAge("8 meses"), "8 meses");
});

test("formatRelativeClinicalOffset maps timestamps to exact relative intervals without calendar dates", () => {
  const ref = new Date(2026, 10, 20, 12, 0).getTime();
  assert.equal(formatRelativeClinicalOffset(ref, ref), "T-0d");
  assert.equal(
    formatRelativeClinicalOffset(new Date(2026, 10, 6, 9, 0).getTime(), ref),
    "T-14d"
  );
  assert.equal(
    formatRelativeClinicalOffset(new Date(2026, 7, 17, 10, 0).getTime(), ref),
    "T-95d (~3m)"
  );
  assert.equal(
    formatRelativeClinicalOffset(new Date(2025, 8, 25, 10, 0).getTime(), ref),
    "T-421d (~1.2a)"
  );
});

test("deidentifyPatientHistory strips all direct & free-text PHI while preserving clinical fidelity", () => {
  const latest = makeSyntheticAttention();
  const earlier = normalizeAttention({
    Id: 4990,
    IdCita: 7990,
    IdUsuario: 99001,
    Fecha: "20261001 090000",
    NombreCompleto: "CAROLINA BEATRIZ FUENZALIDA VALDIVIESO",
    RutPaciente: "14567890K",
    FechaNacimiento: "19740518",
    IdSexo: 2,
    TipoDeAtencion: "Control Crónico",
    Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipertensión esencial" }],
    Anamnesis: [{ Id: 1, MotivoConsulta: "Ajuste antihipertensivo", HistoriaEnfermedadActual: "PA 145/90 mmHg." }],
    Alergias: [{ Id: 1, Descripcion: "Alergia a penicilina" }],
    MorbidosPersonalesQuirurgicos: [{ Id: 3, Descripcion: "Colecistectomía laparoscópica" }],
  });

  const session = {
    loggedIn: true,
    doctorName: "ROBERTO ALEJANDRO MUÑOZ VERGARA",
    nodeName: "Hospital Ejemplo Norte",
  };

  const result = deidentifyPatientHistory([earlier, latest], { session });
  const serialized = JSON.stringify(result.encounters) + JSON.stringify(result.patient) + JSON.stringify(result.antecedentes);

  // Zero patient or clinician identifiers survive anywhere
  for (const forbidden of [
    "CAROLINA",
    "Carolina",
    "BEATRIZ",
    "FUENZALIDA",
    "Fuenzalida",
    "VALDIVIESO",
    "14.567.890-K",
    "14567890-K",
    "14567890K",
    "18-05-1974",
    "19740518",
    "458921",
    "8765 4321",
    "carolina.fuenzalida@ejemplo.cl",
    "Av. Libertad 450",
    "ROBERTO",
    "Roberto",
    "Muñoz",
    "VERGARA",
    "PAULA",
    "Teresa Lagos",
    "Hospital Ejemplo Norte",
    "20-11-2026",
    "18-02-2027",
  ]) {
    assert.ok(!serialized.includes(forbidden), `Forbidden PHI survived: ${forbidden}`);
  }

  // Clinical facts remain crystal clear
  assert.equal(result.patient.sexo, "Mujer");
  assert.equal(result.patient.edad, "52 años");
  assert.equal(result.encounters.length, 2);
  assert.equal(result.encounters[0].encounterCode, "E1");
  assert.equal(result.encounters[0].relativeTime, "T-0d");
  assert.equal(result.encounters[1].encounterCode, "E2");
  assert.equal(result.encounters[1].relativeTime, "T-50d");
  assert.deepEqual(result.encounters[0].roles, ["Médico Cirujano", "Enfermera"]);
  assert.ok(result.encounters[0].anamnesis[0].historia.includes("Enf. renal crónica etapa 3a estable"));
  assert.ok(result.encounters[0].anamnesis[0].historia.includes("PA 128/76 mmHg"));
  assert.ok(result.encounters[0].anamnesis[0].historia.includes("camino 30 minutos diarios"));
  assert.ok(result.activeMedications.some((m) => m.includes("Losartan Potasico 50 mg: 1 comp c12h")));
  assert.deepEqual(result.antecedentes.alergias, ["Alergia a penicilina"]);
  assert.deepEqual(result.antecedentes.quirurgicos, ["Colecistectomía laparoscópica"]);
  assert.ok(result.audit.redactionsCount > 10);

  // Independent hard verifier confirms payload is safe
  const verification = verifyDeidentifiedText(serialized, result.knownIds);
  assert.equal(verification.safe, true);
  assert.deepEqual(verification.violations, []);
});

test("ambiguous clinical words & medical acronyms (ANA, EVA, palma, rosa) are preserved in clinical prose", () => {
  const att = normalizeAttention({
    Id: 6001,
    Fecha: "20261120 100000",
    NombreCompleto: "ANA ROSA PALMA VERDUGO",
    RutPaciente: "112223334",
    FechaNacimiento: "19680310",
    IdSexo: 2,
  });
  const knownIds = extractKnownIdentifiers([att]);
  const note =
    "ANA 1/160 patrón moteado positivo, EVA 7/10. Eritema en palma derecha de tono rosa pálido. " +
    "Refiere que hija Rosa la ayuda con medicamentos y que Ana Rosa Verdugo tuvo fiebre ayer.";

  const scrubbed = scrubFreeTextPhi(note, knownIds, {});
  assert.ok(scrubbed.includes("ANA 1/160"), "ANA lab test acronym must stay intact");
  assert.ok(scrubbed.includes("EVA 7/10"), "EVA pain scale must stay intact");
  assert.ok(scrubbed.includes("palma derecha"), "anatomical 'palma' must stay intact");
  assert.ok(scrubbed.includes("rosa pálido"), "color 'rosa' must stay intact");
  assert.ok(!scrubbed.includes("Verdugo"), "non-ambiguous surname must be redacted");
  assert.ok(!scrubbed.includes("hija Rosa"), "relational capitalized ambiguous name must be redacted");
  assert.ok(!scrubbed.includes("Ana Rosa"), "multi-word patient name phrase must be redacted");
});

test("verifyDeidentifiedText fails closed on residual RUT, email, DOB, or patient name without echoing PHI", () => {
  const att = makeSyntheticAttention();
  const knownIds = extractKnownIdentifiers([att]);

  const leakyRut = verifyDeidentifiedText("Resumen clínico 14.567.890-K HTA", knownIds);
  assert.equal(leakyRut.safe, false);
  assert.ok(leakyRut.violations.length >= 1);
  assert.ok(!leakyRut.violations.join(" ").includes("14.567.890-K"), "must never echo raw RUT");

  const leakyEmail = verifyDeidentifiedText("Contactar a medico@hospital.cl", knownIds);
  assert.equal(leakyEmail.safe, false);
  assert.ok(!leakyEmail.violations.join(" ").includes("medico@hospital.cl"));

  const leakyName = verifyDeidentifiedText("Evolución favorable de Fuenzalida con Losartán.", knownIds);
  assert.equal(leakyName.safe, false);
  assert.ok(!leakyName.violations.join(" ").includes("Fuenzalida"), "must never echo raw surname");

  const leakyDob = verifyDeidentifiedText("Nacida el 18-05-1974 sin alergias.", knownIds);
  assert.equal(leakyDob.safe, false);
  assert.ok(!leakyDob.violations.join(" ").includes("18-05-1974"));
});

test("deidentifyAttention preserves nested normalized FormulariosRealizados fields while redacting embedded PHI", () => {
  const base = makeSyntheticAttention();
  const withForm = mergeAttentionDetail(base, {
    FormulariosRealizados: [
      {
        NombreFormulario: "EMPAM Control Cardiovascular",
        FechaRegistro: "20261120 103000",
        Categoria: {
          SubCategorias: [
            {
              Nombre: "Antropometría",
              Campos: [
                { Etiqueta: "Presión arterial", Valor: "132/78 mmHg", TipoDato: 1 },
                { Etiqueta: "IMC", Valor: "26.4 kg/m2", TipoDato: 1 },
              ],
              SubCategorias: [
                {
                  Nombre: "Observación",
                  Campos: [
                    {
                      Etiqueta: "Nota",
                      Valor: "Acompañada por Carolina Fuenzalida (RUT 14.567.890-K), riesgo moderado",
                      TipoDato: 1,
                    },
                  ],
                  SubCategorias: [],
                },
              ],
            },
          ],
        },
      },
    ],
  });

  const knownIds = extractKnownIdentifiers([withForm]);
  const out = deidentifyAttention(withForm, { knownIds });
  assert.ok(out);
  assert.equal(out.formularios.length, 1);
  const formText = out.formularios[0];
  assert.ok(formText.includes("EMPAM Control Cardiovascular"));
  assert.ok(formText.includes("Presión arterial: 132/78 mmHg"));
  assert.ok(formText.includes("IMC: 26.4 kg/m2"));
  assert.ok(formText.includes("riesgo moderado"));
  assert.ok(!formText.includes("Carolina"), "patient name in form field must be scrubbed");
  assert.ok(!formText.includes("Fuenzalida"), "patient surname in form field must be scrubbed");
  assert.ok(!formText.includes("14.567.890-K"), "RUT in form field must be scrubbed");
  assert.equal(verifyDeidentifiedText(formText, knownIds).safe, true);
});
