import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { createFakeFirebase } from "./helpers/fake-firebase.mjs";

const require = createRequire(import.meta.url);
const Firebase = require("../lib/firebase.js");
const Contracts = require("../lib/rayen-contracts.js");
const { createBackgroundController } = require("../background.js");

const EMAIL = "medico.sintetico@example.com";
const PASSWORD = "clave-sintetica-123";
const UID = "uidSintetico0001";

test("normalizeFirebaseConfig reads the pasted snippet or an object and rejects incomplete input", () => {
  const snippet = `const firebaseConfig = {
    apiKey: "AIzaSyntheticKey0123456789abcdefghij",
    authDomain: "eloisa-sync-test.firebaseapp.com",
    projectId: "eloisa-sync-test",
    appId: "1:1234:web:abcd"
  };`;
  const fromSnippet = Firebase.normalizeFirebaseConfig(snippet);
  assert.deepEqual(fromSnippet.config, {
    apiKey: "AIzaSyntheticKey0123456789abcdefghij",
    projectId: "eloisa-sync-test",
    databaseId: "(default)",
  });
  const fromJson = Firebase.normalizeFirebaseConfig('{"apiKey":"AIzaSyntheticKey0123456789abcdefghij","projectId":"eloisa-sync-test"}');
  assert.equal(fromJson.ok, true);
  assert.equal(Firebase.normalizeFirebaseConfig(fromSnippet.config).ok, true);
  assert.equal(Firebase.normalizeFirebaseConfig("apiKey: 'x'").ok, false);
  assert.equal(Firebase.normalizeFirebaseConfig({ apiKey: "AIzaSyntheticKey0123456789abcdefghij", projectId: "Bad/../Id" }).ok, false);
  assert.equal(Firebase.normalizeFirebaseConfig(null).ok, false);
});

test("document URLs are confined to users/<uid>/<allowed collection>/<safe id>", () => {
  const cfg = { apiKey: "AIzaSyntheticKey0123456789abcdefghij", projectId: "eloisa-sync-test" };
  assert.equal(
    Firebase.buildDocumentUrl(cfg, UID, "sync", "view-prefs").url,
    `https://firestore.googleapis.com/v1/projects/eloisa-sync-test/databases/(default)/documents/users/${UID}/sync/view-prefs`
  );
  assert.equal(Firebase.buildDocumentUrl(cfg, UID, "other", "x").ok, false);
  assert.equal(Firebase.buildDocumentUrl(cfg, "../admin", "sync", "x").ok, false);
  assert.equal(Firebase.buildDocumentUrl(cfg, UID, "sync", "a/b").ok, false);
  assert.equal(Firebase.buildDocumentUrl(cfg, UID, "sync", "../x").ok, false);
});

test("sign-in, token refresh and document round trip against the fake endpoints", async () => {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  const run = (payload) => Firebase.executeFirebaseOperation({ fetchImpl: server.fetchImpl, payload: { config: server.config, ...payload } });

  const wrong = await run({ op: "signIn", email: EMAIL, password: "otra-clave-999" });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "FIREBASE_AUTH_ERROR");
  assert.equal(wrong.error, "Correo o contraseña incorrectos.");

  const signed = await run({ op: "signIn", email: EMAIL, password: PASSWORD });
  assert.equal(signed.ok, true);
  assert.equal(signed.uid, UID);
  const auth = { idToken: signed.idToken, uid: UID, collection: "sync" };

  assert.deepEqual(await run({ op: "get", ...auth, docId: "view-prefs" }), { ok: true, found: false });
  const put = await run({ op: "put", ...auth, docId: "view-prefs", payload: "ciphertext-1", updatedAt: 1000 });
  assert.equal(put.ok, true);
  const got = await run({ op: "get", ...auth, docId: "view-prefs" });
  assert.deepEqual(got.doc, { id: "view-prefs", payload: "ciphertext-1", updatedAt: 1000 });
  assert.deepEqual((await run({ op: "list", ...auth })).docs, [{ id: "view-prefs", updatedAt: 1000 }]);

  // Create-only write loses against an existing document
  const clash = await run({ op: "put", ...auth, docId: "view-prefs", payload: "x", updatedAt: 2000, ifAbsent: true });
  assert.equal(clash.code, "FIREBASE_CONFLICT");

  // Oversized payloads never leave the computer
  const before = server.requests.length;
  const big = await run({ op: "put", ...auth, docId: "big", payload: "a".repeat(Firebase.FIREBASE_MAX_PAYLOAD_CHARS + 1), updatedAt: 1 });
  assert.equal(big.code, "FIREBASE_TOO_LARGE");
  assert.equal(server.requests.length, before);

  // Another user's token is refused by the per-uid rule
  server.addUser("otro.sintetico@example.com", PASSWORD, "uidSintetico0002");
  const other = await run({ op: "signIn", email: "otro.sintetico@example.com", password: PASSWORD });
  const denied = await run({ op: "get", idToken: other.idToken, uid: UID, collection: "sync", docId: "view-prefs" });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);

  server.expireIdTokens();
  const expired = await run({ op: "get", ...auth, docId: "view-prefs" });
  assert.equal(expired.status, 401);
  const refreshed = await run({ op: "refresh", refreshToken: signed.refreshToken });
  assert.equal(refreshed.ok, true);
  assert.equal((await run({ op: "delete", ...auth, idToken: refreshed.idToken, docId: "view-prefs" })).ok, true);
  assert.equal(server.docs.size, 0);

  assert.equal((await run({ op: "nope" })).ok, false);
  assert.ok(server.requests.every((r) => /^https:\/\/(identitytoolkit|securetoken|firestore)\.googleapis\.com\//.test(r.url)));
});

test("errors never carry the password, tokens or the API key", async () => {
  const secretPassword = "clave-sintetica-123";
  const res = await Firebase.executeFirebaseOperation({
    fetchImpl: async (url) => {
      throw new Error(`boom ${url} ${secretPassword}`);
    },
    payload: {
      op: "signIn",
      config: { apiKey: "AIzaSyntheticKey0123456789abcdefghij", projectId: "eloisa-sync-test" },
      email: EMAIL,
      password: secretPassword,
    },
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "FIREBASE_NETWORK_ERROR");
  assert.doesNotMatch(JSON.stringify(res), /clave-sintetica|AIzaSynthetic/);
  assert.equal(
    Firebase.sanitizeFirebaseError("x https://a/b?key=AIzaSyntheticKey0123456789abcdefghij Bearer abcdefghijkl", []),
    "x https://a/b?key=[REDACTADO] Bearer [REDACTADO]"
  );
});

test("service worker gateway enforces the optional Firebase origins and extension-page senders", async () => {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  let granted = false;
  const ctrl = createBackgroundController({
    chromeApi: {
      runtime: { id: "ext-id" },
      permissions: {
        contains: async ({ origins }) => {
          assert.deepEqual(origins, [...Firebase.FIREBASE_ORIGIN_PATTERNS]);
          return granted;
        },
      },
    },
    contracts: Contracts,
    firebaseApi: Firebase,
    fetchImpl: server.fetchImpl,
    keepaliveIntervalMs: 0,
  });
  const payload = { op: "signIn", config: server.config, email: EMAIL, password: PASSWORD };

  const denied = await ctrl.handleFirebaseRequest(payload);
  assert.equal(denied.code, Contracts.ERROR_CODES.FIREBASE_PERMISSION_DENIED);
  assert.equal(server.requests.length, 0);

  granted = true;
  const viaMessage = await new Promise((resolve) => {
    const async = ctrl.onMessage({ type: Contracts.RUNTIME_EVENTS.FIREBASE_CALL, payload }, { id: "ext-id" }, resolve);
    assert.equal(async, true);
  });
  assert.equal(viaMessage.ok, true);
  assert.equal(viaMessage.uid, UID);

  // A content script (tab sender) can never drive the account gateway
  const fromTab = await new Promise((resolve) => {
    ctrl.onMessage({ type: Contracts.RUNTIME_EVENTS.FIREBASE_CALL, payload }, { id: "ext-id", tab: { id: 3 } }, resolve);
  });
  assert.equal(fromTab.ok, false);
  assert.equal(fromTab.code, Contracts.ERROR_CODES.FIREBASE_ERROR);

  const noModule = createBackgroundController({ chromeApi: {}, contracts: Contracts });
  assert.equal((await noModule.handleFirebaseRequest(payload)).code, Contracts.ERROR_CODES.BACKGROUND_ERROR);
});

test("manifest, service worker and side panel load the Firebase gateway; rules are per-uid", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  for (const pattern of Firebase.FIREBASE_ORIGIN_PATTERNS) {
    assert.ok(manifest.optional_host_permissions.includes(pattern), `${pattern} must be optional`);
    assert.equal((manifest.host_permissions || []).includes(pattern), false);
  }
  assert.match(fs.readFileSync(new URL("../background.js", import.meta.url), "utf8"), /importScripts\([^)]*"lib\/firebase\.js"/);
  assert.match(fs.readFileSync(new URL("../sidepanel.html", import.meta.url), "utf8"), /<script src="lib\/firebase\.js"><\/script>/);
  const rules = fs.readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  assert.match(rules, /match \/users\/\{uid\}\/\{document=\*\*\}/);
  assert.match(rules, /request\.auth\.uid == uid/);
  assert.doesNotMatch(rules, /allow[^;]*:\s*if\s+true/);
});
