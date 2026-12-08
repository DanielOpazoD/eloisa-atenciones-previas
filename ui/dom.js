/**
 * Safe DOM creation & clinical UX helpers (strictly XSS-safe: textContent only).
 */

import { svgIcon, iconLabel } from "./icons.js";

// Icons live in ./icons.js; re-exported here so views keep a single DOM-helpers import.
export { svgIcon, iconLabel };

/**
 * XSS-safe element builder. Besides plain attributes it understands:
 * - `className`, `text` (textContent), `dataset` and `onEvent` listeners;
 * - `icon: "name"` or `icon: ["name", size]` for an icon-only control (keep `title` +
 *   `aria-label` on it);
 * - `iconText: ["name", "Label", size?, trailing?]` for an icon + label control.
 * Icon nodes are inserted before `children`.
 * @param {string} tag
 * @param {Record<string, any>} [attrs]
 * @param {any} [children]
 * @returns {any}
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  /** @type {any[]} */
  let iconNodes = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "className") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "icon") iconNodes = [Array.isArray(v) ? svgIcon(v[0], v[1]) : svgIcon(v, 12)];
    else if (k === "iconText") iconNodes = iconLabel(v[0], v[1], v[2], v[3]);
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
  const list = [...iconNodes, ...(Array.isArray(children) ? children : [children])];
  for (const child of list) {
    if (child == null || child === false) continue;
    node.appendChild(
      typeof child === "string" ? document.createTextNode(child) : child
    );
  }
  return node;
}

/** @param {(...args: any[]) => any} fn @param {number} [waitMs] */
export function debounce(fn, waitMs = 120) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return (/** @type {any[]} */ ...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

/** @param {string} text */
export async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

/**
 * Safely splits text into Text nodes and <mark class="search-hit"> elements
 * matching accent-insensitive search tokens without ever touching innerHTML.
 * @param {any} text
 * @param {any} query
 */
export function buildHighlightedNodes(text, query) {
  const str = String(text ?? "");
  const rawTokens = String(query ?? "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (!str || !rawTokens.length) {
    return [document.createTextNode(str)];
  }

  // Build accent-stripped index map back to original string indices
  const chars = Array.from(str);
  const normChars = [];
  const origIndex = [];
  let cursor = 0;
  for (const ch of chars) {
    const stripped = ch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (let j = 0; j < stripped.length; j += 1) {
      normChars.push(stripped[j]);
      origIndex.push(cursor);
    }
    cursor += ch.length;
  }
  const normStr = normChars.join("");

  // Collect matched spans [start, end) in original string coordinates
  const spans = [];
  for (const tok of rawTokens) {
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(tok, from);
      if (idx === -1) break;
      const startOrig = origIndex[idx];
      const endIdx = idx + tok.length;
      const endOrig =
        endIdx < origIndex.length ? origIndex[endIdx] : str.length;
      if (endOrig > startOrig) {
        spans.push([startOrig, endOrig]);
      }
      from = idx + tok.length;
    }
  }

  if (!spans.length) {
    return [document.createTextNode(str)];
  }

  // Merge overlapping spans
  spans.sort((a, b) => a[0] - b[0]);
  const merged = [spans[0]];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = spans[i];
    if (curr[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], curr[1]);
    } else {
      merged.push(curr);
    }
  }

  const out = [];
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) out.push(document.createTextNode(str.slice(pos, s)));
    const mark = document.createElement("mark");
    mark.className = "search-hit";
    mark.textContent = str.slice(s, e);
    out.push(mark);
    pos = e;
  }
  if (pos < str.length) {
    out.push(document.createTextNode(str.slice(pos)));
  }
  return out;
}

/**
 * Reusable accessible dropdown menu builder shared across the green patient banner
 * (Clinical Actions menu, Print options menu, and future toolbar menus).
 *
 * @param {{
 *   wrapClass?: string,
 *   triggerClass?: string,
 *   menuClass?: string,
 *   triggerTitle?: string,
 *   triggerAriaLabel?: string,
 *   menuAriaLabel: string,
 *   triggerChildren: any[],
 *   items: Array<{
 *     className?: string,
 *     text?: string,
 *     children?: any[],
 *     dataset?: Record<string, any>,
 *     disabled?: boolean,
 *     role?: "menuitem" | "menuitemradio",
 *     checked?: boolean,
 *     onSelect: () => void,
 *   }>,
 *   registerOpenMenu?: ((entry: { wrap: HTMLElement, close: () => void } | null) => void) | null,
 * }} opts
 */
export function createDropdownMenu({
  wrapClass = "print-menu-wrap",
  triggerClass = "icon-act-btn print-menu-trigger",
  menuClass = "print-menu",
  triggerTitle = "",
  triggerAriaLabel = "",
  menuAriaLabel,
  triggerChildren,
  items,
  registerOpenMenu = null,
}) {
  /** @type {any} */
  let menuEl = null;
  /** @type {any} */
  let triggerBtn = null;
  /** @type {any} */
  let wrapEl = null;

  const closeThisMenu = () => {
    if (menuEl) menuEl.classList.add("hidden");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
  };

  const menuItemNodes = items.map((item) =>
    el(
      "button",
      {
        className: item.className || "print-menu-item",
        type: "button",
        role: item.role || "menuitem",
        "aria-checked": item.role === "menuitemradio" ? String(Boolean(item.checked)) : undefined,
        disabled: item.disabled ? true : undefined,
        text: item.children ? undefined : item.text,
        dataset: item.dataset,
        onClick: (/** @type {any} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          if (item.disabled) return;
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
          item.onSelect();
        },
      },
      item.children || []
    )
  );

  menuEl = el(
    "div",
    {
      className: `${menuClass} hidden`.trim(),
      role: "menu",
      "aria-label": menuAriaLabel,
      onKeydown: (/** @type {any} */ e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        if (!menuItemNodes.length) return;
        e.preventDefault();
        e.stopPropagation();
        const curIdx = menuItemNodes.indexOf(e.target);
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIdx =
          curIdx === -1
            ? 0
            : (curIdx + delta + menuItemNodes.length) % menuItemNodes.length;
        if (typeof menuItemNodes[nextIdx]?.focus === "function") {
          menuItemNodes[nextIdx].focus();
        }
      },
    },
    menuItemNodes
  );

  triggerBtn = el(
    "button",
    {
      className: triggerClass,
      type: "button",
      title: triggerTitle || undefined,
      "aria-label": triggerAriaLabel || undefined,
      "aria-haspopup": "menu",
      "aria-expanded": "false",
      onClick: (/** @type {any} */ e) => {
        e.preventDefault();
        e.stopPropagation();
        const opening = menuEl.classList.contains("hidden");
        if (opening) {
          menuEl.classList.remove("hidden");
          if (
            typeof window !== "undefined" &&
            typeof menuEl.getBoundingClientRect === "function" &&
            menuEl.style
          ) {
            menuEl.style.left = "";
            menuEl.style.right = "";
            const rect = menuEl.getBoundingClientRect();
            const vw = window.innerWidth || 0;
            if (vw > 0 && rect.right > vw - 8) {
              menuEl.style.left = "auto";
              menuEl.style.right = "0";
              const flipped = menuEl.getBoundingClientRect();
              if (flipped.left < 8) {
                menuEl.style.right = `${Math.round(flipped.left - 8)}px`;
              }
            }
          }
          triggerBtn.setAttribute("aria-expanded", "true");
          if (registerOpenMenu) registerOpenMenu({ wrap: wrapEl, close: closeThisMenu });
        } else {
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
        }
      },
    },
    triggerChildren
  );

  wrapEl = el("div", { className: wrapClass }, [triggerBtn, menuEl]);
  return wrapEl;
}

/**
 * `createDropdownMenu` for surfaces without a menu registry (modals that re-render
 * wholesale): closes itself on an outside pointer press or Escape and removes its
 * document listeners as soon as it closes. Escape is consumed so it does not also
 * close the modal underneath.
 * @param {Parameters<typeof createDropdownMenu>[0]} opts
 */
export function createStandaloneDropdownMenu(opts) {
  /** @type {{ wrap: HTMLElement, close: () => void } | null} */
  let openEntry = null;

  const onPointerDown = (/** @type {any} */ e) => {
    if (openEntry && !openEntry.wrap.contains(e.target)) release(true);
  };
  const onKeydown = (/** @type {any} */ e) => {
    if (e.key !== "Escape" || !openEntry) return;
    e.stopPropagation();
    e.preventDefault();
    release(true);
  };

  /** @param {boolean} closeMenu */
  function release(closeMenu) {
    const entry = openEntry;
    openEntry = null;
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeydown, true);
    if (closeMenu && entry) entry.close();
  }

  return createDropdownMenu({
    ...opts,
    registerOpenMenu: (entry) => {
      if (!entry) {
        release(false);
        return;
      }
      openEntry = entry;
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeydown, true);
    },
  });
}

/**
 * Captures the focused element before opening a modal and restores focus gently on close
 * (only if still connected and focusable; safe in both browser DOM and Node fake-DOM).
 */
export function createFocusRestorer() {
  /** @type {any} */
  let previousEl = null;

  function capture() {
    if (typeof document === "undefined") return;
    const active = /** @type {any} */ (document.activeElement);
    if (active && active !== document.body && typeof active.focus === "function") {
      previousEl = active;
    }
  }

  function restore() {
    const target = previousEl;
    previousEl = null;
    if (!target || typeof target.focus !== "function") return;
    if ("isConnected" in target && target.isConnected === false) return;
    try {
      target.focus();
    } catch {
      // Ignore focus errors on hidden/detached controls
    }
  }

  function clear() {
    previousEl = null;
  }

  return { capture, restore, clear };
}

/**
 * Shared modal visibility + focus-restoration shell (`isOpen`, `show`, `hide`).
 * Keeps focus capture/restore and DOM cleanup consistent across Side Panel modals.
 * @param {HTMLElement | null | undefined} modalEl
 * @param {{ clearOnClose?: boolean }} [opts]
 */
export function createModalShell(modalEl, { clearOnClose = true } = {}) {
  const focus = createFocusRestorer();
  let open = false;

  return {
    isOpen: () => open && Boolean(modalEl && !modalEl.classList.contains("hidden")),
    show() {
      if (!open) focus.capture();
      open = true;
      modalEl?.classList.remove("hidden");
    },
    hide() {
      const wasOpen = open;
      open = false;
      if (modalEl) {
        modalEl.classList.add("hidden");
        if (clearOnClose && typeof modalEl.replaceChildren === "function") {
          modalEl.replaceChildren();
        }
      }
      if (wasOpen) focus.restore();
    },
  };
}
