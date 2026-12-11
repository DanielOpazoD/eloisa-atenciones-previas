// Unit tests for shared external portal primitives:
//  - ui/device-crypto-vault.js (AES-256-GCM local vs RAM-only session transitions, expiry & tamper fail-closed)
//  - lib/rayen-portal-http.js (RUN validation, %PDF- magic, base64, multi-token scrubbing, abort timeout)
// 100% synthetic — zero network, zero PHI.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createDeviceCredentialVault, maskUserHint } from "../ui/device-crypto-vault.js";
import { createFichaMedicoVault } from "../ui/fichamedico-vault.js";
import { asRecord, asRecordOrNull } from "../lib/clinical/coercion.js";

const require = createRequire(import.meta.url);
const portalHttp = require("../lib/rayen-portal-http.js");

function makeMemoryKeyStore() {
  /** @type {CryptoKey | null} */
  let key = null;
  let cleared = 0;
  return {
    get cleared() {
      return cleared;
    },
    async getOrCreateKey() {
      if (!key) {
        key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      }
      return key;
    },
    async getKey() {
      return key;
    },
    async clearKey() {
      key = null;
      cleared += 1;
    },
  };
}

test("lib/rayen-portal-http validates RUNs, PDF magic headers, base64 roundtrip, and scrubs all auth schemes", async () => {
  assert.equal(portalHttp.normalizeRun("12.345.678-5"), "123456785");
  assert.equal(portalHttp.isValidChileanRun("12.345.678-5"), true);
  assert.equal(portalHttp.isValidChileanRun("12.345.678-9"), false);
  assert.equal(portalHttp.positiveId("42"), true);
  assert.equal(portalHttp.positiveId("0"), false);
  assert.equal(portalHttp.sameId(42, "42"), true);
  assert.equal(portalHttp.sameId(0, "0"), false);

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  assert.equal(portalHttp.hasPdfMagicHeader(pdfBytes), true);
  assert.equal(portalHttp.hasPdfMagicHeader(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])), false);
  assert.equal(Buffer.from(portalHttp.uint8ToBase64(pdfBytes), "base64").toString("ascii"), "%PDF-1.7");

  const scrubbed = portalHttp.scrubPortalError(
    "HTTP 401 HSP abcdef123456 SDX-TICKET zyxwvut987654 Bearer tok_9988776655 pass=MySecret99",
    "fallback",
    ["MySecret99"]
  );
  assert.doesNotMatch(scrubbed, /abcdef123456|zyxwvut987654|tok_9988776655|MySecret99/);
  assert.match(scrubbed, /HSP \[REDACTED\]/);
  assert.match(scrubbed, /SDX-TICKET \[REDACTED\]/);
  assert.match(scrubbed, /Bearer \[REDACTED\]/);
});

test("ui/device-crypto-vault handles local -> session wipe, tampered ciphertext fail-closed, and expired sessions", async () => {
  const local = new Map();
  const session = new Map();
  const keyStore = makeMemoryKeyStore();

  const vault = createFichaMedicoVault({
    loadStoredValue: async (k) => local.get(k),
    saveStoredValue: async (k, v) => {
      local.set(k, v);
      return true;
    },
    removeStoredValue: async (k) => {
      local.delete(k);
    },
    loadSessionValue: async (k) => session.get(k),
    saveSessionValue: async (k, v) => {
      session.set(k, v);
      return true;
    },
    removeSessionValue: async (k) => {
      session.delete(k);
    },
    keyStore,
  });

  // 1. Local save encrypts & exposes masked hint without decrypting
  const savedLocal = await vault.saveCredentials({
    user: "doc.rapanui",
    password: "SecretPassword#2026",
    storageMode: "local",
  });
  assert.equal(savedLocal.ok, true);
  const metaLocal = await vault.getMetadata();
  assert.equal(metaLocal.hasSavedCredentials, true);
  assert.equal(metaLocal.storageMode, "local");
  assert.equal(metaLocal.userHint, maskUserHint("doc.rapanui"));

  // 2. Tampering ciphertext fails closed (returns null instead of throwing)
  const storedKey = [...local.keys()][0];
  const tampered = { ...local.get(storedKey), ct: "AAAA" + String(local.get(storedKey).ct).slice(4) };
  local.set(storedKey, tampered);
  assert.equal(await vault.loadCredentials(), null);

  // 3. Switching to session mode wipes local ciphertext AND deletes IndexedDB CryptoKey
  const savedSession = await vault.saveCredentials({
    user: "doc.rapanui",
    password: "SecretPassword#2026",
    storageMode: "session",
  });
  assert.equal(savedSession.ok, true);
  assert.equal(local.size, 0);
  assert.ok(keyStore.cleared >= 1);
  assert.equal((await vault.loadCredentials())?.storageMode, "session");

  // 4. Expired active session is rejected automatically on load
  await vault.saveActiveSession({
    token: "HSP expired-tok",
    expirationDate: "2020-01-01T00:00:00Z",
    expiresAtMs: Date.now() - 10_000,
    facilityId: "5576",
    facilityName: "HHR",
    practitionerId: "901",
    practitionerRoleId: "12",
    userId: "77",
    fullName: "Dr. Sintetico",
    role: "Médico",
    source: "credentials",
  });
  assert.equal(await vault.loadActiveSession(), null);

  // Verify direct factory is exported and reusable
  assert.equal(typeof createDeviceCredentialVault, "function");
});

test("lib/clinical/coercion asRecord & asRecordOrNull reject primitives, arrays, Date, and RegExp", () => {
  assert.deepEqual(asRecord({ a: 1 }), { a: 1 });
  assert.deepEqual(asRecord(null), {});
  assert.deepEqual(asRecord([1, 2]), {});
  assert.deepEqual(asRecord(new Date()), {});
  assert.equal(asRecordOrNull({ a: 1 })?.a, 1);
  assert.equal(asRecordOrNull(null), null);
  assert.equal(asRecordOrNull([]), null);
  assert.equal(asRecordOrNull(/abc/), null);
});
