import {
  DOCUMENT_IMAGE_PLACEMENT,
  DOCUMENT_PAGE_SIZES,
  GENERATED_DOCUMENTS,
  appendSnippetToText,
  buildGeneratedDocumentHtml,
  computePlacedImageBox,
  createDefaultDocumentSections,
  extractDocumentPrefillSnippets,
  getDocumentPatient,
  getScreenPatientKey,
  isDocumentImageAllowed,
  isEmbeddedDocumentLogo,
  matchesDocumentAttention,
  normalizeImagePlacement,
  resolveDocumentPageSize,
  resolveDocumentPatientName,
  resolvePrintableSections,
} from "../lib/clinical/document-generator.js";
import { cleanText, formatInputDate } from "../lib/clinical/formatters.js";
import { calculateCurrentAge, formatDateCL } from "../lib/clinical/orders-common.js";
import { el } from "./dom.js";
import { buildOrderModalTopbar } from "./order-patient-card.js";
import { emptySigningProfile, readSigningImage, signingAssetSlot } from "./document-signing-assets.js";

const BRANDS = { hhr: "HHR", neutral: "Neutra" };
const IMAGE_LABELS = { signature: "Firma", stamp: "Timbre" };
const CONTEXT_WARNING =
  "Cambió el paciente o la atención. Vuelve al contexto original o abre un documento nuevo.";
const PREFS_SAVE_DEBOUNCE_MS = 320;

function labeled(text, input, className = "order-field") {
  return el("label", { className }, [el("span", { text }), input]);
}

function choices(title, name, options, selected, select, className = "document-choices") {
  return el("fieldset", { className }, [
    el("legend", { text: title }),
    el(
      "div",
      { className: "document-choice-row" },
      options.map(([value, text]) =>
        el("label", {}, [
          el("input", {
            name,
            value,
            type: "radio",
            checked: value === selected,
            autofocus: name === "document-type" && value === selected,
            onChange: (event) => {
              if (event.currentTarget.checked) select(value);
            },
          }),
          el("span", { text }),
        ])
      )
    ),
  ]);
}

/** @param {HTMLTextAreaElement | null | undefined} textarea */
function autoResizeTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const nextHeight = Math.max(textarea.scrollHeight, 34);
  textarea.style.height = nextHeight + "px";
}

/**
 * Edits a transient clinical document directly on an interactive A4/Carta paper
 * sheet for one verified encounter, with a private per-clinician graphics &
 * layout preferences library and a single canonical HTML builder for printing.
 *
 * @param {{
 *   dialog: HTMLDialogElement,
 *   getContext: () => { attention: any, scope: string, screenPatient: any },
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore>,
 *   loadLogo: (variant: "hhr" | "neutral") => Promise<string>,
 *   printHtml: (payload: { html: string, title: string, fileName: string }) => boolean,
 *   showToast: (message: string) => void,
 * }} options
 */
export function createDocumentGenerator({
  dialog,
  getContext,
  signingStore,
  loadLogo,
  printHtml,
  showToast,
}) {
  /** @type {any} */
  let draft = null;
  /** @type {any} */
  let refs = null;

  function isOpen() {
    return dialog.open;
  }

  function clearPrefsTimer() {
    if (draft?.prefsSaveTimer) {
      clearTimeout(draft.prefsSaveTimer);
      draft.prefsSaveTimer = null;
    }
  }

  function clearClosedDialog() {
    if (dialog.open) return;
    clearPrefsTimer();
    draft = null;
    refs = null;
    dialog.replaceChildren();
  }

  dialog.addEventListener("close", clearClosedDialog);

  dialog.addEventListener("keydown", (event) => {
    if (!dialog.open || !draft) return;
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "p"
    ) {
      event.preventDefault();
      event.stopPropagation();
      print();
    }
  });

  function close() {
    if (dialog.open) dialog.close();
    if (draft) clearClosedDialog();
  }

  function contextMatches(current) {
    const context = getContext();
    if (current.scope !== context.scope || !matchesDocumentAttention(current.patient, context.attention)) {
      return false;
    }
    const key = getScreenPatientKey(context.screenPatient);
    if (key) current.lastScreenKey = key;
    const expectedRun = getScreenPatientKey({ rutRaw: current.patient.run });
    const expectedName = getScreenPatientKey({ name: current.patient.name });
    return [current.openedScreenKey, expectedRun || expectedName, expectedName].includes(
      current.lastScreenKey
    );
  }

  function feedback(message = "", error = false) {
    if (!refs?.feedback) return;
    refs.feedback.textContent = message;
    refs.feedback.classList.toggle("is-error", error);
  }

  function currentDoc() {
    return draft.byType[draft.type];
  }

  function displayPatientName() {
    return resolveDocumentPatientName(draft.patient, draft.patientNameOverride);
  }

  function isPatientNameEdited() {
    return Boolean(draft.patientNameOverride) && draft.patientNameOverride !== draft.patient.name;
  }

  function currentImage(kind) {
    const slot = signingAssetSlot(kind, draft.variant);
    const selected = draft.selected[slot] ?? draft.profile.defaults[slot];
    const asset = draft.profile.assets.find((item) => item.id === selected);
    return isDocumentImageAllowed(asset, kind, draft.variant) ? asset : null;
  }

  function scheduleSavePreferences() {
    const current = draft;
    if (!current || !current.scope || !signingStore?.savePreferences) return;
    clearPrefsTimer();
    current.prefsSaveTimer = setTimeout(() => {
      if (draft !== current) return;
      current.prefsSaveTimer = null;
      void signingStore
        .savePreferences(current.scope, {
          placement: normalizeImagePlacement(current.placement),
          professionalSubtitle: current.professionalSubtitle,
          preferredVariant: current.variant,
          preferredPageSize: current.pageSize,
        })
        .then((profile) => {
          if (draft === current && profile) current.profile = profile;
        })
        .catch(() => {
          // Non-fatal: preferences stay active for this session even if IDB write fails.
        });
    }, PREFS_SAVE_DEBOUNCE_MS);
  }

  function payload() {
    const { date, sections } = currentDoc();
    return {
      html: buildGeneratedDocumentHtml({
        type: draft.type,
        variant: draft.variant,
        pageSize: draft.pageSize,
        patient: draft.patient,
        patientNameOverride: draft.patientNameOverride,
        sections,
        professional: draft.professional,
        professionalSubtitle: draft.professionalSubtitle,
        date,
        logoUrl: draft.logos[draft.variant],
        signature: currentImage("signature"),
        stamp: currentImage("stamp"),
        placement: draft.placement,
      }),
      title: GENERATED_DOCUMENTS[draft.type].title,
      fileName: [draft.type, draft.variant, draft.pageSize, formatDateCL(date)].join("_") + ".html",
    };
  }

  function updateChoiceRadio(name, value) {
    const input = /** @type {HTMLInputElement | null} */ (
      dialog.querySelector(`input[type="radio"][name="${name}"][value="${value}"]`)
    );
    if (input) input.checked = true;
  }

  function renderPatientAge() {
    if (!refs?.patientAge) return;
    const { date } = currentDoc();
    const age =
      date && draft.patient.birthDate
        ? calculateCurrentAge(draft.patient.birthDate, "", new Date(date + "T12:00:00"))
        : "";
    refs.patientAge.textContent = age;
  }

  function renderPatientNameState() {
    if (!refs) return;
    const name = displayPatientName();
    refs.headerPatient.textContent = name;
    refs.resetNameBtn.hidden = draft.cleanPreview || !isPatientNameEdited();
    refs.patientNameReadonly.textContent = name;
  }

  function renderSheetHeader() {
    if (!refs) return;
    const institutional = draft.variant === "hhr";
    const pageSpec = resolveDocumentPageSize(draft.pageSize);
    refs.paper.dataset.pageSize = pageSpec.key;
    refs.paperSizeBadge.textContent =
      pageSpec.key === "letter" ? "Hoja Carta · 216 × 279 mm" : "Hoja A4 · 210 × 297 mm";
    refs.paperInstitution.hidden = !institutional;
    refs.paperTitle.textContent = GENERATED_DOCUMENTS[draft.type].title.toLocaleUpperCase("es-CL");

    const logoUrl = draft.logos[draft.variant];
    if (isEmbeddedDocumentLogo(logoUrl)) {
      refs.paperLogo.src = logoUrl;
      refs.paperLogo.alt = institutional ? "Hospital Hanga Roa" : "Tangata Manu";
      refs.paperLogo.hidden = false;
    } else {
      refs.paperLogo.removeAttribute("src");
      refs.paperLogo.hidden = true;
    }
  }

  function applySigningImgStyle(img, kind) {
    const { width, left, top } = computePlacedImageBox(draft.placement[kind], kind);
    img.style.inlineSize = width + "%";
    img.style.insetInlineStart = left + "%";
    img.style.insetBlockStart = top + "%";
  }

  function syncPlacementSliders(kind) {
    const refsForKind = refs?.images?.[kind];
    if (!refsForKind?.sliders) return;
    for (const axis of ["x", "y", "width"]) {
      const input = refsForKind.sliders[axis];
      if (input) input.value = String(draft.placement[kind][axis]);
    }
  }

  function startImageDrag(kind, event) {
    if (draft.cleanPreview || event.button !== 0) return;
    const box = refs.paperSigningBox;
    const img = /** @type {HTMLElement} */ (event.currentTarget);
    const rect = box.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    event.preventDefault();
    img.setPointerCapture(event.pointerId);
    img.classList.add("is-dragging");

    const startX = event.clientX;
    const startY = event.clientY;
    const initial = { ...draft.placement[kind] };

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
      draft.placement[kind].x = nextX;
      draft.placement[kind].y = nextY;
      draft.userTouched.placement = true;
      applySigningImgStyle(img, kind);
      syncPlacementSliders(kind);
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
      scheduleSavePreferences();
    };

    img.addEventListener("pointermove", onMove);
    img.addEventListener("pointerup", onFinish);
    img.addEventListener("pointercancel", onFinish);
  }

  function renderSheetSigningImages() {
    if (!refs?.paperSigningBox) return;
    const nodes = [];
    const stamp = currentImage("stamp");
    const signature = currentImage("signature");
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
          title: draft.cleanPreview ? alt : `${alt} (arrastra para mover)`,
          onPointerDown: (event) => startImageDrag(kind, event),
        })
      );
      applySigningImgStyle(img, /** @type {"signature" | "stamp"} */ (kind));
      nodes.push(img);
    }

    const hasImages = nodes.length > 0;
    refs.paperSigningBox.classList.toggle("has-images", hasImages);
    refs.paperSigningHint.hidden = draft.cleanPreview || !hasImages;
    refs.paperSigningBox.replaceChildren(...nodes);
  }

  function renderFooterDateAndSubtitle() {
    if (!refs) return;
    const { date } = currentDoc();
    refs.date.value = date;
    refs.dateReadonly.textContent = formatDateCL(date);
    refs.subtitleInput.value = draft.professionalSubtitle;
    refs.subtitleReadonly.textContent = draft.professionalSubtitle;
    refs.subtitleReadonly.hidden = !draft.cleanPreview || !draft.professionalSubtitle;
    refs.subtitleInput.hidden = draft.cleanPreview;
    renderPatientAge();
  }

  function renderUndoBar() {
    if (!refs?.undoBar) return;
    const deleted = draft.lastDeleted;
    if (!deleted || draft.cleanPreview) {
      refs.undoBar.hidden = true;
      refs.undoBar.replaceChildren();
      return;
    }
    const label = deleted.section.label || "Sin título";
    refs.undoBar.hidden = false;
    refs.undoBar.replaceChildren(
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
        text: "×",
        title: "Descartar",
        "aria-label": "Descartar aviso",
        onClick: () => {
          draft.lastDeleted = null;
          renderUndoBar();
        },
      })
    );
  }

  function undoDeleteSection() {
    const deleted = draft.lastDeleted;
    if (!deleted) return;
    draft.lastDeleted = null;
    if (draft.type !== deleted.type) {
      draft.type = deleted.type;
      updateChoiceRadio("document-type", draft.type);
      renderSheetHeader();
      renderFooterDateAndSubtitle();
    }
    const list = currentDoc().sections;
    const insertAt = Math.min(Math.max(0, deleted.index), list.length);
    list.splice(insertAt, 0, deleted.section);
    draft.activeSectionId = deleted.section.id;
    renderSections();
    renderUndoBar();
    focusSectionBody(deleted.section.id);
  }

  function focusSectionBody(sectionId) {
    const target = /** @type {HTMLTextAreaElement | null} */ (
      refs.sectionsContainer.querySelector(
        `.paper-section[data-section-id="${CSS.escape(sectionId)}"] .paper-section-body`
      )
    );
    target?.focus();
  }

  function focusSectionTitle(sectionId) {
    const target = /** @type {HTMLInputElement | null} */ (
      refs.sectionsContainer.querySelector(
        `.paper-section[data-section-id="${CSS.escape(sectionId)}"] .paper-section-title`
      )
    );
    if (target) {
      target.focus();
      target.select();
    }
  }

  function moveSection(fromIndex, toIndex) {
    const list = currentDoc().sections;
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
    draft.activeSectionId = moved.id;
    renderSections();
  }

  function deleteSection(index) {
    const list = currentDoc().sections;
    if (index < 0 || index >= list.length) return;
    const [removed] = list.splice(index, 1);
    draft.lastDeleted = { type: draft.type, index, section: removed };
    if (draft.activeSectionId === removed.id) {
      draft.activeSectionId = list[Math.min(index, list.length - 1)]?.id || "";
    }
    renderSections();
    renderUndoBar();
  }

  function addSection(label = "Nueva sección", value = "") {
    draft.sectionCounter += 1;
    const section = {
      id: `${draft.type}:custom-${draft.sectionCounter}`,
      key: "",
      label,
      value,
      rows: 3,
    };
    currentDoc().sections.push(section);
    draft.activeSectionId = section.id;
    renderSections();
    return section;
  }

  function restoreTemplateSections() {
    const doc = currentDoc();
    const existingByKey = new Map();
    for (const sec of doc.sections) {
      if (sec.key && !existingByKey.has(sec.key)) existingByKey.set(sec.key, sec.value);
    }
    doc.sections = createDefaultDocumentSections(draft.type).map((sec) => ({
      ...sec,
      value: existingByKey.get(sec.key) ?? "",
    }));
    draft.lastDeleted = null;
    draft.activeSectionId = doc.sections[0]?.id || "";
    renderSections();
    renderUndoBar();
    feedback("Secciones base de la plantilla restauradas.");
  }

  function isTemplateModified() {
    const defaults = createDefaultDocumentSections(draft.type);
    const current = currentDoc().sections;
    if (defaults.length !== current.length) return true;
    return defaults.some(
      (base, idx) => current[idx].key !== base.key || current[idx].label !== base.label
    );
  }

  function applyPrefillSnippet(snippet) {
    if (!snippet?.text) return;
    const doc = currentDoc();
    let target = null;
    for (const prefKey of snippet.preferredSectionKeys || []) {
      target = doc.sections.find((sec) => sec.key === prefKey) || null;
      if (target) break;
    }
    if (!target && draft.activeSectionId) {
      target = doc.sections.find((sec) => sec.id === draft.activeSectionId) || null;
    }
    if (!target && doc.sections.length > 0) {
      target = doc.sections[0];
    }
    if (!target) {
      target = addSection(snippet.fallbackTitle, "");
    }

    const nextValue = appendSnippetToText(target.value, snippet.text);
    if (nextValue === target.value) {
      feedback(`«${snippet.label}» ya estaba incluido en «${target.label || "la sección"}».`);
      focusSectionBody(target.id);
      return;
    }

    target.value = nextValue;
    draft.activeSectionId = target.id;
    renderSections();
    focusSectionBody(target.id);
    feedback(`${snippet.label} agregado en «${target.label || "la sección"}».`);
  }

  function renderPrefillBar() {
    if (!refs?.prefillBar) return;
    const snippets = draft.prefillSnippets || [];
    if (draft.cleanPreview || snippets.length === 0) {
      refs.prefillBar.hidden = true;
      refs.prefillBar.replaceChildren();
      return;
    }
    refs.prefillBar.hidden = false;
    refs.prefillBar.replaceChildren(
      el("span", { className: "document-prefill-label", text: "Desde atención:" }),
      ...snippets.map((snippet) =>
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

  function renderSections() {
    if (!refs?.sectionsContainer) return;
    const list = currentDoc().sections;

    if (draft.cleanPreview) {
      const printable = resolvePrintableSections(list);
      refs.sectionsContainer.replaceChildren(
        ...printable.map((section) =>
          el("section", { className: "paper-section is-clean" }, [
            section.label ? el("h2", { className: "paper-section-heading-clean", text: section.label }) : null,
            el("p", { className: "paper-section-text-clean", text: section.value.trim() }),
          ])
        )
      );
      refs.sectionsActions.hidden = true;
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
        text: "⋮⋮",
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
            draft.activeSectionId = section.id;
          },
          onInput: (event) => {
            section.label = event.currentTarget.value;
            refs.restoreTemplateBtn.hidden = !isTemplateModified();
          },
        })
      );

      const moveUpBtn = el("button", {
        type: "button",
        className: "paper-section-btn",
        text: "↑",
        title: "Mover arriba",
        "aria-label": `Mover arriba ${section.label || "sección"}`,
        disabled: index === 0,
        onClick: () => moveSection(index, index - 1),
      });

      const moveDownBtn = el("button", {
        type: "button",
        className: "paper-section-btn",
        text: "↓",
        title: "Mover abajo",
        "aria-label": `Mover abajo ${section.label || "sección"}`,
        disabled: index === list.length - 1,
        onClick: () => moveSection(index, index + 1),
      });

      const removeBtn = el("button", {
        type: "button",
        className: "paper-section-btn is-danger",
        text: "×",
        title: "Eliminar sección",
        "aria-label": `Eliminar ${section.label || "sección"}`,
        onClick: () => deleteSection(index),
      });

      const bodyInput = /** @type {HTMLTextAreaElement} */ (
        el("textarea", {
          className: "paper-section-body",
          rows: Math.max(2, section.rows || 2),
          maxlength: 8000,
          placeholder: "Escribir contenido…",
          "aria-label": section.label || `Contenido de sección ${index + 1}`,
          onFocus: () => {
            draft.activeSectionId = section.id;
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
          bodyInput,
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

    refs.sectionsContainer.replaceChildren(...nodes);
    refs.sectionsActions.hidden = false;
    refs.restoreTemplateBtn.hidden = !isTemplateModified();
    requestAnimationFrame(() => {
      for (const ta of textareas) autoResizeTextarea(ta);
    });
  }

  function syncCleanPreviewMode() {
    if (!refs) return;
    const clean = Boolean(draft.cleanPreview);
    refs.paper.classList.toggle("is-clean-preview", clean);
    refs.signingDetails.hidden = clean;
    refs.patientNameInput.hidden = clean;
    refs.patientNameReadonly.hidden = !clean;
    refs.date.hidden = clean;
    refs.dateReadonly.hidden = !clean;
    refs.previewBtn.setAttribute("aria-pressed", String(clean));
    refs.previewBtn.setAttribute("aria-label", clean ? "Volver a editar en la hoja" : "Vista limpia");
    refs.previewBtn.title = clean ? "Volver a editar en la hoja" : "Ver hoja limpia sin controles";
    refs.previewLabel.textContent = clean ? "Editar" : "Vista limpia";
    refs.paperEditHint.textContent = clean
      ? "Vista limpia · Cmd/Ctrl+P imprime"
      : "Edita directo en la hoja · Cmd/Ctrl+P imprime";
    renderPatientNameState();
    renderPrefillBar();
    renderUndoBar();
    renderSections();
    renderSheetSigningImages();
    renderFooterDateAndSubtitle();
  }

  function toggleCleanPreview() {
    if (!draft.cleanPreview && !refs.date.reportValidity()) return;
    draft.cleanPreview = !draft.cleanPreview;
    syncCleanPreviewMode();
    if (!draft.cleanPreview) {
      const firstBody = /** @type {HTMLTextAreaElement | null} */ (
        refs.sectionsContainer.querySelector(".paper-section-body")
      );
      firstBody?.focus();
    }
  }

  function refreshContext() {
    if (!draft || !isOpen()) return false;
    const context = getContext();
    const valid = contextMatches(draft);
    const logoAvailable = isEmbeddedDocumentLogo(draft.logos[draft.variant]);
    const ready = valid && draft.ready && !draft.imagesBusy && logoAvailable;
    refs.contextWarning.textContent = valid ? "" : CONTEXT_WARNING;
    refs.contextWarning.hidden = valid;
    refs.printBtn.disabled = !ready;
    refs.previewBtn.disabled = !draft.cleanPreview && !ready;
    refs.paperStage.classList.toggle("is-blocked", !valid);
    if (valid && context.attention) {
      const freshSnippets = extractDocumentPrefillSnippets(context.attention);
      if (freshSnippets.length !== draft.prefillSnippets.length) {
        draft.prefillSnippets = freshSnippets;
        renderPrefillBar();
      }
    }
    if (valid && draft.ready && !logoAvailable) {
      feedback("No se pudo cargar el logotipo del encabezado.", true);
    }
    return ready;
  }

  function print() {
    if (!refreshContext()) return;
    if (!refs.date.validity.valid) {
      if (draft.cleanPreview) toggleCleanPreview();
      refs.date.reportValidity();
      return;
    }
    try {
      if (!printHtml(payload())) {
        feedback("No se pudo abrir la impresión. Intenta nuevamente.", true);
      }
    } catch (error) {
      feedback(error.message, true);
    }
  }

  function updateImages() {
    for (const kind of Object.keys(IMAGE_LABELS)) {
      const refsForKind = refs.images[kind];
      const selected = currentImage(kind);
      const slot = signingAssetSlot(kind, draft.variant);
      const available = draft.profile.assets.filter((asset) =>
        isDocumentImageAllowed(asset, kind, draft.variant)
      );
      refsForKind.select.replaceChildren(
        el("option", { value: "", text: kind === "signature" ? "Sin firma" : "Sin timbre" }),
        ...available.map((asset) =>
          el("option", {
            value: asset.id,
            text: asset.name + (draft.profile.defaults[slot] === asset.id ? " · Por defecto" : ""),
          })
        )
      );
      refsForKind.select.value = selected?.id || "";
      refsForKind.image.hidden = !selected;
      if (selected) refsForKind.image.src = selected.dataUrl;
      else refsForKind.image.removeAttribute("src");
      refsForKind.select.disabled = draft.imagesBusy || available.length === 0;
      refsForKind.file.disabled = draft.imagesBusy;
      if (refsForKind.neutral) refsForKind.neutral.disabled = draft.imagesBusy;
      refsForKind.defaultBtn.disabled =
        draft.imagesBusy || !selected || draft.profile.defaults[slot] === selected.id;
      refsForKind.removeBtn.disabled = draft.imagesBusy || !selected;
      refsForKind.position.disabled = !selected;
      syncPlacementSliders(kind);
    }
    renderSheetSigningImages();
  }

  async function changeImages(operation, message) {
    const current = draft;
    if (!current || current.imagesBusy || !contextMatches(current)) return;
    current.imagesBusy = true;
    updateImages();
    refreshContext();
    try {
      const profile = await operation(current);
      if (draft !== current || !profile) return;
      current.profile = profile;
      feedback(message);
    } catch (error) {
      if (draft === current) feedback(error.message || "No se pudo actualizar la imagen.", true);
    } finally {
      if (draft === current) {
        current.imagesBusy = false;
        updateImages();
        refreshContext();
      }
    }
  }

  function imageControls(kind) {
    const label = IMAGE_LABELS[kind];
    const select = el("select", {
      className: "order-select",
      name: kind + "-image",
      onChange: (event) => {
        draft.selected[signingAssetSlot(kind, draft.variant)] = event.currentTarget.value;
        updateImages();
      },
    });
    const neutral =
      kind === "stamp"
        ? /** @type {HTMLInputElement} */ (el("input", { type: "checkbox", name: "neutral-stamp" }))
        : null;
    const file = el("input", {
      type: "file",
      accept: "image/png,image/jpeg",
      name: "upload-" + kind,
      className: "document-file-input",
      onChange: (event) => {
        const input = event.currentTarget;
        const image = input.files[0];
        const isNeutral = Boolean(neutral?.checked);
        input.value = "";
        if (!image) return;
        void changeImages(async (current) => {
          const asset = await readSigningImage(image, kind, isNeutral);
          if (draft !== current || !contextMatches(current)) return null;
          const profile = await signingStore.add(current.scope, asset);
          const variant = kind === "stamp" && !asset.neutral ? "hhr" : current.variant;
          current.selected[signingAssetSlot(kind, variant)] = asset.id;
          return profile;
        }, "Imagen guardada en tu perfil local.");
      },
    });
    const image = el("img", {
      className: "document-signing-thumbnail",
      alt: label + " seleccionada",
      hidden: true,
    });
    const defaultBtn = el("button", {
      type: "button",
      className: "order-mini-btn",
      text: "Usar por defecto",
      onClick: () => {
        const asset = currentImage(kind);
        if (!asset) return;
        void changeImages(
          (current) => signingStore.setDefault(current.scope, kind, current.variant, asset.id),
          "Imagen predeterminada actualizada."
        );
      },
    });
    const removeBtn = el("button", {
      type: "button",
      className: "order-mini-btn",
      text: "Eliminar",
      onClick: () => {
        const asset = currentImage(kind);
        if (asset) {
          void changeImages((current) => signingStore.remove(current.scope, asset.id), "Imagen eliminada.");
        }
      },
    });
    const resetPosBtn = el("button", {
      type: "button",
      className: "order-mini-btn",
      text: "Centrar",
      title: "Restablecer posición y tamaño de " + label.toLowerCase(),
      onClick: () => {
        draft.placement[kind] = { ...DOCUMENT_IMAGE_PLACEMENT[kind] };
        draft.userTouched.placement = true;
        syncPlacementSliders(kind);
        renderSheetSigningImages();
        scheduleSavePreferences();
      },
    });

    /** @type {Record<string, HTMLInputElement>} */
    const sliders = {};
    const position = el("fieldset", { className: "document-image-position" }, [
      el("legend", { text: "Posición y tamaño (se guarda automáticamente)" }),
      ...[
        ["x", "Horizontal", 0, 100],
        ["y", "Vertical", 0, 100],
        ["width", "Tamaño", 18, 75],
      ].map(([key, text, min, max]) => {
        const slider = /** @type {HTMLInputElement} */ (
          el("input", {
            name: kind + "-" + key,
            type: "range",
            min,
            max,
            value: draft.placement[kind][key],
            onInput: (event) => {
              draft.placement[kind][key] = Number(event.currentTarget.value);
              draft.userTouched.placement = true;
              renderSheetSigningImages();
              scheduleSavePreferences();
            },
          })
        );
        sliders[key] = slider;
        return labeled(text, slider);
      }),
      resetPosBtn,
    ]);

    refs.images[kind] = { select, file, image, neutral, defaultBtn, removeBtn, position, sliders };
    return el("fieldset", { className: "document-image-controls" }, [
      el("legend", { text: label }),
      labeled("Imagen de " + label.toLowerCase(), select),
      image,
      neutral &&
        el("label", { className: "document-checkbox" }, [neutral, " Timbre apto para versión neutra"]),
      labeled("Cargar " + label.toLowerCase() + " (PNG o JPG)", file),
      el("div", { className: "document-image-actions" }, [defaultBtn, removeBtn]),
      position,
    ]);
  }

  function build() {
    refs = { images: {} };
    refs.headerPatient = el("span", {
      className: "order-modal-patient phi",
      text: displayPatientName(),
    });
    const { topbar, previewBtn, printBtn, printBtnLabel } = buildOrderModalTopbar({
      icon: "fileText",
      title: "Generar documento",
      titleId: "documentGeneratorTitle",
      backAriaLabel: "Volver desde generar documento",
      headerPatient: refs.headerPatient,
      previewTitle: "Ver hoja limpia sin controles",
      printTitle: "Imprimir o guardar como PDF (Cmd/Ctrl+P)",
      onClose: close,
      onPreview: toggleCleanPreview,
      onPrint: print,
    });
    refs.previewBtn = previewBtn;
    refs.printBtn = printBtn;
    refs.previewLabel = el("span", { className: "document-preview-label", text: "Vista limpia" });
    previewBtn.append(refs.previewLabel);
    previewBtn.setAttribute("aria-pressed", "false");
    printBtnLabel.textContent = "Imprimir / PDF";

    refs.contextWarning = el("p", {
      className: "document-context-warning",
      role: "alert",
      hidden: true,
    });
    refs.feedback = el("p", { className: "document-feedback", role: "status" });

    const selection = el("section", { className: "order-card document-toolbar" }, [
      choices(
        "Documento",
        "document-type",
        Object.entries(GENERATED_DOCUMENTS).map(([key, template]) => [key, template.title]),
        draft.type,
        (type) => {
          draft.type = type;
          draft.activeSectionId = currentDoc().sections[0]?.id || "";
          renderSheetHeader();
          renderSections();
          renderFooterDateAndSubtitle();
          renderUndoBar();
          refreshContext();
        }
      ),
      el("div", { className: "document-toolbar-split" }, [
        choices("Encabezado", "document-brand", Object.entries(BRANDS), draft.variant, (variant) => {
          draft.variant = variant;
          draft.userTouched.variant = true;
          renderSheetHeader();
          updateImages();
          feedback();
          refreshContext();
          scheduleSavePreferences();
        }),
        choices(
          "Tamaño de hoja",
          "document-page-size",
          Object.entries(DOCUMENT_PAGE_SIZES).map(([key, spec]) => [key, spec.label]),
          draft.pageSize,
          (pageSize) => {
            draft.pageSize = pageSize;
            draft.userTouched.pageSize = true;
            renderSheetHeader();
            scheduleSavePreferences();
          }
        ),
      ]),
    ]);

    refs.prefillBar = el("div", { className: "document-prefill-bar", hidden: true });
    selection.append(refs.prefillBar);

    refs.signingDetails = el("details", { className: "order-card document-signing" }, [
      el("summary", { text: "Firma y timbre" }),
      el("div", { className: "document-signing-fields" }, [
        imageControls("signature"),
        imageControls("stamp"),
      ]),
    ]);

    refs.undoBar = el("div", {
      className: "document-undo-bar",
      role: "status",
      hidden: true,
    });

    // --- Live editable structured paper sheet ---
    refs.paperInstitution = el("p", { className: "paper-institution" }, [
      "Servicio de Salud Metropolitano Oriente",
      el("strong", { text: "Hospital Hanga Roa" }),
    ]);
    refs.paperLogo = /** @type {HTMLImageElement} */ (
      el("img", { className: "paper-logo", alt: "", hidden: true })
    );
    refs.paperTitle = el("h1", { className: "paper-title" });

    refs.resetNameBtn = el("button", {
      type: "button",
      className: "paper-reset-name-btn",
      text: "Restaurar",
      title: "Volver al nombre original registrado en Eloísa",
      hidden: true,
      onClick: () => {
        draft.patientNameOverride = "";
        refs.patientNameInput.value = draft.patient.name;
        renderPatientNameState();
        refs.patientNameInput.focus();
      },
    });
    refs.patientNameInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "paper-inline-input paper-patient-name phi",
        value: displayPatientName(),
        maxlength: 160,
        autocomplete: "off",
        "aria-label": "Nombre del paciente en el documento",
        title: "Puedes corregir errores de escritura en el nombre sin alterar la ficha de Eloísa",
        onInput: (event) => {
          const val = cleanText(event.currentTarget.value);
          draft.patientNameOverride = val && val !== draft.patient.name ? val : "";
          renderPatientNameState();
        },
        onBlur: (event) => {
          if (!cleanText(event.currentTarget.value)) {
            draft.patientNameOverride = "";
            event.currentTarget.value = draft.patient.name;
            renderPatientNameState();
          }
        },
      })
    );
    refs.patientNameReadonly = el("span", {
      className: "paper-patient-name-readonly phi",
      text: displayPatientName(),
      hidden: true,
    });
    refs.patientAge = el("dd", { text: "" });

    const patientGrid = el(
      "dl",
      { className: "paper-patient phi", "aria-label": "Identificación del paciente" },
      [
        el("div", { className: "paper-patient-name-cell" }, [
          el("dt", {}, ["Nombre", refs.resetNameBtn]),
          el("dd", {}, [refs.patientNameInput, refs.patientNameReadonly]),
        ]),
        el("div", {}, [el("dt", { text: "RUN" }), el("dd", { text: draft.patient.run })]),
        el("div", {}, [
          el("dt", { text: "Fecha de nacimiento" }),
          el("dd", { text: formatDateCL(draft.patient.birthDate) }),
        ]),
        el("div", {}, [el("dt", { text: "Edad" }), refs.patientAge]),
      ]
    );

    refs.sectionsContainer = el("div", { className: "paper-sections" });
    refs.restoreTemplateBtn = el("button", {
      type: "button",
      className: "paper-ghost-btn",
      text: "Restaurar plantilla",
      hidden: true,
      onClick: () => restoreTemplateSections(),
    });
    refs.sectionsActions = el("div", { className: "paper-sections-actions" }, [
      el("button", {
        type: "button",
        className: "paper-add-section-btn",
        text: "+ Agregar sección",
        onClick: () => {
          const created = addSection();
          focusSectionTitle(created.id);
        },
      }),
      refs.restoreTemplateBtn,
    ]);

    refs.paperSigningBox = el("div", { className: "paper-signing-images" });
    refs.paperSigningHint = el("p", {
      className: "paper-signing-hint",
      text: "Arrastra firma o timbre para ubicarlos",
      hidden: true,
    });

    refs.subtitleInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "paper-inline-input paper-subtitle-input",
        value: draft.professionalSubtitle,
        maxlength: 160,
        autocomplete: "off",
        placeholder: "Especialidad / RUN / Reg. SIS (opcional)",
        "aria-label": "Subtítulo profesional opcional",
        onInput: (event) => {
          draft.professionalSubtitle = event.currentTarget.value;
          draft.userTouched.subtitle = true;
          scheduleSavePreferences();
        },
      })
    );
    refs.subtitleReadonly = el("p", {
      className: "paper-professional-subtitle",
      hidden: true,
    });

    refs.date = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "date",
        name: "issue-date",
        required: true,
        className: "paper-date-input",
        "aria-label": "Fecha de emisión",
        onInput: (event) => {
          currentDoc().date = event.currentTarget.value;
          refs.dateReadonly.textContent = formatDateCL(currentDoc().date);
          renderPatientAge();
        },
      })
    );
    refs.dateReadonly = el("span", { className: "paper-date-readonly", hidden: true });

    const signoff = el("footer", { className: "paper-signoff" }, [
      refs.paperSigningBox,
      refs.paperSigningHint,
      el("p", { className: "paper-professional" }, [el("strong", { text: draft.professional })]),
      refs.subtitleInput,
      refs.subtitleReadonly,
      el("p", { className: "paper-issue-date" }, [
        "Fecha de emisión: ",
        refs.date,
        refs.dateReadonly,
      ]),
    ]);

    refs.paperSizeBadge = el("span", { className: "paper-size-badge" });
    refs.paperEditHint = el("span", {
      className: "paper-edit-hint",
      text: "Edita directo en la hoja · Cmd/Ctrl+P imprime",
    });
    refs.paper = el("article", { className: "document-paper", "aria-label": "Hoja de documento editable" }, [
      el("header", { className: "paper-header" }, [refs.paperInstitution, refs.paperLogo]),
      refs.paperTitle,
      patientGrid,
      refs.sectionsContainer,
      refs.sectionsActions,
      signoff,
    ]);
    refs.paperStage = el("section", { className: "document-paper-stage" }, [
      el("div", { className: "document-paper-meta" }, [
        refs.paperSizeBadge,
        refs.paperEditHint,
      ]),
      refs.paper,
    ]);

    dialog.replaceChildren(
      topbar,
      el("div", { className: "order-modal-body document-generator-body" }, [
        refs.contextWarning,
        refs.feedback,
        selection,
        refs.signingDetails,
        refs.undoBar,
        refs.paperStage,
      ])
    );

    renderSheetHeader();
    syncCleanPreviewMode();
    updateImages();
  }

  async function prepare(current) {
    const [hhr, neutral, assets] = await Promise.allSettled([
      loadLogo("hhr"),
      loadLogo("neutral"),
      signingStore.load(current.scope),
    ]);
    if (draft !== current) return;
    current.logos = {
      hhr: hhr.status === "fulfilled" ? hhr.value : "",
      neutral: neutral.status === "fulfilled" ? neutral.value : "",
    };
    if (assets.status === "fulfilled") {
      const profile = assets.value;
      current.profile = profile;
      current.selected = { ...profile.defaults };
      if (!current.userTouched.placement && profile.placement) {
        current.placement = normalizeImagePlacement(profile.placement);
      }
      if (!current.userTouched.subtitle && profile.professionalSubtitle) {
        current.professionalSubtitle = profile.professionalSubtitle;
      }
      if (!current.userTouched.variant && profile.preferredVariant) {
        current.variant = profile.preferredVariant;
        updateChoiceRadio("document-brand", current.variant);
      }
      if (!current.userTouched.pageSize && profile.preferredPageSize) {
        current.pageSize = profile.preferredPageSize;
        updateChoiceRadio("document-page-size", current.pageSize);
      }
    } else {
      feedback("No se pudieron recuperar las preferencias o imágenes guardadas.", true);
    }
    current.imagesBusy = false;
    current.ready = true;
    renderSheetHeader();
    renderFooterDateAndSubtitle();
    updateImages();
    refreshContext();
  }

  function open(attention, session) {
    const context = getContext();
    const patient = getDocumentPatient(attention);
    if (!context.scope || !patient || !matchesDocumentAttention(patient, context.attention)) {
      showToast("Selecciona una atención con un paciente identificado.");
      return;
    }
    close();
    const openedScreenKey = getScreenPatientKey(context.screenPatient);
    const date = formatInputDate(new Date());
    const frozenPatient = Object.freeze({ ...patient });
    const byType = Object.fromEntries(
      Object.keys(GENERATED_DOCUMENTS).map((key) => [
        key,
        { date, sections: createDefaultDocumentSections(key) },
      ])
    );
    draft = {
      scope: context.scope,
      patient: frozenPatient,
      patientNameOverride: "",
      openedScreenKey,
      lastScreenKey: openedScreenKey,
      professional: cleanText(session?.doctorName),
      professionalSubtitle: "",
      type: "orden_externa",
      variant: "hhr",
      pageSize: "a4",
      cleanPreview: false,
      logos: {},
      ready: false,
      byType,
      activeSectionId: byType.orden_externa.sections[0]?.id || "",
      lastDeleted: null,
      sectionCounter: 0,
      prefillSnippets: extractDocumentPrefillSnippets(context.attention || attention),
      profile: emptySigningProfile(),
      selected: {},
      imagesBusy: true,
      placement: normalizeImagePlacement(),
      userTouched: { variant: false, pageSize: false, placement: false, subtitle: false },
      prefsSaveTimer: null,
    };
    build();
    dialog.showModal();
    refreshContext();
    void prepare(draft);
  }

  return { open, close, isOpen, refreshContext };
}
