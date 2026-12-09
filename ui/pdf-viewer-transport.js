/**
 * Blob/URL transport, LRU cache, download, and full-tab print helpers for `ui/pdf-viewer.js`.
 * Keeps network/storage fetching, binary sniffing, detached tab Blob URL lifecycles, and
 * auto-print PDF injection cleanly decoupled from the viewer modal DOM orchestration.
 */
import { openUrlInNewTab, getExtensionAssetUrl } from "./bridge.js";
import { classifyPreviewMedia } from "./binary.js";
import Contracts from "../lib/clinical/contracts.js";

const { ACTIONS } = Contracts;

/**
 * @typedef {import("./pdf-viewer.js").ViewerDoc} ViewerDoc
 * @typedef {import("./pdf-viewer.js").CachedPdfEntry} CachedPdfEntry
 * @typedef {import("./pdf-viewer.js").FetchEntryResult} FetchEntryResult
 * @typedef {{
 *   has: (key: unknown) => boolean,
 *   get: (key: unknown) => unknown,
 *   set: (key: unknown, value: unknown) => void,
 *   clear: () => void,
 * }} PdfLruCacheLike
 */

/** @param {string | null | undefined} url */
export function revokeBlobUrlSafe(url) {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already-revoked URLs
  }
}

/** @param {string} base64 @param {string} [mimeType] */
export function base64ToBlob(base64, mimeType = "application/pdf") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || "application/pdf" });
}

/** @param {string} blobUrl @param {string} fileName */
export function triggerBlobDownload(blobUrl, fileName) {
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = fileName || "documento_eloisa.pdf";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * @param {{
 *   LruCache: new (maxEntries?: number, options?: { onEvict?: (val: unknown, key: unknown) => void }) => PdfLruCacheLike,
 *   callBridge: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, base64?: string, mimeType?: string, fileName?: string } | null>,
 *   onSessionLost: (msg?: string) => void,
 *   showToast: (msg: string) => void,
 *   loadPdfLib?: (() => Promise<{ PDFDocument?: unknown } | null>) | null,
 *   addAutoPrintActionToPdf?: ((opts: { pdfLib: unknown, pdfBytes: ArrayBuffer | Uint8Array }) => Promise<Uint8Array>) | null,
 *   openNewTab?: (url: string) => void,
 *   getAssetUrl?: (path: string) => string,
 *   loadAttachment?: ((doc: unknown, context?: number | import("./patient-extras.js").PatientTarget | null) => Promise<{ ok: boolean, url?: string, blob?: Blob | null, error?: string }>) | null,
 *   detectBinaryKind?: ((bytes: Uint8Array) => string) | null,
 *   getDefaultTitle?: () => string,
 *   getDefaultFileName?: () => string,
 * }} deps
 */
export function createPdfViewerTransport({
  LruCache,
  callBridge,
  onSessionLost,
  showToast,
  loadPdfLib = null,
  addAutoPrintActionToPdf = null,
  openNewTab = openUrlInNewTab,
  getAssetUrl = getExtensionAssetUrl,
  loadAttachment = null,
  detectBinaryKind = null,
  getDefaultTitle = () => "",
  getDefaultFileName = () => "",
}) {
  const pdfBlobCache = new LruCache(25, {
    onEvict: (entry) => revokeBlobUrlSafe(/** @type {CachedPdfEntry | undefined} */ (entry)?.blobUrl),
  });
  const detachedTabUrls = new LruCache(15, {
    onEvict: (url) => revokeBlobUrlSafe(/** @type {string | undefined} */ (url)),
  });
  let detachedSeq = 0;
  let printInFlight = false;

  /** @param {Blob | null} blob */
  function createDetachedTabUrl(blob) {
    if (!blob) return "";
    const url = URL.createObjectURL(blob);
    detachedSeq += 1;
    detachedTabUrls.set(detachedSeq, url);
    return url;
  }

  /** @param {Blob | null} blob */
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

  /** @param {Blob | null} blob @param {string} [fallbackUrl] */
  async function openPdfInPrintTab(blob, fallbackUrl = "") {
    const printBlob = await preparePrintPdfBlob(blob);
    const detachedUrl = createDetachedTabUrl(printBlob) || fallbackUrl;
    if (!detachedUrl) return false;
    openNewTab(detachedUrl);
    showToast("PDF abierto en pestaña nueva para imprimir (Cmd/Ctrl+P)");
    return true;
  }

  /**
   * @param {Blob | null} blob
   * @param {string} [fallbackUrl]
   * @param {{ title?: string, fileName?: string }} [meta]
   */
  function openHtmlInPrintTab(blob, fallbackUrl = "", { title = "", fileName = "" } = {}) {
    const detachedUrl = createDetachedTabUrl(blob) || fallbackUrl;
    if (!detachedUrl) return false;

    const hostBase = typeof getAssetUrl === "function" ? getAssetUrl("print.html") : "";
    if (hostBase) {
      const params = new URLSearchParams({
        src: detachedUrl,
        title: String(title || getDefaultTitle() || "Documento clínico"),
        file: String(fileName || getDefaultFileName() || "documento_eloisa.html"),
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
   * @param {{ html: string, title?: string, fileName?: string }} opts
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
   * @param {{ bytes: Uint8Array | ArrayBuffer | Blob }} opts
   */
  async function printPdfBlob({ bytes }) {
    if (printInFlight) return false;
    const blob =
      bytes instanceof Blob
        ? bytes
        : new Blob([/** @type {BlobPart} */ (bytes)], { type: "application/pdf" });
    printInFlight = true;
    try {
      return await openPdfInPrintTab(blob, "");
    } finally {
      printInFlight = false;
    }
  }

  /**
   * Prints the currently active previewed document via a real browser tab in ALL Chromium
   * browsers, avoiding Side Panel WebContents restrictions where `iframe.contentWindow.print()`
   * silently no-ops without throwing.
   * @param {{ blob: Blob | null, blobUrl: string, isHtmlReport: boolean }} activeState
   */
  async function printActiveDocument(activeState) {
    if (!activeState.blobUrl || printInFlight) return;
    if (!activeState.isHtmlReport) {
      printInFlight = true;
      try {
        await openPdfInPrintTab(activeState.blob, activeState.blobUrl);
      } finally {
        printInFlight = false;
      }
      return;
    }
    openHtmlInPrintTab(activeState.blob, activeState.blobUrl);
  }

  /**
   * Clinical attachment (kind "adjunto"): bytes when the storage service allows a
   * direct read, otherwise its signed link embedded as-is. Link-only entries are not
   * cached because the signed link expires.
   * @param {ViewerDoc} doc
   * @returns {Promise<FetchEntryResult>}
   */
  async function fetchAttachmentEntry(doc) {
    const key = `adjunto:${doc.id}`;
    if (pdfBlobCache.has(key)) {
      return { ok: true, .../** @type {CachedPdfEntry} */ (pdfBlobCache.get(key)) };
    }
    const res =
      typeof loadAttachment === "function" ? await loadAttachment(doc.source, doc.context) : null;
    if (!res || !res.ok || !res.url) {
      return { ok: false, error: (res && res.error) || "No se pudo abrir el documento adjunto." };
    }

    let media = classifyPreviewMedia(doc.fileName);
    let blob = res.blob || null;
    if (blob && typeof detectBinaryKind === "function") {
      const sniffed = detectBinaryKind(new Uint8Array(await blob.slice(0, 1024).arrayBuffer()));
      if (sniffed === "pdf") {
        media = "pdf";
        // Scanners often upload PDFs as octet-stream, which an iframe would download.
        if (blob.type !== "application/pdf") blob = new Blob([blob], { type: "application/pdf" });
      } else if (sniffed === "jpeg" || sniffed === "png") {
        media = "image";
      }
    }
    /** @type {CachedPdfEntry} */
    const entry = {
      blob,
      blobUrl: blob ? URL.createObjectURL(blob) : "",
      externalUrl: blob ? "" : res.url,
      fileName: doc.fileName || "adjunto",
      media,
    };
    if (blob) pdfBlobCache.set(key, entry);
    return { ok: true, ...entry };
  }

  /**
   * @param {ViewerDoc} doc
   * @returns {Promise<FetchEntryResult>}
   */
  async function fetchEntry(doc) {
    if (doc.kind === "adjunto") return fetchAttachmentEntry(doc);
    const key = `${doc.kind}:${doc.subkind || ""}:${doc.id}:${doc.attId || 0}`;
    if (pdfBlobCache.has(key)) {
      return { ok: true, .../** @type {CachedPdfEntry} */ (pdfBlobCache.get(key)) };
    }

    const res = await callBridge({
      action: ACTIONS.FETCH_DOCUMENT_PDF,
      doc,
    });

    if (!res || !res.ok) {
      if (Contracts.isSessionLost(res)) {
        onSessionLost(res?.error);
      }
      return {
        ok: false,
        error: (res && res.error) || "No se pudo obtener el PDF desde Eloísa.",
      };
    }

    const blob = base64ToBlob(res.base64 || "", res.mimeType);
    const blobUrl = URL.createObjectURL(blob);
    /** @type {CachedPdfEntry} */
    const entry = { blob, blobUrl, fileName: res.fileName || doc.fileName || "documento.pdf" };
    pdfBlobCache.set(key, entry);
    return { ok: true, ...entry };
  }

  /** @param {ViewerDoc} doc */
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

  /**
   * Raw bytes of an official Eloísa document, for joining several into one PDF.
   * Shares the Blob LRU with the viewer, so a document already opened is not re-fetched.
   * @param {ViewerDoc} doc
   * @returns {Promise<Uint8Array>}
   */
  async function fetchDocBytes(doc) {
    const result = await fetchEntry(doc);
    if (!result.ok) throw new Error(result.error);
    if (!result.blob) throw new Error("Solo disponible por enlace (ábrelo en una pestaña)");
    return new Uint8Array(await result.blob.arrayBuffer());
  }

  function clearCaches() {
    pdfBlobCache.clear();
    detachedTabUrls.clear();
  }

  return {
    createDetachedTabUrl,
    printHtmlString,
    printPdfBlob,
    printActiveDocument,
    fetchEntry,
    downloadDoc,
    fetchDocBytes,
    clearCaches,
  };
}
