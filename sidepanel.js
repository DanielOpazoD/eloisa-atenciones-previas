import { el, debounce, copyTextToClipboard } from "./ui/dom.js";
import { callEloisaBridge, openOrFocusEloisaTab } from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import { renderAttentionList, syncListSelectionClasses } from "./ui/list-view.js";
import { renderDetailView } from "./ui/detail-view.js";

const C = window.EloisaClinical;
const { LruCache, RequestGate } = window.EloisaReliability;

const HOVER_DELAY_MS = 160;
const INACTIVITY_PRIVACY_MS = 10 * 60 * 1000;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state, myGate, patientGate } = store;
const pdfGate = new RequestGate();
const pdfBlobCache = new Map(); // cacheKey -> { blobUrl, fileName }
let activePdfState = { docs: [], index: 0, blobUrl: "", fileName: "" };

let hoverTimer = null;
let toastTimer = null;
let activePatientPollTimer = null;
let inactivityTimer = null;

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
      onOpenDocGroup: (att, docs) => {
        if (att) {
          state.pinnedId = att.id;
          state.previewedId = null;
          syncListSelectionClasses(dom.attentionList, state);
          renderDetail();
        }
        openPdfModalWithDocs(docs, 0);
      },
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
        if (actionMode === "download") {
          downloadDocumentPdf(doc);
        } else {
          openPdfModalWithDocs([doc], 0);
        }
      },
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

function clearPdfCache() {
  pdfGate.invalidate();
  for (const entry of pdfBlobCache.values()) {
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // Ignore
    }
  }
  pdfBlobCache.clear();
  closePdfModal();
}

function closePdfModal() {
  pdfGate.invalidate();
  dom.pdfModal.classList.add("hidden");
  dom.pdfFrame.src = "about:blank";
  dom.pdfFrame.classList.add("hidden");
  dom.pdfError.classList.add("hidden");
  dom.pdfLoading.classList.add("hidden");
  activePdfState = { docs: [], index: 0, blobUrl: "", fileName: "" };
}

async function fetchPdfEntry(doc) {
  const key = `${doc.kind}:${doc.subkind || ""}:${doc.id}:${doc.attId || 0}`;
  if (pdfBlobCache.has(key)) {
    return { ok: true, ...pdfBlobCache.get(key) };
  }

  const res = await callEloisaBridge({
    action: "FETCH_DOCUMENT_PDF",
    doc,
  });

  if (!res || !res.ok) {
    if (res && res.code === "SESSION_EXPIRED") {
      handleSessionLost(res.error);
    }
    return {
      ok: false,
      error: (res && res.error) || "No se pudo obtener el PDF desde Eloísa.",
    };
  }

  const blobUrl = base64ToBlobUrl(res.base64, res.mimeType);
  const entry = { blobUrl, fileName: res.fileName || doc.fileName || "documento.pdf" };
  if (pdfBlobCache.size >= 25) {
    const oldestKey = pdfBlobCache.keys().next().value;
    const old = pdfBlobCache.get(oldestKey);
    if (old) URL.revokeObjectURL(old.blobUrl);
    pdfBlobCache.delete(oldestKey);
  }
  pdfBlobCache.set(key, entry);
  return { ok: true, ...entry };
}

async function downloadDocumentPdf(doc) {
  showToast(`Descargando ${doc.label}…`);
  const result = await fetchPdfEntry(doc);
  if (!result.ok) {
    showToast(result.error);
    return;
  }
  triggerBlobDownload(result.blobUrl, result.fileName);
  showToast(`PDF descargado: ${result.fileName}`);
}

function renderPdfDocTabs() {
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
      onClick: () => openPdfModalWithDocs(docs, i),
    })
  );
  dom.pdfDocTabs.replaceChildren(...tabs);
}

async function openPdfModalWithDocs(docs, index = 0) {
  if (!docs || !docs.length) return;
  const safeIdx = Math.max(0, Math.min(docs.length - 1, index));
  const doc = docs[safeIdx];
  const token = pdfGate.next();

  activePdfState = { docs, index: safeIdx, blobUrl: "", fileName: doc.fileName };
  dom.pdfModalTitle.textContent = [doc.label, doc.patientName].filter(Boolean).join(" · ");
  renderPdfDocTabs();

  dom.pdfModal.classList.remove("hidden");
  dom.pdfLoading.classList.remove("hidden");
  dom.pdfError.classList.add("hidden");
  dom.pdfFrame.classList.add("hidden");
  dom.btnPdfPrint.disabled = true;
  dom.btnPdfDownload.disabled = true;
  dom.btnPdfNewTab.disabled = true;

  const result = await fetchPdfEntry(doc);
  if (!pdfGate.isCurrent(token)) return;

  dom.pdfLoading.classList.add("hidden");
  if (!result.ok) {
    dom.pdfError.textContent = result.error;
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

async function ensureAttentionDetail(att) {
  if (!att || !att.id || att.detailLoaded || att.flags.esIntegracion || att.flags.esVacuna) {
    return;
  }

  if (state.detailCache.has(att.id)) {
    const cached = state.detailCache.get(att.id);
    const merged = C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
    store.replaceAttention(merged);
    if (store.getDisplayedAttentionId() === att.id) renderDetail();
    return;
  }

  if (state.detailInFlight.has(att.id)) {
    return state.detailInFlight.get(att.id);
  }

  att.detailLoading = true;
  att.detailError = "";
  if (store.getDisplayedAttentionId() === att.id) renderDetail();

  const promise = (async () => {
    try {
      const res = await callEloisaBridge({
        action: "FETCH_ATTENTION_DETAIL",
        attentionId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario,
      });

      const current = store.findAttentionById(att.id) || att;
      if (!res || !res.ok) {
        if (res && res.code === "SESSION_EXPIRED") {
          handleSessionLost(res.error);
          return;
        }
        current.detailLoading = false;
        current.detailError =
          (res && res.error) || "No se pudo cargar el detalle complementario.";
        store.replaceAttention(current);
        if (store.getDisplayedAttentionId() === current.id) renderDetail();
        return;
      }

      state.detailCache.set(current.id, {
        detail: res.detail,
        idUsuario: res.idUsuario || current.idUsuario || 0,
      });

      const prevDocCount = C.getEmittedDocuments(current).length;
      const merged = C.mergeAttentionDetail(current, res.detail, res.idUsuario || 0);
      store.replaceAttention(merged);
      if (C.getEmittedDocuments(merged).length !== prevDocCount) {
        renderList();
      }
      if (store.getDisplayedAttentionId() === merged.id) renderDetail();
    } catch (err) {
      const current = store.findAttentionById(att.id) || att;
      current.detailLoading = false;
      current.detailError = String(err && err.message ? err.message : err);
      store.replaceAttention(current);
      if (store.getDisplayedAttentionId() === current.id) renderDetail();
    } finally {
      state.detailInFlight.delete(att.id);
    }
  })();

  state.detailInFlight.set(att.id, promise);
  return promise;
}

function handleSessionLost(message) {
  clearPdfCache();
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

    const normalized = rawList
      .map(C.normalizeAttention)
      .filter(Boolean)
      .sort((a, b) => b.fechaTs - a.fechaTs);

    state.myAttentions = normalized.map((att) => {
      if (state.detailCache.has(att.id)) {
        const cached = state.detailCache.get(att.id);
        return C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
      }
      return att;
    });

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
      }
    }
  }
}

async function openPatientFullHistory(att) {
  if (!att) return;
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

    if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") {
      return;
    }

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

    const normalized = rawList
      .map(C.normalizeAttention)
      .filter(Boolean)
      .map((att) => {
        if (!att.idUsuario && res.idUsuario) att.idUsuario = res.idUsuario;
        if (state.detailCache.has(att.id)) {
          const cached = state.detailCache.get(att.id);
          return C.mergeAttentionDetail(att, cached.detail, cached.idUsuario);
        }
        return att;
      })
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
    resetInactivityTimer();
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
  syncListSelectionClasses(dom.attentionList, state);
  renderDetail();
  ensureAttentionDetail(nextAtt);
  const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
  if (card) card.scrollIntoView({ block: "nearest" });
}

function resetInactivityTimer() {
  clearTimeout(inactivityTimer);
  if (!state.session?.loggedIn || state.privacyMode) return;
  inactivityTimer = setTimeout(() => {
    if (state.session?.loggedIn && !state.privacyMode) {
      state.privacyMode = true;
      updateHeaderUI();
    }
  }, INACTIVITY_PRIVACY_MS);
}

function setupAutoPrivacy() {
  let lastTouch = 0;
  const onActivity = () => {
    const now = Date.now();
    if (now - lastTouch < 2000) return;
    lastTouch = now;
    resetInactivityTimer();
  };
  for (const evt of ["pointerdown", "keydown", "wheel", "mousemove"]) {
    document.addEventListener(evt, onActivity, { passive: true });
  }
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
    if (!state.privacyMode) resetInactivityTimer();
  });

  dom.btnDisablePrivacy.addEventListener("click", () => {
    state.privacyMode = false;
    updateHeaderUI();
    resetInactivityTimer();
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

  // Debounced live search (smooth even with 600 encounters)
  const applySearch = debounce(() => {
    renderList();
    renderDetail();
  }, 110);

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

  // Resizable divider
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
    state.splitRatio = Math.max(0.22, Math.min(0.68, ratio));
    applySplitRatio();
  });
  const endDrag = () => {
    if (!isDragging) return;
    isDragging = false;
    dom.splitHandle.classList.remove("dragging");
    savePreferences();
  };
  dom.splitHandle.addEventListener("pointerup", endDrag);
  dom.splitHandle.addEventListener("pointercancel", endDrag);

  window.addEventListener("resize", applySplitRatio);

  dom.btnPdfClose.addEventListener("click", () => closePdfModal());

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

  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

    if (e.key === "/" && !isTyping) {
      e.preventDefault();
      dom.searchInput.focus();
      dom.searchInput.select();
      return;
    }

    if (e.key === "Escape") {
      if (!dom.pdfModal.classList.contains("hidden")) {
        closePdfModal();
        return;
      }
      if (!dom.optionsDrawer.classList.contains("hidden")) {
        dom.optionsDrawer.classList.add("hidden");
        dom.btnToggleOptions.setAttribute("aria-expanded", "false");
        return;
      }
      if (state.privacyMode) {
        state.privacyMode = false;
        updateHeaderUI();
        resetInactivityTimer();
        return;
      }
      if (state.mode === "patientHistory" && state.patientHistoryView === "timeline") {
        state.patientHistoryView = "individual";
        updateHeaderUI();
        renderDetail();
        return;
      }
      if (state.readerExpanded) {
        state.readerExpanded = false;
        updateHeaderUI();
        return;
      }
      if (state.pinnedId != null) {
        state.pinnedId = null;
        syncListSelectionClasses(dom.attentionList, state);
        renderDetail();
        return;
      }
    }

    if (!isTyping && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      stepSelection(e.key === "ArrowDown" ? 1 : -1);
    }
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
        resetInactivityTimer();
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
  setupAutoPrivacy();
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
