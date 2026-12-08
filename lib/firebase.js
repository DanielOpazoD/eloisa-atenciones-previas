/**
 * Firebase REST gateway for the optional extension account (Identity Toolkit email +
 * password or Google sign-in, and Cloud Firestore documents). UMD module loaded by
 * background.js (importScripts), sidepanel.html and Node unit tests — zero SDK, zero
 * dependencies, zero hardcoded project: the clinician pastes their own Firebase web config.
 *
 * Security invariants:
 *  - Only three fixed Google origins are ever contacted, with `credentials: "omit"`.
 *    Google sign-in happens in an ordinary browser tab (injected `tabsApi`): this module
 *    only reads the URL Google sends back to the project's own auth handler.
 *  - Every document lives under `users/<uid>/<collection>/<docId>`; uid, collection and
 *    docId are validated here so a caller can never address another path.
 *  - This module never sees plaintext account data: `payload` is an opaque string that
 *    the Side Panel encrypts before it leaves (`ui/account-crypto.js`).
 *  - Password, ID token, refresh token and API key are scrubbed from every error string.
 */
/**
 * @typedef {typeof fetch | null | undefined} FirebaseFetchImpl
 * @typedef {{ ok: boolean, status: number, json: Record<string, unknown> | null, error: string }} FirebaseRequestJsonResult
 * @typedef {{ ok: boolean, url?: string, code?: string, error?: string, authCode?: string }} GoogleRedirectResult
 * @typedef {{ ok: boolean, code?: string, error?: string, [k: string]: unknown }} FirebaseOperationResult
 * @typedef {{
 *   create: (props: { url: string, active?: boolean }) => Promise<{ id?: number, url?: string } | null | undefined>,
 *   remove?: (tabId: number) => Promise<unknown> | void,
 *   update?: (tabId: number, props: { active?: boolean }) => Promise<unknown> | void,
 *   query?: (queryInfo: { active?: boolean, lastFocusedWindow?: boolean }) => Promise<Array<{ id?: number, url?: string }> | null | undefined>,
 *   onUpdated: {
 *     addListener: (cb: (tabId: number, changeInfo: { url?: string } | undefined, tab: { id?: number, url?: string } | undefined) => void) => void,
 *     removeListener: (cb: (tabId: number, changeInfo: { url?: string } | undefined, tab: { id?: number, url?: string } | undefined) => void) => void,
 *   },
 *   onRemoved?: {
 *     addListener?: (cb: (tabId: number) => void) => void,
 *     removeListener?: (cb: (tabId: number) => void) => void,
 *   },
 * }} FirebaseTabsApi
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaFirebase = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asObj(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }
  const IDENTITY_ORIGIN = "https://identitytoolkit.googleapis.com";
  const TOKEN_ORIGIN = "https://securetoken.googleapis.com";
  const FIRESTORE_ORIGIN = "https://firestore.googleapis.com";
  const FIREBASE_ORIGIN_PATTERNS = Object.freeze([
    `${IDENTITY_ORIGIN}/*`,
    `${TOKEN_ORIGIN}/*`,
    `${FIRESTORE_ORIGIN}/*`,
  ]);
  const FIREBASE_COLLECTIONS = Object.freeze(["sync", "drafts"]);
  /** Firestore rejects documents over 1 MiB; leave room for field names and metadata. */
  const FIREBASE_MAX_PAYLOAD_CHARS = 900_000;
  const DEFAULT_TIMEOUT_MS = 20000;
  const LIST_PAGE_SIZE = 300;
  const LIST_MAX_PAGES = 20;

  const API_KEY_RE = /^[A-Za-z0-9_-]{20,80}$/;
  const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,38}[a-z0-9]$/;
  const DATABASE_ID_RE = /^(\(default\)|[a-z][a-z0-9-]{2,61}[a-z0-9])$/;
  const UID_RE = /^[A-Za-z0-9]{6,128}$/;
  const DOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

  const SIGN_IN_ERRORS = Object.freeze({
    INVALID_LOGIN_CREDENTIALS: "Correo o contraseña incorrectos.",
    EMAIL_NOT_FOUND: "Correo o contraseña incorrectos.",
    INVALID_PASSWORD: "Correo o contraseña incorrectos.",
    INVALID_EMAIL: "El correo no tiene un formato válido.",
    MISSING_PASSWORD: "Ingresa la contraseña.",
    USER_DISABLED: "Esta cuenta está deshabilitada en Firebase.",
    TOO_MANY_ATTEMPTS_TRY_LATER: "Demasiados intentos. Espera unos minutos y vuelve a probar.",
    OPERATION_NOT_ALLOWED:
      "El acceso con correo y contraseña no está habilitado en el proyecto Firebase.",
    CONFIGURATION_NOT_FOUND: "El proyecto Firebase no tiene Authentication activado.",
    TOKEN_EXPIRED: "La sesión de la cuenta venció. Inicia sesión otra vez.",
    USER_NOT_FOUND: "La cuenta ya no existe en Firebase.",
    INVALID_REFRESH_TOKEN: "La sesión de la cuenta venció. Inicia sesión otra vez.",
  });

  const GOOGLE_PROVIDER_ID = "google.com";
  const GOOGLE_AUTH_ORIGIN = "https://accounts.google.com";
  /** How long the Google tab may stay open before the attempt is abandoned. */
  const GOOGLE_WINDOW_TIMEOUT_MS = 5 * 60 * 1000;
  const GOOGLE_SIGN_IN_ERRORS = Object.freeze({
    OPERATION_NOT_ALLOWED: "El acceso con Google no está habilitado en el proyecto Firebase.",
    ADMIN_ONLY_OPERATION:
      "Esa cuenta de Google no tiene usuario en el proyecto Firebase y el registro está cerrado. Usa el correo del usuario que creaste.",
    INVALID_IDP_RESPONSE: "Google no confirmó el inicio de sesión. Vuelve a intentarlo.",
    MISSING_OR_INVALID_NONCE: "Google no confirmó el inicio de sesión. Vuelve a intentarlo.",
    INVALID_CONTINUE_URI: "El dominio del proyecto no está autorizado para el acceso con Google.",
    UNAUTHORIZED_DOMAIN: "El dominio del proyecto no está autorizado para el acceso con Google.",
  });

  /** Reads `key: "value"` / `"key": "value"` from a pasted `firebaseConfig` snippet. @param {string} text @param {string} field */
  function pickConfigField(text, field) {
    const match = text.match(new RegExp(`["']?${field}["']?\\s*[:=]\\s*["']([^"']+)["']`));
    return match ? match[1].trim() : "";
  }

  /**
   * Accepts the object Firebase shows in "Project settings → Your apps" either as an
   * object or as the pasted JavaScript/JSON snippet, and keeps only what REST needs.
   * @param {unknown} raw
   * @returns {{ ok: boolean, config?: { apiKey: string, projectId: string, databaseId: string }, error?: string }}
   */
  function normalizeFirebaseConfig(raw) {
    let apiKey = "";
    let projectId = "";
    let databaseId = "";
    const obj = asObj(raw);
    if (obj) {
      apiKey = String(obj.apiKey || "").trim();
      projectId = String(obj.projectId || "").trim();
      databaseId = String(obj.databaseId || "").trim();
    } else {
      const text = String(raw || "");
      apiKey = pickConfigField(text, "apiKey");
      projectId = pickConfigField(text, "projectId");
      databaseId = pickConfigField(text, "databaseId");
    }
    databaseId = databaseId || "(default)";
    if (!apiKey || !projectId) {
      return {
        ok: false,
        error: "Pega la configuración completa: faltan apiKey o projectId.",
      };
    }
    if (!API_KEY_RE.test(apiKey)) return { ok: false, error: "La apiKey no tiene un formato válido." };
    if (!PROJECT_ID_RE.test(projectId)) {
      return { ok: false, error: "El projectId no tiene un formato válido." };
    }
    if (!DATABASE_ID_RE.test(databaseId)) {
      return { ok: false, error: "El databaseId no tiene un formato válido." };
    }
    return { ok: true, config: { apiKey, projectId, databaseId } };
  }

  /** Removes every secret this module handles from a message before it reaches UI/logs. @param {unknown} message @param {readonly unknown[] | string} [secrets] */
  function sanitizeFirebaseError(message, secrets = []) {
    let out = String(message || "Error al comunicarse con Firebase.").trim();
    for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
      const clean = String(secret || "");
      if (clean.length >= 6) out = out.split(clean).join("[REDACTADO]");
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTADO]");
    out = out.replace(/([?&]key=)[A-Za-z0-9_-]+/g, "$1[REDACTADO]");
    out = out.replace(/([?&#](?:code|state|id_token|access_token)=)[^&#\s]+/gi, "$1[REDACTADO]");
    return out;
  }

  /** @param {string} code @param {string | undefined} error @param {Record<string, unknown>} [extra] */
  function fail(code, error, extra = {}) {
    return { ok: false, code, error, ...extra };
  }

  /**
   * One HTTPS call with timeout; resolves `{ status, json }` or a transport failure.
   * @param {FirebaseFetchImpl} fetchImpl
   * @param {string} url
   * @param {{ method?: string, headers?: Record<string, string>, body?: string, timeoutMs?: number }} [opts]
   * @returns {Promise<FirebaseRequestJsonResult>}
   */
  async function requestJson(fetchImpl, url, { method = "GET", headers = {}, body, timeoutMs } = {}) {
    if (typeof fetchImpl !== "function") {
      return { ok: false, status: 0, json: null, error: "Fetch no disponible." };
    }
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;
    const timer = controller ? setTimeout(() => controller.abort(), limit) : null;
    try {
      const res = await fetchImpl(url, {
        method,
        headers,
        body,
        credentials: "omit",
        cache: "no-store",
        signal: controller ? controller.signal : undefined,
      });
      /** @type {Record<string, unknown> | null} */
      let json = null;
      try {
        json = asObj(await res.json());
      } catch {
        json = null;
      }
      return { ok: true, status: Number(res.status || 0), json, error: "" };
    } catch (err) {
      const aborted = Boolean(asObj(err)?.name === "AbortError");
      return {
        ok: false,
        status: 0,
        json: null,
        error: aborted ? "Firebase no respondió a tiempo." : "No se pudo conectar con Firebase.",
      };
    } finally {
      if (timer != null) clearTimeout(timer);
    }
  }

  /** @param {unknown} json @param {Record<string, string>} [overrides] provider-specific wording */
  function describeAuthError(json, overrides = {}) {
    const errObj = asObj(asObj(json)?.error);
    const raw = String(errObj?.message || "").trim();
    const code = raw.split(/[\s:]/)[0];
    if (overrides[code]) return { code, message: overrides[code] };
    const knownSignIn = /** @type {Record<string, string>} */ (SIGN_IN_ERRORS);
    if (knownSignIn[code]) return { code, message: knownSignIn[code] };
    if (/API key not valid/i.test(raw)) {
      return { code: "INVALID_API_KEY", message: "La apiKey no es válida para este proyecto." };
    }
    return { code: code || "AUTH_ERROR", message: "Firebase rechazó el inicio de sesión." };
  }

  /**
   * Email + password sign-in (Identity Toolkit REST).
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, email: string, password: string, timeoutMs?: number }} opts
   */
  async function signInWithPassword({ fetchImpl, config, email, password, timeoutMs }) {
    const parsed = normalizeFirebaseConfig(config);
    if (!parsed.ok || !parsed.config) return fail("FIREBASE_INVALID_CONFIG", parsed.error);
    const cleanEmail = String(email || "").trim();
    const cleanPassword = String(password || "");
    if (!cleanEmail || !cleanPassword) {
      return fail("FIREBASE_AUTH_ERROR", "Ingresa correo y contraseña.");
    }
    const res = await requestJson(
      fetchImpl,
      `${IDENTITY_ORIGIN}/v1/accounts:signInWithPassword?key=${encodeURIComponent(parsed.config.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, password: cleanPassword, returnSecureToken: true }),
        timeoutMs,
      }
    );
    if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
    if (res.status !== 200 || !res.json?.idToken || !res.json?.localId) {
      const info = describeAuthError(res.json);
      return fail("FIREBASE_AUTH_ERROR", info.message, { authCode: info.code });
    }
    return {
      ok: true,
      uid: String(res.json.localId),
      email: String(res.json.email || cleanEmail),
      idToken: String(res.json.idToken),
      refreshToken: String(res.json.refreshToken || ""),
      expiresInSec: Number(res.json.expiresIn || 3600),
    };
  }

  /**
   * Every Firebase project serves this auth handler and authorizes it as Google's redirect
   * target, so no OAuth client has to be configured for the extension.
   * @param {string} projectId
   */
  function googleRedirectUri(projectId) {
    return `https://${projectId}.firebaseapp.com/__/auth/handler`;
  }

  /** True only for the handler itself (followed by `?`, `#` or nothing), never a look-alike. @param {unknown} url @param {string} redirectUri */
  function isGoogleRedirect(url, redirectUri) {
    const text = String(url || "");
    if (!redirectUri || !text.startsWith(redirectUri)) return false;
    const next = text.charAt(redirectUri.length);
    return next === "" || next === "?" || next === "#";
  }

  /**
   * Step 1 of Google sign-in: Firebase builds the Google URL (client, nonce, state) and a
   * session that pins the nonce for step 3.
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, timeoutMs?: number }} opts
   * @returns {Promise<{ ok: boolean, authUri?: string, sessionId?: string, redirectUri?: string,
   *   code?: string, error?: string, authCode?: string }>}
   */
  async function createGoogleAuthUri({ fetchImpl, config, timeoutMs }) {
    const parsed = normalizeFirebaseConfig(config);
    if (!parsed.ok || !parsed.config) return fail("FIREBASE_INVALID_CONFIG", parsed.error);
    const redirectUri = googleRedirectUri(parsed.config.projectId);
    const res = await requestJson(
      fetchImpl,
      `${IDENTITY_ORIGIN}/v1/accounts:createAuthUri?key=${encodeURIComponent(parsed.config.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: GOOGLE_PROVIDER_ID, continueUri: redirectUri }),
        timeoutMs,
      }
    );
    if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
    const authUri = String(res.json?.authUri || "");
    const sessionId = String(res.json?.sessionId || "");
    if (res.status !== 200 || !sessionId || !authUri.startsWith(`${GOOGLE_AUTH_ORIGIN}/`)) {
      const info = describeAuthError(res.json, GOOGLE_SIGN_IN_ERRORS);
      return fail("FIREBASE_AUTH_ERROR", info.message, { authCode: info.code });
    }
    return { ok: true, authUri, sessionId, redirectUri };
  }

  /**
   * Step 2: opens Google in a normal tab and resolves the URL Google sends back to the
   * project's auth handler. That tab is closed as soon as it gets there (before the
   * handler page can act), and the previously active tab is brought back. Closing the tab
   * cancels; nothing is read from any other tab.
   * @param {{ tabsApi?: FirebaseTabsApi | null, authUri: string, redirectUri: string, timeoutMs?: number }} opts
   * @returns {Promise<GoogleRedirectResult>}
   */
  function waitForGoogleRedirect({ tabsApi, authUri, redirectUri, timeoutMs }) {
    if (!tabsApi || typeof tabsApi.create !== "function" || !tabsApi.onUpdated?.addListener) {
      return Promise.resolve(fail("FIREBASE_AUTH_ERROR", "Este navegador no permite abrir la ventana de Google."));
    }
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : GOOGLE_WINDOW_TIMEOUT_MS;
    return new Promise((resolve) => {
      /** @type {number | null} */
      let tabId = null;
      /** @type {number | null} */
      let previousTabId = null;
      let done = false;
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null;

      const finish = (/** @type {GoogleRedirectResult} */ result, closeTab = true) => {
        if (done) return;
        done = true;
        if (timer != null) clearTimeout(timer);
        tabsApi.onUpdated.removeListener(onUpdated);
        tabsApi.onRemoved?.removeListener?.(onRemoved);
        if (closeTab && tabId != null && typeof tabsApi.remove === "function") {
          Promise.resolve(tabsApi.remove(tabId)).catch(() => {});
        }
        if (previousTabId != null && typeof tabsApi.update === "function") {
          Promise.resolve(tabsApi.update(previousTabId, { active: true })).catch(() => {});
        }
        resolve(result);
      };
      const check = (/** @type {unknown} */ url) => {
        if (isGoogleRedirect(url, redirectUri)) finish({ ok: true, url: String(url) });
      };
      function onUpdated(
        /** @type {number} */ id,
        /** @type {{ url?: string } | undefined} */ changeInfo,
        /** @type {{ id?: number, url?: string } | undefined} */ tab
      ) {
        if (tabId == null || id !== tabId) return;
        check(changeInfo?.url || tab?.url);
      }
      function onRemoved(/** @type {number} */ id) {
        if (tabId != null && id === tabId) {
          finish(fail("FIREBASE_AUTH_CANCELLED", "Se cerró la ventana de Google sin iniciar sesión."), false);
        }
      }

      tabsApi.onUpdated.addListener(onUpdated);
      tabsApi.onRemoved?.addListener?.(onRemoved);
      timer = setTimeout(
        () => finish(fail("FIREBASE_AUTH_CANCELLED", "El acceso con Google tardó demasiado. Vuelve a intentarlo.")),
        limit
      );
      (async () => {
        try {
          if (typeof tabsApi.query === "function") {
            const [active] = (await tabsApi.query({ active: true, lastFocusedWindow: true })) || [];
            if (active && typeof active.id === "number") previousTabId = active.id;
          }
        } catch {
          previousTabId = null;
        }
        const tab = await tabsApi.create({ url: authUri, active: true });
        if (!tab || typeof tab.id !== "number") {
          finish(fail("FIREBASE_AUTH_ERROR", "No se pudo abrir la ventana de Google."), false);
          return;
        }
        if (done) {
          // Timed out while the tab was opening: do not leave it behind.
          if (typeof tabsApi.remove === "function") Promise.resolve(tabsApi.remove(tab.id)).catch(() => {});
          return;
        }
        tabId = tab.id;
        check(tab.url);
      })().catch(() => finish(fail("FIREBASE_AUTH_ERROR", "No se pudo abrir la ventana de Google."), false));
    });
  }

  /**
   * Step 3: Firebase verifies what Google returned (nonce pinned by `sessionId`) and
   * signs the user in. With sign-up closed, only Google accounts whose email already has
   * a user in the project get in.
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, requestUri: string, sessionId: string, timeoutMs?: number }} opts
   */
  async function signInWithGoogleRedirect({ fetchImpl, config, requestUri, sessionId, timeoutMs }) {
    const parsed = normalizeFirebaseConfig(config);
    if (!parsed.ok || !parsed.config) return fail("FIREBASE_INVALID_CONFIG", parsed.error);
    if (!isGoogleRedirect(requestUri, googleRedirectUri(parsed.config.projectId)) || !sessionId) {
      return fail("FIREBASE_AUTH_ERROR", GOOGLE_SIGN_IN_ERRORS.INVALID_IDP_RESPONSE, {
        authCode: "INVALID_IDP_RESPONSE",
      });
    }
    const res = await requestJson(
      fetchImpl,
      `${IDENTITY_ORIGIN}/v1/accounts:signInWithIdp?key=${encodeURIComponent(parsed.config.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestUri, sessionId, returnSecureToken: true, returnIdpCredential: true }),
        timeoutMs,
      }
    );
    if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
    if (res.status === 200 && res.json?.needConfirmation) {
      return fail(
        "FIREBASE_AUTH_ERROR",
        "Ese correo ya tiene un usuario con contraseña en el proyecto. Inicia sesión con correo y contraseña.",
        { authCode: "NEED_CONFIRMATION" }
      );
    }
    if (res.status !== 200 || !res.json?.idToken || !res.json?.localId) {
      const info = describeAuthError(res.json, GOOGLE_SIGN_IN_ERRORS);
      return fail("FIREBASE_AUTH_ERROR", info.message, { authCode: info.code });
    }
    return {
      ok: true,
      uid: String(res.json.localId),
      email: String(res.json.email || ""),
      idToken: String(res.json.idToken),
      refreshToken: String(res.json.refreshToken || ""),
      expiresInSec: Number(res.json.expiresIn || 3600),
    };
  }

  /**
   * Google sign-in end to end (runs in the service worker, which injects `tabsApi`).
   * @param {{ fetchImpl?: FirebaseFetchImpl, tabsApi?: FirebaseTabsApi | null, config?: unknown, timeoutMs?: number, windowTimeoutMs?: number }} opts
   */
  async function signInWithGoogle({ fetchImpl, tabsApi, config, timeoutMs, windowTimeoutMs }) {
    const start = await createGoogleAuthUri({ fetchImpl, config, timeoutMs });
    const { authUri = "", redirectUri = "", sessionId = "" } = start;
    if (!start.ok || !authUri || !redirectUri || !sessionId) return start;
    const back = await waitForGoogleRedirect({ tabsApi, authUri, redirectUri, timeoutMs: windowTimeoutMs });
    if (!back.ok || !back.url) return back;
    return await signInWithGoogleRedirect({ fetchImpl, config, requestUri: back.url, sessionId, timeoutMs });
  }

  /**
   * Exchanges the refresh token for a fresh ID token (Secure Token REST).
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, refreshToken: string, timeoutMs?: number }} opts
   */
  async function refreshIdToken({ fetchImpl, config, refreshToken, timeoutMs }) {
    const parsed = normalizeFirebaseConfig(config);
    if (!parsed.ok || !parsed.config) return fail("FIREBASE_INVALID_CONFIG", parsed.error);
    const token = String(refreshToken || "");
    if (!token) return fail("FIREBASE_AUTH_ERROR", SIGN_IN_ERRORS.TOKEN_EXPIRED, { authCode: "TOKEN_EXPIRED" });
    const res = await requestJson(
      fetchImpl,
      `${TOKEN_ORIGIN}/v1/token?key=${encodeURIComponent(parsed.config.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(token)}`,
        timeoutMs,
      }
    );
    if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
    if (res.status !== 200 || !res.json?.id_token) {
      const info = describeAuthError(res.json);
      return fail("FIREBASE_AUTH_ERROR", info.message, { authCode: info.code });
    }
    return {
      ok: true,
      uid: String(res.json.user_id || ""),
      idToken: String(res.json.id_token),
      refreshToken: String(res.json.refresh_token || token),
      expiresInSec: Number(res.json.expires_in || 3600),
    };
  }

  /**
   * Builds the only document paths this extension may touch.
   * @param {unknown} config @param {string} uid @param {string} collection @param {string} [docId]
   * @returns {{ ok: boolean, url: string, error: string }}
   */
  function buildDocumentUrl(config, uid, collection, docId = "") {
    const parsed = normalizeFirebaseConfig(config);
    if (!parsed.ok || !parsed.config) return { ok: false, url: "", error: parsed.error || "" };
    if (!UID_RE.test(String(uid || ""))) return { ok: false, url: "", error: "Usuario inválido." };
    if (!FIREBASE_COLLECTIONS.includes(collection)) {
      return { ok: false, url: "", error: "Colección no permitida." };
    }
    if (docId && !DOC_ID_RE.test(docId)) return { ok: false, url: "", error: "Identificador inválido." };
    const { projectId, databaseId } = parsed.config;
    const base = `${FIRESTORE_ORIGIN}/v1/projects/${projectId}/databases/${databaseId}/documents/users/${uid}/${collection}`;
    return { ok: true, url: docId ? `${base}/${docId}` : base, error: "" };
  }

  /** @param {string} idToken */
  function authHeaders(idToken) {
    return { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
  }

  /** @param {FirebaseRequestJsonResult} res */
  function mapFirestoreFailure(res) {
    if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
    if (res.status === 401) {
      return fail("FIREBASE_AUTH_ERROR", SIGN_IN_ERRORS.TOKEN_EXPIRED, { authCode: "TOKEN_EXPIRED", status: 401 });
    }
    if (res.status === 403) {
      return fail(
        "FIREBASE_ERROR",
        "Firestore rechazó el acceso. Revisa que las reglas de seguridad estén publicadas.",
        { status: 403 }
      );
    }
    const errObj = asObj(res.json?.error);
    const rpcStatus = String(errObj?.status || "");
    if (
      res.status === 409 ||
      res.status === 412 ||
      rpcStatus === "ALREADY_EXISTS" ||
      rpcStatus === "FAILED_PRECONDITION"
    ) {
      return fail("FIREBASE_CONFLICT", "El documento cambió en otro equipo.", { status: res.status });
    }
    return fail("FIREBASE_ERROR", `Firestore respondió con un error (${res.status}).`, { status: res.status });
  }

  /** @param {unknown} doc */
  function decodeDocument(doc) {
    const obj = asObj(doc);
    const name = String(obj?.name || "");
    const fields = asObj(obj?.fields) || {};
    const payloadField = asObj(fields.payload);
    const updatedAtField = asObj(fields.updatedAt);
    return {
      id: name.slice(name.lastIndexOf("/") + 1),
      payload: typeof payloadField?.stringValue === "string" ? payloadField.stringValue : "",
      updatedAt: Number(updatedAtField?.integerValue || 0),
    };
  }

  /**
   * Lists `{ id, updatedAt }` of a collection (payloads are not downloaded).
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, timeoutMs?: number }} opts
   */
  async function listDocuments({ fetchImpl, config, idToken, uid, collection, timeoutMs }) {
    const target = buildDocumentUrl(config, uid, collection);
    if (!target.ok) return fail("FIREBASE_INVALID_CONFIG", target.error);
    /** @type {Array<{ id: string, updatedAt: number }>} */
    const docs = [];
    let pageToken = "";
    for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
      const query = `pageSize=${LIST_PAGE_SIZE}&mask.fieldPaths=updatedAt${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""
      }`;
      const res = await requestJson(fetchImpl, `${target.url}?${query}`, {
        headers: authHeaders(idToken),
        timeoutMs,
      });
      if (!res.ok || res.status !== 200) return mapFirestoreFailure(res);
      for (const doc of Array.isArray(res.json?.documents) ? res.json.documents : []) {
        const decoded = decodeDocument(doc);
        if (decoded.id) docs.push({ id: decoded.id, updatedAt: decoded.updatedAt });
      }
      pageToken = String(res.json?.nextPageToken || "");
      if (!pageToken) return { ok: true, docs };
    }
    return fail("FIREBASE_ERROR", "La cuenta tiene demasiados documentos para listar.");
  }

  /**
   * Reads one document; a missing document is `{ ok: true, found: false }`.
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, docId: string, timeoutMs?: number }} opts
   */
  async function getDocument({ fetchImpl, config, idToken, uid, collection, docId, timeoutMs }) {
    const target = buildDocumentUrl(config, uid, collection, String(docId || ""));
    if (!target.ok || !docId) return fail("FIREBASE_INVALID_CONFIG", target.error || "Identificador inválido.");
    const res = await requestJson(fetchImpl, target.url, { headers: authHeaders(idToken), timeoutMs });
    if (res.ok && res.status === 404) return { ok: true, found: false };
    if (!res.ok || res.status !== 200) return mapFirestoreFailure(res);
    return { ok: true, found: true, doc: decodeDocument(res.json) };
  }

  /**
   * Creates or replaces one document. `ifAbsent` makes it a create-only write.
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, idToken: string, uid: string, collection: string,
   *   docId: string, payload: string, updatedAt: number, ifAbsent?: boolean, timeoutMs?: number }} opts
   */
  async function putDocument({
    fetchImpl,
    config,
    idToken,
    uid,
    collection,
    docId,
    payload,
    updatedAt,
    ifAbsent = false,
    timeoutMs,
  }) {
    const target = buildDocumentUrl(config, uid, collection, String(docId || ""));
    if (!target.ok || !docId) return fail("FIREBASE_INVALID_CONFIG", target.error || "Identificador inválido.");
    if (typeof payload !== "string" || !payload) return fail("FIREBASE_ERROR", "Documento vacío.");
    if (payload.length > FIREBASE_MAX_PAYLOAD_CHARS) {
      return fail("FIREBASE_TOO_LARGE", "El elemento es demasiado grande para sincronizarse.");
    }
    const stamp = Math.floor(Number(updatedAt) || 0);
    if (!(stamp > 0)) return fail("FIREBASE_ERROR", "Fecha de actualización inválida.");
    const res = await requestJson(
      fetchImpl,
      `${target.url}${ifAbsent ? "?currentDocument.exists=false" : ""}`,
      {
        method: "PATCH",
        headers: authHeaders(idToken),
        body: JSON.stringify({
          fields: {
            payload: { stringValue: payload },
            updatedAt: { integerValue: String(stamp) },
            v: { integerValue: "1" },
          },
        }),
        timeoutMs,
      }
    );
    if (!res.ok || res.status !== 200) return mapFirestoreFailure(res);
    return { ok: true, updatedAt: stamp };
  }

  /**
   * Deletes one document; deleting a missing document succeeds.
   * @param {{ fetchImpl?: FirebaseFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, docId: string, timeoutMs?: number }} opts
   */
  async function deleteDocument({ fetchImpl, config, idToken, uid, collection, docId, timeoutMs }) {
    const target = buildDocumentUrl(config, uid, collection, String(docId || ""));
    if (!target.ok || !docId) return fail("FIREBASE_INVALID_CONFIG", target.error || "Identificador inválido.");
    const res = await requestJson(fetchImpl, target.url, {
      method: "DELETE",
      headers: authHeaders(idToken),
      timeoutMs,
    });
    if (res.ok && (res.status === 200 || res.status === 404)) return { ok: true };
    return mapFirestoreFailure(res);
  }

  const OPERATIONS = Object.freeze({
    signIn: signInWithPassword,
    googleSignIn: signInWithGoogle,
    refresh: refreshIdToken,
    list: listDocuments,
    get: getDocument,
    put: putDocument,
    delete: deleteDocument,
  });

  /**
   * Single entry point used by the service worker: runs one named operation and
   * guarantees that no secret from the request survives in the returned error.
   * `tabsApi` (browser tabs) is injected by the service worker for Google sign-in only.
   * @param {{ fetchImpl?: FirebaseFetchImpl, tabsApi?: FirebaseTabsApi | null, payload?: unknown }} opts
   */
  async function executeFirebaseOperation({ fetchImpl, tabsApi = null, payload }) {
    const req = asObj(payload) || {};
    const ops = /** @type {Record<string, (opts: Record<string, unknown>) => Promise<FirebaseOperationResult>>} */ (
      /** @type {unknown} */ (OPERATIONS)
    );
    const opName = typeof req.op === "string" ? req.op : "";
    const run = opName && Object.prototype.hasOwnProperty.call(ops, opName) ? ops[opName] : null;
    if (!run) return fail("FIREBASE_ERROR", "Operación de cuenta desconocida.");
    const secrets = [req.password, req.idToken, req.refreshToken, req.requestUri, asObj(req.config)?.apiKey];
    try {
      const result = await run({ ...req, fetchImpl, tabsApi });
      if (result && result.ok === false) {
        return { ...result, error: sanitizeFirebaseError(result.error, secrets) };
      }
      return result;
    } catch (err) {
      const errMsg = asObj(err)?.message;
      return fail("FIREBASE_ERROR", sanitizeFirebaseError(errMsg || err, secrets));
    }
  }

  return {
    FIREBASE_ORIGIN_PATTERNS,
    FIREBASE_COLLECTIONS,
    FIREBASE_MAX_PAYLOAD_CHARS,
    normalizeFirebaseConfig,
    sanitizeFirebaseError,
    buildDocumentUrl,
    signInWithPassword,
    googleRedirectUri,
    isGoogleRedirect,
    createGoogleAuthUri,
    waitForGoogleRedirect,
    signInWithGoogleRedirect,
    signInWithGoogle,
    refreshIdToken,
    listDocuments,
    getDocument,
    putDocument,
    deleteDocument,
    executeFirebaseOperation,
  };
});
