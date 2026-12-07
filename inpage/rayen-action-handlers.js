/**
 * Authenticated RPC action handlers for the Eloísa same-origin content bridge.
 * Covers clinical history, scheduled appointments, previous recipes/diagnoses catalogs,
 * patient attachments, and guarded single-flight open anamnesis edits.
 */
((root) => {
  function createRayenActionHandlers({
    contracts,
    rayenFetch,
    fetchSilentRayenGet,
    fetchChunkedHistorial,
    fetchSinglePatientFullHistory,
    fetchReportPdf,
    resolveUserId,
    parseUsuarioApsRecord,
    sanitizeSession,
    domReader,
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      buildHistorialPayload,
      extractUserIdFromRecord,
      buildDayWindowAroundRayenDate,
      buildScheduledAppointmentsWindow,
      serializeReportParams,
      extractEditableOpenAttention,
      buildSaveAnamnesisPayload,
      formatRayenDateParam,
      normalizePreviousRecipesCatalog,
      normalizePreviousDiagnosesCatalog,
      formatActiveMedsBriefList,
      buildGestorDocumentoUrl,
    } = contracts;

    const {
      normalizeColHeader,
      readScheduledAppointmentsFromDom,
      collectDomAppointmentsForRange,
      readActivePatientFromDom,
    } = domReader;

    /** Single-flight write lock per encounter key (prevents duplicate PUTs on rapid clicks). */
    const writeInFlight = new Set();

    /**
     * Fetches scheduled appointments (`Pacientes citados`) via Eloísa's official
     * `Citas/ListaPacientesCitados` endpoint (fail-soft: never breaks `HistorialAtencion`).
     * With `strict`, a failed request resolves `null` so the caller can tell "no
     * appointments" from "could not ask".
     */
    async function fetchScheduledAppointments(session, { fromDate, toDate }, { strict = false } = {}) {
      const win = buildScheduledAppointmentsWindow(fromDate, toDate, 31);
      if (!win || !(session.nodeId > 0) || !(session.fnpId > 0)) return strict ? null : [];

      const params = serializeReportParams({
        FechaHoraInicio: win.fromDate,
        FechaHoraTermino: win.toDateExclusive,
        IdsDeRecursos: session.fnpId,
        EsAnulado: 2,
        EsGrupal: 2,
        TraerLlamadosPaciente: true,
        TraerTeleconsulta: true,
      });

      const data = await fetchSilentRayenGet(
        session,
        `Citas/ListaPacientesCitados/${session.nodeId}/${params}`,
        14000
      );
      if (!Array.isArray(data)) return strict ? null : [];
      if (!data.length) return [];

      // Best-effort batch enrichment if ListaPacientesCitados omitted Rut/FechaDeNacimiento on UsuarioAps
      const missingUserIds = Array.from(
        new Set(
          data
            .map((item) => {
              const user = item?.UsuarioAps || item?.usuarioAps;
              const uid = Number(user?.Id ?? user?.id ?? item?.IdUsuarioAps ?? item?.idUsuarioAps ?? 0);
              const hasRut = Boolean(
                item?.RutUsuarioAps ||
                  item?.rutUsuarioAps ||
                  item?.RutPaciente ||
                  user?.Rut ||
                  user?.rut ||
                  user?.NumeroIdentificacion
              );
              return uid > 0 && !hasRut ? uid : 0;
            })
            .filter((n) => n > 0)
        )
      );

      if (missingUserIds.length > 0) {
        const usersById = new Map();
        for (let i = 0; i < missingUserIds.length; i += 30) {
          const chunk = missingUserIds.slice(i, i + 30);
          const users = await fetchSilentRayenGet(
            session,
            `inscripcion/usuarioAps/ids=${encodeURIComponent(chunk.join(","))};TraerTutor=true`,
            10000
          );
          if (Array.isArray(users)) {
            for (const u of users) {
              const uid = Number(u?.Id ?? u?.id ?? 0);
              if (uid > 0) usersById.set(uid, u);
            }
          }
        }
        if (usersById.size > 0) {
          return data.map((item) => {
            const user = item?.UsuarioAps || item?.usuarioAps;
            const uid = Number(user?.Id ?? user?.id ?? item?.IdUsuarioAps ?? item?.idUsuarioAps ?? 0);
            const enrichedUser = uid > 0 ? usersById.get(uid) : null;
            if (!enrichedUser) return item;
            return {
              ...item,
              UsuarioAps: { ...(user || {}), ...enrichedUser },
            };
          });
        }
      }

      return data;
    }

    async function resolvePatientFromName(session, rawName) {
      const targetNorm = normalizeColHeader(rawName);
      if (!targetNorm || targetNorm.length < 4) return null;

      const now = new Date();
      const todayFrom = formatRayenDateParam(now, false);
      const todayTo = formatRayenDateParam(now, true);
      const scheduled = await fetchScheduledAppointments(session, {
        fromDate: todayFrom,
        toDate: todayTo,
      });

      for (const item of Array.isArray(scheduled) ? scheduled : []) {
        const user = item?.UsuarioAps || item?.usuarioAps || {};
        const fullName = String(
          user.NombreFormateado ||
            item?.NombreUsuarioAps ||
            [user.Nombres, user.ApellidoPaterno, user.ApellidoMaterno].filter(Boolean).join(" ") ||
            ""
        ).trim();
        if (!fullName) continue;
        const norm = normalizeColHeader(fullName);
        if (norm === targetNorm || norm.startsWith(targetNorm) || targetNorm.startsWith(norm)) {
          const uid = Number(user.Id ?? item?.IdUsuarioAps ?? 0);
          const rut = String(user.Rut ?? item?.RutUsuarioAps ?? "")
            .replace(/[^0-9kK]/g, "")
            .toUpperCase();
          if (uid > 0 || rut.length >= 7) {
            return { idUsuario: uid, rutRaw: rut, patientName: fullName };
          }
        }
      }

      // Fallback: recent 30-day clinician encounters
      const from30 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30);
      const recent = await fetchChunkedHistorial(session, {
        nodeId: session.nodeId,
        fnpId: session.fnpId,
        userId: null,
        fromDate: formatRayenDateParam(from30, false),
        toDate: todayTo,
        abortKey: "recipeNameResolve",
        allowLightweightFallback: true,
      });
      if (recent.ok && Array.isArray(recent.attentions)) {
        for (const att of recent.attentions) {
          const fullName = String(att?.NombreCompleto || att?.NombrePaciente || "").trim();
          const norm = normalizeColHeader(fullName);
          if (norm && (norm === targetNorm || norm.startsWith(targetNorm) || targetNorm.startsWith(norm))) {
            const rut = String(att?.RutPaciente || att?.Rut || "")
              .replace(/[^0-9kK]/g, "")
              .toUpperCase();
            const uid = extractUserIdFromRecord(att);
            if (uid > 0 || rut.length >= 7) {
              return { idUsuario: uid, rutRaw: rut, patientName: fullName };
            }
          }
        }
      }
      return null;
    }

    // =========================================================================
    // 5. Recetas previas y contexto clínico auxiliar
    // =========================================================================

    async function resolveActivePatientIdentity(session, message = {}) {
      const domPatient = readActivePatientFromDom();
      let idUsuario = Number(message.idUsuario || 0);
      let rutRaw = String(message.rutRaw || domPatient?.rutRaw || "")
        .replace(/[^0-9kK]/g, "")
        .toUpperCase();
      let patientName = String(message.patientName || domPatient?.name || "").trim();

      if (!(idUsuario > 0) && !rutRaw && patientName) {
        const byName = await resolvePatientFromName(session, patientName);
        if (byName) {
          idUsuario = byName.idUsuario || 0;
          rutRaw = byName.rutRaw || "";
          if (byName.patientName) patientName = byName.patientName;
        }
      }

      if (!(idUsuario > 0) && rutRaw.length >= 7) {
        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        for (const nodeParam of nodeCandidates) {
          const lookup = await rayenFetch(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(rutRaw)}/${nodeParam}`,
            { method: "GET", timeoutMs: 12000 }
          );
          if (!lookup.ok) {
            if (lookup.code === ERROR_CODES.SESSION_EXPIRED) return { errorRes: lookup };
            continue;
          }
          const parsed = parseUsuarioApsRecord(lookup.data, rutRaw);
          if (parsed && parsed.idUsuario > 0) {
            idUsuario = parsed.idUsuario;
            rutRaw = parsed.rutRaw || rutRaw;
            if (parsed.patientName) patientName = parsed.patientName;
            break;
          }
        }
      }

      return { idUsuario, rutRaw, patientName, errorRes: null };
    }

    async function fetchPatientAttentionsSpan(session, idUsuario, rangeDays, abortKey) {
      const now = new Date();
      const clampedDays = Math.min(1825, Math.max(90, Number(rangeDays) || 540));
      const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - clampedDays);
      const fromDate = formatRayenDateParam(from, false);
      const toDate = formatRayenDateParam(now, true);

      const histRes = await fetchSinglePatientFullHistory(session, idUsuario, fromDate, toDate, 22000);
      if (histRes && histRes.code === ERROR_CODES.SESSION_EXPIRED) {
        return { errorRes: histRes, attentions: [] };
      }
      if (histRes && histRes.ok && Array.isArray(histRes.data)) {
        return { errorRes: null, attentions: histRes.data };
      }
      if (
        histRes &&
        !histRes.ok &&
        histRes.status === 400 &&
        /100|rango|supera/i.test(String(histRes.error || ""))
      ) {
        const chunked = await fetchChunkedHistorial(session, {
          nodeId: 0,
          fnpId: null,
          userId: idUsuario,
          fromDate,
          toDate,
          abortKey,
          allowLightweightFallback: false,
        });
        if (!chunked.ok && chunked.code === ERROR_CODES.SESSION_EXPIRED) {
          return { errorRes: chunked, attentions: [] };
        }
        return {
          errorRes: null,
          attentions: chunked.ok && Array.isArray(chunked.attentions) ? chunked.attentions : [],
        };
      }
      return { errorRes: null, attentions: [] };
    }

    async function fetchPreviousRecipesBundle(session, message = {}) {
      const identity = await resolveActivePatientIdentity(session, message);
      if (identity.errorRes) return identity.errorRes;
      let { idUsuario, rutRaw, patientName } = identity;
      const numericUserId = Number(idUsuario || 0);

      if (!(numericUserId > 0)) {
        return {
          ok: false,
          code: ERROR_CODES.USER_ID_NOT_FOUND,
          error:
            "No fue posible identificar automáticamente al paciente abierto. Ingresa su RUN para cargar sus recetas previas.",
        };
      }

      const [farmacosEnUso, spanRes] = await Promise.all([
        fetchSilentRayenGet(
          session,
          `FichaClinica/FarmacoEnUso/IdUsuario=${encodeURIComponent(numericUserId)}`,
          12000
        ),
        fetchPatientAttentionsSpan(session, numericUserId, message.rangeDays || 540, "prevRecipesHistory"),
      ]);

      if (spanRes.errorRes) return spanRes.errorRes;
      const rawAttentions = spanRes.attentions;

      if (!patientName && rawAttentions.length > 0) {
        patientName = String(
          rawAttentions[0]?.NombreCompleto || rawAttentions[0]?.NombrePaciente || ""
        ).trim();
      }
      if (!rutRaw && rawAttentions.length > 0) {
        rutRaw = String(rawAttentions[0]?.RutPaciente || "")
          .replace(/[^0-9kK]/g, "")
          .toUpperCase();
      }

      const recipeTsById = new Map();
      const recordRecipeId = (rid, rawDate) => {
        const idNum = Number(rid || 0);
        if (!(idNum > 0)) return;
        const dateNum = Number(String(rawDate || "").replace(/[^0-9]/g, "").slice(0, 14) || 0);
        const prev = recipeTsById.get(idNum) || 0;
        if (dateNum >= prev) recipeTsById.set(idNum, dateNum);
      };

      for (const f of Array.isArray(farmacosEnUso) ? farmacosEnUso : []) {
        recordRecipeId(f?.IdReceta, f?.FechaReceta);
      }
      for (const att of rawAttentions) {
        const attDate = att?.Fecha || att?.FechaAtencion || "";
        for (const r of Array.isArray(att?.Recetas) ? att.Recetas : []) {
          recordRecipeId(r?.Id ?? r?.IdReceta, r?.FechaGeneracion || attDate);
        }
        for (const p of Array.isArray(att?.Prescripciones) ? att.Prescripciones : []) {
          recordRecipeId(p?.IdReceta ?? p?.Receta?.Id, p?.Receta?.FechaGeneracion || attDate);
        }
      }

      const recipeIds = [...recipeTsById.entries()]
        .sort((a, b) => b[1] - a[1] || b[0] - a[0])
        .map(([id]) => id)
        .slice(0, 12);

      const rawRecetas = [];
      for (let i = 0; i < recipeIds.length; i += 4) {
        const batch = recipeIds.slice(i, i + 4);
        const batchRes = await Promise.all(
          batch.map((rid) =>
            fetchSilentRayenGet(
              session,
              `Farmacia/Receta/id=${encodeURIComponent(
                rid
              )};TraerPrescripciones=true;TraerAnexoReceta=true`,
              12000
            )
          )
        );
        for (const item of batchRes) {
          const list = Array.isArray(item?.Resultado)
            ? item.Resultado
            : Array.isArray(item)
              ? item
              : [];
          for (const rec of list) {
            if (rec && typeof rec === "object") rawRecetas.push(rec);
          }
        }
      }

      const catalog = normalizePreviousRecipesCatalog({
        rawRecetas,
        rawAttentions,
        farmacosEnUso: Array.isArray(farmacosEnUso) ? farmacosEnUso : [],
      });

      return {
        ok: true,
        idUsuario,
        patientName,
        rutRaw,
        recipes: catalog.recipes,
        allDrugs: catalog.allDrugs,
      };
    }

    // =========================================================================
    // 6. Despachador de acciones (AUTH_ACTION_HANDLERS + handleAction)
    // =========================================================================
    const AUTH_ACTION_HANDLERS = {
      [ACTIONS.GET_ACTIVE_PATIENT]: async (session) => ({
        ok: true,
        activePatient: readActivePatientFromDom(),
        scheduledAppointments: readScheduledAppointmentsFromDom(session) || [],
        session: sanitizeSession(session),
      }),

      [ACTIONS.FETCH_MY_ATTENTIONS]: async (session, message) => {
        const [chunkRes, apiAppointments] = await Promise.all([
          fetchChunkedHistorial(session, {
            nodeId: session.nodeId,
            fnpId: session.fnpId,
            userId: null,
            fromDate: message.fromDate,
            toDate: message.toDate,
            abortKey: "myAttentions",
            allowLightweightFallback: true,
          }),
          fetchScheduledAppointments(session, {
            fromDate: message.fromDate,
            toDate: message.toDate,
          }),
        ]);
        if (!chunkRes.ok) return { ...chunkRes, session: sanitizeSession(session) };

        const domAppointments = collectDomAppointmentsForRange(
          message.fromDate,
          message.toDate,
          session
        );
        return {
          ok: true,
          attentions: chunkRes.attentions,
          appointments: [...(apiAppointments || []), ...domAppointments],
          lightweight: chunkRes.lightweight,
          hitCap: chunkRes.hitCap,
          chunked: chunkRes.chunked,
          partial: Boolean(chunkRes.partial),
          session: sanitizeSession(session),
          activePatient: readActivePatientFromDom(),
        };
      },

      /**
       * Own agenda for a date window (used for future days, where there is no
       * `HistorialAtencion` yet). The window is the caller's, at most 31 days.
       */
      [ACTIONS.FETCH_SCHEDULED_APPOINTMENTS]: async (session, message) => {
        const appointments = await fetchScheduledAppointments(
          session,
          { fromDate: message.fromDate, toDate: message.toDate },
          { strict: true }
        );
        if (!appointments) {
          return {
            ok: false,
            code: ERROR_CODES.API_ERROR,
            error: "No se pudo consultar la agenda en Eloísa.",
            session: sanitizeSession(session),
          };
        }
        return { ok: true, appointments, session: sanitizeSession(session) };
      },

      [ACTIONS.FETCH_ATTENTION_DETAIL]: async (session, message) => {
        const { attentionId, idCita, idUsuario, fechaRaw, skipFullHydrate } = message;
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
        });

        const detailPromise = rayenFetch(session, "FichaClinica/HistorialAtencionDetalle", {
          method: "POST",
          body: { Id: Number(attentionId), IdUsuario: resolvedUserId },
          timeoutMs: 20000,
          retrySafe: true,
        });

        const fullPromise =
          resolvedUserId > 0 && !skipFullHydrate
            ? (() => {
                const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
                return fetchSinglePatientFullHistory(
                  session,
                  resolvedUserId,
                  win.fromDate,
                  win.toDate,
                  18000
                );
              })()
            : Promise.resolve(null);

        const [detailRes, fullRes] = await Promise.all([detailPromise, fullPromise]);

        if (detailRes && detailRes.code === ERROR_CODES.SESSION_EXPIRED) {
          return { ...detailRes, idUsuario: resolvedUserId };
        }
        if (fullRes && fullRes.code === ERROR_CODES.SESSION_EXPIRED) {
          return { ...fullRes, idUsuario: resolvedUserId };
        }

        let fullAttention = null;
        if (fullRes && fullRes.ok && Array.isArray(fullRes.data)) {
          const targetId = Number(attentionId);
          const targetCita = Number(idCita);
          fullAttention =
            fullRes.data.find((x) => Number(x?.Id) === targetId) ||
            (targetCita > 0
              ? fullRes.data.find((x) => Number(x?.IdCita) === targetCita)
              : null) ||
            null;
        }

        if (!detailRes.ok && !fullAttention) {
          return { ...detailRes, idUsuario: resolvedUserId };
        }

        return {
          ok: true,
          detail: detailRes.ok ? detailRes.data || null : null,
          fullAttention,
          idUsuario: resolvedUserId,
        };
      },

      [ACTIONS.BATCH_RESOLVE_USER_IDS]: async (session, message) => {
        const items = Array.isArray(message.items) ? message.items : [];
        const uniqueCitas = Array.from(
          new Set(items.map((it) => Number(it?.idCita || 0)).filter((n) => n > 0))
        );

        const byAttentionId = {};
        const byCitaId = {};
        const estadoByAttentionId = {};
        const estadoByCitaId = {};

        for (let i = 0; i < uniqueCitas.length; i += 40) {
          const chunk = uniqueCitas.slice(i, i + 40);
          const res = await rayenFetch(
            session,
            `FichaClinica/Atencion/?paramsFiltro=IdsCita=${encodeURIComponent(
              chunk.join(",")
            )}`,
            { method: "GET", timeoutMs: 15000 }
          );
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            continue;
          }
          const rows = Array.isArray(res.data) ? res.data : [];
          for (const row of rows) {
            const attId = Number(row?.Id ?? row?.id ?? 0);
            const citaId = Number(row?.IdCita ?? row?.idCita ?? 0);
            const uid = extractUserIdFromRecord(row);
            if (uid > 0) {
              if (attId > 0) byAttentionId[attId] = uid;
              if (citaId > 0) byCitaId[citaId] = uid;
            }
            const estado = Number(
              row?.Estado ?? row?.EstadoAtencion ?? row?.IdEstadoAtencion ?? 0
            );
            if (estado > 0) {
              if (attId > 0) estadoByAttentionId[attId] = estado;
              if (citaId > 0) estadoByCitaId[citaId] = estado;
            }
          }
        }

        return { ok: true, byAttentionId, byCitaId, estadoByAttentionId, estadoByCitaId };
      },

      [ACTIONS.HYDRATE_PATIENT_ATTENTIONS]: async (session, message) => {
        const { idUsuario, attentionId, idCita, fromDate, toDate, fechaRaw } = message;
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
        });
        if (!(resolvedUserId > 0)) return { ok: true, idUsuario: 0, attentions: [] };

        let rangeFrom = fromDate;
        let rangeTo = toDate;
        if (!rangeFrom || !rangeTo) {
          const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
          rangeFrom = win.fromDate;
          rangeTo = win.toDate;
        }

        const res = await fetchSinglePatientFullHistory(
          session,
          resolvedUserId,
          rangeFrom,
          rangeTo,
          15000
        );
        if (!res.ok) return res;

        return {
          ok: true,
          idUsuario: resolvedUserId,
          attentions: Array.isArray(res.data) ? res.data : [],
        };
      },

      [ACTIONS.FETCH_PATIENT_HISTORY]: async (session, message) => {
        const { idUsuario, attentionId, idCita, rutRaw, fromDate, toDate } = message;
        const historyAbortKey = message.abortKey || "patientHistory";
        const resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
          rutRaw,
        });

        if (!resolvedUserId) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error:
              "No fue posible identificar el ID interno del paciente para cargar su historial completo.",
          };
        }

        const body = buildHistorialPayload({
          nodeId: 0,
          fromDate,
          toDate,
          fnpId: null,
          userId: resolvedUserId,
          mode: "standard",
        });

        const res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
          method: "POST",
          body,
          timeoutMs: 30000,
          abortKey: historyAbortKey,
        });

        if (!res.ok) {
          if (res.status === 400 && /100|rango|supera/i.test(String(res.error || ""))) {
            const chunkRes = await fetchChunkedHistorial(session, {
              nodeId: 0,
              fnpId: null,
              userId: resolvedUserId,
              fromDate,
              toDate,
              abortKey: historyAbortKey,
              allowLightweightFallback: false,
            });
            if (!chunkRes.ok) return chunkRes;
            return {
              ok: true,
              idUsuario: resolvedUserId,
              attentions: chunkRes.attentions,
              hitCap: chunkRes.hitCap,
              partial: Boolean(chunkRes.partial),
            };
          }
          return res;
        }

        const list = Array.isArray(res.data) ? res.data : [];
        return {
          ok: true,
          idUsuario: resolvedUserId,
          attentions: list,
          hitCap: list.length >= 600,
        };
      },

      [ACTIONS.LOOKUP_PATIENT_BY_RUT]: async (session, message) => {
        const cleanRut = String(message.rutRaw || "").replace(/[^0-9kK]/g, "").toUpperCase();
        if (!/^\d{6,8}[0-9K]$/.test(cleanRut)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error: "Ingresa un RUN válido para buscar en Eloísa (ej: 12.345.678-9).",
          };
        }

        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        /** @type {any} */
        let lastApiError = null;
        for (const nodeParam of nodeCandidates) {
          const res = await rayenFetch(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(cleanRut)}/${nodeParam}`,
            { method: "GET", timeoutMs: 14000, abortKey: "rutLookup" }
          );
          if (!res.ok) {
            if (
              res.code === ERROR_CODES.SESSION_EXPIRED ||
              res.code === ERROR_CODES.ABORTED
            ) {
              return res;
            }
            lastApiError = res;
            continue;
          }
          const patient = parseUsuarioApsRecord(res.data, cleanRut);
          if (patient) {
            return { ok: true, patient };
          }
        }

        if (lastApiError && lastApiError.status && lastApiError.status >= 500) {
          return lastApiError;
        }

        return {
          ok: false,
          code: ERROR_CODES.USER_ID_NOT_FOUND,
          error: "No se encontró ningún paciente registrado en Eloísa con ese RUN.",
        };
      },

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

      [ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT]: async (session, message) =>
        fetchPreviousRecipesBundle(session, message),

      [ACTIONS.FETCH_ACTIVE_MEDS_BRIEF]: async (session, message) => {
        const res = await fetchPreviousRecipesBundle(session, message);
        if (!res || !res.ok) return res;
        return {
          ok: true,
          idUsuario: res.idUsuario,
          patientName: res.patientName,
          rutRaw: res.rutRaw,
          text: formatActiveMedsBriefList(res.allDrugs),
          activeCount: res.allDrugs.filter((d) => !d.suspendido).length,
        };
      },

      [ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT]: async (session, message) => {
        const identity = await resolveActivePatientIdentity(session, message);
        if (identity.errorRes) return identity.errorRes;
        let { idUsuario, rutRaw, patientName } = identity;
        const numericUserId = Number(idUsuario || 0);

        if (!(numericUserId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error:
              "No fue posible identificar automáticamente al paciente abierto. Ingresa su RUN para cargar sus diagnósticos previos.",
          };
        }

        const spanRes = await fetchPatientAttentionsSpan(
          session,
          numericUserId,
          message.rangeDays || 730,
          "prevDiagnosesHistory"
        );
        if (spanRes.errorRes) return spanRes.errorRes;
        const rawAttentions = spanRes.attentions;

        if (!patientName && rawAttentions.length > 0) {
          patientName = String(
            rawAttentions[0]?.NombreCompleto || rawAttentions[0]?.NombrePaciente || ""
          ).trim();
        }
        if (!rutRaw && rawAttentions.length > 0) {
          rutRaw = String(rawAttentions[0]?.RutPaciente || "")
            .replace(/[^0-9kK]/g, "")
            .toUpperCase();
        }

        const diagnoses = normalizePreviousDiagnosesCatalog({ rawAttentions });
        return {
          ok: true,
          idUsuario,
          patientName,
          rutRaw,
          diagnoses,
        };
      },

      [ACTIONS.FETCH_DOCUMENT_PDF]: async (session, message) =>
        fetchReportPdf(session, message.doc),

      [ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS]: async (session, message) => {
        const uid = await resolveUserId(session, {
          idUsuario: Number(message.idUsuario || 0),
          attentionId: Number(message.attentionId || 0),
          idCita: Number(message.idCita || 0),
          rutRaw: message.rutRaw || "",
        });
        if (!(uid > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.USER_ID_NOT_FOUND,
            error: "No se pudo identificar al paciente para consultar previsión y adjuntos.",
          };
        }

        const [profileRes, docsRes, farmacosRes] = await Promise.all([
          rayenFetch(
            session,
            `inscripcion/usuarioAps/ids=${encodeURIComponent(uid)};TraerTutor=true`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
          rayenFetch(
            session,
            `General/GestorDocumento/IdUsuario=${encodeURIComponent(
              uid
            )};TraerAsociacionDocumentos=true`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
          rayenFetch(
            session,
            `FichaClinica/FarmacoEnUso/IdUsuario=${encodeURIComponent(uid)}`,
            { method: "GET", timeoutMs: 12000 }
          ).catch(() => ({ ok: false, code: "", data: null })),
        ]);

        if (
          profileRes?.code === ERROR_CODES.SESSION_EXPIRED ||
          docsRes?.code === ERROR_CODES.SESSION_EXPIRED ||
          farmacosRes?.code === ERROR_CODES.SESSION_EXPIRED
        ) {
          return {
            ok: false,
            code: ERROR_CODES.SESSION_EXPIRED,
            error: "Tu sesión en Eloísa expiró.",
          };
        }

        const userAps = profileRes?.ok
          ? Array.isArray(profileRes.data)
            ? profileRes.data[0] || null
            : profileRes.data || null
          : null;
        const attachments =
          docsRes?.ok && Array.isArray(docsRes.data) ? docsRes.data : [];
        const farmacosEnUso =
          farmacosRes?.ok && Array.isArray(farmacosRes.data) ? farmacosRes.data : [];

        return {
          ok: true,
          idUsuario: uid,
          userAps,
          attachments,
          farmacosEnUso,
        };
      },

      [ACTIONS.RESOLVE_ATTACHMENT_URL]: async (session, message) => {
        let patientId = Number(message.patientId || message.idUsuario || 0);
        if (!(patientId > 0)) {
          patientId = await resolveUserId(session, {
            idUsuario: 0,
            attentionId: Number(message.attentionId || 0),
            idCita: Number(message.idCita || 0),
            rutRaw: message.rutRaw || "",
          });
        }
        const nodeId = Number(message.nodeId || session.nodeId || 0);
        const pathAzure = String(message.pathAzure || "").trim();
        if (!(patientId > 0) || !(nodeId > 0) || !pathAzure) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "Faltan datos del documento adjunto para abrirlo.",
          };
        }

        const tokenRes = await rayenFetch(
          session,
          `Autentificacion/TokenGestorDocumento/${encodeURIComponent(
            patientId
          )}/${encodeURIComponent(nodeId)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (!tokenRes.ok) return tokenRes;

        const url = buildGestorDocumentoUrl({
          tokenData: tokenRes.data,
          patientId,
          pathAzure,
        });
        if (!url) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_DOC,
            error: "No se pudo obtener un enlace seguro para abrir este adjunto.",
          };
        }
        return { ok: true, url };
      },
    };

    return AUTH_ACTION_HANDLERS;
  }

  const api = { createRayenActionHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenActionHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
