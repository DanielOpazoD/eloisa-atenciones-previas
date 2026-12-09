/**
 * React-controlled form input/event helpers, safe clipboard copy, and zero-PHI
 * local/chrome.storage.sync preference helpers extracted from `inpage/dom.js`.
 * Loaded immediately before `inpage/dom.js` in Eloísa tabs and via CommonJS fallback in Node.
 */
((root) => {
  /**
   * @typedef {Window & {
   *   HTMLInputElement?: typeof HTMLInputElement,
   *   HTMLTextAreaElement?: typeof HTMLTextAreaElement,
   *   HTMLSelectElement?: typeof HTMLSelectElement,
   * }} DomControlsWindowLike
   * @typedef {Pick<Storage, "getItem" | "setItem"> | null | undefined} StorageLike
   * @typedef {{
   *   get?: (key: string) => Promise<Record<string, unknown>>,
   *   set?: (items: Record<string, unknown>) => Promise<void> | void,
   * }} SyncStorageAreaLike
   * @typedef {{
   *   runtime?: { id?: string },
   *   storage?: {
   *     sync?: SyncStorageAreaLike,
   *     onChanged?: {
   *       addListener?: (cb: (changes: Record<string, { oldValue?: unknown, newValue?: unknown }>, areaName: string) => void) => void,
   *       removeListener?: (cb: (changes: Record<string, { oldValue?: unknown, newValue?: unknown }>, areaName: string) => void) => void,
   *     },
   *   },
   * }} ChromeStorageApiLike
   */

  /**
   * @param {(EventTarget & { dispatch?: (type: string, init?: Record<string, unknown>) => void }) | null | undefined} target
   * @param {string} type
   * @param {string} [CtorName]
   * @param {Record<string, unknown>} [init]
   * @param {DomControlsWindowLike | Record<string, unknown> | null} [win]
   */
  function dispatchSafeEvent(target, type, CtorName = "Event", init = {}, win = null) {
    if (!target) return;
    const hostWin = win || (typeof window !== "undefined" ? window : null);
    if (typeof target.dispatchEvent === "function") {
      const hostMap = /** @type {Record<string, unknown> | null} */ (/** @type {unknown} */ (hostWin));
      const globalMap = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));
      const Ctor = /** @type {(new (type: string, eventInitDict?: Record<string, unknown>) => Event) | undefined} */ (
        (hostMap && hostMap[CtorName]) || globalMap[CtorName] || globalThis.Event
      );
      if (typeof Ctor === "function") {
        target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...init }));
        return;
      }
    }
    if (typeof target.dispatch === "function") {
      target.dispatch(type, init);
    }
  }

  /**
   * Updates React controlled inputs / textareas / selects reliably using native prototype setters.
   * @param {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null | undefined} el
   * @param {unknown} rawVal
   * @param {DomControlsWindowLike | null} [win]
   */
  function setReactValue(el, rawVal, win = null) {
    if (!el) return;
    const hostWin = /** @type {DomControlsWindowLike | null} */ (win || (typeof window !== "undefined" ? window : null));
    const val = String(rawVal ?? "");
    try {
      const tag = String(el.tagName || "").toUpperCase();
      const proto =
        tag === "TEXTAREA"
          ? hostWin?.HTMLTextAreaElement?.prototype
          : tag === "SELECT"
            ? hostWin?.HTMLSelectElement?.prototype
            : hostWin?.HTMLInputElement?.prototype;
      const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
      if (desc && typeof desc.set === "function") {
        desc.set.call(el, val);
      } else {
        el.value = val;
      }
    } catch {
      el.value = val;
    }
    dispatchSafeEvent(el, "input", "Event", {}, hostWin);
    dispatchSafeEvent(el, "change", "Event", {}, hostWin);
  }

  /**
   * Inserts text at the current caret position (or appends with separator) inside a React textarea.
   * @param {HTMLTextAreaElement | HTMLInputElement | null | undefined} textarea
   * @param {string} snippet
   * @param {{ win?: DomControlsWindowLike | null, separator?: string }} [opts]
   */
  function insertTextIntoReactTextarea(textarea, snippet, { win = null, separator = "\n" } = {}) {
    if (!textarea || !snippet) return "";
    const current = String(textarea.value || "");
    const start =
      typeof textarea.selectionStart === "number" ? textarea.selectionStart : current.length;
    const end = typeof textarea.selectionEnd === "number" ? textarea.selectionEnd : current.length;

    let next;
    let caret;
    if (typeof textarea.selectionStart === "number") {
      const before = current.slice(0, start);
      const after = current.slice(end);
      const needsLead =
        before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ") && separator;
      const prefix = needsLead ? separator : "";
      next = `${before}${prefix}${snippet}${after}`;
      caret = before.length + prefix.length + snippet.length;
    } else {
      next = current.trim() ? `${current.trimEnd()}${separator}${snippet}` : snippet;
      caret = next.length;
    }

    setReactValue(textarea, next, win);
    if (typeof textarea.focus === "function") textarea.focus();
    if (typeof textarea.setSelectionRange === "function") {
      try {
        textarea.setSelectionRange(caret, caret);
      } catch {
        // Ignore selection range errors on detached elements
      }
    }
    return next;
  }

  function resolveSyncSafetyValidator() {
    if (typeof root.EloisaContracts?.canSyncPreferenceSafely === "function") {
      return root.EloisaContracts.canSyncPreferenceSafely;
    }
    if (typeof require === "function") {
      try {
        const c = /** @type {EloisaContractsApi} */ (
          /** @type {unknown} */ (require("../lib/rayen-contracts.js"))
        );
        if (typeof c?.canSyncPreferenceSafely === "function") {
          return c.canSyncPreferenceSafely;
        }
      } catch {
        // Fallback below
      }
    }
    return () => ({ ok: false, reason: "unavailable", bytes: 0 });
  }

  /** @param {ChromeStorageApiLike | null | undefined} override @returns {ChromeStorageApiLike | null} */
  function resolveChromeStorageApi(override) {
    if (override) return override;
    if (typeof chrome !== "undefined" && chrome?.storage) return chrome;
    return null;
  }

  /**
   * @param {ChromeStorageApiLike | null | undefined} chromeApi
   * @returns {chromeApi is ChromeStorageApiLike & { storage: { sync: SyncStorageAreaLike, onChanged?: NonNullable<ChromeStorageApiLike["storage"]>["onChanged"] } }}
   */
  function isSyncRuntimeUsable(chromeApi) {
    if (!chromeApi?.storage?.sync) return false;
    // In real Chrome MV3 isolated worlds, runtime.id becomes undefined after extension reload
    if (chromeApi.runtime && "id" in chromeApi.runtime && !chromeApi.runtime.id) {
      return false;
    }
    return true;
  }

  /** @template T @param {StorageLike} storage @param {string} key @param {T} fallback @returns {T} */
  function readLocalPrefs(storage, key, fallback) {
    if (!storage || typeof storage.getItem !== "function") return fallback;
    try {
      const raw = storage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  /** @param {StorageLike} storage @param {string} key @param {unknown} value */
  function writeLocalPrefs(storage, key, value) {
    if (!storage || typeof storage.setItem !== "function") return false;
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Saves zero-PHI personal clinician preferences immediately to `localStorage` (for synchronous,
   * flicker-free rendering) and mirrors them asynchronously to `chrome.storage.sync` so macros
   * and favorite activities follow the clinician across computers automatically.
   * @param {StorageLike} storage @param {string} key @param {unknown} value @param {{ chromeApi?: ChromeStorageApiLike | null }} [opts]
   */
  function writeSyncedPrefs(storage, key, value, { chromeApi = null } = {}) {
    const localSaved = writeLocalPrefs(storage, key, value);
    const guard = resolveSyncSafetyValidator()(key, value);
    if (!guard.ok) {
      return { localSaved, synced: false, reason: guard.reason };
    }
    const api = resolveChromeStorageApi(chromeApi);
    if (!isSyncRuntimeUsable(api) || typeof api.storage.sync.set !== "function") {
      return { localSaved, synced: false, reason: "no_sync_api" };
    }
    try {
      const result = api.storage.sync.set({ [key]: value });
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
      return { localSaved, synced: true, reason: "ok" };
    } catch {
      return { localSaved, synced: false, reason: "sync_error" };
    }
  }

  /**
   * Hydrates zero-PHI preferences from `chrome.storage.sync` into `localStorage` on startup
   * (or seeds `sync` once from existing `localStorage` data on first run) and listens for live
   * updates from other devices/tabs. Returns an idempotent `unsubscribe()` function.
   * @param {StorageLike} storage @param {string} key @param {(val: unknown) => void} onChange @param {{ chromeApi?: ChromeStorageApiLike | null }} [opts]
   */
  function hydrateSyncedPrefs(storage, key, onChange, { chromeApi = null } = {}) {
    const api = resolveChromeStorageApi(chromeApi);
    if (!isSyncRuntimeUsable(api) || typeof api.storage.sync.get !== "function") {
      return () => {};
    }

    let active = true;
    const validate = resolveSyncSafetyValidator();
    const syncArea = api.storage.sync;

    Promise.resolve()
      .then(() => syncArea.get?.(key))
      .then((stored) => {
        if (!active) return;
        const syncedVal = stored && stored[key] !== undefined ? stored[key] : undefined;
        if (syncedVal !== undefined) {
          const prevRaw =
            storage && typeof storage.getItem === "function" ? storage.getItem(key) : null;
          let nextRaw = "";
          try {
            nextRaw = JSON.stringify(syncedVal);
          } catch {
            return;
          }
          if (nextRaw !== prevRaw) {
            writeLocalPrefs(storage, key, syncedVal);
            if (typeof onChange === "function") onChange(syncedVal);
          }
          return;
        }

        // First-time seamless migration: local exists, sync is empty
        const localVal = readLocalPrefs(storage, key, null);
        if (localVal != null && validate(key, localVal).ok) {
          Promise.resolve(syncArea.set?.({ [key]: localVal })).catch(() => {});
        }
      })
      .catch(() => {});

    /** @type {((changes: Record<string, { oldValue?: unknown, newValue?: unknown }>, areaName: string) => void) | null} */
    let listener = null;
    if (typeof api.storage.onChanged?.addListener === "function") {
      listener = (changes, areaName) => {
        if (!active || areaName !== "sync" || !changes || !changes[key]) return;
        const nextVal = changes[key].newValue;
        if (nextVal === undefined) return;
        writeLocalPrefs(storage, key, nextVal);
        if (typeof onChange === "function") onChange(nextVal);
      };
      api.storage.onChanged.addListener(listener);
    }

    return () => {
      if (!active) return;
      active = false;
      if (listener && typeof api.storage.onChanged?.removeListener === "function") {
        api.storage.onChanged.removeListener(listener);
      }
      listener = null;
    };
  }

  /** @param {unknown} text @param {DomControlsWindowLike | null} [win] @param {Document | null} [doc] */
  async function copyTextSafe(text, win = null, doc = null) {
    const str = String(text || "");
    if (!str) return false;
    const hostWin = /** @type {DomControlsWindowLike | null} */ (win || (typeof window !== "undefined" ? window : null));
    const hostDoc = doc || (typeof document !== "undefined" ? document : null);
    try {
      if (hostWin?.navigator?.clipboard?.writeText) {
        await hostWin.navigator.clipboard.writeText(str);
        return true;
      }
    } catch {
      // Fallback below
    }
    try {
      if (hostDoc?.body && typeof hostDoc.execCommand === "function") {
        const ta = hostDoc.createElement("textarea");
        ta.value = str;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        hostDoc.body.appendChild(ta);
        ta.select();
        hostDoc.execCommand("copy");
        ta.remove();
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  const api = {
    dispatchSafeEvent,
    setReactValue,
    insertTextIntoReactTextarea,
    readLocalPrefs,
    writeLocalPrefs,
    writeSyncedPrefs,
    hydrateSyncedPrefs,
    copyTextSafe,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaInPageDomControls = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
