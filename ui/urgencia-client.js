/**
 * Headless Urgencias SaludEnRed (DAU) client for the Side Panel:
 *  - Orchestrates automatic session resolution (cached RAM SDX-TICKET -> encrypted AES-256 auto-login)
 *  - Coalesces concurrent auth calls (single-flight) and silently reconnects once on 401/403
 *  - Caches patient DAU episodes & official PDF bytes in bounded RAM-only LRU caches
 */
import { base64ToUint8Array } from "./binary.js";
import {
  normalizeUrgenciaRun,
  describeDauDocument,
  buildDauFileName,
  DEFAULT_URGENCIA_DOMAIN,
} from "../lib/clinical/urgencia.js";

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import { UrgenciaDauEpisode } from "../lib/clinical/urgencia.js"
 * @import { UrgenciaCredStorageMode, UrgenciaSessionRecord } from "./urgencia-vault.js"
 * @typedef {ReturnType<typeof import("./urgencia-vault.js").createUrgenciaVault>} UrgenciaVaultApi
 * @typedef {{
 *   ok: boolean,
 *   stage?: "authenticated" | "select-profile" | "mfa-otp",
 *   session?: UrgenciaSessionRecord,
 *   contextId?: string,
 *   username?: string,
 *   domain?: string,
 *   choices?: Array<{ id: string, professionTypeId: number, staffId: number, facilityId: number, facilityName: string, profileId: number, roleName: string, label: string }>,
 *   code?: string,
 *   error?: string,
 * }} UrgenciaAuthReply
 */

/**
 * @param {{
 *   LruCache: Window["EloisaReliability"]["LruCache"],
 *   vault: UrgenciaVaultApi,
 *   hasPermission: () => Promise<boolean>,
 *   requestPermission: () => Promise<boolean>,
 *   login: (payload: Record<string, unknown>) => Promise<UrgenciaAuthReply>,
 *   validateOtp: (payload: Record<string, unknown>) => Promise<UrgenciaAuthReply>,
 *   selectProfile: (payload: Record<string, unknown>) => Promise<UrgenciaAuthReply>,
 *   searchEpisodes: (payload: Record<string, unknown>) => Promise<{ ok: boolean, episodes?: UrgenciaDauEpisode[], code?: string, error?: string }>,
 *   fetchPdf: (payload: Record<string, unknown>) => Promise<{ ok: boolean, base64?: string, fileName?: string, code?: string, error?: string }>,
 *   extractPdfText?: ((bytes: Uint8Array) => Promise<string>) | null,
 * }} deps
 */
export function createUrgenciaClient({
  LruCache,
  vault,
  hasPermission,
  requestPermission,
  login,
  validateOtp,
  selectProfile,
  searchEpisodes,
  fetchPdf,
  extractPdfText = null,
}) {
  const episodesCache = new LruCache(24);
  const pdfCache = new LruCache(12);
  /** @type {Promise<{ ok: true, session: UrgenciaSessionRecord } | { ok: false, code: string, error: string, stage?: string, pending?: UrgenciaAuthReply }> | null} */
  let sessionInFlight = null;

  /** @param {boolean} [clearSession] */
  function clearCache(clearSession = false) {
    episodesCache.clear();
    pdfCache.clear();
    if (clearSession) void vault.clearVolatileSession();
  }

  /**
   * Resolves an active Urgencias `SDX-TICKET` session (cached RAM -> encrypted auto-login).
   * Never prompts permissions or interactive UI silently.
   * @param {{ forceRefresh?: boolean, allowCredentialAutoLogin?: boolean }} [opts]
   */
  async function ensureSession({ forceRefresh = false, allowCredentialAutoLogin = true } = {}) {
    if (!forceRefresh) {
      if (sessionInFlight) return await sessionInFlight;
      const active = await vault.loadActiveSession();
      if (active) return { ok: /** @type {const} */ (true), session: active };
    }
    if (sessionInFlight) return await sessionInFlight;

    sessionInFlight = (async () => {
      if (!(await hasPermission())) {
        return {
          ok: /** @type {const} */ (false),
          code: "URGENCIA_PERMISSION_DENIED",
          error: "Autoriza el acceso a api.saludenred.cl para ver informes DAU de Urgencias.",
        };
      }
      if (!allowCredentialAutoLogin) {
        return {
          ok: /** @type {const} */ (false),
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Conecta Urgencias (credenciales cifradas AES-256) para consultar informes DAU.",
        };
      }
      const creds = await vault.loadCredentials();
      if (!creds) {
        return {
          ok: /** @type {const} */ (false),
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Conecta Urgencias (credenciales cifradas AES-256) para consultar informes DAU.",
        };
      }
      const authRes = await login({
        domain: creds.domain || DEFAULT_URGENCIA_DOMAIN,
        username: creds.username,
        password: creds.password,
        preferredFacilityId: creds.facilityId || null,
        preferredProfessionTypeId: creds.professionTypeId || null,
      }).catch(() => null);

      if (authRes?.ok && authRes.stage === "authenticated" && authRes.session) {
        await vault.saveActiveSession(authRes.session);
        return { ok: /** @type {const} */ (true), session: authRes.session };
      }
      if (authRes?.ok && (authRes.stage === "mfa-otp" || authRes.stage === "select-profile")) {
        return {
          ok: /** @type {const} */ (false),
          code: "URGENCIA_INTERACTIVE_REQUIRED",
          stage: authRes.stage,
          pending: authRes,
          error:
            authRes.stage === "mfa-otp"
              ? "Urgencias solicita tu código de verificación de 6 dígitos (MFA)."
              : "Selecciona tu establecimiento y perfil clínico en Urgencias.",
        };
      }
      return {
        ok: /** @type {const} */ (false),
        code: String(authRes?.code || "URGENCIA_AUTH_REQUIRED"),
        error: String(authRes?.error || "No se pudo iniciar sesión automáticamente en Urgencias."),
      };
    })().finally(() => {
      sessionInFlight = null;
    });

    return await sessionInFlight;
  }

  /**
   * Interactive login initiated from the modal setup card; encrypts credentials on success.
   * @param {{ domain?: string, username: string, password: string, storageMode: UrgenciaCredStorageMode, preferredFacilityId?: number, preferredProfessionTypeId?: number }} opts
   */
  async function connectWithCredentials({
    domain = DEFAULT_URGENCIA_DOMAIN,
    username,
    password,
    storageMode,
    preferredFacilityId = 0,
    preferredProfessionTypeId = 0,
  }) {
    if (!(await hasPermission())) {
      const granted = await requestPermission();
      if (!granted) {
        return {
          ok: false,
          code: "URGENCIA_PERMISSION_DENIED",
          error: "Permiso de acceso a api.saludenred.cl no otorgado.",
        };
      }
    }
    const res = await login({
      domain,
      username,
      password,
      preferredFacilityId: preferredFacilityId || null,
      preferredProfessionTypeId: preferredProfessionTypeId || null,
    }).catch(() => null);
    if (!res) return { ok: false, code: "URGENCIA_ERROR", error: "Sin respuesta del puente Urgencias." };
    if (!res.ok) return res;

    if (res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      const saved = await vault.saveCredentials({
        domain: res.session.domain || domain,
        username,
        password,
        facilityId: Number(res.session.facilityId) || 0,
        facilityName: res.session.facilityName || "",
        professionTypeId: Number(res.session.professionTypeId) || 0,
        profileId: Number(res.session.profileId) || 0,
        roleName: res.session.roleName || "",
        storageMode,
      });
      return {
        ok: true,
        stage: "authenticated",
        session: res.session,
        savedEncrypted: saved.ok,
        saveError: saved.error || "",
      };
    }
    return res;
  }

  /**
   * Completes Step 2 profile selection and encrypts credentials if authenticated.
   * @param {{
   *   domain: string,
   *   username: string,
   *   password: string,
   *   storageMode: UrgenciaCredStorageMode,
   *   contextId: string,
   *   choice: NonNullable<UrgenciaAuthReply["choices"]>[number],
   * }} opts
   */
  async function completeProfileSelection(opts) {
    const res = await selectProfile({
      contextId: opts.contextId,
      choice: opts.choice,
      username: opts.username,
      domain: opts.domain,
    }).catch(() => null);
    if (!res) return { ok: false, code: "URGENCIA_ERROR", error: "Sin respuesta de Urgencias." };
    if (res.ok && res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      if (opts.username && opts.password) {
        await vault.saveCredentials({
          domain: opts.domain,
          username: opts.username,
          password: opts.password,
          facilityId: Number(res.session.facilityId) || opts.choice.facilityId,
          facilityName: res.session.facilityName || opts.choice.facilityName,
          professionTypeId: Number(res.session.professionTypeId) || opts.choice.professionTypeId,
          profileId: Number(res.session.profileId) || opts.choice.profileId,
          roleName: res.session.roleName || opts.choice.roleName,
          storageMode: opts.storageMode,
        });
      }
    }
    return res;
  }

  /**
   * Completes 6-digit MFA OTP validation and encrypts credentials if authenticated.
   * @param {{
   *   domain: string,
   *   username: string,
   *   password: string,
   *   storageMode: UrgenciaCredStorageMode,
   *   otp: string,
   *   contextId: string,
   * }} opts
   */
  async function completeOtpValidation(opts) {
    const res = await validateOtp({
      domain: opts.domain,
      username: opts.username,
      otp: opts.otp,
      contextId: opts.contextId,
    }).catch(() => null);
    if (!res) return { ok: false, code: "URGENCIA_ERROR", error: "Sin respuesta de Urgencias." };
    if (res.ok && res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      if (opts.username && opts.password) {
        await vault.saveCredentials({
          domain: opts.domain,
          username: opts.username,
          password: opts.password,
          facilityId: Number(res.session.facilityId) || 0,
          facilityName: res.session.facilityName || "",
          professionTypeId: Number(res.session.professionTypeId) || 0,
          profileId: Number(res.session.profileId) || 0,
          roleName: res.session.roleName || "",
          storageMode: opts.storageMode,
        });
      }
    }
    return res;
  }

  /** @param {Attention | null | undefined} att */
  function getCachedEpisodes(att) {
    const cleanRun = normalizeUrgenciaRun(att?.rutRaw || att?.rutFormatted || "");
    if (!cleanRun) return null;
    const hit = /** @type {UrgenciaDauEpisode[] | undefined} */ (episodesCache.get(cleanRun));
    return Array.isArray(hit) ? hit : null;
  }

  /**
   * Lists verified DAU episodes for a patient (with 1 automatic reconnect retry on 401/403).
   * @param {Attention | null | undefined} att
   * @param {{ forceRefresh?: boolean }} [opts]
   */
  async function listPatientEpisodes(att, { forceRefresh = false } = {}) {
    const cleanRun = normalizeUrgenciaRun(att?.rutRaw || att?.rutFormatted || "");
    if (!cleanRun) {
      return {
        ok: /** @type {const} */ (false),
        code: "URGENCIA_INVALID_RUT",
        error: "El paciente no tiene RUN válido para consultar Urgencias.",
      };
    }
    if (!forceRefresh) {
      const hit = getCachedEpisodes(att);
      if (hit) return { ok: /** @type {const} */ (true), episodes: hit, fromCache: true };
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const auth = await ensureSession({ forceRefresh: attempt > 0 });
      if (!auth.ok) return auth;
      const res = await searchEpisodes({ session: auth.session, rut: cleanRun }).catch(() => null);
      if (res?.ok && Array.isArray(res.episodes)) {
        episodesCache.set(cleanRun, res.episodes);
        return { ok: /** @type {const} */ (true), episodes: res.episodes, fromCache: false };
      }
      if (res?.code === "URGENCIA_AUTH_REQUIRED" && attempt === 0) {
        await vault.clearActiveSession();
        continue;
      }
      return {
        ok: /** @type {const} */ (false),
        code: String(res?.code || "URGENCIA_ERROR"),
        error: String(res?.error || "No se pudieron consultar atenciones DAU en Urgencias."),
      };
    }
    return { ok: /** @type {const} */ (false), code: "URGENCIA_ERROR", error: "Error consultando Urgencias." };
  }

  /**
   * Downloads an official DAU PDF (cached in bounded LRU; silent reconnect once on 401/403).
   * @param {UrgenciaDauEpisode} episode
   * @param {{ patientName?: string }} [opts]
   */
  async function downloadDauPdf(episode, { patientName = "" } = {}) {
    const cacheKey = `${episode.facilityId}:${episode.admissionId}:${episode.attentionId}`;
    const cached = /** @type {{ bytes: Uint8Array, fileName: string, title: string } | undefined} */ (
      pdfCache.get(cacheKey)
    );
    if (cached) return { ok: /** @type {const} */ (true), ...cached };

    const fileName = buildDauFileName(episode, patientName);
    const title = describeDauDocument(episode);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const auth = await ensureSession({ forceRefresh: attempt > 0 });
      if (!auth.ok) return auth;
      const res = await fetchPdf({
        session: auth.session,
        admissionId: episode.admissionId,
        attentionId: episode.attentionId,
        patientId: episode.patientId,
        facilityId: episode.facilityId,
        fileName,
      }).catch(() => null);
      if (res?.ok && typeof res.base64 === "string" && res.base64) {
        const bytes = base64ToUint8Array(res.base64);
        const entry = { bytes, fileName: res.fileName || fileName, title };
        pdfCache.set(cacheKey, entry);
        return { ok: /** @type {const} */ (true), ...entry };
      }
      if (res?.code === "URGENCIA_AUTH_REQUIRED" && attempt === 0) {
        await vault.clearActiveSession();
        continue;
      }
      return {
        ok: /** @type {const} */ (false),
        code: String(res?.code || "URGENCIA_ERROR"),
        error: String(res?.error || "No se pudo descargar el DAU oficial desde Urgencias."),
      };
    }
    return { ok: /** @type {const} */ (false), code: "URGENCIA_ERROR", error: "Error descargando DAU." };
  }

  /**
   * Downloads a DAU PDF and extracts clean plain text using local pdf.js.
   * @param {UrgenciaDauEpisode} episode
   * @param {{ patientName?: string }} [opts]
   */
  async function extractDauText(episode, opts = {}) {
    const pdfRes = await downloadDauPdf(episode, opts);
    if (!pdfRes.ok) return pdfRes;
    if (typeof extractPdfText !== "function") {
      return { ok: /** @type {const} */ (false), code: "URGENCIA_ERROR", error: "Extractor de texto PDF no disponible." };
    }
    try {
      const text = await extractPdfText(pdfRes.bytes);
      return {
        ok: /** @type {const} */ (true),
        bytes: pdfRes.bytes,
        text: String(text || "").trim(),
        title: pdfRes.title,
        fileName: pdfRes.fileName,
      };
    } catch {
      return {
        ok: /** @type {const} */ (false),
        code: "URGENCIA_ERROR",
        error: "No se pudo extraer el texto del PDF DAU.",
      };
    }
  }

  /** Non-invasive readiness check for Settings Center, Full-Record export, and inline chip preload. */
  async function checkReadiness() {
    const perm = await hasPermission().catch(() => false);
    if (!perm) {
      return { ready: false, hasPermission: false, status: "Sin permiso", hasCredentials: false, activeSession: false };
    }
    const [active, meta] = await Promise.all([
      vault.loadActiveSession().catch(() => null),
      vault.getMetadata().catch(() => ({ hasSavedCredentials: false, storageMode: "local" })),
    ]);
    if (active) {
      return {
        ready: true,
        hasPermission: true,
        status: meta.hasSavedCredentials ? "OK (AES-256)" : "OK (Sesión activa)",
        hasCredentials: Boolean(meta.hasSavedCredentials),
        activeSession: true,
      };
    }
    if (meta.hasSavedCredentials) {
      return {
        ready: true,
        hasPermission: true,
        status: meta.storageMode === "local" ? "OK (Cifrado local)" : "OK (Sesión RAM)",
        hasCredentials: true,
        activeSession: false,
      };
    }
    return {
      ready: false,
      hasPermission: true,
      status: "Sin credenciales",
      hasCredentials: false,
      activeSession: false,
    };
  }

  return {
    vault,
    hasPermission,
    requestPermission,
    ensureSession,
    connectWithCredentials,
    completeProfileSelection,
    completeOtpValidation,
    getCachedEpisodes,
    listPatientEpisodes,
    downloadDauPdf,
    extractDauText,
    checkReadiness,
    clearCache,
  };
}
