/**
 * Universal Ctrl/Cmd + K Command Palette for the Side Panel.
 * Zero extra chrome in the main UI; mirrors Eloísa's in-page Ctrl/Cmd + K mental model.
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`, zero extension-API calls).
 */
import { el } from "./dom.js";

function normalizeQuery(str) {
  return String(str || "")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   getCommands: () => Array<{ id: string, icon: string, title: string, subtitle?: string, keywords?: string, run: () => void }>,
 * }} opts
 */
export function createCommandPalette({ modalEl, getCommands }) {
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

  function close() {
    openFlag = false;
    inputEl = null;
    listEl = null;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
  }

  function renderList() {
    if (!openFlag || !listEl) return;
    const cmds = getFilteredCommands();
    if (activeIdx >= cmds.length) activeIdx = Math.max(0, cmds.length - 1);

    const nodes = cmds.length
      ? cmds.map((cmd, i) =>
          el(
            "button",
            {
              className: `sp-palette-item${i === activeIdx ? " is-active" : ""}`,
              type: "button",
              dataset: { paletteCmd: cmd.id },
              onClick: () => {
                close();
                cmd.run();
              },
            },
            [
              el("span", { className: "sp-palette-icon", text: cmd.icon }),
              el("span", { className: "sp-palette-copy" }, [
                el("span", { className: "sp-palette-title", text: cmd.title }),
                cmd.subtitle && el("span", { className: "sp-palette-sub", text: cmd.subtitle }),
              ]),
            ]
          )
        )
      : [
          el("div", {
            className: "sp-palette-empty",
            text: "Sin acciones disponibles para esta búsqueda.",
          }),
        ];

    listEl.replaceChildren(...nodes);
  }

  function open() {
    if (!modalEl) return;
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
        onInput: (e) => {
          query = String(e.target.value || "");
          activeIdx = 0;
          renderList();
        },
        onKeydown: (e) => {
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
              close();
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
        onClick: (e) => {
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
