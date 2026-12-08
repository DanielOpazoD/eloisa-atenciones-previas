/**
 * Chunked Rayen clinical history reader, APS patient ID resolver, and ReportePDF
 * downloader extracted from `content.js`.
 * Classic MV3 IIFE + CommonJS export (zero ES import/export, zero explicit `any`).
 */
((root) => {
  /**
   * @typedef {{
   *   nodeId: number,
   *   fnpId: number,
   *   accessToken?: string,
   *   refreshToken?: string,
   *   nodeName?: string,
   *   doctorName?: string,
   *   instruments?: string[],
   *   roles?: unknown[],
   *   url?: string,
   * }} RayenSession
   * @typedef {{
   *   ok: boolean,
   *   code?: string,
   *   status?: number,
   *   error?: string,
   *   data?: unknown,
   * }} RayenFetchResult
   * @typedef {Record<string, unknown>} UnknownRecord
   */

  /** @param {Uint8Array} bytes */
  function uint8ToBase64(bytes) {
    if (typeof btoa !== "function" && typeof Buffer === "function") {
      return Buffer.from(bytes).toString("base64");
    }
    const CHUNK = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  /** @param {unknown} raw @param {string} [fallbackRutRaw] */
  function parseUsuarioApsRecord(raw, fallbackRutRaw = "") {
    const candidate = Array.isArray(raw) ? raw[0] : raw;
    if (!candidate || typeof candidate !== "object") return null;
    const item = /** @type {UnknownRecord} */ (candidate);
    const idUsuario = Number(
      item.Id ?? item.id ?? item.IdUsuarioAps ?? item.idUsuarioAps ?? item.IdUsuario ?? 0
    );
    if (!(idUsuario > 0)) return null;

    const rawRut = String(
      item.Rut ?? item.rut ?? item.NumeroIdentificacion ?? fallbackRutRaw ?? ""
    )
      .replace(/[^0-9kK]/g, "")
      .toUpperCase();

    const nombreFormateado = String(
      item.NombreFormateado ?? item.nombreFormateado ?? item.NombreCompleto ?? ""
    ).trim();
    const joinedName = [
      item.Nombres ?? item.nombres ?? item.Nombre ?? "",
      item.ApellidoPaterno ?? item.apellidoPaterno ?? "",
      item.ApellidoMaterno ?? item.apellidoMaterno ?? "",
    ]
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(" ");

    const sexObj = item.Sexo || item.sexo;
    const sexRec =
      sexObj && typeof sexObj === "object" ? /** @type {UnknownRecord} */ (sexObj) : null;
    const sexLabel =
      typeof sexObj === "string"
        ? sexObj.trim()
        : String(sexRec?.Nombre ?? sexRec?.nombre ?? sexRec?.Descripcion ?? "").trim();

    return {
      idUsuario,
      rutRaw: rawRut || fallbackRutRaw,
      patientName: nombreFormateado || joinedName,
      birthDateRaw: String(item.FechaDeNacimiento ?? item.fechaDeNacimiento ?? "").trim(),
      edadExacta:
        typeof item.EdadExacta === "number" && item.EdadExacta > 0 ? item.EdadExacta : 0,
      sexLabel,
      ficha: String(item.NumeroDeFicha ?? item.numeroDeFicha ?? "").trim(),
    };
  }

  /**
   * @param {{
   *   contracts: EloisaContractsApi,
   *   apiBase: string,
   *   pdfText: { expired: string, timeout: string, network: string },
   *   safeJsonParse: (value: unknown) => unknown,
   *   activeControllers: Map<string, AbortController>,
   *   abortInFlight: (key: string) => void,
   *   sendRayen: (
   *     session: RayenSession,
   *     url: string,
   *     options: UnknownRecord,
   *     read: (response: Response) => Promise<UnknownRecord>
   *   ) => Promise<UnknownRecord>,
   *   rayenFetch: (session: RayenSession, path: string, options?: UnknownRecord) => Promise<RayenFetchResult>,
   * }} deps
   */
  function createRayenReadClient({
    contracts,
    apiBase,
    pdfText,
    safeJsonParse,
    activeControllers,
    abortInFlight,
    sendRayen,
    rayenFetch,
  }) {
    const {
      ERROR_CODES,
      buildHistorialPayload,
      extractUserIdFromRecord,
      splitRayenDateRange,
      serializeReportParams,
      buildReportParams,
    } = contracts;

    /**
     * @param {RayenSession} session
     * @param {{
     *   nodeId: number,
     *   fnpId: number | null,
     *   userId: number | null,
     *   fromDate: string,
     *   toDate: string,
     *   signal?: AbortSignal,
     *   allowLightweightFallback?: boolean,
     * }} params
     */
    async function fetchHistorialChunk(
      session,
      { nodeId, fnpId, userId, fromDate, toDate, signal, allowLightweightFallback }
    ) {
      const standardBody = buildHistorialPayload({
        nodeId,
        fromDate,
        toDate,
        fnpId,
        userId,
        mode: "standard",
      });

      let res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body: standardBody,
        timeoutMs: 35000,
        signal,
        retrySafe: true,
      });

      let usedLightweightFallback = false;
      if (
        allowLightweightFallback &&
        !res.ok &&
        res.code !== ERROR_CODES.SESSION_EXPIRED &&
        res.code !== ERROR_CODES.ABORTED
      ) {
        const lightBody = buildHistorialPayload({
          nodeId,
          fromDate,
          toDate,
          fnpId,
          userId,
          mode: "lightweight",
        });
        const fallbackRes = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
          method: "POST",
          body: lightBody,
          timeoutMs: 25000,
          signal,
        });
        if (fallbackRes.ok) {
          res = fallbackRes;
          usedLightweightFallback = true;
        }
      }

      return { res, usedLightweightFallback };
    }

    /**
     * @param {RayenSession} session
     * @param {{
     *   nodeId: number,
     *   fnpId: number | null,
     *   userId: number | null,
     *   fromDate: string,
     *   toDate: string,
     *   abortKey: string,
     *   allowLightweightFallback?: boolean,
     * }} params
     */
    async function fetchChunkedHistorial(
      session,
      { nodeId, fnpId, userId, fromDate, toDate, abortKey, allowLightweightFallback = true }
    ) {
      abortInFlight(abortKey);
      const groupController = new AbortController();
      activeControllers.set(abortKey, groupController);

      try {
        const chunks = splitRayenDateRange(fromDate, toDate, 90);
        /** @type {Map<number, unknown>} */
        const mergedById = new Map();
        /** @type {unknown[]} */
        const extraNoId = [];
        let anyLightweight = false;
        let anyHitCap = false;
        /** @type {RayenFetchResult | null} */
        let firstError = null;
        let succeededChunks = 0;
        let failedChunks = 0;

        for (let i = 0; i < chunks.length; i += 2) {
          if (groupController.signal.aborted) {
            return {
              ok: false,
              code: ERROR_CODES.ABORTED,
              error: "Consulta reemplazada por una solicitud más reciente.",
            };
          }

          const batch = chunks.slice(i, i + 2);
          const results = await Promise.all(
            batch.map((ch) =>
              fetchHistorialChunk(session, {
                nodeId,
                fnpId,
                userId,
                fromDate: ch.fromDate,
                toDate: ch.toDate,
                signal: groupController.signal,
                allowLightweightFallback,
              })
            )
          );

          for (const { res, usedLightweightFallback } of results) {
            if (!res.ok) {
              if (
                res.code === ERROR_CODES.SESSION_EXPIRED ||
                res.code === ERROR_CODES.ABORTED
              ) {
                groupController.abort();
                return res;
              }
              if (!firstError) firstError = res;
              failedChunks += 1;
              continue;
            }
            succeededChunks += 1;
            if (usedLightweightFallback) anyLightweight = true;
            const rows = Array.isArray(res.data) ? res.data : [];
            if (rows.length >= 600) anyHitCap = true;
            for (const item of rows) {
              const rec = item && typeof item === "object" ? /** @type {UnknownRecord} */ (item) : null;
              const id = Number(rec?.Id ?? rec?.id ?? 0);
              if (id > 0) {
                if (!mergedById.has(id)) mergedById.set(id, item);
              } else {
                extraNoId.push(item);
              }
            }
          }
        }

        if (succeededChunks === 0 && firstError) return firstError;

        // Some date windows failed while others answered: the merged list has a
        // gap, so callers must be able to tell it apart from a complete history.
        return {
          ok: true,
          attentions: [...mergedById.values(), ...extraNoId],
          lightweight: anyLightweight,
          hitCap: anyHitCap,
          chunked: chunks.length > 1,
          partial: failedChunks > 0,
          failedChunks,
        };
      } finally {
        if (activeControllers.get(abortKey) === groupController) {
          activeControllers.delete(abortKey);
        }
      }
    }

    /**
     * @param {RayenSession} session
     * @param {number} userId
     * @param {string} fromDate
     * @param {string} toDate
     * @param {number} [timeoutMs]
     */
    async function fetchSinglePatientFullHistory(
      session,
      userId,
      fromDate,
      toDate,
      timeoutMs = 18000
    ) {
      const body = buildHistorialPayload({
        nodeId: 0,
        fromDate,
        toDate,
        fnpId: null,
        userId: Number(userId),
        mode: "standard",
      });
      return await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body,
        timeoutMs,
        retrySafe: true,
      });
    }

    /**
     * Fail-soft GET helper backed by `rayenFetch` so auxiliary clinical reads
     * (`Pacientes citados`, `UsuarioAps`, `FarmacoEnUso`, recetas previas) inherit
     * token refresh and single transient retry while never breaking primary loads.
     * @param {RayenSession} session
     * @param {string} path
     * @param {number} [timeoutMs]
     */
    async function fetchSilentRayenGet(session, path, timeoutMs = 12000) {
      const res = await rayenFetch(session, path, { method: "GET", timeoutMs });
      if (!res || !res.ok || res.data == null) return null;
      return res.data;
    }

    /**
     * @param {RayenSession} session
     * @param {{ idUsuario?: number, attentionId?: number, idCita?: number, rutRaw?: string }} [ids]
     */
    async function resolveUserId(
      session,
      { idUsuario = 0, attentionId = 0, idCita = 0, rutRaw = "" } = {}
    ) {
      if (Number(idUsuario) > 0) return Number(idUsuario);

      if (Number(attentionId) > 0) {
        const resById = await rayenFetch(
          session,
          `FichaClinica/Atencion/Id=${encodeURIComponent(attentionId)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (resById.ok) {
          const uid = extractUserIdFromRecord(resById.data);
          if (uid > 0) return uid;
        }
      }

      if (Number(idCita) > 0) {
        const resByCita = await rayenFetch(
          session,
          `FichaClinica/Atencion/idCita=${encodeURIComponent(idCita)}`,
          { method: "GET", timeoutMs: 12000 }
        );
        if (resByCita.ok) {
          const uid = extractUserIdFromRecord(resByCita.data);
          if (uid > 0) return uid;
        }
      }

      const cleanRut = String(rutRaw || "").replace(/[^0-9kK]/g, "").toUpperCase();
      if (cleanRut.length >= 7) {
        const nodeCandidates = session.nodeId > 0 ? [session.nodeId, 0] : [0];
        for (const nodeParam of nodeCandidates) {
          const userByRut = await fetchSilentRayenGet(
            session,
            `Inscripcion/UsuarioApsRut/${encodeURIComponent(cleanRut)}/${nodeParam}`,
            10000
          );
          const parsed = parseUsuarioApsRecord(userByRut, cleanRut);
          if (parsed && parsed.idUsuario > 0) return parsed.idUsuario;
          const uid = extractUserIdFromRecord(userByRut);
          if (uid > 0) return uid;
        }
      }

      return 0;
    }

    /**
     * @param {RayenSession} session
     * @param {{
     *   kind?: string,
     *   subkind?: string,
     *   id?: number,
     *   attId?: number,
     *   idCita?: number,
     *   idUsuario?: number,
     *   fileName?: string,
     * } | null | undefined} docReq
     */
    async function fetchReportPdf(session, docReq) {
      let resolvedUserId = Number(docReq?.idUsuario || 0);
      if (
        docReq?.kind === "examen" &&
        docReq?.subkind === "ordenExamen" &&
        !(resolvedUserId > 0)
      ) {
        resolvedUserId = await resolveUserId(session, {
          idUsuario: docReq.idUsuario,
          attentionId: docReq.attId,
          idCita: docReq.idCita,
        });
      }

      const params = buildReportParams(docReq, {
        nodeId: session.nodeId,
        fnpId: session.fnpId,
        idUsuario: resolvedUserId,
      });
      if (!params) {
        return {
          ok: false,
          code: ERROR_CODES.INVALID_DOC,
          error: "Tipo de documento no soportado.",
        };
      }

      const url = `${apiBase}/reporte/ReportePDF/${serializeReportParams(params)}`;
      const options = {
        headers: { Accept: "application/pdf, application/json, */*" },
        text: pdfText,
      };
      return sendRayen(session, url, options, async (response) => {
        if (!response.ok) {
          const parsedRaw = safeJsonParse(await response.text().catch(() => ""));
          const parsed =
            parsedRaw && typeof parsedRaw === "object"
              ? /** @type {UnknownRecord} */ (parsedRaw)
              : null;
          const msg = String(
            parsed?.Message ||
              parsed?.CustomMessage ||
              response.statusText ||
              `HTTP ${response.status}`
          );
          return {
            ok: false,
            code: ERROR_CODES.PDF_ERROR,
            status: response.status,
            error: `No se pudo generar el PDF (${response.status}): ${msg}`,
          };
        }

        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        if (contentType.includes("application/json")) {
          const errRaw = await response.json().catch(() => null);
          const errJson =
            errRaw && typeof errRaw === "object" ? /** @type {UnknownRecord} */ (errRaw) : null;
          return {
            ok: false,
            code: ERROR_CODES.PDF_ERROR,
            error: String(
              errJson?.Message ||
                errJson?.CustomMessage ||
                "Eloísa no devolvió un archivo PDF válido para este documento."
            ),
          };
        }

        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length === 0) {
          return {
            ok: false,
            code: ERROR_CODES.EMPTY_PDF,
            error: "Eloísa devolvió un PDF vacío para este documento.",
          };
        }

        return {
          ok: true,
          base64: uint8ToBase64(bytes),
          mimeType: contentType.includes("pdf")
            ? "application/pdf"
            : contentType || "application/pdf",
          fileName: docReq?.fileName || "documento_eloisa.pdf",
          size: bytes.length,
        };
      });
    }

    return {
      fetchHistorialChunk,
      fetchChunkedHistorial,
      fetchSinglePatientFullHistory,
      fetchSilentRayenGet,
      parseUsuarioApsRecord,
      resolveUserId,
      fetchReportPdf,
    };
  }

  const api = { createRayenReadClient, uint8ToBase64, parseUsuarioApsRecord };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenReadClient = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
