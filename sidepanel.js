/**
 * Thin Side Panel orchestrator wiring store, views, PDF viewer, hydrator, and shortcuts.
 */
import * as C from "./lib/clinical/index.js";
import { debounce, copyTextToClipboard } from "./ui/dom.js";
import { callEloisaBridge, openOrFocusEloisaTab } from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import {
  renderAttentionList,
  syncListSelectionClasses,
  updateRowIndicators,
  appendMoreIfNearBottom,
  ensureAttentionRendered,
} from "./ui/list-view.js";
import { renderDetailView } from "./ui/detail-view.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { createHydrator } from "./ui/hydrator.js";
import {
  setupInactivityPrivacy,
  bindSplitResize,
  bindKeyboardShortcuts,
} from "./ui/shortcuts.js";

const { LruCache, RequestGate } = window.EloisaReliability;

const HOVER_DELAY_MS = 160;
const INACTIVITY_PRIVACY_MS = 10 * 60 * 1000;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state, myGate, patientGate } = store;

let hoverTimer = null;
let toastTimer = null;
let activePatientPollTimer = null;

const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  btnHoverToggle: $("btnHoverToggle"),
  btnPrivacy: $("btnPrivacy"),
  btnRefresh: $("btnRefresh"),

  activePatientBar: $("activePatientBar"),
  activePatientText: $("activePatientText"),
  btnFilterActivePatient: $("btnFilterActivePatient"),
  btnDismissActivePatient: $("btnDismissActivePatient"),

  patientHistoryBar: $("patientHistoryBar"),
  btnBackToMine: $("btnBackToMine"),
  drilldownPatientName: $("drilldownPatientName"),
  drilldownPatientSub: $("drilldownPatientSub"),
  btnHistoryTimeline: $("btnHistoryTimeline"),
  btnHistoryOnlyMine: $("btnHistoryOnlyMine"),
  selectPatientRange: $("selectPatientRange"),

  filtersSection: $("filtersSection"),
  searchInput: $("searchInput"),
  btnClearSearch: $("btnClearSearch"),
  selectDatePreset: $("selectDatePreset"),
  btnToggleOptions: $("btnToggleOptions"),
  filterActiveDot: $("filterActiveDot"),
  optionsDrawer: $("optionsDrawer"),
  customDateRow: $("customDateRow"),
  inputFromDate: $("inputFromDate"),
  inputToDate: $("inputToDate"),
  btnApplyDates: $("btnApplyDates"),
  viewModeGroup: $("viewModeGroup"),
  btnViewChrono: $("btnViewChrono"),
  btnViewPatients: $("btnViewPatients"),
  btnFilterAnamnesis: $("btnFilterAnamnesis"),
  resultCount: $("resultCount"),

  gateView: $("gateView"),
  gateIcon: $("gateIcon"),
  gateTitle: $("gateTitle"),
  gateMessage: $("gateMessage"),
  btnOpenEloisa: $("btnOpenEloisa"),
  btnRetryConnect: $("btnRetryConnect"),

  workspace: $("workspace"),
  listPane: $("listPane"),
  listLoading: $("listLoading"),
  listLoadingText: $("listLoadingText"),
  listCapWarning: $("listCapWarning"),
  listError: $("listError"),
  attentionList: $("attentionList"),
  splitHandle: $("splitHandle"),

  detailPane: $("detailPane"),
  detailEmpty: $("detailEmpty"),
  detailContentWrap: $("detailContentWrap"),
  readerModePill: $("readerModePill"),
  btnUnpin: $("btnUnpin"),
  btnPrevAtt: $("btnPrevAtt"),
  btnNextAtt: $("btnNextAtt"),
  btnToggleExpand: $("btnToggleExpand"),
  detailBody: $("detailBody"),

  privacyBanner: $("privacyBanner"),
  btnDisablePrivacy: $("btnDisablePrivacy"),
  toast: $("toast"),

  pdfModal: $("pdfModal"),
  pdfModalTitle: $("pdfModalTitle"),
  pdfDocTabs: $("pdfDocTabs"),
  pdfLoading: $("pdfLoading"),
  pdfError: $("pdfError"),
  pdfFrame: $("pdfFrame"),
  btnPdfPrint: $("btnPdfPrint"),
  btnPdfDownload: $("btnPdfDownload"),
  btnPdfNewTab: $("btnPdfNewTab"),
  btnPdfClose: $("btnPdfClose"),
};

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add("hidden"), 2000);
}

async function copyWithToast(text, successMsg) {
  await copyTextToClipboard(text);
  showToast(successMsg);
}

const pdfViewer = createPdfViewer({
  dom,
  LruCache,
  RequestGate,
  callBridge: callEloisaBridge,
  onSessionExpired: (msg) => handleSessionLost(msg),
  showToast,
});

function getViewportAttentionIds() {
  const listRect = dom.attentionList.getBoundingClientRect();
  if (!(listRect.height > 0)) return [];
  const ids = [];
  const cards = dom.attentionList.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    if (r.bottom >= listRect.top - 120 && r.top <= listRect.bottom + 240) {
      ids.push(Number(card.dataset.id));
    }
  }
  return ids;
}

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  getViewportAttentionIds,
  onRowUpdated: (att) => {
    updateRowIndicators(dom.attentionList, att, {
      clinical: C,
      onOpenDocGroup: handleListDocIconClick,
    });
    if (store.getDisplayedAttentionId() === att.id) {
      renderDetail();
    }
  },
  onSessionExpired: (msg) => handleSessionLost(msg),
  maxConcurrency: 3,
});

const inactivityPrivacy = setupInactivityPrivacy({
  state,
  inactivityMs: INACTIVITY_PRIVACY_MS,
  onActivate: () => updateHeaderUI(),
});

async function loadPreferences() {
  try {
    const stored = await chrome.storage.local.get(PREFS_KEY);
    store.applyPreferences(stored && stored[PREFS_KEY]);
  } catch {
    // Use defaults
  }
}

function savePreferences() {
  try {
    chrome.storage.local.set({ [PREFS_KEY]: store.serializePreferences() });
  } catch {
    // Ignore storage failures
  }
}

function showGate({ icon, title, message, showOpenBtn = true }) {
  dom.gateIcon.textContent = icon;
  dom.gateTitle.textContent = title;
  dom.gateMessage.textContent = message;
  dom.btnOpenEloisa.classList.toggle("hidden", !showOpenBtn);
  dom.gateView.classList.remove("hidden");
  dom.workspace.classList.add("hidden");
  dom.filtersSection.classList.add("hidden");
  dom.patientHistoryBar.classList.add("hidden");
  dom.activePatientBar.classList.add("hidden");
}

function showWorkspace() {
  dom.gateView.classList.add("hidden");
  dom.workspace.classList.remove("hidden");
  dom.filtersSection.classList.remove("hidden");
}

function applySplitRatio() {
  const isWide = window.innerWidth >= 520;
  if (isWide) {
    dom.listPane.style.height = "";
    dom.listPane.style.width = `${Math.round(state.splitRatio * 100)}%`;
  } else {
    dom.listPane.style.width = "";
    dom.listPane.style.height = `${Math.round(state.splitRatio * 100)}%`;
  }
}

function updateHeaderUI() {
  dom.sessionSubtitle.textContent =
    state.session && state.session.loggedIn
      ? `${state.session.doctorName} · ${state.session.nodeName}`
      : "Sin sesión activa en Eloísa";

  dom.btnHoverToggle.setAttribute("aria-pressed", String(state.hoverPreviewEnabled));
  dom.btnHoverToggle.title = state.hoverPreviewEnabled
    ? "Vista previa al pasar el cursor: ACTIVADA (clic para desactivar)"
    : "Vista previa al pasar el cursor: DESACTIVADA (clic para activar)";

  dom.btnPrivacy.setAttribute("aria-pressed", String(state.privacyMode));
  dom.app.classList.toggle("privacy-active", state.privacyMode);
  dom.privacyBanner.classList.toggle("hidden", !state.privacyMode);

  dom.btnViewChrono.classList.toggle("active", state.viewMode === "chrono");
  dom.btnViewChrono.setAttribute("aria-pressed", String(state.viewMode === "chrono"));
  dom.btnViewPatients.classList.toggle("active", state.viewMode === "patients");
  dom.btnViewPatients.setAttribute("aria-pressed", String(state.viewMode === "patients"));

  dom.btnFilterAnamnesis.setAttribute("aria-pressed", String(state.onlyWithAnamnesis));
  dom.btnHistoryOnlyMine.setAttribute("aria-pressed", String(state.patientHistoryOnlyMine));
  const isTimeline = state.mode === "patientHistory" && state.patientHistoryView === "timeline";
  dom.btnHistoryTimeline.setAttribute("aria-pressed", String(isTimeline));

  const expandReader = state.readerExpanded || isTimeline;
  dom.workspace.classList.toggle("reader-expanded", expandReader);
  dom.btnToggleExpand.classList.toggle("hidden", isTimeline);
  dom.btnToggleExpand.textContent = state.readerExpanded ? "⤡" : "⤢";
  dom.btnToggleExpand.title = state.readerExpanded
    ? "Volver a vista dividida"
    : "Ampliar visor clínico a pantalla completa";

  const ap = state.activePatientOnScreen;
  if (
    state.session?.loggedIn &&
    state.mode === "mine" &&
    ap &&
    (ap.rutRaw || ap.name) &&
    !state.activePatientDismissed
  ) {
    const label = [ap.name, ap.rutRaw ? C.formatRut(ap.rutRaw) : ""]
      .filter(Boolean)
      .join(" · ");
    dom.activePatientText.textContent = `En Eloísa: ${label}`;
    dom.activePatientText.classList.add("phi");
    dom.activePatientBar.classList.remove("hidden");
  } else {
    dom.activePatientBar.classList.add("hidden");
  }

  const isHistory = state.mode === "patientHistory";
  dom.patientHistoryBar.classList.toggle("hidden", !isHistory);
  dom.selectDatePreset.classList.toggle("hidden", isHistory);
  if (isHistory) dom.customDateRow.classList.add("hidden");
  dom.viewModeGroup.classList.toggle("hidden", isHistory);

  const hasActiveFilter =
    (!isHistory && state.viewMode === "patients") ||
    state.onlyWithAnamnesis ||
    (!isHistory && state.datePresetDays === -1);
  dom.filterActiveDot.classList.toggle("hidden", !hasActiveFilter);

  if (isHistory && state.patientContext) {
    dom.drilldownPatientName.textContent = state.patientContext.patientName;
    dom.drilldownPatientSub.textContent = [
      state.patientContext.rutFormatted ? `RUN ${state.patientContext.rutFormatted}` : "",
      state.patientContext.ageText,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  dom.selectDatePreset.value = String(state.datePresetDays);
  applySplitRatio();
}

function handleListDocIconClick(att, docs) {
  if (!att || !docs || !docs.length) return;
  clearTimeout(hoverTimer);
  state.pinnedId = att.id;
  state.previewedId = null;
  syncListSelectionClasses(dom.attentionList, state);
  renderDetail();
  ensureAttentionDetail(att);
  pdfViewer.openDocs(docs, 0);
}

function renderList() {
  renderAttentionList({
    dom,
    store,
    clinical: C,
    callbacks: {
      onPin: pinAttention,
      onExpand: expandAttention,
      onHover: scheduleHoverPreview,
      onLeave: cancelHoverPreview,
      onOpenDocGroup: handleListDocIconClick,
      onTogglePatientGroup: (key) => {
        if (state.expandedPatients.has(key)) state.expandedPatients.delete(key);
        else state.expandedPatients.add(key);
        renderList();
      },
    },
  });
}

function renderDetail() {
  renderDetailView({
    dom,
    store,
    clinical: C,
    callbacks: {
      onCopy: copyWithToast,
      onOpenHistory: openPatientFullHistory,
      onOpenDoc: (doc, actionMode) => {
        if (actionMode === "download") pdfViewer.downloadDoc(doc);
        else pdfViewer.openDocs([doc], 0);
      },
      onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
      onGoToEloisaWithRut: async (rut) => {
        await copyTextToClipboard(rut);
        await openOrFocusEloisaTab().catch(() => {});
        showToast("RUN copiado · Pestaña de Eloísa enfocada");
      },
      onSelectFromTimeline: (att) => {
        state.patientHistoryView = "individual";
        state.pinnedId = att.id;
        state.previewedId = null;
        updateHeaderUI();
        renderList();
        renderDetail();
        ensureAttentionDetail(att);
      },
    },
  });
}

async function ensureAttentionDetail(att) {
  if (
    !att ||
    !att.id ||
    (att.detailLoaded && att.docsHydrated) ||
    att.flags.esIntegracion ||
    att.flags.esVacuna
  ) {
    return;
  }

  if (state.detailCache.has(att.id) && (att.docsHydrated || state.fullAttCache.has(att.id))) {
    const merged = store.applyCachedDataToAttention(att);
    store.replaceAttention(merged);
    updateRowIndicators(dom.attentionList, merged, {
      clinical: C,
      onOpenDocGroup: handleListDocIconClick,
    });
    if (store.getDisplayedAttentionId() === att.id) renderDetail();
    return;
  }

  if (state.detailInFlight.has(att.id)) {
    return state.detailInFlight.get(att.id);
  }

  store.setDetailLoadingState(att.id, { loading: true, error: "" });
  if (store.getDisplayedAttentionId() === att.id) renderDetail();

  const promise = (async () => {
    try {
      const res = await callEloisaBridge({
        action: "FETCH_ATTENTION_DETAIL",
        attentionId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario,
        fechaRaw: att.fechaRaw,
        skipFullHydrate: Boolean(att.docsHydrated),
      });

      const current = store.findAttentionById(att.id) || att;
      if (!res || !res.ok) {
        if (res && res.code === "SESSION_EXPIRED") {
          handleSessionLost(res.error);
          return;
        }
        store.setDetailLoadingState(current.id, {
          loading: false,
          error: (res && res.error) || "No se pudo cargar el detalle complementario.",
        });
        if (store.getDisplayedAttentionId() === current.id) renderDetail();
        return;
      }

      const resolvedUid = res.idUsuario || current.idUsuario || 0;
      let merged = current;

      if (res.fullAttention) {
        merged = store.applyFullAttention(current.id, res.fullAttention, resolvedUid) || current;
      } else if (!current.docsHydrated) {
        merged = store.markDocsHydrated(current.id, resolvedUid) || current;
      }

      if (res.detail) {
        state.detailCache.set(current.id, { detail: res.detail, idUsuario: resolvedUid });
        merged = C.mergeAttentionDetail(merged, res.detail, resolvedUid);
      } else {
        merged = { ...merged, detailLoaded: true, detailLoading: false, detailError: "" };
      }

      store.replaceAttention(merged);
      updateRowIndicators(dom.attentionList, merged, {
        clinical: C,
        onOpenDocGroup: handleListDocIconClick,
      });
      if (store.getDisplayedAttentionId() === merged.id) renderDetail();
    } catch (err) {
      store.setDetailLoadingState(att.id, {
        loading: false,
        error: String(err && err.message ? err.message : err),
      });
      if (store.getDisplayedAttentionId() === att.id) renderDetail();
    } finally {
      state.detailInFlight.delete(att.id);
    }
  })();

  state.detailInFlight.set(att.id, promise);
  return promise;
}

function handleSessionLost(message) {
  hydrator.cancel();
  pdfViewer.clearCache();
  store.clearClinicalMemory();
  state.session = null;
  updateHeaderUI();
  showGate({
    icon: "🔐",
    title: "Sesión de Eloísa no activa",
    message:
      message ||
      "Inicia sesión en clinicohangaroa.eloisa.cl/main para cargar tus atenciones previas.",
    showOpenBtn: true,
  });
}

async function loadMyAttentions() {
  hydrator.cancel();
  const reqToken = myGate.next();
  state.myLoading = true;
  state.myError = "";
  dom.btnRefresh.classList.add("spinning");
  renderList();

  let fromDate;
  let toDate;
  if (state.datePresetDays === -1 && state.customFrom && state.customTo) {
    const f = C.parseInputDate(state.customFrom);
    const t = C.parseInputDate(state.customTo);
    if (f && t) {
      fromDate = C.formatRayenDateParam(f, false);
      toDate = C.formatRayenDateParam(t, true);
    }
  }
  if (!fromDate || !toDate) {
    const range = store.computeDateRange(
      state.datePresetDays >= 0 ? state.datePresetDays : 30
    );
    fromDate = range.fromDate;
    toDate = range.toDate;
    state.customFrom = range.fromInput;
    state.customTo = range.toInput;
    dom.inputFromDate.value = state.customFrom;
    dom.inputToDate.value = state.customTo;
  }

  try {
    const res = await callEloisaBridge({
      action: "FETCH_MY_ATTENTIONS",
      fromDate,
      toDate,
    });

    if (!myGate.isCurrent(reqToken)) return;

    if (!res || !res.ok) {
      if (res && res.code === "ABORTED") return;
      if (
        res &&
        (res.code === "NO_ELOISA_TAB" ||
          res.code === "NOT_LOGGED_IN" ||
          res.code === "SESSION_EXPIRED")
      ) {
        handleSessionLost(res.error);
        return;
      }
      state.myError = (res && res.error) || "Error al consultar atenciones.";
      return;
    }

    state.session = res.session;
    state.activePatientOnScreen = res.activePatient || null;
    const rawList = Array.isArray(res.attentions) ? res.attentions : [];
    state.myRawCount = rawList.length;
    state.myHitCap = Boolean(res.hitCap);

    state.myAttentions = rawList
      .map(C.normalizeAttention)
      .filter(Boolean)
      .sort((a, b) => b.fechaTs - a.fechaTs)
      .map((att) => store.applyCachedDataToAttention(att));

    showWorkspace();
    updateHeaderUI();
  } catch (err) {
    if (!myGate.isCurrent(reqToken)) return;
    state.myError = `Error inesperado: ${err && err.message ? err.message : err}`;
  } finally {
    if (myGate.isCurrent(reqToken)) {
      state.myLoading = false;
      dom.btnRefresh.classList.remove("spinning");
      if (state.session?.loggedIn) {
        renderList();
        renderDetail();
        hydrator.hydrateVisible(25);
      }
    }
  }
}

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  patientGate.invalidate();
  state.mode = "patientHistory";
  state.patientContext = {
    idUsuario: att.idUsuario || 0,
    attentionId: att.id,
    idCita: att.idCita,
    patientName: att.patientName,
    rutFormatted: att.rutFormatted,
    rutRaw: att.rutRaw,
    ageText: att.ageText,
    sexLabel: att.sexLabel,
  };
  state.patientHistoryOnlyMine = false;
  state.patientHistoryView = "individual";
  state.patientAttentions = [];
  state.patientRawCount = 0;
  state.searchQuery = "";
  dom.searchInput.value = "";
  dom.btnClearSearch.classList.add("hidden");
  state.pinnedId = att.id;
  state.previewedId = null;
  updateHeaderUI();
  await loadPatientHistory();
}

async function loadPatientHistory() {
  if (!state.patientContext) return;
  const reqToken = patientGate.next();
  state.patientLoading = true;
  state.patientError = "";
  renderList();

  const range = store.computeDateRange(state.patientHistoryRangeDays || 365);

  try {
    const res = await callEloisaBridge({
      action: "FETCH_PATIENT_HISTORY",
      idUsuario: state.patientContext.idUsuario,
      attentionId: state.patientContext.attentionId,
      idCita: state.patientContext.idCita,
      fromDate: range.fromDate,
      toDate: range.toDate,
    });

    if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") return;

    if (!res || !res.ok) {
      if (res && res.code === "ABORTED") return;
      if (res && res.code === "SESSION_EXPIRED") {
        handleSessionLost(res.error);
        return;
      }
      state.patientError =
        (res && res.error) || "No se pudo cargar el historial del paciente.";
      return;
    }

    if (res.idUsuario && state.patientContext) {
      state.patientContext.idUsuario = res.idUsuario;
    }

    const rawList = Array.isArray(res.attentions) ? res.attentions : [];
    state.patientRawCount = rawList.length;
    state.patientHitCap = Boolean(res.hitCap);

    const normalized = rawList
      .map((raw) => {
        const att = C.normalizeAttention(raw);
        if (!att) return null;
        const uid = att.idUsuario || res.idUsuario || 0;
        const hydrated = { ...att, idUsuario: uid, docsHydrated: true };

        state.fullAttCache.set(hydrated.id, { fullAttention: raw, idUsuario: uid });
        const inMine = state.myAttentions.find((a) => a.id === hydrated.id);
        if (inMine && !inMine.docsHydrated) {
          store.applyFullAttention(inMine.id, raw, uid);
        }

        if (state.detailCache.has(hydrated.id)) {
          const cached = state.detailCache.get(hydrated.id);
          return C.mergeAttentionDetail(hydrated, cached.detail, cached.idUsuario);
        }
        return hydrated;
      })
      .filter(Boolean)
      .sort((a, b) => b.fechaTs - a.fechaTs);

    state.patientAttentions = normalized;
    if (normalized.length && !normalized.some((a) => a.id === state.pinnedId)) {
      state.pinnedId = normalized[0].id;
    }

    const current = store.findAttentionById(state.pinnedId);
    if (current) ensureAttentionDetail(current);
  } catch (err) {
    if (!patientGate.isCurrent(reqToken)) return;
    state.patientError = String(err && err.message ? err.message : err);
  } finally {
    if (patientGate.isCurrent(reqToken)) {
      state.patientLoading = false;
      renderList();
      renderDetail();
    }
  }
}

async function initializeConnection() {
  showGate({
    icon: "⏳",
    title: "Conectando con Eloísa…",
    message: "Verificando sesión activa en clinicohangaroa.eloisa.cl/main.",
    showOpenBtn: false,
  });

  try {
    const res = await callEloisaBridge({ action: "GET_SESSION" });
    if (!res || !res.ok || !res.session?.loggedIn) {
      handleSessionLost(
        (res && res.error) ||
          "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
      );
      return;
    }
    state.session = res.session;
    state.activePatientOnScreen = res.activePatient || null;
    showWorkspace();
    updateHeaderUI();
    inactivityPrivacy.reset();
    await loadMyAttentions();
  } catch (err) {
    handleSessionLost(
      `No se pudo conectar con la pestaña de Eloísa (${
        err && err.message ? err.message : err
      }).`
    );
  }
}

function pinAttention(att) {
  if (!att) return;
  clearTimeout(hoverTimer);
  if (state.pinnedId === att.id) {
    state.pinnedId = null;
    state.previewedId = att.id;
  } else {
    state.pinnedId = att.id;
    state.previewedId = null;
  }
  syncListSelectionClasses(dom.attentionList, state);
  renderDetail();
  ensureAttentionDetail(att);
}

function expandAttention(att) {
  if (!att) return;
  clearTimeout(hoverTimer);
  state.pinnedId = att.id;
  state.previewedId = null;
  state.readerExpanded = true;
  updateHeaderUI();
  syncListSelectionClasses(dom.attentionList, state);
  renderDetail();
  ensureAttentionDetail(att);
}

function scheduleHoverPreview(att) {
  if (!state.hoverPreviewEnabled || state.pinnedId != null) return;
  clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (state.pinnedId != null || state.previewedId === att.id) return;
    state.previewedId = att.id;
    syncListSelectionClasses(dom.attentionList, state);
    renderDetail();
    ensureAttentionDetail(att);
  }, HOVER_DELAY_MS);
}

function cancelHoverPreview() {
  clearTimeout(hoverTimer);
}

function stepSelection(delta) {
  const visible = store.getVisibleAttentions();
  if (!visible.length) return;
  const currentId = store.getDisplayedAttentionId();
  const idx = visible.findIndex((a) => a.id === currentId);
  const nextIdx = Math.max(0, Math.min(visible.length - 1, idx === -1 ? 0 : idx + delta));
  const nextAtt = visible[nextIdx];
  if (!nextAtt) return;
  state.pinnedId = nextAtt.id;
  state.previewedId = null;
  ensureAttentionRendered(nextAtt.id);
  syncListSelectionClasses(dom.attentionList, state);
  renderDetail();
  ensureAttentionDetail(nextAtt);
  const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
  if (card) card.scrollIntoView({ block: "nearest" });
}

async function syncActivePatientOnce() {
  if (
    document.visibilityState !== "visible" ||
    !state.session?.loggedIn ||
    state.mode !== "mine"
  ) {
    return;
  }
  try {
    const res = await callEloisaBridge({ action: "GET_ACTIVE_PATIENT" });
    if (res && res.ok) {
      const prevKey = `${state.activePatientOnScreen?.rutRaw || ""}|${
        state.activePatientOnScreen?.name || ""
      }`;
      const nextAp = res.activePatient || null;
      const nextKey = `${nextAp?.rutRaw || ""}|${nextAp?.name || ""}`;
      if (nextKey !== prevKey) {
        state.activePatientOnScreen = nextAp;
        state.activePatientDismissed = false;
        updateHeaderUI();
      }
    }
  } catch {
    // Non-critical background sync
  }
}

function bindEvents() {
  dom.btnHoverToggle.addEventListener("click", () => {
    state.hoverPreviewEnabled = !state.hoverPreviewEnabled;
    if (!state.hoverPreviewEnabled && state.pinnedId == null) {
      state.previewedId = null;
      renderDetail();
    }
    savePreferences();
    updateHeaderUI();
    showToast(
      state.hoverPreviewEnabled
        ? "Vista previa al pasar el cursor activada"
        : "Vista previa hover desactivada (solo clic)"
    );
  });

  dom.btnPrivacy.addEventListener("click", () => {
    state.privacyMode = !state.privacyMode;
    updateHeaderUI();
    if (!state.privacyMode) inactivityPrivacy.reset();
  });

  dom.btnDisablePrivacy.addEventListener("click", () => {
    state.privacyMode = false;
    updateHeaderUI();
    inactivityPrivacy.reset();
  });

  dom.btnRefresh.addEventListener("click", () => {
    if (!state.session?.loggedIn) return initializeConnection();
    return state.mode === "patientHistory" ? loadPatientHistory() : loadMyAttentions();
  });

  dom.btnOpenEloisa.addEventListener("click", () => {
    openOrFocusEloisaTab().catch(() => {});
  });

  dom.btnRetryConnect.addEventListener("click", () => initializeConnection());

  dom.btnFilterActivePatient.addEventListener("click", () => {
    const ap = state.activePatientOnScreen;
    if (!ap) return;
    const q = ap.rutRaw ? C.formatRut(ap.rutRaw) : ap.name;
    state.searchQuery = q;
    dom.searchInput.value = q;
    dom.btnClearSearch.classList.toggle("hidden", !q);
    renderList();
    const first = store.getVisibleAttentions()[0];
    if (first) {
      state.pinnedId = first.id;
      state.previewedId = null;
      syncListSelectionClasses(dom.attentionList, state);
      renderDetail();
      ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient.addEventListener("click", () => {
    state.activePatientDismissed = true;
    updateHeaderUI();
  });

  dom.btnBackToMine.addEventListener("click", () => {
    patientGate.invalidate();
    hydrator.cancel();
    state.mode = "mine";
    state.patientHistoryView = "individual";
    state.patientContext = null;
    state.patientAttentions = [];
    state.searchQuery = "";
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    state.readerExpanded = false;
    updateHeaderUI();
    renderList();
    renderDetail();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistoryTimeline.addEventListener("click", () => {
    state.patientHistoryView =
      state.patientHistoryView === "timeline" ? "individual" : "timeline";
    updateHeaderUI();
    renderDetail();
  });

  dom.btnHistoryOnlyMine.addEventListener("click", () => {
    state.patientHistoryOnlyMine = !state.patientHistoryOnlyMine;
    updateHeaderUI();
    renderList();
    if (state.patientHistoryView === "timeline") renderDetail();
  });

  dom.selectPatientRange.addEventListener("change", () => {
    state.patientHistoryRangeDays = Number(dom.selectPatientRange.value) || 365;
    loadPatientHistory();
  });

  const applySearch = debounce(() => {
    renderList();
    renderDetail();
    hydrator.hydrateVisible(20);
  }, 110);

  const onListScrollHydrate = debounce(() => {
    hydrator.hydrateVisible(20);
  }, 240);
  dom.attentionList.addEventListener(
    "scroll",
    () => {
      appendMoreIfNearBottom(dom.attentionList);
      onListScrollHydrate();
    },
    { passive: true }
  );

  dom.searchInput.addEventListener("input", () => {
    state.searchQuery = dom.searchInput.value;
    dom.btnClearSearch.classList.toggle("hidden", !state.searchQuery);
    applySearch();
  });

  dom.btnClearSearch.addEventListener("click", () => {
    state.searchQuery = "";
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    renderList();
    renderDetail();
    hydrator.hydrateVisible(20);
    dom.searchInput.focus();
  });

  dom.selectDatePreset.addEventListener("change", () => {
    const val = Number(dom.selectDatePreset.value);
    if (val === -1) {
      dom.optionsDrawer.classList.remove("hidden");
      dom.btnToggleOptions.setAttribute("aria-expanded", "true");
      dom.customDateRow.classList.remove("hidden");
      return;
    }
    state.datePresetDays = val;
    dom.customDateRow.classList.add("hidden");
    savePreferences();
    updateHeaderUI();
    loadMyAttentions();
  });

  dom.btnToggleOptions.addEventListener("click", () => {
    const opening = dom.optionsDrawer.classList.contains("hidden");
    dom.optionsDrawer.classList.toggle("hidden", !opening);
    dom.btnToggleOptions.setAttribute("aria-expanded", String(opening));
  });

  dom.btnApplyDates.addEventListener("click", () => {
    const fromVal = dom.inputFromDate.value;
    const toVal = dom.inputToDate.value;
    if (!fromVal || !toVal) return showToast("Selecciona fecha de inicio y término");
    if (fromVal > toVal) return showToast("La fecha inicial no puede ser mayor a la final");
    state.datePresetDays = -1;
    state.customFrom = fromVal;
    state.customTo = toVal;
    dom.optionsDrawer.classList.add("hidden");
    dom.btnToggleOptions.setAttribute("aria-expanded", "false");
    updateHeaderUI();
    loadMyAttentions();
  });

  dom.btnViewChrono.addEventListener("click", () => {
    state.viewMode = "chrono";
    savePreferences();
    updateHeaderUI();
    renderList();
  });

  dom.btnViewPatients.addEventListener("click", () => {
    state.viewMode = "patients";
    savePreferences();
    updateHeaderUI();
    renderList();
  });

  dom.btnFilterAnamnesis.addEventListener("click", () => {
    state.onlyWithAnamnesis = !state.onlyWithAnamnesis;
    updateHeaderUI();
    renderList();
  });

  dom.btnUnpin.addEventListener("click", () => {
    state.pinnedId = null;
    syncListSelectionClasses(dom.attentionList, state);
    renderDetail();
  });

  dom.btnPrevAtt.addEventListener("click", () => stepSelection(-1));
  dom.btnNextAtt.addEventListener("click", () => stepSelection(1));

  dom.btnToggleExpand.addEventListener("click", () => {
    state.readerExpanded = !state.readerExpanded;
    updateHeaderUI();
  });

  pdfViewer.bindEvents();
  bindSplitResize({ dom, state, applySplitRatio, onCommit: savePreferences });
  bindKeyboardShortcuts({
    dom,
    state,
    pdfViewer,
    onStepSelection: stepSelection,
    onResetPrivacy: () => {
      state.privacyMode = false;
      updateHeaderUI();
      inactivityPrivacy.reset();
    },
    onExitTimeline: () => {
      state.patientHistoryView = "individual";
      updateHeaderUI();
      renderDetail();
    },
    onCollapseReader: () => {
      state.readerExpanded = false;
      updateHeaderUI();
    },
    onUnpin: () => {
      state.pinnedId = null;
      syncListSelectionClasses(dom.attentionList, state);
      renderDetail();
    },
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "ELOISA_SESSION_BROADCAST") return;
    const s = message.session;
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged =
        state.session &&
        (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
      state.session = s;
      if (wasLoggedOut || userChanged) {
        store.clearClinicalMemory();
        state.session = s;
        showWorkspace();
        updateHeaderUI();
        inactivityPrivacy.reset();
        loadMyAttentions();
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  });
}

async function boot() {
  await loadPreferences();
  bindEvents();
  updateHeaderUI();
  await initializeConnection();

  clearInterval(activePatientPollTimer);
  activePatientPollTimer = setInterval(syncActivePatientOnce, 8000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncActivePatientOnce();
  });
  window.addEventListener("focus", syncActivePatientOnce);
}

boot();
