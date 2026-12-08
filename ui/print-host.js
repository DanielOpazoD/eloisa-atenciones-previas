/**
 * Full-tab print host controller (`print.html`) for HTML clinical documents
 * (Laboratory Order, Clinical Record) so Chrome, Opera, Edge, and Brave all open
 * native Print Preview cleanly outside Side Panel WebContents restrictions.
 *
 * Security & MV3 guarantees:
 *  - Accepts strictly same-origin `blob:<origin>/...` URLs via URL hash.
 *  - Clones the blob locally into this tab so closing the Side Panel never breaks printing.
 *  - Zero `innerHTML`, zero inline scripts, zero direct extension API calls.
 */

/**
 * Parses `src`, `title`, and `file` parameters from the hash fragment.
 * @param {string} hash
 */
export function parsePrintHash(hash) {
  const clean = String(hash || "").replace(/^#/, "");
  const params = new URLSearchParams(clean);
  return {
    src: String(params.get("src") || "").trim(),
    title: String(params.get("title") || "").trim(),
    fileName: String(params.get("file") || "").trim(),
  };
}

/**
 * Ensures the source URL is strictly a same-origin extension Blob URL.
 * @param {string} url
 * @param {string} origin
 */
export function isSameOriginBlobUrl(url, origin) {
  if (!url || !origin) return false;
  return url.startsWith(`blob:${origin}/`);
}

/**
 * @param {{
 *   doc?: Document | null,
 *   win?: Window | null,
 *   fetchImpl?: typeof fetch | null,
 *   urlApi?: { createObjectURL: (b: Blob) => string, revokeObjectURL: (u: string) => void } | null,
 *   printDelayMs?: number,
 * }} [opts]
 */
export async function initPrintHost({
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
  fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
  urlApi = typeof URL !== "undefined" ? URL : null,
  printDelayMs = 120,
} = {}) {
  if (!doc || !win) return { ok: false, reason: "no_dom" };
  const hostWin = win;

  const titleEl = doc.getElementById("printTitle");
  const statusEl = doc.getElementById("printStatus");
  const frameEl = /** @type {HTMLIFrameElement | null} */ (doc.getElementById("printFrame"));
  const btnPrint = /** @type {HTMLButtonElement | null} */ (doc.getElementById("btnHostPrint"));
  const btnDownload = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("btnHostDownload")
  );
  const btnClose = /** @type {HTMLButtonElement | null} */ (doc.getElementById("btnHostClose"));

  const { src, title, fileName } = parsePrintHash(win.location?.hash || "");
  const displayTitle = title || "Documento clínico";
  const downloadName = fileName || "documento_eloisa.html";

  doc.title = `${displayTitle} — Imprimir`;
  if (titleEl) titleEl.textContent = displayTitle;

  /** @param {string} msg @param {boolean} [isError] */
  const setStatus = (msg, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.classList.toggle("hidden", !msg);
    statusEl.classList.toggle("is-error", Boolean(isError));
  };

  if (btnClose) {
    btnClose.addEventListener("click", () => {
      if (typeof win.close === "function") win.close();
    });
  }

  const origin = win.location?.origin || "";
  if (!isSameOriginBlobUrl(src, origin)) {
    setStatus(
      "No se encontró un documento válido para imprimir. Vuelve a pulsar «Imprimir» desde el panel lateral.",
      true
    );
    return { ok: false, reason: "invalid_source" };
  }

  if (typeof fetchImpl !== "function" || !urlApi || !frameEl) {
    setStatus("Entorno de impresión no disponible.", true);
    return { ok: false, reason: "unavailable" };
  }

  let localBlobUrl = "";
  const cleanup = () => {
    if (localBlobUrl) {
      try {
        urlApi.revokeObjectURL(localBlobUrl);
      } catch {
        // Ignore already revoked
      }
      localBlobUrl = "";
    }
  };

  function triggerPrint() {
    try {
      const cw = frameEl?.contentWindow;
      if (cw && typeof cw.print === "function") {
        if (typeof cw.focus === "function") cw.focus();
        cw.print();
        return true;
      }
    } catch {
      // Fallback to host window
    }
    try {
      if (typeof hostWin.print === "function") {
        if (typeof hostWin.focus === "function") hostWin.focus();
        hostWin.print();
        return true;
      }
    } catch {
      // Ignore print cancellation errors
    }
    return false;
  }

  try {
    const res = await fetchImpl(src);
    if (!res || !res.ok) {
      setStatus(
        "El documento temporal expiró. Cierra esta pestaña y pulsa «Imprimir» nuevamente desde el panel lateral.",
        true
      );
      return { ok: false, reason: "fetch_failed" };
    }
    const blob = await res.blob();
    localBlobUrl = urlApi.createObjectURL(blob);

    if (btnPrint) {
      btnPrint.disabled = false;
      btnPrint.addEventListener("click", triggerPrint);
    }
    if (btnDownload) {
      btnDownload.disabled = false;
      btnDownload.addEventListener("click", () => {
        if (!localBlobUrl) return;
        const a = doc.createElement("a");
        a.href = localBlobUrl;
        a.download = downloadName;
        doc.body.appendChild(a);
        a.click();
        a.remove();
      });
    }

    win.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key || "").toLowerCase() === "p") {
        e.preventDefault();
        triggerPrint();
      }
    });
    win.addEventListener("pagehide", cleanup);

    frameEl.addEventListener(
      "load",
      () => {
        setStatus("", false);
        frameEl.classList.remove("hidden");
        if (printDelayMs > 0) {
          setTimeout(triggerPrint, printDelayMs);
        } else {
          triggerPrint();
        }
      },
      { once: true }
    );

    frameEl.src = localBlobUrl;
    return { ok: true, localBlobUrl, triggerPrint };
  } catch {
    setStatus(
      "No se pudo preparar el documento para impresión. Vuelve a pulsar «Imprimir» desde el panel lateral.",
      true
    );
    return { ok: false, reason: "exception" };
  }
}

if (typeof document !== "undefined" && document.getElementById("printFrame")) {
  initPrintHost();
}
