/**
 * Paper section templates, prefill bar nodes, and undo-bar builders for
 * `ui/document-sheet-view.js`. Strictly XSS-safe (`el` + `textContent` only), zero `any`.
 */
import { buildSnippetContextFromAttention } from "../lib/clinical/snippets.js";
import { el } from "./dom.js";
import { attachSlashSnippetPicker } from "./snippet-picker.js";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("./document-generator.js").DocumentSection} DocumentSection
 * @typedef {import("./document-sheet-view.js").PrefillSnippetLike} PrefillSnippetLike
 */

/** @param {HTMLTextAreaElement | null | undefined} textarea */
export function autoResizeTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const nextHeight = Math.max(textarea.scrollHeight, 34);
  textarea.style.height = nextHeight + "px";
}

/**
 * @param {{
 *   label: string,
 *   onUndo: () => void,
 *   onDismiss: () => void,
 * }} opts
 */
export function buildUndoSectionBarNodes({ label, onUndo, onDismiss }) {
  return [
    el("span", { text: `Sección «${label}» eliminada.` }),
    el("button", {
      type: "button",
      className: "document-undo-btn",
      text: "Deshacer",
      onClick: () => onUndo(),
    }),
    el("button", {
      type: "button",
      className: "document-undo-dismiss",
      icon: ["close", 11],
      title: "Descartar",
      "aria-label": "Descartar aviso",
      onClick: () => onDismiss(),
    }),
  ];
}

/**
 * @param {{
 *   prefillItems: PrefillSnippetLike[],
 *   snippetsDrawerOpen: boolean,
 *   onApplySnippet: (snippet: PrefillSnippetLike) => void,
 *   onToggleSnippets: () => void,
 * }} opts
 */
export function buildPrefillBarNodes({
  prefillItems,
  snippetsDrawerOpen,
  onApplySnippet,
  onToggleSnippets,
}) {
  const barNodes = [];
  if (prefillItems.length > 0) {
    barNodes.push(
      el("span", { className: "document-prefill-label", text: "Desde atención:" }),
      ...prefillItems.map((snippet) =>
        el("button", {
          type: "button",
          className: "document-prefill-chip",
          text: "+ " + snippet.label,
          title: `Insertar ${snippet.label.toLowerCase()} de la atención actual sin sobrescribir`,
          onClick: () => onApplySnippet(snippet),
        })
      )
    );
  }
  barNodes.push(
    el("button", {
      type: "button",
      className: `document-snippet-btn snippet-toggle-btn${snippetsDrawerOpen ? " is-active" : ""}`,
      "aria-pressed": String(snippetsDrawerOpen),
      dataset: { docAction: "toggle-snippets" },
      title: "Insertar o administrar plantillas rápidas (también escribiendo / en cualquier sección)",
      iconText: ["zap", "Plantillas /", 10],
      onClick: () => onToggleSnippets(),
    })
  );
  return barNodes;
}

/** @param {Array<{ label?: string, value: string }>} printableSections */
export function buildCleanSectionNodes(printableSections) {
  return printableSections.map((section) =>
    el("section", { className: "paper-section is-clean" }, [
      section.label ? el("h2", { className: "paper-section-heading-clean", text: section.label }) : null,
      el("p", { className: "paper-section-text-clean", text: section.value.trim() }),
    ])
  );
}

/**
 * Builds the editable section cards with drag-and-drop reordering, move/delete controls,
 * auto-resizing textareas, and slash-snippet pickers.
 *
 * @param {{
 *   list: DocumentSection[],
 *   onActivateSection: (sectionId: string) => void,
 *   onTitleChanged: () => void,
 *   onMoveSection: (fromIndex: number, toIndex: number) => void,
 *   onDeleteSection: (index: number) => void,
 *   getSnippets: () => ReturnType<ReturnType<typeof import("./snippet-picker.js").createClinicalSnippetsStore>["getAll"]>,
 *   getAttention: () => Attention | null | undefined,
 * }} opts
 */
export function buildEditableSectionList({
  list,
  onActivateSection,
  onTitleChanged,
  onMoveSection,
  onDeleteSection,
  getSnippets,
  getAttention,
}) {
  /** @type {number | null} */
  let draggedIndex = null;
  /** @type {HTMLTextAreaElement[]} */
  const textareas = [];
  /** @type {Array<ReturnType<typeof attachSlashSnippetPicker>>} */
  const pickers = [];

  const nodes = list.map((section, index) => {
    /** @type {HTMLElement} */
    let card;
    const dragHandle = el("button", {
      type: "button",
      className: "paper-section-btn paper-drag-handle",
      icon: ["grip", 12],
      title: "Arrastra para cambiar de lugar",
      "aria-label": `Arrastrar sección ${section.label || index + 1}`,
      onPointerDown: () => {
        if (card) card.draggable = true;
      },
      onPointerUp: () => {
        if (card) card.draggable = false;
      },
    });

    const titleInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "paper-section-title",
        value: section.label,
        maxlength: 120,
        placeholder: "Título de sección",
        "aria-label": `Título de sección ${index + 1}`,
        onFocus: () => {
          onActivateSection(section.id);
        },
        onInput: (/** @type {Event} */ event) => {
          section.label = /** @type {HTMLInputElement} */ (event.currentTarget).value;
          onTitleChanged();
        },
      })
    );

    const moveUpBtn = el("button", {
      type: "button",
      className: "paper-section-btn",
      icon: ["arrowUp", 11],
      title: "Mover arriba",
      "aria-label": `Mover arriba ${section.label || "sección"}`,
      disabled: index === 0,
      onClick: () => onMoveSection(index, index - 1),
    });

    const moveDownBtn = el("button", {
      type: "button",
      className: "paper-section-btn",
      icon: ["arrowDown", 11],
      title: "Mover abajo",
      "aria-label": `Mover abajo ${section.label || "sección"}`,
      disabled: index === list.length - 1,
      onClick: () => onMoveSection(index, index + 1),
    });

    const removeBtn = el("button", {
      type: "button",
      className: "paper-section-btn is-danger",
      icon: ["close", 11],
      title: "Eliminar sección",
      "aria-label": `Eliminar ${section.label || "sección"}`,
      onClick: () => onDeleteSection(index),
    });

    const bodyInput = /** @type {HTMLTextAreaElement} */ (
      el("textarea", {
        className: "paper-section-body",
        rows: Math.max(2, section.rows || 2),
        maxlength: 8000,
        placeholder: "Escribir contenido… (escribe / para plantillas)",
        "aria-label": section.label || `Contenido de sección ${index + 1}`,
        onFocus: () => {
          onActivateSection(section.id);
        },
        onInput: (/** @type {Event} */ event) => {
          const ta = /** @type {HTMLTextAreaElement} */ (event.currentTarget);
          section.value = ta.value;
          autoResizeTextarea(ta);
        },
      })
    );
    bodyInput.value = section.value || "";
    textareas.push(bodyInput);
    const bodyWrap = el("div", { className: "snippet-field-wrap" }, [bodyInput]);
    pickers.push(
      attachSlashSnippetPicker({
        textarea: bodyInput,
        getSnippets,
        getContext: () => buildSnippetContextFromAttention(getAttention()),
        onValueApplied: (nextValue) => {
          section.value = nextValue;
          autoResizeTextarea(bodyInput);
        },
      })
    );

    card = el(
      "section",
      {
        className: "paper-section",
        dataset: { sectionId: section.id },
        onDragStart: (/** @type {DragEvent} */ event) => {
          if (!card.draggable) {
            event.preventDefault();
            return;
          }
          draggedIndex = index;
          card.classList.add("is-dragging");
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", section.id);
          }
        },
        onDragOver: (/** @type {DragEvent} */ event) => {
          if (draggedIndex === null || draggedIndex === index) return;
          event.preventDefault();
          card.classList.add("is-drop-target");
        },
        onDragLeave: () => {
          card.classList.remove("is-drop-target");
        },
        onDrop: (/** @type {DragEvent} */ event) => {
          card.classList.remove("is-drop-target");
          if (draggedIndex === null || draggedIndex === index) return;
          event.preventDefault();
          const from = draggedIndex;
          draggedIndex = null;
          onMoveSection(from, index);
        },
        onDragEnd: () => {
          card.draggable = false;
          draggedIndex = null;
          card.classList.remove("is-dragging", "is-drop-target");
        },
      },
      [
        el("div", { className: "paper-section-head" }, [
          dragHandle,
          titleInput,
          el("div", { className: "paper-section-tools" }, [moveUpBtn, moveDownBtn, removeBtn]),
        ]),
        bodyWrap,
      ]
    );
    return card;
  });

  if (nodes.length === 0) {
    nodes.push(
      el("p", {
        className: "paper-sections-empty",
        text: "No hay secciones en la hoja. Agrega una nueva sección o restaura la plantilla.",
      })
    );
  }

  return { nodes, textareas, pickers };
}
