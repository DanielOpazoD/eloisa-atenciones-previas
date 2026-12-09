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
import { el, createModalShell } from "./dom.js";
import {
  resolvePrintableOrderPatient,
  applyOrderFeedback,
} from "./order-patient-card.js";
import { resolveOrderClinicianScope } from "./order-signing-panel.js";
import {
  buildImagingOverlayNodes,
  buildImagingOrderModalDom,
  syncImagingTabBadges,
  syncImagingFitUi,
  syncImagingToolUi,
} from "./imaging-order-view.js";

/**
 * @typedef {import("./imaging-order-view.js").ImagingDocId} ImagingDocId
 * @typedef {import("./imaging-order-view.js").ImagingMark} ImagingMark
 * @typedef {import("./imaging-order-view.js").ImagingOrderRefs} ImagingOrderRefs
 */

/** @param {unknown} err */
function formatPdfError(err) {
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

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

  const shell = createModalShell(modalEl);
  /** @type {import("../lib/clinical/types.js").OrderPatientDraft & Record<string, unknown> | null} */
  let draft = null;
  let blankMode = false;
  let editingPatient = false;
  /** @type {ImagingDocId} */
  let selectedDoc = "solicitud";
  /** @type {"cross"|"text"} */
  let toolMode = "cross";
  /** @type {"width"|"page"} */
  let fitMode = "width";
  let physician = "";
  let printing = false;
  /** @type {Record<string, ImagingMark[]>} */
  let marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
  let keyboardPoint = { x: 50, y: 50 };
  let keyboardActive = false;

  /** @type {ImagingOrderRefs | null} */
  let refs = null;

  const isOpen = shell.isOpen;

  function close() {
    refs?.signingPanel?.destroy?.();
    draft = null;
    printing = false;
    keyboardActive = false;
    marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
    refs = null;
    shell.hide();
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
    applyOrderFeedback(refs?.feedback, text, isError);
  }

  async function loadTemplateBytes(/** @type {ImagingDocId} */ docId) {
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

  function updatePatientSummary() {
    if (!isOpen() || !refs) return;
    const printable = getPrintablePatient();
    refs.printBtn.disabled = printing || !printable;
    refs.previewBtn.disabled = printing || !printable;
    refs.printAllBtn.disabled = printing || !printable;

    refs.headerPatient.textContent = blankMode
      ? "Sin identificación"
      : draft?.name || draft?.run || "Paciente";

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

  function renderOverlays() {
    if (!refs) return;
    const activeMarks = marksByDoc[selectedDoc] || [];
    const activeRefs = refs;
    const nodes = buildImagingOverlayNodes({
      clinical,
      selectedDoc,
      printable: getPrintablePatient(),
      blankMode,
      physician,
      activeMarks,
      activeSigning: activeRefs.signingPanel.getSigningForDoc(selectedDoc),
      keyboardActive,
      keyboardPoint,
      getCanvasRect: () =>
        typeof activeRefs.canvas.getBoundingClientRect === "function"
          ? activeRefs.canvas.getBoundingClientRect()
          : { width: 100, height: 100 },
      onSigningCommit: (kind, next) => activeRefs.signingPanel.updatePlacement(kind, next),
    });

    activeRefs.overlaysHost.replaceChildren(...nodes);
    activeRefs.btnUndo.disabled = activeMarks.length === 0;
    activeRefs.btnClearMarks.disabled = activeMarks.length === 0;
    syncImagingTabBadges(activeRefs.docTabs, selectedDoc, marksByDoc);
  }

  function renderDocument() {
    const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
    if (!doc || !refs) return;
    if (typeof refs.canvas.style.setProperty === "function") {
      refs.canvas.style.setProperty("--sheet-ratio", doc.aspectRatio);
    } else {
      /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (refs.canvas.style))["--sheet-ratio"] =
        doc.aspectRatio;
    }
    refs.image.src = getAssetUrl(doc.image);
    refs.image.alt = doc.title;
    renderOverlays();
  }

  function setFitMode(/** @type {string} */ mode) {
    fitMode = mode === "page" ? "page" : "width";
    syncImagingFitUi(refs, fitMode);
  }

  function setToolMode(/** @type {string} */ mode) {
    toolMode = mode === "text" ? "text" : "cross";
    syncImagingToolUi(refs, toolMode);
  }

  function openTextEditor(/** @type {number} */ x, /** @type {number} */ y) {
    if (!refs) return;
    const editor = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "imaging-text-editor",
        type: "text",
        maxlength: "80",
        "aria-label": "Texto libre sobre el formulario",
      })
    );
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
      if (restoreCanvasFocus && refs?.canvas && typeof refs.canvas.focus === "function") {
        setTimeout(() => refs?.canvas?.focus({ preventScroll: true }), 0);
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
    if (printing || !printable || !refs) return;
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
      if (!isOpen()) return;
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
        signing: refs?.signingPanel ? refs.signingPanel.getSigningForDoc(selectedDoc) : null,
      });
      if (!isOpen()) return;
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
      if (!isOpen()) return;
      setFeedback(`Error generando PDF: ${formatPdfError(err)}`, true);
    } finally {
      printing = false;
      if (isOpen() && refs?.printBtnLabel) {
        refs.printBtnLabel.textContent = "Imprimir";
        updatePatientSummary();
      }
    }
  }

  async function handlePrintAllThree({ previewOnly = false } = {}) {
    const printable = getPrintablePatient();
    if (printing || !printable || !refs) return;

    printing = true;
    updatePatientSummary();
    refs.printAllBtn.textContent = "Preparando…";
    setFeedback("Generando PDF combinado (Solicitud + Encuesta contraste + Consentimiento)…");

    try {
      const [pdfLib, solicitudBuf, encuestaBuf, consentimientoBuf] = await Promise.all([
        loadPdfLib(),
        loadTemplateBytes("solicitud"),
        loadTemplateBytes("encuesta"),
        loadTemplateBytes("consentimiento"),
      ]);
      if (!isOpen()) return;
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
        signingByDoc: refs?.signingPanel
          ? refs.signingPanel.getSigningByDoc(
              /** @type {readonly ImagingDocId[]} */ (clinical.IMAGING_DOC_ORDER)
            )
          : {},
      });
      if (!isOpen()) return;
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
      if (!isOpen()) return;
      setFeedback(`Error generando PDF combinado: ${formatPdfError(err)}`, true);
    } finally {
      printing = false;
      if (isOpen() && refs?.printAllBtn) {
        refs.printAllBtn.textContent = "3 en 1";
        updatePatientSummary();
      }
    }
  }

  function buildModalDom() {
    const built = buildImagingOrderModalDom({
      clinical,
      draft,
      editingPatient,
      selectedDoc,
      fitMode,
      physician,
      signingStore,
      readSigningImageImpl,
      showToast,
      onClose: close,
      onPreviewSingle: () => void handlePrintSingle({ previewOnly: true }),
      onPrintSingle: () => void handlePrintSingle({ previewOnly: false }),
      onPrintAllThree: () => void handlePrintAllThree({ previewOnly: false }),
      onSelectDoc: (docId) => {
        if (selectedDoc === docId) return;
        selectedDoc = docId;
        refs?.signingPanel?.setDocId(selectedDoc);
        renderDocument();
      },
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
      onToggleEditPatient: () => {
        editingPatient = !editingPatient;
        updatePatientSummary();
      },
      onPhysicianInput: (val) => {
        physician = val;
        renderOverlays();
      },
      onSetFitMode: setFitMode,
      onSetToolMode: setToolMode,
      onUndoMark: () => {
        marksByDoc[selectedDoc].pop();
        renderOverlays();
      },
      onClearMarks: () => {
        marksByDoc[selectedDoc] = [];
        renderOverlays();
        showToast("Marcas borradas en este formulario");
      },
      onCanvasClick: (canvas, e) => {
        if (!getPrintablePatient()) return;
        const target = /** @type {HTMLElement | null} */ (e.target);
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
      onCanvasFocus: () => {
        keyboardActive = true;
        renderOverlays();
      },
      onCanvasBlur: (e) => {
        const rel = /** @type {HTMLElement | null} */ (e.relatedTarget);
        if (rel && typeof rel.closest === "function" && rel.closest(".imaging-text-editor")) {
          return;
        }
        keyboardActive = false;
        renderOverlays();
      },
      onCanvasKeydown: (e) => {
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
      onSigningChange: renderOverlays,
    });

    refs = built.refs;
    modalEl.replaceChildren(built.topbar, built.body);
  }

  /**
   * Opens the 3-Form Imaging Order modal pre-populated with the selected patient's data.
   * @param {import("../lib/clinical/types.js").Attention | null | undefined} att
   * @param {import("../lib/clinical/types.js").SanitizedSession | null} [session]
   */
  function open(att, session = null) {
    shell.show();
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

    buildModalDom();
    updatePatientSummary();
    renderDocument();
    void refs?.signingPanel?.load(resolveOrderClinicianScope(getClinicianScope, session));
  }

  return {
    open,
    close,
    isOpen,
  };
}
