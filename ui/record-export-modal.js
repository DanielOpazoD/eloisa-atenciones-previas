/**
 * "Ficha completa en un PDF" dialog: choose the period and the sources, then join
 * the patient's clinical text and official documents into one PDF with cover,
 * index and page numbers (`ui/pdf-bundle.js` + `lib/clinical/record-export.js`).
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls and zero
 * direct store mutations. Optional sources (SYSLAB, Exalab, MMRAD) are fail-closed:
 * when one is not ready the dialog says why and the PDF is generated without it.
 */
import { el, createFocusRestorer } from "./dom.js";
import { fetchFullPatientHistory } from "./patient-history-fetch.js";
import { toAttachmentViewerDocs } from "./export-actions.js";
import { describeSyslabOrder } from "./syslab-pdf-menu.js";

const DEFAULT_PERIOD = "1y";

/**
 * Bundle items + cover for the selected sources. Exported for tests: every
 * collaborator is injected, so it runs without a DOM.
 * @param {{
 *   att: any,
 *   selection: string[],
 *   period: { label: string, sinceTs: number },
 *   clinical: any,
 *   loadHistory: () => Promise<any>,
 *   fetchDocBytes: (doc: any) => Promise<Uint8Array>,
 *   loadExtras: (att: any) => Promise<any>,
 *   clinicalSources: any,
 *   session?: any,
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
  const has = (id) => selection.includes(id);
  const sourceLabel = (id) => clinical.RECORD_EXPORT_SOURCES.find((s) => s.id === id)?.label || id;
  /** @type {any[]} */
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
  const attentions = clinical.selectRecordAttentions(history.attentions, period.sinceTs);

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
      const orders = clinicalSources.filterLabOrdersSince(listed.orders, period.sinceTs);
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
        .filterImagingReportsSince(listed.reports, period.sinceTs)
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

  if (has("adjuntos")) {
    setProgress("Consultando archivos adjuntos…");
    const extras = await loadExtras(att).catch(() => null);
    const attachments = (extras?.attachments || []).filter(
      (doc) => !(period.sinceTs > 0) || !(doc.fechaTs > 0) || doc.fechaTs >= period.sinceTs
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
 *   clinical: any,
 *   store: any,
 *   callBridge: (payload: any) => Promise<any>,
 *   pdfViewer: { fetchDocBytes: (doc: any) => Promise<Uint8Array> },
 *   pdfBundler: { openMerged: (opts: any) => any } | null,
 *   patientExtras: { load: (att: any) => Promise<any> },
 *   clinicalSources: any,
 *   onSessionExpired?: (msg?: string) => void,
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
  onSessionExpired = () => {},
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {any} */
  let currentAtt = null;
  /** @type {any} */
  let currentSession = null;
  let openToken = 0;
  // The choice survives while the panel stays open, so repeating an export is one click.
  let periodId = DEFAULT_PERIOD;
  const selection = new Set(clinical.RECORD_EXPORT_SOURCES.map((source) => source.id));
  /** @type {Record<string, { ok: boolean, reason?: string } | null>} */
  let availability = { syslab: null, exalab: null, mmrad: null };

  function isOpen() {
    return openFlag && Boolean(modalEl && !modalEl.classList.contains("hidden"));
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    openToken += 1;
    currentAtt = null;
    currentSession = null;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    if (wasOpen) focusRestorer.restore();
  }

  function sourceState(source) {
    if (!source.external) return { enabled: true, hint: source.hint || "" };
    const status = availability[source.external];
    if (status == null) return { enabled: false, hint: "Comprobando acceso…" };
    if (!status.ok) return { enabled: false, hint: status.reason || "No disponible" };
    return { enabled: true, hint: source.hint || "" };
  }

  function activeSelection() {
    return clinical.RECORD_EXPORT_SOURCES.filter(
      (source) => selection.has(source.id) && sourceState(source).enabled
    ).map((source) => source.id);
  }

  function render() {
    if (!openFlag || !modalEl || !currentAtt) return;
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
      clinical.RECORD_EXPORT_PERIODS.map((period) =>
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

    const options = clinical.RECORD_EXPORT_SOURCES.map((source) => {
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
            onChange: (event) => {
              if (event.target.checked) selection.add(source.id);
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
        text: `Se unen los más recientes de cada tipo (hasta ${limits.documentos} documentos de Eloísa, ${limits.laboratorio} de laboratorio, ${limits.exalab} folios de Exalab, ${limits.imagenes} de imágenes y ${limits.adjuntos} adjuntos). Lo que no se pueda leer queda listado en la portada.`,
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

  async function probeExternalSources(token) {
    const settle = (key, check, fallback) =>
      Promise.resolve()
        .then(check)
        .catch(() => null)
        .then((status) => {
          if (token !== openToken || !openFlag) return;
          availability = { ...availability, [key]: status || { ok: false, reason: fallback } };
          render();
        });
    // Each answer enables its own checkbox: a slow portal never holds back the others.
    await Promise.all([
      settle("syslab", () => clinicalSources.checkLabAccess(), "SYSLAB no disponible"),
      settle("exalab", () => clinicalSources.checkExalabAccess?.(), "Exalab no disponible"),
      settle("mmrad", () => clinicalSources.checkImagingAccess(), "MMRAD no disponible"),
    ]);
  }

  function open(att, session = null) {
    if (!modalEl || !att) return;
    focusRestorer.capture();
    openFlag = true;
    openToken += 1;
    currentAtt = att;
    currentSession = session;
    availability = { syslab: null, exalab: null, mmrad: null };
    modalEl.classList.remove("hidden");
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
      items: ({ setProgress }) =>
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
              onSessionExpired,
            }),
          fetchDocBytes: (doc) => pdfViewer.fetchDocBytes(doc),
          loadExtras: (target) => patientExtras.load(target),
          clinicalSources,
        }),
    });
  }

  return { open, close, isOpen };
}
