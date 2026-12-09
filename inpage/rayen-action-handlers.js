/**
 * Authenticated RPC action handlers for the Eloísa same-origin content bridge.
 * Covers clinical history, scheduled appointments, previous recipes/diagnoses catalogs
 * and patient attachments. Every action that writes to Eloísa lives apart, in
 * `inpage/rayen-write-handlers.js`, and is merged in here.
 */
((root) => {
  /**
   * @typedef {Record<string, unknown>} UnknownRecord
   * @typedef {{
   *   nodeId: number,
   *   fnpId: number,
   *   [key: string]: unknown,
   * }} RayenSessionRef
   * @typedef {{
   *   ok: boolean,
   *   code?: string,
   *   status?: number,
   *   error?: string,
   *   data?: unknown,
   *   attentions?: unknown[],
   *   lightweight?: boolean,
   *   hitCap?: boolean,
   *   chunked?: boolean,
   *   partial?: boolean,
   * }} RayenFetchResult
   * @typedef {{
   *   idUsuario: number,
   *   rutRaw: string,
   *   patientName: string,
   *   birthDateRaw?: string,
   *   edadExacta?: number,
   *   sexLabel?: string,
   *   ficha?: string,
   * }} ParsedUsuarioAps
   * @typedef {Omit<EloisaContractsApi, "buildGestorDocumentoUrl"> & {
   *   buildGestorDocumentoUrl: (opts?: {
   *     tokenData?: unknown,
   *     patientId?: number,
   *     pathAzure?: string,
   *     rutaArchivo?: string,
   *     idPaciente?: number,
   *   }) => string,
   * }} ActionContractsApi
   * @typedef {{
   *   normalizeColHeader?: (raw: string) => string,
   *   readScheduledAppointmentsFromDom: (session: RayenSessionRef) => unknown[] | null | undefined,
   *   collectDomAppointmentsForRange: (fromDate: unknown, toDate: unknown, session: RayenSessionRef) => unknown[],
   *   readActivePatientFromDom: () => ({ rutRaw?: string, name?: string } | null),
   * }} RayenDomReaderApi
   * @typedef {{
   *   createRayenPatientCatalogs: (deps: UnknownRecord) => {
   *     fetchScheduledAppointments: (
   *       session: RayenSessionRef,
   *       range: { fromDate?: unknown, toDate?: unknown },
   *       opts?: { strict?: boolean }
   *     ) => Promise<unknown[] | null>,
   *     resolveActivePatientIdentity: (
   *       session: RayenSessionRef,
   *       message: UnknownRecord
   *     ) => Promise<{
   *       idUsuario?: number,
   *       rutRaw?: string,
   *       patientName?: string,
   *       errorRes?: UnknownRecord,
   *     }>,
   *     fetchPatientAttentionsSpan: (
   *       session: RayenSessionRef,
   *       userId: number,
   *       rangeDays: number,
   *       abortKey: string
   *     ) => Promise<{ attentions: UnknownRecord[], errorRes?: UnknownRecord }>,
   *     fetchPreviousRecipesBundle: (
   *       session: RayenSessionRef,
   *       message: UnknownRecord
   *     ) => Promise<{
   *       ok: boolean,
   *       idUsuario?: number,
   *       patientName?: string,
   *       rutRaw?: string,
   *       recipes?: unknown[],
   *       allDrugs?: Array<{ suspendido?: boolean, [key: string]: unknown }>,
   *       code?: string,
   *       error?: string,
   *     }>,
   *   },
   * }} PatientCatalogsModule
   * @typedef {{
   *   createRayenWriteHandlers: (deps: {
   *     contracts: ActionContractsApi,
   *     rayenFetch: (session: RayenSessionRef, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   *   }) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>>,
   * }} WriteHandlersModule
   */

  /** @param {unknown} v */
  function asRec(v) {
    return v && typeof v === "object" ? /** @type {UnknownRecord} */ (v) : null;
  }

  /**
   * @param {{
   *   contracts: ActionContractsApi,
   *   rayenFetch: (session: RayenSessionRef, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   *   fetchSilentRayenGet: (session: RayenSessionRef, path: string, timeoutMs?: number) => Promise<unknown>,
   *   fetchChunkedHistorial: (session: RayenSessionRef, params: UnknownRecord) => Promise<RayenFetchResult>,
   *   fetchSinglePatientFullHistory: (session: RayenSessionRef, userId: number, fromDate: string, toDate: string, timeoutMs?: number) => Promise<RayenFetchResult>,
   *   fetchReportPdf: (session: RayenSessionRef, docReq: unknown) => Promise<UnknownRecord>,
   *   resolveUserId: (session: RayenSessionRef, ids?: UnknownRecord) => Promise<number>,
   *   parseUsuarioApsRecord: (raw: unknown, fallbackRutRaw?: string) => ParsedUsuarioAps | null,
   *   sanitizeSession: (session: RayenSessionRef) => UnknownRecord,
   *   domReader: RayenDomReaderApi,
   *   patientCatalogsModule?: PatientCatalogsModule | null,
   *   writeHandlersModule?: WriteHandlersModule | null,
   *   recipeWriteHandlersModule?: {
   *     createRayenRecipeWriteHandlers: (deps: {
   *       contracts: ActionContractsApi,
   *       rayenFetch: (session: RayenSessionRef, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   *     }) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>>,
   *   } | null,
   *   clinicalOrdersHandlersModule?: {
   *     createRayenClinicalOrdersHandlers: (deps: {
   *       contracts: ActionContractsApi,
   *       rayenFetch: (session: RayenSessionRef, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   *     }) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>>,
   *   } | null,
   *   lookupHandlersModule?: {
   *     createRayenLookupHandlers: (deps: UnknownRecord) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>>,
   *   } | null,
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
    patientCatalogsModule = /** @type {PatientCatalogsModule | null} */ (
      root.EloisaRayenPatientCatalogs ||
      (typeof require === "function" ? require("./rayen-patient-catalogs.js") : null)
    ),
    writeHandlersModule = /** @type {WriteHandlersModule | null} */ (
      root.EloisaRayenWriteHandlers ||
      (typeof require === "function" ? require("./rayen-write-handlers.js") : null)
    ),
    recipeWriteHandlersModule = /** @type {{ createRayenRecipeWriteHandlers: (deps: Record<string, unknown>) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>> } | null} */ (
      root.EloisaRayenRecipeWriteHandlers ||
      (typeof require === "function" ? require("./rayen-recipe-write-handlers.js") : null)
    ),
    clinicalOrdersHandlersModule = /** @type {{ createRayenClinicalOrdersHandlers: (deps: Record<string, unknown>) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>> } | null} */ (
      root.EloisaRayenClinicalOrdersHandlers ||
      (typeof require === "function" ? require("./rayen-clinical-orders-handlers.js") : null)
    ),
    lookupHandlersModule = /** @type {{ createRayenLookupHandlers: (deps: Record<string, unknown>) => Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>> } | null} */ (
      root.EloisaRayenLookupHandlers ||
      (typeof require === "function" ? require("./rayen-lookup-handlers.js") : null)
    ),
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      buildHistorialPayload,
      extractUserIdFromRecord,
      buildDayWindowAroundRayenDate,
    } = contracts;

    const {
      readScheduledAppointmentsFromDom,
      collectDomAppointmentsForRange,
      readActivePatientFromDom,
    } = domReader;

    const {
      fetchScheduledAppointments,
      resolveActivePatientIdentity,
      fetchPatientAttentionsSpan,
      fetchPreviousRecipesBundle,
    } = /** @type {PatientCatalogsModule} */ (patientCatalogsModule).createRayenPatientCatalogs({
      contracts,
      rayenFetch,
      fetchSilentRayenGet,
      fetchChunkedHistorial,
      fetchSinglePatientFullHistory,
      parseUsuarioApsRecord,
      domReader,
    });

    // =========================================================================
    // 6. Despachador de acciones (AUTH_ACTION_HANDLERS + handleAction)
    // =========================================================================
    /** @type {Record<string, (session: RayenSessionRef, message: UnknownRecord) => Promise<UnknownRecord>>} */
    const AUTH_ACTION_HANDLERS = {
      .../** @type {WriteHandlersModule} */ (writeHandlersModule).createRayenWriteHandlers({
        contracts,
        rayenFetch,
      }),
      ...(recipeWriteHandlersModule
        ? recipeWriteHandlersModule.createRayenRecipeWriteHandlers({
            contracts,
            rayenFetch,
          })
        : {}),
      ...(clinicalOrdersHandlersModule
        ? clinicalOrdersHandlersModule.createRayenClinicalOrdersHandlers({
            contracts,
            rayenFetch,
          })
        : {}),
      ...(lookupHandlersModule
        ? lookupHandlersModule.createRayenLookupHandlers({
            contracts,
            rayenFetch,
            fetchReportPdf,
            resolveUserId,
            parseUsuarioApsRecord,
            resolveActivePatientIdentity,
            fetchPatientAttentionsSpan,
            fetchPreviousRecipesBundle,
          })
        : {}),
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
                const win = buildDayWindowAroundRayenDate(String(fechaRaw || ""), 1);
                return fetchSinglePatientFullHistory(
                  session,
                  resolvedUserId,
                  win?.fromDate || "",
                  win?.toDate || "",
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
            fullRes.data.find((x) => Number(asRec(x)?.Id) === targetId) ||
            (targetCita > 0
              ? fullRes.data.find((x) => Number(asRec(x)?.IdCita) === targetCita)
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

        let rangeFrom = String(fromDate || "");
        let rangeTo = String(toDate || "");
        if (!rangeFrom || !rangeTo) {
          const win = buildDayWindowAroundRayenDate(String(fechaRaw || ""), 1);
          rangeFrom = win?.fromDate || "";
          rangeTo = win?.toDate || "";
        }

        /** @type {unknown[]} */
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

        /** @type {Array<{ idCita: number, fullAttention: UnknownRecord, detail: unknown }>} */
        const openFallbacks = [];
        if (includeOpenByCita) {
          const openCitaIds = Array.from(
            new Set(
              (Array.isArray(scheduledCitaIds) && scheduledCitaIds.length
                ? scheduledCitaIds
                : [idCita]
              )
                .map((n) => Number(n || 0))
                .filter((n) => n > 0)
            )
          );

          for (const targetCitaId of openCitaIds) {
            if (
              attentions.some(
                (a) => Number(asRec(a)?.IdCita ?? asRec(a)?.idCita ?? 0) === targetCitaId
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
            const openRec = asRec(Array.isArray(openRaw) ? openRaw[0] : openRaw);
            const openId = Number(openRec?.Id ?? openRec?.IdAtencion ?? 0);
            if (!openRec || !(openId > 0)) continue;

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
                      (a) =>
                        Number(asRec(a)?.IdCita ?? asRec(a)?.idCita ?? 0) === targetCitaId ||
                        Number(asRec(a)?.Id ?? asRec(a)?.id ?? 0) === openId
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
    };

    return AUTH_ACTION_HANDLERS;
  }

  const api = { createRayenActionHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenActionHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
