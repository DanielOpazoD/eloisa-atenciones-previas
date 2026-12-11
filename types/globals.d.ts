/**
 * Ambient type definitions for Chrome MV3 APIs and browser globals so
 * `tsc -p jsconfig.json --noEmit` verifies the entire extension with zero
 * build step and zero runtime dependencies.
 */

declare const chrome: {
  runtime: {
    id?: string;
    getURL?(path: string): string;
    getManifest?(): { version?: string };
    getPlatformInfo?(): Promise<{ os?: string; arch?: string }>;
    sendMessage<T = Record<string, unknown>>(message: unknown): Promise<T>;
    onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: { id?: string; url?: string; tab?: { id?: number; url?: string } },
          sendResponse: (response?: unknown) => void
        ) => boolean | void
      ): void;
      removeListener(callback: (...args: never[]) => unknown): void;
    };
    onInstalled: { addListener(callback: () => void): void };
    onStartup: { addListener(callback: () => void): void };
  };
  tabs: {
    query(queryInfo: { url?: string; active?: boolean; lastFocusedWindow?: boolean }): Promise<Array<{
      id?: number;
      windowId?: number;
      active?: boolean;
      discarded?: boolean;
      status?: string;
      url?: string;
      lastAccessed?: number;
    }>>;
    sendMessage<T = Record<string, unknown>>(tabId: number, message: unknown): Promise<T>;
    update(tabId: number, props: { active?: boolean }): Promise<unknown>;
    create(props: { url: string; active?: boolean }): Promise<{ id?: number }>;
    onUpdated?: {
      addListener(
        callback: (
          tabId: number,
          changeInfo: { status?: string; url?: string },
          tab: { id?: number; url?: string }
        ) => void
      ): void;
    };
  };
  windows: {
    getLastFocused(): Promise<{ id?: number } | null>;
    update(windowId: number, props: { focused?: boolean }): Promise<unknown>;
  };
  scripting: {
    insertCSS(opts: { target: { tabId: number }; files: string[] }): Promise<unknown>;
    executeScript(opts: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  };
  storage: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove?(key: string): Promise<void>;
    };
    sync?: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove?(key: string): Promise<void>;
    };
    session?: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(key: string): Promise<void>;
      clear(): Promise<void>;
    };
    onChanged?: {
      addListener(
        callback: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string
        ) => void
      ): void;
      removeListener?(callback: (...args: never[]) => unknown): void;
    };
  };
  permissions?: {
    contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    onAdded?: {
      addListener(callback: (permissions: { origins?: string[]; permissions?: string[] }) => void): void;
    };
  };
  cookies?: {
    get(details: { url: string; name: string }): Promise<{ name: string; value: string; domain?: string } | null>;
    onChanged?: {
      addListener(
        callback: (changeInfo: {
          removed: boolean;
          cookie?: { name?: string; value?: string; domain?: string };
        }) => void
      ): void;
    };
  };
  sidePanel?: {
    setPanelBehavior?: (opts: { openPanelOnActionClick: boolean }) => Promise<void>;
  };
};

declare function importScripts(...urls: string[]): void;

declare const module: { exports: unknown };
declare function require<T = unknown>(id: string): T;
declare const process: { versions?: { node?: string } };
declare const Buffer: {
  (...args: never[]): unknown;
  from(data: Uint8Array | string, encoding?: string): { toString(enc?: string): string };
};

declare module "node:module" {
  export function createRequire(url: string): <T = unknown>(id: string) => T;
}

interface EditableOpenAttentionRecord {
  id: number;
  idCita: number;
  idUsuarioAps: number;
  idFuncionarioPrestador: number;
  idFuncionarioRegistrador: number;
  idInstrumento: number;
  idNodo: number;
  idInstitucionPrevisional: number;
  idSector: number;
  estado: number;
  fechaYHoraInicio: string;
  fechaYHoraTermino: string;
  edadUsuarioAps: string;
  edadGestacional: number;
  evaluacionMedicoLegal: number;
  lactanciaMaterna: boolean;
  etapa: number;
  esEspontanea: boolean;
  esOdontologica: boolean;
  timeStamp: string;
  anamnesisId: number;
  motivoConsulta: string;
  historiaEnfermedad: string;
  [key: string]: unknown;
}

interface EloisaContractsApi {
  readonly ACTIONS: Readonly<{
    PING: "PING";
    GET_SESSION: "GET_SESSION";
    GET_ACTIVE_PATIENT: "GET_ACTIVE_PATIENT";
    FETCH_MY_ATTENTIONS: "FETCH_MY_ATTENTIONS";
    FETCH_SCHEDULED_APPOINTMENTS: "FETCH_SCHEDULED_APPOINTMENTS";
    FETCH_ATTENTION_DETAIL: "FETCH_ATTENTION_DETAIL";
    BATCH_RESOLVE_USER_IDS: "BATCH_RESOLVE_USER_IDS";
    HYDRATE_PATIENT_ATTENTIONS: "HYDRATE_PATIENT_ATTENTIONS";
    FETCH_PATIENT_HISTORY: "FETCH_PATIENT_HISTORY";
    LOOKUP_PATIENT_BY_RUT: "LOOKUP_PATIENT_BY_RUT";
    FETCH_OPEN_ATTENTION_FOR_EDIT: "FETCH_OPEN_ATTENTION_FOR_EDIT";
    SAVE_ANAMNESIS: "SAVE_ANAMNESIS";
    FETCH_OPEN_ATTENTION_STATE: "FETCH_OPEN_ATTENTION_STATE";
    SAVE_ORDEN_ATENCION_INTERNA: "SAVE_ORDEN_ATENCION_INTERNA";
    DELETE_ORDEN_ATENCION_INTERNA: "DELETE_ORDEN_ATENCION_INTERNA";
    CLOSE_OPEN_ATTENTION: "CLOSE_OPEN_ATTENTION";
    FETCH_RECIPE_RENEWAL_CONTEXT: "FETCH_RECIPE_RENEWAL_CONTEXT";
    CREATE_RENEWED_RECIPE: "CREATE_RENEWED_RECIPE";
    DELETE_OPEN_RECIPE: "DELETE_OPEN_RECIPE";
    FETCH_ACTIVITY_CATALOG: "FETCH_ACTIVITY_CATALOG";
    REGISTER_ATTENTION_ACTIVITY: "REGISTER_ATTENTION_ACTIVITY";
    UPDATE_ATTENTION_DIAGNOSIS: "UPDATE_ATTENTION_DIAGNOSIS";
    FETCH_SIC_CONTEXT: "FETCH_SIC_CONTEXT";
    FETCH_SIC_DESTINATIONS: "FETCH_SIC_DESTINATIONS";
    CREATE_SIC: "CREATE_SIC";
    DELETE_SIC: "DELETE_SIC";
    FETCH_RAYEN_LAB_CONTEXT: "FETCH_RAYEN_LAB_CONTEXT";
    FETCH_RAYEN_LAB_GROUP_EXAMS: "FETCH_RAYEN_LAB_GROUP_EXAMS";
    CREATE_RAYEN_LAB_ORDER: "CREATE_RAYEN_LAB_ORDER";
    DELETE_RAYEN_LAB_ORDER: "DELETE_RAYEN_LAB_ORDER";
    FETCH_RAYEN_OAP_CONTEXT: "FETCH_RAYEN_OAP_CONTEXT";
    FETCH_RAYEN_OAP_EXAMS: "FETCH_RAYEN_OAP_EXAMS";
    FETCH_RAYEN_OAP_DESTINO: "FETCH_RAYEN_OAP_DESTINO";
    CREATE_RAYEN_OAP_ORDER: "CREATE_RAYEN_OAP_ORDER";
    DELETE_RAYEN_OAP_ORDER: "DELETE_RAYEN_OAP_ORDER";
    FETCH_DRUG_ARSENAL: "FETCH_DRUG_ARSENAL";
    FETCH_PREVIOUS_RECIPES_FOR_PATIENT: "FETCH_PREVIOUS_RECIPES_FOR_PATIENT";
    FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT: "FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT";
    FETCH_ACTIVE_MEDS_BRIEF: "FETCH_ACTIVE_MEDS_BRIEF";
    FETCH_DOCUMENT_PDF: "FETCH_DOCUMENT_PDF";
    FETCH_PATIENT_PROFILE_AND_ATTACHMENTS: "FETCH_PATIENT_PROFILE_AND_ATTACHMENTS";
    RESOLVE_ATTACHMENT_URL: "RESOLVE_ATTACHMENT_URL";
    FETCH_VISOR_SSMO_URL: "FETCH_VISOR_SSMO_URL";
  }>;
  readonly ERROR_CODES: Readonly<{
    NO_ELOISA_TAB: "NO_ELOISA_TAB";
    NOT_LOGGED_IN: "NOT_LOGGED_IN";
    SESSION_EXPIRED: "SESSION_EXPIRED";
    ABORTED: "ABORTED";
    TIMEOUT: "TIMEOUT";
    API_ERROR: "API_ERROR";
    NETWORK_ERROR: "NETWORK_ERROR";
    USER_ID_NOT_FOUND: "USER_ID_NOT_FOUND";
    INVALID_DOC: "INVALID_DOC";
    PDF_ERROR: "PDF_ERROR";
    EMPTY_PDF: "EMPTY_PDF";
    CONTENT_ERROR: "CONTENT_ERROR";
    BACKGROUND_ERROR: "BACKGROUND_ERROR";
    TAB_COMMUNICATION_ERROR: "TAB_COMMUNICATION_ERROR";
    ATTENTION_NOT_OPEN: "ATTENTION_NOT_OPEN";
    NOT_OWN_ATTENTION: "NOT_OWN_ATTENTION";
    WRITE_CONFLICT: "WRITE_CONFLICT";
    WRITE_IN_FLIGHT: "WRITE_IN_FLIGHT";
    INVALID_WRITE_PAYLOAD: "INVALID_WRITE_PAYLOAD";
    AI_PHI_BLOCKED: "AI_PHI_BLOCKED";
    AI_PERMISSION_DENIED: "AI_PERMISSION_DENIED";
    AI_INVALID_CONFIG: "AI_INVALID_CONFIG";
    AI_PROVIDER_ERROR: "AI_PROVIDER_ERROR";
    MMRAD_PERMISSION_DENIED: "MMRAD_PERMISSION_DENIED";
    MMRAD_NOT_LOGGED_IN: "MMRAD_NOT_LOGGED_IN";
    MMRAD_ERROR: "MMRAD_ERROR";
    SYSLAB_PERMISSION_DENIED: "SYSLAB_PERMISSION_DENIED";
    SYSLAB_AUTH_ERROR: "SYSLAB_AUTH_ERROR";
    SYSLAB_INVALID_CONFIG: "SYSLAB_INVALID_CONFIG";
    SYSLAB_ERROR: "SYSLAB_ERROR";
    EXALAB_PERMISSION_DENIED: "EXALAB_PERMISSION_DENIED";
    EXALAB_AUTH_ERROR: "EXALAB_AUTH_ERROR";
    EXALAB_SESSION_EXPIRED: "EXALAB_SESSION_EXPIRED";
    EXALAB_INVALID_CONFIG: "EXALAB_INVALID_CONFIG";
    EXALAB_ERROR: "EXALAB_ERROR";
    FIREBASE_PERMISSION_DENIED: "FIREBASE_PERMISSION_DENIED";
    FIREBASE_AUTH_ERROR: "FIREBASE_AUTH_ERROR";
    FIREBASE_ERROR: "FIREBASE_ERROR";
    FICHAMEDICO_PERMISSION_DENIED: "FICHAMEDICO_PERMISSION_DENIED";
    FICHAMEDICO_AUTH_REQUIRED: "FICHAMEDICO_AUTH_REQUIRED";
    FICHAMEDICO_INVALID_CONFIG: "FICHAMEDICO_INVALID_CONFIG";
    FICHAMEDICO_MFA_INVALID: "FICHAMEDICO_MFA_INVALID";
    FICHAMEDICO_MFA_SETUP_REQUIRED: "FICHAMEDICO_MFA_SETUP_REQUIRED";
    FICHAMEDICO_PASSWORD_CHANGE_REQUIRED: "FICHAMEDICO_PASSWORD_CHANGE_REQUIRED";
    FICHAMEDICO_REPORT_NOT_AVAILABLE: "FICHAMEDICO_REPORT_NOT_AVAILABLE";
    FICHAMEDICO_ERROR: "FICHAMEDICO_ERROR";
    URGENCIA_PERMISSION_DENIED: "URGENCIA_PERMISSION_DENIED";
    URGENCIA_AUTH_REQUIRED: "URGENCIA_AUTH_REQUIRED";
    URGENCIA_INVALID_CONFIG: "URGENCIA_INVALID_CONFIG";
    URGENCIA_INVALID_RUT: "URGENCIA_INVALID_RUT";
    URGENCIA_INVALID_REQUEST: "URGENCIA_INVALID_REQUEST";
    URGENCIA_MFA_INVALID: "URGENCIA_MFA_INVALID";
    URGENCIA_MFA_SETUP_REQUIRED: "URGENCIA_MFA_SETUP_REQUIRED";
    URGENCIA_FACILITY_MISMATCH: "URGENCIA_FACILITY_MISMATCH";
    URGENCIA_IDENTITY_MISMATCH: "URGENCIA_IDENTITY_MISMATCH";
    URGENCIA_REPORT_NOT_AVAILABLE: "URGENCIA_REPORT_NOT_AVAILABLE";
    URGENCIA_ERROR: "URGENCIA_ERROR";
  }>;
  readonly RUNTIME_EVENTS: Readonly<{
    BRIDGE_CALL: "ELOISA_BRIDGE_CALL";
    OPEN_OR_FOCUS_TAB: "ELOISA_OPEN_OR_FOCUS_TAB";
    SESSION_CHANGED: "ELOISA_SESSION_CHANGED";
    SESSION_BROADCAST: "ELOISA_SESSION_BROADCAST";
    ACTIVE_PATIENT_CHANGED: "ELOISA_ACTIVE_PATIENT_CHANGED";
    ACTIVE_PATIENT_BROADCAST: "ELOISA_ACTIVE_PATIENT_BROADCAST";
    AI_COMPLETE: "ELOISA_AI_COMPLETE";
    AI_TEST_CONNECTION: "ELOISA_AI_TEST_CONNECTION";
    MMRAD_SEARCH: "ELOISA_MMRAD_SEARCH";
    MMRAD_REPORT: "ELOISA_MMRAD_REPORT";
    MMRAD_PDF: "ELOISA_MMRAD_PDF";
    SYSLAB_HEALTH: "ELOISA_SYSLAB_HEALTH";
    SYSLAB_SEARCH: "ELOISA_SYSLAB_SEARCH";
    SYSLAB_DETAILS: "ELOISA_SYSLAB_DETAILS";
    SYSLAB_PDF: "ELOISA_SYSLAB_PDF";
    EXALAB_HEALTH: "ELOISA_EXALAB_HEALTH";
    EXALAB_SEARCH: "ELOISA_EXALAB_SEARCH";
    EXALAB_PDF: "ELOISA_EXALAB_PDF";
    EXALAB_SYNC_SESSION: "ELOISA_EXALAB_SYNC_SESSION";
    EXALAB_SESSION_SYNCED: "ELOISA_EXALAB_SESSION_SYNCED";
    FIREBASE_CALL: "ELOISA_FIREBASE_CALL";
    FICHAMEDICO_PROBE_SESSION: "ELOISA_FICHAMEDICO_PROBE_SESSION";
    FICHAMEDICO_LOGIN: "ELOISA_FICHAMEDICO_LOGIN";
    FICHAMEDICO_SELECT_FACILITY: "ELOISA_FICHAMEDICO_SELECT_FACILITY";
    FICHAMEDICO_MFA_VALIDATE: "ELOISA_FICHAMEDICO_MFA_VALIDATE";
    FICHAMEDICO_SEARCH_EPISODES: "ELOISA_FICHAMEDICO_SEARCH_EPISODES";
    FICHAMEDICO_FETCH_PDF: "ELOISA_FICHAMEDICO_FETCH_PDF";
    URGENCIA_LOGIN: "ELOISA_URGENCIA_LOGIN";
    URGENCIA_OTP_VALIDATE: "ELOISA_URGENCIA_OTP_VALIDATE";
    URGENCIA_SELECT_PROFILE: "ELOISA_URGENCIA_SELECT_PROFILE";
    URGENCIA_SEARCH_EPISODES: "ELOISA_URGENCIA_SEARCH_EPISODES";
    URGENCIA_FETCH_DAU_PDF: "ELOISA_URGENCIA_FETCH_DAU_PDF";
  }>;
  readonly VAULT_DB_NAME: string;
  readonly APPOINTMENT_STATUSES: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly id: number;
    readonly tone: string;
  }>;
  readonly RAYEN_TIME_UNITS: Readonly<
    Record<
      number,
      {
        readonly id: number;
        readonly name: string;
        readonly pluralName: string;
        readonly prefix: string;
      }
    >
  >;
  readonly SYNC_PREFS_MAX_BYTES: number;
  readonly DIAGNOSIS_STATUS_LABELS: Readonly<Record<number, string>>;
  /** True when a bridge answer means the Eloísa session is gone (no tab, logged out or expired). */
  isSessionLost(res: unknown): boolean;
  canSyncPreferenceSafely(key: string, value: unknown): { ok: boolean; reason?: string; bytes?: number };
  buildGestorDocumentoUrl(opts?: { tokenData?: unknown; rutaArchivo?: string; idPaciente?: number }): string;
  getRayenTimeUnit(
    unitId: number,
    fallbackId?: number
  ): { readonly id: number; readonly name: string; readonly pluralName: string; readonly prefix: string };
  formatPrescriptionPosologySummary(drug: unknown): string;
  buildDrugSearchQueries(descripcionArticulo: string): string[];
  matchArticleOption(options: unknown[], targetDrug: unknown): Record<string, unknown> | null;
  normalizePreviousRecipesCatalog(opts?: {
    rawRecetas?: unknown[];
    rawAttentions?: unknown[];
    farmacosEnUso?: unknown[];
  }): { recipes: Record<string, unknown>[]; allDrugs: Record<string, unknown>[] };
  stripDxStatusTags(text: string): string;
  normalizePreviousDiagnosesCatalog(opts?: { rawAttentions?: unknown[] }): Record<string, unknown>[];
  buildDiagnosisSearchQueries(dx: unknown): string[];
  matchDiagnosisOption(options: unknown[], targetDx: unknown): Record<string, unknown> | null;
  formatActiveMedsBriefList(allDrugs: unknown[]): string;
  classifyAppointmentStatus(opts?: Record<string, unknown>): { key: string; label: string; id: number; tone: string };
  buildScheduledAppointmentsWindow(fromStr: string, toStr: string, maxFullRangeDays?: number): { fromDate: string; toDateExclusive: string } | null;
  pad2(n: number): string;
  formatRayenDateParam(date: Date, endOfDay?: boolean): string;
  formatRayenDateTimeNow(date?: Date): string;
  parseRayenDay(str: string): Date | null;
  splitRayenDateRange(fromStr: string, toStr: string, maxDays?: number): Array<{ fromDate: string; toDate: string }>;
  buildDayWindowAroundRayenDate(fechaRaw: string, padDays?: number): { fromDate: string; toDate: string } | null;
  extractUserIdFromRecord(obj: unknown): number;
  computeIsOpenAttention(opts?: { estadoAtencion?: number; idEstadoPacienteCita?: number }): boolean;
  buildHistorialPayload(opts?: Record<string, unknown>): Record<string, unknown>;
  serializeReportParams(params: Record<string, unknown>): string;
  buildReportParams(doc: unknown, ctx?: { nodeId?: number; fnpId?: number; idUsuario?: number }): Record<string, unknown> | null;
  extractEditableOpenAttention(
    rawResponse: unknown,
    session?: unknown
  ): {
    ok: boolean;
    record?: EditableOpenAttentionRecord;
    rawAttention?: Record<string, unknown>;
    code?: string;
    error?: string;
    [key: string]: unknown;
  };
  buildSaveAnamnesisPayload(record: unknown, edits?: Record<string, unknown>, nowDate?: Date): RayenAnamnesisPutBody | null;
}

interface EloisaAiProviderMeta {
  readonly id: "anthropic" | "openai" | "deepseek";
  readonly label: string;
  readonly shortLabel: string;
  readonly originPattern: string;
  readonly endpoint: string;
  readonly keyPlaceholder: string;
  readonly docsUrl: string;
  readonly defaultModel: string;
  readonly models: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

interface EloisaAiProvidersApi {
  readonly AI_PROVIDERS: Readonly<Record<string, EloisaAiProviderMeta>>;
  readonly AI_PROVIDER_LIST: ReadonlyArray<EloisaAiProviderMeta>;
  getAiProvider(providerId: string): EloisaAiProviderMeta | null;
  resolveStoredModelId(providerId: string, savedModel?: string, isCustom?: boolean): string;
  isAnthropicSamplingUnsupported(model: string): boolean;
  sanitizeErrorMessage(msg: unknown, apiKey?: string): string;
  assertNoObviousPhi(text: string): { safe: boolean; violations: string[]; reason?: string };
  buildProviderRequest(opts: Record<string, unknown>): {
    provider: string;
    model: string;
    url: string;
    headers: Record<string, string | undefined>;
    body: Record<string, unknown>;
  };
  parseProviderResponse(opts: {
    provider: string;
    model: string;
    status: number;
    json?: unknown;
    rawText?: string;
    apiKey?: string;
  }): Record<string, unknown>;
  executeAiCompletion(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  testAiProviderConnection(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaMmradExamLike {
  nombre_examen: string;
  fecha_examen: string;
  fecha_asignacion: string;
  mod: string;
  estado: string;
  pdf_url: string | null;
  dicom_url: string | null;
  informe_html_url: string | null;
  informes: Array<{ label: string; idprestacion: string; pdf_url: string | null; informe_html_url: string | null }>;
  portal_web_receipt_url: string | null;
  report: EloisaMmradReportLike | null;
  registered_patient_id?: string;
  registered_patient_name?: string;
}

interface EloisaMmradReportLike {
  title: string | null;
  technique: string | null;
  antecedentesClinicos: string | null;
  findings: string | null;
  impression: string | null;
  rawText: string;
}

interface EloisaMmradParserApi {
  readonly MMRAD_BASE_URL: string;
  readonly MMRAD_ORIGIN_PATTERN: string;
  readonly MMRAD_HOME_URL: string;
  readonly MMRAD_DASHBOARD_URL: string;
  readonly MAX_PDF_BYTES: number;
  uint8ToBase64(bytes: Uint8Array): string;
  hasPdfMagicHeader(bytes: Uint8Array): boolean;
  isReportedCtModality(mod: unknown, examName?: string): boolean;
  extractEmbeddedPdfFromMmradHtml(html: string): { tooLarge: boolean; bytes: Uint8Array | null; base64: string } | null;
  normalizeMmradUrl(rawUrl: unknown): string | null;
  isLoggedInRisPage(html: string): boolean;
  extractSearchActionUrl(html: string): string | null;
  cleanRutForMmrad(rut: unknown): string;
  otherRutVerifierVariants(rut: unknown): string[];
  isSameRutWithOtherVerifier(rutA: unknown, rutB: unknown): boolean;
  samePersonName(a: unknown, b: unknown): boolean;
  parseExamRowsFromHTML(html: string): Array<{ patientId: string; patientName: string; exam: EloisaMmradExamLike }>;
  examKey(exam: unknown): string;
  parseMMRADReportSections(html: string): EloisaMmradReportLike | null;
}

interface EloisaMmradApi {
  readonly MMRAD_BASE_URL: string;
  readonly MMRAD_ORIGIN_PATTERN: string;
  readonly MMRAD_HOME_URL: string;
  readonly MMRAD_DASHBOARD_URL: string;
  isReportedCtModality(mod: unknown, examName?: string): boolean;
  extractEmbeddedPdfFromMmradHtml(html: string): { tooLarge: boolean; bytes: Uint8Array | null; base64: string } | null;
  normalizeMmradUrl(rawUrl: unknown): string | null;
  isLoggedInRisPage(html: string): boolean;
  extractSearchActionUrl(html: string): string | null;
  cleanRutForMmrad(rut: unknown): string;
  otherRutVerifierVariants(rut: unknown): string[];
  isSameRutWithOtherVerifier(rutA: unknown, rutB: unknown): boolean;
  samePersonName(a: unknown, b: unknown): boolean;
  parseExamRowsFromHTML(html: string): Array<{ patientId: string; patientName: string; exam: EloisaMmradExamLike }>;
  examKey(exam: unknown): string;
  parseMMRADReportSections(html: string): EloisaMmradReportLike | null;
  searchMmradExams(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchMmradReport(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchMmradPdf(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaMacBridgeHttpApi {
  readonly DEFAULT_MAC_BRIDGE_BASE_URL: string;
  readonly DEFAULT_MAC_BRIDGE_ORIGIN_PATTERN: string;
  readonly MAC_BRIDGE_MIN_TOKEN_LENGTH: number;
  uint8ToBase64(bytes: Uint8Array): string;
  normalizeBridgeBaseUrl(rawUrl: unknown): string | null;
  getBridgeOriginPattern(baseUrl?: unknown): string | null;
  validateBridgeToken(
    rawToken: unknown,
    opts?: { missingError?: string; shortError?: string }
  ): { ok: boolean; token: string; error?: string };
  sanitizeBridgeError(message: unknown, token?: string, fallback?: string): string;
  buildBridgeHeaders(token: string, extra?: Record<string, string>): Record<string, string>;
  timedBridgeFetch(
    fetchImpl: typeof fetch,
    url: string,
    init: RequestInit,
    timeoutMs: number,
    defaultTimeoutMs?: number
  ): Promise<Response>;
  looksLikeHtmlInterstitial(contentType: unknown, bodyText: unknown): boolean;
  parseBridgeJsonResponse(
    res: Response,
    token: string,
    opts?: { htmlError?: string; invalidJsonError?: string }
  ): Promise<{ ok: true; json: Record<string, unknown> } | { ok: false; isHtml: boolean; error: string }>;
  validateBridgeTransportArgs(
    fetchImpl: typeof fetch | null | undefined,
    baseUrl: unknown,
    token: unknown,
    opts: {
      errorCode: string;
      invalidConfigCode: string;
      invalidUrlError: string;
      missingTokenError: string;
      shortTokenError: string;
    }
  ): { ok: true; fetchFn: typeof fetch; cleanBase: string; token: string } | { ok: false; errorRes: Record<string, unknown> };
  hasPdfMagic(bytes: Uint8Array, requireDash?: boolean): boolean;
}

interface EloisaSyslabApi {
  readonly DEFAULT_SYSLAB_BASE_URL: string;
  readonly DEFAULT_SYSLAB_ORIGIN_PATTERN: string;
  readonly SYSLAB_MIN_TOKEN_LENGTH: number;
  readonly SYSLAB_DETAILS_MAX_BATCH: number;
  readonly SYSLAB_MAX_PDF_BYTES: number;
  normalizeSyslabBaseUrl(rawUrl: string | null | undefined): string | null;
  getSyslabOriginPattern(baseUrl?: string | null): string | null;
  validateSyslabToken(rawToken: string | null | undefined): { ok: boolean; token: string; error?: string };
  sanitizeSyslabError(message: unknown, token?: string): string;
  extractRutBodyForSyslab(fullRut: string | null | undefined): string;
  normalizeSyslabRutBody(rut: string | null | undefined): string;
  orderKey(order: unknown): string;
  checkSyslabHealth(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  searchSyslabExams(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchSyslabDetails(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchSyslabPdf(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaRayenPortalHttpApi {
  readonly DEFAULT_PORTAL_TIMEOUT_MS: number;
  asRecord(value: unknown): Record<string, unknown>;
  isNumericId(value: unknown): boolean;
  positiveId(value: unknown): boolean;
  sameId(left: unknown, right: unknown): boolean;
  normalizeRun(raw: unknown): string;
  isValidChileanRun(raw: unknown): boolean;
  hasPdfMagicHeader(bytes: Uint8Array): boolean;
  uint8ToBase64(bytes: Uint8Array): string;
  scrubPortalError(
    rawMsg: unknown,
    fallback: string,
    secrets?: readonly (string | null | undefined)[]
  ): string;
  timedAbortFetch(
    fetchImpl: typeof fetch,
    safeUrl: string,
    init?: RequestInit,
    timeoutMs?: number
  ): Promise<Response>;
}

interface EloisaFichaMedicoAuthApi {
  readonly FICHAMEDICO_WEB_ORIGIN: string;
  readonly FICHAMEDICO_API_ORIGIN: string;
  readonly FICHAMEDICO_ORIGINS: readonly string[];
  readonly FICHAMEDICO_HOME_URL: string;
  readonly DEFAULT_TIMEOUT_MS: number;
  asRecord(value: unknown): Record<string, unknown>;
  normalizeRun(raw: unknown): string;
  isValidChileanRun(raw: unknown): boolean;
  isNumericId(value: unknown): boolean;
  hasPdfMagicHeader(bytes: Uint8Array): boolean;
  uint8ToBase64(bytes: Uint8Array): string;
  normalizeDateOnly(value: unknown): string;
  scrubFichaMedicoError(rawMsg: unknown, secrets?: readonly (string | null | undefined)[]): string;
  timedFetch(
    fetchImpl: typeof fetch,
    url: string,
    allowedOrigin: string,
    init?: RequestInit,
    timeoutMs?: number
  ): Promise<Response>;
  probeBrowserSession(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  completeFacilityAccess(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  loginWithCredentials(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  validateMfaAndComplete(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaFichaMedicoApi {
  readonly FICHAMEDICO_WEB_ORIGIN: string;
  readonly FICHAMEDICO_API_ORIGIN: string;
  readonly FICHAMEDICO_ORIGINS: readonly string[];
  readonly FICHAMEDICO_HOME_URL: string;
  readonly MAX_PDF_BYTES: number;
  normalizeRun(raw: unknown): string;
  isValidChileanRun(raw: unknown): boolean;
  classifyRowIdentity(rawRow: unknown, expectedRun: string): "match" | "other" | "unknown";
  scrubFichaMedicoError(rawMsg: unknown, secrets?: readonly (string | null | undefined)[]): string;
  probeBrowserSession(opts?: Record<string, unknown>): Promise<Record<string, unknown>>;
  loginWithCredentials(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  completeFacilityAccess(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  validateMfaAndComplete(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  searchHospitalizationEpisodes(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchHospitalizationReportPdf(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaUrgenciaAuthApi {
  readonly URGENCIA_API_ORIGIN: string;
  readonly URGENCIA_WEB_ORIGIN: string;
  readonly URGENCIA_ORIGINS: readonly string[];
  readonly URGENCIA_HOME_URL: string;
  readonly DEFAULT_URGENCIA_DOMAIN: string;
  readonly DEFAULT_TIMEOUT_MS: number;
  asRecord(value: unknown): Record<string, unknown>;
  positiveId(value: unknown): boolean;
  sameId(left: unknown, right: unknown): boolean;
  normalizeRun(raw: unknown): string;
  isValidChileanRun(raw: unknown): boolean;
  hasPdfMagicHeader(bytes: Uint8Array): boolean;
  uint8ToBase64(bytes: Uint8Array): string;
  normalizeDateOnly(raw: unknown): string;
  scrubUrgenciaError(rawMsg: unknown, secrets?: readonly (string | null | undefined)[]): string;
  timedApiFetch(
    fetchImpl: typeof fetch,
    pathOrUrl: string,
    opts?: { method?: string; token?: string; body?: unknown; pdf?: boolean; timeoutMs?: number }
  ): Promise<Response>;
  loginWithCredentials(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  validateOtpAndComplete(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  selectProfileAndGetTicket(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaUrgenciaApi {
  readonly URGENCIA_API_ORIGIN: string;
  readonly URGENCIA_WEB_ORIGIN: string;
  readonly URGENCIA_ORIGINS: readonly string[];
  readonly URGENCIA_HOME_URL: string;
  readonly DEFAULT_URGENCIA_DOMAIN: string;
  readonly MAX_PDF_BYTES: number;
  positiveId(value: unknown): boolean;
  sameId(left: unknown, right: unknown): boolean;
  normalizeRun(raw: unknown): string;
  isValidChileanRun(raw: unknown): boolean;
  scrubUrgenciaError(rawMsg: unknown, secrets?: readonly (string | null | undefined)[]): string;
  loginWithCredentials(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  validateOtpAndComplete(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  selectProfileAndGetTicket(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  searchPatientDauEpisodes(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  fetchDauPdf(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface EloisaFirebaseFirestoreApi {
  readonly FIRESTORE_ORIGIN: string;
  readonly FIREBASE_COLLECTIONS: readonly string[];
  readonly FIREBASE_MAX_PAYLOAD_CHARS: number;
  decodeDocument(doc: unknown): { id: string; payload: string; updatedAt: number };
  encodeDocumentBody(payload: string, stamp: number): string;
  createFirestoreGateway(deps: Record<string, unknown>): {
    buildDocumentUrl: EloisaFirebaseApi["buildDocumentUrl"];
    listDocuments: EloisaFirebaseApi["listDocuments"];
    getDocument: EloisaFirebaseApi["getDocument"];
    putDocument: EloisaFirebaseApi["putDocument"];
    deleteDocument: EloisaFirebaseApi["deleteDocument"];
  };
}

interface EloisaFirebaseApi {
  readonly FIREBASE_ORIGIN_PATTERNS: readonly string[];
  readonly FIREBASE_COLLECTIONS: readonly string[];
  readonly FIREBASE_MAX_PAYLOAD_CHARS: number;
  normalizeFirebaseConfig(raw: unknown): {
    ok: boolean;
    config?: { apiKey: string; projectId: string; databaseId: string };
    error?: string;
  };
  sanitizeFirebaseError(message: unknown, secrets?: unknown[] | string): string;
  buildDocumentUrl(config: unknown, uid: string, collection: string, docId?: string): { ok: boolean; url: string; error: string };
  signInWithPassword(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  googleRedirectUri(projectId: string): string;
  isGoogleRedirect(url: unknown, redirectUri: string): boolean;
  createGoogleAuthUri(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  waitForGoogleRedirect(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  signInWithGoogleRedirect(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  signInWithGoogle(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  refreshIdToken(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  listDocuments(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  getDocument(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  putDocument(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  deleteDocument(opts: Record<string, unknown>): Promise<Record<string, unknown>>;
  executeFirebaseOperation(opts?: {
    fetchImpl?: typeof fetch | null;
    tabsApi?: {
      create?: (opts: { url: string; active?: boolean }) => Promise<{ id?: number; url?: string } | null | undefined>;
      remove?: (tabId: number) => Promise<unknown> | void;
      update?: (tabId: number, props: { active?: boolean }) => Promise<unknown> | void;
      query?: (queryInfo: { active?: boolean; lastFocusedWindow?: boolean }) => Promise<Array<{ id?: number; url?: string }> | null | undefined>;
      onUpdated?: {
        addListener?: (cb: (tabId: number, changeInfo: { url?: string } | undefined, tab: { id?: number; url?: string } | undefined) => void) => void;
        removeListener?: (cb: (tabId: number, changeInfo: { url?: string } | undefined, tab: { id?: number; url?: string } | undefined) => void) => void;
      };
      onRemoved?: {
        addListener?: (cb: (tabId: number) => void) => void;
        removeListener?: (cb: (tabId: number) => void) => void;
      };
    } | null;
    payload?: unknown;
  }): Promise<Record<string, unknown>>;
}

interface EloisaLruCacheInstance<V = unknown> {
  has(key: unknown): boolean;
  get(key: unknown): V | undefined;
  set(key: unknown, value: V): void;
  delete(key: unknown): boolean;
  clear(): void;
  readonly size: number;
}

interface EloisaBgExternalHandlersModule {
  createBgExternalHandlers(deps: Record<string, unknown>): {
    handleAiRequest(payload: unknown, opts?: { isTest?: boolean }): Promise<Record<string, unknown>>;
    handleMmradRequest(type: string, payload: unknown): Promise<Record<string, unknown>>;
    handleSyslabRequest(type: string, payload: unknown): Promise<Record<string, unknown>>;
    handleExalabRequest(type: string, payload: unknown): Promise<Record<string, unknown>>;
    handleFirebaseRequest(payload: unknown): Promise<Record<string, unknown>>;
    handleFichaMedicoRequest(type: string, payload: unknown): Promise<Record<string, unknown>>;
    handleUrgenciaRequest(type: string, payload: unknown): Promise<Record<string, unknown>>;
    dispatchExternalMessage(
      msgType: string,
      message: Record<string, unknown>,
      msgPayload: Record<string, unknown> | null,
      sender: { id?: string; url?: string; tab?: { id?: number; url?: string } } | null | undefined,
      sendResponse: (res?: unknown) => void
    ): boolean | null;
  };
}

interface EloisaInPageDomControlsApi {
  dispatchSafeEvent(
    target: (EventTarget & { dispatch?: (type: string, init?: Record<string, unknown>) => void }) | null | undefined,
    type: string,
    CtorName?: string,
    init?: Record<string, unknown>,
    win?: Window | Record<string, unknown> | null
  ): void;
  setReactValue(el: Element | null | undefined, val: unknown, win?: Window | null): void;
  insertTextIntoReactTextarea(
    textarea: HTMLTextAreaElement | null | undefined,
    snippet: string,
    opts?: { win?: Window | null; separator?: string }
  ): string;
  readLocalPrefs<T = unknown>(
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
    key: string,
    fallback?: T
  ): T | undefined;
  writeLocalPrefs(
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
    key: string,
    value: unknown
  ): boolean;
  writeSyncedPrefs(
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
    key: string,
    value: unknown,
    opts?: Record<string, unknown>
  ): { localSaved: boolean; synced: boolean; reason?: string };
  hydrateSyncedPrefs(
    storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
    key: string,
    onChange: (val: unknown) => void,
    opts?: Record<string, unknown>
  ): () => void;
  copyTextSafe(text: unknown, win?: Window | null, doc?: Document | null): Promise<boolean>;
}

interface EloisaInPageDomApi extends EloisaInPageDomControlsApi {
  normalizeText(value: unknown): string;
  makeEl(doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown): HTMLElement;
  sleep(ms: number): Promise<void>;
  waitFor<T>(predicate: () => T, timeoutMs: number, pollMs?: number): Promise<T | null>;
  isVisibleElement(el: Element | null | undefined): boolean;
  findOpenAttentionDrawers(doc?: Document | null): Element[];
  findOpenDrawerByHeader(doc: Document | null | undefined, headerRe: RegExp | string): HTMLElement | null;
  findModalByText(doc: Document | null | undefined, pattern: RegExp | string, ignoreIds?: string[]): HTMLElement | null;
  clickButtonByLabel(root: ParentNode | null | undefined, labels: RegExp | string | string[]): boolean;
  registerDomSync(
    doc: Document,
    win: Window | null,
    callback: () => void,
    opts?: { debounceMs?: number }
  ): () => void;
  getActiveDomObserverCount(): number;
  isExtensionContextInvalidated(err?: unknown): boolean;
  registerContextTeardown(cb: () => void): void;
  teardownInvalidatedContext(doc?: Document | null): void;
  findPacientesCitadosTable(doc?: Document | null): {
    table: HTMLElement;
    colMap: { hora: number; estado: number; nombre: number; razon?: number; tipoAtencion?: number };
  } | null;
  findSelectedPatientBanner(doc?: Document | null): { element: HTMLElement; rutRaw: string; ageText: string } | null;
  showToast(doc: Document | null | undefined, message: unknown, durationMs?: number): void;
  clearToast(doc?: Document | null): void;
  purgeStaleInPageNodes(doc?: Document | null): number;
}

interface EloisaContentBridgeApi {
  handleAction(message: Record<string, unknown>): Promise<Record<string, unknown>>;
  [key: string]: unknown;
}

interface EloisaSessionBridgeModule {
  createRayenSessionManager(opts: Record<string, unknown>): Record<string, unknown>;
  installBridgeLifecycle?(opts: Record<string, unknown>): void;
  [key: string]: unknown;
}

interface Window {
  EloisaContracts: EloisaContractsApi;
  EloisaAiProviders: EloisaAiProvidersApi;
  EloisaMmradParser?: EloisaMmradParserApi;
  EloisaMmrad: EloisaMmradApi;
  EloisaMacBridgeHttp: EloisaMacBridgeHttpApi;
  EloisaSyslab: EloisaSyslabApi;
  EloisaExalabBridge: EloisaExalabBridgeApi;
  EloisaExalabAutoSync?: EloisaExalabAutoSyncApi;
  EloisaFirebaseFirestore?: EloisaFirebaseFirestoreApi;
  EloisaFirebase: EloisaFirebaseApi;
  EloisaRayenPortalHttp?: EloisaRayenPortalHttpApi;
  EloisaFichaMedicoAuth?: EloisaFichaMedicoAuthApi;
  EloisaFichaMedico?: EloisaFichaMedicoApi;
  EloisaUrgenciaAuth?: EloisaUrgenciaAuthApi;
  EloisaUrgencia?: EloisaUrgenciaApi;
  EloisaBgExternalHandlers?: EloisaBgExternalHandlersModule;
  EloisaReliability: {
    LruCache: new <V = unknown>(
      maxEntries?: number,
      options?: { onEvict?: (val: V, key: unknown) => void }
    ) => EloisaLruCacheInstance<V>;
    RequestGate: new () => {
      next(): number;
      isCurrent(token: number): boolean;
      invalidate(): void;
    };
  };
  __ELOISA_ATENCIONES_PREVIAS_BRIDGE__?: boolean;
  __ELOISA_INPAGE_DOM_BOOTED__?: boolean;
  __ELOISA_CONTENT_BRIDGE__?: EloisaContentBridgeApi;
  __ELOISA_AGENDA_UX_INIT__?: boolean;
  __ELOISA_AGENDA_UX__?: unknown;
  __ELOISA_CLINICAL_ACCELERATORS_INIT__?: boolean;
  __ELOISA_CLINICAL_ACCELERATORS__?: unknown;
  __ELOISA_DIAGNOSIS_COPIER_INIT__?: boolean;
  __ELOISA_DIAGNOSIS_COPIER__?: unknown;
  __ELOISA_UX_CONTROLLER_INIT__?: boolean;
  __ELOISA_UX_CONTROLLER__?: unknown;
  __ELOISA_RECIPE_COPIER_INITIALIZED__?: boolean;
  __ELOISA_RECIPE_COPIER__?: unknown;
  PDFLib?: Record<string, unknown>;
  EloisaDom?: Record<string, unknown>;
  EloisaInPageDomControls?: EloisaInPageDomControlsApi;
  EloisaInPageDom?: EloisaInPageDomApi;
  EloisaEncounterQuickNav?: unknown;
  EloisaEncounterHud?: unknown;
  EloisaRecipeFormDriver?: unknown;
  EloisaRecipeCopierView?: unknown;
  EloisaDiagnosisCopierView?: unknown;
  EloisaRayenContractPayloads?: Record<string, unknown>;
  EloisaRayenDiagnosisCatalog?: Record<string, unknown>;
  EloisaRayenCatalogs?: Record<string, unknown>;
  EloisaRayenDomReader?: unknown;
  EloisaRayenPatientCatalogs?: Record<string, unknown>;
  EloisaRayenWriteHandlers?: Record<string, unknown>;
  EloisaRayenRecipeWriteHandlers?: unknown;
  EloisaRayenOapHandlers?: unknown;
  EloisaRayenActivityHandlers?: unknown;
  EloisaRayenClinicalOrdersHandlers?: unknown;
  EloisaRayenLookupHandlers?: unknown;
  EloisaRayenActionHandlers?: unknown;
  EloisaRayenReadClient?: unknown;
  EloisaRayenSessionBridge?: EloisaSessionBridgeModule;
}

declare var EloisaContracts: EloisaContractsApi;
declare var EloisaAiProviders: EloisaAiProvidersApi;
declare var EloisaMmradParser: EloisaMmradParserApi;
declare var EloisaMmrad: EloisaMmradApi;
declare var EloisaMacBridgeHttp: EloisaMacBridgeHttpApi;
declare var EloisaSyslab: EloisaSyslabApi;
declare var EloisaExalabBridge: EloisaExalabBridgeApi;
declare var EloisaExalabAutoSync: EloisaExalabAutoSyncApi;
declare var EloisaFirebaseFirestore: EloisaFirebaseFirestoreApi;
declare var EloisaFirebase: EloisaFirebaseApi;
declare var EloisaRayenPortalHttp: EloisaRayenPortalHttpApi;
declare var EloisaFichaMedicoAuth: EloisaFichaMedicoAuthApi;
declare var EloisaFichaMedico: EloisaFichaMedicoApi;
declare var EloisaUrgenciaAuth: EloisaUrgenciaAuthApi;
declare var EloisaUrgencia: EloisaUrgenciaApi;
declare var EloisaBgExternalHandlers: EloisaBgExternalHandlersModule;
declare var EloisaReliability: Window["EloisaReliability"];
declare var EloisaDom: Record<string, unknown>;
declare var EloisaInPageDomControls: EloisaInPageDomControlsApi;
declare var EloisaInPageDom: EloisaInPageDomApi;
declare var EloisaEncounterQuickNav: unknown;
declare var EloisaEncounterHud: unknown;
declare var EloisaRecipeFormDriver: unknown;
declare var EloisaRecipeCopierView: unknown;
declare var EloisaDiagnosisCopierView: unknown;
declare var EloisaRayenContractPayloads: Record<string, unknown>;
declare var EloisaRayenDiagnosisCatalog: Record<string, unknown>;
declare var EloisaRayenCatalogs: Record<string, unknown>;
declare var EloisaRayenDomReader: unknown;
declare var EloisaRayenPatientCatalogs: Record<string, unknown>;
declare var EloisaRayenWriteHandlers: Record<string, unknown>;
declare var EloisaRayenRecipeWriteHandlers: unknown;
declare var EloisaRayenOapHandlers: unknown;
declare var EloisaRayenActivityHandlers: unknown;
declare var EloisaRayenClinicalOrdersHandlers: unknown;
declare var EloisaRayenLookupHandlers: unknown;
declare var EloisaRayenActionHandlers: unknown;
declare var EloisaRayenReadClient: unknown;
declare var EloisaRayenSessionBridge: EloisaSessionBridgeModule;
declare var __ELOISA_ATENCIONES_PREVIAS_BRIDGE__: boolean | undefined;
declare var __ELOISA_INPAGE_DOM_BOOTED__: boolean | undefined;
declare var __ELOISA_CONTENT_BRIDGE__: EloisaContentBridgeApi | undefined;
declare var __ELOISA_AGENDA_UX_INIT__: boolean | undefined;
declare var __ELOISA_AGENDA_UX__: unknown;
declare var __ELOISA_CLINICAL_ACCELERATORS_INIT__: boolean | undefined;
declare var __ELOISA_CLINICAL_ACCELERATORS__: unknown;
declare var __ELOISA_DIAGNOSIS_COPIER_INIT__: boolean | undefined;
declare var __ELOISA_DIAGNOSIS_COPIER__: unknown;
declare var __ELOISA_UX_CONTROLLER_INIT__: boolean | undefined;
declare var __ELOISA_UX_CONTROLLER__: unknown;
declare var __ELOISA_RECIPE_COPIER_INITIALIZED__: boolean | undefined;
declare var __ELOISA_RECIPE_COPIER__: unknown;
