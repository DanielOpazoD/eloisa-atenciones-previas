/**
 * Interactive Hospital Hanga Roa 3-Form Imaging Order modal for the Side Panel:
 * 1. Solicitud de Imagenología
 * 2. Encuesta Medio Contraste
 * 3. Consentimiento Informado
 *
 * All 3 forms auto-fill from the selected patient encounter and session, support
 * interactive Cruz (X) and Texto libre (T) marking, keyboard cursor placement,
 * Ancho / Hoja completa fit modes, and official pdf-lib PDF generation (single form or 3-in-1).
 *
 * Strictly XSS-safe (createElement/textContent only — zero innerHTML/document.write),
 * zero direct extension API calls, zero direct store mutations.
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";
import {
  buildOrderPatientCard,
  buildOrderModalTopbar,
  resolvePrintableOrderPatient,
  applyOrderFeedback,
} from "./order-patient-card.js";
import {
  createDraggableSigningOverlay,
  createOrderSigningPanel,
  resolveOrderClinicianScope,
} from "./order-signing-panel.js";

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   pdfViewer: { openPdfBlob: (opts: { bytes: Uint8Array, title?: string, fileName?: string }) => void, printPdfBlob?: (opts: { bytes: Uint8Array }) => Promise<boolean> },
 *   getAssetUrl: (path: string) => string,
 *   loadPdfLib: () => Promise<unknown>,
 *   fetchImpl?: typeof fetch,
 *   signingStore?: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore> | null,
 *   getClinicianScope?: ((session?: import("../lib/clinical/types.js").SanitizedSession | null) => string) | null,
 *   readSigningImageImpl?: typeof import("./document-signing-assets.js").readSigningImage,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createImagingOrderModal({
  modalEl,
  clinical,
  pdfViewer,
  getAssetUrl,
  loadPdfLib,
  fetchImpl = (...args) => fetch(...args),
  signingStore = null,
  getClinicianScope = null,
  readSigningImageImpl = undefined,
  showToast = () => {},
}) {
  /** @type {Map<string, Promise<ArrayBuffer>>} */
  const templateBufferCache = new Map();

  const focusRestorer = createFocusRestorer();
  let openState = false;
  /** @type {import("../lib/clinical/types.js").OrderPatientDraft & Record<string, unknown> | null} */
  let draft = null;
  let blankMode = false;
  let editingPatient = false;
  /** @type {"solicitud" | "encuesta" | "consentimiento"} */
  let selectedDoc = "solicitud";
  /** @type {"cross"|"text"} */
  let toolMode = "cross";
  /** @type {"width"|"page"} */
  let fitMode = "width";
  let physician = "";
  let printing = false;
  /** @type {Record<string, Array<{ x: number, y: number, text?: string }>>} */
  let marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
  let keyboardPoint = { x: 50, y: 50 };
  let keyboardActive = false;

  /** @type {Record<string, any>} */
  let refs = {};

  function isOpen() {
    return openState && !modalEl.classList.contains("hidden");
  }

  function close() {
    const wasOpen = openState;
    openState = false;
    refs.signingPanel?.destroy?.();
    draft = null;
    printing = false;
    keyboardActive = false;
    marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
    modalEl.classList.add("hidden");
    modalEl.replaceChildren();
    refs = {};
    if (wasOpen) focusRestorer.restore();
  }

  function getPrintablePatient() {
    return resolvePrintableOrderPatient({
      draft,
      blankMode,
      fields: ["name", "run", "birthDate", "fallbackAge", "diagnosis"],
      cleanText: clinical.cleanText,
    });
  }

  function setFeedback(/** @type {string} */ text, isError = false) {
    applyOrderFeedback(refs.feedback, text, isError);
  }

  async function loadTemplateBytes(/** @type {"solicitud" | "encuesta" | "consentimiento"} */ docId) {
    const doc = clinical.IMAGING_DOCUMENTS[docId];
    if (!doc) throw new Error(`Formulario desconocido: ${docId}`);
    if (!templateBufferCache.has(docId)) {
      const url = getAssetUrl(doc.pdf);
      const promise = fetchImpl(url)
        .then((res) => {
          if (!res || !res.ok) {
            throw new Error(`No se pudo cargar la plantilla oficial (${doc.pdf}).`);
          }
          return res.arrayBuffer();
        })
        .catch((err) => {
          templateBufferCache.delete(docId);
          throw err;
        });
      templateBufferCache.set(docId, promise);
    }
    const cachedPromise = templateBufferCache.get(docId);
    if (!cachedPromise) {
      throw new Error(`No se pudo cargar la plantilla oficial (${doc.pdf}).`);
    }
    const buf = await cachedPromise;
    return buf.slice(0);
  }

  function updateTabBadges() {
    if (!refs.docTabs) return;
    for (const [docId, tabInfo] of Object.entries(refs.docTabs)) {
      const active = docId === selectedDoc;
      tabInfo.btn.setAttribute("aria-selected", String(active));
      tabInfo.btn.classList.toggle("active", active);
      const count = (marksByDoc[docId] || []).length;
      tabInfo.badge.textContent = String(count);
      tabInfo.badge.classList.toggle("hidden", count === 0);
    }
  }

  function updatePatientSummary() {
    if (!openState || !refs.printBtn) return;
    const printable = getPrintablePatient();
    refs.printBtn.disabled = printing || !printable;
    if (refs.previewBtn) refs.previewBtn.disabled = printing || !printable;
    if (refs.printAllBtn) refs.printAllBtn.disabled = printing || !printable;

    if (refs.headerPatient) {
      refs.headerPatient.textContent = blankMode
        ? "Sin identificación"
        : draft?.name || draft?.run || "Paciente";
    }
    if (refs.patientCard) {
      let summaryText;
      if (blankMode) {
        summaryText = "Formularios en blanco (sin datos de identificación)";
      } else {
        const view = clinical.buildImagingPatientView(printable || {});
        const parts = [
          draft?.name,
          view.rut,
          view.edad,
          view.nacimiento ? `F. Nac: ${view.nacimiento}` : "",
          view.diagnostico ? `Dx: ${view.diagnostico}` : "",
        ].filter(Boolean);
        summaryText = parts.join(" · ") || "Completa al menos un campo del paciente.";
      }
      refs.patientCard.sync({ blankMode, editingPatient, summaryText });
    }
  }

  function renderOverlays() {
    if (!refs.overlaysHost) return;
    const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
    if (!doc) return;

    const nodes = [];
    const printable = getPrintablePatient();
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

    const activeMarks = marksByDoc[selectedDoc] || [];
    for (const mark of activeMarks) {
      const node = el("div", {
        className: `imaging-mark${mark.text ? " is-text" : ""}`,
        text: mark.text ? mark.text.toUpperCase() : "X",
      });
      node.style.left = `${mark.x}%`;
      node.style.top = `${mark.y}%`;
      nodes.push(node);
    }

    const activeSigning = refs.signingPanel ? refs.signingPanel.getSigningForDoc(selectedDoc) : null;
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
            getContainerRect: () =>
              typeof refs.canvas?.getBoundingClientRect === "function"
                ? refs.canvas.getBoundingClientRect()
                : { width: 100, height: 100 },
            onCommit: (next) => refs.signingPanel?.updatePlacement(kind, next),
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

    refs.overlaysHost.replaceChildren(...nodes);
    if (refs.btnUndo) refs.btnUndo.disabled = activeMarks.length === 0;
    if (refs.btnClearMarks) refs.btnClearMarks.disabled = activeMarks.length === 0;
    updateTabBadges();
  }

  function renderDocument() {
    const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
    if (!doc || !refs.canvas || !refs.image) return;
    if (typeof refs.canvas.style.setProperty === "function") {
      refs.canvas.style.setProperty("--sheet-ratio", doc.aspectRatio);
    } else {
      refs.canvas.style["--sheet-ratio"] = doc.aspectRatio;
    }
    refs.image.src = getAssetUrl(doc.image);
    refs.image.alt = doc.title;
    renderOverlays();
  }

  function setFitMode(/** @type {string} */ mode) {
    fitMode = mode === "page" ? "page" : "width";
    if (refs.stage) {
      refs.stage.dataset.fit = fitMode;
      refs.stage.scrollTop = 0;
    }
    if (refs.btnFitWidth && refs.btnFitPage) {
      refs.btnFitWidth.setAttribute("aria-pressed", String(fitMode === "width"));
      refs.btnFitWidth.classList.toggle("active", fitMode === "width");
      refs.btnFitPage.setAttribute("aria-pressed", String(fitMode === "page"));
      refs.btnFitPage.classList.toggle("active", fitMode === "page");
    }
  }

  function setToolMode(/** @type {string} */ mode) {
    toolMode = mode === "text" ? "text" : "cross";
    if (refs.btnToolCross && refs.btnToolText) {
      refs.btnToolCross.setAttribute("aria-pressed", String(toolMode === "cross"));
      refs.btnToolCross.classList.toggle("active", toolMode === "cross");
      refs.btnToolText.setAttribute("aria-pressed", String(toolMode === "text"));
      refs.btnToolText.classList.toggle("active", toolMode === "text");
    }
  }

  function openTextEditor(/** @type {number} */ x, /** @type {number} */ y) {
    if (!refs.overlaysHost) return;
    const editor = el("input", {
      className: "imaging-text-editor",
      type: "text",
      maxlength: "80",
      "aria-label": "Texto libre sobre el formulario",
    });
    editor.style.left = `${x}%`;
    editor.style.top = `${y}%`;

    let committed = false;
    let restoreCanvasFocus = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      const text = clinical.cleanText(editor.value);
      editor.remove();
      if (text) {
        marksByDoc[selectedDoc].push({ x, y, text });
        if (editingPatient) {
          editingPatient = false;
          updatePatientSummary();
        }
      }
      if (!restoreCanvasFocus) keyboardActive = false;
      renderOverlays();
      if (restoreCanvasFocus && refs.canvas && typeof refs.canvas.focus === "function") {
        setTimeout(() => refs.canvas?.focus({ preventScroll: true }), 0);
      }
    };

    editor.addEventListener("blur", commit);
    editor.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        restoreCanvasFocus = true;
        commit();
      } else if (e.key === "Escape") {
        editor.value = "";
        restoreCanvasFocus = true;
        commit();
      }
    });

    refs.overlaysHost.appendChild(editor);
    if (typeof editor.focus === "function") editor.focus();
  }

  function markAt(/** @type {number} */ x, /** @type {number} */ y) {
    if (!getPrintablePatient()) return;
    if (toolMode === "text") {
      openTextEditor(x, y);
      return;
    }
    marksByDoc[selectedDoc].push({ x, y });
    if (editingPatient) {
      editingPatient = false;
      updatePatientSummary();
    }
    renderOverlays();
  }

  async function handlePrintSingle({ previewOnly = false } = {}) {
    const printable = getPrintablePatient();
    if (printing || !printable) return;
    const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
    if (!doc) return;

    printing = true;
    updatePatientSummary();
    refs.printBtnLabel.textContent = "Preparando…";
    setFeedback(`Rellenando ${doc.title}…`);

    try {
      const [pdfLib, templateBytes] = await Promise.all([
        loadPdfLib(),
        loadTemplateBytes(selectedDoc),
      ]);
      if (!openState) return;
      const view = blankMode
        ? clinical.buildImagingPatientView({})
        : clinical.buildImagingPatientView(printable);
      const bytes = await clinical.fillImagingPdf({
        pdfLib,
        template: doc,
        templateBytes,
        view,
        physician,
        marks: marksByDoc[selectedDoc],
        signing: refs.signingPanel ? refs.signingPanel.getSigningForDoc(selectedDoc) : null,
      });
      if (!openState) return;
      const orderName = clinical.formatOrderPatientName(printable.name);
      const nameSlug = clinical.sanitizeFilePart(orderName || "paciente") || "paciente";
      const payload = {
        bytes,
        title: `${doc.title} · ${orderName || "Sin identificación"}`,
        fileName: `${doc.filePrefix}_${nameSlug}.pdf`,
      };
      if (!previewOnly && typeof pdfViewer.printPdfBlob === "function") {
        await pdfViewer.printPdfBlob(payload);
        setFeedback("PDF enviado a impresión. Puedes volver aquí para completar otro formulario.");
      } else {
        pdfViewer.openPdfBlob(payload);
        setFeedback("Vista previa lista. Puedes imprimir y volver aquí para completar otro formulario.");
      }
    } catch (err) {
      if (!openState) return;
      setFeedback(
        `Error generando PDF: ${err && err.message ? err.message : String(err)}`,
        true
      );
    } finally {
      printing = false;
      if (openState && refs.printBtnLabel) {
        refs.printBtnLabel.textContent = "Imprimir";
        updatePatientSummary();
      }
    }
  }

  async function handlePrintAllThree({ previewOnly = false } = {}) {
    const printable = getPrintablePatient();
    if (printing || !printable) return;

    printing = true;
    updatePatientSummary();
    if (refs.printAllBtn) refs.printAllBtn.textContent = "Preparando…";
    setFeedback("Generando PDF combinado (Solicitud + Encuesta contraste + Consentimiento)…");

    try {
      const [pdfLib, solicitudBuf, encuestaBuf, consentimientoBuf] = await Promise.all([
        loadPdfLib(),
        loadTemplateBytes("solicitud"),
        loadTemplateBytes("encuesta"),
        loadTemplateBytes("consentimiento"),
      ]);
      if (!openState) return;
      const view = blankMode
        ? clinical.buildImagingPatientView({})
        : clinical.buildImagingPatientView(printable);
      const bytes = await clinical.mergeImagingPdfs({
        pdfLib,
        docIds: clinical.IMAGING_DOC_ORDER,
        buffersByDocId: {
          solicitud: solicitudBuf,
          encuesta: encuestaBuf,
          consentimiento: consentimientoBuf,
        },
        view,
        physician,
        marksByDoc,
        signingByDoc: refs.signingPanel
          ? refs.signingPanel.getSigningByDoc(clinical.IMAGING_DOC_ORDER)
          : {},
      });
      if (!openState) return;
      const orderName = clinical.formatOrderPatientName(printable.name);
      const nameSlug = clinical.sanitizeFilePart(orderName || "paciente") || "paciente";
      const payload = {
        bytes,
        title: `Orden de imágenes (3 formularios) · ${orderName || "Sin identificación"}`,
        fileName: `Orden_Imagenes_Completa_${nameSlug}.pdf`,
      };
      if (!previewOnly && typeof pdfViewer.printPdfBlob === "function") {
        await pdfViewer.printPdfBlob(payload);
        setFeedback("PDF combinado de los 3 formularios enviado a impresión.");
      } else {
        pdfViewer.openPdfBlob(payload);
        setFeedback("Vista previa del PDF combinado lista para imprimir.");
      }
    } catch (err) {
      if (!openState) return;
      setFeedback(
        `Error generando PDF combinado: ${err && err.message ? err.message : String(err)}`,
        true
      );
    } finally {
      printing = false;
      if (openState && refs.printAllBtn) {
        refs.printAllBtn.textContent = "3 en 1";
        updatePatientSummary();
      }
    }
  }

  function buildModalDom() {
    refs = { docTabs: {} };

    const headerPatient = el("span", { className: "order-modal-patient phi" });
    refs.headerPatient = headerPatient;

    const printAllBtn = el("button", {
      className: "pdf-btn",
      type: "button",
      text: "3 en 1",
      dataset: { orderAction: "print-all" },
      title: "Imprimir los 3 formularios combinados (Solicitud + Contraste + Consentimiento)",
      onClick: () => handlePrintAllThree({ previewOnly: false }),
    });
    refs.printAllBtn = printAllBtn;

    const { topbar, previewBtn, printBtn, printBtnLabel } = buildOrderModalTopbar({
      icon: "scan",
      title: "Orden de imágenes",
      backAriaLabel: "Volver desde orden de imágenes",
      headerPatient,
      extraActions: [printAllBtn],
      previewTitle: "Ver vista previa del PDF antes de imprimir",
      printTitle: "Imprimir formulario activo en 1 clic",
      onClose: close,
      onPreview: () => handlePrintSingle({ previewOnly: true }),
      onPrint: () => handlePrintSingle({ previewOnly: false }),
    });
    refs.previewBtn = previewBtn;
    refs.printBtn = printBtn;
    refs.printBtnLabel = printBtnLabel;

    // 3-Form Tab Bar
    const tabButtons = clinical.IMAGING_DOC_ORDER.map((/** @type {"solicitud" | "encuesta" | "consentimiento"} */ docId) => {
      const doc = clinical.IMAGING_DOCUMENTS[docId];
      const badge = el("span", { className: "imaging-tab-badge hidden", text: "0" });
      const btn = el(
        "button",
        {
          className: `imaging-tab-btn ${docId === selectedDoc ? "active" : ""}`.trim(),
          type: "button",
          role: "tab",
          dataset: { doc: docId },
          "aria-selected": String(docId === selectedDoc),
          title: doc.title,
          onClick: () => {
            if (selectedDoc === docId) return;
            selectedDoc = docId;
            refs.signingPanel?.setDocId(selectedDoc);
            renderDocument();
          },
        },
        [el("span", { text: doc.tabLabel }), badge]
      );
      refs.docTabs[docId] = { btn, badge };
      return btn;
    });

    const tabsBar = el(
      "div",
      { className: "imaging-tabs-bar", role: "tablist", "aria-label": "Formularios de imagenología" },
      tabButtons
    );

    // Patient summary & collapsible editor (shared order component)
    const patientCardCtrl = buildOrderPatientCard({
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
      onBlankChange: (isBlank) => {
        blankMode = isBlank;
        updatePatientSummary();
        renderOverlays();
      },
      onFieldInput: (key, val) => {
        if (!draft) return;
        draft[key] = val;
        updatePatientSummary();
        renderOverlays();
      },
      onToggleEdit: () => {
        editingPatient = !editingPatient;
        updatePatientSummary();
      },
    });
    refs.patientCard = patientCardCtrl;
    const patientCard = patientCardCtrl.card;

    // Controls Bar (Physician + Fit + Cross/Text/Undo/Clear)
    const physicianInput = el("input", {
      className: "order-field-input imaging-physician-input",
      type: "text",
      maxlength: "120",
      autocomplete: "off",
      value: physician,
      placeholder: "Médico solicitante",
      "aria-label": "Médico solicitante",
      onInput: (/** @type {Event} */ e) => {
        physician = /** @type {HTMLInputElement} */ (e.target).value;
        renderOverlays();
      },
    });
    refs.physicianInput = physicianInput;

    const btnFitWidth = el(
      "button",
      {
        className: "order-tool-btn active",
        type: "button",
        title: "Ajustar al ancho",
        "aria-label": "Ajustar al ancho",
        "aria-pressed": "true",
        onClick: () => setFitMode("width"),
      },
      [svgIcon("fitWidth", 13)]
    );
    const btnFitPage = el(
      "button",
      {
        className: "order-tool-btn",
        type: "button",
        title: "Hoja completa",
        "aria-label": "Hoja completa",
        "aria-pressed": "false",
        onClick: () => setFitMode("page"),
      },
      [svgIcon("fitPage", 13)]
    );
    refs.btnFitWidth = btnFitWidth;
    refs.btnFitPage = btnFitPage;

    const btnToolCross = el("button", {
      className: "order-tool-btn active",
      type: "button",
      text: "× Cruz",
      title: "Marcar con cruz (×) al hacer clic",
      "aria-pressed": "true",
      dataset: { tool: "cross" },
      onClick: () => setToolMode("cross"),
    });
    const btnToolText = el("button", {
      className: "order-tool-btn",
      type: "button",
      text: "T Texto",
      title: "Escribir texto libre sobre el formulario",
      "aria-pressed": "false",
      dataset: { tool: "text" },
      onClick: () => setToolMode("text"),
    });
    const btnUndo = el(
      "button",
      {
        className: "order-tool-btn",
        type: "button",
        title: "Deshacer última marca",
        "aria-label": "Deshacer",
        disabled: true,
        onClick: () => {
          marksByDoc[selectedDoc].pop();
          renderOverlays();
        },
      },
      [svgIcon("undo", 13)]
    );
    const btnClearMarks = el(
      "button",
      {
        className: "order-tool-btn danger",
        type: "button",
        title: "Borrar todas las marcas de este formulario",
        "aria-label": "Limpiar marcas",
        disabled: true,
        onClick: () => {
          marksByDoc[selectedDoc] = [];
          renderOverlays();
          showToast("Marcas borradas en este formulario");
        },
      },
      [svgIcon("trash", 13)]
    );
    refs.btnToolCross = btnToolCross;
    refs.btnToolText = btnToolText;
    refs.btnUndo = btnUndo;
    refs.btnClearMarks = btnClearMarks;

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

    // Interactive Form Canvas Stage
    const image = el("img", {
      className: "imaging-image",
      alt: "",
      draggable: "false",
    });
    const overlaysHost = el("div", { className: "imaging-overlays" });
    refs.image = image;
    refs.overlaysHost = overlaysHost;

    const canvas = el(
      "div",
      {
        className: "imaging-canvas",
        role: "group",
        tabindex: "0",
        "aria-label": "Hoja interactiva del formulario de imagenología",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (!getPrintablePatient()) return;
          const target = /** @type {HTMLElement|null} */ (e.target);
          if (
            target &&
            typeof target.closest === "function" &&
            (target.closest(".imaging-text-editor") || target.closest(".imaging-signing-item"))
          ) {
            return;
          }
          const rect =
            typeof canvas.getBoundingClientRect === "function"
              ? canvas.getBoundingClientRect()
              : { left: 0, top: 0, width: 100, height: 100 };
          const w = Math.max(1, rect.width);
          const h = Math.max(1, rect.height);
          const x = Math.max(0, Math.min(100, Math.round(((e.clientX - rect.left) / w) * 1000) / 10));
          const y = Math.max(0, Math.min(100, Math.round(((e.clientY - rect.top) / h) * 1000) / 10));
          markAt(x, y);
        },
        onFocus: () => {
          keyboardActive = true;
          renderOverlays();
        },
        onBlur: (/** @type {FocusEvent} */ e) => {
          const rel = /** @type {HTMLElement|null} */ (e.relatedTarget);
          if (rel && typeof rel.closest === "function" && rel.closest(".imaging-text-editor")) {
            return;
          }
          keyboardActive = false;
          renderOverlays();
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          const step = e.shiftKey ? 5 : 1;
          if (e.key === "ArrowLeft") keyboardPoint.x = Math.max(0, keyboardPoint.x - step);
          else if (e.key === "ArrowRight") keyboardPoint.x = Math.min(100, keyboardPoint.x + step);
          else if (e.key === "ArrowUp") keyboardPoint.y = Math.max(0, keyboardPoint.y - step);
          else if (e.key === "ArrowDown") keyboardPoint.y = Math.min(100, keyboardPoint.y + step);
          else if ((e.key === "Enter" || e.key === " ") && getPrintablePatient()) {
            e.preventDefault();
            markAt(keyboardPoint.x, keyboardPoint.y);
            return;
          } else {
            return;
          }
          e.preventDefault();
          keyboardActive = true;
          renderOverlays();
        },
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
    refs.canvas = canvas;

    const stage = el("div", { className: "imaging-stage", dataset: { fit: fitMode } }, [canvas]);
    refs.stage = stage;

    const signingPanel = createOrderSigningPanel({
      clinical,
      signingStore,
      initialDocId: selectedDoc,
      compact: true,
      draggableHint: true,
      ...(readSigningImageImpl ? { readImageImpl: readSigningImageImpl } : {}),
      onChange: renderOverlays,
      showToast,
    });
    refs.signingPanel = signingPanel;

    const feedback = el("div", {
      className: "order-feedback hidden",
      role: "status",
      "aria-live": "polite",
    });
    refs.feedback = feedback;

    const body = el("div", { className: "imaging-modal-body" }, [
      tabsBar,
      patientCard,
      controlsBar,
      signingPanel.el,
      stage,
      feedback,
    ]);

    modalEl.replaceChildren(topbar, body);
  }

  /**
   * Opens the 3-Form Imaging Order modal pre-populated with the selected patient's data.
   * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
   * @param {import("../lib/clinical/types.js").SanitizedSession | null} [session]
   */
  function open(att, session = null) {
    if (!openState) focusRestorer.capture();
    const nextDraft = clinical.buildOrderPatientDraft(att, session);
    draft = nextDraft;
    blankMode = false;
    editingPatient = false;
    selectedDoc = "solicitud";
    toolMode = "cross";
    fitMode = "width";
    physician = nextDraft.physician || "";
    printing = false;
    marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
    keyboardPoint = { x: 50, y: 50 };
    keyboardActive = false;
    openState = true;

    buildModalDom();
    modalEl.classList.remove("hidden");
    updatePatientSummary();
    renderDocument();
    void refs.signingPanel?.load(resolveOrderClinicianScope(getClinicianScope, session));
  }

  return {
    open,
    close,
    isOpen,
  };
}
