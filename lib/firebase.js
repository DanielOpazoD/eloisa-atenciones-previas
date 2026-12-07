/**
 * Firebase REST gateway for the optional extension account (Identity Toolkit email +
 * password sign-in and Cloud Firestore documents). UMD module loaded by background.js
 * (importScripts), sidepanel.html and Node unit tests — zero SDK, zero dependencies,
 * zero hardcoded project: the clinician pastes their own Firebase web config.
 *
 * Security invariants:
 *  - Only three fixed Google origins are ever contacted, with `credentials: "omit"`.
 *  - Every document lives under `users/<uid>/<collection>/<docId>`; uid, collection and
 *    docId are validated here so a caller can never address another path.
 *  - This module never sees plaintext account data: `payload` is an opaque string that
 *    the Side Panel encrypts before it leaves (`ui/account-crypto.js`).
 *  - Password, ID token, refresh token and API key are scrubbed from every error string.
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaFirebase = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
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

  /** Reads `key: "value"` / `"key": "value"` from a pasted `firebaseConfig` snippet. */
  function pickConfigField(text, field) {
    const match = text.match(new RegExp(`["']?${field}["']?\\s*[:=]\\s*["']([^"']+)["']`));
    return match ? match[1].trim() : "";
  }

  /**
   * Accepts the object Firebase shows in "Project settings → Your apps" either as an
   * object or as the pasted JavaScript/JSON snippet, and keeps only what REST needs.
   * @param {any} raw
   * @returns {{ ok: boolean, config?: { apiKey: string, projectId: string, databaseId: string }, error?: string }}
   */
  function normalizeFirebaseConfig(raw) {
    let apiKey = "";
    let projectId = "";
    let databaseId = "";
    if (raw && typeof raw === "object") {
      apiKey = String(raw.apiKey || "").trim();
      projectId = String(raw.projectId || "").trim();
      databaseId = String(raw.databaseId || "").trim();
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

  /** Removes every secret this module handles from a message before it reaches UI/logs. */
  function sanitizeFirebaseError(message, secrets = []) {
    let out = String(message || "Error al comunicarse con Firebase.").trim();
    for (const secret of Array.isArray(secrets) ? secrets : [secrets]) {
      const clean = String(secret || "");
      if (clean.length >= 6) out = out.split(clean).join("[REDACTADO]");
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTADO]");
    out = out.replace(/([?&]key=)[A-Za-z0-9_-]+/g, "$1[REDACTADO]");
    return out;
  }

  function fail(code, error, extra = {}) {
    return { ok: false, code, error, ...extra };
  }

  /**
   * One HTTPS call with timeout; resolves `{ status, json }` or a transport failure.
   * @param {any} fetchImpl
   * @param {string} url
   * @param {{ method?: string, headers?: Record<string, string>, body?: string, timeoutMs?: number }} [opts]
   * @returns {Promise<{ ok: boolean, status: number, json: any, error: string }>}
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
      let json = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      return { ok: true, status: Number(res.status || 0), json, error: "" };
    } catch (err) {
      const aborted = err && err.name === "AbortError";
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

  function describeAuthError(json) {
    const raw = String(json?.error?.message || "").trim();
    const code = raw.split(/[\s:]/)[0];
    if (SIGN_IN_ERRORS[code]) return { code, message: SIGN_IN_ERRORS[code] };
    if (/API key not valid/i.test(raw)) {
      return { code: "INVALID_API_KEY", message: "La apiKey no es válida para este proyecto." };
    }
    return { code: code || "AUTH_ERROR", message: "Firebase rechazó el inicio de sesión." };
  }

  /**
   * Email + password sign-in (Identity Toolkit REST).
   * @param {{ fetchImpl: any, config: any, email: string, password: string, timeoutMs?: number }} opts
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
   * Exchanges the refresh token for a fresh ID token (Secure Token REST).
   * @param {{ fetchImpl: any, config: any, refreshToken: string, timeoutMs?: number }} opts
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

  function authHeaders(idToken) {
    return { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
  }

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
    const rpcStatus = String(res.json?.error?.status || "");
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

  function decodeDocument(doc) {
    const name = String(doc?.name || "");
    const fields = doc?.fields || {};
    return {
      id: name.slice(name.lastIndexOf("/") + 1),
      payload: typeof fields.payload?.stringValue === "string" ? fields.payload.stringValue : "",
      updatedAt: Number(fields.updatedAt?.integerValue || 0),
    };
  }

  /** Lists `{ id, updatedAt }` of a collection (payloads are not downloaded). */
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

  /** Reads one document; a missing document is `{ ok: true, found: false }`. */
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
   * @param {{ fetchImpl: any, config: any, idToken: string, uid: string, collection: string,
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

  /** Deletes one document; deleting a missing document succeeds. */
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
    refresh: refreshIdToken,
    list: listDocuments,
    get: getDocument,
    put: putDocument,
    delete: deleteDocument,
  });

  /**
   * Single entry point used by the service worker: runs one named operation and
   * guarantees that no secret from the request survives in the returned error.
   * @param {{ fetchImpl: any, payload: any }} opts
   */
  async function executeFirebaseOperation({ fetchImpl, payload }) {
    const req = payload && typeof payload === "object" ? payload : {};
    const run = Object.prototype.hasOwnProperty.call(OPERATIONS, req.op) ? OPERATIONS[req.op] : null;
    if (!run) return fail("FIREBASE_ERROR", "Operación de cuenta desconocida.");
    const secrets = [req.password, req.idToken, req.refreshToken, req.config?.apiKey];
    try {
      const result = await run({ ...req, fetchImpl });
      if (result && result.ok === false) {
        return { ...result, error: sanitizeFirebaseError(result.error, secrets) };
      }
      return result;
    } catch (err) {
      return fail("FIREBASE_ERROR", sanitizeFirebaseError(err && err.message ? err.message : err, secrets));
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
    refreshIdToken,
    listDocuments,
    getDocument,
    putDocument,
    deleteDocument,
    executeFirebaseOperation,
  };
});
