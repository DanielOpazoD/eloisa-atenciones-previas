/**
 * Authenticated patient lookup, batch user-ID resolution, previous recipe/diagnosis catalogs,
 * PDF report, and attachment handlers extracted from `inpage/rayen-action-handlers.js`.
 * Loaded immediately before `inpage/rayen-action-handlers.js` and composed seamlessly into it.
 */
((root) => {
  /**
   * @typedef {Record<string, unknown>} LookupUnknownRecord
   * @typedef {{
   *   nodeId: number,
   *   fnpId: number,
   *   [key: string]: unknown,
   * }} LookupSessionRef
   * @typedef {{
   *   ok: boolean,
   *   code?: string,
   *   status?: number,
   *   error?: string,
   *   data?: unknown,
   * }} LookupFetchResult
   * @typedef {{
   *   idUsuario: number,
   *   rutRaw: string,
   *   patientName: string,
   *   birthDateRaw?: string,
   *   edadExacta?: number,
   *   sexLabel?: string,
   *   ficha?: string,
   * }} LookupParsedUsuarioAps
   * @typedef {Omit<EloisaContractsApi, "buildGestorDocumentoUrl"> & {
   *   buildGestorDocumentoUrl: (opts?: {
   *     tokenData?: unknown,
   *     patientId?: number,
   *     pathAzure?: string,
   *     rutaArchivo?: string,
   *     idPaciente?: number,
   *   }) => string,
   * }} LookupContractsApi
   */

  /** @param {unknown} v */
  function asRec(v) {
    return v && typeof v === "object" ? /** @type {LookupUnknownRecord} */ (v) : null;
  }

  /**
   * @param {{
   *   contracts: LookupContractsApi,
   *   rayenFetch: (session: LookupSessionRef, path: string, options?: LookupUnknownRecord) => Promise<LookupFetchResult>,
   *   fetchReportPdf: (session: LookupSessionRef, docReq: unknown) => Promise<LookupUnknownRecord>,
   *   resolveUserId: (session: LookupSessionRef, ids?: LookupUnknownRecord) => Promise<number>,
   *   parseUsuarioApsRecord: (raw: unknown, fallbackRutRaw?: string) => LookupParsedUsuarioAps | null,
   *   resolveActivePatientIdentity: (
   *     session: LookupSessionRef,
   *     message: LookupUnknownRecord
   *   ) => Promise<{
   *     idUsuario?: number,
   *     rutRaw?: string,
   *     patientName?: string,
   *     errorRes?: LookupUnknownRecord,
   *   }>,
   *   fetchPatientAttentionsSpan: (
   *     session: LookupSessionRef,
   *     userId: number,
   *     rangeDays: number,
   *     abortKey: string
   *   ) => Promise<{ attentions: LookupUnknownRecord[], errorRes?: LookupUnknownRecord }>,
   *   fetchPreviousRecipesBundle: (
   *     session: LookupSessionRef,
   *     message: LookupUnknownRecord
   *   ) => Promise<{
   *     ok: boolean,
   *     idUsuario?: number,
   *     patientName?: string,
   *     rutRaw?: string,
   *     recipes?: unknown[],
   *     allDrugs?: Array<{ suspendido?: boolean, [key: string]: unknown }>,
   *     code?: string,
   *     error?: string,
   *   }>,
   * }} deps
   */
  function createRayenLookupHandlers({
    contracts,
    rayenFetch,
    fetchReportPdf,
    resolveUserId,
    parseUsuarioApsRecord,
    resolveActivePatientIdentity,
    fetchPatientAttentionsSpan,
    fetchPreviousRecipesBundle,
  }) {
    const {
      ACTIONS,
      ERROR_CODES,
      extractUserIdFromRecord,
      normalizePreviousDiagnosesCatalog,
      formatActiveMedsBriefList,
      buildGestorDocumentoUrl,
    } = contracts;

    /** @type {Record<string, (session: LookupSessionRef, message: LookupUnknownRecord) => Promise<LookupUnknownRecord>>} */
    const handlers = {
      [ACTIONS.BATCH_RESOLVE_USER_IDS]: async (session, message) => {
        const items = Array.isArray(message.items) ? message.items : [];
        const uniqueCitas = Array.from(
          new Set(items.map((/** @type {unknown} */ it) => Number(asRec(it)?.idCita || 0)).filter((/** @type {number} */ n) => n > 0))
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
          for (const rawRow of rows) {
            const row = asRec(rawRow);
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
        /** @type {LookupFetchResult | null} */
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
        const allDrugs = Array.isArray(res.allDrugs) ? res.allDrugs : [];
        return {
          ok: true,
          idUsuario: res.idUsuario,
          patientName: res.patientName,
          rutRaw: res.rutRaw,
          text: formatActiveMedsBriefList(allDrugs),
          activeCount: allDrugs.filter((d) => !d.suspendido).length,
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
          Number(message.rangeDays || 730),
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
    return handlers;
  }

  const api = { createRayenLookupHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenLookupHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
