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
 * @param {{
 *   LruCache: any,
 *   configStore: any,
 *   checkHealth: (payload: any) => Promise<any>,
 *   searchExams: (payload: any) => Promise<any>,
 *   fetchDetails: (payload: any) => Promise<any>,
 *   fetchPdf: (payload: any) => Promise<any>,
 *   openPdfBytes: (opts: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: any) => any) | null,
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
  const ordersCache = new LruCache(30);
  const detailsCache = new LruCache(60);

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
        message: (res && res.error) || "El puente SYSLAB no respondió connected: true.",
      };
    } catch (err) {
      if (seq !== requestSeq) return { stale: true, ok: false, message: "" };
      return {
        ok: false,
        message: `Error de red: ${err && err.message ? err.message : err}`,
      };
    }
  }

  /**
   * Queries SYSLAB orders for `rutBody` using bounded LRU cache and host permission checks.
   * @param {{ rutBody: string, forceRefresh?: boolean }} opts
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
   * @param {{ seq: number, cacheKey: string, cfg: any, rutBody: string }} req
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
            message: `${res.error || "Credencial SYSLAB rechazada."}${doubleHint}`,
          };
        }
        return {
          kind: "error",
          error: (res && res.error) || "No se pudieron consultar los exámenes en SYSLAB.",
        };
      }

      const orders = Array.isArray(res.data) ? res.data : [];
      ordersCache.set(cacheKey, orders);
      return { kind: "ok", orders };
    } catch (err) {
      if (seq !== requestSeq) return { kind: "stale" };
      return {
        kind: "error",
        error: `Error al consultar SYSLAB: ${err && err.message ? err.message : err}`,
      };
    }
  }

  /**
   * Fetches structured details for any links not already present in `detailsCache`/`omittedLinks`.
   * @param {string[]} linksToLoad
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
        error: (res && res.error) || "No se pudieron leer los resultados de laboratorio.",
      };
    }

    for (const item of res.data || []) {
      if (item && item.url) {
        detailsCache.set(item.url, item);
        omittedLinks.delete(item.url);
      }
    }
    for (const omitted of res.omittedUrls || []) {
      if (omitted) omittedLinks.add(omitted);
    }
    return { ok: true };
  }

  /**
   * Downloads and opens an official SYSLAB PDF in the built-in viewer.
   * @param {any} order
   */
  async function fetchAndOpenPdf(order) {
    const seq = requestSeq;
    const cfg = configStore.getSnapshot();
    try {
      const file = await fetchSyslabOrderPdf({
        fetchPdf,
        baseUrl: cfg.baseUrl,
        token: cfg.tokenValue,
        order,
      });
      if (seq !== requestSeq) return { stale: true, ok: false };
      openPdfBytes({ bytes: file.bytes, title: describeSyslabOrder(order), fileName: file.fileName });
      return { ok: true };
    } catch (err) {
      if (seq !== requestSeq) return { stale: true, ok: false };
      return {
        ok: false,
        authError: isSyslabAuthError(err),
        error: err && err.message ? err.message : "No se pudo descargar el PDF de SYSLAB",
      };
    }
  }

  /**
   * Opens a merged multi-order PDF bundle using the active SYSLAB session config.
   * @param {{ mode: "selected"|"visible"|"recent"|"abnormal", orders: any[], selectedKeys: Set<string>, visibleOrders: any[], patientName: string }} opts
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
          (await fetchSyslabOrderPdf({ fetchPdf, baseUrl: cfg.baseUrl, token: cfg.tokenValue, order }))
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
