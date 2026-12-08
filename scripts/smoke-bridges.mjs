#!/usr/bin/env node
/**
 * Manual opt-in zero-PHI live smoke check for the personal Mac Mini bridges
 * (SYSLAB `GET /health` + Exalab `GET /api/exalab/health`).
 * Never invoked by CI, never sends patient identifiers, never prints tokens.
 *
 * Usage:
 *   SYSLAB_EXTENSION_TOKEN="..." EXALAB_EXTENSION_TOKEN="..." node scripts/smoke-bridges.mjs
 *   MAC_BRIDGE_URL="https://custom.ngrok-free.dev" SYSLAB_EXTENSION_TOKEN="..." node scripts/smoke-bridges.mjs
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Syslab = require("../lib/syslab.js");
const ExalabBridge = require("../lib/exalab-bridge.js");

const baseUrl =
  process.env.MAC_BRIDGE_URL ||
  process.env.SYSLAB_BRIDGE_URL ||
  Syslab.DEFAULT_SYSLAB_BASE_URL;
const syslabToken = String(process.env.SYSLAB_EXTENSION_TOKEN || "").trim();
const exalabToken = String(process.env.EXALAB_EXTENSION_TOKEN || "").trim();

if (!syslabToken && !exalabToken) {
  console.error(
    "Define SYSLAB_EXTENSION_TOKEN y/o EXALAB_EXTENSION_TOKEN en tu shell para probar los puentes (0 PHI)."
  );
  process.exit(2);
}

/** @param {string} label @param {() => Promise<Record<string, unknown>>} fn */
async function probe(label, fn) {
  const t0 = Date.now();
  const res = await fn();
  const ms = Date.now() - t0;
  const ok = Boolean(res && res.ok === true);
  const code = String(res?.code || (ok ? "OK" : "ERROR"));
  const detail = ok
    ? `service=${res.service || "ok"} sessionActive=${res.sessionActive ?? res.connected ?? true}`
    : String(res?.error || code);
  console.log(`[${ok ? "OK" : "FAIL"}] ${label} (${ms} ms) code=${code} :: ${detail}`);
  return ok;
}

let allOk = true;
console.log(`Target bridge host: ${new URL(baseUrl).origin}`);
if (syslabToken) {
  const ok = await probe("SYSLAB /health", () =>
    Syslab.checkSyslabHealth({ baseUrl, token: syslabToken })
  );
  allOk &&= ok;
}
if (exalabToken) {
  const ok = await probe("EXALAB /api/exalab/health", () =>
    ExalabBridge.checkExalabBridgeHealth({ baseUrl, token: exalabToken })
  );
  allOk &&= ok;
}
process.exit(allOk ? 0 : 1);
