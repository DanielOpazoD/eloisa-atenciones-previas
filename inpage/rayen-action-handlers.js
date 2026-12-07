/**
 * Authenticated RPC action handlers for the Eloísa same-origin content bridge.
 * Covers clinical history, scheduled appointments, previous recipes/diagnoses catalogs
 * and patient attachments. Every action that writes to Eloísa lives apart, in
 * `inpage/rayen-write-handlers.js`, and is merged in here.
 */
((root) => {
  /**
   * @param {{
   *   contracts: any,
   *   rayenFetch: (session: any, path: string, options?: any) => Promise<any>,
   *   fetchSilentRayenGet: (session: any, path: string, timeoutMs?: number) => Promise<any>,
   *   fetchChunkedHistorial: (session: any, params: any) => Promise<any>,
   *   fetchSinglePatientFullHistory: (session: any, userId: number, fromDate: string, toDate: string, timeoutMs?: number) => Promise<any>,
   *   fetchReportPdf: (session: any, docReq: any) => Promise<any>,
   *   resolveUserId: (session: any, ids?: any) => Promise<number>,
   *   parseUsuarioApsRecord: (raw: any, fallbackRutRaw?: string) => any,
   *   sanitizeSession: (session: any) => any,
   *   domReader: any,
   *   writeHandlersModule?: any,
   * }} deps
   */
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
    writeHandlersModule = root.EloisaRayenWriteHandlers ||
      (typeof require === "function" ? require("./rayen-write-handlers.js") : null),
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      buildHistorialPayload,
      extractUserIdFromRecord,
      buildDayWindowAroundRayenDate,
      buildScheduledAppointmentsWindow,
      serializeReportParams,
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

    /**
     * Fetches scheduled appointments (`Pacientes citados`) via Eloísa's official
     * `Citas/ListaPacientesCitados` endpoint (fail-soft: never breaks `HistorialAtencion`).
     * With `strict`, a failed request resolves `null` so the caller can tell "no
     * appointments" from "could not ask".
     * @param {any} session @param {{ fromDate: string, toDate: string }} range @param {{ strict?: boolean }} [opts]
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

    /**
     * Same name, word by word: the shorter name starts the longer one
     * ("juan perez" ~ "juan perez soto"; never "juan" ~ "juana soto").
     * @param {string} a @param {string} b
     */
    function namesStartAlike(a, b) {
      const wa = a.split(/\s+/).filter(Boolean);
      const wb = b.split(/\s+/).filter(Boolean);
      const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
      return short.length > 0 && short.every((word, i) => long[i] === word);
    }

    /** One person or nobody: a name that fits two different people resolves no one. @param {any[]} candidates */
    function onlyPerson(candidates) {
      const people = new Map();
      for (const c of candidates) people.set(c.rutRaw || `id:${c.idUsuario}`, c);
      return people.size === 1 ? [...people.values()][0] : null;
    }

    /**
     * Last resort when the page shows a name but no RUN: today's appointments,
     * then the clinician's last 30 days. Fails closed (null) when no one or more
     * than one person fits, so the copier asks for the RUN instead of guessing.
     * @param {any} session @param {string} rawName
     */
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

      const fromToday = [];
      for (const item of Array.isArray(scheduled) ? scheduled : []) {
        const user = item?.UsuarioAps || item?.usuarioAps || {};
        const fullName = String(
          user.NombreFormateado ||
            item?.NombreUsuarioAps ||
            [user.Nombres, user.ApellidoPaterno, user.ApellidoMaterno].filter(Boolean).join(" ") ||
            ""
        ).trim();
        if (!fullName || !namesStartAlike(normalizeColHeader(fullName), targetNorm)) continue;
        const uid = Number(user.Id ?? item?.IdUsuarioAps ?? 0);
        const rut = String(user.Rut ?? item?.RutUsuarioAps ?? "")
          .replace(/[^0-9kK]/g, "")
          .toUpperCase();
        if (uid > 0 || rut.length >= 7) {
          fromToday.push({ idUsuario: uid, rutRaw: rut, patientName: fullName });
        }
      }
      if (fromToday.length > 0) return onlyPerson(fromToday);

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
      const fromRecent = [];
      if (recent.ok && Array.isArray(recent.attentions)) {
        for (const att of recent.attentions) {
          const fullName = String(att?.NombreCompleto || att?.NombrePaciente || "").trim();
          const norm = normalizeColHeader(fullName);
          if (!norm || !namesStartAlike(norm, targetNorm)) continue;
          const rut = String(att?.RutPaciente || att?.Rut || "")
            .replace(/[^0-9kK]/g, "")
            .toUpperCase();
          const uid = extractUserIdFromRecord(att);
          if (uid > 0 || rut.length >= 7) {
            fromRecent.push({ idUsuario: uid, rutRaw: rut, patientName: fullName });
          }
        }
      }
      return fromRecent.length > 0 ? onlyPerson(fromRecent) : null;
    }

    // =========================================================================
    // 5. Recetas previas y contexto clínico auxiliar
    // =========================================================================

    /** @param {any} session @param {Record<string, any>} [message] */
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

    /** @param {any} session @param {number} idUsuario @param {number} rangeDays @param {string} abortKey */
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

    /** @param {any} session @param {Record<string, any>} [message] */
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
      const recordRecipeId = (/** @type {any} */ rid, /** @type {any} */ rawDate) => {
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
    /** @type {Record<string, (session: any, message: any) => Promise<any>>} */
    const AUTH_ACTION_HANDLERS = {
      ...writeHandlersModule.createRayenWriteHandlers({ contracts, rayenFetch }),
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
            fullRes.data.find((/** @type {any} */ x) => Number(x?.Id) === targetId) ||
            (targetCita > 0
              ? fullRes.data.find((/** @type {any} */ x) => Number(x?.IdCita) === targetCita)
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
          new Set(items.map((/** @type {any} */ it) => Number(it?.idCita || 0)).filter((/** @type {number} */ n) => n > 0))
        );

        /** @type {Record<number, number>} */
        const byAttentionId = {};
        /** @type {Record<number, number>} */
        const byCitaId = {};
        /** @type {Record<number, number>} */
        const attIdByCitaId = {};
        /** @type {Record<number, number>} */
        const estadoByAttentionId = {};
        /** @type {Record<number, number>} */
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
            if (citaId > 0 && attId > 0) attIdByCitaId[citaId] = attId;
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

        return {
          ok: true,
          byAttentionId,
          byCitaId,
          attIdByCitaId,
          estadoByAttentionId,
          estadoByCitaId,
        };
      },

      [ACTIONS.HYDRATE_PATIENT_ATTENTIONS]: async (session, message) => {
        const {
          idUsuario,
          attentionId,
          idCita,
          rutRaw,
          fromDate,
          toDate,
          fechaRaw,
          includeOpenByCita,
          scheduledCitaIds,
        } = message;
        let resolvedUserId = await resolveUserId(session, {
          idUsuario,
          attentionId,
          idCita,
          rutRaw,
        });

        let rangeFrom = fromDate;
        let rangeTo = toDate;
        if (!rangeFrom || !rangeTo) {
          const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
          rangeFrom = win.fromDate;
          rangeTo = win.toDate;
        }

        /** @type {any[]} */
        let attentions = [];
        let fetchedHistory = false;
        if (resolvedUserId > 0) {
          const res = await fetchSinglePatientFullHistory(
            session,
            resolvedUserId,
            rangeFrom,
            rangeTo,
            15000
          );
          if (!res.ok) return res;
          fetchedHistory = true;
          attentions = Array.isArray(res.data) ? res.data : [];
        }

        /** @type {Array<{ idCita: number, fullAttention: any, detail: any }>} */
        const openFallbacks = [];
        if (includeOpenByCita) {
          const openCitaIds = Array.from(
            new Set(
              (Array.isArray(scheduledCitaIds) && scheduledCitaIds.length
                ? scheduledCitaIds
                : [idCita]
              )
                .map((/** @type {any} */ n) => Number(n || 0))
                .filter((/** @type {number} */ n) => n > 0)
            )
          );

          for (const targetCitaId of openCitaIds) {
            if (
              attentions.some(
                (/** @type {any} */ a) => Number(a?.IdCita ?? a?.idCita ?? 0) === targetCitaId
              )
            ) {
              continue;
            }
            const openRaw = await fetchSilentRayenGet(
              session,
              `FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=${encodeURIComponent(
                targetCitaId
              )};EsPacientesCitados=true`,
              12000
            );
            const openRec = Array.isArray(openRaw) ? openRaw[0] : openRaw;
            const openId = Number(openRec?.Id ?? openRec?.IdAtencion ?? 0);
            if (!(openId > 0)) continue;

            const openUid = extractUserIdFromRecord(openRec);
            if (openUid > 0 && !(resolvedUserId > 0)) {
              resolvedUserId = openUid;
              if (!fetchedHistory) {
                const histRes = await fetchSinglePatientFullHistory(
                  session,
                  resolvedUserId,
                  rangeFrom,
                  rangeTo,
                  15000
                );
                if (histRes && histRes.code === ERROR_CODES.SESSION_EXPIRED) return histRes;
                fetchedHistory = true;
                if (histRes && histRes.ok && Array.isArray(histRes.data)) {
                  attentions = histRes.data;
                  if (
                    attentions.some(
                      (/** @type {any} */ a) =>
                        Number(a?.IdCita ?? a?.idCita ?? 0) === targetCitaId ||
                        Number(a?.Id ?? a?.id ?? 0) === openId
                    )
                  ) {
                    continue;
                  }
                }
              }
            }

            let detailData = null;
            if (resolvedUserId > 0) {
              const detailRes = await rayenFetch(session, "FichaClinica/HistorialAtencionDetalle", {
                method: "POST",
                body: { Id: openId, IdUsuario: resolvedUserId },
                timeoutMs: 15000,
                retrySafe: true,
              });
              if (detailRes && detailRes.code === ERROR_CODES.SESSION_EXPIRED) return detailRes;
              if (detailRes && detailRes.ok) detailData = detailRes.data || null;
            }

            const synthFull = {
              Id: openId,
              IdCita: Number(openRec.IdCita || targetCitaId),
              IdUsuarioAps: resolvedUserId || openUid || 0,
              IdNodo: Number(openRec.IdNodo || session.nodeId || 0),
              Fecha: openRec.FechaYHoraInicio || fechaRaw || "",
              EstadoAtencion: Number(openRec.Estado || 1),
              IdEstadoPacienteCita: 4,
              Anamnesis: openRec.Anamnesis ? [openRec.Anamnesis] : [],
            };
            openFallbacks.push({
              idCita: targetCitaId,
              fullAttention: synthFull,
              detail: detailData,
            });
          }
        }

        return {
          ok: true,
          idUsuario: resolvedUserId,
          attentions,
          ...(openFallbacks.length ? { openFallbacks } : {}),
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
          activeCount: res.allDrugs.filter((/** @type {any} */ d) => !d.suspendido).length,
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
