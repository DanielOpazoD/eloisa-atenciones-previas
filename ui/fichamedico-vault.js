/**
 * Device-bound AES-256-GCM encrypted credential vault for Rayen Ficha Médico
 * (`fichamedico.rayensalud.cl`).
 *
 * Security invariants:
 *  - Mode "local": generates a non-extractable Web Crypto AES-256-GCM key stored in
 *    a dedicated IndexedDB store and saves ONLY `{ v, iv, ct }` ciphertext in local
 *    browser storage (never sync storage, never plaintext on disk).
 *  - Mode "session": keeps credentials strictly in RAM-only session storage (wiped
 *    automatically on browser close or Eloísa logout — ideal for shared hospital PCs).
 *  - Active 24 h `HSP` session tokens live strictly in RAM / session storage and are
 *    wiped whenever the clinician logs out of Eloísa or switches account.
 */
import { uint8ToBase64, base64ToUint8Array } from "./binary.js";

export const FICHAMEDICO_CRED_STORAGE_KEY = "eloisa_ap_fichamedico_cred_v1";
export const FICHAMEDICO_SESSION_CRED_KEY = "eloisa_ap_fichamedico_session_cred_v1";
export const FICHAMEDICO_SESSION_TOKEN_KEY = "eloisa_ap_fichamedico_session_v1";

const KEY_DB_NAME = "eloisa_ap_fichamedico_key_v1";
const KEY_STORE_NAME = "keys";
const KEY_RECORD_ID = "device-aes-gcm-v1";
const SESSION_EXPIRY_BUFFER_MS = 60_000;

/**
 * @typedef {"local" | "session"} FichaMedicoCredStorageMode
 * @typedef {{
 *   user: string,
 *   password: string,
 *   facilityId: number,
 *   facilityName: string,
 *   roleId: number,
 *   roleName: string,
 *   storageMode: FichaMedicoCredStorageMode,
 * }} FichaMedicoCredentials
 * @typedef {{
 *   hasSavedCredentials: boolean,
 *   storageMode: FichaMedicoCredStorageMode,
 *   userHint: string,
 *   facilityId: number,
 *   facilityName: string,
 *   roleId: number,
 *   roleName: string,
 *   savedAt: number,
 * }} FichaMedicoCredMetadata
 * @typedef {{
 *   token: string,
 *   expirationDate: string,
 *   expiresAtMs: number | null,
 *   facilityId: string,
 *   facilityName: string,
 *   practitionerId: string,
 *   practitionerRoleId: string,
 *   userId: string,
 *   fullName: string,
 *   role: string,
 *   source: "browser" | "credentials",
 * }} FichaMedicoSessionRecord
 * @typedef {{
 *   getOrCreateKey: () => Promise<CryptoKey | null>,
 *   getKey: () => Promise<CryptoKey | null>,
 *   clearKey: () => Promise<void>,
 * }} FichaMedicoKeyStore
 */

/** @param {string} rawUser */
export function maskUserHint(rawUser) {
  const clean = String(rawUser || "").trim();
  if (!clean) return "";
  if (clean.length <= 3) return `${clean[0]}**`;
  return `${clean.slice(0, 2)}${"*".repeat(Math.min(5, clean.length - 3))}${clean.slice(-1)}`;
}

/** @returns {FichaMedicoKeyStore} */
function createIndexedDbKeyStore() {
  /** @returns {Promise<IDBDatabase | null>} */
  function openDb() {
    if (typeof indexedDB === "undefined" || typeof indexedDB.open !== "function") {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(KEY_DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(KEY_STORE_NAME)) {
            db.createObjectStore(KEY_STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /** @returns {Promise<CryptoKey | null>} */
  async function getKey() {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(KEY_STORE_NAME, "readonly");
        const req = tx.objectStore(KEY_STORE_NAME).get(KEY_RECORD_ID);
        req.onsuccess = () => {
          const val = req.result;
          db.close();
          resolve(val && typeof val === "object" ? /** @type {CryptoKey} */ (val) : null);
        };
        req.onerror = () => {
          db.close();
          resolve(null);
        };
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve(null);
      }
    });
  }

  /** @param {CryptoKey} key @returns {Promise<boolean>} */
  async function putKey(key) {
    const db = await openDb();
    if (!db) return false;
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(KEY_STORE_NAME, "readwrite");
        tx.objectStore(KEY_STORE_NAME).put(key, KEY_RECORD_ID);
        tx.oncomplete = () => { db.close(); resolve(true); };
        tx.onerror = () => { db.close(); resolve(false); };
      } catch {
        try { db.close(); } catch { /* ignore */ }
        resolve(false);
      }
    });
  }

  async function getOrCreateKey() {
    const existing = await getKey();
    if (existing) return existing;
    if (typeof crypto === "undefined" || !crypto.subtle) return null;
    try {
      const key = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      const saved = await putKey(key);
      return saved ? key : null;
    } catch {
      return null;
    }
  }

  async function clearKey() {
    if (typeof indexedDB === "undefined" || typeof indexedDB.deleteDatabase !== "function") return;
    await new Promise((resolve) => {
      try {
        const req = indexedDB.deleteDatabase(KEY_DB_NAME);
        req.onsuccess = () => resolve(undefined);
        req.onerror = () => resolve(undefined);
        req.onblocked = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  return { getOrCreateKey, getKey, clearKey };
}

/** @param {unknown} raw @returns {FichaMedicoSessionRecord | null} */
function sanitizeSessionRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const s = /** @type {Record<string, unknown>} */ (raw);
  const token = String(s.token || "").trim();
  const facilityId = String(s.facilityId || "").trim();
  const practitionerId = String(s.practitionerId || "").trim();
  if (!token || !/^\d+$/.test(facilityId) || !/^\d+$/.test(practitionerId)) return null;
  const expiresAtMs =
    typeof s.expiresAtMs === "number" && Number.isFinite(s.expiresAtMs) ? s.expiresAtMs : null;
  if (expiresAtMs != null && expiresAtMs <= Date.now() + SESSION_EXPIRY_BUFFER_MS) return null;
  return {
    token,
    expirationDate: String(s.expirationDate || ""),
    expiresAtMs,
    facilityId,
    facilityName: String(s.facilityName || ""),
    practitionerId,
    practitionerRoleId: String(s.practitionerRoleId || ""),
    userId: String(s.userId || ""),
    fullName: String(s.fullName || ""),
    role: String(s.role || ""),
    source: s.source === "browser" ? "browser" : "credentials",
  };
}

/**
 * @param {{
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => Promise<unknown> | unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   keyStore?: FichaMedicoKeyStore | null,
 * }} [deps]
 */
export function createFichaMedicoVault({
  loadStoredValue = async () => undefined,
  saveStoredValue = async () => {},
  removeStoredValue = async () => {},
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  keyStore = null,
} = {}) {
  const keys = keyStore || createIndexedDbKeyStore();
  /** @type {FichaMedicoSessionRecord | null} */
  let ramSession = null;

  /** @param {string} plainJson @param {CryptoKey} key */
  async function encryptPayload(plainJson, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plainJson);
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    return {
      iv: uint8ToBase64(iv),
      ct: uint8ToBase64(new Uint8Array(cipherBuf)),
    };
  }

  /** @param {string} ivB64 @param {string} ctB64 @param {CryptoKey} key */
  async function decryptPayload(ivB64, ctB64, key) {
    const iv = base64ToUint8Array(ivB64);
    const ct = base64ToUint8Array(ctB64);
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: /** @type {BufferSource} */ (iv) },
      key,
      /** @type {BufferSource} */ (ct)
    );
    return new TextDecoder().decode(plainBuf);
  }

  /**
   * Encrypts and persists credentials (`local` AES-256-GCM or `session` RAM-only).
   * @param {{
   *   user: string,
   *   password: string,
   *   facilityId?: number,
   *   facilityName?: string,
   *   roleId?: number,
   *   roleName?: string,
   *   storageMode?: FichaMedicoCredStorageMode,
   * }} input
   * @returns {Promise<{ ok: boolean, storageMode: FichaMedicoCredStorageMode, error?: string }>}
   */
  async function saveCredentials({
    user,
    password,
    facilityId = 0,
    facilityName = "",
    roleId = 0,
    roleName = "",
    storageMode = "local",
  }) {
    const cleanUser = String(user || "").trim();
    const cleanPass = String(password || "");
    if (!cleanUser || !cleanPass) {
      return { ok: false, storageMode, error: "Usuario y contraseña requeridos." };
    }
    const mode = storageMode === "session" ? "session" : "local";
    const metaBase = {
      userHint: maskUserHint(cleanUser),
      facilityId: Number(facilityId) || 0,
      facilityName: String(facilityName || "").trim(),
      roleId: Number(roleId) || 0,
      roleName: String(roleName || "").trim(),
      savedAt: Date.now(),
    };

    if (mode === "session") {
      await saveSessionValue(FICHAMEDICO_SESSION_CRED_KEY, {
        v: 1,
        mode: "session",
        user: cleanUser,
        password: cleanPass,
        ...metaBase,
      });
      await removeStoredValue(FICHAMEDICO_CRED_STORAGE_KEY).catch(() => {});
      await keys.clearKey().catch(() => {});
      return { ok: true, storageMode: "session" };
    }

    const key = await keys.getOrCreateKey();
    if (!key) {
      return {
        ok: false,
        storageMode: "local",
        error: "No se pudo inicializar la clave de cifrado local (Web Crypto / IndexedDB).",
      };
    }
    try {
      const sealed = await encryptPayload(
        JSON.stringify({
          user: cleanUser,
          password: cleanPass,
          facilityId: metaBase.facilityId,
          facilityName: metaBase.facilityName,
          roleId: metaBase.roleId,
          roleName: metaBase.roleName,
        }),
        key
      );
      await saveStoredValue(FICHAMEDICO_CRED_STORAGE_KEY, {
        v: 1,
        mode: "local",
        iv: sealed.iv,
        ct: sealed.ct,
        ...metaBase,
      });
      await removeSessionValue(FICHAMEDICO_SESSION_CRED_KEY).catch(() => {});
      return { ok: true, storageMode: "local" };
    } catch {
      return {
        ok: false,
        storageMode: "local",
        error: "No se pudieron cifrar las credenciales en este navegador.",
      };
    }
  }

  /** @returns {Promise<FichaMedicoCredentials | null>} */
  async function loadCredentials() {
    const sessionRaw = await loadSessionValue(FICHAMEDICO_SESSION_CRED_KEY).catch(() => null);
    if (sessionRaw && typeof sessionRaw === "object") {
      const rec = /** @type {Record<string, unknown>} */ (sessionRaw);
      if (typeof rec.user === "string" && rec.user && typeof rec.password === "string" && rec.password) {
        return {
          user: rec.user,
          password: rec.password,
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          roleId: Number(rec.roleId) || 0,
          roleName: String(rec.roleName || ""),
          storageMode: "session",
        };
      }
    }

    const localRaw = await loadStoredValue(FICHAMEDICO_CRED_STORAGE_KEY).catch(() => null);
    if (!localRaw || typeof localRaw !== "object") return null;
    const env = /** @type {Record<string, unknown>} */ (localRaw);
    if (env.v !== 1 || typeof env.iv !== "string" || typeof env.ct !== "string") return null;
    const key = await keys.getKey();
    if (!key) return null;
    try {
      const parsed = JSON.parse(await decryptPayload(env.iv, env.ct, key));
      if (!parsed || typeof parsed !== "object" || !parsed.user || !parsed.password) return null;
      return {
        user: String(parsed.user),
        password: String(parsed.password),
        facilityId: Number(parsed.facilityId) || 0,
        facilityName: String(parsed.facilityName || ""),
        roleId: Number(parsed.roleId) || 0,
        roleName: String(parsed.roleName || ""),
        storageMode: "local",
      };
    } catch {
      return null;
    }
  }

  /** Reads non-secret status metadata without decrypting the password. @returns {Promise<FichaMedicoCredMetadata>} */
  async function getMetadata() {
    const sessionRaw = await loadSessionValue(FICHAMEDICO_SESSION_CRED_KEY).catch(() => null);
    if (sessionRaw && typeof sessionRaw === "object") {
      const rec = /** @type {Record<string, unknown>} */ (sessionRaw);
      if (rec.user && rec.password) {
        return {
          hasSavedCredentials: true,
          storageMode: "session",
          userHint: String(rec.userHint || maskUserHint(String(rec.user))),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          roleId: Number(rec.roleId) || 0,
          roleName: String(rec.roleName || ""),
          savedAt: Number(rec.savedAt) || 0,
        };
      }
    }
    const localRaw = await loadStoredValue(FICHAMEDICO_CRED_STORAGE_KEY).catch(() => null);
    if (localRaw && typeof localRaw === "object") {
      const env = /** @type {Record<string, unknown>} */ (localRaw);
      if (env.v === 1 && typeof env.iv === "string" && typeof env.ct === "string") {
        return {
          hasSavedCredentials: true,
          storageMode: "local",
          userHint: String(env.userHint || ""),
          facilityId: Number(env.facilityId) || 0,
          facilityName: String(env.facilityName || ""),
          roleId: Number(env.roleId) || 0,
          roleName: String(env.roleName || ""),
          savedAt: Number(env.savedAt) || 0,
        };
      }
    }
    return {
      hasSavedCredentials: false,
      storageMode: "local",
      userHint: "",
      facilityId: 0,
      facilityName: "",
      roleId: 0,
      roleName: "",
      savedAt: 0,
    };
  }

  /** @param {FichaMedicoSessionRecord} session */
  async function saveActiveSession(session) {
    const clean = sanitizeSessionRecord(session);
    ramSession = clean;
    if (clean) {
      await saveSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY, clean).catch(() => {});
    } else {
      await removeSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY).catch(() => {});
    }
  }

  /** @returns {Promise<FichaMedicoSessionRecord | null>} */
  async function loadActiveSession() {
    const cached = sanitizeSessionRecord(ramSession);
    if (cached) return cached;
    ramSession = null;
    const stored = await loadSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY).catch(() => null);
    const clean = sanitizeSessionRecord(stored);
    ramSession = clean;
    return clean;
  }

  async function clearActiveSession() {
    ramSession = null;
    await removeSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY).catch(() => {});
  }

  /** Clears session RAM token and session-only creds (on Eloísa logout); keeps local AES-256 creds. */
  async function clearVolatileSession() {
    ramSession = null;
    await removeSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY).catch(() => {});
    await removeSessionValue(FICHAMEDICO_SESSION_CRED_KEY).catch(() => {});
  }

  /** Deletes ALL stored credentials (local ciphertext, session RAM, and IndexedDB CryptoKey). */
  async function clearAllCredentials() {
    ramSession = null;
    await removeSessionValue(FICHAMEDICO_SESSION_TOKEN_KEY).catch(() => {});
    await removeSessionValue(FICHAMEDICO_SESSION_CRED_KEY).catch(() => {});
    await removeStoredValue(FICHAMEDICO_CRED_STORAGE_KEY).catch(() => {});
    await keys.clearKey().catch(() => {});
  }

  return {
    saveCredentials,
    loadCredentials,
    getMetadata,
    saveActiveSession,
    loadActiveSession,
    clearActiveSession,
    clearVolatileSession,
    clearAllCredentials,
  };
}
