/**
 * Cohesive Side Panel wiring helpers extracted from `sidepanel.js`:
 *  - toast notifications & clipboard feedback
 *  - display mode toggles (privacy, theme, density) and active-patient follow wiring
 *  - zero-PHI health report builder & clipboard action
 *  - lazy Ctrl/Cmd + K command palette builder
 *  - reactive store slice subscriber, split ratio & synced preferences sync
 *  - boot sequence & periodic background account/preconsult tick
 *
 * Strictly zero direct `state.*` mutations, zero browser-extension globals,
 * and zero explicit `any`.
 */
import { debounce, copyTextToClipboard } from "./dom.js";
import { createLazyModal } from "./lazy-modal.js";
import { createCommandPalette, buildSidePanelCommands } from "./command-palette.js";
import { buildExtensionHealthReport, getDiagnosticEventsSnapshot, recordDiagnosticEvent } from "./health-status.js";
import { createFollowPatientController } from "./follow-patient.js";
import { themeToast, densityToast } from "./topbar-menu.js";

/**
 * @import { Attention, EmittedDocument } from "../lib/clinical/types.js"
 * @import { StoreAttention } from "./store-reconcilers.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {NonNullable<Parameters<typeof buildExtensionHealthReport>[0]>} HealthReportInput
 * @typedef {{ hydrated: number, total: number, pending: number, active: boolean }} HydrationProgress
 */

/**
 * Creates toast feedback and clipboard-copy helpers tied to the toast banner element.
 * @param {HTMLElement} toastEl
 */
export function createToastController(toastEl) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let toastTimer = null;

  /** @param {string} msg */
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    if (toastTimer != null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 2000);
  }

  /** @param {string} text @param {string} successMsg */
  async function copyWithToast(text, successMsg) {
    await copyTextToClipboard(text);
    showToast(successMsg);
  }

  function clearTimer() {
    if (toastTimer != null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }

  return { showToast, copyWithToast, clearTimer };
}

/**
 * Creates privacy, theme, and density toggle actions with toast feedback.
 * @param {{ store: SidePanelStore, showToast: (msg: string) => void }} deps
 */
export function createDisplayToggles({ store, showToast }) {
  function togglePrivacyMode() {
    store.togglePrivacyMode();
    showToast(
      store.state.privacyMode
        ? "Modo privacidad activado (pasa el cursor para revelar)"
        : "Modo privacidad desactivado"
    );
  }

  function cycleThemeMode() {
    showToast(themeToast(store.cycleTheme()));
  }

  function toggleDensityMode() {
    showToast(densityToast(store.toggleDensity()));
  }

  return { togglePrivacyMode, cycleThemeMode, toggleDensityMode };
}

/**
 * Creates encounter selection, expansion, document-open, Rx-text, and patient-history
 * navigation actions using lazy accessors so views can be initialized in any order.
 * @param {{
 *   store: SidePanelStore,
 *   getDataLoader: () => { ensureAttentionDetail: (att: Attention) => unknown, loadPatientHistory: () => Promise<unknown> },
 *   getHydrator: () => { cancel: () => void },
 *   getSearchBar: () => { clear: () => void },
 *   getPdfViewer: () => { openDocs: (docs: EmittedDocument[], index?: number) => unknown },
 *   getRxTextModal: () => { open: (att: Attention, docs?: EmittedDocument[]) => unknown },
 *   getPatientExtras: () => { load: (att: Attention) => Promise<unknown> },
 * }} deps
 */
export function createNavigationActions({
  store,
  getDataLoader,
  getHydrator,
  getSearchBar,
  getPdfViewer,
  getRxTextModal,
  getPatientExtras,
}) {
  /** @param {Attention} att @param {EmittedDocument[]} docs */
  function handleListDocIconClick(att, docs) {
    if (!att || !docs || !docs.length) return;
    store.pinAttention(att.id);
    getDataLoader().ensureAttentionDetail(att);
    getPdfViewer().openDocs(docs, 0);
  }

  /** @param {Attention} att @param {EmittedDocument[]} [docs] */
  function handleOpenRxText(att, docs = []) {
    if (!att) return;
    store.pinAttention(att.id);
    getDataLoader().ensureAttentionDetail(att);
    getRxTextModal().open(store.findAttentionById(att.id) || att, docs);
  }

  /** @param {Attention} att */
  async function openPatientFullHistory(att) {
    if (!att) return;
    getHydrator().cancel();
    getSearchBar().clear();
    store.enterPatientHistory(att);
    getPatientExtras().load(att).catch(() => {});
    await getDataLoader().loadPatientHistory();
  }

  /** @param {Attention} att */
  function handleSelectAttention(att) {
    if (!att) return;
    store.pinAttention(att.id);
    getDataLoader().ensureAttentionDetail(att);
  }

  /** @param {Attention} att */
  function handleExpandAttention(att) {
    if (!att) return;
    store.expandAttention(att.id);
    getDataLoader().ensureAttentionDetail(att);
  }

  return {
    handleListDocIconClick,
    handleOpenRxText,
    openPatientFullHistory,
    handleSelectAttention,
    handleExpandAttention,
  };
}

/**
 * Wires the auto-follow active patient controller and its topbar/palette toggle.
 * @param {{
 *   dom: { attentionList: HTMLElement },
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   listView: { ensureRendered: (id: number) => void },
 *   dataLoader: { ensureAttentionDetail: (att: StoreAttention) => unknown },
 *   patientExtras: { load: (att: StoreAttention) => Promise<unknown> },
 *   searchBar: { clear: () => void, lookupByRut: (rutRaw: string) => unknown },
 *   isBlockedByModal: () => boolean,
 *   openFullHistory: (att: StoreAttention) => Promise<unknown> | void,
 *   getSessionController: () => { syncActivePatientOnce: (opts?: { forceFollow?: boolean }) => unknown },
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createSidePanelFollowWiring({
  dom,
  store,
  clinical,
  listView,
  dataLoader,
  patientExtras,
  searchBar,
  isBlockedByModal,
  openFullHistory,
  getSessionController,
  showToast,
}) {
  const followPatientController = createFollowPatientController({
    store,
    clinical,
    isBlockedByModal,
    selectAttention: (att) => {
      listView.ensureRendered(att.id);
      store.pinAttention(att.id);
      dataLoader.ensureAttentionDetail(att);
      patientExtras.load(att).catch(() => {});
      const card = dom.attentionList.querySelector(`.att-card[data-id="${att.id}"]`);
      if (card) card.scrollIntoView({ block: "nearest" });
    },
    openFullHistory,
    lookupByRut: (rutRaw) => searchBar.lookupByRut(rutRaw),
    clearConflictingFilters: () => {
      searchBar.clear();
      store.setSearchQuery("", { silent: true });
      store.clearClinicalFilters();
    },
    showToast,
  });

  function toggleFollowActivePatient() {
    store.toggleFollowActivePatient();
    followPatientController.reset();
    if (store.state.followActivePatient) {
      showToast("Seguimiento automático activado");
      getSessionController().syncActivePatientOnce({ forceFollow: true });
    } else {
      showToast("Seguimiento automático pausado");
    }
  }

  return { followPatientController, toggleFollowActivePatient };
}

/**
 * Builds the zero-PHI panel health report action copied to the clinician's clipboard.
 * @param {{
 *   store: SidePanelStore,
 *   encryptedVault: { getStats: () => Promise<HealthReportInput["vaultStats"]> },
 *   modalRegistry: { getConnectionHealthSummary?: () => Promise<HealthReportInput["connections"]> },
 *   getExtensionVersion: () => string,
 *   isSyncStorageAvailable: () => boolean,
 *   getNetworkTelemetrySnapshot: () => HealthReportInput["telemetry"],
 *   copyWithToast: (text: string, msg: string) => Promise<void>,
 * }} deps
 */
export function createSidePanelHealthReporter({
  store,
  encryptedVault,
  modalRegistry,
  getExtensionVersion,
  isSyncStorageAvailable,
  getNetworkTelemetrySnapshot,
  copyWithToast,
}) {
  return async function showPanelHealthStatus() {
    const st = store.state;
    const [vaultStats, connections] = await Promise.all([
      encryptedVault.getStats(),
      modalRegistry.getConnectionHealthSummary?.().catch(() => null),
    ]);
    const openCount = Number(store.getFilterFacets().openCount || 0);
    const report = buildExtensionHealthReport({
      version: getExtensionVersion(),
      connected: Boolean(st.session?.loggedIn),
      nodeId: Number(st.session?.nodeId || 0),
      loadedCount: st.myAttentions.length,
      openCount,
      datePresetDays: st.datePresetDays,
      vaultStats,
      syncAvailable: isSyncStorageAvailable(),
      followActivePatient: st.followActivePatient,
      privacyMode: st.privacyMode,
      connections,
      telemetry: getNetworkTelemetrySnapshot(),
      diagnostics: getDiagnosticEventsSnapshot(),
    });
    await copyWithToast(report.text, report.toast);
  };
}

/**
 * Creates the lazy Side Panel command palette bound to live store state and actions.
 * @param {{
 *   dom: {
 *     commandPaletteModal: HTMLElement | null,
 *     btnBackToMine: HTMLButtonElement,
 *     searchInput: HTMLInputElement,
 *     btnToggleOptions: HTMLButtonElement,
 *     btnRefresh: HTMLButtonElement,
 *   },
 *   store: SidePanelStore,
 *   clinical: ClinicalDomainApi,
 *   modalRegistry: {
 *     openClinicalTasks: (att?: StoreAttention | null) => void,
 *     openSettingsCenter: () => void,
 *     exportDrugArsenal: () => Promise<unknown>,
 *   },
 *   patientExtras: { load: (att: StoreAttention) => Promise<unknown> },
 *   patientSummaryModal: { open: (att: StoreAttention) => void },
 *   exalabModal: { open: () => void },
 *   closeAllModals: (opts?: { except?: unknown }) => void,
 *   upcomingAgenda: { loadNext: () => unknown },
 *   preconsult: { open: (att: StoreAttention) => void },
 *   copyWithToast: (text: string, msg: string) => Promise<void>,
 *   actions: {
 *     handleClinicalAction: (att: StoreAttention, action: string) => void,
 *     handleOpenRxText: (att: StoreAttention) => void,
 *     openPatientFullHistory: (att: StoreAttention) => Promise<unknown> | void,
 *     handlePrintOption: (att: StoreAttention, mode: string) => unknown,
 *     toggleFollowActivePatient: () => void,
 *     togglePrivacyMode: () => void,
 *     cycleThemeMode: () => void,
 *     toggleDensityMode: () => void,
 *     showPanelHealthStatus: () => Promise<void>,
 *   },
 * }} deps
 */
export function createSidePanelCommandPalette({
  dom,
  store,
  clinical,
  modalRegistry,
  patientExtras,
  patientSummaryModal,
  exalabModal,
  closeAllModals,
  upcomingAgenda,
  preconsult,
  copyWithToast,
  actions,
}) {
  return createLazyModal(() =>
    createCommandPalette({
      modalEl: dom.commandPaletteModal,
      getCommands: () => {
        const st = store.state;
        const activeId = store.getDisplayedAttentionId();
        const activeAttention = activeId != null ? store.findAttentionById(activeId) : null;
        const openCount =
          st.mode === "mine" ? Number(store.getFilterFacets().openCount || 0) : 0;
        return buildSidePanelCommands({
          state: st,
          activeAttention,
          openCount,
          clinical,
          actions: {
            openSummary: (att) => {
              patientSummaryModal.open(att);
              patientExtras.load(att).catch(() => {});
            },
            clinicalAction: (att, action) => actions.handleClinicalAction(att, action),
            openExalabSession: () => {
              closeAllModals({ except: exalabModal });
              exalabModal.open();
            },
            openRxText: (att) => actions.handleOpenRxText(att),
            openFullHistory: (att) => void actions.openPatientFullHistory(att),
            printOption: (att, mode) => actions.handlePrintOption(att, mode),
            copyRut: (rutConDv) => void copyWithToast(rutConDv, `RUT copiado (${rutConDv})`),
            toggleTimeline: () => store.togglePatientHistoryView(),
            backToMine: () => dom.btnBackToMine.click(),
            toggleOpenOnly: () => store.toggleOpenOnlyFilter(),
            toggleFollowPatient: () => actions.toggleFollowActivePatient(),
            focusSearch: () => {
              dom.searchInput.focus();
              dom.searchInput.select();
            },
            togglePrivacyMode: () => actions.togglePrivacyMode(),
            cycleTheme: () => actions.cycleThemeMode(),
            toggleDensity: () => actions.toggleDensityMode(),
            toggleExpand: () => store.toggleReaderExpanded(),
            toggleFilters: () => dom.btnToggleOptions.click(),
            refresh: () => dom.btnRefresh.click(),
            loadUpcoming: () => {
              upcomingAgenda.loadNext();
            },
            preparePreconsult: (att) => preconsult.open(att),
            openClinicalTasks: (att) => modalRegistry.openClinicalTasks(att),
            openSettings: () => modalRegistry.openSettingsCenter(),
            exportDrugArsenal: () => void modalRegistry.exportDrugArsenal(),
            showHealthStatus: () => {
              actions.showPanelHealthStatus().catch(() => {});
            },
          },
        });
      },
    })
  );
}

/**
 * Coordinates reactive store slice synchronization, split layout updates,
 * preconsult draft lifecycle sweeping, patient-extras fan-out, and synced prefs.
 * @param {{
 *   dom: { listPane: HTMLElement },
 *   store: SidePanelStore,
 *   headerBar: { render: () => void, syncHistorySummaryBadge: () => void },
 *   topbarMenu: { sync: () => void },
 *   filterBar: { sync: () => unknown, updateHydrationHint: (progress: HydrationProgress | null | undefined) => void },
 *   searchBar: { syncLookup: () => void },
 *   hydrator: { getHydrationProgress: () => HydrationProgress },
 *   listView: { render: () => void, syncSelection: () => void, updateRow: (att: StoreAttention) => void },
 *   detailView: { render: (opts?: { deferIfMenuOpen?: boolean }) => void },
 *   upcomingAgenda: { renderBar: () => void },
 *   preconsult: {
 *     drafts: {
 *       isLoaded: () => boolean,
 *       isAvailable: () => boolean,
 *       forget: () => void,
 *       load: () => Promise<unknown>,
 *       count: () => number,
 *       sweep: (opts: { attentions: StoreAttention[] }) => Promise<number>,
 *       sync: () => Promise<unknown>,
 *     },
 *   },
 *   preconsultCard: { render: () => void },
 *   documentGenerator: { isOpen: () => boolean, refreshContext: () => void },
 *   exalabModal: { isOpen: () => boolean, closeIfAttentionChanged: (att: StoreAttention | null) => boolean },
 *   pdfViewer: { isOpen: () => boolean, close: () => void },
 *   patientExtras: { getKey: (att: StoreAttention) => string, load: (att: StoreAttention) => Promise<unknown> },
 *   fichaMedicoClient?: {
 *     checkReadiness: () => Promise<{ ready: boolean }>,
 *     getCachedEpisodes: (att: StoreAttention) => ReadonlyArray<unknown> | null,
 *     listPatientEpisodes: (att: StoreAttention) => Promise<{ ok: boolean, episodes?: ReadonlyArray<unknown> }>,
 *   } | null,
 *   urgenciaClient?: {
 *     checkReadiness: () => Promise<{ ready: boolean }>,
 *     getCachedEpisodes: (att: StoreAttention) => ReadonlyArray<unknown> | null,
 *     listPatientEpisodes: (att: StoreAttention) => Promise<{ ok: boolean, episodes?: ReadonlyArray<unknown> }>,
 *   } | null,
 *   patientSummaryModal: { refreshIfOpen: () => void },
 *   saveSyncedValue: (key: string, val: unknown) => Promise<unknown>,
 *   loadSyncedValue: (key: string) => Promise<unknown>,
 *   prefsKey: string,
 * }} deps
 */
export function createSidePanelReactiveSync({
  dom,
  store,
  headerBar,
  topbarMenu,
  filterBar,
  searchBar,
  hydrator,
  listView,
  detailView,
  upcomingAgenda,
  preconsult,
  preconsultCard,
  documentGenerator,
  exalabModal,
  pdfViewer,
  patientExtras,
  fichaMedicoClient = null,
  urgenciaClient = null,
  patientSummaryModal,
  saveSyncedValue,
  loadSyncedValue,
  prefsKey,
}) {
  function applySplitRatio() {
    const ratio = store.getActiveSplitRatio();
    const isWide = window.innerWidth >= 520;
    if (isWide) {
      dom.listPane.style.height = "";
      dom.listPane.style.width = `${Math.round(ratio * 100)}%`;
    } else {
      dom.listPane.style.width = "";
      dom.listPane.style.height = `${Math.round(ratio * 100)}%`;
    }
  }

  /** Paints the "header" slice: the bars above the list and the list options. */
  function updateHeaderUI() {
    headerBar.render();
    topbarMenu.sync();
    filterBar.sync();
    filterBar.updateHydrationHint(hydrator.getHydrationProgress());
    searchBar.syncLookup();
    applySplitRatio();
  }

  /**
   * Draft lifecycle on every list change: drafts leave memory with the clinical
   * session, and a draft goes once its appointment's attention is completed.
   */
  function syncPreconsultLifecycle() {
    const { drafts } = preconsult;
    const st = store.state;
    if (!st.session?.loggedIn) {
      if (drafts.isLoaded()) drafts.forget();
      return;
    }
    if (!drafts.isLoaded()) {
      if (drafts.isAvailable()) drafts.load().catch(() => {});
      return;
    }
    if (!drafts.count()) return;
    drafts
      .sweep({ attentions: st.myAttentions })
      .then((removed) => {
        if (removed) drafts.sync().catch(() => recordDiagnosticEvent("sync", "PRECONSULT_SYNC_FAILED"));
      })
      .catch(() => recordDiagnosticEvent("sync", "PRECONSULT_SWEEP_FAILED"));
  }

  /**
   * Silently preloads external portal episodes when ready so inline Hosp/DAU chips appear automatically.
   * @param {{ checkReadiness: () => Promise<{ ready: boolean }>, getCachedEpisodes: (att: StoreAttention) => ReadonlyArray<unknown> | null, listPatientEpisodes: (att: StoreAttention) => Promise<{ ok: boolean, episodes?: ReadonlyArray<unknown> }> } | null | undefined} client
   * @param {StoreAttention} att
   */
  function preloadPortalEpisodes(client, att) {
    if (!client || client.getCachedEpisodes(att)) return;
    client
      .checkReadiness()
      .then((r) => (r?.ready ? client.listPatientEpisodes(att) : null))
      .then((res) => {
        if (
          res?.ok &&
          Array.isArray(res.episodes) &&
          res.episodes.length > 0 &&
          store.getDisplayedAttentionId() === att.id
        ) {
          detailView.render({ deferIfMenuOpen: true });
        }
      })
      .catch(() => {
        recordDiagnosticEvent("preload", "PORTAL_PRELOAD_FAILED");
      });
  }

  const scheduleDisplayedPatientExtras = debounce(() => {
    if (!store.state.session?.loggedIn) return;
    const displayedId = store.getDisplayedAttentionId();
    const att = displayedId != null ? store.findAttentionById(displayedId) : null;
    if (!att) return;
    patientExtras.load(att).catch(() => {});
    preloadPortalEpisodes(fichaMedicoClient, att);
    preloadPortalEpisodes(urgenciaClient, att);
  }, 140);

  function onPatientExtrasUpdated() {
    headerBar.syncHistorySummaryBadge();
    patientSummaryModal.refreshIfOpen();
    const displayedId = store.getDisplayedAttentionId();
    if (displayedId != null) {
      const displayedAtt = store.findAttentionById(displayedId);
      if (displayedAtt) {
        const key = patientExtras.getKey(displayedAtt);
        for (const rowAtt of store.getVisibleAttentions()) {
          if (rowAtt.id === displayedId || (key && patientExtras.getKey(rowAtt) === key)) {
            listView.updateRow(rowAtt);
          }
        }
      }
      detailView.render({ deferIfMenuOpen: true });
    }
  }

  /** Preferences brought by the account from another computer take effect at once. */
  async function applySyncedPreferences() {
    const prefs = await loadSyncedValue(prefsKey);
    if (!prefs || typeof prefs !== "object") return;
    store.applyPreferences(prefs);
    updateHeaderUI();
    applySplitRatio();
  }

  function bindStoreSubscription() {
    return store.subscribe((slices) => {
      if (documentGenerator.isOpen() && (slices.has("selection") || slices.has("detail") || slices.has("header"))) {
        documentGenerator.refreshContext();
      }
      if (exalabModal.isOpen() && (slices.has("selection") || slices.has("detail"))) {
        const attention = store.findAttentionById(store.getDisplayedAttentionId());
        if (exalabModal.closeIfAttentionChanged(attention) && pdfViewer.isOpen()) pdfViewer.close();
      }
      if (slices.has("selection") || slices.has("detail")) {
        scheduleDisplayedPatientExtras();
      }
      if (slices.has("header")) updateHeaderUI();
      else if (slices.has("split")) applySplitRatio();

      if (slices.has("list")) listView.render();
      else if (slices.has("selection")) listView.syncSelection();
      if (slices.has("upcoming") || slices.has("list") || slices.has("header")) upcomingAgenda.renderBar();

      if (slices.has("detail")) detailView.render();
      if (slices.has("detail") || slices.has("selection")) preconsultCard.render();
      if (slices.has("list")) syncPreconsultLifecycle();
      if (slices.has("list") || slices.has("detail")) patientSummaryModal.refreshIfOpen();
      if (slices.has("prefs")) {
        saveSyncedValue(prefsKey, store.serializePreferences()).catch(() => {
          recordDiagnosticEvent("prefs", "SYNC_PREFS_SAVE_FAILED");
        });
      }
    });
  }

  return {
    applySplitRatio,
    updateHeaderUI,
    syncPreconsultLifecycle,
    onPatientExtrasUpdated,
    applySyncedPreferences,
    bindStoreSubscription,
  };
}

/**
 * Coordinates panel boot: synced preferences, background account & preconsult tick,
 * event bindings, silent bridge probe, and initial Eloísa connection polling.
 * @param {{
 *   store: SidePanelStore,
 *   modalRegistry: {
 *     account: { init: () => Promise<unknown>, tick: () => Promise<unknown> },
 *     bridgeStatus: { probe: (opts: { silent: boolean }) => Promise<unknown> },
 *   },
 *   preconsult: { followAccount: () => unknown, tick: () => Promise<unknown> },
 *   sessionController: {
 *     initializeConnection: () => Promise<unknown>,
 *     startPolling: (intervalMs: number) => void,
 *   },
 *   loadSyncedValue: (key: string) => Promise<unknown>,
 *   subscribeSyncedChanges: (keys: string[], cb: (key: string, value: unknown) => void) => void,
 *   prefsKey: string,
 *   updateHeaderUI: () => void,
 *   applySplitRatio: () => void,
 *   bindEvents: () => void,
 *   accountTickMs?: number,
 * }} deps
 */
export function createSidePanelBoot({
  store,
  modalRegistry,
  preconsult,
  sessionController,
  loadSyncedValue,
  subscribeSyncedChanges,
  prefsKey,
  updateHeaderUI,
  applySplitRatio,
  bindEvents,
  accountTickMs = 60000,
}) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let accountTickTimer = null;

  function stopAccountTimer() {
    if (accountTickTimer != null) {
      clearInterval(accountTickTimer);
      accountTickTimer = null;
    }
  }

  async function boot() {
    const stored = await loadSyncedValue(prefsKey);
    store.applyPreferences(stored);
    subscribeSyncedChanges([prefsKey], (_key, newPrefs) => {
      if (!newPrefs || typeof newPrefs !== "object") return;
      store.applyPreferences(newPrefs);
      updateHeaderUI();
      applySplitRatio();
    });
    // Optional account: restored and reconciled in the background, never awaited by clinical use.
    modalRegistry.account
      .init()
      .then(() => preconsult.followAccount())
      .catch(() => recordDiagnosticEvent("account", "ACCOUNT_INIT_FAILED"));
    stopAccountTimer();
    accountTickTimer = setInterval(() => {
      modalRegistry.account
        .tick()
        .then(() => preconsult.tick())
        .catch(() => recordDiagnosticEvent("account", "ACCOUNT_TICK_FAILED"));
    }, accountTickMs);
    bindEvents();
    updateHeaderUI();
    void modalRegistry.bridgeStatus.probe({ silent: true });
    await sessionController.initializeConnection();
    sessionController.startPolling(8000);
  }

  return { boot, stopAccountTimer };
}
