// @ts-check
/**
 * Background Service Worker helper for zero-friction Exalab Mac mini session reconnection.
 *
 * Security invariants:
 *  - Uses Chrome's optional `cookies` permission + `https://exalab.saludoriente.cl/*` only after
 *    explicit user opt-in.
 *  - Reads strictly `PHPSESSID` and optional `cf_clearance` for `exalab.saludoriente.cl`.
 *  - Raw cookie values NEVER leave the service worker into UI/DOM/storage/logs; they travel
 *    strictly over HTTPS Bearer auth to the clinician's personal Mac mini bridge.
 *  - Never automates or stores ClaveÚnica credentials; only reflects a real login completed by
 *    the clinician in Chrome.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaExalabAutoSync = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const EXALAB_AUTO_SYNC_KEY = "eloisa_ap_exalab_auto_sync_v1";
  const EXALAB_CONFIG_META_KEY = "eloisa_ap_exalab_config_v1";
  const EXALAB_TOKEN_KEY = "eloisa_ap_exalab_token_v1";
  const EXALAB_COOKIE_URL = "https://exalab.saludoriente.cl/web_ssmo/index.php";
  const EXALAB_COOKIE_NAMES = Object.freeze(["PHPSESSID", "cf_clearance"]);
  const EXALAB_COOKIE_GRANT = Object.freeze({
    permissions: /** @type {const} */ (["cookies"]),
    origins: /** @type {const} */ (["https://exalab.saludoriente.cl/*"]),
  });

  /**
   * @typedef {{
   *   permissions?: {
   *     contains?: (p: { origins?: string[], permissions?: string[] }) => Promise<boolean>,
   *     onAdded?: { addListener?: (cb: () => void) => void },
   *   },
   *   cookies?: {
   *     get?: (d: { url: string, name: string }) => Promise<{ name?: string, value?: string, domain?: string } | null>,
   *     onChanged?: {
   *       addListener?: (cb: (ev: { removed?: boolean, cookie?: { name?: string, domain?: string } }) => void) => void,
   *     },
   *   },
   *   storage?: {
   *     local?: { get?: (key: string) => Promise<Record<string, unknown>> },
   *     session?: { get?: (key: string) => Promise<Record<string, unknown>> },
   *   },
   *   runtime?: {
   *     sendMessage?: (msg: Record<string, unknown>) => Promise<unknown>,
   *   },
   * }} ChromeAutoSyncLike
   */

  /** @param {ChromeAutoSyncLike | null | undefined} chromeApi */
  async function hasCookieGrant(chromeApi) {
    if (!chromeApi?.permissions?.contains) return Boolean(chromeApi?.cookies?.get);
    try {
      return Boolean(
        await chromeApi.permissions.contains({
          permissions: [...EXALAB_COOKIE_GRANT.permissions],
          origins: [...EXALAB_COOKIE_GRANT.origins],
        })
      );
    } catch {
      return false;
    }
  }

  /**
   * Reads `PHPSESSID` (+ optional `cf_clearance`) for `exalab.saludoriente.cl` by exact name
   * (`chrome.cookies.get` finds signed-in session cookies that `getAll({ url })` can omit).
   * @param {unknown} rawChromeApi
   * @returns {Promise<Array<{ name: string, value: string, domain: string }>>}
   */
  async function readExalabChromeCookies(rawChromeApi) {
    const chromeApi = /** @type {ChromeAutoSyncLike | null | undefined} */ (rawChromeApi);
    if (!chromeApi?.cookies?.get) return [];
    const results = await Promise.all(
      EXALAB_COOKIE_NAMES.map((name) =>
        chromeApi.cookies?.get?.({ url: EXALAB_COOKIE_URL, name }).catch(() => null)
      )
    );
    /** @type {Array<{ name: string, value: string, domain: string }>} */
    const out = [];
    for (const c of results) {
      const name = String(c?.name || "").trim();
      const value = String(c?.value || "").trim();
      const domain = String(c?.domain || "exalab.saludoriente.cl").trim().replace(/^\./, "").toLowerCase();
      if (!name || !value || domain !== "exalab.saludoriente.cl") continue;
      out.push({ name, value, domain: "exalab.saludoriente.cl" });
    }
    return out;
  }

  /**
   * Reads Exalab cookies inside the SW and pushes them to `POST /api/exalab/session/sync`.
   * @param {{
   *   chromeApi: unknown,
   *   fetchImpl?: typeof fetch | null,
   *   exalabBridgeApi: EloisaExalabBridgeApi,
   *   baseUrl?: string,
   *   token: string,
   *   userAgent?: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function syncExalabFromChrome({
    chromeApi,
    fetchImpl,
    exalabBridgeApi,
    baseUrl,
    token,
    userAgent = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "",
    timeoutMs,
  }) {
    const api = /** @type {ChromeAutoSyncLike | null | undefined} */ (chromeApi);
    if (!(await hasCookieGrant(api))) {
      return {
        ok: false,
        code: "EXALAB_COOKIE_PERMISSION_DENIED",
        error: "Autoriza el permiso opcional de sesión de Exalab para reconectar el puente automáticamente.",
      };
    }
    const cookies = await readExalabChromeCookies(api);
    if (!cookies.some((c) => c.name === "PHPSESSID")) {
      return {
        ok: false,
        code: "EXALAB_NO_LOCAL_COOKIE",
        hasCookie: false,
        error: "Inicia sesión primero con ClaveÚnica en la pestaña de Exalab.",
      };
    }
    return await exalabBridgeApi.syncExalabBridgeSession({
      fetchImpl,
      baseUrl,
      token,
      cookies,
      userAgent,
      timeoutMs,
    });
  }

  /**
   * Reads saved Exalab bridge credentials (`mode === "bridge"`, `baseUrl`, `token`, `autoSync`)
   * from extension storage without requiring the Side Panel to be open.
   * @param {ChromeAutoSyncLike | null | undefined} chromeApi
   * @param {EloisaExalabBridgeApi} exalabBridgeApi
   */
  async function loadSavedBridgeAutoConfig(chromeApi, exalabBridgeApi) {
    const readArea = async (
      /** @type {{ get?: (key: string) => Promise<Record<string, unknown>> } | undefined} */ area,
      /** @type {string} */ key
    ) => {
      if (!area?.get) return undefined;
      try {
        const res = await area.get(key);
        return res ? res[key] : undefined;
      } catch {
        return undefined;
      }
    };
    const autoFlag = await readArea(chromeApi?.storage?.local, EXALAB_AUTO_SYNC_KEY);
    if (autoFlag !== true) return null;

    const rawMeta = await readArea(chromeApi?.storage?.local, EXALAB_CONFIG_META_KEY);
    const meta = rawMeta && typeof rawMeta === "object" ? /** @type {Record<string, unknown>} */ (rawMeta) : null;
    if (!meta || meta.mode !== "bridge") return null;

    const baseUrl = exalabBridgeApi.normalizeExalabBridgeBaseUrl(
      meta.baseUrl || exalabBridgeApi.DEFAULT_EXALAB_BRIDGE_BASE_URL
    );
    const originPattern = baseUrl ? exalabBridgeApi.getExalabBridgeOriginPattern(baseUrl) : null;
    if (!baseUrl || !originPattern) return null;

    const rawToken =
      meta.storageMode === "session"
        ? await readArea(chromeApi?.storage?.session, EXALAB_TOKEN_KEY)
        : (await readArea(chromeApi?.storage?.local, EXALAB_TOKEN_KEY)) ??
          (await readArea(chromeApi?.storage?.session, EXALAB_TOKEN_KEY));
    const token =
      typeof rawToken === "string"
        ? rawToken.trim()
        : rawToken && typeof rawToken === "object" && typeof (/** @type {{ token?: unknown }} */ (rawToken)).token === "string"
          ? String((/** @type {{ token?: string }} */ (rawToken)).token).trim()
          : "";
    if (!exalabBridgeApi.validateExalabBridgeToken(token).ok) return null;
    return { baseUrl, originPattern, token };
  }

  /**
   * Installs a debounced `chrome.cookies.onChanged` watcher in the SW: whenever the clinician
   * completes ClaveÚnica login on `exalab.saludoriente.cl` (`PHPSESSID` set/rotated), pushes
   * the renewed session silently to the personal Mac mini bridge and notifies the Side Panel.
   * @param {{
   *   chromeApi: unknown,
   *   fetchImpl?: typeof fetch | null,
   *   exalabBridgeApi: EloisaExalabBridgeApi | null | undefined,
   *   runtimeEvents: { readonly EXALAB_SESSION_SYNCED: string },
   *   debounceMs?: number,
   * }} opts
   */
  function installExalabAutoSyncWatcher({
    chromeApi,
    fetchImpl,
    exalabBridgeApi,
    runtimeEvents,
    debounceMs = 1800,
  }) {
    const api = /** @type {ChromeAutoSyncLike | null | undefined} */ (chromeApi);
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null;
    let inFlight = false;
    let listening = false;

    const broadcast = (/** @type {Record<string, unknown>} */ payload) => {
      try {
        const p = api?.runtime?.sendMessage?.({
          type: runtimeEvents.EXALAB_SESSION_SYNCED,
          ...payload,
        });
        if (p && typeof p.catch === "function") p.catch(() => {});
      } catch {
        // Side panel closed; ignore cleanly.
      }
    };

    const runSilentSync = async () => {
      if (inFlight || !exalabBridgeApi) return;
      inFlight = true;
      try {
        const cfg = await loadSavedBridgeAutoConfig(api, exalabBridgeApi);
        if (!cfg) return;
        if (api?.permissions?.contains) {
          const okBridge = await api.permissions
            .contains({ origins: [cfg.originPattern] })
            .catch(() => false);
          if (!okBridge) return;
        }
        const res = await syncExalabFromChrome({
          chromeApi: api,
          fetchImpl,
          exalabBridgeApi,
          baseUrl: cfg.baseUrl,
          token: cfg.token,
        });
        broadcast({
          ok: Boolean(res?.ok),
          code: typeof res?.code === "string" ? res.code : res?.ok ? "OK" : "EXALAB_ERROR",
          sessionCheckedAt: typeof res?.sessionCheckedAt === "string" ? res.sessionCheckedAt : "",
          localSessionReady: res?.code === "EXALAB_SYNC_UNSUPPORTED",
          auto: true,
        });
      } catch {
        // Never crash SW on silent reconnect failure.
      } finally {
        inFlight = false;
      }
    };

    const scheduleSync = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void runSilentSync();
      }, debounceMs);
    };

    const attachCookieListener = () => {
      if (listening || !api?.cookies?.onChanged?.addListener) return;
      listening = true;
      api.cookies.onChanged.addListener((ev) => {
        if (ev?.removed) return;
        const name = String(ev?.cookie?.name || "");
        const domain = String(ev?.cookie?.domain || "").replace(/^\./, "").toLowerCase();
        if (name === "PHPSESSID" && domain === "exalab.saludoriente.cl") {
          scheduleSync();
        }
      });
    };

    attachCookieListener();
    api?.permissions?.onAdded?.addListener?.(() => attachCookieListener());

    return { triggerCheck: scheduleSync };
  }

  return {
    EXALAB_AUTO_SYNC_KEY,
    EXALAB_COOKIE_URL,
    EXALAB_COOKIE_GRANT,
    readExalabChromeCookies,
    syncExalabFromChrome,
    installExalabAutoSyncWatcher,
  };
});
