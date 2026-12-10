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

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {{ baseUrl: string, token: string, originPattern: string | null }} SyslabBridgeConfig
 * @typedef {{ link: string, date?: string, orderNumber?: string, origin?: string, exams?: unknown[], [key: string]: unknown }} SyslabOrder
 * @typedef {{ url?: string, findings?: unknown[], [key: string]: unknown }} SyslabDetail
 * @typedef {{ title?: string, findings?: string, impression?: string, rawText?: string, [key: string]: unknown }} MmradParsedReport
 * @typedef {{ key: string, label: string, date: string, pdfUrl: string, htmlUrl: string, preloaded: MmradParsedReport | null }} MmradReportEntry
 * @typedef {{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }} ExalabFolio
 * @typedef {{
 *   exalabRut: (value: string | null | undefined) => string,
 *   getRequiredOriginPattern?: () => Promise<string>,
 *   searchExalab: (opts: { rut: string, from: string, to: string, signal?: AbortSignal }) => Promise<ExalabFolio[]>,
 *   fetchExalabReport: (opts: { exam: ExalabFolio, rut: string, signal?: AbortSignal }) => Promise<{ bytes: Uint8Array, text: string }>,
 *   exalabErrorMessage: (error: unknown) => string,
 *   checkExalabSession?: () => Promise<unknown>,
 * }} ExalabClientLike
 * @typedef {{ has: (key: string) => boolean, get: (key: string) => unknown, set: (key: string, value: unknown) => void, clear: () => void }} LruCacheLike
 */

/** @param {string} reason @returns {{ ok: false, reason: string }} */
const unavailable = (reason) => ({ ok: false, reason });

/** How far back the headless Exalab listing looks, and how long one portal call may take. */
const EXALAB_LOOKBACK_DAYS = 730;
const EXALAB_TIMEOUT_MS = 60_000;
const EXALAB_EARLIEST_DAY = "2000-01-01";

/**
 * Timestamp of the first `dd-mm-yyyy` / `yyyy-mm-dd` date found in free text, or NaN.
 * @param {string | null | undefined} text
 */
export function parseLooseDate(text) {
  const value = String(text || "");
  const dmy = value.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (dmy) return new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])).getTime();
  const ymd = value.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (ymd) return new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])).getTime();
  return NaN;
}

/**
 * `Creatinina 1.45 mg/dL (alto; ref 0.60 - 1.10)` for the abnormal findings of one order.
 * @param {SyslabDetail | null | undefined} detail
 */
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
 *   LruCache: new (maxEntries?: number) => LruCacheLike,
 *   getSyslabConfig: () => Promise<SyslabBridgeConfig>,
 *   hasSyslabPermission: (originPattern?: string) => Promise<boolean>,
 *   searchSyslabExams: (payload: { baseUrl: string, token: string, rut: string }) => Promise<{ ok?: boolean, error?: string, data?: SyslabOrder[] } | null>,
 *   fetchSyslabDetails: (payload: { baseUrl: string, token: string, links: string[] }) => Promise<{ ok?: boolean, error?: string, data?: SyslabDetail[] } | null>,
 *   fetchSyslabPdf: (payload: { baseUrl: string, token: string, link: string, fileName?: string }) => Promise<{ ok?: boolean, error?: string, base64?: string, fileName?: string } | null>,
 *   hasMmradPermission: () => Promise<boolean>,
 *   searchMmradExams: (payload: { rut: string, patientName: string, includeAltDv?: boolean }) => Promise<{ ok?: boolean, error?: string, examenes?: Record<string, unknown>[] } | null>,
 *   fetchMmradReport: (payload: { reportUrl: string }) => Promise<{ ok?: boolean, error?: string, report?: MmradParsedReport } | null>,
 *   fetchMmradPdf: (payload: { pdfUrl: string, fileName: string }) => Promise<{ ok?: boolean, error?: string, base64?: string } | null>,
 *   hasExalabPermission?: (originPattern?: string) => Promise<boolean>,
 *   exalabClient?: ExalabClientLike | null,
 *   fichaMedicoClient?: ReturnType<typeof import("./fichamedico-client.js").createFichaMedicoClient> | null,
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
  fichaMedicoClient = null,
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
    fichaMedicoClient?.clearCache(false);
  }

  // --- SYSLAB laboratory ---

  /** @returns {Promise<{ ok: true, config: SyslabBridgeConfig } | { ok: false, reason: string }>} */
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

  /**
   * Readiness without any network request: `{ ok }` or `{ ok: false, reason }`.
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
   */
  async function checkLabAccess() {
    const access = await resolveLabAccess().catch(() => unavailable("SYSLAB no disponible"));
    return access.ok ? { ok: true } : access;
  }

  /**
   * @param {Attention | null | undefined} att
   * @returns {Promise<{ ok: true, orders: SyslabOrder[], config: SyslabBridgeConfig } | { ok: false, reason: string }>}
   */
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
    const cachedOrders = /** @type {SyslabOrder[]} */ (labOrdersCache.get(cacheKey) || []);
    const orders = cachedOrders.filter((o) => o && o.link);
    return { ok: true, orders, config: access.config };
  }

  /**
   * Orders dated on/after `sinceTs` (orders without a readable date are kept).
   * @param {SyslabOrder[]} orders
   * @param {number} sinceTs
   */
  function filterLabOrdersSince(orders, sinceTs) {
    if (!(sinceTs > 0)) return orders;
    return orders.filter((o) => {
      const ts = parseSyslabOrderDate(o);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  /** @param {SyslabOrder} order @param {SyslabBridgeConfig} config */
  async function fetchLabOrderPdf(order, config) {
    const file = await fetchSyslabOrderPdf({
      fetchPdf: fetchSyslabPdf,
      baseUrl: config.baseUrl,
      token: config.token,
      order,
    });
    return file.bytes;
  }

  /**
   * Reads (and caches) the results of the given orders; missing ones are skipped.
   * @param {SyslabOrder[]} orders
   * @param {SyslabBridgeConfig} config
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
   */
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
   * Loads and returns the cached detail + compact clinical text of one SYSLAB order.
   * @param {SyslabOrder} order
   * @param {SyslabBridgeConfig} config
   * @returns {Promise<{ ok: true, detail: SyslabDetail | null, summary: string, abnormal: string[] } | { ok: false, reason: string }>}
   */
  async function getLabOrderDetail(order, config) {
    const loaded = await loadLabDetails([order], config);
    if (!loaded.ok) return loaded;
    const detail = /** @type {SyslabDetail | null} */ (labDetailsCache.get(orderKey(order)) || null);
    return {
      ok: true,
      detail,
      summary: detail ? buildSyslabUltraCompactText(order, detail) || "" : "",
      abnormal: detail ? describeAbnormalFindings(detail) : [],
    };
  }

  /**
   * Latest validated lab results as text.
   * @param {Attention | null | undefined} att
   * @param {{ maxOrders?: number }} [opts]
   * @returns {Promise<{ ok: true, entries: Array<{ date: string, label: string, summary: string, abnormal: string[] }> } | { ok: false, reason: string }>}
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
      const detail = /** @type {SyslabDetail | undefined} */ (labDetailsCache.get(orderKey(order)));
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

  /**
   * Readiness without any network request: `{ ok }` or `{ ok: false, reason }`.
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
   */
  async function checkImagingAccess() {
    const granted = await hasMmradPermission().catch(() => false);
    return granted ? { ok: true } : unavailable("MMRAD sin permiso de acceso en este navegador");
  }

  /**
   * @param {Attention | null | undefined} att
   * @returns {Promise<{ ok: true, reports: MmradReportEntry[] } | { ok: false, reason: string }>}
   */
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
    /** @type {MmradReportEntry[]} */
    const reports = [];
    const cachedExams = /** @type {Array<Record<string, unknown>>} */ (imagingCache.get(rut) || []);
    for (const exam of cachedExams) {
      for (const item of getMmradCtReportItems(exam)) {
        reports.push({
          key: item.key,
          label: item.label,
          date: typeof exam.fecha_examen === "string" ? exam.fecha_examen : "",
          pdfUrl: item.pdf_url,
          htmlUrl: item.informe_html_url,
          preloaded: item.preloadedReport,
        });
      }
    }
    return { ok: true, reports };
  }

  /**
   * All MMRAD studies for the patient (CT, RX, US, MG, etc.), newest first as returned by MMRAD.
   * @param {Attention | null | undefined} att
   * @returns {Promise<{ ok: true, exams: Array<Record<string, unknown>> } | { ok: false, reason: string }>}
   */
  async function listAllImagingExams(att) {
    const listed = await listImagingReports(att);
    if (!listed.ok) return listed;
    const rut = cleanRutForMmrad(att?.rutRaw || att?.rutFormatted || "");
    const cachedExams = /** @type {Array<Record<string, unknown>>} */ (imagingCache.get(rut) || []);
    return { ok: true, exams: cachedExams };
  }

  /**
   * Reports dated on/after `sinceTs` (reports without a readable date are kept).
   * @param {MmradReportEntry[]} reports
   * @param {number} sinceTs
   */
  function filterImagingReportsSince(reports, sinceTs) {
    if (!(sinceTs > 0)) return reports;
    return reports.filter((report) => {
      const ts = parseLooseDate(report.date);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  /** @param {MmradReportEntry | null | undefined} report */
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
   * @param {MmradReportEntry | null | undefined} report
   * @returns {Promise<{ text: string, findings: string, impression: string }>}
   */
  async function fetchImagingReportText(report) {
    if (!report) return { text: "", findings: "", impression: "" };
    if (reportTextCache.has(report.key)) {
      return /** @type {{ text: string, findings: string, impression: string }} */ (
        reportTextCache.get(report.key)
      );
    }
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
   * @param {Attention | null | undefined} att
   * @param {{ maxReports?: number }} [opts]
   * @returns {Promise<{ ok: true, entries: Array<{ date: string, label: string, text: string, findings: string, impression: string }> } | { ok: false, reason: string }>}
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

  /** @param {Date} date */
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

  /**
   * Never opens the portal nor asks for ClaveÚnica: without a live session it is just unavailable.
   * @param {Attention | null | undefined} att
   * @returns {Promise<{ ok: true, rut: string, client: ExalabClientLike } | { ok: false, reason: string }>}
   */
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
   * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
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
   * @param {Attention | null | undefined} att
   * @param {{ days?: number, sinceTs?: number }} [opts]
   * @returns {Promise<{ ok: true, rut: string, client: ExalabClientLike, folios: ExalabFolio[] } | { ok: false, reason: string }>}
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
    const folios = /** @type {ExalabFolio[]} */ (exalabFoliosCache.get(cacheKey) || []);
    return { ok: true, rut: access.rut, client: access.client, folios };
  }

  /**
   * Text of the latest reports, each one read only after the client's own check that
   * the PDF belongs to this patient; a folio that fails it is listed without text.
   * @param {Attention | null | undefined} att
   * @param {{ maxReports?: number }} [opts]
   * @returns {Promise<{ ok: true, entries: Array<{ date: string, exams: string, text: string }> } | { ok: false, reason: string }>}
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
      const cachedText = /** @type {string | undefined} */ (exalabTextCache.get(key));
      entries.push({ date: exam.date || "", exams: exam.exams || "", text: cachedText || "" });
    }
    return { ok: true, entries };
  }

  /**
   * Original PDF bytes plus RUT-verified extracted text for one Exalab folio.
   * @param {Attention | null | undefined} att
   * @param {ExalabFolio} folio
   * @returns {Promise<{ bytes: Uint8Array, text: string }>}
   */
  async function fetchExalabFolioReport(att, folio) {
    if (!exalabClient) throw new Error("Exalab no disponible");
    const rut = exalabClient.exalabRut(att?.rutRaw || att?.rutFormatted);
    try {
      const report = await exalabClient.fetchExalabReport({
        exam: folio,
        rut,
        signal: AbortSignal.timeout(EXALAB_TIMEOUT_MS),
      });
      if (report.text) exalabTextCache.set(`${rut}|${folio.source}|${folio.id}`, report.text);
      return report;
    } catch (error) {
      throw new Error(exalabClient.exalabErrorMessage(error));
    }
  }

  /**
   * Original PDF of one listed folio. The client verifies that it belongs to the
   * patient before returning it; a failure is thrown with a message fit for the user.
   * @param {Attention | null | undefined} att
   * @param {ExalabFolio} folio  an entry of `listExalabFolios(att).folios`
   * @returns {Promise<Uint8Array>}
   */
  async function fetchExalabFolioPdf(att, folio) {
    return (await fetchExalabFolioReport(att, folio)).bytes;
  }

  // --- Ficha Médico Hospitalizaciones ---

  /** @returns {Promise<{ ok: true } | { ok: false, reason: string }>} */
  async function checkHospitalizationAccess() {
    if (!fichaMedicoClient) return unavailable("Informes de hospitalización no configurados");
    const ready = await fichaMedicoClient.checkReadiness().catch(() => null);
    if (!ready || !ready.ready) {
      return unavailable(
        ready && !ready.hasPermission
          ? "Ficha Médico sin permiso de acceso en este navegador"
          : "Ficha Médico sin sesión ni credenciales cifradas"
      );
    }
    return { ok: true };
  }

  /** @param {Attention | null | undefined} att */
  async function listHospitalizationEpisodes(att) {
    if (!fichaMedicoClient) return unavailable("Ficha Médico no disponible");
    const res = await fichaMedicoClient.listPatientEpisodes(att).catch(() => null);
    if (!res || !res.ok) {
      return unavailable((res && res.error) || "No se pudieron consultar hospitalizaciones");
    }
    return { ok: /** @type {const} */ (true), episodes: res.episodes };
  }

  /** @param {Attention | null | undefined} att */
  function getCachedHospitalizationEpisodes(att) {
    return fichaMedicoClient ? fichaMedicoClient.getCachedEpisodes(att) : null;
  }

  /**
   * @param {readonly import("../lib/clinical/fichamedico.js").HospitalizationEpisode[]} episodes
   * @param {number} sinceTs
   */
  function filterHospitalizationEpisodesSince(episodes, sinceTs) {
    if (!(sinceTs > 0)) return [...episodes];
    return episodes.filter((ep) => {
      const ts = parseLooseDate(ep.endDate || ep.startDate);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  /**
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationEpisode} episode
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationReportType} [reportType]
   * @param {{ patientName?: string }} [opts]
   */
  async function fetchHospitalizationReportPdf(episode, reportType = "epicrisis", opts = {}) {
    if (!fichaMedicoClient) throw new Error("Ficha Médico no disponible");
    const res = await fichaMedicoClient.downloadReportPdf(episode, reportType, opts);
    if (!res.ok) throw new Error(res.error);
    return res.bytes;
  }

  /**
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationEpisode} episode
   * @param {import("../lib/clinical/fichamedico.js").HospitalizationReportType} [reportType]
   * @param {{ patientName?: string }} [opts]
   */
  async function fetchHospitalizationReportText(episode, reportType = "epicrisis", opts = {}) {
    if (!fichaMedicoClient) throw new Error("Ficha Médico no disponible");
    const res = await fichaMedicoClient.extractReportText(episode, reportType, opts);
    if (!res.ok) throw new Error(res.error);
    return res;
  }

  return {
    clear,
    checkLabAccess,
    checkImagingAccess,
    listLabOrders,
    loadLabDetails,
    getLabOrderDetail,
    filterLabOrdersSince,
    fetchLabOrderPdf,
    getLabResults,
    listImagingReports,
    listAllImagingExams,
    filterImagingReportsSince,
    fetchImagingReportPdf,
    fetchImagingReportText,
    getImagingReports,
    checkExalabAccess,
    listExalabFolios,
    getExalabReports,
    fetchExalabFolioReport,
    fetchExalabFolioPdf,
    checkHospitalizationAccess,
    listHospitalizationEpisodes,
    getCachedHospitalizationEpisodes,
    filterHospitalizationEpisodesSince,
    fetchHospitalizationReportPdf,
    fetchHospitalizationReportText,
  };
}
