/**
 * Ficha Médico auto-session & hospitalization reports client for the Side Panel.
 *
 * Authentication precedence (zero friction + fail-closed):
 *  1. Valid non-expired 24 h `HSP` session already cached in RAM / session storage.
 *  2. Live Chrome session on `fichamedico.rayensalud.cl` (`GET /api/auth/session`, MMRAD style).
 *  3. Automatic silent login with locally encrypted AES-256-GCM credentials (`ui/fichamedico-vault.js`).
 *
 * Single-flight session coalescing prevents duplicate `/api/login` calls when the Detail View,
 * Unified Results modal, and Record Export query episodes concurrently.
 */
import { base64ToUint8Array } from "./binary.js";
import {
  normalizeHospitalizationRun,
  describeHospitalizationDocument,
  buildHospitalizationFileName,
} from "../lib/clinical/fichamedico.js";

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import { HospitalizationEpisode, HospitalizationReportType } from "../lib/clinical/fichamedico.js"
 * @import { FichaMedicoCredStorageMode, FichaMedicoSessionRecord } from "./fichamedico-vault.js"
 * @typedef {{ has: (key: string) => boolean, get: (key: string) => unknown, set: (key: string, value: unknown) => void, clear: () => void }} LruCacheLike
 * @typedef {{ ok: boolean, code?: string, error?: string, stage?: string, session?: FichaMedicoSessionRecord, mfaToken?: string, pendingFacility?: Record<string, unknown>, userId?: number, firstToken?: string, fullName?: string, facilities?: Array<Record<string, unknown>> }} FichaMedicoAuthReply
 */

const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d];

/** @param {Uint8Array} bytes */
function isPdfBytes(bytes) {
  return bytes.length >= 5 && PDF_SIGNATURE.every((b, i) => bytes[i] === b);
}

/**
 * @param {{
 *   LruCache: new (maxEntries?: number) => LruCacheLike,
 *   vault: ReturnType<typeof import("./fichamedico-vault.js").createFichaMedicoVault>,
 *   hasPermission: () => Promise<boolean>,
 *   requestPermission: () => Promise<boolean>,
 *   probeSession: () => Promise<{ ok?: boolean, code?: string, error?: string, session?: FichaMedicoSessionRecord } | null>,
 *   login: (payload: Record<string, unknown>) => Promise<FichaMedicoAuthReply | null>,
 *   selectFacility: (payload: Record<string, unknown>) => Promise<FichaMedicoAuthReply | null>,
 *   validateMfa: (payload: Record<string, unknown>) => Promise<FichaMedicoAuthReply | null>,
 *   searchEpisodes: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, code?: string, error?: string, episodes?: HospitalizationEpisode[] } | null>,
 *   fetchPdf: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, code?: string, error?: string, base64?: string, fileName?: string } | null>,
 *   extractPdfText?: ((bytes: Uint8Array) => Promise<string>) | null,
 * }} deps
 */
export function createFichaMedicoClient({
  LruCache,
  vault,
  hasPermission,
  requestPermission,
  probeSession,
  login,
  selectFacility,
  validateMfa,
  searchEpisodes,
  fetchPdf,
  extractPdfText = null,
}) {
  const episodesCache = new LruCache(24);
  const pdfCache = new LruCache(12);
  /** @type {Promise<{ ok: true, session: FichaMedicoSessionRecord } | { ok: false, code: string, error: string, stage?: string, pending?: FichaMedicoAuthReply }> | null} */
  let sessionInFlight = null;

  /** @param {boolean} [clearSession] */
  function clearCache(clearSession = false) {
    episodesCache.clear();
    pdfCache.clear();
    if (clearSession) void vault.clearVolatileSession();
  }

  /**
   * Resolves an active Ficha Médico session (cached -> live browser -> encrypted auto-login).
   * Never prompts for permissions or UI dialogs; callers decide whether to show setup UI.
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
          code: "FICHAMEDICO_PERMISSION_DENIED",
          error: "Autoriza el acceso a fichamedico.rayensalud.cl para ver informes de hospitalización.",
        };
      }

      // 1) Try live browser session first (MMRAD style: zero credentials needed if open in Chrome)
      const probed = await probeSession().catch(() => null);
      if (probed?.ok && probed.session) {
        await vault.saveActiveSession(probed.session);
        return { ok: /** @type {const} */ (true), session: probed.session };
      }

      if (!allowCredentialAutoLogin) {
        return {
          ok: /** @type {const} */ (false),
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: (probed && probed.error) || "Sin sesión activa en fichamedico.rayensalud.cl.",
        };
      }

      // 2) Automatic silent login via encrypted local/session credentials
      const creds = await vault.loadCredentials();
      if (!creds) {
        return {
          ok: /** @type {const} */ (false),
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "Conecta Ficha Médico (sesión abierta o credenciales cifradas) para ver hospitalizaciones.",
        };
      }

      const authRes = await login({
        user: creds.user,
        password: creds.password,
        preferredFacilityId: creds.facilityId || null,
        preferredRoleId: creds.roleId || null,
      }).catch(() => null);

      if (authRes?.ok && authRes.stage === "authenticated" && authRes.session) {
        await vault.saveActiveSession(authRes.session);
        return { ok: /** @type {const} */ (true), session: authRes.session };
      }
      if (authRes?.ok && (authRes.stage === "mfa-otp" || authRes.stage === "select-facility")) {
        return {
          ok: /** @type {const} */ (false),
          code: "FICHAMEDICO_INTERACTIVE_REQUIRED",
          stage: authRes.stage,
          pending: authRes,
          error:
            authRes.stage === "mfa-otp"
              ? "Ficha Médico solicita tu código de verificación de 6 dígitos (MFA)."
              : "Selecciona tu establecimiento y rol en Ficha Médico.",
        };
      }
      return {
        ok: /** @type {const} */ (false),
        code: String(authRes?.code || "FICHAMEDICO_AUTH_REQUIRED"),
        error: String(authRes?.error || "No se pudo iniciar sesión automáticamente en Ficha Médico."),
      };
    })().finally(() => {
      sessionInFlight = null;
    });

    return await sessionInFlight;
  }

  /**
   * Interactive login initiated from the modal setup card; saves encrypted credentials on success.
   * @param {{ user: string, password: string, storageMode: FichaMedicoCredStorageMode, preferredFacilityId?: number, preferredRoleId?: number }} opts
   */
  async function connectWithCredentials({
    user,
    password,
    storageMode,
    preferredFacilityId = 0,
    preferredRoleId = 0,
  }) {
    if (!(await hasPermission())) {
      const granted = await requestPermission();
      if (!granted) {
        return {
          ok: false,
          code: "FICHAMEDICO_PERMISSION_DENIED",
          error: "Permiso de acceso a fichamedico.rayensalud.cl no otorgado.",
        };
      }
    }
    const res = await login({
      user,
      password,
      preferredFacilityId: preferredFacilityId || null,
      preferredRoleId: preferredRoleId || null,
    }).catch(() => null);

    if (!res) {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Sin respuesta del puente Ficha Médico." };
    }
    if (!res.ok) return res;

    if (res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      const saved = await vault.saveCredentials({
        user,
        password,
        facilityId: Number(res.session.facilityId) || 0,
        facilityName: res.session.facilityName || "",
        roleId: Number(res.session.practitionerRoleId) || 0,
        roleName: res.session.role || "",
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
   * Completes Step 2 facility/role selection and encrypts credentials if authenticated.
   * @param {{
   *   user: string,
   *   password: string,
   *   storageMode: FichaMedicoCredStorageMode,
   *   domain: string,
   *   facilityId: number,
   *   facilityName: string,
   *   roleId: number,
   *   roleName: string,
   *   userId: number,
   *   firstToken: string,
   *   fullName: string,
   * }} opts
   */
  async function completeFacilitySelection(opts) {
    const res = await selectFacility({
      domain: opts.domain,
      facilityId: opts.facilityId,
      facilityName: opts.facilityName,
      roleId: opts.roleId,
      roleName: opts.roleName,
      userId: opts.userId,
      firstToken: opts.firstToken,
      fullName: opts.fullName,
    }).catch(() => null);
    if (!res) return { ok: false, code: "FICHAMEDICO_ERROR", error: "Sin respuesta de Ficha Médico." };
    if (!res.ok) return res;
    if (res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      if (opts.user && opts.password) {
        await vault.saveCredentials({
          user: opts.user,
          password: opts.password,
          facilityId: opts.facilityId,
          facilityName: opts.facilityName,
          roleId: opts.roleId,
          roleName: opts.roleName,
          storageMode: opts.storageMode,
        });
      }
    }
    return res;
  }

  /**
   * Validates 6-digit MFA code and persists encrypted credentials on success.
   * @param {{
   *   code: string,
   *   mfaToken: string,
   *   pendingFacility: Record<string, unknown>,
   *   user?: string,
   *   password?: string,
   *   storageMode?: FichaMedicoCredStorageMode,
   * }} opts
   */
  async function submitMfaOtp({ code, mfaToken, pendingFacility, user = "", password = "", storageMode = "local" }) {
    const res = await validateMfa({ code, mfaToken, pendingFacility }).catch(() => null);
    if (!res) return { ok: false, code: "FICHAMEDICO_ERROR", error: "Sin respuesta de Ficha Médico." };
    if (!res.ok) return res;
    if (res.stage === "authenticated" && res.session) {
      await vault.saveActiveSession(res.session);
      if (user && password) {
        await vault.saveCredentials({
          user,
          password,
          facilityId: Number(res.session.facilityId) || 0,
          facilityName: res.session.facilityName || "",
          roleId: Number(res.session.practitionerRoleId) || 0,
          roleName: res.session.role || "",
          storageMode,
        });
      }
    }
    return res;
  }

  /**
   * Lists hospitalization episodes for a patient (cached by RUN; auto-renews session once on 401/403).
   * @param {Attention | null | undefined} att
   * @param {{ forceRefresh?: boolean }} [opts]
   * @returns {Promise<{ ok: true, episodes: HospitalizationEpisode[], session: FichaMedicoSessionRecord } | { ok: false, code: string, error: string, stage?: string, pending?: FichaMedicoAuthReply }>}
   */
  async function listPatientEpisodes(att, { forceRefresh = false } = {}) {
    const run = normalizeHospitalizationRun(att?.rutFormatted || att?.rutRaw || "");
    if (!run) {
      return { ok: false, code: "FICHAMEDICO_INVALID_RUT", error: "Paciente sin RUN válido para Ficha Médico." };
    }
    const auth = await ensureSession({ forceRefresh: false });
    if (!auth.ok) return auth;
    if (!forceRefresh && episodesCache.has(run)) {
      const cached = /** @type {HospitalizationEpisode[]} */ (episodesCache.get(run));
      return { ok: true, episodes: cached, session: auth.session };
    }

    let currentSession = auth.session;
    let res = await searchEpisodes({ session: currentSession, rut: run }).catch(() => null);
    if (res && !res.ok && res.code === "FICHAMEDICO_AUTH_REQUIRED") {
      await vault.clearActiveSession();
      const renewed = await ensureSession({ forceRefresh: true });
      if (!renewed.ok) return renewed;
      currentSession = renewed.session;
      res = await searchEpisodes({ session: currentSession, rut: run }).catch(() => null);
    }
    if (!res || !res.ok) {
      return {
        ok: false,
        code: String(res?.code || "FICHAMEDICO_ERROR"),
        error: String(res?.error || "No se pudieron consultar los informes de hospitalización."),
      };
    }
    const episodes = Array.isArray(res.episodes) ? res.episodes : [];
    episodesCache.set(run, episodes);
    return { ok: true, episodes, session: currentSession };
  }

  /** Returns cached hospitalization episodes synchronously for inline Detail View rendering (zero network). @param {Attention | null | undefined} att */
  function getCachedEpisodes(att) {
    const run = normalizeHospitalizationRun(att?.rutFormatted || att?.rutRaw || "");
    if (!run || !episodesCache.has(run)) return null;
    return /** @type {HospitalizationEpisode[]} */ (episodesCache.get(run));
  }

  /**
   * Downloads an official hospitalization PDF (`epicrisis` | `nursing-epicrisis` | `history` | `pharmacological`).
   * @param {HospitalizationEpisode} episode
   * @param {HospitalizationReportType} [reportType]
   * @param {{ patientName?: string, forceRefresh?: boolean }} [opts]
   */
  async function downloadReportPdf(episode, reportType = "epicrisis", { patientName = "", forceRefresh = false } = {}) {
    const cacheKey = `${episode.encId}:${reportType}`;
    const title = describeHospitalizationDocument(episode, reportType);
    const fileName = buildHospitalizationFileName(episode, reportType, patientName);
    if (!forceRefresh && pdfCache.has(cacheKey)) {
      const bytes = /** @type {Uint8Array} */ (pdfCache.get(cacheKey));
      return { ok: /** @type {const} */ (true), bytes, title, fileName };
    }
    const auth = await ensureSession({ forceRefresh: false });
    if (!auth.ok) return auth;

    /** @param {FichaMedicoSessionRecord} sess */
    const callFetch = (sess) =>
      fetchPdf({
        session: sess,
        encId: episode.encId,
        reportType,
        startPeriod: episode.startPeriod,
        endPeriod: episode.endPeriod,
        facilityId: episode.facilityId,
        fileName,
      }).catch(() => null);

    let res = await callFetch(auth.session);
    if (res && !res.ok && res.code === "FICHAMEDICO_AUTH_REQUIRED") {
      await vault.clearActiveSession();
      const renewed = await ensureSession({ forceRefresh: true });
      if (!renewed.ok) return renewed;
      res = await callFetch(renewed.session);
    }
    if (!res || !res.ok || !res.base64) {
      return {
        ok: /** @type {const} */ (false),
        code: String(res?.code || "FICHAMEDICO_ERROR"),
        error: String(res?.error || "No se pudo descargar el informe PDF desde Ficha Médico."),
      };
    }
    const bytes = base64ToUint8Array(res.base64);
    if (!isPdfBytes(bytes)) {
      return {
        ok: /** @type {const} */ (false),
        code: "FICHAMEDICO_REPORT_NOT_AVAILABLE",
        error: "El archivo recibido no es un PDF válido.",
      };
    }
    pdfCache.set(cacheKey, bytes);
    return { ok: /** @type {const} */ (true), bytes, title, fileName: res.fileName || fileName };
  }

  /**
   * Downloads the official PDF and extracts clean plain text locally for clipboard / Anamnesis.
   * @param {HospitalizationEpisode} episode
   * @param {HospitalizationReportType} [reportType]
   * @param {{ patientName?: string }} [opts]
   */
  async function extractReportText(episode, reportType = "epicrisis", opts = {}) {
    const pdf = await downloadReportPdf(episode, reportType, opts);
    if (!pdf.ok) return pdf;
    if (typeof extractPdfText !== "function") {
      return { ok: /** @type {const} */ (true), bytes: pdf.bytes, text: "", title: pdf.title, fileName: pdf.fileName };
    }
    const text = await extractPdfText(pdf.bytes).catch(() => "");
    return { ok: /** @type {const} */ (true), bytes: pdf.bytes, text, title: pdf.title, fileName: pdf.fileName };
  }

  /** Zero-network readiness check for background preloading & Settings Center. */
  async function checkReadiness() {
    const granted = await hasPermission().catch(() => false);
    if (!granted) return { ready: false, status: "Sin permiso", hasPermission: false, hasSavedCredentials: false, sessionActive: false };
    const [active, meta] = await Promise.all([vault.loadActiveSession(), vault.getMetadata()]);
    if (active) {
      return {
        ready: true,
        status: active.source === "browser" ? "Sesión navegador activa" : "Sesión activa (24 h)",
        hasPermission: true,
        hasSavedCredentials: meta.hasSavedCredentials,
        sessionActive: true,
        facilityName: active.facilityName || meta.facilityName,
        role: active.role || meta.roleName,
      };
    }
    if (meta.hasSavedCredentials) {
      return {
        ready: true,
        status: meta.storageMode === "local" ? "Cifrado AES-256 (auto)" : "Credenciales en RAM",
        hasPermission: true,
        hasSavedCredentials: true,
        sessionActive: false,
        facilityName: meta.facilityName,
        role: meta.roleName,
      };
    }
    return {
      ready: false,
      status: "Sin configurar",
      hasPermission: true,
      hasSavedCredentials: false,
      sessionActive: false,
    };
  }

  return {
    vault,
    hasPermission,
    requestPermission,
    ensureSession,
    connectWithCredentials,
    completeFacilitySelection,
    submitMfaOtp,
    listPatientEpisodes,
    getCachedEpisodes,
    downloadReportPdf,
    extractReportText,
    checkReadiness,
    clearCache,
  };
}
