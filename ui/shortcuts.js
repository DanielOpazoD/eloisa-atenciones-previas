/**
 * Keyboard shortcuts, split-pane resize drag controller, and inactivity auto-privacy.
 * Zero direct state mutations: all updates route cleanly through callbacks/store actions.
 */

export function setupInactivityPrivacy({ isActiveSession, isPrivacyOn, inactivityMs, onActivate }) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  let lastTouch = 0;

  function reset() {
    if (timer != null) clearTimeout(timer);
    if (!isActiveSession() || isPrivacyOn()) return;
    timer = setTimeout(() => {
      if (isActiveSession() && !isPrivacyOn()) {
        onActivate();
      }
    }, inactivityMs);
  }

  const onActivity = () => {
    const now = Date.now();
    if (now - lastTouch < 2000) return;
    lastTouch = now;
    reset();
  };

  for (const evt of ["pointerdown", "keydown", "wheel", "mousemove"]) {
    document.addEventListener(evt, onActivity, { passive: true });
  }

  return { reset };
}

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

export function bindKeyboardShortcuts({
  dom,
  getState,
  pdfViewer,
  detailView,
  onStepSelection,
  onResetPrivacy,
  onExitTimeline,
  onCollapseReader,
  onUnpin,
}) {
  document.addEventListener("keydown", (e) => {
    const target = /** @type {HTMLElement|null} */ (e.target);
    const tag = (target && target.tagName) || "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (e.key === "/" && !isTyping) {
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
      if (detailView && detailView.closeMenus()) {
        return;
      }
      if (!dom.optionsDrawer.classList.contains("hidden")) {
        dom.optionsDrawer.classList.add("hidden");
        dom.btnToggleOptions.setAttribute("aria-expanded", "false");
        return;
      }
      const state = getState();
      if (state.privacyMode) {
        onResetPrivacy();
        return;
      }
      if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
        onExitTimeline();
        return;
      }
      if (state.readerExpanded) {
        onCollapseReader();
        return;
      }
      if (state.pinnedId != null) {
        onUnpin();
        return;
      }
    }

    if (!isTyping && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      onStepSelection(e.key === "ArrowDown" ? 1 : -1);
    }
  });
}
