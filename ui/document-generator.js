import {
  DOCUMENT_IMAGE_PLACEMENT,
  DOCUMENT_PAGE_SIZES,
  GENERATED_DOCUMENTS,
  buildGeneratedDocumentHtml,
  createDefaultDocumentSections,
  extractDocumentPrefillSnippets,
  getDocumentPatient,
  getScreenPatientKey,
  isDocumentImageAllowed,
  isEmbeddedDocumentLogo,
  matchesDocumentAttention,
  normalizeImagePlacement,
  resolveDocumentPatientName,
} from "../lib/clinical/document-generator.js";
import { cleanText, formatInputDate } from "../lib/clinical/formatters.js";
import { formatDateCL } from "../lib/clinical/orders-common.js";
import { el } from "./dom.js";
import { buildOrderModalTopbar } from "./order-patient-card.js";
import { emptySigningProfile, readSigningImage, signingAssetSlot } from "./document-signing-assets.js";
import { createDocumentSheetView } from "./document-sheet-view.js";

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
 *   snippetsStore?: ReturnType<typeof import("./snippet-picker.js").createClinicalSnippetsStore> | null,
 *   showToast: (message: string) => void,
 * }} options
 */
export function createDocumentGenerator({
  dialog,
  getContext,
  signingStore,
  loadLogo,
  printHtml,
  snippetsStore = null,
  showToast,
}) {
  /** @type {any} */
  let draft = null;
  /** @type {any} */
  let refs = null;
  /** @type {ReturnType<typeof createDocumentSheetView> | null} */
  let sheet = null;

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
    sheet?.destroy?.();
    draft = null;
    refs = null;
    sheet = null;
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

  function syncPlacementSliders(kind) {
    const refsForKind = refs?.images?.[kind];
    if (!refsForKind?.sliders) return;
    for (const axis of ["x", "y", "width"]) {
      const input = refsForKind.sliders[axis];
      if (input) input.value = String(draft.placement[kind][axis]);
    }
  }

  function syncCleanPreviewMode() {
    if (!refs || !sheet) return;
    const clean = Boolean(draft.cleanPreview);
    refs.signingDetails.hidden = clean;
    refs.previewBtn.setAttribute("aria-pressed", String(clean));
    refs.previewBtn.setAttribute("aria-label", clean ? "Volver a editar en la hoja" : "Vista limpia");
    refs.previewBtn.title = clean ? "Volver a editar en la hoja" : "Ver hoja limpia sin controles";
    refs.previewLabel.textContent = clean ? "Editar" : "Vista limpia";
    sheet.syncCleanPreviewMode();
  }

  function toggleCleanPreview() {
    if (!sheet) return;
    if (!draft.cleanPreview && !sheet.elements.date.reportValidity()) return;
    draft.cleanPreview = !draft.cleanPreview;
    syncCleanPreviewMode();
    if (!draft.cleanPreview) {
      sheet.focusFirstSectionBody();
    }
  }

  function refreshContext() {
    if (!draft || !isOpen() || !sheet) return false;
    const context = getContext();
    const valid = contextMatches(draft);
    const logoAvailable = isEmbeddedDocumentLogo(draft.logos[draft.variant]);
    const ready = valid && draft.ready && !draft.imagesBusy && logoAvailable;
    refs.contextWarning.textContent = valid ? "" : CONTEXT_WARNING;
    refs.contextWarning.hidden = valid;
    refs.printBtn.disabled = !ready;
    refs.previewBtn.disabled = !draft.cleanPreview && !ready;
    sheet.setBlocked(!valid);
    if (valid && context.attention) {
      const freshSnippets = extractDocumentPrefillSnippets(context.attention);
      if (freshSnippets.length !== draft.prefillSnippets.length) {
        draft.prefillSnippets = freshSnippets;
        sheet.renderPrefillBar();
      }
    }
    if (valid && draft.ready && !logoAvailable) {
      feedback("No se pudo cargar el logotipo del encabezado.", true);
    }
    return ready;
  }

  function print() {
    if (!refreshContext() || !sheet) return;
    if (!sheet.elements.date.validity.valid) {
      if (draft.cleanPreview) toggleCleanPreview();
      sheet.elements.date.reportValidity();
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
    if (!refs || !sheet) return;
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
    sheet.renderSigningImages();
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
        sheet?.renderSigningImages();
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
              sheet?.renderSigningImages();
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

    const sheetView = createDocumentSheetView({
      getDraft: () => draft,
      getCurrentDoc: currentDoc,
      displayPatientName,
      isPatientNameEdited,
      currentImage,
      onPatientNameChanged: () => {
        if (refs?.headerPatient) refs.headerPatient.textContent = displayPatientName();
      },
      onSubtitleChanged: scheduleSavePreferences,
      onPlacementChanged: syncPlacementSliders,
      onPlacementCommitted: scheduleSavePreferences,
      onRestoreDeletedType: (type) => updateChoiceRadio("document-type", type),
      onFeedback: feedback,
      snippetsStore,
      showToast,
    });
    sheet = sheetView;

    const selection = el("section", { className: "order-card document-toolbar" }, [
      choices(
        "Documento",
        "document-type",
        Object.entries(GENERATED_DOCUMENTS).map(([key, template]) => [key, template.title]),
        draft.type,
        (type) => {
          draft.type = type;
          draft.activeSectionId = currentDoc().sections[0]?.id || "";
          sheetView.renderHeader();
          sheetView.renderSections();
          sheetView.renderFooterDateAndSubtitle();
          sheetView.renderUndoBar();
          refreshContext();
        }
      ),
      el("div", { className: "document-toolbar-split" }, [
        choices("Encabezado", "document-brand", Object.entries(BRANDS), draft.variant, (variant) => {
          draft.variant = variant;
          draft.userTouched.variant = true;
          sheetView.renderHeader();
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
            sheetView.renderHeader();
            scheduleSavePreferences();
          }
        ),
      ]),
    ]);
    selection.append(sheetView.elements.prefillBar, sheetView.elements.snippetDrawerHost);

    refs.signingDetails = el("details", { className: "order-card document-signing" }, [
      el("summary", { text: "Firma y timbre" }),
      el("div", { className: "document-signing-fields" }, [
        imageControls("signature"),
        imageControls("stamp"),
      ]),
    ]);

    dialog.replaceChildren(
      topbar,
      el("div", { className: "order-modal-body document-generator-body" }, [
        refs.contextWarning,
        refs.feedback,
        selection,
        refs.signingDetails,
        sheet.elements.undoBar,
        sheet.elements.paperStage,
      ])
    );

    sheet.renderHeader();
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
    sheet?.renderHeader();
    sheet?.renderFooterDateAndSubtitle();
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
      attention: context.attention || attention,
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
    void snippetsStore?.load?.();
    void prepare(draft);
  }

  return { open, close, isOpen, refreshContext };
}
