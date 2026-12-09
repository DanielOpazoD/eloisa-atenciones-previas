import { isValidChileanRut, normalizeRut } from "../lib/clinical/formatters.js";
import { base64ToUint8Array } from "./binary.js";

const BASE = new URL("https://exalab.saludoriente.cl/web_ssmo/");
export const EXALAB_HOME_URL = new URL("index.php", BASE).href;
export const EXALAB_ORIGIN_PATTERN = `${BASE.origin}/*`;

const HTML_LIMIT = 8 * 1024 * 1024;
const PDF_LIMIT = 32 * 1024 * 1024;
const PDF_PATH = /^\/web_ssmo\/pdf\/[A-Za-z0-9_-]+\.pdf$/;
const LIST_HEADERS = ["Num", "N Examen", "Fecha", "Hora", "Rut", "Nombre", "Laboratorio/Procedencia", "Examenes"];
const FOLIO_ROW = /^\s*ver_ficha_param2\(\s*(['"])([^'"]+)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*\)\s*;?\s*$/;
const LOGIN_MARKER = /pantallassmo\.php|iniciar sesi[oó]n con Clave[úu]nica|accounts\.claveunica\.gob\.cl\/accounts\/login/i;
const EXALAB_SOURCE_PATHS = new Set([
  "localhost/web_ssmo/proactive/getexamen.php",
  "localhost/web_ssmo/controlador/detalleexamenesexalab.php",
  "syslab.calvomackenna.cl/detalleexameneshlcm.php",
]);

class ExalabError extends Error {
  /** @param {string} message @param {string} [code] */
  constructor(message, code = "") {
    super(message);
    this.code = code;
  }
}

/** @param {unknown} error */
export function exalabErrorCode(error) {
  return error instanceof ExalabError ? error.code : "";
}

const sessionRequired = () => new ExalabError("Abre Exalab e ingresa con ClaveÚnica en este perfil de Chrome. Luego vuelve a consultar.");
const sourceChanged = () => new ExalabError("No se pudo verificar la respuesta de Exalab. Revisa el portal original.");
const patientMismatch = () => new ExalabError("El RUT del listado o del PDF no coincide con el paciente seleccionado, o no se pudo verificar.");

/** @param {unknown} error */
export function exalabErrorMessage(error) {
  return error instanceof ExalabError
    ? error.message
    : "No se pudo completar la consulta. Revisa tu conexión y vuelve a intentar.";
}

/** @param {unknown} value */
export function exalabRut(value) {
  if (!isValidChileanRut(value)) return "";
  const compact = normalizeRut(value);
  return `${compact.slice(0, -1)}-${compact.slice(-1)}`;
}

/** @param {unknown} value */
export function validExalabDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** @param {string} value @param {string} folio */
function sourceParameter(value, folio) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw sourceChanged();
  }
  const internal = /^10(?:\.\d{1,3}){3}$/.test(url.hostname) &&
    url.pathname.toLowerCase() === "/syslab/detalleexamenes.php";
  const recognized = internal || EXALAB_SOURCE_PATHS.has(url.hostname + url.pathname.toLowerCase());
  if (!recognized || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.hash || (!internal && url.port) ||
      [...url.searchParams].length !== 1 || url.searchParams.get("id") !== folio) {
    throw sourceChanged();
  }
  // This is an opaque parameter returned to Exalab's own report viewer.
  return url.href;
}

/** @param {string} html */
function parseMarkup(html) {
  // Parse in a detached document. The fragment and its nodes are never inserted into the panel.
  const documentWithoutWindow = document.implementation.createHTMLDocument();
  const range = documentWithoutWindow.createRange();
  range.selectNodeContents(documentWithoutWindow.body);
  return range.createContextualFragment(html);
}

/** @param {Node} node */
const cellText = (node) => (node.textContent || "").replace(/\s+/g, " ").trim();

/**
 * @typedef {{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }} ExalabExam
 */

/** @param {string} html @param {string} rut @returns {ExalabExam[]} */
function parseExalabList(html, rut) {
  if (!html.trim()) return [];
  const fragment = parseMarkup(html);
  const rows = [...fragment.querySelectorAll("tr")].map((element) => ({
    element,
    action: element.getAttribute("onclick"),
    cells: [...element.querySelectorAll(":scope > td, :scope > th")].map(cellText),
  }));
  /** @param {{ cells: string[] }} row */
  const isHeader = ({ cells }) => cells.length === LIST_HEADERS.length &&
    cells.every((cell, index) => cell === LIST_HEADERS[index]);
  /** @type {Map<string, ExalabExam>} */
  const folios = new Map();
  const reportTables = new Set();
  for (const { element, action, cells } of rows) {
    if (action === null) continue;
    const match = FOLIO_ROW.exec(action);
    if (!match || cells.length < LIST_HEADERS.length) throw sourceChanged();
    const [, , source, id, rutBody] = match;
    if (exalabRut(cells[4]) !== rut || rutBody !== rut.split("-")[0]) throw patientMismatch();
    if (cells[1] !== id) throw sourceChanged();
    const stamp = /^(\d{2})-(\d{2})-(\d{4})$/.exec(cells[2]);
    const date = stamp ? `${stamp[3]}-${stamp[2]}-${stamp[1]}` : "";
    const [, , , time, , , laboratory, exams] = cells;
    if (!validExalabDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) throw sourceChanged();
    reportTables.add(element.closest("table"));
    folios.set(`${source}:${id}`, {
      id, rut, date, time, laboratory, exams, source: sourceParameter(source, id),
    });
  }
  if (folios.size > 0) {
    const incomplete = rows.some((row) => row.action === null && !isHeader(row) &&
      row.cells.length > 1 && reportTables.has(row.element.closest("table")));
    if (incomplete) throw sourceChanged();
    return [...folios.values()];
  }
  if (rows.length === 1 && isHeader(rows[0]) && /Folios Asociados/i.test(cellText(fragment))) return [];
  if (LOGIN_MARKER.test(html)) throw sessionRequired();
  throw sourceChanged();
}

/** @param {string} html */
function parsePdfUrl(html) {
  if (LOGIN_MARKER.test(html)) throw sessionRequired();
  const frames = parseMarkup(html).querySelectorAll("object[data], iframe[src], embed[src]");
  if (frames.length !== 1) throw sourceChanged();
  const frame = frames[0];
  const path = frame.getAttribute(frame.tagName === "OBJECT" ? "data" : "src");
  if (!path) throw sourceChanged();
  let url;
  try {
    url = new URL(path, BASE);
  } catch {
    throw sourceChanged();
  }
  if (url.origin !== BASE.origin || url.username || url.password || url.search || url.hash ||
      !PDF_PATH.test(url.pathname)) throw sourceChanged();
  return url;
}

/** @param {Response} response @param {number} limit */
async function readBody(response, limit) {
  const tooLarge = () => new ExalabError("La respuesta excede el tamaño admitido. Revisa el informe en el portal Exalab.");
  if (Number(response.headers.get("Content-Length")) > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * @param {URL} url
 * @param {{ body?: Record<string, string> | null, pdf?: boolean }} [opts]
 */
async function exalabRequest(url, { body = null, pdf = false } = {}) {
  if (url.origin !== BASE.origin || !url.pathname.startsWith(BASE.pathname) ||
      url.username || url.password || url.search || url.hash) throw sourceChanged();
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    ...(body ? { body: new URLSearchParams(body), headers: { "X-Requested-With": "XMLHttpRequest" } } : {}),
    credentials: "include",
    redirect: "manual",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal: AbortSignal.timeout(25_000),
  });
  if (response.type === "opaqueredirect" || response.status === 401) throw sessionRequired();
  if (response.status === 403) throw new ExalabError("Exalab rechazó la petición. Comprueba el acceso en su portal y vuelve a intentar.");
  if (response.status === 429) throw new ExalabError("Exalab recibió demasiadas solicitudes. Espera antes de volver a intentar.");
  if (!response.ok) throw new ExalabError("Exalab no está disponible en este momento. Vuelve a intentar.");
  const bytes = await readBody(response, pdf ? PDF_LIMIT : HTML_LIMIT);
  if (pdf) return bytes;
  const contentType = response.headers.get("Content-Type") || "";
  if (/charset\s*=\s*['"]?(?:iso-8859-1|windows-1252|latin-1)/i.test(contentType)) {
    return new TextDecoder("windows-1252").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function checkExalabSession() {
  const html = await exalabRequest(new URL(EXALAB_HOME_URL));
  if (typeof html === "string" && parseMarkup(html).querySelector("#rut")) return;
  if (typeof html === "string" && LOGIN_MARKER.test(html)) throw sessionRequired();
  throw sourceChanged();
}

/** @param {{ rut: string, from: string, to: string, signal: AbortSignal }} opts */
export async function searchExalab({ rut, from, to, signal }) {
  const patient = exalabRut(rut);
  if (!patient) throw patientMismatch();
  if (!validExalabDate(from) || !validExalabDate(to) || from > to) {
    throw new ExalabError("Selecciona un período válido.");
  }
  return navigator.locks.request("eloisa-exalab", { signal }, async () => {
    await checkExalabSession();
    signal.throwIfAborted();
    const html = await exalabRequest(new URL("controlador/consulta.php", BASE), { body: { rut: patient } });
    if (typeof html !== "string") throw sourceChanged();
    if (!html.trim()) await checkExalabSession();
    return parseExalabList(html, patient)
      .filter((exam) => exam.date >= from && exam.date <= to)
      .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || Number(b.id) - Number(a.id));
  });
}

/** @param {string} text @param {string} rut */
export function verifyExalabPdfRut(text, rut) {
  const formatted = text.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-");
  const identified = [...formatted.matchAll(/(?<![\d.])(\d{1,2}(?:\.?\d{3}){2}|\d{3}\.?\d{3})\s*-\s*([0-9K])\b/gi)];
  if (!identified.length || identified.some(([, body, dv]) => exalabRut(`${body}-${dv}`) !== rut)) {
    throw patientMismatch();
  }
  const labels = formatted.matchAll(/\b(?:RUT(?:\s*\/\s*FIC)?|RUN|IDENTIFICACI[OÓ]N)\s*[:.]?\s*(\d[\d.]*)/gi);
  for (const [, body] of labels) {
    if (body.replace(/\./g, "") !== rut.split("-")[0]) throw patientMismatch();
  }
}

/** @param {Uint8Array} bytes @param {string} rut @param {AbortSignal} signal */
async function verifyPdf(bytes, rut, signal) {
  const decoder = new TextDecoder();
  if (decoder.decode(bytes.subarray(0, 5)) !== "%PDF-" ||
      !decoder.decode(bytes.subarray(-2048)).includes("%%EOF")) {
    if (LOGIN_MARKER.test(decoder.decode(bytes.subarray(0, 64 * 1024)))) throw sessionRequired();
    throw new ExalabError("Exalab no devolvió un PDF completo. Revisa el informe en el portal original.");
  }

  // Import the bundled text reader only when opening a report; retain the original bytes for the viewer.
  const pdfModule = new URL("../vendor/pdfjs/pdf.mjs", import.meta.url).href;
  const { getDocument, GlobalWorkerOptions } = await import(pdfModule);
  GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.mjs", import.meta.url).href;
  signal.throwIfAborted();
  const task = getDocument({ data: bytes.slice(), useWasm: false, useSystemFonts: true, disableFontFace: true, verbosity: 0 });
  let destroying;
  const destroy = () => destroying ||= task.destroy().catch(() => {});
  const abort = () => { void destroy(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const report = await task.promise;
    const pages = [];
    const lines = [];
    for (let index = 1; index <= report.numPages; index += 1) {
      signal.throwIfAborted();
      const page = await report.getPage(index);
      const content = /** @type {{ items: Array<{ str?: string, hasEOL?: boolean }> }} */ (await page.getTextContent());
      pages.push(content.items.map((item) => item.str || "").join(" "));
      // Same text with the report's own line breaks, for readers that need its rows.
      lines.push(content.items.map((item) => `${item.str || ""}${item.hasEOL ? "\n" : " "}`).join(""));
      page.cleanup();
    }
    verifyExalabPdfRut(pages.join("\n"), rut);
    return lines.join("\n");
  } finally {
    signal.removeEventListener("abort", abort);
    await destroy();
  }
}

/**
 * The original PDF of one folio plus its text, line by line. The text is only
 * returned after the same patient-identity check that guards "Ver PDF".
 * @param {{ exam: ExalabExam, rut: string, signal: AbortSignal }} opts
 * @returns {Promise<{ bytes: Uint8Array, text: string }>}
 */
export async function fetchExalabReport({ exam, rut, signal }) {
  const patient = exalabRut(rut);
  if (!patient || exam?.rut !== patient) throw patientMismatch();
  if (!/^\d+$/.test(exam.id)) throw sourceChanged();
  const source = sourceParameter(exam.source, exam.id);
  // The portal generates reports in its session. Keep viewer preparation and download together across panels.
  const bytes = await navigator.locks.request("eloisa-exalab", { signal }, async () => {
    await checkExalabSession();
    signal.throwIfAborted();
    const html = await exalabRequest(new URL("controlador/ventana.php", BASE), {
      body: { url: source, id: exam.id, rut: patient.split("-")[0] },
    });
    if (typeof html !== "string") throw sourceChanged();
    return exalabRequest(parsePdfUrl(html), { pdf: true });
  });
  signal.throwIfAborted();
  if (typeof bytes === "string") throw sourceChanged();
  try {
    const text = await verifyPdf(bytes, patient, signal);
    return { bytes, text };
  } catch (error) {
    if (error instanceof ExalabError || signal.aborted) throw error;
    throw new ExalabError("No se pudo comprobar la identidad en este PDF. Revisa el informe en el portal Exalab.");
  }
}

/** @param {{ exam: ExalabExam, rut: string, signal: AbortSignal }} opts */
export async function fetchExalabPdf({ exam, rut, signal }) {
  return (await fetchExalabReport({ exam, rut, signal })).bytes;
}

/**
 * Validates and normalizes folios returned by the Mac Mini bridge using the exact
 * same patient-RUT, date/time, and source-allowlist invariants as direct mode.
 * @param {readonly unknown[]} rawItems
 * @param {string} rut
 * @returns {ExalabExam[]}
 */
export function validateBridgeExalabList(rawItems, rut) {
  if (!Array.isArray(rawItems)) throw sourceChanged();
  /** @type {Map<string, ExalabExam>} */
  const folios = new Map();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw sourceChanged();
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const id = String(rec.id || "").trim();
    const date = String(rec.date || "").trim();
    const time = String(rec.time || "").trim();
    const laboratory = String(rec.laboratory || "").trim();
    const exams = String(rec.exams || "").trim();
    const sourceRaw = String(rec.source || "").trim();
    if (!/^\d+$/.test(id)) throw sourceChanged();
    if (exalabRut(rec.rut) !== rut) throw patientMismatch();
    if (!validExalabDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) {
      throw sourceChanged();
    }
    const source = sourceParameter(sourceRaw, id);
    folios.set(`${source}:${id}`, { id, rut, date, time, laboratory, exams, source });
  }
  return [...folios.values()];
}

/**
 * Maps a bridge transport failure object into a safe `ExalabError` carrying its code.
 * @param {Record<string, unknown> | null | undefined} res
 * @param {string} fallback
 */
function bridgeFailureToError(res, fallback) {
  const code = typeof res?.code === "string" ? res.code : "EXALAB_ERROR";
  const msg = typeof res?.error === "string" && res.error.trim() ? res.error.trim() : fallback;
  return new ExalabError(msg, code);
}

/**
 * Creates a dual-mode Exalab client shared across the Exalab modal, AI Preconsult,
 * and Full Record Export:
 *  - `"direct"`: uses the clinician's live Chrome ClaveÚnica session (default).
 *  - `"bridge"`: routes through the personal Mac Mini Express bridge via `background.js`
 *    while preserving strict client-side RUT validation on both folio lists and PDF text.
 *
 * @param {{
 *   configStore: {
 *     ensureLoaded: () => Promise<{ mode: "direct" | "bridge", baseUrl: string, tokenValue: string, originPattern: string }>,
 *     getMode: () => "direct" | "bridge",
 *     getActiveOriginPattern: () => string,
 *     validateCurrent: () => { ok: true, mode: "direct" | "bridge", baseUrl: string, token: string } | { ok: false, error: string },
 *   },
 *   checkBridgeHealth: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *   searchBridgeExams: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *   fetchBridgePdf: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *   syncBridgeSession?: ((payload: Record<string, unknown>) => Promise<Record<string, unknown>>) | null,
 *   hasDirectPermission?: (() => Promise<boolean>) | null,
 *   hasCookiePermission?: (() => Promise<boolean>) | null,
 *   isAutoSyncEnabled?: (() => Promise<boolean>) | null,
 *   directHandlers?: {
 *     checkExalabSession?: typeof checkExalabSession,
 *     searchExalab?: typeof searchExalab,
 *     fetchExalabReport?: typeof fetchExalabReport,
 *   } | null,
 * }} deps
 */
export function createExalabClient({
  configStore,
  checkBridgeHealth,
  searchBridgeExams,
  fetchBridgePdf,
  syncBridgeSession = null,
  hasDirectPermission = null,
  hasCookiePermission = null,
  isAutoSyncEnabled = null,
  directHandlers = null,
}) {
  const directCheck = directHandlers?.checkExalabSession || checkExalabSession;
  const directSearch = directHandlers?.searchExalab || searchExalab;
  const directFetchReport = directHandlers?.fetchExalabReport || fetchExalabReport;
  let lastTransportNote = "";
  let lastSyncUnsupported = false;

  async function resolveBridgeCreds() {
    await configStore.ensureLoaded();
    const valid = configStore.validateCurrent();
    if (!valid.ok) {
      throw new ExalabError(valid.error, "EXALAB_INVALID_CONFIG");
    }
    return valid;
  }

  /** @returns {Promise<"direct" | "bridge">} */
  async function getActiveMode() {
    const snap = await configStore.ensureLoaded();
    return snap.mode;
  }

  /** @returns {Promise<string>} */
  async function getRequiredOriginPattern() {
    const snap = await configStore.ensureLoaded();
    return snap.originPattern || EXALAB_ORIGIN_PATTERN;
  }

  /**
   * Explicitly pushes Chrome's current Exalab `PHPSESSID` to the Mac mini bridge.
   * @returns {Promise<{ ok: boolean, code: string, error?: string, sessionCheckedAt?: string }>}
   */
  async function syncSessionToBridge() {
    if (typeof syncBridgeSession !== "function") {
      return { ok: false, code: "EXALAB_SYNC_UNSUPPORTED", error: "Sincronización automática no disponible." };
    }
    const creds = await resolveBridgeCreds();
    const res = await syncBridgeSession({ baseUrl: creds.baseUrl, token: creds.token });
    if (res && res.ok === true) {
      lastSyncUnsupported = false;
      return {
        ok: true,
        code: "OK",
        sessionCheckedAt: typeof res.sessionCheckedAt === "string" ? res.sessionCheckedAt : "",
      };
    }
    const code = typeof res?.code === "string" ? res.code : "EXALAB_ERROR";
    if (code === "EXALAB_SYNC_UNSUPPORTED") lastSyncUnsupported = true;
    return {
      ok: false,
      code,
      error: typeof res?.error === "string" ? res.error : "No se pudo sincronizar la sesión de Exalab.",
    };
  }

  /** @param {{ baseUrl: string, token: string }} creds */
  async function trySilentAutoSync(creds) {
    if (typeof syncBridgeSession !== "function") return { synced: false, code: "" };
    const autoOn = typeof isAutoSyncEnabled === "function" ? await isAutoSyncEnabled().catch(() => false) : false;
    const cookieOk = typeof hasCookiePermission === "function" ? await hasCookiePermission().catch(() => false) : false;
    if (!autoOn || !cookieOk) return { synced: false, code: "" };
    const res = await syncBridgeSession({ baseUrl: creds.baseUrl, token: creds.token }).catch(() => null);
    if (res && res.ok === true) {
      lastSyncUnsupported = false;
      return { synced: true, code: "OK" };
    }
    const code = typeof res?.code === "string" ? res.code : "";
    if (code === "EXALAB_SYNC_UNSUPPORTED") lastSyncUnsupported = true;
    return { synced: false, code };
  }

  async function canFallbackToDirectChrome() {
    if (typeof hasDirectPermission !== "function") return false;
    const allowed = await hasDirectPermission().catch(() => false);
    if (!allowed) return false;
    try {
      await directCheck();
      return true;
    } catch {
      return false;
    }
  }

  async function checkSession() {
    lastTransportNote = "";
    const snap = await configStore.ensureLoaded();
    if (snap.mode !== "bridge") {
      return await directCheck();
    }
    const creds = await resolveBridgeCreds();
    let res = await checkBridgeHealth({
      baseUrl: creds.baseUrl,
      token: creds.token,
    });
    if ((!res || res.ok !== true) && res?.code === "EXALAB_SESSION_EXPIRED") {
      const healed = await trySilentAutoSync(creds);
      if (healed.synced) {
        res = await checkBridgeHealth({ baseUrl: creds.baseUrl, token: creds.token });
        if (res && res.ok === true) {
          lastTransportNote = "Sesión del puente renovada automáticamente desde Chrome.";
          return;
        }
      }
    }
    if (!res || res.ok !== true) {
      throw bridgeFailureToError(res, "No se pudo verificar la sesión de Exalab en el puente Mac mini.");
    }
  }

  /** @param {{ rut: string, from: string, to: string, signal: AbortSignal }} opts */
  async function search({ rut, from, to, signal }) {
    lastTransportNote = "";
    const snap = await configStore.ensureLoaded();
    if (snap.mode !== "bridge") {
      return await directSearch({ rut, from, to, signal });
    }
    const patient = exalabRut(rut);
    if (!patient) throw patientMismatch();
    if (!validExalabDate(from) || !validExalabDate(to) || from > to) {
      throw new ExalabError("Selecciona un período válido.");
    }
    const creds = await resolveBridgeCreds();
    signal.throwIfAborted();
    let res = await searchBridgeExams({
      baseUrl: creds.baseUrl,
      token: creds.token,
      rut: patient,
    });
    signal.throwIfAborted();
    if ((!res || res.ok !== true) && res?.code === "EXALAB_SESSION_EXPIRED") {
      const healed = await trySilentAutoSync(creds);
      if (healed.synced) {
        res = await searchBridgeExams({ baseUrl: creds.baseUrl, token: creds.token, rut: patient });
        signal.throwIfAborted();
        if (res && res.ok === true) {
          lastTransportNote = "Puente reconectado automáticamente";
        }
      }
      if ((!res || res.ok !== true) && (await canFallbackToDirectChrome())) {
        signal.throwIfAborted();
        lastTransportNote = "Puente Mac mini vencido · usando sesión activa de este Chrome";
        return await directSearch({ rut: patient, from, to, signal });
      }
    }
    if (!res || res.ok !== true) {
      throw bridgeFailureToError(res, "No se pudieron consultar los folios en el puente Exalab.");
    }
    return validateBridgeExalabList(/** @type {readonly unknown[]} */ (res.data), patient)
      .filter((exam) => exam.date >= from && exam.date <= to)
      .sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || Number(b.id) - Number(a.id));
  }

  /**
   * @param {{ exam: ExalabExam, rut: string, signal: AbortSignal }} opts
   * @returns {Promise<{ bytes: Uint8Array, text: string }>}
   */
  async function fetchReport({ exam, rut, signal }) {
    lastTransportNote = "";
    const snap = await configStore.ensureLoaded();
    if (snap.mode !== "bridge") {
      return await directFetchReport({ exam, rut, signal });
    }
    const patient = exalabRut(rut);
    if (!patient || exam?.rut !== patient) throw patientMismatch();
    if (!/^\d+$/.test(exam.id)) throw sourceChanged();
    const source = sourceParameter(exam.source, exam.id);
    const creds = await resolveBridgeCreds();
    signal.throwIfAborted();
    let res = await fetchBridgePdf({
      baseUrl: creds.baseUrl,
      token: creds.token,
      source,
      id: exam.id,
      rut: patient,
      fileName: `Exalab_${exam.date}_${exam.id}.pdf`,
    });
    signal.throwIfAborted();
    if ((!res || res.ok !== true) && res?.code === "EXALAB_SESSION_EXPIRED") {
      const healed = await trySilentAutoSync(creds);
      if (healed.synced) {
        res = await fetchBridgePdf({
          baseUrl: creds.baseUrl,
          token: creds.token,
          source,
          id: exam.id,
          rut: patient,
          fileName: `Exalab_${exam.date}_${exam.id}.pdf`,
        });
        signal.throwIfAborted();
      }
      if ((!res || res.ok !== true) && (await canFallbackToDirectChrome())) {
        signal.throwIfAborted();
        lastTransportNote = "Puente Mac mini vencido · usando sesión activa de este Chrome";
        return await directFetchReport({ exam, rut: patient, signal });
      }
    }
    if (!res || res.ok !== true || typeof res.base64 !== "string" || !res.base64) {
      throw bridgeFailureToError(res, "No se pudo descargar el PDF desde el puente Exalab.");
    }
    /** @type {Uint8Array} */
    let bytes;
    try {
      bytes = base64ToUint8Array(res.base64);
    } catch {
      throw new ExalabError("El puente Exalab devolvió un PDF corrupto.", "EXALAB_ERROR");
    }
    try {
      const text = await verifyPdf(bytes, patient, signal);
      return { bytes, text };
    } catch (error) {
      if (error instanceof ExalabError || signal.aborted) throw error;
      throw new ExalabError("No se pudo comprobar la identidad en este PDF. Revisa el informe en el portal Exalab.");
    }
  }

  /** @param {{ exam: ExalabExam, rut: string, signal: AbortSignal }} opts */
  async function fetchPdf({ exam, rut, signal }) {
    return (await fetchReport({ exam, rut, signal })).bytes;
  }

  return {
    exalabRut,
    validExalabDate,
    exalabErrorMessage,
    exalabErrorCode,
    getMode: () => configStore.getMode(),
    getActiveMode,
    getRequiredOriginPattern,
    syncBridgeSession: syncSessionToBridge,
    getLastTransportNote: () => lastTransportNote,
    isSyncUnsupported: () => lastSyncUnsupported,
    checkExalabSession: checkSession,
    searchExalab: search,
    searchExalabAll: async (/** @type {{ rut: string, signal: AbortSignal }} */ { rut, signal }) => {
      return await search({ rut, from: "1900-01-01", to: "2999-12-31", signal });
    },
    fetchExalabReport: fetchReport,
    fetchExalabPdf: fetchPdf,
  };
}
