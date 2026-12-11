// @ts-check
/**
 * Local-first sync engine of the optional extension account.
 *
 * The local copy is always the one the panel works from; this engine only reconciles
 * it with the encrypted copy in the account, in the background, and never throws.
 *
 * Rules:
 *  - An item is "dirty" when its local value differs from what was last synced; the
 *    moment that is first noticed (`dirtySince`) is its local change time.
 *  - First contact of a computer with an item that already exists in the account
 *    brings the account copy (a new computer never overwrites the account).
 *  - Changed on one side only → that side wins. Changed on both → last write wins and
 *    the item is reported as a conflict so the panel can tell the clinician.
 *  - Items may carry binary parts ("blobs", e.g. signature images), each in its own
 *    document. A pull downloads every missing blob before the local write, so a
 *    partial download can never be mistaken for a local deletion.
 */
import { hashValue } from "./account-crypto.js";

export const ACCOUNT_SYNC_STATE_KEY = "eloisa_ap_account_sync_state_v1";
const BLOB_SEPARATOR = "--";
/** A sealed blob larger than this is stored as several documents (Firestore caps at 1 MiB). */
const BLOB_CHUNK_CHARS = 800_000;

/**
 * @typedef {{ hash: string, remoteUpdatedAt: number, dirtySince: number }} SyncItemMeta
 * @typedef {{ scope: string, items: Record<string, SyncItemMeta> }} SyncEngineState
 * @typedef {{ ok: boolean, pulled: string[], pushed: string[], conflicts: string[], errors: string[], error: string, at: number }} SyncReport
 * @typedef {{
 *   id: string,
 *   label: string,
 *   read: () => Promise<unknown>,
 *   write: (value: unknown, blobs?: Record<string, unknown>) => Promise<void>,
 *   blobIds?: (value: unknown) => string[],
 *   hasBlob?: (blobId: string) => Promise<boolean>,
 *   readBlob?: (blobId: string) => Promise<unknown>,
 * }} SyncItem
 *
 * @typedef {{
 *   list: () => Promise<{ ok: boolean, docs?: Array<{ id: string, updatedAt: number }>, error?: string }>,
 *   get: (id: string) => Promise<{ ok: boolean, found?: boolean, doc?: { payload: string, updatedAt: number }, error?: string }>,
 *   put: (id: string, payload: string, updatedAt: number) => Promise<{ ok: boolean, error?: string, code?: string }>,
 *   remove: (id: string) => Promise<{ ok: boolean, error?: string }>,
 * }} SyncRemote
 *
 * @typedef {{ seal: (id: string, value: unknown) => Promise<string>, open: (id: string, payload: string) => Promise<unknown> }} SyncCodec
 *
 * @param {{
 *   getItems: () => SyncItem[],
 *   remote: SyncRemote,
 *   codec: SyncCodec,
 *   loadState: () => Promise<unknown>,
 *   saveState: (state: SyncEngineState) => Promise<unknown> | void,
 *   scope: string,
 *   now?: () => number,
 *   maxChunkChars?: number,
 * }} deps
 */
export function createAccountSync({
  getItems,
  remote,
  codec,
  loadState,
  saveState,
  scope,
  now = () => Date.now(),
  maxChunkChars = BLOB_CHUNK_CHARS,
}) {
  /** @type {SyncEngineState | null} */
  let state = null;
  /** @type {Promise<SyncReport> | null} */
  let running = null;

  async function ensureState() {
    if (state) return state;
    const raw = await Promise.resolve(loadState()).catch(() => null);
    const stored = /** @type {{ scope?: unknown, items?: Record<string, SyncItemMeta> } | null} */ (
      raw && typeof raw === "object" ? raw : null
    );
    state =
      stored && stored.scope === scope && stored.items && typeof stored.items === "object"
        ? { scope, items: { ...stored.items } }
        : { scope, items: {} };
    return state;
  }

  async function persistState() {
    if (state) await Promise.resolve(saveState(state)).catch(() => {});
  }

  /** @param {unknown} value */
  const hashOf = async (value) => (value === undefined || value === null ? "" : await hashValue(value));

  /**
   * Local-only pass (works offline): stamps the change time of newly edited items.
   * @returns {Promise<boolean>} true when at least one item is waiting to be uploaded
   */
  async function scanLocal() {
    const current = await ensureState();
    let pending = false;
    let touched = false;
    for (const item of getItems()) {
      const meta = current.items[item.id];
      if (!meta) continue;
      const localHash = await hashOf(await item.read().catch(() => undefined));
      const dirty = localHash !== meta.hash;
      if (dirty && !meta.dirtySince) {
        meta.dirtySince = now();
        touched = true;
      } else if (!dirty && meta.dirtySince) {
        meta.dirtySince = 0;
        touched = true;
      }
      pending = pending || dirty;
    }
    if (touched) await persistState();
    return pending;
  }

  /** @param {SyncItem} item @param {string} blobId */
  const blobDocId = (item, blobId) => `${item.id}${BLOB_SEPARATOR}${blobId}`;

  /**
   * Uploads one sealed blob, split into parts when it exceeds a single document.
   * @param {string} docId
   * @param {unknown} value
   */
  async function putBlob(docId, value) {
    const sealed = await codec.seal(docId, value);
    /** @param {{ error?: string }} res */
    const fail = (res) => new Error(res.error || "No se pudo subir una imagen a la cuenta.");
    if (sealed.length <= maxChunkChars) {
      const sent = await remote.put(docId, sealed, now());
      if (!sent.ok) throw fail(sent);
      return;
    }
    const count = Math.ceil(sealed.length / maxChunkChars);
    for (let i = 0; i < count; i += 1) {
      const part = sealed.slice(i * maxChunkChars, (i + 1) * maxChunkChars);
      const sent = await remote.put(`${docId}${BLOB_SEPARATOR}p${i}`, part, now());
      if (!sent.ok) throw fail(sent);
    }
    // The head goes last: its presence means every part is already in the account.
    const head = await remote.put(docId, JSON.stringify({ parts: count }), now());
    if (!head.ok) throw fail(head);
  }

  /** @param {string} docId */
  async function getBlob(docId) {
    /** @param {{ error?: string }} res */
    const fail = (res) => new Error(res.error || "No se pudo descargar una imagen de la cuenta.");
    const head = await remote.get(docId);
    if (!head.ok) throw fail(head);
    // A blob still uploading from the other computer: retry on the next pass.
    if (!head.found || !head.doc) throw new Error("La cuenta aún no termina de recibir una imagen.");
    let sealed = head.doc.payload;
    let parts = 0;
    try {
      parts = Number(JSON.parse(sealed)?.parts || 0);
    } catch {
      parts = 0;
    }
    if (parts > 0) {
      sealed = "";
      for (let i = 0; i < parts; i += 1) {
        const part = await remote.get(`${docId}${BLOB_SEPARATOR}p${i}`);
        if (!part.ok || !part.found || !part.doc) throw fail(part);
        sealed += part.doc.payload;
      }
    }
    return await codec.open(docId, sealed);
  }

  /**
   * @param {SyncItem} item
   * @param {Map<string, number>} remoteIndex
   * @param {{ pulled: string[], pushed: string[], conflicts: string[], errors: string[] }} report
   */
  async function reconcileItem(item, remoteIndex, report) {
    const current = await ensureState();
    const meta = current.items[item.id] || null;
    const local = await item.read();
    const localHash = await hashOf(local);
    const remoteUpdatedAt = remoteIndex.get(item.id) || 0;
    const hasRemote = remoteIndex.has(item.id);
    const dirty = meta ? localHash !== meta.hash : localHash !== "";
    const remoteNewer = hasRemote && remoteUpdatedAt > (meta ? meta.remoteUpdatedAt : 0);
    const dirtySince = meta && meta.dirtySince ? meta.dirtySince : now();

    const shouldPull = hasRemote && (!meta || (remoteNewer && (!dirty || remoteUpdatedAt >= dirtySince)));
    if (shouldPull) {
      const fetched = await remote.get(item.id);
      if (!fetched.ok || !fetched.found || !fetched.doc) {
        throw new Error(fetched.error || "No se pudo leer el elemento de la cuenta.");
      }
      const value = await codec.open(item.id, fetched.doc.payload);
      /** @type {Record<string, unknown>} */
      const blobs = {};
      if (item.blobIds && item.hasBlob) {
        for (const blobId of item.blobIds(value)) {
          if (await item.hasBlob(blobId)) continue;
          blobs[blobId] = await getBlob(blobDocId(item, blobId));
        }
      }
      await item.write(value, blobs);
      current.items[item.id] = {
        hash: await hashOf(await item.read()),
        remoteUpdatedAt: fetched.doc.updatedAt || remoteUpdatedAt,
        dirtySince: 0,
      };
      report.pulled.push(item.id);
      if (meta && dirty) report.conflicts.push(item.id);
      return;
    }

    const shouldPush = localHash !== "" && (dirty || !hasRemote);
    if (shouldPush) {
      const wanted = item.blobIds ? item.blobIds(local) : [];
      if (item.readBlob) {
        for (const blobId of wanted) {
          const docId = blobDocId(item, blobId);
          if (remoteIndex.has(docId)) continue;
          await putBlob(docId, await item.readBlob(blobId));
        }
      }
      const stamp = Math.max(now(), remoteUpdatedAt + 1);
      const sent = await remote.put(item.id, await codec.seal(item.id, local), stamp);
      if (!sent.ok) throw new Error(sent.error || "No se pudo guardar el elemento en la cuenta.");
      current.items[item.id] = { hash: localHash, remoteUpdatedAt: stamp, dirtySince: 0 };
      report.pushed.push(item.id);
      if (remoteNewer) report.conflicts.push(item.id);
      // Parts no longer referenced by the value just uploaded are removed from the account.
      const keep = wanted.map((blobId) => blobDocId(item, blobId));
      const isKept = (/** @type {string} */ docId) =>
        keep.some((id) => docId === id || docId.startsWith(`${id}${BLOB_SEPARATOR}p`));
      for (const docId of remoteIndex.keys()) {
        if (docId.startsWith(`${item.id}${BLOB_SEPARATOR}`) && !isKept(docId)) {
          await remote.remove(docId).catch(() => null);
        }
      }
      return;
    }

    if (meta && meta.dirtySince && !dirty) meta.dirtySince = 0;
  }

  async function runSync() {
    /** @type {{ ok: boolean, pulled: string[], pushed: string[], conflicts: string[], errors: string[], error: string, at: number }} */
    const report = { ok: true, pulled: [], pushed: [], conflicts: [], errors: [], error: "", at: now() };
    await scanLocal();
    const listed = await remote.list().catch(() => null);
    if (!listed || !listed.ok) {
      return { ...report, ok: false, error: (listed && listed.error) || "No se pudo conectar con la cuenta." };
    }
    const remoteIndex = new Map((listed.docs || []).map((doc) => [doc.id, Number(doc.updatedAt || 0)]));
    for (const item of getItems()) {
      try {
        await reconcileItem(item, remoteIndex, report);
      } catch (err) {
        report.errors.push(`${item.label}: ${err instanceof Error && err.message ? err.message : "error"}`);
      }
    }
    await persistState();
    report.ok = report.errors.length === 0;
    if (!report.ok) report.error = report.errors[0];
    return report;
  }

  /** Reconciles every item with the account. Concurrent calls share one run. */
  function syncNow() {
    if (!running) {
      running = runSync()
        .catch((err) => ({
          ok: false,
          pulled: [],
          pushed: [],
          conflicts: [],
          errors: [],
          error: err && err.message ? err.message : "Error de sincronización.",
          at: now(),
        }))
        .finally(() => {
          running = null;
        });
    }
    return running;
  }

  return { scanLocal, syncNow };
}
