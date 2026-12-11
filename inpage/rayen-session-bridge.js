/**
 * Rayen session reader, single-flight token refresher, and MV3 runtime session/active-patient
 * lifecycle bridge extracted from `content.js`.
 * Loaded immediately before `content.js` in Eloísa tabs and via CommonJS fallback in Node tests.
 */
((root) => {
  const PRODUCTO = "5";
  const VERSION_PRODUCTO = "2";

  /**
   * @typedef {{
   *   accessToken: string,
   *   refreshToken: string,
   *   nodeId: number,
   *   nodeName: string,
   *   fnpId: number,
   *   doctorName: string,
   *   doctorRut?: string,
   *   instrumentId?: number,
   *   activityIds?: number[],
   *   codigoDeis?: string,
   *   instruments: string[],
   *   roles: unknown[],
   *   url: string,
   * }} RayenBridgeSession
   */

  /** @param {unknown} v @returns {Record<string, unknown> | null} */
  function asRecord(v) {
    return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
  }

  /**
   * @param {{
   *   storage: Pick<Storage, "getItem" | "setItem"> | null,
   *   sessionStore: Pick<Storage, "getItem" | "setItem"> | null,
   *   fetchImpl: typeof fetch,
   *   origin: string,
   *   getHref: () => string,
   *   safeJsonParse: (value: unknown) => unknown,
   * }} deps
   */
  function createRayenSessionManager({
    storage,
    sessionStore,
    fetchImpl,
    origin,
    getHref,
    safeJsonParse,
  }) {
    /** @type {Promise<RayenBridgeSession | null> | null} */
    let refreshInFlight = null;

    function readRawUserSession() {
      const candidates = [storage, sessionStore];
      for (const storeObj of candidates) {
        if (!storeObj || typeof storeObj.getItem !== "function") continue;
        try {
          const raw = storeObj.getItem("userSession");
          if (!raw) continue;
          const data = asRecord(safeJsonParse(raw));
          if (data && !data.error) {
            return { data, storeObj };
          }
        } catch {
          // Ignore storage access errors
        }
      }
      return null;
    }

    /** @returns {RayenBridgeSession | null} */
    function readRayenSession() {
      const found = readRawUserSession();
      if (!found) return null;
      const { data } = found;

      const accessToken = String(data.accessToken || data.access_token || data.AccessToken || "");
      const refreshToken = String(
        data.refreshToken || data.refresh_token || data.RefreshToken || ""
      );
      const nodo = asRecord(safeJsonParse(data.nodo));
      const fnp = asRecord(safeJsonParse(data.funcionarioPrestador));
      const perfil = asRecord(safeJsonParse(data.perfil));
      const roles = safeJsonParse(data.roles) || [];

      const nodeId = Number(nodo?.id ?? nodo?.Id ?? data.idNodo ?? data.IdNodo ?? -1);
      const fnpId = Number(
        fnp?.id ??
          fnp?.Id ??
          perfil?.idFuncionario ??
          perfil?.IdFuncionario ??
          data.idFuncionario ??
          data.IdFuncionario ??
          -1
      );

      if (!accessToken || !(nodeId > 0) || !(fnpId > 0)) return null;

      const nameParts = [data.nombre, data.apellidoPaterno, data.apellidoMaterno]
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean);

      const rawInstruments = fnp?.instrumentos || fnp?.Instrumentos;
      const instrumentObjects = Array.isArray(rawInstruments) ? rawInstruments.map(asRecord).filter(Boolean) : [];
      const instruments = instrumentObjects
        .map((obj) => String(obj?.Nombre || obj?.nombre || ""))
        .filter(Boolean);
      const firstInstId = Number(instrumentObjects[0]?.Id ?? instrumentObjects[0]?.id ?? 0);
      const instrumentId = Number.isFinite(firstInstId) && firstInstId > 0 ? Math.trunc(firstInstId) : 0;
      const rawActIds = fnp?.idsActividades || fnp?.IdsActividades;
      const activityIds = Array.isArray(rawActIds)
        ? rawActIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const rawDocRut = String(fnp?.rut || fnp?.Rut || String(data.userName || "").split("@")[0] || "");
      const doctorRut = rawDocRut.replace(/[^0-9kK]/g, "").toUpperCase();
      const codigoDeis = String(nodo?.codigoDeis || nodo?.CodigoDeis || "").trim();

      return {
        accessToken,
        refreshToken,
        nodeId,
        nodeName: String(nodo?.razonSocial || nodo?.RazonSocial || "Hospital Hanga Roa"),
        fnpId,
        doctorName: nameParts.join(" ") || String(data.userName || "Profesional"),
        doctorRut,
        instrumentId,
        activityIds,
        codigoDeis,
        instruments,
        roles: Array.isArray(roles) ? roles : [],
        url: getHref(),
      };
    }

    /** @param {string} refreshToken */
    async function performTokenRefresh(refreshToken) {
      const body = `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`;
      const endpoints = [`${origin}/API/tokenAcceso`, `${origin}/API/token`];

      for (const endpoint of endpoints) {
        try {
          const response = await fetchImpl(endpoint, {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/x-www-form-urlencoded",
            },
            credentials: "same-origin",
            body,
          });
          if (response.status === 404 || response.status === 405) continue;
          if (!response.ok) return null;
          const rawText = await response.text();
          const parsed = rawText ? asRecord(safeJsonParse(rawText)) : null;
          if (!parsed || parsed.error) return null;

          const newAccess = String(
            parsed.accessToken || parsed.access_token || parsed.AccessToken || ""
          );
          if (!newAccess) return null;

          const newRefresh = String(
            parsed.refreshToken || parsed.refresh_token || parsed.RefreshToken || refreshToken
          );
          const newExpiresIn = parsed.expiresIn ?? parsed.expires_in;

          const existing = readRawUserSession();
          if (existing && typeof existing.storeObj.setItem === "function") {
            /** @type {Record<string, unknown>} */
            const mergedRaw = {
              ...existing.data,
              ...parsed,
              accessToken: newAccess,
              refreshToken: newRefresh,
              ...(newExpiresIn !== undefined ? { expiresIn: newExpiresIn } : {}),
              funcionarioPrestador: existing.data.funcionarioPrestador,
              nodo: existing.data.nodo,
            };
            delete mergedRaw.error;
            try {
              existing.storeObj.setItem("userSession", JSON.stringify(mergedRaw));
            } catch {
              // Ignore storage write errors
            }
          }
          return readRayenSession();
        } catch {
          return null;
        }
      }
      return null;
    }

    /**
     * Recovers from Eloísa HTTP 412 (token expired) or stale-token 401 by first
     * re-reading localStorage (in case Eloísa already rotated it) and otherwise
     * running a single-flight refresh_token request identical to Eloísa's own client.
     * @param {RayenBridgeSession | null | undefined} failedSession
     */
    async function tryRecoverSessionToken(failedSession) {
      const latest = readRayenSession();
      if (latest && failedSession && latest.accessToken !== failedSession.accessToken) {
        return latest;
      }
      const rt = (latest && latest.refreshToken) || (failedSession && failedSession.refreshToken);
      if (!rt) return null;

      if (!refreshInFlight) {
        refreshInFlight = performTokenRefresh(rt).finally(() => {
          refreshInFlight = null;
        });
      }
      return await refreshInFlight;
    }

    /** @param {RayenBridgeSession | null | undefined} session */
    function sanitizeSession(session) {
      if (!session) return { loggedIn: false, url: getHref() };
      return {
        loggedIn: true,
        nodeId: session.nodeId,
        nodeName: session.nodeName,
        fnpId: session.fnpId,
        doctorName: session.doctorName,
        instruments: session.instruments,
        url: session.url,
      };
    }

    /** @param {RayenBridgeSession} session */
    function buildHeaders(session) {
      return {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
        VersionProducto: VERSION_PRODUCTO,
        Producto: PRODUCTO,
        NodeId: String(session.nodeId),
        "X-Sec-Ch-Nuf": String(session.fnpId),
        Authorization: `Bearer ${session.accessToken}`,
      };
    }

    return {
      readRawUserSession,
      readRayenSession,
      tryRecoverSessionToken,
      sanitizeSession,
      buildHeaders,
    };
  }

  /**
   * Registers the MV3 `chrome.runtime.onMessage` bridge listener, session/active-patient
   * change broadcasting, and automatic zombie-context teardown on extension reload.
   * @param {{
   *   bridge: {
   *     handleAction: (message: Record<string, unknown>) => Promise<unknown>,
   *     readRayenSession: () => RayenBridgeSession | null,
   *     readActivePatientFromDom: () => { rutRaw?: string, name?: string } | null,
   *     sanitizeSession: (session: RayenBridgeSession | null) => Record<string, unknown>,
   *     clearDomCache: () => void,
   *     RUNTIME_EVENTS: EloisaContractsApi["RUNTIME_EVENTS"],
   *     ERROR_CODES: EloisaContractsApi["ERROR_CODES"],
   *   },
   *   domHelper?: {
   *     registerDomSync?: (doc: Document, win: Window, cb: () => void, opts?: { debounceMs?: number }) => () => void,
   *     teardownInvalidatedContext?: (doc: Document) => void,
   *   } | null,
   *   chromeApi: typeof chrome,
   *   doc: Document,
   *   win: Window,
   * }} opts
   */
  function installBridgeLifecycle({ bridge, domHelper = null, chromeApi, doc, win }) {
    chromeApi.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
      const message =
        rawMessage && typeof rawMessage === "object"
          ? /** @type {Record<string, unknown>} */ (rawMessage)
          : null;
      if (!message || !message.action) return false;
      bridge
        .handleAction(message)
        .then((res) => sendResponse(res))
        .catch((err) =>
          sendResponse({
            ok: false,
            code: bridge.ERROR_CODES.CONTENT_ERROR,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    });

    let lastSessionFingerprint = "";
    let lastActivePatientFp = "";
    /** @type {ReturnType<typeof setInterval> | null} */
    let sessionPollTimer = null;
    /** @type {(() => void) | null} */
    let disposeActivePatientSync = null;

    function teardownZombieRuntime() {
      if (sessionPollTimer != null) {
        clearInterval(sessionPollTimer);
        sessionPollTimer = null;
      }
      if (typeof disposeActivePatientSync === "function") {
        disposeActivePatientSync();
        disposeActivePatientSync = null;
      }
      domHelper?.teardownInvalidatedContext?.(doc);
      win.removeEventListener("storage", onStorageChange);
      win.removeEventListener("focus", checkSessionChange);
      doc.removeEventListener("visibilitychange", onVisibilityChange);
    }

    function checkActivePatientChange() {
      if (!chromeApi || !chromeApi.runtime || !chromeApi.runtime.id) {
        teardownZombieRuntime();
        return;
      }
      const session = bridge.readRayenSession();
      if (!session) {
        lastActivePatientFp = "";
        return;
      }
      const ap = bridge.readActivePatientFromDom();
      const fp = ap && (ap.rutRaw || ap.name) ? `${ap.rutRaw || ""}|${ap.name || ""}` : "";
      if (!fp || fp === lastActivePatientFp) return;
      lastActivePatientFp = fp;
      try {
        // Broadcast zero-PHI signal only; Side Panel pulls patient details via GET_ACTIVE_PATIENT if Follow is active.
        chromeApi.runtime
          .sendMessage({
            type: bridge.RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED,
          })
          .catch(() => {});
      } catch {
        teardownZombieRuntime();
      }
    }

    function checkSessionChange() {
      // Self-cleanup if this isolated world's extension was reloaded/uninstalled
      if (!chromeApi || !chromeApi.runtime || !chromeApi.runtime.id) {
        teardownZombieRuntime();
        return;
      }
      const session = bridge.readRayenSession();
      const fp = session
        ? `${session.nodeId}:${session.fnpId}:${Boolean(session.accessToken)}`
        : "LOGGED_OUT";
      if (fp !== lastSessionFingerprint) {
        lastSessionFingerprint = fp;
        if (!session) {
          lastActivePatientFp = "";
          bridge.clearDomCache();
        }
        try {
          chromeApi.runtime
            .sendMessage({
              type: bridge.RUNTIME_EVENTS.SESSION_CHANGED,
              session: bridge.sanitizeSession(session),
            })
            .catch(() => {});
        } catch {
          teardownZombieRuntime();
        }
      }
    }

    /** @param {StorageEvent} event */
    function onStorageChange(event) {
      if (!event.key || event.key === "userSession") checkSessionChange();
    }

    function onVisibilityChange() {
      if (doc.visibilityState === "visible") {
        checkSessionChange();
        checkActivePatientChange();
      }
    }

    checkSessionChange();
    checkActivePatientChange();
    if (domHelper && typeof domHelper.registerDomSync === "function") {
      disposeActivePatientSync = domHelper.registerDomSync(
        doc,
        win,
        checkActivePatientChange,
        { debounceMs: 260 }
      );
    }
    win.addEventListener("storage", onStorageChange);
    win.addEventListener("focus", checkSessionChange);
    doc.addEventListener("visibilitychange", onVisibilityChange);
    // HTML5 `storage` event does NOT fire in the same tab that wrote localStorage.userSession.
    // Lightweight same-tab check (only when tab is visible) detects SPA login/logout immediately.
    sessionPollTimer = setInterval(() => {
      if (doc.visibilityState === "visible") checkSessionChange();
    }, 2500);

    return { teardownZombieRuntime };
  }

  const api = { createRayenSessionManager, installBridgeLifecycle };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenSessionBridge = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
