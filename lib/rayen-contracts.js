/**
 * Single canonical source of truth for Rayen / Eloísa API contracts & domain rules.
 * Loaded directly by Chrome content_scripts (before content.js), sidepanel.html
 * (before sidepanel.js), and Node unit tests — zero duplication, zero build step.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaContracts = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  const MAX_RANGE_CHUNKS = 24;

  /** Canonical bridge action names (Side Panel <-> Background <-> Content Script). */
  const ACTIONS = Object.freeze({
    PING: "PING",
    GET_SESSION: "GET_SESSION",
    GET_ACTIVE_PATIENT: "GET_ACTIVE_PATIENT",
    FETCH_MY_ATTENTIONS: "FETCH_MY_ATTENTIONS",
    FETCH_ATTENTION_DETAIL: "FETCH_ATTENTION_DETAIL",
    BATCH_RESOLVE_USER_IDS: "BATCH_RESOLVE_USER_IDS",
    HYDRATE_PATIENT_ATTENTIONS: "HYDRATE_PATIENT_ATTENTIONS",
    FETCH_PATIENT_HISTORY: "FETCH_PATIENT_HISTORY",
    LOOKUP_PATIENT_BY_RUT: "LOOKUP_PATIENT_BY_RUT",
    FETCH_DOCUMENT_PDF: "FETCH_DOCUMENT_PDF",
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
    AI_PHI_BLOCKED: "AI_PHI_BLOCKED",
    AI_PERMISSION_DENIED: "AI_PERMISSION_DENIED",
    AI_INVALID_CONFIG: "AI_INVALID_CONFIG",
    AI_PROVIDER_ERROR: "AI_PROVIDER_ERROR",
  });

  /** Canonical chrome.runtime message envelopes. */
  const RUNTIME_EVENTS = Object.freeze({
    BRIDGE_CALL: "ELOISA_BRIDGE_CALL",
    OPEN_OR_FOCUS_TAB: "ELOISA_OPEN_OR_FOCUS_TAB",
    SESSION_CHANGED: "ELOISA_SESSION_CHANGED",
    SESSION_BROADCAST: "ELOISA_SESSION_BROADCAST",
    AI_COMPLETE: "ELOISA_AI_COMPLETE",
    AI_TEST_CONNECTION: "ELOISA_AI_TEST_CONNECTION",
  });

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatRayenDateParam(date, endOfDay = false) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return "";
    const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
    return `${ymd} ${endOfDay ? "235959" : "000000"}`;
  }

  function parseRayenDay(str) {
    const m = String(str || "").trim().match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  /**
   * Splits a Rayen date range into contiguous <= maxDays chunks (newest first)
   * because Eloísa rejects multi-patient HistorialAtencion queries > 100 days (HTTP 400).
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

  function extractUserIdFromRecord(obj) {
    if (!obj) return 0;
    const item = Array.isArray(obj) ? obj[0] : obj;
    if (!item || typeof item !== "object") return 0;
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
    if (id === 2 || /espera|llegad|recepcion|llamad|preparac/.test(norm)) {
      return STATUS_BY_KEY.espera;
    }
    if (obj?.EsAgendado || obj?.esAgendado || id === 3 || /agendad|citad|reserv|confirm/.test(norm)) {
      return STATUS_BY_KEY.agendado;
    }
    if (id === 1 || /pendiente/.test(norm)) {
      return STATUS_BY_KEY.pendiente;
    }
    if (hasAttention) {
      return Number(estadoAtencion) === 1 ? STATUS_BY_KEY.iniciado : STATUS_BY_KEY.completado;
    }
    return STATUS_BY_KEY.agendado;
  }

  /**
   * Computes the exact [FechaHoraInicio, FechaHoraTermino) window expected by
   * Eloísa's `Citas/ListaPacientesCitados` endpoint (exclusive next-day 000000 bound).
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

  function buildHistorialPayload({
    nodeId = 0,
    fromDate,
    toDate,
    fnpId = null,
    userId = null,
    mode = "standard",
  }) {
    if (mode === "lightweight") {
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
      if (userId > 0) payload.IdUsuario = userId;
      return payload;
    }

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
    if (userId > 0) payload.IdUsuario = userId;
    return payload;
  }

  /**
   * Serializes Rayen ReportePDF parameters identically to Eloísa's serializer.
   */
  function serializeReportParams(params) {
    return Object.keys(params || {})
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
      .map((k) => `${k}=${encodeURIComponent(params[k])}`)
      .join(";");
  }

  /**
   * Builds the exact Rayen ReportePDF parameter map for each document kind.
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

  return {
    ACTIONS,
    ERROR_CODES,
    RUNTIME_EVENTS,
    APPOINTMENT_STATUSES,
    classifyAppointmentStatus,
    buildScheduledAppointmentsWindow,
    formatRayenDateParam,
    parseRayenDay,
    splitRayenDateRange,
    buildDayWindowAroundRayenDate,
    extractUserIdFromRecord,
    computeIsOpenAttention,
    buildHistorialPayload,
    serializeReportParams,
    buildReportParams,
  };
});
