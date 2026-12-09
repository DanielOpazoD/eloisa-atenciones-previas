// @ts-check
/**
 * Pure contract helpers for Rayen's `POST FichaClinica/ConsultaVisorSSMO`.
 * Strictly zero-DOM, zero-network, fail-closed URL validation.
 */

export const VISOR_SSMO_TRUSTED_SUFFIX = ".saludoriente.cl";
export const VISOR_SSMO_TRUSTED_HOST = "visorclinico.saludoriente.cl";

/**
 * Strips punctuation and normalizes a Chilean RUN for `ConsultaVisorSSMO`
 * (e.g. `"12.345.678-k"` → `"12345678K"`). Returns `""` if malformed.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeVisorRut(raw) {
  const clean = String(raw || "")
    .trim()
    .split("@")[0]
    .replace(/[^0-9kK]/g, "")
    .toUpperCase();
  if (!/^\d{6,9}[0-9K]$/.test(clean)) return "";
  return clean;
}

/**
 * Builds the exact JSON payload verified against live Eloísa HAR for `POST FichaClinica/ConsultaVisorSSMO`.
 * Fail-closed: returns `null` if either patient RUN or clinician RUN is missing/invalid.
 * @param {{ patientRut: unknown, professionalRut: unknown, tipoIdentificacion?: number }} input
 */
export function buildVisorSsmoPayload({
  patientRut,
  professionalRut,
  tipoIdentificacion = 0,
}) {
  const pat = normalizeVisorRut(patientRut);
  const pro = normalizeVisorRut(professionalRut);
  if (!pat || !pro) return null;
  return {
    TipoIdentificacionPaciente: Number.isFinite(tipoIdentificacion)
      ? Math.trunc(tipoIdentificacion)
      : 0,
    NumeroIdentificacionPaciente: pat,
    Numeroidentificacionprofesional: pro,
  };
}

/**
 * Fail-closed validator for `url_visor` returned by Rayen.
 * Accepts strictly `https:` URLs hosted on `visorclinico.saludoriente.cl` or `*.saludoriente.cl`.
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function validateVisorSsmoUrl(rawUrl) {
  const str = String(rawUrl || "").trim();
  if (!str) return "";
  try {
    const parsed = new URL(str);
    if (parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (host !== VISOR_SSMO_TRUSTED_HOST && !host.endsWith(VISOR_SSMO_TRUSTED_SUFFIX)) {
      return "";
    }
    return parsed.href;
  } catch {
    return "";
  }
}
