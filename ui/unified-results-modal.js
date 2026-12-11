// @ts-check
/**
 * Unified Patient Results Modal ("Resultados del paciente"):
 * merges SYSLAB HHR, Exalab SSMO, MMRAD imaging, and Ficha Médico hospitalizations
 * into one reverse-chronological feed.
 *
 * Strictly fail-closed & zero-PHI-persisted:
 *  - Reuses headless `clinicalSources` (never prompts permissions silently).
 *  - Unavailable sources show a discreet 1-click "Conectar" chip without blocking the others.
 *  - Exalab PDF & text extraction always runs local RUT verification before display/copy/anamnesis.
 *  - "A Anamnesis" appears strictly for the clinician's own open encounter.
 */
import { createModalShell } from "./dom.js";
import {
  normalizeUnifiedResults,
  countUnifiedBySource,
  filterUnifiedResults,
  buildCombinedUnifiedText,
} from "../lib/clinical/unified-results.js";
import { buildExalabAnamnesisExcerpt } from "../lib/clinical/exalab-bridge.js";
import {
  buildMMRADReportClipboardText,
  buildMMRADImpressionClipboardText,
} from "../lib/clinical/mmrad.js";
import { orderKey } from "../lib/clinical/syslab-clinical.js";
import {
  buildUnifiedSourceChip,
  buildUnifiedItemCard,
  buildUnifiedModalNodes,
} from "./unified-results-view.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { UnifiedResultItem, UnifiedSourceKind, UnifiedSourceTab } from "../lib/clinical/unified-results.js"
 * @import { HospitalizationEpisode } from "../lib/clinical/fichamedico.js"
 * @import { UrgenciaDauEpisode } from "../lib/clinical/urgencia.js"
 * @import { UnifiedSourceLoadState } from "./unified-results-view.js"
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   clinicalSources: ReturnType<typeof import("./clinical-sources.js").createClinicalSources>,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openExternalUrl: (url: string) => void,
 *   onOpenSourceModal: (source: UnifiedSourceKind, att: Attention | null, opts?: { openConfig?: boolean }) => void,
 *   onOpenVisorSsmo?: ((att: Attention | null) => Promise<void> | void) | null,
 *   onSendToAnamnesisEditor?: ((att: Attention | null, draftText: string, sourceLabel?: string) => void) | null,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createUnifiedResultsModal({
  modalEl,
  clinical,
  clinicalSources,
  openPdfBytes,
  openExternalUrl,
  onOpenSourceModal,
  onOpenVisorSsmo = null,
  onSendToAnamnesisEditor = null,
  onCopy,
  showToast,
}) {
  const shell = createModalShell(modalEl);

  let loadSeq = 0;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {UnifiedSourceTab} */
  let activeTab = "all";
  let query = "";

  /** @type {Record<UnifiedSourceKind, UnifiedSourceLoadState>} */
  let sourceState = {
    syslab: { ok: false, loading: false, count: 0, reason: "" },
    exalab: { ok: false, loading: false, count: 0, reason: "" },
    mmrad: { ok: false, loading: false, count: 0, reason: "" },
    fichamedico: { ok: false, loading: false, count: 0, reason: "" },
    urgencia: { ok: false, loading: false, count: 0, reason: "" },
  };
  /** @type {Array<Record<string, unknown>>} */
  let syslabOrders = [];
  /** @type {{ baseUrl: string, token: string, originPattern: string | null } | null} */
  let syslabConfig = null;
  /** @type {Map<string, Record<string, unknown>>} */
  const syslabDetailsByKey = new Map();
  /** @type {Array<Record<string, unknown>>} */
  let exalabFolios = [];
  /** @type {Array<Record<string, unknown>>} */
  let mmradExams = [];
  /** @type {HospitalizationEpisode[]} */
  let hospitalizations = [];
  /** @type {UrgenciaDauEpisode[]} */
  let urgencias = [];

  /** @type {Set<string>} */
  const selectedIds = new Set();
  /** @type {Set<string>} */
  const busyItemIds = new Set();
  /** @type {Map<string, string>} */
  const previewTextById = new Map();
  /** @type {Map<string, string>} */
  const impressionTextById = new Map();

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
    );
  }

  function resetData() {
    syslabOrders = [];
    syslabConfig = null;
    syslabDetailsByKey.clear();
    exalabFolios = [];
    mmradExams = [];
    hospitalizations = [];
    urgencias = [];
    selectedIds.clear();
    busyItemIds.clear();
    previewTextById.clear();
    impressionTextById.clear();
  }

  function getMergedItems() {
    return normalizeUnifiedResults({
      syslabOrders,
      syslabDetailsByKey,
      exalabFolios,
      mmradExams,
      hospitalizations: /** @type {Array<Record<string, unknown>>} */ (/** @type {unknown} */ (hospitalizations)),
      urgencias: /** @type {Array<Record<string, unknown>>} */ (/** @type {unknown} */ (urgencias)),
    });
  }

  /** @param {UnifiedResultItem} item */
  async function resolveItemText(item) {
    const cached = previewTextById.get(item.id);
    if (cached) return { text: cached, impression: impressionTextById.get(item.id) || "" };

    if (item.source === "syslab" && syslabConfig) {
      const res = await clinicalSources.getLabOrderDetail(
        /** @type {import("./clinical-sources.js").SyslabOrder} */ (item.raw),
        syslabConfig
      );
      if (!res.ok) throw new Error(res.reason);
      if (res.detail) syslabDetailsByKey.set(orderKey(item.raw), res.detail);
      const text = res.summary || `${item.title} (${item.dateDisplay})`;
      previewTextById.set(item.id, text);
      return { text, impression: "" };
    }

    if (item.source === "exalab" && currentAtt) {
      const report = await clinicalSources.fetchExalabFolioReport(
        currentAtt,
        /** @type {import("./clinical-sources.js").ExalabFolio} */ (item.raw)
      );
      const excerpt = buildExalabAnamnesisExcerpt(item.raw, report.text);
      previewTextById.set(item.id, excerpt);
      return { text: excerpt, impression: "" };
    }

    if (item.source === "mmrad") {
      const raw = /** @type {{ exam?: Record<string, unknown>, primaryReport?: Record<string, unknown> | null }} */ (
        item.raw
      );
      const rep = raw.primaryReport;
      if (!rep) return { text: `${item.title} (${item.dateDisplay})`, impression: "" };
      const fetched = await clinicalSources.fetchImagingReportText({
        key: String(rep.key || item.id),
        label: String(rep.label || item.title),
        date: item.dateDisplay,
        pdfUrl: String(rep.pdf_url || ""),
        htmlUrl: String(rep.informe_html_url || ""),
        preloaded: /** @type {import("./clinical-sources.js").MmradParsedReport | null} */ (
          rep.preloadedReport || null
        ),
      });
      const fullText =
        buildMMRADReportClipboardText({
          examName: String(rep.label || item.title),
          examDate: String(raw.exam?.fecha_examen || ""),
          findings: fetched.findings,
          impression: fetched.impression,
          rawText: fetched.text,
        }) ||
        fetched.text ||
        `${item.title} (${item.dateDisplay})`;
      const impText =
        buildMMRADImpressionClipboardText({
          examName: String(rep.label || item.title),
          examDate: String(raw.exam?.fecha_examen || ""),
          impression: fetched.impression,
        }) || "";
      previewTextById.set(item.id, fullText);
      if (impText) impressionTextById.set(item.id, impText);
      return { text: fullText, impression: impText };
    }

    if (item.source === "fichamedico") {
      const ep = /** @type {HospitalizationEpisode} */ (/** @type {unknown} */ (item.raw));
      if (typeof clinicalSources.fetchHospitalizationReportText === "function") {
        const res = await clinicalSources.fetchHospitalizationReportText(ep, "epicrisis", {
          patientName: currentAtt?.patientName || ep.patientName || "",
        });
        const text =
          clinical.buildHospitalizationClipboardText(ep, res.text || "", "epicrisis") ||
          `${item.title} (${item.dateDisplay})`;
        previewTextById.set(item.id, text);
        return { text, impression: "" };
      }
    }

    if (item.source === "urgencia") {
      const ep = /** @type {UrgenciaDauEpisode} */ (/** @type {unknown} */ (item.raw));
      if (typeof clinicalSources.fetchUrgenciaDauText === "function" && ep.sameFacility !== false) {
        const res = await clinicalSources.fetchUrgenciaDauText(ep, {
          patientName: currentAtt?.patientName || ep.patientName || "",
        });
        const text =
          clinical.buildDauClipboardText(ep, res.text || "") || `${item.title} (${item.dateDisplay})`;
        previewTextById.set(item.id, text);
        return { text, impression: "" };
      }
    }

    return { text: `${item.sourceLabel} (${item.dateDisplay}): ${item.title}`, impression: "" };
  }

  /** @param {UnifiedResultItem} item */
  async function handleOpenPdf(item) {
    if (busyItemIds.has(item.id)) return;
    busyItemIds.add(item.id);
    render();
    try {
      if (item.source === "syslab" && syslabConfig) {
        const bytes = await clinicalSources.fetchLabOrderPdf(
          /** @type {import("./clinical-sources.js").SyslabOrder} */ (item.raw),
          syslabConfig
        );
        openPdfBytes({
          bytes,
          title: `SYSLAB · ${item.dateDisplay}`,
          fileName: `SYSLAB_${item.dateDisplay}.pdf`,
        });
      } else if (item.source === "exalab" && currentAtt) {
        const bytes = await clinicalSources.fetchExalabFolioPdf(
          currentAtt,
          /** @type {import("./clinical-sources.js").ExalabFolio} */ (item.raw)
        );
        openPdfBytes({
          bytes,
          title: `Exalab · ${item.dateDisplay}`,
          fileName: `Exalab_${item.dateDisplay}.pdf`,
        });
      } else if (item.source === "mmrad") {
        const raw = /** @type {{ primaryReport?: Record<string, unknown> | null }} */ (item.raw);
        const rep = raw.primaryReport;
        if (!rep?.pdf_url) return;
        const bytes = await clinicalSources.fetchImagingReportPdf({
          key: String(rep.key || item.id),
          label: String(rep.label || item.title),
          date: item.dateDisplay,
          pdfUrl: String(rep.pdf_url || ""),
          htmlUrl: String(rep.informe_html_url || ""),
          preloaded: null,
        });
        openPdfBytes({
          bytes,
          title: `MMRAD · ${item.title}`,
          fileName: `MMRAD_${item.dateDisplay}.pdf`,
        });
      } else if (item.source === "fichamedico" && typeof clinicalSources.fetchHospitalizationReportPdf === "function") {
        const ep = /** @type {HospitalizationEpisode} */ (/** @type {unknown} */ (item.raw));
        const bytes = await clinicalSources.fetchHospitalizationReportPdf(ep, "epicrisis", {
          patientName: currentAtt?.patientName || ep.patientName || "",
        });
        openPdfBytes({
          bytes,
          title: `Epicrisis · ${item.dateDisplay}`,
          fileName: clinical.buildHospitalizationFileName(ep, "epicrisis", currentAtt?.patientName || ""),
        });
      } else if (item.source === "urgencia" && typeof clinicalSources.fetchUrgenciaDauPdf === "function") {
        const ep = /** @type {UrgenciaDauEpisode} */ (/** @type {unknown} */ (item.raw));
        const bytes = await clinicalSources.fetchUrgenciaDauPdf(ep, {
          patientName: currentAtt?.patientName || ep.patientName || "",
        });
        openPdfBytes({
          bytes,
          title: `DAU · ${item.dateDisplay}`,
          fileName: clinical.buildDauFileName(ep, currentAtt?.patientName || ""),
        });
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "No se pudo abrir el PDF.");
    } finally {
      busyItemIds.delete(item.id);
      render();
    }
  }

  /** @param {UnifiedResultItem} item @param {"preview" | "copy" | "anamnesis" | "impression"} action */
  async function handleTextAction(item, action) {
    if (busyItemIds.has(item.id)) return;
    busyItemIds.add(item.id);
    render();
    try {
      const { text, impression } = await resolveItemText(item);
      if (action === "copy") {
        await onCopy(text, `${item.sourceLabel} copiado`);
      } else if (action === "anamnesis") {
        onSendToAnamnesisEditor?.(currentAtt, text, item.sourceLabel);
      } else if (action === "impression") {
        const chosen = impression || text;
        onSendToAnamnesisEditor?.(
          currentAtt,
          chosen,
          impression ? "Conclusión MMRAD" : "Informe MMRAD"
        );
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : "No se pudo leer el resultado.");
    } finally {
      busyItemIds.delete(item.id);
      render();
    }
  }

  /** @param {"copy" | "anamnesis"} mode */
  async function handleSelectedAction(mode) {
    const items = getMergedItems().filter((item) => selectedIds.has(item.id));
    if (!items.length) return;
    for (const item of items) {
      if (!previewTextById.has(item.id)) {
        try {
          await resolveItemText(item);
        } catch {
          // Keep partial combined text with fallback title if one item fails
        }
      }
    }
    const combined = buildCombinedUnifiedText(items, previewTextById);
    if (!combined) return;
    if (mode === "anamnesis") {
      onSendToAnamnesisEditor?.(currentAtt, combined, "Resultados unificados");
    } else {
      await onCopy(
        combined,
        `${items.length} resultado${items.length === 1 ? "" : "s"} copiado${items.length === 1 ? "" : "s"}`
      );
    }
    render();
  }

  /** @param {{ forceRefresh?: boolean }} [opts] */
  async function loadAllSources({ forceRefresh = false } = {}) {
    if (!currentAtt) return;
    const seq = ++loadSeq;
    const att = currentAtt;
    if (forceRefresh) {
      clinicalSources.clear();
      resetData();
    }

    sourceState = {
      syslab: { ok: false, loading: true, count: 0, reason: "Consultando…" },
      exalab: { ok: false, loading: true, count: 0, reason: "Consultando…" },
      mmrad: { ok: false, loading: true, count: 0, reason: "Consultando…" },
      fichamedico: { ok: false, loading: true, count: 0, reason: "Consultando…" },
      urgencia: { ok: false, loading: true, count: 0, reason: "Consultando…" },
    };
    render();

    const loadSyslab = async () => {
      const res = await clinicalSources.listLabOrders(att).catch(() => ({ ok: false, reason: "Error SYSLAB" }));
      if (seq !== loadSeq) return;
      if (res.ok && "orders" in res) {
        syslabOrders = res.orders;
        syslabConfig = res.config;
        sourceState.syslab = { ok: true, loading: false, count: res.orders.length, reason: "" };
        render();
        const topOrders = res.orders.slice(0, 3);
        if (topOrders.length) {
          await Promise.all(
            topOrders.map(async (order) => {
              const det = await clinicalSources.getLabOrderDetail(order, res.config).catch(() => null);
              if (seq !== loadSeq || !det?.ok || !det.detail) return;
              syslabDetailsByKey.set(orderKey(order), det.detail);
              if (det.summary) previewTextById.set(`syslab:${orderKey(order)}`, det.summary);
            })
          );
          if (seq === loadSeq) render();
        }
      } else {
        sourceState.syslab = {
          ok: false,
          loading: false,
          count: 0,
          reason: ("reason" in res && res.reason) || "No conectado",
        };
        render();
      }
    };

    const loadExalab = async () => {
      const res = await clinicalSources.listExalabFolios(att).catch(() => ({ ok: false, reason: "Error Exalab" }));
      if (seq !== loadSeq) return;
      if (res.ok && "folios" in res) {
        exalabFolios = res.folios;
        sourceState.exalab = { ok: true, loading: false, count: res.folios.length, reason: "" };
      } else {
        sourceState.exalab = {
          ok: false,
          loading: false,
          count: 0,
          reason: ("reason" in res && res.reason) || "No conectado",
        };
      }
      render();
    };

    const loadMmrad = async () => {
      const res = await clinicalSources.listAllImagingExams(att).catch(() => ({ ok: false, reason: "Error MMRAD" }));
      if (seq !== loadSeq) return;
      if (res.ok && "exams" in res) {
        mmradExams = res.exams;
        sourceState.mmrad = { ok: true, loading: false, count: res.exams.length, reason: "" };
      } else {
        sourceState.mmrad = {
          ok: false,
          loading: false,
          count: 0,
          reason: ("reason" in res && res.reason) || "No conectado",
        };
      }
      render();
    };

    const loadHospitalizations = async () => {
      if (typeof clinicalSources.listHospitalizationEpisodes !== "function") {
        sourceState.fichamedico = { ok: false, loading: false, count: 0, reason: "Sin configurar" };
        render();
        return;
      }
      const res = await clinicalSources
        .listHospitalizationEpisodes(att)
        .catch(() => ({ ok: false, reason: "Error Ficha Médico" }));
      if (seq !== loadSeq) return;
      if (res.ok && "episodes" in res) {
        hospitalizations = res.episodes;
        sourceState.fichamedico = { ok: true, loading: false, count: res.episodes.length, reason: "" };
      } else {
        sourceState.fichamedico = {
          ok: false,
          loading: false,
          count: 0,
          reason: ("reason" in res && res.reason) || "No conectado",
        };
      }
      render();
    };

    const loadUrgencias = async () => {
      if (typeof clinicalSources.listUrgenciaEpisodes !== "function") {
        sourceState.urgencia = { ok: false, loading: false, count: 0, reason: "Sin configurar" };
        render();
        return;
      }
      const res = await clinicalSources
        .listUrgenciaEpisodes(att)
        .catch(() => ({ ok: false, reason: "Error Urgencias" }));
      if (seq !== loadSeq) return;
      if (res.ok && "episodes" in res) {
        urgencias = res.episodes;
        sourceState.urgencia = { ok: true, loading: false, count: res.episodes.length, reason: "" };
      } else {
        sourceState.urgencia = {
          ok: false,
          loading: false,
          count: 0,
          reason: ("reason" in res && res.reason) || "No conectado",
        };
      }
      render();
    };

    await Promise.all([loadSyslab(), loadExalab(), loadMmrad(), loadHospitalizations(), loadUrgencias()]);
  }

  /** @param {UnifiedSourceKind} key @param {boolean} openConfig */
  function jumpToSource(key, openConfig) {
    const att = currentAtt;
    close();
    onOpenSourceModal(key, att, { openConfig });
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const prevBody = modalEl.querySelector(".order-modal-body");
    const prevScroll = prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {HTMLInputElement | null} */ (document.activeElement) : null;
    const searchFocused = activeEl?.dataset?.urSearch === "1";

    const merged = getMergedItems();
    const counts = countUnifiedBySource(merged);
    const filtered = filterUnifiedResults(merged, { tab: activeTab, query });
    const allowAnamnesis = canSendToAnamnesis();
    const anyLoading =
      sourceState.syslab.loading ||
      sourceState.exalab.loading ||
      sourceState.mmrad.loading ||
      sourceState.fichamedico.loading ||
      sourceState.urgencia.loading;
    const patientText = [
      currentAtt?.patientName,
      currentAtt?.rutFormatted || (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : ""),
    ]
      .filter(Boolean)
      .join(" · ");

    /** @type {Array<{ id: UnifiedSourceTab, label: string, count: number }>} */
    const tabs = [
      { id: "all", label: "Todos", count: counts.all },
      { id: "syslab", label: "Lab HHR", count: counts.syslab },
      { id: "exalab", label: "Exalab", count: counts.exalab },
      { id: "mmrad", label: "Imágenes", count: counts.mmrad },
      { id: "fichamedico", label: "Hosp", count: counts.fichamedico },
      { id: "urgencia", label: "DAU", count: counts.urgencia },
    ];

    const sourceChips = [
      buildUnifiedSourceChip({
        key: "syslab",
        label: "Lab HHR",
        state: sourceState.syslab,
        onOpen: () => jumpToSource("syslab", !sourceState.syslab.ok),
      }),
      buildUnifiedSourceChip({
        key: "exalab",
        label: "Exalab SSMO",
        state: sourceState.exalab,
        onOpen: () => jumpToSource("exalab", !sourceState.exalab.ok),
      }),
      buildUnifiedSourceChip({
        key: "mmrad",
        label: "MMRAD",
        state: sourceState.mmrad,
        onOpen: () => jumpToSource("mmrad", !sourceState.mmrad.ok),
      }),
      buildUnifiedSourceChip({
        key: "fichamedico",
        label: "Hosp",
        state: sourceState.fichamedico,
        onOpen: () => jumpToSource("fichamedico", !sourceState.fichamedico.ok),
      }),
      buildUnifiedSourceChip({
        key: "urgencia",
        label: "DAU",
        state: sourceState.urgencia,
        onOpen: () => jumpToSource("urgencia", !sourceState.urgencia.ok),
      }),
    ];

    const cards = filtered.map((item) =>
      buildUnifiedItemCard({
        item,
        isSelected: selectedIds.has(item.id),
        isBusy: busyItemIds.has(item.id),
        preview: previewTextById.get(item.id) || "",
        allowAnamnesis,
        onToggleSelect: () => {
          if (selectedIds.has(item.id)) selectedIds.delete(item.id);
          else selectedIds.add(item.id);
          render();
        },
        onOpenPdf: () => void handleOpenPdf(item),
        onTextAction: (action) => void handleTextAction(item, action),
        onOpenExternalUrl: openExternalUrl,
        onOpenHospModal: item.source === "fichamedico" ? () => jumpToSource("fichamedico", false) : null,
      })
    );

    const { header, body } = buildUnifiedModalNodes({
      patientText,
      anyLoading,
      tabs,
      activeTab,
      query,
      selectedCount: selectedIds.size,
      allowAnamnesis,
      sourceChips,
      hasVisorSsmo: Boolean(onOpenVisorSsmo),
      cards,
      onClose: close,
      onRefresh: () => void loadAllSources({ forceRefresh: true }),
      onOpenVisorSsmo: () => void onOpenVisorSsmo?.(currentAtt),
      onSelectTab: (tab) => {
        activeTab = tab;
        render();
      },
      onQueryChange: (nextQuery) => {
        query = nextQuery;
        render();
      },
      onBatchAction: (mode) => void handleSelectedAction(mode),
      onClearSelection: () => {
        selectedIds.clear();
        render();
      },
    });

    modalEl.replaceChildren(header, body);
    if (prevScroll > 0 && typeof body.scrollTop === "number") body.scrollTop = prevScroll;
    if (searchFocused) {
      const nextSearch = /** @type {HTMLInputElement | null} */ (modalEl.querySelector('[data-ur-search="1"]'));
      nextSearch?.focus?.();
    }
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  async function open(att, session = null) {
    if (!modalEl || !att) return;
    const samePatient =
      currentAtt &&
      (currentAtt.rutRaw || currentAtt.rutFormatted) === (att.rutRaw || att.rutFormatted);
    currentAtt = att;
    currentSession = session || currentSession;
    if (!samePatient) {
      resetData();
      activeTab = "all";
      query = "";
    }
    shell.show();
    render();
    await loadAllSources({ forceRefresh: false });
  }

  function close() {
    if (!shell.isOpen()) return;
    loadSeq += 1;
    shell.hide();
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
    clearCache: () => {
      loadSeq += 1;
      resetData();
    },
  };
}
