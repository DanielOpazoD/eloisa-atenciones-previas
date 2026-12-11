/**
 * Persistence & host-permission controller for the SYSLAB bridge configuration.
 * Thin wrapper around `ui/bridge-config-store.js` (single canonical source for
 * Mac Mini Bearer-token persistence). Zero explicit `any`.
 */
import {
  DEFAULT_SYSLAB_BASE_URL,
  normalizeSyslabBaseUrl,
  getSyslabOriginPattern,
  validateSyslabToken,
} from "../lib/clinical/syslab.js";
import { createBridgeConfigStore } from "./bridge-config-store.js";

export const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";
export const SYSLAB_TOKEN_KEY = "eloisa_ap_syslab_token_v1";

/**
 * @param {{
 *   hasPermission: (originPattern?: string) => Promise<boolean>,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createSyslabConfigStore(deps) {
  return createBridgeConfigStore({
    ...deps,
    metaKey: SYSLAB_CONFIG_META_KEY,
    tokenKey: SYSLAB_TOKEN_KEY,
    defaultBaseUrl: DEFAULT_SYSLAB_BASE_URL,
    supportsMode: false,
    normalizeBaseUrl: (raw) => normalizeSyslabBaseUrl(typeof raw === "string" ? raw : ""),
    getOriginPattern: (baseUrl) => getSyslabOriginPattern(typeof baseUrl === "string" ? baseUrl : undefined),
    validateToken: (raw) => validateSyslabToken(typeof raw === "string" ? raw : ""),
    invalidUrlError: "URL inválida. Usa https://… (o http://127.0.0.1 / localhost).",
    invalidTokenError: "Token SYSLAB inválido.",
    toastLocalSaved: "Token SYSLAB guardado en este navegador",
    toastSessionSaved: "Token SYSLAB guardado solo en RAM de sesión",
  });
}
