import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createFakeFirebase, createFakeGoogleTabs, googleRedirectFor } from "./helpers/fake-firebase.mjs";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import {
  deriveAccountKey,
  buildAccountMeta,
  verifyAccountKey,
  sealJson,
  openJson,
  canonicalJson,
  hashValue,
  validateAccountPassphrase,
} from "../ui/account-crypto.js";
import { createAccountSession, ACCOUNT_SESSION_KEY } from "../ui/account-session.js";
import { createAccountSync } from "../ui/account-sync.js";
import { createAccountSyncItems, ACCOUNT_KV_ITEMS } from "../ui/account-sync-items.js";
import { createAccount, ACCOUNT_META_DOC_ID } from "../ui/account.js";
import { createAccountModal, describeAccountSync } from "../ui/account-modal.js";
import { emptySigningProfile, normalizeSigningProfile } from "../ui/document-signing-assets.js";
import { PREFS_KEY } from "../ui/preferences.js";

const require = createRequire(import.meta.url);
const Firebase = require("../lib/firebase.js");

const EMAIL = "medico.sintetico@example.com";
const PASSWORD = "clave-sintetica-123";
const PASSPHRASE = "frase sintetica de prueba";
const UID = "uidSintetico0001";
const SCOPE = "101:202";
const PNG = `data:image/png;base64,${Buffer.from("imagen-sintetica-de-firma").toString("base64")}`;

/** One simulated computer: its own storage, key store, clock and signing profile. */
function createMachine(server, clock, tabs = null) {
  const local = new Map();
  const sessionArea = new Map();
  const signing = new Map();
  const keys = new Map();
  const applied = [];
  const conflicts = [];
  const callFirebase = (payload) => Firebase.executeFirebaseOperation({ fetchImpl: server.fetchImpl, tabsApi: tabs, payload });
  const storage = {
    loadStoredValue: async (key) => structuredClone(local.get(key)),
    saveStoredValue: async (key, value) => void local.set(key, structuredClone(value)),
    removeStoredValue: async (key) => void local.delete(key),
    loadSyncedValue: async (key) => structuredClone(local.get(key)),
    saveSyncedValue: async (key, value) => void local.set(key, structuredClone(value)),
    loadSessionValue: async (key) => structuredClone(sessionArea.get(key)),
    saveSessionValue: async (key, value) => void sessionArea.set(key, structuredClone(value)),
    removeSessionValue: async (key) => void sessionArea.delete(key),
  };
  const signingStore = {
    load: async (scope) => normalizeSigningProfile(structuredClone(signing.get(scope))),
    replace: async (scope, profile) => void signing.set(scope, normalizeSigningProfile(structuredClone(profile))),
  };
  const getItems = createAccountSyncItems({ ...storage, signingStore, getScope: () => SCOPE });
  const session = createAccountSession({ callFirebase, ...storage, now: clock });
  const account = createAccount({
    session,
    keyStore: {
      load: async (uid) => keys.get(uid) || null,
      save: async (uid, key) => void keys.set(uid, key),
      clear: async () => keys.clear(),
    },
    getItems,
    ...storage,
    onApplied: (ids) => applied.push(...ids),
    onConflict: (ids) => conflicts.push(...ids),
    now: clock,
  });
  return { local, sessionArea, signing, keys, applied, conflicts, account, session, getItems };
}

function createWorld() {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  let t = 1_800_000_000_000;
  const clock = () => (t += 1000);
  return { server, clock, machine: (tabs = null) => createMachine(server, clock, tabs) };
}

test("account crypto: round trip, binding to user and document, wrong passphrase detected", async () => {
  assert.equal(validateAccountPassphrase("corta").ok, false);
  await assert.rejects(() => deriveAccountKey("corta"));
  const derived = await deriveAccountKey(PASSPHRASE);
  const meta = await buildAccountMeta(derived, UID);
  assert.equal(await verifyAccountKey(derived.key, UID, meta), true);
  assert.doesNotMatch(JSON.stringify(meta), /frase sintetica/);

  const again = await deriveAccountKey(PASSPHRASE, { salt: meta.salt, iterations: meta.iter });
  assert.equal(await verifyAccountKey(again.key, UID, meta), true);
  const wrong = await deriveAccountKey("otra frase distinta", { salt: meta.salt, iterations: meta.iter });
  assert.equal(await verifyAccountKey(wrong.key, UID, meta), false);
  await assert.rejects(() => deriveAccountKey(PASSPHRASE, { salt: meta.salt, iterations: 10 }));

  const sealed = await sealJson(derived.key, UID, "view-prefs", { theme: "dark" });
  assert.doesNotMatch(sealed, /dark/);
  assert.notEqual(sealed, await sealJson(derived.key, UID, "view-prefs", { theme: "dark" }), "fresh IV per seal");
  assert.deepEqual(await openJson(again.key, UID, "view-prefs", sealed), { theme: "dark" });
  await assert.rejects(() => openJson(derived.key, UID, "lab-groups", sealed), "bound to the document id");
  await assert.rejects(() => openJson(derived.key, "otroUid000001", "view-prefs", sealed), "bound to the user");
  await assert.rejects(() => openJson(wrong.key, UID, "view-prefs", sealed));
  await assert.rejects(() => openJson(derived.key, UID, "view-prefs", "no es json"));

  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: undefined }] }), '{"a":[2,{"d":1}],"b":1}');
  assert.equal(await hashValue({ a: 1, b: 2 }), await hashValue({ b: 2, a: 1 }));
});

test("account session: tokens follow the remember choice and renew on expiry", async () => {
  const { server, machine } = createWorld();
  const a = machine();
  assert.equal((await a.session.signIn(EMAIL, PASSWORD)).ok, false, "needs a saved config first");
  assert.equal((await a.account.saveConfig("apiKey: 'nope'")).ok, false);
  assert.equal((await a.account.saveConfig(server.config)).ok, true);
  assert.equal(a.account.getStatus().phase, "signed-out");

  assert.equal((await a.account.signIn(EMAIL, "mala-clave-000")).ok, false);
  assert.equal((await a.account.signIn(EMAIL, PASSWORD, { remember: false })).ok, true);
  assert.ok(a.sessionArea.has(ACCOUNT_SESSION_KEY) && !a.local.has(ACCOUNT_SESSION_KEY));
  assert.doesNotMatch(JSON.stringify([...a.local, ...a.sessionArea]), /clave-sintetica/, "password is never stored");
  assert.equal(a.account.getStatus().phase, "locked");
  assert.equal(a.account.getStatus().vaultExists, false);

  server.expireIdTokens();
  const listed = await a.session.request("list", { collection: "sync" });
  assert.equal(listed.ok, true, "a 401 triggers one silent refresh");

  server.expireIdTokens();
  server.revokeRefreshTokens();
  const dead = await a.session.request("list", { collection: "sync" });
  assert.equal(dead.ok, false);
  assert.equal(a.session.getUser(), null, "a revoked account signs this computer out");
});

test("two computers: settings and signature images travel encrypted, the account wins on first contact", async () => {
  const { server, machine } = createWorld();
  const a = machine();
  const b = machine();

  a.local.set(PREFS_KEY, { theme: "dark", density: "comfortable", datePresetDays: 90 });
  a.signing.set(SCOPE, {
    ...emptySigningProfile(),
    assets: [{ id: "firma-0001", kind: "signature", name: "Firma sintetica", neutral: false, dataUrl: PNG }],
    defaults: { signature: "firma-0001" },
    professionalSubtitle: "Medicina interna",
  });

  await a.account.saveConfig(server.config);
  await a.account.signIn(EMAIL, PASSWORD, { remember: true });
  assert.equal((await a.account.unlock("corta")).ok, false);
  assert.equal((await a.account.unlock(PASSPHRASE)).ok, true);
  const first = await a.account.syncNow();
  assert.equal(first.ok, true, first.error);
  assert.equal(a.account.getStatus().phase, "ready");
  assert.ok(a.keys.has(UID), "remembered computer keeps the non-extractable key handle");
  assert.ok(server.docs.has(`${UID}/sync/${ACCOUNT_META_DOC_ID}`));
  assert.ok(server.docs.has(`${UID}/sync/view-prefs`));
  assert.ok(server.docs.has(`${UID}/sync/signing-profile--firma-0001`));

  // Firebase holds ciphertext only
  const stored = server.dump();
  for (const clear of ["comfortable", "Medicina interna", "Firma sintetica", PNG.slice(22), PASSPHRASE]) {
    assert.equal(stored.includes(clear), false, `"${clear.slice(0, 20)}" must not be stored in clear`);
  }

  // Computer B already has its own local preferences: the account copy wins on first contact
  b.local.set(PREFS_KEY, { theme: "light", density: "compact", datePresetDays: 30 });
  await b.account.saveConfig(server.config);
  await b.account.signIn(EMAIL, PASSWORD);
  assert.equal(b.account.getStatus().vaultExists, true);
  const bad = await b.account.unlock("frase equivocada 123");
  assert.deepEqual(bad, { ok: false, error: "Frase de cifrado incorrecta." });
  assert.equal(b.account.getStatus().phase, "locked");
  assert.equal((await b.account.unlock(PASSPHRASE)).ok, true);
  const pull = await b.account.syncNow();
  assert.equal(pull.ok, true, pull.error);
  assert.deepEqual(b.local.get(PREFS_KEY), { theme: "dark", density: "comfortable", datePresetDays: 90 });
  assert.ok(b.applied.includes("view-prefs"));
  assert.equal(b.conflicts.length, 0);
  assert.equal(b.keys.size, 0, "not remembered: the key stays in memory only");
  const profileB = b.signing.get(SCOPE);
  assert.equal(profileB.assets[0].dataUrl, PNG);
  assert.equal(profileB.professionalSubtitle, "Medicina interna");

  // B edits → A receives; nothing bounces back
  b.local.set(PREFS_KEY, { theme: "light", density: "comfortable", datePresetDays: 90 });
  assert.deepEqual((await b.account.syncNow()).pushed, ["view-prefs"]);
  assert.deepEqual((await a.account.syncNow()).pulled, ["view-prefs"]);
  assert.equal(a.local.get(PREFS_KEY).theme, "light");
  const idle = await a.account.syncNow();
  assert.deepEqual([idle.pulled, idle.pushed], [[], []]);

  // Removing the signature on A removes its image document from the account, then from B
  a.signing.set(SCOPE, { ...a.signing.get(SCOPE), assets: [], defaults: {} });
  assert.deepEqual((await a.account.syncNow()).pushed, ["signing-profile"]);
  assert.equal(server.docs.has(`${UID}/sync/signing-profile--firma-0001`), false);
  await b.account.syncNow();
  assert.equal(b.signing.get(SCOPE).assets.length, 0);

  // A reopens the panel: remembered key restores "ready" without the passphrase
  const reopened = createAccount({
    session: a.session,
    keyStore: { load: async (uid) => a.keys.get(uid) || null, save: async () => {}, clear: async () => {} },
    getItems: a.getItems,
    loadStoredValue: async (key) => a.local.get(key),
    saveStoredValue: async (key, value) => void a.local.set(key, value),
    removeStoredValue: async (key) => void a.local.delete(key),
  });
  await reopened.init();
  assert.equal(reopened.getStatus().phase, "ready");

  await a.account.signOut();
  assert.equal(a.account.getStatus().phase, "signed-out");
  assert.equal(a.keys.size, 0);
  assert.equal(a.local.has(ACCOUNT_SESSION_KEY), false);
});

test("conflicts keep the newest edit and are reported; offline never touches the local copy", async () => {
  const { server, machine } = createWorld();
  const a = machine();
  const b = machine();
  for (const m of [a, b]) {
    await m.account.saveConfig(server.config);
    await m.account.signIn(EMAIL, PASSWORD);
    await m.account.unlock(PASSPHRASE);
    await m.account.syncNow();
  }
  a.local.set(PREFS_KEY, { theme: "dark" });
  await a.account.syncNow();
  await b.account.syncNow();
  assert.equal(b.local.get(PREFS_KEY).theme, "dark");

  // A edits offline first (noticed by the periodic local scan), B edits later and syncs
  server.setOffline(true);
  a.local.set(PREFS_KEY, { theme: "light" });
  await a.account.tick();
  const offline = a.account.getStatus().lastSync;
  assert.equal(offline.ok, false);
  assert.match(describeAccountSync(a.account.getStatus()).text, /copia local/);
  assert.deepEqual(a.local.get(PREFS_KEY), { theme: "light" });
  server.setOffline(false);

  b.local.set(PREFS_KEY, { theme: "auto" });
  await b.account.syncNow();
  const resolved = await a.account.syncNow();
  assert.deepEqual(resolved.pulled, ["view-prefs"]);
  assert.deepEqual(resolved.conflicts, ["view-prefs"]);
  assert.deepEqual(a.local.get(PREFS_KEY), { theme: "auto" }, "B's later edit wins");
  assert.deepEqual(a.conflicts, ["view-prefs"]);

  // The opposite order: B's copy is older than A's new edit → A wins and uploads
  b.local.set(PREFS_KEY, { theme: "dark" });
  await b.account.syncNow();
  a.local.set(PREFS_KEY, { theme: "light", density: "compact" });
  await a.account.tick();
  assert.deepEqual(a.local.get(PREFS_KEY), { theme: "light", density: "compact" });
  await b.account.syncNow();
  assert.deepEqual(b.local.get(PREFS_KEY), { theme: "light", density: "compact" });

  // A document that cannot be decrypted is skipped, not applied
  server.docs.set(`${UID}/sync/lab-groups`, { payload: '{"v":1,"iv":"AAAAAAAAAAAAAAAA","ct":"AAAAAAAAAAAAAAAAAAAAAAAAAAAA"}', updatedAt: 9e15 });
  const broken = await a.account.syncNow();
  assert.equal(broken.ok, false);
  assert.match(broken.error, /Grupos de exámenes/);
  assert.equal(a.local.has("eloisa_ap_lab_groups_v1"), false);
});

test("sync engine: large images are split across documents and a half-uploaded image is never applied", async () => {
  const remoteDocs = new Map();
  const remote = {
    list: async () => ({ ok: true, docs: [...remoteDocs].map(([id, d]) => ({ id, updatedAt: d.updatedAt })) }),
    get: async (id) => (remoteDocs.has(id) ? { ok: true, found: true, doc: remoteDocs.get(id) } : { ok: true, found: false }),
    put: async (id, payload, updatedAt) => (remoteDocs.set(id, { payload, updatedAt }), { ok: true }),
    remove: async (id) => (remoteDocs.delete(id), { ok: true }),
  };
  const codec = { seal: async (_id, value) => JSON.stringify(value), open: async (_id, payload) => JSON.parse(payload) };
  let t = 1000;
  const makeSide = () => {
    const side = { value: undefined, blobs: new Map(), state: null };
    side.engine = createAccountSync({
      scope: "u",
      remote,
      codec,
      now: () => (t += 10),
      maxChunkChars: 16,
      loadState: async () => side.state,
      saveState: (s) => void (side.state = structuredClone(s)),
      getItems: () => [
        {
          id: "signing-profile",
          label: "Firmas",
          read: async () => side.value,
          write: async (value, blobs) => {
            side.value = value;
            for (const [id, blob] of Object.entries(blobs)) side.blobs.set(id, blob);
          },
          blobIds: (value) => value.assets,
          hasBlob: async (id) => side.blobs.has(id),
          readBlob: async (id) => side.blobs.get(id),
        },
      ],
    });
    return side;
  };
  const a = makeSide();
  const b = makeSide();
  const image = { dataUrl: "x".repeat(70) };
  a.value = { assets: ["img-1"] };
  a.blobs.set("img-1", image);
  assert.equal((await a.engine.syncNow()).ok, true);
  const partIds = [...remoteDocs.keys()].filter((id) => id.startsWith("signing-profile--img-1--p"));
  assert.ok(partIds.length > 1, "the sealed image is stored in several documents");
  assert.deepEqual(JSON.parse(remoteDocs.get("signing-profile--img-1").payload), { parts: partIds.length });

  // The head document is missing (upload still in flight on the other computer)
  const head = remoteDocs.get("signing-profile--img-1");
  remoteDocs.delete("signing-profile--img-1");
  const early = await b.engine.syncNow();
  assert.equal(early.ok, false);
  assert.equal(b.value, undefined, "nothing is written until every image is available");
  remoteDocs.set("signing-profile--img-1", head);
  assert.equal((await b.engine.syncNow()).ok, true);
  assert.deepEqual(b.blobs.get("img-1"), image);
  // B is in sync afterwards: it must not push back or delete anything
  const after = await b.engine.syncNow();
  assert.deepEqual([after.pushed, after.pulled], [[], []]);
  assert.equal(remoteDocs.size, partIds.length + 2);
});

test("synced items are settings only and the dialog walks config → sign-in → passphrase → status", async () => {
  assert.deepEqual(
    ACCOUNT_KV_ITEMS.map((item) => item.id),
    ["view-prefs", "lab-groups", "clinical-snippets", "ai-prompts", "ai-sources", "ai-key-vault"]
  );
  const { server, machine } = createWorld();
  const a = machine();
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    let permissionAsked = 0;
    const modal = createAccountModal({
      modalEl,
      account: a.account,
      itemLabels: () => a.getItems().map((item) => item.label),
      requestHostPermissions: async (origins) => {
        permissionAsked += 1;
        assert.deepEqual(origins, [...Firebase.FIREBASE_ORIGIN_PATTERNS]);
        return true;
      },
    });
    const field = (name) => modalEl.querySelectorAll("[data-account-field]").find((n) => n.dataset.accountField === name);
    const action = (name) => modalEl.querySelectorAll("[data-account-action]").find((n) => n.dataset.accountAction === name);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const until = async (check) => {
      for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(check(), "dialog did not reach the expected state");
    };

    modal.open();
    assert.equal(modal.isOpen(), true);
    assert.match(collectText(modalEl), /Cuenta y sincronización/);
    field("config").value = "nada util";
    action("save-config").click();
    await until(() => /faltan apiKey o projectId/.test(collectText(modalEl)));

    field("config").value = JSON.stringify(server.config);
    action("save-config").click();
    await until(() => Boolean(field("email")));
    assert.equal(permissionAsked, 2);
    assert.equal(field("password").attributes.type, "password");

    field("email").value = EMAIL;
    field("password").value = PASSWORD;
    action("sign-in").click();
    await until(() => Boolean(field("passphraseConfirm")));
    assert.match(collectText(modalEl), /no se guarda ni se puede recuperar/);

    field("passphrase").value = PASSPHRASE;
    field("passphraseConfirm").value = "otra cosa distinta";
    action("unlock").click();
    await until(() => /no coinciden/.test(collectText(modalEl)));
    field("passphrase").value = PASSPHRASE;
    field("passphraseConfirm").value = PASSPHRASE;
    action("unlock").click();
    await until(() => /Al día/.test(collectText(modalEl)));
    assert.match(collectText(modalEl), /Firmas, timbres y datos de documentos/);
    assert.equal(field("passphrase"), undefined, "secret inputs are gone once unlocked");
    const syncDraftsBox = field("syncDrafts");
    assert.ok(syncDraftsBox, "explicit opt-in checkbox for cloud preconsult drafts is shown");
    assert.equal(syncDraftsBox.checked, false, "cloud draft sync starts disabled by default");
    assert.equal(a.account.getStatus().syncDrafts, false);
    syncDraftsBox.checked = true;
    syncDraftsBox.dispatch("change", { target: syncDraftsBox });
    await settle();
    assert.equal(a.account.getStatus().syncDrafts, true);

    modal.close();
    await settle();
    assert.equal(modalEl.children.length, 0);
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("the dialog signs in with Google, keeps the remember choice and goes on to the passphrase", async () => {
  const { server, machine } = createWorld();
  let userClosesTab = true;
  const tabs = createFakeGoogleTabs({
    onOpen: (tab, t) => (userClosesTab ? t.remove(tab.id) : t.navigate(tab.id, googleRedirectFor(tab.url, EMAIL))),
  });
  const a = machine(tabs);
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    const modal = createAccountModal({
      modalEl,
      account: a.account,
      itemLabels: () => [],
      requestHostPermissions: async () => true,
    });
    const field = (name) => modalEl.querySelectorAll("[data-account-field]").find((n) => n.dataset.accountField === name);
    const action = (name) => modalEl.querySelectorAll("[data-account-action]").find((n) => n.dataset.accountAction === name);
    const until = async (check) => {
      for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(check(), "dialog did not reach the expected state");
    };

    modal.open();
    field("config").value = JSON.stringify(server.config);
    action("save-config").click();
    await until(() => Boolean(action("google-sign-in")));
    assert.match(collectText(modalEl), /Continuar con Google/);

    action("google-sign-in").click();
    assert.match(collectText(modalEl), /pestaña de Google/, "the dialog says where to finish");
    await until(() => /sin iniciar sesión/.test(collectText(modalEl)));
    assert.equal(a.session.getUser(), null);

    userClosesTab = false;
    field("remember").checked = true;
    action("google-sign-in").click();
    await until(() => Boolean(field("passphraseConfirm")));
    assert.deepEqual(a.session.getUser(), { uid: UID, email: EMAIL, remember: true });
    assert.ok(a.local.has(ACCOUNT_SESSION_KEY), "remembered computer keeps the Google session");
    assert.equal(tabs.opened.length, 2);
    assert.equal(tabs.listenerCount(), 0);
    modal.close();
  } finally {
    env.restore();
  }
});

test("shared hospital box: account isolates clinicians on Eloísa logout, switch and panel boot", async () => {
  const { server, clock } = createWorld();
  const local = new Map();
  const sessionArea = new Map();
  const keys = new Map();
  let activeClinician = "5576:100001";
  const storage = {
    loadStoredValue: async (key) => structuredClone(local.get(key)),
    saveStoredValue: async (key, value) => void local.set(key, structuredClone(value)),
    removeStoredValue: async (key) => void local.delete(key),
    loadSessionValue: async (key) => structuredClone(sessionArea.get(key)),
    saveSessionValue: async (key, value) => void sessionArea.set(key, structuredClone(value)),
    removeSessionValue: async (key) => void sessionArea.delete(key),
  };
  const callFirebase = (payload) => Firebase.executeFirebaseOperation({ fetchImpl: server.fetchImpl, payload });
  const keyStore = {
    load: async (uid) => keys.get(uid) || null,
    save: async (uid, key) => void keys.set(uid, key),
    clear: async () => keys.clear(),
  };
  const makeAccount = () => {
    const session = createAccountSession({ callFirebase, ...storage, now: clock });
    const account = createAccount({
      session,
      keyStore,
      getItems: () => [],
      ...storage,
      getClinicianScope: () => activeClinician,
      now: clock,
    });
    return { session, account };
  };

  // 1. Non-remembered session signs out completely when Eloísa logs out.
  const first = makeAccount();
  await first.account.saveConfig(server.config);
  await first.account.signIn(EMAIL, PASSWORD, { remember: false });
  assert.equal((await first.account.unlock(PASSPHRASE)).ok, true);
  assert.equal(first.account.matchesClinicianScope("5576:100001"), true);
  assert.equal(first.account.matchesClinicianScope("5576:200002"), false);
  assert.ok(first.account.getDraftVault());

  activeClinician = "";
  await first.account.handleClinicianScope("");
  assert.equal(first.account.getStatus().phase, "signed-out");
  assert.equal(first.session.getUser(), null);
  assert.equal(first.account.getDraftVault(), null);

  // 2. Remembered session binds to Dr. A, locks on Dr. B, stays locked on boot for Dr. B, and restores for Dr. A.
  activeClinician = "5576:100001";
  await first.account.signIn(EMAIL, PASSWORD, { remember: true });
  assert.equal((await first.account.unlock(PASSPHRASE)).ok, true);
  assert.equal(first.session.getClinicianScope(), "5576:100001");
  assert.ok(first.account.getDraftVault());

  activeClinician = "5576:200002";
  await first.account.handleClinicianScope("5576:200002");
  assert.equal(first.account.getStatus().phase, "locked");
  assert.equal(first.account.getDraftVault(), null);
  assert.equal(first.account.matchesClinicianScope("5576:200002"), false);

  // Reopen panel before Eloísa login (empty scope) or as Dr. B → must NOT unlock Dr. A's key.
  activeClinician = "";
  const rebootedBeforeLogin = makeAccount();
  await rebootedBeforeLogin.account.init();
  assert.equal(rebootedBeforeLogin.account.getStatus().phase, "locked");
  assert.equal(rebootedBeforeLogin.account.getDraftVault(), null);

  activeClinician = "5576:200002";
  await rebootedBeforeLogin.account.handleClinicianScope("5576:200002");
  assert.equal(rebootedBeforeLogin.account.getStatus().phase, "locked");
  assert.equal(rebootedBeforeLogin.account.getDraftVault(), null);

  // When Dr. A logs back in, the remembered handle restores transparently.
  activeClinician = "5576:100001";
  await rebootedBeforeLogin.account.handleClinicianScope("5576:100001");
  assert.equal(rebootedBeforeLogin.account.getStatus().phase, "ready");
  assert.ok(rebootedBeforeLogin.account.getDraftVault());
});
