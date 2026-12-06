/**
 * MV3 Service Worker: Eloísa tab selection, auto-injection, and RPC routing.
 * Structured via `rankCandidateTabs` + `createBackgroundController` so Node unit
 * tests can verify routing and fallback behavior directly without Chrome.
 */
((root) => {
  const ELOISA_ORIGIN_PATTERN = "https://clinicohangaroa.eloisa.cl/*";
  const ELOISA_MAIN_URL = "https://clinicohangaroa.eloisa.cl/main";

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
    "inpage/dom.js",
    "content.js",
    "inpage/recipe-copier.js",
    "inpage/clinical-accelerators.js",
    "inpage/encounter-ux.js",
    "inpage/agenda-ux.js",
  ]);

  function rankCandidateTabs(tabs, focusedWindowId) {
    return [...(Array.isArray(tabs) ? tabs : [])].sort((a, b) => {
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

  function createBackgroundController({
    chromeApi,
    contracts,
    aiProviders = null,
    mmradApi = null,
    requestSyslab = null,
    fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
    delay = (ms) => new Promise((r) => setTimeout(r, ms)),
    deleteVaultDb = () => defaultDeleteVaultDb(contracts?.VAULT_DB_NAME),
  }) {
    const { ERROR_CODES, RUNTIME_EVENTS } = contracts;
    let syslabSessionRevision = 0;

    async function configureSidePanelBehavior() {
      try {
        if (chromeApi.sidePanel && chromeApi.sidePanel.setPanelBehavior) {
          await chromeApi.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
        }
      } catch (err) {
        console.warn("[Eloisa-AP] Could not set side panel behavior:", err);
      }
    }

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

    async function handleBridgeCall(payload) {
      const tabs = await getCandidateEloisaTabs();
      if (!tabs.length) {
        return {
          ok: false,
          code: ERROR_CODES.NO_ELOISA_TAB,
          error: "No hay ninguna pestaña abierta en clinicohangaroa.eloisa.cl.",
        };
      }

      const isGetSession = payload && payload.action === contracts.ACTIONS.GET_SESSION;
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
      if (tabs.length && tabs[0].id) {
        const tab = tabs[0];
        await chromeApi.tabs.update(tab.id, { active: true });
        if (tab.windowId) {
          await chromeApi.windows.update(tab.windowId, { focused: true });
        }
        return { ok: true, tabId: tab.id, created: false };
      }
      const created = await chromeApi.tabs.create({ url: ELOISA_MAIN_URL, active: true });
      return { ok: true, tabId: created.id, created: true };
    }

    async function handleAiRequest(payload, { isTest = false } = {}) {
      if (!aiProviders) {
        return {
          ok: false,
          code: ERROR_CODES.BACKGROUND_ERROR,
          error: "Módulo de proveedores IA no disponible en el service worker.",
        };
      }
      const reqPayload = payload && typeof payload === "object" ? payload : {};
      const providerDef = aiProviders.getAiProvider(reqPayload.provider);
      if (!providerDef) {
        return {
          ok: false,
          code: ERROR_CODES.AI_INVALID_CONFIG,
          error: "Proveedor de IA no soportado.",
        };
      }

      if (chromeApi?.permissions?.contains) {
        try {
          const granted = await chromeApi.permissions.contains({
            origins: [providerDef.originPattern],
          });
          if (!granted) {
            return {
              ok: false,
              code: ERROR_CODES.AI_PERMISSION_DENIED,
              originPattern: providerDef.originPattern,
              provider: providerDef.id,
              error: `Autoriza primero el acceso a ${providerDef.label} (${providerDef.originPattern}).`,
            };
          }
        } catch {
          // If browser omits optional_host_permissions enforcement, proceed cleanly
        }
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
     */
    async function handleMmradRequest(type, reqPayload) {
      if (!mmradApi) {
        return {
          ok: false,
          code: ERROR_CODES.BACKGROUND_ERROR,
          error: "Módulo MMRAD no disponible en el service worker.",
        };
      }
      if (typeof fetchImpl !== "function") {
        return {
          ok: false,
          code: ERROR_CODES.BACKGROUND_ERROR,
          error: "Fetch no disponible en el entorno de ejecución.",
        };
      }

      if (chromeApi.permissions?.contains) {
        let granted = false;
        try {
          granted = Boolean(
            await chromeApi.permissions.contains({ origins: [mmradApi.MMRAD_ORIGIN_PATTERN] })
          );
        } catch {
          granted = false;
        }
        if (!granted) {
          return {
            ok: false,
            code: ERROR_CODES.MMRAD_PERMISSION_DENIED,
            error: "Autoriza el acceso opcional a ris.mmrad.cl para consultar imágenes e informes.",
          };
        }
      }

      const payload = reqPayload && typeof reqPayload === "object" ? reqPayload : {};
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

    async function handleSyslabRequest(payload, sender) {
      if (!chromeApi.runtime?.id || sender?.id !== chromeApi.runtime.id ||
          sender.url !== chromeApi.runtime.getURL?.("sidepanel.html")) {
        return { ok: false, error: "Acceso SYSLAB reservado al panel lateral." };
      }
      const storage = chromeApi.storage?.session;
      const key = "eloisa_syslab_token";
      if (payload?.action === "clearToken") {
        syslabSessionRevision += 1;
        await storage?.remove(key);
        return { ok: true };
      }
      const revision = payload?.action === "saveToken" ? ++syslabSessionRevision : syslabSessionRevision;
      const sessionEnded = { ok: false, error: "La sesión cambió. Vuelve a abrir SYSLAB." };
      const granted = await chromeApi.permissions?.contains?.({
        origins: [contracts.SYSLAB_ORIGIN + "/*"],
      });
      if (!granted) {
        return { ok: false, needsPermission: true, error: "Autoriza el acceso opcional a SYSLAB." };
      }
      if (!storage || !requestSyslab || !fetchImpl) {
        return { ok: false, error: "SYSLAB no está disponible en este navegador." };
      }
      if (payload?.action === "saveToken") {
        const token = typeof payload.token === "string" ? payload.token.trim() : "";
        if (!/^[\x21-\x7e]{32,512}$/.test(token)) {
          return { ok: false, error: "Ingresa la clave de extensión de SYSLAB." };
        }
        if (revision !== syslabSessionRevision) return sessionEnded;
        const health = await requestSyslab({ action: "health", payload, token, fetchImpl });
        if (revision !== syslabSessionRevision) return sessionEnded;
        if (health.ok) await storage.set({ [key]: token });
        return health;
      }
      const token = (await storage.get(key))[key];
      if (revision !== syslabSessionRevision) return sessionEnded;
      if (typeof token !== "string" || !token) {
        return { ok: false, needsToken: true, error: "Configura la clave de extensión de SYSLAB." };
      }
      if (payload?.action === "status") return { ok: true };
      const result = await requestSyslab({ action: payload?.action, payload, token, fetchImpl });
      return revision === syslabSessionRevision ? result : sessionEnded;
    }

    function onMessage(message, sender, sendResponse) {
      if (!message || !message.type) return false;

      if (message.type === RUNTIME_EVENTS.BRIDGE_CALL) {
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

      if (message.type === RUNTIME_EVENTS.OPEN_OR_FOCUS_TAB) {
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
        message.type === RUNTIME_EVENTS.AI_COMPLETE ||
        message.type === RUNTIME_EVENTS.AI_TEST_CONNECTION
      ) {
        handleAiRequest(message.payload, {
          isTest: message.type === RUNTIME_EVENTS.AI_TEST_CONNECTION,
        })
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.BACKGROUND_ERROR,
              error: aiProviders
                ? aiProviders.sanitizeErrorMessage(
                    err && err.message ? err.message : err,
                    message.payload?.apiKey
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        message.type === RUNTIME_EVENTS.MMRAD_SEARCH ||
        message.type === RUNTIME_EVENTS.MMRAD_REPORT ||
        message.type === RUNTIME_EVENTS.MMRAD_PDF
      ) {
        handleMmradRequest(message.type, message.payload)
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

      if (message.type === RUNTIME_EVENTS.SYSLAB) {
        handleSyslabRequest(message.payload, sender)
          .then((res) => sendResponse(res))
          .catch(() => sendResponse({ ok: false, error: "No se pudo completar la consulta a SYSLAB." }));
        return true;
      }

      if (message.type === RUNTIME_EVENTS.SESSION_CHANGED) {
        if (!message.session || !message.session.loggedIn) {
          syslabSessionRevision += 1;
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

      if (message.type === RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED) {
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
    importScripts("lib/rayen-contracts.js", "lib/ai/providers.js", "lib/mmrad.js", "lib/syslab.js");
  }

  const controller = createBackgroundController({
    chromeApi: chrome,
    contracts: root.EloisaContracts,
    aiProviders: root.EloisaAiProviders,
    mmradApi: root.EloisaMmrad,
    requestSyslab: root.EloisaSyslab,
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
