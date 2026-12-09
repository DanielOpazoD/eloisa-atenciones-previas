// @ts-check
/**
 * Top bar Settings Center trigger (Zen subtraction): replaces the multi-section
 * view dropdown with a single clean gear button opening the Unified Settings Center,
 * keeping clinician identity spacious at 400 px.
 */
import { el, svgIcon } from "./dom.js";

/** Toast wording after a theme or density change (Settings Center, palette or shortcut). @param {string} theme */
export const themeToast = (theme) =>
  theme === "dark"
    ? "Tema oscuro clínico"
    : theme === "auto"
      ? "Tema automático (sistema)"
      : "Tema claro";

/** @param {string} density */
export const densityToast = (density) =>
  density === "comfortable" ? "Densidad cómoda activada" : "Densidad compacta activada";

/**
 * Mounts the single discreet Settings Center trigger inside `#topbarMenuSlot`.
 * @param {{
 *   mount: Element | null,
 *   actions: {
 *     openSettings: () => void,
 *   },
 * }} deps
 */
export function createTopbarMenu({ mount, actions }) {
  let mounted = false;

  function sync() {
    if (!mount || mounted) return;
    mounted = true;
    mount.replaceChildren(
      el(
        "button",
        {
          id: "btnSettingsCenter",
          className: "icon-btn topbar-menu-trigger",
          type: "button",
          title: "Centro de Ajustes (apariencia, cuenta, IA, puentes, firma y atajos)",
          "aria-label": "Abrir Centro de Ajustes",
          onClick: () => actions.openSettings(),
        },
        [el("span", { className: "btn-glyph" }, [svgIcon("settings", 13)])]
      )
    );
  }

  return { sync };
}
