/**
 * Keyboard shortcuts and split-pane resize drag controller.
 * Zero direct state mutations: all updates route cleanly through callbacks/store actions.
 */

/**
 * @typedef {Record<string, HTMLElement | HTMLInputElement | HTMLSelectElement | HTMLButtonElement | null>} ShortcutsDomMap
 * @typedef {{ isOpen?: () => boolean, close?: () => void }} CloseableModalLike
 */

/**
 * @param {{
 *   dom: ShortcutsDomMap,
 *   onDragRatio: (ratio: number) => void,
 *   onCommit: () => void,
 *   onWindowResize: () => void,
 * }} deps
 */
export function bindSplitResize({ dom, onDragRatio, onCommit, onWindowResize }) {
  const splitHandle = /** @type {HTMLElement | null} */ (dom.splitHandle);
  const workspace = /** @type {HTMLElement | null} */ (dom.workspace);
  if (!splitHandle || !workspace) return;
  let isDragging = false;

  splitHandle.addEventListener("pointerdown", (e) => {
    isDragging = true;
    splitHandle.classList.add("dragging");
    splitHandle.setPointerCapture(e.pointerId);
  });

  splitHandle.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    const rect = workspace.getBoundingClientRect();
    const isWide = window.innerWidth >= 520;
    const ratio = isWide
      ? (e.clientX - rect.left) / Math.max(1, rect.width)
      : (e.clientY - rect.top) / Math.max(1, rect.height);
    onDragRatio(ratio);
  });

  const endDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    splitHandle.classList.remove("dragging");
    onCommit();
  };

  splitHandle.addEventListener("pointerup", endDrag);
  splitHandle.addEventListener("pointercancel", endDrag);
  window.addEventListener("resize", onWindowResize);
}

/**
 * @param {{
 *   dom: ShortcutsDomMap,
 *   getState: () => { mode?: string, patientHistoryView?: string, readerExpanded?: boolean },
 *   pdfViewer: { isOpen: () => boolean, close: () => void, handleKeydown?: (e: KeyboardEvent) => boolean },
 *   commandPalette?: { isOpen: () => boolean, close: () => void, toggle?: () => void } | null,
 *   orderModals?: Array<CloseableModalLike | null | undefined>,
 *   listView?: { closeMenus?: () => boolean, destroy?: () => void } | null,
 *   detailView?: { closeMenus?: () => boolean, destroy?: () => void } | null,
 *   onStepSelection: (delta: number) => void,
 *   onJumpSelection?: ((where: "start" | "end") => void) | null,
 *   onExpandSelected?: (() => void) | null,
 *   onQuickAction?: ((action: "history" | "syslab" | "mmrad" | "edit-anamnesis") => void) | null,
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
  onJumpSelection = null,
  onExpandSelected = null,
  onQuickAction = null,
  onExitTimeline,
  onCollapseReader,
  onTogglePrivacyMode = null,
}) {
  document.addEventListener("keydown", (e) => {
    const target = /** @type {HTMLElement|null} */ (e.target);
    const tag = (target && target.tagName) || "";
    const isContentEditable = Boolean(
      target?.isContentEditable ||
        (typeof target?.closest === "function" && target.closest('[contenteditable="true"]'))
    );
    const isTyping =
      tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || isContentEditable;
    const anyOrderModalOpen = orderModals.some(
      (m) => Boolean(m && typeof m.isOpen === "function" && m.isOpen())
    );
    const mod = Boolean(e.metaKey || e.ctrlKey) && !e.altKey;

    if (pdfViewer.isOpen() && typeof pdfViewer.handleKeydown === "function") {
      if (pdfViewer.handleKeydown(e)) return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && String(e.key || "").toLowerCase() === "p") {
      if (typeof onTogglePrivacyMode === "function") {
        e.preventDefault();
        onTogglePrivacyMode();
        return;
      }
    }

    if (mod && String(e.key || "").toLowerCase() === "k" && commandPalette) {
      if (!anyOrderModalOpen && !pdfViewer.isOpen() && typeof commandPalette.toggle === "function") {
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
      const searchInput = /** @type {HTMLInputElement | null} */ (dom.searchInput);
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      return;
    }

    if (e.key === "Escape") {
      if (pdfViewer.isOpen()) {
        pdfViewer.close();
        return;
      }
      for (const modal of orderModals) {
        if (modal && typeof modal.isOpen === "function" && modal.isOpen()) {
          modal.close?.();
          return;
        }
      }
      if (listView && typeof listView.closeMenus === "function" && listView.closeMenus()) {
        return;
      }
      if (detailView && typeof detailView.closeMenus === "function" && detailView.closeMenus()) {
        return;
      }
      if (dom.optionsDrawer && !dom.optionsDrawer.classList.contains("hidden")) {
        dom.optionsDrawer.classList.add("hidden");
        dom.btnToggleOptions?.setAttribute("aria-expanded", "false");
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

    if (isTyping || anyOrderModalOpen || pdfViewer.isOpen() || mod || e.altKey) return;

    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      onStepSelection(e.key === "ArrowDown" ? 1 : -1);
      return;
    }

    if ((e.key === "Home" || e.key === "End") && typeof onJumpSelection === "function") {
      e.preventDefault();
      onJumpSelection(e.key === "Home" ? "start" : "end");
      return;
    }

    const isInteractiveTarget = tag === "BUTTON" || tag === "A" || tag === "SUMMARY";
    if (e.key === "Enter" && !isInteractiveTarget && typeof onExpandSelected === "function") {
      e.preventDefault();
      onExpandSelected();
      return;
    }

    if (typeof onQuickAction === "function" && !e.shiftKey) {
      const k = String(e.key || "").toLowerCase();
      if (k === "h") {
        e.preventDefault();
        onQuickAction("history");
      } else if (k === "l") {
        e.preventDefault();
        onQuickAction("syslab");
      } else if (k === "m") {
        e.preventDefault();
        onQuickAction("mmrad");
      } else if (k === "e") {
        e.preventDefault();
        onQuickAction("edit-anamnesis");
      }
    }
  });
}
