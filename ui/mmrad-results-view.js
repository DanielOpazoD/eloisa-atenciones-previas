/**
 * Pure stateless DOM builders for the MMRAD Radiology Modal (`ui/mmrad-modal.js`).
 * Owns header bar, permission/login gates, modality tabs, filter bar, study cards,
 * and structured report boxes — zero network calls, zero mutable controller state.
 */
import { el, svgIcon } from "./dom.js";
import {
  MMRAD_HOME_URL,
  MMRAD_DASHBOARD_URL,
  isReportedCtModality,
  buildMMRADReportClipboardText,
  buildMMRADImpressionClipboardText,
  getMmradCtReportItems,
} from "../lib/clinical/mmrad.js";

/**
 * @typedef {"ALL" | "CT" | "CR" | "US" | "OTHER"} MmradModalityTab
 * @typedef {{
 *   title?: string,
 *   technique?: string,
 *   findings?: string,
 *   impression?: string,
 *   rawText?: string,
 *   [key: string]: unknown,
 * }} MmradParsedReport
 * @typedef {{
 *   key: string,
 *   label?: string,
 *   informe_html_url?: string,
 *   pdf_url?: string,
 *   preloadedReport?: MmradParsedReport | null,
 * }} MmradReportItem
 * @typedef {{
 *   mod?: string,
 *   nombre_examen?: string,
 *   fecha_examen?: string,
 *   estado?: string,
 *   dicom_url?: string,
 *   registered_patient_id?: string,
 *   registered_patient_name?: string,
 *   [key: string]: unknown,
 * }} MmradExam
 * @typedef {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   currentPatientName: string,
 *   currentRut: string,
 *   loading: boolean,
 *   altDvLoading: boolean,
 *   altDvSearched: boolean,
 *   altDvPartial: boolean,
 *   needsPermission: boolean,
 *   needsLogin: boolean,
 *   errorMsg: string,
 *   filterText: string,
 *   activeModalityTab: MmradModalityTab,
 *   exams: MmradExam[],
 *   expandedReportKeys: Set<string>,
 *   loadingReportKeys: Set<string>,
 *   loadingPdfKeys: Set<string>,
 *   reportErrors: Map<string, string>,
 *   reportCache: { get: (key: string) => unknown },
 *   canSendToAnamnesis: boolean,
 * }} MmradViewState
 * @typedef {{
 *   onClose: () => void,
 *   onRefresh: () => void,
 *   onRetry: () => void,
 *   onSearchAltDv: () => void,
 *   onGrantPermission: () => void,
 *   onOpenExternalUrl: (url: string) => void,
 *   onToggleReport: (exam: MmradExam, rep: MmradReportItem) => void,
 *   onOpenPdf: (exam: MmradExam, rep: MmradReportItem) => void,
 *   onCopy: (text: string, msg: string) => void,
 *   onSendToAnamnesis: (text: string, sourceLabel?: string) => void,
 *   onTabChange: (tabId: MmradModalityTab) => void,
 *   onFilterChange: (val: string) => void,
 * }} MmradViewActions
 */

/** @param {string | null | undefined} mod */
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
 * @param {MmradExam | null | undefined} exam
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
 * @param {MmradExam | null | undefined} exam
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

/** @param {MmradExam | null | undefined} exam */
function estadoBadgeTone(exam) {
  const norm = String(exam?.estado || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (/\b(?:validado|informado|firmado)\b/.test(norm)) return "badge-teal";
  if (/(?:por\s*informar|pendiente)/.test(norm)) return "badge-amber";
  return "badge-slate";
}

/** @param {MmradViewState} view @param {MmradViewActions} actions */
export function buildMmradHeader(view, actions) {
  const subParts = [
    view.currentPatientName ? view.clinical.formatShortPatientName(view.currentPatientName) : "",
    view.currentRut ? view.clinical.formatRut(view.currentRut) : "",
  ].filter(Boolean);

  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { mmradAction: "close" },
      title: "Volver a la vista anterior (Esc)",
      iconText: ["arrowLeft", "Volver"],
      onClick: actions.onClose,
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
        disabled: view.loading || view.altDvLoading,
        dataset: { mmradAction: "refresh" },
        title: "Actualizar estudios desde MMRAD",
        "aria-label": "Actualizar estudios desde MMRAD",
        icon: "refresh",
        onClick: actions.onRefresh,
      }),
      el("button", {
        className: "pdf-btn",
        type: "button",
        dataset: { mmradAction: "open-portal" },
        title: "Abrir portal RIS MMRAD en pestaña nueva",
        iconText: ["external", "RIS", 10, true],
        onClick: () => actions.onOpenExternalUrl(MMRAD_DASHBOARD_URL),
      }),
    ]),
  ]);
}

/** @param {MmradExam} exam @param {MmradReportItem} reportItem @param {MmradViewState} view @param {MmradViewActions} actions */
function buildReportCard(exam, reportItem, view, actions) {
  const k = reportItem.key;
  if (!view.expandedReportKeys.has(k)) return null;

  if (view.loadingReportKeys.has(k)) {
    return el("div", { className: "mmrad-report-box" }, [
      el("div", { className: "mmrad-inline-loading" }, [
        el("span", { className: "spinner spinner-xs" }),
        el("span", { text: "Leyendo informe estructurado desde MMRAD…" }),
      ]),
    ]);
  }

  const err = view.reportErrors.get(k);
  if (err) {
    return el("div", { className: "mmrad-report-box inline-error", text: err });
  }

  const report = /** @type {MmradParsedReport | null | undefined} */ (
    reportItem.preloadedReport || view.reportCache.get(k)
  );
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
  const impressionText = report.impression
    ? buildMMRADImpressionClipboardText({
        examName: reportLabel,
        examDate: exam.fecha_examen,
        title: report.title,
        impression: report.impression,
      })
    : null;
  const showImpressionOnlyBtn = Boolean(
    impressionText && report.findings && impressionText !== copyText
  );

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
            onClick: () => actions.onCopy(copyText, "Informe radiológico copiado (formato ficha)"),
          }),
        showImpressionOnlyBtn &&
          view.canSendToAnamnesis &&
          el("button", {
            className: "syslab-mini-btn is-accent",
            type: "button",
            dataset: { mmradAction: "send-impression-anamnesis" },
            title: "Llevar solo la impresión/conclusión al editor de Anamnesis abierta en Eloísa",
            iconText: ["edit", "Conclusión → Anamnesis", 10],
            onClick: () =>
              actions.onSendToAnamnesis(/** @type {string} */ (impressionText), "Conclusión MMRAD"),
          }),
        copyText &&
          view.canSendToAnamnesis &&
          el("button", {
            className: "syslab-mini-btn is-accent",
            type: "button",
            dataset: { mmradAction: "send-anamnesis" },
            title: "Llevar este informe al editor de Anamnesis abierta en Eloísa",
            iconText: ["edit", "A Anamnesis", 10],
            onClick: () => actions.onSendToAnamnesis(copyText, "Informe MMRAD"),
          }),
      ]),
    ]),
    ...blocks,
  ]);
}

/** @param {MmradExam} exam @param {MmradViewState} view @param {MmradViewActions} actions */
function buildExamCard(exam, view, actions) {
  const isUniversitas = Boolean(exam.dicom_url && exam.dicom_url.includes("abrirestudio"));
  const ctReports = getMmradCtReportItems(exam);
  const hasMultipleReports = ctReports.length > 1;
  const singleReport = ctReports.length === 1 ? ctReports[0] : null;
  const dicomUrl = exam.dicom_url || "";

  const topActions = [
    singleReport?.informe_html_url &&
      el("button", {
        className: `mmrad-act-btn${view.expandedReportKeys.has(singleReport.key) ? " is-active" : ""}`,
        type: "button",
        dataset: { mmradExamAction: "report" },
        iconText: ["fileText", view.expandedReportKeys.has(singleReport.key) ? "Ocultar informe" : "Ver informe", 11],
        onClick: () => actions.onToggleReport(exam, singleReport),
      }),
    singleReport?.pdf_url &&
      el("button", {
        className: "mmrad-act-btn",
        type: "button",
        disabled: view.loadingPdfKeys.has(singleReport.key),
        dataset: { mmradExamAction: "pdf" },
        iconText: ["download", view.loadingPdfKeys.has(singleReport.key) ? "Abriendo…" : "PDF", 11],
        onClick: () => actions.onOpenPdf(exam, singleReport),
      }),
    dicomUrl &&
      el(
        "button",
        {
          className: "mmrad-act-btn is-primary",
          type: "button",
          dataset: { mmradExamAction: "dicom" },
          title: isUniversitas
            ? "Abrir estudio en Visualizador Universitas (pestaña nueva)"
            : "Abrir visor de imágenes MMRAD (pestaña nueva)",
          iconText: ["xray", isUniversitas ? "Universitas" : "Imágenes", 11],
          onClick: () => actions.onOpenExternalUrl(dicomUrl),
        },
        [svgIcon("external", 10)]
      ),
  ].filter(Boolean);

  const multiReportNodes = hasMultipleReports
    ? el(
        "div",
        { className: "mmrad-multi-reports", dataset: { mmradMultiReports: "1" } },
        ctReports.map((/** @type {MmradReportItem} */ rep) => {
          const expanded = view.expandedReportKeys.has(rep.key);
          const pdfBusy = view.loadingPdfKeys.has(rep.key);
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
                    onClick: () => actions.onToggleReport(exam, rep),
                  }),
                rep.pdf_url &&
                  el("button", {
                    className: "mmrad-act-btn",
                    type: "button",
                    disabled: pdfBusy,
                    dataset: { mmradExamAction: "pdf" },
                    iconText: ["download", pdfBusy ? "…" : "PDF", 11],
                    onClick: () => actions.onOpenPdf(exam, rep),
                  }),
              ]),
            ]),
            buildReportCard(exam, rep, view, actions),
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
    singleReport && buildReportCard(exam, singleReport, view, actions),
    multiReportNodes,
  ]);
}

/** @param {MmradViewState} view @param {MmradViewActions} actions */
export function buildMmradBody(view, actions) {
  if (view.needsPermission) {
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
        onClick: actions.onGrantPermission,
      }),
    ]);
  }

  if (view.needsLogin) {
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
          onClick: () => actions.onOpenExternalUrl(MMRAD_HOME_URL),
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          dataset: { mmradAction: "retry" },
          iconText: ["refresh", "Ya inicié sesión", 11],
          onClick: actions.onRetry,
        }),
      ]),
    ]);
  }

  const nodes = [];

  if (view.loading) {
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

  if (view.errorMsg) {
    nodes.push(
      el("div", { className: "inline-error", dataset: { mmradState: "error" } }, [
        el("div", { text: view.errorMsg }),
        el("button", {
          className: "chip-btn",
          type: "button",
          style: "margin-top:6px",
          dataset: { mmradAction: "retry" },
          text: "Reintentar",
          onClick: actions.onRetry,
        }),
      ])
    );
  }

  const counts = { ALL: view.exams.length, CT: 0, CR: 0, US: 0, OTHER: 0 };
  for (const ex of view.exams) {
    counts[getMmradModalityGroup(ex)] += 1;
  }
  const activeTab =
    view.activeModalityTab === "OTHER" && counts.OTHER === 0 ? "ALL" : view.activeModalityTab;

  const toolbarItems = [
    el("span", {
      className: "mmrad-count-label",
      text: `${view.exams.length} estudio${view.exams.length === 1 ? "" : "s"} en MMRAD`,
    }),
  ];
  if (view.currentPatientName && !view.altDvSearched) {
    toolbarItems.push(
      el("button", {
        className: "chip-btn",
        type: "button",
        disabled: view.altDvLoading,
        dataset: { mmradAction: "search-alt-dv" },
        title: "Busca estudios registrados en MMRAD con otro dígito verificador verificando coincidencia de nombre",
        text: view.altDvLoading ? "Buscando otros DV…" : "Buscar con otro DV",
        onClick: actions.onSearchAltDv,
      })
    );
  } else if (view.altDvSearched) {
    toolbarItems.push(
      el("span", {
        className: "badge badge-slate",
        text: view.altDvPartial ? "Otros DV: parcial" : "Otros DV revisados",
      })
    );
  }
  nodes.push(el("div", { className: "mmrad-toolbar" }, toolbarItems));

  if (view.exams.length > 0) {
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
          const isActive = activeTab === tab.id;
          return el(
            "button",
            {
              className: `mmrad-tab is-${tab.tone}${isActive ? " is-active" : ""}${count === 0 ? " is-empty" : ""}`,
              type: "button",
              role: "tab",
              "aria-selected": String(isActive),
              dataset: { mmradTab: tab.id },
              title: tab.title,
              onClick: () => actions.onTabChange(tab.id),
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

  if (view.exams.length > 4) {
    const searchInput = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "mmrad-filter-input",
        type: "search",
        placeholder: "Buscar por nombre o fecha (ej: tórax, abdomen, 2026)…",
        dataset: { mmradInput: "filter" },
        value: view.filterText,
        onInput: (/** @type {Event} */ e) =>
          actions.onFilterChange(/** @type {HTMLInputElement} */ (e.target).value),
      })
    );
    searchInput.value = view.filterText;
    nodes.push(searchInput);
  }

  const q = view.clinical.stripAccents(view.filterText || "").toLowerCase().trim();
  const baseExams =
    activeTab === "ALL"
      ? view.exams
      : view.exams.filter((ex) => getMmradModalityGroup(ex) === activeTab);
  const visibleExams = q
    ? baseExams.filter((ex) => {
        const visibleEstado = shouldShowMmradEstado(ex) ? ex.estado || "" : "";
        const hay = view.clinical
          .stripAccents(`${ex.nombre_examen || ""} ${ex.mod || ""} ${ex.fecha_examen || ""} ${visibleEstado}`)
          .toLowerCase();
        return hay.includes(q);
      })
    : baseExams;

  if (!view.errorMsg && visibleExams.length === 0) {
    const tabEmptyMsg =
      activeTab === "ALL"
        ? "Ningún estudio coincide con el filtro actual."
        : q
          ? `Ningún estudio ${activeTab === "OTHER" ? "de otras modalidades" : activeTab} coincide con «${view.filterText.trim()}».`
          : `No hay estudios ${activeTab === "OTHER" ? "de otras modalidades" : activeTab} registrados para este paciente.`;
    nodes.push(
      el("div", {
        className: "mmrad-empty-note",
        text:
          view.exams.length === 0
            ? "No se encontraron estudios radiológicos en MMRAD para este RUT. Si sospechas un dígito verificador mal digitado, prueba «Buscar con otro DV»."
            : tabEmptyMsg,
      })
    );
  } else {
    for (const exam of visibleExams) {
      nodes.push(buildExamCard(exam, view, actions));
    }
  }

  return el("div", { className: "mmrad-body" }, nodes);
}
