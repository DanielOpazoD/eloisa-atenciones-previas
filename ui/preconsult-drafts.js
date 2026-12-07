// @ts-check
/**
 * Encrypted store of pre-consultation drafts, local-first and synced.
 *
 * A draft is clinical text about a patient, so it is only ever written sealed with
 * the account key (AES-256-GCM, bound to the user and the document id): the same
 * ciphertext is kept on this computer and in the account's `drafts` collection.
 * Without an unlocked account nothing can be saved or read.
 *
 * Kept in clear next to each ciphertext: an opaque document id (a hash), the last
 * change time and the appointment date, which is what lets the safety deletion run
 * even while the account is locked.
 */
import { hashValue } from "./account-crypto.js";

export const PRECONSULT_DRAFTS_KEY = "eloisa_ap_preconsult_drafts_v1";
const INDEX_VERSION = 1;

/**
 * @typedef {{ p?: string, u: number, a: number, s?: number, x?: number }} LocalEntry
 *   p sealed payload · u updated at · a appointment date · s remote copy matches · x deleted, remote delete pending
 *
 * @param {{
 *   getVault: () => (null | {
 *     uid: string,
 *     cloudSync?: boolean,
 *     seal: (id: string, value: any) => Promise<string>,
 *     open: (id: string, payload: string) => Promise<any>,
 *     list: () => Promise<any>,
 *     get: (id: string) => Promise<any>,
 *     put: (id: string, payload: string, updatedAt: number) => Promise<any>,
 *     remove: (id: string) => Promise<any>,
 *   }),
 *   loadStoredValue: (key: string) => Promise<any>,
 *   saveStoredValue: (key: string, value: any) => any,
 *   clinical: any,
 *   now?: () => number,
 * }} deps
 */
export function createPreconsultDrafts({ getVault, loadStoredValue, saveStoredValue, clinical, now = () => Date.now() }) {
  /** @type {Map<string, any>} decrypted drafts by document id */
  const cache = new Map();
  /** @type {Map<string, string>} appointment key → document id */
  const byKey = new Map();
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let loadedUid = "";
  /** @type {Promise<any>} */
  let queue = Promise.resolve();

  /** Local index writes and syncs run one at a time. */
  function enqueue(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  function emit() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // A broken listener must not stop the store
      }
    }
  }

  function reindex() {
    byKey.clear();
    for (const [docId, draft] of cache) {
      for (const key of draft.keys) byKey.set(key, docId);
    }
  }

  async function readIndex() {
    const raw = await Promise.resolve(loadStoredValue(PRECONSULT_DRAFTS_KEY)).catch(() => null);
    const users = raw && raw.v === INDEX_VERSION && raw.users && typeof raw.users === "object" ? raw.users : {};
    return { v: INDEX_VERSION, users: /** @type {Record<string, Record<string, LocalEntry>>} */ ({ ...users }) };
  }

  /** @param {{ v: number, users: Record<string, Record<string, LocalEntry>> }} index */
  async function writeIndex(index) {
    for (const uid of Object.keys(index.users)) {
      if (!Object.keys(index.users[uid]).length) delete index.users[uid];
    }
    await saveStoredValue(PRECONSULT_DRAFTS_KEY, index);
  }

  /** @param {string} uid @param {string} key */
  const docIdFor = async (uid, key) => `d${(await hashValue(`${uid}|preconsult|${key}`)).slice(0, 40)}`;

  /**
   * Safety deletion that needs no key: every stored draft whose appointment date
   * is past the limit goes, for any account that used this computer.
   * @param {{ v: number, users: Record<string, Record<string, LocalEntry>> }} index
   */
  function dropExpired(index) {
    let changed = false;
    for (const docs of Object.values(index.users)) {
      for (const [docId, entry] of Object.entries(docs)) {
        if (entry.x || !clinical.isPreconsultDraftExpired({ appointmentTs: entry.a }, now())) continue;
        // Leave a marker so the account copy is deleted at the next sync.
        docs[docId] = { u: entry.u, a: entry.a, x: 1 };
        cache.delete(docId);
        changed = true;
      }
    }
    return changed;
  }

  function forget() {
    cache.clear();
    byKey.clear();
    loadedUid = "";
    emit();
  }

  /** Must run inside the queue. */
  async function loadNow() {
    const vault = getVault();
    const index = await readIndex();
    const swept = dropExpired(index);
    if (!vault) {
      if (swept) await writeIndex(index);
      if (cache.size || loadedUid) forget();
      return false;
    }
    cache.clear();
    const docs = index.users[vault.uid] || {};
    for (const [docId, entry] of Object.entries(docs)) {
      if (entry.x || !entry.p) continue;
      try {
        const draft = clinical.normalizePreconsultDraft(await vault.open(docId, entry.p));
        if (draft) cache.set(docId, draft);
      } catch {
        // Sealed with another key (passphrase changed): unreadable, left for the sync to settle.
      }
    }
    loadedUid = vault.uid;
    reindex();
    if (swept) await writeIndex(index);
    emit();
    return true;
  }

  /** Decrypts this account's drafts into memory. Safe to call again. */
  const load = () => enqueue(loadNow);

  const isAvailable = () => Boolean(getVault());

  /** @param {any} att */
  function find(att) {
    if (!loadedUid) return null;
    const idCita = Number(att?.idCita || 0);
    for (const key of clinical.getAppointmentKeys(att)) {
      const draft = cache.get(byKey.get(key) || "");
      // Patient + day is a fallback: it never matches a different appointment of that day.
      if (draft && !(idCita > 0 && draft.idCita > 0 && draft.idCita !== idCita)) return draft;
    }
    return null;
  }

  /** @param {any} att @returns {"none" | "ready" | "outdated"} */
  const stateFor = (att) => clinical.getPreconsultDraftState(find(att));

  /** @param {any} draft */
  function save(draft) {
    return enqueue(async () => {
      const vault = getVault();
      const clean = clinical.normalizePreconsultDraft(draft);
      if (!vault || !clean) return { ok: false, error: "Desbloquea tu cuenta para guardar el molde." };
      if (loadedUid !== vault.uid) await loadNow();
      const docId = byKey.get(clean.key) || (await docIdFor(vault.uid, clean.key));
      const stamped = { ...clean, updatedAt: Math.max(now(), Number(cache.get(docId)?.updatedAt || 0) + 1) };
      const payload = await vault.seal(docId, stamped);
      const index = await readIndex();
      const docs = (index.users[vault.uid] = index.users[vault.uid] || {});
      docs[docId] = { p: payload, u: stamped.updatedAt, a: stamped.appointmentTs, s: 0 };
      await writeIndex(index);
      cache.set(docId, stamped);
      loadedUid = vault.uid;
      reindex();
      emit();
      return { ok: true, error: "", draft: stamped };
    });
  }

  /** @param {string[]} docIds */
  async function removeDocs(docIds) {
    if (!docIds.length) return 0;
    const index = await readIndex();
    const docs = index.users[loadedUid] || {};
    for (const docId of docIds) {
      const entry = docs[docId];
      if (entry) docs[docId] = { u: now(), a: entry.a, x: 1 };
      cache.delete(docId);
    }
    await writeIndex(index);
    reindex();
    emit();
    return docIds.length;
  }

  /** @param {any} att */
  function remove(att) {
    return enqueue(async () => {
      const draft = find(att);
      const docId = draft ? byKey.get(draft.key) : "";
      return docId ? removeDocs([docId]) : 0;
    });
  }

  /** @param {any} att @param {string[]} reasons */
  async function markOutdated(att, reasons) {
    const draft = find(att);
    if (!draft || !reasons.length || draft.outdated) return false;
    const res = await save({ ...draft, outdated: { since: now(), reasons } });
    return Boolean(res.ok);
  }

  /**
   * Lifecycle: a draft goes when its appointment was attended and closed, and in
   * any case once the safety limit after the appointment date has passed.
   * @param {{ attentions?: any[] }} [input]
   * @returns {Promise<number>} drafts deleted
   */
  function sweep({ attentions = [] } = {}) {
    return enqueue(async () => {
      if (!loadedUid || !cache.size) return 0;
      const doomed = new Set();
      for (const [docId, draft] of cache) {
        if (clinical.isPreconsultDraftExpired(draft, now())) doomed.add(docId);
      }
      for (const att of attentions) {
        if (!clinical.isAttentionCompleted(att)) continue;
        const draft = find(att);
        const docId = draft ? byKey.get(draft.key) : "";
        if (docId) doomed.add(docId);
      }
      return removeDocs([...doomed]);
    });
  }

  const hasPending = async () => {
    const vault = getVault();
    if (!vault || vault.cloudSync === false) return false;
    const docs = (await readIndex()).users[vault.uid] || {};
    return Object.values(docs).some((entry) => entry.x || !entry.s);
  };

  /** Two-way pass with the account: last write wins per draft, deletions travel too. */
  function sync() {
    return enqueue(async () => {
      const vault = getVault();
      if (!vault) return { ok: false, error: "La cuenta no está desbloqueada.", pushed: 0, pulled: 0, removed: 0 };
      if (loadedUid !== vault.uid) await loadNow();
      if (vault.cloudSync === false) {
        return { ok: true, error: "", pushed: 0, pulled: 0, removed: 0, localOnly: true };
      }
      const listed = await vault.list();
      if (!listed || !listed.ok) {
        return { ok: false, error: (listed && listed.error) || "No se pudo conectar con Firebase.", pushed: 0, pulled: 0, removed: 0 };
      }
      /** @type {Map<string, number>} */
      const remote = new Map((listed.docs || []).map((doc) => [doc.id, Number(doc.updatedAt || 0)]));
      const index = await readIndex();
      dropExpired(index);
      const docs = (index.users[vault.uid] = index.users[vault.uid] || {});
      let pushed = 0;
      let pulled = 0;
      let removed = 0;

      for (const [docId, entry] of Object.entries(docs)) {
        if (!entry.x) continue;
        if (remote.has(docId)) {
          const res = await vault.remove(docId);
          if (!res || !res.ok) continue;
          remote.delete(docId);
        }
        delete docs[docId];
      }

      for (const [docId, remoteUpdatedAt] of remote) {
        const local = docs[docId];
        if (local && local.u >= remoteUpdatedAt) continue;
        const got = await vault.get(docId);
        if (!got || !got.ok || !got.found) continue;
        /** @type {any} */
        let draft = null;
        try {
          draft = clinical.normalizePreconsultDraft(await vault.open(docId, got.doc.payload));
        } catch {
          draft = null;
        }
        if (!draft) continue;
        if (clinical.isPreconsultDraftExpired(draft, now())) {
          const res = await vault.remove(docId);
          if (res && res.ok) {
            delete docs[docId];
            cache.delete(docId);
            removed += 1;
          }
          continue;
        }
        docs[docId] = { p: got.doc.payload, u: Number(got.doc.updatedAt || remoteUpdatedAt), a: draft.appointmentTs, s: 1 };
        cache.set(docId, draft);
        pulled += 1;
      }

      for (const [docId, entry] of Object.entries(docs)) {
        if (entry.x || !entry.p) continue;
        if (!remote.has(docId) && entry.s) {
          // It was on the account and is gone: deleted from another computer.
          delete docs[docId];
          cache.delete(docId);
          removed += 1;
          continue;
        }
        if (entry.s) continue;
        const res = await vault.put(docId, entry.p, entry.u);
        if (res && res.ok) {
          entry.s = 1;
          pushed += 1;
        }
      }

      await writeIndex(index);
      reindex();
      if (pulled || removed) emit();
      return { ok: true, error: "", pushed, pulled, removed };
    });
  }

  return {
    load,
    forget,
    isAvailable,
    isLoaded: () => Boolean(loadedUid),
    find,
    stateFor,
    save,
    remove,
    markOutdated,
    sweep,
    sync,
    hasPending,
    count: () => cache.size,
    subscribe: (/** @type {() => void} */ listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
