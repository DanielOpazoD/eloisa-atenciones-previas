/**
 * Persistence & host-permission controller for Exalab connection mode (`"direct"`
 * Chrome local ClaveÚnica vs `"bridge"` personal Mac Mini Bearer token).
 * Thin wrapper around `ui/bridge-config-store.js`. Zero explicit `any`.
 */
import {
  DEFAULT_EXALAB_BRIDGE_BASE_URL,
  normalizeExalabBridgeBaseUrl,
  getExalabBridgeOriginPattern,
  validateExalabBridgeToken,
} from "../lib/clinical/exalab-bridge.js";
import { EXALAB_ORIGIN_PATTERN } from "./exalab-client.js";
import { createBridgeConfigStore } from "./bridge-config-store.js";

export const EXALAB_CONFIG_META_KEY = "eloisa_ap_exalab_config_v1";
export const EXALAB_TOKEN_KEY = "eloisa_ap_exalab_token_v1";
export const EXALAB_AUTO_SYNC_KEY = "eloisa_ap_exalab_auto_sync_v1";
const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";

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
export function createExalabConfigStore(deps) {
  const base = createBridgeConfigStore({
    ...deps,
    metaKey: EXALAB_CONFIG_META_KEY,
    tokenKey: EXALAB_TOKEN_KEY,
    fallbackMetaKey: SYSLAB_CONFIG_META_KEY,
    defaultBaseUrl: DEFAULT_EXALAB_BRIDGE_BASE_URL,
    directOriginPattern: EXALAB_ORIGIN_PATTERN,
    supportsMode: true,
    normalizeBaseUrl: normalizeExalabBridgeBaseUrl,
    getOriginPattern: getExalabBridgeOriginPattern,
    validateToken: validateExalabBridgeToken,
    invalidUrlError: "URL del puente inválida. Usa https://… (o http://127.0.0.1 / localhost).",
    invalidTokenError: "Token del puente Exalab inválido.",
    toastLocalSaved: "Puente Exalab guardado en este navegador",
    toastSessionSaved: "Puente Exalab guardado solo en RAM de sesión",
    toastDirectSaved: "Exalab configurado en modo Chrome local",
  });

  async function isAutoSyncEnabled() {
    if (typeof deps.loadStoredValue !== "function") return false;
    try {
      return (await deps.loadStoredValue(EXALAB_AUTO_SYNC_KEY)) === true;
    } catch {
      return false;
    }
  }

  /** @param {boolean} enabled */
  async function setAutoSyncEnabled(enabled) {
    if (typeof deps.saveStoredValue !== "function") return;
    await deps.saveStoredValue(EXALAB_AUTO_SYNC_KEY, Boolean(enabled));
  }

  return {
    ...base,
    isAutoSyncEnabled,
    setAutoSyncEnabled,
  };
}
