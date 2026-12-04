const ELOISA_ORIGIN_PATTERN = "https://clinicohangaroa.eloisa.cl/*";
const ELOISA_MAIN_URL = "https://clinicohangaroa.eloisa.cl/main";

async function configureSidePanelBehavior() {
  try {
    if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch (err) {
    console.warn("[Eloisa-AP] Could not set side panel behavior:", err);
  }
}

async function injectCompatIntoOpenEloisaTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: ELOISA_ORIGIN_PATTERN });
    for (const tab of tabs) {
      if (!tab.id) continue;
      chrome.scripting
        .insertCSS({ target: { tabId: tab.id }, files: ["eloisa-compat.css"] })
        .catch(() => {});
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          files: ["lib/rayen-contracts.js", "content.js"],
        })
        .catch(() => {});
    }
  } catch {
    // Best-effort for already-open tabs
  }
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
  injectCompatIntoOpenEloisaTabs();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
  injectCompatIntoOpenEloisaTabs();
});

configureSidePanelBehavior();

async function getCandidateEloisaTabs() {
  const [tabs, lastWindow] = await Promise.all([
    chrome.tabs.query({ url: ELOISA_ORIGIN_PATTERN }),
    chrome.windows.getLastFocused().catch(() => null),
  ]);

  const focusedWindowId = lastWindow ? lastWindow.id : null;

  return tabs.sort((a, b) => {
    const score = (tab) => {
      let s = 0;
      if (tab.windowId === focusedWindowId && tab.active) s += 1000;
      else if (tab.windowId === focusedWindowId) s += 400;
      if (tab.active) s += 200;
      if (tab.url && tab.url.includes("/main")) s += 100;
      return s;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
  });
}

async function sendToTabWithAutoInject(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (
      msg.includes("Receiving end does not exist") ||
      msg.includes("Could not establish connection")
    ) {
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: ["eloisa-compat.css"],
      }).catch(() => {});
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["lib/rayen-contracts.js", "content.js"],
      });
      await new Promise((r) => setTimeout(r, 60));
      return await chrome.tabs.sendMessage(tabId, payload);
    }
    throw err;
  }
}

async function handleBridgeCall(payload) {
  const tabs = await getCandidateEloisaTabs();
  if (!tabs.length) {
    return {
      ok: false,
      code: "NO_ELOISA_TAB",
      error: "No hay ninguna pestaña abierta en clinicohangaroa.eloisa.cl.",
    };
  }

  let lastResponse = null;
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      const response = await sendToTabWithAutoInject(tab.id, payload);
      if (response && response.ok) {
        return { ...response, tabId: tab.id, tabUrl: tab.url };
      }
      lastResponse = {
        ...(response || { ok: false, error: "Sin respuesta desde Eloísa." }),
        tabId: tab.id,
        tabUrl: tab.url,
      };
      // Only keep checking other tabs when this tab is not yet authenticated.
      if (!response || response.code !== "NOT_LOGGED_IN") {
        return lastResponse;
      }
    } catch (err) {
      lastResponse = {
        ok: false,
        code: "TAB_COMMUNICATION_ERROR",
        error: String(err && err.message ? err.message : err),
        tabId: tab.id,
      };
    }
  }

  return (
    lastResponse || {
      ok: false,
      code: "NO_ELOISA_TAB",
      error: "No fue posible conectar con una pestaña activa de Eloísa.",
    }
  );
}

async function openOrFocusEloisaTab() {
  const tabs = await getCandidateEloisaTabs();
  if (tabs.length && tabs[0].id) {
    const tab = tabs[0];
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId) {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return { ok: true, tabId: tab.id, created: false };
  }
  const created = await chrome.tabs.create({ url: ELOISA_MAIN_URL, active: true });
  return { ok: true, tabId: created.id, created: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "ELOISA_BRIDGE_CALL") {
    handleBridgeCall(message.payload)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          code: "BACKGROUND_ERROR",
          error: String(err && err.message ? err.message : err),
        })
      );
    return true;
  }

  if (message.type === "ELOISA_OPEN_OR_FOCUS_TAB") {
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

  if (message.type === "ELOISA_SESSION_CHANGED") {
    chrome.runtime
      .sendMessage({
        type: "ELOISA_SESSION_BROADCAST",
        session: message.session || null,
        tabId: sender && sender.tab ? sender.tab.id : null,
      })
      .catch(() => {
        // Side panel may be closed; ignore cleanly.
      });
    return false;
  }

  return false;
});
