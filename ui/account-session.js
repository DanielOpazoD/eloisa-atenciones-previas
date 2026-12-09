// @ts-check
/**
 * Session of the optional extension account: the pasted Firebase web config, the
 * email + password or Google sign-in and a fresh ID token for every Firestore call.
 *
 * - The password is forwarded once to the gateway and never stored.
 * - Tokens stay in session storage unless the clinician marks the computer as
 *   remembered; they never reach browser sync storage.
 * - Zero direct extension API calls: storage and gateway are injected.
 */
import { normalizeFirebaseConfig } from "../lib/clinical/firebase.js";

const ACCOUNT_CONFIG_KEY = "eloisa_ap_account_config_v1";
export const ACCOUNT_SESSION_KEY = "eloisa_ap_account_session_v1";
/** Refresh the ID token this long before Firebase would reject it. */
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * @typedef {{ uid: string, email: string, refreshToken: string, idToken: string,
 *   expiresAt: number, remember: boolean, clinicianScope?: string }} AccountSession
 * @typedef {{
 *   ok: boolean,
 *   code?: string,
 *   error?: string,
 *   status?: number,
 *   uid?: string,
 *   email?: string,
 *   refreshToken?: string,
 *   idToken?: string,
 *   expiresInSec?: number | string,
 *   found?: boolean,
 *   doc?: { payload: string, updatedAt: number },
 *   docs?: Array<{ id: string, updatedAt: number }>,
 * }} FirebaseGatewayResponse
 *
 * @param {{
 *   callFirebase: (payload: { op?: string, [key: string]: unknown }) => Promise<FirebaseGatewayResponse | null | undefined>,
 *   loadStoredValue: (key: string) => Promise<unknown>,
 *   saveStoredValue: (key: string, value: unknown) => unknown,
 *   removeStoredValue: (key: string) => Promise<unknown> | unknown,
 *   loadSessionValue: (key: string) => Promise<unknown>,
 *   saveSessionValue: (key: string, value: unknown) => Promise<unknown> | unknown,
 *   removeSessionValue: (key: string) => Promise<unknown> | unknown,
 *   now?: () => number,
 * }} deps
 */
export function createAccountSession({
  callFirebase,
  loadStoredValue,
  saveStoredValue,
  removeStoredValue,
  loadSessionValue,
  saveSessionValue,
  removeSessionValue,
  now = () => Date.now(),
}) {
  /** @type {{ apiKey: string, projectId: string, databaseId: string } | null} */
  let config = null;
  /** @type {AccountSession | null} */
  let session = null;
  /** @type {Promise<FirebaseGatewayResponse> | null} */
  let refreshing = null;

  /** @param {unknown} raw @returns {AccountSession | null} */
  function parseSession(raw) {
    if (!raw || typeof raw !== "object") return null;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    if (!rec.uid || !rec.refreshToken) return null;
    return {
      uid: String(rec.uid),
      email: String(rec.email || ""),
      refreshToken: String(rec.refreshToken),
      idToken: String(rec.idToken || ""),
      expiresAt: Number(rec.expiresAt || 0),
      remember: Boolean(rec.remember),
      clinicianScope: typeof rec.clinicianScope === "string" ? rec.clinicianScope : "",
    };
  }

  async function persistSession() {
    if (!session) {
      await Promise.all([removeStoredValue(ACCOUNT_SESSION_KEY), removeSessionValue(ACCOUNT_SESSION_KEY)]);
      return;
    }
    if (session.remember) {
      await saveStoredValue(ACCOUNT_SESSION_KEY, session);
      await removeSessionValue(ACCOUNT_SESSION_KEY);
    } else {
      await saveSessionValue(ACCOUNT_SESSION_KEY, session);
      await removeStoredValue(ACCOUNT_SESSION_KEY);
    }
  }

  /** Restores config and session saved by a previous panel. */
  async function restore() {
    const parsed = normalizeFirebaseConfig(await loadStoredValue(ACCOUNT_CONFIG_KEY));
    config = parsed.ok && parsed.config ? parsed.config : null;
    session = config
      ? parseSession(await loadSessionValue(ACCOUNT_SESSION_KEY)) ||
        parseSession(await loadStoredValue(ACCOUNT_SESSION_KEY))
      : null;
  }

  /** @param {unknown} raw pasted `firebaseConfig` snippet or object */
  async function saveConfig(raw) {
    const parsed = normalizeFirebaseConfig(raw);
    if (!parsed.ok || !parsed.config) return { ok: false, error: parsed.error || "Configuración inválida." };
    const changed = !config || config.projectId !== parsed.config.projectId;
    config = parsed.config;
    await saveStoredValue(ACCOUNT_CONFIG_KEY, config);
    if (changed && session) {
      session = null;
      await persistSession();
    }
    return { ok: true, error: "" };
  }

  async function clearConfig() {
    config = null;
    session = null;
    await removeStoredValue(ACCOUNT_CONFIG_KEY);
    await persistSession();
  }

  /** @param {string} email @param {string} password @param {{ remember?: boolean }} [opts] */
  async function signIn(email, password, { remember = false } = {}) {
    if (!config) return { ok: false, error: "Primero guarda la configuración de Firebase." };
    const res = await callFirebase({ op: "signIn", config, email, password }).catch(() => null);
    return await adopt(res, remember);
  }

  /** Google sign-in: the service worker opens Google in a tab and returns the same tokens. */
  async function signInWithGoogle({ remember = false } = {}) {
    if (!config) return { ok: false, error: "Primero guarda la configuración de Firebase." };
    const res = await callFirebase({ op: "googleSignIn", config }).catch(() => null);
    return await adopt(res, remember);
  }

  /** Keeps the tokens of a successful sign-in, whatever the method. @param {FirebaseGatewayResponse | null | undefined} res @param {boolean} remember */
  async function adopt(res, remember) {
    if (!res || !res.ok) {
      return { ok: false, code: res?.code || "", error: res?.error || "No se pudo iniciar sesión." };
    }
    session = {
      uid: res.uid || "",
      email: res.email || "",
      refreshToken: res.refreshToken || "",
      idToken: res.idToken || "",
      expiresAt: now() + Number(res.expiresInSec || 3600) * 1000,
      remember: Boolean(remember),
      clinicianScope: "",
    };
    await persistSession();
    return { ok: true, error: "" };
  }

  /** Associates the active Firebase session with the Eloísa clinician who unlocked it. @param {string} scope */
  async function setClinicianScope(scope) {
    const clean = String(scope || "").trim();
    if (!session || session.clinicianScope === clean) return;
    session = { ...session, clinicianScope: clean };
    await persistSession();
  }

  async function signOut() {
    session = null;
    await persistSession();
  }

  async function refreshToken() {
    if (!config || !session) return { ok: false, error: "Sin sesión de cuenta." };
    if (!refreshing) {
      const current = session;
      refreshing = callFirebase({ op: "refresh", config, refreshToken: current.refreshToken })
        .catch(() => null)
        .then(async (res) => {
          if (res && res.ok && session === current) {
            session = {
              ...current,
              idToken: res.idToken || "",
              refreshToken: res.refreshToken || current.refreshToken,
              expiresAt: now() + Number(res.expiresInSec || 3600) * 1000,
            };
            await persistSession();
          } else if (res && res.code === "FIREBASE_AUTH_ERROR" && session === current) {
            // Revoked or deleted account: this computer is signed out.
            session = null;
            await persistSession();
          }
          return res || { ok: false, code: "FIREBASE_NETWORK_ERROR", error: "No se pudo conectar con Firebase." };
        })
        .finally(() => {
          refreshing = null;
        });
    }
    return await refreshing;
  }

  /**
   * Runs one authenticated Firestore operation, renewing the ID token when needed.
   * @param {string} op @param {Record<string, unknown>} [args]
   * @returns {Promise<FirebaseGatewayResponse>}
   */
  async function request(op, args = {}) {
    if (!config || !session) return { ok: false, code: "FIREBASE_AUTH_ERROR", error: "Sin sesión de cuenta." };
    if (!session.idToken || session.expiresAt - now() < TOKEN_REFRESH_MARGIN_MS) {
      const refreshed = await refreshToken();
      if (!refreshed.ok) return refreshed;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!session) break;
      const res = await callFirebase({
        ...args,
        op,
        config,
        idToken: session.idToken,
        uid: session.uid,
      }).catch(() => null);
      if (!res) return { ok: false, code: "FIREBASE_NETWORK_ERROR", error: "No se pudo conectar con Firebase." };
      if (res.ok || res.status !== 401 || attempt > 0) return res;
      const refreshed = await refreshToken();
      if (!refreshed.ok) return refreshed;
    }
    return { ok: false, code: "FIREBASE_AUTH_ERROR", error: "La sesión de la cuenta venció. Inicia sesión otra vez." };
  }

  return {
    restore,
    saveConfig,
    clearConfig,
    signIn,
    signInWithGoogle,
    signOut,
    setClinicianScope,
    request,
    hasConfig: () => Boolean(config),
    getProjectId: () => (config ? config.projectId : ""),
    getClinicianScope: () => (session ? session.clinicianScope || "" : ""),
    /** @returns {{ uid: string, email: string, remember: boolean } | null} */
    getUser: () => (session ? { uid: session.uid, email: session.email, remember: session.remember } : null),
  };
}
