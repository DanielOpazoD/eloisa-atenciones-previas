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
   * Read-only lookup of public non-PHI Rayen static catalogs (`especialidad`, `motivo_interconsulta`)
   * cached by Eloísa in same-origin IndexedDB (`_pouch_rayen2020-rxdb-*`). Never touches PHI stores.
   * @param {RegExp} dbNamePattern
   * @param {(doc: Record<string, unknown>) => Record<string, unknown> | null} projectRow
   * @returns {Promise<Record<string, unknown>[]>}
   */
  async function readRayenCatalogFromIdb(dbNamePattern, projectRow) {
    const idb = typeof indexedDB !== "undefined" ? indexedDB : null;
    if (!idb || typeof idb.databases !== "function") return [];
    try {
      const dbs = await Promise.race([
        idb.databases(),
        new Promise((resolve) => setTimeout(() => resolve([]), 900)),
      ]);
      if (!Array.isArray(dbs)) return [];
      const match = dbs.find((d) => typeof d?.name === "string" && dbNamePattern.test(d.name));
      if (!match || !match.name) return [];
      const dbName = match.name;
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (/** @type {Record<string, unknown>[]} */ rows) => {
          if (settled) return;
          settled = true;
          resolve(rows);
        };
        const timer = setTimeout(() => finish([]), 1200);
        try {
          const req = idb.open(dbName);
          req.onerror = () => {
            clearTimeout(timer);
            finish([]);
          };
          req.onsuccess = () => {
            const db = req.result;
            try {
              const storeNames = Array.from(db.objectStoreNames || []);
              const targetStore =
                storeNames.find((s) => /by-sequence|document-store|docs/i.test(s)) || storeNames[0];
              if (!targetStore) {
                db.close();
                clearTimeout(timer);
                finish([]);
                return;
              }
              const tx = db.transaction(targetStore, "readonly");
              const getAll = tx.objectStore(targetStore).getAll();
              getAll.onsuccess = () => {
                const raw = Array.isArray(getAll.result) ? getAll.result : [];
                /** @type {Record<string, unknown>[]} */
                const out = [];
                for (const item of raw) {
                  const rec = asRecord(item);
                  if (!rec) continue;
                  const projected = projectRow(rec);
                  if (projected) out.push(projected);
                }
                db.close();
                clearTimeout(timer);
                finish(out);
              };
              getAll.onerror = () => {
                db.close();
                clearTimeout(timer);
                finish([]);
              };
            } catch {
              try {
                db.close();
              } catch {}
              clearTimeout(timer);
              finish([]);
            }
          };
        } catch {
          clearTimeout(timer);
          finish([]);
        }
      });
    } catch {
      return [];
    }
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

    const oapHandlersModule = /** @type {{ createRayenOapHandlers: (deps: Record<string, unknown>) => Record<string, (session: Record<string, unknown>, message: Record<string, unknown>) => Promise<Record<string, unknown>>> } | null} */ (
      root.EloisaRayenOapHandlers ||
      (typeof require === "function" ? require("./rayen-oap-handlers.js") : null)
    );
    const activityHandlersModule = /** @type {{ createRayenActivityHandlers: (deps: Record<string, unknown>) => Record<string, (session: Record<string, unknown>, message: Record<string, unknown>) => Promise<Record<string, unknown>>> } | null} */ (
      root.EloisaRayenActivityHandlers ||
      (typeof require === "function" ? require("./rayen-activity-handlers.js") : null)
    );

    return {
      ...(oapHandlersModule
        ? oapHandlersModule.createRayenOapHandlers({
            contracts,
            rayenFetch,
            fetchLiveOpenAttention,
            fetchRecuperarAtencion,
            writeInFlight,
            isConflictResponse,
          })
        : {}),
      ...(activityHandlersModule
        ? activityHandlersModule.createRayenActivityHandlers({
            contracts,
            rayenFetch,
            fetchLiveOpenAttention,
            fetchRecuperarAtencion,
            writeInFlight,
            isConflictResponse,
            formatWireDateTime,
          })
        : {}),

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_SIC_CONTEXT]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;
        const rec = live.record;
        const attId = Number(rec.id || message.attentionId || 0);
        const nodeId = Number(session.nodeId || rec.idNodo || 0);
        if (!(attId > 0) || !(nodeId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos del establecimiento o atención abierta para cargar SIC.",
          };
        }

        const [recup, sicOriginRes, originCodesRes, idbSpecs, idbMotivos, restSpecsRes, restMotivosRes] =
          await Promise.all([
            fetchRecuperarAtencion(session, attId),
            rayenFetch(
              session,
              `ReferenciaYContrarreferencia/EspecialidadSICEstablecimientoOrigen/IdNodoOrigen=${encodeURIComponent(nodeId)}`,
              { method: "GET", timeoutMs: 15000 }
            ),
            rayenFetch(
              session,
              `ReferenciaYContrarreferencia/CodigosEspecialidadOrigen/IDNODOORIGEN=${encodeURIComponent(nodeId)}`,
              { method: "GET", timeoutMs: 12000 }
            ),
            readRayenCatalogFromIdb(/rayen.*especialidad/i, (doc) => {
              const id = Number(doc.id ?? doc.Id ?? doc._id ?? 0);
              const nombre = String(doc.nombre ?? doc.Nombre ?? "").trim();
              if (!(id > 0) || !nombre) return null;
              return {
                id: Math.trunc(id),
                nombre,
                codigoDeis: String(doc.codigoDeis ?? doc.CodigoDeis ?? doc.CodigoDEIS ?? "").trim(),
              };
            }),
            readRayenCatalogFromIdb(/rayen.*motivo.*interconsulta/i, (doc) => {
              const id = Number(doc.id ?? doc.Id ?? doc._id ?? 0);
              const descripcion = String(doc.descripcion ?? doc.Descripcion ?? doc.nombre ?? "").trim();
              if (!(id > 0) || !descripcion) return null;
              return { id: Math.trunc(id), descripcion };
            }),
            rayenFetch(session, "General/Especialidad", { method: "GET", timeoutMs: 8000 }).catch(
              () => ({ ok: false, data: null })
            ),
            rayenFetch(session, "ReferenciaYContrarreferencia/MotivoInterconsulta", {
              method: "GET",
              timeoutMs: 8000,
            }).catch(() => ({ ok: false, data: null })),
          ]);

        if (!recup.ok && recup.res?.code === ERROR_CODES.SESSION_EXPIRED) return recup.res;
        if (!sicOriginRes.ok && sicOriginRes.code === ERROR_CODES.SESSION_EXPIRED) return sicOriginRes;
        if (!sicOriginRes.ok) {
          return {
            ok: false,
            code: sicOriginRes.code || ERROR_CODES.API_ERROR,
            error: sicOriginRes.error || "No se pudo cargar las especialidades SIC del establecimiento.",
          };
        }

        const originCodes = originCodesRes.ok && Array.isArray(originCodesRes.data) ? originCodesRes.data : [];
        const restSpecs = restSpecsRes.ok && Array.isArray(restSpecsRes.data) ? restSpecsRes.data : [];
        const restMotivos =
          restMotivosRes.ok && Array.isArray(restMotivosRes.data) ? restMotivosRes.data : [];
        const d = recup.data || {};
        const diagnoses = Array.isArray(d.diagnosis) ? d.diagnosis : [];
        const existingSics = Array.isArray(d.interconsultation) ? d.interconsultation : [];

        return {
          ok: true,
          record: rec,
          diagnoses,
          existingSics,
          sicSpecialtiesOrigin: Array.isArray(sicOriginRes.data) ? sicOriginRes.data : [],
          originSpecialties: originCodes,
          specialtyCatalog: [...idbSpecs, ...restSpecs, ...originCodes],
          motivosCatalog: [...idbMotivos, ...restMotivos],
          codigoDeisOrigen: String(session.codigoDeis || "").trim(),
        };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_SIC_DESTINATIONS]: async (session, message) => {
        const idEspecialidadSic = Number(message.idEspecialidadSic || 0);
        const idUsuario = Number(message.idUsuario || 0);
        const idDiag = Number(message.idDiagnostico || 0);
        const idProblemaSalud = Number(message.idProblemaSalud || 0) || 0;
        const esGes = Boolean(message.esGes);
        if (!(idEspecialidadSic > 0) || !(idUsuario > 0) || !(idDiag > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona especialidad y diagnóstico principal para consultar destinos SSMO.",
          };
        }
        const path =
          `ReferenciaYContrarreferencia/DestinoSICEstablecimiento/` +
          `IDESPECIALIDADSIC=${encodeURIComponent(Math.trunc(idEspecialidadSic))};` +
          `IDUSP=${encodeURIComponent(Math.trunc(idUsuario))};` +
          `IDDIAG=${encodeURIComponent(Math.trunc(idDiag))};` +
          `IDPROBLEMASALUD=${encodeURIComponent(esGes ? Math.trunc(idProblemaSalud) : 0)};` +
          `ESGES=${esGes ? "true" : "false"}`;
        const res = await rayenFetch(session, path, { method: "GET", timeoutMs: 15000 });
        if (!res.ok) return res;
        return { ok: true, destinations: Array.isArray(res.data) ? res.data : [] };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.CREATE_SIC]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const wireBody = Array.isArray(message.payload) ? message.payload : null;
        if (!(attId > 0) || !wireBody || wireBody.length !== 1 || !asRecord(wireBody[0])) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos válidos para emitir la interconsulta.",
          };
        }
        const lockKey = `sic:create:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay una interconsulta enviándose para esta atención.",
          };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: attId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(session, "ReferenciaYContrarreferencia/SolicitudInterconsulta", {
            method: "POST",
            body: wireBody,
            timeoutMs: 20000,
          });
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            if (isConflictResponse(res)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error: "La atención cambió en Eloísa. Recarga antes de emitir la interconsulta.",
              };
            }
            return res;
          }
          const created = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data);
          return { ok: true, sic: created || wireBody[0] };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.DELETE_SIC]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const sicId = Number(message.sicId || 0);
        if (!(attId > 0) || !(sicId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta el identificador de la interconsulta a eliminar.",
          };
        }
        const lockKey = `sic:delete:${sicId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya se está eliminando esta interconsulta.",
          };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: attId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `ReferenciaYContrarreferencia/SolicitudInterconsulta/${encodeURIComponent(Math.trunc(sicId))}`,
            { method: "DELETE", body: {}, timeoutMs: 20000 }
          );
          if (!res.ok) return res;
          return { ok: true, deletedId: Math.trunc(sicId) };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /**
       * Fetches the active hospital drug formulary ("Arsenal Farmacológico") for the clinician's
       * node via `Abastecimiento/ArticuloValidado/<nodeId>`. Tries a single unfiltered query first
       * and falls back to polite A-Z + 0-9 prefix sweeps if Rayen requires a non-empty filter.
       * @param {Record<string, unknown>} session
       */
      [ACTIONS.FETCH_DRUG_ARSENAL]: async (session) => {
        const nodeId = Number(session.nodeId || 0);
        if (!(nodeId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Inicia sesión en Eloísa para consultar el arsenal del establecimiento.",
          };
        }
        /** @param {string} q */
        const buildPath = (q) =>
          `Abastecimiento/ArticuloValidado/${encodeURIComponent(Math.trunc(nodeId))}?paramsFiltro=` +
          `NombreGenerico=${encodeURIComponent(q)};EsAlimento=2;EsFarmaco=1;EsInsumo=1;UsarBaseEstandar=2;` +
          `TraerCaracteristicas=true;Activo=1;TraerCodigosArticulos=true;EsFarmaciaPopular=2;` +
          `TraerProblemasDeSalud=true;TraerRestriccion=1;IdNodo=${encodeURIComponent(Math.trunc(nodeId))}`;

        /** @type {Map<number, Record<string, unknown>>} */
        const byId = new Map();
        /** @param {unknown} raw */
        const ingest = (raw) => {
          if (!Array.isArray(raw)) return;
          for (const item of raw) {
            const rec = asRecord(item);
            if (!rec || rec.EsBorrado === true || rec.Activo === false) continue;
            const id = Number(rec.Id ?? rec.id ?? 0);
            if (id > 0 && !byId.has(Math.trunc(id))) byId.set(Math.trunc(id), rec);
          }
        };

        /** @param {readonly string[]} queries */
        const sweepQueries = async (queries) => {
          for (let i = 0; i < queries.length; i += 4) {
            const batch = queries.slice(i, i + 4);
            const results = await Promise.all(
              batch.map((q) =>
                rayenFetch(session, buildPath(q), { method: "GET", timeoutMs: 18000 }).catch(
                  () => ({ ok: false, code: ERROR_CODES.API_ERROR, data: null })
                )
              )
            );
            for (const r of results) {
              if (!r.ok && r.code === ERROR_CODES.SESSION_EXPIRED) return r;
              if (r.ok) ingest(r.data);
            }
          }
          return null;
        };

        const fullRes = await rayenFetch(session, buildPath(""), { method: "GET", timeoutMs: 25000 });
        if (!fullRes.ok && fullRes.code === ERROR_CODES.SESSION_EXPIRED) return fullRes;
        if (fullRes.ok) ingest(fullRes.data);

        let mode = "full";
        if (byId.size < 40) {
          mode = "alphabet";
          const authErr = await sweepQueries("ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""));
          if (authErr) return authErr;
        }
        if (byId.size < 40) {
          mode = "tokens";
          const authErr = await sweepQueries([
            "mg", "ml", "mcg", "ui", "%", "comp", "cap", "sol", "susp", "crema",
            "gotas", "amp", "jar", "inh", "ung", "gel", "sup", "parche", "colir",
            "iny", "polvo", "sobre", "sodio", "clor",
          ]);
          if (authErr) return authErr;
        }

        return {
          ok: true,
          nodeId: Math.trunc(nodeId),
          mode,
          totalCount: byId.size,
          items: [...byId.values()],
        };
      },
    };
  }

  const api = { createRayenClinicalOrdersHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenClinicalOrdersHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
