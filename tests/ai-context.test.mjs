import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeAttention,
  CLINICAL_CASE_SCHEMA_VERSION,
  AI_CLINICAL_TASKS,
  buildClinicalCasePayload,
  buildAiPromptBundle,
  normalizeCustomAiPrompts,
  resolveAiTaskInstruction,
} from "../lib/clinical/index.js";

function makeEncounter(idx, daysAgo) {
  const baseDate = new Date(2026, 10, 20, 10, 0, 0);
  baseDate.setDate(baseDate.getDate() - daysAgo);
  const y = baseDate.getFullYear();
  const m = String(baseDate.getMonth() + 1).padStart(2, "0");
  const d = String(baseDate.getDate()).padStart(2, "0");

  return normalizeAttention({
    Id: 7000 + idx,
    IdCita: 9000 + idx,
    IdUsuario: 55001,
    Fecha: `${y}${m}${d} 100000`,
    NombreCompleto: "MATIAS IGNACIO SEPULVEDA ARANCIBIA",
    RutPaciente: "162345678",
    FechaNacimiento: "19820411",
    IdSexo: 1,
    TipoDeAtencion: idx === 0 ? "Control Medicina Interna" : "Control Crónico",
    FuncionariosPrestadores: [
      { Id: 1, NombreCompleto: "DRA CLAUDIA HERRERA", Instrumento: "Médico Cirujano" },
    ],
    Diagnosticos: [
      { Id: 1, DescripcionDiagnostico: "Artritis reumatoide seropositiva (Confirmada)", EsAuge: true },
    ],
    Anamnesis: [
      {
        Id: 1,
        MotivoConsulta: `Control evolutivo #${idx + 1} de Matias Sepulveda`,
        HistoriaEnfermedadActual:
          `Paciente Matias Sepulveda (16.234.567-8) refiere rigidez matinal de ${20 + idx} minutos. ` +
          "Sin sinovitis activa en muñecas ni metacarpofalángicas. Buena tolerancia a metotrexato semanal.",
      },
    ],
    Prescripciones:
      idx === 0
        ? [
            {
              Id: 1,
              IdReceta: 400,
              Descripcion: "Metotrexato 2,5 mg Comprimidos: 6 comprimidos cada 7 días",
              Suspendido: false,
            },
            {
              Id: 2,
              IdReceta: 400,
              Descripcion: "Acido Folico 5 mg Comprimidos: 1 comprimido cada 7 días",
              Suspendido: false,
            },
          ]
        : [],
    Alergias: [{ Id: 1, Descripcion: "Alergia a sulfonamidas" }],
    MorbidosPersonalesMedicos: [{ Id: 2, Descripcion: "Artritis reumatoide" }],
    EspecialidadesDerivadas:
      idx === 0
        ? [{ Id: 5, Descripcion: "Telereumatología", TieneContrarreferencias: true }]
        : [],
  });
}

test("buildClinicalCasePayload outputs valid ClinicalCaseV1 schema with zero PHI", () => {
  const att = makeEncounter(0, 0);
  const res = buildClinicalCasePayload(att, {
    session: { loggedIn: true, doctorName: "CLAUDIA HERRERA", nodeName: "Hospital Prueba Sur" },
  });

  assert.equal(res.caseJson.schema, CLINICAL_CASE_SCHEMA_VERSION);
  assert.equal(res.caseJson.scope, "single");
  assert.equal(res.caseJson.includedEncounters, 1);
  assert.equal(res.caseJson.truncatedOlderEncounters, 0);
  assert.equal(res.caseJson.patient.sexo, "Hombre");
  assert.equal(res.verification.safe, true);
  assert.deepEqual(res.verification.violations, []);
  assert.ok(res.tokenEstimate > 20);

  const combined = `${res.contextMarkdown}\n${JSON.stringify(res.caseJson)}`;
  for (const forbidden of [
    "MATIAS",
    "Matias",
    "SEPULVEDA",
    "Sepulveda",
    "ARANCIBIA",
    "16.234.567-8",
    "162345678",
    "11-04-1982",
    "CLAUDIA",
    "HERRERA",
    "Hospital Prueba Sur",
  ]) {
    assert.ok(!combined.includes(forbidden), `PHI leaked into ClinicalCaseV1: ${forbidden}`);
  }

  assert.ok(res.contextMarkdown.includes("Artritis reumatoide seropositiva"));
  assert.ok(res.contextMarkdown.includes("Alergia a sulfonamidas"));
  assert.ok(res.contextMarkdown.includes("Metotrexato 2,5 mg: 6 comp/sem"));
  assert.ok(res.contextMarkdown.includes("Telereumatología"));
});

test("buildClinicalCasePayload applies progressive condensation and budget truncation on 25 encounters", () => {
  const history = Array.from({ length: 25 }, (_, i) => makeEncounter(i, i * 15));
  const res = buildClinicalCasePayload(history, {
    maxEncounters: 12,
    maxChars: 3400,
    fullDetailCount: 3,
  });

  assert.equal(res.caseJson.scope, "longitudinal");
  assert.equal(res.caseJson.totalEncountersAvailable, 25);
  assert.ok(res.caseJson.includedEncounters >= 3 && res.caseJson.includedEncounters <= 12);
  assert.ok(res.caseJson.truncatedOlderEncounters >= 13);
  assert.ok(res.contextMarkdown.includes("## Atenciones recientes (detalle)"));
  assert.ok(res.contextMarkdown.includes("## Historial previo condensado"));
  assert.ok(res.contextMarkdown.includes("se omitieron"));
  assert.ok(res.contextMarkdown.length <= 3700);
  assert.equal(res.verification.safe, true);
});

test("buildAiPromptBundle supports all 5 clinical presets and scrubs accidental PHI in customQuestion", () => {
  const att = makeEncounter(0, 0);
  assert.equal(AI_CLINICAL_TASKS.length, 5);

  for (const task of AI_CLINICAL_TASKS) {
    const bundle = buildAiPromptBundle({
      attentions: [att],
      taskId: task.id,
      customQuestion:
        task.id === "custom"
          ? "¿Requiere ajustar metotrexato en Sepulveda RUT 16.234.567-8?"
          : "",
    });
    assert.equal(bundle.task.id, task.id);
    assert.ok(bundle.systemPrompt.includes("desidentificados"));
    assert.ok(bundle.userPrompt.includes(task.label));
    assert.equal(bundle.verification.safe, true);
    assert.ok(!bundle.userPrompt.includes("Sepulveda"));
    assert.ok(!bundle.userPrompt.includes("16.234.567-8"));
    if (task.id === "custom") {
      assert.ok(bundle.scrubbedQuestion.includes("[PACIENTE]"));
      assert.ok(bundle.scrubbedQuestion.includes("[RUT]"));
    }
  }
});

test("default summary prompt enforces narrative paragraphs without tables or internal codes, and custom prompts override safely", () => {
  const att = makeEncounter(0, 0);
  const summaryTask = AI_CLINICAL_TASKS.find((t) => t.id === "summary");
  assert.match(summaryTask.instruction, /sin tablas/i);
  assert.match(summaryTask.instruction, /sin códigos internos/i);
  assert.match(summaryTask.instruction, /párrafos breves/i);

  const normalized = normalizeCustomAiPrompts({
    summary: "Resume en 3 líneas clínicas.",
    evolution_draft: "   ",
    unknown_task: "Ignorar",
  });
  assert.deepEqual(normalized, { summary: "Resume en 3 líneas clínicas." });

  const resolved = resolveAiTaskInstruction("summary", normalized);
  assert.equal(resolved.isCustom, true);
  assert.equal(resolved.instruction, "Resume en 3 líneas clínicas.");

  const bundle = buildAiPromptBundle({
    attentions: [att],
    taskId: "summary",
    customPrompts: {
      summary: "Resume el caso de Sepulveda (16.234.567-8) en prosa breve.",
    },
  });
  assert.equal(bundle.usingCustomPrompt, true);
  assert.equal(bundle.verification.safe, true);
  assert.ok(!bundle.userPrompt.includes("Sepulveda"));
  assert.ok(!bundle.userPrompt.includes("16.234.567-8"));
  assert.ok(bundle.userPrompt.includes("en prosa breve."));
});
