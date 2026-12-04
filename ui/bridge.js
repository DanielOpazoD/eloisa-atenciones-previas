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
    chrome.tabs.create({ url, active: true }).catch(() => {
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

export async function removeStoredValue(key) {
  try {
    if (chrome.storage?.local?.remove) {
      await chrome.storage.local.remove(key);
    }
  } catch {
    // Ignore cleanup failures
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

export async function removeSessionValue(key) {
  try {
    if (chrome.storage?.session?.remove) {
      await chrome.storage.session.remove(key);
    }
  } catch {
    // Ignore cleanup failures
  }
}

export async function hasAiHostPermission(originPattern) {
  if (!originPattern) return false;
  try {
    if (!chrome.permissions?.contains) return true;
    return Boolean(await chrome.permissions.contains({ origins: [originPattern] }));
  } catch {
    return false;
  }
}

export async function requestAiHostPermission(originPattern) {
  if (!originPattern) return false;
  try {
    if (!chrome.permissions?.request) return true;
    return Boolean(await chrome.permissions.request({ origins: [originPattern] }));
  } catch {
    return false;
  }
}

export async function callAiCompletion(payload) {
  return await chrome.runtime.sendMessage({
    type: RUNTIME_EVENTS.AI_COMPLETE,
    payload,
  });
}

export async function testAiConnection(payload) {
  return await chrome.runtime.sendMessage({
    type: RUNTIME_EVENTS.AI_TEST_CONNECTION,
    payload,
  });
}

export function subscribeSessionBroadcast(handler) {
  const listener = (message) => {
    if (!message || message.type !== RUNTIME_EVENTS.SESSION_BROADCAST) return;
    handler(message.session || null, message.tabId ?? null);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

/**
 * Resolves a packaged extension asset path cleanly through the single chrome.* boundary.
 * Falls back to the relative path in Node tests or standalone pages.
 */
export function getExtensionAssetUrl(relativePath) {
  const clean = String(relativePath || "").replace(/^\/+/, "");
  try {
    if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
      return chrome.runtime.getURL(clean);
    }
  } catch {
    // Fallback to relative path outside Chrome runtime
  }
  return clean;
}

/** @type {Promise<any>|null} */
let pdfLibLoadPromise = null;

/**
 * Lazily loads the packaged vendor/pdf-lib.min.js script on first imaging PDF generation
 * (zero sidepanel startup cost, strictly MV3 'self' CSP compliant).
 */
export function loadPdfLib() {
  if (typeof window !== "undefined" && window.PDFLib) {
    return Promise.resolve(window.PDFLib);
  }
  if (pdfLibLoadPromise) return pdfLibLoadPromise;

  pdfLibLoadPromise = new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      pdfLibLoadPromise = null;
      reject(new Error("pdf-lib requiere un contexto de documento."));
      return;
    }
    const script = document.createElement("script");
    script.src = getExtensionAssetUrl("vendor/pdf-lib.min.js");
    script.async = true;
    script.onload = () => {
      if (window.PDFLib) {
        resolve(window.PDFLib);
      } else {
        pdfLibLoadPromise = null;
        reject(new Error("pdf-lib se cargó pero no expuso PDFLib."));
      }
    };
    script.onerror = () => {
      pdfLibLoadPromise = null;
      reject(new Error("No se pudo cargar la librería PDF local (vendor/pdf-lib.min.js)."));
    };
    (document.head || document.documentElement).appendChild(script);
  });

  return pdfLibLoadPromise;
}

/** @type {Promise<string>|null} */
let cachedHhrLogoDataUrl = null;

/**
 * Loads icons/hhr-logo.svg once as an inline SVG data URI so printable laboratory HTML
 * renders the Hospital Hanga Roa crest inside blob iframes, new tabs, and saved HTML files.
 */
export function loadHhrLogoDataUrl() {
  if (cachedHhrLogoDataUrl) return cachedHhrLogoDataUrl;
  const assetUrl = getExtensionAssetUrl("icons/hhr-logo.svg");
  cachedHhrLogoDataUrl = fetch(assetUrl)
    .then((res) => (res.ok ? res.text() : ""))
    .then((svgText) =>
      svgText && svgText.includes("<svg")
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
        : assetUrl
    )
    .catch(() => assetUrl);
  return cachedHhrLogoDataUrl;
}
