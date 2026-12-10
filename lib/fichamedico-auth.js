/**
 * Rayen Ficha Médico (`fichamedico.rayensalud.cl` / `fichamedicoback.rayensalud.cl`)
 * shared transport primitives & authentication engine (browser session probe,
 * 2-step credentials login, facility/role picker, and MFA OTP validation).
 * UMD module loaded before `lib/fichamedico.js` in `background.js` and Node tests.
 */
/**
 * @typedef {{
 *   token: string,
 *   expirationDate: string,
 *   expiresAtMs: number | null,
 *   facilityId: string,
 *   facilityName: string,
 *   practitionerId: string,
 *   practitionerRoleId: string,
 *   userId: string,
 *   fullName: string,
 *   role: string,
 *   source: "browser" | "credentials",
 * }} FichaMedicoSession
 * @typedef {{ roleId: number, roleName: string }} FichaMedicoRoleOption
 * @typedef {{ facilityId: number, facilityName: string, domain: string, roles: FichaMedicoRoleOption[] }} FichaMedicoFacilityOption
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaFichaMedicoAuth = /** @type {EloisaFichaMedicoAuthApi} */ (/** @type {unknown} */ (api));
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const FICHAMEDICO_WEB_ORIGIN = "https://fichamedico.rayensalud.cl";
  const FICHAMEDICO_API_ORIGIN = "https://fichamedicoback.rayensalud.cl";
  const FICHAMEDICO_ORIGINS = Object.freeze([
    `${FICHAMEDICO_WEB_ORIGIN}/*`,
    `${FICHAMEDICO_API_ORIGIN}/*`,
  ]);
  const FICHAMEDICO_HOME_URL = `${FICHAMEDICO_WEB_ORIGIN}/`;
  const DEFAULT_TIMEOUT_MS = 25000;

  /** @param {unknown} value @returns {Record<string, unknown>} */
  function asRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value)
      ? /** @type {Record<string, unknown>} */ (value)
      : {};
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

  /** @param {unknown} value @returns {boolean} */
  function isNumericId(value) {
    return /^\d+$/.test(String(value == null ? "" : value).trim());
  }

  /** @param {unknown} value @returns {string} */
  function normalizeDateOnly(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    if (/(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) {
      const ts = Date.parse(raw);
      if (Number.isFinite(ts)) {
        try {
          /** @type {Record<string, string>} */
          const parts = {};
          for (const part of new Intl.DateTimeFormat("en-US", {
            timeZone: "Pacific/Easter",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).formatToParts(ts)) {
            parts[part.type] = part.value;
          }
          if (parts.year && parts.month && parts.day) {
            return `${parts.year}-${parts.month}-${parts.day}`;
          }
        } catch {
          // Fall through to ISO prefix parse
        }
      }
    }
    const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:T|\s|$)/);
    return match ? match[1] : "";
  }

  /** @param {unknown} value @returns {number | null} */
  function normalizeSessionExpiry(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value <= 0) return null;
      return value > 10_000_000_000 ? Math.round(value) : Math.round(value * 1000);
    }
    const raw = String(value || "").trim();
    if (!raw) return null;
    const ts = Date.parse(raw);
    return Number.isFinite(ts) ? ts : null;
  }

  /** @param {unknown} rawMsg @param {readonly (string | null | undefined)[]} [secrets] */
  function scrubFichaMedicoError(rawMsg, secrets = []) {
    let text = String(rawMsg || "Error al comunicar con Ficha Médico.").replace(/\s+/g, " ").trim();
    for (const secret of secrets) {
      const s = String(secret || "");
      if (s.length >= 4) text = text.split(s).join("[REDACTED]");
    }
    text = text.replace(/\bHSP\s+[A-Za-z0-9._~+/=-]{8,}/gi, "HSP [REDACTED]");
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
    return text.slice(0, 260);
  }

  /** @param {string} url @param {string} allowedOrigin */
  function assertAllowedOrigin(url, allowedOrigin) {
    const parsed = new URL(url);
    if (parsed.origin !== allowedOrigin || parsed.protocol !== "https:") {
      throw new Error("Destino fuera del origen autorizado de Ficha Médico.");
    }
    return parsed.toString();
  }

  /**
   * @param {typeof fetch} fetchImpl
   * @param {string} url
   * @param {string} allowedOrigin
   * @param {RequestInit} [init]
   * @param {number} [timeoutMs]
   */
  async function timedFetch(fetchImpl, url, allowedOrigin, init = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const safeUrl = assertAllowedOrigin(url, allowedOrigin);
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), Math.max(4000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
      : null;
    try {
      return await fetchImpl(safeUrl, {
        cache: "no-store",
        ...init,
        signal: controller ? controller.signal : init.signal,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** @param {unknown} raw @param {"browser" | "credentials"} source @param {{ facilityName?: string, role?: string, fullName?: string }} [fallback] @returns {FichaMedicoSession | null} */
  function normalizeSessionObject(raw, source, fallback = {}) {
    const s = asRecord(raw);
    const token = String(s.token || "").trim();
    const facilityId = String(s.facilityId ?? "").trim();
    const practitionerId = String(s.healthCarePractitionerId ?? s.practitionerId ?? "").trim();
    const practitionerRoleId = String(s.healthCarePractitionerRoleId ?? s.practitionerRoleId ?? "").trim();
    if (!token || !isNumericId(facilityId) || !isNumericId(practitionerId)) return null;
    const expirationDate = String(s.expirationDate || s.expiresAt || "").trim();
    const expiresAtMs = normalizeSessionExpiry(s.expirationDate ?? s.expiresAt ?? s.expires);
    if (expiresAtMs != null && expiresAtMs <= Date.now()) return null;
    return {
      token,
      expirationDate,
      expiresAtMs,
      facilityId,
      facilityName: String(s.facilityName || fallback.facilityName || "").trim(),
      practitionerId,
      practitionerRoleId: isNumericId(practitionerRoleId) ? practitionerRoleId : "",
      userId: String(s.userId ?? "").trim(),
      fullName: String(s.fullName || fallback.fullName || "").replace(/\s+/g, " ").trim(),
      role: String(s.role || s.roleName || fallback.role || "").trim(),
      source,
    };
  }

  /** @param {unknown} rawList @returns {FichaMedicoFacilityOption[]} */
  function normalizeFacilitiesRol(rawList) {
    if (!Array.isArray(rawList)) return [];
    /** @type {FichaMedicoFacilityOption[]} */
    const out = [];
    for (const item of rawList) {
      const rec = asRecord(item);
      const fac = asRecord(rec.facility);
      const facId = Number(fac.id);
      const facName = String(fac.name || "").trim();
      const domain = String(fac.domain || "").trim();
      if (!Number.isFinite(facId) || facId <= 0 || !facName) continue;
      const rawRoles = Array.isArray(rec.practitionerRoleList) ? rec.practitionerRoleList : [];
      const roles = rawRoles
        .map((r) => {
          const rr = asRecord(r);
          const roleId = Number(rr.id);
          const roleName = String(rr.name || "").trim();
          return Number.isFinite(roleId) && roleId > 0 && roleName ? { roleId, roleName } : null;
        })
        .filter(/** @returns {r is FichaMedicoRoleOption} */ (r) => Boolean(r));
      if (!roles.length) continue;
      out.push({ facilityId: facId, facilityName: facName, domain, roles });
    }
    return out;
  }

  /**
   * Probes the live browser session on `https://fichamedico.rayensalud.cl/api/auth/session`
   * (zero stored credentials needed when already logged in on Chrome, identical to MMRAD).
   * @param {{ fetchImpl?: typeof fetch | null, timeoutMs?: number }} [opts]
   */
  async function probeBrowserSession({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    timeoutMs = 12000,
  } = {}) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Fetch no disponible." };
    }
    try {
      const res = await timedFetch(
        fetchImpl,
        `${FICHAMEDICO_WEB_ORIGIN}/api/auth/session`,
        FICHAMEDICO_WEB_ORIGIN,
        { method: "GET", credentials: "include", headers: { Accept: "application/json" } },
        timeoutMs
      );
      if (!res.ok) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "No hay sesión activa en fichamedico.rayensalud.cl.",
        };
      }
      const payload = asRecord(await res.json().catch(() => null));
      const session = payload.ok !== false ? normalizeSessionObject(payload.session, "browser") : null;
      if (!session) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "No se encontró una sesión activa en Ficha Médico.",
        };
      }
      return { ok: true, session };
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado verificando sesión de Ficha Médico."
            : err instanceof Error
              ? err.message
              : String(err)
        ),
      };
    }
  }

  /**
   * Step 2 of Rayen Ficha Médico login (`POST /api/login/accessFacility`).
   * @param {{
   *   fetchImpl: typeof fetch,
   *   domain: string,
   *   facilityId: number | string,
   *   facilityName?: string,
   *   roleId: number | string,
   *   roleName?: string,
   *   userId: number | string,
   *   firstToken: string,
   *   fullName?: string,
   *   skipMfa?: boolean,
   *   timeoutMs?: number,
   * }} opts
   */
  async function completeFacilityAccess({
    fetchImpl,
    domain,
    facilityId,
    facilityName = "",
    roleId,
    roleName = "",
    userId,
    firstToken,
    fullName = "",
    skipMfa = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const secrets = [firstToken];
    try {
      const res = await timedFetch(
        fetchImpl,
        `${FICHAMEDICO_API_ORIGIN}/api/login/accessFacility`,
        FICHAMEDICO_API_ORIGIN,
        {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            domain: String(domain || ""),
            facilityId: Number(facilityId),
            healthCarePractitionerRoleId: Number(roleId),
            userId: Number(userId),
            firstToken: String(firstToken || ""),
            skipMfa: Boolean(skipMfa),
          }),
        },
        timeoutMs
      );
      if (!res.ok) {
        return {
          ok: false,
          code: res.status === 401 || res.status === 403 ? "FICHAMEDICO_AUTH_REQUIRED" : "FICHAMEDICO_ERROR",
          error: `Ficha Médico respondió HTTP ${res.status} al seleccionar establecimiento.`,
        };
      }
      const data = asRecord(await res.json().catch(() => null));
      if (data.responseStatus !== 0) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: scrubFichaMedicoError(String(data.message || "Acceso al establecimiento rechazado."), secrets),
        };
      }
      const mfa = asRecord(data.mfaAuthenticator);
      if (mfa.mfaActivationRequired) {
        return {
          ok: false,
          code: "FICHAMEDICO_MFA_SETUP_REQUIRED",
          error: "Tu cuenta requiere activar la verificación multifactor en fichamedico.rayensalud.cl.",
        };
      }
      if (mfa.mfaRequired && typeof mfa.mfaToken === "string" && mfa.mfaToken) {
        return {
          ok: true,
          stage: /** @type {const} */ ("mfa-otp"),
          mfaToken: mfa.mfaToken,
          pendingFacility: {
            domain: String(domain || ""),
            facilityId: Number(facilityId),
            facilityName: String(facilityName || ""),
            roleId: Number(roleId),
            roleName: String(roleName || ""),
            userId: Number(userId),
            firstToken: String(firstToken || ""),
            fullName: String(fullName || ""),
          },
        };
      }
      const session = normalizeSessionObject(data.secondTokenInformation, "credentials", {
        facilityName,
        role: roleName,
        fullName,
      });
      if (!session) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: scrubFichaMedicoError(
            String(data.message || "Ficha Médico no entregó un token de sesión válido."),
            secrets
          ),
        };
      }
      return { ok: true, stage: /** @type {const} */ ("authenticated"), session };
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(err instanceof Error ? err.message : String(err), secrets),
      };
    }
  }

  /**
   * Step 1 + automatic Step 2 of Rayen Ficha Médico login (`POST /api/login`).
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   user: string,
   *   password: string,
   *   preferredFacilityId?: number | string | null,
   *   preferredRoleId?: number | string | null,
   *   timeoutMs?: number,
   * }} opts
   */
  async function loginWithCredentials({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    user,
    password,
    preferredFacilityId = null,
    preferredRoleId = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const cleanUser = String(user || "").trim();
    const cleanPass = String(password || "");
    if (!cleanUser || !cleanPass) {
      return { ok: false, code: "FICHAMEDICO_INVALID_CONFIG", error: "Ingresa usuario y contraseña de Ficha Médico." };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [cleanPass];
    try {
      const res = await timedFetch(
        fetchImpl,
        `${FICHAMEDICO_API_ORIGIN}/api/login`,
        FICHAMEDICO_API_ORIGIN,
        {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ user: cleanUser, password: cleanPass }),
        },
        timeoutMs
      );
      if (!res.ok) {
        return {
          ok: false,
          code: res.status === 401 || res.status === 403 ? "FICHAMEDICO_AUTH_REQUIRED" : "FICHAMEDICO_ERROR",
          error: `Ficha Médico respondió HTTP ${res.status} al iniciar sesión.`,
        };
      }
      const data = asRecord(await res.json().catch(() => null));
      if (data.responseStatus !== 0) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: scrubFichaMedicoError(String(data.message || "Usuario o contraseña inválido."), secrets),
        };
      }
      if (data.mustChangePassword) {
        return {
          ok: false,
          code: "FICHAMEDICO_PASSWORD_CHANGE_REQUIRED",
          error: "Tu cuenta requiere cambiar la contraseña en fichamedico.rayensalud.cl.",
        };
      }
      const firstToken = String(data.token || "").trim();
      const userId = Number(data.userId);
      const hcp = asRecord(data.healthCarePractitioner);
      const fullName = String(hcp.fullName || "").replace(/\s+/g, " ").trim();
      const facilities = normalizeFacilitiesRol(data.facilitiesRol);
      if (!firstToken || !Number.isFinite(userId) || userId <= 0 || !facilities.length) {
        return {
          ok: false,
          code: "FICHAMEDICO_AUTH_REQUIRED",
          error: "La cuenta no tiene establecimientos o roles clínicos habilitados en Ficha Médico.",
        };
      }
      secrets.push(firstToken);

      const prefFacNum = Number(preferredFacilityId || 0);
      const prefRoleNum = Number(preferredRoleId || 0);
      const chosenFac =
        (prefFacNum > 0 ? facilities.find((f) => f.facilityId === prefFacNum) : null) ||
        (facilities.length === 1 ? facilities[0] : null);
      const chosenRole = chosenFac
        ? (prefRoleNum > 0 ? chosenFac.roles.find((r) => r.roleId === prefRoleNum) : null) ||
          (chosenFac.roles.length === 1 ? chosenFac.roles[0] : null)
        : null;

      if (!chosenFac || !chosenRole) {
        return {
          ok: true,
          stage: /** @type {const} */ ("select-facility"),
          userId,
          firstToken,
          fullName,
          facilities,
        };
      }

      return await completeFacilityAccess({
        fetchImpl,
        domain: chosenFac.domain,
        facilityId: chosenFac.facilityId,
        facilityName: chosenFac.facilityName,
        roleId: chosenRole.roleId,
        roleName: chosenRole.roleName,
        userId,
        firstToken,
        fullName,
        skipMfa: false,
        timeoutMs,
      });
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(
          err instanceof Error && err.name === "AbortError"
            ? "Tiempo de espera agotado al iniciar sesión en Ficha Médico."
            : err instanceof Error
              ? err.message
              : String(err),
          secrets
        ),
      };
    }
  }

  /**
   * Validates a 6-digit Authenticator OTP and completes facility access (`skipMfa: true`).
   * @param {{
   *   fetchImpl?: typeof fetch | null,
   *   code: string,
   *   mfaToken: string,
   *   pendingFacility: { domain: string, facilityId: number, facilityName: string, roleId: number, roleName: string, userId: number, firstToken: string, fullName: string },
   *   timeoutMs?: number,
   * }} opts
   */
  async function validateMfaAndComplete({
    fetchImpl = typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null,
    code,
    mfaToken,
    pendingFacility,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  }) {
    const cleanCode = String(code || "").replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleanCode) || !mfaToken || !pendingFacility) {
      return { ok: false, code: "FICHAMEDICO_MFA_INVALID", error: "Ingresa un código de verificación válido de 6 dígitos." };
    }
    if (typeof fetchImpl !== "function") {
      return { ok: false, code: "FICHAMEDICO_ERROR", error: "Fetch no disponible." };
    }
    const secrets = [mfaToken, pendingFacility.firstToken];
    try {
      const res = await timedFetch(
        fetchImpl,
        `${FICHAMEDICO_API_ORIGIN}/api/login/mfaAuthenticator/validate`,
        FICHAMEDICO_API_ORIGIN,
        {
          method: "POST",
          credentials: "omit",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ code: cleanCode, mfaToken }),
        },
        timeoutMs
      );
      const data = asRecord(await res.json().catch(() => null));
      if (!res.ok || data.responseStatus !== 0) {
        return {
          ok: false,
          code: "FICHAMEDICO_MFA_INVALID",
          error: scrubFichaMedicoError(String(data.message || "Código de verificación incorrecto o vencido."), secrets),
        };
      }
      return await completeFacilityAccess({
        fetchImpl,
        ...pendingFacility,
        skipMfa: true,
        timeoutMs,
      });
    } catch (err) {
      return {
        ok: false,
        code: "FICHAMEDICO_ERROR",
        error: scrubFichaMedicoError(err instanceof Error ? err.message : String(err), secrets),
      };
    }
  }

  return {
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
  };
});
