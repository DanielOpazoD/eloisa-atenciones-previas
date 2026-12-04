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
import { el, svgIcon } from "./dom.js";

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: any,
 *   pdfViewer: any,
 *   getAssetUrl: (path: string) => string,
 *   loadPdfLib: () => Promise<any>,
 *   fetchImpl?: typeof fetch,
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
  showToast = () => {},
}) {
  /** @type {Map<string, Promise<ArrayBuffer>>} */
  const templateBufferCache = new Map();

  let openState = false;
  let draft = null;
  let blankMode = false;
  let editingPatient = false;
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
    openState = false;
    draft = null;
    printing = false;
    keyboardActive = false;
    marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
    modalEl.classList.add("hidden");
    modalEl.replaceChildren();
    refs = {};
  }

  function getPrintablePatient() {
    if (blankMode) {
      return { name: "", run: "", birthDate: "", fallbackAge: "", diagnosis: "" };
    }
    if (!draft) return null;
    const p = {
      name: clinical.cleanText(draft.name),
      run: clinical.cleanText(draft.run),
      birthDate: clinical.cleanText(draft.birthDate),
      fallbackAge: clinical.cleanText(draft.fallbackAge),
      diagnosis: clinical.cleanText(draft.diagnosis),
    };
    return Object.values(p).some(Boolean) ? p : null;
  }

  function setFeedback(text, isError = false) {
    if (!refs.feedback) return;
    refs.feedback.textContent = text || "";
    refs.feedback.classList.toggle("hidden", !text);
    refs.feedback.classList.toggle("is-error", Boolean(isError));
  }

  async function loadTemplateBytes(docId) {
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
    const buf = await templateBufferCache.get(docId);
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
    if (refs.printAllBtn) refs.printAllBtn.disabled = printing || !printable;

    if (refs.headerPatient) {
      refs.headerPatient.textContent = blankMode
        ? "Sin identificación"
        : draft?.name || draft?.run || "Paciente";
    }
    if (refs.patientSummary) {
      if (blankMode) {
        refs.patientSummary.textContent = "Formularios en blanco (sin datos de identificación)";
      } else {
        const view = clinical.buildImagingPatientView(printable || {});
        const parts = [
          draft?.name,
          view.rut,
          view.edad,
          view.nacimiento ? `F. Nac: ${view.nacimiento}` : "",
          view.diagnostico ? `Dx: ${view.diagnostico}` : "",
        ].filter(Boolean);
        refs.patientSummary.textContent =
          parts.join(" · ") || "Completa al menos un campo del paciente.";
      }
    }
    if (refs.patientEditor) {
      refs.patientEditor.classList.toggle("hidden", blankMode || !editingPatient);
    }
    if (refs.btnEditPatient) {
      refs.btnEditPatient.classList.toggle("hidden", blankMode);
      refs.btnEditPatient.textContent = editingPatient ? "Ocultar" : "Editar datos";
    }
    if (refs.btnSourcePatient && refs.btnSourceBlank) {
      refs.btnSourcePatient.setAttribute("aria-pressed", String(!blankMode));
      refs.btnSourcePatient.classList.toggle("active", !blankMode);
      refs.btnSourceBlank.setAttribute("aria-pressed", String(blankMode));
      refs.btnSourceBlank.classList.toggle("active", blankMode);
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

  function setFitMode(mode) {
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

  function setToolMode(mode) {
    toolMode = mode === "text" ? "text" : "cross";
    if (refs.btnToolCross && refs.btnToolText) {
      refs.btnToolCross.setAttribute("aria-pressed", String(toolMode === "cross"));
      refs.btnToolCross.classList.toggle("active", toolMode === "cross");
      refs.btnToolText.setAttribute("aria-pressed", String(toolMode === "text"));
      refs.btnToolText.classList.toggle("active", toolMode === "text");
    }
  }

  function openTextEditor(x, y) {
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
    editor.addEventListener("keydown", (e) => {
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

  function markAt(x, y) {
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

  async function handlePrintSingle() {
    const printable = getPrintablePatient();
    if (printing || !printable) return;
    const doc = clinical.IMAGING_DOCUMENTS[selectedDoc];
    if (!doc) return;

    printing = true;
    updatePatientSummary();
    refs.printBtnLabel.textContent = "Generando…";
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
      });
      if (!openState) return;
      const orderName = clinical.formatOrderPatientName(printable.name);
      const nameSlug = clinical.sanitizeFilePart(orderName || "paciente") || "paciente";
      pdfViewer.openPdfBlob({
        bytes,
        title: `${doc.title} · ${orderName || "Sin identificación"}`,
        fileName: `${doc.filePrefix}_${nameSlug}.pdf`,
      });
      setFeedback("PDF generado. Puedes imprimir y volver aquí para completar otro formulario.");
    } catch (err) {
      if (!openState) return;
      setFeedback(
        `Error generando PDF: ${err && err.message ? err.message : String(err)}`,
        true
      );
    } finally {
      printing = false;
      if (openState && refs.printBtnLabel) {
        refs.printBtnLabel.textContent = "Generar PDF";
        updatePatientSummary();
      }
    }
  }

  async function handlePrintAllThree() {
    const printable = getPrintablePatient();
    if (printing || !printable) return;

    printing = true;
    updatePatientSummary();
    if (refs.printAllBtn) refs.printAllBtn.textContent = "Generando…";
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
      });
      if (!openState) return;
      const orderName = clinical.formatOrderPatientName(printable.name);
      const nameSlug = clinical.sanitizeFilePart(orderName || "paciente") || "paciente";
      pdfViewer.openPdfBlob({
        bytes,
        title: `Orden de imágenes (3 formularios) · ${orderName || "Sin identificación"}`,
        fileName: `Orden_Imagenes_Completa_${nameSlug}.pdf`,
      });
      setFeedback("PDF combinado de los 3 formularios listo para imprimir.");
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
      title: "Combinar Solicitud + Encuesta contraste + Consentimiento en un solo PDF",
      onClick: handlePrintAllThree,
    });
    refs.printAllBtn = printAllBtn;

    const printBtnLabel = el("span", { text: "Generar PDF" });
    refs.printBtnLabel = printBtnLabel;
    const printBtn = el(
      "button",
      {
        className: "pdf-btn primary",
        type: "button",
        title: "Generar PDF oficial rellenado del formulario activo",
        onClick: handlePrintSingle,
      },
      [svgIcon("printer", 13), printBtnLabel]
    );
    refs.printBtn = printBtn;

    const closeBtn = el("button", {
      className: "pdf-btn close",
      type: "button",
      text: "✕",
      title: "Cerrar (Esc)",
      "aria-label": "Cerrar orden de imágenes",
      onClick: close,
    });

    const topbar = el("div", { className: "order-modal-bar" }, [
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("scan", 14)]),
        el("span", { className: "order-modal-title", text: "Orden de imágenes" }),
        headerPatient,
      ]),
      el("div", { className: "order-modal-actions" }, [printAllBtn, printBtn, closeBtn]),
    ]);

    // 3-Form Tab Bar
    const tabButtons = clinical.IMAGING_DOC_ORDER.map((docId) => {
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

    // Patient summary & collapsible editor
    const btnSourcePatient = el("button", {
      className: "seg-btn active",
      type: "button",
      text: "Paciente",
      "aria-pressed": "true",
      onClick: () => {
        blankMode = false;
        updatePatientSummary();
        renderOverlays();
      },
    });
    const btnSourceBlank = el("button", {
      className: "seg-btn",
      type: "button",
      text: "Sin ID",
      "aria-pressed": "false",
      onClick: () => {
        blankMode = true;
        updatePatientSummary();
        renderOverlays();
      },
    });
    refs.btnSourcePatient = btnSourcePatient;
    refs.btnSourceBlank = btnSourceBlank;

    const btnEditPatient = el("button", {
      className: "order-mini-btn",
      type: "button",
      text: editingPatient ? "Ocultar" : "Editar datos",
      onClick: () => {
        editingPatient = !editingPatient;
        updatePatientSummary();
      },
    });
    refs.btnEditPatient = btnEditPatient;

    const patientSummary = el("div", { className: "order-patient-summary phi" });
    refs.patientSummary = patientSummary;

    const makeDraftInput = (key, label, { type = "text", maxLength = 160, wide = false } = {}) => {
      const input = el("input", {
        className: "order-field-input phi",
        type,
        value: draft?.[key] || "",
        maxlength: type === "text" ? String(maxLength) : null,
        autocomplete: type === "text" ? "off" : null,
        dataset: { draftField: key },
        onInput: (e) => {
          if (!draft) return;
          draft[key] = /** @type {HTMLInputElement} */ (e.target).value;
          updatePatientSummary();
          renderOverlays();
        },
      });
      return el("label", { className: `order-field ${wide ? "is-wide" : ""}`.trim() }, [
        el("span", { text: label }),
        input,
      ]);
    };

    const patientEditor = el("div", { className: "order-patient-fields" }, [
      makeDraftInput("name", "Nombre y apellidos", { maxLength: 160, wide: true }),
      makeDraftInput("run", "RUT o pasaporte", { maxLength: 20 }),
      makeDraftInput("birthDate", "Fecha nacimiento", { type: "date" }),
      makeDraftInput("diagnosis", "Diagnóstico", { maxLength: 180, wide: true }),
    ]);
    refs.patientEditor = patientEditor;

    const patientCard = el("section", { className: "order-card order-patient-card compact" }, [
      el("div", { className: "order-patient-head" }, [
        el("div", { className: "segmented", role: "group", "aria-label": "Origen de paciente" }, [
          btnSourcePatient,
          btnSourceBlank,
        ]),
        patientSummary,
        btnEditPatient,
      ]),
      patientEditor,
    ]);

    // Controls Bar (Physician + Fit + Cross/Text/Undo/Clear)
    const physicianInput = el("input", {
      className: "order-field-input imaging-physician-input",
      type: "text",
      maxlength: "120",
      autocomplete: "off",
      value: physician,
      placeholder: "Médico solicitante",
      "aria-label": "Médico solicitante",
      onInput: (e) => {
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
        onClick: (e) => {
          if (!getPrintablePatient()) return;
          const target = /** @type {HTMLElement|null} */ (e.target);
          if (target && typeof target.closest === "function" && target.closest(".imaging-text-editor")) {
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
        onBlur: (e) => {
          const rel = /** @type {HTMLElement|null} */ (e.relatedTarget);
          if (rel && typeof rel.closest === "function" && rel.closest(".imaging-text-editor")) {
            return;
          }
          keyboardActive = false;
          renderOverlays();
        },
        onKeydown: (e) => {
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
      stage,
      feedback,
    ]);

    modalEl.replaceChildren(topbar, body);
  }

  /**
   * Opens the 3-Form Imaging Order modal pre-populated with the selected patient's data.
   * @param {any} att
   * @param {any} [session]
   */
  function open(att, session = null) {
    draft = clinical.buildOrderPatientDraft(att, session);
    blankMode = false;
    editingPatient = false;
    selectedDoc = "solicitud";
    toolMode = "cross";
    fitMode = "width";
    physician = draft.physician || "";
    printing = false;
    marksByDoc = { solicitud: [], encuesta: [], consentimiento: [] };
    keyboardPoint = { x: 50, y: 50 };
    keyboardActive = false;
    openState = true;

    buildModalDom();
    modalEl.classList.remove("hidden");
    updatePatientSummary();
    renderDocument();
  }

  return {
    open,
    close,
    isOpen,
  };
}
