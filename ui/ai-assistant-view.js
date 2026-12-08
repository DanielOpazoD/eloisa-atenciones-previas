/**
 * Pure stateless DOM builders for the Zero-PHI AI Clinical Assistant Modal:
 * header bar, privacy/scope/config top strip + de-identified preview drawer,
 * task selection & copy/run card, and rendered response box.
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only) and zero extension APIs.
 */
import { el, svgIcon } from "./dom.js";
import { renderSafeMarkdownNodes } from "./safe-markdown.js";

/**
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<ClinicalDomainApi["buildAiPromptBundle"]>} AiPromptBundle
 * @typedef {ReturnType<ClinicalDomainApi["getAiClinicalTask"]>} AiClinicalTask
 * @typedef {import("../lib/clinical/types.js").AiCompletionResult} AiCompletionResult
 * @typedef {{
 *   shortLabel: string,
 *   defaultModel?: string,
 *   models?: ReadonlyArray<{ readonly id: string, readonly label: string }>,
 * }} AiProviderView
 */

/**
 * Compact display label for the currently selected model (e.g. "Sonnet 5.5").
 * @param {AiProviderView | null | undefined} provider
 * @param {string} activeModel
 */
function formatCompactModelLabel(provider, activeModel) {
  const preset = provider?.models?.find((m) => m.id === activeModel);
  if (preset) {
    return preset.label
      .replace(/\s*\([^)]*\)\s*$/, "")
      .replace(/^Claude\s+/i, "")
      .trim();
  }
  return activeModel || provider?.defaultModel || "";
}

/** @param {{ scope: "single"|"longitudinal", bundle: AiPromptBundle | null, onClose: () => void }} opts */
export function buildAiHeaderBar({ scope, bundle, onClose }) {
  const scopePillText =
    scope === "longitudinal"
      ? `Historial (${bundle?.caseJson?.includedEncounters || 1})`
      : "Atención actual";

  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      title: "Volver a la vista anterior (Esc)",
      "aria-label": "Volver desde asistente IA",
      iconText: ["arrowLeft", "Volver"],
      onClick: onClose,
    }),
    el("div", { className: "order-modal-title-wrap" }, [
      el("span", { className: "order-modal-icon" }, [svgIcon("spark", 13)]),
      el("span", { className: "order-modal-title", text: "Asistente IA · Sin ID" }),
      el("span", { className: "order-count-pill is-active", text: scopePillText }),
    ]),
  ]);
}

/**
 * @param {{
 *   bundle: AiPromptBundle | null,
 *   provider: AiProviderView,
 *   activeKey: string,
 *   activeModel: string,
 *   isSafe: boolean,
 *   scope: "single"|"longitudinal",
 *   historyLoading: boolean,
 *   previewExpanded: boolean,
 *   configExpanded: boolean,
 *   vaultLocked: boolean,
 *   onTogglePreview: () => void,
 *   onSelectScopeSingle: () => void,
 *   onSelectScopeLongitudinal: () => void,
 *   onToggleConfig: () => void,
 * }} opts
 */
export function buildAiTopStripAndPreview({
  bundle,
  provider,
  activeKey,
  activeModel,
  isSafe,
  scope,
  historyLoading,
  previewExpanded,
  configExpanded,
  vaultLocked,
  onTogglePreview,
  onSelectScopeSingle,
  onSelectScopeLongitudinal,
  onToggleConfig,
}) {
  const auditRedactions = bundle?.audit?.redactionsCount || 0;
  const estTokens = bundle?.tokenEstimate || 0;
  const privacySummaryText = isSafe
    ? `${auditRedactions} datos omitidos/enmascarados · ~${estTokens} tok · fechas en T-0d`
    : (bundle?.verification?.violations || []).join(" · ");

  const privacyPill = el("button", {
    className: `ai-privacy-pill ${isSafe ? "is-safe" : "is-blocked"}${previewExpanded ? " is-open" : ""}`,
    type: "button",
    dataset: { aiPrivacyState: isSafe ? "safe" : "blocked", aiAction: "toggle-preview" },
    title: `${privacySummaryText} (clic para inspeccionar texto exacto)`,
    iconText: isSafe ? ["shield", "Sin ID · 0 PHI ▾"] : ["ban", "Revisión PHI"],
    onClick: onTogglePreview,
  });

  const scopeGroup = el(
    "div",
    { className: "ai-scope-group", role: "group", "aria-label": "Alcance clínico" },
    [
      el("button", {
        className: `ai-scope-btn${scope === "single" ? " active" : ""}`,
        type: "button",
        text: "Esta visita",
        dataset: { aiScope: "single" },
        onClick: onSelectScopeSingle,
      }),
      el("button", {
        className: `ai-scope-btn${scope === "longitudinal" ? " active" : ""}`,
        type: "button",
        disabled: historyLoading,
        text: historyLoading ? "Cargando…" : "Historial",
        dataset: { aiScope: "longitudinal" },
        onClick: onSelectScopeLongitudinal,
      }),
    ]
  );

  const compactModel = formatCompactModelLabel(provider, activeModel);
  const gearBtn = el(
    "button",
    {
      className: `ai-gear-btn${configExpanded ? " is-open" : ""}${activeKey ? " is-ready" : ""}${vaultLocked ? " is-locked" : ""}`,
      type: "button",
      dataset: { aiAction: "toggle-config" },
      title: vaultLocked
        ? "Bóveda cifrada en la nube detectada (clic para ingresar PIN)"
        : activeKey
          ? `Configuración IA: ${provider.shortLabel} · ${activeModel} (API y prompts)`
          : "Configurar modelo, clave API y prompts guardados",
      "aria-expanded": String(configExpanded),
      onClick: onToggleConfig,
    },
    [
      svgIcon(vaultLocked ? "lock" : "settings", 12),
      el("span", {
        className: "ai-gear-label",
        text: vaultLocked
          ? "Desbloquear IA"
          : activeKey
            ? `${provider.shortLabel} · ${compactModel}`
            : "Configurar",
      }),
      activeKey && el("span", { className: "ai-ready-dot", "aria-hidden": "true" }),
    ]
  );

  const topStrip = el("div", { className: "ai-top-strip" }, [
    privacyPill,
    el("div", { className: "ai-top-strip-right" }, [scopeGroup, gearBtn]),
  ]);

  const previewDrawer = el(
    "section",
    {
      className: `ai-drawer${!previewExpanded && isSafe ? " hidden" : ""}`,
      dataset: { aiDrawer: "preview" },
    },
    [
      el("div", { className: `ai-drawer-meta ${isSafe ? "is-safe" : "is-blocked"}` }, [
        el("span", { text: privacySummaryText }),
        el("span", {
          className: `ai-details-badge${isSafe ? " ok" : ""}`,
          text: `${bundle?.contextMarkdown?.length || 0} car.`,
        }),
      ]),
      el("pre", {
        className: "ai-preview-pre",
        dataset: { aiPreview: "markdown" },
        text: bundle ? bundle.contextMarkdown : "",
      }),
    ]
  );

  return { topStrip, previewDrawer };
}

/**
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   bundle: AiPromptBundle | null,
 *   provider: AiProviderView,
 *   activeKey: string,
 *   activeTask: AiClinicalTask,
 *   selectedTaskId: string,
 *   customPrompts: Record<string, string>,
 *   activePromptIsCustom: boolean,
 *   customQuestion: string,
 *   busy: boolean,
 *   testingConn: boolean,
 *   isSafe: boolean,
 *   onSelectTask: (taskId: string) => void,
 *   onEditTaskPrompt: () => void,
 *   onQuestionInput: (val: string) => void,
 *   onCopyCase: () => void,
 *   onCopyPrompt: () => void,
 *   onCopyJson: () => void,
 *   onRunAi: () => void,
 * }} opts
 */
export function buildAiTaskCard({
  clinical,
  bundle,
  provider,
  activeKey,
  activeTask,
  selectedTaskId,
  customPrompts,
  activePromptIsCustom,
  customQuestion,
  busy,
  testingConn,
  isSafe,
  onSelectTask,
  onEditTaskPrompt,
  onQuestionInput,
  onCopyCase,
  onCopyPrompt,
  onCopyJson,
  onRunAi,
}) {
  const taskChips = clinical.AI_CLINICAL_TASKS.map((task) => {
    const hasCustom = Boolean(customPrompts[task.id]);
    return el(
      "button",
      {
        className: `ai-task-chip${selectedTaskId === task.id ? " active" : ""}`,
        type: "button",
        dataset: { aiTask: task.id },
        title: hasCustom ? `${task.label} (usa prompt personalizado)` : task.label,
        onClick: () => onSelectTask(task.id),
      },
      [
        el("span", { text: task.shortLabel }),
        hasCustom && el("span", { className: "ai-chip-custom-dot", "aria-hidden": "true" }),
      ]
    );
  });

  const editPromptBtn = el("button", {
    className: `ai-inline-link-btn${activePromptIsCustom ? " is-custom" : ""}`,
    type: "button",
    dataset: { aiAction: "edit-task-prompt" },
    title: `Editar y guardar el prompt para «${activeTask.label}»`,
    iconText: ["edit", activePromptIsCustom ? "Prompt personalizado" : "Editar prompt", 10],
    onClick: onEditTaskPrompt,
  });

  /** @type {HTMLTextAreaElement} */
  const questionArea = el("textarea", {
    className: "ai-textarea",
    dataset: { aiInput: "question" },
    placeholder:
      selectedTaskId === "custom"
        ? "Ej: ¿Qué exámenes prioritarios faltan según la evolución renal y terapia actual?"
        : "Indicación puntual adicional opcional (se anonimiza automáticamente)…",
    value: customQuestion,
    onInput: (/** @type {Event} */ e) =>
      onQuestionInput(/** @type {HTMLTextAreaElement} */ (e.target).value),
  });
  questionArea.value = customQuestion;

  const exportMenuItems = [
    activeKey &&
      el("button", {
        className: "ai-export-item",
        type: "button",
        disabled: !isSafe || !bundle,
        dataset: { aiAction: "copy-case" },
        iconText: ["copy", "Copiar caso anonimizado"],
        onClick: onCopyCase,
      }),
    el("button", {
      className: "ai-export-item",
      type: "button",
      disabled: !isSafe || !bundle,
      dataset: { aiAction: "copy-prompt" },
      iconText: ["copy", "Copiar prompt + caso"],
      onClick: onCopyPrompt,
    }),
    el("button", {
      className: "ai-export-item",
      type: "button",
      disabled: !isSafe || !bundle,
      dataset: { aiAction: "copy-json" },
      text: "{ } Copiar JSON v1",
      onClick: onCopyJson,
    }),
  ].filter(Boolean);

  const exportDisclosure = el("details", { className: "ai-export-details" }, [
    el("summary", {
      className: "ai-mini-btn ai-export-trigger",
      title: "Otras opciones de copiado sin API (Prompt + caso, JSON v1)",
      text: activeKey ? undefined : "Más ▾",
      iconText: activeKey ? ["copy", "Copiar ▾"] : undefined,
    }),
    el("div", { className: "ai-export-popover" }, exportMenuItems),
  ]);

  const runBtnLabel = busy
    ? `Consultando ${provider.shortLabel}…`
    : `Generar (${provider.shortLabel})`;

  const actionRowChildren = activeKey
    ? [
        exportDisclosure,
        el(
          "button",
          {
            className: "ai-run-btn",
            type: "button",
            disabled: busy || testingConn || !isSafe,
            dataset: { aiAction: "run" },
            onClick: onRunAi,
          },
          [svgIcon("spark", 13), el("span", { text: runBtnLabel })]
        ),
      ]
    : [
        exportDisclosure,
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: busy || testingConn || !isSafe,
          dataset: { aiAction: "run" },
          title: `Conectar clave API de ${provider.shortLabel}`,
          iconText: ["settings", "Conectar API"],
          onClick: onRunAi,
        }),
        el(
          "button",
          {
            className: "ai-run-btn",
            type: "button",
            disabled: !isSafe || !bundle,
            dataset: { aiAction: "copy-case" },
            onClick: onCopyCase,
          },
          [svgIcon("copy", 13), el("span", { text: "Copiar para IA" })]
        ),
      ];

  return el("section", { className: "ai-card" }, [
    el("div", { className: "ai-task-chips" }, taskChips),
    el("div", { className: "ai-task-meta-row" }, [
      el("div", { className: "ai-task-desc", text: activeTask.description }),
      editPromptBtn,
    ]),
    questionArea,
    el("div", { className: "ai-run-row" }, actionRowChildren),
  ]);
}

/**
 * @param {{
 *   result: AiCompletionResult | null | undefined,
 *   activeTask: AiClinicalTask,
 *   canSendToAnamnesis: boolean,
 *   onSendToAnamnesis: () => void,
 *   onCopyResponse: () => void,
 * }} opts
 */
export function buildAiResponseBox({
  result,
  activeTask,
  canSendToAnamnesis,
  onSendToAnamnesis,
  onCopyResponse,
}) {
  if (!result || !result.ok) return null;
  const usageParts = [];
  if (result.model) usageParts.push(result.model);
  if (result.usage?.inputTokens || result.usage?.outputTokens) {
    usageParts.push(`${result.usage.inputTokens}→${result.usage.outputTokens} tok`);
  }
  if (result.latencyMs) {
    usageParts.push(`${(result.latencyMs / 1000).toFixed(1)} s`);
  }

  const responseActions = [
    canSendToAnamnesis &&
      el("button", {
        className: "ai-mini-btn ai-send-anam-btn",
        type: "button",
        dataset: { aiAction: "send-to-anamnesis" },
        title: "Abrir editor de anamnesis en Eloísa con este borrador",
        iconText: ["edit", "Llevar a Anamnesis"],
        onClick: onSendToAnamnesis,
      }),
    el("button", {
      className: "ai-mini-btn",
      type: "button",
      dataset: { aiAction: "copy-response" },
      iconText: ["copy", "Copiar respuesta"],
      onClick: onCopyResponse,
    }),
  ].filter(Boolean);

  return el("section", { className: "ai-response-box", dataset: { aiResponse: "ok" } }, [
    el("div", { className: "ai-response-header" }, [
      el("span", {
        className: "ai-response-title",
        text: `Respuesta · ${activeTask.label}`,
      }),
      el("div", { className: "ai-response-actions" }, responseActions),
    ]),
    el("div", { className: "ai-response-content" }, renderSafeMarkdownNodes(result.text || "")),
    el("div", { className: "ai-response-meta" }, [
      el("span", { text: usageParts.join(" · ") }),
      el("span", { text: "Apoyo clínico · Verifica siempre contra la ficha original" }),
    ]),
  ]);
}
