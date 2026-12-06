/**
 * Zero-PHI AI Clinical Assistant Modal Controller.
 *
 * Supports:
 *  - Zero-cost offline workflow: inspect exact de-identified Markdown/JSON and copy in 1 click
 *    for external LLM web UIs without configuring any API key.
 *  - Direct BYOK API workflow: Anthropic Claude (Sonnet 5.5, Opus 5.5, Fable 5.2, Haiku 5.5),
 *    OpenAI, and DeepSeek routed directly through the MV3 Service Worker with least-privilege
 *    optional host permissions and fail-closed PHI gates.
 *  - Per-task saved custom prompts (Resumen, Evolución, Fármacos, Interconsulta, Pregunta libre)
 *    persisted cleanly without PHI and restorable to clinical defaults in 1 click.
 *
 * Strictly XSS-safe (`textContent` / DOM nodes only) and zero direct browser extension API calls
 * (all platform IO is injected through `ui/bridge.js`).
 */
import { el, svgIcon, copyTextToClipboard, createFocusRestorer } from "./dom.js";
import {
  AI_VAULT_STORAGE_KEY,
  AI_VAULT_MIN_PIN_LENGTH,
  isEncryptedAiVaultEnvelope,
  encryptAiKeyVault,
  decryptAiKeyVault,
  formatVaultTimestamp,
} from "./ai-key-vault.js";

export const AI_CONFIG_META_KEY = "eloisa_ap_ai_config_v1";
export const AI_KEY_STORAGE_KEY = "eloisa_ap_ai_keys_v1";
export const AI_PROMPTS_STORAGE_KEY = "eloisa_ap_ai_prompts_v1";
export { AI_VAULT_STORAGE_KEY };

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
 *   callBridge?: (payload: any) => Promise<any>,
 *   callAiCompletion: (payload: any) => Promise<any>,
 *   testAiConnection: (payload: any) => Promise<any>,
 *   hasAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   requestAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<any>,
 *   saveStoredValue?: (key: string, val: any) => any,
 *   removeStoredValue?: (key: string) => Promise<any>,
 *   loadSyncedValue?: (key: string) => Promise<any>,
 *   saveSyncedValue?: (key: string, val: any) => Promise<any>,
 *   removeSyncedValue?: (key: string) => Promise<any>,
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
  /** @type {"api"|"prompts"} */
  let configTab = "api";
  let previewExpanded = false;
  let showApiKey = false;

  // Saved custom prompts per task id (`summary`, `evolution_draft`, `med_review`, `referral_draft`, `custom`)
  /** @type {Record<string, string>} */
  let customPrompts = {};
  let promptEditorTaskId = "summary";
  let promptEditorDraft = "";
  let promptEditorDirty = false;

  // Provider configuration state (keys live in RAM, local browser, or AES-256-GCM synced vault)
  let providerId = "anthropic";
  let modelId = clinical.AI_PROVIDERS.anthropic.defaultModel;
  let customModelId = "";
  /** @type {"session"|"local"|"sync"} */
  let storageMode = "session";
  let rememberUnlocked = true;
  /** @type {Record<string, string>} */
  let apiKeysByProvider = {};
  let hostPermissionGranted = false;

  // Encrypted cloud sync vault state (passphrases NEVER persist to any storage)
  /** @type {any} */
  let syncedVault = null;
  let localVaultUpdatedAt = 0;
  let vaultPinDraft = "";
  let unlockPinDraft = "";
  let sessionVaultPin = "";
  let showVaultPin = false;
  let keysModifiedInModal = false;
  let vaultBusy = false;
  let confirmDeleteVault = false;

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

  function hasAnyDecryptedKey() {
    return Object.values(apiKeysByProvider).some((v) => Boolean(String(v || "").trim()));
  }

  function needsVaultUnlock() {
    return Boolean(syncedVault) && !hasAnyDecryptedKey();
  }

  function hasNewerRemoteVault() {
    return (
      Boolean(syncedVault) &&
      hasAnyDecryptedKey() &&
      Number(syncedVault?.updatedAt || 0) > Number(localVaultUpdatedAt || 0)
    );
  }

  /** @param {any} vault */
  function formatVaultProvidersLabel(vault) {
    const ids = Array.isArray(vault?.providers) ? vault.providers : [];
    const labels = ids
      .map((id) => clinical.getAiProvider(id)?.shortLabel || String(id))
      .filter(Boolean);
    return labels.length ? labels.join(", ") : "IA";
  }

  function applyResolvedModel(def, rawSavedModel, isCustomFlag) {
    const resolvedModel =
      typeof clinical.resolveStoredModelId === "function"
        ? clinical.resolveStoredModelId(def.id, rawSavedModel, Boolean(isCustomFlag))
        : rawSavedModel || def.defaultModel;
    if (resolvedModel) {
      const isPreset = def.models.some((m) => m.id === resolvedModel);
      if (isPreset) {
        modelId = resolvedModel;
        customModelId = "";
      } else {
        modelId = "__custom__";
        customModelId = resolvedModel;
      }
    } else {
      modelId = def.defaultModel;
      customModelId = "";
    }
  }

  function getTaskPromptInfo(taskId) {
    if (typeof clinical.resolveAiTaskInstruction === "function") {
      return clinical.resolveAiTaskInstruction(taskId, customPrompts);
    }
    const task = clinical.getAiClinicalTask(taskId);
    const saved = String(customPrompts[task.id] || "").trim();
    const isCustom = Boolean(saved) && saved !== task.instruction.trim();
    return {
      task,
      instruction: isCustom ? saved : task.instruction,
      defaultInstruction: task.instruction,
      isCustom,
    };
  }

  function selectPromptEditorTask(taskId) {
    const info = getTaskPromptInfo(taskId);
    promptEditorTaskId = info.task.id;
    promptEditorDraft = info.instruction;
    promptEditorDirty = false;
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
      customPrompts,
    });
    return lastBundle;
  }

  async function loadSavedPrompts() {
    const raw = loadSyncedValue
      ? await loadSyncedValue(AI_PROMPTS_STORAGE_KEY)
      : await loadStoredValue(AI_PROMPTS_STORAGE_KEY);
    customPrompts =
      typeof clinical.normalizeCustomAiPrompts === "function"
        ? clinical.normalizeCustomAiPrompts(raw)
        : raw && typeof raw === "object"
          ? { ...raw }
          : {};
  }

  async function persistSavedPrompts() {
    const clean =
      typeof clinical.normalizeCustomAiPrompts === "function"
        ? clinical.normalizeCustomAiPrompts(customPrompts)
        : customPrompts;
    customPrompts = clean;
    if (saveSyncedValue) {
      await saveSyncedValue(AI_PROMPTS_STORAGE_KEY, clean);
    } else {
      saveStoredValue(AI_PROMPTS_STORAGE_KEY, clean);
    }
  }

  async function loadSavedConfig() {
    try {
      const [meta, sessionKeys, localKeys, syncedVaultRaw] = await Promise.all([
        loadStoredValue(AI_CONFIG_META_KEY),
        loadSessionValue(AI_KEY_STORAGE_KEY),
        loadStoredValue(AI_KEY_STORAGE_KEY),
        loadSyncedValue ? loadSyncedValue(AI_VAULT_STORAGE_KEY) : loadStoredValue(AI_VAULT_STORAGE_KEY),
        loadSavedPrompts(),
      ]);

      syncedVault = isEncryptedAiVaultEnvelope(syncedVaultRaw) ? syncedVaultRaw : null;
      localVaultUpdatedAt = 0;
      rememberUnlocked = true;

      if (meta && typeof meta === "object") {
        if (clinical.getAiProvider(meta.provider)) {
          providerId = meta.provider;
        }
        if (meta.storageMode === "local" || meta.storageMode === "session" || meta.storageMode === "sync") {
          storageMode = meta.storageMode;
        }
        if (typeof meta.rememberUnlocked === "boolean") {
          rememberUnlocked = meta.rememberUnlocked;
        }
        localVaultUpdatedAt = Number(meta.vaultUpdatedAt || 0);
        const def = getActiveProvider();
        const rawSavedModel = typeof meta.model === "string" ? meta.model.trim() : "";
        applyResolvedModel(def, rawSavedModel, Boolean(meta.isCustomModel));
      }

      /** @type {Record<string, string>} */
      const mergedKeys = {};
      if (localKeys && typeof localKeys === "object") Object.assign(mergedKeys, localKeys);
      if (sessionKeys && typeof sessionKeys === "object") Object.assign(mergedKeys, sessionKeys);
      apiKeysByProvider = mergedKeys;

      // On a new PC/profile where only the synced encrypted vault arrived, select sync mode cleanly
      if (syncedVault && !hasAnyDecryptedKey()) {
        storageMode = "sync";
      }
    } catch {
      // Fall back cleanly to defaults
    }

    vaultPinDraft = "";
    unlockPinDraft = "";
    showVaultPin = false;
    keysModifiedInModal = false;
    confirmDeleteVault = false;
    vaultBusy = false;

    selectPromptEditorTask(selectedTaskId);
    hostPermissionGranted = await hasAiHostPermission(getActiveProvider().originPattern);
    configExpanded = !getActiveApiKey() || needsVaultUnlock();
    configTab = "api";
  }

  /** @param {Record<string, string>} cleanKeys @param {boolean} persistLocal */
  async function writeDeviceKeys(cleanKeys, persistLocal) {
    if (Object.keys(cleanKeys).length === 0) {
      await removeSessionValue(AI_KEY_STORAGE_KEY);
      await removeStoredValue(AI_KEY_STORAGE_KEY);
    } else if (persistLocal) {
      saveStoredValue(AI_KEY_STORAGE_KEY, cleanKeys);
      await removeSessionValue(AI_KEY_STORAGE_KEY);
    } else {
      await saveSessionValue(AI_KEY_STORAGE_KEY, cleanKeys);
      await removeStoredValue(AI_KEY_STORAGE_KEY);
    }
  }

  async function removeCloudVaultStorage() {
    if (removeSyncedValue) {
      await removeSyncedValue(AI_VAULT_STORAGE_KEY);
    } else {
      await removeStoredValue(AI_VAULT_STORAGE_KEY);
    }
    syncedVault = null;
    localVaultUpdatedAt = 0;
  }

  function saveConfigMeta() {
    const activeProvider = getActiveProvider();
    saveStoredValue(AI_CONFIG_META_KEY, {
      provider: activeProvider.id,
      model: getActiveModel(),
      isCustomModel: modelId === "__custom__",
      storageMode,
      rememberUnlocked,
      vaultUpdatedAt: localVaultUpdatedAt,
    });
  }

  async function persistConfig({ showFeedback = true, allowSkipVaultEncrypt = false } = {}) {
    const activeProvider = getActiveProvider();
    const resolvedModel = getActiveModel();

    /** @type {Record<string, string>} */
    const cleanKeys = {};
    for (const [k, v] of Object.entries(apiKeysByProvider)) {
      const trimmed = String(v || "").trim();
      if (trimmed) cleanKeys[k] = trimmed;
    }
    apiKeysByProvider = cleanKeys;
    const hasKeys = Object.keys(cleanKeys).length > 0;

    if (!hasKeys) {
      await writeDeviceKeys({}, false);
      if (syncedVault && keysModifiedInModal) {
        await removeCloudVaultStorage();
      }
      keysModifiedInModal = false;
      saveConfigMeta();
      if (showFeedback) {
        showToast("Configuración IA guardada");
      }
      return true;
    }

    if (storageMode === "sync") {
      const explicitPin = vaultPinDraft.trim();
      const needsEncrypt = !syncedVault || keysModifiedInModal || Boolean(explicitPin);
      if (needsEncrypt) {
        const pinToUse = explicitPin || sessionVaultPin;
        if (pinToUse.length < AI_VAULT_MIN_PIN_LENGTH) {
          if (allowSkipVaultEncrypt) {
            await writeDeviceKeys(cleanKeys, rememberUnlocked);
            saveConfigMeta();
            return true;
          }
          configExpanded = true;
          configTab = "api";
          statusTone = "error";
          statusMsg = `Ingresa un PIN o frase personal (mín. ${AI_VAULT_MIN_PIN_LENGTH} caracteres) para cifrar tu clave en la nube.`;
          return false;
        }

        vaultBusy = true;
        render();
        try {
          const envelope = await encryptAiKeyVault(
            {
              keys: cleanKeys,
              provider: activeProvider.id,
              model: resolvedModel,
              isCustomModel: modelId === "__custom__",
            },
            pinToUse
          );
          const syncRes = saveSyncedValue
            ? await saveSyncedValue(AI_VAULT_STORAGE_KEY, envelope)
            : (saveStoredValue(AI_VAULT_STORAGE_KEY, envelope), { synced: false });
          syncedVault = envelope;
          localVaultUpdatedAt = envelope.updatedAt;
          sessionVaultPin = pinToUse;
          vaultPinDraft = "";
          keysModifiedInModal = false;
          confirmDeleteVault = false;
          statusMsg = "";

          await writeDeviceKeys(cleanKeys, rememberUnlocked);
          saveConfigMeta();

          if (showFeedback) {
            if (syncRes && syncRes.synced) {
              showToast("🔒 Clave cifrada y sincronizada en la nube");
            } else if (saveSyncedValue) {
              showToast("🔒 Bóveda cifrada guardada localmente (sincronización del navegador no disponible)");
            } else {
              showToast("🔒 Bóveda cifrada guardada");
            }
          }
          return true;
        } catch (err) {
          statusTone = "error";
          statusMsg =
            (err && /** @type {any} */ (err).message) ||
            "No se pudo cifrar la bóveda de claves API.";
          return false;
        } finally {
          vaultBusy = false;
        }
      }

      // Vault already synced and keys unchanged: update device persistence & model preference cleanly
      await writeDeviceKeys(cleanKeys, rememberUnlocked);
      saveConfigMeta();
      if (showFeedback) {
        showToast(
          rememberUnlocked
            ? "Configuración guardada (bóveda cifrada sincronizada)"
            : "Configuración guardada (clave solo en RAM en este equipo)"
        );
      }
      return true;
    }

    const hadCloudVault = Boolean(syncedVault);
    if (hadCloudVault) {
      await removeCloudVaultStorage();
    }
    keysModifiedInModal = false;
    await writeDeviceKeys(cleanKeys, storageMode === "local");
    saveConfigMeta();

    if (showFeedback) {
      if (storageMode === "local") {
        showToast(
          hadCloudVault
            ? "Clave guardada solo en este navegador (bóveda en la nube eliminada)"
            : "Configuración IA guardada en este navegador"
        );
      } else {
        showToast(
          hadCloudVault
            ? "Clave movida solo a RAM de sesión (bóveda en la nube eliminada)"
            : "Configuración IA guardada solo en RAM de sesión"
        );
      }
    }
    return true;
  }

  async function handleUnlockVault() {
    if (!syncedVault || vaultBusy) return;
    const pin = unlockPinDraft.trim();
    if (!pin) {
      statusTone = "error";
      statusMsg = "Ingresa tu PIN o frase personal para desbloquear la bóveda.";
      render();
      return;
    }

    vaultBusy = true;
    statusMsg = "";
    render();
    try {
      const res = await decryptAiKeyVault(syncedVault, pin);
      if (!res.ok) {
        statusTone = "error";
        statusMsg = res.error || "PIN o frase incorrectos.";
        return;
      }

      const unlockedKeys = res.keys || {};
      apiKeysByProvider = { ...unlockedKeys };
      if (res.provider && clinical.getAiProvider(res.provider)) {
        providerId = res.provider;
      } else {
        const firstKnown = Object.keys(unlockedKeys).find((k) => clinical.getAiProvider(k));
        if (firstKnown) providerId = firstKnown;
      }
      applyResolvedModel(getActiveProvider(), res.model || "", Boolean(res.isCustomModel));

      storageMode = "sync";
      localVaultUpdatedAt = res.updatedAt || Number(syncedVault.updatedAt || 0);
      sessionVaultPin = pin;
      unlockPinDraft = "";
      vaultPinDraft = "";
      keysModifiedInModal = false;
      confirmDeleteVault = false;

      await writeDeviceKeys(apiKeysByProvider, rememberUnlocked);
      saveConfigMeta();

      hostPermissionGranted = await hasAiHostPermission(getActiveProvider().originPattern);
      configExpanded = false;
      statusMsg = "";
      showToast(
        rememberUnlocked
          ? `🔓 Bóveda desbloqueada (${getActiveProvider().shortLabel} listo)`
          : `🔓 Bóveda desbloqueada solo en RAM (${getActiveProvider().shortLabel} listo)`
      );
    } finally {
      vaultBusy = false;
      render();
    }
  }

  async function handleDeleteSyncedVault() {
    if (!syncedVault || vaultBusy) return;
    await removeCloudVaultStorage();
    vaultPinDraft = "";
    unlockPinDraft = "";
    sessionVaultPin = "";
    confirmDeleteVault = false;
    storageMode = hasAnyDecryptedKey() && rememberUnlocked ? "local" : "session";
    saveConfigMeta();
    statusMsg = "";
    showToast("Bóveda cifrada eliminada de la nube");
    render();
  }

  async function handleSaveTaskPrompt() {
    const task = clinical.getAiClinicalTask(promptEditorTaskId);
    const trimmed = String(promptEditorDraft || "").replace(/\r\n/g, "\n").trim();

    if (trimmed) {
      const phiCheck = clinical.assertNoObviousPhi(trimmed);
      if (!phiCheck.safe) {
        statusTone = "error";
        statusMsg = `No se guardó el prompt: evita incluir RUT o correos personales (${phiCheck.violations[0]}).`;
        render();
        return;
      }
    }

    if (!trimmed || trimmed === task.instruction.trim()) {
      delete customPrompts[task.id];
      promptEditorDraft = task.instruction;
    } else {
      customPrompts[task.id] = trimmed.slice(0, clinical.AI_CUSTOM_PROMPT_MAX_CHARS || 2400);
      promptEditorDraft = customPrompts[task.id];
    }

    promptEditorDirty = false;
    await persistSavedPrompts();
    rebuildBundle();
    statusMsg = "";
    showToast(
      customPrompts[task.id]
        ? `Prompt guardado para «${task.label}»`
        : `Prompt de «${task.label}» restaurado al valor por defecto`
    );
    render();
  }

  async function handleResetTaskPrompt() {
    const task = clinical.getAiClinicalTask(promptEditorTaskId);
    delete customPrompts[task.id];
    promptEditorDraft = task.instruction;
    promptEditorDirty = false;
    await persistSavedPrompts();
    rebuildBundle();
    statusMsg = "";
    showToast(`Prompt por defecto restaurado para «${task.label}»`);
    render();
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
      configTab = "api";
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

    await persistConfig({ showFeedback: false, allowSkipVaultEncrypt: true });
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
      configTab = "api";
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

    await persistConfig({ showFeedback: false, allowSkipVaultEncrypt: true });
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

    const compactModel = formatCompactModelLabel(provider, getActiveModel());
    const vaultLocked = needsVaultUnlock();
    const gearBtn = el(
      "button",
      {
        className: `ai-gear-btn${configExpanded ? " is-open" : ""}${activeKey ? " is-ready" : ""}${vaultLocked ? " is-locked" : ""}`,
        type: "button",
        dataset: { aiAction: "toggle-config" },
        title: vaultLocked
          ? "Bóveda cifrada en la nube detectada (clic para ingresar PIN)"
          : activeKey
            ? `Configuración IA: ${provider.shortLabel} · ${getActiveModel()} (API y prompts)`
            : "Configurar modelo, clave API y prompts guardados",
        "aria-expanded": String(configExpanded),
        onClick: () => {
          configExpanded = !configExpanded;
          render();
        },
      },
      [
        el("span", { text: vaultLocked ? "🔒" : "⚙" }),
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
    const activePromptInfo = getTaskPromptInfo(selectedTaskId);

    const taskChips = clinical.AI_CLINICAL_TASKS.map((task) => {
      const hasCustom = Boolean(customPrompts[task.id]);
      return el(
        "button",
        {
          className: `ai-task-chip${selectedTaskId === task.id ? " active" : ""}`,
          type: "button",
          dataset: { aiTask: task.id },
          title: hasCustom ? `${task.label} (usa prompt personalizado)` : task.label,
          onClick: () => {
            selectedTaskId = task.id;
            if (!promptEditorDirty) selectPromptEditorTask(task.id);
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
      text: activePromptInfo.isCustom ? "✎ Prompt personalizado" : "✎ Editar prompt",
      onClick: () => {
        selectPromptEditorTask(selectedTaskId);
        configExpanded = true;
        configTab = "prompts";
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
      el("div", { className: "ai-task-meta-row" }, [
        el("div", { className: "ai-task-desc", text: activeTask.description }),
        editPromptBtn,
      ]),
      questionArea,
      el("div", { className: "ai-run-row" }, actionRowChildren),
    ]);
  }

  function buildApiConfigTab(provider, activeKey) {
    const providerPills = el(
      "div",
      { className: "ai-provider-pills", role: "group", "aria-label": "Proveedor de IA" },
      clinical.AI_PROVIDER_LIST.map((p) => {
        const hasKey = Boolean(String(apiKeysByProvider[p.id] || "").trim());
        return el(
          "button",
          {
            className: `ai-provider-pill${p.id === provider.id ? " active" : ""}`,
            type: "button",
            dataset: { aiProvider: p.id },
            onClick: async () => {
              if (providerId === p.id) return;
              providerId = p.id;
              const nextDef = getActiveProvider();
              modelId = nextDef.defaultModel;
              customModelId = "";
              showApiKey = false;
              hostPermissionGranted = await hasAiHostPermission(nextDef.originPattern);
              render();
            },
          },
          [
            el("span", { text: p.shortLabel }),
            hasKey && el("span", { className: "ai-pill-dot", "aria-hidden": "true" }),
          ]
        );
      })
    );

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
      className: "ai-input ai-key-input",
      type: showApiKey ? "text" : "password",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: provider.keyPlaceholder,
      dataset: { aiInput: "apiKey" },
      value: activeKey,
      onInput: (e) => {
        apiKeysByProvider[provider.id] = e.target.value;
        keysModifiedInModal = true;
      },
    });
    /** @type {any} */ (keyInput).value = activeKey;

    const toggleKeyBtn = el(
      "button",
      {
        className: "ai-key-reveal-btn",
        type: "button",
        title: showApiKey ? "Ocultar clave API" : "Mostrar clave API",
        "aria-label": showApiKey ? "Ocultar clave API" : "Mostrar clave API",
        onClick: () => {
          showApiKey = !showApiKey;
          render();
        },
      },
      [svgIcon(showApiKey ? "eyeOff" : "eye", 13)]
    );

    const storageSelect = el(
      "select",
      {
        className: "ai-select",
        dataset: { aiInput: "storageMode" },
        onChange: (e) => {
          const val = e.target.value;
          storageMode = val === "sync" ? "sync" : val === "local" ? "local" : "session";
          confirmDeleteVault = false;
          render();
        },
      },
      [
        el("option", {
          value: "session",
          text: "Solo RAM de sesión (se borra al cerrar)",
          selected: storageMode === "session" || undefined,
        }),
        el("option", {
          value: "local",
          text: "Guardar en este navegador",
          selected: storageMode === "local" || undefined,
        }),
        el("option", {
          value: "sync",
          text: "Bóveda cifrada en la nube (Sync + PIN)",
          selected: storageMode === "sync" || undefined,
        }),
      ]
    );
    /** @type {any} */ (storageSelect).value = storageMode;

    const buildRememberCheckbox = () => {
      const cb = el("input", {
        type: "checkbox",
        dataset: { aiInput: "rememberUnlocked" },
        checked: rememberUnlocked ? true : undefined,
        onChange: (e) => {
          rememberUnlocked = Boolean(e.target.checked);
        },
      });
      /** @type {any} */ (cb).checked = rememberUnlocked;
      return el("label", { className: "ai-vault-check" }, [
        cb,
        el("span", { text: "Recordar desbloqueada en este navegador" }),
      ]);
    };

    const configFields = [];

    if (needsVaultUnlock() || hasNewerRemoteVault()) {
      const isFreshUnlock = needsVaultUnlock();
      const providersLabel = formatVaultProvidersLabel(syncedVault);
      const dateLabel = formatVaultTimestamp(syncedVault?.updatedAt);
      const unlockInput = el("input", {
        className: "ai-input ai-key-input",
        type: showVaultPin ? "text" : "password",
        autocomplete: "off",
        spellcheck: "false",
        placeholder: "Ingresa tu PIN o frase personal…",
        dataset: { aiInput: "unlockPin" },
        value: unlockPinDraft,
        onInput: (e) => {
          unlockPinDraft = e.target.value;
        },
        onKeydown: (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            handleUnlockVault();
          }
        },
      });
      /** @type {any} */ (unlockInput).value = unlockPinDraft;

      const togglePinBtn = el(
        "button",
        {
          className: "ai-key-reveal-btn",
          type: "button",
          title: showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
          "aria-label": showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
          onClick: () => {
            showVaultPin = !showVaultPin;
            render();
          },
        },
        [svgIcon(showVaultPin ? "eyeOff" : "eye", 13)]
      );

      configFields.push(
        el(
          "div",
          {
            className: "ai-vault-card full",
            dataset: { aiVaultState: isFreshUnlock ? "locked" : "stale" },
          },
          [
            el("div", { className: "ai-vault-head" }, [
              el("span", {
                className: "ai-vault-title",
                text: isFreshUnlock
                  ? "🔒 Bóveda cifrada detectada en la nube"
                  : "↻ Bóveda actualizada desde otro equipo",
              }),
              el("span", {
                className: "ai-vault-meta",
                text: [providersLabel, dateLabel].filter(Boolean).join(" · "),
              }),
            ]),
            el("div", { className: "ai-key-wrap" }, [
              unlockInput,
              togglePinBtn,
              el("button", {
                className: "ai-mini-btn ai-mini-btn-primary",
                type: "button",
                disabled: vaultBusy,
                dataset: { aiAction: "unlock-vault" },
                text: vaultBusy ? "Descifrando…" : "Desbloquear",
                onClick: () => handleUnlockVault(),
              }),
            ]),
            el("div", { className: "ai-vault-foot" }, [
              buildRememberCheckbox(),
              el("button", {
                className: `ai-inline-link-btn${confirmDeleteVault ? " is-danger" : ""}`,
                type: "button",
                disabled: vaultBusy,
                dataset: { aiAction: "delete-vault" },
                text: confirmDeleteVault ? "¿Seguro? Borrar bóveda" : "Eliminar bóveda",
                onClick: () => {
                  if (!confirmDeleteVault) {
                    confirmDeleteVault = true;
                    render();
                    return;
                  }
                  handleDeleteSyncedVault();
                },
              }),
            ]),
          ]
        )
      );
    }

    configFields.push(
      el("div", { className: "ai-field full" }, [
        el("span", { text: "Proveedor API" }),
        providerPills,
      ]),
      el("label", { className: "ai-field full" }, [
        el("span", { text: `Modelo (${provider.label})` }),
        modelSelect,
      ])
    );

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
      el("div", { className: "ai-field full" }, [
        el("div", { className: "ai-field-head" }, [
          el("span", { text: `Clave API (${provider.shortLabel})` }),
          el("a", {
            className: "ai-docs-link",
            href: provider.docsUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            text: "Obtener clave ↗",
          }),
        ]),
        el("div", { className: "ai-key-wrap" }, [keyInput, toggleKeyBtn]),
      ]),
      el("label", { className: "ai-field full" }, [
        el("span", { text: "Persistencia de clave" }),
        storageSelect,
      ])
    );

    if (storageMode === "sync" && !needsVaultUnlock()) {
      const syncAvailable =
        typeof isSyncStorageAvailable === "function" ? isSyncStorageAvailable() : true;
      const providersLabel = syncedVault ? formatVaultProvidersLabel(syncedVault) : "";
      const dateLabel = syncedVault ? formatVaultTimestamp(syncedVault.updatedAt) : "";
      const pinInput = el("input", {
        className: "ai-input ai-key-input",
        type: showVaultPin ? "text" : "password",
        autocomplete: "off",
        spellcheck: "false",
        placeholder: syncedVault
          ? "Opcional: ingresa PIN para re-cifrar o cambiar PIN"
          : `Ej: 6+ dígitos o frase corta (mín. ${AI_VAULT_MIN_PIN_LENGTH} car.)`,
        dataset: { aiInput: "vaultPin" },
        value: vaultPinDraft,
        onInput: (e) => {
          vaultPinDraft = e.target.value;
        },
      });
      /** @type {any} */ (pinInput).value = vaultPinDraft;

      const togglePinBtn = el(
        "button",
        {
          className: "ai-key-reveal-btn",
          type: "button",
          title: showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
          "aria-label": showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
          onClick: () => {
            showVaultPin = !showVaultPin;
            render();
          },
        },
        [svgIcon(showVaultPin ? "eyeOff" : "eye", 13)]
      );

      configFields.push(
        el("div", { className: "ai-vault-setup full", dataset: { aiVaultPanel: "setup" } }, [
          el("div", { className: "ai-vault-head" }, [
            el("span", {
              className: "ai-vault-title",
              text: syncedVault
                ? `🔒 Bóveda cifrada activa (${[providersLabel, dateLabel].filter(Boolean).join(" · ")})`
                : "🔒 Cifrado local AES-256-GCM antes de sincronizar",
            }),
          ]),
          el("label", { className: "ai-field" }, [
            el("span", {
              text: syncedVault
                ? "PIN o frase de bóveda (solo si actualizas claves o cambias el PIN)"
                : "PIN o frase personal para cifrar la bóveda",
            }),
            el("div", { className: "ai-key-wrap" }, [pinInput, togglePinBtn]),
          ]),
          el("div", { className: "ai-vault-foot" }, [
            buildRememberCheckbox(),
            syncedVault &&
              el("button", {
                className: `ai-inline-link-btn${confirmDeleteVault ? " is-danger" : ""}`,
                type: "button",
                disabled: vaultBusy,
                dataset: { aiAction: "delete-vault" },
                text: confirmDeleteVault ? "¿Seguro? Borrar de la nube" : "Quitar de la nube",
                onClick: () => {
                  if (!confirmDeleteVault) {
                    confirmDeleteVault = true;
                    render();
                    return;
                  }
                  handleDeleteSyncedVault();
                },
              }),
          ]),
          el("div", {
            className: "ai-vault-hint",
            text: syncAvailable
              ? "Sincroniza automáticamente entre tus sesiones del mismo navegador (Opera Sync ↔ Opera o Chrome Sync ↔ Chrome). Tu PIN nunca se guarda."
              : "Sincronización del navegador no detectada en este perfil: la bóveda se guardará cifrada solo localmente.",
          }),
        ])
      );
    }

    configFields.push(
      el("div", { className: "ai-config-actions" }, [
        el("button", {
          className: "ai-mini-btn ai-mini-btn-primary",
          type: "button",
          disabled: vaultBusy,
          dataset: { aiAction: "save-config" },
          text: vaultBusy
            ? "Cifrando…"
            : storageMode === "sync"
              ? "Cifrar y guardar"
              : "Guardar",
          onClick: async () => {
            await persistConfig({ showFeedback: true });
            render();
          },
        }),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: testingConn || busy || vaultBusy,
          dataset: { aiAction: "test-conn" },
          text: testingConn ? "Probando…" : "Probar conexión",
          onClick: () => handleTestConnection(),
        }),
        activeKey &&
          el("button", {
            className: "ai-mini-btn danger",
            type: "button",
            disabled: vaultBusy,
            dataset: { aiAction: "clear-key" },
            text: "Borrar clave",
            onClick: async () => {
              delete apiKeysByProvider[provider.id];
              keysModifiedInModal = true;
              const ok = await persistConfig({ showFeedback: false });
              if (ok) {
                showToast(`Clave API de ${provider.shortLabel} eliminada`);
              }
              render();
            },
          }),
      ]),
      el("div", {
        className: "ai-config-note",
        text: `Conexión directa HTTPS hacia ${provider.endpoint} (sin servidores intermedios). Eloísa nunca tiene acceso a tu clave API.`,
      })
    );

    return el("div", { className: "ai-config-grid" }, configFields);
  }

  function buildPromptsConfigTab() {
    const info = getTaskPromptInfo(promptEditorTaskId);
    const maxLen = clinical.AI_CUSTOM_PROMPT_MAX_CHARS || 2400;
    const isDifferentFromDefault =
      promptEditorDraft.replace(/\r\n/g, "\n").trim() !== info.defaultInstruction.trim();
    const charCountEl = el("span", {
      className: "ai-prompt-count",
      text: `${promptEditorDraft.length}/${maxLen}`,
    });

    const promptTaskPills = el(
      "div",
      { className: "ai-prompt-task-pills", role: "tablist", "aria-label": "Tipo de documento" },
      clinical.AI_CLINICAL_TASKS.map((task) => {
        const hasCustom = Boolean(customPrompts[task.id]);
        return el(
          "button",
          {
            className: `ai-prompt-task-pill${promptEditorTaskId === task.id ? " active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(promptEditorTaskId === task.id),
            dataset: { aiPromptTask: task.id },
            onClick: () => {
              selectPromptEditorTask(task.id);
              render();
            },
          },
          [
            el("span", { text: task.shortLabel }),
            hasCustom && el("span", { className: "ai-pill-dot", "aria-hidden": "true" }),
          ]
        );
      })
    );

    const promptTextarea = el("textarea", {
      className: "ai-textarea ai-prompt-textarea",
      dataset: { aiInput: "taskPrompt" },
      maxlength: String(maxLen),
      rows: "7",
      placeholder: info.defaultInstruction,
      value: promptEditorDraft,
      onInput: (e) => {
        promptEditorDraft = e.target.value;
        promptEditorDirty = true;
        charCountEl.textContent = `${promptEditorDraft.length}/${maxLen}`;
      },
    });
    /** @type {any} */ (promptTextarea).value = promptEditorDraft;

    const statusBadgeText = info.isCustom
      ? promptEditorDirty
        ? "Personalizado · sin guardar"
        : "Personalizado guardado"
      : promptEditorDirty
        ? "Editado · sin guardar"
        : "Por defecto";

    return el("div", { className: "ai-prompts-panel" }, [
      promptTaskPills,
      el("div", { className: "ai-field-head" }, [
        el("span", { className: "ai-prompt-title", text: `Prompt · ${info.task.label}` }),
        el("div", { className: "ai-prompt-badges" }, [
          el("span", {
            className: `ai-details-badge${info.isCustom ? " ok" : ""}`,
            text: statusBadgeText,
          }),
          charCountEl,
        ]),
      ]),
      promptTextarea,
      el("div", { className: "ai-config-actions" }, [
        el("button", {
          className: "ai-mini-btn ai-mini-btn-primary",
          type: "button",
          dataset: { aiAction: "save-prompt" },
          text: "Guardar prompt",
          onClick: () => handleSaveTaskPrompt(),
        }),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: !info.isCustom && !isDifferentFromDefault,
          dataset: { aiAction: "reset-prompt" },
          text: "Restaurar por defecto",
          onClick: () => handleResetTaskPrompt(),
        }),
      ]),
      el("div", {
        className: "ai-config-note",
        text:
          info.task.id === "custom"
            ? "Este prompt define el estilo base de tus preguntas libres; la consulta puntual del paciente se escribe abajo."
            : "Cada tipo guarda su propio prompt sin datos de pacientes y se usa automáticamente al generar o copiar.",
      }),
    ]);
  }

  function buildConfigDrawer(provider, activeKey) {
    const customCount = Object.keys(customPrompts).length;
    const statusText = needsVaultUnlock()
      ? "🔒 Bloqueada"
      : activeKey
        ? !hostPermissionGranted
          ? "Falta permiso"
          : storageMode === "sync" && syncedVault
            ? "🔒 Sync cifrado"
            : "Lista"
        : "Sin clave";

    return el(
      "section",
      {
        className: `ai-drawer${configExpanded ? "" : " hidden"}`,
        dataset: { aiDrawer: "config" },
      },
      [
        el("div", { className: "ai-drawer-meta ai-config-tabs-bar" }, [
          el("div", { className: "ai-config-tabs", role: "tablist" }, [
            el("button", {
              className: `ai-config-tab${configTab === "api" ? " active" : ""}`,
              type: "button",
              role: "tab",
              "aria-selected": String(configTab === "api"),
              dataset: { aiConfigTab: "api" },
              text: "API y modelo",
              onClick: () => {
                configTab = "api";
                render();
              },
            }),
            el("button", {
              className: `ai-config-tab${configTab === "prompts" ? " active" : ""}`,
              type: "button",
              role: "tab",
              "aria-selected": String(configTab === "prompts"),
              dataset: { aiConfigTab: "prompts" },
              text: customCount > 0 ? `Prompts (${customCount})` : "Prompts",
              onClick: () => {
                configTab = "prompts";
                if (!promptEditorDirty) selectPromptEditorTask(selectedTaskId);
                render();
              },
            }),
          ]),
          el("span", {
            className: `ai-details-badge${activeKey ? " ok" : ""}`,
            text: statusText,
          }),
        ]),
        configTab === "prompts"
          ? buildPromptsConfigTab()
          : buildApiConfigTab(provider, activeKey),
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
    showApiKey = false;
    showVaultPin = false;
    vaultPinDraft = "";
    unlockPinDraft = "";
    sessionVaultPin = "";
    keysModifiedInModal = false;
    confirmDeleteVault = false;
    vaultBusy = false;
    promptEditorDirty = false;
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
    showApiKey = false;
    showVaultPin = false;
    vaultPinDraft = "";
    unlockPinDraft = "";
    sessionVaultPin = "";
    keysModifiedInModal = false;
    confirmDeleteVault = false;
    vaultBusy = false;
    promptEditorDirty = false;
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
