// @ts-check
/**
 * Encrypted personal store of Clinical Follow-up Tasks ("Pendientes Clínicos"),
 * local-first and two-way synced with the clinician's personal Firebase account.
 *
 * Security & zero-PHI contract:
 *  - Every task is sealed with AES-256-GCM bound to `(uid, docId)` before touching
 *    `chrome.storage.local` or Firestore (`users/<uid>/drafts/t<hash>`).
 *  - Zero PHI is stored in plaintext anywhere: both local storage and Firestore hold
 *    only opaque `t<40-hex>` document IDs, ciphertexts, and epoch timestamps.
 *  - Shares the existing `users/<uid>/drafts/` collection safely alongside pre-consultation
 *    drafts (`d*` prefix) by strictly scoping reads/writes/syncs to `t*` document IDs.
 *  - Immediately wipes decrypted in-memory state when the account locks, signs out, or
 *    the Eloísa clinician changes.
 */
import { hashValue } from "./account-crypto.js";
import {
  normalizeClinicalTask,
  sortClinicalTasks,
  summarizeClinicalTasks,
  matchesClinicalTaskPatient,
} from "../lib/clinical/clinical-tasks.js";

/** @import { Attention } from "../lib/clinical/types.js" */
/** @import { ClinicalTask, ClinicalTasksSummary } from "../lib/clinical/clinical-tasks.js" */

export const CLINICAL_TASKS_KEY = "eloisa_ap_clinical_tasks_v1";
export const CLINICAL_TASK_DOC_PREFIX = "t";
const INDEX_VERSION = 1;

/**
 * @typedef {{ p?: string, u: number, s?: number, x?: number }} LocalTaskEntry
 *   p sealed payload · u updated at · s remote copy matches · x deleted, remote delete pending
 * @typedef {{
 *   uid: string,
 *   cloudSync?: boolean,
 *   seal: (id: string, value: unknown) => Promise<string>,
 *   open: (id: string, payload: string) => Promise<unknown>,
 *   list: () => Promise<{ ok?: boolean, docs?: Array<{ id: string, updatedAt?: number }>, error?: string } | null | undefined>,
 *   get: (id: string) => Promise<{ ok?: boolean, found?: boolean, doc?: { payload: string, updatedAt?: number }, error?: string } | null | undefined>,
 *   put: (id: string, payload: string, updatedAt: number) => Promise<{ ok?: boolean, error?: string } | null | undefined>,
 *   remove: (id: string) => Promise<{ ok?: boolean, error?: string } | null | undefined>,
 * }} TasksVault
 *
 * @typedef {{
 *   ok: boolean,
 *   error: string,
 *   pushed: number,
 *   pulled: number,
 *   removed: number,
 * }} TasksSyncReport
 *
 * @param {{
 *   getVault: () => TasksVault | null,
 *   loadStoredValue: (key: string) => Promise<unknown>,
 *   saveStoredValue: (key: string, value: unknown) => unknown,
 *   now?: () => number,
 * }} deps
 */
export function createClinicalTasksStore({
  getVault,
  loadStoredValue,
  saveStoredValue,
  now = () => Date.now(),
}) {
  /** @type {Map<string, ClinicalTask>} decrypted tasks by docId */
  const cache = new Map();
  /** @type {Map<string, string>} task.id → docId */
  const byTaskId = new Map();
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let loadedUid = "";
  let syncing = false;
  let lastSyncAt = 0;
  let lastSyncError = "";
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();

  /**
   * Serializes local index reads/writes and Firebase sync passes.
   * @template T
   * @param {() => Promise<T> | T} task
   * @returns {Promise<T>}
   */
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
        // A broken listener must never halt the store.
      }
    }
  }

  function reindex() {
    byTaskId.clear();
    for (const [docId, task] of cache) {
      byTaskId.set(task.id, docId);
    }
  }

  async function readIndex() {
    const raw = /** @type {{ v?: unknown, users?: Record<string, Record<string, LocalTaskEntry>> } | null} */ (
      await Promise.resolve(loadStoredValue(CLINICAL_TASKS_KEY)).catch(() => null)
    );
    const users =
      raw && raw.v === INDEX_VERSION && raw.users && typeof raw.users === "object" ? raw.users : {};
    return {
      v: INDEX_VERSION,
      users: /** @type {Record<string, Record<string, LocalTaskEntry>>} */ ({ ...users }),
    };
  }

  /** @param {{ v: number, users: Record<string, Record<string, LocalTaskEntry>> }} index */
  async function writeIndex(index) {
    for (const uid of Object.keys(index.users)) {
      if (!Object.keys(index.users[uid]).length) delete index.users[uid];
    }
    await saveStoredValue(CLINICAL_TASKS_KEY, index);
  }

  /** @param {string} uid @param {string} taskId */
  const docIdFor = async (uid, taskId) =>
    `${CLINICAL_TASK_DOC_PREFIX}${(await hashValue(`${uid}|clinical-task|${taskId}`)).slice(0, 40)}`;

  function forget() {
    const hadData = Boolean(cache.size || loadedUid || lastSyncError);
    cache.clear();
    byTaskId.clear();
    loadedUid = "";
    syncing = false;
    lastSyncError = "";
    if (hadData) emit();
  }

  /** Must run inside the queue. */
  async function loadNow() {
    const vault = getVault();
    if (!vault) {
      if (cache.size || loadedUid) forget();
      return false;
    }
    const index = await readIndex();
    cache.clear();
    const docs = index.users[vault.uid] || {};
    for (const [docId, entry] of Object.entries(docs)) {
      if (!docId.startsWith(CLINICAL_TASK_DOC_PREFIX) || entry.x || !entry.p) continue;
      try {
        const opened = await vault.open(docId, entry.p);
        const task = normalizeClinicalTask(opened, now());
        if (task) cache.set(docId, task);
      } catch {
        // Sealed with another key: unreadable locally, left for reconciliation.
      }
    }
    loadedUid = vault.uid;
    reindex();
    emit();
    return true;
  }

  const load = () => enqueue(loadNow);
  const isAvailable = () => Boolean(getVault());
  const isLoaded = () => Boolean(loadedUid);

  /**
   * Lists decrypted clinical tasks sorted by urgency and due date.
   * @param {{ status?: "all" | "open" | "urgent" | "done", att?: Partial<Attention> | null }} [opts]
   * @returns {ClinicalTask[]}
   */
  function list({ status = "all", att = null } = {}) {
    if (!loadedUid) return [];
    const currentNow = now();
    let rows = sortClinicalTasks([...cache.values()], currentNow);
    if (att) {
      rows = rows.filter((task) => matchesClinicalTaskPatient(task, att));
    }
    if (status === "open") {
      return rows.filter((task) => task.status === "open");
    }
    if (status === "done") {
      return rows.filter((task) => task.status === "done");
    }
    if (status === "urgent") {
      const todayEnd = new Date(currentNow);
      todayEnd.setHours(23, 59, 59, 999);
      const limitTs = todayEnd.getTime();
      return rows.filter((task) => task.status === "open" && task.dueAt > 0 && task.dueAt <= limitTs);
    }
    return rows;
  }

  /** @param {Partial<Attention> | null | undefined} att */
  function listForPatient(att) {
    if (!att) return [];
    return list({ status: "all", att });
  }

  /** @returns {ClinicalTasksSummary} */
  function getSummary() {
    if (!loadedUid) {
      return { total: 0, openCount: 0, overdueCount: 0, todayCount: 0, urgentCount: 0, doneCount: 0 };
    }
    return summarizeClinicalTasks([...cache.values()], now());
  }

  /**
   * Creates or updates a clinical task, seals it with AES-256-GCM, saves locally,
   * and pushes immediately to Firebase when online.
   * @param {Partial<ClinicalTask>} input
   * @returns {Promise<{ ok: boolean, task: ClinicalTask | null, synced: boolean, error: string }>}
   */
  function save(input) {
    return enqueue(async () => {
      const vault = getVault();
      if (!vault) {
        return {
          ok: false,
          task: null,
          synced: false,
          error: "Desbloquea tu cuenta Firebase para guardar pendientes cifrados.",
        };
      }
      if (loadedUid !== vault.uid) await loadNow();

      const stamp = now();
      const existingDocId = input && input.id ? byTaskId.get(String(input.id)) || "" : "";
      const existing = existingDocId ? cache.get(existingDocId) || null : null;
      const merged = normalizeClinicalTask(
        {
          ...(existing || {}),
          ...(input || {}),
          createdAt: existing ? existing.createdAt : stamp,
          updatedAt: stamp,
        },
        stamp
      );
      if (!merged) {
        return { ok: false, task: null, synced: false, error: "Escribe una tarea clínica válida." };
      }

      const docId = existingDocId || (await docIdFor(vault.uid, merged.id));
      const payload = await vault.seal(docId, merged);
      const index = await readIndex();
      const docs = (index.users[vault.uid] = index.users[vault.uid] || {});
      docs[docId] = { p: payload, u: merged.updatedAt, s: 0 };
      cache.set(docId, merged);
      reindex();
      await writeIndex(index);
      emit();

      let synced = false;
      if (vault.cloudSync !== false) {
        const res = await vault.put(docId, payload, merged.updatedAt).catch(() => null);
        if (res && res.ok) {
          const latestIndex = await readIndex();
          const latestDocs = latestIndex.users[vault.uid];
          if (latestDocs && latestDocs[docId] && latestDocs[docId].u === merged.updatedAt && !latestDocs[docId].x) {
            latestDocs[docId].s = 1;
            await writeIndex(latestIndex);
          }
          synced = true;
          lastSyncAt = now();
          lastSyncError = "";
          emit();
        } else {
          lastSyncError = (res && res.error) || "Pendiente guardado local (sin conexión a Firebase).";
          emit();
        }
      }

      return { ok: true, task: merged, synced, error: "" };
    });
  }

  /**
   * Toggles a task between `open` and `done`.
   * @param {string} taskId
   */
  function toggleDone(taskId) {
    const docId = byTaskId.get(String(taskId || ""));
    const existing = docId ? cache.get(docId) : null;
    if (!existing) {
      return Promise.resolve({
        ok: false,
        task: null,
        synced: false,
        error: "Pendiente no encontrado.",
      });
    }
    const stamp = now();
    const nextStatus = existing.status === "done" ? "open" : "done";
    return save({
      ...existing,
      status: nextStatus,
      doneAt: nextStatus === "done" ? stamp : 0,
      updatedAt: stamp,
    });
  }

  /**
   * Removes a task locally and propagates deletion to Firebase (tombstone until confirmed).
   * @param {string} taskId
   * @returns {Promise<{ ok: boolean, error: string }>}
   */
  function remove(taskId) {
    return enqueue(async () => {
      const vault = getVault();
      if (!vault) return { ok: false, error: "La cuenta no está desbloqueada." };
      if (loadedUid !== vault.uid) await loadNow();
      const docId = byTaskId.get(String(taskId || ""));
      if (!docId) return { ok: false, error: "Pendiente no encontrado." };

      const stamp = now();
      const index = await readIndex();
      const docs = (index.users[vault.uid] = index.users[vault.uid] || {});
      cache.delete(docId);
      reindex();

      const remoteRes =
        vault.cloudSync !== false ? await vault.remove(docId).catch(() => null) : { ok: true };
      if (remoteRes && remoteRes.ok) {
        delete docs[docId];
        lastSyncAt = now();
        lastSyncError = "";
      } else {
        // Keep opaque tombstone so the next sync removes the remote copy too.
        docs[docId] = { u: stamp, x: 1 };
        lastSyncError = (remoteRes && remoteRes.error) || "Eliminado local (sincronización pendiente).";
      }
      await writeIndex(index);
      emit();
      return { ok: true, error: "" };
    });
  }

  const hasPending = async () => {
    const vault = getVault();
    if (!vault || vault.cloudSync === false) return false;
    const docs = (await readIndex()).users[vault.uid] || {};
    return Object.entries(docs).some(
      ([docId, entry]) => docId.startsWith(CLINICAL_TASK_DOC_PREFIX) && Boolean(entry.x || !entry.s)
    );
  };

  /**
   * Two-way LWW reconciliation with `users/<uid>/drafts/` strictly scoped to `t*` docs.
   * @returns {Promise<TasksSyncReport>}
   */
  function sync() {
    return enqueue(async () => {
      const vault = getVault();
      if (!vault) {
        return {
          ok: false,
          error: "La cuenta no está desbloqueada.",
          pushed: 0,
          pulled: 0,
          removed: 0,
        };
      }
      if (loadedUid !== vault.uid) await loadNow();
      if (vault.cloudSync === false) {
        return { ok: true, error: "", pushed: 0, pulled: 0, removed: 0 };
      }

      syncing = true;
      emit();
      try {
        const listed = await vault.list();
        if (!listed || !listed.ok) {
          const errMsg = (listed && listed.error) || "No se pudo conectar con Firebase.";
          lastSyncError = errMsg;
          return { ok: false, error: errMsg, pushed: 0, pulled: 0, removed: 0 };
        }

        /** @type {Map<string, number>} */
        const remote = new Map(
          (listed.docs || [])
            .filter((doc) => String(doc?.id || "").startsWith(CLINICAL_TASK_DOC_PREFIX))
            .map((doc) => [doc.id, Number(doc.updatedAt || 0)])
        );

        const index = await readIndex();
        const docs = (index.users[vault.uid] = index.users[vault.uid] || {});
        let pushed = 0;
        let pulled = 0;
        let removed = 0;

        // 1. Replay pending local deletions to Firebase.
        for (const [docId, entry] of Object.entries(docs)) {
          if (!docId.startsWith(CLINICAL_TASK_DOC_PREFIX) || !entry.x) continue;
          if (remote.has(docId)) {
            const res = await vault.remove(docId);
            if (!res || !res.ok) continue;
            remote.delete(docId);
          }
          delete docs[docId];
        }

        // 2. Pull newer encrypted tasks from Firebase.
        for (const [docId, remoteUpdatedAt] of remote) {
          const local = docs[docId];
          if (local && local.u >= remoteUpdatedAt) continue;
          const got = await vault.get(docId);
          if (!got || !got.ok || !got.found || !got.doc) continue;
          /** @type {ClinicalTask | null} */
          let task = null;
          try {
            task = normalizeClinicalTask(await vault.open(docId, got.doc.payload), now());
          } catch {
            task = null;
          }
          if (!task) continue;
          docs[docId] = {
            p: got.doc.payload,
            u: Number(got.doc.updatedAt || remoteUpdatedAt || task.updatedAt),
            s: 1,
          };
          cache.set(docId, task);
          pulled += 1;
        }

        // 3. Push unsynced local tasks or drop tasks removed from another device.
        for (const [docId, entry] of Object.entries(docs)) {
          if (!docId.startsWith(CLINICAL_TASK_DOC_PREFIX) || entry.x || !entry.p) continue;
          if (!remote.has(docId) && entry.s) {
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
        lastSyncAt = now();
        lastSyncError = "";
        return { ok: true, error: "", pushed, pulled, removed };
      } finally {
        syncing = false;
        emit();
      }
    });
  }

  return {
    load,
    forget,
    isAvailable,
    isLoaded,
    list,
    listForPatient,
    getSummary,
    save,
    toggleDone,
    remove,
    sync,
    hasPending,
    getSyncStatus: () => ({ syncing, lastSyncAt, lastSyncError }),
    count: () => cache.size,
    subscribe: (/** @type {() => void} */ listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
