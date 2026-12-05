/**
 * ESM accessor for the canonical UMD lib/rayen-contracts.js module.
 * - In Chrome Side Panel, lib/rayen-contracts.js is loaded synchronously beforehand.
 * - In Node tests, falls back cleanly to createRequire without any build step.
 */
/** @type {EloisaContractsApi} */
let contracts = globalThis.EloisaContracts;

if (!contracts && typeof process !== "undefined" && process.versions?.node) {
  const { createRequire } = await import("node:module");
  contracts = createRequire(import.meta.url)("../rayen-contracts.js");
}

export default contracts;
