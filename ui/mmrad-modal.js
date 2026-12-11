/**
 * MMRAD Radiology Images & Reports Modal controller (`ris.mmrad.cl` + Visualizador Universitas).
 * - Uses the clinician's own live browser session via optional host permissions (zero stored passwords).
 * - Owns search/report/PDF orchestration, sequential check-digit rescue, and bounded RAM caches.
 * - Pure DOM view rendering lives in `ui/mmrad-results-view.js`.
 */
import { createFocusRestorer } from "./dom.js";
import { base64ToUint8Array, sanitizeDownloadFileName } from "./binary.js";
import { cleanRutForMmrad } from "../lib/clinical/mmrad.js";
import Contracts from "../lib/clinical/contracts.js";
import {
  buildMmradHeader,
  buildMmradBody,
  getMmradModalityGroup,
  shouldShowMmradEstado,
} from "./mmrad-results-view.js";

export { getMmradModalityGroup, shouldShowMmradEstado };

const { ERROR_CODES } = Contracts;

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").SanitizedSession} SanitizedSession
 * @typedef {"ALL" | "CT" | "CR" | "US" | "OTHER"} MmradModalityTab
 * @typedef {{
 *   key: string,
 *   label?: string,
 *   informe_html_url?: string,
 *   pdf_url?: string,
 *   preloadedReport?: Record<string, unknown> | null,
 * }} MmradReportItem
 * @typedef {{
 *   nombre_examen?: string,
 *   fecha_examen?: string,
 *   modalidad?: string,
 *   estado?: string,
 *   reports?: MmradReportItem[],
 *   [key: string]: unknown,
 * }} MmradExam
 */

/** @param {string} raw */
function sanitizeFileName(raw) {
  return sanitizeDownloadFileName(raw, "informe_mmrad");
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   LruCache: new (maxEntries?: number) => { has: (key: string) => boolean, get: (key: string) => unknown, set: (key: string, value: unknown) => void, clear: () => void },
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   hasPermission: () => Promise<boolean>,
 *   requestPermission: () => Promise<boolean>,
 *   searchExams: (payload: { rut: string, patientName: string, includeAltDv?: boolean }) => Promise<{ ok?: boolean, code?: string, error?: string, examenes?: MmradExam[], check_digit_search?: string } | null>,
 *   fetchReport: (payload: { reportUrl: string }) => Promise<{ ok?: boolean, code?: string, error?: string, report?: Record<string, unknown> } | null>,
 *   fetchPdf: (payload: { pdfUrl: string, fileName: string }) => Promise<{ ok?: boolean, code?: string, error?: string, base64?: string, fileName?: string } | null>,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openExternalUrl: (url: string) => void,
 *   onSendToAnamnesisEditor?: ((att: Attention | null, draftText: string, draftSourceLabel?: string) => void) | null,
 *   onCopy: (text: string, msg: string) => Promise<void> | void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createMmradModal({
  modalEl,
  LruCache,
  clinical,
  hasPermission,
  requestPermission,
  searchExams,
  fetchReport,
  fetchPdf,
  openPdfBytes,
  openExternalUrl,
  onSendToAnamnesisEditor = null,
  onCopy,
  showToast,
}) {
  const focusRestorer = createFocusRestorer();
  const examCache = new LruCache(30);
  const reportCache = new LruCache(60);

  let openFlag = false;
  let requestSeq = 0;
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  let currentRut = "";
  let currentPatientName = "";
  let loading = false;
  let altDvLoading = false;
  let altDvSearched = false;
  let altDvPartial = false;
  let needsPermission = false;
  let needsLogin = false;
  let errorMsg = "";
  let filterText = "";
  /** @type {MmradModalityTab} */
  let activeModalityTab = "ALL";
  /** @type {MmradExam[]} */
  let exams = [];
  /** @type {Set<string>} */
  let expandedReportKeys = new Set();
  /** @type {Set<string>} */
  let loadingReportKeys = new Set();
  /** @type {Set<string>} */
  let loadingPdfKeys = new Set();
  /** @type {Map<string, string>} */
  let reportErrors = new Map();

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
    );
  }

  function isOpen() {
    return openFlag;
  }

  function clearCache() {
    requestSeq += 1;
    examCache.clear();
    reportCache.clear();
    exams = [];
    expandedReportKeys = new Set();
    loadingReportKeys = new Set();
    loadingPdfKeys = new Set();
    reportErrors = new Map();
    altDvSearched = false;
    altDvPartial = false;
    filterText = "";
    activeModalityTab = "ALL";
    errorMsg = "";
  }

  function close() {
    if (!openFlag) return;
    requestSeq += 1;
    openFlag = false;
    loading = false;
    altDvLoading = false;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    focusRestorer.restore();
  }

  async function runSearch({ forceRefresh = false, includeAltDv = false } = {}) {
    if (!currentRut) {
      errorMsg = "Este paciente no tiene un RUT válido registrado para consultar MMRAD.";
      render();
      return;
    }

    const token = ++requestSeq;
    const cacheKey = `${currentRut}`;
    if (!forceRefresh && !includeAltDv && examCache.has(cacheKey)) {
      const cached = /** @type {{ exams?: MmradExam[], altDvSearched?: boolean, altDvPartial?: boolean } | undefined} */ (
        examCache.get(cacheKey)
      );
      exams = cached?.exams || [];
      altDvSearched = Boolean(cached?.altDvSearched);
      altDvPartial = Boolean(cached?.altDvPartial);
      needsPermission = false;
      needsLogin = false;
      errorMsg = "";
      loading = false;
      render();
      return;
    }

    const granted = await hasPermission();
    if (token !== requestSeq) return;
    if (!granted) {
      needsPermission = true;
      needsLogin = false;
      loading = false;
      altDvLoading = false;
      errorMsg = "";
      render();
      return;
    }

    needsPermission = false;
    needsLogin = false;
    errorMsg = "";
    if (includeAltDv) altDvLoading = true;
    else loading = true;
    render();

    try {
      const res = await searchExams({
        rut: currentRut,
        patientName: currentPatientName,
        includeAltDv,
      });
      if (token !== requestSeq) return;

      loading = false;
      altDvLoading = false;

      if (!res || !res.ok) {
        if (res?.code === ERROR_CODES.MMRAD_PERMISSION_DENIED) {
          needsPermission = true;
        } else if (res?.code === ERROR_CODES.MMRAD_NOT_LOGGED_IN) {
          needsLogin = true;
        } else {
          errorMsg = (res && res.error) || "No se pudieron consultar los estudios en MMRAD.";
        }
        render();
        return;
      }

      exams = Array.isArray(res.examenes) ? res.examenes : [];
      if (includeAltDv) {
        altDvSearched = true;
        altDvPartial = res.check_digit_search === "partial";
      }
      examCache.set(cacheKey, { exams, altDvSearched, altDvPartial });
      render();
    } catch (err) {
      if (token !== requestSeq) return;
      loading = false;
      altDvLoading = false;
      errorMsg = `Error al consultar MMRAD: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  }

  async function handleGrantPermission() {
    const granted = await requestPermission();
    if (!granted) {
      showToast("Permiso para ris.mmrad.cl no otorgado");
      return;
    }
    needsPermission = false;
    await runSearch({ forceRefresh: true });
  }

  /** @param {MmradExam} exam @param {MmradReportItem} reportItem */
  async function handleToggleReport(exam, reportItem) {
    const k = reportItem.key;
    if (expandedReportKeys.has(k)) {
      expandedReportKeys.delete(k);
      render();
      return;
    }

    expandedReportKeys.add(k);
    if (reportItem.preloadedReport || reportCache.has(k) || !reportItem.informe_html_url) {
      render();
      return;
    }

    loadingReportKeys.add(k);
    reportErrors.delete(k);
    render();

    const token = requestSeq;
    try {
      const res = await fetchReport({ reportUrl: reportItem.informe_html_url });
      if (token !== requestSeq) return;
      loadingReportKeys.delete(k);
      if (!res || !res.ok) {
        if (res?.code === ERROR_CODES.MMRAD_NOT_LOGGED_IN) {
          needsLogin = true;
        } else {
          reportErrors.set(k, (res && res.error) || "No se pudo cargar el informe.");
        }
      } else if (res.report) {
        reportCache.set(k, res.report);
      }
      render();
    } catch (err) {
      if (token !== requestSeq) return;
      loadingReportKeys.delete(k);
      reportErrors.set(k, `Error al leer informe: ${err instanceof Error ? err.message : String(err)}`);
      render();
    }
  }

  /** @param {MmradExam} exam @param {MmradReportItem} reportItem */
  async function handleOpenPdf(exam, reportItem) {
    if (!reportItem?.pdf_url) return;
    const k = reportItem.key;
    if (loadingPdfKeys.has(k)) return;
    loadingPdfKeys.add(k);
    render();

    const token = requestSeq;
    const titleLabel = reportItem.label || exam.nombre_examen || "informe_mmrad";
    const fileName = `${sanitizeFileName(titleLabel)}.pdf`;
    try {
      const res = await fetchPdf({ pdfUrl: reportItem.pdf_url, fileName });
      if (token !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();
      if (!res || !res.ok || !res.base64) {
        if (res?.code === ERROR_CODES.MMRAD_NOT_LOGGED_IN) {
          needsLogin = true;
          render();
          return;
        }
        showToast((res && res.error) || "No se pudo descargar el PDF de MMRAD");
        return;
      }
      const bytes = base64ToUint8Array(res.base64);
      openPdfBytes({
        bytes,
        title: [titleLabel, exam.fecha_examen].filter(Boolean).join(" · ") || "Informe MMRAD",
        fileName: res.fileName || fileName,
      });
    } catch (err) {
      if (token !== requestSeq) return;
      loadingPdfKeys.delete(k);
      render();
      showToast(`Error al descargar PDF MMRAD: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  function buildViewSnapshot() {
    return {
      clinical,
      currentPatientName,
      currentRut,
      loading,
      altDvLoading,
      altDvSearched,
      altDvPartial,
      needsPermission,
      needsLogin,
      errorMsg,
      filterText,
      activeModalityTab,
      exams,
      expandedReportKeys,
      loadingReportKeys,
      loadingPdfKeys,
      reportErrors,
      reportCache,
      canSendToAnamnesis: canSendToAnamnesis(),
    };
  }

  const viewActions = {
    onClose: close,
    onRefresh: () => runSearch({ forceRefresh: true, includeAltDv: altDvSearched }),
    onRetry: () => runSearch({ forceRefresh: true }),
    onSearchAltDv: () => runSearch({ forceRefresh: true, includeAltDv: true }),
    onGrantPermission: () => handleGrantPermission(),
    onOpenExternalUrl: (/** @type {string} */ url) => openExternalUrl(url),
    onToggleReport: (/** @type {MmradExam} */ exam, /** @type {MmradReportItem} */ rep) =>
      handleToggleReport(exam, rep),
    onOpenPdf: (/** @type {MmradExam} */ exam, /** @type {MmradReportItem} */ rep) =>
      handleOpenPdf(exam, rep),
    onCopy: (/** @type {string} */ text, /** @type {string} */ msg) => onCopy(text, msg),
    onSendToAnamnesis: (/** @type {string} */ text, /** @type {string} */ sourceLabel = "Informe MMRAD") =>
      onSendToAnamnesisEditor?.(currentAtt, text, sourceLabel),
    onTabChange: (/** @type {MmradModalityTab} */ tabId) => {
      if (activeModalityTab === tabId) return;
      activeModalityTab = tabId;
      render();
    },
    onFilterChange: (/** @type {string} */ val) => {
      filterText = val;
      render();
    },
  };

  function render() {
    if (!openFlag || !modalEl) return;
    const prevBody = modalEl.querySelector?.(".mmrad-body");
    const prevScrollTop =
      prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {HTMLInputElement | null} */ (document.activeElement) : null;
    const filterWasFocused = Boolean(activeEl?.dataset?.mmradInput === "filter");
    const filterSelStart = filterWasFocused && activeEl ? activeEl.selectionStart : null;
    const filterSelEnd = filterWasFocused && activeEl ? activeEl.selectionEnd : null;

    const view = buildViewSnapshot();
    const nextBody = buildMmradBody(view, viewActions);
    modalEl.replaceChildren(buildMmradHeader(view, viewActions), nextBody);

    if (prevScrollTop > 0 && nextBody && typeof nextBody.scrollTop === "number") {
      nextBody.scrollTop = prevScrollTop;
    }
    if (filterWasFocused) {
      const nextFilter = /** @type {HTMLInputElement | null} */ (
        nextBody?.querySelector?.('[data-mmrad-input="filter"]') ?? null
      );
      if (nextFilter && typeof nextFilter.focus === "function") {
        nextFilter.focus();
        if (
          typeof filterSelStart === "number" &&
          typeof filterSelEnd === "number" &&
          typeof nextFilter.setSelectionRange === "function"
        ) {
          nextFilter.setSelectionRange(filterSelStart, filterSelEnd);
        }
      }
    }
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  async function open(att, session = null) {
    if (!modalEl || !att) return;
    if (!openFlag) focusRestorer.capture();
    const nextRut = cleanRutForMmrad(att.rutRaw || att.rutFormatted || "");
    const rutChanged = nextRut !== currentRut;
    currentAtt = att;
    currentSession = session || currentSession;
    currentRut = nextRut;
    currentPatientName = att.patientName || "";
    if (rutChanged) {
      exams = [];
      expandedReportKeys = new Set();
      loadingReportKeys = new Set();
      loadingPdfKeys = new Set();
      reportErrors = new Map();
      altDvSearched = false;
      altDvPartial = false;
      filterText = "";
      activeModalityTab = "ALL";
      errorMsg = "";
    }
    openFlag = true;
    modalEl.classList.remove("hidden");
    render();
    const closeBtn = modalEl.querySelector('[data-mmrad-action="close"]');
    if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
      /** @type {HTMLElement} */ (closeBtn).focus();
    }
    await runSearch({ forceRefresh: false });
  }

  return {
    open,
    close,
    isOpen,
    clearCache,
  };
}
