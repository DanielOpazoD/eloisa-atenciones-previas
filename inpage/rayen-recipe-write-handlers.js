/**
 * Auditable Rayen / Eloísa prescription renewal write handlers:
 *  - FETCH_RECIPE_RENEWAL_CONTEXT: node recipe types (`ObtenerTipoRecetaPorIdNodo`),
 *    open-attention recipes/diagnoses (`RecuperarAtencion`), and full prior recipes
 *    (`Farmacia/Receta/id=...;TraerPrescripciones=true`) with `TerminoVigencia`.
 *  - CREATE_RENEWED_RECIPE: fail-closed `POST Farmacia/Recetas/` strictly on the
 *    clinician's own open encounter after live formulary validation via
 *    `GET Abastecimiento/ArticuloValidado/<IdNodo>` and explicit confirmation.
 *  - DELETE_OPEN_RECIPE: `DELETE Farmacia/Receta/<Id>/0` strictly on own open encounter.
 *
 * Loaded after `inpage/rayen-write-handlers.js` and before `inpage/rayen-action-handlers.js`.
 */
((root) => {
  /** @param {Date} date */
  function formatWireDateTime(date) {
    const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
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

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   rayenFetch: (session: Record<string, unknown>, path: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>>,
   * }} deps
   */
  function createRayenRecipeWriteHandlers({ contracts, rayenFetch }) {
    const { ACTIONS, ERROR_CODES, extractEditableOpenAttention } = contracts;
    const writeInFlight = new Set();

    /**
     * @param {Record<string, unknown>} session
     * @param {{ attentionId?: unknown, idCita?: unknown }} ids
     */
    async function fetchLiveOpenAttention(session, { attentionId, idCita }) {
      const attId = Number(attentionId || 0);
      const citaId = Number(idCita || 0);
      if (!(attId > 0) && !(citaId > 0)) {
        return { ok: false, code: ERROR_CODES.ATTENTION_NOT_OPEN, error: "Atención abierta no identificada." };
      }
      /** @type {unknown} */
      let rawData = null;
      if (citaId > 0) {
        const byCita = await rayenFetch(
          session,
          `FichaClinica/Atencion/EsModificado=true;UsarEstado=true;Estado=1;IdCita=${encodeURIComponent(
            citaId
          )};EsPacientesCitados=true`,
          { method: "GET", timeoutMs: 15000 }
        );
        if (!byCita.ok && (byCita.code === ERROR_CODES.SESSION_EXPIRED || byCita.code === ERROR_CODES.ABORTED)) {
          return byCita;
        }
        if (byCita.ok && ((Array.isArray(byCita.data) && byCita.data.length > 0) || (byCita.data && !Array.isArray(byCita.data)))) {
          rawData = byCita.data;
        }
      }
      if (!rawData && attId > 0) {
        const byId = await rayenFetch(session, `FichaClinica/Atencion/Id=${encodeURIComponent(attId)}`, {
          method: "GET",
          timeoutMs: 15000,
        });
        if (!byId.ok) return byId;
        rawData = byId.data;
      }
      const extracted = extractEditableOpenAttention(rawData, session);
      if (!extracted.ok) return extracted;
      return { ok: true, record: extracted.record };
    }

    return {
      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RECIPE_RENEWAL_CONTEXT]: async (session, message) => {
        const nodeId = Number(session.nodeId || 0);
        const rawIds = Array.isArray(message.recipeIds) ? message.recipeIds : [];
        const uniqueIds = [...new Set(rawIds.map((x) => Number(x || 0)).filter((n) => n > 0))].slice(0, 8);

        const [typesRes, live] = await Promise.all([
          nodeId > 0
            ? rayenFetch(session, `Farmacia/ObtenerTipoRecetaPorIdNodo/${encodeURIComponent(nodeId)}`, {
                method: "GET",
                timeoutMs: 12000,
              })
            : Promise.resolve({ ok: false, data: [] }),
          fetchLiveOpenAttention(session, {
            attentionId: message.attentionId,
            idCita: message.idCita,
          }),
        ]);

        const recipeTypes = (
          Array.isArray(typesRes.ok ? typesRes.data : null) ? /** @type {unknown[]} */ (typesRes.data) : []
        )
          .map((t) => {
            const obj = asRecord(t);
            return obj && Number(obj.Id) > 0
              ? { id: Number(obj.Id), label: String(obj.Descripcion || "").trim() }
              : null;
          })
          .filter(Boolean);

        /** @type {Array<Record<string, unknown>>} */
        let openRecipes = [];
        /** @type {Array<{ id: number, label: string }>} */
        let openDiagnoses = [];
        const canEmit = Boolean(live.ok && live.record);
        if (canEmit && live.record) {
          const attId = Number((asRecord(live.record)?.id) || 0);
          const recRes = await rayenFetch(session, `FichaClinica/RecuperarAtencion/${encodeURIComponent(attId)}`, {
            method: "GET",
            timeoutMs: 15000,
          });
          const recData = asRecord(recRes.ok ? recRes.data : null) || {};
          for (const rawR of Array.isArray(recData.prescriptions) ? recData.prescriptions : []) {
            const r = asRecord(rawR);
            if (r && !r.EsBorrado) openRecipes.push(r);
          }
          for (const rawD of Array.isArray(recData.diagnosis) ? recData.diagnosis : []) {
            const obj = asRecord(rawD);
            const id = Number(obj?.IdDiagnostico ?? obj?.Id ?? 0);
            const label = String(obj?.DescripcionDiagnostico ?? obj?.Descripcion ?? "").trim();
            if (id > 0) openDiagnoses.push({ id, label });
          }
        }

        /** @type {Array<Record<string, unknown>>} */
        const previousRecipes = [];
        for (let i = 0; i < uniqueIds.length; i += 4) {
          const batch = uniqueIds.slice(i, i + 4);
          const results = await Promise.all(
            batch.map((rid) =>
              rayenFetch(
                session,
                `Farmacia/Receta/id=${encodeURIComponent(rid)};TraerPrescripciones=true;TraerAnexoReceta=true`,
                { method: "GET", timeoutMs: 12000 }
              )
            )
          );
          for (const res of results) {
            if (!res.ok) continue;
            const recWrap = asRecord(res.data);
            const list = Array.isArray(recWrap?.Resultado)
              ? recWrap.Resultado
              : Array.isArray(res.data)
                ? res.data
                : [];
            for (const rawR of list) {
              const obj = asRecord(rawR);
              if (obj && !obj.EsBorrado) previousRecipes.push(obj);
            }
          }
        }

        return {
          ok: true,
          canEmit,
          record: live.ok ? live.record : null,
          recipeTypes,
          openRecipes,
          openDiagnoses,
          previousRecipes,
        };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.CREATE_RENEWED_RECIPE]: async (session, message) => {
        if (message.confirmed !== true) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "La emisión de receta requiere confirmación explícita del profesional.",
          };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok || !live.record) return live;
        const rec = /** @type {Record<string, unknown>} */ (live.record);
        const attId = Number(rec.id || 0);
        const nodeId = Number(session.nodeId || rec.idNodo || 0);
        const items = Array.isArray(message.items) ? message.items : [];
        if (!items.length) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona al menos un fármaco para emitir la receta.",
          };
        }
        const idTipoReceta = Number(message.idTipoReceta || 0);
        if (!(idTipoReceta > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona un tipo de receta válido.",
          };
        }

        const lockKey = `recipe:post:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay una emisión de receta en curso para esta atención.",
          };
        }

        const esExterna = Boolean(message.esExterna);
        const periodicidad = !esExterna && Number(message.periodicidad) === 30 ? 30 : 1;
        const nowDate = new Date();
        const fechaGeneracion = formatWireDateTime(nowDate);
        const defaultDiagId = Number(message.defaultDiagnosticoId || 0);

        writeInFlight.add(lockKey);
        try {
          /** @type {Array<Record<string, unknown>>} */
          const wirePrescripciones = [];
          /** @type {string[]} */
          const missingArticles = [];
          let maxDurationDays = 1;

          for (const rawItem of items) {
            const it = asRecord(rawItem);
            if (!it) continue;
            const desc = String(it.descripcionArticulo || "").trim();
            const searchTerm = desc.split(/\s+/).slice(0, 2).join(" ").trim() || desc;
            const artRes = await rayenFetch(
              session,
              `Abastecimiento/ArticuloValidado/${encodeURIComponent(nodeId)}?paramsFiltro=NombreGenerico=${encodeURIComponent(
                searchTerm
              )};EsAlimento=2;EsFarmaco=1;EsInsumo=1;UsarBaseEstandar=2;TraerCaracteristicas=true;Activo=1;TraerCodigosArticulos=true;EsFarmaciaPopular=2;TraerProblemasDeSalud=true;TraerRestriccion=1;IdNodo=${encodeURIComponent(
                nodeId
              )}`,
              { method: "GET", timeoutMs: 12000 }
            );
            const candidates = Array.isArray(artRes.ok ? artRes.data : null)
              ? /** @type {unknown[]} */ (artRes.data).map(asRecord).filter(Boolean)
              : [];
            const wantId = Number(it.idArticulo || 0);
            const wantGenId = Number(it.idArticuloGenerico || 0);
            const matched =
              candidates.find((c) => wantId > 0 && Number(c?.id ?? c?.Id) === wantId) ||
              candidates.find((c) => wantGenId > 0 && Number(c?.idArticuloGenerico ?? c?.IdArticuloGenerico) === wantGenId) ||
              candidates.find((c) => String(c?.nombreGenerico ?? "").trim().toUpperCase() === desc.toUpperCase()) ||
              null;

            if (!matched || matched.activo === false) {
              missingArticles.push(desc || `Artículo #${wantId}`);
              continue;
            }

            const dosis = Math.max(0.25, Number(it.dosisUnitaria) || 1);
            const intervalo = Math.max(1, Number(it.intervalo) || 24);
            const uInt = Number(it.tipoUnidadIntervalo) === 4 ? 4 : 3;
            const duracion = Math.max(1, Math.round(Number(it.duracion) || 1));
            const uDur = [4, 5, 6].includes(Number(it.tipoUnidadDuracion)) ? Number(it.tipoUnidadDuracion) : 6;
            const dosesPerDay = uInt === 4 ? 1 / intervalo : 24 / intervalo;
            const durationDays = uDur === 6 ? duracion * 30 : uDur === 5 ? duracion * 7 : duracion;
            if (durationDays > maxDurationDays) maxDurationDays = durationDays;
            const total = Math.max(1, Math.ceil(dosis * dosesPerDay * durationDays));
            const perCycle = periodicidad === 30 ? Math.max(1, Math.min(total, Math.ceil(dosis * dosesPerDay * 30))) : 0;

            const artUnits = Array.isArray(matched.unidadesAdministracion) ? matched.unidadesAdministracion : [];
            const firstUnit = asRecord(artUnits[0]);
            const idUnidadAdmin = Number(it.idUnidadAdministracion || firstUnit?.id || firstUnit?.Id || 0);
            const artId = Number(matched.id ?? matched.Id ?? wantId);
            const artGenId = Number(matched.idArticuloGenerico ?? matched.IdArticuloGenerico ?? wantGenId);
            const diagId = Number(it.idDiagnostico || defaultDiagId || 0);
            const obs = String(it.observacion || "").trim();

            wirePrescripciones.push({
              ADespacharPorPeriodicidad: perCycle,
              Articulo: matched,
              CantidadPorPrescripcion: perCycle,
              IdUnidadAdministracion: idUnidadAdmin,
              FechaProximoDespacho: fechaGeneracion,
              DescripcionArticulo: String(matched.nombreGenerico || desc),
              TipoUnidadIntervalo: uInt,
              TipoUnidadDuracion: uDur,
              MotivoPrescripcion: "",
              TotalADespachar: total,
              SaldoPendiente: total,
              TotalRecetado: total,
              DosisUnitaria: dosis,
              IdDiagnostico: diagId > 0 ? String(diagId) : "",
              Observacion: obs,
              Descripcion: `${dosis} c/${intervalo}${uInt === 4 ? "d" : "h"} x ${duracion}${uDur === 6 ? "m" : uDur === 5 ? "sem" : "d"}${obs ? ` · ${obs}` : ""}`,
              IdArticulo: artId,
              IdArticuloGenerico: artGenId,
              Intervalo: intervalo,
              Duracion: duracion,
              EsNuevo: true,
            });
          }

          if (missingArticles.length > 0 || !wirePrescripciones.length) {
            return {
              ok: false,
              code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
              error: `No se pudo validar en el vademécum activo del establecimiento: ${missingArticles.join(", ")}. Emite esos fármacos desde el formulario de Eloísa.`,
            };
          }

          const endDate = new Date(nowDate.getTime());
          endDate.setDate(endDate.getDate() + maxDurationDays);
          const payload = [
            {
              NombreFuncionarioPrestador: String(session.doctorName || ""),
              RutFuncionarioPrestador: String(message.doctorRut || ""),
              IdFuncionarioPrestador: Number(rec.idFuncionarioPrestador || session.fnpId || 0),
              IdFuncionarRegistrador: Number(session.fnpId || rec.idFuncionarioRegistrador || 0),
              IdInstitucionPrevisional: Number(rec.idInstitucionPrevisional || 1),
              EtapaReceta: "",
              FechaProximoDespacho: fechaGeneracion,
              NumeroIdentificacion: "",
              NombreUsuarioAps: String(message.patientName || ""),
              FechaGeneracion: fechaGeneracion,
              TerminoVigencia: formatWireDateTime(endDate),
              RutResponsable: "",
              RutUsuarioAps: String(message.patientRut || ""),
              IdTipoReceta: String(idTipoReceta),
              Periodicidad: periodicidad,
              IdUsuarioAps: Number(rec.idUsuarioAps || 0),
              EdadUsuario: String(rec.edadUsuarioAps || ""),
              IdAtencion: attId,
              FechaCita: String(rec.fechaYHoraInicio || fechaGeneracion),
              EsExterna: esExterna,
              IdCita: Number(rec.idCita || 0),
              IdNodo: nodeId,
              Estado: 1,
              Prescripciones: wirePrescripciones,
              EsNuevo: true,
              EsBorrado: false,
              FolioRecetaCheque: "",
            },
          ];

          const res = await rayenFetch(session, "Farmacia/Recetas/", {
            method: "POST",
            body: payload,
            timeoutMs: 25000,
          });
          if (!res.ok) return res;
          const created = firstRecord(res.data);
          return {
            ok: true,
            recipeId: Number(created?.Id || 0),
            recipe: created,
          };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.DELETE_OPEN_RECIPE]: async (session, message) => {
        const recetaId = Number(message.recetaId || 0);
        if (!(recetaId > 0)) {
          return { ok: false, code: ERROR_CODES.INVALID_WRITE_PAYLOAD, error: "ID de receta inválido." };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;
        const lockKey = `recipe:del:${recetaId}`;
        if (writeInFlight.has(lockKey)) {
          return { ok: false, code: ERROR_CODES.WRITE_IN_FLIGHT, error: "Eliminación de receta en curso." };
        }
        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(
            session,
            `Farmacia/Receta/${encodeURIComponent(recetaId)}/0`,
            { method: "DELETE", timeoutMs: 20000 }
          );
          if (!res.ok) return res;
          return { ok: true, deletedId: recetaId };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },
    };
  }

  const api = { createRayenRecipeWriteHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenRecipeWriteHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
