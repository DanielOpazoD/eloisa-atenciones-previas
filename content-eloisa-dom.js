/**
 * Shared XSS-safe DOM, React-input, and local preference helpers for in-page
 * Eloísa productivity modules (`content-recipe-copier.js`, `content-clinical-accelerators.js`,
 * `content-eloisa-ux.js`).
 * Zero `innerHTML`, zero Chrome storage of PHI, 100% testable in Node fake-DOM.
 */
((root) => {
  function normalizeText(str) {
    return String(str || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  function makeEl(doc, tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "className") node.className = v;
      else if (k === "text") node.textContent = String(v);
      else if (k === "value") node.value = String(v);
      else if (k === "checked") node.checked = Boolean(v);
      else if (k === "disabled") node.disabled = Boolean(v);
      else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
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

  function sleep(ms) {
    return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
  }

  async function waitFor(predicate, timeoutMs, pollMs = 70) {
    const start = Date.now();
    while (true) {
      const res = predicate();
      if (res) return res;
      if (Date.now() - start >= timeoutMs) return null;
      await sleep(pollMs);
    }
  }

  function dispatchSafeEvent(target, type, CtorName = "Event", init = {}, win = null) {
    if (!target) return;
    const hostWin = win || (typeof window !== "undefined" ? window : null);
    if (typeof target.dispatchEvent === "function") {
      const Ctor = (hostWin && hostWin[CtorName]) || globalThis[CtorName] || globalThis.Event;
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
   */
  function setReactValue(el, rawVal, win = null) {
    if (!el) return;
    const hostWin = win || (typeof window !== "undefined" ? window : null);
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
   */
  function findOpenAttentionDrawers(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return [];
    const list = Array.from(doc.querySelectorAll(".attention-forms"));
    return list.filter((d) => isVisibleElement(d));
  }

  /**
   * Finds an open `.attention-forms` drawer whose `.attention-form-header label` matches `headerRe`.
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

  function findModalByText(doc, pattern, ignoreIds = []) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const modals = doc.querySelectorAll(".modal.show, .modal[role='dialog'], [role='dialog']");
    for (const m of modals) {
      if (ignoreIds.includes(m.id)) continue;
      if (pattern.test(String(m.textContent || ""))) return m;
    }
    return null;
  }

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

  function writeLocalPrefs(storage, key, value) {
    if (!storage || typeof storage.setItem !== "function") return false;
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  async function copyTextSafe(text, win = null, doc = null) {
    const str = String(text || "");
    if (!str) return false;
    const hostWin = win || (typeof window !== "undefined" ? window : null);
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
    normalizeText,
    makeEl,
    sleep,
    waitFor,
    dispatchSafeEvent,
    setReactValue,
    insertTextIntoReactTextarea,
    isVisibleElement,
    findOpenAttentionDrawers,
    findOpenDrawerByHeader,
    findModalByText,
    clickButtonByLabel,
    readLocalPrefs,
    writeLocalPrefs,
    copyTextSafe,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaInPageDom = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
