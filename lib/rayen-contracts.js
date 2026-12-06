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
    FETCH_OPEN_ATTENTION_FOR_EDIT: "FETCH_OPEN_ATTENTION_FOR_EDIT",
    SAVE_ANAMNESIS: "SAVE_ANAMNESIS",
    FETCH_PREVIOUS_RECIPES_FOR_PATIENT: "FETCH_PREVIOUS_RECIPES_FOR_PATIENT",
    FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT: "FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT",
    FETCH_ACTIVE_MEDS_BRIEF: "FETCH_ACTIVE_MEDS_BRIEF",
    FETCH_DOCUMENT_PDF: "FETCH_DOCUMENT_PDF",
    FETCH_PATIENT_PROFILE_AND_ATTACHMENTS: "FETCH_PATIENT_PROFILE_AND_ATTACHMENTS",
    RESOLVE_ATTACHMENT_URL: "RESOLVE_ATTACHMENT_URL",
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
  });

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
  });

  /** Canonical local IndexedDB database name shared by encrypted-vault and background logout purge. */
  const VAULT_DB_NAME = "eloisa_ap_vault_v1";

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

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
   */
  function extractEditableOpenAttention(rawResponse, session = null) {
    const rec = Array.isArray(rawResponse) ? rawResponse[0] : rawResponse;
    if (!rec || typeof rec !== "object") {
      return {
        ok: false,
        code: ERROR_CODES.ATTENTION_NOT_OPEN,
        error: "No se encontró una atención abierta en Eloísa para editar.",
      };
    }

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

    const anam = rec.Anamnesis && typeof rec.Anamnesis === "object" ? rec.Anamnesis : {};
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
   */
  function buildSaveAnamnesisPayload(
    editableRecord,
    { motivoConsulta = "", historiaEnfermedad = "", fnpId = 0, now = new Date() } = {}
  ) {
    if (!editableRecord || !(Number(editableRecord.id) > 0) || !editableRecord.timeStamp) {
      return null;
    }
    const id = Number(editableRecord.id);
    const prestador = Number(editableRecord.idFuncionarioPrestador || fnpId || 0);
    const registrador = Number(fnpId || editableRecord.idFuncionarioRegistrador || prestador || 0);

    return [
      {
        Id: id,
        IdAtencion: id,
        IdCita: Number(editableRecord.idCita || 0),
        IdUsuarioAps: Number(editableRecord.idUsuarioAps || 0),
        IdFuncionarioPrestador: prestador,
        IdFuncionarioRegistrador: registrador,
        IdInstrumento: Number(editableRecord.idInstrumento || 0),
        IdNodo: Number(editableRecord.idNodo || 0),
        IdInstitucionPrevisional: Number(editableRecord.idInstitucionPrevisional || 0),
        IdSector: Number(editableRecord.idSector || 0),
        FechaYHoraInicio: String(editableRecord.fechaYHoraInicio || ""),
        FechaYHoraTermino: formatRayenDateTimeNow(now),
        EdadUsuarioAps: formatRayenAgeCode(editableRecord.edadUsuarioAps),
        EdadGestacional: Number(editableRecord.edadGestacional || 0),
        EvaluacionMedicoLegal: Number(editableRecord.evaluacionMedicoLegal || 0),
        LactanciaMaterna: Boolean(editableRecord.lactanciaMaterna),
        Etapa: Number(editableRecord.etapa || 0),
        EsEspontanea: Boolean(editableRecord.esEspontanea),
        EsOdontologica: Boolean(editableRecord.esOdontologica),
        EsNuevo: false,
        EsModificado: true,
        TimeStamp: String(editableRecord.timeStamp),
        Anamnesis: {
          MotivoConsulta: String(motivoConsulta ?? "").trim(),
          HistoriaEnfermedad: String(historiaEnfermedad ?? "").trim(),
        },
      },
    ];
  }

  /** Official Rayen time-unit definitions for Prescripciones (TipoUnidadIntervalo / TipoUnidadDuracion). */
  const RAYEN_TIME_UNITS = Object.freeze({
    0: Object.freeze({ id: 0, name: "Ninguna", pluralName: "Ninguna", prefix: "" }),
    1: Object.freeze({ id: 1, name: "Segundo", pluralName: "Segundos", prefix: "sg" }),
    2: Object.freeze({ id: 2, name: "Minuto", pluralName: "Minutos", prefix: "n" }),
    3: Object.freeze({ id: 3, name: "Hora", pluralName: "Horas", prefix: "h" }),
    4: Object.freeze({ id: 4, name: "Día", pluralName: "Días", prefix: "d" }),
    5: Object.freeze({ id: 5, name: "Semana", pluralName: "Semanas", prefix: "s" }),
    6: Object.freeze({ id: 6, name: "Mes", pluralName: "Meses", prefix: "m" }),
    7: Object.freeze({ id: 7, name: "Año", pluralName: "Años", prefix: "a" }),
    8: Object.freeze({ id: 8, name: "Vez", pluralName: "Veces", prefix: "v" }),
  });

  function getRayenTimeUnit(unitId, fallbackId = 3) {
    const id = Number(unitId);
    if (RAYEN_TIME_UNITS[id] && id > 0) return RAYEN_TIME_UNITS[id];
    return RAYEN_TIME_UNITS[fallbackId] || RAYEN_TIME_UNITS[3];
  }

  function normalizeCatalogText(str) {
    return String(str || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  function formatRayenShortDate(raw) {
    const d = parseRayenDay(raw);
    if (!d) return "";
    return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
  }

  function parseRayenDateTs(raw) {
    const m = String(raw || "")
      .trim()
      .match(/^(\d{4})(\d{2})(\d{2})(?:\s+(\d{2})(\d{2})(\d{2}))?/);
    if (!m) return 0;
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] || 0),
      Number(m[5] || 0),
      Number(m[6] || 0)
    );
    return Number.isNaN(d.getTime()) ? 0 : d.getTime();
  }

  /**
   * Formats a structured Rayen prescription's posology in clear Spanish for the renewal menu.
   */
  function formatPrescriptionPosologySummary(drug) {
    if (!drug) return "";
    const parts = [];
    const dose = Number(drug.dosisUnitaria || 0);
    const interval = Number(drug.intervalo || 0);
    const dur = Number(drug.duracion || 0);

    if (dose > 0 && interval > 0) {
      const intUnit = getRayenTimeUnit(drug.tipoUnidadIntervalo, 3);
      const intLabel = interval === 1 ? intUnit.name.toLowerCase() : intUnit.pluralName.toLowerCase();
      parts.push(`${dose} cada ${interval} ${intLabel}`);
    } else if (dose > 0) {
      parts.push(`Dosis ${dose}`);
    }

    if (dur > 0) {
      const durUnit = getRayenTimeUnit(drug.tipoUnidadDuracion, 4);
      const durLabel = dur === 1 ? durUnit.name.toLowerCase() : durUnit.pluralName.toLowerCase();
      parts.push(`por ${dur} ${durLabel}`);
    }

    const obs = String(drug.observacion || "").trim();
    if (obs) parts.push(obs);

    if (parts.length) return parts.join(" · ");
    return String(drug.descripcion || "").trim();
  }

  const PHARM_FORM_CUT_RE =
    /\b(?:comprimid\w*|capsul\w*|c[aá]psul\w*|soluci[oó]n\w*|suspensi[oó]n\w*|jarabe\w*|gotas?\b|inyectable\w*|ampolla\w*|frasco\w*|tableta\w*|gragea\w*|crema\w*|ung[uü]ento\w*|pomada\w*|gel\b|sobre\w*|polvo\w*|inhalador\w*|aerosol\w*|supositorio\w*|colirio\w*|parche\w*|recub\w*|ent[eé]ric\w*|prolongad\w*|masticable\w*|efervescente\w*)/i;

  /**
   * Builds 1–3 ordered search queries (>= 4 chars) for Eloísa's `ArticuloValidado` autocomplete,
   * safely avoiding Rayen's 50-char truncation on `DescripcionArticulo`.
   */
  function buildDrugSearchQueries(descripcionArticulo) {
    const raw = String(descripcionArticulo || "")
      .replace(/\s+/g, " ")
      .trim();
    if (raw.length < 4) return [];

    const noParen = raw.split(/\s*\(|,\s+/)[0].trim();
    const cutMatch = noParen.match(PHARM_FORM_CUT_RE);
    const core = cutMatch && cutMatch.index > 3 ? noParen.slice(0, cutMatch.index).trim() : noParen;

    const words = core.split(/\s+/).filter(Boolean);
    const candidates = [];
    const pushIfValid = (q) => {
      const clean = String(q || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 32)
        .trim();
      if (clean.length >= 4 && !candidates.some((x) => normalizeCatalogText(x) === normalizeCatalogText(clean))) {
        candidates.push(clean);
      }
    };

    // 1. Molecule + strength (most specific without pharmaceutical form noise)
    pushIfValid(core);
    // 2. First 2 words (e.g. "Losartan 50" or "Bisoprolol Fumarato")
    if (words.length >= 2) pushIfValid(words.slice(0, 2).join(" "));
    // 3. Molecule name only (widest reliable fallback)
    if (words.length >= 1 && words[0].length >= 4) pushIfValid(words[0]);
    if (!candidates.length) pushIfValid(raw.slice(0, 20));

    return candidates;
  }

  function extractStrengthTokens(text) {
    const norm = normalizeCatalogText(text).replace(/,/g, ".");
    const matches = norm.match(/\d+(?:\.\d+)?\s*(?:mg|mcg|ug|g|ml|ui|%|u)\b/g) || [];
    return matches.map((m) => m.replace(/\s+/g, ""));
  }

  /**
   * Selects the best matching `ArticuloValidado` option from Eloísa's autocomplete list.
   * Priority: exact `id === idArticulo` > `idArticuloGenerico` > normalized name prefix > molecule+strength.
   */
  function matchArticleOption(options, targetDrug) {
    const list = Array.isArray(options) ? options.filter(Boolean) : [];
    if (!list.length || !targetDrug) return null;

    const targetId = Number(targetDrug.idArticulo || 0);
    const targetGenId = Number(targetDrug.idArticuloGenerico || 0);
    const targetName = normalizeCatalogText(targetDrug.descripcionArticulo || "");
    const targetFirstWord = targetName.split(" ")[0] || "";
    const targetStrengths = extractStrengthTokens(targetDrug.descripcionArticulo || "");

    const pickPreferred = (matches) => {
      if (!matches.length) return null;
      return matches.find((m) => !m.restricted) || matches[0];
    };

    if (targetId > 0) {
      const exactId = list.filter(
        (o) => Number(o.id ?? o.Id ?? 0) === targetId
      );
      if (exactId.length) return pickPreferred(exactId);
    }

    if (targetGenId > 0) {
      const exactGen = list.filter(
        (o) => Number(o.idArticuloGenerico ?? o.IdArticuloGenerico ?? 0) === targetGenId
      );
      if (exactGen.length) return pickPreferred(exactGen);
    }

    if (targetName) {
      const exactName = list.filter((o) => {
        const n = normalizeCatalogText(o.nombreGenerico ?? o.NombreGenerico ?? "");
        return n && (n === targetName || n.startsWith(targetName) || targetName.startsWith(n));
      });
      if (exactName.length) return pickPreferred(exactName);
    }

    if (targetFirstWord.length >= 4 && targetStrengths.length > 0) {
      const byStrength = list.filter((o) => {
        const n = normalizeCatalogText(o.nombreGenerico ?? o.NombreGenerico ?? "");
        if (!n.includes(targetFirstWord)) return false;
        const optStrengths = extractStrengthTokens(n);
        return targetStrengths.every((st) => optStrengths.includes(st));
      });
      if (byStrength.length) return pickPreferred(byStrength);
    }

    if (targetFirstWord.length >= 4 && list.length === 1) {
      const n = normalizeCatalogText(list[0].nombreGenerico ?? list[0].NombreGenerico ?? "");
      if (n.includes(targetFirstWord)) return list[0];
    }

    return null;
  }

  function inferTipoRecetaLabel(rec, meta) {
    if (meta?.tipoReceta) return meta.tipoReceta;
    if (rec?.TipoReceta) {
      return typeof rec.TipoReceta === "string"
        ? rec.TipoReceta.trim()
        : String(rec.TipoReceta.Nombre || rec.TipoReceta.Descripcion || "").trim();
    }
    const idTipo = Number(rec?.IdTipoReceta || meta?.idTipoReceta || 0);
    if (rec?.EsExterna || meta?.esExterna) return "Externa";
    if (idTipo === 2) return "Crónica";
    if (idTipo === 1) return "Morbilidad";
    return "Receta";
  }

  /**
   * Builds a unified, newest-first catalog of previous recipes and deduplicated active drugs
   * from `GET Farmacia/Receta/id=...`, `POST HistorialAtencion`, and `GET FarmacoEnUso`.
   */
  function normalizePreviousRecipesCatalog({
    rawRecetas = [],
    rawAttentions = [],
    farmacosEnUso = [],
  } = {}) {
    const metaByRecetaId = new Map();
    const fallbackDrugsByRecetaId = new Map();

    for (const att of Array.isArray(rawAttentions) ? rawAttentions : []) {
      if (!att || typeof att !== "object") continue;
      const fechaAtt = String(att.Fecha || att.FechaAtencion || "").trim();
      const funcs = Array.isArray(att.FuncionariosPrestadores) ? att.FuncionariosPrestadores : [];
      const docName = String(funcs[0]?.NombreCompleto || funcs[0]?.Nombre || "").trim();

      for (const r of Array.isArray(att.Recetas) ? att.Recetas : []) {
        const rid = Number(r?.Id ?? r?.IdReceta ?? 0);
        if (!(rid > 0)) continue;
        const tipoStr =
          typeof r.TipoReceta === "string"
            ? r.TipoReceta.trim()
            : String(r.TipoReceta?.Nombre || r.TipoReceta?.Descripcion || r.NombreTipoReceta || "").trim();
        metaByRecetaId.set(rid, {
          tipoReceta: tipoStr,
          idTipoReceta: Number(r.IdTipoReceta || 0),
          esExterna: Boolean(r.EsExterna),
          fechaRaw: String(r.FechaGeneracion || fechaAtt || "").trim(),
          doctorName: docName,
        });
      }

      for (const p of Array.isArray(att.Prescripciones) ? att.Prescripciones : []) {
        const rid = Number(p?.IdReceta ?? p?.Receta?.Id ?? 0);
        if (!(rid > 0)) continue;
        if (!metaByRecetaId.has(rid)) {
          const recObj = p.Receta && typeof p.Receta === "object" ? p.Receta : {};
          const tipoStr =
            typeof recObj.TipoReceta === "string"
              ? recObj.TipoReceta.trim()
              : String(recObj.TipoReceta?.Nombre || recObj.TipoReceta?.Descripcion || "").trim();
          metaByRecetaId.set(rid, {
            tipoReceta: tipoStr,
            idTipoReceta: Number(recObj.IdTipoReceta || 0),
            esExterna: Boolean(p.EsExterna || recObj.EsExterna),
            fechaRaw: String(recObj.FechaGeneracion || fechaAtt || "").trim(),
            doctorName: docName,
          });
        }
        if (!fallbackDrugsByRecetaId.has(rid)) fallbackDrugsByRecetaId.set(rid, []);
        fallbackDrugsByRecetaId.get(rid).push(p);
      }
    }

    for (const f of Array.isArray(farmacosEnUso) ? farmacosEnUso : []) {
      const rid = Number(f?.IdReceta || 0);
      if (rid > 0 && !metaByRecetaId.has(rid)) {
        metaByRecetaId.set(rid, {
          tipoReceta: "",
          idTipoReceta: Number(f.IdTipoReceta || 0),
          esExterna: false,
          fechaRaw: String(f.FechaReceta || "").trim(),
          doctorName: "",
        });
      }
    }

    const recipeMap = new Map();

    const addNormalizedRecipe = (rec, rawPrescriptions, isStructured) => {
      const idReceta = Number(rec?.Id ?? rec?.id ?? 0);
      if (!(idReceta > 0)) return;
      const meta = metaByRecetaId.get(idReceta) || {};
      const fechaRaw = String(
        rec?.FechaGeneracion || rec?.FechaCita || meta.fechaRaw || ""
      ).trim();
      const fechaDisplay = formatRayenShortDate(fechaRaw);
      const fechaTs = parseRayenDateTs(fechaRaw);
      const tipoLabel = inferTipoRecetaLabel(rec, meta);
      const idTipoReceta = Number(rec?.IdTipoReceta || meta.idTipoReceta || 0);
      const esExterna = Boolean(rec?.EsExterna ?? meta.esExterna);
      const doctorName = String(
        rec?.NombreFuncionarioPrestador || meta.doctorName || ""
      ).trim();

      const drugs = [];
      for (const p of Array.isArray(rawPrescriptions) ? rawPrescriptions : []) {
        if (!p || p.EsBorrado === true) continue;
        const descArt = String(
          p.DescripcionArticulo ||
            p.Articulo?.NombreGenerico ||
            String(p.Descripcion || "").split(":")[0] ||
            ""
        )
          .replace(/\s+/g, " ")
          .trim();
        if (!descArt) continue;

        const drug = {
          id: Number(p.Id || 0),
          idArticulo: Number(p.IdArticulo || p.Articulo?.Id || 0),
          idArticuloGenerico: Number(
            p.IdArticuloGenerico || p.Articulo?.IdArticuloGenerico || 0
          ),
          descripcionArticulo: descArt,
          descripcion: String(p.Descripcion || "").trim(),
          dosisUnitaria: Number(p.DosisUnitaria || 0),
          intervalo: Number(p.Intervalo || 0),
          tipoUnidadIntervalo: Number(p.TipoUnidadIntervalo || 3),
          duracion: Number(p.Duracion || 0),
          tipoUnidadDuracion: Number(p.TipoUnidadDuracion || 4),
          observacion: String(p.Observacion || "").trim(),
          idDiagnostico: Number(p.IdDiagnostico || 0),
          motivoPrescripcion: String(p.MotivoPrescripcion || "").trim(),
          idTipoPrescripcion: Number(p.IdTipoPrescripcion || 0),
          suspendido: Boolean(p.SuspenderTratamiento || p.Suspendido),
          structured: Boolean(
            isStructured && Number(p.DosisUnitaria || 0) > 0 && Number(p.Intervalo || 0) > 0
          ),
          sourceRecetaId: idReceta,
          sourceTipoLabel: tipoLabel,
          sourceFechaDisplay: fechaDisplay,
          sourceFechaTs: fechaTs,
          sourceEsExterna: esExterna,
        };
        drug.posologySummary = formatPrescriptionPosologySummary(drug);
        drugs.push(drug);
      }

      if (!drugs.length) return;
      recipeMap.set(idReceta, {
        idReceta,
        idTipoReceta,
        tipoLabel,
        esExterna,
        fechaRaw,
        fechaDisplay,
        fechaTs,
        doctorName,
        activeCount: drugs.filter((d) => !d.suspendido).length,
        totalCount: drugs.length,
        drugs,
      });
    };

    for (const rec of Array.isArray(rawRecetas) ? rawRecetas : []) {
      if (!rec || typeof rec !== "object") continue;
      addNormalizedRecipe(rec, rec.Prescripciones, true);
    }

    for (const [rid, prescList] of fallbackDrugsByRecetaId.entries()) {
      if (recipeMap.has(rid)) continue;
      const meta = metaByRecetaId.get(rid) || {};
      addNormalizedRecipe(
        {
          Id: rid,
          IdTipoReceta: meta.idTipoReceta || 0,
          EsExterna: Boolean(meta.esExterna),
          FechaGeneracion: meta.fechaRaw || "",
          NombreFuncionarioPrestador: meta.doctorName || "",
        },
        prescList,
        false
      );
    }

    const recipes = [...recipeMap.values()].sort(
      (a, b) => b.fechaTs - a.fechaTs || b.idReceta - a.idReceta
    );

    const seenDrugKey = new Map();
    for (const rec of recipes) {
      for (const drug of rec.drugs) {
        const key =
          drug.idArticulo > 0
            ? `a:${drug.idArticulo}`
            : `n:${normalizeCatalogText(drug.descripcionArticulo)}`;
        const prev = seenDrugKey.get(key);
        if (!prev) {
          seenDrugKey.set(key, drug);
        } else if (prev.suspendido && !drug.suspendido) {
          seenDrugKey.set(key, drug);
        } else if (!prev.structured && drug.structured && prev.suspendido === drug.suspendido) {
          seenDrugKey.set(key, drug);
        }
      }
    }

    return {
      recipes,
      allDrugs: [...seenDrugKey.values()],
    };
  }

  const DIAGNOSIS_STATUS_LABELS = Object.freeze({
    0: "Ninguno",
    1: "Sospecha",
    2: "Confirmado",
    3: "Cierre de caso o alta",
    4: "Alta GES",
    5: "Descarte",
    6: "Tamizaje",
  });

  function stripDxStatusTags(text) {
    return String(text || "")
      .replace(
        /\s*[-–—]?\s*\(\s*(?:confirmad[oa]|sospecha|descartad[oa]|descarte|cierre\s+de\s+caso(?:\s+o\s+alta)?|alta\s+ges|tamizaje|nueva|repetida|auge|ges|eno)\s*\)\s*/gi,
        " "
      )
      .replace(/\s*[-–—]\s*$/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }

  function extractCie10Code(text) {
    const m = String(text || "")
      .trim()
      .match(/\b([A-TV-Z][0-9]{2}(?:\.[0-9A-Z]{1,2})?)\b/i);
    return m ? m[1].toUpperCase() : "";
  }

  function inferDiagnosisEstadoId(rawDx, fullText) {
    const explicit = Number(rawDx?.Estado ?? rawDx?.IdEstado ?? rawDx?.EstadoDiagnostico ?? 0);
    if (explicit >= 1 && explicit <= 6) return explicit;
    const norm = normalizeCatalogText(fullText);
    if (/\bsospech/.test(norm)) return 1;
    if (/\bconfirmad/.test(norm)) return 2;
    if (/\bcierre\s+de\s+caso|\balta\b/.test(norm)) return 3;
    if (/\bdescart/.test(norm)) return 5;
    if (/\btamizaj/.test(norm)) return 6;
    return 2;
  }

  /**
   * Extracts a clean, newest-first, deduplicated catalog of previous diagnoses
   * from a patient's longitudinal `HistorialAtencion` records.
   */
  function normalizePreviousDiagnosesCatalog({ rawAttentions = [] } = {}) {
    const byKey = new Map();

    const sortedAtts = [...(Array.isArray(rawAttentions) ? rawAttentions : [])].sort((a, b) => {
      const ta = parseRayenDateTs(a?.Fecha || a?.FechaAtencion || "");
      const tb = parseRayenDateTs(b?.Fecha || b?.FechaAtencion || "");
      return tb - ta;
    });

    for (const att of sortedAtts) {
      if (!att || typeof att !== "object") continue;
      const fechaRaw = String(att.Fecha || att.FechaAtencion || "").trim();
      const fechaDisplay = formatRayenShortDate(fechaRaw);
      const fechaTs = parseRayenDateTs(fechaRaw);
      const funcs = Array.isArray(att.FuncionariosPrestadores) ? att.FuncionariosPrestadores : [];
      const doctorName = String(funcs[0]?.NombreCompleto || funcs[0]?.Nombre || "").trim();

      for (const rawDx of Array.isArray(att.Diagnosticos) ? att.Diagnosticos : []) {
        if (!rawDx || typeof rawDx !== "object") continue;
        const rawClasif = String(
          rawDx.ClasificacionDiagnostica || rawDx.Clasificacion || rawDx.NombreDiagnostico || ""
        ).trim();
        const rawDesc = String(
          rawDx.DescripcionDiagnostico || rawDx.Descripcion || rawDx.Diagnostico || ""
        ).trim();
        const rawCode = String(
          rawDx.CodigoEstandar ||
            rawDx.CodigoCIE10 ||
            rawDx.Codigo ||
            extractCie10Code(rawClasif) ||
            extractCie10Code(rawDesc) ||
            ""
        )
          .trim()
          .toUpperCase();

        const cleanClasif = stripDxStatusTags(rawClasif)
          .replace(new RegExp(`^${rawCode.replace(".", "\\.")}\\s*[-–—:]?\\s*`, "i"), "")
          .trim();
        const cleanDesc = stripDxStatusTags(rawDesc)
          .replace(new RegExp(`^${rawCode.replace(".", "\\.")}\\s*[-–—:]?\\s*`, "i"), "")
          .trim();
        const label = cleanClasif || cleanDesc;
        if (!label && !rawCode) continue;

        const estadoId = inferDiagnosisEstadoId(rawDx, `${rawDesc} ${rawClasif}`);
        const key = rawCode ? `c:${rawCode}` : `t:${normalizeCatalogText(label)}`;

        const existing = byKey.get(key);
        if (existing) {
          existing.count += 1;
          if (!existing.code && rawCode) existing.code = rawCode;
          if (!existing.clasificacion && cleanClasif) existing.clasificacion = cleanClasif;
          if (!existing.descripcion && cleanDesc) existing.descripcion = cleanDesc;
          if (rawDx.EsAuge || rawDx.EsGes) existing.esAuge = true;
          if (rawDx.EsENO) existing.esENO = true;
          continue;
        }

        byKey.set(key, {
          key,
          code: rawCode,
          clasificacion: cleanClasif || label,
          descripcion: cleanDesc || cleanClasif || label,
          label: label || rawCode,
          estadoId,
          estadoLabel: DIAGNOSIS_STATUS_LABELS[estadoId] || "Confirmado",
          esAuge: Boolean(rawDx.EsAuge || rawDx.EsGes),
          esENO: Boolean(rawDx.EsENO),
          fechaRaw,
          fechaDisplay,
          fechaTs,
          doctorName,
          count: 1,
        });
      }
    }

    return [...byKey.values()].sort(
      (a, b) => b.fechaTs - a.fechaTs || b.count - a.count || a.label.localeCompare(b.label)
    );
  }

  /**
   * Builds 1–3 search queries for Eloísa's CIE-10 `#diagnosis` autocomplete (prefers exact code).
   */
  function buildDiagnosisSearchQueries(dx) {
    if (!dx) return [];
    const queries = [];
    const push = (q) => {
      const s = String(q || "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 40)
        .trim();
      if (s.length >= 3 && !queries.some((x) => normalizeCatalogText(x) === normalizeCatalogText(s))) {
        queries.push(s);
      }
    };

    if (dx.code) push(dx.code);
    if (dx.clasificacion) {
      push(dx.clasificacion);
      const words = dx.clasificacion.split(/\s+/).filter((w) => w.length >= 3);
      if (words.length >= 2) push(words.slice(0, 2).join(" "));
    }
    if (dx.descripcion && dx.descripcion !== dx.clasificacion) {
      push(dx.descripcion);
    }
    return queries;
  }

  /**
   * Picks the best matching CIE-10 autocomplete `<li>` option for a previous diagnosis.
   */
  function matchDiagnosisOption(options, targetDx) {
    const list = Array.isArray(options) ? options.filter(Boolean) : [];
    if (!list.length || !targetDx) return null;

    const codeNorm = normalizeCatalogText(targetDx.code || "");
    const labelNorm = normalizeCatalogText(targetDx.clasificacion || targetDx.label || "");

    if (codeNorm) {
      const byExactCode = list.find((o) => {
        const t = normalizeCatalogText(o.text || "");
        const firstTok = t.split(/\s+/)[0] || "";
        return firstTok === codeNorm || t.startsWith(`${codeNorm} `);
      });
      if (byExactCode) return byExactCode;
    }

    if (labelNorm) {
      const byExact = list.find((o) => normalizeCatalogText(o.text || "").includes(labelNorm));
      if (byExact) return byExact;

      const tokens = labelNorm.split(/\s+/).filter((w) => w.length >= 4);
      if (tokens.length > 0) {
        const byTokens = list.find((o) => {
          const t = normalizeCatalogText(o.text || "");
          return tokens.every((tok) => t.includes(tok));
        });
        if (byTokens) return byTokens;
      }
    }

    return list.length === 1 ? list[0] : null;
  }

  /**
   * Formats active medications from `normalizePreviousRecipesCatalog` into the clinician's
   * ultra-brief inline summary (e.g. `Espironolactona 25 mg: 1.5 comp/d, Omeprazol 20 mg: 1 cap/d`).
   */
  function formatActiveMedsBriefList(allDrugs) {
    const active = (Array.isArray(allDrugs) ? allDrugs : []).filter(
      (d) => d && !d.suspendido && d.descripcionArticulo
    );
    if (!active.length) return "";

    const parts = [];
    for (const d of active) {
      const rawName = String(d.descripcionArticulo || "").replace(/\s+/g, " ").trim();
      const noParen = rawName.split(/\s*\(|,\s+/)[0].trim();
      const cutMatch = noParen.match(PHARM_FORM_CUT_RE);
      const shortName =
        cutMatch && cutMatch.index > 3 ? noParen.slice(0, cutMatch.index).trim() : noParen;

      const normFull = normalizeCatalogText(rawName);
      let unitAbbr = "comp";
      if (/\bgotas?\b/.test(normFull)) unitAbbr = "gt";
      else if (/\bcapsul/.test(normFull)) unitAbbr = "cap";
      else if (/\bml\b|\bjarabe|\bsolucion\s+oral|\bsuspension/.test(normFull)) unitAbbr = "ml";
      else if (/\binhal|\baerosol|\bpuff/.test(normFull)) unitAbbr = "puff";
      else if (/\bsobre/.test(normFull)) unitAbbr = "sobre";
      else if (/\bui\b|\binsulina/.test(normFull)) unitAbbr = "UI";

      const obsNorm = normalizeCatalogText(d.observacion || "");
      const isSos = /\bsos\b|seg[uú]n\s+necesidad|en\s+caso\s+de/.test(obsNorm);

      const dose = Number(d.dosisUnitaria || 0);
      const interval = Number(d.intervalo || 0);
      const uInt = Number(d.tipoUnidadIntervalo || 3);

      let regimen = "";
      if (dose > 0) {
        if (isSos) {
          regimen = `${dose} ${unitAbbr} SOS`;
        } else if (uInt === 3 && interval === 24) {
          regimen = `${dose} ${unitAbbr}/d`;
        } else if (uInt === 3 && interval > 0) {
          regimen = `${dose} ${unitAbbr} c${interval}h`;
        } else if (uInt === 4 && interval === 1) {
          regimen = `${dose} ${unitAbbr}/d`;
        } else if (uInt === 4 && interval > 1) {
          regimen = `${dose} ${unitAbbr} c/${interval}d`;
        } else if (uInt === 5 && interval > 0) {
          regimen = `${dose} ${unitAbbr} c/${interval}sem`;
        } else {
          regimen = `${dose} ${unitAbbr}`;
        }
      }

      parts.push(regimen ? `${shortName}: ${regimen}` : shortName);
    }

    return parts.join(", ");
  }

  /**
   * Maximum safe UTF-8 byte budget per synced preference key (below Chrome's 8,192-byte
   * `QUOTA_BYTES_PER_ITEM` limit with generous headroom for key + JSON overhead).
   */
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
   * @param {{ tokenData?: any, patientId?: number|string, pathAzure?: string }} [opts]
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

  return {
    ACTIONS,
    ERROR_CODES,
    RUNTIME_EVENTS,
    VAULT_DB_NAME,
    APPOINTMENT_STATUSES,
    RAYEN_TIME_UNITS,
    SYNC_PREFS_MAX_BYTES,
    canSyncPreferenceSafely,
    buildGestorDocumentoUrl,
    getRayenTimeUnit,
    formatPrescriptionPosologySummary,
    buildDrugSearchQueries,
    matchArticleOption,
    normalizePreviousRecipesCatalog,
    DIAGNOSIS_STATUS_LABELS,
    stripDxStatusTags,
    normalizePreviousDiagnosesCatalog,
    buildDiagnosisSearchQueries,
    matchDiagnosisOption,
    formatActiveMedsBriefList,
    classifyAppointmentStatus,
    buildScheduledAppointmentsWindow,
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
});
