/**
 * State & persistence controller for the AI Clinical Assistant configuration:
 * - Provider & model selection (with automatic legacy model upgrades).
 * - Per-task saved custom prompts (zero-PHI validated, mirrored via browser sync storage).
 * - API key storage across RAM-only session, local browser, or AES-256-GCM synced cloud vault.
 */
import {
  AI_VAULT_STORAGE_KEY,
  AI_VAULT_MIN_PIN_LENGTH,
  isEncryptedAiVaultEnvelope,
  encryptAiKeyVault,
  decryptAiKeyVault,
} from "./ai-key-vault.js";

export const AI_CONFIG_META_KEY = "eloisa_ap_ai_config_v1";
export const AI_KEY_STORAGE_KEY = "eloisa_ap_ai_keys_v1";
export const AI_PROMPTS_STORAGE_KEY = "eloisa_ap_ai_prompts_v1";
export { AI_VAULT_STORAGE_KEY };

/**
 * @typedef {Awaited<ReturnType<typeof encryptAiKeyVault>>} AiKeyVaultEnvelope
 * @typedef {{
 *   provider?: string,
 *   model?: string,
 *   isCustomModel?: boolean,
 *   storageMode?: string,
 *   rememberUnlocked?: boolean,
 *   vaultUpdatedAt?: number,
 * }} SavedAiConfigMeta
 */

/**
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   hasAiHostPermission?: (originPattern: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSyncedValue?: ((key: string) => Promise<unknown>) | null,
 *   saveSyncedValue?: ((key: string, val: unknown) => Promise<{ synced?: boolean } | unknown>) | null,
 *   removeSyncedValue?: ((key: string) => Promise<unknown>) | null,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   showToast?: (msg: string) => void,
 *   onStatus?: (tone: "info"|"ok"|"error", msg: string) => void,
 *   onRequestRender?: () => void,
 *   onPromptsChanged?: () => void,
 * }} opts
 */
export function createAiConfigStore({
  clinical,
  hasAiHostPermission = async () => true,
  loadStoredValue = async () => undefined,
  saveStoredValue = () => {},
  removeStoredValue = async () => {},
  loadSyncedValue = null,
  saveSyncedValue = null,
  removeSyncedValue = null,
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  showToast = () => {},
  onStatus = () => {},
  onRequestRender = () => {},
  onPromptsChanged = () => {},
}) {
  const s = {
    configExpanded: false,
    /** @type {"api"|"prompts"} */
    configTab: "api",
    showApiKey: false,

    /** @type {Record<string, string>} */
    customPrompts: {},
    promptEditorTaskId: "summary",
    promptEditorDraft: "",
    promptEditorDirty: false,

    providerId: "anthropic",
    modelId: clinical.AI_PROVIDERS.anthropic.defaultModel,
    customModelId: "",
    /** @type {"session"|"local"|"sync"} */
    storageMode: "session",
    rememberUnlocked: true,
    /** @type {Record<string, string>} */
    apiKeysByProvider: {},
    hostPermissionGranted: false,

    /** @type {AiKeyVaultEnvelope | null} */
    syncedVault: null,
    localVaultUpdatedAt: 0,
    vaultPinDraft: "",
    unlockPinDraft: "",
    sessionVaultPin: "",
    showVaultPin: false,
    keysModifiedInModal: false,
    vaultBusy: false,
    confirmDeleteVault: false,
  };

  function getActiveProvider() {
    return clinical.getAiProvider(s.providerId) || clinical.AI_PROVIDERS.anthropic;
  }

  function getActiveModel() {
    if (s.modelId === "__custom__") {
      return s.customModelId.trim() || getActiveProvider().defaultModel;
    }
    return s.modelId || getActiveProvider().defaultModel;
  }

  function getActiveApiKey() {
    return String(s.apiKeysByProvider[getActiveProvider().id] || "").trim();
  }

  function hasAnyDecryptedKey() {
    return Object.values(s.apiKeysByProvider).some((v) => Boolean(String(v || "").trim()));
  }

  function needsVaultUnlock() {
    return Boolean(s.syncedVault) && !hasAnyDecryptedKey();
  }

  function hasNewerRemoteVault() {
    return (
      Boolean(s.syncedVault) &&
      hasAnyDecryptedKey() &&
      Number(s.syncedVault?.updatedAt || 0) > Number(s.localVaultUpdatedAt || 0)
    );
  }

  /** @param {AiKeyVaultEnvelope | null | undefined} vault */
  function formatVaultProvidersLabel(vault) {
    const ids = Array.isArray(vault?.providers) ? vault.providers : [];
    const labels = ids
      .map((/** @type {string} */ id) => clinical.getAiProvider(id)?.shortLabel || String(id))
      .filter(Boolean);
    return labels.length ? labels.join(", ") : "IA";
  }

  /**
   * @param {EloisaAiProviderMeta} def
   * @param {string} rawSavedModel
   * @param {boolean} isCustomFlag
   */
  function applyResolvedModel(def, rawSavedModel, isCustomFlag) {
    const resolvedModel =
      typeof clinical.resolveStoredModelId === "function"
        ? clinical.resolveStoredModelId(def.id, rawSavedModel, Boolean(isCustomFlag))
        : rawSavedModel || def.defaultModel;
    if (resolvedModel) {
      const isPreset = def.models.some((m) => m.id === resolvedModel);
      if (isPreset) {
        s.modelId = resolvedModel;
        s.customModelId = "";
      } else {
        s.modelId = "__custom__";
        s.customModelId = resolvedModel;
      }
    } else {
      s.modelId = def.defaultModel;
      s.customModelId = "";
    }
  }

  /** @param {string} taskId */
  function getTaskPromptInfo(taskId) {
    if (typeof clinical.resolveAiTaskInstruction === "function") {
      return clinical.resolveAiTaskInstruction(taskId, s.customPrompts);
    }
    const task = clinical.getAiClinicalTask(taskId);
    const saved = String(s.customPrompts[task.id] || "").trim();
    const isCustom = Boolean(saved) && saved !== task.instruction.trim();
    return {
      task,
      instruction: isCustom ? saved : task.instruction,
      defaultInstruction: task.instruction,
      isCustom,
    };
  }

  /** @param {string} taskId */
  function selectPromptEditorTask(taskId) {
    const info = getTaskPromptInfo(taskId);
    s.promptEditorTaskId = info.task.id;
    s.promptEditorDraft = info.instruction;
    s.promptEditorDirty = false;
  }

  function resetEphemeralState() {
    s.showApiKey = false;
    s.showVaultPin = false;
    s.vaultPinDraft = "";
    s.unlockPinDraft = "";
    s.sessionVaultPin = "";
    s.keysModifiedInModal = false;
    s.confirmDeleteVault = false;
    s.vaultBusy = false;
    s.promptEditorDirty = false;
  }

  async function loadSavedPrompts() {
    const raw = loadSyncedValue
      ? await loadSyncedValue(AI_PROMPTS_STORAGE_KEY)
      : await loadStoredValue(AI_PROMPTS_STORAGE_KEY);
    s.customPrompts =
      typeof clinical.normalizeCustomAiPrompts === "function"
        ? clinical.normalizeCustomAiPrompts(raw)
        : raw && typeof raw === "object"
          ? { .../** @type {Record<string, string>} */ (raw) }
          : {};
  }

  async function persistSavedPrompts() {
    const clean =
      typeof clinical.normalizeCustomAiPrompts === "function"
        ? clinical.normalizeCustomAiPrompts(s.customPrompts)
        : s.customPrompts;
    s.customPrompts = clean;
    if (saveSyncedValue) {
      await saveSyncedValue(AI_PROMPTS_STORAGE_KEY, clean);
    } else {
      saveStoredValue(AI_PROMPTS_STORAGE_KEY, clean);
    }
  }

  async function loadSavedConfig(selectedTaskId = "summary") {
    try {
      const [meta, sessionKeys, localKeys, syncedVaultRaw] = await Promise.all([
        loadStoredValue(AI_CONFIG_META_KEY),
        loadSessionValue(AI_KEY_STORAGE_KEY),
        loadStoredValue(AI_KEY_STORAGE_KEY),
        loadSyncedValue
          ? loadSyncedValue(AI_VAULT_STORAGE_KEY)
          : loadStoredValue(AI_VAULT_STORAGE_KEY),
        loadSavedPrompts(),
      ]);

      s.syncedVault = isEncryptedAiVaultEnvelope(syncedVaultRaw)
        ? /** @type {AiKeyVaultEnvelope} */ (syncedVaultRaw)
        : null;
      s.localVaultUpdatedAt = 0;
      s.rememberUnlocked = true;

      if (meta && typeof meta === "object") {
        const savedMeta = /** @type {SavedAiConfigMeta} */ (meta);
        if (savedMeta.provider && clinical.getAiProvider(savedMeta.provider)) {
          s.providerId = savedMeta.provider;
        }
        if (
          savedMeta.storageMode === "local" ||
          savedMeta.storageMode === "session" ||
          savedMeta.storageMode === "sync"
        ) {
          s.storageMode = savedMeta.storageMode;
        }
        if (typeof savedMeta.rememberUnlocked === "boolean") {
          s.rememberUnlocked = savedMeta.rememberUnlocked;
        }
        s.localVaultUpdatedAt = Number(savedMeta.vaultUpdatedAt || 0);
        const def = getActiveProvider();
        const rawSavedModel = typeof savedMeta.model === "string" ? savedMeta.model.trim() : "";
        applyResolvedModel(def, rawSavedModel, Boolean(savedMeta.isCustomModel));
      }

      /** @type {Record<string, string>} */
      const mergedKeys = {};
      if (localKeys && typeof localKeys === "object") Object.assign(mergedKeys, localKeys);
      if (sessionKeys && typeof sessionKeys === "object") Object.assign(mergedKeys, sessionKeys);
      s.apiKeysByProvider = mergedKeys;

      if (s.syncedVault && !hasAnyDecryptedKey()) {
        s.storageMode = "sync";
      }
    } catch {
      // Fall back cleanly to defaults
    }

    s.vaultPinDraft = "";
    s.unlockPinDraft = "";
    s.showVaultPin = false;
    s.keysModifiedInModal = false;
    s.confirmDeleteVault = false;
    s.vaultBusy = false;

    selectPromptEditorTask(selectedTaskId);
    s.hostPermissionGranted = await hasAiHostPermission(getActiveProvider().originPattern);
    s.configExpanded = !getActiveApiKey() || needsVaultUnlock();
    s.configTab = "api";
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
    s.syncedVault = null;
    s.localVaultUpdatedAt = 0;
  }

  function saveConfigMeta() {
    const activeProvider = getActiveProvider();
    saveStoredValue(AI_CONFIG_META_KEY, {
      provider: activeProvider.id,
      model: getActiveModel(),
      isCustomModel: s.modelId === "__custom__",
      storageMode: s.storageMode,
      rememberUnlocked: s.rememberUnlocked,
      vaultUpdatedAt: s.localVaultUpdatedAt,
    });
  }

  /** @param {string} nextProviderId */
  async function selectProvider(nextProviderId) {
    if (s.providerId === nextProviderId) return;
    s.providerId = nextProviderId;
    const nextDef = getActiveProvider();
    s.modelId = nextDef.defaultModel;
    s.customModelId = "";
    s.showApiKey = false;
    s.hostPermissionGranted = await hasAiHostPermission(nextDef.originPattern);
    onRequestRender();
  }

  async function persistConfig({ showFeedback = true, allowSkipVaultEncrypt = false } = {}) {
    const activeProvider = getActiveProvider();
    const resolvedModel = getActiveModel();

    /** @type {Record<string, string>} */
    const cleanKeys = {};
    for (const [k, v] of Object.entries(s.apiKeysByProvider)) {
      const trimmed = String(v || "").trim();
      if (trimmed) cleanKeys[k] = trimmed;
    }
    s.apiKeysByProvider = cleanKeys;
    const hasKeys = Object.keys(cleanKeys).length > 0;

    if (!hasKeys) {
      await writeDeviceKeys({}, false);
      if (s.syncedVault && s.keysModifiedInModal) {
        await removeCloudVaultStorage();
      }
      s.keysModifiedInModal = false;
      saveConfigMeta();
      if (showFeedback) showToast("Configuración IA guardada");
      return true;
    }

    if (s.storageMode === "sync") {
      const explicitPin = s.vaultPinDraft.trim();
      const needsEncrypt = !s.syncedVault || s.keysModifiedInModal || Boolean(explicitPin);
      if (needsEncrypt) {
        const pinToUse = explicitPin || s.sessionVaultPin;
        if (pinToUse.length < AI_VAULT_MIN_PIN_LENGTH) {
          if (allowSkipVaultEncrypt) {
            await writeDeviceKeys(cleanKeys, s.rememberUnlocked);
            saveConfigMeta();
            return true;
          }
          s.configExpanded = true;
          s.configTab = "api";
          onStatus(
            "error",
            `Ingresa un PIN o frase personal (mín. ${AI_VAULT_MIN_PIN_LENGTH} caracteres) para cifrar tu clave en la nube.`
          );
          return false;
        }

        s.vaultBusy = true;
        onRequestRender();
        try {
          const envelope = await encryptAiKeyVault(
            {
              keys: cleanKeys,
              provider: activeProvider.id,
              model: resolvedModel,
              isCustomModel: s.modelId === "__custom__",
            },
            pinToUse
          );
          const syncRes = saveSyncedValue
            ? await saveSyncedValue(AI_VAULT_STORAGE_KEY, envelope)
            : (saveStoredValue(AI_VAULT_STORAGE_KEY, envelope), { synced: false });
          s.syncedVault = envelope;
          s.localVaultUpdatedAt = envelope.updatedAt;
          s.sessionVaultPin = pinToUse;
          s.vaultPinDraft = "";
          s.keysModifiedInModal = false;
          s.confirmDeleteVault = false;
          onStatus("info", "");

          await writeDeviceKeys(cleanKeys, s.rememberUnlocked);
          saveConfigMeta();

          if (showFeedback) {
            const syncedOk = Boolean(
              syncRes && typeof syncRes === "object" && "synced" in syncRes && /** @type {{ synced?: unknown }} */ (syncRes).synced
            );
            if (syncedOk) {
              showToast("Clave cifrada y sincronizada en la nube");
            } else if (saveSyncedValue) {
              showToast(
                "Bóveda cifrada guardada localmente (sincronización del navegador no disponible)"
              );
            } else {
              showToast("Bóveda cifrada guardada");
            }
          }
          return true;
        } catch (err) {
          onStatus(
            "error",
            (err instanceof Error && err.message) ||
              "No se pudo cifrar la bóveda de claves API."
          );
          return false;
        } finally {
          s.vaultBusy = false;
        }
      }

      await writeDeviceKeys(cleanKeys, s.rememberUnlocked);
      saveConfigMeta();
      if (showFeedback) {
        showToast(
          s.rememberUnlocked
            ? "Configuración guardada (bóveda cifrada sincronizada)"
            : "Configuración guardada (clave solo en RAM en este equipo)"
        );
      }
      return true;
    }

    const hadCloudVault = Boolean(s.syncedVault);
    if (hadCloudVault) {
      await removeCloudVaultStorage();
    }
    s.keysModifiedInModal = false;
    await writeDeviceKeys(cleanKeys, s.storageMode === "local");
    saveConfigMeta();

    if (showFeedback) {
      if (s.storageMode === "local") {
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

  async function unlockVault() {
    if (!s.syncedVault || s.vaultBusy) return;
    const pin = s.unlockPinDraft.trim();
    if (!pin) {
      onStatus("error", "Ingresa tu PIN o frase personal para desbloquear la bóveda.");
      onRequestRender();
      return;
    }

    s.vaultBusy = true;
    onStatus("info", "");
    onRequestRender();
    try {
      const res = await decryptAiKeyVault(s.syncedVault, pin);
      if (!res.ok) {
        onStatus("error", res.error || "PIN o frase incorrectos.");
        return;
      }

      const unlockedKeys = res.keys || {};
      s.apiKeysByProvider = { ...unlockedKeys };
      if (res.provider && clinical.getAiProvider(res.provider)) {
        s.providerId = res.provider;
      } else {
        const firstKnown = Object.keys(unlockedKeys).find((k) => clinical.getAiProvider(k));
        if (firstKnown) s.providerId = firstKnown;
      }
      applyResolvedModel(getActiveProvider(), res.model || "", Boolean(res.isCustomModel));

      s.storageMode = "sync";
      s.localVaultUpdatedAt = res.updatedAt || Number(s.syncedVault.updatedAt || 0);
      s.sessionVaultPin = pin;
      s.unlockPinDraft = "";
      s.vaultPinDraft = "";
      s.keysModifiedInModal = false;
      s.confirmDeleteVault = false;

      await writeDeviceKeys(s.apiKeysByProvider, s.rememberUnlocked);
      saveConfigMeta();

      s.hostPermissionGranted = await hasAiHostPermission(getActiveProvider().originPattern);
      s.configExpanded = false;
      onStatus("info", "");
      showToast(
        s.rememberUnlocked
          ? `Bóveda desbloqueada (${getActiveProvider().shortLabel} listo)`
          : `Bóveda desbloqueada solo en RAM (${getActiveProvider().shortLabel} listo)`
      );
    } finally {
      s.vaultBusy = false;
      onRequestRender();
    }
  }

  async function deleteSyncedVault() {
    if (!s.syncedVault || s.vaultBusy) return;
    await removeCloudVaultStorage();
    s.vaultPinDraft = "";
    s.unlockPinDraft = "";
    s.sessionVaultPin = "";
    s.confirmDeleteVault = false;
    s.storageMode = hasAnyDecryptedKey() && s.rememberUnlocked ? "local" : "session";
    saveConfigMeta();
    onStatus("info", "");
    showToast("Bóveda cifrada eliminada de la nube");
    onRequestRender();
  }

  /** @param {EloisaAiProviderMeta} provider */
  async function clearProviderKey(provider) {
    delete s.apiKeysByProvider[provider.id];
    s.keysModifiedInModal = true;
    const ok = await persistConfig({ showFeedback: false });
    if (ok) showToast(`Clave API de ${provider.shortLabel} eliminada`);
    onRequestRender();
  }

  async function saveTaskPrompt() {
    const task = clinical.getAiClinicalTask(s.promptEditorTaskId);
    const trimmed = String(s.promptEditorDraft || "").replace(/\r\n/g, "\n").trim();

    if (trimmed) {
      const phiCheck = clinical.assertNoObviousPhi(trimmed);
      if (!phiCheck.safe) {
        onStatus(
          "error",
          `No se guardó el prompt: evita incluir RUT o correos personales (${phiCheck.violations[0]}).`
        );
        onRequestRender();
        return;
      }
    }

    if (!trimmed || trimmed === task.instruction.trim()) {
      delete s.customPrompts[task.id];
      s.promptEditorDraft = task.instruction;
    } else {
      s.customPrompts[task.id] = trimmed.slice(0, clinical.AI_CUSTOM_PROMPT_MAX_CHARS || 2400);
      s.promptEditorDraft = s.customPrompts[task.id];
    }

    s.promptEditorDirty = false;
    await persistSavedPrompts();
    onPromptsChanged();
    onStatus("info", "");
    showToast(
      s.customPrompts[task.id]
        ? `Prompt guardado para «${task.label}»`
        : `Prompt de «${task.label}» restaurado al valor por defecto`
    );
    onRequestRender();
  }

  async function resetTaskPrompt() {
    const task = clinical.getAiClinicalTask(s.promptEditorTaskId);
    delete s.customPrompts[task.id];
    s.promptEditorDraft = task.instruction;
    s.promptEditorDirty = false;
    await persistSavedPrompts();
    onPromptsChanged();
    onStatus("info", "");
    showToast(`Prompt por defecto restaurado para «${task.label}»`);
    onRequestRender();
  }

  return {
    data: s,
    getActiveProvider,
    getActiveModel,
    getActiveApiKey,
    hasAnyDecryptedKey,
    needsVaultUnlock,
    hasNewerRemoteVault,
    formatVaultProvidersLabel,
    getTaskPromptInfo,
    selectPromptEditorTask,
    resetEphemeralState,
    loadSavedConfig,
    selectProvider,
    persistConfig,
    unlockVault,
    deleteSyncedVault,
    clearProviderKey,
    saveTaskPrompt,
    resetTaskPrompt,
  };
}
