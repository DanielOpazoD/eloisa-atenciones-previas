/**
 * MV3 Service Worker: Eloísa tab selection, auto-injection, and RPC routing.
 * Structured via `rankCandidateTabs` + `createBackgroundController` so Node unit
 * tests can verify routing and fallback behavior directly without Chrome.
 */
((root) => {
  const ELOISA_ORIGIN = "https://clinicohangaroa.eloisa.cl";
  const ELOISA_ORIGIN_PATTERN = `${ELOISA_ORIGIN}/*`;
  const ELOISA_MAIN_URL = `${ELOISA_ORIGIN}/main`;

  /** @param {string} dbName */
  function defaultDeleteVaultDb(dbName) {
    if (!dbName) return;
    try {
      if (typeof indexedDB !== "undefined" && typeof indexedDB.deleteDatabase === "function") {
        indexedDB.deleteDatabase(dbName);
      }
    } catch {
      // Best-effort local encrypted vault cleanup on logout
    }
  }

  /**
   * Canonical list of CSS & JS files injected into Eloísa tabs.
   * Verified for exact parity against `manifest.json` in `tests/background.test.mjs`.
   */
  const INPAGE_CSS_FILES = Object.freeze([
    "inpage/eloisa-compat.css",
    "inpage/eloisa-inpage.css",
  ]);

  const INPAGE_SCRIPT_FILES = Object.freeze([
    "lib/rayen-contracts.js",
    "lib/rayen-catalogs.js",
    "inpage/dom.js",
    "inpage/rayen-dom-reader.js",
    "inpage/rayen-patient-catalogs.js",
    "inpage/rayen-write-handlers.js",
    "inpage/rayen-recipe-write-handlers.js",
    "inpage/rayen-oap-handlers.js",
    "inpage/rayen-clinical-orders-handlers.js",
    "inpage/rayen-action-handlers.js",
    "inpage/rayen-read-client.js",
    "content.js",
    "inpage/recipe-form-driver.js",
    "inpage/recipe-copier-view.js",
    "inpage/recipe-copier.js",
    "inpage/clinical-accelerators.js",
    "inpage/diagnosis-copier.js",
    "inpage/encounter-quick-nav.js",
    "inpage/encounter-ux.js",
    "inpage/agenda-ux.js",
  ]);

  /**
   * @typedef {{ id?: number, windowId?: number, active?: boolean, discarded?: boolean, status?: string, url?: string, lastAccessed?: number }} CandidateTab
   * @typedef {{ id?: string, url?: string, tab?: { id?: number, url?: string } }} BgMessageSender
   */

  /** @param {CandidateTab[]} tabs @param {number | null | undefined} focusedWindowId */
  function rankCandidateTabs(tabs, focusedWindowId) {
    return [...(Array.isArray(tabs) ? tabs : [])].sort((a, b) => {
      /** @param {CandidateTab} tab */
      const score = (tab) => {
        let s = 0;
        const url = String(tab.url || "").toLowerCase();
        if (tab.discarded) s -= 2500;
        if (url.includes("/login")) s -= 1500;
        if (url.includes("/main")) s += 500;
        if (focusedWindowId != null && tab.windowId === focusedWindowId && tab.active) s += 400;
        else if (focusedWindowId != null && tab.windowId === focusedWindowId) s += 200;
        if (tab.active) s += 100;
        return s;
      };
      const diff = score(b) - score(a);
      if (diff !== 0) return diff;
      return (b.lastAccessed || 0) - (a.lastAccessed || 0);
    });
  }

  /**
   * @param {{
   *   chromeApi: typeof chrome,
   *   contracts: EloisaContractsApi,
   *   aiProviders?: EloisaAiProvidersApi | null,
   *   mmradApi?: EloisaMmradApi | null,
   *   syslabApi?: EloisaSyslabApi | null,
   *   exalabBridgeApi?: EloisaExalabBridgeApi | null,
   *   exalabAutoSyncApi?: EloisaExalabAutoSyncApi | null,
   *   firebaseApi?: EloisaFirebaseApi | null,
   *   fetchImpl?: typeof fetch | null,
   *   delay?: (ms: number) => Promise<void>,
   *   keepaliveIntervalMs?: number,
   *   deleteVaultDb?: () => Promise<unknown> | void,
   * }} deps
   */
  function createBackgroundController({
    chromeApi,
    contracts,
    aiProviders = null,
    mmradApi = null,
    syslabApi = null,
    exalabBridgeApi = null,
    exalabAutoSyncApi = null,
    firebaseApi = null,
    fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
    delay = (ms) => new Promise((r) => setTimeout(r, ms)),
    keepaliveIntervalMs = 20000,
    deleteVaultDb = () => defaultDeleteVaultDb(contracts?.VAULT_DB_NAME),
  }) {
    const { ERROR_CODES, RUNTIME_EVENTS } = contracts;

    async function configureSidePanelBehavior() {
      try {
        if (chromeApi.sidePanel && chromeApi.sidePanel.setPanelBehavior) {
          await chromeApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
        }
      } catch (err) {
        console.warn("[Eloisa-AP] Could not set side panel behavior:", err);
      }
    }

    /** @param {number} tabId */
    async function injectInPageSuite(tabId) {
      await chromeApi.scripting
        .insertCSS({ target: { tabId }, files: [...INPAGE_CSS_FILES] })
        .catch(() => {});
      await chromeApi.scripting
        .executeScript({ target: { tabId }, files: [...INPAGE_SCRIPT_FILES] })
        .catch(() => {});
    }

    async function injectCompatIntoOpenEloisaTabs() {
      try {
        const tabs = await chromeApi.tabs.query({ url: ELOISA_ORIGIN_PATTERN });
        for (const tab of tabs) {
          if (!tab.id) continue;
          injectInPageSuite(tab.id).catch(() => {});
        }
      } catch {
        // Best-effort for already-open tabs
      }
    }

    async function getCandidateEloisaTabs() {
      const [tabs, lastWindow] = await Promise.all([
        chromeApi.tabs.query({ url: ELOISA_ORIGIN_PATTERN }),
        chromeApi.windows.getLastFocused().catch(() => null),
      ]);
      const focusedWindowId = lastWindow ? lastWindow.id : null;
      return rankCandidateTabs(tabs, focusedWindowId);
    }

    /** @param {number} tabId @param {unknown} payload */
    async function sendToTabWithAutoInject(tabId, payload) {
      try {
        return await chromeApi.tabs.sendMessage(tabId, payload);
      } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        if (
          msg.includes("Receiving end does not exist") ||
          msg.includes("Could not establish connection")
        ) {
          await chromeApi.scripting
            .insertCSS({
              target: { tabId },
              files: [...INPAGE_CSS_FILES],
            })
            .catch(() => {});
          await chromeApi.scripting.executeScript({
            target: { tabId },
            files: [...INPAGE_SCRIPT_FILES],
          });
          await delay(80);
          try {
            return await chromeApi.tabs.sendMessage(tabId, payload);
          } catch (retryErr) {
            const retryMsg = String(retryErr && retryErr.message ? retryErr.message : retryErr);
            if (
              retryMsg.includes("Receiving end does not exist") ||
              retryMsg.includes("Could not establish connection")
            ) {
              await delay(140);
              return await chromeApi.tabs.sendMessage(tabId, payload);
            }
            throw retryErr;
          }
        }
        throw err;
      }
    }

    /** @param {unknown} payload */
    async function handleBridgeCall(payload) {
      const tabs = await getCandidateEloisaTabs();
      if (!tabs.length) {
        return {
          ok: false,
          code: ERROR_CODES.NO_ELOISA_TAB,
          error: "No hay ninguna pestaña abierta en clinicohangaroa.eloisa.cl.",
        };
      }

      const reqObj = payload && typeof payload === "object" ? /** @type {Record<string, unknown>} */ (payload) : null;
      const isGetSession = Boolean(reqObj && reqObj.action === contracts.ACTIONS.GET_SESSION);
      /** @type {Record<string, unknown> | null} */
      let lastResponse = null;

      for (const tab of tabs) {
        if (!tab.id) continue;
        try {
          const response = await sendToTabWithAutoInject(tab.id, payload);
          if (response && response.ok) {
            // For GET_SESSION, keep checking remaining tabs if this tab is not logged in
            if (isGetSession && !response.session?.loggedIn) {
              lastResponse = { ...response, tabId: tab.id, tabUrl: tab.url };
              continue;
            }
            return { ...response, tabId: tab.id, tabUrl: tab.url };
          }
          lastResponse = {
            ...(response || { ok: false, error: "Sin respuesta desde Eloísa." }),
            tabId: tab.id,
            tabUrl: tab.url,
          };
          // Only try other open tabs when this tab is not yet authenticated.
          if (!response || response.code !== ERROR_CODES.NOT_LOGGED_IN) {
            return lastResponse;
          }
        } catch (err) {
          lastResponse = {
            ok: false,
            code: ERROR_CODES.TAB_COMMUNICATION_ERROR,
            error: String(err && err.message ? err.message : err),
            tabId: tab.id,
          };
        }
      }

      return (
        lastResponse || {
          ok: false,
          code: ERROR_CODES.NO_ELOISA_TAB,
          error: "No fue posible conectar con una pestaña activa de Eloísa.",
        }
      );
    }

    async function openOrFocusEloisaTab() {
      const tabs = await getCandidateEloisaTabs();
      const tab = tabs[0];
      if (tab && tab.id) {
        await chromeApi.tabs.update(tab.id, { active: true });
        if (tab.windowId) {
          await chromeApi.windows.update(tab.windowId, { focused: true });
        }
        return { ok: true, tabId: tab.id, created: false };
      }
      const created = await chromeApi.tabs.create({ url: ELOISA_MAIN_URL, active: true });
      return { ok: true, tabId: created.id, created: true };
    }

    /** @param {readonly string[]} origins */
    async function hasOriginPermissions(origins) {
      if (!chromeApi?.permissions?.contains) return true;
      try {
        return Boolean(await chromeApi.permissions.contains({ origins: [...origins] }));
      } catch {
        return false;
      }
    }

    /** @param {string} code @param {string} error @param {Record<string, unknown>} [extra] */
    const fail = (code, error, extra) => ({ ok: false, code, error, ...extra });

    /** @param {unknown} payload @param {{ isTest?: boolean }} [opts] */
    async function handleAiRequest(payload, { isTest = false } = {}) {
      if (!aiProviders) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo de proveedores IA no disponible en el service worker.");
      const reqPayload = payload && typeof payload === "object" ? /** @type {Record<string, unknown>} */ (payload) : {};
      const providerDef = aiProviders.getAiProvider(String(reqPayload.provider || ""));
      if (!providerDef) return fail(ERROR_CODES.AI_INVALID_CONFIG, "Proveedor de IA no soportado.");
      if (!(await hasOriginPermissions([providerDef.originPattern]))) {
        return fail(ERROR_CODES.AI_PERMISSION_DENIED, `Autoriza primero el acceso a ${providerDef.label} (${providerDef.originPattern}).`, {
          originPattern: providerDef.originPattern,
          provider: providerDef.id,
        });
      }

      if (isTest) {
        return await aiProviders.testAiProviderConnection({
          fetchImpl,
          provider: providerDef.id,
          apiKey: reqPayload.apiKey,
          model: reqPayload.model,
          timeoutMs: reqPayload.timeoutMs,
        });
      }

      return await aiProviders.executeAiCompletion({
        fetchImpl,
        provider: providerDef.id,
        apiKey: reqPayload.apiKey,
        model: reqPayload.model,
        systemPrompt: reqPayload.systemPrompt,
        userPrompt: reqPayload.userPrompt,
        maxTokens: reqPayload.maxTokens,
        temperature: reqPayload.temperature,
        timeoutMs: reqPayload.timeoutMs,
      });
    }

    /**
     * Executes MMRAD RIS queries/reports/PDFs directly from the service worker using the
     * clinician's own live Chrome session on `https://ris.mmrad.cl` (zero stored passwords).
     * @param {string} type @param {unknown} reqPayload
     */
    async function handleMmradRequest(type, reqPayload) {
      if (!mmradApi) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo MMRAD no disponible en el service worker.");
      if (typeof fetchImpl !== "function") return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");
      if (!(await hasOriginPermissions([mmradApi.MMRAD_ORIGIN_PATTERN]))) {
        return fail(ERROR_CODES.MMRAD_PERMISSION_DENIED, "Autoriza el acceso opcional a ris.mmrad.cl para consultar imágenes e informes.");
      }

      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};
      if (type === RUNTIME_EVENTS.MMRAD_SEARCH) {
        return await mmradApi.searchMmradExams({
          fetchImpl,
          rut: payload.rut,
          patientName: payload.patientName,
          includeAltDv: Boolean(payload.includeAltDv),
          dateFrom: payload.dateFrom,
          dateTo: payload.dateTo,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.MMRAD_REPORT) {
        return await mmradApi.fetchMmradReport({
          fetchImpl,
          reportUrl: payload.reportUrl,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.MMRAD_PDF) {
        return await mmradApi.fetchMmradPdf({
          fetchImpl,
          pdfUrl: payload.pdfUrl,
          fileName: payload.fileName,
          timeoutMs: payload.timeoutMs,
        });
      }
      return {
        ok: false,
        code: ERROR_CODES.MMRAD_ERROR,
        error: "Acción MMRAD desconocida.",
      };
    }

    /**
     * Prevents Chrome MV3 service-worker idle termination (~30 s) during slower
     * upstream SYSLAB scrapes (up to 4 sequential 20 s hops for PDF/details).
     * @template T
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async function withWorkerKeepalive(fn) {
      const intervalMs = Number(keepaliveIntervalMs);
      /** @type {ReturnType<typeof setInterval> | null} */
      let timer = null;
      if (intervalMs > 0 && typeof setInterval === "function") {
        timer = setInterval(() => {
          try {
            if (typeof chromeApi?.runtime?.getPlatformInfo === "function") {
              Promise.resolve(chromeApi.runtime.getPlatformInfo()).catch(() => {});
            } else if (typeof chromeApi?.storage?.session?.get === "function") {
              Promise.resolve(chromeApi.storage.session.get("__eloisa_keepalive")).catch(() => {});
            }
          } catch {
            // Best-effort keepalive ping
          }
        }, intervalMs);
      }
      try {
        return await fn();
      } finally {
        if (timer != null) clearInterval(timer);
      }
    }

    /**
     * Routes SYSLAB Mac Mini bridge requests through the MV3 Service Worker with
     * least-privilege optional_host_permissions enforcement and Bearer token hygiene.
     * @param {string} type @param {unknown} reqPayload
     */
    async function handleSyslabRequest(type, reqPayload) {
      if (!syslabApi) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo SYSLAB no disponible en el service worker.");
      if (typeof fetchImpl !== "function") return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");

      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};
      const baseUrl = syslabApi.normalizeSyslabBaseUrl(
        String(payload.baseUrl || syslabApi.DEFAULT_SYSLAB_BASE_URL)
      );
      const originPattern = baseUrl ? syslabApi.getSyslabOriginPattern(baseUrl) : null;
      if (!baseUrl || !originPattern) {
        return fail(ERROR_CODES.SYSLAB_INVALID_CONFIG, "URL del puente SYSLAB inválida. Debe ser HTTPS (o localhost/127.0.0.1).");
      }

      if (!(await hasOriginPermissions([originPattern]))) {
        return fail(ERROR_CODES.SYSLAB_PERMISSION_DENIED, `Autoriza primero el acceso opcional al puente SYSLAB (${originPattern}).`, { originPattern });
      }

      return await withWorkerKeepalive(async () => {
        if (type === RUNTIME_EVENTS.SYSLAB_HEALTH) {
          return await syslabApi.checkSyslabHealth({
            fetchImpl,
            baseUrl,
            token: payload.token,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_SEARCH) {
          return await syslabApi.searchSyslabExams({
            fetchImpl,
            baseUrl,
            token: payload.token,
            rut: payload.rut,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_DETAILS) {
          return await syslabApi.fetchSyslabDetails({
            fetchImpl,
            baseUrl,
            token: payload.token,
            links: payload.links,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_PDF) {
          return await syslabApi.fetchSyslabPdf({
            fetchImpl,
            baseUrl,
            token: payload.token,
            link: payload.link,
            fileName: payload.fileName,
            timeoutMs: payload.timeoutMs,
          });
        }
        return {
          ok: false,
          code: ERROR_CODES.SYSLAB_ERROR,
          error: "Acción SYSLAB desconocida.",
        };
      });
    }

    /**
     * Routes Exalab Mac Mini bridge requests through the MV3 Service Worker with
     * least-privilege optional_host_permissions enforcement and Bearer token hygiene.
     * @param {string} type @param {Record<string, unknown> | null | undefined} reqPayload
     */
    async function handleExalabRequest(type, reqPayload) {
      if (!exalabBridgeApi) {
        return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Módulo puente Exalab no disponible en el service worker." };
      }
      if (typeof fetchImpl !== "function") {
        return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Fetch no disponible en el entorno de ejecución." };
      }
      const payload = reqPayload && typeof reqPayload === "object" ? reqPayload : {};
      const baseUrl = exalabBridgeApi.normalizeExalabBridgeBaseUrl(
        payload.baseUrl || exalabBridgeApi.DEFAULT_EXALAB_BRIDGE_BASE_URL
      );
      const originPattern = baseUrl ? exalabBridgeApi.getExalabBridgeOriginPattern(baseUrl) : null;
      if (!baseUrl || !originPattern) {
        return { ok: false, code: ERROR_CODES.EXALAB_INVALID_CONFIG, error: "URL del puente Exalab inválida. Debe ser HTTPS (o localhost/127.0.0.1)." };
      }
      if (!(await hasOriginPermissions([originPattern]))) {
        return { ok: false, code: ERROR_CODES.EXALAB_PERMISSION_DENIED, originPattern, error: `Autoriza primero el acceso opcional al puente Exalab (${originPattern}).` };
      }
      const token = String(payload.token || "");
      const timeoutMs = typeof payload.timeoutMs === "number" ? payload.timeoutMs : undefined;
      return await withWorkerKeepalive(async () => {
        if (type === RUNTIME_EVENTS.EXALAB_HEALTH) {
          return await exalabBridgeApi.checkExalabBridgeHealth({ fetchImpl, baseUrl, token, timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_SEARCH) {
          return await exalabBridgeApi.searchExalabBridgeExams({ fetchImpl, baseUrl, token, rut: String(payload.rut || ""), timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_PDF) {
          return await exalabBridgeApi.fetchExalabBridgePdf({ fetchImpl, baseUrl, token, source: String(payload.source || ""), id: String(payload.id || ""), rut: String(payload.rut || ""), fileName: typeof payload.fileName === "string" ? payload.fileName : undefined, timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_SYNC_SESSION) {
          if (!exalabAutoSyncApi) return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Auto-sync Exalab no disponible." };
          return await exalabAutoSyncApi.syncExalabFromChrome({ chromeApi, fetchImpl, exalabBridgeApi, baseUrl, token, timeoutMs });
        }
        return { ok: false, code: ERROR_CODES.EXALAB_ERROR, error: "Acción puente Exalab desconocida." };
      });
    }

    /**
     * Optional extension account (Firebase REST). The payload the panel sends is already
     * encrypted client-side; this hop only enforces the optional host permissions.
     * @param {unknown} reqPayload
     */
    async function handleFirebaseRequest(reqPayload) {
      if (!firebaseApi) {
        return {
          ok: false,
          code: ERROR_CODES.BACKGROUND_ERROR,
          error: "Módulo de cuenta no disponible en el service worker.",
        };
      }
      if (!(await hasOriginPermissions(firebaseApi.FIREBASE_ORIGIN_PATTERNS))) {
        return {
          ok: false,
          code: ERROR_CODES.FIREBASE_PERMISSION_DENIED,
          error: "Autoriza primero el acceso opcional a Firebase desde «Cuenta y sincronización».",
        };
      }
      return await withWorkerKeepalive(() =>
        firebaseApi.executeFirebaseOperation({ fetchImpl, tabsApi: chromeApi.tabs || null, payload: reqPayload })
      );
    }

    /** @param {BgMessageSender | null | undefined} sender */
    function isExtensionPageSender(sender) {
      if (!sender || typeof sender !== "object") return false;
      if (sender.tab) return false;
      if (sender.id && chromeApi.runtime?.id && sender.id !== chromeApi.runtime.id) return false;
      return true;
    }

    /** @param {BgMessageSender | null | undefined} sender */
    function isEloisaTabSender(sender) {
      if (!sender || typeof sender !== "object" || !sender.tab) return false;
      if (sender.id && chromeApi.runtime?.id && sender.id !== chromeApi.runtime.id) return false;
      const tabUrl = sender.tab.url || sender.url || "";
      // Deliberately permissive when the URL is unknown: these senders can only
      // trigger a cache purge or a payload-free refresh hint, and dropping a
      // genuine logout would leave clinical data cached.
      if (!tabUrl) return true;
      try {
        return new URL(tabUrl).origin === ELOISA_ORIGIN;
      } catch {
        return false;
      }
    }

    /** @param {(res?: unknown) => void} sendResponse @param {string} [code] */
    function rejectUnauthorizedSender(sendResponse, code = ERROR_CODES.BACKGROUND_ERROR) {
      try {
        sendResponse({
          ok: false,
          code,
          error: "Origen no autorizado para esta operación.",
        });
      } catch {
        // Ignore disconnected sender
      }
      return false;
    }

    /** @param {Record<string, unknown> | null | undefined} message @param {BgMessageSender | null | undefined} sender @param {(res?: unknown) => void} sendResponse */
    function onMessage(message, sender, sendResponse) {
      const msgType = typeof message?.type === "string" ? message.type : "";
      if (!message || !msgType) return false;
      const msgPayload =
        message.payload && typeof message.payload === "object"
          ? /** @type {Record<string, unknown>} */ (message.payload)
          : null;

      if (msgType === RUNTIME_EVENTS.BRIDGE_CALL) {
        if (!isExtensionPageSender(sender)) return rejectUnauthorizedSender(sendResponse);
        handleBridgeCall(message.payload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.BACKGROUND_ERROR,
              error: String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (msgType === RUNTIME_EVENTS.OPEN_OR_FOCUS_TAB) {
        if (!isExtensionPageSender(sender)) return rejectUnauthorizedSender(sendResponse);
        openOrFocusEloisaTab()
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              error: String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.AI_COMPLETE ||
        msgType === RUNTIME_EVENTS.AI_TEST_CONNECTION
      ) {
        if (!isExtensionPageSender(sender)) return rejectUnauthorizedSender(sendResponse);
        handleAiRequest(message.payload, {
          isTest: msgType === RUNTIME_EVENTS.AI_TEST_CONNECTION,
        })
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.BACKGROUND_ERROR,
              error: aiProviders
                ? aiProviders.sanitizeErrorMessage(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.apiKey === "string" ? msgPayload.apiKey : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.MMRAD_SEARCH ||
        msgType === RUNTIME_EVENTS.MMRAD_REPORT ||
        msgType === RUNTIME_EVENTS.MMRAD_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.MMRAD_ERROR);
        }
        handleMmradRequest(msgType, message.payload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.MMRAD_ERROR,
              error: String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.SYSLAB_HEALTH ||
        msgType === RUNTIME_EVENTS.SYSLAB_SEARCH ||
        msgType === RUNTIME_EVENTS.SYSLAB_DETAILS ||
        msgType === RUNTIME_EVENTS.SYSLAB_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.SYSLAB_ERROR);
        }
        handleSyslabRequest(msgType, message.payload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.SYSLAB_ERROR,
              error: syslabApi
                ? syslabApi.sanitizeSyslabError(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.token === "string" ? msgPayload.token : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.EXALAB_HEALTH ||
        msgType === RUNTIME_EVENTS.EXALAB_SEARCH ||
        msgType === RUNTIME_EVENTS.EXALAB_PDF ||
        msgType === RUNTIME_EVENTS.EXALAB_SYNC_SESSION
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.EXALAB_ERROR);
        }
        handleExalabRequest(msgType, msgPayload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.EXALAB_ERROR,
              error: exalabBridgeApi
                ? exalabBridgeApi.sanitizeExalabBridgeError(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.token === "string" ? msgPayload.token : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (msgType === RUNTIME_EVENTS.FIREBASE_CALL) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.FIREBASE_ERROR);
        }
        handleFirebaseRequest(message.payload)
          .then((res) => sendResponse(res))
          .catch(() =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.FIREBASE_ERROR,
              error: "Error al comunicarse con Firebase.",
            })
          );
        return true;
      }

      if (msgType === RUNTIME_EVENTS.SESSION_CHANGED) {
        if (!isEloisaTabSender(sender)) return false;
        const msgSession =
          message.session && typeof message.session === "object"
            ? /** @type {{ loggedIn?: boolean }} */ (message.session)
            : null;
        if (!msgSession || !msgSession.loggedIn) {
          try {
            const p = chromeApi.storage?.session?.clear?.();
            if (p && typeof p.catch === "function") p.catch(() => {});
          } catch {
            // Best-effort RAM session purge even when side panel is closed
          }
          try {
            deleteVaultDb();
          } catch {
            // Best-effort encrypted vault purge even when side panel is closed
          }
        }
        chromeApi.runtime
          .sendMessage({
            type: RUNTIME_EVENTS.SESSION_BROADCAST,
            session: message.session || null,
            tabId: sender && sender.tab ? sender.tab.id : null,
          })
          .catch(() => {
            // Side panel may be closed; ignore cleanly.
          });
        return false;
      }

      if (msgType === RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED) {
        if (!isEloisaTabSender(sender)) return false;
        chromeApi.runtime
          .sendMessage({
            type: RUNTIME_EVENTS.ACTIVE_PATIENT_BROADCAST,
            tabId: sender && sender.tab ? sender.tab.id : null,
          })
          .catch(() => {
            // Side panel may be closed; ignore cleanly.
          });
        return false;
      }

      return false;
    }

    return {
      configureSidePanelBehavior,
      injectInPageSuite,
      injectCompatIntoOpenEloisaTabs,
      getCandidateEloisaTabs,
      handleBridgeCall,
      handleAiRequest,
      handleMmradRequest,
      handleSyslabRequest,
      handleExalabRequest,
      handleFirebaseRequest,
      openOrFocusEloisaTab,
      onMessage,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = {
      rankCandidateTabs,
      createBackgroundController,
      INPAGE_CSS_FILES,
      INPAGE_SCRIPT_FILES,
    };
    return;
  }

  // Service worker runtime registration
  if (typeof importScripts === "function") {
    importScripts(
      "lib/rayen-contracts.js",
      "lib/ai/providers.js",
      "lib/mmrad-parser.js",
      "lib/mmrad.js",
      "lib/mac-bridge-http.js",
      "lib/syslab.js",
      "lib/exalab-bridge.js",
      "lib/exalab-auto-sync.js",
      "lib/firebase.js"
    );
  }

  const controller = createBackgroundController({
    chromeApi: chrome,
    contracts: root.EloisaContracts,
    aiProviders: root.EloisaAiProviders,
    mmradApi: root.EloisaMmrad,
    syslabApi: root.EloisaSyslab,
    exalabBridgeApi: root.EloisaExalabBridge,
    exalabAutoSyncApi: root.EloisaExalabAutoSync,
    firebaseApi: root.EloisaFirebase,
  });
  root.EloisaExalabAutoSync?.installExalabAutoSyncWatcher?.({
    chromeApi: chrome,
    exalabBridgeApi: root.EloisaExalabBridge,
    runtimeEvents: root.EloisaContracts.RUNTIME_EVENTS,
  });

  chrome.runtime.onInstalled.addListener(() => {
    controller.configureSidePanelBehavior();
    controller.injectCompatIntoOpenEloisaTabs();
  });

  chrome.runtime.onStartup.addListener(() => {
    controller.configureSidePanelBehavior();
    controller.injectCompatIntoOpenEloisaTabs();
  });

  controller.configureSidePanelBehavior();
  chrome.runtime.onMessage.addListener(controller.onMessage);

  // When an Eloísa tab finishes loading or navigates to /main, ensure the full in-page suite is injected
  if (chrome.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const url = String(tab?.url || changeInfo?.url || "");
      if (changeInfo.status !== "complete" || !url.startsWith("https://clinicohangaroa.eloisa.cl/")) {
        return;
      }
      controller.injectInPageSuite(tabId).catch(() => {});
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
