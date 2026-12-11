/**
 * Multi-Provider Direct LLM API Gateway (Anthropic Claude, OpenAI, DeepSeek).
 *
 * UMD/IIFE module matching `lib/rayen-contracts.js` so it loads natively in:
 *  - Chrome MV3 Service Worker (`importScripts("lib/ai/providers.js")`)
 *  - Chrome Side Panel (`<script src="lib/ai/providers.js">`)
 *  - Node 22 unit tests (`require("../lib/ai/providers.js")`)
 *
 * Security invariants:
 *  1. Direct HTTPS calls only from the Extension Service Worker (never via content.js or proxies).
 *  2. Defense-in-depth `assertNoObviousPhi` blocks outgoing dispatch if a raw RUT or email exists.
 *  3. API keys are stripped from every error message and never logged or echoed back.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaAiProviders = /** @type {EloisaAiProvidersApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const DEFAULT_TIMEOUT_MS = 45000;
  const DEFAULT_MAX_TOKENS = 1400;

  /** @type {Readonly<{ anthropic: EloisaAiProviderMeta, openai: EloisaAiProviderMeta, deepseek: EloisaAiProviderMeta }>} */
  const AI_PROVIDERS = Object.freeze({
    anthropic: Object.freeze({
      id: "anthropic",
      label: "Anthropic Claude",
      shortLabel: "Claude",
      endpoint: "https://api.anthropic.com/v1/messages",
      originPattern: "https://api.anthropic.com/*",
      keyPlaceholder: "sk-ant-api03-…",
      docsUrl: "https://console.anthropic.com/settings/keys",
      defaultModel: "claude-sonnet-5-5",
      models: Object.freeze([
        Object.freeze({ id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 (recomendado)" }),
        Object.freeze({ id: "claude-opus-5-5", label: "Claude Opus 5.5 (análisis profundo)" }),
        Object.freeze({ id: "claude-fable-5-2", label: "Claude Fable 5.2 (razonamiento avanzado)" }),
        Object.freeze({ id: "claude-haiku-5-5", label: "Claude Haiku 5.5 (rápido y económico)" }),
      ]),
    }),
    openai: Object.freeze({
      id: "openai",
      label: "OpenAI",
      shortLabel: "OpenAI",
      endpoint: "https://api.openai.com/v1/chat/completions",
      originPattern: "https://api.openai.com/*",
      keyPlaceholder: "sk-proj-…",
      docsUrl: "https://platform.openai.com/api-keys",
      defaultModel: "gpt-4.1",
      models: Object.freeze([
        Object.freeze({ id: "gpt-4.1", label: "GPT-4.1 (recomendado)" }),
        Object.freeze({ id: "gpt-4.1-mini", label: "GPT-4.1 mini (rápido y económico)" }),
        Object.freeze({ id: "o4-mini", label: "o4-mini (razonamiento)" }),
      ]),
    }),
    deepseek: Object.freeze({
      id: "deepseek",
      label: "DeepSeek",
      shortLabel: "DeepSeek",
      endpoint: "https://api.deepseek.com/chat/completions",
      originPattern: "https://api.deepseek.com/*",
      keyPlaceholder: "sk-…",
      docsUrl: "https://platform.deepseek.com/api_keys",
      defaultModel: "deepseek-chat",
      models: Object.freeze([
        Object.freeze({ id: "deepseek-chat", label: "DeepSeek V3 Chat (recomendado)" }),
        Object.freeze({ id: "deepseek-reasoner", label: "DeepSeek R1 Reasoner" }),
      ]),
    }),
  });

  const AI_PROVIDER_LIST = Object.freeze([
    AI_PROVIDERS.anthropic,
    AI_PROVIDERS.openai,
    AI_PROVIDERS.deepseek,
  ]);

  const LEGACY_MODEL_UPGRADES = Object.freeze({
    anthropic: Object.freeze({
      "claude-sonnet-4-5": "claude-sonnet-5-5",
      "claude-haiku-4-5": "claude-haiku-5-5",
    }),
  });

  /** @param {string | null | undefined} providerId @returns {EloisaAiProviderMeta | null} */
  function getAiProvider(providerId) {
    const key = String(providerId || "").trim().toLowerCase();
    if (key === "anthropic" || key === "openai" || key === "deepseek") {
      return AI_PROVIDERS[key];
    }
    return null;
  }

  /**
   * Maps deprecated default preset IDs stored in older versions cleanly to the
   * current generation preset unless the clinician explicitly saved a custom ID.
   * @param {string} providerId @param {string} [savedModel] @param {boolean} [isCustom]
   */
  function resolveStoredModelId(providerId, savedModel, isCustom = false) {
    const def = getAiProvider(providerId) || AI_PROVIDERS.anthropic;
    const raw = String(savedModel || "").trim();
    if (!raw) return def.defaultModel;
    if (!isCustom) {
      const upgraded = /** @type {Record<string, Record<string, string>>} */ (LEGACY_MODEL_UPGRADES)[def.id]?.[raw];
      if (upgraded) return upgraded;
    }
    return raw;
  }

  /**
   * Anthropic Messages API rejects sampling parameters (`temperature`, `top_p`, `top_k`)
   * with HTTP 400 on Claude 4.7+ and 5.x / Fable / Mythos models.
   * @param {string} model
   */
  function isAnthropicSamplingUnsupported(model) {
    const m = String(model || "").trim().toLowerCase();
    return (
      /(?:^|-)(?:fable|mythos)(?:-|$)/.test(m) ||
      /(?:^|[^0-9])-(?:4-(?:[789]|[1-9]\d)|[5-9](?:-\d+)?)(?:-|$)/.test(m)
    );
  }

  /**
   * Strips API keys and bearer secrets from error messages before returning them to UI.
   * @param {unknown} rawMessage @param {string} [apiKey]
   */
  function sanitizeErrorMessage(rawMessage, apiKey = "") {
    let msg = String(rawMessage || "Error desconocido del proveedor de IA.").trim();
    const key = String(apiKey || "").trim();
    if (key.length >= 6) {
      msg = msg.split(key).join("[API_KEY_OCULTA]");
    }
    msg = msg.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[API_KEY_OCULTA]");
    msg = msg.replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [API_KEY_OCULTA]");
    return msg.slice(0, 320);
  }

  /**
   * Defense-in-depth PHI check executed right before outbound HTTPS fetch inside background.js.
   * Rejects any prompt containing raw Chilean RUTs or email addresses.
   * @param {string} text
   */
  function assertNoObviousPhi(text) {
    const s = String(text || "");
    const violations = [];
    if (
      /(?<![0-9])\d{1,2}\.\d{3}\.\d{3}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/.test(s) ||
      /(?<![0-9])\d{7,8}\s*[-–]\s*[0-9kK](?![0-9A-Za-z])/.test(s)
    ) {
      violations.push("Patrón compatible con RUT/RUN detectado en el texto saliente.");
    }
    if (/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(s)) {
      violations.push("Correo electrónico detectado en el texto saliente.");
    }
    return {
      safe: violations.length === 0,
      violations,
    };
  }

  /**
   * Builds exact HTTP request descriptor (`url`, `headers`, `body`) for Claude, OpenAI, or DeepSeek.
   * @param {{ provider: string, apiKey: string, model?: string, systemPrompt?: string, userPrompt?: string, maxTokens?: number, temperature?: number }} opts
   */
  function buildProviderRequest({
    provider,
    apiKey,
    model,
    systemPrompt = "",
    userPrompt = "",
    maxTokens = DEFAULT_MAX_TOKENS,
    temperature = 0.2,
  }) {
    const def = getAiProvider(provider);
    if (!def) {
      throw new Error(`Proveedor de IA no soportado: ${provider}`);
    }
    const cleanKey = String(apiKey || "").trim();
    if (!cleanKey) {
      throw new Error("Falta la clave API del proveedor de IA.");
    }
    const resolvedModel = String(model || def.defaultModel).trim() || def.defaultModel;
    const boundedTokens = Math.min(4096, Math.max(16, Math.round(Number(maxTokens) || DEFAULT_MAX_TOKENS)));
    const cleanSystem = String(systemPrompt || "").trim();
    const cleanUser = String(userPrompt || "").trim();
    if (!cleanUser) {
      throw new Error("El prompt clínico está vacío.");
    }

    if (def.id === "anthropic") {
      /** @type {Record<string, unknown>} */
      const body = {
        model: resolvedModel,
        max_tokens: boundedTokens,
        messages: [{ role: "user", content: cleanUser }],
      };
      if (!isAnthropicSamplingUnsupported(resolvedModel) && typeof temperature === "number") {
        body.temperature = temperature;
      }
      if (cleanSystem) body.system = cleanSystem;
      /** @type {Record<string, string>} */
      const headers = {
        "content-type": "application/json",
        "x-api-key": cleanKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      };
      return {
        provider: def,
        model: resolvedModel,
        url: def.endpoint,
        headers,
        body,
      };
    }

    // OpenAI & DeepSeek both follow OpenAI Chat Completions format
    const messages = [];
    if (cleanSystem) messages.push({ role: "system", content: cleanSystem });
    messages.push({ role: "user", content: cleanUser });

    const isOpenAiReasoning = def.id === "openai" && /^o[134](?:-|$)/i.test(resolvedModel);
    const isDeepSeekReasoning = def.id === "deepseek" && resolvedModel.toLowerCase().includes("reasoner");

    /** @type {Record<string, unknown>} */
    const body = {
      model: resolvedModel,
      messages,
    };

    if (isOpenAiReasoning) {
      body.max_completion_tokens = boundedTokens;
    } else {
      body.max_tokens = boundedTokens;
      if (!isDeepSeekReasoning && typeof temperature === "number") {
        body.temperature = temperature;
      }
    }

    /** @type {Record<string, string>} */
    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${cleanKey}`,
    };
    return {
      provider: def,
      model: resolvedModel,
      url: def.endpoint,
      headers,
      body,
    };
  }

  /**
   * @typedef {{
   *   error?: string | { message?: string },
   *   message?: string,
   *   model?: string,
   *   content?: Array<{ type?: string, text?: string } | null | undefined>,
   *   choices?: Array<{
   *     message?: { content?: string | Array<string | { text?: string } | null | undefined> },
   *   } | null | undefined>,
   *   usage?: {
   *     input_tokens?: number,
   *     output_tokens?: number,
   *     prompt_tokens?: number,
   *     completion_tokens?: number,
   *   },
   * }} AiProviderResponseJson
   *
   * Normalizes HTTP responses across Anthropic, OpenAI, and DeepSeek into `AiCompletionResult`.
   * @param {{ provider: string, model: string, status: number, json?: unknown, rawText?: string, apiKey?: string }} opts
   */
  function parseProviderResponse({ provider, model, status, json, rawText = "", apiKey = "" }) {
    const def = getAiProvider(provider);
    const providerId = def ? def.id : String(provider || "");
    const data = /** @type {AiProviderResponseJson | null} */ (
      json && typeof json === "object" ? json : null
    );

    if (status < 200 || status >= 300) {
      const errObj = data?.error && typeof data.error === "object" ? data.error : null;
      const apiErr =
        errObj?.message ||
        (typeof data?.error === "string" ? data.error : "") ||
        data?.message ||
        rawText ||
        `HTTP ${status}`;
      let hint = "";
      if (status === 401) hint = "Clave API inválida o revocada. ";
      else if (status === 403) hint = "Acceso denegado para este modelo o clave. ";
      else if (status === 429) hint = "Límite de solicitudes o cuota excedida. ";
      return {
        ok: false,
        provider: providerId,
        model,
        code: "AI_PROVIDER_ERROR",
        status,
        error: `${hint}${sanitizeErrorMessage(apiErr, apiKey)}`.trim(),
      };
    }

    if (providerId === "anthropic") {
      const blocks = Array.isArray(data?.content) ? data.content : [];
      const text = blocks
        .filter(
          /** @returns {b is { type: "text", text: string }} */
          (b) => Boolean(b && b.type === "text" && typeof b.text === "string")
        )
        .map((b) => b.text)
        .join("\n")
        .trim();
      if (!text) {
        return {
          ok: false,
          provider: providerId,
          model: data?.model || model,
          code: "AI_PROVIDER_ERROR",
          error: "Claude respondió sin contenido de texto.",
        };
      }
      return {
        ok: true,
        provider: providerId,
        model: data?.model || model,
        text,
        usage: {
          inputTokens: Number(data?.usage?.input_tokens || 0),
          outputTokens: Number(data?.usage?.output_tokens || 0),
        },
      };
    }

    // OpenAI / DeepSeek Chat Completions
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    const rawContent = choice?.message?.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map((p) => (typeof p === "string" ? p : p?.text || "")).join("\n").trim()
      : String(rawContent || "").trim();

    if (!text) {
      return {
        ok: false,
        provider: providerId,
        model: data?.model || model,
        code: "AI_PROVIDER_ERROR",
        error: `${def ? def.shortLabel : "El proveedor"} respondió sin contenido de texto.`,
      };
    }

    return {
      ok: true,
      provider: providerId,
      model: data?.model || model,
      text,
      usage: {
        inputTokens: Number(data?.usage?.prompt_tokens || 0),
        outputTokens: Number(data?.usage?.completion_tokens || 0),
      },
    };
  }

  /**
   * Executes one direct HTTPS completion request with PHI defense-in-depth and timeout protection.
   * @param {{ fetchImpl?: typeof fetch | null, provider: string, apiKey: string, model?: string, systemPrompt?: string, userPrompt?: string, maxTokens?: number, temperature?: number, timeoutMs?: number }} opts
   */
  async function executeAiCompletion({
    fetchImpl,
    provider,
    apiKey,
    model,
    systemPrompt = "",
    userPrompt = "",
    maxTokens = DEFAULT_MAX_TOKENS,
    temperature = 0.2,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    if (typeof fetchImpl !== "function") {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        error: "Fetch no está disponible en este entorno.",
      };
    }

    const phiCheck = assertNoObviousPhi(`${systemPrompt}\n${userPrompt}`);
    if (!phiCheck.safe) {
      return {
        ok: false,
        code: "AI_PHI_BLOCKED",
        error: `Envío bloqueado por seguridad: ${phiCheck.violations[0]}`,
      };
    }

    let req;
    try {
      req = buildProviderRequest({
        provider,
        apiKey,
        model,
        systemPrompt,
        userPrompt,
        maxTokens,
        temperature,
      });
    } catch (err) {
      return {
        ok: false,
        code: "AI_INVALID_CONFIG",
        error: sanitizeErrorMessage(err instanceof Error ? err.message : String(err), apiKey),
      };
    }

    const startedAt = Date.now();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
      : null;

    try {
      const response = await fetchImpl(req.url, {
        method: "POST",
        headers: req.headers,
        body: JSON.stringify(req.body),
        signal: controller ? controller.signal : undefined,
      });

      const rawText = await response.text();
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch {
        json = null;
      }

      const parsed = parseProviderResponse({
        provider: req.provider.id,
        model: req.model,
        status: response.status,
        json,
        rawText,
        apiKey,
      });
      return {
        ...parsed,
        latencyMs: Date.now() - startedAt,
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        ok: false,
        provider: req.provider.id,
        model: req.model,
        code: isAbort ? "TIMEOUT" : "NETWORK_ERROR",
        latencyMs: Date.now() - startedAt,
        error: isAbort
          ? "La API de IA excedió el tiempo máximo de respuesta."
          : sanitizeErrorMessage(err instanceof Error ? err.message : String(err), apiKey),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Minimal ~8-token connectivity check for verifying an API key and model.
   * @param {{ fetchImpl?: typeof fetch | null, provider: string, apiKey: string, model?: string, timeoutMs?: number }} opts
   */
  async function testAiProviderConnection({
    fetchImpl,
    provider,
    apiKey,
    model,
    timeoutMs = 20000,
  }) {
    return executeAiCompletion({
      fetchImpl,
      provider,
      apiKey,
      model,
      systemPrompt: "Responde brevemente para confirmar conectividad.",
      userPrompt: "Responde únicamente OK.",
      maxTokens: 24,
      temperature: 0,
      timeoutMs,
    });
  }

  return {
    AI_PROVIDERS,
    AI_PROVIDER_LIST,
    getAiProvider,
    resolveStoredModelId,
    isAnthropicSamplingUnsupported,
    sanitizeErrorMessage,
    assertNoObviousPhi,
    buildProviderRequest,
    parseProviderResponse,
    executeAiCompletion,
    testAiProviderConnection,
  };
});
