/**
 * In-memory stand-in for the three Firebase REST endpoints the extension uses
 * (Identity Toolkit, Secure Token, Firestore). No network: `fetch` is this function.
 * It enforces the same per-uid rule as `firestore.rules`.
 */
export function createFakeFirebase({ apiKey = "AIzaSyntheticKey0123456789abcdefghij", projectId = "eloisa-sync-test" } = {}) {
  /** @type {Map<string, { password: string, uid: string }>} */
  const users = new Map();
  /** @type {Map<string, { payload: string, updatedAt: number }>} */
  const docs = new Map();
  /** @type {Map<string, string>} */
  const idTokens = new Map();
  /** @type {Map<string, string>} */
  const refreshTokens = new Map();
  const requests = [];
  let counter = 0;
  let offline = false;

  const json = (status, body) => ({ status, json: async () => body });
  const issue = (uid) => {
    counter += 1;
    const idToken = `idtoken-${uid}-${counter}`;
    idTokens.set(idToken, uid);
    return idToken;
  };

  async function fetchImpl(url, init = {}) {
    if (offline) throw new TypeError("Failed to fetch");
    const u = new URL(String(url));
    const method = init.method || "GET";
    requests.push({ method, url: String(url), body: init.body || "", headers: init.headers || {} });
    if (init.credentials !== "omit") return json(400, { error: { message: "credentials must be omitted" } });

    if (u.origin === "https://identitytoolkit.googleapis.com") {
      if (u.searchParams.get("key") !== apiKey) return json(400, { error: { message: "API key not valid. Please pass a valid API key." } });
      const body = JSON.parse(init.body);
      const user = users.get(body.email);
      if (!user || user.password !== body.password) return json(400, { error: { message: "INVALID_LOGIN_CREDENTIALS" } });
      const refreshToken = `refresh-${user.uid}-${(counter += 1)}`;
      refreshTokens.set(refreshToken, user.uid);
      return json(200, { localId: user.uid, email: body.email, idToken: issue(user.uid), refreshToken, expiresIn: "3600" });
    }

    if (u.origin === "https://securetoken.googleapis.com") {
      const token = new URLSearchParams(init.body).get("refresh_token") || "";
      const uid = refreshTokens.get(token);
      if (!uid) return json(400, { error: { message: "INVALID_REFRESH_TOKEN" } });
      return json(200, { user_id: uid, id_token: issue(uid), refresh_token: token, expires_in: "3600" });
    }

    if (u.origin === "https://firestore.googleapis.com") {
      const match = u.pathname.match(
        /^\/v1\/projects\/([^/]+)\/databases\/([^/]+)\/documents\/users\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/
      );
      if (!match || match[1] !== projectId) return json(404, { error: { status: "NOT_FOUND" } });
      const [, , , uid, collection, docId] = match;
      const bearer = String(init.headers?.Authorization || "").replace(/^Bearer /, "");
      const tokenUid = idTokens.get(bearer);
      if (!tokenUid) return json(401, { error: { status: "UNAUTHENTICATED" } });
      if (tokenUid !== uid) return json(403, { error: { status: "PERMISSION_DENIED" } });
      const prefix = `${uid}/${collection}/`;
      const name = (id) => `projects/${projectId}/databases/(default)/documents/users/${uid}/${collection}/${id}`;
      if (!docId) {
        const documents = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, doc]) => ({
            name: name(key.slice(prefix.length)),
            fields: { updatedAt: { integerValue: String(doc.updatedAt) } },
          }));
        return json(200, { documents });
      }
      const key = `${prefix}${docId}`;
      if (method === "GET") {
        const doc = docs.get(key);
        if (!doc) return json(404, { error: { status: "NOT_FOUND" } });
        return json(200, {
          name: name(docId),
          fields: { payload: { stringValue: doc.payload }, updatedAt: { integerValue: String(doc.updatedAt) } },
        });
      }
      if (method === "PATCH") {
        if (u.searchParams.get("currentDocument.exists") === "false" && docs.has(key)) {
          return json(409, { error: { status: "ALREADY_EXISTS" } });
        }
        const fields = JSON.parse(init.body).fields;
        docs.set(key, { payload: fields.payload.stringValue, updatedAt: Number(fields.updatedAt.integerValue) });
        return json(200, { name: name(docId), fields });
      }
      if (method === "DELETE") {
        docs.delete(key);
        return json(200, {});
      }
    }
    return json(404, { error: { message: "unknown endpoint" } });
  }

  return {
    config: { apiKey, projectId },
    fetchImpl,
    docs,
    requests,
    addUser: (email, password, uid) => users.set(email, { password, uid }),
    expireIdTokens: () => idTokens.clear(),
    revokeRefreshTokens: () => refreshTokens.clear(),
    setOffline: (value) => {
      offline = Boolean(value);
    },
    /** Everything Firestore holds, as one string, to assert nothing is stored in clear. */
    dump: () => JSON.stringify([...docs.entries()]),
  };
}
