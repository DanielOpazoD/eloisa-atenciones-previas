/**
 * MMRAD Radiology Images & Reports Modal (`ris.mmrad.cl` + Visualizador Universitas).
 * - Uses the clinician's own live Chrome session via optional_host_permissions (zero stored passwords).
 * - Displays patient radiology studies, expands structured reports (`Hallazgos`/`Impresión`) with
 *   1-click HHR clinical note copy, opens official PDFs in `pdfViewer`, opens Universitas Visor in
 *   a full browser tab, and supports sequential mistyped check-digit rescue verified by patient name.
 * - Bounded in-memory RAM cache purged on logout/clinician switch.
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";
import { base64ToUint8Array, sanitizeDownloadFileName } from "./binary.js";
import {
  MMRAD_HOME_URL,
  MMRAD_DASHBOARD_URL,
  isReportedCtModality,
  cleanRutForMmrad,
  buildMMRADReportClipboardText,
  examKey,
} from "../lib/clinical/mmrad.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

function sanitizeFileName(raw) {
  return sanitizeDownloadFileName(raw, "informe_mmrad");
}

function modalityTone(mod) {
  const m = String(mod || "").trim().toUpperCase();
  if (m === "CT" || m === "TC" || m === "TAC") return "badge-teal";
  if (m === "MR" || m === "RM") return "badge-blue";
  if (m === "US" || m === "ECO") return "badge-amber";
  return "badge-slate";
}

/**
 * Classifies an MMRAD study into its canonical tab (`CT`, `CR`, `US`, or `OTHER`).
 * Digital/conventional radiography (`CR`, `DX`, `RX`, `RG`) groups under `CR`,
 * and ultrasound (`US`, `ECO`) groups under `US`.
 * @param {any} exam
 * @returns {"CT" | "CR" | "US" | "OTHER"}
 */
export function getMmradModalityGroup(exam) {
  if (!exam) return "OTHER";
  if (isReportedCtModality(exam.mod, exam.nombre_examen)) return "CT";
  const m = String(exam.mod || "").trim().toUpperCase();
  if (m === "CR" || m === "DX" || m === "RX" || m === "RG") return "CR";
  if (m === "US" || m === "ECO") return "US";
  const name = String(exam.nombre_examen || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  if (/\b(?:ECO(?:GRAFIA|TOMOGRAFIA)?|ULTRASONIDO|DOPPLER)\b/.test(name)) return "US";
  if (/\b(?:RADIOGRAFIA|RX)\b/.test(name)) return "CR";
  return "OTHER";
}

/**
 * Plain X-rays (`CR`/`DX`) and ultrasounds (`US`) are never reported in MMRAD at HHR,
 * so "Por Informar" / "Pendiente" status badges are suppressed on those modalities.
 * @param {any} exam
 * @returns {boolean}
 */
export function shouldShowMmradEstado(exam) {
  const raw = String(exam?.estado || "").trim();
  if (!raw) return false;
  const group = getMmradModalityGroup(exam);
  if (group === "CR" || group === "US") {
    const norm = raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (/(?:por\s*informar|sin\s*informar|pendiente(?:\s+de\s+informe)?|no\s*informado)/.test(norm)) {
      return false;
    }
  }
  return true;
}

function estadoBadgeTone(exam) {
  const norm = String(exam?.estado || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/\b(?:validado|informado|firmado)\b/.test(norm)) return "badge-teal";
  if (/(?:por\s*informar|pendiente)/.test(norm)) return "badge-amber";
  return "badge-slate";
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   LruCache: any,
 *   clinical: any,
 *   hasPermission: () => Promise<boolean>,
 *   requestPermission: () => Promise<boolean>,
 *   searchExams: (payload: any) => Promise<any>,
 *   fetchReport: (payload: any) => Promise<any>,
 *   fetchPdf: (payload: any) => Promise<any>,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openExternalUrl: (url: string) => void,
 *   onSendToAnamnesisEditor?: ((att: any, draftText: string, draftSourceLabel?: string) => void) | null,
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
  /** @type {any} */
  let currentAtt = null;
  /** @type {any} */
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
  /** @type {"ALL" | "CT" | "CR" | "US" | "OTHER"} */
  let activeModalityTab = "ALL";
  /** @type {any[]} */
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

  /**
   * Returns normalized report descriptors for CT scans ONLY.
   * Plain X-rays (`CR`, `DX`), mammograms (`MG`), etc. are never reported in MMRAD
   * at Hospital Hanga Roa and always return `[]`.
   */
  function getCtReportItems(exam) {
    if (!exam || !isReportedCtModality(exam.mod, exam.nombre_examen)) return [];
    const baseKey = examKey(exam);
    if (Array.isArray(exam.informes) && exam.informes.length > 0) {
      return exam.informes
        .filter((inf) => inf && (inf.informe_html_url || inf.pdf_url))
        .map((inf, idx) => ({
          key: `${baseKey}::${inf.idprestacion || idx}`,
          label: inf.label || exam.nombre_examen || "TAC",
          pdf_url: inf.pdf_url || null,
          informe_html_url: inf.informe_html_url || null,
          preloadedReport: idx === 0 ? exam.report || null : null,
        }));
    }
    if (!exam.informe_html_url && !exam.pdf_url) return [];
    return [
      {
        key: baseKey,
        label: exam.nombre_examen || "TAC",
        pdf_url: exam.pdf_url || null,
        informe_html_url: exam.informe_html_url || null,
        preloadedReport: exam.report || null,
      },
    ];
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
      const cached = examCache.get(cacheKey);
      exams = cached.exams || [];
      altDvSearched = Boolean(cached.altDvSearched);
      altDvPartial = Boolean(cached.altDvPartial);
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
      errorMsg = `Error al consultar MMRAD: ${err && err.message ? err.message : err}`;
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
      reportErrors.set(k, `Error al leer informe: ${err && err.message ? err.message : err}`);
      render();
    }
  }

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
      showToast(`Error al descargar PDF MMRAD: ${err && err.message ? err.message : err}`);
    }
  }

  function buildHeader() {
    const subParts = [
      currentPatientName ? clinical.formatShortPatientName(currentPatientName) : "",
      currentRut ? clinical.formatRut(currentRut) : "",
    ].filter(Boolean);

    return el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { mmradAction: "close" },
        title: "Volver a la vista anterior (Esc)",
        iconText: ["arrowLeft", "Volver"],
        onClick: close,
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("xray", 13)]),
        el("span", { className: "order-modal-title", text: "Imágenes MMRAD" }),
        subParts.length > 0 &&
          el("span", {
            className: "order-count-pill phi",
            title: subParts.join(" · "),
            text: subParts.join(" · "),
          }),
      ]),
      el("div", { className: "mmrad-bar-actions" }, [
        el("button", {
          className: "pdf-btn",
          type: "button",
          disabled: loading || altDvLoading,
          dataset: { mmradAction: "refresh" },
          title: "Actualizar estudios desde MMRAD",
          "aria-label": "Actualizar estudios desde MMRAD",
          icon: "refresh",
          onClick: () => runSearch({ forceRefresh: true, includeAltDv: altDvSearched }),
        }),
        el("button", {
          className: "pdf-btn",
          type: "button",
          dataset: { mmradAction: "open-portal" },
          title: "Abrir portal RIS MMRAD en pestaña nueva",
          iconText: ["external", "RIS", 10, true],
          onClick: () => openExternalUrl(MMRAD_DASHBOARD_URL),
        }),
      ]),
    ]);
  }

  function buildReportCard(exam, reportItem) {
    const k = reportItem.key;
    if (!expandedReportKeys.has(k)) return null;

    if (loadingReportKeys.has(k)) {
      return el("div", { className: "mmrad-report-box" }, [
        el("div", { className: "mmrad-inline-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Leyendo informe estructurado desde MMRAD…" }),
        ]),
      ]);
    }

    const err = reportErrors.get(k);
    if (err) {
      return el("div", { className: "mmrad-report-box inline-error", text: err });
    }

    const report = reportItem.preloadedReport || reportCache.get(k);
    if (!report) {
      return el("div", {
        className: "mmrad-report-box mmrad-empty-note",
        text: "Informe HTML no disponible aún para este estudio.",
      });
    }

    const reportLabel = reportItem.label || exam.nombre_examen;
    const copyText = buildMMRADReportClipboardText({
      examName: reportLabel,
      examDate: exam.fecha_examen,
      title: report.title,
      findings: report.findings,
      impression: report.impression,
      rawText: report.rawText,
    });

    const blocks = [];
    if (report.technique) {
      blocks.push(
        el("div", { className: "mmrad-report-sec" }, [
          el("span", { className: "mmrad-report-label", text: "Técnica" }),
          el("p", { className: "mmrad-report-prose phi", text: report.technique }),
        ])
      );
    }
    if (report.findings) {
      blocks.push(
        el("div", { className: "mmrad-report-sec" }, [
          el("span", { className: "mmrad-report-label", text: "Hallazgos" }),
          el("p", { className: "mmrad-report-prose phi", text: report.findings }),
        ])
      );
    }
    if (report.impression) {
      blocks.push(
        el("div", { className: "mmrad-report-sec is-impression" }, [
          el("span", { className: "mmrad-report-label", text: "Impresión" }),
          el("p", { className: "mmrad-report-prose phi", text: report.impression }),
        ])
      );
    }
    if (!blocks.length && report.rawText) {
      blocks.push(el("p", { className: "mmrad-report-prose phi", text: report.rawText }));
    }

    return el("div", { className: "mmrad-report-box", dataset: { mmradReport: "1" } }, [
      el("div", { className: "mmrad-report-head" }, [
        el("span", { className: "mmrad-report-title phi", text: report.title || reportLabel }),
        el("div", { className: "mmrad-bar-actions" }, [
          copyText &&
            el("button", {
              className: "rx-row-copy-btn",
              type: "button",
              dataset: { mmradAction: "copy-report" },
              iconText: ["copy", "Copiar informe", 10],
              onClick: () => onCopy(copyText, "Informe radiológico copiado (formato ficha)"),
            }),
          copyText &&
            canSendToAnamnesis() &&
            el("button", {
              className: "syslab-mini-btn is-accent",
              type: "button",
              dataset: { mmradAction: "send-anamnesis" },
              title: "Llevar este informe al editor de Anamnesis abierta en Eloísa",
              iconText: ["edit", "A Anamnesis", 10],
              onClick: () => onSendToAnamnesisEditor?.(currentAtt, copyText, "Informe MMRAD"),
            }),
        ]),
      ]),
      ...blocks,
    ]);
  }

  function buildExamCard(exam) {
    const isUniversitas = Boolean(exam.dicom_url && exam.dicom_url.includes("abrirestudio"));
    const ctReports = getCtReportItems(exam);
    const hasMultipleReports = ctReports.length > 1;
    const singleReport = ctReports.length === 1 ? ctReports[0] : null;

    const topActions = [
      singleReport?.informe_html_url &&
        el("button", {
          className: `mmrad-act-btn${expandedReportKeys.has(singleReport.key) ? " is-active" : ""}`,
          type: "button",
          dataset: { mmradExamAction: "report" },
          iconText: ["fileText", expandedReportKeys.has(singleReport.key) ? "Ocultar informe" : "Ver informe", 11],
          onClick: () => handleToggleReport(exam, singleReport),
        }),
      singleReport?.pdf_url &&
        el("button", {
          className: "mmrad-act-btn",
          type: "button",
          disabled: loadingPdfKeys.has(singleReport.key),
          dataset: { mmradExamAction: "pdf" },
          iconText: ["download", loadingPdfKeys.has(singleReport.key) ? "Abriendo…" : "PDF", 11],
          onClick: () => handleOpenPdf(exam, singleReport),
        }),
      exam.dicom_url &&
        el("button", {
          className: "mmrad-act-btn is-primary",
          type: "button",
          dataset: { mmradExamAction: "dicom" },
          title: isUniversitas
            ? "Abrir estudio en Visualizador Universitas (pestaña nueva)"
            : "Abrir visor de imágenes MMRAD (pestaña nueva)",
          iconText: ["xray", isUniversitas ? "Universitas" : "Imágenes", 11],
          onClick: () => openExternalUrl(exam.dicom_url),
        }, [svgIcon("external", 10)]),
    ].filter(Boolean);

    const multiReportNodes = hasMultipleReports
      ? el(
          "div",
          { className: "mmrad-multi-reports", dataset: { mmradMultiReports: "1" } },
          ctReports.map((rep) => {
            const expanded = expandedReportKeys.has(rep.key);
            const pdfBusy = loadingPdfKeys.has(rep.key);
            return el("div", { className: "mmrad-subreport-group" }, [
              el("div", { className: "mmrad-subreport-row" }, [
                el("span", { className: "mmrad-subreport-label phi", text: rep.label }),
                el("div", { className: "mmrad-subreport-actions" }, [
                  rep.informe_html_url &&
                    el("button", {
                      className: `mmrad-act-btn${expanded ? " is-active" : ""}`,
                      type: "button",
                      dataset: { mmradExamAction: "report" },
                      iconText: ["fileText", expanded ? "Ocultar" : "Informe", 11],
                      onClick: () => handleToggleReport(exam, rep),
                    }),
                  rep.pdf_url &&
                    el("button", {
                      className: "mmrad-act-btn",
                      type: "button",
                      disabled: pdfBusy,
                      dataset: { mmradExamAction: "pdf" },
                      iconText: ["download", pdfBusy ? "…" : "PDF", 11],
                      onClick: () => handleOpenPdf(exam, rep),
                    }),
                ]),
              ]),
              buildReportCard(exam, rep),
            ]);
          })
        )
      : null;

    const metaBadges = [
      shouldShowMmradEstado(exam) &&
        el("span", {
          className: `badge ${estadoBadgeTone(exam)}`,
          dataset: { mmradEstado: "1" },
          text: exam.estado,
        }),
      hasMultipleReports &&
        el("span", { className: "badge badge-teal", text: `${ctReports.length} informes TAC` }),
      exam.registered_patient_id &&
        el("span", {
          className: "badge badge-amber phi",
          title: `Registrado en MMRAD como ${exam.registered_patient_id} (${exam.registered_patient_name || ""}). Confirma identidad antes de usar.`,
          text: `DV distinto: ${exam.registered_patient_id}`,
        }),
    ].filter(Boolean);

    return el("article", { className: "mmrad-exam-card", dataset: { mmradExam: "1", mmradGroup: getMmradModalityGroup(exam) } }, [
      el("div", { className: "mmrad-exam-top" }, [
        el("span", {
          className: `badge ${modalityTone(exam.mod)}`,
          text: exam.mod || "IMG",
        }),
        el("span", { className: "mmrad-exam-name phi", text: exam.nombre_examen || "Estudio radiológico" }),
        exam.fecha_examen && el("span", { className: "ps-date-tag", text: exam.fecha_examen }),
      ]),
      metaBadges.length > 0 && el("div", { className: "mmrad-exam-meta" }, metaBadges),
      topActions.length > 0 && el("div", { className: "mmrad-exam-actions" }, topActions),
      singleReport && buildReportCard(exam, singleReport),
      multiReportNodes,
    ]);
  }

  function buildBody() {
    if (needsPermission) {
      return el("div", { className: "mmrad-gate-card", dataset: { mmradState: "permission" } }, [
        el("div", { className: "mmrad-gate-title", text: "Autorizar acceso opcional a MMRAD" }),
        el("p", {
          className: "mmrad-gate-text",
          text: "La extensión reutilizará tu propia sesión activa en ris.mmrad.cl para listar estudios, leer informes y abrir Universitas — sin guardar jamás tu contraseña.",
        }),
        el("button", {
          className: "primary-btn",
          type: "button",
          dataset: { mmradAction: "grant-permission" },
          text: "Autorizar ris.mmrad.cl",
          onClick: () => handleGrantPermission(),
        }),
      ]);
    }

    if (needsLogin) {
      return el("div", { className: "mmrad-gate-card", dataset: { mmradState: "login" } }, [
        el("div", { className: "mmrad-gate-title", text: "Sesión de MMRAD no activa" }),
        el("p", {
          className: "mmrad-gate-text",
          text: "Inicia sesión una vez en ris.mmrad.cl con tu cuenta personal y luego pulsa «Reintentar». Nunca guardamos credenciales en la extensión.",
        }),
        el("div", { className: "mmrad-gate-actions" }, [
          el("button", {
            className: "primary-btn",
            type: "button",
            dataset: { mmradAction: "open-login" },
            iconText: ["external", "Iniciar sesión en MMRAD", 11, true],
            onClick: () => openExternalUrl(MMRAD_HOME_URL),
          }),
          el("button", {
            className: "chip-btn",
            type: "button",
            dataset: { mmradAction: "retry" },
            iconText: ["refresh", "Ya inicié sesión", 11],
            onClick: () => runSearch({ forceRefresh: true }),
          }),
        ]),
      ]);
    }

    const nodes = [];

    if (loading) {
      nodes.push(
        el("div", { className: "detail-skeleton", "aria-busy": "true" }, [
          el("div", { className: "detail-loading-pill" }, [
            el("span", { className: "spinner" }),
            el("span", { text: "Consultando estudios radiológicos en MMRAD…" }),
          ]),
          el("div", { className: "skeleton-line is-w60", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w95", "aria-hidden": "true" }),
          el("div", { className: "skeleton-line is-w78", "aria-hidden": "true" }),
        ])
      );
      return el("div", { className: "mmrad-body" }, nodes);
    }

    if (errorMsg) {
      nodes.push(
        el("div", { className: "inline-error", dataset: { mmradState: "error" } }, [
          el("div", { text: errorMsg }),
          el("button", {
            className: "chip-btn",
            type: "button",
            style: "margin-top:6px",
            dataset: { mmradAction: "retry" },
            text: "Reintentar",
            onClick: () => runSearch({ forceRefresh: true }),
          }),
        ])
      );
    }

    // Toolbar: count + mistyped check-digit rescue CTA
    const counts = { ALL: exams.length, CT: 0, CR: 0, US: 0, OTHER: 0 };
    for (const ex of exams) {
      counts[getMmradModalityGroup(ex)] += 1;
    }
    if (activeModalityTab === "OTHER" && counts.OTHER === 0) {
      activeModalityTab = "ALL";
    }

    const toolbarItems = [
      el("span", {
        className: "mmrad-count-label",
        text: `${exams.length} estudio${exams.length === 1 ? "" : "s"} en MMRAD`,
      }),
    ];
    if (currentPatientName && !altDvSearched) {
      toolbarItems.push(
        el("button", {
          className: "chip-btn",
          type: "button",
          disabled: altDvLoading,
          dataset: { mmradAction: "search-alt-dv" },
          title: "Busca estudios registrados en MMRAD con otro dígito verificador verificando coincidencia de nombre",
          text: altDvLoading ? "Buscando otros DV…" : "Buscar con otro DV",
          onClick: () => runSearch({ forceRefresh: true, includeAltDv: true }),
        })
      );
    } else if (altDvSearched) {
      toolbarItems.push(
        el("span", {
          className: "badge badge-slate",
          text: altDvPartial ? "Otros DV: parcial" : "Otros DV revisados",
        })
      );
    }
    nodes.push(el("div", { className: "mmrad-toolbar" }, toolbarItems));

    // Modality tabs: Todos | CT | CR | US (+ Otros only when present)
    if (exams.length > 0) {
      /** @type {Array<{ id: "ALL" | "CT" | "CR" | "US" | "OTHER", label: string, title: string, tone: string }>} */
      const tabDefs = [
        { id: "ALL", label: "Todos", title: "Todos los estudios", tone: "all" },
        { id: "CT", label: "CT", title: "Tomografías computadas (TAC)", tone: "ct" },
        { id: "CR", label: "CR", title: "Radiografías (CR / DX)", tone: "cr" },
        { id: "US", label: "US", title: "Ecografías (US)", tone: "us" },
      ];
      if (counts.OTHER > 0) {
        tabDefs.push({ id: "OTHER", label: "Otros", title: "Otras modalidades", tone: "other" });
      }
      nodes.push(
        el(
          "div",
          {
            className: "mmrad-tabs",
            role: "tablist",
            "aria-label": "Filtrar estudios por tipo",
          },
          tabDefs.map((tab) => {
            const count = counts[tab.id];
            const isActive = activeModalityTab === tab.id;
            return el(
              "button",
              {
                className: `mmrad-tab is-${tab.tone}${isActive ? " is-active" : ""}${count === 0 ? " is-empty" : ""}`,
                type: "button",
                role: "tab",
                "aria-selected": String(isActive),
                dataset: { mmradTab: tab.id },
                title: tab.title,
                onClick: () => {
                  if (activeModalityTab === tab.id) return;
                  activeModalityTab = tab.id;
                  render();
                },
              },
              [
                el("span", { className: "mmrad-tab-label", text: tab.label }),
                el("span", { className: "mmrad-tab-count", text: String(count) }),
              ]
            );
          })
        )
      );
    }

    if (exams.length > 4) {
      const searchInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "mmrad-filter-input",
          type: "search",
          placeholder: "Buscar por nombre o fecha (ej: tórax, abdomen, 2026)…",
          dataset: { mmradInput: "filter" },
          value: filterText,
          onInput: (e) => {
            filterText = e.target.value;
            render();
          },
        })
      );
      searchInput.value = filterText;
      nodes.push(searchInput);
    }

    const q = clinical.stripAccents(filterText || "").toLowerCase().trim();
    const baseExams =
      activeModalityTab === "ALL"
        ? exams
        : exams.filter((ex) => getMmradModalityGroup(ex) === activeModalityTab);
    const visibleExams = q
      ? baseExams.filter((ex) => {
          const visibleEstado = shouldShowMmradEstado(ex) ? ex.estado || "" : "";
          const hay = clinical
            .stripAccents(`${ex.nombre_examen || ""} ${ex.mod || ""} ${ex.fecha_examen || ""} ${visibleEstado}`)
            .toLowerCase();
          return hay.includes(q);
        })
      : baseExams;

    if (!errorMsg && visibleExams.length === 0) {
      const tabEmptyMsg =
        activeModalityTab === "ALL"
          ? "Ningún estudio coincide con el filtro actual."
          : q
            ? `Ningún estudio ${activeModalityTab === "OTHER" ? "de otras modalidades" : activeModalityTab} coincide con «${filterText.trim()}».`
            : `No hay estudios ${activeModalityTab === "OTHER" ? "de otras modalidades" : activeModalityTab} registrados para este paciente.`;
      nodes.push(
        el("div", {
          className: "mmrad-empty-note",
          text:
            exams.length === 0
              ? "No se encontraron estudios radiológicos en MMRAD para este RUT. Si sospechas un dígito verificador mal digitado, prueba «Buscar con otro DV»."
              : tabEmptyMsg,
        })
      );
    } else {
      for (const exam of visibleExams) {
        nodes.push(buildExamCard(exam));
      }
    }

    return el("div", { className: "mmrad-body" }, nodes);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const prevBody = modalEl.querySelector?.(".mmrad-body");
    const prevScrollTop =
      prevBody && typeof prevBody.scrollTop === "number" ? prevBody.scrollTop : 0;
    const activeEl =
      typeof document !== "undefined" ? /** @type {any} */ (document.activeElement) : null;
    const filterWasFocused = Boolean(activeEl?.dataset?.mmradInput === "filter");
    const filterSelStart = filterWasFocused ? activeEl.selectionStart : null;
    const filterSelEnd = filterWasFocused ? activeEl.selectionEnd : null;

    const nextBody = buildBody();
    modalEl.replaceChildren(buildHeader(), nextBody);

    if (prevScrollTop > 0 && nextBody && typeof nextBody.scrollTop === "number") {
      nextBody.scrollTop = prevScrollTop;
    }
    if (filterWasFocused) {
      const nextFilter = /** @type {any} */ (
        nextBody?.querySelector?.('[data-mmrad-input="filter"]')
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
