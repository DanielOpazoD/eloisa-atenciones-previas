import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const AiProviders = require("../lib/ai/providers.js");

test("buildProviderRequest constructs valid Claude, OpenAI (standard + reasoning), and DeepSeek requests", () => {
  const anthropicIds = AiProviders.AI_PROVIDERS.anthropic.models.map((m) => m.id);
  assert.deepEqual(anthropicIds, [
    "claude-sonnet-5-5",
    "claude-opus-5-5",
    "claude-fable-5-2",
    "claude-haiku-5-5",
  ]);
  assert.equal(AiProviders.AI_PROVIDERS.anthropic.defaultModel, "claude-sonnet-5-5");
  assert.equal(AiProviders.resolveStoredModelId("anthropic", "claude-sonnet-4-5", false), "claude-sonnet-5-5");
  assert.equal(AiProviders.resolveStoredModelId("anthropic", "claude-haiku-4-5", false), "claude-haiku-5-5");
  assert.equal(AiProviders.resolveStoredModelId("anthropic", "claude-sonnet-4-5", true), "claude-sonnet-4-5");

  const claude55 = AiProviders.buildProviderRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-key-1234",
    model: "claude-sonnet-5-5",
    systemPrompt: "Eres un asistente clínico.",
    userPrompt: "Resume el caso.",
    maxTokens: 900,
    temperature: 0.2,
  });
  assert.equal(claude55.url, "https://api.anthropic.com/v1/messages");
  assert.equal(claude55.headers["x-api-key"], "sk-ant-test-key-1234");
  assert.equal(claude55.headers["anthropic-version"], "2023-06-01");
  assert.equal(claude55.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.equal(claude55.body.system, "Eres un asistente clínico.");
  assert.equal(claude55.body.max_tokens, 900);
  assert.equal("temperature" in claude55.body, false, "Claude 5.5 must omit deprecated temperature param");

  const claudeFable = AiProviders.buildProviderRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-key-1234",
    model: "claude-fable-5-2",
    userPrompt: "Analiza.",
    temperature: 0,
  });
  assert.equal("temperature" in claudeFable.body, false, "Claude Fable 5.2 must omit temperature param");

  const claudeLegacy = AiProviders.buildProviderRequest({
    provider: "anthropic",
    apiKey: "sk-ant-test-key-1234",
    model: "claude-sonnet-4-5",
    userPrompt: "Resume.",
    temperature: 0.2,
  });
  assert.equal(claudeLegacy.body.temperature, 0.2);

  const openaiStd = AiProviders.buildProviderRequest({
    provider: "openai",
    apiKey: "sk-openai-test-1234",
    model: "gpt-4.1",
    systemPrompt: "Sys",
    userPrompt: "User",
    maxTokens: 800,
    temperature: 0.2,
  });
  assert.equal(openaiStd.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(openaiStd.headers.authorization, "Bearer sk-openai-test-1234");
  assert.equal(openaiStd.body.max_tokens, 800);
  assert.equal(openaiStd.body.temperature, 0.2);

  const openaiReason = AiProviders.buildProviderRequest({
    provider: "openai",
    apiKey: "sk-openai-test-1234",
    model: "o4-mini",
    systemPrompt: "Sys",
    userPrompt: "User",
    maxTokens: 800,
  });
  assert.equal(openaiReason.body.max_completion_tokens, 800);
  assert.equal("max_tokens" in openaiReason.body, false);
  assert.equal("temperature" in openaiReason.body, false);

  const deepseekReason = AiProviders.buildProviderRequest({
    provider: "deepseek",
    apiKey: "sk-ds-test-1234",
    model: "deepseek-reasoner",
    systemPrompt: "Sys",
    userPrompt: "User",
    maxTokens: 1000,
  });
  assert.equal(deepseekReason.url, "https://api.deepseek.com/chat/completions");
  assert.equal(deepseekReason.headers.authorization, "Bearer sk-ds-test-1234");
  assert.equal("temperature" in deepseekReason.body, false);
});

test("parseProviderResponse normalizes Claude, OpenAI, and DeepSeek outputs and scrubs API keys on error", () => {
  const claudeOk = AiProviders.parseProviderResponse({
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    status: 200,
    json: {
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "Resumen clínico generado." }],
      usage: { input_tokens: 410, output_tokens: 185 },
    },
  });
  assert.equal(claudeOk.ok, true);
  assert.equal(claudeOk.text, "Resumen clínico generado.");
  assert.deepEqual(claudeOk.usage, { inputTokens: 410, outputTokens: 185 });

  const openaiOk = AiProviders.parseProviderResponse({
    provider: "openai",
    model: "gpt-4.1",
    status: 200,
    json: {
      model: "gpt-4.1",
      choices: [{ message: { content: "Evolución sugerida." } }],
      usage: { prompt_tokens: 320, completion_tokens: 140 },
    },
  });
  assert.equal(openaiOk.ok, true);
  assert.equal(openaiOk.text, "Evolución sugerida.");
  assert.deepEqual(openaiOk.usage, { inputTokens: 320, outputTokens: 140 });

  const secretKey = "sk-proj-SUPERSECRETKEY99999";
  const errRes = AiProviders.parseProviderResponse({
    provider: "openai",
    model: "gpt-4.1",
    status: 401,
    apiKey: secretKey,
    json: {
      error: { message: `Incorrect API key provided: ${secretKey} (Bearer ${secretKey})` },
    },
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.code, "AI_PROVIDER_ERROR");
  assert.ok(!errRes.error.includes(secretKey), "API key must never leak in error text");
  assert.ok(errRes.error.includes("[API_KEY_OCULTA]"));
});

test("executeAiCompletion blocks outbound dispatch when raw RUT or email is present (defense in depth)", async () => {
  let fetchCalled = 0;
  const fakeFetch = async () => {
    fetchCalled += 1;
    return { status: 200, text: async () => "{}" };
  };

  const blockedRut = await AiProviders.executeAiCompletion({
    fetchImpl: fakeFetch,
    provider: "anthropic",
    apiKey: "sk-ant-valid-1234",
    model: "claude-sonnet-4-5",
    systemPrompt: "Asistente clínico",
    userPrompt: "Paciente con RUT 12.345.678-9 consulta por HTA.",
  });
  assert.equal(blockedRut.ok, false);
  assert.equal(blockedRut.code, "AI_PHI_BLOCKED");
  assert.equal(fetchCalled, 0);

  const blockedEmail = await AiProviders.executeAiCompletion({
    fetchImpl: fakeFetch,
    provider: "deepseek",
    apiKey: "sk-ds-valid-1234",
    model: "deepseek-chat",
    systemPrompt: "Asistente clínico",
    userPrompt: "Enviar resumen a paciente@correo.cl",
  });
  assert.equal(blockedEmail.ok, false);
  assert.equal(blockedEmail.code, "AI_PHI_BLOCKED");
  assert.equal(fetchCalled, 0);
});

test("executeAiCompletion and testAiProviderConnection complete cleanly against mocked fetch", async () => {
  const seenRequests = [];
  const fakeFetch = async (url, init) => {
    seenRequests.push({ url, init: { ...init, body: JSON.parse(init.body) } });
    return {
      status: 200,
      text: async () =>
        JSON.stringify({
          model: "deepseek-chat",
          choices: [{ message: { content: "OK" } }],
          usage: { prompt_tokens: 18, completion_tokens: 2 },
        }),
    };
  };

  const ping = await AiProviders.testAiProviderConnection({
    fetchImpl: fakeFetch,
    provider: "deepseek",
    apiKey: "sk-ds-ok-9999",
    model: "deepseek-chat",
  });
  assert.equal(ping.ok, true);
  assert.equal(ping.text, "OK");
  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(seenRequests[0].init.body.max_tokens, 24);
});
