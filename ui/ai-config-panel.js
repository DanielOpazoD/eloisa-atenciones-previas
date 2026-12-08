/**
 * Pure XSS-safe DOM renderer for the AI Assistant configuration drawer:
 * - Tab 1: API provider, model, key input, persistence mode, and AES-256-GCM cloud vault controls.
 * - Tab 2: Per-task custom clinical prompt editor.
 */
import { el, svgIcon } from "./dom.js";
import { AI_VAULT_MIN_PIN_LENGTH, formatVaultTimestamp } from "./ai-key-vault.js";

/**
 * Renders the collapsible configuration drawer for `ui/ai-assistant-modal.js`.
 *
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   cfg: ReturnType<typeof import("./ai-config-store.js").createAiConfigStore>,
 *   selectedTaskId: string,
 *   isSyncStorageAvailable: () => boolean,
 *   busy: boolean,
 *   testingConn: boolean,
 *   onTestConnection: () => void,
 *   onRender: () => void,
 * }} opts
 */
export function buildAiConfigDrawer({
  clinical,
  cfg,
  selectedTaskId,
  isSyncStorageAvailable,
  busy,
  testingConn,
  onTestConnection,
  onRender,
}) {
  const s = cfg.data;
  const provider = cfg.getActiveProvider();
  const activeKey = cfg.getActiveApiKey();
  const customCount = Object.keys(s.customPrompts).length;

  const buildRememberCheckbox = () => {
    const cb = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "checkbox",
        dataset: { aiInput: "rememberUnlocked" },
        checked: s.rememberUnlocked ? true : undefined,
        onChange: (/** @type {Event} */ e) => {
          s.rememberUnlocked = Boolean(/** @type {HTMLInputElement | null} */ (e.target)?.checked);
        },
      })
    );
    cb.checked = s.rememberUnlocked;
    return el("label", { className: "ai-vault-check" }, [
      cb,
      el("span", { text: "Recordar desbloqueada en este navegador" }),
    ]);
  };

  const buildPinRevealBtn = () =>
    el(
      "button",
      {
        className: "ai-key-reveal-btn",
        type: "button",
        title: s.showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
        "aria-label": s.showVaultPin ? "Ocultar PIN" : "Mostrar PIN",
        onClick: () => {
          s.showVaultPin = !s.showVaultPin;
          onRender();
        },
      },
      [svgIcon(s.showVaultPin ? "eyeOff" : "eye", 13)]
    );

  function buildApiConfigTab() {
    const providerPills = el(
      "div",
      { className: "ai-provider-pills", role: "group", "aria-label": "Proveedor de IA" },
      clinical.AI_PROVIDER_LIST.map((p) => {
        const hasKey = Boolean(String(s.apiKeysByProvider[p.id] || "").trim());
        return el(
          "button",
          {
            className: `ai-provider-pill${p.id === provider.id ? " active" : ""}`,
            type: "button",
            dataset: { aiProvider: p.id },
            onClick: () => cfg.selectProvider(p.id),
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
          selected: s.modelId === m.id || undefined,
        })
      ),
      el("option", {
        value: "__custom__",
        text: "Otro modelo personalizado…",
        selected: s.modelId === "__custom__" || undefined,
      }),
    ];
    const modelSelect = /** @type {HTMLSelectElement} */ (
      el(
        "select",
        {
          className: "ai-select",
          dataset: { aiInput: "model" },
          onChange: (/** @type {Event} */ e) => {
            s.modelId = /** @type {HTMLSelectElement} */ (e.target).value;
            onRender();
          },
        },
        modelOptions
      )
    );
    modelSelect.value = s.modelId;

    const keyInput = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "ai-input ai-key-input",
        type: s.showApiKey ? "text" : "password",
        autocomplete: "off",
        spellcheck: "false",
        placeholder: provider.keyPlaceholder,
        dataset: { aiInput: "apiKey" },
        value: activeKey,
        onInput: (/** @type {Event} */ e) => {
          s.apiKeysByProvider[provider.id] = /** @type {HTMLInputElement} */ (e.target).value;
          s.keysModifiedInModal = true;
        },
      })
    );
    keyInput.value = activeKey;

    const toggleKeyBtn = el(
      "button",
      {
        className: "ai-key-reveal-btn",
        type: "button",
        title: s.showApiKey ? "Ocultar clave API" : "Mostrar clave API",
        "aria-label": s.showApiKey ? "Ocultar clave API" : "Mostrar clave API",
        onClick: () => {
          s.showApiKey = !s.showApiKey;
          onRender();
        },
      },
      [svgIcon(s.showApiKey ? "eyeOff" : "eye", 13)]
    );

    const storageSelect = /** @type {HTMLSelectElement} */ (
      el(
        "select",
        {
          className: "ai-select",
          dataset: { aiInput: "storageMode" },
          onChange: (/** @type {Event} */ e) => {
            const val = /** @type {HTMLSelectElement} */ (e.target).value;
            s.storageMode = val === "sync" ? "sync" : val === "local" ? "local" : "session";
            s.confirmDeleteVault = false;
            onRender();
          },
        },
        [
          el("option", {
            value: "session",
            text: "Solo RAM de sesión (se borra al cerrar)",
            selected: s.storageMode === "session" || undefined,
          }),
          el("option", {
            value: "local",
            text: "Guardar en este navegador",
            selected: s.storageMode === "local" || undefined,
          }),
          el("option", {
            value: "sync",
            text: "Bóveda cifrada en la nube (Sync + PIN)",
            selected: s.storageMode === "sync" || undefined,
          }),
        ]
      )
    );
    storageSelect.value = s.storageMode;

    const configFields = [];

    if (cfg.needsVaultUnlock() || cfg.hasNewerRemoteVault()) {
      const isFreshUnlock = cfg.needsVaultUnlock();
      const providersLabel = cfg.formatVaultProvidersLabel(s.syncedVault);
      const dateLabel = formatVaultTimestamp(s.syncedVault?.updatedAt || 0);
      const unlockInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "ai-input ai-key-input",
          type: s.showVaultPin ? "text" : "password",
          autocomplete: "off",
          spellcheck: "false",
          placeholder: "Ingresa tu PIN o frase personal…",
          dataset: { aiInput: "unlockPin" },
          value: s.unlockPinDraft,
          onInput: (/** @type {Event} */ e) => {
            s.unlockPinDraft = /** @type {HTMLInputElement} */ (e.target).value;
          },
          onKeydown: (/** @type {KeyboardEvent} */ e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              cfg.unlockVault();
            }
          },
        })
      );
      unlockInput.value = s.unlockPinDraft;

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
                iconText: isFreshUnlock
                  ? ["lock", "Bóveda cifrada detectada en la nube"]
                  : ["refresh", "Bóveda actualizada desde otro equipo"],
              }),
              el("span", {
                className: "ai-vault-meta",
                text: [providersLabel, dateLabel].filter(Boolean).join(" · "),
              }),
            ]),
            el("div", { className: "ai-key-wrap" }, [
              unlockInput,
              buildPinRevealBtn(),
              el("button", {
                className: "ai-mini-btn ai-mini-btn-primary",
                type: "button",
                disabled: s.vaultBusy,
                dataset: { aiAction: "unlock-vault" },
                text: s.vaultBusy ? "Descifrando…" : "Desbloquear",
                onClick: () => cfg.unlockVault(),
              }),
            ]),
            el("div", { className: "ai-vault-foot" }, [
              buildRememberCheckbox(),
              el("button", {
                className: `ai-inline-link-btn${s.confirmDeleteVault ? " is-danger" : ""}`,
                type: "button",
                disabled: s.vaultBusy,
                dataset: { aiAction: "delete-vault" },
                text: s.confirmDeleteVault ? "¿Seguro? Borrar bóveda" : "Eliminar bóveda",
                onClick: () => {
                  if (!s.confirmDeleteVault) {
                    s.confirmDeleteVault = true;
                    onRender();
                    return;
                  }
                  cfg.deleteSyncedVault();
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

    if (s.modelId === "__custom__") {
      const customInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "ai-input",
          type: "text",
          placeholder: `Ej: ${provider.defaultModel}`,
          dataset: { aiInput: "customModel" },
          value: s.customModelId,
          onInput: (/** @type {Event} */ e) => {
            s.customModelId = /** @type {HTMLInputElement} */ (e.target).value;
          },
        })
      );
      customInput.value = s.customModelId;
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
            iconText: ["external", "Obtener clave", 10, true],
          }),
        ]),
        el("div", { className: "ai-key-wrap" }, [keyInput, toggleKeyBtn]),
      ]),
      el("label", { className: "ai-field full" }, [
        el("span", { text: "Persistencia de clave" }),
        storageSelect,
      ])
    );

    if (s.storageMode === "sync" && !cfg.needsVaultUnlock()) {
      const syncAvailable =
        typeof isSyncStorageAvailable === "function" ? isSyncStorageAvailable() : true;
      const providersLabel = s.syncedVault ? cfg.formatVaultProvidersLabel(s.syncedVault) : "";
      const dateLabel = s.syncedVault ? formatVaultTimestamp(s.syncedVault.updatedAt) : "";
      const pinInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "ai-input ai-key-input",
          type: s.showVaultPin ? "text" : "password",
          autocomplete: "off",
          spellcheck: "false",
          placeholder: s.syncedVault
            ? "Opcional: ingresa PIN para re-cifrar o cambiar PIN"
            : `Ej: 6+ dígitos o frase corta (mín. ${AI_VAULT_MIN_PIN_LENGTH} car.)`,
          dataset: { aiInput: "vaultPin" },
          value: s.vaultPinDraft,
          onInput: (/** @type {Event} */ e) => {
            s.vaultPinDraft = /** @type {HTMLInputElement} */ (e.target).value;
          },
        })
      );
      pinInput.value = s.vaultPinDraft;

      configFields.push(
        el("div", { className: "ai-vault-setup full", dataset: { aiVaultPanel: "setup" } }, [
          el("div", { className: "ai-vault-head" }, [
            el("span", {
              className: "ai-vault-title",
              iconText: [
                "lock",
                s.syncedVault
                  ? `Bóveda cifrada activa (${[providersLabel, dateLabel].filter(Boolean).join(" · ")})`
                  : "Cifrado local AES-256-GCM antes de sincronizar",
              ],
            }),
          ]),
          el("label", { className: "ai-field" }, [
            el("span", {
              text: s.syncedVault
                ? "PIN o frase de bóveda (solo si actualizas claves o cambias el PIN)"
                : "PIN o frase personal para cifrar la bóveda",
            }),
            el("div", { className: "ai-key-wrap" }, [pinInput, buildPinRevealBtn()]),
          ]),
          el("div", { className: "ai-vault-foot" }, [
            buildRememberCheckbox(),
            s.syncedVault &&
              el("button", {
                className: `ai-inline-link-btn${s.confirmDeleteVault ? " is-danger" : ""}`,
                type: "button",
                disabled: s.vaultBusy,
                dataset: { aiAction: "delete-vault" },
                text: s.confirmDeleteVault ? "¿Seguro? Borrar de la nube" : "Quitar de la nube",
                onClick: () => {
                  if (!s.confirmDeleteVault) {
                    s.confirmDeleteVault = true;
                    onRender();
                    return;
                  }
                  cfg.deleteSyncedVault();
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
          disabled: s.vaultBusy,
          dataset: { aiAction: "save-config" },
          text: s.vaultBusy
            ? "Cifrando…"
            : s.storageMode === "sync"
              ? "Cifrar y guardar"
              : "Guardar",
          onClick: async () => {
            await cfg.persistConfig({ showFeedback: true });
            onRender();
          },
        }),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: testingConn || busy || s.vaultBusy,
          dataset: { aiAction: "test-conn" },
          text: testingConn ? "Probando…" : "Probar conexión",
          onClick: () => onTestConnection(),
        }),
        activeKey &&
          el("button", {
            className: "ai-mini-btn danger",
            type: "button",
            disabled: s.vaultBusy,
            dataset: { aiAction: "clear-key" },
            text: "Borrar clave",
            onClick: () => cfg.clearProviderKey(provider),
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
    const info = cfg.getTaskPromptInfo(s.promptEditorTaskId);
    const maxLen = clinical.AI_CUSTOM_PROMPT_MAX_CHARS || 2400;
    const isDifferentFromDefault =
      s.promptEditorDraft.replace(/\r\n/g, "\n").trim() !== info.defaultInstruction.trim();
    const charCountEl = el("span", {
      className: "ai-prompt-count",
      text: `${s.promptEditorDraft.length}/${maxLen}`,
    });

    const promptTaskPills = el(
      "div",
      { className: "ai-prompt-task-pills", role: "tablist", "aria-label": "Tipo de documento" },
      clinical.AI_CLINICAL_TASKS.map((task) => {
        const hasCustom = Boolean(s.customPrompts[task.id]);
        return el(
          "button",
          {
            className: `ai-prompt-task-pill${s.promptEditorTaskId === task.id ? " active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(s.promptEditorTaskId === task.id),
            dataset: { aiPromptTask: task.id },
            onClick: () => {
              cfg.selectPromptEditorTask(task.id);
              onRender();
            },
          },
          [
            el("span", { text: task.shortLabel }),
            hasCustom && el("span", { className: "ai-pill-dot", "aria-hidden": "true" }),
          ]
        );
      })
    );

    const promptTextarea = /** @type {HTMLTextAreaElement} */ (
      el("textarea", {
        className: "ai-textarea ai-prompt-textarea",
        dataset: { aiInput: "taskPrompt" },
        maxlength: String(maxLen),
        rows: "7",
        placeholder: info.defaultInstruction,
        value: s.promptEditorDraft,
        onInput: (/** @type {Event} */ e) => {
          s.promptEditorDraft = /** @type {HTMLTextAreaElement} */ (e.target).value;
          s.promptEditorDirty = true;
          charCountEl.textContent = `${s.promptEditorDraft.length}/${maxLen}`;
        },
      })
    );
    promptTextarea.value = s.promptEditorDraft;

    const statusBadgeText = info.isCustom
      ? s.promptEditorDirty
        ? "Personalizado · sin guardar"
        : "Personalizado guardado"
      : s.promptEditorDirty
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
          onClick: () => cfg.saveTaskPrompt(),
        }),
        el("button", {
          className: "ai-mini-btn",
          type: "button",
          disabled: !info.isCustom && !isDifferentFromDefault,
          dataset: { aiAction: "reset-prompt" },
          text: "Restaurar por defecto",
          onClick: () => cfg.resetTaskPrompt(),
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

  const statusText = cfg.needsVaultUnlock()
    ? "Bloqueada"
    : activeKey
      ? !s.hostPermissionGranted
        ? "Falta permiso"
        : s.storageMode === "sync" && s.syncedVault
          ? "Sync cifrado"
          : "Lista"
      : "Sin clave";
  const statusShowsLock = statusText === "Bloqueada" || statusText === "Sync cifrado";

  return el(
    "section",
    {
      className: `ai-drawer${s.configExpanded ? "" : " hidden"}`,
      dataset: { aiDrawer: "config" },
    },
    [
      el("div", { className: "ai-drawer-meta ai-config-tabs-bar" }, [
        el("div", { className: "ai-config-tabs", role: "tablist" }, [
          el("button", {
            className: `ai-config-tab${s.configTab === "api" ? " active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(s.configTab === "api"),
            dataset: { aiConfigTab: "api" },
            text: "API y modelo",
            onClick: () => {
              s.configTab = "api";
              onRender();
            },
          }),
          el("button", {
            className: `ai-config-tab${s.configTab === "prompts" ? " active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(s.configTab === "prompts"),
            dataset: { aiConfigTab: "prompts" },
            text: customCount > 0 ? `Prompts (${customCount})` : "Prompts",
            onClick: () => {
              s.configTab = "prompts";
              if (!s.promptEditorDirty) cfg.selectPromptEditorTask(selectedTaskId);
              onRender();
            },
          }),
        ]),
        el("span", {
          className: `ai-details-badge${activeKey ? " ok" : ""}`,
          text: statusShowsLock ? undefined : statusText,
          iconText: statusShowsLock ? ["lock", statusText, 10] : undefined,
        }),
      ]),
      s.configTab === "prompts" ? buildPromptsConfigTab() : buildApiConfigTab(),
    ]
  );
}
