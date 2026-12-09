/**
 * Universal Ctrl/Cmd + K Command Palette for the Side Panel.
 * Zero extra chrome in the main UI; mirrors Eloísa's in-page Ctrl/Cmd + K mental model.
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`, zero extension-API calls).
 */
import { el, createFocusRestorer, svgIcon } from "./dom.js";
export { buildSidePanelCommands } from "./command-palette-commands.js";

/** @import { CommandPaletteItem } from "./command-palette-commands.js" */

/** @param {unknown} str */
function normalizeQuery(str) {
  return String(str || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Each command's `icon` is an icon name from ui/icons.js.
 * @param {{
 *   modalEl: HTMLElement | null,
 *   getCommands: () => CommandPaletteItem[],
 * }} opts
 */
export function createCommandPalette({ modalEl, getCommands }) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  let query = "";
  let activeIdx = 0;
  /** @type {HTMLInputElement|null} */
  let inputEl = null;
  /** @type {HTMLElement|null} */
  let listEl = null;

  function getFilteredCommands() {
    const all = (typeof getCommands === "function" ? getCommands() : []).filter(Boolean);
    const q = normalizeQuery(query);
    if (!q) return all;
    const tokens = q.split(/\s+/).filter(Boolean);
    return all.filter((c) => {
      const hay = normalizeQuery(`${c.title} ${c.subtitle || ""} ${c.keywords || ""}`);
      return tokens.every((t) => hay.includes(t));
    });
  }

  function close({ restoreFocus = true } = {}) {
    const wasOpen = openFlag;
    openFlag = false;
    inputEl = null;
    listEl = null;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    if (wasOpen && restoreFocus) focusRestorer.restore();
    else focusRestorer.clear();
  }

  function renderList() {
    if (!openFlag || !listEl) return;
    const cmds = getFilteredCommands();
    if (activeIdx >= cmds.length) activeIdx = Math.max(0, cmds.length - 1);

    /** @type {HTMLElement | null} */
    let activeBtn = null;
    /** @type {HTMLElement[]} */
    const nodes = [];
    if (cmds.length) {
      let lastGroup = "";
      for (let i = 0; i < cmds.length; i += 1) {
        const cmd = cmds[i];
        if (cmd.group && cmd.group !== lastGroup) {
          lastGroup = cmd.group;
          nodes.push(
            el("div", {
              className: "sp-palette-group",
              role: "presentation",
              text: cmd.group,
            })
          );
        }
        const btn = el(
          "button",
          {
            className: `sp-palette-item${i === activeIdx ? " is-active" : ""}`,
            type: "button",
            dataset: { paletteCmd: cmd.id },
            onClick: () => {
              close({ restoreFocus: false });
              cmd.run();
            },
          },
          [
            el("span", { className: "sp-palette-icon", "aria-hidden": "true" }, [
              svgIcon(cmd.icon, 14),
            ]),
            el("span", { className: "sp-palette-copy" }, [
              el("span", { className: "sp-palette-title", text: cmd.title }),
              cmd.subtitle && el("span", { className: "sp-palette-sub", text: cmd.subtitle }),
            ]),
          ]
        );
        if (i === activeIdx) activeBtn = btn;
        nodes.push(btn);
      }
    } else {
      nodes.push(
        el("div", {
          className: "sp-palette-empty",
          text: "Sin acciones disponibles para esta búsqueda.",
        })
      );
    }

    listEl.replaceChildren(...nodes);
    if (activeBtn && typeof activeBtn.scrollIntoView === "function") {
      activeBtn.scrollIntoView({ block: "nearest" });
    }
  }

  function open() {
    if (!modalEl) return;
    if (!openFlag) focusRestorer.capture();
    openFlag = true;
    query = "";
    activeIdx = 0;
    modalEl.classList.remove("hidden");

    const input = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "sp-palette-input",
        type: "search",
        placeholder: "Acción rápida… (lab, imágenes, IA, imprimir, historial · Esc)",
        "aria-label": "Paleta de acciones rápidas",
        dataset: { paletteInput: "1" },
        onInput: (/** @type {Event} */ e) => {
          query = String(/** @type {HTMLInputElement} */ (e.target).value || "");
          activeIdx = 0;
          renderList();
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          const cmds = getFilteredCommands();
          if (e.key === "ArrowDown") {
            e.preventDefault();
            activeIdx = Math.min(Math.max(0, cmds.length - 1), activeIdx + 1);
            renderList();
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            activeIdx = Math.max(0, activeIdx - 1);
            renderList();
          } else if (e.key === "Enter") {
            e.preventDefault();
            const chosen = cmds[activeIdx];
            if (chosen) {
              close({ restoreFocus: false });
              chosen.run();
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            close();
          }
        },
      })
    );
    input.value = "";
    inputEl = input;
    listEl = el("div", { className: "sp-palette-list" });

    const backdrop = el(
      "div",
      {
        className: "sp-palette-backdrop",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === backdrop) close();
        },
      },
      [
        el("div", { className: "sp-palette-card" }, [
          el("div", { className: "sp-palette-head" }, [input]),
          listEl,
        ]),
      ]
    );

    modalEl.replaceChildren(backdrop);
    renderList();
    if (typeof input.focus === "function") input.focus();
  }

  function toggle() {
    if (openFlag) close();
    else open();
  }

  return {
    open,
    close,
    toggle,
    isOpen: () => openFlag,
  };
}
