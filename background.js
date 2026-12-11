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
    "lib/rayen-contract-payloads.js",
    "lib/rayen-diagnosis-catalog.js",
    "lib/rayen-catalogs.js",
    "inpage/dom-controls.js",
    "inpage/dom.js",
    "inpage/rayen-dom-reader.js",
    "inpage/rayen-patient-catalogs.js",
    "inpage/rayen-write-handlers.js",
    "inpage/rayen-recipe-write-handlers.js",
    "inpage/rayen-oap-handlers.js",
    "inpage/rayen-activity-handlers.js",
    "inpage/rayen-clinical-orders-handlers.js",
    "inpage/rayen-lookup-handlers.js",
    "inpage/rayen-action-handlers.js",
    "inpage/rayen-read-client.js",
    "inpage/rayen-session-bridge.js",
    "content.js",
    "inpage/recipe-form-driver.js",
    "inpage/recipe-copier-view.js",
    "inpage/recipe-copier.js",
    "inpage/clinical-accelerators.js",
    "inpage/diagnosis-copier-view.js",
    "inpage/diagnosis-copier.js",
    "inpage/encounter-quick-nav.js",
    "inpage/encounter-hud.js",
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
   *   fichaMedicoApi?: EloisaFichaMedicoApi | null,
   *   urgenciaApi?: EloisaUrgenciaApi | null,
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
    fichaMedicoApi = null,
    urgenciaApi = null,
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
        const msg = err instanceof Error ? err.message : String(err);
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
            const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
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
          const sessionRec =
            response?.session && typeof response.session === "object"
              ? /** @type {{ loggedIn?: boolean }} */ (response.session)
              : null;
          if (response && response.ok) {
            // For GET_SESSION, keep checking remaining tabs if this tab is not logged in
            if (isGetSession && !sessionRec?.loggedIn) {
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
            error: err instanceof Error ? err.message : String(err),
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

    const externalHandlersModule =
      root.EloisaBgExternalHandlers ||
      (typeof require === "function" ? require("./lib/bg-external-handlers.js") : null);
    const {
      handleAiRequest,
      handleMmradRequest,
      handleSyslabRequest,
      handleExalabRequest,
      handleFirebaseRequest,
      handleFichaMedicoRequest,
      handleUrgenciaRequest,
      dispatchExternalMessage,
    } = externalHandlersModule.createBgExternalHandlers({
      chromeApi,
      contracts,
      aiProviders,
      mmradApi,
      syslabApi,
      exalabBridgeApi,
      exalabAutoSyncApi,
      firebaseApi,
      fichaMedicoApi,
      urgenciaApi,
      fetchImpl,
      keepaliveIntervalMs,
      isExtensionPageSender,
      rejectUnauthorizedSender,
    });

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
              error: err instanceof Error ? err.message : String(err),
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
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      const externalResult = dispatchExternalMessage(
        msgType,
        message,
        msgPayload,
        sender,
        sendResponse
      );
      if (externalResult !== null) return externalResult;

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
      handleFichaMedicoRequest,
      handleUrgenciaRequest,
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
      "lib/rayen-contract-payloads.js",
      "lib/ai/providers.js",
      "lib/mmrad-parser.js",
      "lib/mmrad.js",
      "lib/mac-bridge-http.js",
      "lib/syslab.js",
      "lib/exalab-bridge.js",
      "lib/exalab-auto-sync.js",
      "lib/firebase-firestore.js",
      "lib/firebase.js",
      "lib/rayen-portal-http.js",
      "lib/fichamedico-auth.js",
      "lib/fichamedico.js",
      "lib/urgencia-auth.js",
      "lib/urgencia.js",
      "lib/bg-external-handlers.js"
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
    fichaMedicoApi: root.EloisaFichaMedico,
    urgenciaApi: root.EloisaUrgencia,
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
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) =>
    controller.onMessage(
      message && typeof message === "object" ? /** @type {Record<string, unknown>} */ (message) : null,
      sender,
      sendResponse
    )
  );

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
