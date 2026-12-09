/**
 * Executable HTTP contract for the Exalab Mac Mini Express bridge (`/api/exalab/*`).
 * Ambient TypeScript definitions validated by `tsc -p jsconfig.json` and
 * `tsc -p jsconfig.json` with zero build step and zero runtime cost.
 *
 * Security & clinical identity contract:
 *  - Exalab SSMO authenticates via personal ClaveÚnica; the Mac Mini bridge holds
 *    the clinician's own manually authenticated session cookie (`PHPSESSID`) with
 *    a soft keep-alive and NEVER stores or automates ClaveÚnica credentials.
 *  - Every request carries `Authorization: Bearer <EXALAB_EXTENSION_TOKEN>` and
 *    `ngrok-skip-browser-warning: true` with `credentials: "omit"`.
 *  - Distinct failure modes:
 *      * HTTP 401 / 403 -> `EXALAB_AUTH_ERROR` (Bearer token rejected/revoked)
 *      * HTTP 503 or `{ sessionActive: false }` / `{ code: "EXALAB_SESSION_EXPIRED" }`
 *        -> `EXALAB_SESSION_EXPIRED` (bridge online, ClaveÚnica session expired on Mac Mini)
 */

interface ExalabBridgeHeaders {
  readonly Authorization: `Bearer ${string}`;
  readonly "ngrok-skip-browser-warning": "true";
  readonly Accept?: string;
  readonly "Content-Type"?: "application/json";
}

/** `GET /api/exalab/health` JSON response. */
interface ExalabBridgeHealthResponse {
  readonly ok: boolean;
  readonly connected: boolean;
  readonly sessionActive: boolean;
  readonly service?: string;
  readonly version?: string;
  readonly sessionCheckedAt?: string;
  readonly code?: "EXALAB_SESSION_EXPIRED" | "EXALAB_AUTH_ERROR" | "EXALAB_ERROR" | string;
  readonly error?: string;
}

/** Single Exalab folio item returned by `GET /api/exalab/exams?rut=12345678-5`. */
interface ExalabBridgeExamWire {
  readonly id: string;
  readonly rut: string;
  readonly date: string;
  readonly time: string;
  readonly laboratory: string;
  readonly exams: string;
  readonly source: string;
}

/** `GET /api/exalab/exams?rut=12345678-5` JSON response. */
interface ExalabBridgeSearchResponse {
  readonly ok: boolean;
  readonly rut?: string;
  readonly data?: readonly ExalabBridgeExamWire[];
  readonly sessionActive?: boolean;
  readonly code?: "EXALAB_SESSION_EXPIRED" | "EXALAB_AUTH_ERROR" | "EXALAB_ERROR" | string;
  readonly error?: string;
}

/** `POST /api/exalab/pdf` JSON request body (runs serialized under session mutex on Mac Mini). */
interface ExalabBridgePdfRequestBody {
  readonly source: string;
  readonly id: string;
  readonly rut: string;
}

/** Lookup map of all Exalab Mac Mini bridge endpoints. */
interface ExalabBridgeContractMap {
  readonly "/api/exalab/health": {
    readonly method: "GET";
    readonly headers: ExalabBridgeHeaders;
    readonly response: ExalabBridgeHealthResponse;
  };
  readonly "/api/exalab/exams": {
    readonly method: "GET";
    readonly query: { readonly rut: string };
    readonly headers: ExalabBridgeHeaders;
    readonly response: ExalabBridgeSearchResponse;
  };
  readonly "/api/exalab/pdf": {
    readonly method: "POST";
    readonly headers: ExalabBridgeHeaders;
    readonly body: ExalabBridgePdfRequestBody;
    readonly response: Uint8Array;
  };
}

interface EloisaExalabBridgeApi {
  readonly DEFAULT_EXALAB_BRIDGE_BASE_URL: string;
  readonly DEFAULT_EXALAB_BRIDGE_ORIGIN_PATTERN: string;
  readonly EXALAB_BRIDGE_MIN_TOKEN_LENGTH: number;
  readonly EXALAB_BRIDGE_MAX_PDF_BYTES: number;
  normalizeExalabBridgeBaseUrl(rawUrl: unknown): string | null;
  getExalabBridgeOriginPattern(baseUrl?: unknown): string | null;
  validateExalabBridgeToken(rawToken: unknown): { ok: boolean; token: string; error?: string };
  sanitizeExalabBridgeError(message: unknown, token?: string): string;
  normalizeExalabRutParam(rut: unknown): string;
  checkExalabBridgeHealth(opts: {
    fetchImpl?: typeof fetch | null;
    baseUrl?: string;
    token: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  searchExalabBridgeExams(opts: {
    fetchImpl?: typeof fetch | null;
    baseUrl?: string;
    token: string;
    rut: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  fetchExalabBridgePdf(opts: {
    fetchImpl?: typeof fetch | null;
    baseUrl?: string;
    token: string;
    source: string;
    id: string;
    rut: string;
    fileName?: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  syncExalabBridgeSession(opts: {
    fetchImpl?: typeof fetch | null;
    baseUrl?: string;
    token: string;
    cookies: ReadonlyArray<{ name: string; value: string; domain?: string }>;
    userAgent?: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
}

interface EloisaExalabAutoSyncApi {
  readonly EXALAB_AUTO_SYNC_KEY: string;
  readonly EXALAB_COOKIE_URL: string;
  readonly EXALAB_COOKIE_GRANT: Readonly<{
    permissions: readonly ["cookies"];
    origins: readonly ["https://exalab.saludoriente.cl/*"];
  }>;
  readExalabChromeCookies(chromeApi: unknown): Promise<Array<{ name: string; value: string; domain: string }>>;
  syncExalabFromChrome(opts: {
    chromeApi: unknown;
    fetchImpl?: typeof fetch | null;
    exalabBridgeApi: EloisaExalabBridgeApi;
    baseUrl?: string;
    token: string;
    userAgent?: string;
    timeoutMs?: number;
  }): Promise<Record<string, unknown>>;
  installExalabAutoSyncWatcher(opts: {
    chromeApi: unknown;
    fetchImpl?: typeof fetch | null;
    exalabBridgeApi: EloisaExalabBridgeApi | null | undefined;
    runtimeEvents: { readonly EXALAB_SESSION_SYNCED: string };
    debounceMs?: number;
  }): { triggerCheck: () => void };
}
