// @ts-check
/**
 * "More" menu of the top bar. The bar keeps the three things used all day
 * (follow patient, privacy, refresh); view preferences that are set once in a
 * while — expanded reader, theme, density, the optional account — live here so the clinician name
 * keeps its room at 400 px.
 */
import { el, svgIcon, createStandaloneDropdownMenu } from "./dom.js";

const THEME_OPTIONS = /** @type {const} */ ([
  { value: "light", label: "Tema claro", icon: "sun" },
  { value: "dark", label: "Tema oscuro", icon: "moon" },
  { value: "auto", label: "Tema automático (sistema)", icon: "contrast" },
]);

const DENSITY_OPTIONS = /** @type {const} */ ([
  { value: "compact", label: "Densidad compacta", icon: "list" },
  { value: "comfortable", label: "Densidad cómoda", icon: "arrowsVertical" },
]);

/** Toast wording after a theme or density change (menu, palette or shortcut). @param {string} theme */
export const themeToast = (theme) =>
  theme === "dark" ? "Tema oscuro clínico" : theme === "auto" ? "Tema automático (sistema)" : "Tema claro";
/** @param {string} density */
export const densityToast = (density) =>
  density === "comfortable" ? "Densidad cómoda activada" : "Densidad compacta activada";

/**
 * @typedef {{
 *   theme: string,
 *   density: string,
 *   readerExpanded: boolean,
 *   canExpand: boolean,
 * }} TopbarMenuState
 *
 * @typedef {{
 *   id: string,
 *   label: string,
 *   icon: string,
 *   groupStart: boolean,
 *   radio: boolean,
 *   checked: boolean,
 * }} TopbarMenuEntry
 */

/**
 * Plain description of the menu for a given state (no DOM), in display order.
 * @param {TopbarMenuState} menuState
 * @returns {TopbarMenuEntry[]}
 */
export function describeTopbarMenu({ theme, density, readerExpanded, canExpand }) {
  /** @type {TopbarMenuEntry[]} */
  const entries = [];
  // The timeline already takes the whole panel, so there is nothing to expand there.
  if (canExpand) {
    entries.push({
      id: "expand",
      label: readerExpanded ? "Volver a vista dividida" : "Ampliar visor clínico",
      icon: readerExpanded ? "collapse" : "expand",
      groupStart: false,
      radio: false,
      checked: false,
    });
  }
  THEME_OPTIONS.forEach((opt, idx) => {
    entries.push({
      id: `theme:${opt.value}`,
      label: opt.label,
      icon: opt.icon,
      groupStart: idx === 0 && entries.length > 0,
      radio: true,
      checked: (theme || "light") === opt.value,
    });
  });
  DENSITY_OPTIONS.forEach((opt, idx) => {
    entries.push({
      id: `density:${opt.value}`,
      label: opt.label,
      icon: opt.icon,
      groupStart: idx === 0,
      radio: true,
      checked: (density || "compact") === opt.value,
    });
  });
  entries.push({
    id: "account",
    label: "Cuenta y sincronización",
    icon: "shield",
    groupStart: true,
    radio: false,
    checked: false,
  });
  return entries;
}

/**
 * @param {{
 *   mount: Element | null,
 *   getState: () => TopbarMenuState,
 *   actions: {
 *     toggleExpand: () => void,
 *     setTheme: (theme: string) => void,
 *     setDensity: (density: string) => void,
 *     openAccount?: () => void,
 *   },
 * }} deps
 */
export function createTopbarMenu({ mount, getState, actions }) {
  let lastSignature = "";

  /** @param {string} id */
  function run(id) {
    if (id === "expand") actions.toggleExpand();
    else if (id === "account") actions.openAccount?.();
    else if (id.startsWith("theme:")) actions.setTheme(id.slice("theme:".length));
    else if (id.startsWith("density:")) actions.setDensity(id.slice("density:".length));
  }

  /** Rebuilds the menu only when what it shows changed, so an open menu is never yanked. */
  function sync() {
    if (!mount) return;
    const entries = describeTopbarMenu(getState());
    const signature = entries.map((e) => `${e.id}|${e.label}|${e.checked ? 1 : 0}`).join(";");
    if (signature === lastSignature) return;
    lastSignature = signature;

    mount.replaceChildren(
      createStandaloneDropdownMenu({
        wrapClass: "print-menu-wrap topbar-menu-wrap",
        triggerClass: "icon-btn topbar-menu-trigger",
        menuClass: "print-menu topbar-menu",
        triggerTitle: "Más opciones: ampliar visor, tema, densidad y cuenta",
        triggerAriaLabel: "Más opciones de vista",
        menuAriaLabel: "Opciones de vista",
        triggerChildren: [el("span", { className: "btn-glyph" }, [svgIcon("more", 13)])],
        items: entries.map((entry) => ({
          className: [
            "print-menu-item topbar-menu-item",
            entry.groupStart ? "is-group-start" : "",
            entry.checked ? "is-checked" : "",
          ]
            .filter(Boolean)
            .join(" "),
          role: entry.radio ? "menuitemradio" : "menuitem",
          checked: entry.checked,
          dataset: { topbarMenuItem: entry.id },
          children: [
            svgIcon(entry.icon, 13),
            el("span", { className: "topbar-menu-label", text: entry.label }),
            entry.checked && el("span", { className: "topbar-menu-check" }, [svgIcon("check", 12)]),
          ].filter(Boolean),
          onSelect: () => run(entry.id),
        })),
      })
    );
  }

  return { sync };
}
