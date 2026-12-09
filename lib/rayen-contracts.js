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
    const catalogs = require("./rayen-catalogs.js");
    Object.assign(api, catalogs);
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
    FIREBASE_CALL: "ELOISA_FIREBASE_CALL",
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

  /**
   * @param {{
   *   nodeId?: number,
   *   fromDate: string,
   *   toDate: string,
   *   fnpId?: number | null,
   *   userId?: number | null,
   *   mode?: string,
   * }} opts
   */
  function buildHistorialPayload({
    nodeId = 0,
    fromDate,
    toDate,
    fnpId = null,
    userId = null,
    mode = "standard",
  }) {
    if (mode === "lightweight") {
      /** @type {Record<string, string | number | boolean | null>} */
      const payload = {
        FechaInicio: fromDate,
        FechaTermino: toDate,
        TraerActividades: true,
        TraerDiagnosticos: true,
        TraerPrescripciones: false,
        TraerExamenesSolicitados: false,
        TraerEspecialidadesDerivadas: false,
        TraerExamenesFisicos: false,
        TraerItemsExamenesSegmentarios: false,
        TraerIndicaciones: false,
        TraerPrescripcionesExtraConsultorio: false,
        TraerOrdenesAtencionInterna: false,
        TraerAnamnesis: false,
        TraerFuncionariosPrestadores: true,
        TraerRecetas: false,
        TraerOrdenAtencionPruebaDiagnostica: false,
        TraerEpisodioAtencion: false,
        TraerEnmendaciones: false,
        TraerLicenciasMedicasElectronicasOtorgadas: false,
      };
      if (nodeId > 0) payload.IdNodo = nodeId;
      if (fnpId != null) payload.IdFuncionarioPrestador = fnpId;
      if (userId != null && userId > 0) payload.IdUsuario = userId;
      return payload;
    }

    /** @type {Record<string, string | number | boolean | null>} */
    const payload = {
      FechaInicio: fromDate,
      FechaTermino: toDate,
      TraerOrdenAtencionPruebaDiagnostica: true,
      TraerOrdenesAtencionInterna: true,
      TraerFuncionariosPrestadores: true,
      TraerEspecialidadesDerivadas: true,
      TraerExamenesSolicitados: true,
      TraerPrescripciones: true,
      TraerEnmendaciones: true,
      TraerDiagnosticos: true,
      TraerActividades: true,
      TraerAnamnesis: true,
      TraerRecetas: true,
      TraerEpisodioAtencion: true,
      TraerLicenciasMedicasElectronicasOtorgadas: true,
      IdFuncionarioPrestador: fnpId,
    };

    if (nodeId > 0) payload.IdNodo = nodeId;
    if (userId != null && userId > 0) payload.IdUsuario = userId;
    return payload;
  }

  /**
   * Serializes Rayen ReportePDF parameters identically to Eloísa's serializer.
   * @param {Record<string, unknown>} params
   */
  function serializeReportParams(params) {
    return Object.keys(params || {})
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
      .map((k) => `${k}=${encodeURIComponent(String(params[k]))}`)
      .join(";");
  }

  /**
   * Builds the exact Rayen ReportePDF parameter map for each document kind.
   * @param {{ kind?: string, subkind?: string, id?: number | string, attId?: number | string, esExterna?: boolean, reportName?: string, idUsuario?: number | string } | null | undefined} doc
   * @param {{ nodeId?: number, fnpId?: number, idUsuario?: number }} [ctx]
   */
  function buildReportParams(doc, { nodeId = 0, fnpId = 0, idUsuario = 0 } = {}) {
    if (!doc) return null;
    if (doc.kind === "receta") {
      return {
        Nombre: "RecetaEmitida",
        IdNodo: nodeId,
        IdAtencion: Number(doc.attId) === Number(doc.id) ? 0 : Number(doc.attId || 0),
        IdReceta: Number(doc.id),
        IdFuncionarioPrestador: fnpId,
        EsExterna: doc.esExterna ? 1 : 2,
      };
    }
    if (doc.kind === "orden") {
      return {
        Nombre: "OrdenAtencionInterna",
        IdNodo: nodeId,
        IdOrdenAtencion: Number(doc.id),
      };
    }
    if (doc.kind === "interconsulta") {
      return {
        Nombre: "SolicitudInterconsulta",
        IdNodo: nodeId,
        IdNodoQueSolicitaInforme: nodeId,
        IdSolicitud: Number(doc.id),
      };
    }
    if (doc.kind === "examen") {
      if (doc.subkind === "prueba") {
        return {
          Nombre: "OrdenAtencionPruebaDiagnostica",
          IdNodo: nodeId,
          IdOrdenAtencionPruebaDiagnostica: Number(doc.id),
        };
      }
      if (doc.subkind === "lab") {
        return {
          Nombre: doc.reportName || "OrdenDeExamenesReporte",
          IdNodo: nodeId,
          IdFuncionarioPrestador: fnpId,
          IdOrdenAtencionLaboratorio: Number(doc.id),
        };
      }
      return {
        Nombre: "OrdenDeExamenesReporte",
        IdNodo: nodeId,
        IdUsuario: Number(idUsuario || doc.idUsuario || 0),
        IdOrdenExamen: Number(doc.id),
      };
    }
    if (doc.kind === "atencion") {
      return {
        Nombre: "ImpresionAtencion",
        IdAtencion: Number(doc.attId || doc.id),
      };
    }
    return null;
  }

  /** @param {unknown} val */
  function formatRayenAgeCode(val) {
    if (val === undefined || val === null) return "00000000";
    const s = String(val).trim();
    if (!s) return "00000000";
    return /^\d+$/.test(s) ? s.padStart(8, "0") : s;
  }

  /**
   * Validates and extracts an editable open Rayen `Atencion` record from
   * `GET FichaClinica/Atencion/...` or `PUT FichaClinica/Anamnesis/<IdAtencion>`.
   * Enforces the sacred clinical write invariants:
   *  1. Encounter MUST be open (`Estado === 1`).
   *  2. Encounter MUST belong to the active logged-in clinician (`IdFuncionarioPrestador === fnpId`).
   *  3. Non-empty `TimeStamp` concurrency token MUST be present.
   * @param {unknown} rawResponse
   * @param {{ fnpId?: number | string, nodeId?: number | string } | null} [session]
   */
  function extractEditableOpenAttention(rawResponse, session = null) {
    const rawRec = Array.isArray(rawResponse) ? rawResponse[0] : rawResponse;
    if (!rawRec || typeof rawRec !== "object") {
      return {
        ok: false,
        code: ERROR_CODES.ATTENTION_NOT_OPEN,
        error: "No se encontró una atención abierta en Eloísa para editar.",
      };
    }
    const rec = /** @type {Record<string, unknown>} */ (rawRec);

    const id = Number(rec.Id ?? rec.id ?? rec.IdAtencion ?? rec.idAtencion ?? 0);
    if (!(id > 0)) {
      return {
        ok: false,
        code: ERROR_CODES.ATTENTION_NOT_OPEN,
        error: "La respuesta de Eloísa no contiene un ID de atención válido.",
      };
    }

    const estado = Number(rec.Estado ?? rec.estado ?? 0);
    if (estado !== 1) {
      return {
        ok: false,
        code: ERROR_CODES.ATTENTION_NOT_OPEN,
        error: "Esta atención ya se encuentra cerrada o inactiva en Eloísa y no puede editarse.",
      };
    }

    const prestadorId = Number(
      rec.IdFuncionarioPrestador ?? rec.idFuncionarioPrestador ?? 0
    );
    const sessionFnpId = Number(session?.fnpId ?? 0);
    if (sessionFnpId > 0 && prestadorId > 0 && prestadorId !== sessionFnpId) {
      return {
        ok: false,
        code: ERROR_CODES.NOT_OWN_ATTENTION,
        error: "Solo puedes editar la anamnesis de tus propias atenciones abiertas.",
      };
    }

    const timeStamp = String(rec.TimeStamp ?? rec.timeStamp ?? "").trim();
    if (!timeStamp) {
      return {
        ok: false,
        code: ERROR_CODES.WRITE_CONFLICT,
        error:
          "Eloísa no entregó el token de concurrencia (TimeStamp) para guardar de forma segura.",
      };
    }

    const anam =
      rec.Anamnesis && typeof rec.Anamnesis === "object"
        ? /** @type {Record<string, unknown>} */ (rec.Anamnesis)
        : {};
    return {
      ok: true,
      record: {
        id,
        idCita: Number(rec.IdCita ?? rec.idCita ?? 0),
        idUsuarioAps: Number(rec.IdUsuarioAps ?? rec.idUsuarioAps ?? 0),
        idFuncionarioPrestador: prestadorId || sessionFnpId,
        idFuncionarioRegistrador: Number(
          rec.IdFuncionarioRegistrador ??
            rec.idFuncionarioRegistrador ??
            prestadorId ??
            sessionFnpId
        ),
        idInstrumento: Number(rec.IdInstrumento ?? rec.idInstrumento ?? 0),
        idNodo: Number(rec.IdNodo ?? rec.idNodo ?? session?.nodeId ?? 0),
        idInstitucionPrevisional: Number(
          rec.IdInstitucionPrevisional ?? rec.idInstitucionPrevisional ?? 0
        ),
        idSector: Number(rec.IdSector ?? rec.idSector ?? 0),
        estado,
        fechaYHoraInicio: String(rec.FechaYHoraInicio ?? rec.fechaYHoraInicio ?? ""),
        fechaYHoraTermino: String(rec.FechaYHoraTermino ?? rec.fechaYHoraTermino ?? ""),
        edadUsuarioAps: formatRayenAgeCode(rec.EdadUsuarioAps ?? rec.edadUsuarioAps),
        edadGestacional: Number(rec.EdadGestacional ?? rec.edadGestacional ?? 0),
        evaluacionMedicoLegal: Number(
          rec.EvaluacionMedicoLegal ?? rec.evaluacionMedicoLegal ?? 0
        ),
        lactanciaMaterna: Boolean(rec.LactanciaMaterna ?? rec.lactanciaMaterna),
        etapa: Number(rec.Etapa ?? rec.etapa ?? 0),
        esEspontanea: Boolean(rec.EsEspontanea ?? rec.esEspontanea),
        esOdontologica: Boolean(rec.EsOdontologica ?? rec.esOdontologica),
        timeStamp,
        anamnesisId: Number(anam.Id ?? anam.id ?? 0),
        motivoConsulta: String(anam.MotivoConsulta ?? anam.motivoConsulta ?? ""),
        historiaEnfermedad: String(anam.HistoriaEnfermedad ?? anam.historiaEnfermedad ?? ""),
      },
    };
  }

  /**
   * Constructs the exact 1-element payload array required by
   * `PUT /API/api/rayen/FichaClinica/Anamnesis/<IdAtencion>`.
   * @param {unknown} editableRecord
   * @param {{ motivoConsulta?: string, historiaEnfermedad?: string, fnpId?: number, now?: Date }} [edits]
   * @returns {RayenAnamnesisPutBody | null}
   */
  function buildSaveAnamnesisPayload(
    editableRecord,
    { motivoConsulta = "", historiaEnfermedad = "", fnpId = 0, now = new Date() } = {}
  ) {
    if (!editableRecord || typeof editableRecord !== "object" || Array.isArray(editableRecord)) {
      return null;
    }
    const rec = /** @type {Record<string, unknown>} */ (editableRecord);
    const rawId = rec.id;
    const id =
      typeof rawId === "number"
        ? rawId
        : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
          ? Number(rawId.trim())
          : NaN;
    const timeStamp = typeof rec.timeStamp === "string" ? rec.timeStamp.trim() : "";
    if (!Number.isSafeInteger(id) || id <= 0 || !timeStamp) {
      return null;
    }
    const prestador = Number(rec.idFuncionarioPrestador || fnpId || 0);
    const registrador = Number(fnpId || rec.idFuncionarioRegistrador || prestador || 0);

    return [
      {
        Id: id,
        IdAtencion: id,
        IdCita: Number(rec.idCita || 0),
        IdUsuarioAps: Number(rec.idUsuarioAps || 0),
        IdFuncionarioPrestador: prestador,
        IdFuncionarioRegistrador: registrador,
        IdInstrumento: Number(rec.idInstrumento || 0),
        IdNodo: Number(rec.idNodo || 0),
        IdInstitucionPrevisional: Number(rec.idInstitucionPrevisional || 0),
        IdSector: Number(rec.idSector || 0),
        FechaYHoraInicio: String(rec.fechaYHoraInicio || ""),
        FechaYHoraTermino: formatRayenDateTimeNow(now),
        EdadUsuarioAps: formatRayenAgeCode(rec.edadUsuarioAps),
        EdadGestacional: Number(rec.edadGestacional || 0),
        EvaluacionMedicoLegal: Number(rec.evaluacionMedicoLegal || 0),
        LactanciaMaterna: Boolean(rec.lactanciaMaterna),
        Etapa: Number(rec.etapa || 0),
        EsEspontanea: Boolean(rec.esEspontanea),
        EsOdontologica: Boolean(rec.esOdontologica),
        EsNuevo: false,
        EsModificado: true,
        TimeStamp: timeStamp,
        Anamnesis: {
          MotivoConsulta: String(motivoConsulta ?? "").trim(),
          HistoriaEnfermedad: String(historiaEnfermedad ?? "").trim(),
        },
      },
    ];
  }

  /** Official Rayen time-unit definitions for Prescripciones (TipoUnidadIntervalo / TipoUnidadDuracion). */
  const SYNC_PREFS_MAX_BYTES = 7000;

  const SYNC_SENSITIVE_KEY_RE = /(?:api[_-]?key|secret|token|password|credential)/i;
  const SYNC_RUT_DASH_RE = /(?:^|[^\d])\d{1,2}\.?\d{3}\.?\d{3}-[\dkK](?=$|[^0-9a-zA-Z])/;
  const SYNC_RUT_LABEL_RE = /\b(?:rut|run)\s*[:=#]?\s*\d{7,9}\b/i;
  const SYNC_EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
  const SYNC_PROVIDER_SECRET_RE =
    /\b(?:sk-[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z_-]{16,}|xai-[0-9A-Za-z_-]{16,})\b/;

  /**
   * Defense-in-depth validator ensuring only compact, zero-PHI, zero-secret preferences
   * (clinical text macros, favorite activity labels, lab exam group templates, UI prefs)
   * are ever mirrored to Chrome's native `storage.sync`.
   * @param {string} key @param {unknown} value
   */
  function canSyncPreferenceSafely(key, value) {
    const cleanKey = typeof key === "string" ? key.trim() : "";
    if (!cleanKey || SYNC_SENSITIVE_KEY_RE.test(cleanKey)) {
      return { ok: false, reason: "invalid_key", bytes: 0 };
    }

    let serialized = "";
    try {
      serialized = JSON.stringify(value);
    } catch {
      return { ok: false, reason: "unserializable", bytes: 0 };
    }
    if (typeof serialized !== "string") {
      return { ok: false, reason: "unserializable", bytes: 0 };
    }

    const combined = `${cleanKey}:${serialized}`;
    const bytes =
      typeof TextEncoder === "function"
        ? new TextEncoder().encode(combined).length
        : combined.length * 2;
    if (bytes > SYNC_PREFS_MAX_BYTES) {
      return { ok: false, reason: "quota", bytes };
    }

    if (
      SYNC_RUT_DASH_RE.test(serialized) ||
      SYNC_RUT_LABEL_RE.test(serialized) ||
      SYNC_EMAIL_RE.test(serialized) ||
      SYNC_PROVIDER_SECRET_RE.test(serialized)
    ) {
      return { ok: false, reason: "sensitive", bytes };
    }

    return { ok: true, reason: "ok", bytes };
  }

  /**
   * Builds the signed Azure Blob HTTPS URL for a Rayen `GestorDocumento` attachment
   * matching Eloísa's exact `TokenGestorDocumento` -> `createBlobServiceWithSas` contract.
   * Returns `""` if required fields are missing or the resulting URL is not strictly `https://`.
   * @param {{ tokenData?: { sas?: unknown, connection?: unknown, uri?: unknown } | null, patientId?: number | string, pathAzure?: string }} [opts]
   */
  function buildGestorDocumentoUrl(opts = {}) {
    const { tokenData, patientId, pathAzure } = opts || {};
    const pid = Number(patientId || 0);
    const cleanPath = String(pathAzure || "").trim();
    const rawSas = String(tokenData?.sas || "").trim().replace(/^\?+/, "");
    if (!(pid > 0) || !cleanPath || !rawSas) return "";

    if (/^https:\/\//i.test(cleanPath)) {
      const sep = cleanPath.includes("?") ? "&" : "?";
      return `${cleanPath}${sep}${rawSas}`;
    }

    const rawConn = String(tokenData?.connection || tokenData?.uri || "").trim();
    if (!/^https:\/\//i.test(rawConn)) return "";

    const withoutQuery = rawConn.split("?")[0];
    const baseRoot = withoutQuery
      .replace(new RegExp(`/${pid}/?$`), "")
      .replace(/\/+$/, "");
    if (!/^https:\/\//i.test(baseRoot)) return "";

    const encodedBlobPath = cleanPath
      .replace(/^\/+/, "")
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `${baseRoot}/${encodeURIComponent(String(pid))}/${encodedBlobPath}?${rawSas}`;
  }


  const coreApi = {
    ACTIONS,
    ERROR_CODES,
    isSessionLost,
    RUNTIME_EVENTS,
    VAULT_DB_NAME,
    APPOINTMENT_STATUSES,
    SYNC_PREFS_MAX_BYTES,
    canSyncPreferenceSafely,
    buildGestorDocumentoUrl,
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
    buildHistorialPayload,
    serializeReportParams,
    buildReportParams,
    extractEditableOpenAttention,
    buildSaveAnamnesisPayload,
  };
  return coreApi;
});
