/**
 * Encapsulated PDF preview, print, download, and bounded Blob LRU cache controller.
 */
import { el } from "./dom.js";

function revokeBlobUrlSafe(url) {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore already-revoked URLs
  }
}

function base64ToBlobUrl(base64, mimeType = "application/pdf") {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || "application/pdf" });
  return URL.createObjectURL(blob);
}

function triggerBlobDownload(blobUrl, fileName) {
  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = fileName || "documento_eloisa.pdf";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge,
  onSessionExpired,
  showToast,
}) {
  const pdfGate = new RequestGate();
  const pdfBlobCache = new LruCache(25, {
    onEvict: (entry) => revokeBlobUrlSafe(entry?.blobUrl),
  });
  let activePdfState = { docs: [], index: 0, blobUrl: "", fileName: "" };

  function isOpen() {
    return !dom.pdfModal.classList.contains("hidden");
  }

  function close() {
    pdfGate.invalidate();
    dom.pdfModal.classList.add("hidden");
    dom.pdfFrame.src = "about:blank";
    dom.pdfFrame.classList.add("hidden");
    dom.pdfError.classList.add("hidden");
    dom.pdfLoading.classList.add("hidden");
    activePdfState = { docs: [], index: 0, blobUrl: "", fileName: "" };
  }

  function clearCache() {
    pdfGate.invalidate();
    pdfBlobCache.clear();
    close();
  }

  async function fetchEntry(doc) {
    const key = `${doc.kind}:${doc.subkind || ""}:${doc.id}:${doc.attId || 0}`;
    if (pdfBlobCache.has(key)) {
      return { ok: true, ...pdfBlobCache.get(key) };
    }

    const res = await callBridge({
      action: "FETCH_DOCUMENT_PDF",
      doc,
    });

    if (!res || !res.ok) {
      if (res && res.code === "SESSION_EXPIRED") {
        onSessionExpired(res.error);
      }
      return {
        ok: false,
        error: (res && res.error) || "No se pudo obtener el PDF desde Eloísa.",
      };
    }

    const blobUrl = base64ToBlobUrl(res.base64, res.mimeType);
    const entry = { blobUrl, fileName: res.fileName || doc.fileName || "documento.pdf" };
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

    activePdfState = { docs, index: safeIdx, blobUrl: "", fileName: doc.fileName };
    dom.pdfModalTitle.textContent = [doc.label, doc.patientName].filter(Boolean).join(" · ");
    renderTabs();

    dom.pdfModal.classList.remove("hidden");
    dom.pdfLoading.classList.remove("hidden");
    dom.pdfError.classList.add("hidden");
    dom.pdfFrame.classList.add("hidden");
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

    activePdfState.blobUrl = result.blobUrl;
    activePdfState.fileName = result.fileName;
    dom.pdfFrame.src = result.blobUrl;
    dom.pdfFrame.classList.remove("hidden");
    dom.btnPdfPrint.disabled = false;
    dom.btnPdfDownload.disabled = false;
    dom.btnPdfNewTab.disabled = false;
  }

  function bindEvents() {
    dom.btnPdfClose.addEventListener("click", close);

    dom.btnPdfPrint.addEventListener("click", () => {
      if (!activePdfState.blobUrl) return;
      try {
        dom.pdfFrame.contentWindow.focus();
        dom.pdfFrame.contentWindow.print();
      } catch {
        chrome.tabs.create({ url: activePdfState.blobUrl }).catch(() => {
          window.open(activePdfState.blobUrl, "_blank");
        });
      }
    });

    dom.btnPdfDownload.addEventListener("click", () => {
      if (!activePdfState.blobUrl) return;
      triggerBlobDownload(activePdfState.blobUrl, activePdfState.fileName);
      showToast(`PDF descargado: ${activePdfState.fileName}`);
    });

    dom.btnPdfNewTab.addEventListener("click", () => {
      if (!activePdfState.blobUrl) return;
      chrome.tabs.create({ url: activePdfState.blobUrl }).catch(() => {
        window.open(activePdfState.blobUrl, "_blank");
      });
    });

    window.addEventListener("pagehide", clearCache);
  }

  return {
    isOpen,
    openDocs,
    downloadDoc,
    close,
    clearCache,
    bindEvents,
  };
}
