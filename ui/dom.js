/**
 * Safe DOM creation & clinical UX helpers (strictly XSS-safe: textContent only).
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_PATHS = {
  printer: [
    "M6 9V2h12v7",
    "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
    "M6 14h12v8H6z",
  ],
  history: [
    "M3 12a9 9 0 1 0 3-6.7L3 8",
    "M3 3v5h5",
    "M12 7v5l3 2",
  ],
  download: [
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M7 10l5 5 5-5",
    "M12 15V3",
  ],
  mine: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M16 11l2 2 4-4",
  ],
  unlock: [
    "M7 11V7a5 5 0 0 1 9.9-1",
    "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z",
  ],
  actions: [
    "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
    "M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z",
    "M12 11v6",
    "M9 14h6",
  ],
  flask: [
    "M9 3h6",
    "M10 3v5.5L4.5 18a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 8.5V3",
    "M8.5 14h7",
  ],
  scan: [
    "M4 7V5a1 1 0 0 1 1-1h2",
    "M17 4h2a1 1 0 0 1 1 1v2",
    "M20 17v2a1 1 0 0 1-1 1h-2",
    "M7 20H5a1 1 0 0 1-1-1v-2",
    "M8 12h8",
    "M12 8v8",
  ],
  fitWidth: [
    "M3 5v14",
    "M21 5v14",
    "M6 12h12",
    "M9 9l-3 3 3 3",
    "M15 9l3 3-3 3",
  ],
  fitPage: [
    "M6 6V3h3",
    "M15 3h3v3",
    "M18 18v3h-3",
    "M9 21H6v-3",
    "M8 6h8v12H8z",
  ],
  undo: [
    "M9 14L4 9l5-5",
    "M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  ],
  trash: [
    "M3 6h18",
    "M8 6V4h8v2",
    "M19 6l-1 14H6L5 6",
  ],
  edit: [
    "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",
    "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
  ],
  spark: [
    "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z",
    "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z",
  ],
  check: [
    "M20 6L9 17l-5-5",
  ],
  userX: [
    "M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2",
    "M8.5 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M17 8l5 5",
    "M22 8l-5 5",
  ],
  calendar: [
    "M8 2v4",
    "M16 2v4",
    "M3 10h18",
    "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  ],
  clock: [
    "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
    "M12 6v6l4 2",
  ],
  ban: [
    "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
    "M4.93 4.93l14.14 14.14",
  ],
  fileText: [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
    "M8 13h8",
    "M8 17h6",
  ],
  eye: [
    "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z",
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  ],
  eyeOff: [
    "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94",
    "M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19",
    "M14.12 14.12a3 3 0 1 1-4.24-4.24",
    "M1 1l22 22",
  ],
  sun: [
    "M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z",
    "M12 1v2",
    "M12 21v2",
    "M4.22 4.22l1.42 1.42",
    "M18.36 18.36l1.42 1.42",
    "M1 12h2",
    "M21 12h2",
    "M4.22 19.78l1.42-1.42",
    "M18.36 5.64l1.42-1.42",
  ],
  moon: [
    "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z",
  ],
  contrast: [
    "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
    "M12 2v20",
  ],
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],
};

export function svgIcon(name, size = 13) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[name] || []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "className") node.className = v;
    else if (k === "text") node.textContent = v;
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
    node.appendChild(
      typeof child === "string" ? document.createTextNode(child) : child
    );
  }
  return node;
}

export function debounce(fn, waitMs = 120) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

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
        role: "menuitem",
        disabled: item.disabled ? true : undefined,
        text: item.children ? undefined : item.text,
        dataset: item.dataset,
        onClick: (e) => {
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
      onKeydown: (e) => {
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
      onClick: (e) => {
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
