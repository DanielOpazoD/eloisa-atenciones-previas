/**
 * Thin RPC client to background.js -> content.js Eloísa bridge.
 */

export async function callEloisaBridge(payload) {
  return await chrome.runtime.sendMessage({
    type: "ELOISA_BRIDGE_CALL",
    payload,
  });
}

export async function openOrFocusEloisaTab() {
  return await chrome.runtime.sendMessage({
    type: "ELOISA_OPEN_OR_FOCUS_TAB",
  });
}
