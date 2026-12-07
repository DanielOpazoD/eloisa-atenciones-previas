/**
 * ESM accessor for the UMD `lib/firebase.js` gateway helpers the Side Panel needs
 * (config parsing and the fixed optional origins).
 * - In Chrome Side Panel, `lib/firebase.js` is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to `createRequire` without any build step.
 */
/** @type {EloisaFirebaseApi} */
let gateway = globalThis.EloisaFirebase;

if (!gateway && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  gateway = createRequire(import.meta.url)("../firebase.js");
}

export const FIREBASE_ORIGIN_PATTERNS = gateway.FIREBASE_ORIGIN_PATTERNS;
export const FIREBASE_MAX_PAYLOAD_CHARS = gateway.FIREBASE_MAX_PAYLOAD_CHARS;
export const normalizeFirebaseConfig = gateway.normalizeFirebaseConfig;
export default gateway;
