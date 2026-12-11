/**
 * "Ficha completa en un PDF" dialog: choose the period and the sources, then join
 * the patient's clinical text and official documents into one PDF with cover,
 * index and page numbers (`ui/pdf-bundle.js` + `lib/clinical/record-export.js`).
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls and zero
 * direct store mutations. Optional sources (SYSLAB, Exalab, MMRAD) are fail-closed:
 * when one is not ready the dialog says why and the PDF is generated without it.
 */
import { el, createModalShell } from "./dom.js";
import { fetchFullPatientHistory } from "./patient-history-fetch.js";
import { toAttachmentViewerDocs } from "./export-actions.js";
import { describeSyslabOrder } from "./syslab-pdf-menu.js";

const DEFAULT_PERIOD = "1y";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").SanitizedSession} SanitizedSession
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<typeof import("./clinical-sources.js").createClinicalSources>} ClinicalSourcesApi
 * @typedef {{ id: string, label: string, hint?: string, docKind?: string, external?: string }} RecordExportSourceDef
 * @typedef {{ id: string, label: string, days: number }} RecordExportPeriodDef
 * @typedef {{ ok: boolean, reason?: string }} SourceAccessStatus
 */

/**
 * Bundle items + cover for the selected sources. Exported for tests: every
 * collaborator is injected, so it runs without a DOM.
 * @param {{
 *   att: Attention,
 *   selection: string[],
 *   period: { label: string, sinceTs: number },
 *   clinical: ClinicalDomainApi,
 *   loadHistory: () => Promise<{ ok?: boolean, error?: string, attentions?: Attention[] } | null>,
 *   fetchDocBytes: (doc: import("./pdf-viewer.js").ViewerDoc) => Promise<Uint8Array>,
 *   loadExtras: (att: Attention) => Promise<{ attachments?: Array<{ fechaTs?: number, fechaShort?: string, [key: string]: unknown }> } | null>,
 *   clinicalSources: Pick<
 *     ClinicalSourcesApi,
 *     | "listLabOrders"
 *     | "filterLabOrdersSince"
 *     | "fetchLabOrderPdf"
 *     | "listImagingReports"
 *     | "filterImagingReportsSince"
 *     | "fetchImagingReportPdf"
 *     | "fetchExalabFolioPdf"
 *   > & {
 *     listExalabFolios?: ClinicalSourcesApi["listExalabFolios"],
 *     listHospitalizationEpisodes?: ClinicalSourcesApi["listHospitalizationEpisodes"],
 *     filterHospitalizationEpisodesSince?: ClinicalSourcesApi["filterHospitalizationEpisodesSince"],
 *     fetchHospitalizationReportPdf?: ClinicalSourcesApi["fetchHospitalizationReportPdf"],
 *     listUrgenciaEpisodes?: ClinicalSourcesApi["listUrgenciaEpisodes"],
 *     filterUrgenciaEpisodesSince?: ClinicalSourcesApi["filterUrgenciaEpisodesSince"],
 *     fetchUrgenciaDauPdf?: ClinicalSourcesApi["fetchUrgenciaDauPdf"],
 *   },
 *   session?: SanitizedSession | null,
 *   setProgress?: (text: string) => void,
 * }} opts
 */
export async function collectRecordExport({
  att,
  selection,
  period,
  clinical,
  loadHistory,
  fetchDocBytes,
  loadExtras,
  clinicalSources,
  session = null,
  setProgress = () => {},
}) {
  const limits = clinical.RECORD_EXPORT_LIMITS;
  /** @param {string} id */
  const has = (id) => selection.includes(id);
  /** @param {string} id */
  const sourceLabel = (id) =>
    clinical.RECORD_EXPORT_SOURCES.find((/** @type {RecordExportSourceDef} */ s) => s.id === id)?.label || id;
  /** @type {import("./pdf-bundle.js").BundleItem[]} */
  const items = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  const included = [];

  setProgress("Obteniendo la ficha clínica desde Eloísa…");
  const history = await loadHistory();
  if (!history || !history.ok) {
    throw new Error((history && history.error) || "No se pudo obtener la ficha clínica desde Eloísa.");
  }
  const attentions = clinical.selectRecordAttentions(history.attentions || [], period.sinceTs);

  if (has("evoluciones")) {
    const parts = clinical.buildEncounterTextParts(attentions, { group: sourceLabel("evoluciones") });
    if (parts.length) included.push("evoluciones");
    items.push(...parts);
  }

  const plan = clinical.planRecordDocuments(attentions, selection, { maxDocs: limits.documentos });
  for (const entry of plan.entries) {
    if (!included.includes(entry.sourceId)) included.push(entry.sourceId);
    items.push({
      label: entry.label,
      group: entry.group,
      detail: entry.detail,
      load: () => fetchDocBytes(entry.doc),
    });
  }
  notes.push(clinical.describeRecordTruncation("Documentos oficiales de Eloísa", plan.entries.length, plan.total));

  if (has("laboratorio")) {
    setProgress("Consultando laboratorio en SYSLAB…");
    const listed = await clinicalSources.listLabOrders(att).catch(() => null);
    if (!listed || !listed.ok) {
      notes.push(`Laboratorio no incluido: ${(listed && listed.reason) || "SYSLAB no disponible"}.`);
    } else {
      const orders = clinicalSources.filterLabOrdersSince(listed.orders || [], period.sinceTs);
      const kept = orders.slice(0, limits.laboratorio);
      if (kept.length) included.push("laboratorio");
      for (const order of kept) {
        items.push({
          label: describeSyslabOrder(order),
          group: sourceLabel("laboratorio"),
          detail: "",
          load: () => clinicalSources.fetchLabOrderPdf(order, listed.config),
        });
      }
      notes.push(clinical.describeRecordTruncation("Laboratorio", kept.length, orders.length));
    }
  }

  if (has("exalab")) {
    setProgress("Consultando folios en Exalab…");
    const listed = await Promise.resolve(clinicalSources.listExalabFolios?.(att, { sinceTs: period.sinceTs || 0 })).catch(
      () => null
    );
    if (!listed || !listed.ok) {
      notes.push(`Laboratorio Exalab no incluido: ${(listed && listed.reason) || "Exalab no disponible"}.`);
    } else {
      const folios = listed.folios || [];
      const kept = folios.slice(0, limits.exalab);
      if (kept.length) included.push("exalab");
      for (const folio of kept) {
        // Each PDF passes the client's patient-identity check when it is loaded.
        items.push({
          ...clinical.describeExalabFolio(folio),
          group: sourceLabel("exalab"),
          load: () => clinicalSources.fetchExalabFolioPdf(att, folio),
        });
      }
      notes.push(clinical.describeRecordTruncation("Laboratorio Exalab", kept.length, folios.length));
    }
  }

  if (has("imagenes")) {
    setProgress("Consultando informes de imágenes en MMRAD…");
    const listed = await clinicalSources.listImagingReports(att).catch(() => null);
    if (!listed || !listed.ok) {
      notes.push(`Informes de imágenes no incluidos: ${(listed && listed.reason) || "MMRAD no disponible"}.`);
    } else {
      const reports = clinicalSources
        .filterImagingReportsSince(listed.reports || [], period.sinceTs)
        .filter((report) => report.pdfUrl);
      const kept = reports.slice(0, limits.imagenes);
      if (kept.length) included.push("imagenes");
      for (const report of kept) {
        items.push({
          label: report.label,
          group: sourceLabel("imagenes"),
          detail: report.date || "",
          load: () => clinicalSources.fetchImagingReportPdf(report),
        });
      }
      notes.push(clinical.describeRecordTruncation("Informes de imágenes", kept.length, reports.length));
    }
  }

  if (has("hospitalizaciones")) {
    setProgress("Consultando epicrisis de hospitalización en Ficha Médico…");
    const listed = await Promise.resolve(clinicalSources.listHospitalizationEpisodes?.(att)).catch(() => null);
    if (!listed || !listed.ok) {
      notes.push(
        `Epicrisis de hospitalización no incluidas: ${(listed && listed.reason) || "Ficha Médico no disponible"}.`
      );
    } else {
      const episodes = clinicalSources.filterHospitalizationEpisodesSince
        ? clinicalSources.filterHospitalizationEpisodesSince(listed.episodes || [], period.sinceTs)
        : listed.episodes || [];
      const kept = episodes.slice(0, limits.hospitalizaciones);
      if (kept.length) included.push("hospitalizaciones");
      for (const ep of kept) {
        items.push({
          label: clinical.describeHospitalizationDocument(ep, "epicrisis"),
          group: sourceLabel("hospitalizaciones"),
          detail: clinical.formatHospitalizationPeriod(ep),
          load: () => {
            if (!clinicalSources.fetchHospitalizationReportPdf) {
              return Promise.reject(new Error("Ficha Médico no disponible"));
            }
            return clinicalSources.fetchHospitalizationReportPdf(ep, "epicrisis", {
              patientName: att.patientName || ep.patientName || "",
            });
          },
        });
      }
      notes.push(
        clinical.describeRecordTruncation("Epicrisis de hospitalización", kept.length, episodes.length)
      );
    }
  }

  if (has("urgencias")) {
    setProgress("Consultando atenciones DAU en Urgencias SaludEnRed…");
    const listed = await Promise.resolve(clinicalSources.listUrgenciaEpisodes?.(att)).catch(() => null);
    if (!listed || !listed.ok) {
      notes.push(
        `Atenciones de urgencia (DAU) no incluidas: ${(listed && listed.reason) || "Urgencias no disponible"}.`
      );
    } else {
      const sameFac = (listed.episodes || []).filter((ep) => ep.sameFacility !== false);
      const episodes = clinicalSources.filterUrgenciaEpisodesSince
        ? clinicalSources.filterUrgenciaEpisodesSince(sameFac, period.sinceTs)
        : sameFac;
      const kept = episodes.slice(0, limits.urgencias);
      if (kept.length) included.push("urgencias");
      for (const ep of kept) {
        items.push({
          label: clinical.describeDauDocument(ep),
          group: sourceLabel("urgencias"),
          detail: clinical.formatDauEpisodeSummary(ep),
          load: () => {
            if (!clinicalSources.fetchUrgenciaDauPdf) {
              return Promise.reject(new Error("Urgencias DAU no disponible"));
            }
            return clinicalSources.fetchUrgenciaDauPdf(ep, {
              patientName: att.patientName || ep.patientName || "",
            });
          },
        });
      }
      notes.push(
        clinical.describeRecordTruncation("Atenciones de urgencia (DAU)", kept.length, episodes.length)
      );
    }
  }

  if (has("adjuntos")) {
    setProgress("Consultando archivos adjuntos…");
    const extras = await loadExtras(att).catch(() => null);
    const attachments = (extras?.attachments || []).filter(
      (/** @type {{ fechaTs?: number }} */ doc) =>
        !(period.sinceTs > 0) || !((doc.fechaTs || 0) > 0) || (doc.fechaTs || 0) >= period.sinceTs
    );
    const docs = toAttachmentViewerDocs(att, attachments);
    const kept = docs.slice(0, limits.adjuntos);
    if (kept.length) included.push("adjuntos");
    for (const doc of kept) {
      items.push({
        label: doc.fileName,
        group: sourceLabel("adjuntos"),
        detail: doc.source?.fechaShort || "",
        load: () => fetchDocBytes(doc),
      });
    }
    notes.push(clinical.describeRecordTruncation("Archivos adjuntos", kept.length, docs.length));
  }

  const cover = clinical.buildRecordCover({
    patient: {
      patientName: att.patientName,
      rutFormatted: att.rutFormatted,
      ageText: att.ageText,
      sexLabel: att.sexLabel,
    },
    nodeName: session?.nodeName || "Hospital Hanga Roa",
    doctorName: session?.doctorName || "",
    generatedAt: clinical.formatDisplayDateTime(new Date()),
    periodLabel: period.label,
    selection: included,
    attentionCount: attentions.length,
    notes,
  });
  return { items, cover };
}

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: ClinicalDomainApi,
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   callBridge: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *   pdfViewer: { fetchDocBytes: (doc: import("./pdf-viewer.js").ViewerDoc) => Promise<Uint8Array> },
 *   pdfBundler: { openMerged: (opts: Parameters<ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>["openMerged"]>[0]) => unknown } | null,
 *   patientExtras: { load: (att: Attention) => Promise<{ attachments?: Array<{ fechaTs?: number, fechaShort?: string, [key: string]: unknown }> } | null> },
 *   clinicalSources: Parameters<typeof collectRecordExport>[0]["clinicalSources"] & {
 *     checkLabAccess: () => Promise<SourceAccessStatus>,
 *     checkExalabAccess?: () => Promise<SourceAccessStatus>,
 *     checkImagingAccess: () => Promise<SourceAccessStatus>,
 *     checkHospitalizationAccess?: () => Promise<SourceAccessStatus>,
 *     checkUrgenciaAccess?: () => Promise<SourceAccessStatus>,
 *   },
 *   onSessionLost?: (msg?: string) => void,
 * }} deps
 */
export function createRecordExportModal({
  modalEl,
  clinical,
  store,
  callBridge,
  pdfViewer,
  pdfBundler,
  patientExtras,
  clinicalSources,
  onSessionLost = () => {},
}) {
  const shell = createModalShell(modalEl);
  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  let openToken = 0;
  // The choice survives while the panel stays open, so repeating an export is one click.
  let periodId = DEFAULT_PERIOD;
  const selection = new Set(
    clinical.RECORD_EXPORT_SOURCES.map((/** @type {RecordExportSourceDef} */ source) => source.id)
  );
  /** @type {Record<string, SourceAccessStatus | null>} */
  let availability = { syslab: null, exalab: null, mmrad: null, fichamedico: null, urgencia: null };

  const isOpen = shell.isOpen;

  function close() {
    openToken += 1;
    currentAtt = null;
    currentSession = null;
    shell.hide();
  }

  /** @param {RecordExportSourceDef} source */
  function sourceState(source) {
    if (!source.external) return { enabled: true, hint: source.hint || "" };
    const status = availability[source.external];
    if (status == null) return { enabled: false, hint: "Comprobando acceso…" };
    if (!status.ok) return { enabled: false, hint: status.reason || "No disponible" };
    return { enabled: true, hint: source.hint || "" };
  }

  function activeSelection() {
    return clinical.RECORD_EXPORT_SOURCES.filter(
      (/** @type {RecordExportSourceDef} */ source) => selection.has(source.id) && sourceState(source).enabled
    ).map((/** @type {RecordExportSourceDef} */ source) => source.id);
  }

  function render() {
    if (!isOpen() || !modalEl || !currentAtt) return;
    const att = currentAtt;
    const chosen = activeSelection();

    const bar = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        dataset: { recordExport: "close" },
        title: "Volver (Esc)",
        onClick: close,
        iconText: ["arrowLeft", "Volver", 12],
      }),
      el("div", { className: "order-modal-title-wrap record-export-title-wrap" }, [
        el("h2", { className: "order-modal-title", id: "recordExportTitle", text: "Ficha completa en un PDF" }),
        el("span", { className: "order-modal-patient phi", text: att.patientName || "" }),
      ]),
    ]);

    const periods = el(
      "div",
      { className: "record-export-periods", role: "group", "aria-label": "Período" },
      clinical.RECORD_EXPORT_PERIODS.map((/** @type {RecordExportPeriodDef} */ period) =>
        el("button", {
          className: "chip-btn",
          type: "button",
          text: period.label,
          "aria-pressed": period.id === periodId ? "true" : "false",
          dataset: { recordPeriod: period.id },
          onClick: () => {
            periodId = period.id;
            render();
          },
        })
      )
    );

    const options = clinical.RECORD_EXPORT_SOURCES.map((/** @type {RecordExportSourceDef} */ source) => {
      const { enabled, hint } = sourceState(source);
      return el(
        "label",
        { className: `record-export-option${enabled ? "" : " is-disabled"}` },
        [
          el("input", {
            type: "checkbox",
            checked: enabled && selection.has(source.id),
            disabled: !enabled,
            dataset: { recordSource: source.id },
            onChange: (/** @type {Event} */ event) => {
              if (/** @type {HTMLInputElement} */ (event.target).checked) selection.add(source.id);
              else selection.delete(source.id);
              render();
            },
          }),
          el("span", { className: "record-export-option-text" }, [
            el("span", { className: "record-export-option-label", text: source.label }),
            hint && el("span", { className: "record-export-option-hint", text: hint }),
          ]),
        ]
      );
    });

    const limits = clinical.RECORD_EXPORT_LIMITS;
    const body = el("div", { className: "order-modal-body record-export-body" }, [
      el("p", {
        className: "record-export-lead",
        text: "Une el texto clínico y los documentos oficiales del paciente en un solo PDF con portada, índice y páginas numeradas.",
      }),
      el("div", { className: "record-export-group" }, [
        el("div", { className: "record-export-legend", text: "Período" }),
        periods,
      ]),
      el("div", { className: "record-export-group" }, [
        el("div", { className: "record-export-legend", text: "Incluir" }),
        el("div", { className: "record-export-options" }, options),
      ]),
      el("p", {
        className: "record-export-note",
        text: `Se unen los más recientes de cada tipo (hasta ${limits.documentos} documentos de Eloísa, ${limits.laboratorio} de laboratorio, ${limits.exalab} folios de Exalab, ${limits.imagenes} de imágenes, ${limits.hospitalizaciones} epicrisis, ${limits.urgencias} DAU y ${limits.adjuntos} adjuntos). Lo que no se pueda leer queda listado en la portada.`,
      }),
      el("div", { className: "record-export-actions" }, [
        el("button", {
          className: "primary-btn record-export-generate",
          type: "button",
          disabled: !chosen.length || !pdfBundler,
          dataset: { recordExport: "generate" },
          onClick: generate,
          iconText: ["printer", "Generar PDF", 12],
        }),
        !chosen.length &&
          el("span", { className: "record-export-hint", text: "Marca al menos una fuente." }),
      ]),
    ]);

    modalEl.replaceChildren(bar, body);
  }

  /** @param {number} token */
  async function probeExternalSources(token) {
    /**
     * @param {string} key
     * @param {() => Promise<SourceAccessStatus | null | undefined> | SourceAccessStatus | null | undefined} check
     * @param {string} fallback
     */
    const settle = (key, check, fallback) =>
      Promise.resolve()
        .then(check)
        .catch(() => null)
        .then((status) => {
          if (token !== openToken || !isOpen()) return;
          availability = { ...availability, [key]: status || { ok: false, reason: fallback } };
          render();
        });
    // Each answer enables its own checkbox: a slow portal never holds back the others.
    await Promise.all([
      settle("syslab", () => clinicalSources.checkLabAccess(), "SYSLAB no disponible"),
      settle("exalab", () => clinicalSources.checkExalabAccess?.(), "Exalab no disponible"),
      settle("mmrad", () => clinicalSources.checkImagingAccess(), "MMRAD no disponible"),
      settle(
        "fichamedico",
        () => clinicalSources.checkHospitalizationAccess?.(),
        "Ficha Médico no disponible"
      ),
      settle(
        "urgencia",
        () => clinicalSources.checkUrgenciaAccess?.(),
        "Urgencias DAU no disponible"
      ),
    ]);
  }

  /** @param {Attention | null | undefined} att @param {SanitizedSession | null} [session] */
  function open(att, session = null) {
    if (!modalEl || !att) return;
    shell.show();
    openToken += 1;
    currentAtt = att;
    currentSession = session;
    availability = { syslab: null, exalab: null, mmrad: null, fichamedico: null, urgencia: null };
    render();
    probeExternalSources(openToken);
  }

  function generate() {
    if (!currentAtt || !pdfBundler) return;
    const att = currentAtt;
    const session = currentSession;
    const chosen = activeSelection();
    if (!chosen.length) return;
    const period = clinical.resolveRecordExportPeriod(periodId);
    close();
    return pdfBundler.openMerged({
      title: `Ficha completa · ${att.patientName || "Paciente"}`,
      fileName: clinical.buildRecordExportFileName(att.patientName),
      loadingMessage: "Obteniendo la ficha clínica desde Eloísa…",
      pageNumbers: true,
      footerLabel: ["Ficha clínica", att.patientName, att.rutFormatted].filter(Boolean).join(" · "),
      emptyMessage: "No se encontraron atenciones ni documentos en el período elegido.",
      items: (/** @type {{ setProgress?: (text: string) => void }} */ { setProgress }) =>
        collectRecordExport({
          att,
          selection: chosen,
          period,
          clinical,
          session,
          setProgress,
          loadHistory: () =>
            fetchFullPatientHistory({
              store,
              callBridge,
              clinical,
              att,
              abortKey: "recordExport",
              onSessionLost,
            }),
          fetchDocBytes: (doc) => pdfViewer.fetchDocBytes(doc),
          loadExtras: (target) => patientExtras.load(target),
          clinicalSources,
        }),
    });
  }

  return { open, close, isOpen };
}
