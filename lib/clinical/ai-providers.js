/**
 * ESM accessor for the canonical UMD `lib/ai/providers.js` module.
 * - In Chrome Side Panel, `lib/ai/providers.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */
/** @type {EloisaAiProvidersApi} */
let aiProviders = globalThis.EloisaAiProviders;

if (!aiProviders && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  aiProviders = createRequire(import.meta.url)("../ai/providers.js");
}

export const AI_PROVIDERS = aiProviders.AI_PROVIDERS;
export const AI_PROVIDER_LIST = aiProviders.AI_PROVIDER_LIST;
export const getAiProvider = aiProviders.getAiProvider;
export const resolveStoredModelId = aiProviders.resolveStoredModelId;
export const isAnthropicSamplingUnsupported = aiProviders.isAnthropicSamplingUnsupported;
export const sanitizeErrorMessage = aiProviders.sanitizeErrorMessage;
export const assertNoObviousPhi = aiProviders.assertNoObviousPhi;

export default aiProviders;
