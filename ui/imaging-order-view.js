/**
 * Pure DOM view builders and control-sync helpers for `ui/imaging-order-modal.js`:
 * modal layout (topbar, 3-form tabs, patient card, controls bar, interactive canvas,
 * signing panel, feedback bar), form overlay nodes, and tab/tool/fit synchronization.
 */
import { el, svgIcon } from "./dom.js";
import { buildOrderPatientCard, buildOrderModalTopbar } from "./order-patient-card.js";
import { createDraggableSigningOverlay, createOrderSigningPanel } from "./order-signing-panel.js";

/**
 * @typedef {"solicitud" | "encuesta" | "consentimiento"} ImagingDocId
 * @typedef {{ x: number, y: number, text?: string }} ImagingMark
 * @typedef {import("../lib/clinical/types.js").OrderPatientDraft & Record<string, unknown>} ImagingPatientDraft
 * @typedef {ReturnType<typeof buildImagingOrderModalDom>["refs"]} ImagingOrderRefs
 */

/**
 * Builds the DOM overlay nodes (patient text overlays, X/text marks, draggable
 * stamp/signature items, and keyboard cursor) for the active imaging form.
 *
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   selectedDoc: ImagingDocId,
 *   printable: Record<string, string> | null,
 *   blankMode: boolean,
 *   physician: string,
 *   activeMarks: ImagingMark[],
 *   activeSigning: { stamp: { dataUrl: string, placement: { x: number, y: number, width: number } } | null, signature: { dataUrl: string, placement: { x: number, y: number, width: number } } | null } | null,
 *   keyboardActive: boolean,
 *   keyboardPoint: { x: number, y: number },
 *   getCanvasRect: () => { width: number, height: number },
 *   onSigningCommit: (kind: "stamp" | "signature", next: Partial<{ x: number, y: number, width: number }>) => void,
 * }} opts
 * @returns {HTMLElement[]}
 */
export function buildImagingOverlayNodes({
  clinical,
  selectedDoc,
  printable,
  blankMode,
  physician,
  activeMarks,
  activeSigning,
  keyboardActive,
  keyboardPoint,
  getCanvasRect,
  onSigningCommit,
}) {
  const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
  if (!doc) return [];

  /** @type {HTMLElement[]} */
  const nodes = [];
  if (printable && !blankMode) {
    const view = clinical.buildImagingPatientView(printable);
    for (const overlay of doc.overlays(view, clinical.cleanText(physician))) {
      if (!overlay.text) continue;
      const node = el("div", {
        className: `imaging-overlay${overlay.bold ? " is-bold" : ""}${
          overlay.small ? " is-small" : ""
        } phi`,
        text: overlay.text.toUpperCase(),
      });
      node.style.left = overlay.left;
      node.style.top = overlay.top;
      nodes.push(node);
    }
  } else if (blankMode && clinical.cleanText(physician)) {
    const emptyView = clinical.buildImagingPatientView({});
    for (const overlay of doc.overlays(emptyView, clinical.cleanText(physician))) {
      if (!overlay.text) continue;
      const node = el("div", {
        className: `imaging-overlay${overlay.bold ? " is-bold" : ""}${
          overlay.small ? " is-small" : ""
        }`,
        text: overlay.text.toUpperCase(),
      });
      node.style.left = overlay.left;
      node.style.top = overlay.top;
      nodes.push(node);
    }
  }

  for (const mark of activeMarks) {
    const node = el("div", {
      className: `imaging-mark${mark.text ? " is-text" : ""}`,
      text: mark.text ? mark.text.toUpperCase() : "X",
    });
    node.style.left = `${mark.x}%`;
    node.style.top = `${mark.y}%`;
    nodes.push(node);
  }

  if (activeSigning && (activeSigning.stamp || activeSigning.signature)) {
    const bounds = clinical.getOrderSigningBounds(selectedDoc);
    const ratio = clinical.parseAspectRatio(doc.aspectRatio);
    const maxHeightCqw = Math.round((clinical.ORDER_SIGNING_MAX_HEIGHT_PCT / ratio) * 100) / 100;
    /** @type {readonly ("stamp" | "signature")[]} */
    const kinds = ["stamp", "signature"];
    for (const kind of kinds) {
      const item = activeSigning[kind];
      if (!item) continue;
      nodes.push(
        createDraggableSigningOverlay({
          kind,
          dataUrl: item.dataUrl,
          box: item.placement,
          bounds,
          className: "imaging-signing-item",
          maxHeightStyle: `${maxHeightCqw}cqw`,
          getContainerRect: getCanvasRect,
          onCommit: (next) => onSigningCommit(kind, next),
        })
      );
    }
  }

  if (keyboardActive) {
    const cursor = el("div", {
      className: "imaging-keyboard-cursor",
      "aria-hidden": "true",
    });
    cursor.style.left = `${keyboardPoint.x}%`;
    cursor.style.top = `${keyboardPoint.y}%`;
    nodes.push(cursor);
  }

  return nodes;
}

/**
 * Updates active state and mark count badges across the 3 imaging form tabs.
 *
 * @param {Record<string, { btn: HTMLButtonElement, badge: HTMLElement }>} docTabs
 * @param {ImagingDocId} selectedDoc
 * @param {Record<string, ImagingMark[]>} marksByDoc
 */
export function syncImagingTabBadges(docTabs, selectedDoc, marksByDoc) {
  for (const [docId, tabInfo] of Object.entries(docTabs)) {
    const active = docId === selectedDoc;
    tabInfo.btn.setAttribute("aria-selected", String(active));
    tabInfo.btn.classList.toggle("active", active);
    const count = (marksByDoc[docId] || []).length;
    tabInfo.badge.textContent = String(count);
    tabInfo.badge.classList.toggle("hidden", count === 0);
  }
}

/**
 * Updates stage fit dataset and fit-mode toggle buttons.
 *
 * @param {ImagingOrderRefs | null} refs
 * @param {"width" | "page"} fitMode
 */
export function syncImagingFitUi(refs, fitMode) {
  if (!refs) return;
  refs.stage.dataset.fit = fitMode;
  refs.stage.scrollTop = 0;
  refs.btnFitWidth.setAttribute("aria-pressed", String(fitMode === "width"));
  refs.btnFitWidth.classList.toggle("active", fitMode === "width");
  refs.btnFitPage.setAttribute("aria-pressed", String(fitMode === "page"));
  refs.btnFitPage.classList.toggle("active", fitMode === "page");
}

/**
 * Updates cross/text tool toggle buttons.
 *
 * @param {ImagingOrderRefs | null} refs
 * @param {"cross" | "text"} toolMode
 */
export function syncImagingToolUi(refs, toolMode) {
  if (!refs) return;
  refs.btnToolCross.setAttribute("aria-pressed", String(toolMode === "cross"));
  refs.btnToolCross.classList.toggle("active", toolMode === "cross");
  refs.btnToolText.setAttribute("aria-pressed", String(toolMode === "text"));
  refs.btnToolText.classList.toggle("active", toolMode === "text");
}

/**
 * Builds the complete DOM tree and typed element references for the imaging order modal.
 *
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   draft: ImagingPatientDraft | null,
 *   editingPatient: boolean,
 *   selectedDoc: ImagingDocId,
 *   fitMode: "width" | "page",
 *   physician: string,
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore> | null,
 *   readSigningImageImpl?: typeof import("./document-signing-assets.js").readSigningImage,
 *   showToast: (msg: string) => void,
 *   onClose: () => void,
 *   onPreviewSingle: () => void,
 *   onPrintSingle: () => void,
 *   onPrintAllThree: () => void,
 *   onSelectDoc: (docId: ImagingDocId) => void,
 *   onBlankChange: (isBlank: boolean) => void,
 *   onFieldInput: (key: string, val: string) => void,
 *   onToggleEditPatient: () => void,
 *   onPhysicianInput: (val: string) => void,
 *   onSetFitMode: (mode: "width" | "page") => void,
 *   onSetToolMode: (mode: "cross" | "text") => void,
 *   onUndoMark: () => void,
 *   onClearMarks: () => void,
 *   onCanvasClick: (canvas: HTMLElement, e: MouseEvent) => void,
 *   onCanvasFocus: () => void,
 *   onCanvasBlur: (e: FocusEvent) => void,
 *   onCanvasKeydown: (e: KeyboardEvent) => void,
 *   onSigningChange: () => void,
 * }} opts
 */
export function buildImagingOrderModalDom({
  clinical,
  draft,
  editingPatient,
  selectedDoc,
  fitMode,
  physician,
  signingStore,
  readSigningImageImpl,
  showToast,
  onClose,
  onPreviewSingle,
  onPrintSingle,
  onPrintAllThree,
  onSelectDoc,
  onBlankChange,
  onFieldInput,
  onToggleEditPatient,
  onPhysicianInput,
  onSetFitMode,
  onSetToolMode,
  onUndoMark,
  onClearMarks,
  onCanvasClick,
  onCanvasFocus,
  onCanvasBlur,
  onCanvasKeydown,
  onSigningChange,
}) {
  /** @type {Record<string, { btn: HTMLButtonElement, badge: HTMLElement }>} */
  const docTabs = {};

  const headerPatient = el("span", { className: "order-modal-patient phi" });

  const printAllBtn = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "pdf-btn",
      type: "button",
      text: "3 en 1",
      dataset: { orderAction: "print-all" },
      title: "Imprimir los 3 formularios combinados (Solicitud + Contraste + Consentimiento)",
      onClick: onPrintAllThree,
    })
  );

  const { topbar, previewBtn, printBtn, printBtnLabel } = buildOrderModalTopbar({
    icon: "scan",
    title: "Orden de imágenes",
    backAriaLabel: "Volver desde orden de imágenes",
    headerPatient,
    extraActions: [printAllBtn],
    previewTitle: "Ver vista previa del PDF antes de imprimir",
    printTitle: "Imprimir formulario activo en 1 clic",
    onClose,
    onPreview: onPreviewSingle,
    onPrint: onPrintSingle,
  });

  const tabButtons = /** @type {readonly ImagingDocId[]} */ (clinical.IMAGING_DOC_ORDER).map((docId) => {
    const doc = clinical.IMAGING_DOCUMENTS[docId];
    const badge = el("span", { className: "imaging-tab-badge hidden", text: "0" });
    const btn = /** @type {HTMLButtonElement} */ (
      el(
        "button",
        {
          className: `imaging-tab-btn ${docId === selectedDoc ? "active" : ""}`.trim(),
          type: "button",
          role: "tab",
          dataset: { doc: docId },
          "aria-selected": String(docId === selectedDoc),
          title: doc.title,
          onClick: () => onSelectDoc(docId),
        },
        [el("span", { text: doc.tabLabel }), badge]
      )
    );
    docTabs[docId] = { btn, badge };
    return btn;
  });

  const tabsBar = el(
    "div",
    { className: "imaging-tabs-bar", role: "tablist", "aria-label": "Formularios de imagenología" },
    tabButtons
  );

  const patientCard = buildOrderPatientCard({
    draft,
    compact: true,
    editing: editingPatient,
    editHideLabel: "Ocultar",
    fields: [
      { key: "name", label: "Nombre y apellidos", maxLength: 160, wide: true },
      { key: "run", label: "RUT o pasaporte", maxLength: 20 },
      { key: "birthDate", label: "Fecha nacimiento", type: "date" },
      { key: "diagnosis", label: "Diagnóstico", maxLength: 180, wide: true },
    ],
    onBlankChange,
    onFieldInput,
    onToggleEdit: onToggleEditPatient,
  });

  const physicianInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-field-input imaging-physician-input",
      type: "text",
      maxlength: "120",
      autocomplete: "off",
      value: physician,
      placeholder: "Médico solicitante",
      "aria-label": "Médico solicitante",
      onInput: (/** @type {Event} */ e) => {
        onPhysicianInput(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );

  const btnFitWidth = /** @type {HTMLButtonElement} */ (
    el(
      "button",
      {
        className: "order-tool-btn active",
        type: "button",
        title: "Ajustar al ancho",
        "aria-label": "Ajustar al ancho",
        "aria-pressed": "true",
        onClick: () => onSetFitMode("width"),
      },
      [svgIcon("fitWidth", 13)]
    )
  );
  const btnFitPage = /** @type {HTMLButtonElement} */ (
    el(
      "button",
      {
        className: "order-tool-btn",
        type: "button",
        title: "Hoja completa",
        "aria-label": "Hoja completa",
        "aria-pressed": "false",
        onClick: () => onSetFitMode("page"),
      },
      [svgIcon("fitPage", 13)]
    )
  );

  const btnToolCross = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-tool-btn active",
      type: "button",
      text: "× Cruz",
      title: "Marcar con cruz (×) al hacer clic",
      "aria-pressed": "true",
      dataset: { tool: "cross" },
      onClick: () => onSetToolMode("cross"),
    })
  );
  const btnToolText = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-tool-btn",
      type: "button",
      text: "T Texto",
      title: "Escribir texto libre sobre el formulario",
      "aria-pressed": "false",
      dataset: { tool: "text" },
      onClick: () => onSetToolMode("text"),
    })
  );
  const btnUndo = /** @type {HTMLButtonElement} */ (
    el(
      "button",
      {
        className: "order-tool-btn",
        type: "button",
        title: "Deshacer última marca",
        "aria-label": "Deshacer",
        disabled: true,
        onClick: onUndoMark,
      },
      [svgIcon("undo", 13)]
    )
  );
  const btnClearMarks = /** @type {HTMLButtonElement} */ (
    el(
      "button",
      {
        className: "order-tool-btn danger",
        type: "button",
        title: "Borrar todas las marcas de este formulario",
        "aria-label": "Limpiar marcas",
        disabled: true,
        onClick: onClearMarks,
      },
      [svgIcon("trash", 13)]
    )
  );

  const controlsBar = el("div", { className: "imaging-controls-bar" }, [
    physicianInput,
    el("div", { className: "imaging-tool-group", role: "group", "aria-label": "Herramientas de marcado" }, [
      btnToolCross,
      btnToolText,
      btnUndo,
      btnClearMarks,
    ]),
    el("div", { className: "imaging-tool-group", role: "group", "aria-label": "Ajuste de hoja" }, [
      btnFitWidth,
      btnFitPage,
    ]),
  ]);

  const image = /** @type {HTMLImageElement} */ (
    el("img", {
      className: "imaging-image",
      alt: "",
      draggable: "false",
    })
  );
  const overlaysHost = el("div", { className: "imaging-overlays" });

  const canvas = el(
    "div",
    {
      className: "imaging-canvas",
      role: "group",
      tabindex: "0",
      "aria-label": "Hoja interactiva del formulario de imagenología",
      onClick: (/** @type {MouseEvent} */ e) => onCanvasClick(canvas, e),
      onFocus: onCanvasFocus,
      onBlur: onCanvasBlur,
      onKeydown: onCanvasKeydown,
    },
    [
      el("span", {
        className: "imaging-kbd-hint",
        text: "Clic para marcar · Flechas + Enter con teclado",
      }),
      image,
      overlaysHost,
    ]
  );

  const stage = el("div", { className: "imaging-stage", dataset: { fit: fitMode } }, [canvas]);

  const signingPanel = createOrderSigningPanel({
    clinical,
    signingStore,
    initialDocId: selectedDoc,
    compact: true,
    draggableHint: true,
    ...(readSigningImageImpl ? { readImageImpl: readSigningImageImpl } : {}),
    onChange: onSigningChange,
    showToast,
  });

  const feedback = el("div", {
    className: "order-feedback hidden",
    role: "status",
    "aria-live": "polite",
  });

  const body = el("div", { className: "imaging-modal-body" }, [
    tabsBar,
    patientCard.card,
    controlsBar,
    signingPanel.el,
    stage,
    feedback,
  ]);

  return {
    topbar,
    body,
    refs: {
      docTabs,
      headerPatient,
      printAllBtn,
      previewBtn: /** @type {HTMLButtonElement} */ (previewBtn),
      printBtn: /** @type {HTMLButtonElement} */ (printBtn),
      printBtnLabel,
      patientCard,
      physicianInput,
      btnFitWidth,
      btnFitPage,
      btnToolCross,
      btnToolText,
      btnUndo,
      btnClearMarks,
      image,
      overlaysHost,
      canvas,
      stage,
      signingPanel,
      feedback,
    },
  };
}
