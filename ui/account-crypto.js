// @ts-check
/**
 * Client-side encryption for the optional extension account. Everything that leaves
 * this computer for Firebase is sealed here first; Firebase only ever stores ciphertext.
 *
 * Invariants (same primitives as `ui/ai-key-vault.js`):
 *  - PBKDF2-HMAC-SHA256 (310,000 iterations) with a random 128-bit salt per account.
 *  - AES-256-GCM, fresh 96-bit IV per document, AAD bound to `<uid>|<docId>` so a
 *    ciphertext cannot be replayed under another user or another document.
 *  - The derived `CryptoKey` is non-extractable. The passphrase is never persisted;
 *    on a remembered computer only the key handle is kept (IndexedDB).
 *  - Zero extension API calls; unit-testable in Node 22 with native Web Crypto.
 */

export const ACCOUNT_KDF_ITERATIONS = 310_000;
export const ACCOUNT_MIN_ITERATIONS = 100_000;
export const ACCOUNT_MAX_ITERATIONS = 2_000_000;
export const ACCOUNT_MIN_PASSPHRASE_LENGTH = 8;
export const ACCOUNT_KEY_DB_NAME = "eloisa-account-keys";

const AAD_PREFIX = "eloisa-ap-account-v1";
const CHECK_DOC_ID = "key-check";
const CHECK_PLAINTEXT = "eloisa-ap-account-key-check";
const KEY_STORE = "keys";

/**
 * @typedef {{
 *   v: 1,
 *   kdf: "PBKDF2-SHA256",
 *   alg: "AES-GCM",
 *   iter: number,
 *   salt: string,
 *   check: string,
 * }} AccountMeta
 */

/** @param {unknown} text */
const utf8 = (text) => new TextEncoder().encode(String(text));

/** @param {Uint8Array} bytes */
export function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** @param {string} text @returns {Uint8Array | null} */
export function base64ToBytes(text) {
  if (typeof text !== "string" || !text || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * Deterministic JSON (sorted keys) so equal values always hash and compare equal.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = /** @type {Record<string, unknown>} */ (value);
    const parts = [];
    for (const key of Object.keys(record).sort()) {
      if (record[key] === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * SHA-256 (hex) of the canonical JSON of a value.
 * @param {unknown} value
 * @param {Crypto} [cryptoObj]
 */
export async function hashValue(value, cryptoObj = globalThis.crypto) {
  const digest = await cryptoObj.subtle.digest("SHA-256", utf8(canonicalJson(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @param {string} passphrase */
export function validateAccountPassphrase(passphrase) {
  const clean = String(passphrase || "");
  if (clean.trim().length < ACCOUNT_MIN_PASSPHRASE_LENGTH) {
    return {
      ok: false,
      error: `La frase de cifrado debe tener al menos ${ACCOUNT_MIN_PASSPHRASE_LENGTH} caracteres.`,
    };
  }
  return { ok: true, error: "" };
}

/**
 * Derives the non-extractable account key. Pass the stored `salt` / `iterations` to
 * re-derive on another computer; omit them to create a new account key.
 * @param {string} passphrase
 * @param {{ salt?: string, iterations?: number, cryptoObj?: Crypto }} [opts]
 * @returns {Promise<{ key: CryptoKey, salt: string, iterations: number }>}
 */
export async function deriveAccountKey(
  passphrase,
  { salt = "", iterations = ACCOUNT_KDF_ITERATIONS, cryptoObj = globalThis.crypto } = {}
) {
  const check = validateAccountPassphrase(passphrase);
  if (!check.ok) throw new Error(check.error);
  const iter = Math.floor(Number(iterations));
  if (!(iter >= ACCOUNT_MIN_ITERATIONS && iter <= ACCOUNT_MAX_ITERATIONS)) {
    throw new Error("Los parámetros de cifrado de la cuenta son inválidos.");
  }
  let saltBytes = salt ? base64ToBytes(salt) : null;
  if (salt && (!saltBytes || saltBytes.length !== 16)) {
    throw new Error("Los parámetros de cifrado de la cuenta son inválidos.");
  }
  if (!saltBytes) {
    const fresh = new Uint8Array(16);
    cryptoObj.getRandomValues(fresh);
    saltBytes = fresh;
  }
  const material = await cryptoObj.subtle.importKey("raw", utf8(passphrase), { name: "PBKDF2" }, false, [
    "deriveKey",
  ]);
  const key = await cryptoObj.subtle.deriveKey(
    { name: "PBKDF2", salt: /** @type {BufferSource} */ (saltBytes), iterations: iter, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  return { key, salt: bytesToBase64(saltBytes), iterations: iter };
}

/**
 * Encrypts a JSON value into the opaque string stored in Firestore.
 * @param {CryptoKey} key @param {string} uid @param {string} docId @param {unknown} value
 * @param {Crypto} [cryptoObj]
 */
export async function sealJson(key, uid, docId, value, cryptoObj = globalThis.crypto) {
  const iv = new Uint8Array(12);
  cryptoObj.getRandomValues(iv);
  const cipher = await cryptoObj.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: /** @type {BufferSource} */ (iv),
      additionalData: /** @type {BufferSource} */ (utf8(`${AAD_PREFIX}|${uid}|${docId}`)),
    },
    key,
    utf8(JSON.stringify(value ?? null))
  );
  return JSON.stringify({ v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(cipher)) });
}

/**
 * Decrypts and authenticates a sealed payload. Throws when the key, the user, the
 * document id or the ciphertext do not match.
 * @param {CryptoKey} key @param {string} uid @param {string} docId @param {string} payload
 * @param {Crypto} [cryptoObj]
 */
export async function openJson(key, uid, docId, payload, cryptoObj = globalThis.crypto) {
  /** @type {{ v?: unknown, iv?: unknown, ct?: unknown } | null} */
  let envelope = null;
  try {
    envelope = JSON.parse(payload);
  } catch {
    envelope = null;
  }
  const iv = typeof envelope?.iv === "string" ? base64ToBytes(envelope.iv) : null;
  const ct = typeof envelope?.ct === "string" ? base64ToBytes(envelope.ct) : null;
  if (envelope?.v !== 1 || !iv || iv.length !== 12 || !ct || ct.length < 17) {
    throw new Error("Documento cifrado inválido.");
  }
  const plain = await cryptoObj.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: /** @type {BufferSource} */ (iv),
      additionalData: /** @type {BufferSource} */ (utf8(`${AAD_PREFIX}|${uid}|${docId}`)),
    },
    key,
    /** @type {BufferSource} */ (ct)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/**
 * Public account descriptor stored (unencrypted, it holds no secret) next to the data
 * so another computer can re-derive the key and detect a wrong passphrase.
 * @param {{ key: CryptoKey, salt: string, iterations: number }} derived @param {string} uid
 */
export async function buildAccountMeta(derived, uid, cryptoObj = globalThis.crypto) {
  return {
    v: 1,
    kdf: "PBKDF2-SHA256",
    alg: "AES-GCM",
    iter: derived.iterations,
    salt: derived.salt,
    check: await sealJson(derived.key, uid, CHECK_DOC_ID, CHECK_PLAINTEXT, cryptoObj),
  };
}

/**
 * @param {unknown} meta
 * @returns {meta is AccountMeta}
 */
export function isAccountMeta(meta) {
  const m = /** @type {Record<string, unknown> | null | undefined} */ (meta);
  return Boolean(
    m &&
      typeof m === "object" &&
      m.v === 1 &&
      m.kdf === "PBKDF2-SHA256" &&
      m.alg === "AES-GCM" &&
      Number.isInteger(m.iter) &&
      typeof m.salt === "string" &&
      typeof m.check === "string"
  );
}

/**
 * True when `key` is the account key described by `meta` (i.e. the passphrase is right).
 * @param {CryptoKey} key
 * @param {string} uid
 * @param {unknown} meta
 * @param {Crypto} [cryptoObj]
 */
export async function verifyAccountKey(key, uid, meta, cryptoObj = globalThis.crypto) {
  if (!isAccountMeta(meta)) return false;
  try {
    return (await openJson(key, uid, CHECK_DOC_ID, meta.check, cryptoObj)) === CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}

/**
 * Keeps the non-extractable key handle on a remembered computer. Every method is
 * best-effort: without IndexedDB the key simply lives in memory for this panel.
 * @param {IDBFactory | null | undefined} [idb]
 */
export function createAccountKeyStore(idb = typeof indexedDB !== "undefined" ? indexedDB : null) {
  /** @returns {Promise<IDBDatabase | null>} */
  function openDb() {
    return new Promise((resolve) => {
      if (!idb || typeof idb.open !== "function") return resolve(null);
      try {
        const request = idb.open(ACCOUNT_KEY_DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(KEY_STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
        request.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  /** @param {"readonly" | "readwrite"} mode @param {(store: IDBObjectStore) => IDBRequest} run */
  async function withStore(mode, run) {
    const db = await openDb();
    if (!db) return undefined;
    try {
      return await new Promise((resolve) => {
        const tx = db.transaction(KEY_STORE, mode);
        const request = run(tx.objectStore(KEY_STORE));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => resolve(undefined);
        tx.onerror = () => resolve(undefined);
      });
    } catch {
      return undefined;
    } finally {
      db.close();
    }
  }

  return {
    /** @param {string} uid @returns {Promise<CryptoKey | null>} */
    load: async (uid) => (await withStore("readonly", (store) => store.get(uid))) || null,
    /** @param {string} uid @param {CryptoKey} key */
    save: async (uid, key) => {
      await withStore("readwrite", (store) => store.put(key, uid));
    },
    clear: async () => {
      await withStore("readwrite", (store) => store.clear());
    },
  };
}
