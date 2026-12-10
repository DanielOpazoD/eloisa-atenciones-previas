/**
 * Rayen Ficha Médico (`fichamedico.rayensalud.cl` / `fichamedicoback.rayensalud.cl`)
 * hospitalization episode discovery & official PDF download engine.
 * UMD module loaded by `background.js` (after `lib/fichamedico-auth.js`) and Node tests —
 * strict origin pinning, fail-closed patient identity, %PDF- validation, and zero secret leaks.
 */
/**
 * @typedef {{
 *   encId: string,
 *   startDate: string,
 *   endDate: string,
 *   startPeriod: string,
 *   endPeriod: string,
 *   active: boolean,
 *   facilityId: string,
 *   patientName: string,
 * }} FichaMedicoEpisode
 * @typedef {"epicrisis" | "nursing-epicrisis" | "history" | "pharmacological"} FichaMedicoReportType
 */
((root, factory) => {
  const auth = /** @type {EloisaFichaMedicoAuthApi} */ (
    root.EloisaFichaMedicoAuth ||
      (typeof require === "function" ? require("./fichamedico-auth.js") : null)
  );
  const api = factory(auth);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaFichaMedico = /** @type {EloisaFichaMedicoApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {EloisaFichaMedicoAuthApi} */ auth) => {
  const {
    FICHAMEDICO_WEB_ORIGIN,
    FICHAMEDICO_API_ORIGIN,
    FICHAMEDICO_ORIGINS,
    FICHAMEDICO_HOME_URL,
    DEFAULT_TIMEOUT_MS,
    asRecord,
    normalizeRun,
    isValidChileanRun,
    isNumericId,
    normalizeDateOnly,
    scrubFichaMedicoError,
    timedFetch,
    probeBrowserSession,
    completeFacilityAccess,
    loginWithCredentials,
    validateMfaAndComplete,
  } = auth;

  const MAX_PDF_BYTES = 18 * 1024 * 1024;
  const PDF_TIMEOUT_MS = 45000;
  const RUN_IDENTIFIER_TYPE = 2;
  const ENCOUNTER_INDEXES = Object.freeze([
    "getEncounterHistoryReport",
    "getPharmacologicalCareReport",
  ]);
  const VALID_REPORT_TYPES = new Set([
    "epicrisis",
    "nursing-epicrisis",
    "history",
    "pharmacological",
  ]);

  /** @param {Uint8Array} bytes @returns {boolean} */
  function hasPdfMagicHeader(bytes) {
    return (
      bytes instanceof Uint8Array &&
      bytes.length >= 5 &&
      bytes[0] === 0x25 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x44 &&
      bytes[3] === 0x46 &&
      bytes[4] === 0x2d
    );
  }

  /** @param {Uint8Array} bytes @returns {string} */
  function uint8ToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  /**
   * Fail-closed patient identity verifier for inpatient report index rows.
   * Top-level `preferredIdentifierCode` alone can echo the query parameter and is ignored.
   * @param {unknown} rawRow
   * @param {string} expectedRun
   * @returns {"match" | "other" | "unknown"}
   */
  function classifyRowIdentity(rawRow, expectedRun) {
    const row = asRecord(rawRow);
    const type = row.patientIdentifierTypeId;
    if (type != null && type !== "" && Number(type) !== RUN_IDENTIFIER_TYPE) return "other";
    const patient = asRecord(row.patient);
    const identifiers = [
      row.patientIdentifier,
      row.identifier,
      patient.identifier,
      patient.preferredIdentifierCode,
    ]
      .filter((v) => v != null && String(v).trim() !== "")
      .map(normalizeRun);
    if (!identifiers.length) return "unknown";
    return identifiers.every((id) => id === expectedRun) ? "match" : "other";
  }

  /**
   * Lists verified hospitalization episodes for a patient from both official Rayen inpatient indexes.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   session: { token: string, facilityId: string },
   *   rut: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function searchHospitalizationEpisodes({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    session,
    rut,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const cleanRun = normalizeRun(rut);
    if (!isValidChileanRun(cleanRun)) {
      return {
        ok: false,
        code: "FICHAMEDICO_INVALID_RUT",
        error: "El paciente no tiene un RUN válido para consultar hospitalizaciones.",
      };
    }
    if (!session?.token || !isNumericId(session.facilityId)) {
      return { ok: false, code: "FICHAMEDICO_AUTH_REQUIRED", error: "Sesión de Ficha Médico requerida." };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [session.token];

    /** @param {string} indexPath */
    const queryIndex = async (indexPath) => {
      const url = new URL(`/api/inpatientReport/${indexPath}`, FICHAMEDICO_API_ORIGIN);
      url.searchParams.set("prefferedPeridentId", String(RUN_IDENTIFIER_TYPE));
      url.searchParams.set("prefferedIdentifierCode", cleanRun);
      url.searchParams.set("facilityId", String(session.facilityId));
      url.searchParams.set("dateFrom", "");
      url.searchParams.set("dateTo", "");
      const res = await timedFetch(
        fetchImpl,
        url.toString(),
        FICHAMEDICO_API_ORIGIN,
        {
          method: "GET",
          credentials: "omit",
          headers: { Authorization: session.token, Accept: "application/json" },
        },
        timeoutMs
      );
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "Sesión de Ficha Médico vencida o no autorizada.",
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          code: "FICHAMEDICO_ERROR",
          error: `Ficha Médico respondió HTTP ${res.status} al buscar hospitalizaciones.`,
        };
      }
      const rows = await res.json().catch(() => null);
      if (!Array.isArray(rows)) {
        return {
          ok: false,
          code: "FICHAMEDICO_ERROR",
          error: "Ficha Médico devolvió una lista de hospitalizaciones inválida.",
        };
      }
      return { ok: true, rows };
    };

    try {
      const results = await Promise.all(ENCOUNTER_INDEXES.map(queryIndex));
      const authErr = results.find((r) => !r.ok && r.code === "FICHAMEDICO_AUTH_REQUIRED");
      if (authErr) return authErr;
      if (!results.some((r) => r.ok)) return results[0];

      /** @type {Map<string, FichaMedicoEpisode>} */
      const byEncId = new Map();
      for (const result of results) {
        if (!result.ok || !Array.isArray(result.rows)) continue;
        for (const rawRow of result.rows) {
          const row = asRecord(rawRow);
          if (row.deleted === true || !isNumericId(row.encounterId)) continue;
          if (classifyRowIdentity(row, cleanRun) !== "match") continue;
          const encId = String(row.encounterId).trim();
          const startDate = normalizeDateOnly(row.startPeriod);
          const endDate = normalizeDateOnly(row.endPeriod);
          const existing = byEncId.get(encId);
          if (!existing) {
            byEncId.set(encId, {
              encId,
              startDate,
              endDate,
              startPeriod: String(row.startPeriod || "").trim(),
              endPeriod: String(row.endPeriod || "").trim(),
              active: !endDate,
              facilityId: isNumericId(row.facilityId) ? String(row.facilityId) : String(session.facilityId),
              patientName: typeof row.patientName === "string" ? row.patientName.trim() : "",
            });
          } else if (!existing.endDate && endDate) {
            existing.endDate = endDate;
            existing.endPeriod = String(row.endPeriod || "").trim();
            existing.active = false;
          }
        }
      }

      const episodes = Array.from(byEncId.values()).sort(
        (a, b) =>
          (b.startDate || b.endDate).localeCompare(a.startDate || a.endDate) ||
          Number(b.encId) - Number(a.encId)
      );
      return { ok: true, rut: cleanRun, episodes };
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado consultando hospitalizaciones en Ficha Médico."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  /**
   * Resolves internal `patID` for a hospitalization encounter (required by `Alta_Enfermeria_Blank_A4.pdf`).
   * Discharged encounters return HTTP 204 on `/false` and HTTP 200 on `/true`.
   * @param {typeof fetch} fetchImpl
   * @param {{ token: string }} session
   * @param {string} encId
   * @param {number} timeoutMs
   */
  async function resolveEncounterPatientId(fetchImpl, session, encId, timeoutMs) {
    const encoded = encodeURIComponent(encId);
    for (const dischargedFlag of ["false", "true"]) {
      const url = `${FICHAMEDICO_API_ORIGIN}/api/encounter/patientHeaderData/${encoded}/${dischargedFlag}`;
      const res = await timedFetch(
        fetchImpl,
        url,
        FICHAMEDICO_API_ORIGIN,
        { method: "GET", credentials: "omit", headers: { Authorization: session.token, Accept: "application/json" } },
        timeoutMs
      );
      if (res.status === 401 || res.status === 403) {
        return { ok: false, code: "FICHAMEDICO_AUTH_REQUIRED", error: "Sesión de Ficha Médico vencida." };
      }
      if (res.status === 204 || !res.ok) continue;
      const header = asRecord(await res.json().catch(() => null));
      const patient = asRecord(header.patient);
      const patId = [header.patID, header.patId, header.patientId, patient.id]
        .map((v) => String(v ?? "").trim())
        .find((v) => isNumericId(v));
      if (patId) return { ok: true, patientId: patId };
    }
    return {
      ok: false,
      code: "FICHAMEDICO_ERROR",
      error: "Ficha Médico no informó el identificador interno del paciente para la epicrisis de enfermería.",
    };
  }

  /**
   * Downloads an official hospitalization PDF from `fichamedicoback.rayensalud.cl`.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   session: { token: string, facilityId: string, practitionerId: string },
   *   encId: string,
   *   reportType?: FichaMedicoReportType,
   *   startPeriod?: string,
   *   endPeriod?: string,
   *   facilityId?: string,
   *   fileName?: string,
   *   timeoutMs?: number,
   *   now?: () => Date,
   * }} opts
   */
  async function fetchHospitalizationReportPdf({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    session,
    encId,
    reportType = "epicrisis",
    startPeriod = "",
    endPeriod = "",
    facilityId = "",
    fileName = "",
    timeoutMs = PDF_TIMEOUT_MS,
    now = () => new Date(),
  }) {
    const cleanEncId = String(encId || "").trim();
    if (!isNumericId(cleanEncId)) {
      return { ok: false, code: "FICHAMEDICO_INVALID_REQUEST", error: "Episodio de hospitalización inválido." };
    }
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return {
        ok: false,
        code: "FICHAMEDICO_INVALID_REQUEST",
        error: "Tipo de informe de hospitalización no válido.",
      };
    }
    if (!session?.token || !isNumericId(session.facilityId)) {
      return { ok: false, code: "FICHAMEDICO_AUTH_REQUIRED", error: "Sesión de Ficha Médico requerida." };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Fetch no disponible." };
    }

    const secrets = [session.token];
    const resolvedFacId = isNumericId(facilityId) ? String(facilityId) : String(session.facilityId);
    /** @type {URL} */
    let reportUrl;
    /** @type {string} */
    let defaultName;

    try {
      if (reportType === "epicrisis") {
        reportUrl = new URL("/api/report/Reporte_Epicrisis.pdf", FICHAMEDICO_API_ORIGIN);
        reportUrl.searchParams.set("enc_id", cleanEncId);
        defaultName = `Epicrisis_medica_${cleanEncId}.pdf`;
      } else if (reportType === "nursing-epicrisis") {
        if (!isNumericId(session.practitionerId)) {
          return {
            ok: false,
            code: "FICHAMEDICO_AUTH_REQUIRED",
            error: "La sesión de Ficha Médico no incluye el identificador del profesional.",
          };
        }
        const ctx = await resolveEncounterPatientId(fetchImpl, session, cleanEncId, DEFAULT_TIMEOUT_MS);
        if (!ctx.ok || !ctx.patientId) return ctx;
        reportUrl = new URL("/api/report/Alta_Enfermeria_Blank_A4.pdf", FICHAMEDICO_API_ORIGIN);
        reportUrl.searchParams.set("enc_id", cleanEncId);
        reportUrl.searchParams.set("pat_id", ctx.patientId);
        reportUrl.searchParams.set("fac_id", resolvedFacId);
        reportUrl.searchParams.set("hcp_id", String(session.practitionerId));
        defaultName = `Epicrisis_enfermeria_${cleanEncId}.pdf`;
      } else if (reportType === "history") {
        if (!String(startPeriod || "").trim()) {
          return {
            ok: false,
            code: "FICHAMEDICO_INVALID_REQUEST",
            error: "El episodio no tiene fecha de ingreso para el historial.",
          };
        }
        reportUrl = new URL("/api/reportServer/GetHospitalizedEncounterHistory", FICHAMEDICO_API_ORIGIN);
        reportUrl.searchParams.set("enc_id", cleanEncId);
        reportUrl.searchParams.set("start_date", String(startPeriod).trim());
        reportUrl.searchParams.set("end_date", String(endPeriod || "").trim() || now().toISOString());
        defaultName = `Historial_hospitalizacion_${cleanEncId}.pdf`;
      } else {
        reportUrl = new URL("/api/reportServer/GetPharmacologicalCareController", FICHAMEDICO_API_ORIGIN);
        reportUrl.searchParams.set("enc_id", cleanEncId);
        reportUrl.searchParams.set("fac_id", resolvedFacId);
        defaultName = `Cuidados_farmacologicos_${cleanEncId}.pdf`;
      }

      // Rayen's Jasper report server can sporadically return HTTP 500 on long stays and
      // succeed on immediate retry. Retry once on 5xx, never on 401/403/404.
      /** @type {Response | null} */
      let res = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        res = await timedFetch(
          fetchImpl,
          reportUrl.toString(),
          FICHAMEDICO_API_ORIGIN,
          { method: "GET", credentials: "omit", headers: { Authorization: session.token, Accept: "application/pdf" } },
          timeoutMs
        );
        if (res && res.status >= 500 && attempt === 0) continue;
        break;
      }
      if (!res) {
        return { ok: false, code: "FICHAMEDICO_ERROR", error: "No se recibió respuesta de Ficha Médico." };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "Sesión de Ficha Médico vencida o no autorizada.",
        };
      }
      if (res.status === 404 || res.status === 204) {
        return {
          ok: false,
          code: "FICHAMEDICO_REPORT_NOT_AVAILABLE",
          error: "Este episodio aún no tiene disponible ese informe en Ficha Médico.",
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          code: "FICHAMEDICO_ERROR",
          error: `Ficha Médico respondió HTTP ${res.status} al generar el informe PDF.`,
        };
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAX_PDF_BYTES) {
        return {
          ok: false,
          code: "FICHAMEDICO_ERROR",
          error: "El informe PDF excede el tamaño máximo permitido (18 MiB).",
        };
      }
      if (!hasPdfMagicHeader(bytes)) {
        return {
          ok: false,
          code: "FICHAMEDICO_REPORT_NOT_AVAILABLE",
          error: "Ficha Médico no devolvió un PDF válido para este informe (puede no estar emitido aún).",
        };
      }
      return {
        ok: true,
        base64: uint8ToBase64(bytes),
        fileName: String(fileName || defaultName),
        mimeType: "application/pdf",
        byteLength: bytes.byteLength,
      };
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado al descargar el informe PDF de Ficha Médico."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  return {
    FICHAMEDICO_WEB_ORIGIN,
    FICHAMEDICO_API_ORIGIN,
    FICHAMEDICO_ORIGINS,
    FICHAMEDICO_HOME_URL,
    MAX_PDF_BYTES,
    normalizeRun,
    isValidChileanRun,
    classifyRowIdentity,
    scrubFichaMedicoError,
    probeBrowserSession,
    loginWithCredentials,
    completeFacilityAccess,
    validateMfaAndComplete,
    searchHospitalizationEpisodes,
    fetchHospitalizationReportPdf,
  };
});
