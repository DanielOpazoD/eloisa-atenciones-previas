/**
 * Token-efficient, zero-PHI AI Clinical Context Builder (`ClinicalCaseV1`).
 *
 * Transforms de-identified clinical encounters into:
 *  - Versioned structured JSON (`eloisa.clinical_case.v1`)
 *  - High-density Markdown clinical brief with progressive budget trimming
 *  - Provider-agnostic prompt bundles (systemPrompt + userPrompt) for Claude, OpenAI, and DeepSeek
 *
 * Pure ES module — zero DOM, zero Chrome APIs, zero network.
 */
import { cleanText, toArray } from "./formatters.js";
import {
  deidentifyPatientHistory,
  scrubFreeTextPhi,
  verifyDeidentifiedText,
} from "./deidentify.js";

export const CLINICAL_CASE_SCHEMA_VERSION = "eloisa.clinical_case.v1";

const BASE_CLINICAL_SYSTEM_PROMPT = [
  "Eres un asistente clínico de apoyo para médicos de atención ambulatoria en Chile (medicina interna, APS, CAE y telemedicina).",
  "Reglas estrictas:",
  "1. Basa toda afirmación únicamente en los datos clínicos desidentificados proporcionados. Nunca inventes antecedentes, exámenes, cifras, dosis ni diagnósticos ausentes; si falta un dato relevante, indícalo brevemente.",
  "2. El caso está desidentificado ([PACIENTE], [RUT], tiempos relativos T-0d, T-14d). Nunca pidas ni intentes reconstruir identidad del paciente.",
  "3. Responde en español clínico conciso, estructurado y accionable (sin preámbulos ni relleno). El médico tratante mantiene la responsabilidad clínica final.",
].join("\n");

/**
 * Canonical clinical task presets offered in the AI Assistant modal and usable programmatically.
 */
export const AI_CLINICAL_TASKS = Object.freeze([
  Object.freeze({
    id: "summary",
    label: "Resumen clínico",
    shortLabel: "Resumen",
    description: "Síntesis estructurada del caso, evolución, terapia activa y pendientes.",
    instruction:
      "Elabora un resumen clínico conciso del caso con estas secciones breves:\n" +
      "1) Perfil y antecedentes relevantes (destacando alergias si existen).\n" +
      "2) Problemas / diagnósticos activos y evolución temporal (usando los intervalos T-Xd).\n" +
      "3) Terapia farmacológica vigente.\n" +
      "4) Pendientes clínicos detectados (exámenes, controles, interconsultas o alertas).",
  }),
  Object.freeze({
    id: "evolution_draft",
    label: "Borrador de evolución",
    shortLabel: "Evolución",
    description: "Borrador breve listo para revisar y adaptar a la ficha ambulatoria.",
    instruction:
      "Redacta un borrador breve de evolución médica ambulatoria (estilo ficha clínica chilena) basado en los antecedentes y el último encuentro:\n" +
      "- Antecedentes clave y fármacos vigentes en una línea.\n" +
      "- Síntesis evolutiva objetiva.\n" +
      "- Diagnósticos activos.\n" +
      "- Sugerencia de puntos a verificar/plan en el control actual (marcando entre corchetes [completar] cualquier dato faltante).",
  }),
  Object.freeze({
    id: "med_review",
    label: "Revisión farmacológica",
    shortLabel: "Fármacos",
    description: "Reconciliación, posibles interacciones, duplicidades y alertas.",
    instruction:
      "Realiza una revisión farmacológica concisa de las prescripciones activas y suspendidas:\n" +
      "1) Lista reconciliada de fármacos activos.\n" +
      "2) Posibles interacciones clínicamente relevantes, duplicidades o alertas según alergias/diagnósticos registrados.\n" +
      "3) Puntos prácticos a revisar o monitorizar en el próximo control (ej. función renal, electrolitos, adherencia, deprescripción si aplica).",
  }),
  Object.freeze({
    id: "referral_draft",
    label: "Borrador de interconsulta",
    shortLabel: "Interconsulta",
    description: "Derivación estructurada para especialidad o telemedicina.",
    instruction:
      "Redacta un borrador claro y breve de solicitud de interconsulta / telemedicina con:\n" +
      "- Diagnóstico(s) y motivo de derivación.\n" +
      "- Antecedentes relevantes y alergias.\n" +
      "- Evolución resumida y terapia vigente.\n" +
      "- Exámenes disponibles o pendientes mencionados.\n" +
      "- Pregunta clínica concreta para el especialista.",
  }),
  Object.freeze({
    id: "custom",
    label: "Pregunta clínica libre",
    shortLabel: "Pregunta libre",
    description: "Consulta puntual fundamentada exclusivamente en el caso anonimizado.",
    instruction:
      "Responde la consulta clínica del médico en forma directa, concisa y fundamentada únicamente en el caso desidentificado.",
  }),
]);

/**
 * Finds a clinical task preset by id (falls back to `summary`).
 * @param {string} taskId
 */
export function getAiClinicalTask(taskId) {
  return AI_CLINICAL_TASKS.find((t) => t.id === taskId) || AI_CLINICAL_TASKS[0];
}

/**
 * Rough token estimator (~3.7 chars per token for Spanish clinical text).
 * @param {string} text
 * @returns {number}
 */
export function estimateTokenCount(text) {
  const len = String(text || "").length;
  return len > 0 ? Math.max(1, Math.ceil(len / 3.7)) : 0;
}

/**
 * Renders one de-identified encounter to Markdown, either in full or condensed mode.
 * @param {any} enc
 * @param {boolean} condensed
 */
function renderEncounterMarkdown(enc, condensed = false) {
  const headerMeta = [
    enc.relativeTime,
    enc.tipoDeAtencion,
    enc.roles?.length ? enc.roles.join(", ") : "",
    enc.flags?.length ? `[${enc.flags.join(", ")}]` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  if (condensed) {
    const parts = [`- **${enc.encounterCode} (${headerMeta})**`];
    if (enc.diagnosticos?.length) parts.push(`Dx: ${enc.diagnosticos.join("; ")}`);
    const firstMc = enc.anamnesis?.find((a) => a.motivo)?.motivo;
    if (firstMc) parts.push(`MC: ${firstMc.slice(0, 140)}`);
    if (enc.medicamentosActivos?.length) {
      parts.push(`Rx: ${enc.medicamentosActivos.slice(0, 6).join(", ")}`);
    }
    if (enc.interconsultas?.length) parts.push(`IC: ${enc.interconsultas.join("; ")}`);
    if (enc.examenesSolicitados?.length) {
      parts.push(`Ex: ${enc.examenesSolicitados.slice(0, 4).join("; ")}`);
    }
    return parts.join(" | ");
  }

  const lines = [`### ${enc.encounterCode} · ${headerMeta}`];

  if (enc.diagnosticos?.length) {
    lines.push(`- **Diagnósticos:** ${enc.diagnosticos.join("; ")}`);
  }

  for (const a of toArray(enc.anamnesis)) {
    if (a.etapa) lines.push(`- **Etapa:** ${a.etapa}`);
    if (a.motivo) lines.push(`- **Motivo de consulta:** ${a.motivo}`);
    if (a.historia) lines.push(`- **Anamnesis:** ${a.historia}`);
  }

  if (enc.examenFisico?.length) {
    lines.push(`- **Examen físico:** ${enc.examenFisico.join(" · ")}`);
  }
  if (enc.medicamentosActivos?.length) {
    lines.push(`- **Fármacos activos:** ${enc.medicamentosActivos.join(", ")}`);
  }
  if (enc.medicamentosSuspendidos?.length) {
    lines.push(`- **Fármacos suspendidos:** ${enc.medicamentosSuspendidos.join(", ")}`);
  }
  if (enc.tratamientoTexto?.length) {
    lines.push(`- **Tratamiento:** ${enc.tratamientoTexto.join("; ")}`);
  }
  if (enc.indicacionesYControles?.length) {
    lines.push(`- **Indicaciones y controles:** ${enc.indicacionesYControles.join(" | ")}`);
  }
  if (enc.examenesSolicitados?.length) {
    lines.push(`- **Exámenes solicitados:** ${enc.examenesSolicitados.join("; ")}`);
  }
  if (enc.interconsultas?.length) {
    lines.push(`- **Interconsultas:** ${enc.interconsultas.join("; ")}`);
  }
  if (enc.formularios?.length) {
    lines.push(`- **Formularios:** ${enc.formularios.join(" | ")}`);
  }
  if (enc.observacionPostCierre) {
    lines.push(`- **Obs. post-cierre:** ${enc.observacionPostCierre}`);
  }

  return lines.join("\n");
}

const ANTECEDENTES_LABELS = {
  alergias: "Alergias",
  medicos: "Mórbidos médicos",
  quirurgicos: "Quirúrgicos",
  familiares: "Familiares",
  habitos: "Hábitos",
  factoresRiesgo: "Factores de riesgo",
  acuerdos: "Acuerdos",
};

/**
 * Renders the top static clinical header (demographics, consolidated antecedents, active meds).
 * @param {{
 *   scope: "single"|"longitudinal",
 *   patient: { edad: string, sexo: string },
 *   antecedentes: Record<string, string[]>,
 *   activeMedications: string[],
 *   totalAvailable: number,
 * }} data
 */
function renderHeaderMarkdown(data) {
  const lines = [
    `# Caso clínico desidentificado (${data.scope === "longitudinal" ? "Historial longitudinal" : "Atención puntual"})`,
    `- **Paciente:** ${data.patient.edad} · ${data.patient.sexo} (sin identificadores personales; tiempos relativos a E1 = T-0d)`,
  ];

  const antKeys = Object.keys(ANTECEDENTES_LABELS).filter(
    (k) => Array.isArray(data.antecedentes?.[k]) && data.antecedentes[k].length > 0
  );
  if (antKeys.length) {
    lines.push("\n## Antecedentes consolidados");
    for (const key of antKeys) {
      lines.push(`- **${ANTECEDENTES_LABELS[key]}:** ${data.antecedentes[key].join("; ")}`);
    }
  }

  if (data.activeMedications.length) {
    lines.push("\n## Fármacos activos más recientes");
    lines.push(`- ${data.activeMedications.join(", ")}`);
  }

  return lines.join("\n");
}

/**
 * Builds the versioned `ClinicalCaseV1` payload and token-budgeted Markdown brief
 * from one or more normalized attentions, with independent fail-closed PHI verification.
 *
 * @param {import("./types.js").Attention | import("./types.js").Attention[]} attentionsInput
 * @param {{
 *   session?: import("./types.js").SanitizedSession | null,
 *   maxEncounters?: number,
 *   maxChars?: number,
 *   fullDetailCount?: number,
 *   refTs?: number,
 * }} [options]
 */
export function buildClinicalCasePayload(attentionsInput, options = {}) {
  const maxEncounters = Math.max(1, Number(options.maxEncounters) || 12);
  const maxChars = Math.max(1200, Number(options.maxChars) || 14000);
  const fullDetailCount = Math.max(1, Number(options.fullDetailCount) || 4);

  const deid = deidentifyPatientHistory(attentionsInput, {
    session: options.session || null,
    refTs: options.refTs,
  });

  const allEncounters = deid.encounters;
  const totalAvailable = allEncounters.length;
  const scope = totalAvailable > 1 ? "longitudinal" : "single";

  const headerMd = renderHeaderMarkdown({
    scope,
    patient: deid.patient,
    antecedentes: deid.antecedentes,
    activeMedications: deid.activeMedications,
    totalAvailable,
  });

  const selectedEncounters = [];
  const fullBlocks = [];
  const condensedBlocks = [];
  let currentChars = headerMd.length + 64;

  const candidateEncounters = allEncounters.slice(0, maxEncounters);

  for (let i = 0; i < candidateEncounters.length; i += 1) {
    const enc = candidateEncounters[i];
    const preferFull = i < fullDetailCount;
    let block = renderEncounterMarkdown(enc, !preferFull);
    let isCondensed = !preferFull;

    // If a recent full block would exceed budget (and it's not E1), fall back to condensed
    if (preferFull && i > 0 && currentChars + block.length + 2 > maxChars) {
      block = renderEncounterMarkdown(enc, true);
      isCondensed = true;
    }

    // Never drop E1 even if long; trim E1 gracefully if needed
    if (i === 0 && currentChars + block.length > maxChars) {
      const allowed = Math.max(600, maxChars - currentChars - 40);
      block = `${block.slice(0, allowed).trimEnd()}… [truncado por límite de contexto]`;
    } else if (i > 0 && currentChars + block.length + 2 > maxChars) {
      break;
    }

    selectedEncounters.push(enc);
    if (isCondensed) condensedBlocks.push(block);
    else fullBlocks.push(block);
    currentChars += block.length + 2;
  }

  const truncatedOlderEncounters = Math.max(0, totalAvailable - selectedEncounters.length);

  const mdSections = [headerMd];
  if (fullBlocks.length) {
    mdSections.push("## Atenciones recientes (detalle)");
    mdSections.push(fullBlocks.join("\n\n"));
  }
  if (condensedBlocks.length) {
    mdSections.push("## Historial previo condensado");
    mdSections.push(condensedBlocks.join("\n"));
  }
  if (truncatedOlderEncounters > 0) {
    mdSections.push(
      `_Nota de contexto: se omitieron ${truncatedOlderEncounters} atenciones más antiguas para respetar el presupuesto de tokens._`
    );
  }

  const contextMarkdown = mdSections.join("\n\n").trim();

  const caseJson = {
    schema: CLINICAL_CASE_SCHEMA_VERSION,
    scope,
    totalEncountersAvailable: totalAvailable,
    includedEncounters: selectedEncounters.length,
    truncatedOlderEncounters,
    patient: deid.patient,
    antecedentes: deid.antecedentes,
    activeMedications: deid.activeMedications,
    encounters: selectedEncounters,
  };

  // Independent fail-closed verification on BOTH Markdown and JSON representations
  const mdCheck = verifyDeidentifiedText(contextMarkdown, deid.knownIds);
  const jsonCheck = verifyDeidentifiedText(JSON.stringify(caseJson), deid.knownIds);
  const violations = [...new Set([...mdCheck.violations, ...jsonCheck.violations])];
  const verification = {
    safe: violations.length === 0,
    violations,
  };

  const audit = {
    ...deid.audit,
    safe: verification.safe,
    warnings: verification.violations,
  };

  return {
    caseJson,
    contextMarkdown,
    tokenEstimate: estimateTokenCount(contextMarkdown),
    knownIds: deid.knownIds,
    audit,
    verification,
  };
}

/**
 * Builds the complete provider-agnostic prompt bundle (`systemPrompt`, `userPrompt`)
 * for Claude, OpenAI, or DeepSeek. Also scrubs `customQuestion` against known PHI
 * and runs the independent verifier over the entire outgoing `userPrompt`.
 *
 * @param {{
 *   attentions: import("./types.js").Attention | import("./types.js").Attention[],
 *   session?: import("./types.js").SanitizedSession | null,
 *   taskId?: string,
 *   customQuestion?: string,
 *   maxEncounters?: number,
 *   maxChars?: number,
 *   refTs?: number,
 * }} params
 */
export function buildAiPromptBundle({
  attentions,
  session = null,
  taskId = "summary",
  customQuestion = "",
  maxEncounters = 12,
  maxChars = 14000,
  refTs,
}) {
  const task = getAiClinicalTask(taskId);
  const payload = buildClinicalCasePayload(attentions, {
    session,
    maxEncounters,
    maxChars,
    refTs,
  });

  /** @type {Record<string, number>} */
  const questionCounters = {};
  const scrubbedQuestion = scrubFreeTextPhi(cleanText(customQuestion), payload.knownIds, questionCounters);
  const questionRedactions = Object.values(questionCounters).reduce((s, n) => s + n, 0);

  const userParts = [`## Tarea solicitada: ${task.label}`, task.instruction];
  if (scrubbedQuestion) {
    userParts.push(`## Consulta adicional del médico\n${scrubbedQuestion}`);
  }
  userParts.push(`## Datos clínicos desidentificados\n${payload.contextMarkdown}`);

  const systemPrompt = BASE_CLINICAL_SYSTEM_PROMPT;
  const userPrompt = userParts.join("\n\n");

  const finalCheck = verifyDeidentifiedText(userPrompt, payload.knownIds);
  const violations = [...new Set([...payload.verification.violations, ...finalCheck.violations])];
  const verification = {
    safe: violations.length === 0,
    violations,
  };

  const mergedByCategory = { ...payload.audit.byCategory };
  for (const [k, v] of Object.entries(questionCounters)) {
    mergedByCategory[k] = (mergedByCategory[k] || 0) + v;
  }

  const audit = {
    safe: verification.safe,
    redactionsCount: payload.audit.redactionsCount + questionRedactions,
    byCategory: mergedByCategory,
    warnings: verification.violations,
  };

  return {
    task,
    systemPrompt,
    userPrompt,
    scrubbedQuestion,
    caseJson: payload.caseJson,
    contextMarkdown: payload.contextMarkdown,
    tokenEstimate: estimateTokenCount(systemPrompt) + estimateTokenCount(userPrompt),
    audit,
    verification,
  };
}
