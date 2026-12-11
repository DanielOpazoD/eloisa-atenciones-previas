/**
 * Device-bound AES-256-GCM encrypted credential vault for Rayen Urgencias
 * (`urgencia.saludenred.cl` / `api.saludenred.cl`).
 *
 * Security invariants:
 *  - Mode "local": generates a non-extractable Web Crypto AES-256-GCM key stored in
 *    a dedicated IndexedDB store and saves ONLY `{ v, iv, ct }` ciphertext in local
 *    browser storage (never sync storage, never plaintext on disk).
 *  - Mode "session": keeps credentials strictly in RAM-only session storage (wiped
 *    automatically on browser close or Eloísa logout — ideal for shared hospital PCs).
 *  - Active `SDX-TICKET` tokens live strictly in RAM / session storage and are wiped
 *    whenever the clinician logs out of Eloísa or switches account.
 */
import { uint8ToBase64, base64ToUint8Array } from "./binary.js";
import { maskUserHint } from "./fichamedico-vault.js";
import { DEFAULT_URGENCIA_DOMAIN } from "../lib/clinical/urgencia.js";

export const URGENCIA_CRED_STORAGE_KEY = "eloisa_ap_urgencia_cred_v1";
export const URGENCIA_SESSION_CRED_KEY = "eloisa_ap_urgencia_session_cred_v1";
export const URGENCIA_SESSION_TOKEN_KEY = "eloisa_ap_urgencia_session_v1";

const KEY_DB_NAME = "eloisa_ap_urgencia_key_v1";
const KEY_STORE_NAME = "keys";
const KEY_RECORD_ID = "device-aes-gcm-v1";
const SESSION_EXPIRY_BUFFER_MS = 60_000;

/**
 * @typedef {"local" | "session"} UrgenciaCredStorageMode
 * @typedef {{
 *   domain: string,
 *   username: string,
 *   password: string,
 *   facilityId: number,
 *   facilityName: string,
 *   professionTypeId: number,
 *   profileId: number,
 *   roleName: string,
 *   storageMode: UrgenciaCredStorageMode,
 * }} UrgenciaCredentials
 * @typedef {{
 *   hasSavedCredentials: boolean,
 *   storageMode: UrgenciaCredStorageMode,
 *   domain: string,
 *   userHint: string,
 *   facilityId: number,
 *   facilityName: string,
 *   professionTypeId: number,
 *   roleName: string,
 *   savedAt: number,
 * }} UrgenciaCredMetadata
 * @typedef {{
 *   token: string,
 *   facilityId: string,
 *   facilityName: string,
 *   staffId: string,
 *   profileId: string,
 *   professionTypeId: string,
 *   roleName: string,
 *   username: string,
 *   domain: string,
 *   expiresAtMs: number,
 * }} UrgenciaSessionRecord
 * @typedef {{
 *   getOrCreateKey: () => Promise<CryptoKey | null>,
 *   getKey: () => Promise<CryptoKey | null>,
 *   clearKey: () => Promise<void>,
 * }} UrgenciaKeyStore
 */

/** @returns {UrgenciaKeyStore} */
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

  /** @returns {Promise<CryptoKey | null>} */
  async function getOrCreateKey() {
    const existing = await getKey();
    if (existing) return existing;
    if (typeof crypto === "undefined" || !crypto.subtle?.generateKey) return null;
    try {
      const key = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      const db = await openDb();
      if (!db) return null;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(KEY_STORE_NAME, "readwrite");
        tx.objectStore(KEY_STORE_NAME).put(key, KEY_RECORD_ID);
        tx.oncomplete = () => {
          db.close();
          resolve(undefined);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error || new Error("IDB key save failed"));
        };
      });
      return key;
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

/** @param {unknown} raw @returns {UrgenciaSessionRecord | null} */
function sanitizeSessionRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const s = /** @type {Record<string, unknown>} */ (raw);
  const token = String(s.token || "").trim();
  const facilityId = String(s.facilityId || "").trim();
  const staffId = String(s.staffId || "").trim();
  if (!token || !/^[1-9]\d*$/.test(facilityId) || !/^[1-9]\d*$/.test(staffId)) return null;
  const expiresAtMs =
    typeof s.expiresAtMs === "number" && Number.isFinite(s.expiresAtMs) ? s.expiresAtMs : 0;
  if (expiresAtMs > 0 && expiresAtMs <= Date.now() + SESSION_EXPIRY_BUFFER_MS) return null;
  return {
    token,
    facilityId,
    facilityName: String(s.facilityName || ""),
    staffId,
    profileId: String(s.profileId || ""),
    professionTypeId: String(s.professionTypeId || ""),
    roleName: String(s.roleName || ""),
    username: String(s.username || ""),
    domain: String(s.domain || DEFAULT_URGENCIA_DOMAIN),
    expiresAtMs,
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
 *   keyStore?: UrgenciaKeyStore | null,
 * }} [deps]
 */
export function createUrgenciaVault({
  loadStoredValue = async () => undefined,
  saveStoredValue = async () => {},
  removeStoredValue = async () => {},
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  keyStore = null,
} = {}) {
  const keys = keyStore || createIndexedDbKeyStore();
  /** @type {UrgenciaSessionRecord | null} */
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
   * Encrypts and persists Urgencias credentials (`local` AES-256-GCM or `session` RAM-only).
   * @param {{
   *   domain?: string,
   *   username: string,
   *   password: string,
   *   facilityId?: number,
   *   facilityName?: string,
   *   professionTypeId?: number,
   *   profileId?: number,
   *   roleName?: string,
   *   storageMode?: UrgenciaCredStorageMode,
   * }} input
   * @returns {Promise<{ ok: boolean, storageMode: UrgenciaCredStorageMode, error?: string }>}
   */
  async function saveCredentials({
    domain = DEFAULT_URGENCIA_DOMAIN,
    username,
    password,
    facilityId = 0,
    facilityName = "",
    professionTypeId = 0,
    profileId = 0,
    roleName = "",
    storageMode = "local",
  }) {
    const cleanDomain = String(domain || DEFAULT_URGENCIA_DOMAIN).trim();
    const cleanUser = String(username || "").trim();
    const cleanPass = String(password || "");
    if (!cleanUser || !cleanPass || !cleanDomain) {
      return { ok: false, storageMode, error: "Dominio, usuario y contraseña requeridos." };
    }
    const mode = storageMode === "session" ? "session" : "local";
    const metaBase = {
      domain: cleanDomain,
      userHint: maskUserHint(cleanUser),
      facilityId: Number(facilityId) || 0,
      facilityName: String(facilityName || "").trim(),
      professionTypeId: Number(professionTypeId) || 0,
      profileId: Number(profileId) || 0,
      roleName: String(roleName || "").trim(),
      savedAt: Date.now(),
    };

    if (mode === "session") {
      await saveSessionValue(URGENCIA_SESSION_CRED_KEY, {
        v: 1,
        mode: "session",
        username: cleanUser,
        password: cleanPass,
        ...metaBase,
      });
      await removeStoredValue(URGENCIA_CRED_STORAGE_KEY).catch(() => {});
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
          domain: cleanDomain,
          username: cleanUser,
          password: cleanPass,
          facilityId: metaBase.facilityId,
          facilityName: metaBase.facilityName,
          professionTypeId: metaBase.professionTypeId,
          profileId: metaBase.profileId,
          roleName: metaBase.roleName,
        }),
        key
      );
      await saveStoredValue(URGENCIA_CRED_STORAGE_KEY, {
        v: 1,
        alg: "AES-256-GCM",
        iv: sealed.iv,
        ct: sealed.ct,
        ...metaBase,
      });
      await removeSessionValue(URGENCIA_SESSION_CRED_KEY).catch(() => {});
      return { ok: true, storageMode: "local" };
    } catch {
      return {
        ok: false,
        storageMode: "local",
        error: "No se pudieron cifrar las credenciales en este navegador.",
      };
    }
  }

  /** @returns {Promise<UrgenciaCredentials | null>} */
  async function loadCredentials() {
    const sessionRaw = await loadSessionValue(URGENCIA_SESSION_CRED_KEY).catch(() => null);
    if (sessionRaw && typeof sessionRaw === "object") {
      const rec = /** @type {Record<string, unknown>} */ (sessionRaw);
      if (rec.username && rec.password) {
        return {
          domain: String(rec.domain || DEFAULT_URGENCIA_DOMAIN),
          username: String(rec.username),
          password: String(rec.password),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          professionTypeId: Number(rec.professionTypeId) || 0,
          profileId: Number(rec.profileId) || 0,
          roleName: String(rec.roleName || ""),
          storageMode: "session",
        };
      }
    }

    const localRaw = await loadStoredValue(URGENCIA_CRED_STORAGE_KEY).catch(() => null);
    if (!localRaw || typeof localRaw !== "object") return null;
    const env = /** @type {Record<string, unknown>} */ (localRaw);
    if (env.v !== 1 || typeof env.iv !== "string" || typeof env.ct !== "string") return null;
    const key = await keys.getKey();
    if (!key) return null;
    try {
      const parsed = JSON.parse(await decryptPayload(env.iv, env.ct, key));
      if (!parsed || typeof parsed !== "object" || !parsed.username || !parsed.password) return null;
      return {
        domain: String(parsed.domain || DEFAULT_URGENCIA_DOMAIN),
        username: String(parsed.username),
        password: String(parsed.password),
        facilityId: Number(parsed.facilityId) || 0,
        facilityName: String(parsed.facilityName || ""),
        professionTypeId: Number(parsed.professionTypeId) || 0,
        profileId: Number(parsed.profileId) || 0,
        roleName: String(parsed.roleName || ""),
        storageMode: "local",
      };
    } catch {
      return null;
    }
  }

  /** Reads non-secret metadata without decrypting password. @returns {Promise<UrgenciaCredMetadata>} */
  async function getMetadata() {
    const sessionRaw = await loadSessionValue(URGENCIA_SESSION_CRED_KEY).catch(() => null);
    if (sessionRaw && typeof sessionRaw === "object") {
      const rec = /** @type {Record<string, unknown>} */ (sessionRaw);
      if (rec.username && rec.password) {
        return {
          hasSavedCredentials: true,
          storageMode: "session",
          domain: String(rec.domain || DEFAULT_URGENCIA_DOMAIN),
          userHint: String(rec.userHint || maskUserHint(String(rec.username))),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          professionTypeId: Number(rec.professionTypeId) || 0,
          roleName: String(rec.roleName || ""),
          savedAt: Number(rec.savedAt) || 0,
        };
      }
    }
    const localRaw = await loadStoredValue(URGENCIA_CRED_STORAGE_KEY).catch(() => null);
    if (localRaw && typeof localRaw === "object") {
      const env = /** @type {Record<string, unknown>} */ (localRaw);
      if (env.v === 1 && typeof env.iv === "string" && typeof env.ct === "string") {
        return {
          hasSavedCredentials: true,
          storageMode: "local",
          domain: String(env.domain || DEFAULT_URGENCIA_DOMAIN),
          userHint: String(env.userHint || ""),
          facilityId: Number(env.facilityId) || 0,
          facilityName: String(env.facilityName || ""),
          professionTypeId: Number(env.professionTypeId) || 0,
          roleName: String(env.roleName || ""),
          savedAt: Number(env.savedAt) || 0,
        };
      }
    }
    return {
      hasSavedCredentials: false,
      storageMode: "local",
      domain: DEFAULT_URGENCIA_DOMAIN,
      userHint: "",
      facilityId: 0,
      facilityName: "",
      professionTypeId: 0,
      roleName: "",
      savedAt: 0,
    };
  }

  /** @param {UrgenciaSessionRecord} session */
  async function saveActiveSession(session) {
    const clean = sanitizeSessionRecord(session);
    ramSession = clean;
    if (clean) {
      await saveSessionValue(URGENCIA_SESSION_TOKEN_KEY, clean).catch(() => {});
    } else {
      await removeSessionValue(URGENCIA_SESSION_TOKEN_KEY).catch(() => {});
    }
  }

  /** @returns {Promise<UrgenciaSessionRecord | null>} */
  async function loadActiveSession() {
    const cached = sanitizeSessionRecord(ramSession);
    if (cached) return cached;
    ramSession = null;
    const stored = await loadSessionValue(URGENCIA_SESSION_TOKEN_KEY).catch(() => null);
    const clean = sanitizeSessionRecord(stored);
    ramSession = clean;
    return clean;
  }

  async function clearActiveSession() {
    ramSession = null;
    await removeSessionValue(URGENCIA_SESSION_TOKEN_KEY).catch(() => {});
  }

  /** Clears RAM token & session-only creds on Eloísa logout; keeps local AES-256 creds. */
  async function clearVolatileSession() {
    ramSession = null;
    await removeSessionValue(URGENCIA_SESSION_TOKEN_KEY).catch(() => {});
    await removeSessionValue(URGENCIA_SESSION_CRED_KEY).catch(() => {});
  }

  /** Deletes ALL stored credentials (local ciphertext, session RAM, and IndexedDB CryptoKey). */
  async function clearAllCredentials() {
    ramSession = null;
    await removeSessionValue(URGENCIA_SESSION_TOKEN_KEY).catch(() => {});
    await removeSessionValue(URGENCIA_SESSION_CRED_KEY).catch(() => {});
    await removeStoredValue(URGENCIA_CRED_STORAGE_KEY).catch(() => {});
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
