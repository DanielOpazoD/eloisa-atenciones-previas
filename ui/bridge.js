/**
 * Single platform boundary for ALL chrome.* extension APIs used by the Side Panel.
 * No other UI module should call chrome.runtime / chrome.storage / chrome.tabs directly.
 */
import Contracts from "../lib/clinical/contracts.js";

const { RUNTIME_EVENTS } = Contracts;

export async function callEloisaBridge(payload) {
  return await chrome.runtime.sendMessage({
    type: RUNTIME_EVENTS.BRIDGE_CALL,
    payload,
  });
}

export async function openOrFocusEloisaTab() {
  return await chrome.runtime.sendMessage({
    type: RUNTIME_EVENTS.OPEN_OR_FOCUS_TAB,
  });
}

export function openUrlInNewTab(url) {
  if (!url) return;
  try {
    chrome.tabs.create({ url }).catch(() => {
      window.open(url, "_blank");
    });
  } catch {
    window.open(url, "_blank");
  }
}

export async function loadStoredValue(key) {
  try {
    const stored = await chrome.storage.local.get(key);
    return stored ? stored[key] : undefined;
  } catch {
    return undefined;
  }
}

export function saveStoredValue(key, value) {
  try {
    chrome.storage.local.set({ [key]: value });
  } catch {
    // Ignore storage failures
  }
}

export async function loadSessionValue(key) {
  try {
    if (!chrome.storage?.session?.get) return undefined;
    const stored = await chrome.storage.session.get(key);
    return stored ? stored[key] : undefined;
  } catch {
    return undefined;
  }
}

export async function saveSessionValue(key, value) {
  try {
    if (!chrome.storage?.session?.set) return false;
    await chrome.storage.session.set({ [key]: value });
    return true;
  } catch {
    return false;
  }
}

export async function clearSessionStorage() {
  try {
    if (chrome.storage?.session?.clear) {
      await chrome.storage.session.clear();
    }
  } catch {
    // Ignore cleanup failures
  }
}

export function subscribeSessionBroadcast(handler) {
  const listener = (message) => {
    if (!message || message.type !== RUNTIME_EVENTS.SESSION_BROADCAST) return;
    handler(message.session || null, message.tabId ?? null);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
