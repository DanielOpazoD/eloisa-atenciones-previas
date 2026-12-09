/**
 * Toolbar, signing-image control fieldsets, and placement slider sync helpers for
 * `ui/document-generator.js`. Strictly XSS-safe (`el` + `textContent` only), zero `any`.
 */
import {
  DOCUMENT_PAGE_SIZES,
  GENERATED_DOCUMENTS,
  isDocumentImageAllowed,
} from "../lib/clinical/document-generator.js";
import { el } from "./dom.js";
import { buildOrderModalTopbar } from "./order-patient-card.js";
import { signingAssetSlot } from "./document-signing-assets.js";

/**
 * @typedef {import("./document-generator.js").DocumentDraft} DocumentDraft
 * @typedef {import("./document-generator.js").DocumentGeneratorRefs} DocumentGeneratorRefs
 * @typedef {import("./document-generator.js").DocumentPageSize} DocumentPageSize
 * @typedef {import("./document-generator.js").DocumentTypeId} DocumentTypeId
 * @typedef {import("./document-generator.js").DocumentVariant} DocumentVariant
 * @typedef {import("./document-generator.js").ImageControlRefs} ImageControlRefs
 * @typedef {import("./document-generator.js").SigningKind} SigningKind
 * @typedef {import("./document-signing-assets.js").SigningImage} SigningImage
 * @typedef {import("./document-signing-assets.js").SigningPlacement} SigningPlacement
 */

export const BRANDS = { hhr: "HHR", neutral: "Neutra" };
export const IMAGE_LABELS = { signature: "Firma", stamp: "Timbre" };
/** @type {readonly SigningKind[]} */
export const IMAGE_KINDS = ["signature", "stamp"];

/** @param {string} text @param {HTMLElement} input @param {string} [className] */
export function labeled(text, input, className = "order-field") {
  return el("label", { className }, [el("span", { text }), input]);
}

/**
 * @param {string} title
 * @param {string} name
 * @param {Array<[string, string]>} options
 * @param {string} selected
 * @param {(value: string) => void} select
 * @param {string} [className]
 */
export function choices(title, name, options, selected, select, className = "document-choices") {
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
            onChange: (/** @type {Event} */ event) => {
              if (/** @type {HTMLInputElement} */ (event.currentTarget).checked) select(value);
            },
          }),
          el("span", { text }),
        ])
      )
    ),
  ]);
}

/**
 * @param {ImageControlRefs | undefined} refsForKind
 * @param {SigningPlacement[SigningKind]} placementForKind
 */
export function syncPlacementSlidersForKind(refsForKind, placementForKind) {
  if (!refsForKind?.sliders) return;
  for (const axis of /** @type {readonly ("x" | "y" | "width")[]} */ (["x", "y", "width"])) {
    const input = refsForKind.sliders[axis];
    if (input) input.value = String(placementForKind[axis]);
  }
}

/**
 * @param {{
 *   imageRefs: Partial<Record<SigningKind, ImageControlRefs>>,
 *   draft: DocumentDraft,
 *   currentImage: (kind: SigningKind) => SigningImage | null,
 * }} opts
 */
export function syncSigningImageControls({ imageRefs, draft, currentImage }) {
  for (const kind of IMAGE_KINDS) {
    const refsForKind = imageRefs[kind];
    if (!refsForKind) continue;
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
    syncPlacementSlidersForKind(refsForKind, draft.placement[kind]);
  }
}

/**
 * Builds the signature or stamp controls fieldset and returns both DOM root and element refs.
 * @param {{
 *   kind: SigningKind,
 *   initialPlacement: SigningPlacement[SigningKind],
 *   onSelectChange: (value: string) => void,
 *   onUploadFile: (file: File, isNeutral: boolean) => void,
 *   onSetDefault: () => void,
 *   onRemove: () => void,
 *   onResetPlacement: () => void,
 *   onAxisInput: (axis: "x" | "y" | "width", value: number) => void,
 * }} opts
 * @returns {{ fieldset: HTMLElement, refs: ImageControlRefs }}
 */
export function buildImageControlFieldset({
  kind,
  initialPlacement,
  onSelectChange,
  onUploadFile,
  onSetDefault,
  onRemove,
  onResetPlacement,
  onAxisInput,
}) {
  const label = IMAGE_LABELS[kind];
  const select = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "order-select",
      name: kind + "-image",
      onChange: (/** @type {Event} */ event) => {
        onSelectChange(/** @type {HTMLSelectElement} */ (event.currentTarget).value);
      },
    })
  );
  const neutral =
    kind === "stamp"
      ? /** @type {HTMLInputElement} */ (el("input", { type: "checkbox", name: "neutral-stamp" }))
      : null;
  const file = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "file",
      accept: "image/png,image/jpeg",
      name: "upload-" + kind,
      className: "document-file-input",
      onChange: (/** @type {Event} */ event) => {
        const input = /** @type {HTMLInputElement} */ (event.currentTarget);
        const image = input.files?.[0];
        const isNeutral = Boolean(neutral?.checked);
        input.value = "";
        if (!image) return;
        onUploadFile(image, isNeutral);
      },
    })
  );
  const image = /** @type {HTMLImageElement} */ (
    el("img", {
      className: "document-signing-thumbnail",
      alt: label + " seleccionada",
      hidden: true,
    })
  );
  const defaultBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      type: "button",
      className: "order-mini-btn",
      text: "Usar por defecto",
      onClick: () => onSetDefault(),
    })
  );
  const removeBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      type: "button",
      className: "order-mini-btn",
      text: "Eliminar",
      onClick: () => onRemove(),
    })
  );
  const resetPosBtn = el("button", {
    type: "button",
    className: "order-mini-btn",
    text: "Centrar",
    title: "Restablecer posición y tamaño de " + label.toLowerCase(),
    onClick: () => onResetPlacement(),
  });

  /** @type {Partial<Record<"x" | "y" | "width", HTMLInputElement>>} */
  const sliders = {};
  /** @type {Array<["x" | "y" | "width", string, number, number]>} */
  const axisSpecs = [
    ["x", "Horizontal", 0, 100],
    ["y", "Vertical", 0, 100],
    ["width", "Tamaño", 18, 75],
  ];
  const position = /** @type {HTMLFieldSetElement} */ (
    el("fieldset", { className: "document-image-position" }, [
      el("legend", { text: "Posición y tamaño (se guarda automáticamente)" }),
      ...axisSpecs.map(([key, text, min, max]) => {
        const slider = /** @type {HTMLInputElement} */ (
          el("input", {
            name: kind + "-" + key,
            type: "range",
            min,
            max,
            value: initialPlacement[key],
            onInput: (/** @type {Event} */ event) => {
              onAxisInput(key, Number(/** @type {HTMLInputElement} */ (event.currentTarget).value));
            },
          })
        );
        sliders[key] = slider;
        return labeled(text, slider);
      }),
      resetPosBtn,
    ])
  );

  /** @type {ImageControlRefs} */
  const refs = {
    select,
    file,
    image,
    neutral,
    defaultBtn,
    removeBtn,
    position,
    sliders: /** @type {Record<"x" | "y" | "width", HTMLInputElement>} */ (sliders),
  };

  const fieldset = el("fieldset", { className: "document-image-controls" }, [
    el("legend", { text: label }),
    labeled("Imagen de " + label.toLowerCase(), select),
    image,
    neutral &&
      el("label", { className: "document-checkbox" }, [neutral, " Timbre apto para versión neutra"]),
    labeled("Cargar " + label.toLowerCase() + " (PNG o JPG)", file),
    el("div", { className: "document-image-actions" }, [defaultBtn, removeBtn]),
    position,
  ]);

  return { fieldset, refs };
}

/**
 * Builds the top selection toolbar (document type, header variant, page size)
 * and mounts the sheet's prefill bar + snippet drawer host inside it.
 * @param {{
 *   activeType: DocumentTypeId,
 *   activeVariant: DocumentVariant,
 *   activePageSize: DocumentPageSize,
 *   prefillBar: HTMLElement,
 *   snippetDrawerHost: HTMLElement,
 *   onSelectType: (type: DocumentTypeId) => void,
 *   onSelectVariant: (variant: DocumentVariant) => void,
 *   onSelectPageSize: (pageSize: DocumentPageSize) => void,
 * }} opts
 */
export function buildDocumentSelectionToolbar({
  activeType,
  activeVariant,
  activePageSize,
  prefillBar,
  snippetDrawerHost,
  onSelectType,
  onSelectVariant,
  onSelectPageSize,
}) {
  const selection = el("section", { className: "order-card document-toolbar" }, [
    choices(
      "Documento",
      "document-type",
      Object.entries(GENERATED_DOCUMENTS).map(([key, template]) => [key, template.title]),
      activeType,
      (type) => onSelectType(/** @type {DocumentTypeId} */ (type))
    ),
    el("div", { className: "document-toolbar-split" }, [
      choices("Encabezado", "document-brand", Object.entries(BRANDS), activeVariant, (variant) =>
        onSelectVariant(/** @type {DocumentVariant} */ (variant))
      ),
      choices(
        "Tamaño de hoja",
        "document-page-size",
        Object.entries(DOCUMENT_PAGE_SIZES).map(([key, spec]) => [key, spec.label]),
        activePageSize,
        (pageSize) => onSelectPageSize(/** @type {DocumentPageSize} */ (pageSize))
      ),
    ]),
  ]);
  selection.append(prefillBar, snippetDrawerHost);
  return selection;
}

/**
 * Builds the topbar, warning/feedback banners, and collapsible signing details container.
 * @param {{
 *   patientName: string,
 *   onClose: () => void,
 *   onTogglePreview: () => void,
 *   onPrint: () => void,
 * }} opts
 * @returns {{ topbar: HTMLElement, refs: DocumentGeneratorRefs }}
 */
export function buildDocumentGeneratorChrome({
  patientName,
  onClose,
  onTogglePreview,
  onPrint,
}) {
  const headerPatient = el("span", {
    className: "order-modal-patient phi",
    text: patientName,
  });
  const { topbar, previewBtn, printBtn, printBtnLabel } = buildOrderModalTopbar({
    icon: "fileText",
    title: "Generar documento",
    titleId: "documentGeneratorTitle",
    backAriaLabel: "Volver desde generar documento",
    headerPatient,
    previewTitle: "Ver hoja limpia sin controles",
    printTitle: "Imprimir o guardar como PDF (Cmd/Ctrl+P)",
    onClose,
    onPreview: onTogglePreview,
    onPrint,
  });
  const previewLabel = el("span", { className: "document-preview-label", text: "Vista limpia" });
  previewBtn.append(previewLabel);
  previewBtn.setAttribute("aria-pressed", "false");
  printBtnLabel.textContent = "Imprimir / PDF";

  const contextWarning = el("p", {
    className: "document-context-warning",
    role: "alert",
    hidden: true,
  });
  const feedback = el("p", { className: "document-feedback", role: "status" });
  const signingDetails = /** @type {HTMLDetailsElement} */ (
    el("details", { className: "order-card document-signing" }, [
      el("summary", { text: "Firma y timbre" }),
    ])
  );

  return {
    topbar,
    refs: {
      images: {},
      headerPatient,
      previewBtn,
      printBtn,
      previewLabel,
      contextWarning,
      feedback,
      signingDetails,
    },
  };
}
