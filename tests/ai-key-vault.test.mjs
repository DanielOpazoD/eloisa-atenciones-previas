import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  AI_VAULT_STORAGE_KEY,
  AI_VAULT_PBKDF2_ITERATIONS,
  isEncryptedAiVaultEnvelope,
  encryptAiKeyVault,
  decryptAiKeyVault,
  formatVaultTimestamp,
} from "../ui/ai-key-vault.js";
import { removeSyncedValue, saveSyncedValue, loadSyncedValue } from "../ui/bridge.js";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");

function createFakeChromeStorage() {
  const localData = new Map();
  const syncData = new Map();
  const makeArea = (store) => ({
    async get(key) {
      return store.has(key) ? { [key]: structuredClone(store.get(key)) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items || {})) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(key) {
      store.delete(key);
    },
  });
  return {
    storage: { local: makeArea(localData), sync: makeArea(syncData) },
    _localData: localData,
    _syncData: syncData,
  };
}

test("encryptAiKeyVault / decryptAiKeyVault roundtrip with real Web Crypto, zero plaintext, and sync safety", async () => {
  const payload = {
    keys: {
      anthropic: "sk-ant-synthetic-test-0000111122223333",
      openai: "sk-proj-synthetic-test-aaaabbbbccccdddd",
    },
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    isCustomModel: false,
  };

  const envelope = await encryptAiKeyVault(payload, "482910", { nowMs: 1796590000000 });
  assert.equal(isEncryptedAiVaultEnvelope(envelope), true);
  assert.equal(envelope.iter, AI_VAULT_PBKDF2_ITERATIONS);
  assert.deepEqual(envelope.providers, ["anthropic", "openai"]);

  // Zero plaintext secrets or PIN anywhere in the serialized envelope
  const rawJson = JSON.stringify(envelope);
  assert.equal(rawJson.includes("sk-ant-"), false);
  assert.equal(rawJson.includes("sk-proj-"), false);
  assert.equal(rawJson.includes("482910"), false);

  // Must pass Contracts.canSyncPreferenceSafely deterministically
  const syncGuard = Contracts.canSyncPreferenceSafely(AI_VAULT_STORAGE_KEY, envelope);
  assert.equal(syncGuard.ok, true);
  assert.ok(syncGuard.bytes < 1800, `Expected compact vault (<1800B), got ${syncGuard.bytes}B`);

  // Fresh random salt & IV every time
  const envelope2 = await encryptAiKeyVault(payload, "482910", { nowMs: 1796590000001 });
  assert.notEqual(envelope.salt, envelope2.salt);
  assert.notEqual(envelope.iv, envelope2.iv);
  assert.notEqual(envelope.ct, envelope2.ct);

  // Decrypt with correct PIN restores full payload
  const unlocked = await decryptAiKeyVault(envelope, "482910");
  assert.equal(unlocked.ok, true);
  assert.deepEqual(unlocked.keys, payload.keys);
  assert.equal(unlocked.provider, "anthropic");
  assert.equal(unlocked.model, "claude-sonnet-5-5");
  assert.equal(unlocked.isCustomModel, false);
  assert.equal(unlocked.updatedAt, 1796590000000);

  // Wrong PIN fails cleanly via AES-GCM auth tag
  const wrongPin = await decryptAiKeyVault(envelope, "999999");
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.errorCode, "INVALID_PASSPHRASE");

  // Tampered ciphertext fails cleanly
  const tamperedCt = {
    ...envelope,
    ct: (envelope.ct[0] === "a" ? "b" : "a") + envelope.ct.slice(1),
  };
  const tamperedRes = await decryptAiKeyVault(tamperedCt, "482910");
  assert.equal(tamperedRes.ok, false);
  assert.equal(tamperedRes.errorCode, "INVALID_PASSPHRASE");

  // Rejects downgraded PBKDF2 iteration count
  assert.equal(isEncryptedAiVaultEnvelope({ ...envelope, iter: 10 }), false);
  const downgradedRes = await decryptAiKeyVault({ ...envelope, iter: 10 }, "482910");
  assert.equal(downgradedRes.ok, false);
  assert.equal(downgradedRes.errorCode, "INVALID_VAULT");
});

test("encryptAiKeyVault validates minimum PIN length and non-empty keys, and bridge syncs/removes cleanly", async () => {
  await assert.rejects(
    () => encryptAiKeyVault({ keys: { anthropic: "sk-ant-test-1234567890" } }, "123"),
    /al menos 4 caracteres/i
  );
  await assert.rejects(
    () => encryptAiKeyVault({ keys: {} }, "482910"),
    /al menos una clave API/i
  );

  const envelope = await encryptAiKeyVault(
    { keys: { anthropic: "sk-ant-bridge-sync-test-123456" }, provider: "anthropic", model: "claude-opus-5-5" },
    "mi-frase-segura"
  );
  const fakeChrome = createFakeChromeStorage();

  const saved = await saveSyncedValue(AI_VAULT_STORAGE_KEY, envelope, { chromeApi: fakeChrome });
  assert.equal(saved.localSaved, true);
  assert.equal(saved.synced, true);
  assert.equal(fakeChrome._syncData.has(AI_VAULT_STORAGE_KEY), true);

  const loaded = await loadSyncedValue(AI_VAULT_STORAGE_KEY, { chromeApi: fakeChrome });
  assert.equal(isEncryptedAiVaultEnvelope(loaded), true);

  const removed = await removeSyncedValue(AI_VAULT_STORAGE_KEY, { chromeApi: fakeChrome });
  assert.equal(removed.localRemoved, true);
  assert.equal(removed.syncRemoved, true);
  assert.equal(fakeChrome._syncData.has(AI_VAULT_STORAGE_KEY), false);
  assert.equal(fakeChrome._localData.has(AI_VAULT_STORAGE_KEY), false);

  assert.match(formatVaultTimestamp(Date.UTC(2026, 11, 6, 12, 0, 0)), /^\d{2}-\d{2}-2026$/);
});
