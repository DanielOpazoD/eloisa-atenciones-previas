/**
 * RAM-only LRU manager for Rayen patient demographic extras (`inscripcion/usuarioAps`),
 * external attachments (`General/GestorDocumento`), and longitudinal active meds
 * (`FichaClinica/FarmacoEnUso`), plus 1-click signed SAS attachment opening.
 *
 * Strictly zero disk persistence; epoch-guarded against logout / clinician-switch races.
 */

/** Largest attachment read into RAM for preview or joining (bigger ones open by link). */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * @param {{
 *   LruCache: any,
 *   clinical: any,
 *   callBridge: (payload: any) => Promise<any>,
 *   openUrl: (url: string) => void,
 *   getSession: () => any,
 *   onSessionExpired: (msg?: string) => void,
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
  onSessionExpired,
  onUpdated = () => {},
  showToast = () => {},
  maxEntries = 40,
  fetchImpl = typeof fetch === "function" ? fetch.bind(globalThis) : null,
}) {
  const { ACTIONS, ERROR_CODES } = clinical;
  const cache = new LruCache(maxEntries);
  /** @type {Map<string, Promise<any>>} */
  const inFlight = new Map();
  let epoch = 0;

  function clear() {
    epoch += 1;
    cache.clear();
    inFlight.clear();
  }

  function getKey(att) {
    if (!att) return "";
    if (Number(att.idUsuario) > 0) return `U:${Number(att.idUsuario)}`;
    if (att.rutRaw) return `R:${att.rutRaw}`;
    if (Number(att.id) > 0) return `A:${Number(att.id)}`;
    return "";
  }

  function getCached(att) {
    if (!att) return null;
    if (Number(att.idUsuario) > 0 && cache.has(`U:${Number(att.idUsuario)}`)) {
      return cache.get(`U:${Number(att.idUsuario)}`);
    }
    if (att.rutRaw && cache.has(`R:${att.rutRaw}`)) {
      return cache.get(`R:${att.rutRaw}`);
    }
    if (Number(att.id) > 0 && cache.has(`A:${Number(att.id)}`)) {
      return cache.get(`A:${Number(att.id)}`);
    }
    return null;
  }

  function isLoading(att) {
    const key = getKey(att);
    return Boolean(key && inFlight.has(key));
  }

  async function load(att) {
    const session = typeof getSession === "function" ? getSession() : null;
    if (!att || !session?.loggedIn) return null;

    const cached = getCached(att);
    if (cached) return cached;

    const key = getKey(att);
    if (!key) return null;
    if (inFlight.has(key)) return inFlight.get(key);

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
          if (res?.code === ERROR_CODES.SESSION_EXPIRED) {
            onSessionExpired(res.error);
          }
          return null;
        }
        const entry = {
          idUsuario: Number(res.idUsuario || att.idUsuario || 0),
          profile: clinical.normalizePatientProfile(res.userAps),
          attachments: clinical.normalizePatientAttachments(res.attachments),
          farmacosEnUso: clinical.normalizeFarmacosEnUso(res.farmacosEnUso),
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

  /**
   * Resolves the short-lived signed HTTPS link of an attachment (never cached:
   * the SAS token expires).
   * @param {any} doc
   * @param {number | Record<string, any> | null} [fallback]
   * @returns {Promise<{ ok: boolean, url?: string, error?: string, sessionExpired?: boolean }>}
   */
  async function resolveAttachmentUrl(doc, fallback = 0) {
    const failure = "No se pudo abrir el documento adjunto.";
    if (!doc || !doc.pathAzure || doc.restricted) return { ok: false, error: failure };
    const session = typeof getSession === "function" ? getSession() : null;
    /** @type {any} */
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
        attentionId: Number(doc.idAtencion || (fallbackObj?.id > 0 ? fallbackObj.id : 0) || 0),
        idCita: Number(fallbackObj?.idCita || 0),
        rutRaw: fallbackObj?.rutRaw || "",
        nodeId: Number(doc.idNodo || fallbackObj?.idNodo || session?.nodeId || 0),
        pathAzure: doc.pathAzure,
      });
      if (!res || !res.ok || !res.url) {
        if (res?.code === ERROR_CODES.SESSION_EXPIRED) {
          onSessionExpired(res.error);
          return { ok: false, error: res.error || failure, sessionExpired: true };
        }
        return { ok: false, error: (res && res.error) || failure };
      }
      return { ok: true, url: res.url };
    } catch {
      return { ok: false, error: failure };
    }
  }

  /**
   * @param {any} doc
   * @param {number | Record<string, any> | null} [fallback]
   */
  async function openAttachment(doc, fallback = 0) {
    if (!doc || !doc.pathAzure || doc.restricted) return false;
    showToast(`Abriendo ${doc.fileName || "adjunto"}…`);
    const res = await resolveAttachmentUrl(doc, fallback);
    if (!res.ok || !res.url) {
      if (!res.sessionExpired) showToast(res.error || "No se pudo abrir el documento adjunto.");
      return false;
    }
    openUrl(res.url);
    return true;
  }

  /**
   * Resolves an attachment for in-panel preview or PDF joining. Its bytes are read
   * straight from the signed link when the storage service allows it; otherwise
   * `blob` is `null` and the caller embeds or opens `url` instead.
   * @param {any} doc
   * @param {number | Record<string, any> | null} [fallback]
   * @returns {Promise<{ ok: boolean, url?: string, blob?: Blob | null, error?: string }>}
   */
  async function loadAttachment(doc, fallback = 0) {
    const res = await resolveAttachmentUrl(doc, fallback);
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
