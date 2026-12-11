/**
 * External bridge & optional-origin RPC handlers for the MV3 Service Worker
 * (AI providers, MMRAD RIS, SYSLAB bridge, Exalab bridge/auto-sync, Firebase REST).
 * Loaded via `importScripts("lib/bg-external-handlers.js")` in `background.js` and
 * via CommonJS fallback in Node unit tests.
 */
((root) => {
  /**
   * @typedef {{ id?: string, url?: string, tab?: { id?: number, url?: string } }} BgExtMessageSender
   * @param {{
   *   chromeApi: typeof chrome,
   *   contracts: EloisaContractsApi,
   *   aiProviders?: EloisaAiProvidersApi | null,
   *   mmradApi?: EloisaMmradApi | null,
   *   syslabApi?: EloisaSyslabApi | null,
   *   exalabBridgeApi?: EloisaExalabBridgeApi | null,
   *   exalabAutoSyncApi?: EloisaExalabAutoSyncApi | null,
   *   firebaseApi?: EloisaFirebaseApi | null,
   *   fichaMedicoApi?: EloisaFichaMedicoApi | null,
   *   urgenciaApi?: EloisaUrgenciaApi | null,
   *   fetchImpl?: typeof fetch | null,
   *   keepaliveIntervalMs?: number,
   *   isExtensionPageSender: (sender: BgExtMessageSender | null | undefined) => boolean,
   *   rejectUnauthorizedSender: (sendResponse: (res?: unknown) => void, code?: string) => boolean,
   * }} deps
   */
  function createBgExternalHandlers({
    chromeApi,
    contracts,
    aiProviders = null,
    mmradApi = null,
    syslabApi = null,
    exalabBridgeApi = null,
    exalabAutoSyncApi = null,
    firebaseApi = null,
    fichaMedicoApi = null,
    urgenciaApi = null,
    fetchImpl = null,
    keepaliveIntervalMs = 20000,
    isExtensionPageSender,
    rejectUnauthorizedSender,
  }) {
    const { ERROR_CODES, RUNTIME_EVENTS } = contracts;

    /** @param {readonly string[]} origins */
    async function hasOriginPermissions(origins) {
      if (!chromeApi?.permissions?.contains) return true;
      try {
        return Boolean(await chromeApi.permissions.contains({ origins: [...origins] }));
      } catch {
        return false;
      }
    }

    /** @param {string} code @param {string} error @param {Record<string, unknown>} [extra] */
    const fail = (code, error, extra) => ({ ok: false, code, error, ...extra });

    /** @param {unknown} payload @param {{ isTest?: boolean }} [opts] */
    async function handleAiRequest(payload, { isTest = false } = {}) {
      if (!aiProviders) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo de proveedores IA no disponible en el service worker.");
      const reqPayload = payload && typeof payload === "object" ? /** @type {Record<string, unknown>} */ (payload) : {};
      const providerDef = aiProviders.getAiProvider(String(reqPayload.provider || ""));
      if (!providerDef) return fail(ERROR_CODES.AI_INVALID_CONFIG, "Proveedor de IA no soportado.");
      if (!(await hasOriginPermissions([providerDef.originPattern]))) {
        return fail(ERROR_CODES.AI_PERMISSION_DENIED, `Autoriza primero el acceso a ${providerDef.label} (${providerDef.originPattern}).`, {
          originPattern: providerDef.originPattern,
          provider: providerDef.id,
        });
      }

      if (isTest) {
        return await aiProviders.testAiProviderConnection({
          fetchImpl,
          provider: providerDef.id,
          apiKey: reqPayload.apiKey,
          model: reqPayload.model,
          timeoutMs: reqPayload.timeoutMs,
        });
      }

      return await aiProviders.executeAiCompletion({
        fetchImpl,
        provider: providerDef.id,
        apiKey: reqPayload.apiKey,
        model: reqPayload.model,
        systemPrompt: reqPayload.systemPrompt,
        userPrompt: reqPayload.userPrompt,
        maxTokens: reqPayload.maxTokens,
        temperature: reqPayload.temperature,
        timeoutMs: reqPayload.timeoutMs,
      });
    }

    /**
     * Executes MMRAD RIS queries/reports/PDFs directly from the service worker using the
     * clinician's own live Chrome session on `https://ris.mmrad.cl` (zero stored passwords).
     * @param {string} type @param {unknown} reqPayload
     */
    async function handleMmradRequest(type, reqPayload) {
      if (!mmradApi) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo MMRAD no disponible en el service worker.");
      if (typeof fetchImpl !== "function") return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");
      if (!(await hasOriginPermissions([mmradApi.MMRAD_ORIGIN_PATTERN]))) {
        return fail(ERROR_CODES.MMRAD_PERMISSION_DENIED, "Autoriza el acceso opcional a ris.mmrad.cl para consultar imágenes e informes.");
      }

      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};
      if (type === RUNTIME_EVENTS.MMRAD_SEARCH) {
        return await mmradApi.searchMmradExams({
          fetchImpl,
          rut: payload.rut,
          patientName: payload.patientName,
          includeAltDv: Boolean(payload.includeAltDv),
          dateFrom: payload.dateFrom,
          dateTo: payload.dateTo,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.MMRAD_REPORT) {
        return await mmradApi.fetchMmradReport({
          fetchImpl,
          reportUrl: payload.reportUrl,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.MMRAD_PDF) {
        return await mmradApi.fetchMmradPdf({
          fetchImpl,
          pdfUrl: payload.pdfUrl,
          fileName: payload.fileName,
          timeoutMs: payload.timeoutMs,
        });
      }
      return {
        ok: false,
        code: ERROR_CODES.MMRAD_ERROR,
        error: "Acción MMRAD desconocida.",
      };
    }

    /**
     * Prevents Chrome MV3 service-worker idle termination (~30 s) during slower
     * upstream SYSLAB scrapes (up to 4 sequential 20 s hops for PDF/details).
     * @template T
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async function withWorkerKeepalive(fn) {
      const intervalMs = Number(keepaliveIntervalMs);
      /** @type {ReturnType<typeof setInterval> | null} */
      let timer = null;
      if (intervalMs > 0 && typeof setInterval === "function") {
        timer = setInterval(() => {
          try {
            if (typeof chromeApi?.runtime?.getPlatformInfo === "function") {
              Promise.resolve(chromeApi.runtime.getPlatformInfo()).catch(() => {});
            } else if (typeof chromeApi?.storage?.session?.get === "function") {
              Promise.resolve(chromeApi.storage.session.get("__eloisa_keepalive")).catch(() => {});
            }
          } catch {
            // Best-effort keepalive ping
          }
        }, intervalMs);
      }
      try {
        return await fn();
      } finally {
        if (timer != null) clearInterval(timer);
      }
    }

    /**
     * Routes SYSLAB Mac Mini bridge requests through the MV3 Service Worker with
     * least-privilege optional_host_permissions enforcement and Bearer token hygiene.
     * @param {string} type @param {unknown} reqPayload
     */
    async function handleSyslabRequest(type, reqPayload) {
      if (!syslabApi) return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo SYSLAB no disponible en el service worker.");
      if (typeof fetchImpl !== "function") return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");

      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};
      const baseUrl = syslabApi.normalizeSyslabBaseUrl(
        String(payload.baseUrl || syslabApi.DEFAULT_SYSLAB_BASE_URL)
      );
      const originPattern = baseUrl ? syslabApi.getSyslabOriginPattern(baseUrl) : null;
      if (!baseUrl || !originPattern) {
        return fail(ERROR_CODES.SYSLAB_INVALID_CONFIG, "URL del puente SYSLAB inválida. Debe ser HTTPS (o localhost/127.0.0.1).");
      }

      if (!(await hasOriginPermissions([originPattern]))) {
        return fail(ERROR_CODES.SYSLAB_PERMISSION_DENIED, `Autoriza primero el acceso opcional al puente SYSLAB (${originPattern}).`, { originPattern });
      }

      return await withWorkerKeepalive(async () => {
        if (type === RUNTIME_EVENTS.SYSLAB_HEALTH) {
          return await syslabApi.checkSyslabHealth({
            fetchImpl,
            baseUrl,
            token: payload.token,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_SEARCH) {
          return await syslabApi.searchSyslabExams({
            fetchImpl,
            baseUrl,
            token: payload.token,
            rut: payload.rut,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_DETAILS) {
          return await syslabApi.fetchSyslabDetails({
            fetchImpl,
            baseUrl,
            token: payload.token,
            links: payload.links,
            timeoutMs: payload.timeoutMs,
          });
        }
        if (type === RUNTIME_EVENTS.SYSLAB_PDF) {
          return await syslabApi.fetchSyslabPdf({
            fetchImpl,
            baseUrl,
            token: payload.token,
            link: payload.link,
            fileName: payload.fileName,
            timeoutMs: payload.timeoutMs,
          });
        }
        return {
          ok: false,
          code: ERROR_CODES.SYSLAB_ERROR,
          error: "Acción SYSLAB desconocida.",
        };
      });
    }

    /**
     * Routes Exalab Mac Mini bridge requests through the MV3 Service Worker with
     * least-privilege optional_host_permissions enforcement and Bearer token hygiene.
     * @param {string} type @param {Record<string, unknown> | null | undefined} reqPayload
     */
    async function handleExalabRequest(type, reqPayload) {
      if (!exalabBridgeApi) {
        return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Módulo puente Exalab no disponible en el service worker." };
      }
      if (typeof fetchImpl !== "function") {
        return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Fetch no disponible en el entorno de ejecución." };
      }
      const payload = reqPayload && typeof reqPayload === "object" ? reqPayload : {};
      const baseUrl = exalabBridgeApi.normalizeExalabBridgeBaseUrl(
        payload.baseUrl || exalabBridgeApi.DEFAULT_EXALAB_BRIDGE_BASE_URL
      );
      const originPattern = baseUrl ? exalabBridgeApi.getExalabBridgeOriginPattern(baseUrl) : null;
      if (!baseUrl || !originPattern) {
        return { ok: false, code: ERROR_CODES.EXALAB_INVALID_CONFIG, error: "URL del puente Exalab inválida. Debe ser HTTPS (o localhost/127.0.0.1)." };
      }
      if (!(await hasOriginPermissions([originPattern]))) {
        return { ok: false, code: ERROR_CODES.EXALAB_PERMISSION_DENIED, originPattern, error: `Autoriza primero el acceso opcional al puente Exalab (${originPattern}).` };
      }
      const token = String(payload.token || "");
      const timeoutMs = typeof payload.timeoutMs === "number" ? payload.timeoutMs : undefined;
      return await withWorkerKeepalive(async () => {
        if (type === RUNTIME_EVENTS.EXALAB_HEALTH) {
          return await exalabBridgeApi.checkExalabBridgeHealth({ fetchImpl, baseUrl, token, timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_SEARCH) {
          return await exalabBridgeApi.searchExalabBridgeExams({ fetchImpl, baseUrl, token, rut: String(payload.rut || ""), timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_PDF) {
          return await exalabBridgeApi.fetchExalabBridgePdf({ fetchImpl, baseUrl, token, source: String(payload.source || ""), id: String(payload.id || ""), rut: String(payload.rut || ""), fileName: typeof payload.fileName === "string" ? payload.fileName : undefined, timeoutMs });
        }
        if (type === RUNTIME_EVENTS.EXALAB_SYNC_SESSION) {
          if (!exalabAutoSyncApi) return { ok: false, code: ERROR_CODES.BACKGROUND_ERROR, error: "Auto-sync Exalab no disponible." };
          return await exalabAutoSyncApi.syncExalabFromChrome({ chromeApi, fetchImpl, exalabBridgeApi, baseUrl, token, timeoutMs });
        }
        return { ok: false, code: ERROR_CODES.EXALAB_ERROR, error: "Acción puente Exalab desconocida." };
      });
    }

    /**
     * Optional extension account (Firebase REST). The payload the panel sends is already
     * encrypted client-side; this hop only enforces the optional host permissions.
     * @param {unknown} reqPayload
     */
    async function handleFirebaseRequest(reqPayload) {
      if (!firebaseApi) {
        return {
          ok: false,
          code: ERROR_CODES.BACKGROUND_ERROR,
          error: "Módulo de cuenta no disponible en el service worker.",
        };
      }
      if (!(await hasOriginPermissions(firebaseApi.FIREBASE_ORIGIN_PATTERNS))) {
        return {
          ok: false,
          code: ERROR_CODES.FIREBASE_PERMISSION_DENIED,
          error: "Autoriza primero el acceso opcional a Firebase desde «Cuenta y sincronización».",
        };
      }
      return await withWorkerKeepalive(() =>
        firebaseApi.executeFirebaseOperation({ fetchImpl, tabsApi: chromeApi.tabs || null, payload: reqPayload })
      );
    }

    /**
     * Dispatches external RPC messages (AI, MMRAD, SYSLAB, Exalab, Firebase).
     * Returns `null` if `msgType` is not an external message; otherwise returns the
     * `chrome.runtime.onMessage` boolean keep-channel signal (`true` or `false`).
     * @param {string} msgType
     * @param {Record<string, unknown>} message
     * @param {Record<string, unknown> | null} msgPayload
     * @param {BgExtMessageSender | null | undefined} sender
     * @param {(res?: unknown) => void} sendResponse
     * @returns {boolean | null}
     */
    function dispatchExternalMessage(msgType, message, msgPayload, sender, sendResponse) {
      if (
        msgType === RUNTIME_EVENTS.AI_COMPLETE ||
        msgType === RUNTIME_EVENTS.AI_TEST_CONNECTION
      ) {
        if (!isExtensionPageSender(sender)) return rejectUnauthorizedSender(sendResponse);
        handleAiRequest(message.payload, {
          isTest: msgType === RUNTIME_EVENTS.AI_TEST_CONNECTION,
        })
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.BACKGROUND_ERROR,
              error: aiProviders
                ? aiProviders.sanitizeErrorMessage(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.apiKey === "string" ? msgPayload.apiKey : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.MMRAD_SEARCH ||
        msgType === RUNTIME_EVENTS.MMRAD_REPORT ||
        msgType === RUNTIME_EVENTS.MMRAD_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.MMRAD_ERROR);
        }
        handleMmradRequest(msgType, message.payload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.MMRAD_ERROR,
              error: String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.SYSLAB_HEALTH ||
        msgType === RUNTIME_EVENTS.SYSLAB_SEARCH ||
        msgType === RUNTIME_EVENTS.SYSLAB_DETAILS ||
        msgType === RUNTIME_EVENTS.SYSLAB_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.SYSLAB_ERROR);
        }
        handleSyslabRequest(msgType, message.payload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.SYSLAB_ERROR,
              error: syslabApi
                ? syslabApi.sanitizeSyslabError(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.token === "string" ? msgPayload.token : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.EXALAB_HEALTH ||
        msgType === RUNTIME_EVENTS.EXALAB_SEARCH ||
        msgType === RUNTIME_EVENTS.EXALAB_PDF ||
        msgType === RUNTIME_EVENTS.EXALAB_SYNC_SESSION
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.EXALAB_ERROR);
        }
        handleExalabRequest(msgType, msgPayload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.EXALAB_ERROR,
              error: exalabBridgeApi
                ? exalabBridgeApi.sanitizeExalabBridgeError(
                    err && err.message ? err.message : err,
                    typeof msgPayload?.token === "string" ? msgPayload.token : undefined
                  )
                : String(err && err.message ? err.message : err),
            })
          );
        return true;
      }

      if (msgType === RUNTIME_EVENTS.FIREBASE_CALL) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.FIREBASE_ERROR);
        }
        handleFirebaseRequest(message.payload)
          .then((res) => sendResponse(res))
          .catch(() =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.FIREBASE_ERROR,
              error: "Error al comunicarse con Firebase.",
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION ||
        msgType === RUNTIME_EVENTS.FICHAMEDICO_LOGIN ||
        msgType === RUNTIME_EVENTS.FICHAMEDICO_SELECT_FACILITY ||
        msgType === RUNTIME_EVENTS.FICHAMEDICO_MFA_VALIDATE ||
        msgType === RUNTIME_EVENTS.FICHAMEDICO_SEARCH_EPISODES ||
        msgType === RUNTIME_EVENTS.FICHAMEDICO_FETCH_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.FICHAMEDICO_ERROR);
        }
        handleFichaMedicoRequest(msgType, msgPayload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.FICHAMEDICO_ERROR,
              error: fichaMedicoApi
                ? fichaMedicoApi.scrubFichaMedicoError(
                    err && err.message ? err.message : err,
                    [
                      typeof msgPayload?.password === "string" ? msgPayload.password : undefined,
                      typeof msgPayload?.firstToken === "string" ? msgPayload.firstToken : undefined,
                    ]
                  )
                : "Error al comunicarse con Ficha Médico.",
            })
          );
        return true;
      }

      if (
        msgType === RUNTIME_EVENTS.URGENCIA_LOGIN ||
        msgType === RUNTIME_EVENTS.URGENCIA_OTP_VALIDATE ||
        msgType === RUNTIME_EVENTS.URGENCIA_SELECT_PROFILE ||
        msgType === RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES ||
        msgType === RUNTIME_EVENTS.URGENCIA_FETCH_DAU_PDF
      ) {
        if (!isExtensionPageSender(sender)) {
          return rejectUnauthorizedSender(sendResponse, ERROR_CODES.URGENCIA_ERROR);
        }
        handleUrgenciaRequest(msgType, msgPayload)
          .then((res) => sendResponse(res))
          .catch((err) =>
            sendResponse({
              ok: false,
              code: ERROR_CODES.URGENCIA_ERROR,
              error: urgenciaApi
                ? urgenciaApi.scrubUrgenciaError(err && err.message ? err.message : err, [
                    typeof msgPayload?.password === "string" ? msgPayload.password : undefined,
                    typeof msgPayload?.contextId === "string" ? msgPayload.contextId : undefined,
                  ])
                : "Error al comunicarse con Urgencias SaludEnRed.",
            })
          );
        return true;
      }

      return null;
    }

    /** @param {string} type @param {unknown} reqPayload */
    async function handleFichaMedicoRequest(type, reqPayload) {
      if (!fichaMedicoApi) {
        return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo Ficha Médico no disponible en el service worker.");
      }
      if (typeof fetchImpl !== "function") {
        return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");
      }
      if (!(await hasOriginPermissions(fichaMedicoApi.FICHAMEDICO_ORIGINS))) {
        return fail(
          ERROR_CODES.FICHAMEDICO_PERMISSION_DENIED,
          "Autoriza el acceso opcional a fichamedico.rayensalud.cl para consultar informes de hospitalización."
        );
      }
      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};

      if (type === RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION) {
        return await fichaMedicoApi.probeBrowserSession({ fetchImpl, timeoutMs: payload.timeoutMs });
      }
      if (type === RUNTIME_EVENTS.FICHAMEDICO_LOGIN) {
        return await fichaMedicoApi.loginWithCredentials({
          fetchImpl,
          user: payload.user,
          password: payload.password,
          preferredFacilityId: payload.preferredFacilityId,
          preferredRoleId: payload.preferredRoleId,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.FICHAMEDICO_SELECT_FACILITY) {
        return await fichaMedicoApi.completeFacilityAccess({
          fetchImpl,
          domain: payload.domain,
          facilityId: payload.facilityId,
          facilityName: payload.facilityName,
          roleId: payload.roleId,
          roleName: payload.roleName,
          userId: payload.userId,
          firstToken: payload.firstToken,
          fullName: payload.fullName,
          skipMfa: Boolean(payload.skipMfa),
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.FICHAMEDICO_MFA_VALIDATE) {
        return await fichaMedicoApi.validateMfaAndComplete({
          fetchImpl,
          code: payload.code,
          mfaToken: payload.mfaToken,
          pendingFacility: payload.pendingFacility,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.FICHAMEDICO_SEARCH_EPISODES) {
        return await fichaMedicoApi.searchHospitalizationEpisodes({
          fetchImpl,
          session: payload.session,
          rut: payload.rut,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.FICHAMEDICO_FETCH_PDF) {
        return await withWorkerKeepalive(() =>
          fichaMedicoApi.fetchHospitalizationReportPdf({
            fetchImpl,
            session: payload.session,
            encId: payload.encId,
            reportType: payload.reportType,
            startPeriod: payload.startPeriod,
            endPeriod: payload.endPeriod,
            facilityId: payload.facilityId,
            fileName: payload.fileName,
            timeoutMs: payload.timeoutMs,
          })
        );
      }
      return fail(ERROR_CODES.FICHAMEDICO_ERROR, "Operación de Ficha Médico no soportada.");
    }

    /** @param {string} type @param {unknown} reqPayload */
    async function handleUrgenciaRequest(type, reqPayload) {
      if (!urgenciaApi) {
        return fail(ERROR_CODES.BACKGROUND_ERROR, "Módulo Urgencias DAU no disponible en el service worker.");
      }
      if (typeof fetchImpl !== "function") {
        return fail(ERROR_CODES.BACKGROUND_ERROR, "Fetch no disponible en el entorno de ejecución.");
      }
      if (!(await hasOriginPermissions(urgenciaApi.URGENCIA_ORIGINS))) {
        return fail(
          ERROR_CODES.URGENCIA_PERMISSION_DENIED,
          "Autoriza el acceso opcional a api.saludenred.cl para consultar informes DAU de Urgencias."
        );
      }
      const payload = reqPayload && typeof reqPayload === "object" ? /** @type {Record<string, unknown>} */ (reqPayload) : {};

      if (type === RUNTIME_EVENTS.URGENCIA_LOGIN) {
        return await urgenciaApi.loginWithCredentials({
          fetchImpl,
          domain: payload.domain,
          username: payload.username,
          password: payload.password,
          preferredFacilityId: payload.preferredFacilityId,
          preferredProfessionTypeId: payload.preferredProfessionTypeId,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.URGENCIA_OTP_VALIDATE) {
        return await urgenciaApi.validateOtpAndComplete({
          fetchImpl,
          domain: payload.domain,
          username: payload.username,
          otp: payload.otp,
          contextId: payload.contextId,
          preferredFacilityId: payload.preferredFacilityId,
          preferredProfessionTypeId: payload.preferredProfessionTypeId,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.URGENCIA_SELECT_PROFILE) {
        return await urgenciaApi.selectProfileAndGetTicket({
          fetchImpl,
          contextId: payload.contextId,
          choice: payload.choice,
          username: payload.username,
          domain: payload.domain,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES) {
        return await urgenciaApi.searchPatientDauEpisodes({
          fetchImpl,
          session: payload.session,
          rut: payload.rut,
          timeoutMs: payload.timeoutMs,
        });
      }
      if (type === RUNTIME_EVENTS.URGENCIA_FETCH_DAU_PDF) {
        return await withWorkerKeepalive(() =>
          urgenciaApi.fetchDauPdf({
            fetchImpl,
            session: payload.session,
            admissionId: payload.admissionId,
            attentionId: payload.attentionId,
            patientId: payload.patientId,
            facilityId: payload.facilityId,
            fileName: payload.fileName,
            timeoutMs: payload.timeoutMs,
          })
        );
      }
      return fail(ERROR_CODES.URGENCIA_ERROR, "Operación de Urgencias no soportada.");
    }

    return {
      handleAiRequest,
      handleMmradRequest,
      handleSyslabRequest,
      handleExalabRequest,
      handleFirebaseRequest,
      handleFichaMedicoRequest,
      handleUrgenciaRequest,
      dispatchExternalMessage,
    };
  }

  const api = { createBgExternalHandlers };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaBgExternalHandlers = api;
})(typeof globalThis !== "undefined" ? globalThis : self);
