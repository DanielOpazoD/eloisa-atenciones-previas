/**
 * Cloud Firestore REST document codec, path guard, and CRUD helpers extracted from `lib/firebase.js`.
 * Loaded strictly before `lib/firebase.js` in `background.js` (importScripts), `sidepanel.html`,
 * and Node tests via CommonJS fallback.
 */
/**
 * @typedef {typeof fetch | null | undefined} FirestoreFetchImpl
 * @typedef {{ ok: boolean, status: number, json: Record<string, unknown> | null, error: string }} FirestoreRequestJsonResult
 * @typedef {{ ok: boolean, config?: { apiKey: string, projectId: string, databaseId: string }, error?: string }} NormalizedFirebaseConfigResult
 * @typedef {{
 *   normalizeFirebaseConfig: (raw: unknown) => NormalizedFirebaseConfigResult,
 *   requestJson: (fetchImpl: FirestoreFetchImpl, url: string, opts?: { method?: string, headers?: Record<string, string>, body?: string, timeoutMs?: number }) => Promise<FirestoreRequestJsonResult>,
 *   fail: (code: string, error: string | undefined, extra?: Record<string, unknown>) => { ok: boolean, code: string, error: string | undefined, [k: string]: unknown },
 *   tokenExpiredMessage: string,
 * }} FirestoreGatewayDeps
 */
((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaFirebaseFirestore = api;
})(typeof globalThis !== "undefined" ? globalThis : self, () => {
  const FIRESTORE_ORIGIN = "https://firestore.googleapis.com";
  const FIREBASE_COLLECTIONS = Object.freeze(["sync", "drafts"]);
  /** Firestore rejects documents over 1 MiB; leave room for field names and metadata. */
  const FIREBASE_MAX_PAYLOAD_CHARS = 900_000;
  const LIST_PAGE_SIZE = 300;
  const LIST_MAX_PAGES = 20;
  const UID_RE = /^[A-Za-z0-9]{6,128}$/;
  const DOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asObj(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /** @param {string} idToken */
  function authHeaders(idToken) {
    return { Authorization: `Bearer ${idToken}`, "Content-Type": "application/json" };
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

  /** @param {string} payload @param {number} stamp */
  function encodeDocumentBody(payload, stamp) {
    return JSON.stringify({
      fields: {
        payload: { stringValue: payload },
        updatedAt: { integerValue: String(stamp) },
        v: { integerValue: "1" },
      },
    });
  }

  /** @param {FirestoreGatewayDeps} deps */
  function createFirestoreGateway({ normalizeFirebaseConfig, requestJson, fail, tokenExpiredMessage }) {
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

    /** @param {FirestoreRequestJsonResult} res */
    function mapFirestoreFailure(res) {
      if (!res.ok) return fail("FIREBASE_NETWORK_ERROR", res.error);
      if (res.status === 401) {
        return fail("FIREBASE_AUTH_ERROR", tokenExpiredMessage, { authCode: "TOKEN_EXPIRED", status: 401 });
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

    /**
     * Lists `{ id, updatedAt }` of a collection (payloads are not downloaded).
     * @param {{ fetchImpl?: FirestoreFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, timeoutMs?: number }} opts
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
     * @param {{ fetchImpl?: FirestoreFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, docId: string, timeoutMs?: number }} opts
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
     * @param {{ fetchImpl?: FirestoreFetchImpl, config?: unknown, idToken: string, uid: string, collection: string,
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
          body: encodeDocumentBody(payload, stamp),
          timeoutMs,
        }
      );
      if (!res.ok || res.status !== 200) return mapFirestoreFailure(res);
      return { ok: true, updatedAt: stamp };
    }

    /**
     * Deletes one document; deleting a missing document succeeds.
     * @param {{ fetchImpl?: FirestoreFetchImpl, config?: unknown, idToken: string, uid: string, collection: string, docId: string, timeoutMs?: number }} opts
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

    return {
      buildDocumentUrl,
      listDocuments,
      getDocument,
      putDocument,
      deleteDocument,
    };
  }

  return {
    FIRESTORE_ORIGIN,
    FIREBASE_COLLECTIONS,
    FIREBASE_MAX_PAYLOAD_CHARS,
    decodeDocument,
    encodeDocumentBody,
    createFirestoreGateway,
  };
});
