/**
 * Zero-PHI AI Clinical Assistant Modal Controller.
 *
 * Supports:
 *  - Zero-cost offline workflow: inspect exact de-identified Markdown/JSON and copy in 1 click
 *    for external LLM web UIs without configuring any API key.
 *  - Direct BYOK API workflow: Anthropic Claude (Sonnet 5.5, Opus 5.5, Fable 5.2, Haiku 5.5),
 *    OpenAI, and DeepSeek routed directly through the MV3 Service Worker with least-privilege
 *    optional host permissions and fail-closed PHI gates.
 *  - Per-task saved custom prompts and AES-256-GCM encrypted cloud key vault delegated to
 *    `ui/ai-config-store.js`, `ui/ai-config-panel.js`, and `ui/ai-key-vault.js`.
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only) and zero direct browser extension API calls.
 */
import { el, svgIcon, copyTextToClipboard, createFocusRestorer } from "./dom.js";
import {
  createAiConfigStore,
  AI_CONFIG_META_KEY,
  AI_KEY_STORAGE_KEY,
  AI_PROMPTS_STORAGE_KEY,
  AI_VAULT_STORAGE_KEY,
} from "./ai-config-store.js";
import { buildAiConfigDrawer } from "./ai-config-panel.js";

export {
  AI_CONFIG_META_KEY,
  AI_KEY_STORAGE_KEY,
  AI_PROMPTS_STORAGE_KEY,
  AI_VAULT_STORAGE_KEY,
};

/**
 * Renders bold inline spans (`**text**`) strictly as Text + <strong> DOM nodes (XSS-safe).
 * @param {string} line
 * @returns {Array<Node|string>}
 */
function renderInlineBoldNodes(line) {
  const nodes = [];
  const str = String(line || "");
  const re = /\*\*([^*]+)\*\*/g;
  let lastIdx = 0;
  let m;
  while ((m = re.exec(str)) !== null) {
    if (m.index > lastIdx) nodes.push(str.slice(lastIdx, m.index));
    nodes.push(el("strong", { text: m[1] }));
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) nodes.push(str.slice(lastIdx));
  return nodes.length ? nodes : [str];
}

/**
 * Renders structured LLM clinical prose (headings, bullets, numbered items, paragraphs)
 * into strictly XSS-safe DOM elements (zero HTML string injection).
 * @param {string} markdown
 * @returns {HTMLElement[]}
 */
export function renderSafeMarkdownNodes(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  /** @type {HTMLElement[]} */
  const blocks = [];
  /** @type {HTMLElement|null} */
  let currentList = null;
  let currentListTag = "";

  const flushList = () => {
    if (currentList) {
      blocks.push(currentList);
      currentList = null;
      currentListTag = "";
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushList();
      blocks.push(el("h4", { className: "ai-md-h" }, renderInlineBoldNodes(headingMatch[1])));
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      if (!currentList || currentListTag !== "ul") {
        flushList();
        currentList = el("ul", { className: "ai-md-list" });
        currentListTag = "ul";
      }
      if (currentList) {
        currentList.appendChild(el("li", {}, renderInlineBoldNodes(bulletMatch[1])));
      }
      continue;
    }

    const numMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (numMatch) {
      if (!currentList || currentListTag !== "ol") {
        flushList();
        currentList = el("ol", { className: "ai-md-list" });
        currentListTag = "ol";
      }
      if (currentList) {
        currentList.appendChild(el("li", {}, renderInlineBoldNodes(numMatch[1])));
      }
      continue;
    }

    flushList();
    blocks.push(el("p", { className: "ai-md-p" }, renderInlineBoldNodes(trimmed)));
  }

  flushList();
  return blocks;
}

/**
 * Compact display label for the currently selected model (e.g. "Sonnet 5.5").
 * @param {any} provider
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

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge?: ((payload: any) => Promise<any>) | null,
 *   callAiCompletion: (payload: any) => Promise<any>,
 *   testAiConnection: (payload: any) => Promise<any>,
 *   hasAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   requestAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<any>,
 *   saveStoredValue?: (key: string, val: any) => any,
 *   removeStoredValue?: (key: string) => Promise<any>,
 *   loadSyncedValue?: ((key: string) => Promise<any>) | null,
 *   saveSyncedValue?: ((key: string, val: any) => Promise<any>) | null,
 *   removeSyncedValue?: ((key: string) => Promise<any>) | null,
 *   isSyncStorageAvailable?: () => boolean,
 *   loadSessionValue?: (key: string) => Promise<any>,
 *   saveSessionValue?: (key: string, val: any) => Promise<any>,
 *   removeSessionValue?: (key: string) => Promise<any>,
 *   getLoadedPatientAttentions?: (att: any) => any[],
 *   onSendToAnamnesisEditor?: ((att: any, draftText: string, taskLabel?: string) => void)|null,
 *   copyText?: (text: string) => Promise<boolean>,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createAiAssistantModal({
  modalEl,
  clinical,
  callBridge = null,
  callAiCompletion,
  testAiConnection,
  hasAiHostPermission = async () => true,
  requestAiHostPermission = async () => true,
  loadStoredValue = async () => undefined,
  saveStoredValue = () => {},
  removeStoredValue = async () => {},
  loadSyncedValue = null,
  saveSyncedValue = null,
  removeSyncedValue = null,
  isSyncStorageAvailable = () => true,
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  getLoadedPatientAttentions = () => [],
  onSendToAnamnesisEditor = null,
  copyText = copyTextToClipboard,
  showToast = () => {},
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {any} */
  let currentAtt = null;
  /** @type {any} */
  let currentSession = null;
  /** @type {"single"|"longitudinal"} */
  let scope = "single";
  /** @type {any[]} */
  let historyAttentions = [];
  let historyLoadedForKey = "";
  let historyLoading = false;

  let selectedTaskId = "summary";
  let customQuestion = "";
  let previewExpanded = false;

  // Execution state
  let busy = false;
  let testingConn = false;
  let statusMsg = "";
  /** @type {"info"|"ok"|"error"} */
  let statusTone = "info";
  /** @type {any} */
  let lastResult = null;
  /** @type {any} */
  let lastBundle = null;

  const cfg = createAiConfigStore({
    clinical,
    hasAiHostPermission,
    loadStoredValue,
    saveStoredValue,
    removeStoredValue,
    loadSyncedValue,
    saveSyncedValue,
    removeSyncedValue,
    loadSessionValue,
    saveSessionValue,
    removeSessionValue,
    showToast,
    onStatus: (tone, msg) => {
      statusTone = tone;
      statusMsg = msg;
    },
    onRequestRender: () => render(),
    onPromptsChanged: () => rebuildBundle(),
  });

  function getPatientKey(att) {
    if (!att) return "";
    return att.idUsuario > 0
      ? `u:${att.idUsuario}`
      : att.rutRaw
        ? `r:${att.rutRaw}`
        : `a:${att.id}`;
  }

  function getScopedAttentions() {
    if (!currentAtt) return [];
    if (scope === "longitudinal" && historyAttentions.length > 0) {
      return historyAttentions;
    }
    return [currentAtt];
  }

  function rebuildBundle() {
    const list = getScopedAttentions();
    if (!list.length) {
      lastBundle = null;
      return null;
    }
    lastBundle = clinical.buildAiPromptBundle({
      attentions: list,
      session: currentSession,
      taskId: selectedTaskId,
      customQuestion,
      customPrompts: cfg.data.customPrompts,
    });
    return lastBundle;
  }

  async function ensureLongitudinalHistory() {
    if (!currentAtt) return;
    const pKey = getPatientKey(currentAtt);
    if (historyLoadedForKey === pKey && historyAttentions.length > 0) return;

    const alreadyLoaded = (getLoadedPatientAttentions(currentAtt) || []).filter(Boolean);
    const canQueryBridge = Boolean(
      typeof callBridge === "function" &&
        (currentAtt.idUsuario > 0 ||
          currentAtt.id > 0 ||
          currentAtt.idCita > 0 ||
          currentAtt.rutRaw)
    );
    if (!canQueryBridge || !callBridge) {
      historyAttentions = alreadyLoaded.length ? alreadyLoaded : [currentAtt];
      historyLoadedForKey = pKey;
      return;
    }

    const attSnapshot = currentAtt;
    historyLoading = true;
    render();
    try {
      const now = new Date();
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 730);
      const res = await callBridge({
        action: clinical.ACTIONS.FETCH_PATIENT_HISTORY,
        idUsuario: attSnapshot.idUsuario || 0,
        attentionId: attSnapshot.id > 0 ? attSnapshot.id : 0,
        idCita: attSnapshot.idCita || 0,
        rutRaw: attSnapshot.rutRaw || "",
        fromDate: clinical.formatRayenDateParam(from, false),
        toDate: clinical.formatRayenDateParam(now, true),
        abortKey: "aiAssistantHistory",
      });
      const rawList = Array.isArray(res?.attentions)
        ? res.attentions
        : Array.isArray(res?.items)
          ? res.items
          : [];
      if (res && res.ok && rawList.length > 0) {
        const normalized = rawList
          .map((raw) => clinical.normalizeAttention(raw))
          .filter(Boolean);
        historyAttentions = normalized.map((item) =>
          item.id === attSnapshot.id && attSnapshot.detailLoaded ? attSnapshot : item
        );
        if (!attSnapshot.isScheduledOnly && !historyAttentions.some((a) => a.id === attSnapshot.id)) {
          historyAttentions.unshift(attSnapshot);
        }
        historyLoadedForKey = pKey;
      } else {
        historyAttentions = alreadyLoaded.length ? alreadyLoaded : [attSnapshot];
      }
    } catch {
      historyAttentions = alreadyLoaded.length ? alreadyLoaded : [attSnapshot];
    } finally {
      historyLoading = false;
      rebuildBundle();
      render();
    }
  }

  async function ensureProviderPermission() {
    const provider = cfg.getActiveProvider();
    if (await hasAiHostPermission(provider.originPattern)) {
      cfg.data.hostPermissionGranted = true;
      return true;
    }
    const granted = await requestAiHostPermission(provider.originPattern);
    cfg.data.hostPermissionGranted = Boolean(granted);
    return cfg.data.hostPermissionGranted;
  }

  async function handleTestConnection() {
    const provider = cfg.getActiveProvider();
    const apiKey = cfg.getActiveApiKey();
    if (!apiKey) {
      statusTone = "error";
      statusMsg = `Ingresa tu clave API de ${provider.label} antes de probar la conexión.`;
      cfg.data.configExpanded = true;
      cfg.data.configTab = "api";
      render();
      return;
    }

    const granted = await ensureProviderPermission();
    if (!granted) {
      statusTone = "error";
      statusMsg = `Debes autorizar el acceso a ${provider.originPattern} para conectar con ${provider.shortLabel}.`;
      render();
      return;
    }

    await cfg.persistConfig({ showFeedback: false, allowSkipVaultEncrypt: true });
    testingConn = true;
    statusTone = "info";
    statusMsg = `Probando conexión directa con ${provider.label}…`;
    render();

    try {
      const res = await testAiConnection({
        provider: provider.id,
        apiKey,
        model: cfg.getActiveModel(),
      });
      if (res && res.ok) {
        statusTone = "ok";
        statusMsg = `Conexión verificada con ${provider.shortLabel} (${res.model || cfg.getActiveModel()}) en ${Math.max(1, Math.round((res.latencyMs || 0) / 100) / 10)} s.`;
        cfg.data.configExpanded = false;
      } else {
        statusTone = "error";
        statusMsg = res?.error || `No se pudo conectar con ${provider.label}.`;
      }
    } catch (err) {
      statusTone = "error";
      statusMsg = clinical.sanitizeErrorMessage(
        err && err.message ? err.message : err,
        apiKey
      );
    } finally {
      testingConn = false;
      render();
    }
  }

  async function handleRunAi() {
    const bundle = rebuildBundle();
    if (!bundle) return;

    if (!bundle.verification.safe) {
      statusTone = "error";
      statusMsg = `Envío bloqueado: ${bundle.verification.violations[0] || "Se detectó un dato identificatorio residual."}`;
      render();
      return;
    }

    const provider = cfg.getActiveProvider();
    const apiKey = cfg.getActiveApiKey();
    if (!apiKey) {
      cfg.data.configExpanded = true;
      cfg.data.configTab = "api";
      statusTone = "info";
      statusMsg = `Configura tu clave API de ${provider.label} para ejecutar directamente, o usa «Copiar para IA» sin clave API.`;
      render();
      return;
    }

    if (selectedTaskId === "custom" && !customQuestion.trim()) {
      statusTone = "error";
      statusMsg = "Escribe tu pregunta clínica en el cuadro de consulta antes de ejecutar.";
      render();
      return;
    }

    const granted = await ensureProviderPermission();
    if (!granted) {
      statusTone = "error";
      statusMsg = `Permiso de dominio no otorgado para ${provider.originPattern}.`;
      render();
      return;
    }

    await cfg.persistConfig({ showFeedback: false, allowSkipVaultEncrypt: true });
    busy = true;
    statusMsg = "";
    lastResult = null;
    render();

    try {
      const res = await callAiCompletion({
        provider: provider.id,
        apiKey,
        model: cfg.getActiveModel(),
        systemPrompt: bundle.systemPrompt,
        userPrompt: bundle.userPrompt,
        maxTokens: 1500,
        temperature: 0.2,
      });

      if (res && res.ok) {
        lastResult = res;
        statusMsg = "";
      } else {
        statusTone = "error";
        statusMsg = res?.error || `Error al consultar ${provider.label}.`;
      }
    } catch (err) {
      statusTone = "error";
      statusMsg = clinical.sanitizeErrorMessage(
        err && err.message ? err.message : err,
        apiKey
      );
    } finally {
      busy = false;
      render();
    }
  }

  function buildHeaderBar(bundle) {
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
        onClick: () => close(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("spark", 13)]),
        el("span", { className: "order-modal-title", text: "Asistente IA · Sin ID" }),
        el("span", { className: "order-count-pill is-active", text: scopePillText }),
      ]),
    ]);
  }

  function buildTopStripAndPreview(bundle, provider, activeKey, isSafe) {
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
      onClick: () => {
        previewExpanded = !previewExpanded;
        render();
      },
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
          onClick: () => {
            if (scope === "single") return;
            scope = "single";
            lastResult = null;
            render();
          },
        }),
        el("button", {
          className: `ai-scope-btn${scope === "longitudinal" ? " active" : ""}`,
          type: "button",
          disabled: historyLoading,
          text: historyLoading ? "Cargando…" : "Historial",
          dataset: { aiScope: "longitudinal" },
          onClick: async () => {
            if (scope === "longitudinal" && !historyLoading) return;
            scope = "longitudinal";
            lastResult = null;
            await ensureLongitudinalHistory();
            render();
          },
        }),
      ]
    );

    const activeModel = cfg.getActiveModel();
    const compactModel = formatCompactModelLabel(provider, activeModel);
    const vaultLocked = cfg.needsVaultUnlock();
    const gearBtn = el(
      "button",
      {
        className: `ai-gear-btn${cfg.data.configExpanded ? " is-open" : ""}${activeKey ? " is-ready" : ""}${vaultLocked ? " is-locked" : ""}`,
        type: "button",
        dataset: { aiAction: "toggle-config" },
        title: vaultLocked
          ? "Bóveda cifrada en la nube detectada (clic para ingresar PIN)"
          : activeKey
            ? `Configuración IA: ${provider.shortLabel} · ${activeModel} (API y prompts)`
            : "Configurar modelo, clave API y prompts guardados",
        "aria-expanded": String(cfg.data.configExpanded),
        onClick: () => {
          cfg.data.configExpanded = !cfg.data.configExpanded;
          render();
        },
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

  function buildTaskCard(bundle, provider, activeKey, activeTask, isSafe) {
    const activePromptInfo = cfg.getTaskPromptInfo(selectedTaskId);

    const taskChips = clinical.AI_CLINICAL_TASKS.map((task) => {
      const hasCustom = Boolean(cfg.data.customPrompts[task.id]);
      return el(
        "button",
        {
          className: `ai-task-chip${selectedTaskId === task.id ? " active" : ""}`,
          type: "button",
          dataset: { aiTask: task.id },
          title: hasCustom ? `${task.label} (usa prompt personalizado)` : task.label,
          onClick: () => {
            selectedTaskId = task.id;
            if (!cfg.data.promptEditorDirty) cfg.selectPromptEditorTask(task.id);
            render();
          },
        },
        [
          el("span", { text: task.shortLabel }),
          hasCustom && el("span", { className: "ai-chip-custom-dot", "aria-hidden": "true" }),
        ]
      );
    });

    const editPromptBtn = el("button", {
      className: `ai-inline-link-btn${activePromptInfo.isCustom ? " is-custom" : ""}`,
      type: "button",
      dataset: { aiAction: "edit-task-prompt" },
      title: `Editar y guardar el prompt para «${activeTask.label}»`,
      iconText: ["edit", activePromptInfo.isCustom ? "Prompt personalizado" : "Editar prompt", 10],
      onClick: () => {
        cfg.selectPromptEditorTask(selectedTaskId);
        cfg.data.configExpanded = true;
        cfg.data.configTab = "prompts";
        render();
      },
    });

    const questionArea = el("textarea", {
      className: "ai-textarea",
      dataset: { aiInput: "question" },
      placeholder:
        selectedTaskId === "custom"
          ? "Ej: ¿Qué exámenes prioritarios faltan según la evolución renal y terapia actual?"
          : "Indicación puntual adicional opcional (se anonimiza automáticamente)…",
      value: customQuestion,
      onInput: (e) => {
        customQuestion = e.target.value;
      },
    });
    /** @type {any} */ (questionArea).value = customQuestion;

    const copyCaseAction = async () => {
      if (!bundle || !isSafe) return;
      await copyText(bundle.contextMarkdown);
      showToast("Caso clínico desidentificado copiado (listo para pegar en cualquier IA)");
    };

    const copyPromptAction = async () => {
      if (!bundle || !isSafe) return;
      await copyText(bundle.userPrompt);
      showToast("Prompt y caso anonimizado copiados");
    };

    const copyJsonAction = async () => {
      if (!bundle || !isSafe) return;
      await copyText(JSON.stringify(bundle.caseJson, null, 2));
      showToast("ClinicalCaseV1 JSON desidentificado copiado");
    };

    const exportMenuItems = [
      activeKey &&
        el("button", {
          className: "ai-export-item",
          type: "button",
          disabled: !isSafe || !bundle,
          dataset: { aiAction: "copy-case" },
          iconText: ["copy", "Copiar caso anonimizado"],
          onClick: copyCaseAction,
        }),
      el("button", {
        className: "ai-export-item",
        type: "button",
        disabled: !isSafe || !bundle,
        dataset: { aiAction: "copy-prompt" },
        iconText: ["copy", "Copiar prompt + caso"],
        onClick: copyPromptAction,
      }),
      el("button", {
        className: "ai-export-item",
        type: "button",
        disabled: !isSafe || !bundle,
        dataset: { aiAction: "copy-json" },
        text: "{ } Copiar JSON v1",
        onClick: copyJsonAction,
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
              onClick: () => handleRunAi(),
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
            onClick: () => handleRunAi(),
          }),
          el(
            "button",
            {
              className: "ai-run-btn",
              type: "button",
              disabled: !isSafe || !bundle,
              dataset: { aiAction: "copy-case" },
              onClick: copyCaseAction,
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

  function buildResponseBox(activeTask) {
    const result = lastResult;
    if (!result || !result.ok) return null;
    const usageParts = [];
    if (result.model) usageParts.push(result.model);
    if (result.usage?.inputTokens || result.usage?.outputTokens) {
      usageParts.push(`${result.usage.inputTokens}→${result.usage.outputTokens} tok`);
    }
    if (result.latencyMs) {
      usageParts.push(`${(result.latencyMs / 1000).toFixed(1)} s`);
    }

    const canSendToAnamnesis =
      typeof onSendToAnamnesisEditor === "function" &&
      typeof clinical.canEditAttentionAnamnesis === "function" &&
      clinical.canEditAttentionAnamnesis(currentAtt, currentSession);

    const responseActions = [
      canSendToAnamnesis &&
        el("button", {
          className: "ai-mini-btn ai-send-anam-btn",
          type: "button",
          dataset: { aiAction: "send-to-anamnesis" },
          title: "Abrir editor de anamnesis en Eloísa con este borrador",
          iconText: ["edit", "Llevar a Anamnesis"],
          onClick: () => {
            const targetAtt = currentAtt;
            const draft = result.text;
            const label = `Asistente IA (${activeTask.shortLabel})`;
            close();
            onSendToAnamnesisEditor(targetAtt, draft, label);
          },
        }),
      el("button", {
        className: "ai-mini-btn",
        type: "button",
        dataset: { aiAction: "copy-response" },
        iconText: ["copy", "Copiar respuesta"],
        onClick: async () => {
          await copyText(result.text);
          showToast("Respuesta clínica copiada");
        },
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
      el("div", { className: "ai-response-content" }, renderSafeMarkdownNodes(result.text)),
      el("div", { className: "ai-response-meta" }, [
        el("span", { text: usageParts.join(" · ") }),
        el("span", { text: "Apoyo clínico · Verifica siempre contra la ficha original" }),
      ]),
    ]);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const bundle = rebuildBundle();
    const provider = cfg.getActiveProvider();
    const activeKey = cfg.getActiveApiKey();
    const activeTask = clinical.getAiClinicalTask(selectedTaskId);
    const isSafe = Boolean(bundle?.verification?.safe);

    modalEl.textContent = "";

    const headerBar = buildHeaderBar(bundle);
    const { topStrip, previewDrawer } = buildTopStripAndPreview(bundle, provider, activeKey, isSafe);
    const configDrawer = buildAiConfigDrawer({
      clinical,
      cfg,
      selectedTaskId,
      isSyncStorageAvailable,
      busy,
      testingConn,
      onTestConnection: () => handleTestConnection(),
      onRender: () => render(),
    });
    const taskCard = buildTaskCard(bundle, provider, activeKey, activeTask, isSafe);
    const statusEl = statusMsg
      ? el("div", {
          className: `ai-status-msg ${statusTone}`,
          dataset: { aiStatus: statusTone },
          text: statusMsg,
        })
      : null;
    const responseBox = buildResponseBox(activeTask);

    const body = el("div", { className: "ai-modal-body" }, [
      topStrip,
      previewDrawer,
      configDrawer,
      taskCard,
      statusEl,
      responseBox,
    ]);

    modalEl.appendChild(headerBar);
    modalEl.appendChild(body);
  }

  async function open(att, session = null) {
    if (!att || !modalEl) return;
    if (!openFlag) focusRestorer.capture();
    currentAtt = att;
    currentSession = session;
    scope = "single";
    historyAttentions = [];
    historyLoadedForKey = "";
    historyLoading = false;
    lastResult = null;
    statusMsg = "";
    busy = false;
    testingConn = false;
    cfg.resetEphemeralState();
    openFlag = true;
    modalEl.classList.remove("hidden");

    await cfg.loadSavedConfig(selectedTaskId);
    if (att.isScheduledOnly) {
      scope = "longitudinal";
      rebuildBundle();
      render();
      await ensureLongitudinalHistory();
      return;
    }
    rebuildBundle();
    render();
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    busy = false;
    testingConn = false;
    cfg.resetEphemeralState();
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.textContent = "";
    }
    if (wasOpen) focusRestorer.restore();
  }

  function isOpen() {
    return openFlag;
  }

  return {
    open,
    close,
    isOpen,
    getLastBundle: () => lastBundle,
  };
}
