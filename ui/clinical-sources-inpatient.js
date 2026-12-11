/**
 * Clinical source adapters for inpatient Hospitalización (Ficha Médico) and
 * Emergency DAU (Urgencias SaludEnRed), extracted from `ui/clinical-sources.js`
 * so both modules stay crisp, cohesive, and well under the 700-line hygiene cap.
 */

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import { HospitalizationEpisode, HospitalizationReportType } from "../lib/clinical/fichamedico.js"
 * @import { UrgenciaDauEpisode } from "../lib/clinical/urgencia.js"
 */

/** @param {string} reason @returns {{ ok: false, reason: string }} */
const unavailable = (reason) => ({ ok: false, reason });

/**
 * @param {{
 *   fichaMedicoClient?: ReturnType<typeof import("./fichamedico-client.js").createFichaMedicoClient> | null,
 *   urgenciaClient?: ReturnType<typeof import("./urgencia-client.js").createUrgenciaClient> | null,
 *   parseLooseDate: (text: string | null | undefined) => number,
 * }} deps
 */
export function createInpatientAndUrgencySources({
  fichaMedicoClient = null,
  urgenciaClient = null,
  parseLooseDate,
}) {
  // --- Ficha Médico Hospitalizaciones ---

  /** @returns {Promise<{ ok: true } | { ok: false, reason: string }>} */
  async function checkHospitalizationAccess() {
    if (!fichaMedicoClient) return unavailable("Informes de hospitalización no configurados");
    const ready = await fichaMedicoClient.checkReadiness().catch(() => null);
    if (!ready || !ready.ready) {
      return unavailable(
        ready && !ready.hasPermission
          ? "Ficha Médico sin permiso de acceso en este navegador"
          : "Ficha Médico sin sesión ni credenciales cifradas"
      );
    }
    return { ok: true };
  }

  /** @param {Attention | null | undefined} att */
  async function listHospitalizationEpisodes(att) {
    if (!fichaMedicoClient) return unavailable("Ficha Médico no disponible");
    const res = await fichaMedicoClient.listPatientEpisodes(att).catch(() => null);
    if (!res || !res.ok) {
      return unavailable((res && res.error) || "No se pudieron consultar hospitalizaciones");
    }
    return { ok: /** @type {const} */ (true), episodes: res.episodes };
  }

  /** @param {Attention | null | undefined} att */
  function getCachedHospitalizationEpisodes(att) {
    return fichaMedicoClient ? fichaMedicoClient.getCachedEpisodes(att) : null;
  }

  /** @param {readonly HospitalizationEpisode[]} episodes @param {number} sinceTs */
  function filterHospitalizationEpisodesSince(episodes, sinceTs) {
    if (!(sinceTs > 0)) return [...episodes];
    return episodes.filter((ep) => {
      const ts = parseLooseDate(ep.endDate || ep.startDate);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  /**
   * @param {HospitalizationEpisode} episode
   * @param {HospitalizationReportType} [reportType]
   * @param {{ patientName?: string }} [opts]
   */
  async function fetchHospitalizationReportPdf(episode, reportType = "epicrisis", opts = {}) {
    if (!fichaMedicoClient) throw new Error("Ficha Médico no disponible");
    const res = await fichaMedicoClient.downloadReportPdf(episode, reportType, opts);
    if (!res.ok) throw new Error(res.error);
    return res.bytes;
  }

  /**
   * @param {HospitalizationEpisode} episode
   * @param {HospitalizationReportType} [reportType]
   * @param {{ patientName?: string }} [opts]
   */
  async function fetchHospitalizationReportText(episode, reportType = "epicrisis", opts = {}) {
    if (!fichaMedicoClient) throw new Error("Ficha Médico no disponible");
    const res = await fichaMedicoClient.extractReportText(episode, reportType, opts);
    if (!res.ok) throw new Error(res.error);
    return res;
  }

  // --- Urgencias SaludEnRed (DAU) ---

  /** @returns {Promise<{ ok: true } | { ok: false, reason: string }>} */
  async function checkUrgenciaAccess() {
    if (!urgenciaClient) return unavailable("Informes DAU de Urgencias no configurados");
    const ready = await urgenciaClient.checkReadiness().catch(() => null);
    if (!ready || !ready.ready) {
      return unavailable(
        ready && !ready.hasPermission
          ? "Urgencias sin permiso de acceso en este navegador"
          : "Urgencias sin credenciales cifradas configuradas"
      );
    }
    return { ok: true };
  }

  /** @param {Attention | null | undefined} att */
  async function listUrgenciaEpisodes(att) {
    if (!urgenciaClient) return unavailable("Urgencias DAU no disponible");
    const res = await urgenciaClient.listPatientEpisodes(att).catch(() => null);
    if (!res || !res.ok) {
      return unavailable((res && res.error) || "No se pudieron consultar atenciones DAU de Urgencias");
    }
    return { ok: /** @type {const} */ (true), episodes: res.episodes };
  }

  /** @param {Attention | null | undefined} att */
  function getCachedUrgenciaEpisodes(att) {
    return urgenciaClient ? urgenciaClient.getCachedEpisodes(att) : null;
  }

  /** @param {readonly UrgenciaDauEpisode[]} episodes @param {number} sinceTs */
  function filterUrgenciaEpisodesSince(episodes, sinceTs) {
    if (!(sinceTs > 0)) return [...episodes];
    return episodes.filter((ep) => {
      const ts = parseLooseDate(ep.dateOnly || ep.admissionDate);
      return Number.isNaN(ts) || ts >= sinceTs;
    });
  }

  /** @param {UrgenciaDauEpisode} episode @param {{ patientName?: string }} [opts] */
  async function fetchUrgenciaDauPdf(episode, opts = {}) {
    if (!urgenciaClient) throw new Error("Urgencias DAU no disponible");
    const res = await urgenciaClient.downloadDauPdf(episode, opts);
    if (!res.ok) throw new Error(res.error);
    return res.bytes;
  }

  /** @param {UrgenciaDauEpisode} episode @param {{ patientName?: string }} [opts] */
  async function fetchUrgenciaDauText(episode, opts = {}) {
    if (!urgenciaClient) throw new Error("Urgencias DAU no disponible");
    const res = await urgenciaClient.extractDauText(episode, opts);
    if (!res.ok) throw new Error(res.error);
    return res;
  }

  return {
    checkHospitalizationAccess,
    listHospitalizationEpisodes,
    getCachedHospitalizationEpisodes,
    filterHospitalizationEpisodesSince,
    fetchHospitalizationReportPdf,
    fetchHospitalizationReportText,
    checkUrgenciaAccess,
    listUrgenciaEpisodes,
    getCachedUrgenciaEpisodes,
    filterUrgenciaEpisodesSince,
    fetchUrgenciaDauPdf,
    fetchUrgenciaDauText,
  };
}
