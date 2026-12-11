/**
 * Shared device-bound AES-256-GCM credential & volatile session vault primitive.
 *
 * Security invariants (shared across external Rayen portal integrations):
 *  - Mode "local": generates a non-extractable Web Crypto AES-256-GCM key stored in a
 *    dedicated IndexedDB database and persists ONLY `{ v, mode, alg, iv, ct, ...meta }`
 *    ciphertext in local browser storage (never sync storage, never plaintext on disk).
 *  - Mode "session": keeps credentials strictly in RAM-only session storage (wiped on
 *    browser close or Eloísa logout — ideal for shared hospital workstations).
 *  - Active bearer/ticket sessions live strictly in RAM + session storage and are
 *    cleared independently of encrypted local credentials on Eloísa logout.
 */
import { uint8ToBase64, base64ToUint8Array } from "./binary.js";
import { recordDiagnosticEvent } from "./health-status.js";

const KEY_STORE_NAME = "keys";
const KEY_RECORD_ID = "device-aes-gcm-v1";
export const DEVICE_SESSION_EXPIRY_BUFFER_MS = 60_000;

/**
 * @typedef {"local" | "session"} DeviceCredStorageMode
 * @typedef {{
 *   getOrCreateKey: () => Promise<CryptoKey | null>,
 *   getKey: () => Promise<CryptoKey | null>,
 *   clearKey: () => Promise<void>,
 * }} DeviceCryptoKeyStore
 * @typedef {{
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => Promise<unknown> | unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   keyStore?: DeviceCryptoKeyStore | null,
 * }} DeviceVaultStorageDeps
 */

/** @param {string} rawUser */
export function maskUserHint(rawUser) {
  const clean = String(rawUser || "").trim();
  if (!clean) return "";
  if (clean.length <= 3) return `${clean[0]}**`;
  return `${clean.slice(0, 2)}${"*".repeat(Math.min(5, clean.length - 3))}${clean.slice(-1)}`;
}

/**
 * Creates a non-extractable AES-256-GCM CryptoKey store backed by a dedicated IndexedDB DB.
 * @param {string} dbName
 * @returns {DeviceCryptoKeyStore}
 */
export function createIndexedDbKeyStore(dbName) {
  /** @returns {Promise<IDBDatabase | null>} */
  function openDb() {
    if (typeof indexedDB === "undefined" || typeof indexedDB.open !== "function") {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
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
        try {
          db.close();
        } catch {
          /* ignore */
        }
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
        tx.oncomplete = () => {
          db.close();
          resolve(true);
        };
        tx.onerror = () => {
          db.close();
          resolve(false);
        };
      } catch {
        try {
          db.close();
        } catch {
          /* ignore */
        }
        resolve(false);
      }
    });
  }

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
        const req = indexedDB.deleteDatabase(dbName);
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

/** @param {unknown} raw @returns {Record<string, unknown> | null} */
function asObjectRecord(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? /** @type {Record<string, unknown>} */ (raw)
    : null;
}

/**
 * Factory for a domain-specific encrypted device credential & volatile session vault.
 *
 * @template {{ storageMode?: DeviceCredStorageMode }} TCredInput
 * @template TCreds
 * @template TMeta
 * @template TSession
 * @param {{
 *   dbName: string,
 *   credStorageKey: string,
 *   sessionCredKey: string,
 *   sessionTokenKey: string,
 *   prepareSave: (input: TCredInput) =>
 *     | { ok: true, secretPayload: Record<string, unknown>, meta: Record<string, unknown>, sessionRecord: Record<string, unknown> }
 *     | { ok: false, error: string },
 *   parseCredentials: (raw: Record<string, unknown>, storageMode: DeviceCredStorageMode) => TCreds | null,
 *   hasSessionCredentials: (raw: Record<string, unknown>) => boolean,
 *   parseMetadata: (raw: Record<string, unknown> | null, storageMode: DeviceCredStorageMode, hasSaved: boolean) => TMeta,
 *   sanitizeSession: (raw: unknown) => TSession | null,
 * }} config
 * @param {DeviceVaultStorageDeps} [deps]
 */
export function createDeviceCredentialVault(
  config,
  {
    loadStoredValue = async () => undefined,
    saveStoredValue = async () => {},
    removeStoredValue = async () => {},
    loadSessionValue = async () => undefined,
    saveSessionValue = async () => true,
    removeSessionValue = async () => {},
    keyStore = null,
  } = {}
) {
  const keys = keyStore || createIndexedDbKeyStore(config.dbName);
  /** @type {TSession | null} */
  let ramSession = null;

  /**
   * Encrypts and persists credentials (`local` AES-256-GCM or `session` RAM-only).
   * @param {TCredInput} input
   * @returns {Promise<{ ok: boolean, storageMode: DeviceCredStorageMode, error?: string }>}
   */
  async function saveCredentials(input) {
    /** @type {DeviceCredStorageMode} */
    const mode = input?.storageMode === "session" ? "session" : "local";
    const prepared = config.prepareSave(input);
    if (!prepared.ok) {
      return { ok: false, storageMode: mode, error: prepared.error };
    }

    if (mode === "session") {
      await saveSessionValue(config.sessionCredKey, prepared.sessionRecord);
      await removeStoredValue(config.credStorageKey).catch(() => {});
      await keys.clearKey().catch(() => {});
      return { ok: true, storageMode: "session" };
    }

    const key = await keys.getOrCreateKey();
    if (!key) {
      recordDiagnosticEvent("vault", "KEY_INIT_FAILED");
      return {
        ok: false,
        storageMode: "local",
        error: "No se pudo inicializar la clave de cifrado local (Web Crypto / IndexedDB).",
      };
    }
    try {
      const sealed = await encryptPayload(JSON.stringify(prepared.secretPayload), key);
      await saveStoredValue(config.credStorageKey, {
        v: 1,
        mode: "local",
        alg: "AES-256-GCM",
        iv: sealed.iv,
        ct: sealed.ct,
        ...prepared.meta,
      });
      await removeSessionValue(config.sessionCredKey).catch(() => {});
      return { ok: true, storageMode: "local" };
    } catch {
      recordDiagnosticEvent("vault", "ENCRYPT_FAILED");
      return {
        ok: false,
        storageMode: "local",
        error: "No se pudieron cifrar las credenciales en este navegador.",
      };
    }
  }

  /** @returns {Promise<TCreds | null>} */
  async function loadCredentials() {
    const sessionRec = asObjectRecord(
      await loadSessionValue(config.sessionCredKey).catch(() => null)
    );
    if (sessionRec) {
      const parsed = config.parseCredentials(sessionRec, "session");
      if (parsed) return parsed;
    }

    const env = asObjectRecord(await loadStoredValue(config.credStorageKey).catch(() => null));
    if (!env || env.v !== 1 || typeof env.iv !== "string" || typeof env.ct !== "string") {
      return null;
    }
    const key = await keys.getKey();
    if (!key) return null;
    try {
      const plain = asObjectRecord(JSON.parse(await decryptPayload(env.iv, env.ct, key)));
      return plain ? config.parseCredentials(plain, "local") : null;
    } catch {
      recordDiagnosticEvent("vault", "DECRYPT_FAILED");
      return null;
    }
  }

  /** Reads non-secret status metadata without decrypting secrets. @returns {Promise<TMeta>} */
  async function getMetadata() {
    const sessionRec = asObjectRecord(
      await loadSessionValue(config.sessionCredKey).catch(() => null)
    );
    if (sessionRec && config.hasSessionCredentials(sessionRec)) {
      return config.parseMetadata(sessionRec, "session", true);
    }
    const env = asObjectRecord(await loadStoredValue(config.credStorageKey).catch(() => null));
    if (env && env.v === 1 && typeof env.iv === "string" && typeof env.ct === "string") {
      return config.parseMetadata(env, "local", true);
    }
    return config.parseMetadata(null, "local", false);
  }

  /** @param {TSession} session */
  async function saveActiveSession(session) {
    const clean = config.sanitizeSession(session);
    ramSession = clean;
    if (clean) {
      await saveSessionValue(config.sessionTokenKey, clean).catch(() => {});
    } else {
      await removeSessionValue(config.sessionTokenKey).catch(() => {});
    }
  }

  /** @returns {Promise<TSession | null>} */
  async function loadActiveSession() {
    const cached = config.sanitizeSession(ramSession);
    if (cached) return cached;
    ramSession = null;
    const stored = await loadSessionValue(config.sessionTokenKey).catch(() => null);
    const clean = config.sanitizeSession(stored);
    ramSession = clean;
    return clean;
  }

  async function clearActiveSession() {
    ramSession = null;
    await removeSessionValue(config.sessionTokenKey).catch(() => {});
  }

  /** Clears session RAM token and session-only creds (on Eloísa logout); keeps local AES-256 creds. */
  async function clearVolatileSession() {
    ramSession = null;
    await removeSessionValue(config.sessionTokenKey).catch(() => {});
    await removeSessionValue(config.sessionCredKey).catch(() => {});
  }

  /** Deletes ALL stored credentials (local ciphertext, session RAM, and IndexedDB CryptoKey). */
  async function clearAllCredentials() {
    ramSession = null;
    await removeSessionValue(config.sessionTokenKey).catch(() => {});
    await removeSessionValue(config.sessionCredKey).catch(() => {});
    await removeStoredValue(config.credStorageKey).catch(() => {});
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
