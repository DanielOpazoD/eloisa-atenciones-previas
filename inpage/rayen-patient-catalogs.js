/**
 * Scheduled appointments enrichment, active-patient identity resolution (including
 * fail-closed name matching), multi-month patient span fetching, and previous-recipes
 * catalog bundling extracted from `inpage/rayen-action-handlers.js`.
 * Classic MV3 IIFE + CommonJS export (zero ES import/export, zero explicit `any`).
 */
((root) => {
  /**
   * @typedef {Record<string, unknown>} UnknownRecord
   * @typedef {{
   *   nodeId: number,
   *   fnpId: number,
   * }} RayenSessionRef
   * @typedef {{
   *   ok: boolean,
   *   code?: string,
   *   status?: number,
   *   error?: string,
   *   data?: unknown,
   *   attentions?: unknown[],
   * }} RayenFetchResult
   * @typedef {{
   *   idUsuario: number,
   *   rutRaw: string,
   *   patientName: string,
   * }} ResolvedPatientCandidate
   */

  /**
   * Same name, word by word: the shorter name starts the longer one
   * ("juan perez" ~ "juan perez soto"; never "juan" ~ "juana soto").
   * @param {string} a
   * @param {string} b
   */
  function namesStartAlike(a, b) {
    const wa = a.split(/\s+/).filter(Boolean);
    const wb = b.split(/\s+/).filter(Boolean);
    const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
    return short.length > 0 && short.every((word, i) => long[i] === word);
  }

  /**
   * One person or nobody: a name that fits two different people resolves no one.
   * @param {ResolvedPatientCandidate[]} candidates
   * @returns {ResolvedPatientCandidate | null}
   */
  function onlyPerson(candidates) {
    /** @type {Map<string, ResolvedPatientCandidate>} */
    const people = new Map();
    for (const c of candidates) people.set(c.rutRaw || `id:${c.idUsuario}`, c);
    return people.size === 1 ? [...people.values()][0] : null;
  }

  /** @param {unknown} v */
  function asRec(v) {
    return v && typeof v === "object" ? /** @type {UnknownRecord} */ (v) : null;
  }

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   rayenFetch: (session: RayenSessionRef, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   *   fetchSilentRayenGet: (session: RayenSessionRef, path: string, timeoutMs?: number) => Promise<unknown>,
   *   fetchChunkedHistorial: (session: RayenSessionRef, params: UnknownRecord) => Promise<RayenFetchResult>,
   *   fetchSinglePatientFullHistory: (
   *     session: RayenSessionRef,
   *     userId: number,
   *     fromDate: string,
   *     toDate: string,
   *     timeoutMs?: number
   *   ) => Promise<RayenFetchResult>,
   *   parseUsuarioApsRecord: (raw: unknown, fallbackRutRaw?: string) => ({ idUsuario: number, rutRaw: string, patientName: string } | null),
   *   domReader: {
   *     normalizeColHeader: (raw: string) => string,
   *     readActivePatientFromDom: () => ({ rutRaw?: string, name?: string } | null),
   *   },
   * }} deps
   */
  function createRayenPatientCatalogs({
    contracts,
    rayenFetch,
    fetchSilentRayenGet,
    fetchChunkedHistorial,
    fetchSinglePatientFullHistory,
    parseUsuarioApsRecord,
    domReader,
  }) {
    const {
      ERROR_CODES,
      extractUserIdFromRecord,
      buildScheduledAppointmentsWindow,
      serializeReportParams,
      formatRayenDateParam,
      normalizePreviousRecipesCatalog,
    } = contracts;

    const { normalizeColHeader, readActivePatientFromDom } = domReader;

    /**
     * Fetches scheduled appointments (`Pacientes citados`) via Eloísa's official
     * `Citas/ListaPacientesCitados` endpoint (fail-soft: never breaks `HistorialAtencion`).
     * With `strict`, a failed request resolves `null` so the caller can tell "no
     * appointments" from "could not ask".
     * @param {RayenSessionRef} session
     * @param {{ fromDate: string, toDate: string }} range
     * @param {{ strict?: boolean }} [opts]
     */
    async function fetchScheduledAppointments(
      session,
      { fromDate, toDate },
      { strict = false } = {}
    ) {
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
            .map((rawItem) => {
              const item = asRec(rawItem);
              const user = asRec(item?.UsuarioAps || item?.usuarioAps);
              const uid = Number(
                user?.Id ?? user?.id ?? item?.IdUsuarioAps ?? item?.idUsuarioAps ?? 0
              );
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
        /** @type {Map<number, UnknownRecord>} */
        const usersById = new Map();
        for (let i = 0; i < missingUserIds.length; i += 30) {
          const chunk = missingUserIds.slice(i, i + 30);
          const users = await fetchSilentRayenGet(
            session,
            `inscripcion/usuarioAps/ids=${encodeURIComponent(chunk.join(","))};TraerTutor=true`,
            10000
          );
          if (Array.isArray(users)) {
            for (const rawUser of users) {
              const u = asRec(rawUser);
              const uid = Number(u?.Id ?? u?.id ?? 0);
              if (uid > 0 && u) usersById.set(uid, u);
            }
          }
        }
        if (usersById.size > 0) {
          return data.map((rawItem) => {
            const item = asRec(rawItem);
            if (!item) return rawItem;
            const user = asRec(item.UsuarioAps || item.usuarioAps);
            const uid = Number(
              user?.Id ?? user?.id ?? item.IdUsuarioAps ?? item.idUsuarioAps ?? 0
            );
            const enrichedUser = uid > 0 ? usersById.get(uid) : null;
            if (!enrichedUser) return rawItem;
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
     * Last resort when the page shows a name but no RUN: today's appointments,
     * then the clinician's last 30 days. Fails closed (null) when no one or more
     * than one person fits, so the copier asks for the RUN instead of guessing.
     * @param {RayenSessionRef} session
     * @param {string} rawName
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

      /** @type {ResolvedPatientCandidate[]} */
      const fromToday = [];
      for (const rawItem of Array.isArray(scheduled) ? scheduled : []) {
        const item = asRec(rawItem);
        const user = asRec(item?.UsuarioAps || item?.usuarioAps) || {};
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
      /** @type {ResolvedPatientCandidate[]} */
      const fromRecent = [];
      if (recent.ok && Array.isArray(recent.attentions)) {
        for (const rawAtt of recent.attentions) {
          const att = asRec(rawAtt);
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

    /**
     * @param {RayenSessionRef} session
     * @param {UnknownRecord} [message]
     */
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
            if (lookup.code === ERROR_CODES.SESSION_EXPIRED) {
              return { idUsuario: 0, rutRaw, patientName, errorRes: lookup };
            }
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

    /**
     * @param {RayenSessionRef} session
     * @param {number} idUsuario
     * @param {number} rangeDays
     * @param {string} abortKey
     * @returns {Promise<{ errorRes: RayenFetchResult | null, attentions: unknown[] }>}
     */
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

    /**
     * @param {RayenSessionRef} session
     * @param {UnknownRecord} [message]
     */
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
        fetchPatientAttentionsSpan(
          session,
          numericUserId,
          Number(message.rangeDays) || 540,
          "prevRecipesHistory"
        ),
      ]);

      if (spanRes.errorRes) return spanRes.errorRes;
      const rawAttentions = spanRes.attentions;

      const firstAtt = asRec(rawAttentions[0]);
      if (!patientName && firstAtt) {
        patientName = String(firstAtt.NombreCompleto || firstAtt.NombrePaciente || "").trim();
      }
      if (!rutRaw && firstAtt) {
        rutRaw = String(firstAtt.RutPaciente || "")
          .replace(/[^0-9kK]/g, "")
          .toUpperCase();
      }

      /** @type {Map<number, number>} */
      const recipeTsById = new Map();
      /** @param {unknown} rid @param {unknown} rawDate */
      const recordRecipeId = (rid, rawDate) => {
        const idNum = Number(rid || 0);
        if (!(idNum > 0)) return;
        const dateNum = Number(String(rawDate || "").replace(/[^0-9]/g, "").slice(0, 14) || 0);
        const prev = recipeTsById.get(idNum) || 0;
        if (dateNum >= prev) recipeTsById.set(idNum, dateNum);
      };

      for (const rawFarmaco of Array.isArray(farmacosEnUso) ? farmacosEnUso : []) {
        const f = asRec(rawFarmaco);
        recordRecipeId(f?.IdReceta, f?.FechaReceta);
      }
      for (const rawAtt of rawAttentions) {
        const att = asRec(rawAtt);
        const attDate = att?.Fecha || att?.FechaAtencion || "";
        for (const rawRec of Array.isArray(att?.Recetas) ? att.Recetas : []) {
          const r = asRec(rawRec);
          recordRecipeId(r?.Id ?? r?.IdReceta, r?.FechaGeneracion || attDate);
        }
        for (const rawPresc of Array.isArray(att?.Prescripciones) ? att.Prescripciones : []) {
          const p = asRec(rawPresc);
          const pRec = asRec(p?.Receta);
          recordRecipeId(p?.IdReceta ?? pRec?.Id, pRec?.FechaGeneracion || attDate);
        }
      }

      const recipeIds = [...recipeTsById.entries()]
        .sort((a, b) => b[1] - a[1] || b[0] - a[0])
        .map(([id]) => id)
        .slice(0, 12);

      /** @type {UnknownRecord[]} */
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
          const itemRec = asRec(item);
          const list = Array.isArray(itemRec?.Resultado)
            ? itemRec.Resultado
            : Array.isArray(item)
              ? item
              : [];
          for (const rec of list) {
            const obj = asRec(rec);
            if (obj) rawRecetas.push(obj);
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

    return {
      fetchScheduledAppointments,
      resolvePatientFromName,
      resolveActivePatientIdentity,
      fetchPatientAttentionsSpan,
      fetchPreviousRecipesBundle,
    };
  }

  const api = { createRayenPatientCatalogs };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenPatientCatalogs = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
