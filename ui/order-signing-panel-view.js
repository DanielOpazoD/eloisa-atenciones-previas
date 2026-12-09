/**
 * DOM builders and slider synchronization helpers for `ui/order-signing-panel.js`.
 * Strictly XSS-safe (`el` + `textContent` only), zero PHI, zero explicit `any`.
 */
import { el, svgIcon } from "./dom.js";

/**
 * @typedef {"lab" | "solicitud" | "encuesta" | "consentimiento"} OrderSigningDocId
 * @typedef {"signature" | "stamp"} OrderSigningKind
 * @typedef {{ x: number, y: number, width: number }} OrderSigningBox
 * @typedef {{ minX: number, maxX: number, minY: number, maxY: number, minWidth: number, maxWidth: number }} OrderSigningBounds
 * @typedef {import("./order-signing-panel.js").SigningKindRefs} SigningKindRefs
 * @typedef {import("./order-signing-panel.js").SigningPanelRefs} SigningPanelRefs
 */

export const DOC_LABELS = Object.freeze({
  lab: "Orden de laboratorio",
  solicitud: "Solicitud de imagenología",
  encuesta: "Encuesta medio de contraste",
  consentimiento: "Consentimiento informado",
});

/**
 * Updates min/max/value of horizontal, vertical, and size range sliders for one signing slot.
 * @param {SigningKindRefs} kRefs
 * @param {OrderSigningBounds} bounds
 * @param {OrderSigningBox} box
 */
export function syncKindSliders(kRefs, bounds, box) {
  /** @param {HTMLInputElement} input @param {number} val */
  const setVal = (input, val) => {
    const next = String(val);
    if (input.value !== next) input.value = next;
  };
  kRefs.sliderX.min = String(bounds.minX);
  kRefs.sliderX.max = String(bounds.maxX);
  setVal(kRefs.sliderX, box.x);
  kRefs.sliderY.min = String(bounds.minY);
  kRefs.sliderY.max = String(bounds.maxY);
  setVal(kRefs.sliderY, box.y);
  kRefs.sliderW.min = String(bounds.minWidth);
  kRefs.sliderW.max = String(bounds.maxWidth);
  setVal(kRefs.sliderW, box.width);
  kRefs.valW.textContent = `${Math.round(box.width)}%`;
}

/**
 * Builds the signature or stamp card inside the collapsible signing drawer.
 * @param {{
 *   kind: OrderSigningKind,
 *   enabled: boolean,
 *   bounds: OrderSigningBounds,
 *   box: OrderSigningBox,
 *   onToggleInclude: (checked: boolean) => void,
 *   onSelectAsset: (assetId: string) => void,
 *   onUploadFile: (file: File | null) => void,
 *   onSetDefault: () => void,
 *   onRemove: () => void,
 *   onUpdatePlacement: (patch: Partial<OrderSigningBox>) => void,
 * }} opts
 * @returns {{ cardEl: HTMLElement, refs: SigningKindRefs }}
 */
function buildOrderSigningKindCard({
  kind,
  enabled,
  bounds,
  box,
  onToggleInclude,
  onSelectAsset,
  onUploadFile,
  onSetDefault,
  onRemove,
  onUpdatePlacement,
}) {
  const title = kind === "signature" ? "Firma del médico" : "Timbre profesional";
  const emptyText = kind === "signature" ? "Sube tu firma (PNG/JPG)" : "Sube tu timbre (PNG/JPG)";

  const includeCheckbox = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      checked: enabled ? true : null,
      "aria-label": `Incluir ${kind === "signature" ? "firma" : "timbre"}`,
      onChange: (/** @type {Event} */ e) => {
        onToggleInclude(/** @type {HTMLInputElement} */ (e.target).checked);
      },
    })
  );

  const thumbImg = /** @type {HTMLImageElement} */ (
    el("img", {
      className: "order-signing-thumb-img hidden",
      alt: kind === "signature" ? "Vista previa de firma" : "Vista previa de timbre",
    })
  );
  const thumbEmpty = el("span", {
    className: "order-signing-thumb-empty",
    text: emptyText,
  });
  const thumbBox = el("div", { className: "order-signing-thumb" }, [thumbImg, thumbEmpty]);

  const select = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "order-select",
      "aria-label": kind === "signature" ? "Elegir firma guardada" : "Elegir timbre guardado",
      onChange: (/** @type {Event} */ e) => {
        onSelectAsset(/** @type {HTMLSelectElement} */ (e.target).value);
      },
    })
  );

  const fileInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "hidden",
      type: "file",
      accept: "image/png,image/jpeg",
      "aria-label": kind === "signature" ? "Archivo de imagen de firma" : "Archivo de imagen de timbre",
      dataset: { signingUpload: kind },
      onChange: (/** @type {Event} */ e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0] || null;
        input.value = "";
        onUploadFile(file);
      },
    })
  );

  const uploadBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn order-signing-upload-btn",
      type: "button",
      iconText: ["plus", "Subir", 11],
      title: kind === "signature" ? "Subir imagen de firma (PNG o JPG)" : "Subir imagen de timbre (PNG o JPG)",
      "aria-label": kind === "signature" ? "Subir firma" : "Subir timbre",
      onClick: () => fileInput.click(),
    })
  );

  const defaultBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn",
      type: "button",
      iconText: ["check", "Por defecto", 11],
      title: `Usar como ${kind === "signature" ? "firma" : "timbre"} predeterminado`,
      onClick: () => onSetDefault(),
    })
  );

  const removeBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn danger",
      type: "button",
      icon: ["trash", 11],
      title: kind === "signature" ? "Eliminar firma seleccionada" : "Eliminar timbre seleccionado",
      "aria-label": kind === "signature" ? "Eliminar firma" : "Eliminar timbre",
      onClick: () => onRemove(),
    })
  );

  const valW = el("span", { className: "order-signing-val", text: `${box.width}%` });

  const sliderX = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "range",
      min: String(bounds.minX),
      max: String(bounds.maxX),
      step: "0.5",
      value: String(box.x),
      "aria-label": `Posición horizontal de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        onUpdatePlacement({ x: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    })
  );
  const sliderY = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "range",
      min: String(bounds.minY),
      max: String(bounds.maxY),
      step: "0.5",
      value: String(box.y),
      "aria-label": `Posición vertical de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        onUpdatePlacement({ y: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    })
  );
  const sliderW = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "range",
      min: String(bounds.minWidth),
      max: String(bounds.maxWidth),
      step: "1",
      value: String(box.width),
      "aria-label": `Tamaño de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        onUpdatePlacement({ width: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    })
  );

  const slidersWrap = el("div", { className: "order-signing-sliders hidden" }, [
    el("label", { className: "order-signing-slider-row" }, [
      el("span", { text: "Horizontal" }),
      sliderX,
    ]),
    el("label", { className: "order-signing-slider-row" }, [
      el("span", { text: "Vertical" }),
      sliderY,
    ]),
    el("label", { className: "order-signing-slider-row" }, [
      el("span", { className: "order-signing-slider-head" }, [el("span", { text: "Tamaño" }), valW]),
      sliderW,
    ]),
  ]);

  /** @type {SigningKindRefs} */
  const refs = {
    includeCheckbox,
    thumbImg,
    thumbEmpty,
    select,
    fileInput,
    uploadBtn,
    defaultBtn,
    removeBtn,
    slidersWrap,
    sliderX,
    sliderY,
    sliderW,
    valW,
  };

  const cardEl = el("div", { className: "order-signing-slot", dataset: { signingKind: kind } }, [
    el("div", { className: "order-signing-slot-head" }, [
      el("span", { className: "order-signing-slot-title", text: title }),
      el("label", { className: "order-signing-inline-check" }, [
        includeCheckbox,
        el("span", { text: "Incluir" }),
      ]),
    ]),
    thumbBox,
    select,
    el("div", { className: "order-signing-actions" }, [
      uploadBtn,
      defaultBtn,
      removeBtn,
      fileInput,
    ]),
    slidersWrap,
  ]);

  return { cardEl, refs };
}

/**
 * Builds the complete order signing bar + collapsible drawer DOM tree and element refs.
 * @param {{
 *   compact: boolean,
 *   draggableHint: boolean,
 *   docId: OrderSigningDocId,
 *   enabled: { signature: boolean, stamp: boolean },
 *   bounds: OrderSigningBounds,
 *   placementsForDoc: { signature: OrderSigningBox, stamp: OrderSigningBox },
 *   handlers: {
 *     onQuickToggle: (kind: OrderSigningKind, checked: boolean) => void,
 *     onToggleExpand: () => void,
 *     onToggleInclude: (kind: OrderSigningKind, checked: boolean) => void,
 *     onSelectAsset: (kind: OrderSigningKind, assetId: string) => void,
 *     onUploadFile: (kind: OrderSigningKind, file: File | null) => void,
 *     onSetDefault: (kind: OrderSigningKind) => void,
 *     onRemove: (kind: OrderSigningKind) => void,
 *     onUpdatePlacement: (kind: OrderSigningKind, patch: Partial<OrderSigningBox>) => void,
 *     onToggleRemoveWhiteBg: (checked: boolean) => void,
 *     onResetPlacement: () => void,
 *   },
 * }} opts
 * @returns {{ root: HTMLElement, refs: SigningPanelRefs }}
 */
export function buildOrderSigningPanelDom({
  compact,
  draggableHint,
  docId,
  enabled,
  bounds,
  placementsForDoc,
  handlers,
}) {
  /** @type {SigningPanelRefs} */
  const refs = { kinds: {} };

  const quickSigCheckbox = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      "aria-label": "Incluir firma en el documento",
      dataset: { signingToggle: "signature" },
      onChange: (/** @type {Event} */ e) => {
        handlers.onQuickToggle("signature", /** @type {HTMLInputElement} */ (e.target).checked);
      },
    })
  );
  const quickSigLabel = el("span", { text: "Sin firma" });
  const quickSigChip = el("label", { className: "order-chip order-signing-chip is-empty" }, [
    quickSigCheckbox,
    quickSigLabel,
  ]);
  refs.quickSigCheckbox = quickSigCheckbox;
  refs.quickSigLabel = quickSigLabel;
  refs.quickSigChip = quickSigChip;

  const quickStampCheckbox = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      "aria-label": "Incluir timbre en el documento",
      dataset: { signingToggle: "stamp" },
      onChange: (/** @type {Event} */ e) => {
        handlers.onQuickToggle("stamp", /** @type {HTMLInputElement} */ (e.target).checked);
      },
    })
  );
  const quickStampLabel = el("span", { text: "Sin timbre" });
  const quickStampChip = el("label", { className: "order-chip order-signing-chip is-empty" }, [
    quickStampCheckbox,
    quickStampLabel,
  ]);
  refs.quickStampCheckbox = quickStampCheckbox;
  refs.quickStampLabel = quickStampLabel;
  refs.quickStampChip = quickStampChip;

  const toggleBtnText = el("span", { text: "Subir firma / timbre" });
  const toggleBtn = /** @type {HTMLButtonElement} */ (
    el(
      "button",
      {
        className: "order-mini-btn order-signing-toggle-btn",
        type: "button",
        dataset: { signingExpand: "1" },
        "aria-expanded": "false",
        onClick: () => handlers.onToggleExpand(),
      },
      [svgIcon("settings", 11), toggleBtnText]
    )
  );
  refs.toggleBtn = toggleBtn;
  refs.toggleBtnText = toggleBtnText;

  const header = el("div", { className: "order-signing-header" }, [
    el("div", { className: "order-signing-title-wrap" }, [
      svgIcon("edit", 12),
      el("span", { className: "order-signing-title", text: "Firma y timbre" }),
    ]),
    el("div", { className: "order-signing-quick" }, [quickSigChip, quickStampChip]),
    toggleBtn,
  ]);

  const sessionNotice = el("p", {
    className: "order-signing-notice hidden",
    text: "Inicia sesión en Eloísa para subir y guardar firma y timbre en tu perfil local.",
  });
  refs.sessionNotice = sessionNotice;

  const removeBgCheckbox = el("input", {
    type: "checkbox",
    checked: true,
    onChange: (/** @type {Event} */ e) => {
      handlers.onToggleRemoveWhiteBg(/** @type {HTMLInputElement} */ (e.target).checked);
    },
  });

  const resetBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn",
      type: "button",
      iconText: ["undo", "Restablecer posición", 11],
      title: "Volver a la posición calibrada del formulario",
      onClick: () => handlers.onResetPlacement(),
    })
  );
  refs.resetBtn = resetBtn;

  const docContextBadge = el("span", {
    className: "order-signing-doc-badge",
    text: DOC_LABELS[docId] || "Formulario",
  });
  refs.docContextBadge = docContextBadge;

  const status = el("div", {
    className: "order-signing-status hidden",
    role: "status",
    "aria-live": "polite",
  });
  refs.status = status;

  /** @param {OrderSigningKind} kind */
  const buildCard = (kind) => {
    const built = buildOrderSigningKindCard({
      kind,
      enabled: enabled[kind],
      bounds,
      box: placementsForDoc[kind],
      onToggleInclude: (checked) => handlers.onToggleInclude(kind, checked),
      onSelectAsset: (assetId) => handlers.onSelectAsset(kind, assetId),
      onUploadFile: (file) => handlers.onUploadFile(kind, file),
      onSetDefault: () => handlers.onSetDefault(kind),
      onRemove: () => handlers.onRemove(kind),
      onUpdatePlacement: (patch) => handlers.onUpdatePlacement(kind, patch),
    });
    refs.kinds[kind] = built.refs;
    return built.cardEl;
  };

  const drawerChildren = [
    sessionNotice,
    el("div", { className: "order-signing-grid" }, [buildCard("signature"), buildCard("stamp")]),
    el("div", { className: "order-signing-footer" }, [
      el("label", { className: "order-signing-inline-check" }, [
        removeBgCheckbox,
        el("span", { text: "Quitar fondo blanco al subir" }),
      ]),
      el("div", { className: "order-signing-footer-right" }, [docContextBadge, resetBtn]),
    ]),
    draggableHint
      ? el("p", {
          className: "order-signing-hint",
          text: "Consejo: arrastra la firma o el timbre directamente sobre la hoja para ajustarlos al milímetro.",
        })
      : null,
    status,
  ];

  const drawer = el("div", { className: "order-signing-drawer hidden" }, drawerChildren);
  refs.drawer = drawer;

  const root = el(
    "section",
    {
      className: `order-card order-signing-card${compact ? " is-compact" : ""}`,
      "aria-label": "Firma y timbre del profesional",
    },
    [header, drawer]
  );

  return { root, refs };
}
