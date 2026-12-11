/**
 * Single canonical source of truth for Rayen / Eloísa API contracts & domain rules.
 * Loaded directly by Chrome content_scripts (before content.js), sidepanel.html
 * (before sidepanel.js), and Node unit tests — zero duplication, zero build step.
 */
((root, factory) => {
  const api = factory();
  root.EloisaContracts = /** @type {EloisaContractsApi} */ (/** @type {unknown} */ (api));
  if (typeof module === "object" && module.exports) {
    module.exports = api;
    const payloads = require("./rayen-contract-payloads.js");
    const catalogs = require("./rayen-catalogs.js");
    Object.assign(api, payloads, catalogs);
  }
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  const MAX_RANGE_CHUNKS = 24;

  /** Canonical bridge action names (Side Panel <-> Background <-> Content Script). */
  const ACTIONS = Object.freeze({
    PING: "PING",
    GET_SESSION: "GET_SESSION",
    GET_ACTIVE_PATIENT: "GET_ACTIVE_PATIENT",
    FETCH_MY_ATTENTIONS: "FETCH_MY_ATTENTIONS",
    FETCH_SCHEDULED_APPOINTMENTS: "FETCH_SCHEDULED_APPOINTMENTS",
    FETCH_ATTENTION_DETAIL: "FETCH_ATTENTION_DETAIL",
    BATCH_RESOLVE_USER_IDS: "BATCH_RESOLVE_USER_IDS",
    HYDRATE_PATIENT_ATTENTIONS: "HYDRATE_PATIENT_ATTENTIONS",
    FETCH_PATIENT_HISTORY: "FETCH_PATIENT_HISTORY",
    LOOKUP_PATIENT_BY_RUT: "LOOKUP_PATIENT_BY_RUT",
    FETCH_OPEN_ATTENTION_FOR_EDIT: "FETCH_OPEN_ATTENTION_FOR_EDIT",
    SAVE_ANAMNESIS: "SAVE_ANAMNESIS",
    FETCH_OPEN_ATTENTION_STATE: "FETCH_OPEN_ATTENTION_STATE",
    SAVE_ORDEN_ATENCION_INTERNA: "SAVE_ORDEN_ATENCION_INTERNA",
    DELETE_ORDEN_ATENCION_INTERNA: "DELETE_ORDEN_ATENCION_INTERNA",
    CLOSE_OPEN_ATTENTION: "CLOSE_OPEN_ATTENTION",
    FETCH_RECIPE_RENEWAL_CONTEXT: "FETCH_RECIPE_RENEWAL_CONTEXT",
    CREATE_RENEWED_RECIPE: "CREATE_RENEWED_RECIPE",
    DELETE_OPEN_RECIPE: "DELETE_OPEN_RECIPE",
    FETCH_ACTIVITY_CATALOG: "FETCH_ACTIVITY_CATALOG",
    REGISTER_ATTENTION_ACTIVITY: "REGISTER_ATTENTION_ACTIVITY",
    UPDATE_ATTENTION_DIAGNOSIS: "UPDATE_ATTENTION_DIAGNOSIS",
    FETCH_SIC_CONTEXT: "FETCH_SIC_CONTEXT",
    FETCH_SIC_DESTINATIONS: "FETCH_SIC_DESTINATIONS",
    CREATE_SIC: "CREATE_SIC",
    DELETE_SIC: "DELETE_SIC",
    FETCH_RAYEN_LAB_CONTEXT: "FETCH_RAYEN_LAB_CONTEXT",
    FETCH_RAYEN_LAB_GROUP_EXAMS: "FETCH_RAYEN_LAB_GROUP_EXAMS",
    CREATE_RAYEN_LAB_ORDER: "CREATE_RAYEN_LAB_ORDER",
    DELETE_RAYEN_LAB_ORDER: "DELETE_RAYEN_LAB_ORDER",
    FETCH_RAYEN_OAP_CONTEXT: "FETCH_RAYEN_OAP_CONTEXT",
    FETCH_RAYEN_OAP_EXAMS: "FETCH_RAYEN_OAP_EXAMS",
    FETCH_RAYEN_OAP_DESTINO: "FETCH_RAYEN_OAP_DESTINO",
    CREATE_RAYEN_OAP_ORDER: "CREATE_RAYEN_OAP_ORDER",
    DELETE_RAYEN_OAP_ORDER: "DELETE_RAYEN_OAP_ORDER",
    FETCH_DRUG_ARSENAL: "FETCH_DRUG_ARSENAL",
    FETCH_PREVIOUS_RECIPES_FOR_PATIENT: "FETCH_PREVIOUS_RECIPES_FOR_PATIENT",
    FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT: "FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT",
    FETCH_ACTIVE_MEDS_BRIEF: "FETCH_ACTIVE_MEDS_BRIEF",
    FETCH_DOCUMENT_PDF: "FETCH_DOCUMENT_PDF",
    FETCH_PATIENT_PROFILE_AND_ATTACHMENTS: "FETCH_PATIENT_PROFILE_AND_ATTACHMENTS",
    RESOLVE_ATTACHMENT_URL: "RESOLVE_ATTACHMENT_URL",
    FETCH_VISOR_SSMO_URL: "FETCH_VISOR_SSMO_URL",
  });

  /** Canonical error codes shared across bridge layers. */
  const ERROR_CODES = Object.freeze({
    NO_ELOISA_TAB: "NO_ELOISA_TAB",
    NOT_LOGGED_IN: "NOT_LOGGED_IN",
    SESSION_EXPIRED: "SESSION_EXPIRED",
    ABORTED: "ABORTED",
    TIMEOUT: "TIMEOUT",
    API_ERROR: "API_ERROR",
    NETWORK_ERROR: "NETWORK_ERROR",
    USER_ID_NOT_FOUND: "USER_ID_NOT_FOUND",
    INVALID_DOC: "INVALID_DOC",
    PDF_ERROR: "PDF_ERROR",
    EMPTY_PDF: "EMPTY_PDF",
    CONTENT_ERROR: "CONTENT_ERROR",
    BACKGROUND_ERROR: "BACKGROUND_ERROR",
    TAB_COMMUNICATION_ERROR: "TAB_COMMUNICATION_ERROR",
    ATTENTION_NOT_OPEN: "ATTENTION_NOT_OPEN",
    NOT_OWN_ATTENTION: "NOT_OWN_ATTENTION",
    WRITE_CONFLICT: "WRITE_CONFLICT",
    WRITE_IN_FLIGHT: "WRITE_IN_FLIGHT",
    INVALID_WRITE_PAYLOAD: "INVALID_WRITE_PAYLOAD",
    AI_PHI_BLOCKED: "AI_PHI_BLOCKED",
    AI_PERMISSION_DENIED: "AI_PERMISSION_DENIED",
    AI_INVALID_CONFIG: "AI_INVALID_CONFIG",
    AI_PROVIDER_ERROR: "AI_PROVIDER_ERROR",
    MMRAD_PERMISSION_DENIED: "MMRAD_PERMISSION_DENIED",
    MMRAD_NOT_LOGGED_IN: "MMRAD_NOT_LOGGED_IN",
    MMRAD_ERROR: "MMRAD_ERROR",
    SYSLAB_PERMISSION_DENIED: "SYSLAB_PERMISSION_DENIED",
    SYSLAB_AUTH_ERROR: "SYSLAB_AUTH_ERROR",
    SYSLAB_INVALID_CONFIG: "SYSLAB_INVALID_CONFIG",
    SYSLAB_ERROR: "SYSLAB_ERROR",
    EXALAB_PERMISSION_DENIED: "EXALAB_PERMISSION_DENIED",
    EXALAB_AUTH_ERROR: "EXALAB_AUTH_ERROR",
    EXALAB_SESSION_EXPIRED: "EXALAB_SESSION_EXPIRED",
    EXALAB_INVALID_CONFIG: "EXALAB_INVALID_CONFIG",
    EXALAB_ERROR: "EXALAB_ERROR",
    FIREBASE_PERMISSION_DENIED: "FIREBASE_PERMISSION_DENIED",
    FIREBASE_AUTH_ERROR: "FIREBASE_AUTH_ERROR",
    FIREBASE_ERROR: "FIREBASE_ERROR",
    FICHAMEDICO_PERMISSION_DENIED: "FICHAMEDICO_PERMISSION_DENIED",
    FICHAMEDICO_AUTH_REQUIRED: "FICHAMEDICO_AUTH_REQUIRED",
    FICHAMEDICO_INVALID_CONFIG: "FICHAMEDICO_INVALID_CONFIG",
    FICHAMEDICO_MFA_INVALID: "FICHAMEDICO_MFA_INVALID",
    FICHAMEDICO_MFA_SETUP_REQUIRED: "FICHAMEDICO_MFA_SETUP_REQUIRED",
    FICHAMEDICO_PASSWORD_CHANGE_REQUIRED: "FICHAMEDICO_PASSWORD_CHANGE_REQUIRED",
    FICHAMEDICO_REPORT_NOT_AVAILABLE: "FICHAMEDICO_REPORT_NOT_AVAILABLE",
    FICHAMEDICO_ERROR: "FICHAMEDICO_ERROR",
    URGENCIA_PERMISSION_DENIED: "URGENCIA_PERMISSION_DENIED",
    URGENCIA_AUTH_REQUIRED: "URGENCIA_AUTH_REQUIRED",
    URGENCIA_INVALID_CONFIG: "URGENCIA_INVALID_CONFIG",
    URGENCIA_INVALID_RUT: "URGENCIA_INVALID_RUT",
    URGENCIA_INVALID_REQUEST: "URGENCIA_INVALID_REQUEST",
    URGENCIA_MFA_INVALID: "URGENCIA_MFA_INVALID",
    URGENCIA_MFA_SETUP_REQUIRED: "URGENCIA_MFA_SETUP_REQUIRED",
    URGENCIA_FACILITY_MISMATCH: "URGENCIA_FACILITY_MISMATCH",
    URGENCIA_IDENTITY_MISMATCH: "URGENCIA_IDENTITY_MISMATCH",
    URGENCIA_REPORT_NOT_AVAILABLE: "URGENCIA_REPORT_NOT_AVAILABLE",
    URGENCIA_ERROR: "URGENCIA_ERROR",
  });

  /**
   * True when a bridge answer means the Eloísa session is gone (no tab, logged out
   * or expired): the panel goes back to the connect screen instead of showing an
   * error for that one request.
   * @param {{ code?: unknown } | null | undefined} res
   */
  function isSessionLost(res) {
    const code = res && res.code;
    return (
      code === ERROR_CODES.NO_ELOISA_TAB ||
      code === ERROR_CODES.NOT_LOGGED_IN ||
      code === ERROR_CODES.SESSION_EXPIRED
    );
  }

  /** Canonical chrome.runtime message envelopes. */
  const RUNTIME_EVENTS = Object.freeze({
    BRIDGE_CALL: "ELOISA_BRIDGE_CALL",
    OPEN_OR_FOCUS_TAB: "ELOISA_OPEN_OR_FOCUS_TAB",
    SESSION_CHANGED: "ELOISA_SESSION_CHANGED",
    SESSION_BROADCAST: "ELOISA_SESSION_BROADCAST",
    ACTIVE_PATIENT_CHANGED: "ELOISA_ACTIVE_PATIENT_CHANGED",
    ACTIVE_PATIENT_BROADCAST: "ELOISA_ACTIVE_PATIENT_BROADCAST",
    AI_COMPLETE: "ELOISA_AI_COMPLETE",
    AI_TEST_CONNECTION: "ELOISA_AI_TEST_CONNECTION",
    MMRAD_SEARCH: "ELOISA_MMRAD_SEARCH",
    MMRAD_REPORT: "ELOISA_MMRAD_REPORT",
    MMRAD_PDF: "ELOISA_MMRAD_PDF",
    SYSLAB_HEALTH: "ELOISA_SYSLAB_HEALTH",
    SYSLAB_SEARCH: "ELOISA_SYSLAB_SEARCH",
    SYSLAB_DETAILS: "ELOISA_SYSLAB_DETAILS",
    SYSLAB_PDF: "ELOISA_SYSLAB_PDF",
    EXALAB_HEALTH: "ELOISA_EXALAB_HEALTH",
    EXALAB_SEARCH: "ELOISA_EXALAB_SEARCH",
    EXALAB_PDF: "ELOISA_EXALAB_PDF",
    EXALAB_SYNC_SESSION: "ELOISA_EXALAB_SYNC_SESSION",
    EXALAB_SESSION_SYNCED: "ELOISA_EXALAB_SESSION_SYNCED",
    FIREBASE_CALL: "ELOISA_FIREBASE_CALL",
    FICHAMEDICO_PROBE_SESSION: "ELOISA_FICHAMEDICO_PROBE_SESSION",
    FICHAMEDICO_LOGIN: "ELOISA_FICHAMEDICO_LOGIN",
    FICHAMEDICO_SELECT_FACILITY: "ELOISA_FICHAMEDICO_SELECT_FACILITY",
    FICHAMEDICO_MFA_VALIDATE: "ELOISA_FICHAMEDICO_MFA_VALIDATE",
    FICHAMEDICO_SEARCH_EPISODES: "ELOISA_FICHAMEDICO_SEARCH_EPISODES",
    FICHAMEDICO_FETCH_PDF: "ELOISA_FICHAMEDICO_FETCH_PDF",
    URGENCIA_LOGIN: "ELOISA_URGENCIA_LOGIN",
    URGENCIA_OTP_VALIDATE: "ELOISA_URGENCIA_OTP_VALIDATE",
    URGENCIA_SELECT_PROFILE: "ELOISA_URGENCIA_SELECT_PROFILE",
    URGENCIA_SEARCH_EPISODES: "ELOISA_URGENCIA_SEARCH_EPISODES",
    URGENCIA_FETCH_DAU_PDF: "ELOISA_URGENCIA_FETCH_DAU_PDF",
  });

  /** Canonical local IndexedDB database name shared by encrypted-vault and background logout purge. */
  const VAULT_DB_NAME = "eloisa_ap_vault_v1";

  /** @param {number | string} n */
  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  /** @param {Date | string | number} date @param {boolean} [endOfDay] */
  function formatRayenDateParam(date, endOfDay = false) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return "";
    const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
    return `${ymd} ${endOfDay ? "235959" : "000000"}`;
  }

  /**
   * Formats a Date as Rayen's full timestamp `"YYYYMMDD HHmmss"` (used in PUT Anamnesis).
   */
  function formatRayenDateTimeNow(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())} ${pad2(
      d.getHours()
    )}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  }

  /** @param {unknown} str */
  function parseRayenDay(str) {
    const m = String(str || "").trim().match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  /**
   * Splits a Rayen date range into contiguous <= maxDays chunks (newest first)
   * because Eloísa rejects multi-patient HistorialAtencion queries > 100 days (HTTP 400).
   * @param {string} fromStr @param {string} toStr @param {number} [maxDays]
   */
  function splitRayenDateRange(fromStr, toStr, maxDays = 90) {
    const startDay = parseRayenDay(fromStr);
    const endDay = parseRayenDay(toStr);
    if (!startDay || !endDay || startDay > endDay) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }

    const totalDays = Math.round((endDay.getTime() - startDay.getTime()) / 86400000) + 1;
    const span = Math.max(1, Number(maxDays) || 90);
    if (totalDays <= span) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }

    const chunks = [];
    let cursorEnd = endDay;
    while (cursorEnd >= startDay && chunks.length < MAX_RANGE_CHUNKS) {
      let cursorStart = new Date(
        cursorEnd.getFullYear(),
        cursorEnd.getMonth(),
        cursorEnd.getDate() - (span - 1)
      );
      if (cursorStart < startDay) cursorStart = startDay;
      chunks.push({
        fromDate: formatRayenDateParam(cursorStart, false),
        toDate: formatRayenDateParam(cursorEnd, true),
      });
      if (cursorStart <= startDay) break;
      cursorEnd = new Date(
        cursorStart.getFullYear(),
        cursorStart.getMonth(),
        cursorStart.getDate() - 1
      );
    }
    return chunks;
  }

  /**
   * Builds a ±padDays window around a Rayen date string to stay safe across
   * Rapa Nui / Continental Chile midnight boundary offsets.
   * @param {unknown} fechaRaw @param {number} [padDays]
   */
  function buildDayWindowAroundRayenDate(fechaRaw, padDays = 1) {
    const base = parseRayenDay(fechaRaw);
    if (base) {
      const from = new Date(base.getTime());
      from.setDate(from.getDate() - padDays);
      const to = new Date(base.getTime());
      to.setDate(to.getDate() + padDays);
      return {
        fromDate: formatRayenDateParam(from, false),
        toDate: formatRayenDateParam(to, true),
      };
    }
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 365);
    const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return {
      fromDate: formatRayenDateParam(from, false),
      toDate: formatRayenDateParam(to, true),
    };
  }

  /** @param {unknown} obj */
  function extractUserIdFromRecord(obj) {
    if (!obj) return 0;
    const rawItem = Array.isArray(obj) ? obj[0] : obj;
    if (!rawItem || typeof rawItem !== "object") return 0;
    const item = /** @type {Record<string, unknown>} */ (rawItem);
    const candidate =
      item.IdUsuarioAps ??
      item.idUsuarioAps ??
      item.IdUsuario ??
      item.idUsuario ??
      item.IdUsuarioAPS ??
      0;
    return Number(candidate) > 0 ? Number(candidate) : 0;
  }

  /** Canonical appointment / encounter status definitions matching Rayen EstadoCita IDs. */
  const STATUS_BY_KEY = Object.freeze({
    agendado: Object.freeze({ key: "agendado", label: "Agendado", id: 3, tone: "blue" }),
    espera: Object.freeze({ key: "espera", label: "En espera", id: 2, tone: "amber" }),
    iniciado: Object.freeze({ key: "iniciado", label: "Iniciado", id: 4, tone: "amber" }),
    completado: Object.freeze({ key: "completado", label: "Completado", id: 5, tone: "teal" }),
    inasistente: Object.freeze({ key: "inasistente", label: "Inasistente", id: 11, tone: "red" }),
    pendiente: Object.freeze({ key: "pendiente", label: "Pendiente", id: 1, tone: "slate" }),
    cancelado: Object.freeze({ key: "cancelado", label: "Cancelado", id: 6, tone: "slate" }),
  });

  const APPOINTMENT_STATUSES = Object.freeze([
    STATUS_BY_KEY.agendado,
    STATUS_BY_KEY.espera,
    STATUS_BY_KEY.iniciado,
    STATUS_BY_KEY.completado,
    STATUS_BY_KEY.inasistente,
    STATUS_BY_KEY.pendiente,
    STATUS_BY_KEY.cancelado,
  ]);

  /** @param {unknown} raw */
  function normalizeStatusText(raw) {
    return String(raw || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  /**
   * Maps Rayen EstadoCita objects, numeric IdEstadoPacienteCita / EstadoAtencion codes,
   * or Eloísa UI labels ("Agendado", "Iniciado", "Completado", "Inasistente", "No se presentó")
   * to a single canonical appointment status descriptor.
   * @param {{
   *   estadoCita?: string | Record<string, unknown> | null,
   *   idEstadoPacienteCita?: number,
   *   estadoAtencion?: number,
   *   isOpen?: boolean,
   *   hasAttention?: boolean,
   * }} [params]
   */
  function classifyAppointmentStatus({
    estadoCita = null,
    idEstadoPacienteCita = 0,
    estadoAtencion = 0,
    isOpen = false,
    hasAttention = false,
  } = {}) {
    const obj = estadoCita && typeof estadoCita === "object" ? estadoCita : null;
    const rawName = typeof estadoCita === "string" ? estadoCita : obj?.Nombre ?? obj?.nombre ?? "";
    const norm = normalizeStatusText(rawName);
    const id = Number(
      obj?.Id ?? obj?.id ?? idEstadoPacienteCita ?? 0
    );

    if (
      obj?.EsNoShow ||
      obj?.esNoShow ||
      id === 11 ||
      /inasist|no\s*se\s*present|noshow|no\s*show/.test(norm)
    ) {
      return STATUS_BY_KEY.inasistente;
    }
    if (
      obj?.EsAnulado ||
      obj?.esAnulado ||
      obj?.EsBloqueado ||
      obj?.esBloqueado ||
      id === 6 ||
      /cancel|anulad|bloquead/.test(norm)
    ) {
      return STATUS_BY_KEY.cancelado;
    }
    if (
      obj?.EsCompletado ||
      obj?.esCompletado ||
      id === 5 ||
      /complet|atendid|finaliz|cerrad/.test(norm)
    ) {
      return STATUS_BY_KEY.completado;
    }
    if (
      obj?.EsComenzado ||
      obj?.esComenzado ||
      id === 4 ||
      isOpen ||
      Number(estadoAtencion) === 1 ||
      /iniciad|comenzad|en\s*atencion|en\s*curso/.test(norm)
    ) {
      return STATUS_BY_KEY.iniciado;
    }
    // "En espera", "Agendado" and "Pendiente" describe an appointment before its attention:
    // an attention whose own state is known is never shown as one of them.
    const ownStateKnown = hasAttention && Number(estadoAtencion) > 0;
    if (!ownStateKnown) {
      if (id === 2 || /espera|llegad|recepcion|llamad|preparac/.test(norm)) {
        return STATUS_BY_KEY.espera;
      }
      if (obj?.EsAgendado || obj?.esAgendado || id === 3 || /agendad|citad|reserv|confirm/.test(norm)) {
        return STATUS_BY_KEY.agendado;
      }
      if (id === 1 || /pendiente/.test(norm)) {
        return STATUS_BY_KEY.pendiente;
      }
    }
    if (hasAttention) {
      return Number(estadoAtencion) === 1 ? STATUS_BY_KEY.iniciado : STATUS_BY_KEY.completado;
    }
    return STATUS_BY_KEY.agendado;
  }

  /**
   * Computes the exact [FechaHoraInicio, FechaHoraTermino) window expected by
   * Eloísa's `Citas/ListaPacientesCitados` endpoint (exclusive next-day 000000 bound).
   * @param {string} fromStr @param {string} toStr @param {number} [maxFullRangeDays]
   */
  function buildScheduledAppointmentsWindow(fromStr, toStr, maxFullRangeDays = 31) {
    const startDay = parseRayenDay(fromStr);
    const endDay = parseRayenDay(toStr);
    if (!startDay || !endDay || startDay > endDay) return null;

    const totalDays = Math.round((endDay.getTime() - startDay.getTime()) / 86400000) + 1;
    let effectiveStart = startDay;
    if (totalDays > maxFullRangeDays) {
      effectiveStart = new Date(
        endDay.getFullYear(),
        endDay.getMonth(),
        endDay.getDate() - 13
      );
      if (effectiveStart < startDay) effectiveStart = startDay;
    }
    const endExclusive = new Date(
      endDay.getFullYear(),
      endDay.getMonth(),
      endDay.getDate() + 1
    );
    return {
      fromDate: formatRayenDateParam(effectiveStart, false),
      toDateExclusive: formatRayenDateParam(endExclusive, false),
      fromTs: effectiveStart.getTime(),
      toTsExclusive: endExclusive.getTime(),
    };
  }

  /**
   * Canonical Eloísa open/unclosed encounter rule:
   * EstadoAtencion === 1 (open) or IdEstadoPacienteCita === 4 (en atención),
   * excluding closed (5), cancelled (6), and no-show (11).
   */
  function computeIsOpenAttention({ estadoAtencion = 0, idEstadoPacienteCita = 0 } = {}) {
    const estado = Number(estadoAtencion || 0);
    const citaEstado = Number(idEstadoPacienteCita || 0);
    return (
      (citaEstado === 4 || estado === 1) &&
      citaEstado !== 5 &&
      citaEstado !== 6 &&
      citaEstado !== 11
    );
  }

  const coreApi = {
    ACTIONS,
    ERROR_CODES,
    isSessionLost,
    RUNTIME_EVENTS,
    VAULT_DB_NAME,
    APPOINTMENT_STATUSES,
    classifyAppointmentStatus,
    buildScheduledAppointmentsWindow,
    pad2,
    formatRayenDateParam,
    formatRayenDateTimeNow,
    parseRayenDay,
    splitRayenDateRange,
    buildDayWindowAroundRayenDate,
    extractUserIdFromRecord,
    computeIsOpenAttention,
  };
  return coreApi;
});
