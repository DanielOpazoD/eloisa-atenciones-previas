/**
 * The only actions of the content bridge that change a clinical record in Eloísa,
 * kept in one file so every write can be read and audited in one place.
 *
 *  - FETCH_OPEN_ATTENTION_FOR_EDIT: fresh read of the open attention right before editing
 *    (it carries the `TimeStamp` the PUT must send back).
 *  - SAVE_ANAMNESIS: `PUT FichaClinica/Anamnesis/<Id>` only on the clinician's own open
 *    attention, one save at a time per attention, and a conflict answer when Eloísa says the
 *    record changed meanwhile.
 *
 * Loaded before `inpage/rayen-action-handlers.js`, which merges these handlers.
 */
((root) => {
  /**
   * @param {{ contracts: any, rayenFetch: (session: any, path: string, options?: any) => Promise<any> }} deps
   */
  function createRayenWriteHandlers({ contracts, rayenFetch }) {
    const { ACTIONS, ERROR_CODES, extractEditableOpenAttention, buildSaveAnamnesisPayload } = contracts;

    /** Single-flight write lock per encounter key (prevents duplicate PUTs on rapid clicks). */
    const writeInFlight = new Set();

    return {
      /** @param {any} session @param {any} message */
      [ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT]: async (session, message) => {
        const attentionId = Number(message.attentionId || 0);
        const idCita = Number(message.idCita || 0);
        if (!(attentionId > 0) && !(idCita > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.ATTENTION_NOT_OPEN,
            error: "No se pudo identificar la atención abierta a editar.",
          };
        }

        let rawData = null;
        if (idCita > 0) {
          const byCita = await rayenFetch(
            session,
            `FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=${encodeURIComponent(
              idCita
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

        if (!rawData && attentionId > 0) {
          const byId = await rayenFetch(
            session,
            `FichaClinica/Atencion/Id=${encodeURIComponent(attentionId)}`,
            { method: "GET", timeoutMs: 15000, abortKey: "editOpenAttention" }
          );
          if (!byId.ok) return byId;
          rawData = byId.data;
        }

        return extractEditableOpenAttention(rawData, session);
      },

      /** @param {any} session @param {any} message */
      [ACTIONS.SAVE_ANAMNESIS]: async (session, message) => {
        const rec = message.record;
        if (!rec || !(Number(rec.id) > 0) || !String(rec.timeStamp || "").trim()) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos de control (ID o TimeStamp) para guardar la anamnesis.",
          };
        }
        // `record` always comes from extractEditableOpenAttention, which sets both
        // fields; a record without them is malformed and must not reach the PUT.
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
          fnpId: session.fnpId,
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
            `FichaClinica/Anamnesis/${encodeURIComponent(rec.id)}`,
            {
              method: "PUT",
              body: payload,
              timeoutMs: 20000,
            }
          );

          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            const errTxt = String(res.error || "");
            if (
              res.status === 409 ||
              /concurr|timestamp|modificad[oa]|bloquead[oa]|cerrad[oa]/i.test(errTxt)
            ) {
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
    };
  }

  const api = { createRayenWriteHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenWriteHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
