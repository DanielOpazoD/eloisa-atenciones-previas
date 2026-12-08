/**
 * Shared local/session persistence & optional host-permission store for Mac Mini
 * Express bridges (SYSLAB and Exalab). Never mirrors Bearer tokens to browser
 * sync storage, zero DOM references, zero direct extension APIs, zero explicit `any`.
 */

/**
 * @typedef {"session" | "local"} BridgeTokenStorageMode
 * @typedef {"direct" | "bridge"} BridgeConnectionMode
 */

/**
 * @param {{
 *   metaKey: string,
 *   tokenKey: string,
 *   fallbackMetaKey?: string,
 *   defaultBaseUrl: string,
 *   directOriginPattern?: string,
 *   supportsMode?: boolean,
 *   normalizeBaseUrl: (raw: unknown) => string | null,
 *   getOriginPattern: (baseUrl?: unknown) => string | null,
 *   validateToken: (raw: unknown) => { ok: boolean, token: string, error?: string },
 *   invalidUrlError: string,
 *   invalidTokenError: string,
 *   toastLocalSaved: string,
 *   toastSessionSaved: string,
 *   toastDirectSaved?: string,
 *   hasPermission: (originPattern?: string) => Promise<boolean>,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, val: unknown) => unknown,
 *   removeStoredValue?: (key: string) => Promise<unknown>,
 *   loadSessionValue?: (key: string) => Promise<unknown>,
 *   saveSessionValue?: (key: string, val: unknown) => Promise<unknown>,
 *   removeSessionValue?: (key: string) => Promise<unknown>,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createBridgeConfigStore({
  metaKey,
  tokenKey,
  fallbackMetaKey = "",
  defaultBaseUrl,
  directOriginPattern = "",
  supportsMode = false,
  normalizeBaseUrl,
  getOriginPattern,
  validateToken,
  invalidUrlError,
  invalidTokenError,
  toastLocalSaved,
  toastSessionSaved,
  toastDirectSaved = "",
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
  /** @type {BridgeConnectionMode} */
  let mode = supportsMode ? "direct" : "bridge";
  let baseUrl = defaultBaseUrl;
  let tokenValue = "";
  /** @type {BridgeTokenStorageMode} */
  let storageMode = "session";
  let loaded = false;
  let dirty = false;

  /** @returns {string} */
  function getBridgeOriginPattern() {
    return getOriginPattern(baseUrl) || getOriginPattern(defaultBaseUrl) || "";
  }

  /** @returns {string} */
  function getActiveOriginPattern() {
    if (supportsMode && mode !== "bridge") return directOriginPattern;
    return getBridgeOriginPattern();
  }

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

  /** @returns {BridgeConnectionMode} */
  function getMode() {
    return mode;
  }

  /** @param {BridgeConnectionMode} nextMode */
  function setMode(nextMode) {
    if (!supportsMode) return;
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

  /** @param {BridgeTokenStorageMode} nextStorage */
  function setStorageMode(nextStorage) {
    storageMode = nextStorage === "local" ? "local" : "session";
    dirty = true;
    loaded = true;
  }

  function restoreDefaultUrl() {
    baseUrl = defaultBaseUrl;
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

  async function load() {
    try {
      const [meta, fallbackMeta, sessionTok, localTok] = await Promise.all([
        loadStoredValue(metaKey),
        fallbackMetaKey ? loadStoredValue(fallbackMetaKey) : Promise.resolve(undefined),
        loadSessionValue(tokenKey),
        loadStoredValue(tokenKey),
      ]);
      if (dirty) {
        loaded = true;
        return getSnapshot();
      }
      const metaRec =
        meta && typeof meta === "object" && !Array.isArray(meta)
          ? /** @type {Record<string, unknown>} */ (meta)
          : null;
      const fallbackRec =
        fallbackMeta && typeof fallbackMeta === "object" && !Array.isArray(fallbackMeta)
          ? /** @type {Record<string, unknown>} */ (fallbackMeta)
          : null;

      if (metaRec) {
        if (supportsMode && (metaRec.mode === "bridge" || metaRec.mode === "direct")) {
          mode = metaRec.mode;
        }
        const clean = normalizeBaseUrl(metaRec.baseUrl);
        if (clean) baseUrl = clean;
        if (metaRec.storageMode === "local" || metaRec.storageMode === "session") {
          storageMode = metaRec.storageMode;
        }
      } else if (fallbackRec) {
        const inherited = normalizeBaseUrl(fallbackRec.baseUrl);
        if (inherited) baseUrl = inherited;
      }

      tokenValue = String(sessionTok || localTok || "").trim();
      loaded = true;
    } catch {
      loaded = true;
    }
    return getSnapshot();
  }

  async function ensureLoaded() {
    return loaded ? getSnapshot() : await load();
  }

  /** @returns {{ ok: true, mode: BridgeConnectionMode, baseUrl: string, token: string } | { ok: false, error: string }} */
  function validateCurrent() {
    if (supportsMode && mode === "direct") {
      return { ok: true, mode: "direct", baseUrl, token: "" };
    }
    const cleanUrl = normalizeBaseUrl(baseUrl);
    if (!cleanUrl) {
      return { ok: false, error: invalidUrlError };
    }
    const tokCheck = validateToken(tokenValue);
    if (!tokCheck.ok) {
      return { ok: false, error: tokCheck.error || invalidTokenError };
    }
    baseUrl = cleanUrl;
    tokenValue = tokCheck.token;
    return { ok: true, mode: "bridge", baseUrl, token: tokenValue };
  }

  /**
   * @param {{ showFeedback?: boolean }} [opts]
   * @returns {Promise<{ ok: true, mode: BridgeConnectionMode, baseUrl: string, token: string } | { ok: false, error: string }>}
   */
  async function persist({ showFeedback = true } = {}) {
    const valid = validateCurrent();
    if (!valid.ok) return valid;

    const savedBaseUrl = normalizeBaseUrl(baseUrl) || defaultBaseUrl;
    saveStoredValue(
      metaKey,
      supportsMode
        ? { mode, baseUrl: savedBaseUrl, storageMode }
        : { baseUrl: savedBaseUrl, storageMode }
    );

    if (!supportsMode || mode === "bridge") {
      if (storageMode === "local") {
        saveStoredValue(tokenKey, tokenValue);
        await removeSessionValue(tokenKey);
      } else {
        await saveSessionValue(tokenKey, tokenValue);
        await removeStoredValue(tokenKey);
      }
    }

    if (showFeedback) {
      if (supportsMode && mode === "direct") {
        if (toastDirectSaved) showToast(toastDirectSaved);
      } else {
        showToast(storageMode === "local" ? toastLocalSaved : toastSessionSaved);
      }
    }
    return valid;
  }

  async function clearToken() {
    tokenValue = "";
    await Promise.all([removeSessionValue(tokenKey), removeStoredValue(tokenKey)]);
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
