/**
 * Pure ESM facade for the Exalab Mac Mini bridge transport helpers (`lib/exalab-bridge.js`).
 * - In Chrome Side Panel, `lib/exalab-bridge.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */

/** @type {EloisaExalabBridgeApi} */
let transport = globalThis.EloisaExalabBridge;

if (!transport && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  transport = createRequire(import.meta.url)("../exalab-bridge.js");
}

export const DEFAULT_EXALAB_BRIDGE_BASE_URL = transport.DEFAULT_EXALAB_BRIDGE_BASE_URL;
export const DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN = transport.DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN;
export const EXALAB_BRIDGE_MIN_TOKEN_LENGTH = transport.EXALAB_BRIDGE_MIN_TOKEN_LENGTH;
export const EXALAB_BRIDGE_MAX_PDF_BYTES = transport.EXALAB_BRIDGE_MAX_PDF_BYTES;
export const normalizeExalabBridgeBaseUrl = transport.normalizeExalabBridgeBaseUrl;
export const getExalabBridgeOriginPattern = transport.getExalabBridgeOriginPattern;
export const validateExalabBridgeToken = transport.validateExalabBridgeToken;
export const sanitizeExalabBridgeError = transport.sanitizeExalabBridgeError;
export const normalizeExalabRutParam = transport.normalizeExalabRutParam;

export default transport;
