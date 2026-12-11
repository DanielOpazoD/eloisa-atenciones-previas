/**
 * Device-bound AES-256-GCM encrypted credential vault for Rayen Urgencias
 * (`urgencia.saludenred.cl` / `api.saludenred.cl`).
 *
 * Thin domain adapter over `ui/device-crypto-vault.js` preserving Urgencias
 * storage keys, IndexedDB key store name, and `SDX-TICKET` session invariants.
 */
import {
  createDeviceCredentialVault,
  DEVICE_SESSION_EXPIRY_BUFFER_MS,
  maskUserHint,
} from "./device-crypto-vault.js";
import { DEFAULT_URGENCIA_DOMAIN } from "../lib/clinical/urgencia.js";

export const URGENCIA_CRED_STORAGE_KEY = "eloisa_ap_urgencia_cred_v1";
export const URGENCIA_SESSION_CRED_KEY = "eloisa_ap_urgencia_session_cred_v1";
export const URGENCIA_SESSION_TOKEN_KEY = "eloisa_ap_urgencia_session_v1";

const KEY_DB_NAME = "eloisa_ap_urgencia_key_v1";

/**
 * @typedef {import("./device-crypto-vault.js").DeviceCredStorageMode} UrgenciaCredStorageMode
 * @typedef {import("./device-crypto-vault.js").DeviceCryptoKeyStore} UrgenciaKeyStore
 * @typedef {{
 *   domain?: string,
 *   username: string,
 *   password: string,
 *   facilityId?: number,
 *   facilityName?: string,
 *   professionTypeId?: number,
 *   profileId?: number,
 *   roleName?: string,
 *   storageMode?: UrgenciaCredStorageMode,
 * }} UrgenciaCredentialInput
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
 */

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
  if (expiresAtMs > 0 && expiresAtMs <= Date.now() + DEVICE_SESSION_EXPIRY_BUFFER_MS) return null;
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
 * @param {import("./device-crypto-vault.js").DeviceVaultStorageDeps} [deps]
 */
export function createUrgenciaVault(deps = {}) {
  return createDeviceCredentialVault(
    {
      dbName: KEY_DB_NAME,
      credStorageKey: URGENCIA_CRED_STORAGE_KEY,
      sessionCredKey: URGENCIA_SESSION_CRED_KEY,
      sessionTokenKey: URGENCIA_SESSION_TOKEN_KEY,
      /** @param {UrgenciaCredentialInput} input */
      prepareSave({
        domain = DEFAULT_URGENCIA_DOMAIN,
        username,
        password,
        facilityId = 0,
        facilityName = "",
        professionTypeId = 0,
        profileId = 0,
        roleName = "",
      }) {
        const cleanDomain = String(domain || DEFAULT_URGENCIA_DOMAIN).trim();
        const cleanUser = String(username || "").trim();
        const cleanPass = String(password || "");
        if (!cleanUser || !cleanPass || !cleanDomain) {
          return { ok: false, error: "Dominio, usuario y contraseña requeridos." };
        }
        const meta = {
          domain: cleanDomain,
          userHint: maskUserHint(cleanUser),
          facilityId: Number(facilityId) || 0,
          facilityName: String(facilityName || "").trim(),
          professionTypeId: Number(professionTypeId) || 0,
          profileId: Number(profileId) || 0,
          roleName: String(roleName || "").trim(),
          savedAt: Date.now(),
        };
        return {
          ok: true,
          meta,
          secretPayload: {
            domain: cleanDomain,
            username: cleanUser,
            password: cleanPass,
            facilityId: meta.facilityId,
            facilityName: meta.facilityName,
            professionTypeId: meta.professionTypeId,
            profileId: meta.profileId,
            roleName: meta.roleName,
          },
          sessionRecord: {
            v: 1,
            mode: "session",
            username: cleanUser,
            password: cleanPass,
            ...meta,
          },
        };
      },
      /** @returns {UrgenciaCredentials | null} */
      parseCredentials(rec, storageMode) {
        if (!rec.username || !rec.password) return null;
        return {
          domain: String(rec.domain || DEFAULT_URGENCIA_DOMAIN),
          username: String(rec.username),
          password: String(rec.password),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          professionTypeId: Number(rec.professionTypeId) || 0,
          profileId: Number(rec.profileId) || 0,
          roleName: String(rec.roleName || ""),
          storageMode,
        };
      },
      hasSessionCredentials(rec) {
        return Boolean(rec.username && rec.password);
      },
      /** @returns {UrgenciaCredMetadata} */
      parseMetadata(rec, storageMode, hasSavedCredentials) {
        if (!hasSavedCredentials || !rec) {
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
        return {
          hasSavedCredentials: true,
          storageMode,
          domain: String(rec.domain || DEFAULT_URGENCIA_DOMAIN),
          userHint: String(
            rec.userHint || (storageMode === "session" ? maskUserHint(String(rec.username || "")) : "")
          ),
          facilityId: Number(rec.facilityId) || 0,
          facilityName: String(rec.facilityName || ""),
          professionTypeId: Number(rec.professionTypeId) || 0,
          roleName: String(rec.roleName || ""),
          savedAt: Number(rec.savedAt) || 0,
        };
      },
      sanitizeSession: sanitizeSessionRecord,
    },
    deps
  );
}
