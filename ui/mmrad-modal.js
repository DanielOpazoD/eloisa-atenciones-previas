/**
 * MMRAD Radiology Images & Reports Modal (`ris.mmrad.cl` + Visualizador Universitas).
 * - Uses the clinician's own live Chrome session via optional_host_permissions (zero stored passwords).
 * - Displays patient radiology studies, expands structured reports (`Hallazgos`/`Impresión`) with
 *   1-click HHR clinical note copy, opens official PDFs in `pdfViewer`, opens Universitas Visor in
 *   a full browser tab, and supports sequential mistyped check-digit rescue verified by patient name.
 * - Bounded in-memory RAM cache purged on logout/clinician switch.
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";
import {
  MMRAD_HOME_URL,
  MMRAD_DASHBOARD_URL,
  cleanRutForMmrad,
  buildMMRADReportClipboardText,
  examKey,
} from "../lib/clinical/mmrad.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function modalityTone(mod) {
  const m = String(mod || "").trim().toUpperCase();
  if (m === "CT" || m === "TC" || m === "TAC") return "badge-teal";
  if (m === "MR" || m === "RM") return "badge-blue";
  if (m === "US" || m === "ECO") return "badge-amber";
  return "badge-slate";
}

function sanitizeFileName(raw) {
  return String(raw || "informe_mmrad")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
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

  async function handleToggleReport(exam) {
    const k = examKey(exam);
    if (expandedReportKeys.has(k)) {
      expandedReportKeys.delete(k);
      render();
      return;
    }

    expandedReportKeys.add(k);
    if (exam.report || reportCache.has(k) || !exam.informe_html_url) {
      render();
      return;
    }

    loadingReportKeys.add(k);
    reportErrors.delete(k);
    render();

    const token = requestSeq;
    try {
      const res = await fetchReport({ reportUrl: exam.informe_html_url });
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

  async function handleOpenPdf(exam) {
    if (!exam.pdf_url) return;
    const k = examKey(exam);
    if (loadingPdfKeys.has(k)) return;
    loadingPdfKeys.add(k);
    render();

    const token = requestSeq;
    const fileName = `${sanitizeFileName(exam.nombre_examen || "informe_mmrad")}.pdf`;
    try {
      const res = await fetchPdf({ pdfUrl: exam.pdf_url, fileName });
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
        title: [exam.nombre_examen, exam.fecha_examen].filter(Boolean).join(" · ") || "Informe MMRAD",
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
        text: "← Volver",
        onClick: close,
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("scan", 13)]),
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
          text: "↻",
          onClick: () => runSearch({ forceRefresh: true, includeAltDv: altDvSearched }),
        }),
        el("button", {
          className: "pdf-btn",
          type: "button",
          dataset: { mmradAction: "open-portal" },
          title: "Abrir portal RIS MMRAD en pestaña nueva",
          text: "RIS ↗",
          onClick: () => openExternalUrl(MMRAD_DASHBOARD_URL),
        }),
      ]),
    ]);
  }

  function buildReportCard(exam, k) {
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

    const report = exam.report || reportCache.get(k);
    if (!report) {
      return el("div", {
        className: "mmrad-report-box mmrad-empty-note",
        text: "Informe HTML no disponible aún para este estudio.",
      });
    }

    const copyText = buildMMRADReportClipboardText({
      examName: exam.nombre_examen,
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
        el("span", { className: "mmrad-report-title phi", text: report.title || exam.nombre_examen }),
        copyText &&
          el("button", {
            className: "rx-row-copy-btn",
            type: "button",
            dataset: { mmradAction: "copy-report" },
            text: "📋 Copiar informe",
            onClick: () => onCopy(copyText, "Informe radiológico copiado (formato ficha)"),
          }),
      ]),
      ...blocks,
    ]);
  }

  function buildExamCard(exam) {
    const k = examKey(exam);
    const expanded = expandedReportKeys.has(k);
    const pdfBusy = loadingPdfKeys.has(k);
    const isUniversitas = Boolean(exam.dicom_url && exam.dicom_url.includes("abrirestudio"));

    const actions = [
      exam.informe_html_url &&
        el("button", {
          className: `mmrad-act-btn${expanded ? " is-active" : ""}`,
          type: "button",
          dataset: { mmradExamAction: "report" },
          text: expanded ? "Ocultar informe" : "📄 Ver informe",
          onClick: () => handleToggleReport(exam),
        }),
      exam.pdf_url &&
        el("button", {
          className: "mmrad-act-btn",
          type: "button",
          disabled: pdfBusy,
          dataset: { mmradExamAction: "pdf" },
          text: pdfBusy ? "Abriendo…" : "⬇ PDF",
          onClick: () => handleOpenPdf(exam),
        }),
      exam.dicom_url &&
        el("button", {
          className: "mmrad-act-btn is-primary",
          type: "button",
          dataset: { mmradExamAction: "dicom" },
          title: isUniversitas
            ? "Abrir estudio en Visualizador Universitas (pestaña nueva)"
            : "Abrir visor de imágenes MMRAD (pestaña nueva)",
          text: isUniversitas ? "🩻 Universitas ↗" : "🩻 Imágenes ↗",
          onClick: () => openExternalUrl(exam.dicom_url),
        }),
    ].filter(Boolean);

    return el("article", { className: "mmrad-exam-card", dataset: { mmradExam: "1" } }, [
      el("div", { className: "mmrad-exam-top" }, [
        el("span", {
          className: `badge ${modalityTone(exam.mod)}`,
          text: exam.mod || "IMG",
        }),
        el("span", { className: "mmrad-exam-name phi", text: exam.nombre_examen || "Estudio radiológico" }),
        exam.fecha_examen && el("span", { className: "ps-date-tag", text: exam.fecha_examen }),
      ]),
      el("div", { className: "mmrad-exam-meta" }, [
        exam.estado && el("span", { className: "badge badge-slate", text: exam.estado }),
        exam.registered_patient_id &&
          el("span", {
            className: "badge badge-amber phi",
            title: `Registrado en MMRAD como ${exam.registered_patient_id} (${exam.registered_patient_name || ""}). Confirma identidad antes de usar.`,
            text: `DV distinto: ${exam.registered_patient_id}`,
          }),
      ]),
      actions.length > 0 && el("div", { className: "mmrad-exam-actions" }, actions),
      buildReportCard(exam, k),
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
            text: "Iniciar sesión en MMRAD ↗",
            onClick: () => openExternalUrl(MMRAD_HOME_URL),
          }),
          el("button", {
            className: "chip-btn",
            type: "button",
            dataset: { mmradAction: "retry" },
            text: "↻ Ya inicié sesión",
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

    // Toolbar: count + optional search filter + mistyped check-digit rescue CTA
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

    if (exams.length > 4) {
      const searchInput = /** @type {HTMLInputElement} */ (
        el("input", {
          className: "mmrad-filter-input",
          type: "search",
          placeholder: "Filtrar por examen o modalidad (ej: TAC, tórax, RX)…",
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
    const visibleExams = q
      ? exams.filter((ex) => {
          const hay = clinical
            .stripAccents(`${ex.nombre_examen || ""} ${ex.mod || ""} ${ex.fecha_examen || ""} ${ex.estado || ""}`)
            .toLowerCase();
          return hay.includes(q);
        })
      : exams;

    if (!errorMsg && visibleExams.length === 0) {
      nodes.push(
        el("div", {
          className: "mmrad-empty-note",
          text:
            exams.length === 0
              ? "No se encontraron estudios radiológicos en MMRAD para este RUT. Si sospechas un dígito verificador mal digitado, prueba «Buscar con otro DV»."
              : "Ningún estudio coincide con el filtro actual.",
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
    modalEl.replaceChildren(buildHeader(), buildBody());
  }

  async function open(att) {
    if (!modalEl || !att) return;
    if (!openFlag) focusRestorer.capture();
    const nextRut = cleanRutForMmrad(att.rutRaw || att.rutFormatted || "");
    const rutChanged = nextRut !== currentRut;
    currentAtt = att;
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
