/**
 * Thin reactive Side Panel orchestrator.
 * All state flows through `store.*` actions -> reactive dirty-slice renders,
 * and all browser extension APIs flow through `ui/bridge.js`.
 */
import * as C from "./lib/clinical/index.js";
import { el, debounce, copyTextToClipboard, svgIcon } from "./ui/dom.js";
import {
  callEloisaBridge,
  openOrFocusEloisaTab,
  openUrlInNewTab,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSyncedValue,
  saveSyncedValue,
  subscribeSyncedChanges,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  clearSessionStorage,
  hasAiHostPermission,
  requestAiHostPermission,
  callAiCompletion,
  testAiConnection,
  subscribeSessionBroadcast,
  subscribeActivePatientBroadcast,
  getExtensionAssetUrl,
  loadPdfLib,
  loadHhrLogoDataUrl,
} from "./ui/bridge.js";
import { createStore, PREFS_KEY } from "./ui/store.js";
import { createListView } from "./ui/list-view.js";
import { createDetailView } from "./ui/detail-view.js";
import { createFilterBar } from "./ui/filter-bar.js";
import { createPdfViewer } from "./ui/pdf-viewer.js";
import { createLabOrderModal } from "./ui/lab-order-modal.js";
import { createImagingOrderModal } from "./ui/imaging-order-modal.js";
import { createAiAssistantModal } from "./ui/ai-assistant-modal.js";
import { createAnamnesisEditorModal } from "./ui/anamnesis-editor-modal.js";
import { createPrintController } from "./ui/print-document.js";
import { createSessionCache } from "./ui/session-cache.js";
import { createEncryptedVault } from "./ui/encrypted-vault.js";
import { createHydrator } from "./ui/hydrator.js";
import { createDataLoader } from "./ui/data-loader.js";
import { createCommandPalette } from "./ui/command-palette.js";
import { createRxTextModal } from "./ui/rx-text-modal.js";
import { createPatientSummaryModal } from "./ui/patient-summary-modal.js";
import { createFollowPatientController } from "./ui/follow-patient.js";
import { bindSplitResize, bindKeyboardShortcuts } from "./ui/shortcuts.js";

const { ACTIONS, ERROR_CODES } = C;
const { LruCache, RequestGate } = window.EloisaReliability;

const store = createStore({ LruCache, RequestGate, clinical: C });
const { state } = store;

const sessionCache = createSessionCache({
  load: loadSessionValue,
  save: saveSessionValue,
  clear: clearSessionStorage,
  clinical: C,
});

let isConnecting = false;
let privacyModeEnabled = false;

/** @type {ReturnType<typeof setTimeout>|null} */
let toastTimer = null;
/** @type {ReturnType<typeof setInterval>|null} */
let activePatientPollTimer = null;

/** @param {string} id @returns {any} */
const $ = (id) => document.getElementById(id);

const dom = {
  app: $("app"),
  sessionSubtitle: $("sessionSubtitle"),
  btnFollowPatient: $("btnFollowPatient"),
  btnPrivacyMode: $("btnPrivacyMode"),
  btnToggleExpand: $("btnToggleExpand"),
  expandGlyph: $("expandGlyph"),
  btnRefresh: $("btnRefresh"),

  activePatientBar: $("activePatientBar"),
  activePatientText: $("activePatientText"),
  btnFilterActivePatient: $("btnFilterActivePatient"),
  btnDismissActivePatient: $("btnDismissActivePatient"),

  patientHistoryBar: $("patientHistoryBar"),
  btnBackToMine: $("btnBackToMine"),
  drilldownPatientName: $("drilldownPatientName"),
  drilldownPatientSub: $("drilldownPatientSub"),
  btnHistorySummary: $("btnHistorySummary"),
  btnHistoryTimeline: $("btnHistoryTimeline"),
  btnHistoryOnlyMine: $("btnHistoryOnlyMine"),
  selectPatientRange: $("selectPatientRange"),

  filtersSection: $("filtersSection"),
  searchInput: $("searchInput"),
  btnClearSearch: $("btnClearSearch"),
  rutLookupBar: $("rutLookupBar"),
  btnLookupByRut: $("btnLookupByRut"),
  rutLookupLabel: $("rutLookupLabel"),
  rutLookupHint: $("rutLookupHint"),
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
  selectStatusFilter: $("selectStatusFilter"),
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

  toast: $("toast"),

  labOrderModal: $("labOrderModal"),
  imagingOrderModal: $("imagingOrderModal"),
  aiAssistantModal: $("aiAssistantModal"),
  anamnesisEditorModal: $("anamnesisEditorModal"),
  commandPaletteModal: $("commandPaletteModal"),
  rxTextModal: $("rxTextModal"),
  patientSummaryModal: $("patientSummaryModal"),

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

function syncPrivacyModeUI() {
  if (dom.app) dom.app.classList.toggle("is-privacy-mode", privacyModeEnabled);
  if (!dom.btnPrivacyMode) return;
  dom.btnPrivacyMode.setAttribute("aria-pressed", String(privacyModeEnabled));
  dom.btnPrivacyMode.title = privacyModeEnabled
    ? "Desactivar modo privacidad (Alt+P)"
    : "Modo privacidad: difuminar nombre y RUT (Alt+P)";
  dom.btnPrivacyMode.replaceChildren(svgIcon(privacyModeEnabled ? "eyeOff" : "eye", 12));
}

function togglePrivacyMode() {
  privacyModeEnabled = !privacyModeEnabled;
  syncPrivacyModeUI();
  showToast(
    privacyModeEnabled
      ? "Modo privacidad activado (pasa el cursor para revelar)"
      : "Modo privacidad desactivado"
  );
}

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
  loadPdfLib,
  addAutoPrintActionToPdf: C.addAutoPrintActionToPdf,
  getAssetUrl: getExtensionAssetUrl,
});

const patientExtrasCache = new LruCache(40);
/** @type {Map<string, Promise<any>>} */
const patientExtrasInFlight = new Map();
let patientExtrasEpoch = 0;

function clearPatientExtrasState() {
  patientExtrasEpoch += 1;
  patientExtrasCache.clear();
  patientExtrasInFlight.clear();
}

function getPatientExtrasKey(att) {
  if (!att) return "";
  if (Number(att.idUsuario) > 0) return `U:${Number(att.idUsuario)}`;
  if (att.rutRaw) return `R:${att.rutRaw}`;
  if (Number(att.id) > 0) return `A:${Number(att.id)}`;
  return "";
}

function getCachedPatientExtras(att) {
  if (!att) return null;
  if (Number(att.idUsuario) > 0 && patientExtrasCache.has(`U:${Number(att.idUsuario)}`)) {
    return patientExtrasCache.get(`U:${Number(att.idUsuario)}`);
  }
  if (att.rutRaw && patientExtrasCache.has(`R:${att.rutRaw}`)) {
    return patientExtrasCache.get(`R:${att.rutRaw}`);
  }
  if (Number(att.id) > 0 && patientExtrasCache.has(`A:${Number(att.id)}`)) {
    return patientExtrasCache.get(`A:${Number(att.id)}`);
  }
  return null;
}

async function loadPatientExtras(att) {
  if (!att || !state.session?.loggedIn) return null;
  const cached = getCachedPatientExtras(att);
  if (cached) return cached;

  const key = getPatientExtrasKey(att);
  if (!key) return null;
  if (patientExtrasInFlight.has(key)) return patientExtrasInFlight.get(key);

  const epoch = patientExtrasEpoch;
  const req = (async () => {
    try {
      const res = await callEloisaBridge({
        action: ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS,
        idUsuario: Number(att.idUsuario || 0),
        attentionId: Number(att.id) > 0 ? Number(att.id) : 0,
        idCita: Number(att.idCita || 0),
        rutRaw: att.rutRaw || "",
      });
      if (epoch !== patientExtrasEpoch) return null;
      if (!res || !res.ok) {
        if (res?.code === ERROR_CODES.SESSION_EXPIRED) {
          handleSessionLost(res.error);
        }
        return null;
      }
      const entry = {
        idUsuario: Number(res.idUsuario || att.idUsuario || 0),
        profile: C.normalizePatientProfile(res.userAps),
        attachments: C.normalizePatientAttachments(res.attachments),
        farmacosEnUso: C.normalizeFarmacosEnUso(res.farmacosEnUso),
      };
      if (entry.idUsuario > 0) patientExtrasCache.set(`U:${entry.idUsuario}`, entry);
      if (att.rutRaw) patientExtrasCache.set(`R:${att.rutRaw}`, entry);
      if (Number(att.id) > 0) patientExtrasCache.set(`A:${Number(att.id)}`, entry);
      syncHistorySummaryBadge();
      patientSummaryModal.refreshIfOpen();
      return entry;
    } catch {
      return null;
    } finally {
      if (epoch === patientExtrasEpoch) {
        patientExtrasInFlight.delete(key);
        patientSummaryModal.refreshIfOpen();
      }
    }
  })();

  patientExtrasInFlight.set(key, req);
  patientSummaryModal.refreshIfOpen();
  return req;
}

async function handleOpenAttachment(doc) {
  if (!doc || !doc.pathAzure || doc.restricted) return;
  showToast(`Abriendo ${doc.fileName || "adjunto"}…`);
  try {
    const res = await callEloisaBridge({
      action: ACTIONS.RESOLVE_ATTACHMENT_URL,
      patientId: Number(doc.idUsuario || state.patientContext?.idUsuario || 0),
      nodeId: Number(doc.idNodo || state.session?.nodeId || 0),
      pathAzure: doc.pathAzure,
    });
    if (!res || !res.ok || !res.url) {
      if (res?.code === ERROR_CODES.SESSION_EXPIRED) {
        handleSessionLost(res.error);
        return;
      }
      showToast((res && res.error) || "No se pudo abrir el documento adjunto.");
      return;
    }
    openUrlInNewTab(res.url);
  } catch {
    showToast("No se pudo abrir el documento adjunto.");
  }
}

function syncHistorySummaryBadge() {
  if (!dom.btnHistorySummary) return;
  if (state.mode !== "patientHistory") {
    dom.btnHistorySummary.textContent = "Resumen";
    return;
  }
  const ctx = state.patientContext || state.patientAttentions[0] || null;
  const extras = getCachedPatientExtras(ctx);
  const count = extras?.attachments?.length || 0;
  dom.btnHistorySummary.textContent = count > 0 ? `Resumen · 📎${count}` : "Resumen";
  dom.btnHistorySummary.title =
    count > 0
      ? `Resumen longitudinal del paciente · ${count} adjunto${count === 1 ? "" : "s"} externo${count === 1 ? "" : "s"}`
      : "Resumen longitudinal instantáneo del paciente (sin IA)";
}

const labOrderModal = createLabOrderModal({
  modalEl: dom.labOrderModal,
  clinical: C,
  pdfViewer,
  loadLogoDataUrl: loadHhrLogoDataUrl,
  loadStoredGroups: () => loadSyncedValue(C.LAB_GROUPS_STORAGE_KEY),
  saveStoredGroups: (groups) => {
    saveSyncedValue(C.LAB_GROUPS_STORAGE_KEY, groups).catch(() => {});
  },
  loadPatientProfile: async (att) => {
    const extras = await loadPatientExtras(att);
    return extras ? extras.profile : null;
  },
  showToast,
});

const imagingOrderModal = createImagingOrderModal({
  modalEl: dom.imagingOrderModal,
  clinical: C,
  pdfViewer,
  getAssetUrl: getExtensionAssetUrl,
  loadPdfLib,
  showToast,
});

const anamnesisEditorModal = createAnamnesisEditorModal({
  modalEl: dom.anamnesisEditorModal,
  clinical: C,
  callBridge: callEloisaBridge,
  onSessionExpired: (msg) => handleSessionLost(msg),
  onSaved: ({ att, record, motivo, historia }) => {
    store.applySavedAnamnesis({
      attId: record?.id || att?.id || 0,
      idCita: record?.idCita || att?.idCita || 0,
      motivo,
      historia,
    });
    if (state.mode === "mine") {
      dataLoader.scheduleSessionCacheSync();
    }
  },
  showToast,
});

const aiAssistantModal = createAiAssistantModal({
  modalEl: dom.aiAssistantModal,
  clinical: C,
  callBridge: callEloisaBridge,
  callAiCompletion,
  testAiConnection,
  hasAiHostPermission,
  requestAiHostPermission,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  getLoadedPatientAttentions: (att) => {
    if (!att) return [];
    const pool =
      state.mode === "patientHistory" ? state.patientAttentions : state.myAttentions;
    return pool.filter(
      (a) =>
        (att.idUsuario > 0 && a.idUsuario === att.idUsuario) ||
        (att.rutRaw && a.rutRaw === att.rutRaw)
    );
  },
  onSendToAnamnesisEditor: (att, draftText, draftSourceLabel) => {
    labOrderModal.close();
    imagingOrderModal.close();
    anamnesisEditorModal.open(att, state.session, { draftText, draftSourceLabel });
  },
  showToast,
});

function handleClinicalAction(att, action) {
  if (!att) return;
  if (action === "lab") {
    imagingOrderModal.close();
    aiAssistantModal.close();
    anamnesisEditorModal.close();
    labOrderModal.open(att, state.session);
  } else if (action === "imaging") {
    labOrderModal.close();
    aiAssistantModal.close();
    anamnesisEditorModal.close();
    imagingOrderModal.open(att, state.session);
  } else if (action === "ai") {
    labOrderModal.close();
    imagingOrderModal.close();
    anamnesisEditorModal.close();
    aiAssistantModal.open(att, state.session);
  } else if (action === "edit-anamnesis") {
    labOrderModal.close();
    imagingOrderModal.close();
    aiAssistantModal.close();
    anamnesisEditorModal.open(att, state.session);
  }
}

const rxTextModal = createRxTextModal({
  modalEl: dom.rxTextModal,
  clinical: C,
  onCopy: copyWithToast,
  onPrintPdf: (docs) => pdfViewer.openDocs(docs, 0),
  getLatestAttention: (attId) => store.findAttentionById(attId),
});

const patientSummaryModal = createPatientSummaryModal({
  modalEl: dom.patientSummaryModal,
  clinical: C,
  onCopy: copyWithToast,
  onOpenFullHistory: (att) => openPatientFullHistory(att),
  onOpenAttachment: handleOpenAttachment,
  getLiveContext: (seedAtt) => {
    if (state.mode === "patientHistory") {
      const ctx = state.patientContext || seedAtt || state.patientAttentions[0] || null;
      const extras = getCachedPatientExtras(ctx);
      const key = getPatientExtrasKey(ctx);
      return {
        attentions: state.patientAttentions,
        patientContext: ctx,
        isFullHistory: true,
        rangeDays: state.patientHistoryRangeDays,
        loading: state.patientLoading,
        profile: extras?.profile || null,
        attachments: extras?.attachments || [],
        farmacosEnUso: extras?.farmacosEnUso || [],
        extrasLoading: Boolean(key && patientExtrasInFlight.has(key)),
      };
    }
    const target = seedAtt || store.findAttentionById(store.getDisplayedAttentionId());
    const matched = target
      ? state.myAttentions.filter(
          (a) =>
            (target.idUsuario > 0 && a.idUsuario === target.idUsuario) ||
            (target.rutRaw && a.rutRaw === target.rutRaw) ||
            a.id === target.id
        )
      : [];
    const extras = getCachedPatientExtras(target);
    const key = getPatientExtrasKey(target);
    return {
      attentions: matched,
      patientContext: target,
      isFullHistory: false,
      rangeDays: state.datePresetDays,
      loading: state.myLoading,
      profile: extras?.profile || null,
      attachments: extras?.attachments || [],
      farmacosEnUso: extras?.farmacosEnUso || [],
      extrasLoading: Boolean(key && patientExtrasInFlight.has(key)),
    };
  },
});

const listView = createListView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onPin: handleSelectAttention,
    onExpand: handleExpandAttention,
    onOpenDocGroup: handleListDocIconClick,
    onOpenRxText: handleOpenRxText,
    onTogglePatientGroup: (key) => store.togglePatientGroup(key),
    onLookupRut: (query) => handleLookupPatientByRut(query),
  },
});

const filterBar = createFilterBar({ dom, store });

const printController = createPrintController({
  store,
  pdfViewer,
  callBridge: callEloisaBridge,
  clinical: C,
  onSessionExpired: (msg) => handleSessionLost(msg),
});

const commandPalette = createCommandPalette({
  modalEl: dom.commandPaletteModal,
  getCommands: () => {
    const cmds = [];
    const activeId = store.getDisplayedAttentionId();
    const att = activeId != null ? store.findAttentionById(activeId) : null;

    if (att) {
      cmds.push(
        {
          id: "patient-summary",
          icon: "📋",
          title: "Resumen clínico del paciente (sin IA)",
          subtitle: "Previsión · Teléfono · Alergias · Dx · Fármacos · Adjuntos",
          keywords: "resumen ficha consolidado alergias diagnosticos farmacos adjuntos telefono prevision",
          run: () => {
            patientSummaryModal.open(att);
            loadPatientExtras(att).catch(() => {});
          },
        },
        {
          id: "lab",
          icon: "🧪",
          title: "Orden de laboratorio",
          subtitle: "Autocompletada · exámenes HHR",
          keywords: "lab examenes sangre orina",
          run: () => handleClinicalAction(att, "lab"),
        },
        {
          id: "imaging",
          icon: "🩻",
          title: "Orden de imágenes",
          subtitle: "Solicitud · Contraste · Consentimiento",
          keywords: "imagenes rx tac eco resonancia",
          run: () => handleClinicalAction(att, "imaging"),
        },
        {
          id: "ai",
          icon: "✨",
          title: "Asistente IA (sin ID)",
          subtitle: "Resumen · Evolución · Fármacos · API",
          keywords: "ia inteligencia artificial resumen borrador",
          run: () => handleClinicalAction(att, "ai"),
        }
      );

      if (
        att.prescripciones?.length > 0 ||
        att.recetas?.length > 0 ||
        att.tratamientoPaciente?.length > 0
      ) {
        cmds.push({
          id: "rx-text",
          icon: "💊",
          title: "Ver receta en texto rápido",
          subtitle: "Consulta sin PDF y copia simplificada",
          keywords: "receta rx farmacos medicamentos texto copiar simplificado",
          run: () => handleOpenRxText(att),
        });
      }

      if (C.canEditAttentionAnamnesis(att, state.session)) {
        cmds.push({
          id: "edit-anamnesis",
          icon: "✎",
          title: "Editar anamnesis en Eloísa",
          subtitle: "Guardado directo sobre atención abierta",
          keywords: "anamnesis editar guardar",
          run: () => handleClinicalAction(att, "edit-anamnesis"),
        });
      }

      if (state.mode !== "patientHistory") {
        cmds.push({
          id: "history",
          icon: "🕒",
          title: "Ver historial completo del paciente",
          subtitle: "Todas las atenciones y cronología",
          keywords: "historial ficha cronologia",
          run: () => openPatientFullHistory(att),
        });
      }

      if (!att.isScheduledOnly && att.id > 0) {
        cmds.push({
          id: "print-current",
          icon: "🖨",
          title: "Imprimir atención actual",
          subtitle: "Vista previa PDF / impresión",
          keywords: "imprimir pdf actual",
          run: () => printController.handlePrintOption(att, "current"),
        });
      }

      cmds.push(
        {
          id: "print-medical",
          icon: "🖨",
          title: "Imprimir todas las atenciones médicas",
          subtitle: "Informe consolidado de consultas médicas",
          keywords: "imprimir medicas ficha",
          run: () => printController.handlePrintOption(att, "medical"),
        },
        {
          id: "print-full",
          icon: "🖨",
          title: "Imprimir ficha clínica completa",
          subtitle: "Todas las atenciones del paciente",
          keywords: "imprimir completa ficha",
          run: () => printController.handlePrintOption(att, "full"),
        }
      );

      const rutConDv = att.rutRaw || C.normalizeRut(att.rutFormatted);
      if (rutConDv) {
        cmds.push({
          id: "copy-rut",
          icon: "📋",
          title: `Copiar RUN (${rutConDv})`,
          subtitle: "Sin puntos ni guion (RUTCONDV)",
          keywords: "copiar run rut",
          run: () => copyWithToast(rutConDv, `RUT copiado (${rutConDv})`),
        });
      }
    }

    if (state.mode === "patientHistory") {
      cmds.push(
        {
          id: "toggle-timeline",
          icon: "📜",
          title:
            state.patientHistoryView === "timeline"
              ? "Ver atenciones individuales"
              : "Abrir Cronología continua",
          subtitle: "Alternar vista longitudinal",
          keywords: "cronologia timeline historia",
          run: () => store.togglePatientHistoryView(),
        },
        {
          id: "back-mine",
          icon: "←",
          title: "Volver a mis atenciones",
          subtitle: "Salir del historial de este paciente",
          keywords: "volver mis atenciones lista",
          run: () => dom.btnBackToMine.click(),
        }
      );
    }

    if (state.mode === "mine") {
      const openCount = Number(store.getFilterFacets().openCount || 0);
      if (openCount > 0 || state.openOnlyFilter) {
        cmds.push({
          id: "toggle-open-only",
          icon: "🔓",
          title: state.openOnlyFilter
            ? "Mostrar todas las atenciones (quitar filtro abiertas)"
            : `Revisar mis atenciones abiertas (${openCount})`,
          subtitle: "Filtro rápido de fichas sin cerrar al final del turno",
          keywords: "abiertas sin cerrar pendientes candado turno revisar",
          run: () => store.toggleOpenOnlyFilter(),
        });
      }
    }

    cmds.push(
      {
        id: "toggle-follow-patient",
        icon: "🔗",
        title: state.followActivePatient
          ? "Pausar seguimiento automático del paciente en Eloísa"
          : "Seguir automáticamente al paciente activo en Eloísa",
        subtitle: state.followActivePatient
          ? "Activo · cambia solo al seleccionar paciente en Eloísa"
          : "Salta al instante al paciente que abras en Eloísa",
        keywords: "seguir sincronizar auto paciente activo eloisa",
        run: () => toggleFollowActivePatient(),
      },
      {
        id: "focus-search",
        icon: "🔎",
        title: "Buscar paciente, RUN, dx o fármaco",
        subtitle: "Enfoca el buscador superior (/)",
        keywords: "buscar run rut filtro",
        run: () => {
          dom.searchInput.focus();
          dom.searchInput.select();
        },
      },
      {
        id: "toggle-privacy",
        icon: privacyModeEnabled ? "👁" : "🙈",
        title: privacyModeEnabled
          ? "Desactivar modo privacidad"
          : "Activar modo privacidad (difuminar nombre y RUT)",
        subtitle: "Atajo Alt+P · revela al pasar el cursor",
        keywords: "privacidad ocultar difuminar blur nombre rut pantalla telemedicina",
        run: () => togglePrivacyMode(),
      },
      {
        id: "toggle-expand",
        icon: state.readerExpanded ? "⤡" : "⤢",
        title: state.readerExpanded ? "Volver a vista dividida" : "Ampliar visor clínico",
        subtitle: "Alternar lectura ampliada",
        keywords: "ampliar expandir lista dividida",
        run: () => store.toggleReaderExpanded(),
      },
      {
        id: "toggle-filters",
        icon: "☰",
        title: "Opciones de vista y filtros",
        subtitle: "Estado, especialidad, interconsultas",
        keywords: "filtros opciones estado especialidad ic",
        run: () => dom.btnToggleOptions.click(),
      },
      {
        id: "refresh",
        icon: "↻",
        title: "Actualizar desde Eloísa",
        subtitle: "Sincroniza atenciones recientes",
        keywords: "actualizar refrescar recargar",
        run: () => dom.btnRefresh.click(),
      }
    );

    return cmds;
  },
});

const detailView = createDetailView({
  dom,
  store,
  clinical: C,
  callbacks: {
    onCopy: copyWithToast,
    onOpenHistory: openPatientFullHistory,
    onPrintOption: printController.handlePrintOption,
    onClinicalAction: handleClinicalAction,
    onOpenDoc: (doc, actionMode) => {
      if (actionMode === "download") pdfViewer.downloadDoc(doc);
      else pdfViewer.openDocs([doc], 0);
    },
    onOpenDocGroup: (docs) => pdfViewer.openDocs(docs, 0),
    onOpenRxText: handleOpenRxText,
    onSelectFromTimeline: (att) => {
      store.selectFromTimeline(att.id);
      dataLoader.ensureAttentionDetail(att);
    },
    onCollapseReader: () => store.setReaderExpanded(false),
    onToggleTimelineOnlyMedical: () => store.toggleTimelineOnlyMedical(),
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
  filterBar.sync();
  if (state.icFilter) {
    listView.render();
  }
}, 240);

const encryptedVault = createEncryptedVault();

const hydrator = createHydrator({
  store,
  callBridge: callEloisaBridge,
  clinical: C,
  RequestGate,
  encryptedVault,
  getViewportAttentionIds,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    rxTextModal.refreshIfOpen(att);
    patientSummaryModal.refreshIfOpen();
    if (store.getDisplayedAttentionId() === att.id) {
      detailView.render({ deferIfMenuOpen: true });
    }
    refreshFiltersAfterHydration();
    dataLoader.scheduleSessionCacheSync();
  },
  onProgress: (progress) => filterBar.updateHydrationHint(progress),
  onSessionExpired: (msg) => handleSessionLost(msg),
  maxConcurrency: 3,
});

const dataLoader = createDataLoader({
  store,
  clinical: C,
  callBridge: callEloisaBridge,
  sessionCache,
  encryptedVault,
  hydrator,
  showWorkspace,
  showToast,
  onSessionLost: handleSessionLost,
  onRowUpdated: (att) => {
    listView.updateRow(att);
    rxTextModal.refreshIfOpen(att);
    patientSummaryModal.refreshIfOpen();
  },
  onRenderDetail: (opts) => detailView.render(opts),
  setRefreshing: (spinning) => dom.btnRefresh.classList.toggle("spinning", spinning),
  syncCustomDateInputs: (fromInput, toInput) => {
    dom.inputFromDate.value = fromInput;
    dom.inputToDate.value = toInput;
  },
  onRutLookupState: updateRutLookupStatus,
});

let isRutLookupLoading = false;

function syncRutLookupBar(rawQuery = dom.searchInput.value) {
  if (!dom.rutLookupBar) return;
  const query = String(rawQuery || "").trim();
  const isLikely = Boolean(state.session?.loggedIn) && C.isLikelyRutQuery(query);
  const currentPatientRut =
    state.mode === "patientHistory" ? state.patientContext?.rutRaw || "" : "";
  const queryRut = isLikely ? C.normalizeRut(query) : "";
  const show = isLikely && (!currentPatientRut || queryRut !== currentPatientRut);

  dom.rutLookupBar.classList.toggle("hidden", !show);
  if (!show) {
    if (dom.rutLookupHint) {
      dom.rutLookupHint.textContent = "";
      dom.rutLookupHint.classList.add("hidden");
      dom.rutLookupHint.classList.remove("is-error");
    }
    return;
  }

  const formatted = C.formatRut(queryRut);
  dom.btnLookupByRut.disabled = isRutLookupLoading;
  dom.rutLookupLabel.textContent = isRutLookupLoading
    ? `Buscando RUN ${formatted} en Eloísa…`
    : `Buscar RUN ${formatted} en todo Eloísa`;

  if (!isRutLookupLoading && dom.rutLookupHint) {
    const validDv = C.isValidChileanRut(query);
    if (!validDv) {
      dom.rutLookupHint.textContent = "Verifica el dígito verificador (igual puedes intentar buscar).";
      dom.rutLookupHint.classList.remove("hidden", "is-error");
    } else if (!dom.rutLookupHint.classList.contains("is-error")) {
      dom.rutLookupHint.textContent = "";
      dom.rutLookupHint.classList.add("hidden");
    }
  }
}

function updateRutLookupStatus({ loading, error = "" }) {
  isRutLookupLoading = Boolean(loading);
  syncRutLookupBar(dom.searchInput.value);
  if (!dom.rutLookupHint) return;
  if (error) {
    dom.rutLookupHint.textContent = error;
    dom.rutLookupHint.classList.remove("hidden");
    dom.rutLookupHint.classList.add("is-error");
  } else if (!loading) {
    dom.rutLookupHint.classList.remove("is-error");
    syncRutLookupBar(dom.searchInput.value);
  }
}

async function handleLookupPatientByRut(rawQuery) {
  if (isRutLookupLoading || !state.session?.loggedIn) return;
  const res = await dataLoader.lookupPatientByRut(rawQuery);
  if (res && res.ok) {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
    const ctx = state.patientContext || state.patientAttentions[0] || null;
    if (ctx) loadPatientExtras(ctx).catch(() => {});
  }
}

function hasBlockingModalOpen() {
  return Boolean(
    labOrderModal.isOpen() ||
      imagingOrderModal.isOpen() ||
      aiAssistantModal.isOpen() ||
      anamnesisEditorModal.isOpen() ||
      pdfViewer.isOpen() ||
      rxTextModal.isOpen() ||
      patientSummaryModal.isOpen()
  );
}

const followPatientController = createFollowPatientController({
  store,
  clinical: C,
  isBlockedByModal: hasBlockingModalOpen,
  selectAttention: (att) => {
    listView.ensureRendered(att.id);
    store.pinAttention(att.id);
    dataLoader.ensureAttentionDetail(att);
    loadPatientExtras(att).catch(() => {});
    const card = dom.attentionList.querySelector(`.att-card[data-id="${att.id}"]`);
    if (card) card.scrollIntoView({ block: "nearest" });
  },
  openFullHistory: (att) => openPatientFullHistory(att),
  lookupByRut: (rutRaw) => handleLookupPatientByRut(rutRaw),
  clearConflictingFilters: () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
    store.setSearchQuery("", { silent: true });
    store.clearClinicalFilters();
  },
  showToast,
});

function syncFollowButtonUI() {
  if (!dom.btnFollowPatient) return;
  const active = Boolean(state.followActivePatient);
  dom.btnFollowPatient.setAttribute("aria-pressed", String(active));
  dom.btnFollowPatient.title = active
    ? "Siguiendo automáticamente al paciente activo en Eloísa (clic para pausar)"
    : "Seguir automáticamente al paciente activo en Eloísa";
  dom.btnFollowPatient.replaceChildren(
    svgIcon("link", 11.5),
    el("span", { text: "Seguir" })
  );
}

function toggleFollowActivePatient() {
  store.toggleFollowActivePatient();
  if (state.followActivePatient) {
    followPatientController.reset();
    showToast("Seguimiento automático activado");
    syncActivePatientOnce({ forceFollow: true });
  } else {
    followPatientController.reset();
    showToast("Seguimiento automático pausado");
  }
}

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

function updateHeaderUI() {
  dom.sessionSubtitle.textContent =
    state.session && state.session.loggedIn
      ? `${state.session.doctorName} · ${state.session.nodeName}`
      : "Sin sesión activa en Eloísa";

  syncFollowButtonUI();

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
  const pinnedAtt = state.pinnedId ? store.findAttentionById(state.pinnedId) : null;
  const alreadyViewingActive = Boolean(
    ap &&
      pinnedAtt &&
      ((ap.rutRaw &&
        (pinnedAtt.rutRaw || C.normalizeRut(pinnedAtt.rutFormatted)) ===
          C.normalizeRut(ap.rutRaw)) ||
        (!ap.rutRaw &&
          ap.name &&
          pinnedAtt.patientName &&
          C.stripAccents(pinnedAtt.patientName).toLowerCase() ===
            C.stripAccents(ap.name).toLowerCase()))
  );
  if (
    state.session?.loggedIn &&
    state.mode === "mine" &&
    !state.followActivePatient &&
    ap &&
    (ap.rutRaw || ap.name) &&
    !state.activePatientDismissed &&
    !alreadyViewingActive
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

  filterBar.sync();
  filterBar.updateHydrationHint(hydrator.getHydrationProgress());

  const hasActiveFilter =
    (!isHistory && state.viewMode === "patients") ||
    Boolean(state.statusFilter) ||
    Boolean(state.attentionTypeFilter) ||
    Boolean(state.icFilter) ||
    (!isHistory && Boolean(state.openOnlyFilter)) ||
    (!isHistory && state.datePresetDays === -1);
  dom.filterActiveDot.classList.toggle("hidden", !hasActiveFilter);

  if (isHistory && state.patientContext) {
    const shortHistoryName = C.formatShortPatientName(state.patientContext.patientName);
    const subMeta = [
      state.patientContext.rutFormatted ? `RUN ${state.patientContext.rutFormatted}` : "",
      state.patientContext.ageText,
    ]
      .filter(Boolean)
      .join(" · ");
    dom.drilldownPatientName.textContent = shortHistoryName || state.patientContext.patientName;
    dom.drilldownPatientName.title = [state.patientContext.patientName, subMeta]
      .filter(Boolean)
      .join(" · ");
    dom.drilldownPatientSub.textContent = subMeta;
    syncHistorySummaryBadge();
  }

  dom.selectDatePreset.value = String(state.datePresetDays);
  syncRutLookupBar(dom.searchInput.value);
  applySplitRatio();
}

// Reactive store subscription: UI slices stay automatically synchronized
store.subscribe((slices) => {
  if (slices.has("header")) updateHeaderUI();
  else if (slices.has("split")) applySplitRatio();

  if (slices.has("list")) listView.render();
  else if (slices.has("selection")) listView.syncSelection();

  if (slices.has("detail")) detailView.render();
  if (slices.has("list") || slices.has("detail")) patientSummaryModal.refreshIfOpen();
  if (slices.has("prefs")) {
    saveSyncedValue(PREFS_KEY, store.serializePreferences()).catch(() => {});
  }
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
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
  pdfViewer.openDocs(docs, 0);
}

function handleOpenRxText(att, docs = []) {
  if (!att) return;
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
  rxTextModal.open(store.findAttentionById(att.id) || att, docs);
}

function handleSessionLost(message) {
  hydrator.cancel();
  dataLoader.resetTransientState();
  clearPatientExtrasState();
  followPatientController.reset();
  sessionCache.purge().catch(() => {});
  encryptedVault.purge().catch(() => {});
  labOrderModal.close();
  imagingOrderModal.close();
  aiAssistantModal.close();
  anamnesisEditorModal.close();
  commandPalette.close();
  rxTextModal.close();
  patientSummaryModal.close();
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

async function openPatientFullHistory(att) {
  if (!att) return;
  hydrator.cancel();
  dom.searchInput.value = "";
  dom.btnClearSearch.classList.add("hidden");
  syncRutLookupBar("");
  store.enterPatientHistory(att);
  loadPatientExtras(att).catch(() => {});
  await dataLoader.loadPatientHistory();
}

async function initializeConnection({ silent = false } = {}) {
  if (isConnecting) return;
  isConnecting = true;

  if (!silent) {
    showGate({
      icon: "⏳",
      title: "Conectando con Eloísa…",
      message: "Verificando sesión activa en clinicohangaroa.eloisa.cl/main.",
      showOpenBtn: false,
    });
  }

  try {
    let res = await callEloisaBridge({ action: ACTIONS.GET_SESSION });
    // Single brief retry on initial connect in case Eloísa tab just woke/finished booting
    if (!silent && (!res || !res.ok || !res.session?.loggedIn)) {
      if (res?.code !== ERROR_CODES.NO_ELOISA_TAB) {
        await new Promise((r) => setTimeout(r, 350));
        res = await callEloisaBridge({ action: ACTIONS.GET_SESSION });
      }
    }

    if (!res || !res.ok || !res.session?.loggedIn) {
      if (!silent) {
        handleSessionLost(
          (res && res.error) ||
            "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
        );
      }
      return;
    }

    showWorkspace();
    store.setSession(res.session, res.activePatient || null);
    await encryptedVault.ensureClinicianScope(res.session).catch(() => {});
    await dataLoader.loadMyAttentions();
    if (state.followActivePatient && (res.activePatient || state.activePatientOnScreen)) {
      followPatientController.applyActivePatient(
        res.activePatient || state.activePatientOnScreen
      );
    }
  } catch (err) {
    if (!silent) {
      handleSessionLost(
        `No se pudo conectar con la pestaña de Eloísa (${
          err && err.message ? err.message : err
        }).`
      );
    }
  } finally {
    isConnecting = false;
  }
}

function handleSelectAttention(att) {
  if (!att) return;
  store.pinAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
}

function handleExpandAttention(att) {
  if (!att) return;
  store.expandAttention(att.id);
  dataLoader.ensureAttentionDetail(att);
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
  dataLoader.ensureAttentionDetail(nextAtt);
  const card = dom.attentionList.querySelector(`.att-card[data-id="${nextAtt.id}"]`);
  if (card) card.scrollIntoView({ block: "nearest" });
}

async function syncActivePatientOnce({ forceFollow = false } = {}) {
  if (document.visibilityState !== "visible") return;
  if (!state.session?.loggedIn) {
    await initializeConnection({ silent: true });
    return;
  }
  if (state.mode !== "mine" && !state.followActivePatient) return;
  try {
    const res = await callEloisaBridge({ action: ACTIONS.GET_ACTIVE_PATIENT });
    if (res && res.ok) {
      store.setActivePatient(res.activePatient || null);
      if (
        state.mode === "mine" &&
        Array.isArray(res.scheduledAppointments) &&
        res.scheduledAppointments.length > 0
      ) {
        const changed = store.mergeLiveScheduledAppointments(
          res.scheduledAppointments,
          dataLoader.getActiveRangeBounds()
        );
        if (changed) dataLoader.scheduleSessionCacheSync();
      }
      if (state.followActivePatient && res.activePatient) {
        followPatientController.applyActivePatient(res.activePatient, { force: forceFollow });
      }
    }
  } catch {
    // Non-critical background sync
  }
}

const handleActivePatientSignal = debounce(() => {
  if (state.followActivePatient || state.mode === "mine") {
    syncActivePatientOnce();
  }
}, 120);

function bindEvents() {
  if (dom.btnFollowPatient) {
    dom.btnFollowPatient.addEventListener("click", () => toggleFollowActivePatient());
  }

  dom.btnRefresh.addEventListener("click", () => {
    if (!state.session?.loggedIn) return initializeConnection();
    return state.mode === "patientHistory"
      ? dataLoader.loadPatientHistory()
      : dataLoader.loadMyAttentions({ forceFull: true });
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
    syncRutLookupBar(q);
    store.setSearchQuery(q);
    const first = store.getVisibleAttentions()[0];
    if (first) {
      store.pinAttention(first.id);
      dataLoader.ensureAttentionDetail(first);
    }
  });

  dom.btnDismissActivePatient.addEventListener("click", () => store.dismissActivePatient());

  dom.btnBackToMine.addEventListener("click", () => {
    hydrator.cancel();
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
    store.exitPatientHistory();
    hydrator.hydrateVisible(25);
  });

  dom.btnHistorySummary.addEventListener("click", () => {
    const seed =
      store.findAttentionById(store.getDisplayedAttentionId()) ||
      state.patientAttentions[0] ||
      state.patientContext;
    patientSummaryModal.open(seed);
    if (seed) loadPatientExtras(seed).catch(() => {});
  });
  dom.btnHistoryTimeline.addEventListener("click", () => store.togglePatientHistoryView());
  dom.btnHistoryOnlyMine.addEventListener("click", () => store.togglePatientHistoryOnlyMine());

  dom.selectPatientRange.addEventListener("change", () => {
    store.setPatientHistoryRange(Number(dom.selectPatientRange.value) || 365);
    dataLoader.loadPatientHistory();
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
    if (dom.rutLookupHint) dom.rutLookupHint.classList.remove("is-error");
    syncRutLookupBar(dom.searchInput.value);
    applySearch();
  });

  dom.searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && C.isLikelyRutQuery(dom.searchInput.value)) {
      e.preventDefault();
      handleLookupPatientByRut(dom.searchInput.value);
    }
  });

  dom.btnLookupByRut.addEventListener("click", () => {
    handleLookupPatientByRut(dom.searchInput.value);
  });

  dom.btnClearSearch.addEventListener("click", () => {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncRutLookupBar("");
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
    dataLoader.loadMyAttentions();
  });

  dom.btnToggleOptions.addEventListener("click", () => {
    const opening = dom.optionsDrawer.classList.contains("hidden");
    dom.optionsDrawer.classList.toggle("hidden", !opening);
    dom.btnToggleOptions.setAttribute("aria-expanded", String(opening));
    filterBar.updateHydrationHint(hydrator.getHydrationProgress());
  });

  dom.btnApplyDates.addEventListener("click", () => {
    const fromVal = dom.inputFromDate.value;
    const toVal = dom.inputToDate.value;
    if (!fromVal || !toVal) return showToast("Selecciona fecha de inicio y término");
    if (fromVal > toVal) return showToast("La fecha inicial no puede ser mayor a la final");
    dom.optionsDrawer.classList.add("hidden");
    dom.btnToggleOptions.setAttribute("aria-expanded", "false");
    store.setCustomDateRange(fromVal, toVal);
    dataLoader.loadMyAttentions();
  });

  dom.btnViewChrono.addEventListener("click", () => store.setViewMode("chrono"));
  dom.btnViewPatients.addEventListener("click", () => store.setViewMode("patients"));
  dom.selectStatusFilter.addEventListener("change", () => {
    store.setStatusFilter(dom.selectStatusFilter.value);
    hydrator.hydrateVisible(20);
  });
  dom.selectAttentionType.addEventListener("change", () => {
    store.setAttentionTypeFilter(dom.selectAttentionType.value);
    hydrator.hydrateVisible(20);
  });
  const triggerLazyIcHydration = () => {
    if (state.mode === "mine" && state.session?.loggedIn) {
      hydrator.hydrateAllRemaining();
      filterBar.updateHydrationHint(hydrator.getHydrationProgress());
    }
  };
  dom.selectIcFilter.addEventListener("pointerdown", triggerLazyIcHydration);
  dom.selectIcFilter.addEventListener("focus", triggerLazyIcHydration);
  dom.selectIcFilter.addEventListener("change", () => {
    const val = dom.selectIcFilter.value;
    store.setIcFilter(val);
    if (val) triggerLazyIcHydration();
    else filterBar.updateHydrationHint(hydrator.getHydrationProgress());
  });
  dom.btnClearFilters.addEventListener("click", () => {
    store.clearClinicalFilters();
    hydrator.hydrateVisible(20);
  });
  dom.btnToggleExpand.addEventListener("click", () => store.toggleReaderExpanded());
  if (dom.btnPrivacyMode) {
    dom.btnPrivacyMode.addEventListener("click", () => togglePrivacyMode());
  }
  syncPrivacyModeUI();

  pdfViewer.bindEvents();
  window.addEventListener("pagehide", () => {
    listView.destroy();
    detailView.destroy();
  });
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
    commandPalette,
    orderModals: [
      labOrderModal,
      imagingOrderModal,
      aiAssistantModal,
      anamnesisEditorModal,
      rxTextModal,
      patientSummaryModal,
    ],
    listView,
    detailView,
    onStepSelection: stepSelection,
    onExitTimeline: () => store.setPatientHistoryView("individual"),
    onCollapseReader: () => store.setReaderExpanded(false),
    onTogglePrivacyMode: togglePrivacyMode,
  });

  subscribeSessionBroadcast((s) => {
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged =
        state.session &&
        (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId);
      if (wasLoggedOut || userChanged) {
        dataLoader.resetTransientState();
        clearPatientExtrasState();
        followPatientController.reset();
        if (userChanged) {
          sessionCache.purge().catch(() => {});
          encryptedVault.purge().catch(() => {});
        }
        labOrderModal.close();
        imagingOrderModal.close();
        aiAssistantModal.close();
        anamnesisEditorModal.close();
        commandPalette.close();
        rxTextModal.close();
        patientSummaryModal.close();
        store.clearClinicalMemory();
        showWorkspace();
        store.setSession(s);
        dataLoader.loadMyAttentions();
      } else {
        store.setSession(s);
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  });

  subscribeActivePatientBroadcast(() => {
    handleActivePatientSignal();
  });
}

async function boot() {
  const stored = await loadSyncedValue(PREFS_KEY);
  store.applyPreferences(stored);
  subscribeSyncedChanges([PREFS_KEY], (_key, newPrefs) => {
    if (!newPrefs || typeof newPrefs !== "object") return;
    store.applyPreferences(newPrefs);
    updateHeaderUI();
    applySplitRatio();
  });
  bindEvents();
  updateHeaderUI();
  await initializeConnection();

  if (activePatientPollTimer != null) clearInterval(activePatientPollTimer);
  activePatientPollTimer = setInterval(() => {
    syncActivePatientOnce();
  }, 8000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncActivePatientOnce();
  });
  window.addEventListener("focus", () => {
    syncActivePatientOnce();
  });
}

boot();
