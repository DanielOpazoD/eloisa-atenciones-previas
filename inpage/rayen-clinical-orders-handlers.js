// @ts-check
/**
 * Rayen direct clinical orders & encounter completion write handlers:
 *  - Activity catalog & 1-click registration (`GET General/Actividad*`, `POST FichaClinica/ActividadAtencion`)
 *  - Diagnosis Principal / GES verification (`PUT FichaClinica/DiagnosticoAtencion/<ID>`)
 *
 * Strictly restricted to the clinician's own open encounter (`Estado === 1`,
 * `extractEditableOpenAttention`) with single-flight locking and HTTP 409 conflict checks.
 */
((root) => {
  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @param {Date} date */
  function formatWireDateTime(date) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  /** @param {{ status?: number, error?: string } | null | undefined} res */
  function isConflictResponse(res) {
    const status = Number(res?.status || 0);
    if (status === 409 || status === 412) return true;
    return /concurren|timestamp|modificad[oa]\s+por\s+otro|ya\s+fue\s+cerrad|conflict/i.test(
      String(res?.error || "")
    );
  }

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   rayenFetch: (session: Record<string, unknown>, path: string, options?: Record<string, unknown>) => Promise<{ ok: boolean, code?: string, status?: number, error?: string, data?: unknown }>,
   * }} deps
   */
  function createRayenClinicalOrdersHandlers({ contracts, rayenFetch }) {
    const { ACTIONS, ERROR_CODES, extractEditableOpenAttention } = contracts;
    const writeInFlight = new Set();

    /**
     * @param {Record<string, unknown>} session
     * @param {{ attentionId?: unknown, idCita?: unknown }} ids
     * @returns {Promise<{ ok: true, record: Record<string, unknown>, raw: unknown } | { ok: false, code?: string, status?: number, error?: string }>}
     */
    async function fetchLiveOpenAttention(session, { attentionId, idCita }) {
      const attId = Number(attentionId || 0);
      const citaId = Number(idCita || 0);
      if (!(attId > 0) && !(citaId > 0)) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
          error: "Falta el identificador de la atención abierta.",
        };
      }
      const path =
        attId > 0
          ? `FichaClinica/Atencion/${encodeURIComponent(attId)}`
          : `FichaClinica/Atencion/IdCita=${encodeURIComponent(citaId)}`;
      const res = await rayenFetch(session, path, { method: "GET", timeoutMs: 15000 });
      if (!res.ok) return { ok: false, code: res.code, status: res.status, error: res.error };
      const extracted = extractEditableOpenAttention(res.data, session);
      if (!extracted.ok || !extracted.record) {
        return {
          ok: false,
          code: extracted.code || ERROR_CODES.ATTENTION_NOT_OPEN,
          error: extracted.error || "Esta atención no está disponible para editar.",
        };
      }
      return { ok: true, record: /** @type {Record<string, unknown>} */ (extracted.record), raw: res.data };
    }

    /** @param {Record<string, unknown>} session @param {number} attId */
    async function fetchRecuperarAtencion(session, attId) {
      const res = await rayenFetch(
        session,
        `FichaClinica/RecuperarAtencion/${encodeURIComponent(attId)}`,
        { method: "GET", timeoutMs: 15000 }
      );
      if (!res.ok) return { ok: false, res, data: null };
      return { ok: true, res, data: asRecord(res.data) || {} };
    }

    return {
      /** @param {Record<string, unknown>} session */
      [ACTIONS.FETCH_ACTIVITY_CATALOG]: async (session) => {
        const ids = Array.isArray(session.activityIds)
          ? session.activityIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
          : [];
        const requests = [];
        if (ids.length > 0) {
          requests.push(
            rayenFetch(session, `General/Actividad/Ids=${ids.slice(0, 60).join(",")}`, {
              method: "GET",
              timeoutMs: 12000,
            })
          );
        }
        requests.push(rayenFetch(session, "General/Actividad/", { method: "GET", timeoutMs: 12000 }));
        const results = await Promise.all(requests);
        for (const r of results) {
          if (!r.ok && r.code === ERROR_CODES.SESSION_EXPIRED) return r;
        }
        /** @type {Record<string, unknown>[]} */
        const merged = [];
        const seen = new Set();
        for (const r of results) {
          if (!r.ok || !Array.isArray(r.data)) continue;
          for (const item of r.data) {
            const rec = asRecord(item);
            if (!rec || rec.EsBorrado === true) continue;
            const id = Number(rec.Id ?? rec.id ?? 0);
            if (!(id > 0) || seen.has(id)) continue;
            seen.add(id);
            merged.push(rec);
          }
        }
        return { ok: true, activities: merged };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.REGISTER_ATTENTION_ACTIVITY]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record) return live;
        const rec = /** @type {Record<string, unknown>} */ (live.record);
        const attId = Number(rec.id || 0);
        const actObj = asRecord(message.activity) || {};
        const actId = Number(actObj.id ?? message.activityId ?? 0);
        if (!(actId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona una actividad clínica válida.",
          };
        }

        const lockKey = `act:post:${attId}:${actId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya se está registrando esta actividad en Eloísa.",
          };
        }

        const recovered = await fetchRecuperarAtencion(session, attId);
        const firstDx = Array.isArray(recovered.data?.diagnosis)
          ? asRecord(recovered.data.diagnosis[0])
          : null;
        const firstAct = Array.isArray(recovered.data?.activity)
          ? asRecord(recovered.data.activity[0])
          : null;
        const rawAtt = asRecord(Array.isArray(live.raw) ? live.raw[0] : live.raw) || {};

        const edadUsuario = Number(
          firstAct?.EdadUsuario ??
            firstDx?.EdadUsuarioAps ??
            rawAtt.EdadUsuario ??
            rawAtt.EdadUsuarioAps ??
            0
        );
        const idPrevision = Number(
          firstAct?.IdInstitucionPrevisional ??
            firstDx?.IdInstitucionPrevisional ??
            rawAtt.IdInstitucionPrevisional ??
            1
        );
        const idSexo = Number(
          firstAct?.IdSexoUsuario ?? firstDx?.IdSexo ?? rawAtt.IdSexo ?? rawAtt.IdSexoUsuario ?? 0
        );
        const idInstrumento = Number(
          rec.idInstrumento ?? session.instrumentId ?? firstDx?.IdInstrumento ?? 7
        );

        const wireBody = [
          {
            EdadUsuario: Math.max(0, Math.trunc(edadUsuario || 0)),
            Fecha: formatWireDateTime(new Date()),
            IdUsuario: Math.trunc(Number(rec.idUsuarioAps || 0)),
            IdFuncionario: Math.trunc(Number(session.fnpId || 0)),
            IdInstrumento: Math.trunc(idInstrumento || 7),
            IdAtencion: Math.trunc(attId),
            IdActividad: Math.trunc(actId),
            EsVacuna: Boolean(actObj.esVacuna),
            EsOdontologica: Boolean(actObj.esOdontologica),
            EsProcedimiento: Boolean(actObj.esProcedimiento),
            EsExamen: Boolean(actObj.esExamen),
            IdInstitucionPrevisional: Math.trunc(idPrevision || 1),
            IdSexoUsuario: Math.max(0, Math.trunc(idSexo || 0)),
            IdNodo: Math.trunc(Number(session.nodeId || 0)),
            EsNuevo: true,
            EsBorrado: false,
            EsModificado: false,
            Cantidad: Math.max(1, Math.min(20, Math.trunc(Number(message.cantidad || 1) || 1))),
          },
        ];

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(session, "FichaClinica/ActividadAtencion", {
            method: "POST",
            body: wireBody,
            timeoutMs: 20000,
          });
          if (!res.ok) return res;
          const created = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data);
          return { ok: true, activity: created || wireBody[0] };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.UPDATE_ATTENTION_DIAGNOSIS]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record) return live;
        const rec = /** @type {Record<string, unknown>} */ (live.record);
        const attId = Number(rec.id || 0);
        const dx = asRecord(message.diagnosis);
        const patch = asRecord(message.patch) || {};
        const dxId = Number(dx?.id ?? dx?.Id ?? 0);
        const timeStamp = String(dx?.timeStamp ?? dx?.TimeStamp ?? "").trim();
        if (!(dxId > 0) || !timeStamp) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta identificador o TimeStamp vigente del diagnóstico.",
          };
        }

        const lockKey = `dx:put:${dxId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay una actualización de diagnóstico en curso.",
          };
        }

        const estadoDiagnostico =
          patch.estadoDiagnostico != null
            ? Number(patch.estadoDiagnostico)
            : Number(dx?.estadoDiagnostico ?? dx?.EstadoDiagnostico ?? 2);
        const esPrincipal =
          patch.esPrincipal != null ? Boolean(patch.esPrincipal) : Boolean(dx?.esPrincipal ?? dx?.EsPrincipal);
        const esAuge =
          patch.esAuge != null ? Boolean(patch.esAuge) : Boolean(dx?.esAuge ?? dx?.EsAuge);
        const notifGes = esAuge
          ? patch.notifGes != null
            ? Boolean(patch.notifGes)
            : Boolean(dx?.notifGes ?? dx?.NotifGes)
          : false;
        const nombre = String(dx?.nombre ?? dx?.Diagnostico ?? dx?.DescripcionDiagnostico ?? "").trim();

        const wireBody = [
          {
            isMain: false,
            IdInstitucionPrevisional: Number(dx?.idInstitucionPrevisional ?? dx?.IdInstitucionPrevisional ?? 1) || 1,
            EstadoDiagnostico: estadoDiagnostico,
            IdProblemaSalud: Number(dx?.idProblemaSalud ?? dx?.IdProblemaSalud ?? 0) || 0,
            MedicoRelevante: Boolean(dx?.medicoRelevante ?? dx?.MedicoRelevante),
            EdadGestacional: Number(dx?.edadGestacional ?? dx?.EdadGestacional ?? 0) || 0,
            IdInstrumento: Number(dx?.idInstrumento ?? dx?.IdInstrumento ?? session.instrumentId ?? 7) || 7,
            IdFuncionario: Number(dx?.idFuncionario ?? dx?.IdFuncionario ?? session.fnpId ?? 0) || 0,
            IdDiagnostico: Number(dx?.idDiagnostico ?? dx?.IdDiagnostico ?? 0) || 0,
            EdadUsuarioAps: Number(dx?.edadUsuarioAps ?? dx?.EdadUsuarioAps ?? 0) || 0,
            EsModificado: true,
            NoPertinente: Boolean(dx?.noPertinente ?? dx?.NoPertinente),
            Diagnostico: nombre,
            EsPrincipal: esPrincipal,
            Incidencia: Number(dx?.incidencia ?? dx?.Incidencia ?? 1) || 1,
            IdAtencion: Math.trunc(attId),
            EsBorrado: false,
            IdUsuario: Number(dx?.idUsuario ?? dx?.IdUsuario ?? rec.idUsuarioAps ?? 0) || 0,
            IdSector: Number(dx?.idSector ?? dx?.IdSector ?? 0) || 0,
            EsNuevo: false,
            EsAuge: esAuge,
            IdSexo: Number(dx?.idSexo ?? dx?.IdSexo ?? 0) || 0,
            IdNodo: Number(dx?.idNodo ?? dx?.IdNodo ?? session.nodeId ?? 0) || 0,
            Fecha: String(dx?.fecha ?? dx?.Fecha ?? formatWireDateTime(new Date())).trim(),
            Etapa: Number(dx?.etapa ?? dx?.Etapa ?? 0) || 0,
            isEdit: true,
            notifGes,
            TimeStamp: timeStamp,
            Id: Math.trunc(dxId),
            DescripcionDiagnostico: nombre,
          },
        ];

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `FichaClinica/DiagnosticoAtencion/${encodeURIComponent(dxId)}`,
            { method: "PUT", body: wireBody, timeoutMs: 20000 }
          );
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            if (isConflictResponse(res)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error: "El diagnóstico cambió en Eloísa. Recarga la atención antes de modificarlo.",
              };
            }
            return res;
          }
          const updated = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data);
          return { ok: true, diagnosis: updated || wireBody[0] };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },
    };
  }

  const api = { createRayenClinicalOrdersHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenClinicalOrdersHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
