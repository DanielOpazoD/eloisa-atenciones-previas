/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
import { el, debounce, copyTextToClipboard } from "./ui/dom.js";
import {
  callEloisaBridge,
  openOrFocusEloisaTab,
  loadStoredValue,
  saveStoredValue,
  subscribeSessionBroadcast,
} from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import { createListView } from "./ui/list-view.js";
import { createDetailView } from "./ui/detail-view.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { buildPrintableHtmlString } from "./ui/print-document.js";
import { createHydrator } from "./ui/hydrator.js";
import {
  setupInactivityPrivacy,
  bindSplitResize,
  bindKeyboardShortcuts,
} from "./ui/shortcuts.js";

const { ACTIONS, ERROR_CODES } = C;
const { LruCache, RequestGate } = window.EloisaReliability;

const HOVER_DELAY_MS = 160;
const INACTIVITY_PRIVACY_MS = 10 * 60 * 1000;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state, myGate, patientGate } = store;

/** @type {ReturnType<typeof setTimeout>|null} */
let hoverTimer = null;
/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;
/** @type {ReturnType<typeof setInterval>|null} */
let activePatientPollTimer = null;

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  btnHoverToggle: $("btnHoverToggle"),
  btnToggleExpand: $("btnToggleExpand"),
  expandGlyph: $("expandGlyph"),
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
  activeFiltersStrip: $("activeFiltersStrip"),
  optionsDrawer: $("optionsDrawer"),
  customDateRow: $("customDateRow"),
  inputFromDate: $("inputFromDate"),
  inputToDate: $("inputToDate"),
  btnApplyDates: $("btnApplyDates"),
  viewModeGroup: $("viewModeGroup"),
  btnViewChrono: $("btnViewChrono"),
  btnViewPatients: $("btnViewPatients"),
  btnClearFilters: $("btnClearFilters"),
  selectAttentionType: $("selectAttentionType"),
  selectIcFilter: $("selectIcFilter"),
  icHydrationHint: $("icHydrationHint"),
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
  if (toastTimer != null) clearTimeout(toastTimer);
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

const listView = createListView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onPin: handleTogglePin,
    onExpand: handleExpandAttention,
    onHover: scheduleHoverPreview,
    onLeave: cancelHoverPreview,
    onOpenDocGroup: handleListDocIconClick,
    onTogglePatientGroup: (key) => store.togglePatientGroup(key),
  },
});

function handlePrintOption(att, mode) {
  if (!att) return;
  if (mode === "current") {
    pdfViewer.openDocs(
      [
        {
          kind: "atencion",
          id: att.id,
          attId: att.id,
          label: `Atención ${att.fechaDisplay}`,
          patientName: att.patientName,
          fileName: `Atencion_${att.id}.pdf`,
        },
      ],
      0
    );
    return;
  }

  const isMedicalOnly = mode === "medical";
  const scopeLabel = isMedicalOnly
    ? "Todas las atenciones médicas"
    : "Ficha clínica completa";
  const nameSlug = C.sanitizeFilePart(att.patientName || "paciente");
  const fileName = isMedicalOnly
    ? `Atenciones_Medicas_${nameSlug}.html`
    : `Ficha_Clinica_${nameSlug}.html`;

  pdfViewer.openAsyncHtmlReport({
    title: `${scopeLabel} · ${att.patientName}`,
    loadingMessage: isMedicalOnly
      ? "Obteniendo todas las atenciones médicas del paciente desde Eloísa…"
      : "Obteniendo toda la ficha clínica del paciente desde Eloísa…",
    loadReport: async () => {
      const range = store.computeDateRange(5840);
      const res = await callEloisaBridge({
        action: ACTIONS.FETCH_PATIENT_HISTORY,
        idUsuario: att.idUsuario || state.patientContext?.idUsuario || 0,
        attentionId: att.id,
        idCita: att.idCita,
        fromDate: range.fromDate,
        toDate: range.toDate,
        abortKey: "printHistory",
      });

      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
          handleSessionLost(res.error);
        }
        return {
          ok: false,
          error:
            (res && res.error) ||
            "No se pudo obtener el historial clínico del paciente desde Eloísa.",
        };
      }

      const rawList = Array.isArray(res.attentions) ? res.attentions : [];
      const allNormalized = rawList
        .map((raw) => {
          const norm = C.normalizeAttention(raw);
          if (!norm) return null;
          if (state.detailCache.has(norm.id)) {
            const cached = state.detailCache.get(norm.id);
            return C.mergeAttentionDetail(norm, cached.detail, cached.idUsuario);
          }
          return norm;
        })
        .filter(Boolean)
        .sort((a, b) => b.fechaTs - a.fechaTs);

      const selected = isMedicalOnly
        ? allNormalized.filter((a) => C.isMedicalAttention(a))
        : allNormalized;

      if (!selected.length) {
        return {
          ok: false,
          error: isMedicalOnly
            ? "No se encontraron atenciones médicas registradas para este paciente."
            : "No se encontraron atenciones registradas en la ficha clínica.",
        };
      }

      const generatedAt = C.formatDisplayDateTime(new Date());
      const html = buildPrintableHtmlString({
        title: scopeLabel,
        subtitle: isMedicalOnly
          ? `Filtrado por atenciones médicas (${selected.length} de ${allNormalized.length} atenciones totales)`
          : `Historial clínico completo (${selected.length} atenciones registradas)`,
        patient: {
          patientName: att.patientName,
          rutFormatted: att.rutFormatted,
          ageText: att.ageText,
          sexLabel: att.sexLabel,
        },
        attentions: selected,
        clinical: C,
        nodeName: state.session?.nodeName || "Hospital Hanga Roa",
        doctorName: state.session?.doctorName || "",
        generatedAt,
      });

      return {
        ok: true,
        title: `${scopeLabel} (${selected.length}) · ${att.patientName}`,
        fileName,
        html,
      };
    },
  });
}

const detailView = createDetailView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onCopy: copyWithToast,
    onOpenHistory: openPatientFullHistory,
    onPrintOption: handlePrintOption,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onSelectFromTimeline: (att) => {
      store.selectFromTimeline(att.id);
      ensureAttentionDetail(att);
    },
  },
});

function getViewportAttentionIds() {
  const listRect = dom.attentionList.getBoundingClientRect();
  if (!(listRect.height > 0)) return [];
  const ids = [];
  const cards = dom.attentionList.querySelectorAll(".att-card[data-id]");
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    if (r.bottom >= listRect.top - 120 && r.top <= listRect.bottom + 240) {
      ids.push(Number(/** @type {HTMLElement} */ (card).dataset.id));
    }
  }
  return ids;
}

const refreshFiltersAfterHydration = debounce(() => {
  syncClinicalFilterControls();
  if (state.icFilter) {
    listView.render();
  }
}, 240);

function updateHydrationHint(progress) {
  const drawerOpen = !dom.optionsDrawer.classList.contains("hidden");
  const showHint =
    state.mode === "mine" &&
    progress &&
    progress.pending > 0 &&
    progress.active &&
    (drawerOpen || Boolean(state.icFilter));

  if (showHint) {
    dom.icHydrationHint.textContent = `Verificando IC y documentos emitidos (${progress.hydrated}/${progress.total})…`;
    dom.icHydrationHint.classList.remove("hidden");
  } else {
    dom.icHydrationHint.classList.add("hidden");
  }
}

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  getViewportAttentionIds,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    if (store.getDisplayedAttentionId() === att.id) {
      detailView.render();
    }
    refreshFiltersAfterHydration();
  },
  onProgress: updateHydrationHint,
  onSessionExpired: (msg) => handleSessionLost(msg),
  maxConcurrency: 3,
});

const inactivityPrivacy = setupInactivityPrivacy({
  isActiveSession: () => Boolean(state.session?.loggedIn),
  isPrivacyOn: () => state.privacyMode,
  inactivityMs: INACTIVITY_PRIVACY_MS,
  onActivate: () => store.setPrivacyMode(true),
});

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

function describeAttentionTypeFilter(value, facets) {
  if (!value) return "";
  if (value === "__TLM_ALL__") return "Telemedicina (todas)";
  const tele = facets.teleSpecialties.find((f) => f.value === value);
  if (tele) return tele.label;
  const exact = facets.exactTypes.find((f) => f.value === value);
  if (exact) return exact.label;
  return value.replace(/^(?:tlm|type):/, "");
}

function describeIcFilter(value, facets) {
  if (!value) return "";
  if (value === "__ANY__") return "Con IC emitida";
  const spec = facets.icSpecialties.find((f) => f.value === value);
  if (spec) return `IC: ${spec.label}`;
  return `IC: ${value.replace(/^ic:/, "")}`;
}

function syncClinicalFilterControls() {
  const facets = store.getFilterFacets();

  // Populate Tipo / Especialidad select
  const typeChildren = [el("option", { value: "", text: "Todas las atenciones" })];
  const typeValues = new Set([""]);

  if (facets.tlmTotal > 0) {
    const teleOpts = [
      el("option", {
        value: "__TLM_ALL__",
        text: `Todas Telemedicina (${facets.tlmTotal})`,
      }),
    ];
    typeValues.add("__TLM_ALL__");
    for (const item of facets.teleSpecialties) {
      typeValues.add(item.value);
      teleOpts.push(
        el("option", { value: item.value, text: `${item.label} (${item.count})` })
      );
    }
    typeChildren.push(el("optgroup", { label: "Telemedicina / TLM" }, teleOpts));
  }

  if (facets.exactTypes.length > 0) {
    const exactOpts = facets.exactTypes.map((item) => {
      typeValues.add(item.value);
      return el("option", { value: item.value, text: `${item.label} (${item.count})` });
    });
    typeChildren.push(el("optgroup", { label: "Tipo exacto de atención" }, exactOpts));
  }

  if (state.attentionTypeFilter && !typeValues.has(state.attentionTypeFilter)) {
    typeChildren.push(
      el("option", {
        value: state.attentionTypeFilter,
        text: `${describeAttentionTypeFilter(state.attentionTypeFilter, facets)} (0)`,
      })
    );
  }
  dom.selectAttentionType.replaceChildren(...typeChildren);
  dom.selectAttentionType.value = state.attentionTypeFilter;

  // Populate Interconsultas (IC) select
  const icChildren = [
    el("option", { value: "", text: "Sin filtro IC" }),
    el("option", {
      value: "__ANY__",
      text: `Con cualquier IC emitida (${facets.icTotal})`,
    }),
  ];
  const icValues = new Set(["", "__ANY__"]);

  if (facets.icSpecialties.length > 0) {
    const icOpts = facets.icSpecialties.map((item) => {
      icValues.add(item.value);
      return el("option", { value: item.value, text: `IC · ${item.label} (${item.count})` });
    });
    icChildren.push(el("optgroup", { label: "IC por especialidad" }, icOpts));
  }

  if (state.icFilter && !icValues.has(state.icFilter)) {
    icChildren.push(
      el("option", {
        value: state.icFilter,
        text: `${describeIcFilter(state.icFilter, facets)} (0)`,
      })
    );
  }
  dom.selectIcFilter.replaceChildren(...icChildren);
  dom.selectIcFilter.value = state.icFilter;

  // Active clinical filter chips below search bar
  const hasClinicalFilter = Boolean(state.attentionTypeFilter || state.icFilter);
  dom.btnClearFilters.classList.toggle("hidden", !hasClinicalFilter);

  const pills = [];
  if (state.attentionTypeFilter) {
    pills.push(
      el("button", {
        className: "active-filter-pill",
        type: "button",
        title: "Quitar filtro de tipo/especialidad",
        onClick: () => store.setAttentionTypeFilter(""),
      }, [
        el("span", { text: describeAttentionTypeFilter(state.attentionTypeFilter, facets) }),
        el("span", { className: "pill-x", text: "×" }),
      ])
    );
  }
  if (state.icFilter) {
    pills.push(
      el("button", {
        className: "active-filter-pill ic-pill",
        type: "button",
        title: "Quitar filtro de interconsultas",
        onClick: () => store.setIcFilter(""),
      }, [
        el("span", { text: describeIcFilter(state.icFilter, facets) }),
        el("span", { className: "pill-x", text: "×" }),
      ])
    );
  }
  dom.activeFiltersStrip.replaceChildren(...pills);
  dom.activeFiltersStrip.classList.toggle("hidden", pills.length === 0);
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

  dom.btnHistoryOnlyMine.setAttribute("aria-pressed", String(state.patientHistoryOnlyMine));
  const isTimeline = state.mode === "patientHistory" && state.patientHistoryView === "timeline";
  dom.btnHistoryTimeline.setAttribute("aria-pressed", String(isTimeline));

  const expandReader = state.readerExpanded || isTimeline;
  dom.workspace.classList.toggle("reader-expanded", expandReader);
  dom.btnToggleExpand.classList.toggle("hidden", isTimeline);
  dom.btnToggleExpand.setAttribute("aria-pressed", String(state.readerExpanded));
  if (dom.expandGlyph) {
    dom.expandGlyph.textContent = state.readerExpanded ? "⤡" : "⤢";
  }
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

  syncClinicalFilterControls();
  updateHydrationHint(hydrator.getHydrationProgress());

  const hasActiveFilter =
    (!isHistory && state.viewMode === "patients") ||
    Boolean(state.attentionTypeFilter) ||
    Boolean(state.icFilter) ||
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

// Reactive store subscription: UI slices stay automatically synchronized
store.subscribe((slices) => {
  if (slices.has("header")) updateHeaderUI();
  else if (slices.has("split")) applySplitRatio();

  if (slices.has("list")) listView.render();
  else if (slices.has("selection")) listView.syncSelection();

  if (slices.has("detail")) detailView.render();
  if (slices.has("prefs")) saveStoredValue(PREFS_KEY, store.serializePreferences());
});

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

function handleListDocIconClick(att, docs) {
  if (!att || !docs || !docs.length) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.pinAttention(att.id);
  ensureAttentionDetail(att);
  pdfViewer.openDocs(docs, 0);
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
    listView.updateRow(merged);
    if (store.getDisplayedAttentionId() === att.id) detailView.render();
    return;
  }

  if (state.detailInFlight.has(att.id)) {
    return state.detailInFlight.get(att.id);
  }

  store.setDetailLoadingState(att.id, { loading: true, error: "" });
  if (store.getDisplayedAttentionId() === att.id) detailView.render();

  const promise = (async () => {
    try {
      const res = await callEloisaBridge({
        action: ACTIONS.FETCH_ATTENTION_DETAIL,
        attentionId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario,
        fechaRaw: att.fechaRaw,
        skipFullHydrate: Boolean(att.docsHydrated),
      });

      const current = store.findAttentionById(att.id) || att;
      if (!res || !res.ok) {
        if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
          handleSessionLost(res.error);
          return;
        }
        store.setDetailLoadingState(current.id, {
          loading: false,
          error: (res && res.error) || "No se pudo cargar el detalle complementario.",
        });
        if (store.getDisplayedAttentionId() === current.id) detailView.render();
        return;
      }

      const merged = store.applyDetailResponse(current.id, {
        detail: res.detail,
        fullAttention: res.fullAttention,
        idUsuario: res.idUsuario || 0,
      });
      if (merged) {
        listView.updateRow(merged);
        if (store.getDisplayedAttentionId() === merged.id) detailView.render();
      }
    } catch (err) {
      store.setDetailLoadingState(att.id, {
        loading: false,
        error: String(err && err.message ? err.message : err),
      });
      if (store.getDisplayedAttentionId() === att.id) detailView.render();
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
  store.resetForLoggedOut();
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
  dom.btnRefresh.classList.add("spinning");
  store.beginLoadMyAttentions();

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
    store.setCustomDateInputs(range.fromInput, range.toInput);
    dom.inputFromDate.value = range.fromInput;
    dom.inputToDate.value = range.toInput;
  }

  try {
    const res = await callEloisaBridge({
      action: ACTIONS.FETCH_MY_ATTENTIONS,
      fromDate,
      toDate,
    });

    if (!myGate.isCurrent(reqToken)) return;

    if (!res || !res.ok) {
      if (res && res.code === ERROR_CODES.ABORTED) return;
      if (
        res &&
        (res.code === ERROR_CODES.NO_ELOISA_TAB ||
          res.code === ERROR_CODES.NOT_LOGGED_IN ||
          res.code === ERROR_CODES.SESSION_EXPIRED)
      ) {
        handleSessionLost(res.error);
        return;
      }
      store.setMyError((res && res.error) || "Error al consultar atenciones.");
      return;
    }

    showWorkspace();
    store.applyMyAttentionsResult({
      session: res.session,
      activePatient: res.activePatient,
      rawAttentions: res.attentions,
      hitCap: res.hitCap,
    });
  } catch (err) {
    if (!myGate.isCurrent(reqToken)) return;
    store.setMyError(`Error inesperado: ${err && err.message ? err.message : err}`);
  } finally {
    if (myGate.isCurrent(reqToken)) {
      dom.btnRefresh.classList.remove("spinning");
      store.finishLoadMyAttentions();
      if (state.session?.loggedIn) {
        if (state.icFilter || !dom.optionsDrawer.classList.contains("hidden")) {
          hydrator.hydrateAllRemaining();
        } else {
          hydrator.hydrateVisible(25);
        }
      }
    }
  }
}

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  dom.searchInput.value = "";
  dom.btnClearSearch.classList.add("hidden");
  store.enterPatientHistory(att);
  await loadPatientHistory();
}

async function loadPatientHistory() {
  if (!state.patientContext) return;
  const reqToken = patientGate.next();
  store.beginLoadPatientHistory();

  const range = store.computeDateRange(state.patientHistoryRangeDays || 365);

  try {
    const res = await callEloisaBridge({
      action: ACTIONS.FETCH_PATIENT_HISTORY,
      idUsuario: state.patientContext.idUsuario,
      attentionId: state.patientContext.attentionId,
      idCita: state.patientContext.idCita,
      fromDate: range.fromDate,
      toDate: range.toDate,
    });

    if (!patientGate.isCurrent(reqToken) || state.mode !== "patientHistory") return;

    if (!res || !res.ok) {
      if (res && res.code === ERROR_CODES.ABORTED) return;
      if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
        handleSessionLost(res.error);
        return;
      }
      store.setPatientError(
        (res && res.error) || "No se pudo cargar el historial del paciente."
      );
      return;
    }

    store.applyPatientHistoryResult({
      idUsuario: res.idUsuario || 0,
      rawAttentions: res.attentions,
      hitCap: res.hitCap,
    });

    const current = store.findAttentionById(state.pinnedId);
    if (current) ensureAttentionDetail(current);
  } catch (err) {
    if (!patientGate.isCurrent(reqToken)) return;
    store.setPatientError(String(err && err.message ? err.message : err));
  } finally {
    if (patientGate.isCurrent(reqToken)) {
      store.finishLoadPatientHistory();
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
    const res = await callEloisaBridge({ action: ACTIONS.GET_SESSION });
    if (!res || !res.ok || !res.session?.loggedIn) {
      handleSessionLost(
        (res && res.error) ||
          "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
      );
      return;
    }
    showWorkspace();
    store.setSession(res.session, res.activePatient || null);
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

function handleTogglePin(att) {
  if (!att) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.togglePin(att.id);
  ensureAttentionDetail(att);
}

function handleExpandAttention(att) {
  if (!att) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  store.expandAttention(att.id);
  ensureAttentionDetail(att);
}

function scheduleHoverPreview(att) {
  if (!state.hoverPreviewEnabled || state.pinnedId != null) return;
  if (hoverTimer != null) clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    if (store.setPreviewed(att.id)) {
      ensureAttentionDetail(att);
    }
  }, HOVER_DELAY_MS);
}

function cancelHoverPreview() {
  if (hoverTimer != null) clearTimeout(hoverTimer);
}

function stepSelection(delta) {
  const visible = store.getVisibleAttentions();
  if (!visible.length) return;
  const currentId = store.getDisplayedAttentionId();
  const idx = visible.findIndex((a) => a.id === currentId);
  const nextIdx = Math.max(0, Math.min(visible.length - 1, idx === -1 ? 0 : idx + delta));
  const nextAtt = visible[nextIdx];
  if (!nextAtt) return;
  listView.ensureRendered(nextAtt.id);
  store.pinAttention(nextAtt.id);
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
    const res = await callEloisaBridge({ action: ACTIONS.GET_ACTIVE_PATIENT });
    if (res && res.ok) {
      store.setActivePatient(res.activePatient || null);
    }
  } catch {
    // Non-critical background sync
  }
}

function bindEvents() {
  dom.btnHoverToggle.addEventListener("click", () => {
    const enabled = store.toggleHoverPreview();
    showToast(
      enabled
        ? "Vista previa al pasar el cursor activada"
        : "Vista previa hover desactivada (solo clic)"
    );
  });

  dom.btnPrivacy.addEventListener("click", () => {
    const isNowPrivate = store.togglePrivacyMode();
    if (!isNowPrivate) inactivityPrivacy.reset();
  });

  dom.btnDisablePrivacy.addEventListener("click", () => {
    store.setPrivacyMode(false);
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
    const q = ap.rutRaw ? C.formatRut(ap.rutRaw) : ap.name || "";
    dom.searchInput.value = q;
    dom.btnClearSearch.classList.toggle("hidden", !q);
    store.setSearchQuery(q);
    const first = store.getVisibleAttentions()[0];
    if (first) {
      store.pinAttention(first.id);
      ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient.addEventListener("click", () => store.dismissActivePatient());

  dom.btnBackToMine.addEventListener("click", () => {
    hydrator.cancel();
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    store.exitPatientHistory();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistoryTimeline.addEventListener("click", () => store.togglePatientHistoryView());
  dom.btnHistoryOnlyMine.addEventListener("click", () => store.togglePatientHistoryOnlyMine());

  dom.selectPatientRange.addEventListener("change", () => {
    store.setPatientHistoryRange(Number(dom.selectPatientRange.value) || 365);
    loadPatientHistory();
  });

  const applySearch = debounce(() => {
    store.setSearchQuery(dom.searchInput.value);
    hydrator.hydrateVisible(20);
  }, 110);

  const onListScrollHydrate = debounce(() => {
    hydrator.hydrateVisible(20);
  }, 240);
  dom.attentionList.addEventListener(
    "scroll",
    () => {
      listView.appendMoreIfNearBottom();
      onListScrollHydrate();
    },
    { passive: true }
  );

  dom.searchInput.addEventListener("input", () => {
    dom.btnClearSearch.classList.toggle("hidden", !dom.searchInput.value);
    applySearch();
  });

  dom.btnClearSearch.addEventListener("click", () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    store.setSearchQuery("");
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
    dom.customDateRow.classList.add("hidden");
    store.setDatePreset(val);
    loadMyAttentions();
  });

  dom.btnToggleOptions.addEventListener("click", () => {
    const opening = dom.optionsDrawer.classList.contains("hidden");
    dom.optionsDrawer.classList.toggle("hidden", !opening);
    dom.btnToggleOptions.setAttribute("aria-expanded", String(opening));
    if (opening && state.mode === "mine" && state.session?.loggedIn) {
      hydrator.hydrateAllRemaining();
    }
    updateHydrationHint(hydrator.getHydrationProgress());
  });

  dom.btnApplyDates.addEventListener("click", () => {
    const fromVal = dom.inputFromDate.value;
    const toVal = dom.inputToDate.value;
    if (!fromVal || !toVal) return showToast("Selecciona fecha de inicio y término");
    if (fromVal > toVal) return showToast("La fecha inicial no puede ser mayor a la final");
    dom.optionsDrawer.classList.add("hidden");
    dom.btnToggleOptions.setAttribute("aria-expanded", "false");
    store.setCustomDateRange(fromVal, toVal);
    loadMyAttentions();
  });

  dom.btnViewChrono.addEventListener("click", () => store.setViewMode("chrono"));
  dom.btnViewPatients.addEventListener("click", () => store.setViewMode("patients"));
  dom.selectAttentionType.addEventListener("change", () => {
    store.setAttentionTypeFilter(dom.selectAttentionType.value);
    hydrator.hydrateVisible(20);
  });
  dom.selectIcFilter.addEventListener("change", () => {
    const val = dom.selectIcFilter.value;
    store.setIcFilter(val);
    if (val && state.mode === "mine" && state.session?.loggedIn) {
      hydrator.hydrateAllRemaining();
    }
    updateHydrationHint(hydrator.getHydrationProgress());
  });
  dom.btnClearFilters.addEventListener("click", () => {
    store.clearClinicalFilters();
    hydrator.hydrateVisible(20);
  });
  dom.btnToggleExpand.addEventListener("click", () => store.toggleReaderExpanded());

  pdfViewer.bindEvents();
  bindSplitResize({
    dom,
    onDragRatio: (ratio) => store.setSplitRatio(ratio),
    onCommit: () => store.commitSplitRatio(),
    onWindowResize: applySplitRatio,
  });
  bindKeyboardShortcuts({
    dom,
    getState: () => state,
    pdfViewer,
    detailView,
    onStepSelection: stepSelection,
    onResetPrivacy: () => {
      store.setPrivacyMode(false);
      inactivityPrivacy.reset();
    },
    onExitTimeline: () => store.setPatientHistoryView("individual"),
    onCollapseReader: () => store.setReaderExpanded(false),
    onUnpin: () => store.unpin(),
  });

  subscribeSessionBroadcast((s) => {
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged =
        state.session &&
        (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
      if (wasLoggedOut || userChanged) {
        store.clearClinicalMemory();
        showWorkspace();
        store.setSession(s);
        inactivityPrivacy.reset();
        loadMyAttentions();
      } else {
        store.setSession(s);
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  });
}

async function boot() {
  const stored = await loadStoredValue(PREFS_KEY);
  store.applyPreferences(stored);
  bindEvents();
  updateHeaderUI();
  await initializeConnection();

  if (activePatientPollTimer != null) clearInterval(activePatientPollTimer);
  activePatientPollTimer = setInterval(syncActivePatientOnce, 8000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncActivePatientOnce();
  });
  window.addEventListener("focus", syncActivePatientOnce);
}

boot();
