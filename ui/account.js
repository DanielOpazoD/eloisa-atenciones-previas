// @ts-check
/**
 * Optional extension account: ties the Firebase session, the client-side encryption
 * key and the local-first sync engine together and exposes one status for the UI.
 *
 * Phases: "no-config" → "signed-out" → "locked" (signed in, key not on this panel)
 * → "ready". Nothing here blocks clinical use: every failure ends as a status message.
 */
import {
  deriveAccountKey,
  buildAccountMeta,
  isAccountMeta,
  verifyAccountKey,
  sealJson,
  openJson,
} from "./account-crypto.js";
import { createAccountSync, ACCOUNT_SYNC_STATE_KEY } from "./account-sync.js";

export const ACCOUNT_META_DOC_ID = "account-meta";
const ACCOUNT_SYNC_DRAFTS_KEY = "eloisa_ap_account_sync_drafts_v1";
const COLLECTION = "sync";
const DRAFTS_COLLECTION = "drafts";
const FULL_SYNC_EVERY_TICKS = 5;

/**
 * @typedef {{
 *   phase: "no-config" | "signed-out" | "locked" | "ready",
 *   projectId: string,
 *   email: string,
 *   remember: boolean,
 *   syncDrafts: boolean,
 *   vaultExists: boolean | null,
 *   syncing: boolean,
 *   lastSync: import("./account-sync.js").SyncReport | null,
 * }} AccountStatus
 *
 * @param {{
 *   session: ReturnType<typeof import("./account-session.js").createAccountSession>,
 *   keyStore: { load: (uid: string) => Promise<CryptoKey | null>, save: (uid: string, key: CryptoKey) => Promise<void>, clear: () => Promise<void> },
 *   getItems: () => import("./account-sync.js").SyncItem[],
 *   loadStoredValue: (key: string) => Promise<unknown>,
 *   saveStoredValue: (key: string, value: unknown) => unknown,
 *   removeStoredValue: (key: string) => Promise<unknown> | unknown,
 *   onApplied?: (itemIds: string[]) => void,
 *   onConflict?: (itemIds: string[]) => void,
 *   getClinicianScope?: () => string,
 *   now?: () => number,
 * }} deps
 */
export function createAccount({
  session,
  keyStore,
  getItems,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  onApplied = () => {},
  onConflict = () => {},
  getClinicianScope = () => "",
  now = () => Date.now(),
}) {
  /** @type {CryptoKey | null} */
  let key = null;
  /** @type {ReturnType<typeof createAccountSync> | null} */
  let engine = null;
  let unlockedScope = "";
  let syncDrafts = false;
  /** @type {boolean | null} */
  let vaultExists = null;
  let syncing = false;
  /** @type {import("./account-sync.js").SyncReport | null} */
  let lastSync = null;
  let ticks = 0;
  /** @type {Set<(status: AccountStatus) => void>} */
  const listeners = new Set();

  /** @returns {AccountStatus} */
  function getStatus() {
    const user = session.getUser();
    return {
      phase: !session.hasConfig() ? "no-config" : !user ? "signed-out" : key ? "ready" : "locked",
      projectId: session.getProjectId(),
      email: user ? user.email : "",
      remember: user ? user.remember : false,
      syncDrafts,
      vaultExists,
      syncing,
      lastSync,
    };
  }

  function emit() {
    const status = getStatus();
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        // A broken listener must not stop the account
      }
    }
  }

  function dropKey() {
    key = null;
    engine = null;
    unlockedScope = "";
    lastSync = null;
  }

  /**
   * True when the unlocked account belongs to the active Eloísa clinician (or when no
   * clinician scope is bound). Prevents cross-clinician leakage on shared hospital boxes.
   * @param {string} [scope]
   */
  function matchesClinicianScope(scope = getClinicianScope()) {
    if (!key) return false;
    const active = String(scope || "").trim();
    const sessionScope = typeof session.getClinicianScope === "function" ? session.getClinicianScope() : "";
    const bound = unlockedScope || String(sessionScope || "").trim();
    if (!bound) return true;
    return Boolean(active) && active === bound;
  }

  /** Drops the in-memory key without removing saved Firebase config or remembered tokens. */
  function lock() {
    if (!key && !engine && !unlockedScope) return;
    dropKey();
    emit();
  }

  /** @param {string} uid @param {CryptoKey} accountKey */
  function startEngine(uid, accountKey) {
    key = accountKey;
    engine = createAccountSync({
      getItems,
      scope: uid,
      now,
      loadState: () => loadStoredValue(ACCOUNT_SYNC_STATE_KEY),
      saveState: (state) => Promise.resolve(saveStoredValue(ACCOUNT_SYNC_STATE_KEY, state)),
      codec: {
        seal: (id, value) => sealJson(accountKey, uid, id, value),
        open: (id, payload) => openJson(accountKey, uid, id, payload),
      },
      remote: {
        list: () => session.request("list", { collection: COLLECTION }),
        get: (id) => session.request("get", { collection: COLLECTION, docId: id }),
        put: (id, payload, updatedAt) =>
          session.request("put", { collection: COLLECTION, docId: id, payload, updatedAt }),
        remove: (id) => session.request("delete", { collection: COLLECTION, docId: id }),
      },
    });
  }

  /**
   * Sealed access to the `drafts` collection for E2EE clinical data, or null
   * unless the account is signed in and unlocked. Same key and envelope as settings.
   * @param {{ cloudSync: boolean }} opts
   */
  function buildSealedVault({ cloudSync }) {
    const user = session.getUser();
    const accountKey = key;
    if (!user || !accountKey || !matchesClinicianScope()) return null;
    const uid = user.uid;
    return {
      uid,
      cloudSync,
      seal: (/** @type {string} */ id, /** @type {unknown} */ value) => sealJson(accountKey, uid, id, value),
      open: (/** @type {string} */ id, /** @type {string} */ payload) => openJson(accountKey, uid, id, payload),
      list: () => session.request("list", { collection: DRAFTS_COLLECTION }),
      get: (/** @type {string} */ id) => session.request("get", { collection: DRAFTS_COLLECTION, docId: id }),
      put: (/** @type {string} */ id, /** @type {string} */ payload, /** @type {number} */ updatedAt) =>
        session.request("put", { collection: DRAFTS_COLLECTION, docId: id, payload, updatedAt }),
      remove: (/** @type {string} */ id) => session.request("delete", { collection: DRAFTS_COLLECTION, docId: id }),
    };
  }

  /** Pre-consultation drafts (`d*` docs): cloud upload requires explicit opt-in (`syncDrafts`). */
  function getDraftVault() {
    return buildSealedVault({ cloudSync: syncDrafts });
  }

  /**
   * Personal clinical follow-up tasks (`t*` docs in `users/<uid>/drafts/`):
   * always sealed client-side with AES-256-GCM (0 PHI in clear) and synced to Firebase
   * whenever the clinician's personal account is unlocked.
   */
  function getTasksVault() {
    return buildSealedVault({ cloudSync: true });
  }

  /** @returns {Promise<{ ok: boolean, error: string, meta: import("./account-crypto.js").AccountMeta | null }>} */
  async function readAccountMeta() {
    const res = await session.request("get", { collection: COLLECTION, docId: ACCOUNT_META_DOC_ID });
    if (!res.ok) return { ok: false, error: res.error || "No se pudo consultar la cuenta.", meta: null };
    if (!res.found) return { ok: true, error: "", meta: null };
    /** @type {unknown} */
    let meta = null;
    try {
      if (res.doc) meta = JSON.parse(res.doc.payload);
    } catch {
      meta = null;
    }
    if (!isAccountMeta(meta)) return { ok: false, error: "Los datos de cifrado de la cuenta están dañados.", meta: null };
    return { ok: true, error: "", meta };
  }

  /** Asks the account whether an encryption passphrase was already chosen. */
  async function refreshVaultState() {
    if (!session.getUser()) return;
    const res = await readAccountMeta();
    // After an await the user may have signed out: keep whatever is current.
    if (res.ok && session.getUser()) vaultExists = Boolean(res.meta);
    emit();
  }

  /** Restores a previous session; on a remembered computer also the key, then syncs. */
  async function init() {
    await session.restore();
    syncDrafts = Boolean(await Promise.resolve(loadStoredValue(ACCOUNT_SYNC_DRAFTS_KEY)).catch(() => false));
    const user = session.getUser();
    const activeScope = String(getClinicianScope() || "").trim();
    const sessionScope = typeof session.getClinicianScope === "function" ? session.getClinicianScope() : "";
    const boundScope = String(sessionScope || "").trim();
    const scopeAllowed = !boundScope || (Boolean(activeScope) && activeScope === boundScope);
    if (user && user.remember && scopeAllowed) {
      const stored = await keyStore.load(user.uid).catch(() => null);
      if (stored) {
        vaultExists = true;
        unlockedScope = boundScope || activeScope;
        startEngine(user.uid, stored);
      }
    }
    emit();
    if (engine) syncNow();
  }

  /**
   * Reacts to Eloísa login, logout and clinician switches on shared computers:
   *  - Logout (`""`): locks the in-memory key (and signs out non-remembered sessions).
   *  - Clinician switch (scope mismatch): locks immediately so drafts and signature profiles
   *    never cross between clinicians.
   *  - Same remembered clinician returning: restores the key handle transparently.
   * @param {string} nextScope
   */
  async function handleClinicianScope(nextScope) {
    const scope = String(nextScope || "").trim();
    const user = session.getUser();
    if (!scope) {
      const hadKey = Boolean(key || engine || unlockedScope);
      dropKey();
      if (user && !user.remember) {
        vaultExists = null;
        await session.signOut().catch(() => {});
        emit();
        return;
      }
      if (hadKey) emit();
      return;
    }
    if (!user) return;
    const sessionScope = typeof session.getClinicianScope === "function" ? session.getClinicianScope() : "";
    const boundScope = unlockedScope || String(sessionScope || "").trim();
    if (boundScope && boundScope !== scope) {
      lock();
      return;
    }
    if (key) {
      if (!boundScope) {
        unlockedScope = scope;
        if (typeof session.setClinicianScope === "function") {
          await session.setClinicianScope(scope).catch(() => {});
        }
      }
      return;
    }
    if (user.remember) {
      const stored = await keyStore.load(user.uid).catch(() => null);
      if (stored && session.getUser()?.uid === user.uid) {
        vaultExists = true;
        unlockedScope = scope;
        if (!boundScope && typeof session.setClinicianScope === "function") {
          await session.setClinicianScope(scope).catch(() => {});
        }
        startEngine(user.uid, stored);
        emit();
        syncNow();
      }
    }
  }

  /** @param {unknown} raw */
  async function saveConfig(raw) {
    const res = await session.saveConfig(raw);
    if (res.ok && !session.getUser()) dropKey();
    emit();
    return res;
  }

  /** @param {string} email @param {string} password @param {{ remember?: boolean }} [opts] */
  async function signIn(email, password, opts = {}) {
    return await afterSignIn(() => session.signIn(email, password, opts));
  }

  /** @param {{ remember?: boolean }} [opts] */
  async function signInWithGoogle(opts = {}) {
    return await afterSignIn(() => session.signInWithGoogle(opts));
  }

  /**
   * A new sign-in never reuses the previous user's key or vault state.
   * @template {{ ok: boolean }} T
   * @param {() => Promise<T>} attempt
   * @returns {Promise<T>}
   */
  async function afterSignIn(attempt) {
    dropKey();
    vaultExists = null;
    const res = await attempt();
    emit();
    if (res.ok) await refreshVaultState();
    return res;
  }

  /**
   * Unlocks with the encryption passphrase; on a brand-new account it sets it.
   * @param {string} passphrase
   */
  async function unlock(passphrase) {
    const user = session.getUser();
    if (!user) return { ok: false, error: "Inicia sesión primero." };
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const current = await readAccountMeta();
        if (!current.ok) return { ok: false, error: current.error };
        if (current.meta) {
          const derived = await deriveAccountKey(passphrase, {
            salt: current.meta.salt,
            iterations: current.meta.iter,
          });
          if (!(await verifyAccountKey(derived.key, user.uid, current.meta))) {
            vaultExists = true;
            emit();
            return { ok: false, error: "Frase de cifrado incorrecta." };
          }
          return await finishUnlock(user, derived.key);
        }
        const derived = await deriveAccountKey(passphrase);
        const created = await session.request("put", {
          collection: COLLECTION,
          docId: ACCOUNT_META_DOC_ID,
          payload: JSON.stringify(await buildAccountMeta(derived, user.uid)),
          updatedAt: now(),
          ifAbsent: true,
        });
        if (created.ok) return await finishUnlock(user, derived.key);
        // Another computer set the passphrase a moment ago: verify against it instead.
        if (created.code !== "FIREBASE_CONFLICT") {
          return { ok: false, error: created.error || "No se pudo preparar la cuenta." };
        }
      }
      return { ok: false, error: "No se pudo preparar la cuenta. Intenta de nuevo." };
    } catch (err) {
      return { ok: false, error: err instanceof Error && err.message ? err.message : "No se pudo desbloquear." };
    }
  }

  /** @param {{ uid: string, remember: boolean }} user @param {CryptoKey} accountKey */
  async function finishUnlock(user, accountKey) {
    vaultExists = true;
    const activeScope = String(getClinicianScope() || "").trim();
    unlockedScope = activeScope;
    if (activeScope && typeof session.setClinicianScope === "function") {
      await session.setClinicianScope(activeScope).catch(() => {});
    }
    startEngine(user.uid, accountKey);
    if (user.remember) await keyStore.save(user.uid, accountKey).catch(() => {});
    emit();
    syncNow();
    return { ok: true, error: "" };
  }

  /**
   * Explicit opt-in for uploading encrypted pre-consultation drafts to Firebase (`users/<uid>/drafts`).
   * Off by default so clinical text stays strictly local unless the clinician authorizes cloud sync.
   * @param {boolean} enabled
   */
  async function setSyncDrafts(enabled) {
    const next = Boolean(enabled);
    if (syncDrafts === next) return syncDrafts;
    syncDrafts = next;
    await Promise.resolve(saveStoredValue(ACCOUNT_SYNC_DRAFTS_KEY, syncDrafts)).catch(() => {});
    emit();
    return syncDrafts;
  }

  async function signOut() {
    dropKey();
    syncDrafts = false;
    vaultExists = null;
    await session.signOut();
    await keyStore.clear().catch(() => {});
    await removeStoredValue(ACCOUNT_SYNC_STATE_KEY);
    await removeStoredValue(ACCOUNT_SYNC_DRAFTS_KEY);
    emit();
  }

  /** Reconciles with the account now. Resolves with the report; never rejects. */
  async function syncNow() {
    const running = engine;
    if (!running) return { ok: false, error: "La cuenta no está desbloqueada." };
    syncing = true;
    emit();
    const report = await running.syncNow();
    if (engine !== running) return report;
    syncing = false;
    lastSync = report;
    if (!session.getUser()) dropKey();
    emit();
    if (report.pulled?.length) onApplied(report.pulled);
    if (report.conflicts?.length) onConflict(report.conflicts);
    return report;
  }

  /**
   * Cheap periodic pass: notes local edits (works offline) and syncs when something
   * is waiting or every few ticks to pick up changes from other computers.
   */
  async function tick() {
    if (!engine || syncing) return;
    ticks += 1;
    const pending = await engine.scanLocal().catch(() => false);
    if (pending || ticks % FULL_SYNC_EVERY_TICKS === 0) await syncNow();
  }

  return {
    init,
    getStatus,
    subscribe: (/** @type {(status: AccountStatus) => void} */ listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    saveConfig,
    signIn,
    signInWithGoogle,
    unlock,
    lock,
    signOut,
    setSyncDrafts,
    handleClinicianScope,
    matchesClinicianScope,
    refreshVaultState,
    syncNow,
    tick,
    getDraftVault,
    getTasksVault,
  };
}
