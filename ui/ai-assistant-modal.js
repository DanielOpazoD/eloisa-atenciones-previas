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
import { el, copyTextToClipboard, createFocusRestorer } from "./dom.js";
import {
  createAiConfigStore,
  AI_CONFIG_META_KEY,
  AI_KEY_STORAGE_KEY,
  AI_PROMPTS_STORAGE_KEY,
  AI_VAULT_STORAGE_KEY,
} from "./ai-config-store.js";
import { buildAiConfigDrawer } from "./ai-config-panel.js";
import {
  buildAiHeaderBar,
  buildAiTopStripAndPreview,
  buildAiTaskCard,
  buildAiResponseBox,
} from "./ai-assistant-view.js";
import { renderSafeMarkdownNodes } from "./safe-markdown.js";
import { createAiSourcePicker } from "./ai-source-picker.js";

export { renderSafeMarkdownNodes };

export {
  AI_CONFIG_META_KEY,
  AI_KEY_STORAGE_KEY,
  AI_PROMPTS_STORAGE_KEY,
  AI_VAULT_STORAGE_KEY,
};

/**
 * @import { Attention, SanitizedSession, AiCompletionResult } from "../lib/clinical/types.js"
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<ClinicalDomainApi["buildAiPromptBundle"]>} AiPromptBundle
 * @typedef {{
 *   ok?: boolean,
 *   error?: string,
 *   attentions?: unknown[],
 *   items?: unknown[],
 * } | null | undefined} AiHistoryBridgeResponse
 * @typedef {{
 *   ok?: boolean,
 *   model?: string,
 *   latencyMs?: number,
 *   error?: string,
 * } | null | undefined} AiTestConnectionResult
 * @typedef {{
 *   getLabResults: (att: Attention, opts?: { maxOrders?: number }) => Promise<{ ok: boolean, entries?: unknown[], reason?: string } | null>,
 *   getImagingReports: (att: Attention, opts?: { maxReports?: number }) => Promise<{ ok: boolean, entries?: unknown[], reason?: string } | null>,
 * }} AiClinicalSources
 */

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: ClinicalDomainApi,
 *   callBridge?: ((payload: Record<string, unknown>) => Promise<AiHistoryBridgeResponse>) | null,
 *   callAiCompletion: (payload: Record<string, unknown>) => Promise<AiCompletionResult | null | undefined>,
 *   testAiConnection: (payload: Record<string, unknown>) => Promise<AiTestConnectionResult>,
 *   hasAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   requestAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSyncedValue?: ((key: string) => Promise<unknown>) | null,
 *   saveSyncedValue?: ((key: string, val: unknown) => Promise<unknown>) | null,
 *   removeSyncedValue?: ((key: string) => Promise<unknown>) | null,
 *   isSyncStorageAvailable?: () => boolean,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   getLoadedPatientAttentions?: (att: Attention) => Attention[],
 *   loadPatientExtras?: (att: Attention) => Promise<{ farmacosEnUso?: unknown[] } | null>,
 *   clinicalSources?: AiClinicalSources | null,
 *   onSendToAnamnesisEditor?: ((att: Attention, draftText: string, taskLabel?: string) => void)|null,
 *   onSessionLost?: (msg?: string) => void,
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
  loadPatientExtras = async () => null,
  clinicalSources = null,
  onSendToAnamnesisEditor = null,
  onSessionLost = () => {},
  copyText = copyTextToClipboard,
  showToast = () => {},
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {"single"|"longitudinal"} */
  let scope = "single";
  /** @type {Attention[]} */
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
  /** @type {AiCompletionResult | null} */
  let lastResult = null;
  /** @type {AiPromptBundle | null} */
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

  const sourcePicker = createAiSourcePicker({
    clinical,
    loadExtras: loadPatientExtras,
    clinicalSources,
    loadStoredValue,
    saveStoredValue,
    onChange: ({ userToggled }) => {
      // A response written for another set of sources no longer matches the context.
      if (userToggled) lastResult = null;
      render();
    },
  });

  /** @param {Attention | null | undefined} att */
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
      ...sourcePicker.getBundleOptions(),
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
      if (res && !res.ok && typeof clinical.isSessionLost === "function" && clinical.isSessionLost(res)) {
        onSessionLost(res.error);
        return;
      }
      const rawList = Array.isArray(res?.attentions)
        ? res.attentions
        : Array.isArray(res?.items)
          ? res.items
          : [];
      if (res && res.ok && rawList.length > 0) {
        const normalized = /** @type {Attention[]} */ (
          rawList
            .map((/** @type {unknown} */ raw) => clinical.normalizeAttention(raw))
            .filter((/** @type {Attention | null} */ item) => Boolean(item))
        );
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
      if (openFlag) {
        rebuildBundle();
        render();
      }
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
        err instanceof Error && err.message ? err.message : err,
        apiKey
      );
    } finally {
      testingConn = false;
      render();
    }
  }

  async function handleRunAi() {
    if (sourcePicker.isLoading()) {
      // Never send a context that is missing a source the clinician ticked.
      statusTone = "info";
      statusMsg = "Leyendo las fuentes marcadas…";
      render();
      await sourcePicker.whenSettled();
      statusMsg = "";
    }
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
        err instanceof Error && err.message ? err.message : err,
        apiKey
      );
    } finally {
      busy = false;
      render();
    }
  }

  /**
   * @param {(bundle: AiPromptBundle) => string} pick
   * @param {string} toastMsg
   */
  async function copyBundleField(pick, toastMsg) {
    await sourcePicker.whenSettled();
    const fresh = rebuildBundle();
    if (!fresh || !fresh.verification.safe) return;
    await copyText(pick(fresh));
    showToast(toastMsg);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const bundle = rebuildBundle();
    const provider = cfg.getActiveProvider();
    const activeKey = cfg.getActiveApiKey();
    const activeTask = clinical.getAiClinicalTask(selectedTaskId);
    const isSafe = Boolean(bundle?.verification?.safe);

    modalEl.textContent = "";

    const headerBar = buildAiHeaderBar({ scope, bundle, onClose: () => close() });
    const { topStrip, previewDrawer } = buildAiTopStripAndPreview({
      bundle,
      provider,
      activeKey,
      activeModel: cfg.getActiveModel(),
      isSafe,
      scope,
      historyLoading,
      previewExpanded,
      configExpanded: cfg.data.configExpanded,
      vaultLocked: cfg.needsVaultUnlock(),
      onTogglePreview: () => {
        previewExpanded = !previewExpanded;
        render();
      },
      onSelectScopeSingle: () => {
        if (scope === "single") return;
        scope = "single";
        lastResult = null;
        render();
      },
      onSelectScopeLongitudinal: async () => {
        if (scope === "longitudinal" && !historyLoading) return;
        scope = "longitudinal";
        lastResult = null;
        await ensureLongitudinalHistory();
        render();
      },
      onToggleConfig: () => {
        cfg.data.configExpanded = !cfg.data.configExpanded;
        render();
      },
    });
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
    const activePromptInfo = cfg.getTaskPromptInfo(selectedTaskId);
    const taskCard = buildAiTaskCard({
      clinical,
      bundle,
      provider,
      activeKey,
      activeTask,
      selectedTaskId,
      customPrompts: cfg.data.customPrompts,
      activePromptIsCustom: activePromptInfo.isCustom,
      customQuestion,
      busy,
      testingConn,
      isSafe,
      onSelectTask: (taskId) => {
        selectedTaskId = taskId;
        if (!cfg.data.promptEditorDirty) cfg.selectPromptEditorTask(taskId);
        render();
      },
      onEditTaskPrompt: () => {
        cfg.selectPromptEditorTask(selectedTaskId);
        cfg.data.configExpanded = true;
        cfg.data.configTab = "prompts";
        render();
      },
      onQuestionInput: (val) => {
        customQuestion = val;
      },
      onCopyCase: () =>
        copyBundleField(
          (b) => b.contextMarkdown,
          "Caso clínico desidentificado copiado (listo para pegar en cualquier IA)"
        ),
      onCopyPrompt: () => copyBundleField((b) => b.userPrompt, "Prompt y caso anonimizado copiados"),
      onCopyJson: () =>
        copyBundleField(
          (b) => JSON.stringify(b.caseJson, null, 2),
          "ClinicalCaseV1 JSON desidentificado copiado"
        ),
      onRunAi: () => handleRunAi(),
    });
    const statusEl = statusMsg
      ? el("div", {
          className: `ai-status-msg ${statusTone}`,
          dataset: { aiStatus: statusTone },
          text: statusMsg,
        })
      : null;
    const canSendToAnamnesis =
      typeof onSendToAnamnesisEditor === "function" &&
      typeof clinical.canEditAttentionAnamnesis === "function" &&
      clinical.canEditAttentionAnamnesis(currentAtt, currentSession);
    const responseBox = buildAiResponseBox({
      result: lastResult,
      activeTask,
      canSendToAnamnesis,
      onSendToAnamnesis: () => {
        const targetAtt = currentAtt;
        const draft = lastResult?.text || "";
        const label = `Asistente IA (${activeTask.shortLabel})`;
        close();
        if (targetAtt) onSendToAnamnesisEditor?.(targetAtt, draft, label);
      },
      onCopyResponse: async () => {
        if (!lastResult?.text) return;
        await copyText(lastResult.text);
        showToast("Respuesta clínica copiada");
      },
    });

    const body = el("div", { className: "ai-modal-body" }, [
      topStrip,
      sourcePicker.buildRow(bundle),
      previewDrawer,
      configDrawer,
      taskCard,
      statusEl,
      responseBox,
    ]);

    modalEl.appendChild(headerBar);
    modalEl.appendChild(body);
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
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

    sourcePicker.setPatient(att, getPatientKey(att));
    await Promise.all([cfg.loadSavedConfig(selectedTaskId), sourcePicker.loadPreferences()]);
    if (att.isScheduledOnly) {
      scope = "longitudinal";
      rebuildBundle();
      render();
      sourcePicker.ensureLoaded();
      await ensureLongitudinalHistory();
      return;
    }
    rebuildBundle();
    render();
    sourcePicker.ensureLoaded();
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

  /**
   * Executes a single zero-PHI quick text completion using the clinician's saved AI provider
   * & unlocked key (used by SIC / OAP clinical rationale polishers). Fail-closed on PHI.
   * @param {{ systemPrompt: string, userPrompt: string }} opts
   * @returns {Promise<{ ok: boolean, text?: string, error?: string }>}
   */
  async function runQuickZeroPhiPrompt({ systemPrompt, userPrompt }) {
    await cfg.loadSavedConfig(selectedTaskId);
    const provider = cfg.getActiveProvider();
    const apiKey = cfg.getActiveApiKey();
    if (!apiKey) {
      return {
        ok: false,
        error: cfg.needsVaultUnlock()
          ? "Desbloquea tu bóveda de claves en «Asistente IA» para pulir con IA."
          : "Configura una clave API en «Asistente IA» para usar esta ayuda.",
      };
    }
    const cleanUser = clinical.scrubFreeTextPhi(String(userPrompt || "").trim());
    const phiCheck = clinical.assertNoObviousPhi(cleanUser);
    if (!phiCheck.safe) {
      return {
        ok: false,
        error: "Se detectaron datos identificatorios en el texto; revisa antes de enviar a IA.",
      };
    }
    const hasPerm = await hasAiHostPermission(provider.originPattern);
    if (!hasPerm) {
      const granted = await requestAiHostPermission(provider.originPattern);
      if (!granted) {
        return { ok: false, error: `Permiso denegado para ${provider.label}.` };
      }
    }
    const res = await callAiCompletion({
      providerId: provider.id,
      model: cfg.getActiveModel(),
      apiKey,
      systemPrompt,
      userPrompt: cleanUser,
      maxTokens: 550,
    });
    if (!res || !res.ok || !res.text) {
      return { ok: false, error: res?.error || "La IA no devolvió respuesta." };
    }
    return { ok: true, text: String(res.text).trim() };
  }

  return {
    open,
    close,
    isOpen,
    getLastBundle: () => lastBundle,
    runQuickZeroPhiPrompt,
  };
}
