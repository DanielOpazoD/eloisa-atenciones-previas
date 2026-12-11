/**
 * Single platform boundary for ALL chrome.* extension APIs used by the Side Panel.
 * No other UI module should call chrome.runtime / chrome.storage / chrome.tabs directly.
 */
import Contracts from "../lib/clinical/contracts.js";
import { DEFAULT_SYSLAB_ORIGIN_PATTERN } from "../lib/clinical/syslab.js";
import { EXALAB_ORIGIN_PATTERN } from "./exalab-client.js";
import { createNetTelemetry } from "./health-status.js";

const { RUNTIME_EVENTS, canSyncPreferenceSafely } = Contracts;

const netTelemetry = createNetTelemetry();

export function getNetworkTelemetrySnapshot() {
  return netTelemetry.getSnapshot();
}

export function clearNetworkTelemetry() {
  netTelemetry.clear();
}

/** @typedef {"eloisa"|"ai"|"mmrad"|"syslab"|"exalab"|"fichamedico"|"urgencia"|"firebase"} RuntimeTelemetryService */

/**
 * @template [T=Record<string, unknown>]
 * @param {RuntimeTelemetryService} service
 * @param {string} op
 * @param {Record<string, unknown>} message
 * @returns {Promise<T>}
 */
async function trackedRuntimeCall(service, op, message) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  try {
    const res = await chrome.runtime.sendMessage(message);
    const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    const rec = res && typeof res === "object" ? /** @type {Record<string, unknown>} */ (res) : null;
    const isOk = Boolean(rec && rec.ok !== false);
    netTelemetry.record({
      service,
      op,
      ok: isOk,
      durationMs: elapsed,
      status: Number(rec?.status || 0),
      code: typeof rec?.code === "string" && rec.code ? rec.code : isOk ? "OK" : "API_ERROR",
    });
    return /** @type {T} */ (/** @type {unknown} */ (res));
  } catch (err) {
    const elapsed = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
    netTelemetry.record({
      service,
      op,
      ok: false,
      durationMs: elapsed,
      status: 0,
      code: "RUNTIME_ERROR",
    });
    throw err;
  }
}

/** @param {typeof chrome | null | undefined} [override] */
function resolveChromeApi(override) {
  if (override) return override;
  return typeof chrome !== "undefined" ? chrome : null;
}

/**
 * @template [T=Record<string, unknown>]
 * @param {{ action?: string, [key: string]: unknown } | null | undefined} payload
 * @returns {Promise<T>}
 */
export async function callEloisaBridge(payload) {
  return await trackedRuntimeCall("eloisa", payload?.action || "BRIDGE", {
    type: RUNTIME_EVENTS.BRIDGE_CALL,
    payload,
  });
}

export async function openOrFocusEloisaTab() {
  return await chrome.runtime.sendMessage({
    type: RUNTIME_EVENTS.OPEN_OR_FOCUS_TAB,
  });
}

/** @param {string} url */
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

/** @param {string} key */
export async function loadStoredValue(key) {
  try {
    const stored = await chrome.storage.local.get(key);
    return stored ? stored[key] : undefined;
  } catch {
    return undefined;
  }
}

/** @param {string} key @param {unknown} value */
export function saveStoredValue(key, value) {
  try {
    chrome.storage.local.set({ [key]: value });
  } catch {
    // Ignore storage failures
  }
}

/** @param {string} key */
export async function removeStoredValue(key) {
  try {
    if (chrome.storage?.local?.remove) {
      await chrome.storage.local.remove(key);
    }
  } catch {
    // Ignore cleanup failures
  }
}

/**
 * Loads a zero-PHI personal clinician preference (UI prefs, lab exam groups)
 * from `chrome.storage.sync` first, falling back to `chrome.storage.local` and
 * seamlessly migrating existing local preferences into sync on first read.
 * @param {string} key
 * @param {{ chromeApi?: typeof chrome | null }} [opts]
 */
export async function loadSyncedValue(key, { chromeApi = null } = {}) {
  const api = resolveChromeApi(chromeApi);
  if (!api?.storage) return undefined;

  if (typeof api.storage.sync?.get === "function") {
    try {
      const synced = await api.storage.sync.get(key);
      if (synced && synced[key] !== undefined) {
        if (typeof api.storage.local?.set === "function") {
          Promise.resolve(api.storage.local.set({ [key]: synced[key] })).catch(() => {});
        }
        return synced[key];
      }
    } catch {
      // Fall back cleanly to local storage
    }
  }

  if (typeof api.storage.local?.get === "function") {
    try {
      const stored = await api.storage.local.get(key);
      const localVal = stored ? stored[key] : undefined;
      if (localVal !== undefined) {
        if (
          typeof api.storage.sync?.set === "function" &&
          canSyncPreferenceSafely(key, localVal).ok
        ) {
          Promise.resolve(api.storage.sync.set({ [key]: localVal })).catch(() => {});
        }
        return localVal;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Persists a zero-PHI personal preference locally AND mirrors it to `chrome.storage.sync`
 * when it passes the zero-PHI + quota guard (never syncs patient identifiers or API keys).
 * @param {string} key
 * @param {unknown} value
 * @param {{ chromeApi?: typeof chrome | null }} [opts]
 */
export async function saveSyncedValue(key, value, { chromeApi = null } = {}) {
  const api = resolveChromeApi(chromeApi);
  let localSaved = false;
  if (typeof api?.storage?.local?.set === "function") {
    try {
      await api.storage.local.set({ [key]: value });
      localSaved = true;
    } catch {
      // Ignore local storage failures
    }
  }

  const guard = canSyncPreferenceSafely(key, value);
  if (!guard.ok) {
    return { localSaved, synced: false, reason: guard.reason };
  }
  if (typeof api?.storage?.sync?.set !== "function") {
    return { localSaved, synced: false, reason: "no_sync_api" };
  }
  try {
    await api.storage.sync.set({ [key]: value });
    return { localSaved, synced: true, reason: "ok" };
  } catch {
    return { localSaved, synced: false, reason: "sync_error" };
  }
}

/**
 * Removes a synced key from BOTH `chrome.storage.local` and `chrome.storage.sync`.
 * @param {string} key
 * @param {{ chromeApi?: typeof chrome | null }} [opts]
 */
export async function removeSyncedValue(key, { chromeApi = null } = {}) {
  const api = resolveChromeApi(chromeApi);
  let localRemoved = false;
  let syncRemoved = false;
  if (typeof api?.storage?.local?.remove === "function") {
    try {
      await api.storage.local.remove(key);
      localRemoved = true;
    } catch {
      // Ignore cleanup failures
    }
  }
  if (typeof api?.storage?.sync?.remove === "function") {
    try {
      await api.storage.sync.remove(key);
      syncRemoved = true;
    } catch {
      // Ignore cleanup failures
    }
  }
  return { localRemoved, syncRemoved };
}

/**
 * Subscribes to live `chrome.storage.sync` changes for specific zero-PHI preference keys
 * so changes made on another PC update open Side Panels seamlessly.
 * @param {string | string[]} keys
 * @param {(key: string, value: unknown) => void} handler
 * @param {{ chromeApi?: typeof chrome | null }} [opts]
 */
export function subscribeSyncedChanges(keys, handler, { chromeApi = null } = {}) {
  const api = resolveChromeApi(chromeApi);
  if (typeof api?.storage?.onChanged?.addListener !== "function" || typeof handler !== "function") {
    return () => {};
  }
  const keySet = new Set(Array.isArray(keys) ? keys : [keys]);
  /** @param {Record<string, { oldValue?: unknown, newValue?: unknown }>} changes @param {string} areaName */
  const listener = (changes, areaName) => {
    if (areaName !== "sync" || !changes) return;
    for (const key of keySet) {
      if (!changes[key] || changes[key].newValue === undefined) continue;
      const val = changes[key].newValue;
      if (typeof api.storage.local?.set === "function") {
        Promise.resolve(api.storage.local.set({ [key]: val })).catch(() => {});
      }
      handler(key, val);
    }
  };
  api.storage.onChanged.addListener(listener);
  return () => {
    if (typeof api.storage.onChanged?.removeListener === "function") {
      api.storage.onChanged.removeListener(listener);
    }
  };
}

/** @param {string} key */
export async function loadSessionValue(key) {
  try {
    if (!chrome.storage?.session?.get) return undefined;
    const stored = await chrome.storage.session.get(key);
    return stored ? stored[key] : undefined;
  } catch {
    return undefined;
  }
}

/** @param {string} key @param {unknown} value */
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

/** @param {string} key */
export async function removeSessionValue(key) {
  try {
    if (chrome.storage?.session?.remove) {
      await chrome.storage.session.remove(key);
    }
  } catch {
    // Ignore cleanup failures
  }
}

/** @param {string} originPattern */
export async function hasAiHostPermission(originPattern) {
  if (!originPattern) return false;
  try {
    if (!chrome.permissions?.contains) return true;
    return Boolean(await chrome.permissions.contains({ origins: [originPattern] }));
  } catch {
    return false;
  }
}

/** @param {string} originPattern */
export async function requestAiHostPermission(originPattern) {
  if (!originPattern) return false;
  try {
    if (!chrome.permissions?.request) return true;
    return Boolean(await chrome.permissions.request({ origins: [originPattern] }));
  } catch {
    return false;
  }
}

/** @param {RuntimeTelemetryService} scope @param {string} op @param {string} type @param {Record<string, unknown>} [payload] */
/**
 * @template [T=Record<string, unknown>]
 * @param {RuntimeTelemetryService} scope
 * @param {string} op
 * @param {string} type
 * @param {Record<string, unknown>} [payload]
 * @returns {Promise<T>}
 */
const callExternalRpc = (scope, op, type, payload = {}) =>
  trackedRuntimeCall(scope, op, { type, payload });

/**
 * @template [T=Record<string, unknown>]
 * @param {Record<string, unknown>} payload
 * @returns {Promise<T>}
 */
export const callAiCompletion = (payload) => callExternalRpc("ai", "COMPLETE", RUNTIME_EVENTS.AI_COMPLETE, payload);
/**
 * @template [T=Record<string, unknown>]
 * @param {Record<string, unknown>} payload
 * @returns {Promise<T>}
 */
export const testAiConnection = (payload) => callExternalRpc("ai", "TEST", RUNTIME_EVENTS.AI_TEST_CONNECTION, payload);

export const hasMmradPermission = (originPattern = "https://ris.mmrad.cl/*") => hasAiHostPermission(originPattern);
export const requestMmradPermission = (originPattern = "https://ris.mmrad.cl/*") => requestAiHostPermission(originPattern);
export const hasExalabPermission = (originPattern = EXALAB_ORIGIN_PATTERN) => hasAiHostPermission(originPattern);
export const requestExalabPermission = (originPattern = EXALAB_ORIGIN_PATTERN) => requestAiHostPermission(originPattern);

const FICHAMEDICO_ORIGIN_PATTERNS = Object.freeze([
  "https://fichamedico.rayensalud.cl/*",
  "https://fichamedicoback.rayensalud.cl/*",
]);

export async function hasFichaMedicoPermission() {
  try {
    if (typeof chrome === "undefined" || !chrome.permissions?.contains) return true;
    return Boolean(await chrome.permissions.contains({ origins: [...FICHAMEDICO_ORIGIN_PATTERNS] }));
  } catch {
    return false;
  }
}

export async function requestFichaMedicoPermission() {
  return await requestHostPermissions([...FICHAMEDICO_ORIGIN_PATTERNS]);
}

/** @template [T=Record<string, unknown>] @returns {Promise<T>} */
export const probeFichaMedicoSession = () => callExternalRpc("fichamedico", "PROBE", RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const loginFichaMedico = (payload) => callExternalRpc("fichamedico", "LOGIN", RUNTIME_EVENTS.FICHAMEDICO_LOGIN, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const selectFichaMedicoFacility = (payload) =>
  callExternalRpc("fichamedico", "FACILITY", RUNTIME_EVENTS.FICHAMEDICO_SELECT_FACILITY, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const validateFichaMedicoMfa = (payload) =>
  callExternalRpc("fichamedico", "MFA", RUNTIME_EVENTS.FICHAMEDICO_MFA_VALIDATE, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const searchFichaMedicoEpisodes = (payload) =>
  callExternalRpc("fichamedico", "SEARCH", RUNTIME_EVENTS.FICHAMEDICO_SEARCH_EPISODES, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const fetchFichaMedicoPdf = (payload) =>
  callExternalRpc("fichamedico", "PDF", RUNTIME_EVENTS.FICHAMEDICO_FETCH_PDF, payload);

const URGENCIA_ORIGIN_PATTERN = "https://api.saludenred.cl/*";
export const hasUrgenciaPermission = () => hasAiHostPermission(URGENCIA_ORIGIN_PATTERN);
export const requestUrgenciaPermission = () => requestAiHostPermission(URGENCIA_ORIGIN_PATTERN);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const loginUrgencia = (payload) => callExternalRpc("urgencia", "LOGIN", RUNTIME_EVENTS.URGENCIA_LOGIN, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const validateUrgenciaOtp = (payload) =>
  callExternalRpc("urgencia", "OTP", RUNTIME_EVENTS.URGENCIA_OTP_VALIDATE, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const selectUrgenciaProfile = (payload) =>
  callExternalRpc("urgencia", "PROFILE", RUNTIME_EVENTS.URGENCIA_SELECT_PROFILE, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const searchUrgenciaEpisodes = (payload) =>
  callExternalRpc("urgencia", "SEARCH", RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES, payload);
/** @template [T=Record<string, unknown>] @param {Record<string, unknown>} payload @returns {Promise<T>} */
export const fetchUrgenciaDauPdf = (payload) =>
  callExternalRpc("urgencia", "PDF", RUNTIME_EVENTS.URGENCIA_FETCH_DAU_PDF, payload);

export async function hasExalabCookiePermission() {
  try {
    if (typeof chrome === "undefined" || !chrome.permissions?.contains) return true;
    return Boolean(
      await chrome.permissions.contains({
        permissions: ["cookies"],
        origins: [EXALAB_ORIGIN_PATTERN],
      })
    );
  } catch {
    return false;
  }
}

export async function requestExalabCookiePermission() {
  try {
    if (typeof chrome === "undefined" || !chrome.permissions?.request) return true;
    return Boolean(
      await chrome.permissions.request({
        permissions: ["cookies"],
        origins: [EXALAB_ORIGIN_PATTERN],
      })
    );
  } catch {
    return false;
  }
}

/** @param {Record<string, unknown>} payload */
export async function syncExalabBridgeSession(payload) {
  return await trackedRuntimeCall("exalab", "SYNC_SESSION", {
    type: RUNTIME_EVENTS.EXALAB_SYNC_SESSION,
    payload,
  });
}

/**
 * Subscribes to silent Exalab session sync broadcasts emitted by `background.js`
 * whenever `PHPSESSID` is renewed in Chrome after a ClaveÚnica login.
 * @param {(event: { ok?: boolean, code?: string, sessionCheckedAt?: string, localSessionReady?: boolean, auto?: boolean }) => void} handler
 */
export function subscribeExalabSessionSynced(handler) {
  if (typeof chrome === "undefined" || !chrome.runtime?.onMessage?.addListener || typeof handler !== "function") {
    return () => {};
  }
  /** @param {unknown} rawMessage */
  const listener = (rawMessage) => {
    const message =
      rawMessage && typeof rawMessage === "object"
        ? /** @type {Record<string, unknown>} */ (rawMessage)
        : null;
    if (message?.type !== RUNTIME_EVENTS.EXALAB_SESSION_SYNCED) return;
    handler({
      ok: Boolean(message.ok),
      code: typeof message.code === "string" ? message.code : "",
      sessionCheckedAt: typeof message.sessionCheckedAt === "string" ? message.sessionCheckedAt : "",
      localSessionReady: Boolean(message.localSessionReady),
      auto: Boolean(message.auto),
    });
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener?.(listener);
}

/** @param {Record<string, unknown>} payload */
export const checkExalabBridgeHealth = (payload) => callExternalRpc("exalab", "HEALTH", RUNTIME_EVENTS.EXALAB_HEALTH, payload);
/** @param {Record<string, unknown>} payload */
export const searchExalabBridgeExams = (payload) => callExternalRpc("exalab", "SEARCH", RUNTIME_EVENTS.EXALAB_SEARCH, payload);
/** @param {Record<string, unknown>} payload */
export const fetchExalabBridgePdf = (payload) => callExternalRpc("exalab", "PDF", RUNTIME_EVENTS.EXALAB_PDF, payload);
/** @param {Record<string, unknown>} payload */
export const searchMmradExams = (payload) => callExternalRpc("mmrad", "SEARCH", RUNTIME_EVENTS.MMRAD_SEARCH, payload);
/** @param {Record<string, unknown>} payload */
export const fetchMmradReport = (payload) => callExternalRpc("mmrad", "REPORT", RUNTIME_EVENTS.MMRAD_REPORT, payload);
/** @param {Record<string, unknown>} payload */
export const fetchMmradPdf = (payload) => callExternalRpc("mmrad", "PDF", RUNTIME_EVENTS.MMRAD_PDF, payload);
export const hasSyslabPermission = (originPattern = DEFAULT_SYSLAB_ORIGIN_PATTERN) => hasAiHostPermission(originPattern);
export const requestSyslabPermission = (originPattern = DEFAULT_SYSLAB_ORIGIN_PATTERN) => requestAiHostPermission(originPattern);
/** @param {Record<string, unknown>} payload */
export const checkSyslabHealth = (payload) => callExternalRpc("syslab", "HEALTH", RUNTIME_EVENTS.SYSLAB_HEALTH, payload);
/** @param {Record<string, unknown>} payload */
export const searchSyslabExams = (payload) => callExternalRpc("syslab", "SEARCH", RUNTIME_EVENTS.SYSLAB_SEARCH, payload);
/** @param {Record<string, unknown>} payload */
export const fetchSyslabDetails = (payload) => callExternalRpc("syslab", "DETAILS", RUNTIME_EVENTS.SYSLAB_DETAILS, payload);
/** @param {Record<string, unknown>} payload */
export const fetchSyslabPdf = (payload) => callExternalRpc("syslab", "PDF", RUNTIME_EVENTS.SYSLAB_PDF, payload);

/** Must run inside a user gesture. @param {string[]} origins */
export async function requestHostPermissions(origins) {
  try {
    if (!chrome.permissions?.request) return true;
    return Boolean(await chrome.permissions.request({ origins: [...origins] }));
  } catch {
    return false;
  }
}

/**
 * Optional extension account: one operation against the Firebase REST gateway.
 * @template [T=Record<string, unknown>]
 * @param {{ op?: string, [key: string]: unknown } | null | undefined} payload
 * @returns {Promise<T>}
 */
export async function callFirebase(payload) {
  return await trackedRuntimeCall("firebase", payload?.op || "CALL", {
    type: RUNTIME_EVENTS.FIREBASE_CALL,
    payload,
  });
}

/** @param {(session: unknown, tabId: number | null) => void} handler */
export function subscribeSessionBroadcast(handler) {
  /** @param {unknown} rawMessage */
  const listener = (rawMessage) => {
    const message =
      rawMessage && typeof rawMessage === "object"
        ? /** @type {{ type?: string, session?: unknown, tabId?: number | null }} */ (rawMessage)
        : null;
    if (!message || message.type !== RUNTIME_EVENTS.SESSION_BROADCAST) return;
    handler(message.session || null, message.tabId ?? null);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

/** @param {(tabId: number | null) => void} handler */
export function subscribeActivePatientBroadcast(handler) {
  /** @param {unknown} rawMessage */
  const listener = (rawMessage) => {
    const message =
      rawMessage && typeof rawMessage === "object"
        ? /** @type {{ type?: string, tabId?: number | null }} */ (rawMessage)
        : null;
    if (!message || message.type !== RUNTIME_EVENTS.ACTIVE_PATIENT_BROADCAST) return;
    handler(message.tabId ?? null);
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

/**
 * Resolves a packaged extension asset path cleanly through the single chrome.* boundary.
 * Falls back to the relative path in Node tests or standalone pages.
 * @param {string} relativePath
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

export function getExtensionVersion() {
  try {
    if (typeof chrome !== "undefined" && typeof chrome.runtime?.getManifest === "function") {
      return String(chrome.runtime.getManifest()?.version || "");
    }
  } catch {
    // Ignore outside Chrome runtime
  }
  return "";
}

export function isSyncStorageAvailable() {
  try {
    return Boolean(
      typeof chrome !== "undefined" && typeof chrome.storage?.sync?.get === "function"
    );
  } catch {
    return false;
  }
}

/** @type {Promise<{ PDFDocument?: unknown }> | null} */
let pdfLibLoadPromise = null;

/**
 * Lazily loads the packaged vendor/pdf-lib.min.js script on first imaging PDF generation
 * (zero sidepanel startup cost, strictly MV3 'self' CSP compliant).
 * @returns {Promise<{ PDFDocument?: unknown }>}
 */
export function loadPdfLib() {
  if (typeof window !== "undefined" && window.PDFLib) {
    return Promise.resolve(/** @type {{ PDFDocument?: unknown }} */ (window.PDFLib));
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
        resolve(/** @type {{ PDFDocument?: unknown }} */ (window.PDFLib));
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

/** @type {Map<string, Promise<string>>} */
const packagedLogoUrls = new Map();

/** @param {ArrayBuffer} buffer */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Embeds a packaged SVG or PNG asset in printable HTML independently of its containing tab.
 * @param {string} path
 */
function loadLogoDataUrl(path) {
  const cached = packagedLogoUrls.get(path);
  if (cached) return cached;
  const assetUrl = getExtensionAssetUrl(path);
  const isPng = /\.png$/i.test(path);
  const promise = fetch(assetUrl)
    .then(async (res) => {
      if (!res.ok) return assetUrl;
      if (isPng) {
        const buffer = await res.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const validPng =
          bytes.length > 8 &&
          [137, 80, 78, 71, 13, 10, 26, 10].every((b, idx) => bytes[idx] === b);
        return validPng ? `data:image/png;base64,${arrayBufferToBase64(buffer)}` : assetUrl;
      }
      const svgText = (await res.text()).trim();
      return svgText && svgText.includes("<svg")
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
        : assetUrl;
    })
    .catch(() => assetUrl);
  packagedLogoUrls.set(path, promise);
  return promise;
}

export function loadHhrLogoDataUrl() {
  return loadLogoDataUrl("icons/hhr-logo.svg");
}

export function loadNeutralLogoDataUrl() {
  return loadLogoDataUrl("icons/tangata-manu.png");
}
