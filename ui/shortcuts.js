/**
 * Keyboard shortcuts and split-pane resize drag controller.
 * Zero direct state mutations: all updates route cleanly through callbacks/store actions.
 */

export function bindSplitResize({ dom, onDragRatio, onCommit, onWindowResize }) {
  let isDragging = false;

  dom.splitHandle.addEventListener("pointerdown", (e) => {
    isDragging = true;
    dom.splitHandle.classList.add("dragging");
    dom.splitHandle.setPointerCapture(e.pointerId);
  });

  dom.splitHandle.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    const rect = dom.workspace.getBoundingClientRect();
    const isWide = window.innerWidth >= 520;
    const ratio = isWide
      ? (e.clientX - rect.left) / Math.max(1, rect.width)
      : (e.clientY - rect.top) / Math.max(1, rect.height);
    onDragRatio(ratio);
  });

  const endDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    dom.splitHandle.classList.remove("dragging");
    onCommit();
  };

  dom.splitHandle.addEventListener("pointerup", endDrag);
  dom.splitHandle.addEventListener("pointercancel", endDrag);
  window.addEventListener("resize", onWindowResize);
}

/**
 * @param {{
 *   dom: Record<string, any>,
 *   getState: () => any,
 *   pdfViewer: any,
 *   commandPalette?: any,
 *   orderModals?: any[],
 *   listView?: any,
 *   detailView: any,
 *   onStepSelection: (delta: number) => void,
 *   onExitTimeline: () => void,
 *   onCollapseReader: () => void,
 *   onTogglePrivacyMode?: (() => void) | null,
 * }} deps
 */
export function bindKeyboardShortcuts({
  dom,
  getState,
  pdfViewer,
  commandPalette = null,
  orderModals = [],
  listView = null,
  detailView,
  onStepSelection,
  onExitTimeline,
  onCollapseReader,
  onTogglePrivacyMode = null,
}) {
  document.addEventListener("keydown", (e) => {
    const target = /** @type {HTMLElement|null} */ (e.target);
    const tag = (target && target.tagName) || "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    const anyOrderModalOpen = orderModals.some((m) => m && m.isOpen());
    const mod = Boolean(e.metaKey || e.ctrlKey) && !e.altKey;

    if (e.altKey && !e.ctrlKey && !e.metaKey && String(e.key || "").toLowerCase() === "p") {
      if (typeof onTogglePrivacyMode === "function") {
        e.preventDefault();
        onTogglePrivacyMode();
        return;
      }
    }

    if (mod && String(e.key || "").toLowerCase() === "k" && commandPalette) {
      if (!anyOrderModalOpen && !pdfViewer.isOpen()) {
        e.preventDefault();
        commandPalette.toggle();
        return;
      }
    }

    if (commandPalette && commandPalette.isOpen()) {
      if (e.key === "Escape") {
        e.preventDefault();
        commandPalette.close();
      }
      return;
    }

    if (e.key === "/" && !isTyping && !anyOrderModalOpen && !pdfViewer.isOpen()) {
      e.preventDefault();
      dom.searchInput.focus();
      dom.searchInput.select();
      return;
    }

    if (e.key === "Escape") {
      if (pdfViewer.isOpen()) {
        pdfViewer.close();
        return;
      }
      for (const modal of orderModals) {
        if (modal && modal.isOpen()) {
          modal.close();
          return;
        }
      }
      if (listView && typeof listView.closeMenus === "function" && listView.closeMenus()) {
        return;
      }
      if (detailView && detailView.closeMenus()) {
        return;
      }
      if (!dom.optionsDrawer.classList.contains("hidden")) {
        dom.optionsDrawer.classList.add("hidden");
        dom.btnToggleOptions.setAttribute("aria-expanded", "false");
        return;
      }
      const state = getState();
      if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
        onExitTimeline();
        return;
      }
      if (state.readerExpanded) {
        onCollapseReader();
        return;
      }
    }

    if (!isTyping && !anyOrderModalOpen && !pdfViewer.isOpen() && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      onStepSelection(e.key === "ArrowDown" ? 1 : -1);
    }
  });
}
