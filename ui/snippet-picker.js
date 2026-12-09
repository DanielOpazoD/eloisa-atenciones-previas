// @ts-check
/**
 * Reusable Clinical Slash Snippet Store, Floating `/` Autocomplete Picker,
 * and Compact Inline Manager Drawer for Anamnesis Editor & Document Generator.
 *
 * Security & privacy invariants:
 *  - Persists ONLY generic clinical templates (zero PHI/secrets) via `loadSyncedValue`/`saveSyncedValue`.
 *  - Pure DOM nodes (`el` / `textContent`), zero unsafe HTML sinks, zero direct extension APIs.
 */
import { el, svgIcon } from "./dom.js";
import {
  CLINICAL_SNIPPETS_STORAGE_KEY,
  DEFAULT_CLINICAL_SNIPPETS,
  normalizeClinicalSnippets,
  serializeClinicalSnippets,
  validateClinicalSnippet,
  findSlashTrigger,
  filterClinicalSnippets,
  expandSnippetBody,
  applySnippetAtTrigger,
} from "../lib/clinical/snippets.js";

/**
 * Shared synced clinical snippets store (loads lazily, notifies subscribers on change).
 * @param {{
 *   loadSyncedValue?: (key: string) => Promise<unknown>,
 *   saveSyncedValue?: (key: string, val: unknown) => Promise<unknown>,
 * }} [deps]
 */
export function createClinicalSnippetsStore({
  loadSyncedValue = async () => undefined,
  saveSyncedValue = async () => ({ ok: true }),
} = {}) {
  /** @type {import("../lib/clinical/snippets.js").ClinicalSnippet[]} */
  let items = DEFAULT_CLINICAL_SNIPPETS.map((s) => ({ ...s }));
  let loaded = false;
  /** @type {Set<() => void>} */
  const listeners = new Set();

  function notify() {
    for (const fn of listeners) {
      try {
        fn();
      } catch {
        // non-fatal subscriber failure
      }
    }
  }

  async function load({ force = false } = {}) {
    if (loaded && !force) return items;
    try {
      const raw = await loadSyncedValue(CLINICAL_SNIPPETS_STORAGE_KEY);
      items = normalizeClinicalSnippets(raw);
    } catch {
      items = DEFAULT_CLINICAL_SNIPPETS.map((s) => ({ ...s }));
    }
    loaded = true;
    notify();
    return items;
  }

  /** @param {import("../lib/clinical/snippets.js").ClinicalSnippet[]} nextItems */
  async function persist(nextItems) {
    items = normalizeClinicalSnippets(nextItems);
    loaded = true;
    try {
      await saveSyncedValue(CLINICAL_SNIPPETS_STORAGE_KEY, serializeClinicalSnippets(items));
    } catch {
      // non-fatal; keep in memory
    }
    notify();
    return items;
  }

  /**
   * @param {{ trigger: string, label: string, body: string }} raw
   * @returns {Promise<{ ok: true, snippet: import("../lib/clinical/snippets.js").ClinicalSnippet } | { ok: false, error: string }>}
   */
  async function upsert(raw) {
    const checked = validateClinicalSnippet(raw);
    if (!checked.ok) return checked;
    const next = items.filter((s) => s.trigger !== checked.snippet.trigger);
    next.unshift(checked.snippet);
    await persist(next);
    return { ok: true, snippet: checked.snippet };
  }

  /** @param {string} trigger */
  async function remove(trigger) {
    const next = items.filter((s) => s.trigger !== trigger);
    await persist(next);
    return next;
  }

  async function resetDefaults() {
    await persist(DEFAULT_CLINICAL_SNIPPETS.map((s) => ({ ...s })));
    return items;
  }

  return {
    load,
    getAll: () => items,
    isLoaded: () => loaded,
    upsert,
    remove,
    resetDefaults,
    subscribe(/** @type {() => void} */ fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * Attaches an accessible `/trigger` floating autocomplete popover to any `<textarea>`.
 *
 * @param {{
 *   textarea: HTMLTextAreaElement,
 *   getSnippets: () => readonly import("../lib/clinical/snippets.js").ClinicalSnippet[],
 *   getContext?: () => Record<string, string>,
 *   onValueApplied?: (nextValue: string, snippet: import("../lib/clinical/snippets.js").ClinicalSnippet) => void,
 * }} opts
 */
export function attachSlashSnippetPicker({
  textarea,
  getSnippets,
  getContext = () => ({}),
  onValueApplied = () => {},
}) {
  /** @type {HTMLElement | null} */
  let popoverEl = null;
  /** @type {{ start: number, end: number, query: string } | null} */
  let activeTrigger = null;
  /** @type {import("../lib/clinical/snippets.js").ClinicalSnippet[]} */
  let matches = [];
  let selectedIdx = 0;
  let dismissedTriggerKey = "";

  function close() {
    activeTrigger = null;
    matches = [];
    selectedIdx = 0;
    if (popoverEl) {
      if (typeof popoverEl.remove === "function") {
        popoverEl.remove();
      } else if (popoverEl.parentNode && typeof popoverEl.parentNode.removeChild === "function") {
        popoverEl.parentNode.removeChild(popoverEl);
      }
    }
    popoverEl = null;
  }

  /** @param {import("../lib/clinical/snippets.js").ClinicalSnippet} snippet */
  function commit(snippet) {
    if (!snippet || !activeTrigger) return;
    const expanded = expandSnippetBody(snippet.body, getContext());
    const { nextText, nextCaret } = applySnippetAtTrigger(textarea.value, activeTrigger, expanded);
    textarea.value = nextText;
    close();
    if (typeof textarea.setSelectionRange === "function") {
      try {
        textarea.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // fake DOM or detached textarea
      }
    }
    if (typeof textarea.focus === "function") textarea.focus();
    onValueApplied(nextText, snippet);
  }

  function renderPopover() {
    if (!activeTrigger || !matches.length) {
      close();
      return;
    }
    let pop = popoverEl;
    if (!pop) {
      const created = /** @type {HTMLElement} */ (
        el("div", {
          className: "snippet-popover",
          role: "listbox",
          "aria-label": "Plantillas rápidas",
          dataset: { snippetPopover: "1" },
        })
      );
      pop = created;
      popoverEl = created;
      const parent = textarea.parentNode;
      if (parent && typeof parent.insertBefore === "function") {
        parent.insertBefore(created, textarea.nextSibling || null);
      } else if (typeof document !== "undefined" && document.body) {
        document.body.appendChild(created);
      }
    }

    const listNodes = matches.slice(0, 7).map((item, idx) => {
      const flat = item.body.replace(/\s+/g, " ").trim();
      const preview = flat.length > 68 ? `${flat.slice(0, 67)}…` : flat;
      return el(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": String(idx === selectedIdx),
          className: `snippet-option${idx === selectedIdx ? " is-selected" : ""}`,
          dataset: { snippetTrigger: item.trigger },
          onPointerDown: (/** @type {Event} */ e) => {
            e.preventDefault();
          },
          onClick: (/** @type {Event} */ e) => {
            e.preventDefault();
            e.stopPropagation();
            commit(item);
          },
        },
        [
          el("span", { className: "snippet-option-head" }, [
            el("code", { className: "snippet-trigger-tag", text: `/${item.trigger}` }),
            el("span", { className: "snippet-option-label", text: item.label }),
          ]),
          el("span", { className: "snippet-option-preview", text: preview }),
        ]
      );
    });

    if (pop) {
      pop.replaceChildren(
        el("div", { className: "snippet-popover-hint", text: "Plantillas · ↑↓ navegar · Enter/Tab insertar · Esc cerrar" }),
        ...listNodes
      );
    }
  }

  function sync() {
    const caret =
      typeof textarea.selectionStart === "number" ? textarea.selectionStart : textarea.value.length;
    const found = findSlashTrigger(textarea.value, caret);
    if (!found) {
      dismissedTriggerKey = "";
      close();
      return;
    }
    const key = `${found.start}:${found.query}`;
    if (dismissedTriggerKey && dismissedTriggerKey === key) {
      close();
      return;
    }
    dismissedTriggerKey = "";
    const filtered = filterClinicalSnippets(getSnippets(), found.query);
    if (!filtered.length) {
      close();
      return;
    }
    activeTrigger = found;
    matches = filtered;
    if (selectedIdx >= Math.min(matches.length, 7)) selectedIdx = 0;
    renderPopover();
  }

  /** @param {KeyboardEvent} e */
  function onKeydown(e) {
    if (!activeTrigger || !matches.length) return;
    const visibleCount = Math.min(matches.length, 7);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      selectedIdx = (selectedIdx + 1) % visibleCount;
      renderPopover();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      selectedIdx = (selectedIdx - 1 + visibleCount) % visibleCount;
      renderPopover();
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      commit(matches[selectedIdx] || matches[0]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismissedTriggerKey = `${activeTrigger.start}:${activeTrigger.query}`;
      close();
    }
  }

  function onBlur() {
    // Allow pointer click on popover button to fire before closing
    setTimeout(() => {
      if (typeof document !== "undefined" && popoverEl?.contains(document.activeElement)) return;
      close();
    }, 120);
  }

  /** @param {KeyboardEvent} e */
  function onKeyup(e) {
    if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) sync();
  }

  textarea.addEventListener("input", sync);
  textarea.addEventListener("keyup", onKeyup);
  textarea.addEventListener("keydown", onKeydown);
  textarea.addEventListener("blur", onBlur);

  return {
    sync,
    close,
    isOpen: () => Boolean(popoverEl && activeTrigger),
    destroy() {
      textarea.removeEventListener("input", sync);
      textarea.removeEventListener("keyup", onKeyup);
      textarea.removeEventListener("keydown", onKeydown);
      textarea.removeEventListener("blur", onBlur);
      close();
    },
  };
}

/**
 * Builds a compact inline `"Plantillas /"` drawer allowing 1-click insertion and
 * personal zero-PHI snippet CRUD (add, edit, delete, restore defaults).
 *
 * @param {{
 *   snippetsStore: ReturnType<typeof createClinicalSnippetsStore>,
 *   getContext?: () => Record<string, string>,
 *   onInsertText: (expandedText: string, snippet: import("../lib/clinical/snippets.js").ClinicalSnippet) => void,
 *   onClose?: () => void,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function buildSnippetManagerDrawer({
  snippetsStore,
  getContext = () => ({}),
  onInsertText,
  onClose = () => {},
  showToast = () => {},
}) {
  const container = el("section", {
    className: "snippet-drawer",
    dataset: { snippetDrawer: "1" },
  });

  let formOpen = false;
  let draftTrigger = "";
  let draftLabel = "";
  let draftBody = "";
  let formError = "";

  function renderDrawer() {
    const list = snippetsStore.getAll();
    const nodes = [
      el("div", { className: "snippet-drawer-head" }, [
        el("span", { className: "snippet-drawer-title" }, [
          svgIcon("zap", 11),
          el("span", { text: "Plantillas rápidas (escribe / en el texto)" }),
        ]),
        el("div", { className: "snippet-drawer-actions" }, [
          el("button", {
            className: "ai-mini-btn",
            type: "button",
            dataset: { snippetAction: "toggle-form" },
            iconText: ["plus", formOpen ? "Cancelar" : "Nueva", 10],
            onClick: () => {
              formOpen = !formOpen;
              formError = "";
              if (!formOpen) {
                draftTrigger = "";
                draftLabel = "";
                draftBody = "";
              }
              renderDrawer();
            },
          }),
          el("button", {
            className: "ai-mini-btn",
            type: "button",
            dataset: { snippetAction: "reset" },
            title: "Restaurar plantillas clínicas predeterminadas",
            text: "Restaurar",
            onClick: async () => {
              await snippetsStore.resetDefaults();
              showToast("Plantillas base restauradas");
              renderDrawer();
            },
          }),
          el("button", {
            className: "ai-mini-btn",
            type: "button",
            dataset: { snippetAction: "close-drawer" },
            title: "Cerrar gestor de plantillas",
            "aria-label": "Cerrar gestor de plantillas",
            icon: ["close", 10],
            onClick: onClose,
          }),
        ]),
      ]),
    ];

    if (formOpen) {
      const trigInput = el("input", {
        className: "ai-input snippet-form-input",
        type: "text",
        placeholder: "Atajo sin / (ej: icc, epoc, control)",
        maxlength: "24",
        dataset: { snippetInput: "trigger" },
        value: draftTrigger,
        onInput: (/** @type {Event} */ e) => {
          draftTrigger = /** @type {HTMLInputElement} */ (e.target).value;
          formError = "";
        },
      });
      trigInput.value = draftTrigger;

      const labelInput = el("input", {
        className: "ai-input snippet-form-input",
        type: "text",
        placeholder: "Título breve (ej: Control insuficiencia cardíaca)",
        maxlength: "60",
        dataset: { snippetInput: "label" },
        value: draftLabel,
        onInput: (/** @type {Event} */ e) => {
          draftLabel = /** @type {HTMLInputElement} */ (e.target).value;
          formError = "";
        },
      });
      labelInput.value = draftLabel;

      const bodyArea = el("textarea", {
        className: "ai-textarea snippet-form-body",
        rows: "3",
        placeholder: "Texto de la plantilla (sin RUN ni nombres). Variables: {edad}, {sexo}, {dx}, {farmacos}, {fecha}",
        dataset: { snippetInput: "body" },
        value: draftBody,
        onInput: (/** @type {Event} */ e) => {
          draftBody = /** @type {HTMLTextAreaElement} */ (e.target).value;
          formError = "";
        },
      });
      bodyArea.value = draftBody;

      nodes.push(
        el("div", { className: "snippet-form", dataset: { snippetForm: "1" } }, [
          el("div", { className: "snippet-form-row" }, [trigInput, labelInput]),
          bodyArea,
          formError && el("div", { className: "snippet-form-error", text: formError }),
          el("div", { className: "snippet-form-footer" }, [
            el("span", {
              className: "snippet-vars-hint",
              text: "Variables: {edad} {sexo} {dx} {farmacos} {fecha}",
            }),
            el("button", {
              className: "primary-sm-btn",
              type: "button",
              dataset: { snippetAction: "save" },
              text: "Guardar plantilla",
              onClick: async () => {
                const res = await snippetsStore.upsert({
                  trigger: draftTrigger,
                  label: draftLabel,
                  body: draftBody,
                });
                if (!res.ok) {
                  formError = res.error;
                  renderDrawer();
                  return;
                }
                formOpen = false;
                draftTrigger = "";
                draftLabel = "";
                draftBody = "";
                formError = "";
                showToast(`Plantilla /${res.snippet.trigger} guardada`);
                renderDrawer();
              },
            }),
          ]),
        ])
      );
    }

    if (!list.length) {
      nodes.push(
        el("div", {
          className: "snippet-empty-note",
          text: "No tienes plantillas activas. Crea una nueva o pulsa Restaurar.",
        })
      );
    } else {
      nodes.push(
        el(
          "div",
          { className: "snippet-chip-grid" },
          list.map((item) =>
            el("div", { className: "snippet-chip-item", dataset: { snippetCard: item.trigger } }, [
              el(
                "button",
                {
                  className: "snippet-insert-btn",
                  type: "button",
                  title: item.body,
                  dataset: { snippetInsert: item.trigger },
                  onClick: () => {
                    onInsertText(expandSnippetBody(item.body, getContext()), item);
                  },
                },
                [
                  el("code", { className: "snippet-trigger-tag", text: `/${item.trigger}` }),
                  el("span", { text: item.label }),
                ]
              ),
              el("button", {
                className: "snippet-del-btn",
                type: "button",
                title: `Eliminar /${item.trigger}`,
                "aria-label": `Eliminar plantilla ${item.trigger}`,
                dataset: { snippetDelete: item.trigger },
                icon: ["trash", 10],
                onClick: async () => {
                  await snippetsStore.remove(item.trigger);
                  showToast(`Plantilla /${item.trigger} eliminada`);
                  renderDrawer();
                },
              }),
            ])
          )
        )
      );
    }

    container.replaceChildren(...nodes);
  }

  renderDrawer();
  return container;
}
