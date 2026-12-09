// @ts-check
/**
 * Rayen direct Internal Lab Orders & Diagnostic Procedures / Endoscopy (EDA) / Imaging (OAP) handlers.
 *
 * Strictly restricted to the clinician's own open encounter (`Estado === 1`) with
 * single-flight write locking and HTTP 409 conflict checks. Loaded before
 * `inpage/rayen-clinical-orders-handlers.js` and composed seamlessly into it.
 */
((root) => {
  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @param {number} daysBack */
  function buildHistoryWindow(daysBack) {
    const now = new Date();
    const start = new Date(now.getTime() - daysBack * 86400000);
    const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
    const fmt = (/** @type {Date} */ d, /** @type {string} */ hhmmss) =>
      `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${hhmmss}`;
    return {
      from: fmt(start, "000000"),
      to: fmt(now, "235900"),
    };
  }

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   rayenFetch: (session: Record<string, unknown>, path: string, options?: Record<string, unknown>) => Promise<{ ok: boolean, code?: string, status?: number, error?: string, data?: unknown }>,
   *   fetchLiveOpenAttention: (session: Record<string, unknown>, ids: { attentionId?: unknown, idCita?: unknown }) => Promise<{ ok: true, record: Record<string, unknown>, raw: unknown } | { ok: false, code?: string, status?: number, error?: string }>,
   *   fetchRecuperarAtencion: (session: Record<string, unknown>, attId: number) => Promise<{ ok: boolean, res?: { ok: boolean, code?: string, error?: string }, data: Record<string, unknown> | null }>,
   *   writeInFlight: Set<string>,
   *   isConflictResponse: (res: { status?: number, error?: string } | null | undefined) => boolean,
   * }} deps
   */
  function createRayenOapHandlers({
    contracts,
    rayenFetch,
    fetchLiveOpenAttention,
    fetchRecuperarAtencion,
    writeInFlight,
    isConflictResponse,
  }) {
    const { ACTIONS, ERROR_CODES } = contracts;

    return {
      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RAYEN_LAB_CONTEXT]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;
        const rec = live.record;
        const attId = Number(rec.id || message.attentionId || 0);
        const nodeId = Number(session.nodeId || rec.idNodo || 0);
        const userId = Number(rec.idUsuarioAps || message.idUsuario || 0);
        if (!(attId > 0) || !(nodeId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos de atención o establecimiento para laboratorio interno.",
          };
        }
        const win = buildHistoryWindow(90);
        const [recup, groupsRes, histRes] = await Promise.all([
          fetchRecuperarAtencion(session, attId),
          rayenFetch(
            session,
            `Laboratorio/GrupoExamenLaboratorio/IdNodo=${encodeURIComponent(Math.trunc(nodeId))}`,
            { method: "GET", timeoutMs: 15000 }
          ),
          userId > 0
            ? rayenFetch(
                session,
                `Laboratorio/HistorialExamenesDeLaboratorio/IdUsuarioAps=${encodeURIComponent(Math.trunc(userId))};TraerValoresCampo=false;FechaDesde=${encodeURIComponent(win.from)};FechaHasta=${encodeURIComponent(win.to)};EsExterna=true;AlertaExamenes=true`,
                { method: "GET", timeoutMs: 12000 }
              ).catch(() => ({ ok: false, data: [] }))
            : Promise.resolve({ ok: true, data: [] }),
        ]);
        if (!recup.ok && recup.res?.code === ERROR_CODES.SESSION_EXPIRED) return recup.res;
        if (!groupsRes.ok && groupsRes.code === ERROR_CODES.SESSION_EXPIRED) return groupsRes;
        if (!groupsRes.ok) {
          return {
            ok: false,
            code: groupsRes.code || ERROR_CODES.API_ERROR,
            error: groupsRes.error || "No se pudo cargar grupos de exámenes de laboratorio.",
          };
        }
        const d = recup.data || {};
        return {
          ok: true,
          record: rec,
          diagnoses: Array.isArray(d.diagnosis) ? d.diagnosis : [],
          existingLabOrders: Array.isArray(d.laboratory) ? d.laboratory : [],
          groups: Array.isArray(groupsRes.data) ? groupsRes.data : [],
          history: histRes.ok && Array.isArray(histRes.data) ? histRes.data : [],
        };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RAYEN_LAB_GROUP_EXAMS]: async (session, message) => {
        const groupId = Number(message.groupId || 0);
        if (!(groupId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona un grupo de exámenes válido.",
          };
        }
        const res = await rayenFetch(
          session,
          `Laboratorio/PruebaDiagnostica/${encodeURIComponent(Math.trunc(groupId))}`,
          { method: "GET", timeoutMs: 15000 }
        );
        if (!res.ok) return res;
        return { ok: true, exams: Array.isArray(res.data) ? res.data : [] };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.CREATE_RAYEN_LAB_ORDER]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const wireBody = Array.isArray(message.payload) ? message.payload : null;
        if (!(attId > 0) || !wireBody || wireBody.length !== 1 || !asRecord(wireBody[0])) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan exámenes o diagnósticos válidos para emitir la orden de laboratorio.",
          };
        }
        const lockKey = `lab:create:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay una orden de laboratorio enviándose para esta atención.",
          };
        }
        const live = await fetchLiveOpenAttention(session, {
          attentionId: attId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;

        writeInFlight.add(lockKey);
        try {
          const res = await rayenFetch(session, "Laboratorio/OrdenAtencionLaboratorio", {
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
                error: "La atención cambió en Eloísa. Recarga antes de emitir la orden.",
              };
            }
            return res;
          }
          const created = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data);
          return { ok: true, order: created || wireBody[0] };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.DELETE_RAYEN_LAB_ORDER]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const orderId = Number(message.orderId || 0);
        if (!(attId > 0) || !(orderId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta el identificador de la orden de laboratorio a eliminar.",
          };
        }
        const lockKey = `lab:delete:${orderId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya se está eliminando esta orden de laboratorio.",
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
            `Laboratorio/OrdenAtencionLaboratorio/${encodeURIComponent(Math.trunc(orderId))}`,
            { method: "DELETE", body: {}, timeoutMs: 20000 }
          );
          if (!res.ok) return res;
          return { ok: true, deletedId: Math.trunc(orderId) };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RAYEN_OAP_CONTEXT]: async (session, message) => {
        const live = await fetchLiveOpenAttention(session, {
          attentionId: message.attentionId,
          idCita: message.idCita,
        });
        if (!live.ok) return live;
        const rec = live.record;
        const attId = Number(rec.id || message.attentionId || 0);
        const nodeId = Number(session.nodeId || rec.idNodo || 0);
        const userId = Number(rec.idUsuarioAps || message.idUsuario || 0);
        if (!(attId > 0) || !(nodeId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos de atención o establecimiento para procedimientos/imágenes.",
          };
        }
        const win = buildHistoryWindow(180);
        const [recup, testTypesRes, secImgRes, secProcRes, histImgRes, histPdiRes] = await Promise.all([
          fetchRecuperarAtencion(session, attId),
          rayenFetch(session, "ReferenciaYContrarreferencia/TipoPrueba", {
            method: "GET",
            timeoutMs: 12000,
          }).catch(() => ({ ok: false, data: [] })),
          rayenFetch(session, "ReferenciaYContrarreferencia/SeccionProcedimientoDiagnostico/2", {
            method: "GET",
            timeoutMs: 12000,
          }).catch(() => ({ ok: false, data: [] })),
          rayenFetch(session, "ReferenciaYContrarreferencia/SeccionProcedimientoDiagnostico/6", {
            method: "GET",
            timeoutMs: 12000,
          }).catch(() => ({ ok: false, data: [] })),
          userId > 0
            ? rayenFetch(
                session,
                `ReferenciaYContrarreferencia/HistorialOrdenesImagenologia/IdUsuarioAps=${encodeURIComponent(Math.trunc(userId))};FechaDesde=${encodeURIComponent(win.from)};FechaHasta=${encodeURIComponent(win.to)}`,
                { method: "GET", timeoutMs: 12000 }
              ).catch(() => ({ ok: false, data: [] }))
            : Promise.resolve({ ok: true, data: [] }),
          userId > 0
            ? rayenFetch(
                session,
                `ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnosticaPDI/IdUsuarioAps=${encodeURIComponent(Math.trunc(userId))}`,
                { method: "GET", timeoutMs: 12000 }
              ).catch(() => ({ ok: false, data: [] }))
            : Promise.resolve({ ok: true, data: [] }),
        ]);
        if (!recup.ok && recup.res?.code === ERROR_CODES.SESSION_EXPIRED) return recup.res;
        const d = recup.data || {};
        const secImg = secImgRes.ok && Array.isArray(secImgRes.data) ? secImgRes.data : [];
        const secProc = secProcRes.ok && Array.isArray(secProcRes.data) ? secProcRes.data : [];
        const histImg = histImgRes.ok && Array.isArray(histImgRes.data) ? histImgRes.data : [];
        const histPdi = histPdiRes.ok && Array.isArray(histPdiRes.data) ? histPdiRes.data : [];
        return {
          ok: true,
          record: rec,
          diagnoses: Array.isArray(d.diagnosis) ? d.diagnosis : [],
          existingOapOrders: Array.isArray(d.examOrders) ? d.examOrders : [],
          testTypes: testTypesRes.ok && Array.isArray(testTypesRes.data) ? testTypesRes.data : [],
          sections: [...secImg, ...secProc],
          history: [...histImg, ...histPdi],
        };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RAYEN_OAP_EXAMS]: async (session, message) => {
        const nodeId = Number(session.nodeId || message.nodeId || 0);
        const sectionId = Number(message.sectionId ?? -1);
        const testType = Number(message.testType || 0);
        if (!(nodeId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta el nodo del establecimiento.",
          };
        }
        let path;
        if (sectionId <= 0) {
          path = `ReferenciaYContrarreferencia/PruebaDiagnostica/IdSeccionProcedimientoDiagnostico=-1;IdNodoOrigen=${encodeURIComponent(Math.trunc(nodeId))};TipoOrden=-1`;
        } else if (testType === 6) {
          path = `ReferenciaYContrarreferencia/PruebaDiagnostica/IdSeccionProcedimientoDiagnostico=${encodeURIComponent(Math.trunc(sectionId))};IdNodoOrigen=${encodeURIComponent(Math.trunc(nodeId))};TipoOrden=2`;
        } else {
          path = `ReferenciaYContrarreferencia/PruebaDiagnostica/IdSeccionProcedimientoDiagnostico=${encodeURIComponent(Math.trunc(sectionId))};IdNodoOrigen=${encodeURIComponent(Math.trunc(nodeId))}`;
        }
        const res = await rayenFetch(session, path, { method: "GET", timeoutMs: 15000 });
        if (!res.ok) return res;
        return { ok: true, exams: Array.isArray(res.data) ? res.data : [] };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.FETCH_RAYEN_OAP_DESTINO]: async (session, message) => {
        const nodeId = Number(session.nodeId || message.nodeId || 0);
        const pruebaId = Number(message.pruebaId || 0);
        if (!(nodeId > 0) || !(pruebaId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Selecciona un procedimiento o examen para consultar destino.",
          };
        }
        const pdiRes = await rayenFetch(
          session,
          `ReferenciaYContrarreferencia/PdiEstablecimientoOrigen/${encodeURIComponent(Math.trunc(nodeId))}/${encodeURIComponent(Math.trunc(pruebaId))}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (!pdiRes.ok) return pdiRes;
        const pdiArr = Array.isArray(pdiRes.data) ? pdiRes.data : [];
        const pdiId = Number(asRecord(pdiArr[0])?.Id ?? asRecord(pdiArr[0])?.id ?? 0);
        if (!(pdiId > 0)) {
          return { ok: true, destinations: [] };
        }
        const destRes = await rayenFetch(
          session,
          `ReferenciaYContrarreferencia/DestinoOAP/IdPdiEstablecimientoOrigen=${encodeURIComponent(Math.trunc(pdiId))}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (!destRes.ok) return destRes;
        return { ok: true, destinations: Array.isArray(destRes.data) ? destRes.data : [] };
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.CREATE_RAYEN_OAP_ORDER]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const wireBody = Array.isArray(message.payload) ? message.payload : null;
        if (!(attId > 0) || !wireBody || wireBody.length !== 1 || !asRecord(wireBody[0])) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Faltan datos válidos para emitir la orden diagnóstica.",
          };
        }
        const lockKey = `oap:create:${attId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya hay una orden diagnóstica enviándose para esta atención.",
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
            "ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica",
            { method: "POST", body: wireBody, timeoutMs: 20000 }
          );
          if (!res.ok) {
            if (res.code === ERROR_CODES.SESSION_EXPIRED) return res;
            if (isConflictResponse(res)) {
              return {
                ok: false,
                code: ERROR_CODES.WRITE_CONFLICT,
                status: res.status,
                error: "La atención cambió en Eloísa. Recarga antes de emitir la orden.",
              };
            }
            return res;
          }
          const created = Array.isArray(res.data) ? asRecord(res.data[0]) : asRecord(res.data);
          return { ok: true, order: created || wireBody[0] };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },

      /** @param {Record<string, unknown>} session @param {Record<string, unknown>} message */
      [ACTIONS.DELETE_RAYEN_OAP_ORDER]: async (session, message) => {
        const attId = Number(message.attentionId || 0);
        const orderId = Number(message.orderId || 0);
        if (!(attId > 0) || !(orderId > 0)) {
          return {
            ok: false,
            code: ERROR_CODES.INVALID_WRITE_PAYLOAD,
            error: "Falta el identificador de la orden diagnóstica a eliminar.",
          };
        }
        const lockKey = `oap:delete:${orderId}`;
        if (writeInFlight.has(lockKey)) {
          return {
            ok: false,
            code: ERROR_CODES.WRITE_IN_FLIGHT,
            error: "Ya se está eliminando esta orden diagnóstica.",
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
            `ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica/${encodeURIComponent(Math.trunc(orderId))}`,
            { method: "DELETE", body: {}, timeoutMs: 20000 }
          );
          if (!res.ok) return res;
          return { ok: true, deletedId: Math.trunc(orderId) };
        } finally {
          writeInFlight.delete(lockKey);
        }
      },
    };
  }

  const api = { createRayenOapHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenOapHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
