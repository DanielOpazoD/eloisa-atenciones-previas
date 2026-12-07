/**
 * Local-only AES-GCM 256 encrypted delta-vault (`IndexedDB` + Web Crypto) for
 * immutable closed clinical encounters (`Estado === 2`).
 *
 * Security & privacy invariants:
 *  - 100 % on-device: never touches external servers, cloud DBs, or browser sync storage.
 *  - Non-extractable 256-bit AES-GCM `CryptoKey` stored only as an IndexedDB key handle.
 *  - Random 96-bit IV per record + clinician-bound Additional Authenticated Data (AAD):
 *    `eloisa-ap-v1|<nodeId>:<fnpId>|<attId>|<fingerprint>`.
 *  - Stores ONLY proven closed encounters (never open encounters or scheduled-only rows).
 *  - Automatically invalidates on post-close amendments/observations (fingerprint mismatch),
 *    expires records after 72 h, caps total stored encounters via LRU (max 250), and wipes
 *    the entire database immediately on logout or clinician switch.
 *  - Zero direct extension API calls; 100 % unit-testable in Node 22 with real Web Crypto.
 */

import Contracts from "../lib/clinical/contracts.js";

export const VAULT_DB_NAME = Contracts.VAULT_DB_NAME;
export const VAULT_SCHEMA_VERSION = 1;
export const VAULT_TTL_MS = 72 * 60 * 60 * 1000;
export const VAULT_MAX_ENTRIES = 250;
export const RECENT_UNVERIFIED_GUARD_MS = 24 * 60 * 60 * 1000;

const STORE_KEYS = "keys";
const STORE_ENCOUNTERS = "encounters";
const MASTER_KEY_ID = "master";
const SCOPE_META_ID = "scope";

/**
 * Computes a stable clinician isolation token (`<nodeId>:<fnpId>`) used as AES-GCM AAD.
 * @param {any} session
 * @returns {string}
 */
export function computeClinicianScope(session) {
  if (!session || !session.loggedIn) return "";
  const nodeId = Number(session.nodeId || 0);
  const fnpId = Number(session.fnpId || 0);
  if (!(nodeId > 0) || !(fnpId > 0)) return "";
  return `${nodeId}:${fnpId}`;
}

/**
 * Computes a deterministic header fingerprint for an encounter that remains stable between
 * list load and detail merge, yet changes immediately on post-close amendments or notes.
 * @param {any} att
 * @returns {string}
 */
export function computeEncounterFingerprint(att) {
  if (!att || !(Number(att.id) > 0)) return "";
  const id = Number(att.id);
  const fecha = String(att.fechaRaw || "").trim();
  const enmendada = att.flags?.enmendada ? 1 : 0;
  const enmCount = Array.isArray(att.enmendaciones) ? att.enmendaciones.length : 0;
  const postFecha = String(att.fechaPostCierre || "").trim();
  return `${id}|${fecha}|e${enmendada}:${enmCount}|p${postFecha}`;
}

/**
 * Returns true ONLY for immutable closed clinical encounters safe to cache locally.
 * Strictly excludes open encounters, scheduled-only appointments, integrations, vaccines,
 * and recent (< 24 h) encounters whose closed state has not yet been confirmed by Rayen.
 * @param {any} att
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isEligibleForVault(att, nowMs = Date.now()) {
  if (!att || !(Number(att.id) > 0)) return false;
  if (att.isScheduledOnly) return false;
  if (att.flags?.abierta || att.flags?.esIntegracion || att.flags?.esVacuna) return false;

  const estado = Number(att.estadoAtencion || 0);
  const citaEstado = Number(att.idEstadoPacienteCita || 0);
  if (estado === 1 || citaEstado === 4) return false;
  if (estado === 2 || citaEstado === 5) return true;

  // Older historical encounters from HistorialAtencion may omit EstadoAtencion (0)
  if (estado === 0 && Number(att.fechaTs) > 0) {
    return nowMs - Number(att.fechaTs) > RECENT_UNVERIFIED_GUARD_MS;
  }
  return false;
}

/**
 * Deletes the IndexedDB vault database cleanly without throwing.
 * @param {IDBFactory | null | undefined} [idb]
 * @returns {Promise<boolean>}
 */
export function deleteVaultDatabase(
  idb = typeof indexedDB !== "undefined" ? indexedDB : null
) {
  if (!idb || typeof idb.deleteDatabase !== "function") {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    try {
      const req = idb.deleteDatabase(VAULT_DB_NAME);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      req.onblocked = () => resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/** Longest the panel waits for the vault database to open before working without it. */
export const VAULT_OPEN_TIMEOUT_MS = 1500;

/**
 * Creates a browser IndexedDB backend for `VAULT_DB_NAME`.
 * @param {IDBFactory | null | undefined} idb
 * @param {{ openTimeoutMs?: number }} [options]
 */
export function createIndexedDbVaultBackend(idb, { openTimeoutMs = VAULT_OPEN_TIMEOUT_MS } = {}) {
  /** @type {Promise<IDBDatabase | null> | null} */
  let dbPromise = null;
  /** @type {IDBDatabase | null} */
  let openDb = null;

  function getDb() {
    if (!idb || typeof idb.open !== "function") return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      let settled = false;
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null;
      /** @param {IDBDatabase | null} db */
      const settle = (db) => {
        if (timer != null) clearTimeout(timer);
        timer = null;
        if (settled) return false;
        settled = true;
        resolve(db);
        return true;
      };
      try {
        const req = idb.open(VAULT_DB_NAME, VAULT_SCHEMA_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_KEYS)) {
            db.createObjectStore(STORE_KEYS, { keyPath: "id" });
          }
          if (!db.objectStoreNames.contains(STORE_ENCOUNTERS)) {
            const store = db.createObjectStore(STORE_ENCOUNTERS, { keyPath: "attId" });
            store.createIndex("bySavedAt", "savedAt", { unique: false });
          }
        };
        req.onsuccess = () => {
          openDb = req.result;
          openDb.onversionchange = () => {
            try {
              openDb?.close();
            } catch {
              // Ignore close errors
            }
            openDb = null;
            dbPromise = null;
          };
          // A handle that arrives after the timeout revives the vault for later calls.
          if (!settle(openDb)) dbPromise = Promise.resolve(openDb);
        };
        req.onerror = () => {
          dbPromise = null;
          settle(null);
        };
        // The vault is only a cache: a blocked or hung open (locked profile, another
        // panel mid-upgrade) must not stall the first list load. Callers get `null`
        // right away from here on, until the pending request completes.
        timer = setTimeout(() => {
          timer = null;
          settle(null);
        }, openTimeoutMs);
      } catch {
        dbPromise = null;
        settle(null);
      }
    });
    return dbPromise;
  }

  function runTx(storeName, mode, op) {
    return getDb().then((db) => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, mode);
          const store = tx.objectStore(storeName);
          const req = op(store);
          req.onsuccess = () => resolve(req.result ?? null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    });
  }

  return {
    async getKey(id) {
      const row = await runTx(STORE_KEYS, "readonly", (s) => s.get(id));
      return row ? row.value : null;
    },
    async putKey(id, value) {
      await runTx(STORE_KEYS, "readwrite", (s) => s.put({ id, value }));
    },
    async getEncounter(attId) {
      return await runTx(STORE_ENCOUNTERS, "readonly", (s) => s.get(attId));
    },
    async putEncounter(record) {
      await runTx(STORE_ENCOUNTERS, "readwrite", (s) => s.put(record));
    },
    async deleteEncounter(attId) {
      await runTx(STORE_ENCOUNTERS, "readwrite", (s) => s.delete(attId));
    },
    async listEncounterMeta() {
      const db = await getDb();
      if (!db) return [];
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_ENCOUNTERS, "readonly");
          const store = tx.objectStore(STORE_ENCOUNTERS);
          const out = [];
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) {
              resolve(out);
              return;
            }
            const v = cursor.value;
            out.push({ attId: Number(v.attId), savedAt: Number(v.savedAt || 0) });
            cursor.continue();
          };
          req.onerror = () => resolve(out);
        } catch {
          resolve([]);
        }
      });
    },
    async purge() {
      if (openDb) {
        try {
          openDb.close();
        } catch {
          // Ignore close errors
        }
        openDb = null;
      }
      dbPromise = null;
      await deleteVaultDatabase(idb);
    },
  };
}

/**
 * @param {{
 *   cryptoApi?: Crypto | null,
 *   idb?: IDBFactory | null,
 *   backend?: any,
 *   now?: () => number,
 *   ttlMs?: number,
 *   maxEntries?: number,
 * }} [opts]
 */
export function createEncryptedVault({
  cryptoApi = typeof globalThis !== "undefined" ? globalThis.crypto : null,
  idb = typeof indexedDB !== "undefined" ? indexedDB : null,
  backend = null,
  now = () => Date.now(),
  ttlMs = VAULT_TTL_MS,
  maxEntries = VAULT_MAX_ENTRIES,
} = {}) {
  const storeBackend = backend || createIndexedDbVaultBackend(idb);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  /** @type {CryptoKey | null} */
  let cachedMasterKey = null;
  /** @type {Promise<CryptoKey | null> | null} */
  let masterKeyPromise = null;
  let lastVerifiedScope = "";
  /** @type {Map<number, Promise<any>>} */
  const writeChains = new Map();

  function enqueueWrite(attId, task) {
    const prev = writeChains.get(attId) || Promise.resolve();
    const next = prev.then(task, task);
    writeChains.set(attId, next);
    next.finally(() => {
      if (writeChains.get(attId) === next) writeChains.delete(attId);
    });
    return next;
  }

  function isCryptoAvailable() {
    return Boolean(
      cryptoApi &&
        cryptoApi.subtle &&
        typeof cryptoApi.subtle.generateKey === "function" &&
        typeof cryptoApi.subtle.encrypt === "function" &&
        typeof cryptoApi.subtle.decrypt === "function" &&
        typeof cryptoApi.getRandomValues === "function"
    );
  }

  async function getOrCreateMasterKey() {
    if (!cryptoApi || !isCryptoAvailable()) return null;
    const cryptoRef = cryptoApi;
    if (cachedMasterKey) return cachedMasterKey;
    if (masterKeyPromise) return masterKeyPromise;

    masterKeyPromise = (async () => {
      try {
        const existing = await storeBackend.getKey(MASTER_KEY_ID);
        if (existing) {
          cachedMasterKey = existing;
          return existing;
        }
        const generated = await cryptoRef.subtle.generateKey(
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"]
        );
        await storeBackend.putKey(MASTER_KEY_ID, generated);
        cachedMasterKey = generated;
        return generated;
      } catch {
        return null;
      } finally {
        masterKeyPromise = null;
      }
    })();

    return masterKeyPromise;
  }

  function buildAad(scope, attId, fingerprint) {
    return encoder.encode(`eloisa-ap-v1|${scope}|${attId}|${fingerprint}`);
  }

  /**
   * Ensures the on-disk vault belongs to the currently authenticated clinician.
   * If a different clinician signs in without an explicit prior logout, purges immediately.
   * @param {any} session
   * @returns {Promise<boolean>}
   */
  async function ensureClinicianScope(session) {
    const scope = computeClinicianScope(session);
    if (!scope) return false;
    if (lastVerifiedScope === scope) return true;
    try {
      const storedScope = await storeBackend.getKey(SCOPE_META_ID);
      if (storedScope && storedScope !== scope) {
        await purge();
      }
      await storeBackend.putKey(SCOPE_META_ID, scope);
      // Only trust the scope once it is really on disk. If the database was
      // unavailable, a later call must repeat the foreign-clinician purge check.
      if ((await storeBackend.getKey(SCOPE_META_ID)) !== scope) return false;
      lastVerifiedScope = scope;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Decrypts and validates a closed encounter from the local encrypted vault.
   * Returns `null` on miss, open encounter, TTL expiration, amendment change, or AAD failure.
   * @param {any} session
   * @param {any} att
   * @returns {Promise<{ detail: any, fullAttention: any, idUsuario: number, savedAt: number } | null>}
   */
  async function getClosedEncounter(session, att) {
    if (!isCryptoAvailable()) return null;
    const scope = computeClinicianScope(session);
    const nowMs = now();
    if (!scope || !isEligibleForVault(att, nowMs)) return null;

    const attId = Number(att.id);
    const fingerprint = computeEncounterFingerprint(att);
    if (!fingerprint) return null;

    try {
      const rec = await storeBackend.getEncounter(attId);
      if (!rec || !rec.ciphertext || !rec.iv) return null;

      if (!rec.savedAt || nowMs - Number(rec.savedAt) > ttlMs) {
        await storeBackend.deleteEncounter(attId).catch(() => {});
        return null;
      }
      if (rec.fingerprint !== fingerprint) {
        await storeBackend.deleteEncounter(attId).catch(() => {});
        return null;
      }

      const key = await getOrCreateMasterKey();
      if (!key || !cryptoApi) return null;

      const ivBytes = rec.iv instanceof Uint8Array ? rec.iv : new Uint8Array(rec.iv);
      const cipherBytes =
        rec.ciphertext instanceof Uint8Array
          ? rec.ciphertext
          : new Uint8Array(rec.ciphertext);

      const plainBuffer = await cryptoApi.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: ivBytes,
          additionalData: buildAad(scope, attId, fingerprint),
        },
        key,
        cipherBytes
      );

      const parsed = JSON.parse(decoder.decode(new Uint8Array(plainBuffer)));
      if (!parsed || typeof parsed !== "object") return null;

      return {
        detail: parsed.detail ?? null,
        fullAttention: parsed.fullAttention ?? null,
        idUsuario: Number(parsed.idUsuario || 0),
        savedAt: Number(rec.savedAt || 0),
      };
    } catch {
      // Decryption / AAD mismatch / corrupted record -> fail soft cleanly
      return null;
    }
  }

  async function enforceMaxEntries() {
    if (!(maxEntries > 0)) return;
    try {
      const list = await storeBackend.listEncounterMeta();
      if (!Array.isArray(list) || list.length <= maxEntries) return;
      list.sort((a, b) => Number(a.savedAt || 0) - Number(b.savedAt || 0));
      const excess = list.length - maxEntries;
      for (let i = 0; i < excess; i += 1) {
        await storeBackend.deleteEncounter(list[i].attId).catch(() => {});
      }
    } catch {
      // Non-critical maintenance
    }
  }

  /**
   * Encrypts and stores a proven closed encounter locally, merging cleanly with any
   * previously cached slice (e.g. combining `fullAttention` + `detail`) and enforcing LRU cap.
   * @param {any} session
   * @param {any} att
   * @param {{ detail?: any, fullAttention?: any, idUsuario?: number }} payload
   * @returns {Promise<boolean>}
   */
  async function putClosedEncounter(session, att, payload) {
    if (!isCryptoAvailable()) return false;
    const scope = computeClinicianScope(session);
    const nowMs = now();
    if (!scope || !isEligibleForVault(att, nowMs)) return false;
    if (!payload || (!payload.detail && !payload.fullAttention)) return false;

    const attId = Number(att.id);
    const fingerprint = computeEncounterFingerprint(att);
    if (!fingerprint) return false;

    return enqueueWrite(attId, async () => {
      try {
        const scopeOk = await ensureClinicianScope(session);
        if (!scopeOk) return false;

        const key = await getOrCreateMasterKey();
        if (!key || !cryptoApi) return false;

        // Preserve previously cached slice (detail or fullAttention) for the same immutable encounter
        let mergedDetail = payload.detail ?? null;
        let mergedFull = payload.fullAttention ?? null;
        let mergedUid = Number(payload.idUsuario || att.idUsuario || 0);

        if (!mergedDetail || !mergedFull) {
          const prev = await getClosedEncounter(session, att);
          if (prev) {
            if (!mergedDetail && prev.detail) mergedDetail = prev.detail;
            if (!mergedFull && prev.fullAttention) mergedFull = prev.fullAttention;
            if (!(mergedUid > 0) && prev.idUsuario > 0) mergedUid = prev.idUsuario;
          }
        }

        const plaintext = encoder.encode(
          JSON.stringify({
            detail: mergedDetail,
            fullAttention: mergedFull,
            idUsuario: mergedUid,
          })
        );
        const iv = cryptoApi.getRandomValues(new Uint8Array(12));
        const encrypted = await cryptoApi.subtle.encrypt(
          {
            name: "AES-GCM",
            iv,
            additionalData: buildAad(scope, attId, fingerprint),
          },
          key,
          plaintext
        );

        await storeBackend.putEncounter({
          attId,
          fingerprint,
          savedAt: nowMs,
          iv,
          ciphertext: new Uint8Array(encrypted),
        });

        await enforceMaxEntries();
        return true;
      } catch {
        return false;
      }
    });
  }

  async function deleteEncounter(attId) {
    const id = Number(attId || 0);
    if (!(id > 0)) return;
    try {
      await storeBackend.deleteEncounter(id);
    } catch {
      // Ignore deletion errors
    }
  }

  /**
   * Cryptographically and physically wipes all locally stored keys and encounter ciphertexts.
   */
  async function purge() {
    cachedMasterKey = null;
    masterKeyPromise = null;
    lastVerifiedScope = "";
    writeChains.clear();
    try {
      await storeBackend.purge();
    } catch {
      // Best-effort purge
    }
  }

  async function getStats() {
    try {
      const items = await storeBackend.listEncounterMeta();
      return {
        available: isCryptoAvailable(),
        scopeActive: Boolean(lastVerifiedScope),
        entries: Array.isArray(items) ? items.length : 0,
      };
    } catch {
      return { available: isCryptoAvailable(), scopeActive: false, entries: 0 };
    }
  }

  return {
    ensureClinicianScope,
    getClosedEncounter,
    putClosedEncounter,
    deleteEncounter,
    getStats,
    purge,
  };
}
