/**
 * Device-bound AES-256-GCM encrypted credential vault for Rayen Ficha Médico
 * (`fichamedico.rayensalud.cl`).
 *
 * Thin domain adapter over `ui/device-crypto-vault.js` preserving Ficha Médico
 * storage keys, IndexedDB key store name, and `HSP` session invariants.
 */
import {
  createDeviceCredentialVault,
  DEVICE_SESSION_EXPIRY_BUFFER_MS,
  maskUserHint,
} from "./device-crypto-vault.js";

export { maskUserHint };

export const FICHAMEDICO_CRED_STORAGE_KEY = "eloisa_ap_fichamedico_cred_v1";
export const FICHAMEDICO_SESSION_CRED_KEY = "eloisa_ap_fichamedico_session_cred_v1";
export const FICHAMEDICO_SESSION_TOKEN_KEY = "eloisa_ap_fichamedico_session_v1";

const KEY_DB_NAME = "eloisa_ap_fichamedico_key_v1";

/**
 * @typedef {import("./device-crypto-vault.js").DeviceCredStorageMode} FichaMedicoCredStorageMode
 * @typedef {import("./device-crypto-vault.js").DeviceCryptoKeyStore} FichaMedicoKeyStore
 * @typedef {{
 *   user: string,
 *   password: string,
 *   facilityId?: number,
 *   facilityName?: string,
 *   roleId?: number,
 *   roleName?: string,
 *   storageMode?: FichaMedicoCredStorageMode,
 * }} FichaMedicoCredentialInput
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
 */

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
  if (expiresAtMs != null && expiresAtMs <= Date.now() + DEVICE_SESSION_EXPIRY_BUFFER_MS) {
    return null;
  }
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
 * @param {import("./device-crypto-vault.js").DeviceVaultStorageDeps} [deps]
 */
export function createFichaMedicoVault(deps = {}) {
  return createDeviceCredentialVault(
    {
      dbName: KEY_DB_NAME,
      credStorageKey: FICHAMEDICO_CRED_STORAGE_KEY,
      sessionCredKey: FICHAMEDICO_SESSION_CRED_KEY,
      sessionTokenKey: FICHAMEDICO_SESSION_TOKEN_KEY,
      /** @param {FichaMedicoCredentialInput} input */
      prepareSave({
        user,
        password,
        facilityId = 0,
        facilityName = "",
        roleId = 0,
        roleName = "",
      }) {
        const cleanUser = String(user || "").trim();
        const cleanPass = String(password || "");
        if (!cleanUser || !cleanPass) {
          return { ok: false, error: "Usuario y contraseña requeridos." };
        }
        const meta = {
          userHint: maskUserHint(cleanUser),
          facilityId: Number(facilityId) || 0,
          facilityName: String(facilityName || "").trim(),
          roleId: Number(roleId) || 0,
          roleName: String(roleName || "").trim(),
          savedAt: Date.now(),
        };
        return {
          ok: true,
          meta,
          secretPayload: {
            user: cleanUser,
            password: cleanPass,
            facilityId: meta.facilityId,
            facilityName: meta.facilityName,
            roleId: meta.roleId,
            roleName: meta.roleName,
          },
          sessionRecord: {
            v: 1,
            mode: "session",
            user: cleanUser,
            password: cleanPass,
            ...meta,
          },
        };
      },
      /** @returns {FichaMedicoCredentials | null} */
      parseCredentials(rec, storageMode) {
        if (typeof rec.user !== "string" || !rec.user || typeof rec.password !== "string" || !rec.password) {
          return null;
        }
        return {
          user: rec.user,
          password: rec.password,
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          roleId: Number(rec.roleId) || 0,
          roleName: String(rec.roleName || ""),
          storageMode,
        };
      },
      hasSessionCredentials(rec) {
        return Boolean(rec.user && rec.password);
      },
      /** @returns {FichaMedicoCredMetadata} */
      parseMetadata(rec, storageMode, hasSavedCredentials) {
        if (!hasSavedCredentials || !rec) {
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
        return {
          hasSavedCredentials: true,
          storageMode,
          userHint: String(
            rec.userHint || (storageMode === "session" ? maskUserHint(String(rec.user || "")) : "")
          ),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          roleId: Number(rec.roleId) || 0,
          roleName: String(rec.roleName || ""),
          savedAt: Number(rec.savedAt) || 0,
        };
      },
      sanitizeSession: sanitizeSessionRecord,
    },
    deps
  );
}
