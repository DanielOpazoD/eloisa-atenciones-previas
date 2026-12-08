/**
 * Persistence & host-permission controller for Exalab connection mode:
 *  - `"direct"` (default): uses the clinician's live ClaveÚnica session in local Chrome.
 *  - `"bridge"`: routes Exalab queries/PDFs via the personal Mac Mini Express bridge
 *    using a Bearer token (`EXALAB_EXTENSION_TOKEN`, never synced to browser sync storage).
 *
 * Zero DOM references, zero direct extension APIs, zero explicit `any`.
 */
import {
  DEFAULT_EXALAB_BRIDGE_BASE_URL,
  normalizeExalabBridgeBaseUrl,
  getExalabBridgeOriginPattern,
  validateExalabBridgeToken,
} from "../lib/clinical/exalab-bridge.js";
import { EXALAB_ORIGIN_PATTERN } from "./exalab-client.js";

export const EXALAB_CONFIG_META_KEY = "eloisa_ap_exalab_config_v1";
export const EXALAB_TOKEN_KEY = "eloisa_ap_exalab_token_v1";
const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";

/**
 * @typedef {"direct" | "bridge"} ExalabTransportMode
 * @typedef {"session" | "local"} ExalabTokenStorageMode
 * @typedef {{
 *   mode: ExalabTransportMode,
 *   baseUrl: string,
 *   tokenValue: string,
 *   storageMode: ExalabTokenStorageMode,
 *   loaded: boolean,
 *   originPattern: string,
 * }} ExalabConfigSnapshot
 */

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
export function createExalabConfigStore({
  hasPermission,
  requestPermission,
  loadStoredValue = async () => undefined,
  saveStoredValue = () => {},
  removeStoredValue = async () => {},
  loadSessionValue = async () => undefined,
  saveSessionValue = async () => true,
  removeSessionValue = async () => {},
  showToast = () => {},
}) {
  /** @type {ExalabTransportMode} */
  let mode = "direct";
  let baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL;
  let tokenValue = "";
  /** @type {ExalabTokenStorageMode} */
  let storageMode = "session";
  let loaded = false;
  let dirty = false;

  /** @returns {string} */
  function getBridgeOriginPattern() {
    return (
      getExalabBridgeOriginPattern(baseUrl) ||
      getExalabBridgeOriginPattern(DEFAULT_EXALAB_BRIDGE_BASE_URL) ||
      ""
    );
  }

  /** @returns {string} */
  function getActiveOriginPattern() {
    return mode === "bridge" ? getBridgeOriginPattern() : EXALAB_ORIGIN_PATTERN;
  }

  /** @returns {ExalabConfigSnapshot} */
  function getSnapshot() {
    return {
      mode,
      baseUrl,
      tokenValue,
      storageMode,
      loaded,
      originPattern: getActiveOriginPattern(),
    };
  }

  /** @returns {ExalabTransportMode} */
  function getMode() {
    return mode;
  }

  /** @param {ExalabTransportMode} nextMode */
  function setMode(nextMode) {
    mode = nextMode === "bridge" ? "bridge" : "direct";
    dirty = true;
    loaded = true;
  }

  /** @param {string} val */
  function setBaseUrl(val) {
    baseUrl = String(val ?? "");
    dirty = true;
    loaded = true;
  }

  /** @param {string} val */
  function setTokenValue(val) {
    tokenValue = String(val ?? "");
    dirty = true;
    loaded = true;
  }

  /** @param {ExalabTokenStorageMode} nextStorage */
  function setStorageMode(nextStorage) {
    storageMode = nextStorage === "local" ? "local" : "session";
    dirty = true;
    loaded = true;
  }

  function restoreDefaultUrl() {
    baseUrl = DEFAULT_EXALAB_BRIDGE_BASE_URL;
    dirty = true;
    loaded = true;
  }

  function clearSessionTokenIfVolatile() {
    if (storageMode === "session") {
      tokenValue = "";
      loaded = false;
      dirty = false;
    }
  }

  /** @returns {Promise<ExalabConfigSnapshot>} */
  async function load() {
    try {
      const [meta, syslabMeta, sessionTok, localTok] = await Promise.all([
        loadStoredValue(EXALAB_CONFIG_META_KEY),
        loadStoredValue(SYSLAB_CONFIG_META_KEY),
        loadSessionValue(EXALAB_TOKEN_KEY),
        loadStoredValue(EXALAB_TOKEN_KEY),
      ]);
      if (dirty) {
        loaded = true;
        return getSnapshot();
      }
      const metaRec =
        meta && typeof meta === "object" && !Array.isArray(meta)
          ? /** @type {Record<string, unknown>} */ (meta)
          : null;
      const syslabRec =
        syslabMeta && typeof syslabMeta === "object" && !Array.isArray(syslabMeta)
          ? /** @type {Record<string, unknown>} */ (syslabMeta)
          : null;

      if (metaRec) {
        if (metaRec.mode === "bridge" || metaRec.mode === "direct") {
          mode = metaRec.mode;
        }
        const clean = normalizeExalabBridgeBaseUrl(metaRec.baseUrl);
        if (clean) baseUrl = clean;
        if (metaRec.storageMode === "local" || metaRec.storageMode === "session") {
          storageMode = metaRec.storageMode;
        }
      } else if (syslabRec) {
        // Inherit custom Mac Mini ngrok tunnel URL from SYSLAB when Exalab bridge has no saved URL yet.
        const inherited = normalizeExalabBridgeBaseUrl(syslabRec.baseUrl);
        if (inherited) baseUrl = inherited;
      }

      tokenValue = String(sessionTok || localTok || "").trim();
      loaded = true;
    } catch {
      loaded = true;
    }
    return getSnapshot();
  }

  /** @returns {Promise<ExalabConfigSnapshot>} */
  async function ensureLoaded() {
    return loaded ? getSnapshot() : await load();
  }

  /** @returns {{ ok: true, mode: ExalabTransportMode, baseUrl: string, token: string } | { ok: false, error: string }} */
  function validateCurrent() {
    if (mode === "direct") {
      return { ok: true, mode: "direct", baseUrl, token: "" };
    }
    const cleanUrl = normalizeExalabBridgeBaseUrl(baseUrl);
    if (!cleanUrl) {
      return {
        ok: false,
        error: "URL del puente inválida. Usa https://… (o http://127.0.0.1 / localhost).",
      };
    }
    const tokCheck = validateExalabBridgeToken(tokenValue);
    if (!tokCheck.ok) {
      return {
        ok: false,
        error: tokCheck.error || "Token del puente Exalab inválido.",
      };
    }
    baseUrl = cleanUrl;
    tokenValue = tokCheck.token;
    return { ok: true, mode: "bridge", baseUrl, token: tokenValue };
  }

  /**
   * @param {{ showFeedback?: boolean }} [opts]
   * @returns {Promise<{ ok: true, mode: ExalabTransportMode, baseUrl: string, token: string } | { ok: false, error: string }>}
   */
  async function persist({ showFeedback = true } = {}) {
    const valid = validateCurrent();
    if (!valid.ok) return valid;

    const savedBaseUrl = normalizeExalabBridgeBaseUrl(baseUrl) || DEFAULT_EXALAB_BRIDGE_BASE_URL;
    saveStoredValue(EXALAB_CONFIG_META_KEY, {
      mode,
      baseUrl: savedBaseUrl,
      storageMode,
    });

    if (mode === "bridge") {
      if (storageMode === "local") {
        saveStoredValue(EXALAB_TOKEN_KEY, tokenValue);
        await removeSessionValue(EXALAB_TOKEN_KEY);
      } else {
        await saveSessionValue(EXALAB_TOKEN_KEY, tokenValue);
        await removeStoredValue(EXALAB_TOKEN_KEY);
      }
    }

    if (showFeedback) {
      if (mode === "direct") {
        showToast("Exalab configurado en modo Chrome local");
      } else {
        showToast(
          storageMode === "local"
            ? "Puente Exalab guardado en este navegador"
            : "Puente Exalab guardado solo en RAM de sesión"
        );
      }
    }
    return valid;
  }

  async function clearToken() {
    tokenValue = "";
    await Promise.all([
      removeSessionValue(EXALAB_TOKEN_KEY),
      removeStoredValue(EXALAB_TOKEN_KEY),
    ]);
  }

  /** @param {{ interactive?: boolean }} [opts] */
  async function ensureHostPermission({ interactive = false } = {}) {
    const originPattern = getActiveOriginPattern();
    if (!originPattern) return false;
    const already = await hasPermission(originPattern);
    if (already) return true;
    if (!interactive) return false;
    const granted = await requestPermission(originPattern);
    if (!granted) {
      showToast(`Permiso para ${originPattern} no otorgado`);
    }
    return granted;
  }

  return {
    getSnapshot,
    getMode,
    getActiveOriginPattern,
    getBridgeOriginPattern,
    setMode,
    setBaseUrl,
    setTokenValue,
    setStorageMode,
    restoreDefaultUrl,
    clearSessionTokenIfVolatile,
    load,
    ensureLoaded,
    validateCurrent,
    persist,
    clearToken,
    ensureHostPermission,
  };
}
