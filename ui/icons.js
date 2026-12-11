/**
 * Side Panel icon set: 24×24 stroke icons drawn with `currentColor`, so every icon follows
 * the active light/dark theme and renders identically on every operating system (unlike
 * emoji or text glyphs). Strictly XSS-safe: nodes are built with `createElementNS` only.
 *
 * Each entry is a list of SVG path `d` strings (circles and rects are expressed as paths).
 */

const SVG_NS = "http://www.w3.org/2000/svg";

const CIRCLE_24 = "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z";
const ROUNDED_FRAME = "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z";
const LOCK_BODY = "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z";

/** @type {Readonly<Record<string, readonly string[]>>} */
const ICON_PATHS = Object.freeze({
  // --- Clinical actions & documents ---
  actions: [
    "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
    "M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v0a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z",
    "M12 11v6",
    "M9 14h6",
  ],
  clipboard: [
    "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",
    "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z",
    "M9 12h6",
    "M9 16h4",
  ],
  fileText: [
    "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
    "M14 2v6h6",
    "M8 13h8",
    "M8 17h6",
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
  xray: [ROUNDED_FRAME, "M12 7v10", "M8.5 9.5h7", "M7.5 12.5h9", "M9 15.5h6"],
  hospital: [
    "M3 21h18",
    "M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16",
    "M12 7v6",
    "M9 10h6",
    "M9 21v-4h6v4",
  ],
  pill: [
    "M10.5 20.5l10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7z",
    "M8.5 8.5l7 7",
  ],
  stethoscope: [
    "M11 2v2",
    "M5 2v2",
    "M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1",
    "M8 15a6 6 0 0 0 12 0v-3",
    "M20 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  ],
  spark: [
    "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z",
    "M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z",
  ],
  zap: ["M13 2L3 14h9l-1 8 10-12h-9l1-8z"],
  trendingUp: ["M23 6l-9.5 9.5-5-5L1 18", "M17 6h6v6"],
  phone: [
    "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z",
  ],
  paperclip: [
    "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48",
  ],

  // --- Generic actions ---
  printer: [
    "M6 9V2h12v7",
    "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
    "M6 14h12v8H6z",
  ],
  download: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"],
  copy: [
    "M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z",
    "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  ],
  edit: [
    "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",
    "M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z",
  ],
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6"],
  undo: ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  refresh: ["M23 4v6h-6", "M20.49 15a9 9 0 1 1-2.12-9.36L23 10"],
  rotateCw: ["M21 2v6h-6", "M21 8a9 9 0 1 0 2.64 6.36"],
  swap: ["M17 1l4 4-4 4", "M3 11V9a4 4 0 0 1 4-4h14", "M7 23l-4-4 4-4", "M21 13v2a4 4 0 0 1-4 4H3"],
  plus: ["M12 5v14", "M5 12h14"],
  minus: ["M5 12h14"],
  check: ["M20 6L9 17l-5-5"],
  close: ["M18 6L6 18", "M6 6l12 12"],
  search: ["M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z", "M21 21l-4.35-4.35"],
  filter: ["M22 3H2l8 9.46V19l4 2v-8.54L22 3z"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  grip: [
    "M9 5h.01",
    "M9 12h.01",
    "M9 19h.01",
    "M15 5h.01",
    "M15 12h.01",
    "M15 19h.01",
  ],
  settings: [
    "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z",
  ],

  // --- Navigation & layout ---
  arrowLeft: ["M19 12H5", "M12 19l-7-7 7-7"],
  arrowRight: ["M5 12h14", "M12 5l7 7-7 7"],
  arrowUp: ["M12 19V5", "M5 12l7-7 7 7"],
  arrowDown: ["M12 5v14", "M19 12l-7 7-7-7"],
  arrowsVertical: ["M12 3v18", "M8 7l4-4 4 4", "M8 17l4 4 4-4"],
  external: ["M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6", "M15 3h6v6", "M10 14L21 3"],
  expand: ["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"],
  collapse: ["M4 14h6v6", "M20 10h-6V4", "M14 10l7-7", "M3 21l7-7"],
  fitWidth: ["M3 5v14", "M21 5v14", "M6 12h12", "M9 9l-3 3 3 3", "M15 9l3 3-3 3"],
  fitPage: ["M6 6V3h3", "M15 3h3v3", "M18 18v3h-3", "M9 21H6v-3", "M8 6h8v12H8z"],
  history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l3 2"],
  link: [
    "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71",
    "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  ],

  // --- Status, privacy & theme ---
  mine: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M16 11l2 2 4-4",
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
  clock: [CIRCLE_24, "M12 6v6l4 2"],
  hourglass: [
    "M5 22h14",
    "M5 2h14",
    "M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22",
    "M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2",
  ],
  ban: [CIRCLE_24, "M4.93 4.93l14.14 14.14"],
  lock: [LOCK_BODY, "M7 11V7a5 5 0 0 1 10 0v4"],
  unlock: ["M7 11V7a5 5 0 0 1 9.9-1", LOCK_BODY],
  shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
  eye: ["M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z", "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"],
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
  moon: ["M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"],
  contrast: [CIRCLE_24, "M12 2v20"],
  pulse: ["M3 12h4l3-7 4 14 3-7h4"],
});

export const ICON_NAMES = Object.freeze(Object.keys(ICON_PATHS));

/** @param {string} name */
export function hasIcon(name) {
  return Object.prototype.hasOwnProperty.call(ICON_PATHS, name);
}

/**
 * Builds a decorative stroke icon. Unknown names render an empty (harmless) svg at runtime;
 * tests/visual-system.test.mjs guarantees every name used by the code base is defined.
 * @param {string} name
 * @param {number} [size]
 */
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
  svg.setAttribute("focusable", "false");
  svg.setAttribute("data-icon-name", name);
  for (const d of hasIcon(name) ? ICON_PATHS[name] : []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

/**
 * Children for an "icon + label" control: `[svg, <span>label</span>]`. The label stays a real
 * text node so the control keeps its accessible name; the svg itself is `aria-hidden`.
 * @param {string} name
 * @param {string} label
 * @param {number} [size]
 * @param {boolean} [trailing] place the icon after the label (e.g. "Abrir" + external arrow)
 */
export function iconLabel(name, label, size = 12, trailing = false) {
  const span = document.createElement("span");
  span.className = "icon-label-text";
  span.textContent = label;
  const icon = svgIcon(name, size);
  return trailing ? [span, icon] : [icon, span];
}

/**
 * @typedef {{
 *   dataset?: { icon?: string, iconSize?: string },
 *   getAttribute?: (name: string) => string | null,
 *   replaceChildren: (...nodes: Array<Node | string>) => void,
 * }} IconSlotElement
 */

/**
 * Swaps the icon of an existing slot element (keeps `data-icon` in sync for tests & styling).
 * @param {IconSlotElement | null | undefined} slot
 * @param {string} name
 * @param {number} [size]
 */
export function setIconSlot(slot, name, size = 13) {
  if (!slot) return;
  if (slot.dataset) slot.dataset.icon = name;
  slot.replaceChildren(svgIcon(name, size));
}

/**
 * Fills static `[data-icon]` placeholders declared in sidepanel.html (zero build step, so the
 * static markup cannot call `svgIcon` itself). `data-icon-size` overrides the 13px default.
 * @param {{ querySelectorAll: (sel: string) => Iterable<IconSlotElement> } | null | undefined} root
 */
export function hydrateIconSlots(root) {
  if (!root || typeof root.querySelectorAll !== "function") return 0;
  let count = 0;
  for (const slot of root.querySelectorAll("[data-icon]")) {
    const name = slot.dataset?.icon || slot.getAttribute?.("data-icon") || "";
    if (!hasIcon(name)) continue;
    const size = Number(slot.dataset?.iconSize || slot.getAttribute?.("data-icon-size")) || 13;
    slot.replaceChildren(svgIcon(name, size));
    count += 1;
  }
  return count;
}
