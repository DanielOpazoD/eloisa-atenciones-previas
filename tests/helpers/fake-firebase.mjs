/**
 * In-memory stand-in for the three Firebase REST endpoints the extension uses
 * (Identity Toolkit incl. Google createAuthUri/signInWithIdp, Secure Token, Firestore).
 * No network: `fetch` is this function. `createFakeGoogleTabs` plays the browser tab
 * in which the clinician signs in with Google.
 * It enforces the same per-uid rule as `firestore.rules`.
 */
export function createFakeFirebase({ apiKey = "AIzaSyntheticKey0123456789abcdefghij", projectId = "eloisa-sync-test" } = {}) {
  /** @type {Map<string, { password: string, uid: string }>} */
  const users = new Map();
  /** Google accounts Firebase knows: email → uid. */
  /** @type {Map<string, string>} */
  const googleUsers = new Map();
  /** createAuthUri sessions: sessionId → nonce. */
  /** @type {Map<string, string>} */
  const googleSessions = new Map();
  let googleEnabled = true;
  let signupDisabled = true;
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
      if (u.pathname === "/v1/accounts:createAuthUri") {
        if (!googleEnabled) return json(400, { error: { message: "OPERATION_NOT_ALLOWED" } });
        if (body.providerId !== "google.com" || body.continueUri !== `https://${projectId}.firebaseapp.com/__/auth/handler`) {
          return json(400, { error: { message: "INVALID_CONTINUE_URI" } });
        }
        counter += 1;
        const sessionId = `session-${counter}`;
        const nonce = `nonce-${counter}`;
        googleSessions.set(sessionId, nonce);
        const authUri = `https://accounts.google.com/o/oauth2/auth?client_id=sintetico.apps.googleusercontent.com&response_type=id_token&redirect_uri=${encodeURIComponent(body.continueUri)}&nonce=${nonce}&state=st-${counter}`;
        return json(200, { authUri, sessionId, providerId: "google.com" });
      }
      if (u.pathname === "/v1/accounts:signInWithIdp") {
        // The synthetic Google id_token is `google|<email>|<nonce>`, carried in the fragment.
        const fragment = new URLSearchParams(String(body.requestUri || "").split("#")[1] || "");
        const [kind, email, nonce] = String(fragment.get("id_token") || "").split("|");
        if (kind !== "google" || !body.sessionId || googleSessions.get(body.sessionId) !== nonce) {
          return json(400, { error: { message: "INVALID_IDP_RESPONSE : bad token" } });
        }
        googleSessions.delete(body.sessionId);
        let uid = googleUsers.get(email) || users.get(email)?.uid || "";
        if (!uid) {
          if (signupDisabled) return json(400, { error: { message: "ADMIN_ONLY_OPERATION" } });
          uid = `uidGoogle${(counter += 1)}`;
        }
        googleUsers.set(email, uid);
        const refreshToken = `refresh-${uid}-${(counter += 1)}`;
        refreshTokens.set(refreshToken, uid);
        return json(200, { localId: uid, email, idToken: issue(uid), refreshToken, expiresIn: "3600", providerId: "google.com" });
      }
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
    addGoogleUser: (email, uid) => googleUsers.set(email, uid),
    setGoogleEnabled: (value) => {
      googleEnabled = Boolean(value);
    },
    setSignupDisabled: (value) => {
      signupDisabled = Boolean(value);
    },
    expireIdTokens: () => idTokens.clear(),
    revokeRefreshTokens: () => refreshTokens.clear(),
    setOffline: (value) => {
      offline = Boolean(value);
    },
    /** Everything Firestore holds, as one string, to assert nothing is stored in clear. */
    dump: () => JSON.stringify([...docs.entries()]),
  };
}

/**
 * Browser tabs stand-in for Google sign-in. `onOpen(tab, tabs)` runs when the extension
 * opens a tab and decides what "the clinician" does there (navigate, close, nothing).
 * @param {{ onOpen?: (tab: { id: number, url: string }, tabs: any) => void, activeTabId?: number }} [opts]
 */
export function createFakeGoogleTabs({ onOpen = () => {}, activeTabId = 1 } = {}) {
  const updated = new Set();
  const removedListeners = new Set();
  const opened = [];
  const removed = [];
  const activated = [];
  let nextId = 100;
  const tabs = {
    opened,
    removed,
    activated,
    listenerCount: () => updated.size + removedListeners.size,
    query: async () => [{ id: activeTabId, active: true }],
    create: async ({ url }) => {
      const tab = { id: (nextId += 1), url };
      opened.push(tab);
      setTimeout(() => onOpen(tab, tabs), 0);
      return tab;
    },
    update: async (id, props) => {
      if (props?.active) activated.push(id);
      return { id };
    },
    remove: async (id) => {
      removed.push(id);
      for (const fn of [...removedListeners]) fn(id, {});
    },
    /** Simulates the tab navigating (Google redirecting it somewhere). */
    navigate: (id, url) => {
      for (const fn of [...updated]) fn(id, { url }, { id, url });
    },
    onUpdated: { addListener: (fn) => updated.add(fn), removeListener: (fn) => updated.delete(fn) },
    onRemoved: { addListener: (fn) => removedListeners.add(fn), removeListener: (fn) => removedListeners.delete(fn) },
  };
  return tabs;
}

/** What Google sends back to the project's handler after a successful sign-in. */
export function googleRedirectFor(authUri, email) {
  const u = new URL(authUri);
  const redirect = u.searchParams.get("redirect_uri");
  const nonce = u.searchParams.get("nonce");
  const state = u.searchParams.get("state");
  return `${redirect}#state=${state}&id_token=${encodeURIComponent(`google|${email}|${nonce}`)}`;
}
