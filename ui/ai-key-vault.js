/**
 * Zero-plaintext Web Crypto vault for synchronizing clinician BYOK AI API keys
 * across signed-in browser profiles (browser sync storage via `ui/bridge.js`).
 *
 * Security invariants:
 *  - PBKDF2-HMAC-SHA256 (210,000 iterations) with a fresh 128-bit random salt per save.
 *  - AES-256-GCM authenticated encryption with a fresh 96-bit random IV per save and
 *    fixed AAD (`eloisa-ap-ai-vault-v1`).
 *  - Non-extractable derived `CryptoKey`; passphrase is NEVER persisted anywhere.
 *  - Lowercase hex encoding (`[0-9a-f]`) ensures zero accidental secret/PHI regex
 *    collisions in `canSyncPreferenceSafely` while staying well below Chrome's 8 KB sync quota.
 *  - Zero extension API calls; 100 % unit-testable in Node 22 with native Web Crypto.
 */

export const AI_VAULT_STORAGE_KEY = "eloisa_ap_ai_vault_v1";
const AI_VAULT_SCHEMA_VERSION = 1;
export const AI_VAULT_PBKDF2_ITERATIONS = 210_000;
const AI_VAULT_MIN_ITERATIONS = 100_000;
const AI_VAULT_MAX_ITERATIONS = 2_000_000;
export const AI_VAULT_MIN_PIN_LENGTH = 4;

const AI_VAULT_AAD = "eloisa-ap-ai-vault-v1";
const HEX_RE = /^[0-9a-f]+$/;
const ALLOWED_PROVIDER_ID_RE = /^[a-z0-9_-]{2,32}$/;

/** @param {string} text */
function encodeUtf8(text) {
  return new TextEncoder().encode(String(text || ""));
}

/** @param {ArrayBuffer | Uint8Array} buf */
function decodeUtf8(buf) {
  return new TextDecoder().decode(buf);
}

/** @param {Uint8Array} bytes */
function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

/** @param {string} hex */
function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0 || !HEX_RE.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * @typedef {{
 *   v: 1,
 *   alg: "AES-GCM",
 *   kdf: "PBKDF2-SHA256",
 *   iter: number,
 *   salt: string,
 *   iv: string,
 *   ct: string,
 *   providers: string[],
 *   updatedAt: number,
 * }} EncryptedAiVaultEnvelope
 */

/**
 * Sanitizes a `{ [providerId]: apiKey }` map into clean trimmed non-empty strings.
 * @param {unknown} rawKeys
 * @returns {Record<string, string>}
 */
function sanitizeVaultApiKeys(rawKeys) {
  /** @type {Record<string, string>} */
  const clean = {};
  if (!rawKeys || typeof rawKeys !== "object" || Array.isArray(rawKeys)) return clean;
  for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (rawKeys))) {
    const providerId = String(k || "").trim().toLowerCase();
    const apiKey = typeof v === "string" ? v.trim() : "";
    if (!ALLOWED_PROVIDER_ID_RE.test(providerId) || !apiKey) continue;
    clean[providerId] = apiKey;
  }
  return clean;
}

/**
 * Validates that an object is a structurally sound encrypted AI key vault envelope.
 * @param {unknown} value
 * @returns {value is EncryptedAiVaultEnvelope}
 */
export function isEncryptedAiVaultEnvelope(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const env = /** @type {Record<string, unknown>} */ (value);
  if (env.v !== AI_VAULT_SCHEMA_VERSION) return false;
  if (env.alg !== "AES-GCM" || env.kdf !== "PBKDF2-SHA256") return false;
  const iter = Number(env.iter);
  if (!Number.isInteger(iter) || iter < AI_VAULT_MIN_ITERATIONS || iter > AI_VAULT_MAX_ITERATIONS) {
    return false;
  }
  if (typeof env.salt !== "string" || env.salt.length !== 32 || !HEX_RE.test(env.salt)) {
    return false;
  }
  if (typeof env.iv !== "string" || env.iv.length !== 24 || !HEX_RE.test(env.iv)) {
    return false;
  }
  // Minimum AES-GCM ciphertext: 16-byte auth tag + at least 2 bytes payload => >= 36 hex chars
  if (
    typeof env.ct !== "string" ||
    env.ct.length < 36 ||
    env.ct.length % 2 !== 0 ||
    !HEX_RE.test(env.ct)
  ) {
    return false;
  }
  if (!Array.isArray(env.providers)) return false;
  if (!Number.isFinite(Number(env.updatedAt)) || Number(env.updatedAt) <= 0) return false;
  return true;
}

/**
 * Derives a non-extractable AES-256-GCM key from the user's PIN/passphrase and salt.
 * @param {Crypto} cryptoObj
 * @param {string} passphrase
 * @param {Uint8Array} salt
 * @param {number} iterations
 */
async function deriveVaultAesKey(cryptoObj, passphrase, salt, iterations) {
  const keyMaterial = await cryptoObj.subtle.importKey(
    "raw",
    encodeUtf8(passphrase),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  return await cryptoObj.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: /** @type {BufferSource} */ (salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts clinician AI provider keys (and active provider/model preference) into a
 * self-contained, zero-plaintext envelope safe for browser sync storage.
 *
 * @param {{
 *   keys: Record<string, string>,
 *   provider?: string,
 *   model?: string,
 *   isCustomModel?: boolean,
 * }} payload
 * @param {string} passphrase
 * @param {{ cryptoObj?: Crypto | null, nowMs?: number, iterations?: number }} [opts]
 */
export async function encryptAiKeyVault(
  payload,
  passphrase,
  {
    cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : null,
    nowMs = Date.now(),
    iterations = AI_VAULT_PBKDF2_ITERATIONS,
  } = {}
) {
  const cleanPin = String(passphrase || "").trim();
  if (cleanPin.length < AI_VAULT_MIN_PIN_LENGTH) {
    throw new Error(
      `El PIN o frase de bóveda debe tener al menos ${AI_VAULT_MIN_PIN_LENGTH} caracteres.`
    );
  }
  const cleanKeys = sanitizeVaultApiKeys(payload?.keys);
  const providers = Object.keys(cleanKeys);
  if (providers.length === 0) {
    throw new Error("Ingresa al menos una clave API antes de guardar en la bóveda cifrada.");
  }
  if (!cryptoObj?.subtle || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("Web Crypto no está disponible en este navegador.");
  }

  const safeIter = Math.min(
    AI_VAULT_MAX_ITERATIONS,
    Math.max(AI_VAULT_MIN_ITERATIONS, Math.floor(Number(iterations) || AI_VAULT_PBKDF2_ITERATIONS))
  );
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  cryptoObj.getRandomValues(salt);
  cryptoObj.getRandomValues(iv);

  const aesKey = await deriveVaultAesKey(cryptoObj, cleanPin, salt, safeIter);
  const plaintext = JSON.stringify({
    v: AI_VAULT_SCHEMA_VERSION,
    keys: cleanKeys,
    provider: typeof payload?.provider === "string" ? payload.provider.trim() : providers[0],
    model: typeof payload?.model === "string" ? payload.model.trim() : "",
    isCustomModel: Boolean(payload?.isCustomModel),
  });

  const cipherBuf = await cryptoObj.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: /** @type {BufferSource} */ (iv),
      additionalData: /** @type {BufferSource} */ (encodeUtf8(AI_VAULT_AAD)),
    },
    aesKey,
    encodeUtf8(plaintext)
  );

  return {
    v: AI_VAULT_SCHEMA_VERSION,
    alg: "AES-GCM",
    kdf: "PBKDF2-SHA256",
    iter: safeIter,
    salt: bytesToHex(salt),
    iv: bytesToHex(iv),
    ct: bytesToHex(new Uint8Array(cipherBuf)),
    providers,
    updatedAt: Math.max(1, Math.floor(Number(nowMs) || Date.now())),
  };
}

/**
 * Decrypts and authenticates an encrypted AI key vault envelope using the user's PIN/passphrase.
 *
 * @param {unknown} envelope
 * @param {string} passphrase
 * @param {{ cryptoObj?: Crypto | null }} [opts]
 * @returns {Promise<{
 *   ok: boolean,
 *   keys?: Record<string, string>,
 *   provider?: string,
 *   model?: string,
 *   isCustomModel?: boolean,
 *   updatedAt?: number,
 *   errorCode?: string,
 *   error?: string,
 * }>}
 */
export async function decryptAiKeyVault(
  envelope,
  passphrase,
  { cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : null } = {}
) {
  if (!isEncryptedAiVaultEnvelope(envelope)) {
    return {
      ok: false,
      errorCode: "INVALID_VAULT",
      error: "La bóveda cifrada está incompleta o dañada.",
    };
  }
  const cleanPin = String(passphrase || "").trim();
  if (!cleanPin) {
    return {
      ok: false,
      errorCode: "EMPTY_PASSPHRASE",
      error: "Ingresa tu PIN o frase de bóveda.",
    };
  }
  if (!cryptoObj?.subtle) {
    return {
      ok: false,
      errorCode: "CRYPTO_UNAVAILABLE",
      error: "Web Crypto no está disponible en este navegador.",
    };
  }

  const salt = hexToBytes(envelope.salt);
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ct);
  if (!salt || !iv || !ct) {
    return {
      ok: false,
      errorCode: "INVALID_VAULT",
      error: "La bóveda cifrada tiene un formato inválido.",
    };
  }

  try {
    const aesKey = await deriveVaultAesKey(cryptoObj, cleanPin, salt, Number(envelope.iter));
    const plainBuf = await cryptoObj.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: /** @type {BufferSource} */ (iv),
        additionalData: /** @type {BufferSource} */ (encodeUtf8(AI_VAULT_AAD)),
      },
      aesKey,
      /** @type {BufferSource} */ (ct)
    );
    const parsed = JSON.parse(decodeUtf8(plainBuf));
    const keys = sanitizeVaultApiKeys(parsed?.keys);
    if (Object.keys(keys).length === 0) {
      return {
        ok: false,
        errorCode: "EMPTY_VAULT",
        error: "La bóveda no contiene claves API válidas.",
      };
    }
    return {
      ok: true,
      keys,
      provider: typeof parsed?.provider === "string" ? parsed.provider.trim() : "",
      model: typeof parsed?.model === "string" ? parsed.model.trim() : "",
      isCustomModel: Boolean(parsed?.isCustomModel),
      updatedAt: Number(envelope.updatedAt || 0),
    };
  } catch {
    return {
      ok: false,
      errorCode: "INVALID_PASSPHRASE",
      error: "PIN o frase incorrectos. Intenta nuevamente.",
    };
  }
}

/**
 * Formats a compact human-readable update date for a synced vault envelope.
 * @param {number} updatedAt
 */
export function formatVaultTimestamp(updatedAt) {
  const ts = Number(updatedAt || 0);
  if (!(ts > 0)) return "";
  try {
    const d = new Date(ts);
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
  } catch {
    return "";
  }
}
