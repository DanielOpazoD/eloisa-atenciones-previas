/**
 * Rayen Urgencias (`api.saludenred.cl`) DAU episode discovery & official PDF download engine.
 * Loaded after `lib/urgencia-auth.js` in `background.js` and Node unit tests —
 * strict origin pinning, fail-closed patient/encounter verification, `%PDF-` magic check,
 * 15 MiB ceiling, single 5xx retry, and zero token/secret leakage.
 */
/**
 * @typedef {{
 *   admissionId: string,
 *   attentionId: string,
 *   patientId: string,
 *   facilityId: string,
 *   admissionDate: string,
 *   dischargeDate: string,
 *   dateOnly: string,
 *   reason: string,
 *   esiLevel: number | null,
 *   active: boolean,
 *   sameFacility: boolean,
 *   patientName: string,
 * }} UrgenciaDauEpisode
 */
((root, factory) => {
  const auth = /** @type {EloisaUrgenciaAuthApi} */ (
    root.EloisaUrgenciaAuth ||
      (typeof require === "function" ? require("./urgencia-auth.js") : null)
  );
  const api = factory(auth);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaUrgencia = /** @type {EloisaUrgenciaApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : self, (/** @type {EloisaUrgenciaAuthApi} */ auth) => {
  const {
    URGENCIA_API_ORIGIN,
    URGENCIA_WEB_ORIGIN,
    URGENCIA_ORIGINS,
    URGENCIA_HOME_URL,
    DEFAULT_URGENCIA_DOMAIN,
    DEFAULT_TIMEOUT_MS,
    asRecord,
    positiveId,
    sameId,
    normalizeRun,
    isValidChileanRun,
    normalizeDateOnly,
    scrubUrgenciaError,
    timedApiFetch,
    loginWithCredentials,
    validateOtpAndComplete,
    selectProfileAndGetTicket,
  } = auth;

  const MAX_PDF_BYTES = 15 * 1024 * 1024;
  const PDF_TIMEOUT_MS = 45000;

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

  /** @param {Record<string, unknown>} patient */
  function formatPatientFullName(patient) {
    return [patient.Name, patient.FathersFamilyName, patient.MothersFamilyName]
      .map((v) => String(v || "").trim())
      .filter(Boolean)
      .join(" ");
  }

  /** @param {Record<string, unknown>} row @param {Record<string, unknown>} care */
  function extractEsiAndReason(row, care) {
    const cats = Array.isArray(care.ESICategorizations) ? care.ESICategorizations : [];
    const latestCat = cats.length ? asRecord(cats[cats.length - 1]) : {};
    const rawLevel = latestCat.ESICategorization ?? row.Priority;
    const numLevel = Number(rawLevel);
    const esiLevel = Number.isFinite(numLevel) && numLevel >= 1 && numLevel <= 5 ? numLevel : null;
    const reason = String(row.Reason || latestCat.Reason || "")
      .replace(/\s+/g, " ")
      .trim();
    return { esiLevel, reason };
  }

  /**
   * Lists verified historical Urgencia admissions (DAU episodes) for a patient by RUN.
   * Calls `GET /api/emergencyAdmissionsByPatient/?Rut=<RUN>&IdIdentificationType=0`.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   session: { token: string, facilityId: string },
   *   rut: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function searchPatientDauEpisodes({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    session,
    rut,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const cleanRun = normalizeRun(rut);
    if (!isValidChileanRun(cleanRun)) {
      return {
        ok: false,
        code: "URGENCIA_INVALID_RUT",
        error: "El paciente no tiene un RUN válido para consultar Urgencias.",
      };
    }
    if (!session?.token || !positiveId(session.facilityId)) {
      return { ok: false, code: "URGENCIA_AUTH_REQUIRED", error: "Sesión de Urgencias requerida." };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "URGENCIA_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [session.token];
    try {
      const query = new URLSearchParams({ Rut: cleanRun, IdIdentificationType: "0" });
      const res = await timedApiFetch(fetchImpl, `/api/emergencyAdmissionsByPatient/?${query}`, {
        token: session.token,
        timeoutMs,
      });
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Sesión de Urgencias vencida o no autorizada.",
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: `Urgencias respondió HTTP ${res.status} al consultar atenciones DAU.`,
        };
      }
      const rows = await res.json().catch(() => null);
      if (!Array.isArray(rows)) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: "Urgencias devolvió una lista de atenciones inválida.",
        };
      }

      /** @type {Map<string, UrgenciaDauEpisode>} */
      const byAttentionId = new Map();
      for (const rawRow of rows) {
        const row = asRecord(rawRow);
        const patient = asRecord(row.Patient);
        const care = asRecord(row.PatientCare);
        if (row.IsDeleted || patient.IsDeleted || care.IsDeleted) continue;
        if (normalizeRun(patient.Rut) !== cleanRun) continue;
        if (!positiveId(row.Id) || !positiveId(patient.Id) || !positiveId(care.Id)) continue;

        const admissionId = String(row.Id).trim();
        const attentionId = String(care.Id).trim();
        const patientId = String(patient.Id).trim();
        const facilityId = positiveId(row.IdFacility)
          ? String(row.IdFacility).trim()
          : positiveId(care.IdHealthCareCenter)
            ? String(care.IdHealthCareCenter).trim()
            : "";
        if (!facilityId) continue;

        const admissionDate = String(row.AdmissionDateTime || care.DateTimeStart || "").trim();
        const dischargeDate = String(row.DateTimeDischarge || care.DateTimeEnd || "").trim();
        const dateOnly = normalizeDateOnly(admissionDate || dischargeDate);
        const { esiLevel, reason } = extractEsiAndReason(row, care);

        if (!byAttentionId.has(attentionId)) {
          byAttentionId.set(attentionId, {
            admissionId,
            attentionId,
            patientId,
            facilityId,
            admissionDate,
            dischargeDate,
            dateOnly,
            reason,
            esiLevel,
            active: !dischargeDate,
            sameFacility: sameId(facilityId, session.facilityId),
            patientName: formatPatientFullName(patient),
          });
        }
      }

      const episodes = Array.from(byAttentionId.values()).sort(
        (a, b) =>
          (b.admissionDate || b.dateOnly).localeCompare(a.admissionDate || a.dateOnly) ||
          Number(b.attentionId) - Number(a.attentionId)
      );
      return { ok: true, rut: cleanRun, episodes };
    } catch (err) {
      return {
        ok: false,
        code: "URGENCIA_ERROR",
        error: scrubUrgenciaError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado consultando atenciones DAU en Urgencias."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  /**
   * Verifies the encounter identity on `api.saludenred.cl` and downloads the official
   * `DAU_C.pdf` document (`timeDifference=0&nodId=...&iurgId=...&atenId=...&uspId=...`).
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   session: { token: string, facilityId: string },
   *   admissionId: string,
   *   attentionId: string,
   *   patientId: string,
   *   facilityId?: string,
   *   fileName?: string,
   *   timeoutMs?: number,
   * }} opts
   */
  async function fetchDauPdf({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    session,
    admissionId,
    attentionId,
    patientId,
    facilityId = "",
    fileName = "",
    timeoutMs = PDF_TIMEOUT_MS,
  }) {
    const cleanAdmId = String(admissionId || "").trim();
    const cleanAtenId = String(attentionId || "").trim();
    const cleanPatId = String(patientId || "").trim();
    if (!positiveId(cleanAdmId) || !positiveId(cleanAtenId) || !positiveId(cleanPatId)) {
      return { ok: false, code: "URGENCIA_INVALID_REQUEST", error: "Atención de urgencia inválida." };
    }
    if (!session?.token || !positiveId(session.facilityId)) {
      return { ok: false, code: "URGENCIA_AUTH_REQUIRED", error: "Sesión de Urgencias requerida." };
    }
    const targetFacId = positiveId(facilityId) ? String(facilityId).trim() : String(session.facilityId).trim();
    if (!sameId(targetFacId, session.facilityId)) {
      return {
        ok: false,
        code: "URGENCIA_FACILITY_MISMATCH",
        error: "Este DAU corresponde a otro establecimiento distinto a tu sesión actual de Urgencias.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "URGENCIA_ERROR", error: "Fetch no disponible." };
    }

    const secrets = [session.token];
    try {
      // 1) Fail-closed encounter ownership verification before requesting the PDF
      const carePath = `/api/healthCareCenter/${targetFacId}/emergencyAdmissions/${cleanAdmId}/encounters/${cleanAtenId}`;
      const careRes = await timedApiFetch(fetchImpl, carePath, {
        token: session.token,
        timeoutMs: DEFAULT_TIMEOUT_MS,
      });
      if (careRes.status === 401 || careRes.status === 403) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Sesión de Urgencias vencida o no autorizada.",
        };
      }
      if (!careRes.ok) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: `Urgencias respondió HTTP ${careRes.status} al verificar la atención DAU.`,
        };
      }
      const care = asRecord(await careRes.json().catch(() => null));
      if (
        care.IsDeleted ||
        care.IsEmergency !== true ||
        !sameId(care.Id, cleanAtenId) ||
        !sameId(care.IdPatient, cleanPatId) ||
        !sameId(care.IdEmergencyAdmission, cleanAdmId) ||
        !sameId(care.IdHealthCareCenter, targetFacId)
      ) {
        return {
          ok: false,
          code: "URGENCIA_IDENTITY_MISMATCH",
          error: "No se pudo verificar la identidad del paciente y la atención antes de descargar el DAU.",
        };
      }

      // 2) Download official DAU_C.pdf (single retry on 5xx, never on 401/403/404)
      const params = new URLSearchParams({
        timeDifference: "0",
        nodId: targetFacId,
        iurgId: cleanAdmId,
        atenId: cleanAtenId,
        uspId: cleanPatId,
      });
      const pdfPath = `/api/reportes/DAU_C.pdf?${params}`;
      /** @type {Response | null} */
      let pdfRes = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        pdfRes = await timedApiFetch(fetchImpl, pdfPath, {
          token: session.token,
          pdf: true,
          timeoutMs,
        });
        if (pdfRes && pdfRes.status >= 500 && attempt === 0) continue;
        break;
      }
      if (!pdfRes) {
        return { ok: false, code: "URGENCIA_ERROR", error: "Sin respuesta de Urgencias al generar el DAU." };
      }
      if (pdfRes.status === 401 || pdfRes.status === 403) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Sesión de Urgencias vencida o no autorizada.",
        };
      }
      if (pdfRes.status === 404 || pdfRes.status === 204) {
        return {
          ok: false,
          code: "URGENCIA_REPORT_NOT_AVAILABLE",
          error: "Este episodio aún no tiene disponible el documento DAU en Urgencias.",
        };
      }
      if (!pdfRes.ok) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: `Urgencias respondió HTTP ${pdfRes.status} al descargar el DAU.`,
        };
      }
      const contentType = pdfRes.headers?.get?.("content-type") || "";
      if (contentType && !/^application\/pdf(?:;|$)/i.test(contentType)) {
        return {
          ok: false,
          code: "URGENCIA_REPORT_NOT_AVAILABLE",
          error: "Urgencias no devolvió un archivo PDF válido para el DAU.",
        };
      }
      const bytes = new Uint8Array(await pdfRes.arrayBuffer());
      if (bytes.byteLength > MAX_PDF_BYTES) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: "El PDF DAU excede el tamaño máximo permitido (15 MiB).",
        };
      }
      if (!hasPdfMagicHeader(bytes)) {
        return {
          ok: false,
          code: "URGENCIA_REPORT_NOT_AVAILABLE",
          error: "Urgencias no devolvió un PDF válido para este DAU.",
        };
      }

      return {
        ok: true,
        base64: uint8ToBase64(bytes),
        fileName: String(fileName || `DAU_${cleanAtenId}.pdf`),
        mimeType: "application/pdf",
        byteLength: bytes.byteLength,
      };
    } catch (err) {
      return {
        ok: false,
        code: "URGENCIA_ERROR",
        error: scrubUrgenciaError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado al descargar el DAU oficial."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  return {
    URGENCIA_API_ORIGIN,
    URGENCIA_WEB_ORIGIN,
    URGENCIA_ORIGINS,
    URGENCIA_HOME_URL,
    DEFAULT_URGENCIA_DOMAIN,
    MAX_PDF_BYTES,
    positiveId,
    sameId,
    normalizeRun,
    isValidChileanRun,
    scrubUrgenciaError,
    loginWithCredentials,
    validateOtpAndComplete,
    selectProfileAndGetTicket,
    searchPatientDauEpisodes,
    fetchDauPdf,
  };
});
