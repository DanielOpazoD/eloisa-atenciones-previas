/**
 * The only actions of the content bridge that change a clinical record in Eloísa,
 * kept in one file so every write can be read and audited in one place.
 *
 *  - FETCH_OPEN_ATTENTION_FOR_EDIT: fresh read of the open attention right before editing
 *    (it carries the `TimeStamp` the PUT must send back).
 *  - SAVE_ANAMNESIS: `PUT FichaClinica/Anamnesis/<Id>` only on the clinician's own open
 *    attention, one save at a time per attention, and a conflict answer on HTTP 409.
 *  - FETCH_OPEN_ATTENTION_STATE: fresh read of the open attention plus `RecuperarAtencion/<Id>`
 *    (orders, recipes, diagnoses, activities) for verified control-order & close workflows.
 *  - SAVE_ORDEN_ATENCION_INTERNA: `POST FichaClinica/OrdenAtencionInterna` (new) or
 *    `PUT FichaClinica/OrdenAtencionInterna/<Id>` (update with `TimeStamp`).
 *  - DELETE_ORDEN_ATENCION_INTERNA: `DELETE FichaClinica/OrdenAtencionInterna/<Id>`.
 *  - CLOSE_OPEN_ATTENTION: explicit double-confirmed `PUT FichaClinica/Atencion/<Id>` ->
 *    `PUT FichaClinica/AtencionCambioEstadoCita` propagating fresh `TimeStamp` without ever
 *    forging client headers (falls back cleanly to Eloísa UI close if rejected with 400/401/403).
 *
 * Loaded before `inpage/rayen-action-handlers.js`, which merges these handlers.
 */
((root) => {
  /** @param {Date} date */
  function formatRayenWireDateTime(date) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  /** @param {Date} base @param {number} amount @param {number} idIntervalo */
  function computeWireSuggestedDate(base, amount, idIntervalo) {
    const out = new Date(base.getTime());
    const qty = Math.max(1, Math.min(3650, Math.round(Number(amount) || 1)));
    if (Number(idIntervalo) === 2) {
      const targetMonth = out.getMonth() + qty;
      const desiredDay = out.getDate();
      out.setMonth(targetMonth, 1);
      const maxDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
      out.setDate(Math.min(desiredDay, maxDay));
    } else {
      out.setDate(out.getDate() + qty);
    }
    return formatRayenWireDateTime(out);
  }

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" && !Array.isArray(v)
      ? /** @type {Record<string, unknown>} */ (v)
      : null;
  }

  /** @param {unknown} data @returns {Record<string, unknown> | null} */
  function firstRecord(data) {
    if (Array.isArray(data)) return asRecord(data[0]);
    return asRecord(data);
  }

  /** @param {{ status?: number, error?: string } | null | undefined} res */
  function isConflictResponse(res) {
    if (!res) return false;
    const errTxt = String(res.error || "");
    return (
      res.status === 409 ||
      /concurr|timestamp|modificad[oa]|bloquead[oa]|cerrad[oa]/i.test(errTxt)
    );
  }

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   rayenFetch: (session: Record<string, unknown>, path: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>>,
   * }} deps
   */
  function createRayenWriteHandlers({ contracts, rayenFetch }) {
    const { ACTIONS, ERROR_CODES, extractEditableOpenAttention, buildSaveAnamnesisPayload } = contracts;

    /** Single-flight write lock per entity key (prevents duplicate mutations on rapid clicks). */
    const writeInFlight = new Set();

    /**
     * Fetches the live open Rayen `Atencion` record and verifies own-open eligibility.
     * @param {Record<string, unknown>} session
     * @param {{ attentionId?: unknown, idCita?: unknown }} ids
     */
    async function fetchLiveOpenAttention(session, { attentionId, idCita }) {
      const attId = Number(attentionId || 0);
      const citaId = Number(idCita || 0);
      if (!(attId > 0) && !(citaId > 0)) {
        return {
          ok: false,
          code: ERROR_CODES.ATTENTION_NOT_OPEN,
          error: "No se pudo identificar la atención abierta.",
        };
      }

      /** @type {unknown} */
      let rawData = null;
      if (citaId > 0) {
        const byCita = await rayenFetch(
          session,
          `FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=${encodeURIComponent(
            citaId
          )};EsPacientesCitados=true`,
          { method: "GET", timeoutMs: 15000, abortKey: "editOpenAttention" }
        );
        if (!byCita.ok) {
          if (
            byCita.code === ERROR_CODES.SESSION_EXPIRED ||
            byCita.code === ERROR_CODES.ABORTED
          ) {
            return byCita;
          }
        } else if (
          (Array.isArray(byCita.data) && byCita.data.length > 0) ||
          (byCita.data && !Array.isArray(byCita.data))
        ) {
          rawData = byCita.data;
        }
      }

      if (!rawData && attId > 0) {
        const byId = await rayenFetch(
          session,
          `FichaClinica/Atencion/Id=${encodeURIComponent(attId)}`,
          { method: "GET", timeoutMs: 15000, abortKey: "editOpenAttention" }
        );
        if (!byId.ok) return byId;
        rawData = byId.data;
      }

      const extracted = extractEditableOpenAttention(rawData, session);
      if (!extracted.ok) return extracted;
      return {
        ok: true,
        record: extracted.record,
        rawAttention: firstRecord(rawData),
      };
    }

    /** @param {unknown} raw */
    function normalizeWireOa(raw) {
      const o = asRecord(raw);
      if (!o || o.EsBorrado) return null;
      return {
        id: Number(o.Id ?? o.id ?? 0),
        idAtencion: Number(o.IdAtencion ?? o.idAtencion ?? 0),
        idUsuarioAps: Number(o.IdUsuarioAps ?? o.idUsuarioAps ?? 0),
        idInstrumento: Number(o.IdInstrumento ?? o.idInstrumento ?? 7),
        idFuncionarioRegistrador: Number(o.IdFuncionarioRegistrador ?? 0),
        fechaEmision: String(o.FechaEmision ?? ""),
        cuantosDiasMas: Number(o.CuantosDiasMas ?? 0),
        idIntervalo: Number(o.IdIntervalo ?? 0),
        fechaSugerida: String(o.FechaSugerida ?? ""),
        prioridadAlta: Boolean(o.PrioridadAlta),
        motivo: String(o.Motivo ?? "").trim(),
        estado: Number(o.Estado ?? 1),
        timeStamp: String(o.TimeStamp ?? "").trim(),
      };
    }

    return {
      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;
        return { ok: true, record: live.record };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.SAVE_ANAMNESIS]: async (session, message) => {
        const rec = asRecord(message.record);
        if (!rec || !(Number(rec.id) > 0) || !String(rec.timeStamp || "").trim()) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos de control (ID o TimeStamp) para guardar la anamnesis.",
          };
        }
        if (Number(rec.estado) !== 1) {
          return {
            ok: false,
            code: ERROR_CODES.ATTENTION_NOT_OPEN,
            error: "No se puede guardar en una atención cerrada.",
          };
        }
        const prestadorId = Number(rec.idFuncionarioPrestador || 0);
        if (!(prestadorId > 0) || prestadorId !== Number(session.fnpId)) {
          return {
            ok: false,
            code: ERROR_CODES.NOT_OWN_ATTENTION,
            error: "Solo puedes guardar anamnesis en tus propias atenciones abiertas.",
          };
        }

        const motivoConsulta = String(message.motivoConsulta ?? "").trim();
        const historiaEnfermedad = String(message.historiaEnfermedad ?? "").trim();
        if (!motivoConsulta && !historiaEnfermedad) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Ingresa al menos el motivo de consulta o la historia clínica antes de guardar.",
          };
        }

        const lockKey = `anamnesis:${Number(rec.id)}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay un guardado de anamnesis en curso para esta atención.",
          };
        }

        const payload = buildSaveAnamnesisPayload(rec, {
          motivoConsulta,
          historiaEnfermedad,
          fnpId: Number(session.fnpId || 0),
        });
        if (!payload) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "No se pudo construir el paquete de guardado para Eloísa.",
          };
        }

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `FichaClinica/Anamnesis/${encodeURIComponent(String(rec.id))}`,
            {
              method: "PUT",
              body: payload,
              timeoutMs: 20000,
            }
          );

          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            if (isConflictResponse(res)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error:
                  "La atención cambió en otra pestaña o ya fue cerrada en Eloísa. Recarga la versión actual antes de guardar.",
              };
            }
            return res;
          }

          const extracted = extractEditableOpenAttention(res.data, session);
          const updatedRecord = extracted.ok
            ? extracted.record
            : {
                ...rec,
                motivoConsulta,
                historiaEnfermedad,
              };

          return {
            ok: true,
            record: updatedRecord,
            savedAt: new Date().toISOString(),
          };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_OPEN_ATTENTION_STATE]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record) return live;
        const rec = asRecord(live.record) || {};
        const attId = Number(rec.id || 0);
        const recRes = await rayenFetch(
          session,
          `FichaClinica/RecuperarAtencion/${encodeURIComponent(attId)}`,
          { method: "GET", timeoutMs: 15000 }
        );
        if (!recRes.ok && recRes.code === ERROR_CODES.SESSION_EXPIRED) return recRes;

        const recData = asRecord(recRes.ok ? recRes.data : null) || {};
        const attentionOrders = (Array.isArray(recData.attentionOrder) ? recData.attentionOrder : [])
          .map(normalizeWireOa)
          .filter(Boolean);
        const prescriptions = Array.isArray(recData.prescriptions) ? recData.prescriptions : [];
        const diagnoses = Array.isArray(recData.diagnosis) ? recData.diagnosis : [];
        const activities = Array.isArray(recData.activity) ? recData.activity : [];

        return {
          ok: true,
          record: live.record,
          attentionOrders,
          prescriptions,
          diagnoses,
          activities,
          diagnosesCount: diagnoses.length,
          prescriptionsCount: prescriptions.length,
          activitiesCount: activities.length,
        };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.SAVE_ORDEN_ATENCION_INTERNA]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record) return live;
        const rec = /** @type {Record<string, unknown>} */ (live.record);
        const attId = Number(rec.id || 0);

        const motivo = String(message.motivo ?? "").trim();
        const cuantosDiasMas = Math.round(Number(message.cuantosDiasMas || 0));
        const idIntervalo = Number(message.idIntervalo);
        if (!motivo || motivo.length > 300) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Ingresa un motivo válido para la orden de control interno.",
          };
        }
        if (!(cuantosDiasMas >= 1 && cuantosDiasMas <= 3650) || (idIntervalo !== 0 && idIntervalo !== 2)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Intervalo de control inválido (usa días o meses con cantidad >= 1).",
          };
        }

        const oaId = Number(message.oaId || 0);
        const isUpdate = oaId > 0;
        const timeStamp = String(message.timeStamp || "").trim();
        if (isUpdate && !timeStamp) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta TimeStamp vigente para actualizar la orden de control.",
          };
        }

        const lockKey = isUpdate ? `oa:put:${oaId}` : `oa:post:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay un guardado de orden de control en curso.",
          };
        }

        const nowDate = new Date();
        const fechaEmision =
          isUpdate && String(message.fechaEmision || "").trim()
            ? String(message.fechaEmision).trim()
            : formatRayenWireDateTime(nowDate);
        const fechaSugerida =
          String(message.fechaSugerida || "").trim() ||
          computeWireSuggestedDate(nowDate, cuantosDiasMas, idIntervalo);

        const wireEntity = isUpdate
          ? {
              Id: oaId,
              IdAtencion: attId,
              IdUsuarioAps: Number(rec.idUsuarioAps || 0),
              IdInstrumento: Number(rec.idInstrumento || 7),
              IdFuncionarioRegistrador: Number(session.fnpId || rec.idFuncionarioRegistrador || 0),
              FechaEmision: fechaEmision,
              CuantosDiasMas: cuantosDiasMas,
              IdIntervalo: idIntervalo,
              FechaSugerida: fechaSugerida,
              PrioridadAlta: Boolean(message.prioridadAlta),
              Motivo: motivo,
              Estado: 1,
              EsBorrado: false,
              EsNuevo: false,
              EsModificado: true,
              TimeStamp: timeStamp,
            }
          : {
              Id: 0,
              IdAtencion: attId,
              IdUsuarioAps: Number(rec.idUsuarioAps || 0),
              IdInstrumento: Number(rec.idInstrumento || 7),
              FechaEmision: fechaEmision,
              CuantosDiasMas: cuantosDiasMas,
              IdIntervalo: idIntervalo,
              FechaSugerida: fechaSugerida,
              PrioridadAlta: Boolean(message.prioridadAlta),
              Motivo: motivo,
              Estado: 1,
              EsBorrado: false,
              EsNuevo: true,
              EsModificado: false,
              TimeStamp: "",
            };

        writeInFlight.add(lockKey);
        try {
          const path = isUpdate
            ? `FichaClinica/OrdenAtencionInterna/${encodeURIComponent(oaId)}`
            : "FichaClinica/OrdenAtencionInterna";
          const res = await rayenFetch(session, path, {
            method: isUpdate ? "PUT" : "POST",
            body: [wireEntity],
            timeoutMs: 20000,
          });
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            if (isConflictResponse(res)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error: "La orden de control cambió en Eloísa. Recarga antes de modificarla.",
              };
            }
            return res;
          }
          const savedOa = normalizeWireOa(firstRecord(res.data));
          return {
            ok: true,
            order: savedOa || normalizeWireOa(wireEntity),
            created: !isUpdate,
          };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.DELETE_ORDEN_ATENCION_INTERNA]: async (session, message) => {
        const oaId = Number(message.oaId || 0);
        if (!(oaId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "ID de orden de control inválido.",
          };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;

        const lockKey = `oa:del:${oaId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Eliminación de orden ya en curso.",
          };
        }
        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `FichaClinica/OrdenAtencionInterna/${encodeURIComponent(oaId)}`,
            { method: "DELETE", timeoutMs: 20000 }
          );
          if (!res.ok) return res;
          return { ok: true, deletedId: oaId };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.CLOSE_OPEN_ATTENTION]: async (session, message) => {
        if (message.confirmed !== true) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "El cierre de atención requiere confirmación explícita del profesional.",
          };
        }

        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record || !live.rawAttention) return live;
        const rec = /** @type {Record<string, unknown>} */ (live.record);
        const rawAtt = live.rawAttention;
        const attId = Number(rec.id || 0);
        const lockKey = `close:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "El cierre de esta atención ya está en curso.",
          };
        }

        writeInFlight.add(lockKey);
        try {
          // Step 1: persist open attention to obtain fresh TimeStamp required by close endpoint.
          const step1Body = [
            {
              ...rawAtt,
              Id: attId,
              IdAtencion: attId,
              Estado: 1,
              IdEstadoCita: 0,
              EsBorrado: false,
              TimeStamp: String((asRecord(rawAtt)?.TimeStamp) || rec.timeStamp || ""),
            },
          ];
          const saveRes = await rayenFetch(
            session,
            `FichaClinica/Atencion/${encodeURIComponent(attId)}`,
            { method: "PUT", body: step1Body, timeoutMs: 20000 }
          );
          if (!saveRes.ok) {
            if (saveRes.code === ERROR_CODES.SESSION_EXPIRED) return saveRes;
            if (isConflictResponse(saveRes)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: saveRes.status,
                error: "La atención cambió o ya fue cerrada en otra pestaña de Eloísa.",
              };
            }
            return saveRes;
          }

          const updatedRaw = firstRecord(saveRes.data) || asRecord(rawAtt) || {};
          const freshTs = String(updatedRaw.TimeStamp || (asRecord(rawAtt)?.TimeStamp) || rec.timeStamp || "").trim();
          if (!freshTs) {
            return {
              ok: true,
              closed: false,
              savedAttention: true,
              requiresEloisaUiClose: true,
              error: "Atención guardada en Eloísa. Finaliza el cierre desde el botón oficial en Eloísa.",
            };
          }

          // Step 2: attempt atomic close (`Estado: 2`, `IdEstadoCita: 5`) using official session headers only.
          const closeBody = {
            IdEstadoCita: 5,
            Entidades: [
              {
                ...updatedRaw,
                Id: attId,
                IdAtencion: attId,
                Estado: 2,
                IdEstadoCita: 0,
                EsBorrado: false,
                TimeStamp: freshTs,
              },
            ],
          };
          const closeRes = await rayenFetch(
            session,
            "FichaClinica/AtencionCambioEstadoCita",
            { method: "PUT", body: closeBody, timeoutMs: 20000 }
          );

          if (!closeRes.ok) {
            if (closeRes.code === ERROR_CODES.SESSION_EXPIRED) return closeRes;
            if (isConflictResponse(closeRes)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: closeRes.status,
                error: "La atención cambió en Eloísa justo antes del cierre. Recarga para verificar.",
              };
            }
            if (closeRes.status === 400 || closeRes.status === 401 || closeRes.status === 403) {
              return {
                ok: true,
                closed: false,
                savedAttention: true,
                requiresEloisaUiClose: true,
                error:
                  "Atención guardada en Eloísa. Por validación del portal, completa el cierre desde el botón oficial en la pestaña de Eloísa.",
              };
            }
            return closeRes;
          }

          return {
            ok: true,
            closed: true,
            savedAttention: true,
            closedAt: new Date().toISOString(),
          };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      [ACTIONS.FETCH_VISOR_SSMO_URL]: async (
        /** @type {{ nodeId: number, fnpId: number, doctorRut?: string, [k: string]: unknown }} */ session,
        /** @type {Record<string, unknown>} */ message
      ) => {
        const cleanRut = (/** @type {unknown} */ v) =>
          String(v || "").trim().split("@")[0].replace(/[^0-9kK]/g, "").toUpperCase();
        const patientRut = cleanRut(message.rutRaw || message.patientRut);
        const proRut = cleanRut(session.doctorRut);
        if (!/^\d{6,9}[0-9K]$/.test(patientRut) || !/^\d{6,9}[0-9K]$/.test(proRut)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "Falta el RUN del paciente o del profesional para abrir el Visor SSMO.",
          };
        }
        const res = await rayenFetch(session, "FichaClinica/ConsultaVisorSSMO", {
          method: "POST",
          body: {
            TipoIdentificacionPaciente: 0,
            NumeroIdentificacionPaciente: patientRut,
            Numeroidentificacionprofesional: proRut,
          },
          timeoutMs: 12000,
        });
        if (!res.ok) return res;
        const data = asRecord(res.data);
        const rawUrl = String(data?.url_visor || "").trim();
        let safeUrl = "";
        try {
          const u = new URL(rawUrl);
          if (u.protocol === "https:" && /(?:^|\.)saludoriente\.cl$/i.test(u.hostname)) {
            safeUrl = u.href;
          }
        } catch {
          safeUrl = "";
        }
        if (!safeUrl) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "Rayen no devolvió un enlace válido del Visor SSMO.",
          };
        }
        return { ok: true, url: safeUrl };
      },
    };
  }

  const api = { createRayenWriteHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenWriteHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
