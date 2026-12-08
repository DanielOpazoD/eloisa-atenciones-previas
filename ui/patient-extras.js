/**
 * RAM-only LRU manager for Rayen patient demographic extras (`inscripcion/usuarioAps`),
 * external attachments (`General/GestorDocumento`), and longitudinal active meds
 * (`FichaClinica/FarmacoEnUso`), plus 1-click signed SAS attachment opening.
 *
 * Strictly zero disk persistence; epoch-guarded against logout / clinician-switch races.
 */

/** @import { SanitizedSession } from "../lib/clinical/types.js" */

/**
 * @typedef {{ id?: number, idUsuario?: number, idCita?: number, idNodo?: number, rutRaw?: string }} PatientTarget
 * @typedef {{ idUsuario?: number, idAtencion?: number, idNodo?: number, pathAzure?: string, restricted?: boolean, fileName?: string }} AttachmentDoc
 * @typedef {{
 *   idUsuario: number,
 *   profile: ReturnType<typeof import("../lib/clinical/index.js").normalizePatientProfile>,
 *   attachments: ReturnType<typeof import("../lib/clinical/index.js").normalizePatientAttachments>,
 *   farmacosEnUso: ReturnType<typeof import("../lib/clinical/index.js").normalizeFarmacosEnUso>,
 * }} PatientExtrasEntry
 * @typedef {{
 *   has(key: string): boolean,
 *   get(key: string): PatientExtrasEntry | undefined,
 *   set(key: string, value: PatientExtrasEntry): unknown,
 *   clear(): void,
 * }} ExtrasLruCache
 * @typedef {{
 *   ok?: boolean,
 *   error?: string,
 *   idUsuario?: number,
 *   userAps?: unknown,
 *   attachments?: unknown,
 *   farmacosEnUso?: unknown[],
 *   url?: string,
 * }} PatientExtrasBridgeResponse
 */

/** Largest attachment read into RAM for preview or joining (bigger ones open by link). */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * @param {{
 *   LruCache: new (maxEntries?: number) => ExtrasLruCache,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callBridge: (payload: Record<string, unknown>) => Promise<PatientExtrasBridgeResponse | null | undefined>,
 *   openUrl: (url: string) => void,
 *   getSession: () => SanitizedSession | null,
 *   onSessionLost: (msg?: string) => void,
 *   onUpdated?: () => void,
 *   showToast?: (msg: string) => void,
 *   maxEntries?: number,
 *   fetchImpl?: typeof fetch | null,
 * }} opts
 */
export function createPatientExtrasManager({
  LruCache,
  clinical,
  callBridge,
  openUrl,
  getSession,
  onSessionLost,
  onUpdated = () => {},
  showToast = () => {},
  maxEntries = 40,
  fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
}) {
  const { ACTIONS } = clinical;
  const cache = new LruCache(maxEntries);
  /** @type {Map<string, Promise<PatientExtrasEntry | null>>} */
  const inFlight = new Map();
  let epoch = 0;

  function clear() {
    epoch += 1;
    cache.clear();
    inFlight.clear();
  }

  /** @param {PatientTarget | null | undefined} att */
  function getKey(att) {
    if (!att) return "";
    if (Number(att.idUsuario) > 0) return `U:${Number(att.idUsuario)}`;
    if (att.rutRaw) return `R:${att.rutRaw}`;
    if (Number(att.id) > 0) return `A:${Number(att.id)}`;
    return "";
  }

  /** @param {PatientTarget | null | undefined} att @returns {PatientExtrasEntry | null} */
  function getCached(att) {
    if (!att) return null;
    if (Number(att.idUsuario) > 0 && cache.has(`U:${Number(att.idUsuario)}`)) {
      return cache.get(`U:${Number(att.idUsuario)}`) ?? null;
    }
    if (att.rutRaw && cache.has(`R:${att.rutRaw}`)) {
      return cache.get(`R:${att.rutRaw}`) ?? null;
    }
    if (Number(att.id) > 0 && cache.has(`A:${Number(att.id)}`)) {
      return cache.get(`A:${Number(att.id)}`) ?? null;
    }
    return null;
  }

  /** @param {PatientTarget | null | undefined} att */
  function isLoading(att) {
    const key = getKey(att);
    return Boolean(key && inFlight.has(key));
  }

  /** @param {PatientTarget | null | undefined} att @returns {Promise<PatientExtrasEntry | null>} */
  async function load(att) {
    const session = typeof getSession === "function" ? getSession() : null;
    if (!att || !session?.loggedIn) return null;

    const cached = getCached(att);
    if (cached) return cached;

    const key = getKey(att);
    if (!key) return null;
    const existing = inFlight.get(key);
    if (existing) return existing;

    const callEpoch = epoch;
    const req = (async () => {
      try {
        const res = await callBridge({
          action: ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS,
          idUsuario: Number(att.idUsuario || 0),
          attentionId: Number(att.id) > 0 ? Number(att.id) : 0,
          idCita: Number(att.idCita || 0),
          rutRaw: att.rutRaw || "",
        });
        if (callEpoch !== epoch) return null;
        if (!res || !res.ok) {
          if (clinical.isSessionLost(res)) {
            onSessionLost(res?.error);
          }
          return null;
        }
        const entry = {
          idUsuario: Number(res.idUsuario || att.idUsuario || 0),
          profile: clinical.normalizePatientProfile(res.userAps),
          attachments: clinical.normalizePatientAttachments(res.attachments),
          farmacosEnUso: clinical.normalizeFarmacosEnUso(
            Array.isArray(res.farmacosEnUso) ? res.farmacosEnUso : []
          ),
        };
        if (entry.idUsuario > 0) cache.set(`U:${entry.idUsuario}`, entry);
        if (att.rutRaw) cache.set(`R:${att.rutRaw}`, entry);
        if (Number(att.id) > 0) cache.set(`A:${Number(att.id)}`, entry);
        onUpdated();
        return entry;
      } catch {
        return null;
      } finally {
        if (callEpoch === epoch) {
          inFlight.delete(key);
          onUpdated();
        }
      }
    })();

    inFlight.set(key, req);
    onUpdated();
    return req;
  }

  /** @param {unknown} raw @returns {AttachmentDoc | null} */
  const asAttachmentDoc = (raw) =>
    raw && typeof raw === "object" ? /** @type {AttachmentDoc} */ (raw) : null;

  /**
   * Resolves the short-lived signed HTTPS link of an attachment (never cached:
   * the SAS token expires).
   * @param {unknown} rawDoc
   * @param {number | PatientTarget | null} [fallback]
   * @returns {Promise<{ ok: boolean, url?: string, error?: string, sessionLost?: boolean }>}
   */
  async function resolveAttachmentUrl(rawDoc, fallback = 0) {
    const failure = "No se pudo abrir el documento adjunto.";
    const doc = asAttachmentDoc(rawDoc);
    if (!doc || !doc.pathAzure || doc.restricted) return { ok: false, error: failure };
    const session = typeof getSession === "function" ? getSession() : null;
    const fallbackObj = fallback && typeof fallback === "object" ? fallback : null;
    const fallbackPatientId = fallbackObj
      ? Number(fallbackObj.idUsuario || 0)
      : Number(fallback || 0);
    const cachedExtras = fallbackObj ? getCached(fallbackObj) : null;
    const resolvedPatientId = Number(
      doc.idUsuario || fallbackPatientId || cachedExtras?.idUsuario || 0
    );
    try {
      const res = await callBridge({
        action: ACTIONS.RESOLVE_ATTACHMENT_URL,
        patientId: resolvedPatientId,
        attentionId: Number(
          doc.idAtencion || (Number(fallbackObj?.id) > 0 ? fallbackObj?.id : 0) || 0
        ),
        idCita: Number(fallbackObj?.idCita || 0),
        rutRaw: fallbackObj?.rutRaw || "",
        nodeId: Number(doc.idNodo || fallbackObj?.idNodo || session?.nodeId || 0),
        pathAzure: doc.pathAzure,
      });
      if (!res || !res.ok || !res.url) {
        if (clinical.isSessionLost(res)) {
          onSessionLost(res?.error);
          return { ok: false, error: res?.error || failure, sessionLost: true };
        }
        return { ok: false, error: (res && res.error) || failure };
      }
      return { ok: true, url: res.url };
    } catch {
      return { ok: false, error: failure };
    }
  }

  /**
   * @param {unknown} rawDoc
   * @param {number | PatientTarget | null} [fallback]
   */
  async function openAttachment(rawDoc, fallback = 0) {
    const doc = asAttachmentDoc(rawDoc);
    if (!doc || !doc.pathAzure || doc.restricted) return false;
    showToast(`Abriendo ${doc.fileName || "adjunto"}…`);
    const res = await resolveAttachmentUrl(doc, fallback);
    if (!res.ok || !res.url) {
      if (!res.sessionLost) showToast(res.error || "No se pudo abrir el documento adjunto.");
      return false;
    }
    openUrl(res.url);
    return true;
  }

  /**
   * Resolves an attachment for in-panel preview or PDF joining. Its bytes are read
   * straight from the signed link when the storage service allows it; otherwise
   * `blob` is `null` and the caller embeds or opens `url` instead.
   * @param {unknown} rawDoc
   * @param {number | PatientTarget | null} [fallback]
   * @returns {Promise<{ ok: boolean, url?: string, blob?: Blob | null, error?: string }>}
   */
  async function loadAttachment(rawDoc, fallback = 0) {
    const res = await resolveAttachmentUrl(rawDoc, fallback);
    if (!res.ok || !res.url) return { ok: false, error: res.error };
    /** @type {Blob | null} */
    let blob = null;
    if (typeof fetchImpl === "function") {
      try {
        const response = await fetchImpl(res.url, { credentials: "omit", cache: "no-store" });
        if (response.ok) {
          const candidate = await response.blob();
          if (candidate.size > 0 && candidate.size <= MAX_ATTACHMENT_BYTES) blob = candidate;
        }
      } catch {
        // Cross-origin read not allowed for this storage account: fall back to the link.
      }
    }
    return { ok: true, url: res.url, blob };
  }

  return {
    getKey,
    getCached,
    isLoading,
    load,
    openAttachment,
    resolveAttachmentUrl,
    loadAttachment,
    clear,
  };
}
