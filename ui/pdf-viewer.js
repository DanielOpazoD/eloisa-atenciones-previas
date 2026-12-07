/**
 * Encapsulated PDF preview, print, download, and bounded Blob LRU cache controller.
 */
import { el, createFocusRestorer, iconLabel } from "./dom.js";
import { openUrlInNewTab, getExtensionAssetUrl } from "./bridge.js";
import Contracts from "../lib/clinical/contracts.js";

const { ACTIONS, ERROR_CODES } = Contracts;

function revokeBlobUrlSafe(url) {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already-revoked URLs
  }
}

function base64ToBlob(base64, mimeType = "application/pdf") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "application/pdf" });
}

function triggerBlobDownload(blobUrl, fileName) {
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = fileName || "documento_eloisa.pdf";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * @param {{
 *   dom: Record<string, any>,
 *   LruCache: any,
 *   RequestGate: any,
 *   callBridge: (payload: any) => Promise<any>,
 *   onSessionExpired: (msg?: string) => void,
 *   showToast: (msg: string) => void,
 *   loadPdfLib?: (() => Promise<any>) | null,
 *   addAutoPrintActionToPdf?: ((opts: { pdfLib: any, pdfBytes: ArrayBuffer | Uint8Array }) => Promise<Uint8Array>) | null,
 *   openNewTab?: (url: string) => void,
 *   getAssetUrl?: (path: string) => string,
 *   isOpera?: () => boolean,
 * }} deps
 */
export function createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge,
  onSessionExpired,
  showToast,
  loadPdfLib = null,
  addAutoPrintActionToPdf = null,
  openNewTab = openUrlInNewTab,
  getAssetUrl = getExtensionAssetUrl,
  isOpera: _isOpera = () => false,
}) {
  const pdfGate = new RequestGate();
  const focusRestorer = createFocusRestorer();
  const pdfBlobCache = new LruCache(25, {
    onEvict: (entry) => revokeBlobUrlSafe(entry?.blobUrl),
  });
  const detachedTabUrls = new LruCache(15, {
    onEvict: (url) => revokeBlobUrlSafe(url),
  });
  let detachedSeq = 0;
  let printInFlight = false;
  let activePdfState = {
    /** @type {any[]} */
    docs: [],
    index: 0,
    /** @type {Blob|null} */
    blob: null,
    blobUrl: "",
    fileName: "",
    isHtmlReport: false,
    ephemeralBlobUrl: "",
  };

  function setDownloadLabel(label) {
    dom.btnPdfDownload.replaceChildren(...iconLabel("download", label, 12));
  }

  function createDetachedTabUrl(blob) {
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    detachedSeq += 1;
    detachedTabUrls.set(detachedSeq, url);
    return url;
  }

  async function preparePrintPdfBlob(blob) {
    if (
      !blob ||
      typeof loadPdfLib !== "function" ||
      typeof addAutoPrintActionToPdf !== "function" ||
      typeof blob.arrayBuffer !== "function"
    ) {
      return blob;
    }
    try {
      const [pdfLib, rawBuf] = await Promise.all([loadPdfLib(), blob.arrayBuffer()]);
      if (!pdfLib?.PDFDocument) return blob;
      const bytes = await addAutoPrintActionToPdf({ pdfLib, pdfBytes: rawBuf });
      return new Blob([/** @type {BlobPart} */ (bytes)], { type: "application/pdf" });
    } catch {
      return blob;
    }
  }

  async function openPdfInPrintTab(blob, fallbackUrl = "") {
    const printBlob = await preparePrintPdfBlob(blob);
    const detachedUrl = createDetachedTabUrl(printBlob) || fallbackUrl;
    if (!detachedUrl) return false;
    openNewTab(detachedUrl);
    showToast("PDF abierto en pestaña nueva para imprimir (Cmd/Ctrl+P)");
    return true;
  }

  function openHtmlInPrintTab(blob, fallbackUrl = "", { title = "", fileName = "" } = {}) {
    const detachedUrl = createDetachedTabUrl(blob) || fallbackUrl;
    if (!detachedUrl) return false;

    const hostBase = typeof getAssetUrl === "function" ? getAssetUrl("print.html") : "";
    if (hostBase) {
      const params = new URLSearchParams({
        src: detachedUrl,
        title: String(title || dom.pdfModalTitle?.textContent || "Documento clínico"),
        file: String(fileName || activePdfState.fileName || "documento_eloisa.html"),
      });
      openNewTab(`${hostBase}#${params.toString()}`);
      showToast("Abriendo vista de impresión en pestaña nueva…");
      return true;
    }

    openNewTab(detachedUrl);
    showToast("Documento abierto en pestaña nueva para imprimir (Cmd/Ctrl+P)");
    return true;
  }

  /**
   * Prints a generated HTML order directly in 1 click via the full-tab print host
   * (no intermediate Side Panel preview screen).
   */
  function printHtmlString({ html, title, fileName }) {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    return openHtmlInPrintTab(blob, "", {
      title: title || "Orden de laboratorio",
      fileName: fileName || "orden_laboratorio.html",
    });
  }

  /**
   * Prints generated PDF bytes directly in 1 click via a detached full browser tab
   * with standard PDF `/OpenAction /Named /Print` (no intermediate preview screen).
   */
  async function printPdfBlob({ bytes }) {
    if (printInFlight) return false;
    const blob =
      bytes instanceof Blob ? bytes : new Blob([bytes], { type: "application/pdf" });
    printInFlight = true;
    try {
      return await openPdfInPrintTab(blob, "");
    } finally {
      printInFlight = false;
    }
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
    };
    if (wasOpen) focusRestorer.restore();
  }

  function clearCache() {
    pdfGate.invalidate();
    pdfBlobCache.clear();
    detachedTabUrls.clear();
    close();
  }

  async function fetchEntry(doc) {
    const key = `${doc.kind}:${doc.subkind || ""}:${doc.id}:${doc.attId || 0}`;
    if (pdfBlobCache.has(key)) {
      return { ok: true, ...pdfBlobCache.get(key) };
    }

    const res = await callBridge({
      action: ACTIONS.FETCH_DOCUMENT_PDF,
      doc,
    });

    if (!res || !res.ok) {
      if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
        onSessionExpired(res.error);
      }
      return {
        ok: false,
        error: (res && res.error) || "No se pudo obtener el PDF desde Eloísa.",
      };
    }

    const blob = base64ToBlob(res.base64, res.mimeType);
    const blobUrl = URL.createObjectURL(blob);
    const entry = { blob, blobUrl, fileName: res.fileName || doc.fileName || "documento.pdf" };
    pdfBlobCache.set(key, entry);
    return { ok: true, ...entry };
  }

  async function downloadDoc(doc) {
    showToast(`Descargando ${doc.label}…`);
    const result = await fetchEntry(doc);
    if (!result.ok) {
      showToast(result.error);
      return;
    }
    triggerBlobDownload(result.blobUrl, result.fileName);
    showToast(`PDF descargado: ${result.fileName}`);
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
        onClick: () => openDocs(docs, i),
      })
    );
    dom.pdfDocTabs.replaceChildren(...tabs);
  }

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
      fileName: doc.fileName,
      isHtmlReport: false,
      ephemeralBlobUrl: "",
    };
    dom.pdfModalTitle.textContent = [doc.label, doc.patientName].filter(Boolean).join(" · ");
    setDownloadLabel("PDF");
    dom.btnPdfPrint.title = "Imprimir este PDF en pestaña completa (Chrome / Opera)";
    renderTabs();

    showModalSurface();
    dom.pdfLoading.classList.remove("hidden");
    const loadingText = dom.pdfLoading.querySelector("span:last-child");
    if (loadingText) loadingText.textContent = "Obteniendo PDF desde Eloísa…";
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");
    dom.pdfFrame.classList.remove("is-html-report");
    dom.btnPdfPrint.disabled = true;
    dom.btnPdfDownload.disabled = true;
    dom.btnPdfNewTab.disabled = true;

    const result = await fetchEntry(doc);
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
    activePdfState.fileName = result.fileName;
    dom.pdfFrame.src = result.blobUrl;
    dom.pdfFrame.classList.remove("hidden");
    dom.btnPdfPrint.disabled = false;
    dom.btnPdfDownload.disabled = false;
    dom.btnPdfNewTab.disabled = false;
  }

  /**
   * Opens the print preview modal in an async loading state and resolves a custom
   * printable HTML clinical report (e.g. all medical attentions or full record).
   */
  async function openAsyncHtmlReport({ title, loadingMessage, loadReport }) {
    const token = pdfGate.next();
    revokeEphemeral();
    activePdfState = {
      docs: [],
      index: 0,
      blob: null,
      blobUrl: "",
      fileName: "ficha_clinica.html",
      isHtmlReport: true,
      ephemeralBlobUrl: "",
    };

    dom.pdfModalTitle.textContent = title || "Ficha clínica";
    dom.pdfDocTabs.classList.add("hidden");
    dom.pdfDocTabs.replaceChildren();
    setDownloadLabel("HTML");
    dom.btnPdfPrint.title = "Imprimir este documento";

    showModalSurface();
    dom.pdfLoading.classList.remove("hidden");
    const loadingText = dom.pdfLoading.querySelector("span:last-child");
    if (loadingText) {
      loadingText.textContent = loadingMessage || "Preparando documento para impresión…";
    }
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");
    dom.pdfFrame.classList.add("is-html-report");
    dom.btnPdfPrint.disabled = true;
    dom.btnPdfDownload.disabled = true;
    dom.btnPdfNewTab.disabled = true;

    try {
      const result = await loadReport();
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
            onClick: () => openAsyncHtmlReport({ title, loadingMessage, loadReport }),
          })
        );
        dom.pdfError.classList.remove("hidden");
        return;
      }

      const blob = new Blob([result.html], { type: "text/html;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      activePdfState.blob = blob;
      activePdfState.blobUrl = blobUrl;
      activePdfState.ephemeralBlobUrl = blobUrl;
      activePdfState.fileName = result.fileName || "ficha_clinica.html";
      if (result.title) dom.pdfModalTitle.textContent = result.title;

      dom.pdfFrame.src = blobUrl;
      dom.pdfFrame.classList.remove("hidden");
      dom.btnPdfPrint.disabled = false;
      dom.btnPdfDownload.disabled = false;
      dom.btnPdfNewTab.disabled = false;
    } catch (err) {
      if (!pdfGate.isCurrent(token)) return;
      dom.pdfLoading.classList.add("hidden");
      dom.pdfError.replaceChildren(
        el("span", {
          text: `Error al generar impresión: ${err && err.message ? err.message : err}`,
        })
      );
      dom.pdfError.classList.remove("hidden");
    }
  }

  /**
   * Synchronously opens a generated HTML document (e.g. Hospital Hanga Roa Lab Order)
   * inside the preview/print modal using an ephemeral Blob URL auto-revoked on close.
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
    };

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
   */
  function openPdfBlob({ bytes, title, fileName }) {
    pdfGate.next();
    revokeEphemeral();
    const blob =
      bytes instanceof Blob ? bytes : new Blob([bytes], { type: "application/pdf" });
    const blobUrl = URL.createObjectURL(blob);
    activePdfState = {
      docs: [],
      index: 0,
      blob,
      blobUrl,
      fileName: fileName || "orden_imagenes.pdf",
      isHtmlReport: false,
      ephemeralBlobUrl: blobUrl,
    };

    dom.pdfModalTitle.textContent = title || "Orden de imágenes";
    dom.pdfDocTabs.classList.add("hidden");
    dom.pdfDocTabs.replaceChildren();
    setDownloadLabel("PDF");
    dom.btnPdfPrint.title = "Imprimir este PDF en pestaña completa (Chrome / Opera)";
    dom.pdfLoading.classList.add("hidden");
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.remove("is-html-report");
    dom.pdfFrame.src = blobUrl;
    dom.pdfFrame.classList.remove("hidden");
    dom.btnPdfPrint.disabled = false;
    dom.btnPdfDownload.disabled = false;
    dom.btnPdfNewTab.disabled = false;
    showModalSurface();
  }

  /**
   * Prints via a real browser tab in ALL Chromium browsers (Chrome, Opera, Edge, Brave),
   * avoiding Chromium Side Panel WebContents restrictions where `iframe.contentWindow.print()`
   * silently no-ops without throwing.
   */
  async function handlePrintClick() {
    if (!activePdfState.blobUrl || printInFlight) return;

    if (!activePdfState.isHtmlReport) {
      printInFlight = true;
      try {
        await openPdfInPrintTab(activePdfState.blob, activePdfState.blobUrl);
      } finally {
        printInFlight = false;
      }
      return;
    }

    openHtmlInPrintTab(activePdfState.blob, activePdfState.blobUrl);
  }

  function bindEvents() {
    dom.btnPdfClose.addEventListener("click", close);

    dom.btnPdfPrint.addEventListener("click", () => {
      handlePrintClick();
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
      if (!activePdfState.blobUrl) return;
      const url = createDetachedTabUrl(activePdfState.blob) || activePdfState.blobUrl;
      openNewTab(url);
    });

    window.addEventListener("pagehide", clearCache);
  }

  return {
    isOpen,
    openDocs,
    openAsyncHtmlReport,
    openHtmlString,
    openPdfBlob,
    printHtmlString,
    printPdfBlob,
    downloadDoc,
    close,
    clearCache,
    bindEvents,
  };
}
