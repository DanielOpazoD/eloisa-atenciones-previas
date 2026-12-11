/**
 * Safe DOM creation & clinical UX helpers (strictly XSS-safe: textContent only).
 */

import { svgIcon, iconLabel } from "./icons.js";

// Icons live in ./icons.js; re-exported here so views keep a single DOM-helpers import.
export { svgIcon, iconLabel };

/**
 * @typedef {Node | string | false | null | undefined} ElChild
 * @typedef {{
 *   a: HTMLAnchorElement,
 *   button: HTMLButtonElement,
 *   canvas: HTMLCanvasElement,
 *   details: HTMLDetailsElement,
 *   dialog: HTMLDialogElement,
 *   form: HTMLFormElement,
 *   iframe: HTMLIFrameElement,
 *   img: HTMLImageElement,
 *   input: HTMLInputElement,
 *   label: HTMLLabelElement,
 *   select: HTMLSelectElement,
 *   textarea: HTMLTextAreaElement,
 * }} SpecificElTagMap
 */

/**
 * XSS-safe element builder. Besides plain attributes it understands:
 * - `className`, `text` (textContent), `dataset` and `onEvent` listeners;
 * - `icon: "name"` or `icon: ["name", size]` for an icon-only control (keep `title` +
 *   `aria-label` on it);
 * - `iconText: ["name", "Label", size?, trailing?]` for an icon + label control.
 * Icon nodes are inserted before `children`.
 * @template {string} T
 * @param {T} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {ElChild | ReadonlyArray<ElChild>} [children]
 * @returns {T extends keyof SpecificElTagMap ? SpecificElTagMap[T] : HTMLElement}
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  /** @type {Node[]} */
  let iconNodes = [];
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "className") node.className = String(v);
    else if (k === "text") node.textContent = String(v);
    else if (k === "icon") {
      iconNodes = [
        Array.isArray(v)
          ? svgIcon(String(v[0]), /** @type {number | undefined} */ (v[1]))
          : svgIcon(String(v), 12),
      ];
    } else if (k === "iconText" && Array.isArray(v)) {
      iconNodes = iconLabel(
        String(v[0]),
        String(v[1]),
        /** @type {number | undefined} */ (v[2]),
        /** @type {boolean | undefined} */ (v[3])
      );
    } else if (k === "dataset" && typeof v === "object") {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv != null) node.dataset[dk] = String(dv);
      }
    } else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), /** @type {EventListener} */ (v));
    } else {
      node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  const list = [...iconNodes, ...(Array.isArray(children) ? children : [children])];
  for (const child of list) {
    if (child == null || child === false) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return /** @type {T extends keyof SpecificElTagMap ? SpecificElTagMap[T] : HTMLElement} */ (
    /** @type {unknown} */ (node)
  );
}

/**
 * @template {unknown[]} Args
 * @param {(...args: Args) => unknown} fn
 * @param {number} [waitMs]
 * @returns {(...args: Args) => void}
 */
export function debounce(fn, waitMs = 120) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return (...args) => {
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
 * @param {unknown} text
 * @param {unknown} query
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
 * @typedef {Object} DropdownMenuItem
 * @property {"item"} [kind]
 * @property {string} [className]
 * @property {string} [text]
 * @property {string} [title]
 * @property {ReadonlyArray<ElChild>} [children]
 * @property {Record<string, string | number | boolean | null | undefined>} [dataset]
 * @property {boolean} [disabled]
 * @property {"menuitem" | "menuitemradio"} [role]
 * @property {boolean} [checked]
 * @property {() => void} onSelect
 */
/**
 * @typedef {{ kind: "section", label: string, tone?: "accent" | "default" }} DropdownMenuSection
 * @typedef {{ kind: "pills", items: ReadonlyArray<DropdownMenuItem>, className?: string }} DropdownMenuPillsRow
 * @typedef {DropdownMenuItem | DropdownMenuSection | DropdownMenuPillsRow} DropdownMenuEntry
 */

/**
 * Reusable accessible dropdown menu builder shared across the patient banner
 * (Clinical Actions menu, Print options menu, and document menus).
 * Supports flat items, subtle section headers (`kind: "section"`), compact quick-pill rows
 * (`kind: "pills"`), full keyboard navigation (Arrow/Home/End/Esc), and viewport clamping.
 *
 * @param {{
 *   wrapClass?: string,
 *   triggerClass?: string,
 *   menuClass?: string,
 *   triggerTitle?: string,
 *   triggerAriaLabel?: string,
 *   menuAriaLabel: string,
 *   triggerChildren: ReadonlyArray<ElChild>,
 *   items: ReadonlyArray<DropdownMenuEntry>,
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
  /** @type {HTMLElement | null} */
  let menuEl = null;
  /** @type {HTMLButtonElement | null} */
  let triggerBtn = null;
  /** @type {HTMLElement | null} */
  let wrapEl = null;

  const closeThisMenu = () => {
    if (menuEl) menuEl.classList.add("hidden");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
  };

  /** @type {HTMLButtonElement[]} */
  const menuItemNodes = [];
  /** @param {DropdownMenuItem} item @param {string} [defaultCls] */
  const buildButtonNode = (item, defaultCls = "print-menu-item") => {
    const btn = /** @type {HTMLButtonElement} */ (
      el(
        "button",
        {
          className: item.className || defaultCls,
          type: "button",
          role: item.role || "menuitem",
          title: item.title || undefined,
          "aria-checked": item.role === "menuitemradio" ? String(Boolean(item.checked)) : undefined,
          disabled: item.disabled ? true : undefined,
          text: item.children ? undefined : item.text,
          dataset: item.dataset,
          onClick: (/** @type {MouseEvent} */ e) => {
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
    menuItemNodes.push(btn);
    return btn;
  };

  /** @type {HTMLElement[]} */
  const menuChildren = [];
  for (const entry of items) {
    if (!entry) continue;
    if (entry.kind === "section") {
      menuChildren.push(
        el("div", {
          className: `menu-section-head${entry.tone === "accent" ? " is-accent" : ""}`,
          role: "presentation",
          text: entry.label,
        })
      );
    } else if (entry.kind === "pills") {
      const pillButtons = (entry.items || []).map((p) => buildButtonNode(p, "menu-quick-pill"));
      if (pillButtons.length) {
        menuChildren.push(
          el("div", { className: `menu-pills-row ${entry.className || ""}`.trim(), role: "group" }, pillButtons)
        );
      }
    } else {
      menuChildren.push(buildButtonNode(entry));
    }
  }

  menuEl = el(
    "div",
    {
      className: `${menuClass} hidden`.trim(),
      role: "menu",
      "aria-label": menuAriaLabel,
      onKeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
          if (typeof triggerBtn?.focus === "function") triggerBtn.focus();
          return;
        }
        if (
          e.key !== "ArrowDown" &&
          e.key !== "ArrowUp" &&
          e.key !== "ArrowRight" &&
          e.key !== "ArrowLeft" &&
          e.key !== "Home" &&
          e.key !== "End"
        ) {
          return;
        }
        if (!menuItemNodes.length) return;
        e.preventDefault();
        e.stopPropagation();
        const curIdx = menuItemNodes.indexOf(/** @type {HTMLButtonElement} */ (e.target));
        let nextIdx = 0;
        if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = menuItemNodes.length - 1;
        else {
          const delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
          nextIdx =
            curIdx === -1
              ? 0
              : (curIdx + delta + menuItemNodes.length) % menuItemNodes.length;
        }
        if (typeof menuItemNodes[nextIdx]?.focus === "function") {
          menuItemNodes[nextIdx].focus();
        }
      },
    },
    menuChildren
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
      onClick: (/** @type {MouseEvent} */ e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!menuEl || !triggerBtn) return;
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
            menuEl.style.maxHeight = "";
            const rect = menuEl.getBoundingClientRect();
            const vw = window.innerWidth || 0;
            const vh = window.innerHeight || 0;
            if (vw > 0 && rect.right > vw - 8) {
              menuEl.style.left = "auto";
              menuEl.style.right = "0";
            }
            const aligned = menuEl.getBoundingClientRect();
            if (vw > 0 && aligned.left < 8) {
              menuEl.style.left = "auto";
              menuEl.style.right = `${Math.round(aligned.left - 8)}px`;
            }
            if (vh > 0 && aligned.bottom > vh - 10) {
              const avail = Math.max(180, Math.floor(vh - aligned.top - 10));
              menuEl.style.maxHeight = `${avail}px`;
            }
          }
          triggerBtn.setAttribute("aria-expanded", "true");
          if (registerOpenMenu && wrapEl) registerOpenMenu({ wrap: wrapEl, close: closeThisMenu });
        } else {
          closeThisMenu();
          if (registerOpenMenu) registerOpenMenu(null);
        }
      },
    },
    triggerChildren
  );

  wrapEl = el("div", { className: wrapClass }, [triggerBtn, menuEl]);
  return /** @type {HTMLDivElement} */ (wrapEl);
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

  const onPointerDown = (/** @type {Event} */ e) => {
    if (openEntry && !openEntry.wrap.contains(/** @type {Node | null} */ (e.target))) {
      release(true);
    }
  };
  const onKeydown = (/** @type {KeyboardEvent} */ e) => {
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
 * @typedef {{ focus: () => void, isConnected?: boolean }} FocusableElement
 */

/**
 * Captures the focused element before opening a modal and restores focus gently on close
 * (only if still connected and focusable; safe in both browser DOM and Node fake-DOM).
 */
export function createFocusRestorer() {
  /** @type {FocusableElement | null} */
  let previousEl = null;

  function capture() {
    if (typeof document === "undefined") return;
    const active = /** @type {(Element & Partial<FocusableElement>) | null} */ (
      document.activeElement
    );
    if (active && active !== document.body && typeof active.focus === "function") {
      previousEl = /** @type {FocusableElement} */ (active);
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

const FOCUSABLE_MODAL_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Returns visible, tab-reachable elements inside a modal container.
 * Safe in both browser DOM and lightweight synthetic fake-DOM tests.
 * @param {HTMLElement} root
 * @returns {HTMLElement[]}
 */
function getModalFocusables(root) {
  if (!root || typeof root.querySelectorAll !== "function") return [];
  const list = Array.from(root.querySelectorAll(FOCUSABLE_MODAL_SELECTOR));
  return /** @type {HTMLElement[]} */ (
    list.filter((node) => {
      const elNode = /** @type {HTMLElement} */ (node);
      if (elNode.hidden || elNode.classList?.contains("hidden")) return false;
      if (typeof elNode.closest === "function" && elNode.closest(".hidden, [hidden]")) return false;
      return typeof elNode.focus === "function";
    })
  );
}

/**
 * Shared modal visibility, WAI-ARIA Tab focus trap, and focus-restoration shell (`isOpen`, `show`, `hide`).
 * Keeps keyboard containment, focus capture/restore, and DOM cleanup consistent across Side Panel modals.
 * @param {HTMLElement | null | undefined} modalEl
 * @param {{ clearOnClose?: boolean }} [opts]
 */
export function createModalShell(modalEl, { clearOnClose = true } = {}) {
  const focus = createFocusRestorer();
  let open = false;
  let trapBound = false;

  /** @param {Event} rawEvent */
  function handleTrapKeydown(rawEvent) {
    const e = /** @type {KeyboardEvent} */ (rawEvent);
    if (!open || !modalEl || e.key !== "Tab") return;
    const focusables = getModalFocusables(modalEl);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = typeof document !== "undefined" ? document.activeElement : null;
    if (e.shiftKey) {
      if (active === first || !active || (typeof modalEl.contains === "function" && !modalEl.contains(active))) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !active || (typeof modalEl.contains === "function" && !modalEl.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  return {
    isOpen: () => open && Boolean(modalEl && !modalEl.classList.contains("hidden")),
    show() {
      if (!open) focus.capture();
      open = true;
      modalEl?.classList.remove("hidden");
      if (modalEl && !trapBound && typeof modalEl.addEventListener === "function") {
        modalEl.addEventListener("keydown", handleTrapKeydown);
        trapBound = true;
      }
    },
    hide() {
      const wasOpen = open;
      open = false;
      if (modalEl) {
        if (trapBound && typeof modalEl.removeEventListener === "function") {
          modalEl.removeEventListener("keydown", handleTrapKeydown);
          trapBound = false;
        }
        modalEl.classList.add("hidden");
        if (clearOnClose && typeof modalEl.replaceChildren === "function") {
          modalEl.replaceChildren();
        }
      }
      if (wasOpen) focus.restore();
    },
  };
}
