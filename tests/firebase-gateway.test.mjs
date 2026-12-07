import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { createFakeFirebase, createFakeGoogleTabs, googleRedirectFor } from "./helpers/fake-firebase.mjs";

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

test("Google sign-in opens a tab, reads only the project's auth handler, closes the tab and signs in", async () => {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  const handler = Firebase.googleRedirectUri(server.config.projectId);
  assert.equal(handler, "https://eloisa-sync-test.firebaseapp.com/__/auth/handler");
  const tabs = createFakeGoogleTabs({
    activeTabId: 7,
    onOpen: (tab, t) => {
      assert.match(tab.url, /^https:\/\/accounts\.google\.com\//);
      const back = googleRedirectFor(tab.url, EMAIL);
      t.navigate(tab.id, "https://accounts.google.com/signin/oauth/consent?x=1");
      t.navigate(tab.id, back.replace("/__/auth/handler", "/__/auth/handlerX"));
      t.navigate(tab.id, back.replace("firebaseapp.com", "firebaseapp.com.example.org"));
      t.navigate(999, back); // another tab never counts
      t.navigate(tab.id, back);
    },
  });
  const res = await Firebase.executeFirebaseOperation({
    fetchImpl: server.fetchImpl,
    tabsApi: tabs,
    payload: { op: "googleSignIn", config: server.config },
  });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.uid, UID, "the Google account lands on the existing user with that email");
  assert.equal(res.email, EMAIL);
  assert.ok(res.idToken && res.refreshToken);
  assert.equal(tabs.opened.length, 1);
  assert.deepEqual(tabs.removed, [tabs.opened[0].id], "the Google tab is closed");
  assert.deepEqual(tabs.activated, [7], "the previous tab comes back");
  assert.equal(tabs.listenerCount(), 0, "no tab listener survives the attempt");
  assert.deepEqual(
    server.requests.map((r) => new URL(r.url).pathname),
    ["/v1/accounts:createAuthUri", "/v1/accounts:signInWithIdp"]
  );
  const idp = JSON.parse(server.requests[1].body);
  assert.ok(Firebase.isGoogleRedirect(idp.requestUri, handler));
  assert.match(idp.sessionId, /^session-/);
  assert.equal(Firebase.isGoogleRedirect(`${handler}X`, handler), false);
  assert.equal(Firebase.isGoogleRedirect(`${handler}?a=1`, handler), true);
});

test("Google sign-in: closing the tab or a timeout cancels; closed sign-up and a disabled provider are explained", async () => {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  const run = (tabsApi, extra = {}) =>
    Firebase.executeFirebaseOperation({
      fetchImpl: server.fetchImpl,
      tabsApi,
      payload: { op: "googleSignIn", config: server.config, ...extra },
    });

  const closing = createFakeGoogleTabs({ onOpen: (tab, t) => t.remove(tab.id) });
  const closed = await run(closing);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, "FIREBASE_AUTH_CANCELLED");
  assert.equal(closing.listenerCount(), 0);

  const idle = createFakeGoogleTabs();
  const slow = await run(idle, { windowTimeoutMs: 20 });
  assert.equal(slow.code, "FIREBASE_AUTH_CANCELLED");
  assert.match(slow.error, /tardó demasiado/);
  assert.deepEqual(idle.removed, [idle.opened[0].id], "an abandoned Google tab is closed");

  const stranger = await run(createFakeGoogleTabs({ onOpen: (tab, t) => t.navigate(tab.id, googleRedirectFor(tab.url, "otra.persona@example.com")) }));
  assert.equal(stranger.ok, false);
  assert.equal(stranger.authCode, "ADMIN_ONLY_OPERATION");
  assert.match(stranger.error, /registro está cerrado/);

  const before = server.requests.length;
  assert.equal((await run(null)).ok, false, "no tabs API, no Google sign-in");
  server.setGoogleEnabled(false);
  const off = createFakeGoogleTabs();
  const disabled = await run(off);
  assert.equal(disabled.authCode, "OPERATION_NOT_ALLOWED");
  assert.match(disabled.error, /Google no está habilitado/);
  assert.equal(off.opened.length, 0, "no tab when Firebase refuses up front");
  assert.ok(server.requests.slice(before).every((r) => !r.url.includes("signInWithIdp")));

  // A forged redirect never reaches Firebase
  const forged = await Firebase.signInWithGoogleRedirect({
    fetchImpl: server.fetchImpl,
    config: server.config,
    requestUri: "https://evil.example.org/__/auth/handler#id_token=x",
    sessionId: "session-1",
  });
  assert.equal(forged.authCode, "INVALID_IDP_RESPONSE");
  assert.ok(server.requests.every((r) => !r.url.includes("signInWithIdp") || !r.body.includes("evil")));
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
  assert.equal(
    Firebase.sanitizeFirebaseError(
      "redirect https://p.firebaseapp.com/__/auth/handler?code=oauthCode123&state=oauthState456#id_token=tok789&access_token=acc999",
      []
    ),
    "redirect https://p.firebaseapp.com/__/auth/handler?code=[REDACTADO]&state=[REDACTADO]#id_token=[REDACTADO]&access_token=[REDACTADO]"
  );
  const leakedUri = "https://eloisa-sync-test.firebaseapp.com/__/auth/handler?code=secretOAuthCode999&state=secretState111";
  const reqUriRes = await Firebase.executeFirebaseOperation({
    fetchImpl: async () => {
      throw new Error(`network failure for ${leakedUri}`);
    },
    payload: {
      op: "get",
      config: { apiKey: "AIzaSyntheticKey0123456789abcdefghij", projectId: "eloisa-sync-test" },
      uid: UID,
      collection: "sync",
      docId: "view-prefs",
      idToken: "idTokenSynthetic123456",
      requestUri: leakedUri,
    },
  });
  assert.equal(reqUriRes.ok, false);
  assert.doesNotMatch(JSON.stringify(reqUriRes), /secretOAuthCode999|secretState111|idTokenSynthetic/);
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

  // Google sign-in uses the worker's own tabs API, never one smuggled in the payload
  const tabs = createFakeGoogleTabs({ onOpen: (tab, t) => t.navigate(tab.id, googleRedirectFor(tab.url, EMAIL)) });
  const withTabs = createBackgroundController({
    chromeApi: { runtime: { id: "ext-id" }, permissions: { contains: async () => true }, tabs },
    contracts: Contracts,
    firebaseApi: Firebase,
    fetchImpl: server.fetchImpl,
    keepaliveIntervalMs: 0,
  });
  const google = await withTabs.handleFirebaseRequest({
    op: "googleSignIn",
    config: server.config,
    tabsApi: { create: async () => assert.fail("payload tabsApi must be ignored") },
  });
  assert.equal(google.ok, true, google.error);
  assert.equal(google.uid, UID);
  assert.equal(tabs.opened.length, 1);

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
