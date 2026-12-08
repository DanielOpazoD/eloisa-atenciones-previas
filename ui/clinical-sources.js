/**
 * Headless access to the optional external sources (SYSLAB laboratory, MMRAD
 * imaging reports, Exalab laboratory reports) for exports, the referral report and
 * AI context, independent of whether their modals are open.
 *
 * Fail-closed: never prompts for a permission, a token or a login. A source that is
 * not ready answers `{ ok: false, reason }` and callers simply leave it out.
 */
import { base64ToUint8Array } from "./binary.js";
import { fetchSyslabOrderPdf, describeSyslabOrder, parseSyslabOrderDate } from "./syslab-pdf-menu.js";
import {
  validateSyslabToken,
  extractRutBodyForSyslab,
  orderKey,
  prepareOrderFindings,
  buildSyslabUltraCompactText,
} from "../lib/clinical/syslab.js";
import {
  cleanRutForMmrad,
  getMmradCtReportItems,
  buildMMRADReportClipboardText,
} from "../lib/clinical/mmrad.js";

const unavailable = (reason) => ({ ok: false, reason });

/** How far back the headless Exalab listing looks, and how long one portal call may take. */
const EXALAB_LOOKBACK_DAYS = 730;
const EXALAB_TIMEOUT_MS = 60_000;
const EXALAB_EARLIEST_DAY = "2000-01-01";

/** Timestamp of the first `dd-mm-yyyy` / `yyyy-mm-dd` date found in free text, or NaN. */
export function parseLooseDate(text) {
  const value = String(text || "");
  const dmy = value.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])).getTime();
  const ymd = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])).getTime();
  return NaN;
}

/** `Creatinina 1.45 mg/dL (alto; ref 0.60 - 1.10)` for the abnormal findings of one order. */
export function describeAbnormalFindings(detail) {
  return prepareOrderFindings(detail?.findings || [])
    .filter((f) => !f.suppressed && (f.status === "high" || f.status === "low"))
    .map((f) => {
      const value = [String(f.result || "").trim(), f.cleanUnit].filter(Boolean).join(" ");
      const tail = [f.status === "high" ? "alto" : "bajo", f.refValue ? `ref ${f.refValue}` : ""]
        .filter(Boolean)
        .join("; ");
      return `${f.canonicalAnalysis} ${value} (${tail})`;
    });
}

/**
 * @param {{
 *   LruCache: any,
 *   getSyslabConfig: () => Promise<{ baseUrl: string, token: string, originPattern: string | null }>,
 *   hasSyslabPermission: (originPattern?: string) => Promise<boolean>,
 *   searchSyslabExams: (payload: any) => Promise<any>,
 *   fetchSyslabDetails: (payload: any) => Promise<any>,
 *   fetchSyslabPdf: (payload: any) => Promise<any>,
 *   hasMmradPermission: () => Promise<boolean>,
 *   searchMmradExams: (payload: any) => Promise<any>,
 *   fetchMmradReport: (payload: any) => Promise<any>,
 *   fetchMmradPdf: (payload: any) => Promise<any>,
 *   hasExalabPermission?: (originPattern?: string) => Promise<boolean>,
 *   exalabClient?: {
 *     exalabRut: (value: any) => string,
 *     getRequiredOriginPattern?: () => Promise<string>,
 *     searchExalab: (opts: any) => Promise<any[]>,
 *     fetchExalabReport: (opts: any) => Promise<{ bytes: Uint8Array, text: string }>,
 *     exalabErrorMessage: (error: any) => string,
 *     checkExalabSession?: () => Promise<void>,
 *   } | null,
 *   now?: () => Date,
 * }} deps
 */
export function createClinicalSources({
  LruCache,
  getSyslabConfig,
  hasSyslabPermission,
  searchSyslabExams,
  fetchSyslabDetails,
  fetchSyslabPdf,
  hasMmradPermission,
  searchMmradExams,
  fetchMmradReport,
  fetchMmradPdf,
  hasExalabPermission = async () => false,
  exalabClient = null,
  now = () => new Date(),
}) {
  const labOrdersCache = new LruCache(10);
  const labDetailsCache = new LruCache(80);
  const imagingCache = new LruCache(10);
  const reportTextCache = new LruCache(40);
  const exalabFoliosCache = new LruCache(10);
  const exalabTextCache = new LruCache(40);

  function clear() {
    labOrdersCache.clear();
    labDetailsCache.clear();
    imagingCache.clear();
    reportTextCache.clear();
    exalabFoliosCache.clear();
    exalabTextCache.clear();
  }

  // --- SYSLAB laboratory ---

  async function resolveLabAccess() {
    const config = await getSyslabConfig();
    if (!config?.baseUrl || !validateSyslabToken(config.token).ok) {
      return unavailable("SYSLAB sin configurar (abre Laboratorio SYSLAB e ingresa tu token)");
    }
    // No origin pattern means the saved URL is not a valid bridge address.
    if (!config.originPattern || !(await hasSyslabPermission(config.originPattern))) {
      return unavailable("SYSLAB sin permiso de acceso en este navegador");
    }
    return { ok: true, config };
  }

  /** Readiness without any network request: `{ ok }` or `{ ok: false, reason }`. */
  async function checkLabAccess() {
    const access = await resolveLabAccess().catch(() => unavailable("SYSLAB no disponible"));
    return access.ok ? { ok: true } : access;
  }

  /** @returns {Promise<any>} `{ ok, orders, config }` newest first, or `{ ok: false, reason }` */
  async function listLabOrders(att) {
    const rut = extractRutBodyForSyslab(att?.rutFormatted || att?.rutRaw || "");
    if (!rut) return unavailable("Paciente sin RUT válido para SYSLAB");
    const access = await resolveLabAccess();
    if (!access.ok) return access;
    const cacheKey = `${access.config.baseUrl}|${rut}`;
    if (!labOrdersCache.has(cacheKey)) {
      const res = await searchSyslabExams({
        baseUrl: access.config.baseUrl,
        token: access.config.token,
        rut,
      });
      if (!res || !res.ok) {
        return unavailable((res && res.error) || "No se pudieron consultar las órdenes en SYSLAB");
      }
      labOrdersCache.set(cacheKey, Array.isArray(res.data) ? res.data : []);
    }
    const orders = (labOrdersCache.get(cacheKey) || []).filter((o) => o && o.link);
    return { ok: true, orders, config: access.config };
  }

  /** Orders dated on/after `sinceTs` (orders without a readable date are kept). */
  function filterLabOrdersSince(orders, sinceTs) {
    if (!(sinceTs > 0)) return orders;
    return orders.filter((o) => {
      const ts = parseSyslabOrderDate(o);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  async function fetchLabOrderPdf(order, config) {
    const file = await fetchSyslabOrderPdf({
      fetchPdf: fetchSyslabPdf,
      baseUrl: config.baseUrl,
      token: config.token,
      order,
    });
    return file.bytes;
  }

  /** Reads (and caches) the results of the given orders; missing ones are skipped. */
  async function loadLabDetails(orders, config) {
    const missing = orders.map((o) => o.link).filter((link) => link && !labDetailsCache.has(link));
    if (missing.length) {
      const res = await fetchSyslabDetails({
        baseUrl: config.baseUrl,
        token: config.token,
        links: missing,
      });
      if (!res || !res.ok) {
        return unavailable((res && res.error) || "No se pudieron leer los resultados de laboratorio");
      }
      for (const item of res.data || []) {
        if (item && item.url) labDetailsCache.set(item.url, item);
      }
    }
    return { ok: true };
  }

  /**
   * Latest validated lab results as text.
   * @param {any} att
   * @param {{ maxOrders?: number }} [opts]
   * @returns {Promise<any>} `{ ok, entries: [{ date, label, summary, abnormal: string[] }] }`
   */
  async function getLabResults(att, { maxOrders = 3 } = {}) {
    const listed = await listLabOrders(att);
    if (!listed.ok) return listed;
    const recent = listed.orders.slice(0, maxOrders);
    if (!recent.length) return { ok: true, entries: [] };
    const loaded = await loadLabDetails(recent, listed.config);
    if (!loaded.ok) return loaded;
    const entries = [];
    for (const order of recent) {
      const detail = labDetailsCache.get(orderKey(order));
      if (!detail) continue;
      entries.push({
        date: order.date || "",
        label: describeSyslabOrder(order),
        summary: buildSyslabUltraCompactText(order, detail) || "",
        abnormal: describeAbnormalFindings(detail),
      });
    }
    return { ok: true, entries };
  }

  // --- MMRAD imaging reports ---

  /** Readiness without any network request: `{ ok }` or `{ ok: false, reason }`. */
  async function checkImagingAccess() {
    const granted = await hasMmradPermission().catch(() => false);
    return granted ? { ok: true } : unavailable("MMRAD sin permiso de acceso en este navegador");
  }

  /** @returns {Promise<any>} `{ ok, reports: [{ key, label, date, pdfUrl, htmlUrl, preloaded }] }` */
  async function listImagingReports(att) {
    const rut = cleanRutForMmrad(att?.rutRaw || att?.rutFormatted || "");
    if (!rut) return unavailable("Paciente sin RUT válido para MMRAD");
    const access = await checkImagingAccess();
    if (!access.ok) return access;
    if (!imagingCache.has(rut)) {
      const res = await searchMmradExams({ rut, patientName: att?.patientName || "", includeAltDv: false });
      if (!res || !res.ok) {
        return unavailable((res && res.error) || "No se pudieron consultar los estudios en MMRAD");
      }
      imagingCache.set(rut, Array.isArray(res.examenes) ? res.examenes : []);
    }
    const reports = [];
    for (const exam of imagingCache.get(rut) || []) {
      for (const item of getMmradCtReportItems(exam)) {
        reports.push({
          key: item.key,
          label: item.label,
          date: exam.fecha_examen || "",
          pdfUrl: item.pdf_url,
          htmlUrl: item.informe_html_url,
          preloaded: item.preloadedReport,
        });
      }
    }
    return { ok: true, reports };
  }

  /** Reports dated on/after `sinceTs` (reports without a readable date are kept). */
  function filterImagingReportsSince(reports, sinceTs) {
    if (!(sinceTs > 0)) return reports;
    return reports.filter((report) => {
      const ts = parseLooseDate(report.date);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  async function fetchImagingReportPdf(report) {
    if (!report?.pdfUrl) throw new Error("Informe sin PDF en MMRAD");
    const res = await fetchMmradPdf({ pdfUrl: report.pdfUrl, fileName: "informe_mmrad.pdf" });
    if (!res || !res.ok || !res.base64) {
      throw new Error((res && res.error) || "No se pudo descargar el PDF de MMRAD");
    }
    return base64ToUint8Array(res.base64);
  }

  /**
   * `{ text: "TAC de Abdomen (01-12-2026). Hallazgos: … Impresión: …", impression }`;
   * `text` is `""` when the report cannot be read.
   */
  async function fetchImagingReportText(report) {
    if (!report) return { text: "", findings: "", impression: "" };
    if (reportTextCache.has(report.key)) return reportTextCache.get(report.key);
    let parsed = report.preloaded || null;
    if (!parsed && report.htmlUrl) {
      const res = await fetchMmradReport({ reportUrl: report.htmlUrl });
      if (res && res.ok && res.report) parsed = res.report;
    }
    const entry = {
      text: parsed
        ? buildMMRADReportClipboardText({
            examName: report.label,
            examDate: report.date,
            title: parsed.title,
            findings: parsed.findings,
            impression: parsed.impression,
            rawText: parsed.rawText,
          }) || ""
        : "",
      findings: String(parsed?.findings || "").trim(),
      impression: String(parsed?.impression || "").trim(),
    };
    if (entry.text) reportTextCache.set(report.key, entry);
    return entry;
  }

  /**
   * Latest reported imaging studies as text.
   * @param {any} att
   * @param {{ maxReports?: number }} [opts]
   * @returns {Promise<any>} `{ ok, entries: [{ date, label, text, findings, impression }] }`
   */
  async function getImagingReports(att, { maxReports = 3 } = {}) {
    const listed = await listImagingReports(att);
    if (!listed.ok) return listed;
    const entries = [];
    for (const report of listed.reports.slice(0, maxReports)) {
      const read = await fetchImagingReportText(report).catch(() => null);
      if (read && read.text) {
        entries.push({
          date: report.date,
          label: report.label,
          text: read.text,
          findings: read.findings,
          impression: read.impression,
        });
      }
    }
    return { ok: true, entries };
  }

  // --- Exalab laboratory reports ---

  const isoDay = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

  async function checkExalabPermissionForCurrentMode() {
    const originPattern =
      typeof exalabClient?.getRequiredOriginPattern === "function"
        ? await exalabClient.getRequiredOriginPattern().catch(() => "")
        : "";
    return await (originPattern
      ? hasExalabPermission(originPattern)
      : hasExalabPermission()
    ).catch(() => false);
  }

  /** Never opens the portal nor asks for ClaveÚnica: without a live session it is just unavailable. */
  async function resolveExalabAccess(att) {
    if (!exalabClient) return unavailable("Exalab no disponible");
    const rut = exalabClient.exalabRut(att?.rutRaw || att?.rutFormatted);
    if (!rut) return unavailable("Paciente sin RUT válido para Exalab");
    const granted = await checkExalabPermissionForCurrentMode();
    if (!granted) return unavailable("Exalab sin permiso de acceso en este navegador");
    return { ok: true, rut, client: exalabClient };
  }

  /**
   * Readiness of the portal: host permission plus a live session. The session probe
   * asks for the portal's home page only; no patient is named.
   */
  async function checkExalabAccess() {
    if (!exalabClient) return unavailable("Exalab no disponible");
    const granted = await checkExalabPermissionForCurrentMode();
    if (!granted) return unavailable("Exalab sin permiso de acceso en este navegador");
    try {
      if (exalabClient.checkExalabSession) await exalabClient.checkExalabSession();
    } catch (error) {
      return unavailable(exalabClient.exalabErrorMessage(error));
    }
    return { ok: true };
  }

  /**
   * Folios newest first: of the last `days` days, or from `sinceTs` on when given
   * (`0` = every folio the portal keeps).
   * @param {any} att
   * @param {{ days?: number, sinceTs?: number }} [opts]
   * @returns {Promise<any>} `{ ok, rut, client, folios: [{ id, rut, date, time, laboratory, exams, source }] }`
   */
  async function listExalabFolios(att, { days = EXALAB_LOOKBACK_DAYS, sinceTs } = {}) {
    const access = await resolveExalabAccess(att);
    if (!access.ok) return access;
    const today = now();
    const to = isoDay(today);
    const from =
      typeof sinceTs === "number"
        ? sinceTs > 0
          ? isoDay(new Date(sinceTs))
          : EXALAB_EARLIEST_DAY
        : isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days));
    const cacheKey = `${access.rut}|${from}|${to}`;
    if (!exalabFoliosCache.has(cacheKey)) {
      try {
        const folios = await access.client.searchExalab({
          rut: access.rut,
          from,
          to,
          signal: AbortSignal.timeout(EXALAB_TIMEOUT_MS),
        });
        exalabFoliosCache.set(cacheKey, Array.isArray(folios) ? folios : []);
      } catch (error) {
        return unavailable(access.client.exalabErrorMessage(error));
      }
    }
    return { ok: true, rut: access.rut, client: access.client, folios: exalabFoliosCache.get(cacheKey) || [] };
  }

  /**
   * Text of the latest reports, each one read only after the client's own check that
   * the PDF belongs to this patient; a folio that fails it is listed without text.
   * @param {any} att
   * @param {{ maxReports?: number }} [opts]
   * @returns {Promise<any>} `{ ok, entries: [{ date, exams, text }] }`
   */
  async function getExalabReports(att, { maxReports = 3 } = {}) {
    const listed = await listExalabFolios(att);
    if (!listed.ok) return listed;
    const entries = [];
    for (const exam of listed.folios.slice(0, maxReports)) {
      const key = `${listed.rut}|${exam.source}|${exam.id}`;
      if (!exalabTextCache.has(key)) {
        const report = await listed.client
          .fetchExalabReport({ exam, rut: listed.rut, signal: AbortSignal.timeout(EXALAB_TIMEOUT_MS) })
          .catch(() => null);
        if (report && report.text) exalabTextCache.set(key, report.text);
      }
      entries.push({ date: exam.date || "", exams: exam.exams || "", text: exalabTextCache.get(key) || "" });
    }
    return { ok: true, entries };
  }

  /**
   * Original PDF of one listed folio. The client verifies that it belongs to the
   * patient before returning it; a failure is thrown with a message fit for the user.
   * @param {any} att
   * @param {any} folio  an entry of `listExalabFolios(att).folios`
   * @returns {Promise<Uint8Array>}
   */
  async function fetchExalabFolioPdf(att, folio) {
    if (!exalabClient) throw new Error("Exalab no disponible");
    // The RUN comes from the attention, not from the folio, so the check stays independent.
    const rut = exalabClient.exalabRut(att?.rutRaw || att?.rutFormatted);
    try {
      const report = await exalabClient.fetchExalabReport({
        exam: folio,
        rut,
        signal: AbortSignal.timeout(EXALAB_TIMEOUT_MS),
      });
      if (report.text) exalabTextCache.set(`${rut}|${folio.source}|${folio.id}`, report.text);
      return report.bytes;
    } catch (error) {
      throw new Error(exalabClient.exalabErrorMessage(error));
    }
  }

  return {
    clear,
    checkLabAccess,
    checkImagingAccess,
    listLabOrders,
    filterLabOrdersSince,
    fetchLabOrderPdf,
    getLabResults,
    listImagingReports,
    filterImagingReportsSince,
    fetchImagingReportPdf,
    getImagingReports,
    checkExalabAccess,
    listExalabFolios,
    getExalabReports,
    fetchExalabFolioPdf,
  };
}
