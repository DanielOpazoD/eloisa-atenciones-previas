/**
 * Zero-PHI AI Clinical Assistant Modal Controller.
 *
 * Supports:
 *  - Zero-cost offline workflow: inspect exact de-identified Markdown/JSON and copy in 1 click
 *    for external LLM web UIs without configuring any API key.
 *  - Direct BYOK API workflow: Anthropic Claude, OpenAI, and DeepSeek routed directly through
 *    the MV3 Service Worker with least-privilege optional host permissions and fail-closed PHI gates.
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only) and zero direct browser extension API calls
 * (all platform IO is injected through `ui/bridge.js`).
 */
import { el, svgIcon, copyTextToClipboard, createFocusRestorer } from "./dom.js";

export const AI_CONFIG_META_KEY = "eloisa_ap_ai_config_v1";
export const AI_KEY_STORAGE_KEY = "eloisa_ap_ai_keys_v1";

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
    if (m.index > lastIdx) {
      nodes.push(str.slice(lastIdx, m.index));
    }
    nodes.push(el("strong", { text: m[1] }));
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < str.length) {
    nodes.push(str.slice(lastIdx));
  }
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
      currentList.appendChild(el("li", {}, renderInlineBoldNodes(bulletMatch[1])));
      continue;
    }

    const numMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (numMatch) {
      if (!currentList || currentListTag !== "ol") {
        flushList();
        currentList = el("ol", { className: "ai-md-list" });
        currentListTag = "ol";
      }
      currentList.appendChild(el("li", {}, renderInlineBoldNodes(numMatch[1])));
      continue;
    }

    flushList();
    blocks.push(el("p", { className: "ai-md-p" }, renderInlineBoldNodes(trimmed)));
  }

  flushList();
  return blocks;
}

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge?: (payload: any) => Promise<any>,
 *   callAiCompletion: (payload: any) => Promise<any>,
 *   testAiConnection: (payload: any) => Promise<any>,
 *   hasAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   requestAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<any>,
 *   saveStoredValue?: (key: string, val: any) => any,
 *   removeStoredValue?: (key: string) => Promise<any>,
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
  let currentAtt = null;
  let currentSession = null;
  /** @type {"single"|"longitudinal"} */
  let scope = "single";
  let historyAttentions = [];
  let historyLoadedForKey = "";
  let historyLoading = false;

  let selectedTaskId = "summary";
  let customQuestion = "";
  let configExpanded = false;
  let previewExpanded = false;

  // Provider configuration state (keys live only in RAM or user-opted storage)
  let providerId = "anthropic";
  let modelId = clinical.AI_PROVIDERS.anthropic.defaultModel;
  let customModelId = "";
  /** @type {"session"|"local"} */
  let storageMode = "session";
  /** @type {Record<string, string>} */
  let apiKeysByProvider = {};
  let hostPermissionGranted = false;

  // Execution state
  let busy = false;
  let testingConn = false;
  let statusMsg = "";
  /** @type {"info"|"ok"|"error"} */
  let statusTone = "info";
  let lastResult = null;
  let lastBundle = null;

  function getActiveProvider() {
    return clinical.getAiProvider(providerId) || clinical.AI_PROVIDERS.anthropic;
  }

  function getActiveModel() {
    if (modelId === "__custom__") {
      return customModelId.trim() || getActiveProvider().defaultModel;
    }
    return modelId || getActiveProvider().defaultModel;
  }

  function getActiveApiKey() {
    return String(apiKeysByProvider[getActiveProvider().id] || "").trim();
  }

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
    });
    return lastBundle;
  }

  async function loadSavedConfig() {
    try {
      const [meta, sessionKeys, localKeys] = await Promise.all([
        loadStoredValue(AI_CONFIG_META_KEY),
        loadSessionValue(AI_KEY_STORAGE_KEY),
        loadStoredValue(AI_KEY_STORAGE_KEY),
      ]);

      if (meta && typeof meta === "object") {
        if (clinical.getAiProvider(meta.provider)) {
          providerId = meta.provider;
        }
        if (meta.storageMode === "local" || meta.storageMode === "session") {
          storageMode = meta.storageMode;
        }
        const def = getActiveProvider();
        if (typeof meta.model === "string" && meta.model.trim()) {
          const isPreset = def.models.some((m) => m.id === meta.model.trim());
          if (isPreset) {
            modelId = meta.model.trim();
            customModelId = "";
          } else {
            modelId = "__custom__";
            customModelId = meta.model.trim();
          }
        } else {
          modelId = def.defaultModel;
          customModelId = "";
        }
      }

      /** @type {Record<string, string>} */
      const mergedKeys = {};
      if (localKeys && typeof localKeys === "object") Object.assign(mergedKeys, localKeys);
      if (sessionKeys && typeof sessionKeys === "object") Object.assign(mergedKeys, sessionKeys);
      apiKeysByProvider = mergedKeys;
    } catch {
      // Fall back cleanly to defaults
    }

    hostPermissionGranted = await hasAiHostPermission(getActiveProvider().originPattern);
    configExpanded = !getActiveApiKey();
  }

  async function persistConfig({ showFeedback = true } = {}) {
    const activeProvider = getActiveProvider();
    const resolvedModel = getActiveModel();
    saveStoredValue(AI_CONFIG_META_KEY, {
      provider: activeProvider.id,
      model: resolvedModel,
      storageMode,
    });

    /** @type {Record<string, string>} */
    const cleanKeys = {};
    for (const [k, v] of Object.entries(apiKeysByProvider)) {
      const trimmed = String(v || "").trim();
      if (trimmed) cleanKeys[k] = trimmed;
    }
    apiKeysByProvider = cleanKeys;

    if (Object.keys(cleanKeys).length === 0) {
      await removeSessionValue(AI_KEY_STORAGE_KEY);
      await removeStoredValue(AI_KEY_STORAGE_KEY);
    } else if (storageMode === "local") {
      saveStoredValue(AI_KEY_STORAGE_KEY, cleanKeys);
      await removeSessionValue(AI_KEY_STORAGE_KEY);
    } else {
      await saveSessionValue(AI_KEY_STORAGE_KEY, cleanKeys);
      await removeStoredValue(AI_KEY_STORAGE_KEY);
    }

    if (showFeedback) {
      showToast(
        storageMode === "local"
          ? "Configuración IA guardada en este navegador"
          : "Configuración IA guardada solo en RAM de sesión"
      );
    }
  }

  async function ensureLongitudinalHistory() {
    if (!currentAtt) return;
    const pKey = getPatientKey(currentAtt);
    if (historyLoadedForKey === pKey && historyAttentions.length > 0) return;

    const alreadyLoaded = (getLoadedPatientAttentions(currentAtt) || []).filter(Boolean);
    const canQueryBridge = Boolean(
      callBridge &&
        (currentAtt.idUsuario > 0 ||
          currentAtt.id > 0 ||
          currentAtt.idCita > 0 ||
          currentAtt.rutRaw)
    );
    if (!canQueryBridge) {
      historyAttentions = alreadyLoaded.length ? alreadyLoaded : [currentAtt];
      historyLoadedForKey = pKey;
      return;
    }

    historyLoading = true;
    render();
    try {
      const now = new Date();
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 730);
      const res = await callBridge({
        action: clinical.ACTIONS.FETCH_PATIENT_HISTORY,
        idUsuario: currentAtt.idUsuario || 0,
        attentionId: currentAtt.id > 0 ? currentAtt.id : 0,
        idCita: currentAtt.idCita || 0,
        rutRaw: currentAtt.rutRaw || "",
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
        // Merge current detailed encounter if present so hydrated fields aren't lost
        historyAttentions = normalized.map((item) =>
          item.id === currentAtt.id && currentAtt.detailLoaded ? currentAtt : item
        );
        if (!currentAtt.isScheduledOnly && !historyAttentions.some((a) => a.id === currentAtt.id)) {
          historyAttentions.unshift(currentAtt);
        }
        historyLoadedForKey = pKey;
      } else {
        historyAttentions = alreadyLoaded.length ? alreadyLoaded : [currentAtt];
      }
    } catch {
      historyAttentions = alreadyLoaded.length ? alreadyLoaded : [currentAtt];
    } finally {
      historyLoading = false;
      rebuildBundle();
      render();
    }
  }

  async function ensureProviderPermission() {
    const provider = getActiveProvider();
    if (await hasAiHostPermission(provider.originPattern)) {
      hostPermissionGranted = true;
      return true;
    }
    const granted = await requestAiHostPermission(provider.originPattern);
    hostPermissionGranted = Boolean(granted);
    return hostPermissionGranted;
  }

  async function handleTestConnection() {
    const provider = getActiveProvider();
    const apiKey = getActiveApiKey();
    if (!apiKey) {
      statusTone = "error";
      statusMsg = `Ingresa tu clave API de ${provider.label} antes de probar la conexión.`;
      configExpanded = true;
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

    await persistConfig({ showFeedback: false });
    testingConn = true;
    statusTone = "info";
    statusMsg = `Probando conexión directa con ${provider.label}…`;
    render();

    try {
      const res = await testAiConnection({
        provider: provider.id,
        apiKey,
        model: getActiveModel(),
      });
      if (res && res.ok) {
        statusTone = "ok";
        statusMsg = `Conexión verificada con ${provider.shortLabel} (${res.model || getActiveModel()}) en ${Math.max(1, Math.round((res.latencyMs || 0) / 100) / 10)} s.`;
        configExpanded = false;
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

    const provider = getActiveProvider();
    const apiKey = getActiveApiKey();
    if (!apiKey) {
      configExpanded = true;
      statusTone = "info";
      statusMsg = `Configura tu clave API de ${provider.label} para ejecutar directamente, o usa «Copiar caso anonimizado» sin clave API.`;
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

    await persistConfig({ showFeedback: false });
    busy = true;
    statusMsg = "";
    lastResult = null;
    render();

    try {
      const res = await callAiCompletion({
        provider: provider.id,
        apiKey,
        model: getActiveModel(),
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
        text: "← Volver",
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
      text: isSafe ? "🛡️ Sin ID · 0 PHI ▾" : "⛔ Revisión PHI",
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

    const gearBtn = el(
      "button",
      {
        className: `ai-gear-btn${configExpanded ? " is-open" : ""}${activeKey ? " is-ready" : ""}`,
        type: "button",
        dataset: { aiAction: "toggle-config" },
        title: activeKey
          ? `API configurada: ${provider.shortLabel} (${getActiveModel()})`
          : "Configurar proveedor y clave API (opcional)",
        "aria-expanded": String(configExpanded),
        onClick: () => {
          configExpanded = !configExpanded;
          render();
        },
      },
      [
        el("span", { text: "⚙" }),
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
    const taskChips = clinical.AI_CLINICAL_TASKS.map((task) =>
      el("button", {
        className: `ai-task-chip${selectedTaskId === task.id ? " active" : ""}`,
        type: "button",
        dataset: { aiTask: task.id },
        text: task.shortLabel,
        onClick: () => {
          selectedTaskId = task.id;
          render();
        },
      })
    );

    const questionArea = el("textarea", {
      className: "ai-textarea",
      dataset: { aiInput: "question" },
      placeholder:
        selectedTaskId === "custom"
          ? "Ej: ¿Qué exámenes prioritarios faltan según la evolución renal y terapia actual?"
          : "Indicación adicional opcional (se anonimiza automáticamente antes de enviar)…",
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
          text: "📋 Copiar caso anonimizado",
          onClick: copyCaseAction,
        }),
      el("button", {
        className: "ai-export-item",
        type: "button",
        disabled: !isSafe || !bundle,
        dataset: { aiAction: "copy-prompt" },
        text: "📋 Copiar prompt + caso",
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
        text: activeKey ? "📋 Copiar ▾" : "Más ▾",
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
            text: "⚙ Conectar API",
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
            [el("span", { text: "📋 Copiar para IA" })]
          ),
        ];

    return el("section", { className: "ai-card" }, [
      el("div", { className: "ai-task-chips" }, taskChips),
      el("div", { className: "ai-task-desc", text: activeTask.description }),
      questionArea,
      el("div", { className: "ai-run-row" }, actionRowChildren),
    ]);
  }

  function buildConfigDrawer(provider, activeKey) {
    const providerSelect = el(
      "select",
      {
        className: "ai-select",
        dataset: { aiInput: "provider" },
        onChange: async (e) => {
          providerId = e.target.value;
          const nextDef = getActiveProvider();
          modelId = nextDef.defaultModel;
          customModelId = "";
          hostPermissionGranted = await hasAiHostPermission(nextDef.originPattern);
          render();
        },
      },
      clinical.AI_PROVIDER_LIST.map((p) =>
        el("option", {
          value: p.id,
          text: p.label,
          selected: p.id === provider.id || undefined,
        })
      )
    );
    /** @type {any} */ (providerSelect).value = provider.id;

    const modelOptions = [
      ...provider.models.map((m) =>
        el("option", {
          value: m.id,
          text: m.label,
          selected: modelId === m.id || undefined,
        })
      ),
      el("option", {
        value: "__custom__",
        text: "Otro modelo personalizado…",
        selected: modelId === "__custom__" || undefined,
      }),
    ];
    const modelSelect = el(
      "select",
      {
        className: "ai-select",
        dataset: { aiInput: "model" },
        onChange: (e) => {
          modelId = e.target.value;
          render();
        },
      },
      modelOptions
    );
    /** @type {any} */ (modelSelect).value = modelId;

    const keyInput = el("input", {
      className: "ai-input",
      type: "password",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: provider.keyPlaceholder,
      dataset: { aiInput: "apiKey" },
      value: activeKey,
      onInput: (e) => {
        apiKeysByProvider[provider.id] = e.target.value;
      },
    });
    /** @type {any} */ (keyInput).value = activeKey;

    const storageSelect = el(
      "select",
      {
        className: "ai-select",
        dataset: { aiInput: "storageMode" },
        onChange: (e) => {
          storageMode = e.target.value === "local" ? "local" : "session";
        },
      },
      [
        el("option", {
          value: "session",
          text: "Solo RAM de sesión (recomendado)",
          selected: storageMode === "session" || undefined,
        }),
        el("option", {
          value: "local",
          text: "Guardar en este navegador",
          selected: storageMode === "local" || undefined,
        }),
      ]
    );
    /** @type {any} */ (storageSelect).value = storageMode;

    const configFields = [
      el("label", { className: "ai-field" }, [el("span", { text: "Proveedor API" }), providerSelect]),
      el("label", { className: "ai-field" }, [el("span", { text: "Modelo" }), modelSelect]),
    ];

    if (modelId === "__custom__") {
      const customInput = el("input", {
        className: "ai-input",
        type: "text",
        placeholder: `Ej: ${provider.defaultModel}`,
        dataset: { aiInput: "customModel" },
        value: customModelId,
        onInput: (e) => {
          customModelId = e.target.value;
        },
      });
      /** @type {any} */ (customInput).value = customModelId;
      configFields.push(
        el("label", { className: "ai-field full" }, [
          el("span", { text: "ID de modelo personalizado" }),
          customInput,
        ])
      );
    }

    configFields.push(
      el("label", { className: "ai-field" }, [
        el("span", { text: `Clave API (${provider.shortLabel})` }),
        keyInput,
      ]),
      el("label", { className: "ai-field" }, [
        el("span", { text: "Persistencia de clave" }),
        storageSelect,
      ]),
      el("div", { className: "ai-config-actions" }, [
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          dataset: { aiAction: "save-config" },
          text: "Guardar",
          onClick: async () => {
            await persistConfig({ showFeedback: true });
            render();
          },
        }),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: testingConn || busy,
          dataset: { aiAction: "test-conn" },
          text: testingConn ? "Probando…" : "Probar conexión",
          onClick: () => handleTestConnection(),
        }),
        activeKey &&
          el("button", {
            className: "ai-mini-btn danger",
            type: "button",
            dataset: { aiAction: "clear-key" },
            text: "Borrar clave",
            onClick: async () => {
              delete apiKeysByProvider[provider.id];
              await persistConfig({ showFeedback: false });
              showToast(`Clave API de ${provider.shortLabel} eliminada`);
              render();
            },
          }),
      ]),
      el("div", {
        className: "ai-config-note",
        text: `Conexión directa HTTPS desde la extensión hacia ${provider.endpoint} (sin servidores intermedios). Eloísa nunca tiene acceso a tu clave API.`,
      })
    );

    return el(
      "section",
      {
        className: `ai-drawer${configExpanded ? "" : " hidden"}`,
        dataset: { aiDrawer: "config" },
      },
      [
        el("div", { className: "ai-drawer-meta" }, [
          el("span", { text: `API · ${provider.shortLabel} (${getActiveModel()})` }),
          el("span", {
            className: `ai-details-badge${activeKey ? " ok" : ""}`,
            text: activeKey
              ? hostPermissionGranted
                ? "Lista"
                : "Falta permiso"
              : "Sin clave",
          }),
        ]),
        el("div", { className: "ai-config-grid" }, configFields),
      ]
    );
  }

  function buildResponseBox(activeTask) {
    if (!lastResult || !lastResult.ok) return null;
    const usageParts = [];
    if (lastResult.model) usageParts.push(lastResult.model);
    if (lastResult.usage?.inputTokens || lastResult.usage?.outputTokens) {
      usageParts.push(`${lastResult.usage.inputTokens}→${lastResult.usage.outputTokens} tok`);
    }
    if (lastResult.latencyMs) {
      usageParts.push(`${(lastResult.latencyMs / 1000).toFixed(1)} s`);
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
          text: "✎ Llevar a Anamnesis",
          onClick: () => {
            const targetAtt = currentAtt;
            const draft = lastResult.text;
            const label = `Asistente IA (${activeTask.shortLabel})`;
            close();
            onSendToAnamnesisEditor(targetAtt, draft, label);
          },
        }),
      el("button", {
        className: "ai-mini-btn",
        type: "button",
        dataset: { aiAction: "copy-response" },
        text: "📋 Copiar respuesta",
        onClick: async () => {
          await copyText(lastResult.text);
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
      el("div", { className: "ai-response-content" }, renderSafeMarkdownNodes(lastResult.text)),
      el("div", { className: "ai-response-meta" }, [
        el("span", { text: usageParts.join(" · ") }),
        el("span", { text: "Apoyo clínico · Verifica siempre contra la ficha original" }),
      ]),
    ]);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const bundle = rebuildBundle();
    const provider = getActiveProvider();
    const activeKey = getActiveApiKey();
    const activeTask = clinical.getAiClinicalTask(selectedTaskId);
    const isSafe = Boolean(bundle?.verification?.safe);

    modalEl.textContent = "";

    const headerBar = buildHeaderBar(bundle);
    const { topStrip, previewDrawer } = buildTopStripAndPreview(bundle, provider, activeKey, isSafe);
    const configDrawer = buildConfigDrawer(provider, activeKey);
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
    openFlag = true;
    modalEl.classList.remove("hidden");

    await loadSavedConfig();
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
