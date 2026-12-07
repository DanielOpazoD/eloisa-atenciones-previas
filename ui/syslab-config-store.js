/**
 * Persistence & host-permission controller for the SYSLAB bridge configuration
 * (URL, Bearer token in RAM session vs local storage, optional origin permission).
 * Twin of `ui/ai-config-store.js`: never mirrors tokens to browser sync storage,
 * zero DOM references, zero direct browser extension APIs.
 */
import {
  DEFAULT_SYSLAB_BASE_URL,
  normalizeSyslabBaseUrl,
  getSyslabOriginPattern,
  validateSyslabToken,
} from "../lib/clinical/syslab.js";

export const SYSLAB_CONFIG_META_KEY = "eloisa_ap_syslab_config_v1";
export const SYSLAB_TOKEN_KEY = "eloisa_ap_syslab_token_v1";

/**
 * @param {{
 *   hasPermission: (originPattern?: string) => Promise<boolean>,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<any>,
 *   saveStoredValue?: (key: string, val: any) => any,
 *   removeStoredValue?: (key: string) => Promise<any>,
 *   loadSessionValue?: (key: string) => Promise<any>,
 *   saveSessionValue?: (key: string, val: any) => Promise<any>,
 *   removeSessionValue?: (key: string) => Promise<any>,
 *   showToast?: (msg: string) => void,
 * }} deps
 */
export function createSyslabConfigStore({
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
  let baseUrl = DEFAULT_SYSLAB_BASE_URL;
  let tokenValue = "";
  /** @type {"session"|"local"} */
  let storageMode = "session";
  let loaded = false;

  function getActiveOriginPattern() {
    return getSyslabOriginPattern(baseUrl) || getSyslabOriginPattern(DEFAULT_SYSLAB_BASE_URL);
  }

  function getSnapshot() {
    return {
      baseUrl,
      tokenValue,
      storageMode,
      loaded,
      originPattern: getActiveOriginPattern(),
    };
  }

  function setBaseUrl(val) {
    baseUrl = val;
  }

  function setTokenValue(val) {
    tokenValue = val;
  }

  /** @param {"session"|"local"} mode */
  function setStorageMode(mode) {
    storageMode = mode;
  }

  function restoreDefaultUrl() {
    baseUrl = DEFAULT_SYSLAB_BASE_URL;
  }

  function clearSessionTokenIfVolatile() {
    if (storageMode === "session") {
      tokenValue = "";
      loaded = false;
    }
  }

  async function load() {
    try {
      const [meta, sessionTok, localTok] = await Promise.all([
        loadStoredValue(SYSLAB_CONFIG_META_KEY),
        loadSessionValue(SYSLAB_TOKEN_KEY),
        loadStoredValue(SYSLAB_TOKEN_KEY),
      ]);
      if (meta && typeof meta === "object") {
        const clean = normalizeSyslabBaseUrl(meta.baseUrl);
        if (clean) baseUrl = clean;
        if (meta.storageMode === "local" || meta.storageMode === "session") {
          storageMode = meta.storageMode;
        }
      }
      tokenValue = String(sessionTok || localTok || "").trim();
      loaded = true;
    } catch {
      loaded = true;
    }
    return getSnapshot();
  }

  function validateCurrent() {
    const cleanUrl = normalizeSyslabBaseUrl(baseUrl);
    if (!cleanUrl) {
      return {
        ok: false,
        error: "URL inválida. Usa https://… (o http://127.0.0.1 / localhost).",
      };
    }
    const tokCheck = validateSyslabToken(tokenValue);
    if (!tokCheck.ok) {
      return {
        ok: false,
        error: tokCheck.error || "Token SYSLAB inválido.",
      };
    }
    baseUrl = cleanUrl;
    tokenValue = tokCheck.token;
    return { ok: true, baseUrl, token: tokenValue };
  }

  async function persist({ showFeedback = true } = {}) {
    const valid = validateCurrent();
    if (!valid.ok) return valid;

    saveStoredValue(SYSLAB_CONFIG_META_KEY, {
      baseUrl,
      storageMode,
    });

    if (storageMode === "local") {
      saveStoredValue(SYSLAB_TOKEN_KEY, tokenValue);
      await removeSessionValue(SYSLAB_TOKEN_KEY);
    } else {
      await saveSessionValue(SYSLAB_TOKEN_KEY, tokenValue);
      await removeStoredValue(SYSLAB_TOKEN_KEY);
    }

    if (showFeedback) {
      showToast(
        storageMode === "local"
          ? "Token SYSLAB guardado en este navegador"
          : "Token SYSLAB guardado solo en RAM de sesión"
      );
    }
    return { ok: true, baseUrl, token: tokenValue };
  }

  async function clearToken() {
    tokenValue = "";
    await Promise.all([
      removeSessionValue(SYSLAB_TOKEN_KEY),
      removeStoredValue(SYSLAB_TOKEN_KEY),
    ]);
  }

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
    getActiveOriginPattern,
    setBaseUrl,
    setTokenValue,
    setStorageMode,
    restoreDefaultUrl,
    clearSessionTokenIfVolatile,
    load,
    validateCurrent,
    persist,
    clearToken,
    ensureHostPermission,
  };
}
