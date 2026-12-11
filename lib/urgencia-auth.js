/**
 * Rayen Urgencias (`urgencia.saludenred.cl` / `api.saludenred.cl`)
 * shared transport primitives & native authentication engine:
 *  - Step 1: `POST /api/usuario/login` (Domain + Username + Password)
 *  - Step 1B (when required): `POST /api/emergencyAccess/Validate` (6-digit OTP)
 *  - Step 2: `POST /api/tokenAcceso/` (exchanges ContextId + idPT -> `SDX-TICKET`)
 * UMD module loaded before `lib/urgencia.js` in `background.js` and Node unit tests.
 */
/**
 * @typedef {{
 *   id: string,
 *   professionTypeId: number,
 *   staffId: number,
 *   facilityId: number,
 *   facilityName: string,
 *   profileId: number,
 *   roleName: string,
 *   label: string,
 * }} UrgenciaProfileChoice
 * @typedef {{
 *   token: string,
 *   facilityId: string,
 *   facilityName: string,
 *   staffId: string,
 *   profileId: string,
 *   professionTypeId: string,
 *   roleName: string,
 *   username: string,
 *   domain: string,
 *   expiresAtMs: number,
 * }} UrgenciaSession
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaUrgenciaAuth = /** @type {EloisaUrgenciaAuthApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const URGENCIA_API_ORIGIN = "https://api.saludenred.cl";
  const URGENCIA_WEB_ORIGIN = "https://urgencia.saludenred.cl";
  const URGENCIA_ORIGINS = Object.freeze([`${URGENCIA_API_ORIGIN}/*`]);
  const URGENCIA_HOME_URL = `${URGENCIA_WEB_ORIGIN}/Authentication/#/authentication`;
  const DEFAULT_URGENCIA_DOMAIN = "Hangaroa";
  const DEFAULT_TIMEOUT_MS = 25000;
  // Conservative 55-min session TTL; expired tokens silently re-authenticate via encrypted vault.
  const DEFAULT_SESSION_TTL_MS = 55 * 60 * 1000;

  /** @param {unknown} value @returns {Record<string, unknown>} */
  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? /** @type {Record<string, unknown>} */ (value)
      : {};
  }

  /** @param {unknown} value @returns {boolean} */
  function positiveId(value) {
    return /^[1-9]\d*$/.test(String(value == null ? "" : value).trim());
  }

  /** @param {unknown} left @param {unknown} right @returns {boolean} */
  function sameId(left, right) {
    return positiveId(left) && String(left).trim() === String(right).trim();
  }

  /** @param {unknown} raw @returns {string} */
  function normalizeRun(raw) {
    return String(raw == null ? "" : raw)
      .toUpperCase()
      .replace(/[.\s-]/g, "");
  }

  /** @param {string} body @returns {string} */
  function runVerifier(body) {
    let sum = 0;
    let factor = 2;
    for (let i = body.length - 1; i >= 0; i -= 1) {
      sum += Number(body[i]) * factor;
      factor = factor === 7 ? 2 : factor + 1;
    }
    const rest = 11 - (sum % 11);
    return rest === 11 ? "0" : rest === 10 ? "K" : String(rest);
  }

  /** @param {unknown} raw @returns {boolean} */
  function isValidChileanRun(raw) {
    const clean = normalizeRun(raw);
    return /^[0-9]{6,8}[0-9K]$/.test(clean) && runVerifier(clean.slice(0, -1)) === clean.slice(-1);
  }

  /** @param {unknown} raw @returns {string} */
  function normalizeDateOnly(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
    if (iso) return iso[1];
    const compact = text.match(/^(\d{4})(\d{2})(\d{2})/);
    if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
    return "";
  }

  /** @param {unknown} rawMsg @param {readonly (string | null | undefined)[]} [secrets] */
  function scrubUrgenciaError(rawMsg, secrets = []) {
    let text = String(rawMsg || "Error al comunicar con Urgencias SaludEnRed.")
      .replace(/\s+/g, " ")
      .trim();
    for (const secret of secrets) {
      const s = String(secret || "");
      if (s.length >= 4) text = text.split(s).join("[REDACTED]");
    }
    text = text.replace(/\bSDX-TICKET\s+[A-Za-z0-9._~+/=-]{8,}/gi, "SDX-TICKET [REDACTED]");
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
    return text.slice(0, 260);
  }

  /** @param {string} pathOrUrl */
  function resolveUrgenciaApiUrl(pathOrUrl) {
    const url = new URL(pathOrUrl, URGENCIA_API_ORIGIN);
    if (
      url.origin !== URGENCIA_API_ORIGIN ||
      url.protocol !== "https:" ||
      !url.pathname.startsWith("/api/")
    ) {
      throw new Error("Destino fuera del origen autorizado de Urgencias SaludEnRed.");
    }
    return url.toString();
  }

  /**
   * @param {typeof fetch} fetchImpl
   * @param {string} pathOrUrl
   * @param {{ method?: string, token?: string, body?: unknown, pdf?: boolean, timeoutMs?: number }} [opts]
   */
  async function timedApiFetch(
    fetchImpl,
    pathOrUrl,
    { method = "GET", token = "", body = undefined, pdf = false, timeoutMs = DEFAULT_TIMEOUT_MS } = {}
  ) {
    const safeUrl = resolveUrgenciaApiUrl(pathOrUrl);
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.max(4000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
      : null;
    /** @type {Record<string, string>} */
    const headers = {
      Accept: pdf ? "application/pdf" : "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `SDX-TICKET ${token}`;
    try {
      return await fetchImpl(safeUrl, {
        method: body !== undefined ? "POST" : method,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: controller ? controller.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** @param {unknown} rawProfile */
  function isValidNativeProfile(rawProfile) {
    const profile = asRecord(rawProfile);
    const staff = asRecord(profile.StaffMember);
    return (
      !profile.IsDeleted &&
      !staff.IsDeleted &&
      positiveId(staff.IdStaffMember) &&
      positiveId(staff.IdHealthCareCenter) &&
      positiveId(profile.Id) &&
      Array.isArray(profile.Permissions) &&
      profile.Permissions.length > 0
    );
  }

  /** @param {unknown} rawUsers @returns {UrgenciaProfileChoice[]} */
  function extractProfileChoices(rawUsers) {
    if (!Array.isArray(rawUsers)) return [];
    /** @type {UrgenciaProfileChoice[]} */
    const out = [];
    for (let uIdx = 0; uIdx < rawUsers.length; uIdx += 1) {
      const user = asRecord(rawUsers[uIdx]);
      const profile = asRecord(user.Profile);
      const staff = asRecord(profile.StaffMember);
      if (user.IsDeleted || !isValidNativeProfile(profile)) continue;
      const types = Array.isArray(user.HealthPractitionerTypes) ? user.HealthPractitionerTypes : [];
      const facilityName = String(user.HealthCareCenter || "Establecimiento").trim();
      for (let tIdx = 0; tIdx < types.length; tIdx += 1) {
        const type = asRecord(types[tIdx]);
        if (type.IsDeleted || !positiveId(type.Id)) continue;
        const roleName = String(type.Name || "Profesional").trim();
        out.push({
          id: `${uIdx}:${tIdx}`,
          professionTypeId: Number(type.Id),
          staffId: Number(staff.IdStaffMember),
          facilityId: Number(staff.IdHealthCareCenter),
          facilityName,
          profileId: Number(profile.Id),
          roleName,
          label: `${facilityName} · ${roleName}`,
        });
      }
    }
    return out;
  }

  /**
   * Step 2: Exchanges `ContextId` + chosen `professionTypeId` for a native `SDX-TICKET`.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   contextId: string,
   *   choice: UrgenciaProfileChoice,
   *   username?: string,
   *   domain?: string,
   *   timeoutMs?: number,
   *   now?: () => number,
   * }} opts
   */
  async function selectProfileAndGetTicket({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    contextId,
    choice,
    username = "",
    domain = DEFAULT_URGENCIA_DOMAIN,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => Date.now(),
  }) {
    const cleanCtx = String(contextId || "").trim();
    if (!cleanCtx || cleanCtx.length > 4096 || !choice || !positiveId(choice.professionTypeId)) {
      return {
        ok: false,
        code: "URGENCIA_AUTH_REQUIRED",
        error: "Contexto de acceso de Urgencias vencido o incompleto.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "URGENCIA_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [cleanCtx];
    try {
      const res = await timedApiFetch(fetchImpl, "/api/tokenAcceso/", {
        body: { idPT: Number(choice.professionTypeId), contextId: cleanCtx },
        timeoutMs,
      });
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Rayen Urgencias rechazó el acceso al perfil seleccionado.",
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: `Urgencias respondió HTTP ${res.status} al emitir el ticket de acceso.`,
        };
      }
      const data = asRecord(await res.json().catch(() => null));
      const token = typeof data.EncodedToken === "string" ? data.EncodedToken.trim() : "";
      const profile = asRecord(data.Profile);
      const staff = asRecord(profile.StaffMember);
      if (
        !token ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(token) ||
        !isValidNativeProfile(profile) ||
        !sameId(profile.Id, choice.profileId) ||
        !sameId(staff.IdStaffMember, choice.staffId) ||
        !sameId(staff.IdHealthCareCenter, choice.facilityId)
      ) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Rayen Urgencias no devolvió un ticket de acceso válido para el perfil.",
        };
      }
      /** @type {UrgenciaSession} */
      const session = {
        token,
        facilityId: String(choice.facilityId),
        facilityName: String(choice.facilityName || "").trim(),
        staffId: String(choice.staffId),
        profileId: String(choice.profileId),
        professionTypeId: String(choice.professionTypeId),
        roleName: String(choice.roleName || "").trim(),
        username: String(username || "").trim(),
        domain: String(domain || DEFAULT_URGENCIA_DOMAIN).trim(),
        expiresAtMs: now() + DEFAULT_SESSION_TTL_MS,
      };
      return { ok: true, stage: /** @type {const} */ ("authenticated"), session };
    } catch (err) {
      return {
        ok: false,
        code: "URGENCIA_ERROR",
        error: scrubUrgenciaError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado al obtener ticket de Urgencias."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  /**
   * Resolves preferred/single profile automatically or prompts `select-profile`.
   * @param {{
   *   fetchImpl: typeof fetch,
   *   contextId: string,
   *   choices: UrgenciaProfileChoice[],
   *   username: string,
   *   domain: string,
   *   preferredFacilityId?: number | string | null,
   *   preferredProfessionTypeId?: number | string | null,
   *   timeoutMs?: number,
   *   now?: () => number,
   * }} opts
   */
  async function resolveChoicesOrPrompt({
    fetchImpl,
    contextId,
    choices,
    username,
    domain,
    preferredFacilityId = null,
    preferredProfessionTypeId = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => Date.now(),
  }) {
    if (!choices.length) {
      return {
        ok: false,
        code: "URGENCIA_AUTH_REQUIRED",
        error: "La cuenta no tiene perfiles clínicos habilitados en Urgencias.",
      };
    }
    const prefFac = Number(preferredFacilityId || 0);
    const prefPt = Number(preferredProfessionTypeId || 0);
    const chosen =
      (prefFac > 0 && prefPt > 0
        ? choices.find((c) => c.facilityId === prefFac && c.professionTypeId === prefPt)
        : null) ||
      (prefFac > 0 ? choices.find((c) => c.facilityId === prefFac) : null) ||
      (choices.length === 1 ? choices[0] : null);

    if (!chosen) {
      return {
        ok: true,
        stage: /** @type {const} */ ("select-profile"),
        contextId,
        username,
        domain,
        choices,
      };
    }
    return await selectProfileAndGetTicket({
      fetchImpl,
      contextId,
      choice: chosen,
      username,
      domain,
      timeoutMs,
      now,
    });
  }

  /**
   * Step 1 (+ automatic Step 2 when unambiguous): `POST /api/usuario/login`.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   domain?: string,
   *   username: string,
   *   password: string,
   *   preferredFacilityId?: number | string | null,
   *   preferredProfessionTypeId?: number | string | null,
   *   timeoutMs?: number,
   *   now?: () => number,
   * }} opts
   */
  async function loginWithCredentials({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    domain = DEFAULT_URGENCIA_DOMAIN,
    username,
    password,
    preferredFacilityId = null,
    preferredProfessionTypeId = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => Date.now(),
  }) {
    const cleanDomain = String(domain || DEFAULT_URGENCIA_DOMAIN).trim();
    const cleanUser = String(username || "").trim();
    const cleanPass = String(password || "");
    if (
      !cleanUser ||
      cleanUser.length > 128 ||
      !cleanPass ||
      cleanPass.length > 1024 ||
      !/^[A-Za-z0-9.-]{1,80}$/.test(cleanDomain)
    ) {
      return {
        ok: false,
        code: "URGENCIA_INVALID_CONFIG",
        error: "Ingresa dominio (ej. Hangaroa), usuario y contraseña válidos de Urgencias.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "URGENCIA_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [cleanPass];
    try {
      const res = await timedApiFetch(fetchImpl, "/api/usuario/login", {
        body: {
          Username: cleanUser,
          Password: cleanPass,
          IdFacility: 0,
          Domain: cleanDomain,
          TimeStampOtp: null,
        },
        timeoutMs,
      });
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Rayen Urgencias no confirmó el acceso. Revisa dominio, usuario y contraseña.",
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          code: "URGENCIA_ERROR",
          error: `Urgencias respondió HTTP ${res.status} al iniciar sesión.`,
        };
      }
      const data = asRecord(await res.json().catch(() => null));
      const contextId = typeof data.ContextId === "string" ? data.ContextId.trim() : "";
      if (!contextId || contextId.length > 4096) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Rayen Urgencias no confirmó el acceso. Revisa dominio, usuario y contraseña.",
        };
      }
      secrets.push(contextId);
      if (data.RequiereActivacionMFA || data.StatusMFA === 99998) {
        return {
          ok: false,
          code: "URGENCIA_MFA_SETUP_REQUIRED",
          error: "Tu cuenta requiere activar la verificación multifactor en urgencia.saludenred.cl.",
        };
      }
      if (data.StatusMFA === 99999) {
        return {
          ok: true,
          stage: /** @type {const} */ ("mfa-otp"),
          contextId,
          username: cleanUser,
          domain: cleanDomain,
        };
      }
      if (data.StatusMFA !== 200) {
        return {
          ok: false,
          code: "URGENCIA_AUTH_REQUIRED",
          error: "Rayen Urgencias no confirmó el acceso. Revisa dominio, usuario y contraseña.",
        };
      }
      const choices = extractProfileChoices(data.Usuarios);
      return await resolveChoicesOrPrompt({
        fetchImpl,
        contextId,
        choices,
        username: cleanUser,
        domain: cleanDomain,
        preferredFacilityId,
        preferredProfessionTypeId,
        timeoutMs,
        now,
      });
    } catch (err) {
      return {
        ok: false,
        code: "URGENCIA_ERROR",
        error: scrubUrgenciaError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado al iniciar sesión en Urgencias."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  /**
   * Validates a 6-digit MFA OTP (`POST /api/emergencyAccess/Validate`) and completes ticket exchange.
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   username: string,
   *   domain?: string,
   *   otp: string,
   *   contextId: string,
   *   preferredFacilityId?: number | string | null,
   *   preferredProfessionTypeId?: number | string | null,
   *   timeoutMs?: number,
   *   now?: () => number,
   * }} opts
   */
  async function validateOtpAndComplete({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    username,
    domain = DEFAULT_URGENCIA_DOMAIN,
    otp,
    contextId,
    preferredFacilityId = null,
    preferredProfessionTypeId = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    now = () => Date.now(),
  }) {
    const cleanOtp = String(otp || "").replace(/\s+/g, "");
    const cleanCtx = String(contextId || "").trim();
    const cleanUser = String(username || "").trim();
    if (!/^\d{6}$/.test(cleanOtp) || !cleanCtx || !cleanUser) {
      return {
        ok: false,
        code: "URGENCIA_MFA_INVALID",
        error: "Ingresa un código de verificación válido de 6 dígitos.",
      };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "URGENCIA_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [cleanCtx, cleanOtp];
    try {
      const res = await timedApiFetch(fetchImpl, "/api/emergencyAccess/Validate", {
        body: { LoginName: cleanUser, Codigo: cleanOtp, ContextId: cleanCtx },
        timeoutMs,
      });
      if (!res.ok) {
        return {
          ok: false,
          code: "URGENCIA_MFA_INVALID",
          error: "Rayen Urgencias no confirmó el código de verificación.",
        };
      }
      const raw = await res.json().catch(() => null);
      const first = asRecord(Array.isArray(raw) ? raw[0] : raw);
      if (first.Valido !== true) {
        return {
          ok: false,
          code: "URGENCIA_MFA_INVALID",
          error: "Código de verificación incorrecto o vencido.",
        };
      }
      const choices = extractProfileChoices(first.Usuarios || first.usuarios);
      return await resolveChoicesOrPrompt({
        fetchImpl,
        contextId: cleanCtx,
        choices,
        username: cleanUser,
        domain: String(domain || DEFAULT_URGENCIA_DOMAIN).trim(),
        preferredFacilityId,
        preferredProfessionTypeId,
        timeoutMs,
        now,
      });
    } catch (err) {
      return {
        ok: false,
        code: "URGENCIA_ERROR",
        error: scrubUrgenciaError(err instanceof Error ? err.message : String(err), secrets),
      };
    }
  }

  return {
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
  };
});
