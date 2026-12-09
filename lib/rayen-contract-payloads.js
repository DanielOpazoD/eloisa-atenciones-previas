/**
 * Rayen / Eloísa request payload builders, editable-encounter write validation,
 * and zero-PHI preference sync guard extracted from `lib/rayen-contracts.js`.
 * Loaded immediately after `lib/rayen-contracts.js` in Eloísa tabs, Side Panel, and SW.
 */
/**
 * @typedef {{
 *   ERROR_CODES: EloisaContractsApi["ERROR_CODES"],
 *   formatRayenDateTimeNow: (date?: Date) => string,
 * }} RayenContractPayloadsCoreDeps
 */
((root, factory) => {
  const core =
    root.EloisaContracts ||
    (typeof require === "function" ? require("./rayen-contracts.js") : null);
  const api = factory(core);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenContractPayloads = api;
  if (root.EloisaContracts && typeof root.EloisaContracts === "object") {
    Object.assign(root.EloisaContracts, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {RayenContractPayloadsCoreDeps | null} */ core) => {
  const ERROR_CODES = /** @type {EloisaContractsApi["ERROR_CODES"]} */ (core?.ERROR_CODES || {});
  const formatRayenDateTimeNow = core?.formatRayenDateTimeNow || (() => "");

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

  return {
    SYNC_PREFS_MAX_BYTES,
    canSyncPreferenceSafely,
    buildHistorialPayload,
    serializeReportParams,
    buildReportParams,
    extractEditableOpenAttention,
    buildSaveAnamnesisPayload,
  };
});
