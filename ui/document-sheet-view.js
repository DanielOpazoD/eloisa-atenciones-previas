/**
 * Interactive A4/Carta live editable paper sheet view for the Document Generator.
 * Owns direct-on-paper editing, patient name correction, section drag/reorder/
 * add/delete/undo, prefill snippet insertion, signing image drag placement, and
 * clean-preview visual toggle. All persistence, context guards, and print
 * orchestration remain in `ui/document-generator.js`.
 */
import {
  GENERATED_DOCUMENTS,
  appendSnippetToText,
  computePlacedImageBox,
  createDefaultDocumentSections,
  isEmbeddedDocumentLogo,
  resolveDocumentPageSize,
  resolvePrintableSections,
} from "../lib/clinical/document-generator.js";
import { cleanText } from "../lib/clinical/formatters.js";
import { calculateCurrentAge, formatDateCL } from "../lib/clinical/orders-common.js";
import { buildSnippetContextFromAttention } from "../lib/clinical/snippets.js";
import { el } from "./dom.js";
import {
  createClinicalSnippetsStore,
  attachSlashSnippetPicker,
  buildSnippetManagerDrawer,
} from "./snippet-picker.js";

/** @param {HTMLTextAreaElement | null | undefined} textarea */
function autoResizeTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const nextHeight = Math.max(textarea.scrollHeight, 34);
  textarea.style.height = nextHeight + "px";
}

/**
 * @param {{
 *   getDraft: () => any,
 *   getCurrentDoc: () => any,
 *   displayPatientName: () => string,
 *   isPatientNameEdited: () => boolean,
 *   currentImage: (kind: "signature" | "stamp") => any,
 *   onPatientNameChanged: () => void,
 *   onSubtitleChanged: () => void,
 *   onPlacementChanged: (kind: "signature" | "stamp") => void,
 *   onPlacementCommitted: () => void,
 *   onRestoreDeletedType: (type: string) => void,
 *   onFeedback: (message?: string, error?: boolean) => void,
 *   snippetsStore?: ReturnType<typeof createClinicalSnippetsStore> | null,
 *   showToast?: (message: string) => void,
 * }} deps
 */
export function createDocumentSheetView({
  getDraft,
  getCurrentDoc,
  displayPatientName,
  isPatientNameEdited,
  currentImage,
  onPatientNameChanged,
  onSubtitleChanged,
  onPlacementChanged,
  onPlacementCommitted,
  onRestoreDeletedType,
  onFeedback,
  snippetsStore = null,
  showToast = () => {},
}) {
  const draft = getDraft();
  const snippets = snippetsStore || createClinicalSnippetsStore();
  let snippetsDrawerOpen = false;
  /** @type {Array<ReturnType<typeof attachSlashSnippetPicker>>} */
  let activeSnippetPickers = [];

  function destroySnippetPickers() {
    for (const picker of activeSnippetPickers) picker.destroy();
    activeSnippetPickers = [];
  }

  const prefillBar = el("div", { className: "document-prefill-bar", hidden: true });
  const snippetDrawerHost = el("div", { className: "document-snippet-drawer-host", hidden: true });
  const undoBar = el("div", {
    className: "document-undo-bar",
    role: "status",
    hidden: true,
  });

  const paperInstitution = el("p", { className: "paper-institution" }, [
    "Servicio de Salud Metropolitano Oriente",
    el("strong", { text: "Hospital Hanga Roa" }),
  ]);
  const paperLogo = /** @type {HTMLImageElement} */ (
    el("img", { className: "paper-logo", alt: "", hidden: true })
  );
  const paperTitle = el("h1", { className: "paper-title" });

  const resetNameBtn = el("button", {
    type: "button",
    className: "paper-reset-name-btn",
    text: "Restaurar",
    title: "Volver al nombre original registrado en Eloísa",
    hidden: true,
    onClick: () => {
      const current = getDraft();
      current.patientNameOverride = "";
      patientNameInput.value = current.patient.name;
      renderPatientNameState();
      patientNameInput.focus();
    },
  });
  const patientNameInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "text",
      className: "paper-inline-input paper-patient-name phi",
      value: displayPatientName(),
      maxlength: 160,
      autocomplete: "off",
      "aria-label": "Nombre del paciente en el documento",
      title: "Puedes corregir errores de escritura en el nombre sin alterar la ficha de Eloísa",
      onInput: (event) => {
        const current = getDraft();
        const val = cleanText(event.currentTarget.value);
        current.patientNameOverride = val && val !== current.patient.name ? val : "";
        renderPatientNameState();
      },
      onBlur: (event) => {
        const current = getDraft();
        if (!cleanText(event.currentTarget.value)) {
          current.patientNameOverride = "";
          event.currentTarget.value = current.patient.name;
          renderPatientNameState();
        }
      },
    })
  );
  const patientNameReadonly = el("span", {
    className: "paper-patient-name-readonly phi",
    text: displayPatientName(),
    hidden: true,
  });
  const patientAge = el("dd", { text: "" });

  const patientGrid = el(
    "dl",
    { className: "paper-patient phi pii", "aria-label": "Identificación del paciente" },
    [
      el("div", { className: "paper-patient-name-cell" }, [
        el("dt", {}, ["Nombre", resetNameBtn]),
        el("dd", {}, [patientNameInput, patientNameReadonly]),
      ]),
      el("div", {}, [el("dt", { text: "RUN" }), el("dd", { text: draft.patient.run })]),
      el("div", {}, [
        el("dt", { text: "Fecha de nacimiento" }),
        el("dd", { text: formatDateCL(draft.patient.birthDate) }),
      ]),
      el("div", {}, [el("dt", { text: "Edad" }), patientAge]),
    ]
  );

  const sectionsContainer = el("div", { className: "paper-sections" });
  const restoreTemplateBtn = el("button", {
    type: "button",
    className: "paper-ghost-btn",
    text: "Restaurar plantilla",
    hidden: true,
    onClick: () => restoreTemplateSections(),
  });
  const sectionsActions = el("div", { className: "paper-sections-actions" }, [
    el("button", {
      type: "button",
      className: "paper-add-section-btn",
      text: "+ Agregar sección",
      onClick: () => {
        const created = addSection();
        focusSectionTitle(created.id);
      },
    }),
    restoreTemplateBtn,
  ]);

  const paperSigningBox = el("div", { className: "paper-signing-images" });
  const paperSigningHint = el("p", {
    className: "paper-signing-hint",
    text: "Arrastra firma o timbre para ubicarlos",
    hidden: true,
  });

  const subtitleInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "text",
      className: "paper-inline-input paper-subtitle-input",
      value: draft.professionalSubtitle,
      maxlength: 160,
      autocomplete: "off",
      placeholder: "Especialidad / RUN / Reg. SIS (opcional)",
      "aria-label": "Subtítulo profesional opcional",
      onInput: (event) => {
        const current = getDraft();
        current.professionalSubtitle = event.currentTarget.value;
        current.userTouched.subtitle = true;
        onSubtitleChanged();
      },
    })
  );
  const subtitleReadonly = el("p", {
    className: "paper-professional-subtitle",
    hidden: true,
  });

  const dateInput = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "date",
      name: "issue-date",
      required: true,
      className: "paper-date-input",
      "aria-label": "Fecha de emisión",
      onInput: (event) => {
        const doc = getCurrentDoc();
        doc.date = event.currentTarget.value;
        dateReadonly.textContent = formatDateCL(doc.date);
        renderPatientAge();
      },
    })
  );
  const dateReadonly = el("span", { className: "paper-date-readonly", hidden: true });

  const signoff = el("footer", { className: "paper-signoff" }, [
    paperSigningBox,
    paperSigningHint,
    el("p", { className: "paper-professional" }, [el("strong", { text: draft.professional })]),
    subtitleInput,
    subtitleReadonly,
    el("p", { className: "paper-issue-date" }, ["Fecha de emisión: ", dateInput, dateReadonly]),
  ]);

  const paperSizeBadge = el("span", { className: "paper-size-badge" });
  const paperEditHint = el("span", {
    className: "paper-edit-hint",
    text: "Edita directo en la hoja · Cmd/Ctrl+P imprime",
  });
  const paper = el("article", { className: "document-paper", "aria-label": "Hoja de documento editable" }, [
    el("header", { className: "paper-header" }, [paperInstitution, paperLogo]),
    paperTitle,
    patientGrid,
    sectionsContainer,
    sectionsActions,
    signoff,
  ]);
  const paperStage = el("section", { className: "document-paper-stage" }, [
    el("div", { className: "document-paper-meta" }, [paperSizeBadge, paperEditHint]),
    paper,
  ]);

  function renderPatientAge() {
    const current = getDraft();
    const { date } = getCurrentDoc();
    const age =
      date && current.patient.birthDate
        ? calculateCurrentAge(current.patient.birthDate, "", new Date(date + "T12:00:00"))
        : "";
    patientAge.textContent = age;
  }

  function renderPatientNameState() {
    const current = getDraft();
    const name = displayPatientName();
    resetNameBtn.hidden = current.cleanPreview || !isPatientNameEdited();
    patientNameReadonly.textContent = name;
    onPatientNameChanged();
  }

  function renderHeader() {
    const current = getDraft();
    const institutional = current.variant === "hhr";
    const pageSpec = resolveDocumentPageSize(current.pageSize);
    paper.dataset.pageSize = pageSpec.key;
    paperSizeBadge.textContent =
      pageSpec.key === "letter" ? "Hoja Carta · 216 × 279 mm" : "Hoja A4 · 210 × 297 mm";
    paperInstitution.hidden = !institutional;
    paperTitle.textContent = GENERATED_DOCUMENTS[current.type].title.toLocaleUpperCase("es-CL");

    const logoUrl = current.logos[current.variant];
    if (isEmbeddedDocumentLogo(logoUrl)) {
      paperLogo.src = logoUrl;
      paperLogo.alt = institutional ? "Hospital Hanga Roa" : "Tangata Manu";
      paperLogo.hidden = false;
    } else {
      paperLogo.removeAttribute("src");
      paperLogo.hidden = true;
    }
  }

  function applySigningImgStyle(img, kind) {
    const current = getDraft();
    const { width, left, top } = computePlacedImageBox(current.placement[kind], kind);
    img.style.inlineSize = width + "%";
    img.style.insetInlineStart = left + "%";
    img.style.insetBlockStart = top + "%";
  }

  function startImageDrag(kind, event) {
    const current = getDraft();
    if (current.cleanPreview || event.button !== 0) return;
    const img = /** @type {HTMLElement} */ (event.currentTarget);
    const rect = paperSigningBox.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    event.preventDefault();
    img.setPointerCapture(event.pointerId);
    img.classList.add("is-dragging");

    const startX = event.clientX;
    const startY = event.clientY;
    const initial = { ...current.placement[kind] };

    const onMove = (moveEvent) => {
      const boxState = computePlacedImageBox(initial, kind);
      const availX = (rect.width * (100 - boxState.width)) / 100;
      const availY = rect.height * 0.35;
      const nextX =
        availX > 1
          ? Math.round(Math.min(100, Math.max(0, initial.x + ((moveEvent.clientX - startX) / availX) * 100)))
          : initial.x;
      const nextY =
        availY > 1
          ? Math.round(Math.min(100, Math.max(0, initial.y + ((moveEvent.clientY - startY) / availY) * 100)))
          : initial.y;
      current.placement[kind].x = nextX;
      current.placement[kind].y = nextY;
      current.userTouched.placement = true;
      applySigningImgStyle(img, kind);
      onPlacementChanged(kind);
    };

    const onFinish = () => {
      img.classList.remove("is-dragging");
      img.removeEventListener("pointermove", onMove);
      img.removeEventListener("pointerup", onFinish);
      img.removeEventListener("pointercancel", onFinish);
      if (img.hasPointerCapture?.(event.pointerId)) {
        try {
          img.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore if capture was already released
        }
      }
      onPlacementCommitted();
    };

    img.addEventListener("pointermove", onMove);
    img.addEventListener("pointerup", onFinish);
    img.addEventListener("pointercancel", onFinish);
  }

  function renderSigningImages() {
    const current = getDraft();
    const nodes = [];
    const stamp = currentImage("stamp");
    const signature = currentImage("signature");
    /** @type {Array<["signature" | "stamp", any, string]>} */
    const items = [
      ["stamp", stamp, "Timbre"],
      ["signature", signature, "Firma"],
    ];

    for (const [kind, asset, alt] of items) {
      if (!asset) continue;
      const img = /** @type {HTMLImageElement} */ (
        el("img", {
          className: `paper-signing-img is-${kind}`,
          alt,
          src: asset.dataUrl,
          draggable: "false",
          title: current.cleanPreview ? alt : `${alt} (arrastra para mover)`,
          onPointerDown: (event) => startImageDrag(kind, event),
        })
      );
      applySigningImgStyle(img, kind);
      nodes.push(img);
    }

    const hasImages = nodes.length > 0;
    paperSigningBox.classList.toggle("has-images", hasImages);
    paperSigningHint.hidden = current.cleanPreview || !hasImages;
    paperSigningBox.replaceChildren(...nodes);
  }

  function renderFooterDateAndSubtitle() {
    const current = getDraft();
    const { date } = getCurrentDoc();
    dateInput.value = date;
    dateReadonly.textContent = formatDateCL(date);
    subtitleInput.value = current.professionalSubtitle;
    subtitleReadonly.textContent = current.professionalSubtitle;
    subtitleReadonly.hidden = !current.cleanPreview || !current.professionalSubtitle;
    subtitleInput.hidden = current.cleanPreview;
    renderPatientAge();
  }

  function renderUndoBar() {
    const current = getDraft();
    const deleted = current.lastDeleted;
    if (!deleted || current.cleanPreview) {
      undoBar.hidden = true;
      undoBar.replaceChildren();
      return;
    }
    const label = deleted.section.label || "Sin título";
    undoBar.hidden = false;
    undoBar.replaceChildren(
      el("span", { text: `Sección «${label}» eliminada.` }),
      el("button", {
        type: "button",
        className: "document-undo-btn",
        text: "Deshacer",
        onClick: () => undoDeleteSection(),
      }),
      el("button", {
        type: "button",
        className: "document-undo-dismiss",
        icon: ["close", 11],
        title: "Descartar",
        "aria-label": "Descartar aviso",
        onClick: () => {
          current.lastDeleted = null;
          renderUndoBar();
        },
      })
    );
  }

  function undoDeleteSection() {
    const current = getDraft();
    const deleted = current.lastDeleted;
    if (!deleted) return;
    current.lastDeleted = null;
    if (current.type !== deleted.type) {
      current.type = deleted.type;
      onRestoreDeletedType(deleted.type);
      renderHeader();
      renderFooterDateAndSubtitle();
    }
    const list = getCurrentDoc().sections;
    const insertAt = Math.min(Math.max(0, deleted.index), list.length);
    list.splice(insertAt, 0, deleted.section);
    current.activeSectionId = deleted.section.id;
    renderSections();
    renderUndoBar();
    focusSectionBody(deleted.section.id);
  }

  function focusSectionBody(sectionId) {
    const target = /** @type {HTMLTextAreaElement | null} */ (
      sectionsContainer.querySelector(
        `.paper-section[data-section-id="${CSS.escape(sectionId)}"] .paper-section-body`
      )
    );
    target?.focus();
  }

  function focusSectionTitle(sectionId) {
    const target = /** @type {HTMLInputElement | null} */ (
      sectionsContainer.querySelector(
        `.paper-section[data-section-id="${CSS.escape(sectionId)}"] .paper-section-title`
      )
    );
    if (target) {
      target.focus();
      target.select();
    }
  }

  function moveSection(fromIndex, toIndex) {
    const current = getDraft();
    const list = getCurrentDoc().sections;
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= list.length ||
      toIndex >= list.length
    ) {
      return;
    }
    const [moved] = list.splice(fromIndex, 1);
    list.splice(toIndex, 0, moved);
    current.activeSectionId = moved.id;
    renderSections();
  }

  function deleteSection(index) {
    const current = getDraft();
    const list = getCurrentDoc().sections;
    if (index < 0 || index >= list.length) return;
    const [removed] = list.splice(index, 1);
    current.lastDeleted = { type: current.type, index, section: removed };
    if (current.activeSectionId === removed.id) {
      current.activeSectionId = list[Math.min(index, list.length - 1)]?.id || "";
    }
    renderSections();
    renderUndoBar();
  }

  function addSection(label = "Nueva sección", value = "") {
    const current = getDraft();
    current.sectionCounter += 1;
    const section = {
      id: `${current.type}:custom-${current.sectionCounter}`,
      key: "",
      label,
      value,
      rows: 3,
    };
    getCurrentDoc().sections.push(section);
    current.activeSectionId = section.id;
    renderSections();
    return section;
  }

  function restoreTemplateSections() {
    const current = getDraft();
    const doc = getCurrentDoc();
    const existingByKey = new Map();
    for (const sec of doc.sections) {
      if (sec.key && !existingByKey.has(sec.key)) existingByKey.set(sec.key, sec.value);
    }
    doc.sections = createDefaultDocumentSections(current.type).map((sec) => ({
      ...sec,
      value: existingByKey.get(sec.key) ?? "",
    }));
    current.lastDeleted = null;
    current.activeSectionId = doc.sections[0]?.id || "";
    renderSections();
    renderUndoBar();
    onFeedback("Secciones base de la plantilla restauradas.");
  }

  function isTemplateModified() {
    const current = getDraft();
    const defaults = createDefaultDocumentSections(current.type);
    const list = getCurrentDoc().sections;
    if (defaults.length !== list.length) return true;
    return defaults.some(
      (base, idx) => list[idx].key !== base.key || list[idx].label !== base.label
    );
  }

  function applyPrefillSnippet(snippet) {
    if (!snippet?.text) return;
    const current = getDraft();
    const doc = getCurrentDoc();
    /** @type {any} */
    let target = null;
    for (const prefKey of snippet.preferredSectionKeys || []) {
      target = doc.sections.find((sec) => sec.key === prefKey) || null;
      if (target) break;
    }
    if (!target && current.activeSectionId) {
      target = doc.sections.find((sec) => sec.id === current.activeSectionId) || null;
    }
    if (!target && doc.sections.length > 0) {
      target = doc.sections[0];
    }
    if (!target) {
      target = addSection(snippet.fallbackTitle, "");
    }

    const nextValue = appendSnippetToText(target.value, snippet.text);
    if (nextValue === target.value) {
      onFeedback(`«${snippet.label}» ya estaba incluido en «${target.label || "la sección"}».`);
      focusSectionBody(target.id);
      return;
    }

    target.value = nextValue;
    current.activeSectionId = target.id;
    renderSections();
    focusSectionBody(target.id);
    onFeedback(`${snippet.label} agregado en «${target.label || "la sección"}».`);
  }

  function renderPrefillBar() {
    const current = getDraft();
    const prefillItems = current.prefillSnippets || [];
    if (current.cleanPreview) {
      prefillBar.hidden = true;
      prefillBar.replaceChildren();
      snippetDrawerHost.hidden = true;
      snippetDrawerHost.replaceChildren();
      return;
    }
    prefillBar.hidden = false;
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
            onClick: () => applyPrefillSnippet(snippet),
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
        onClick: () => {
          snippetsDrawerOpen = !snippetsDrawerOpen;
          renderPrefillBar();
        },
      })
    );
    prefillBar.replaceChildren(...barNodes);

    if (snippetsDrawerOpen) {
      snippetDrawerHost.hidden = false;
      snippetDrawerHost.replaceChildren(
        buildSnippetManagerDrawer({
          snippetsStore: snippets,
          getContext: () => buildSnippetContextFromAttention(getDraft()?.attention),
          onInsertText: (expanded, item) => {
            applyPrefillSnippet({
              label: item.label || `/${item.trigger}`,
              text: expanded,
              preferredSectionKeys: [],
              fallbackTitle: item.label || "Observaciones",
            });
            snippetsDrawerOpen = false;
            renderPrefillBar();
          },
          onClose: () => {
            snippetsDrawerOpen = false;
            renderPrefillBar();
          },
          showToast,
        })
      );
    } else {
      snippetDrawerHost.hidden = true;
      snippetDrawerHost.replaceChildren();
    }
  }

  function renderSections() {
    destroySnippetPickers();
    const current = getDraft();
    const list = getCurrentDoc().sections;

    if (current.cleanPreview) {
      const printable = resolvePrintableSections(list);
      sectionsContainer.replaceChildren(
        ...printable.map((section) =>
          el("section", { className: "paper-section is-clean" }, [
            section.label ? el("h2", { className: "paper-section-heading-clean", text: section.label }) : null,
            el("p", { className: "paper-section-text-clean", text: section.value.trim() }),
          ])
        )
      );
      sectionsActions.hidden = true;
      return;
    }

    /** @type {number | null} */
    let draggedIndex = null;
    /** @type {HTMLTextAreaElement[]} */
    const textareas = [];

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
            current.activeSectionId = section.id;
          },
          onInput: (event) => {
            section.label = event.currentTarget.value;
            restoreTemplateBtn.hidden = !isTemplateModified();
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
        onClick: () => moveSection(index, index - 1),
      });

      const moveDownBtn = el("button", {
        type: "button",
        className: "paper-section-btn",
        icon: ["arrowDown", 11],
        title: "Mover abajo",
        "aria-label": `Mover abajo ${section.label || "sección"}`,
        disabled: index === list.length - 1,
        onClick: () => moveSection(index, index + 1),
      });

      const removeBtn = el("button", {
        type: "button",
        className: "paper-section-btn is-danger",
        icon: ["close", 11],
        title: "Eliminar sección",
        "aria-label": `Eliminar ${section.label || "sección"}`,
        onClick: () => deleteSection(index),
      });

      const bodyInput = /** @type {HTMLTextAreaElement} */ (
        el("textarea", {
          className: "paper-section-body",
          rows: Math.max(2, section.rows || 2),
          maxlength: 8000,
          placeholder: "Escribir contenido… (escribe / para plantillas)",
          "aria-label": section.label || `Contenido de sección ${index + 1}`,
          onFocus: () => {
            current.activeSectionId = section.id;
          },
          onInput: (event) => {
            const ta = /** @type {HTMLTextAreaElement} */ (event.currentTarget);
            section.value = ta.value;
            autoResizeTextarea(ta);
          },
        })
      );
      bodyInput.value = section.value || "";
      textareas.push(bodyInput);
      const bodyWrap = el("div", { className: "snippet-field-wrap" }, [bodyInput]);
      activeSnippetPickers.push(
        attachSlashSnippetPicker({
          textarea: bodyInput,
          getSnippets: () => snippets.getAll(),
          getContext: () => buildSnippetContextFromAttention(getDraft()?.attention),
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
          onDragStart: (event) => {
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
          onDragOver: (event) => {
            if (draggedIndex === null || draggedIndex === index) return;
            event.preventDefault();
            card.classList.add("is-drop-target");
          },
          onDragLeave: () => {
            card.classList.remove("is-drop-target");
          },
          onDrop: (event) => {
            card.classList.remove("is-drop-target");
            if (draggedIndex === null || draggedIndex === index) return;
            event.preventDefault();
            const from = draggedIndex;
            draggedIndex = null;
            moveSection(from, index);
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

    sectionsContainer.replaceChildren(...nodes);
    sectionsActions.hidden = false;
    restoreTemplateBtn.hidden = !isTemplateModified();
    requestAnimationFrame(() => {
      for (const ta of textareas) autoResizeTextarea(ta);
    });
  }

  function syncCleanPreviewMode() {
    const clean = Boolean(getDraft().cleanPreview);
    paper.classList.toggle("is-clean-preview", clean);
    patientNameInput.hidden = clean;
    patientNameReadonly.hidden = !clean;
    dateInput.hidden = clean;
    dateReadonly.hidden = !clean;
    paperEditHint.textContent = clean
      ? "Vista limpia · Cmd/Ctrl+P imprime"
      : "Edita directo en la hoja · Cmd/Ctrl+P imprime";
    renderPatientNameState();
    renderPrefillBar();
    renderUndoBar();
    renderSections();
    renderSigningImages();
    renderFooterDateAndSubtitle();
  }

  function focusFirstSectionBody() {
    const firstBody = /** @type {HTMLTextAreaElement | null} */ (
      sectionsContainer.querySelector(".paper-section-body")
    );
    firstBody?.focus();
  }

  return {
    elements: {
      prefillBar,
      snippetDrawerHost,
      undoBar,
      paperStage,
      date: dateInput,
    },
    renderHeader,
    renderPatientNameState,
    renderPatientAge,
    renderSigningImages,
    renderFooterDateAndSubtitle,
    renderUndoBar,
    renderPrefillBar,
    renderSections,
    syncCleanPreviewMode,
    destroy: destroySnippetPickers,
    setBlocked: (blocked) => {
      paperStage.classList.toggle("is-blocked", Boolean(blocked));
    },
    focusFirstSectionBody,
  };
}
