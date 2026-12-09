// @ts-check
/**
 * Unified Patient Results Modal ("Resultados del paciente"):
 * merges SYSLAB HHR, Exalab SSMO, and MMRAD imaging into one chronological feed.
 *
 * Strictly fail-closed & zero-PHI-persisted:
 *  - Reuses headless `clinicalSources` (never prompts permissions silently).
 *  - Unavailable sources show a discreet 1-click "Conectar" chip without blocking the others.
 *  - Exalab PDF & text extraction always runs local RUT verification before display/copy/anamnesis.
 *  - "A Anamnesis" appears strictly for the clinician's own open encounter.
 */
import { el, createModalShell } from "./dom.js";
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

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { UnifiedResultItem, UnifiedSourceKind, UnifiedSourceTab } from "../lib/clinical/unified-results.js"
 * @typedef {{ ok: boolean, loading: boolean, count: number, reason: string }} SourceLoadState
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

  /** @type {Record<UnifiedSourceKind, SourceLoadState>} */
  let sourceState = {
    syslab: { ok: false, loading: false, count: 0, reason: "" },
    exalab: { ok: false, loading: false, count: 0, reason: "" },
    mmrad: { ok: false, loading: false, count: 0, reason: "" },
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
      const raw = /** @type {{ exam?: Record<string, unknown>, primaryReport?: Record<string, unknown> | null }} */ (item.raw);
      const rep = raw.primaryReport;
      if (!rep) return { text: `${item.title} (${item.dateDisplay})`, impression: "" };
      const fetched = await clinicalSources.fetchImagingReportText({
        key: String(rep.key || item.id),
        label: String(rep.label || item.title),
        date: item.dateDisplay,
        pdfUrl: String(rep.pdf_url || ""),
        htmlUrl: String(rep.informe_html_url || ""),
        preloaded: /** @type {import("./clinical-sources.js").MmradParsedReport | null} */ (rep.preloadedReport || null),
      });
      const fullText =
        buildMMRADReportClipboardText({
          examName: String(rep.label || item.title),
          examDate: String(raw.exam?.fecha_examen || ""),
          findings: fetched.findings,
          impression: fetched.impression,
          rawText: fetched.text,
        }) || fetched.text || `${item.title} (${item.dateDisplay})`;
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
      await onCopy(combined, `${items.length} resultado${items.length === 1 ? "" : "s"} copiado${items.length === 1 ? "" : "s"}`);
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
        // Hydrate top 3 orders quietly so abnormal pills appear immediately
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

    await Promise.all([loadSyslab(), loadExalab(), loadMmrad()]);
  }

  /** @param {UnifiedSourceKind} key @param {string} label */
  function buildSourceChip(key, label) {
    const st = sourceState[key];
    const toneClass = st.loading ? "" : st.ok ? "is-ok" : "is-warn";
    const text = st.loading
      ? `${label} · …`
      : st.ok
        ? `${label} (${st.count})`
        : `${label} · Conectar`;
    return el("button", {
      className: `ur-source-chip ${toneClass}`.trim(),
      type: "button",
      dataset: { urSourceJump: key },
      title: st.ok ? `Abrir ${label}` : `${st.reason || "Sin conexión"} — clic para configurar o conectar`,
      text,
      onClick: () => {
        const att = currentAtt;
        close();
        onOpenSourceModal(key, att, { openConfig: !st.ok });
      },
    });
  }

  /** @param {UnifiedResultItem} item @param {boolean} allowAnamnesis */
  function buildItemCard(item, allowAnamnesis) {
    const isSelected = selectedIds.has(item.id);
    const isBusy = busyItemIds.has(item.id);
    const preview = previewTextById.get(item.id) || "";
    const rawMmrad = item.source === "mmrad"
      ? /** @type {{ exam?: Record<string, unknown>, primaryReport?: Record<string, unknown> | null }} */ (item.raw)
      : null;
    const dicomUrl = String(rawMmrad?.exam?.dicom_url || "").trim();

    return el(
      "article",
      {
        className: `ur-card${isSelected ? " is-selected" : ""}`,
        dataset: { urItem: item.id, urSource: item.source },
      },
      [
        el("div", { className: "ur-card-head" }, [
          el("input", {
            className: "ur-check",
            type: "checkbox",
            checked: isSelected,
            "aria-label": `Seleccionar ${item.title}`,
            onChange: () => {
              if (selectedIds.has(item.id)) selectedIds.delete(item.id);
              else selectedIds.add(item.id);
              render();
            },
          }),
          el("div", { className: "ur-card-meta" }, [
            el("span", { className: `ur-source-pill is-${item.source}`, text: item.sourceLabel }),
            el("span", { className: "ur-date", text: item.dateDisplay }),
            item.modality && el("span", { className: "ur-date", text: item.modality }),
          ]),
        ]),
        el("div", { className: "ur-title phi", text: item.title }),
        item.subtitle && el("div", { className: "ur-subtitle", text: item.subtitle }),
        item.abnormalFindings.length > 0 &&
          el(
            "div",
            { className: "ur-abnormals" },
            item.abnormalFindings.slice(0, 6).map((abn) =>
              el("span", { className: "ur-abnormal-chip", text: abn })
            )
          ),
        preview && el("p", { className: "ur-preview phi", text: preview }),
        el("div", { className: "ur-card-actions" }, [
          item.hasPdf &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              disabled: isBusy,
              dataset: { urAction: "pdf" },
              text: isBusy ? "…" : "Ver PDF",
              onClick: () => void handleOpenPdf(item),
            }),
          (item.hasReportHtml || item.source === "exalab") &&
            !preview &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              disabled: isBusy,
              dataset: { urAction: "preview" },
              text: item.source === "mmrad" ? "Ver informe" : "Leer texto",
              onClick: () => void handleTextAction(item, "preview"),
            }),
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            disabled: isBusy,
            dataset: { urAction: "copy" },
            text: "Copiar",
            onClick: () => void handleTextAction(item, "copy"),
          }),
          allowAnamnesis &&
            el("button", {
              className: "syslab-mini-btn is-accent",
              type: "button",
              disabled: isBusy,
              dataset: { urAction: "anamnesis" },
              text: item.source === "mmrad" && item.hasReportHtml ? "Conclusión → Anamnesis" : "A Anamnesis",
              onClick: () =>
                void handleTextAction(
                  item,
                  item.source === "mmrad" && item.hasReportHtml ? "impression" : "anamnesis"
                ),
            }),
          dicomUrl &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              dataset: { urAction: "dicom" },
              text: "Imágenes",
              onClick: () => openExternalUrl(dicomUrl),
            }),
        ]),
      ]
    );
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
    const anyLoading = sourceState.syslab.loading || sourceState.exalab.loading || sourceState.mmrad.loading;
    const patientText = [
      currentAtt?.patientName,
      currentAtt?.rutFormatted || (currentAtt?.rutRaw ? clinical.formatRut(currentAtt.rutRaw) : ""),
    ]
      .filter(Boolean)
      .join(" · ");

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { urClose: "1" },
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: close,
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Resultados del paciente" }),
        patientText && el("span", { className: "order-modal-patient phi", text: patientText }),
      ]),
      el("button", {
        className: "pdf-btn",
        type: "button",
        disabled: anyLoading,
        dataset: { urRefresh: "1" },
        title: "Actualizar SYSLAB, Exalab y MMRAD",
        "aria-label": "Actualizar resultados",
        iconText: ["refresh", anyLoading ? "…" : "Actualizar", 12],
        onClick: () => void loadAllSources({ forceRefresh: true }),
      }),
    ]);

    /** @type {Array<{ id: UnifiedSourceTab, label: string, count: number }>} */
    const tabs = [
      { id: "all", label: "Todos", count: counts.all },
      { id: "syslab", label: "Lab HHR", count: counts.syslab },
      { id: "exalab", label: "Exalab", count: counts.exalab },
      { id: "mmrad", label: "Imágenes", count: counts.mmrad },
    ];

    const body = el("div", { className: "order-modal-body" }, [
      el("div", { className: "ur-sources-bar" }, [
        buildSourceChip("syslab", "Lab HHR"),
        buildSourceChip("exalab", "Exalab SSMO"),
        buildSourceChip("mmrad", "MMRAD"),
        onOpenVisorSsmo &&
          el("button", {
            className: "ur-source-chip is-visor",
            type: "button",
            dataset: { urVisorSsmo: "1" },
            title: "Abrir Visor Clínico SSMO autenticado directo desde Eloísa",
            iconText: ["external", "Visor SSMO", 11],
            onClick: () => void onOpenVisorSsmo(currentAtt),
          }),
      ]),
      el("div", { className: "ur-toolbar" }, [
        el(
          "div",
          { className: "ur-tabs", role: "tablist" },
          tabs.map((t) =>
            el("button", {
              className: `ur-tab${activeTab === t.id ? " is-active" : ""}`,
              type: "button",
              role: "tab",
              "aria-selected": String(activeTab === t.id),
              dataset: { urTab: t.id },
              text: `${t.label} (${t.count})`,
              onClick: () => {
                activeTab = t.id;
                render();
              },
            })
          )
        ),
        el("input", {
          className: "ur-search",
          type: "search",
          value: query,
          placeholder: "Buscar examen, analito o modalidad…",
          "aria-label": "Buscar resultados del paciente",
          dataset: { urSearch: "1" },
          onInput: (/** @type {{ target?: { value?: string } }} */ e) => {
            query = String(e?.target?.value ?? "");
            render();
          },
        }),
      ]),
      selectedIds.size > 0 &&
        el("div", { className: "ur-selection-bar", dataset: { urSelectionBar: "1" } }, [
          el("span", {
            text: `${selectedIds.size} seleccionado${selectedIds.size === 1 ? "" : "s"}`,
          }),
          el("div", { className: "ur-selection-actions" }, [
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              dataset: { urBatchAction: "copy" },
              text: "Copiar resumen",
              onClick: () => void handleSelectedAction("copy"),
            }),
            allowAnamnesis &&
              el("button", {
                className: "syslab-mini-btn is-accent",
                type: "button",
                dataset: { urBatchAction: "anamnesis" },
                text: "A Anamnesis",
                onClick: () => void handleSelectedAction("anamnesis"),
              }),
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              dataset: { urBatchAction: "clear" },
              text: "Limpiar",
              onClick: () => {
                selectedIds.clear();
                render();
              },
            }),
          ]),
        ]),
      filtered.length > 0
        ? el(
            "div",
            { className: "ur-feed" },
            filtered.map((item) => buildItemCard(item, allowAnamnesis))
          )
        : el("p", {
            className: "ur-empty",
            text: anyLoading
              ? "Consultando resultados en SYSLAB, Exalab y MMRAD…"
              : query
                ? "Sin resultados para el filtro ingresado."
                : "Sin resultados disponibles. Conecta una fuente arriba para consultar.",
          }),
    ]);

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
