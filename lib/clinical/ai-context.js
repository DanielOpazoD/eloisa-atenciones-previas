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
import { buildAiExtraSections } from "./ai-sources.js";

export const CLINICAL_CASE_SCHEMA_VERSION = "eloisa.clinical_case.v1";
export const AI_PROMPTS_STORAGE_KEY = "eloisa_ap_ai_prompts_v1";
export const AI_CUSTOM_PROMPT_MAX_CHARS = 2400;

const BASE_CLINICAL_SYSTEM_PROMPT = [
  "Eres un asistente clínico de apoyo para médicos en Chile (medicina interna, APS, CAE y telemedicina).",
  "Reglas estrictas:",
  "1. Basa toda afirmación únicamente en los datos clínicos desidentificados proporcionados. Nunca inventes antecedentes, exámenes, cifras, dosis ni diagnósticos ausentes; si falta un dato relevante, indícalo brevemente.",
  "2. El caso está desidentificado ([PACIENTE], [RUT], códigos internos de encuentro E1/E2 y tiempos relativos T-0d, T-30d). Nunca pidas ni intentes reconstruir identidad del paciente, y nunca copies códigos internos como E1, E2, T-0d o T-30d en el texto clínico final: tradúcelos a lenguaje médico natural (ej. «hace aproximadamente un mes», «reciente», «actualmente») conservando meses/años clínicos si aparecen en el relato.",
  "3. Redacta en español clínico natural, conciso y listo para usar en ficha médica, sin preámbulos, sin emojis ni formato burocrático innecesario. El médico tratante mantiene la responsabilidad clínica final.",
].join("\n");

/**
 * Canonical clinical task presets offered in the AI Assistant modal and usable programmatically.
 */
export const AI_CLINICAL_TASKS = Object.freeze([
  Object.freeze({
    id: "summary",
    label: "Resumen clínico",
    shortLabel: "Resumen",
    description: "Síntesis narrativa concisa en párrafos clínicos, lista para ficha o informe.",
    instruction:
      "Redacta un resumen clínico narrativo y conciso en 4 a 6 párrafos breves en texto corrido, listo para copiar directamente a ficha clínica o informe.\n" +
      "Formato obligatorio: sin título principal, sin subtítulos Markdown (# o ##), sin tablas, sin separadores (---), sin emojis y sin códigos internos (E1, E2, T-Xd).\n\n" +
      "Estructura natural por párrafos:\n" +
      "- Primer párrafo: sexo, edad, alergias documentadas (o «sin alergias documentadas») y antecedentes relevantes con su estado actual.\n" +
      "- Párrafo(s) intermedio(s): cuadro o problema clínico principal, evolución temporal en lenguaje natural, exámenes relevantes, sospecha clínica y estudio en curso. Si existe otro problema activo independiente en estudio, dedícale un párrafo breve aparte.\n" +
      "- Párrafo de tratamiento: fármacos vigentes con dosis y posología clara, mencionando suspensiones relevantes o RAM si existen.\n" +
      "- Párrafo final: pendientes clínicos concretos (exámenes, controles y seguimiento) en una frase clara.",
  }),
  Object.freeze({
    id: "evolution_draft",
    label: "Borrador de evolución",
    shortLabel: "Evolución",
    description: "Nota evolutiva breve estilo ficha ambulatoria chilena, lista para revisar.",
    instruction:
      "Redacta un borrador breve de evolución médica ambulatoria estilo ficha clínica chilena, en lenguaje médico natural (sin tablas, sin emojis y sin códigos internos E1/T-Xd):\n" +
      "- Antecedentes relevantes, alergias y fármacos vigentes resumidos en un párrafo inicial compacto.\n" +
      "- Evolución clínica objetiva y hallazgos o exámenes disponibles.\n" +
      "- Diagnósticos activos.\n" +
      "- Plan y pendientes sugeridos para el control actual (marca con [completar] cualquier dato clínico que falte verificar).",
  }),
  Object.freeze({
    id: "med_review",
    label: "Revisión farmacológica",
    shortLabel: "Fármacos",
    description: "Reconciliación de terapia vigente, suspensiones, RAM, interacciones y monitoreo.",
    instruction:
      "Realiza una revisión farmacológica clínica concisa y práctica (sin tablas extensas, sin emojis y sin códigos internos E1/T-Xd):\n" +
      "- Esquema farmacológico vigente con dosis y posología clara, indicando suspensiones recientes o RAM documentadas.\n" +
      "- Interacciones clínicamente relevantes, duplicidades o alertas reales según alergias y diagnósticos registrados (solo hallazgos útiles, sin relleno).\n" +
      "- Puntos concretos de monitoreo o ajuste para el próximo control (función renal, electrolitos, adherencia o deprescripción si aplica).",
  }),
  Object.freeze({
    id: "referral_draft",
    label: "Borrador de interconsulta",
    shortLabel: "Interconsulta",
    description: "Derivación concisa para especialidad o telemedicina, lista para copiar.",
    instruction:
      "Redacta un borrador claro y breve de solicitud de interconsulta o telemedicina en prosa clínica natural (sin tablas, sin emojis y sin códigos internos E1/T-Xd):\n" +
      "- Motivo de derivación y diagnóstico(s) pertinente(s).\n" +
      "- Síntesis clínica breve con antecedentes relevantes, alergias, evolución y terapia vigente.\n" +
      "- Exámenes disponibles o pendientes mencionados en los registros.\n" +
      "- Pregunta clínica concreta para el especialista.",
  }),
  Object.freeze({
    id: "custom",
    label: "Pregunta clínica libre",
    shortLabel: "Pregunta libre",
    description: "Consulta puntual fundamentada exclusivamente en el caso anonimizado.",
    instruction:
      "Responde la consulta clínica del médico en forma directa, concisa y en lenguaje médico natural, fundamentada únicamente en los datos clínicos desidentificados proporcionados (sin tablas innecesarias, sin emojis y sin códigos internos E1/T-Xd).",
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
 * Sanitizes a map of per-task saved custom prompts, keeping only valid task IDs
 * and stripping empty values or overrides identical to the built-in default.
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
export function normalizeCustomAiPrompts(raw) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const map = /** @type {Record<string, unknown>} */ (raw);
  for (const task of AI_CLINICAL_TASKS) {
    const val = map[task.id];
    if (typeof val !== "string") continue;
    const trimmed = val.replace(/\r\n/g, "\n").trim().slice(0, AI_CUSTOM_PROMPT_MAX_CHARS);
    if (!trimmed || trimmed === task.instruction.trim()) continue;
    out[task.id] = trimmed;
  }
  return out;
}

/**
 * Resolves the effective instruction for a clinical task given optional saved overrides.
 * @param {string} taskId
 * @param {Record<string, string> | null | undefined} [customPrompts]
 */
export function resolveAiTaskInstruction(taskId, customPrompts) {
  const task = getAiClinicalTask(taskId);
  const saved =
    customPrompts && typeof customPrompts[task.id] === "string"
      ? customPrompts[task.id].replace(/\r\n/g, "\n").trim().slice(0, AI_CUSTOM_PROMPT_MAX_CHARS)
      : "";
  const isCustom = Boolean(saved) && saved !== task.instruction.trim();
  return {
    task,
    instruction: isCustom ? saved : task.instruction,
    defaultInstruction: task.instruction,
    isCustom,
  };
}

/**
 * Rough token estimator (~3.7 chars per token for Spanish clinical text).
 * @param {string} text
 * @returns {number}
 */
function estimateTokenCount(text) {
  const len = String(text || "").length;
  return len > 0 ? Math.max(1, Math.ceil(len / 3.7)) : 0;
}

/**
 * Renders one de-identified encounter to Markdown, either in full or condensed mode.
 * @param {NonNullable<ReturnType<typeof import("./deidentify.js").deidentifyAttention>>} enc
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

/** @type {Record<string, string>} */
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
 * `## Antecedentes consolidados` block, or `""` when nothing is recorded.
 * @param {Record<string, string[]> | null | undefined} antecedentes
 */
function renderAntecedentesMarkdown(antecedentes) {
  const antKeys = Object.keys(ANTECEDENTES_LABELS).filter(
    (k) => Array.isArray(antecedentes?.[k]) && antecedentes[k].length > 0
  );
  if (!antKeys.length) return "";
  return [
    "## Antecedentes consolidados",
    ...antKeys.map((key) => `- **${ANTECEDENTES_LABELS[key]}:** ${antecedentes?.[key].join("; ")}`),
  ].join("\n");
}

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

  const antecedentesMd = renderAntecedentesMarkdown(data.antecedentes);
  if (antecedentesMd) lines.push(`\n${antecedentesMd}`);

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
 *   includeAntecedentes?: boolean,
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
  // The clinician may leave consolidated allergies/antecedentes out of the context.
  const antecedentes = options.includeAntecedentes === false ? {} : deid.antecedentes;

  const headerMd = renderHeaderMarkdown({
    scope,
    patient: deid.patient,
    antecedentes,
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
    if (!enc) continue;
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
    antecedentes,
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
    antecedentesTokens: estimateTokenCount(renderAntecedentesMarkdown(antecedentes)),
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
 *   customPrompts?: Record<string, string> | null,
 *   customInstruction?: string,
 *   maxEncounters?: number,
 *   maxChars?: number,
 *   refTs?: number,
 *   includeAntecedentes?: boolean,
 *   extraSources?: import("./ai-sources.js").AiExtraSourcesInput | null,
 * }} params
 */
export function buildAiPromptBundle({
  attentions,
  session = null,
  taskId = "summary",
  customQuestion = "",
  customPrompts = null,
  customInstruction = "",
  maxEncounters = 12,
  maxChars = 14000,
  refTs,
  includeAntecedentes = true,
  extraSources = null,
}) {
  const resolved = resolveAiTaskInstruction(taskId, customPrompts);
  const task = resolved.task;
  const payload = buildClinicalCasePayload(attentions, {
    session,
    maxEncounters,
    maxChars,
    refTs,
    includeAntecedentes,
  });

  /** @type {Record<string, number>} */
  const extraCounters = {};
  // Extra sources share the encounters' time anchor (E1 = most recent encounter = T-0d).
  const attentionList = Array.isArray(attentions) ? attentions : attentions ? [attentions] : [];
  const anchorTs =
    refTs || Math.max(0, ...attentionList.map((att) => Number(att?.fechaTs || 0))) || Date.now();
  const extraSections = buildAiExtraSections({
    sources: extraSources,
    knownIds: payload.knownIds,
    refTs: anchorTs,
    counters: extraCounters,
  });
  const contextMarkdown = [payload.contextMarkdown, ...extraSections.map((section) => section.markdown)]
    .join("\n\n")
    .trim();
  const rawOverride =
    typeof customInstruction === "string" && customInstruction.trim()
      ? customInstruction.replace(/\r\n/g, "\n").trim().slice(0, AI_CUSTOM_PROMPT_MAX_CHARS)
      : resolved.instruction;
  const usingCustomPrompt = rawOverride !== task.instruction.trim();
  const scrubbedInstruction = usingCustomPrompt
    ? scrubFreeTextPhi(rawOverride, payload.knownIds, extraCounters)
    : rawOverride;
  const scrubbedQuestion = scrubFreeTextPhi(cleanText(customQuestion), payload.knownIds, extraCounters);
  const extraRedactions = Object.values(extraCounters).reduce((s, n) => s + n, 0);

  const userParts = [`## Tarea solicitada: ${task.label}`, scrubbedInstruction];
  if (scrubbedQuestion) {
    userParts.push(`## Consulta adicional del médico\n${scrubbedQuestion}`);
  }
  userParts.push(`## Datos clínicos desidentificados\n${contextMarkdown}`);

  const systemPrompt = BASE_CLINICAL_SYSTEM_PROMPT;
  const userPrompt = userParts.join("\n\n");

  const finalCheck = verifyDeidentifiedText(userPrompt, payload.knownIds);
  const violations = [...new Set([...payload.verification.violations, ...finalCheck.violations])];
  const verification = {
    safe: violations.length === 0,
    violations,
  };

  const mergedByCategory = { ...payload.audit.byCategory };
  for (const [k, v] of Object.entries(extraCounters)) {
    mergedByCategory[k] = (mergedByCategory[k] || 0) + v;
  }

  const audit = {
    safe: verification.safe,
    redactionsCount: payload.audit.redactionsCount + extraRedactions,
    byCategory: mergedByCategory,
    warnings: verification.violations,
  };

  return {
    task,
    usingCustomPrompt,
    resolvedInstruction: scrubbedInstruction,
    systemPrompt,
    userPrompt,
    scrubbedQuestion,
    // Same de-identified strings as the Markdown, so the JSON export stays complete.
    caseJson: extraSections.length
      ? {
          ...payload.caseJson,
          additionalSources: extraSections.map((section) => ({
            id: section.id,
            title: section.title,
            items: section.items,
          })),
        }
      : payload.caseJson,
    contextMarkdown,
    tokenEstimate: estimateTokenCount(systemPrompt) + estimateTokenCount(userPrompt),
    // Approximate tokens each ticked source adds, for the per-source counter in the modal.
    sourceTokens: /** @type {Record<string, number>} */ ({
      antecedentes: payload.antecedentesTokens,
      ...Object.fromEntries(extraSections.map((section) => [section.id, estimateTokenCount(section.markdown)])),
    }),
    audit,
    verification,
  };
}
