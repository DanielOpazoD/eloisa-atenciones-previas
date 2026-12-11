/**
 * Encapsulated PDF preview, print, download, and bounded Blob LRU cache controller.
 * Also previews clinical attachments (PDF or image) in place, with previous/next
 * navigation across any multi-document set.
 */
import { el, svgIcon, createFocusRestorer, iconLabel } from "./dom.js";
import { openUrlInNewTab, getExtensionAssetUrl } from "./bridge.js";
import { createPdfCanvasStage } from "./pdf-canvas-stage.js";
import {
  createPdfViewerTransport,
  revokeBlobUrlSafe,
  triggerBlobDownload,
} from "./pdf-viewer-transport.js";

/**
 * @typedef {{
 *   kind: string,
 *   subkind?: string,
 *   id: number | string,
 *   attId?: number,
 *   label: string,
 *   title?: string,
 *   patientName?: string,
 *   fileName?: string,
 *   source?: unknown,
 *   context?: number | import("./patient-extras.js").PatientTarget | null,
 *   [key: string]: unknown,
 * }} ViewerDoc
 * @typedef {{
 *   blob: Blob | null,
 *   blobUrl: string,
 *   externalUrl?: string,
 *   fileName: string,
 *   media?: string,
 * }} CachedPdfEntry
 * @typedef {({ ok: true } & CachedPdfEntry) | { ok: false, error: string }} FetchEntryResult
 * @typedef {{
 *   ok?: boolean,
 *   error?: string,
 *   html?: string,
 *   bytes?: Uint8Array | ArrayBuffer | Blob,
 *   fileName?: string,
 *   title?: string,
 *   notice?: string,
 * }} AsyncDocResult
 * @typedef {(ctx: { setProgress: (text: string) => void, isCurrent: () => boolean }) => Promise<AsyncDocResult | null>} AsyncDocLoader
 * @typedef {{
 *   pdfModal: HTMLElement,
 *   pdfModalTitle: HTMLElement,
 *   pdfDocTabs: HTMLElement,
 *   pdfLoading: HTMLElement,
 *   pdfError: HTMLElement,
 *   pdfFrame: HTMLIFrameElement,
 *   pdfStage?: HTMLElement | null,
 *   pdfImageWrap?: HTMLElement | null,
 *   pdfImage?: HTMLImageElement | null,
 *   btnPdfPrint: HTMLButtonElement,
 *   btnPdfDownload: HTMLButtonElement,
 *   btnPdfNewTab: HTMLButtonElement,
 *   btnPdfClose: HTMLButtonElement,
 * }} PdfViewerDom
 */

/**
 * @param {{
 *   dom: PdfViewerDom,
 *   LruCache: new (maxEntries?: number, options?: { onEvict?: (val: unknown, key: unknown) => void }) => {
 *     has: (key: unknown) => boolean,
 *     get: (key: unknown) => unknown,
 *     set: (key: unknown, value: unknown) => void,
 *     clear: () => void,
 *   },
 *   RequestGate: new () => { next: () => number, isCurrent: (token: number) => boolean, invalidate: () => void },
 *   callBridge: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, base64?: string, mimeType?: string, fileName?: string } | null>,
 *   onSessionLost: (msg?: string) => void,
 *   showToast: (msg: string) => void,
 *   loadPdfLib?: (() => Promise<{ PDFDocument?: unknown } | null>) | null,
 *   addAutoPrintActionToPdf?: ((opts: { pdfLib: unknown, pdfBytes: ArrayBuffer | Uint8Array }) => Promise<Uint8Array>) | null,
 *   openNewTab?: (url: string) => void,
 *   getAssetUrl?: (path: string) => string,
 *   isOpera?: () => boolean,
 *   loadAttachment?: ((doc: unknown, context?: number | import("./patient-extras.js").PatientTarget | null) => Promise<{ ok: boolean, url?: string, blob?: Blob | null, error?: string }>) | null,
 *   detectBinaryKind?: ((bytes: Uint8Array) => string) | null,
 *   loadPdfJs?: (() => Promise<import("./pdf-canvas-stage.js").PdfJsModuleLike>) | null,
 *   copyText?: ((text: string) => Promise<unknown> | unknown) | null,
 * }} deps
 */
export function createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge,
  onSessionLost,
  showToast,
  loadPdfLib = null,
  addAutoPrintActionToPdf = null,
  openNewTab = openUrlInNewTab,
  getAssetUrl = getExtensionAssetUrl,
  isOpera: _isOpera = () => false,
  loadAttachment = null,
  detectBinaryKind = null,
  loadPdfJs = null,
  copyText = null,
}) {
  /** @type {ReturnType<typeof createPdfCanvasStage> | null} */
  let pdfStage = null;
  function ensurePdfStage() {
    if (!pdfStage && dom.pdfStage) {
      pdfStage = createPdfCanvasStage({
        stageEl: dom.pdfStage,
        showToast,
        ...(copyText ? { copyText } : {}),
        ...(loadPdfJs ? { loadPdfJs } : {}),
      });
    }
    return pdfStage;
  }

  const pdfGate = new RequestGate();
  const focusRestorer = createFocusRestorer();
  let activePdfState = {
    /** @type {ViewerDoc[]} */
    docs: [],
    index: 0,
    /** @type {Blob | null} */
    blob: null,
    blobUrl: "",
    fileName: "",
    isHtmlReport: false,
    ephemeralBlobUrl: "",
    externalUrl: "",
  };

  const transport = createPdfViewerTransport({
    LruCache,
    callBridge,
    onSessionLost,
    showToast,
    loadPdfLib,
    addAutoPrintActionToPdf,
    openNewTab,
    getAssetUrl,
    loadAttachment,
    detectBinaryKind,
    getDefaultTitle: () => dom.pdfModalTitle?.textContent || "",
    getDefaultFileName: () => activePdfState.fileName,
  });

  /** @param {string} label */
  function setDownloadLabel(label) {
    dom.btnPdfDownload.replaceChildren(...iconLabel("download", label, 12));
  }

  /** Clears the image stage, interactive pdf.js stage, and any neutral notice. */
  function resetAttachmentStage() {
    pdfStage?.clear();
    dom.pdfError.classList.remove("is-notice");
    if (!dom.pdfImage) return;
    dom.pdfImage.removeAttribute("src");
    dom.pdfImageWrap?.classList.add("hidden");
  }

  /** Renders a PDF blob in the interactive pdf.js stage, falling back seamlessly to iframe. @param {Blob | null} blob @param {string} fallbackSrc @param {number} token */
  async function presentPdfSurface(blob, fallbackSrc, token) {
    const stage = blob ? ensurePdfStage() : null;
    if (stage && blob) {
      dom.pdfFrame.classList.add("hidden");
      const rendered = await stage.openBlob(blob);
      if (!pdfGate.isCurrent(token)) {
        stage.clear();
        return;
      }
      if (rendered) return;
    }
    dom.pdfFrame.src = fallbackSrc;
    dom.pdfFrame.classList.remove("hidden");
  }

  function revokeEphemeral() {
    if (activePdfState.ephemeralBlobUrl) {
      revokeBlobUrlSafe(activePdfState.ephemeralBlobUrl);
      activePdfState.ephemeralBlobUrl = "";
    }
  }

  function isOpen() {
    return !dom.pdfModal.classList.contains("hidden");
  }

  function showModalSurface() {
    const opening = !isOpen();
    if (opening) focusRestorer.capture();
    dom.pdfModal.classList.remove("hidden");
    if (opening && dom.btnPdfClose && typeof dom.btnPdfClose.focus === "function") {
      try {
        dom.btnPdfClose.focus({ preventScroll: true });
      } catch {
        // Ignore non-focusable contexts
      }
    }
  }

  function close() {
    const wasOpen = isOpen();
    pdfGate.invalidate();
    revokeEphemeral();
    dom.pdfModal.classList.add("hidden");
    dom.pdfFrame.src = "about:blank";
    dom.pdfFrame.classList.add("hidden");
    dom.pdfFrame.classList.remove("is-html-report");
    resetAttachmentStage();
    dom.pdfError.classList.add("hidden");
    dom.pdfLoading.classList.add("hidden");
    setDownloadLabel("PDF");
    activePdfState = {
      docs: [],
      index: 0,
      blob: null,
      blobUrl: "",
      fileName: "",
      isHtmlReport: false,
      ephemeralBlobUrl: "",
      externalUrl: "",
    };
    if (wasOpen) focusRestorer.restore();
  }

  function clearCache() {
    pdfGate.invalidate();
    transport.clearCaches();
    close();
  }

  function renderTabs() {
    const { docs, index } = activePdfState;
    if (!docs || docs.length <= 1) {
      dom.pdfDocTabs.classList.add("hidden");
      dom.pdfDocTabs.replaceChildren();
      return;
    }
    dom.pdfDocTabs.classList.remove("hidden");
    const tabs = docs.map((d, i) =>
      el("button", {
        className: `pdf-doc-tab ${i === index ? "active" : ""}`.trim(),
        type: "button",
        text: d.label,
        title: d.title || d.label,
        "aria-current": i === index ? "true" : undefined,
        onClick: () => openDocs(docs, i),
      })
    );
    /** @param {number} delta @param {Node} iconNode @param {string} label */
    const step = (delta, iconNode, label) =>
      el(
        "button",
        {
          className: "pdf-doc-nav",
          type: "button",
          title: label,
          "aria-label": label,
          disabled: index + delta < 0 || index + delta >= docs.length,
          dataset: { pdfNav: delta < 0 ? "prev" : "next" },
          onClick: () => openDocs(docs, index + delta),
        },
        [iconNode]
      );
    dom.pdfDocTabs.replaceChildren(
      step(-1, svgIcon("arrowLeft", 12), "Documento anterior"),
      el("span", { className: "pdf-doc-count", text: `${index + 1} / ${docs.length}` }),
      step(1, svgIcon("arrowRight", 12), "Documento siguiente"),
      ...tabs
    );
  }

  /** @param {ViewerDoc[]} docs @param {number} [index] */
  async function openDocs(docs, index = 0) {
    if (!docs || !docs.length) return;
    const safeIdx = Math.max(0, Math.min(docs.length - 1, index));
    const doc = docs[safeIdx];
    const token = pdfGate.next();

    revokeEphemeral();
    activePdfState = {
      docs,
      index: safeIdx,
      blob: null,
      blobUrl: "",
      fileName: doc.fileName || "",
      isHtmlReport: false,
      ephemeralBlobUrl: "",
      externalUrl: "",
    };
    const isAttachment = doc.kind === "adjunto";
    resetAttachmentStage();
    dom.pdfModalTitle.textContent = [doc.title || doc.label, doc.patientName].filter(Boolean).join(" · ");
    setDownloadLabel("PDF");
    dom.btnPdfPrint.title = "Imprimir este PDF en pestaña completa (Chrome / Opera)";
    renderTabs();

    showModalSurface();
    dom.pdfLoading.classList.remove("hidden");
    const loadingText = dom.pdfLoading.querySelector("span:last-child");
    if (loadingText) {
      loadingText.textContent = isAttachment ? "Abriendo adjunto…" : "Obteniendo PDF desde Eloísa…";
    }
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");
    dom.pdfFrame.classList.remove("is-html-report");
    dom.btnPdfPrint.disabled = true;
    dom.btnPdfDownload.disabled = true;
    dom.btnPdfNewTab.disabled = true;

    const result = await transport.fetchEntry(doc);
    if (!pdfGate.isCurrent(token)) return;

    dom.pdfLoading.classList.add("hidden");
    if (!result.ok) {
      dom.pdfError.replaceChildren(
        el("span", { text: result.error }),
        el("button", {
          className: "pdf-retry-btn",
          type: "button",
          text: "Reintentar",
          onClick: () => openDocs(docs, safeIdx),
        })
      );
      dom.pdfError.classList.remove("hidden");
      return;
    }

    activePdfState.blob = result.blob || null;
    activePdfState.blobUrl = result.blobUrl;
    activePdfState.externalUrl = result.externalUrl || "";
    activePdfState.fileName = result.fileName;

    const src = result.blobUrl || result.externalUrl || "";
    const media = result.media || "pdf";
    if (media === "image" && dom.pdfImage) {
      dom.pdfImage.src = src;
      dom.pdfImage.alt = result.fileName || "Adjunto";
      dom.pdfImageWrap?.classList.remove("hidden");
    } else if (media === "pdf") {
      await presentPdfSurface(result.blob || null, src, token);
      if (!pdfGate.isCurrent(token)) return;
    } else {
      dom.pdfError.replaceChildren(
        el("span", { text: "Este tipo de archivo no se puede previsualizar en el panel." }),
        el("button", {
          className: "pdf-retry-btn",
          type: "button",
          text: "Abrir en pestaña nueva",
          onClick: () => openNewTab(transport.createDetachedTabUrl(activePdfState.blob) || src),
        })
      );
      dom.pdfError.classList.add("is-notice");
      dom.pdfError.classList.remove("hidden");
    }
    // Printing needs local PDF bytes; a link-only attachment can still open in a tab.
    dom.btnPdfPrint.disabled = !(result.blobUrl && media === "pdf");
    dom.btnPdfDownload.disabled = !result.blobUrl;
    dom.btnPdfNewTab.disabled = !src;
  }

  /**
   * Opens the preview modal in a loading state and resolves a generated document:
   * a printable HTML clinical report (`html`) or generated PDF bytes (`bytes`, e.g.
   * several official PDFs joined into one). `load` receives `setProgress(text)` to
   * narrate long multi-document fetches and `isCurrent()` to stop when superseded.
   *
   * @param {{
   *   title?: string,
   *   loadingMessage?: string,
   *   isHtml: boolean,
   *   load: AsyncDocLoader,
   * }} opts
   */
  async function openAsyncDocument({ title, loadingMessage, isHtml, load }) {
    const token = pdfGate.next();
    revokeEphemeral();
    activePdfState = {
      docs: [],
      index: 0,
      blob: null,
      blobUrl: "",
      fileName: isHtml ? "ficha_clinica.html" : "documentos.pdf",
      isHtmlReport: isHtml,
      ephemeralBlobUrl: "",
      externalUrl: "",
    };

    resetAttachmentStage();
    dom.pdfModalTitle.textContent = title || (isHtml ? "Ficha clínica" : "Documentos PDF");
    dom.pdfDocTabs.classList.add("hidden");
    dom.pdfDocTabs.replaceChildren();
    setDownloadLabel(isHtml ? "HTML" : "PDF");
    dom.btnPdfPrint.title = isHtml
      ? "Imprimir este documento"
      : "Imprimir este PDF en pestaña completa (Chrome / Opera)";

    showModalSurface();
    dom.pdfLoading.classList.remove("hidden");
    const loadingText = dom.pdfLoading.querySelector("span:last-child");
    /** @param {string} text */
    const setProgress = (text) => {
      if (loadingText && pdfGate.isCurrent(token)) loadingText.textContent = text;
    };
    setProgress(loadingMessage || "Preparando documento para impresión…");
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");
    dom.pdfFrame.classList.toggle("is-html-report", isHtml);
    dom.btnPdfPrint.disabled = true;
    dom.btnPdfDownload.disabled = true;
    dom.btnPdfNewTab.disabled = true;

    try {
      const result = await load({ setProgress, isCurrent: () => pdfGate.isCurrent(token) });
      if (!pdfGate.isCurrent(token)) return;
      dom.pdfLoading.classList.add("hidden");

      if (!result || !result.ok) {
        dom.pdfError.replaceChildren(
          el("span", {
            text: (result && result.error) || "No se pudo preparar la impresión.",
          }),
          el("button", {
            className: "pdf-retry-btn",
            type: "button",
            text: "Reintentar",
            onClick: () => openAsyncDocument({ title, loadingMessage, isHtml, load }),
          })
        );
        dom.pdfError.classList.remove("hidden");
        return;
      }

      const blob = isHtml
        ? new Blob([result.html || ""], { type: "text/html;charset=utf-8" })
        : new Blob([/** @type {BlobPart} */ (result.bytes)], { type: "application/pdf" });
      const blobUrl = URL.createObjectURL(blob);
      activePdfState.blob = blob;
      activePdfState.blobUrl = blobUrl;
      activePdfState.ephemeralBlobUrl = blobUrl;
      activePdfState.fileName = result.fileName || activePdfState.fileName;
      if (result.title) dom.pdfModalTitle.textContent = result.title;

      if (!isHtml) {
        await presentPdfSurface(blob, blobUrl, token);
        if (!pdfGate.isCurrent(token)) return;
      } else {
        dom.pdfFrame.src = blobUrl;
        dom.pdfFrame.classList.remove("hidden");
      }
      dom.btnPdfPrint.disabled = false;
      dom.btnPdfDownload.disabled = false;
      dom.btnPdfNewTab.disabled = false;
      if (result.notice) showToast(result.notice);
    } catch (err) {
      if (!pdfGate.isCurrent(token)) return;
      dom.pdfLoading.classList.add("hidden");
      dom.pdfError.replaceChildren(
        el("span", {
          text: `Error al generar impresión: ${err instanceof Error ? err.message : String(err)}`,
        })
      );
      dom.pdfError.classList.remove("hidden");
    }
  }

  /**
   * Printable HTML clinical report (e.g. all medical attentions or full record).
   * @param {{ title?: string, loadingMessage?: string, loadReport: AsyncDocLoader }} opts
   */
  function openAsyncHtmlReport({ title, loadingMessage, loadReport }) {
    return openAsyncDocument({ title, loadingMessage, isHtml: true, load: loadReport });
  }

  /**
   * Generated PDF (e.g. several official documents joined by `ui/pdf-bundle.js`).
   * @param {{ title?: string, loadingMessage?: string, loadPdf: AsyncDocLoader }} opts
   */
  function openAsyncPdf({ title, loadingMessage, loadPdf }) {
    return openAsyncDocument({ title, loadingMessage, isHtml: false, load: loadPdf });
  }

  /**
   * Synchronously opens a generated HTML document (e.g. Hospital Hanga Roa Lab Order)
   * inside the preview/print modal using an ephemeral Blob URL auto-revoked on close.
   * @param {{ html: string, title?: string, fileName?: string }} opts
   */
  function openHtmlString({ html, title, fileName }) {
    pdfGate.next();
    revokeEphemeral();
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    activePdfState = {
      docs: [],
      index: 0,
      blob,
      blobUrl,
      fileName: fileName || "orden_laboratorio.html",
      isHtmlReport: true,
      ephemeralBlobUrl: blobUrl,
      externalUrl: "",
    };

    resetAttachmentStage();
    dom.pdfModalTitle.textContent = title || "Orden de laboratorio";
    dom.pdfDocTabs.classList.add("hidden");
    dom.pdfDocTabs.replaceChildren();
    setDownloadLabel("HTML");
    dom.btnPdfPrint.title = "Imprimir este documento";
    dom.pdfLoading.classList.add("hidden");
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("is-html-report");
    dom.pdfFrame.src = blobUrl;
    dom.pdfFrame.classList.remove("hidden");
    dom.btnPdfPrint.disabled = false;
    dom.btnPdfDownload.disabled = false;
    dom.btnPdfNewTab.disabled = false;
    showModalSurface();
  }

  /**
   * Synchronously opens generated PDF bytes (e.g. filled Imaging forms via pdf-lib)
   * inside the preview/print modal using an ephemeral Blob URL auto-revoked on close.
   * @param {{ bytes: Uint8Array | ArrayBuffer | Blob, title?: string, fileName?: string }} opts
   */
  function openPdfBlob({ bytes, title, fileName }) {
    const token = pdfGate.next();
    revokeEphemeral();
    const blob =
      bytes instanceof Blob
        ? bytes
        : new Blob([/** @type {BlobPart} */ (bytes)], { type: "application/pdf" });
    const blobUrl = URL.createObjectURL(blob);
    activePdfState = {
      docs: [],
      index: 0,
      blob,
      blobUrl,
      fileName: fileName || "orden_imagenes.pdf",
      isHtmlReport: false,
      ephemeralBlobUrl: blobUrl,
      externalUrl: "",
    };

    resetAttachmentStage();
    dom.pdfModalTitle.textContent = title || "Orden de imágenes";
    dom.pdfDocTabs.classList.add("hidden");
    dom.pdfDocTabs.replaceChildren();
    setDownloadLabel("PDF");
    dom.btnPdfPrint.title = "Imprimir este PDF en pestaña completa (Chrome / Opera)";
    dom.pdfLoading.classList.add("hidden");
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.remove("is-html-report");
    dom.btnPdfPrint.disabled = false;
    dom.btnPdfDownload.disabled = false;
    dom.btnPdfNewTab.disabled = false;
    showModalSurface();
    void presentPdfSurface(blob, blobUrl, token);
  }

  function bindEvents() {
    dom.btnPdfClose.addEventListener("click", close);

    dom.btnPdfPrint.addEventListener("click", () => {
      void transport.printActiveDocument(activePdfState);
    });

    dom.btnPdfDownload.addEventListener("click", () => {
      if (!activePdfState.blobUrl) return;
      triggerBlobDownload(activePdfState.blobUrl, activePdfState.fileName);
      showToast(
        activePdfState.isHtmlReport
          ? `Documento descargado: ${activePdfState.fileName}`
          : `PDF descargado: ${activePdfState.fileName}`
      );
    });

    dom.btnPdfNewTab.addEventListener("click", () => {
      const url = activePdfState.blobUrl
        ? transport.createDetachedTabUrl(activePdfState.blob) || activePdfState.blobUrl
        : activePdfState.externalUrl;
      if (url) openNewTab(url);
    });

    window.addEventListener("pagehide", clearCache);
  }

  /** @param {KeyboardEvent} e */
  function handleKeydown(e) {
    if (!isOpen() || !pdfStage) return false;
    return pdfStage.handleKeydown(e);
  }

  return {
    isOpen,
    openDocs,
    openAsyncHtmlReport,
    openAsyncPdf,
    fetchDocBytes: transport.fetchDocBytes,
    openHtmlString,
    openPdfBlob,
    printHtmlString: transport.printHtmlString,
    printPdfBlob: transport.printPdfBlob,
    downloadDoc: transport.downloadDoc,
    close,
    clearCache,
    bindEvents,
    handleKeydown,
    getStage: () => pdfStage,
  };
}
