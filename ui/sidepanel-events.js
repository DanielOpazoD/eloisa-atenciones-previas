/**
 * Side Panel list viewport/keyboard selection helpers and DOM event wiring
 * extracted from `sidepanel.js`.
 *
 * Strictly zero direct `state.*` mutations, zero direct browser API calls
 * (bridge subscriptions injected), and zero explicit `any`.
 */
import { debounce } from "./dom.js";
import { bindSplitResize, bindKeyboardShortcuts } from "./shortcuts.js";

/**
 * @import { StoreAttention } from "./store-reconcilers.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 */

/**
 * Creates viewport inspection and keyboard selection helpers bound to the rendered list.
 * @param {{
 *   attentionListEl: HTMLElement,
 *   store: SidePanelStore,
 *   listView: { ensureRendered: (id: number) => void },
 *   dataLoader: { ensureAttentionDetail: (att: StoreAttention) => unknown },
 * }} deps
 */
export function createSidePanelSelection({ attentionListEl, store, listView, dataLoader }) {
  /** @returns {number[]} */
  function getViewportAttentionIds() {
    const listRect = attentionListEl.getBoundingClientRect();
    if (!(listRect.height > 0)) return [];
    /** @type {number[]} */
    const ids = [];
    const cards = attentionListEl.querySelectorAll(".att-card[data-id]");
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      if (r.bottom >= listRect.top - 120 && r.top <= listRect.bottom + 240) {
        ids.push(Number(/** @type {HTMLElement} */ (card).dataset.id));
      }
    }
    return ids;
  }

  /** @param {number} index */
  function selectVisibleAt(index) {
    const visible = store.getVisibleAttentions();
    if (!visible.length) return;
    const clamped = Math.max(0, Math.min(visible.length - 1, index));
    const nextAtt = visible[clamped];
    if (!nextAtt) return;
    listView.ensureRendered(nextAtt.id);
    store.pinAttention(nextAtt.id);
    dataLoader.ensureAttentionDetail(nextAtt);
    const card = attentionListEl.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
    if (card) card.scrollIntoView({ block: "nearest" });
  }

  /** @param {number} delta */
  function stepSelection(delta) {
    const visible = store.getVisibleAttentions();
    if (!visible.length) return;
    const currentId = store.getDisplayedAttentionId();
    const idx = visible.findIndex((a) => a.id === currentId);
    selectVisibleAt(idx === -1 ? 0 : idx + delta);
  }

  /** @param {"start" | "end"} where */
  function jumpSelection(where) {
    const visible = store.getVisibleAttentions();
    if (!visible.length) return;
    selectVisibleAt(where === "end" ? visible.length - 1 : 0);
  }

  /** @returns {StoreAttention | null} */
  function getSelectedAttentionForShortcut() {
    const displayed = store.findAttentionById(store.getDisplayedAttentionId());
    if (displayed) return displayed;
    const visible = store.getVisibleAttentions();
    return visible[0] || null;
  }

  return {
    getViewportAttentionIds,
    selectVisibleAt,
    stepSelection,
    jumpSelection,
    getSelectedAttentionForShortcut,
  };
}

/**
 * Binds all Side Panel DOM controls, scroll/search debouncers, split resize,
 * keyboard shortcuts, and extension runtime broadcast subscriptions.
 * @param {{
 *   dom: Record<string, HTMLElement | HTMLInputElement | HTMLSelectElement | HTMLButtonElement | null>,
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   selection: ReturnType<typeof createSidePanelSelection>,
 *   listView: { appendMoreIfNearBottom: () => void, destroy: () => void },
 *   detailView: { destroy: () => void },
 *   searchBar: {
 *     setQuery: (q: string) => void,
 *     clear: () => void,
 *     bind: (opts: { onInput: () => void, onCleared: () => void }) => void,
 *   },
 *   filterBar: Pick<ReturnType<typeof import("./filter-bar.js").createFilterBar>, "bind">,
 *   hydrator: import("./filter-bar.js").FilterBarHydrator & { cancel: () => void, hydrateVisible: (n: number) => void },
 *   dataLoader: {
 *     loadMyAttentions: () => unknown,
 *     loadPatientHistory: () => unknown,
 *     ensureAttentionDetail: (att: StoreAttention) => unknown,
 *   },
 *   sessionController: {
 *     initializeConnection: () => unknown,
 *     syncActivePatientOnce: () => unknown,
 *     handleSessionBroadcast: (session: unknown) => Promise<unknown>,
 *     bindLifecycleEvents: (opts: { onPageHide: () => void }) => void,
 *   },
 *   pdfViewer: { bindEvents: () => void, isOpen: () => boolean, close: () => void },
 *   commandPalette: { isOpen: () => boolean, open: () => void, close: () => void },
 *   clinicalModals: Array<{ isOpen?: () => boolean, close?: () => void }>,
 *   patientSummaryModal: { open: (seed: StoreAttention | null | undefined) => void },
 *   patientExtras: { load: (seed: StoreAttention | null | undefined) => Promise<unknown> },
 *   openOrFocusEloisaTab: () => Promise<unknown>,
 *   subscribeSessionBroadcast: (cb: (session: unknown) => void) => void,
 *   subscribeActivePatientBroadcast: (cb: () => void) => void,
 *   onRefreshMyList: () => unknown,
 *   onOpenFullHistory: (att: StoreAttention) => unknown,
 *   onClinicalAction: (att: StoreAttention, action: string) => unknown,
 *   onToggleFollowPatient: () => void,
 *   onTogglePrivacyMode: () => void,
 *   onApplySplitRatio: () => void,
 *   onPageHideCleanup: () => void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function bindSidePanelEvents({
  dom,
  store,
  clinical,
  selection,
  listView,
  detailView,
  searchBar,
  filterBar,
  hydrator,
  dataLoader,
  sessionController,
  pdfViewer,
  commandPalette,
  clinicalModals,
  patientSummaryModal,
  patientExtras,
  openOrFocusEloisaTab,
  subscribeSessionBroadcast,
  subscribeActivePatientBroadcast,
  onRefreshMyList,
  onOpenFullHistory,
  onClinicalAction,
  onToggleFollowPatient,
  onTogglePrivacyMode,
  onApplySplitRatio,
  onPageHideCleanup,
  showToast,
}) {
  const { state } = store;

  /** @param {string} action */
  function handleKeyboardQuickAction(action) {
    if (!state.session?.loggedIn) return;
    const att = selection.getSelectedAttentionForShortcut();
    if (!att) return;
    if (action === "history") {
      if (state.mode === "patientHistory") {
        store.togglePatientHistoryView();
      } else {
        onOpenFullHistory(att);
      }
      return;
    }
    if (action === "edit-anamnesis" && !clinical.canEditAttentionAnamnesis(att, state.session)) {
      return;
    }
    onClinicalAction(att, action);
  }

  const handleActivePatientSignal = debounce(() => {
    if (state.followActivePatient || state.mode === "mine") {
      sessionController.syncActivePatientOnce();
    }
  }, 120);

  if (dom.btnFollowPatient) {
    dom.btnFollowPatient.addEventListener("click", () => onToggleFollowPatient());
  }

  dom.btnRefresh?.addEventListener("click", () => {
    if (!state.session?.loggedIn) return sessionController.initializeConnection();
    return state.mode === "patientHistory" ? dataLoader.loadPatientHistory() : onRefreshMyList();
  });

  dom.btnOpenEloisa?.addEventListener("click", () => {
    openOrFocusEloisaTab().catch(() => {});
  });

  dom.btnRetryConnect?.addEventListener("click", () => sessionController.initializeConnection());

  dom.btnFilterActivePatient?.addEventListener("click", () => {
    const ap = state.activePatientOnScreen;
    if (!ap) return;
    const q = ap.rutRaw ? clinical.formatRut(ap.rutRaw) : ap.name || "";
    searchBar.setQuery(q);
    store.setSearchQuery(q);
    const first = store.getVisibleAttentions()[0];
    if (first) {
      store.pinAttention(first.id);
      dataLoader.ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient?.addEventListener("click", () => store.dismissActivePatient());

  dom.btnBackToMine?.addEventListener("click", () => {
    hydrator.cancel();
    searchBar.clear();
    store.exitPatientHistory();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistorySummary?.addEventListener("click", () => {
    const seed =
      store.findAttentionById(store.getDisplayedAttentionId()) ||
      state.patientAttentions[0] ||
      state.patientContext;
    patientSummaryModal.open(seed);
    if (seed) patientExtras.load(seed).catch(() => {});
  });
  dom.btnHistoryTimeline?.addEventListener("click", () => store.togglePatientHistoryView());
  dom.btnHistoryOnlyMine?.addEventListener("click", () => store.togglePatientHistoryOnlyMine());

  const selectPatientRange = /** @type {HTMLSelectElement | null} */ (dom.selectPatientRange);
  selectPatientRange?.addEventListener("change", () => {
    store.setPatientHistoryRange(Number(selectPatientRange.value) || 365);
    dataLoader.loadPatientHistory();
  });

  const searchInput = /** @type {HTMLInputElement | null} */ (dom.searchInput);
  const applySearch = debounce(() => {
    store.setSearchQuery(searchInput?.value || "");
    hydrator.hydrateVisible(20);
  }, 110);

  const onListScrollHydrate = debounce(() => {
    hydrator.hydrateVisible(20);
  }, 240);
  dom.attentionList?.addEventListener(
    "scroll",
    () => {
      listView.appendMoreIfNearBottom();
      onListScrollHydrate();
    },
    { passive: true }
  );

  searchBar.bind({
    onInput: applySearch,
    onCleared: () => {
      store.setSearchQuery("");
      hydrator.hydrateVisible(20);
    },
  });

  filterBar.bind({
    hydrator,
    reloadMine: () => dataLoader.loadMyAttentions(),
    showToast,
  });

  if (dom.btnPrivacyMode) {
    dom.btnPrivacyMode.addEventListener("click", () => onTogglePrivacyMode());
  }
  pdfViewer.bindEvents();
  sessionController.bindLifecycleEvents({
    onPageHide: () => {
      onPageHideCleanup();
      listView.destroy();
      detailView.destroy();
    },
  });
  bindSplitResize({
    dom,
    onDragRatio: (/** @type {number} */ ratio) => store.setSplitRatio(ratio),
    onCommit: () => store.commitSplitRatio(),
    onWindowResize: onApplySplitRatio,
  });
  bindKeyboardShortcuts({
    dom,
    getState: () => state,
    pdfViewer,
    commandPalette,
    orderModals: clinicalModals,
    listView,
    detailView,
    onStepSelection: selection.stepSelection,
    onJumpSelection: selection.jumpSelection,
    onExpandSelected: () => {
      const att = selection.getSelectedAttentionForShortcut();
      if (att && !state.readerExpanded) store.expandAttention(att.id);
    },
    onQuickAction: handleKeyboardQuickAction,
    onExitTimeline: () => store.setPatientHistoryView("individual"),
    onCollapseReader: () => store.setReaderExpanded(false),
    onTogglePrivacyMode,
  });

  subscribeSessionBroadcast((s) => {
    sessionController.handleSessionBroadcast(s).catch(() => {});
  });

  subscribeActivePatientBroadcast(() => {
    handleActivePatientSignal();
  });
}
