/**
 * Bounded RAM cache & async network coordinator for the SYSLAB modal.
 * Encapsulates LRU order/detail caches, request sequence staleness checks,
 * health checks, order searches, batched details loading, and PDF fetching,
 * keeping `ui/syslab-modal.js` strictly focused on modal UI state.
 */
import {
  buildSyslabPdfBundleRequest,
  describeSyslabOrder,
  fetchSyslabOrderPdf,
  isSyslabAuthError,
} from "./syslab-pdf-menu.js";
import {
  normalizeSyslabBaseUrl,
  validateSyslabToken,
  orderKey,
} from "../lib/clinical/syslab.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

/**
 * @typedef {import("./syslab-results-view.js").SyslabOrder} SyslabOrder
 * @typedef {import("./syslab-results-view.js").SyslabDetail} SyslabDetail
 * @typedef {import("./syslab-pdf-menu.js").SyslabPdfBundleMode} SyslabPdfBundleMode
 * @typedef {import("./syslab-pdf-menu.js").SyslabPdfResponse} SyslabPdfResponse
 * @typedef {ReturnType<typeof import("./syslab-config-store.js").createSyslabConfigStore>} SyslabConfigStore
 * @typedef {ReturnType<SyslabConfigStore["getSnapshot"]>} SyslabConfigSnapshot
 * @typedef {{
 *   has: (key: string) => boolean,
 *   get: (key: string) => unknown,
 *   set: (key: string, value: unknown) => void,
 *   clear: () => void,
 * }} UnknownLruCache
 * @typedef {{
 *   has: (key: string) => boolean,
 *   get: (key: string) => SyslabOrder[] | undefined,
 *   set: (key: string, value: SyslabOrder[]) => void,
 *   clear: () => void,
 * }} SyslabOrdersCache
 * @typedef {{
 *   has: (key: string) => boolean,
 *   get: (key: string) => SyslabDetail | undefined,
 *   set: (key: string, value: SyslabDetail) => void,
 *   clear: () => void,
 * }} SyslabDetailsCache
 * @typedef {(payload: Record<string, unknown>) => Promise<Record<string, unknown> | null>} SyslabBridgeCall
 */

/** @param {unknown} err */
function readErrorDetail(err) {
  if (err && typeof err === "object" && "message" in err && err.message) {
    return String(err.message);
  }
  return String(err);
}

/**
 * @param {{
 *   LruCache: new (maxEntries?: number) => UnknownLruCache,
 *   configStore: SyslabConfigStore,
 *   checkHealth: SyslabBridgeCall,
 *   searchExams: SyslabBridgeCall,
 *   fetchDetails: SyslabBridgeCall,
 *   fetchPdf: SyslabBridgeCall,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: Parameters<ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>["openMerged"]>[0]) => unknown) | null,
 * }} deps
 */
export function createSyslabDataController({
  LruCache,
  configStore,
  checkHealth,
  searchExams,
  fetchDetails,
  fetchPdf,
  openPdfBytes,
  openMergedPdf = null,
}) {
  const ordersCache = /** @type {SyslabOrdersCache} */ (/** @type {unknown} */ (new LruCache(30)));
  const detailsCache = /** @type {SyslabDetailsCache} */ (/** @type {unknown} */ (new LruCache(60)));

  /** @param {{ baseUrl: string, token: string, link: string, fileName: string }} payload */
  const fetchOrderPdf = async (payload) =>
    /** @type {SyslabPdfResponse} */ (await fetchPdf(payload));

  let requestSeq = 0;
  /** @type {Set<string>} */
  let omittedLinks = new Set();
  /** @type {Map<string, string>} */
  let detailErrors = new Map();

  function cancelPending() {
    requestSeq += 1;
    return requestSeq;
  }

  function resetTransientState() {
    omittedLinks = new Set();
    detailErrors = new Map();
  }

  function clearCaches() {
    requestSeq += 1;
    ordersCache.clear();
    detailsCache.clear();
    resetTransientState();
  }

  /**
   * Tests `GET /health` on the configured Mac Mini SYSLAB tunnel.
   * @returns {Promise<{ stale?: boolean, ok: boolean, message: string }>}
   */
  async function runHealthCheck() {
    const seq = requestSeq;
    const cfg = configStore.getSnapshot();
    try {
      const res = await checkHealth({ baseUrl: cfg.baseUrl, token: cfg.tokenValue });
      if (seq !== requestSeq) return { stale: true, ok: false, message: "" };
      if (res && res.ok && res.connected) {
        const label = [res.service, res.version].filter(Boolean).join(" v");
        return { ok: true, message: `Conectado (${label || "puente SYSLAB activo"}).` };
      }
      return {
        ok: false,
        message: (res && typeof res.error === "string" && res.error) || "El puente SYSLAB no respondió connected: true.",
      };
    } catch (err) {
      if (seq !== requestSeq) return { stale: true, ok: false, message: "" };
      return {
        ok: false,
        message: `Error de red: ${readErrorDetail(err)}`,
      };
    }
  }

  /**
   * Queries SYSLAB orders for `rutBody` using bounded LRU cache and host permission checks.
   * @param {{ rutBody: string, forceRefresh?: boolean }} opts
   * @returns {Promise<
   *   | { kind: "error", error: string }
   *   | { kind: "needsConfig" }
   *   | { kind: "ok", cached: true, orders: SyslabOrder[] }
   *   | { kind: "stale" }
   *   | { kind: "needsPermission" }
   *   | { kind: "fetchReady", seq: number, cacheKey: string, cfg: SyslabConfigSnapshot }
   * >}
   */
  async function queryOrders({ rutBody, forceRefresh = false }) {
    if (!rutBody) {
      return {
        kind: "error",
        error: "Este paciente no tiene un RUT válido (5–9 dígitos) para consultar SYSLAB.",
      };
    }

    const cfg = configStore.getSnapshot();
    const tokCheck = validateSyslabToken(cfg.tokenValue);
    if (!tokCheck.ok || !normalizeSyslabBaseUrl(cfg.baseUrl)) {
      return { kind: "needsConfig" };
    }

    const seq = ++requestSeq;
    const cacheKey = `${cfg.baseUrl}|${rutBody}`;
    if (!forceRefresh && ordersCache.has(cacheKey)) {
      return { kind: "ok", cached: true, orders: ordersCache.get(cacheKey) || [] };
    }

    const granted = await configStore.ensureHostPermission({ interactive: false });
    if (seq !== requestSeq) return { kind: "stale" };
    if (!granted) {
      return { kind: "needsPermission" };
    }

    return { kind: "fetchReady", seq, cacheKey, cfg };
  }

  /**
   * Executes the network `searchExams` call started by `queryOrders`.
   * @param {{ seq: number, cacheKey: string, cfg: SyslabConfigSnapshot, rutBody: string }} req
   * @returns {Promise<
   *   | { kind: "stale" }
   *   | { kind: "needsPermission" }
   *   | { kind: "authError", message: string }
   *   | { kind: "error", error: string }
   *   | { kind: "ok", orders: SyslabOrder[] }
   * >}
   */
  async function executeOrdersFetch({ seq, cacheKey, cfg, rutBody }) {
    try {
      const res = await searchExams({
        baseUrl: cfg.baseUrl,
        token: cfg.tokenValue,
        rut: rutBody,
      });
      if (seq !== requestSeq) return { kind: "stale" };

      if (!res || !res.ok) {
        const resError = res && typeof res.error === "string" ? res.error : "";
        if (res?.code === ERROR_CODES.SYSLAB_PERMISSION_DENIED) {
          return { kind: "needsPermission" };
        }
        if (
          res?.code === ERROR_CODES.SYSLAB_AUTH_ERROR ||
          res?.code === ERROR_CODES.SYSLAB_INVALID_CONFIG
        ) {
          const doubleHint =
            cfg.tokenValue.length > 100
              ? ` (${cfg.tokenValue.length} caracteres: revisa si se pegó dos veces).`
              : "";
          return {
            kind: "authError",
            message: `${resError || "Credencial SYSLAB rechazada."}${doubleHint}`,
          };
        }
        return {
          kind: "error",
          error: resError || "No se pudieron consultar los exámenes en SYSLAB.",
        };
      }

      const orders = Array.isArray(res.data) ? /** @type {SyslabOrder[]} */ (res.data) : [];
      ordersCache.set(cacheKey, orders);
      return { kind: "ok", orders };
    } catch (err) {
      if (seq !== requestSeq) return { kind: "stale" };
      return {
        kind: "error",
        error: `Error al consultar SYSLAB: ${readErrorDetail(err)}`,
      };
    }
  }

  /**
   * Fetches structured details for any links not already present in `detailsCache`/`omittedLinks`.
   * @param {string[]} linksToLoad
   * @returns {Promise<{ ok: boolean, stale?: boolean, authError?: boolean, error?: string }>}
   */
  async function fetchMissingDetails(linksToLoad) {
    const unique = [...new Set(linksToLoad.filter(Boolean))];
    const missing = unique.filter((l) => !detailsCache.has(l) && !omittedLinks.has(l));
    if (!missing.length) return { ok: true };

    const seq = requestSeq;
    const cfg = configStore.getSnapshot();
    const res = await fetchDetails({
      baseUrl: cfg.baseUrl,
      token: cfg.tokenValue,
      links: missing,
    });
    if (seq !== requestSeq) return { ok: false, stale: true };

    if (!res || !res.ok) {
      return {
        ok: false,
        authError: res?.code === ERROR_CODES.SYSLAB_AUTH_ERROR,
        error: (res && typeof res.error === "string" && res.error) || "No se pudieron leer los resultados de laboratorio.",
      };
    }

    const items = Array.isArray(res.data) ? /** @type {Array<SyslabDetail & { url?: string }>} */ (res.data) : [];
    for (const item of items) {
      if (item && typeof item.url === "string" && item.url) {
        detailsCache.set(item.url, item);
        omittedLinks.delete(item.url);
      }
    }
    const omittedList = Array.isArray(res.omittedUrls) ? res.omittedUrls : [];
    for (const omitted of omittedList) {
      if (typeof omitted === "string" && omitted) omittedLinks.add(omitted);
    }
    return { ok: true };
  }

  /**
   * Downloads and opens an official SYSLAB PDF in the built-in viewer.
   * @param {SyslabOrder} order
   */
  async function fetchAndOpenPdf(order) {
    const seq = requestSeq;
    const cfg = configStore.getSnapshot();
    try {
      const file = await fetchSyslabOrderPdf({
        fetchPdf: fetchOrderPdf,
        baseUrl: cfg.baseUrl,
        token: cfg.tokenValue,
        order,
      });
      if (seq !== requestSeq) return { stale: true, ok: false };
      openPdfBytes({ bytes: file.bytes, title: describeSyslabOrder(order), fileName: file.fileName });
      return { ok: true };
    } catch (err) {
      if (seq !== requestSeq) return { stale: true, ok: false };
      const errMsg =
        err && typeof err === "object" && "message" in err && err.message ? String(err.message) : "";
      return {
        ok: false,
        authError: isSyslabAuthError(err),
        error: errMsg || "No se pudo descargar el PDF de SYSLAB",
      };
    }
  }

  /**
   * Opens a merged multi-order PDF bundle using the active SYSLAB session config.
   * @param {{ mode: SyslabPdfBundleMode, orders: SyslabOrder[], selectedKeys: Set<string>, visibleOrders: SyslabOrder[], patientName: string }} opts
   */
  function openPdfBundle({ mode, orders, selectedKeys, visibleOrders, patientName }) {
    if (typeof openMergedPdf !== "function") return;
    const cfg = configStore.getSnapshot();
    openMergedPdf(
      buildSyslabPdfBundleRequest({
        mode,
        orders,
        selectedKeys,
        visibleOrders,
        patientName,
        getDetail: (o) => detailsCache.get(orderKey(o)),
        ensureDetails: (links) => fetchMissingDetails(links),
        fetchOrderBytes: async (order) =>
          (await fetchSyslabOrderPdf({ fetchPdf: fetchOrderPdf, baseUrl: cfg.baseUrl, token: cfg.tokenValue, order }))
            .bytes,
      })
    );
  }

  return {
    detailsCache,
    getOmittedLinks: () => omittedLinks,
    getDetailErrors: () => detailErrors,
    cancelPending,
    resetTransientState,
    clearCaches,
    runHealthCheck,
    queryOrders,
    executeOrdersFetch,
    fetchMissingDetails,
    fetchAndOpenPdf,
    openPdfBundle,
  };
}
