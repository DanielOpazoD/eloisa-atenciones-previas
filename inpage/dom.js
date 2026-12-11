/**
 * Shared XSS-safe DOM, React-input, single shared MutationObserver, canonical Eloísa selector,
 * and local preference helpers for in-page modules (`inpage/recipe-copier.js`,
 * `inpage/clinical-accelerators.js`, `inpage/encounter-ux.js`, `inpage/agenda-ux.js`).
 * Zero `innerHTML`, zero Chrome storage of PHI, 100% testable in Node fake-DOM.
 */
((root) => {
  /**
   * @typedef {Node | string | null | undefined | false} DomChild
   * @typedef {Window & {
   *   HTMLInputElement?: typeof HTMLInputElement,
   *   HTMLTextAreaElement?: typeof HTMLTextAreaElement,
   *   HTMLSelectElement?: typeof HTMLSelectElement,
   *   MutationObserver?: typeof MutationObserver,
   * }} DomWindowLike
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

  /** @param {unknown} str */
  function normalizeText(str) {
    return String(str || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  /** @param {Document} doc @param {string} tag @param {Record<string, unknown>} [attrs] @param {DomChild | DomChild[]} [children] @returns {HTMLElement} */
  function makeEl(doc, tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "className") node.className = String(v);
      else if (k === "text") node.textContent = String(v);
      else if (k === "value") /** @type {HTMLInputElement} */ (node).value = String(v);
      else if (k === "checked") /** @type {HTMLInputElement} */ (node).checked = Boolean(v);
      else if (k === "disabled") /** @type {HTMLButtonElement} */ (node).disabled = Boolean(v);
      else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(/** @type {Record<string, unknown>} */ (v))) {
          if (dv != null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), /** @type {EventListener} */ (v));
      } else {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child == null || child === false) continue;
      node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child);
    }
    return node;
  }

  /** @param {number} ms */
  function sleep(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  }

  /**
   * @template T
   * @param {() => T} predicate
   * @param {number} timeoutMs
   * @param {number} [pollMs]
   * @returns {Promise<T | null>}
   */
  async function waitFor(predicate, timeoutMs, pollMs = 70) {
    const start = Date.now();
    while (true) {
      const res = predicate();
      if (res) return res;
      if (Date.now() - start >= timeoutMs) return null;
      await sleep(pollMs);
    }
  }

  /** @param {Element | null | undefined} el */
  function isVisibleElement(el) {
    if (!el) return false;
    if (
      el.classList?.contains("treatment-anim-close") ||
      el.classList?.contains("attention-form-anim-close") ||
      el.classList?.contains("addDocument-anim-close")
    ) {
      return false;
    }
    if (typeof el.closest === "function") {
      const closed = el.closest(
        ".treatment-anim-close, .attention-form-anim-close, .addDocument-anim-close"
      );
      if (closed) return false;
    }
    return true;
  }

  /**
   * Returns all currently open Eloísa `.attention-forms` slide-over drawers (topmost last).
   * Shares a zero-TTL micro-cache across subscribers during a single `registerDomSync` flush
   * so 4+ in-page modules do not repeat identical DOM/style scans on the same tick.
   * @param {Document | ParentNode | null | undefined} doc
   */
  function findOpenAttentionDrawers(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    const syncEntry = domSyncRegistries.get(doc);
    if (syncEntry && syncEntry.dispatching && syncEntry.openDrawersCache !== null) {
      return syncEntry.openDrawersCache;
    }
    const list = Array.from(doc.querySelectorAll(".attention-forms"));
    const visible = list.filter((d) => isVisibleElement(d));
    if (syncEntry && syncEntry.dispatching) {
      syncEntry.openDrawersCache = visible;
    }
    return visible;
  }

  /**
   * Finds an open `.attention-forms` drawer whose `.attention-form-header label` matches `headerRe`.
   * @param {Document | ParentNode | null | undefined} doc @param {RegExp} headerRe
   */
  function findOpenDrawerByHeader(doc, headerRe) {
    const drawers = findOpenAttentionDrawers(doc);
    for (let i = drawers.length - 1; i >= 0; i -= 1) {
      const drawer = drawers[i];
      const lbl = drawer.querySelector?.(".attention-form-header label");
      const txt = normalizeText(lbl?.textContent || "");
      if (txt && headerRe.test(txt)) return drawer;
    }
    return null;
  }

  /** @param {Document | ParentNode | null | undefined} doc @param {RegExp} pattern @param {string[]} [ignoreIds] */
  function findModalByText(doc, pattern, ignoreIds = []) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const modals = doc.querySelectorAll(".modal.show, .modal[role='dialog'], [role='dialog']");
    for (const m of modals) {
      if (ignoreIds.includes(m.id)) continue;
      if (pattern.test(String(m.textContent || ""))) return m;
    }
    return null;
  }

  /** @param {Document | Element | ParentNode | null | undefined} container @param {RegExp} labelRe */
  function clickButtonByLabel(container, labelRe) {
    if (!container || typeof container.querySelectorAll !== "function") return false;
    const buttons = container.querySelectorAll("button");
    for (const btn of buttons) {
      if (btn.disabled) continue;
      if (labelRe.test(String(btn.textContent || "").trim())) {
        btn.click();
        return true;
      }
    }
    return false;
  }

  // ===========================================================================
  // SHARED SINGLE MUTATION OBSERVER + MV3 ZOMBIE-CONTEXT AUTO-TEARDOWN
  // ===========================================================================

  /** @typedef {{ observer: MutationObserver | null, callbacks: Set<() => void>, timer: ReturnType<typeof setTimeout> | null, debounceMs: number, dispatching: boolean, pendingWhileHidden: boolean, openDrawersCache: Element[] | null, onVisibilityChange: (() => void) | null }} DomSyncEntry */
  /** @type {WeakMap<object, DomSyncEntry>} */
  const domSyncRegistries = new WeakMap();
  /** @type {Set<() => void>} */
  const contextTeardowns = new Set();

  /** @param {Node | null | undefined} node */
  function isInPageOwnedNode(node) {
    let cur = /** @type {Element | null} */ (node && node.nodeType === 1 ? node : node?.parentNode || null);
    while (cur && cur.nodeType === 1) {
      if (String(cur.id || "").startsWith("eap")) return true;
      if (typeof cur.className === "string" && /\beap-/.test(cur.className)) return true;
      const ds = /** @type {HTMLElement} */ (cur).dataset;
      if (ds && Object.keys(ds).some((k) => k.startsWith("eap"))) return true;
      cur = cur.parentElement || (cur.parentNode && cur.parentNode.nodeType === 1 ? /** @type {Element} */ (cur.parentNode) : null);
    }
    return false;
  }

  /** @param {MutationRecord[] | undefined} records */
  function areRecordsExtensionOwned(records) {
    if (!Array.isArray(records) || records.length === 0) return false;
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      if (!rec) return false;
      if (isInPageOwnedNode(rec.target)) continue;
      const touched = [
        ...(rec.addedNodes ? Array.from(rec.addedNodes) : []),
        ...(rec.removedNodes ? Array.from(rec.removedNodes) : []),
      ];
      if (touched.length === 0 || !touched.every((n) => isInPageOwnedNode(n))) return false;
    }
    return true;
  }

  /** @param {Document} doc @param {DomSyncEntry} cur */
  function disposeDomSyncEntry(doc, cur) {
    if (cur.timer) { clearTimeout(cur.timer); cur.timer = null; }
    cur.callbacks.clear();
    cur.openDrawersCache = null;
    if (cur.onVisibilityChange && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("visibilitychange", cur.onVisibilityChange);
      cur.onVisibilityChange = null;
    }
    cur.observer?.disconnect?.();
    domSyncRegistries.delete(doc);
  }

  /** @param {ChromeStorageApiLike | null} [chromeApi] */
  function isExtensionContextInvalidated(chromeApi = null) {
    const api = chromeApi || (typeof chrome !== "undefined" ? chrome : null);
    return Boolean(api?.runtime && "id" in api.runtime && !api.runtime.id);
  }

  /** @param {() => void} fn */
  function registerContextTeardown(fn) {
    if (typeof fn !== "function") return () => {};
    contextTeardowns.add(fn);
    return () => contextTeardowns.delete(fn);
  }

  /** @param {Document | null | undefined} doc */
  function teardownInvalidatedContext(doc) {
    const disposers = Array.from(contextTeardowns);
    contextTeardowns.clear();
    for (const dispose of disposers) {
      try { dispose(); } catch { /* isolate teardown errors */ }
    }
    const cur = doc ? domSyncRegistries.get(doc) : null;
    if (doc && cur) disposeDomSyncEntry(doc, cur);
  }

  /**
   * Registers a sync callback against a single shared debounced MutationObserver per document.
   * Ignores self-mutations on extension-owned UI, pauses scans while the Eloísa tab is hidden
   * (flushing once on return), and shares a zero-TTL per-flush drawer cache across subscribers.
   * @param {Document | null | undefined} doc @param {DomWindowLike | null | undefined} win @param {() => void} callback @param {{ debounceMs?: number, chromeApi?: ChromeStorageApiLike | null }} [opts]
   */
  function registerDomSync(doc, win, callback, { debounceMs = 180, chromeApi = null } = {}) {
    if (!doc || typeof callback !== "function") return () => {};
    let entry = domSyncRegistries.get(doc);
    const delay = Math.max(0, Number(debounceMs) || 0);

    if (!entry) {
      entry = {
        observer: null,
        callbacks: new Set(),
        timer: null,
        debounceMs: delay || 180,
        dispatching: false,
        pendingWhileHidden: false,
        openDrawersCache: null,
        onVisibilityChange: null,
      };
      const currentEntry = entry;
      const flushCallbacks = () => {
        if (isExtensionContextInvalidated(chromeApi)) {
          teardownInvalidatedContext(doc);
          return;
        }
        if (doc.visibilityState === "hidden") {
          currentEntry.pendingWhileHidden = true;
          return;
        }
        currentEntry.pendingWhileHidden = false;
        currentEntry.dispatching = true;
        currentEntry.openDrawersCache = null;
        try {
          for (const fn of currentEntry.callbacks) {
            try {
              fn();
            } catch {
              // Isolate individual in-page module errors
            }
          }
        } finally {
          currentEntry.openDrawersCache = null;
          if (currentEntry.observer && typeof currentEntry.observer.takeRecords === "function") {
            currentEntry.observer.takeRecords();
          }
          currentEntry.dispatching = false;
        }
      };

      const ObserverCtor = win?.MutationObserver || globalThis.MutationObserver;
      if (typeof ObserverCtor === "function" && doc.body) {
        currentEntry.observer = new ObserverCtor((records) => {
          if (currentEntry.dispatching || areRecordsExtensionOwned(records)) return;
          if (isExtensionContextInvalidated(chromeApi)) {
            teardownInvalidatedContext(doc);
            return;
          }
          if (doc.visibilityState === "hidden") {
            currentEntry.pendingWhileHidden = true;
            return;
          }
          if (currentEntry.timer) clearTimeout(currentEntry.timer);
          currentEntry.timer = setTimeout(() => {
            currentEntry.timer = null;
            flushCallbacks();
          }, currentEntry.debounceMs);
        });
        currentEntry.observer.observe(doc.body, { childList: true, subtree: true });
      }
      if (typeof doc.addEventListener === "function") {
        currentEntry.onVisibilityChange = () => {
          if (doc.visibilityState !== "hidden" && currentEntry.pendingWhileHidden) {
            flushCallbacks();
          }
        };
        doc.addEventListener("visibilitychange", currentEntry.onVisibilityChange);
      }
      domSyncRegistries.set(doc, entry);
    } else if (delay > 0 && delay < entry.debounceMs) {
      entry.debounceMs = delay;
    }

    entry.callbacks.add(callback);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const cur = domSyncRegistries.get(doc);
      if (!cur) return;
      cur.callbacks.delete(callback);
      if (cur.callbacks.size === 0) disposeDomSyncEntry(doc, cur);
    };
  }

  /** @param {Document | null | undefined} doc */
  function getActiveDomObserverCount(doc) {
    if (!doc) return 0;
    const entry = domSyncRegistries.get(doc);
    return entry && entry.observer ? 1 : 0;
  }

  // ===========================================================================
  // CANONICAL ELOÍSA DOM SELECTORS (single source of truth for content.js & UX)
  // ===========================================================================

  /**
   * Locates Eloísa's visible "Pacientes citados" table and maps its column indexes.
   * @param {Document | ParentNode | null | undefined} doc
   */
  function findPacientesCitadosTable(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const tables = doc.querySelectorAll("table");
    for (let t = 0; t < Math.min(tables.length, 12); t += 1) {
      const table = tables[t];
      if (!isVisibleElement(table)) continue;
      const headerCells = table.querySelectorAll("thead th, thead td");
      const rowCells =
        headerCells.length > 0
          ? headerCells
          : table.querySelector("tr")?.querySelectorAll("th, td") || [];
      if (rowCells.length < 3) continue;

      /** @type {{ hora?: number, estado?: number, nombre?: number, tipoCupo?: number, llegada?: number, llamada?: number, razon?: number, tipoAtencion?: number }} */
      const colMap = {};
      for (let c = 0; c < rowCells.length; c += 1) {
        const h = normalizeText(rowCells[c].textContent || "");
        if (h.includes("hora cita")) colMap.hora = c;
        else if (h === "estado") colMap.estado = c;
        else if (h === "nombre") colMap.nombre = c;
        else if (h.includes("tipo cupo")) colMap.tipoCupo = c;
        else if (h.includes("llegada")) colMap.llegada = c;
        else if (h.includes("llamada")) colMap.llamada = c;
        else if (h.includes("razon")) colMap.razon = c;
        else if (h.includes("tipo de atencion") || h.includes("tipo atencion")) {
          colMap.tipoAtencion = c;
        }
      }
      if (colMap.hora != null && colMap.estado != null && colMap.nombre != null) {
        return { table, colMap };
      }
    }
    return null;
  }

  /**
   * Locates Eloísa's blue selected-patient info banner ("... y su run es <RUN>").
   * @param {Document | ParentNode | null | undefined} doc
   */
  function findSelectedPatientBanner(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const alerts = doc.querySelectorAll(".alert, .alert-info, [role='alert'], .card-body > div");
    for (let i = 0; i < Math.min(alerts.length, 20); i += 1) {
      const el = /** @type {HTMLElement} */ (alerts[i]);
      if (!isVisibleElement(el)) continue;
      if (el.dataset?.eapAgendaBar === "1" || el.dataset?.eapPreclose === "1") continue;
      const text = String(el.textContent || "").trim();
      if (!text || text.length > 320) continue;
      const runMatch = text.match(/su\s+run\s+es\s+([0-9.\-kK]{7,13})/i);
      if (!runMatch || !runMatch[1]) continue;
      const ageMatch = text.match(
        /Paciente\s+de\s+(\d+\s+a[ñn]os?(?:\s+\d+\s+mes(?:es)?)?|\d+\s+mes(?:es)?|\d+\s+d[ií]as?)/i
      );
      return {
        element: el,
        rutRaw: runMatch[1].replace(/[^0-9kK]/g, "").toUpperCase(),
        ageText: ageMatch ? ageMatch[1].replace(/\s+0\s+d[ií]a.*$/i, "").trim() : "",
      };
    }
    return null;
  }

  // ===========================================================================
  // SHARED FLOATING TOAST (1 single element per document)
  // ===========================================================================

  /** @type {WeakMap<object, { el: HTMLElement | null, timer: ReturnType<typeof setTimeout> | null }>} */
  const toastRegistry = new WeakMap();

  /** @param {Document | null | undefined} doc @param {unknown} message @param {number} [durationMs] */
  function showToast(doc, message, durationMs = 1800) {
    if (!doc || !doc.body || !message) return;
    let state = toastRegistry.get(doc);
    if (!state) {
      state = { el: null, timer: null };
      toastRegistry.set(doc, state);
    }
    let toastEl = state.el;
    if (!toastEl || !toastEl.parentNode) {
      toastEl = makeEl(doc, "div", {
        id: "eapUxToast",
        className: "eap-ux-toast eap-rc-hidden",
        role: "status",
        "aria-live": "polite",
      });
      state.el = toastEl;
      doc.body.appendChild(toastEl);
    }
    if (!toastEl) return;
    toastEl.textContent = String(message);
    toastEl.classList.remove("eap-rc-hidden");
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      if (state.el) state.el.classList.add("eap-rc-hidden");
      state.timer = null;
    }, Math.max(0, Number(durationMs) || 0));
  }

  /** @param {Document | null | undefined} doc */
  function clearToast(doc) {
    if (!doc) return;
    const state = toastRegistry.get(doc);
    if (!state) return;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    if (state.el) state.el.classList.add("eap-rc-hidden");
  }

  /**
   * Selectors for all root UI containers injected into Eloísa by our `inpage/*` modules.
   * Swept once per fresh isolated world so reloading the extension (`↻`) without refreshing
   * Eloísa (`F5`) never leaves behind stale buttons with dead event listeners.
   */
  const INPAGE_OWNED_SELECTORS = [
    '[data-eap-rc-trigger="1"]',
    '[data-eap-oa-presets="1"]',
    '[data-eap-act-favs="1"]',
    '[data-eap-dx-trigger="1"]',
    '[data-eap-ux-snippets="1"]',
    '[data-eap-preclose="1"]',
    '[data-eap-agenda-bar="1"]',
    '[data-eap-ag-copy-run="1"]',
    "#eapRecipeCopyOverlay",
    "#eapDxCopyOverlay",
    "#eapQuickNavOverlay",
    "#eapUxToast",
  ].join(", ");

  /** @param {Document | ParentNode | null | undefined} doc */
  function purgeStaleInPageNodes(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return 0;
    const stale = doc.querySelectorAll(INPAGE_OWNED_SELECTORS);
    for (let i = 0; i < stale.length; i += 1) {
      stale[i].remove();
    }
    return stale.length;
  }

  const controls =
    root.EloisaInPageDomControls ||
    (typeof require === "function" ? require("./dom-controls.js") : {});

  const api = {
    ...controls,
    normalizeText,
    makeEl,
    sleep,
    waitFor,
    isVisibleElement,
    findOpenAttentionDrawers,
    findOpenDrawerByHeader,
    findModalByText,
    clickButtonByLabel,
    registerDomSync,
    getActiveDomObserverCount,
    isExtensionContextInvalidated,
    registerContextTeardown,
    teardownInvalidatedContext,
    findPacientesCitadosTable,
    findSelectedPatientBanner,
    showToast,
    clearToast,
    purgeStaleInPageNodes,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
    return;
  }

  // Browser isolated-world bootstrap: run once per fresh extension reload
  if (!root.__ELOISA_INPAGE_DOM_BOOTED__) {
    root.__ELOISA_INPAGE_DOM_BOOTED__ = true;
    if (typeof document !== "undefined") {
      purgeStaleInPageNodes(document);
    }
  }
  root.EloisaInPageDom = /** @type {EloisaInPageDomApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : window);
