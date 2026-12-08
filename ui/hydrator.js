/**
 * Bounded-concurrency background encounter hydrator (purely injectable & Node-testable).
 * Resolves IdUsuario + EstadoAtencion in batch via IdsCita, groups multi-visit patients
 * into a single HistorialAtencion call, and routes all mutations cleanly through store actions.
 */

/**
 * @import { StoreAttention, RequestGateCtor, ClinicalDomainApi } from "./store-reconcilers.js"
 * @typedef {ReturnType<typeof import("./store.js").createStore>} HydratorStore
 * @typedef {ReturnType<typeof import("./encrypted-vault.js").createEncryptedVault>} HydratorVault
 * @typedef {{
 *   ok?: boolean,
 *   code?: string,
 *   error?: string,
 *   idUsuario?: number,
 *   attentions?: Array<Record<string, unknown>>,
 *   openFallbacks?: Array<{
 *     idCita?: number,
 *     fullAttention?: Record<string, unknown> | null,
 *     detail?: Record<string, unknown> | null,
 *   }>,
 *   byAttentionId?: Record<number, number>,
 *   byCitaId?: Record<number, number>,
 *   estadoByAttentionId?: Record<number, number>,
 *   estadoByCitaId?: Record<number, number>,
 * }} HydratorBridgeResponse
 */

/**
 * @param {{
 *   store: HydratorStore,
 *   callBridge: (msg: Record<string, unknown>) => Promise<HydratorBridgeResponse | null | undefined>,
 *   clinical: ClinicalDomainApi,
 *   RequestGate: RequestGateCtor,
 *   encryptedVault?: HydratorVault | null,
 *   getViewportAttentionIds?: () => number[],
 *   onRowUpdated?: (att: StoreAttention, opts?: { indicatorsOnly?: boolean }) => void,
 *   onProgress?: (progress: { hydrated: number, total: number, pending: number, active: boolean }) => void,
 *   onSessionLost?: (msg?: string) => void,
 *   maxConcurrency?: number,
 * }} opts
 */
export function createHydrator({
  store,
  callBridge,
  clinical,
  RequestGate,
  encryptedVault = null,
  getViewportAttentionIds = () => [],
  onRowUpdated = (_att, _opts) => {},
  onProgress = (_progress) => {},
  onSessionLost = (_msg) => {},
  maxConcurrency = 3,
}) {
  const { state } = store;
  const { ACTIONS } = clinical;
  const hydrateGate = new RequestGate();
  /** @type {Set<number>} */
  const hydratingAttIds = new Set();
  let activeToken = hydrateGate.next();
  /** @type {Array<{ idUsuario: number, repAttId: number, repIdCita: number, repRutRaw: string, repFechaRaw: string, fromDate: string, toDate: string, attIds: number[], includeOpenByCita: boolean, scheduledCitaIds: number[] }>} */
  let queue = [];
  let activeWorkers = 0;

  /** @param {StoreAttention | null | undefined} att */
  const isHydratableScheduledOpen = (att) =>
    typeof clinical.isHydratableScheduledOpen === "function" &&
    clinical.isHydratableScheduledOpen(att);

  /** @param {StoreAttention | null | undefined} att */
  const canHydrateRecord = (att) =>
    Boolean(
      att &&
        (att.id > 0 || isHydratableScheduledOpen(att)) &&
        !att.flags?.esIntegracion &&
        !att.flags?.esVacuna
    );

  function getHydrationProgress() {
    const source = state.mode === "mine" ? state.myAttentions : state.patientAttentions;
    let total = 0;
    let hydrated = 0;
    for (const att of source) {
      if (!canHydrateRecord(att)) continue;
      total += 1;
      if (att.docsHydrated) hydrated += 1;
    }
    return {
      hydrated,
      total,
      pending: Math.max(0, total - hydrated),
      active: activeWorkers > 0 || queue.length > 0 || hydratingAttIds.size > 0,
    };
  }

  function notifyProgress() {
    onProgress(getHydrationProgress());
  }

  function cancel() {
    activeToken = hydrateGate.next();
    queue = [];
    hydratingAttIds.clear();
    notifyProgress();
  }

  /** @param {StoreAttention[]} attentions */
  function computePatientWindowRange(attentions) {
    const validTs = attentions.map((a) => a.fechaTs).filter((t) => t > 0);
    if (!validTs.length) return { fromDate: "", toDate: "" };
    const minDate = new Date(Math.min(...validTs));
    minDate.setDate(minDate.getDate() - 1);
    const maxDate = new Date(Math.max(...validTs));
    if (attentions.some(isHydratableScheduledOpen)) {
      const todayEnd = new Date();
      todayEnd.setDate(todayEnd.getDate() + 1);
      const lateBound = new Date(maxDate.getTime());
      lateBound.setDate(lateBound.getDate() + (clinical.LATE_SAVED_ATTENTION_DAYS || 14));
      const targetMax = todayEnd.getTime() < lateBound.getTime() ? todayEnd : lateBound;
      if (targetMax.getTime() > maxDate.getTime()) {
        maxDate.setTime(targetMax.getTime());
      } else {
        maxDate.setDate(maxDate.getDate() + 1);
      }
    } else {
      maxDate.setDate(maxDate.getDate() + 1);
    }
    return {
      fromDate: clinical.formatRayenDateParam(minDate, false),
      toDate: clinical.formatRayenDateParam(maxDate, true),
    };
  }

  /** @param {number} token */
  async function runWorker(token) {
    activeWorkers += 1;
    try {
      while (
        queue.length > 0 &&
        hydrateGate.isCurrent(token) &&
        state.mode === "mine" &&
        state.session?.loggedIn
      ) {
        const job = queue.shift();
        if (!job || !job.attIds.length) continue;

        try {
          const res = await callBridge({
            action: ACTIONS.HYDRATE_PATIENT_ATTENTIONS,
            idUsuario: job.idUsuario || 0,
            attentionId: job.repAttId,
            idCita: job.repIdCita,
            rutRaw: job.repRutRaw || "",
            fromDate: job.fromDate,
            toDate: job.toDate,
            fechaRaw: job.repFechaRaw,
            ...(job.includeOpenByCita
              ? { includeOpenByCita: true, scheduledCitaIds: job.scheduledCitaIds }
              : {}),
          });

          if (!hydrateGate.isCurrent(token)) break;

          if (!res || !res.ok) {
            if (clinical.isSessionLost(res)) {
              onSessionLost(res?.error);
              break;
            }
            continue;
          }

          const resolvedUid = Number(res.idUsuario || job.idUsuario || 0);
          const returned = Array.isArray(res.attentions) ? res.attentions : [];
          const openFallbacks = Array.isArray(res.openFallbacks) ? res.openFallbacks : [];
          /** @type {Set<number>} */
          const matchedIds = new Set();

          for (const rawItem of returned) {
            const itemId = Number(rawItem?.Id ?? rawItem?.id ?? 0);
            if (!(itemId > 0)) continue;
            const merged = store.applyFullAttention(itemId, rawItem, resolvedUid);
            if (merged) {
              matchedIds.add(itemId);
              onRowUpdated(merged);
              if (encryptedVault && state.session?.loggedIn) {
                encryptedVault
                  .putClosedEncounter(state.session, merged, {
                    fullAttention: rawItem,
                    idUsuario: resolvedUid || merged.idUsuario || 0,
                  })
                  .catch(() => {});
              }
              continue;
            }

            // Promote a scheduled-only Iniciado appointment matched by this open record
            const schedId = job.attIds.find((id) => {
              if (matchedIds.has(id) || id > 0) return false;
              const sched = store.findAttentionById(id);
              return (
                sched &&
                clinical.matchesScheduledOpenRecord(sched, rawItem, state.session?.fnpId)
              );
            });
            if (schedId != null) {
              const promoted = store.promoteScheduledAttention(schedId, rawItem, resolvedUid);
              if (promoted) {
                matchedIds.add(schedId);
                onRowUpdated(promoted);
              }
            }
          }

          for (const fb of openFallbacks) {
            const fbCita = Number(fb?.idCita || fb?.fullAttention?.IdCita || 0);
            const schedId = job.attIds.find((id) => {
              if (matchedIds.has(id) || id > 0) return false;
              const sched = store.findAttentionById(id);
              return sched && fbCita > 0 && Number(sched.idCita) === fbCita;
            });
            if (schedId != null && fb?.fullAttention) {
              const promoted = store.promoteScheduledAttention(
                schedId,
                fb.fullAttention,
                resolvedUid,
                fb.detail || null
              );
              if (promoted) {
                matchedIds.add(schedId);
                onRowUpdated(promoted);
              }
            }
          }

          for (const id of job.attIds) {
            if (matchedIds.has(id)) continue;
            const updated = store.markDocsHydrated(id, resolvedUid);
            if (updated) onRowUpdated(updated, { indicatorsOnly: false });
          }
        } catch {
          // Non-critical background enrichment
        } finally {
          for (const id of job.attIds) {
            hydratingAttIds.delete(id);
          }
          notifyProgress();
        }
      }
    } finally {
      activeWorkers -= 1;
      notifyProgress();
    }
  }

  /** @param {StoreAttention[]} targets */
  async function enqueueTargets(targets) {
    if (state.mode !== "mine" || !state.session?.loggedIn) return;
    const token = activeToken;
    if (!hydrateGate.isCurrent(token)) return;

    const eligible = targets.filter(
      (att) =>
        canHydrateRecord(att) &&
        !att.docsHydrated &&
        !hydratingAttIds.has(att.id)
    );
    if (!eligible.length) return;

    for (const att of eligible) {
      hydratingAttIds.add(att.id);
    }
    notifyProgress();

    const needBatch = eligible.filter(
      (a) => a.idCita > 0 && (!(a.idUsuario > 0) || !(a.estadoAtencion > 0))
    );
    if (needBatch.length > 0) {
      try {
        const batchRes = await callBridge({
          action: ACTIONS.BATCH_RESOLVE_USER_IDS,
          items: needBatch.map((a) => ({ attentionId: a.id > 0 ? a.id : 0, idCita: a.idCita })),
        });
        if (!hydrateGate.isCurrent(token)) {
          for (const att of eligible) hydratingAttIds.delete(att.id);
          return;
        }
        if (batchRes && batchRes.ok) {
          const byAtt = batchRes.byAttentionId || {};
          const byCita = batchRes.byCitaId || {};
          const estByAtt = batchRes.estadoByAttentionId || {};
          const estByCita = batchRes.estadoByCitaId || {};
          for (const att of eligible) {
            const uid = Number(byAtt[att.id] || byCita[att.idCita] || 0);
            const estado = Number(estByAtt[att.id] || estByCita[att.idCita] || 0);
            if (uid > 0 || estado > 0) {
              const { updated, visualChanged } = store.patchAttentionMeta(att.id, {
                idUsuario: uid,
                estadoAtencion: estado,
              });
              if (updated && visualChanged) {
                onRowUpdated(updated);
              }
            }
          }
        } else if (clinical.isSessionLost(batchRes)) {
          for (const att of eligible) hydratingAttIds.delete(att.id);
          onSessionLost(batchRes?.error);
          return;
        }
      } catch {
        // Fallback: individual resolution inside HYDRATE_PATIENT_ATTENTIONS
      }
    }

    if (!hydrateGate.isCurrent(token)) {
      for (const att of eligible) hydratingAttIds.delete(att.id);
      return;
    }

    // Read fresh immutable records from store after batch patch
    const freshEligible = eligible
      .map((a) => store.findAttentionById(a.id) || a)
      .filter((a) => !a.docsHydrated);

    // Satisfy proven closed encounters from local AES-GCM vault before queuing HTTP calls
    let remoteTargets = freshEligible;
    if (encryptedVault && state.session?.loggedIn && freshEligible.length > 0) {
      const vaultHits = await Promise.all(
        freshEligible.map((att) =>
          encryptedVault.getClosedEncounter(state.session, att).catch(() => null)
        )
      );
      if (!hydrateGate.isCurrent(token)) {
        for (const att of eligible) hydratingAttIds.delete(att.id);
        return;
      }

      remoteTargets = [];
      let restoredAny = false;
      for (let i = 0; i < freshEligible.length; i += 1) {
        const att = freshEligible[i];
        const hit = vaultHits[i];
        if (hit && hit.fullAttention) {
          const merged = hit.detail
            ? store.applyDetailResponse(att.id, {
                detail: hit.detail,
                fullAttention: hit.fullAttention,
                idUsuario: hit.idUsuario || att.idUsuario || 0,
              })
            : store.applyFullAttention(
                att.id,
                hit.fullAttention,
                hit.idUsuario || att.idUsuario || 0
              );
          hydratingAttIds.delete(att.id);
          if (merged) {
            restoredAny = true;
            onRowUpdated(merged);
          }
        } else {
          remoteTargets.push(att);
        }
      }
      if (restoredAny) notifyProgress();
      if (!remoteTargets.length) return;
    }

    /** @type {Map<string, StoreAttention[]>} */
    const byPatient = new Map();
    for (const att of remoteTargets) {
      const key = att.idUsuario > 0 ? `U:${att.idUsuario}` : `A:${att.id}`;
      let bucket = byPatient.get(key);
      if (!bucket) {
        bucket = [];
        byPatient.set(key, bucket);
      }
      bucket.push(att);
    }

    for (const group of byPatient.values()) {
      const rep = group[0];
      const win = computePatientWindowRange(group);
      const scheduledOpenCitaIds = group
        .filter(isHydratableScheduledOpen)
        .map((a) => Number(a.idCita || 0))
        .filter((n) => n > 0);
      queue.push({
        idUsuario: rep.idUsuario || 0,
        repAttId: rep.id > 0 ? rep.id : 0,
        repIdCita: rep.idCita || 0,
        repRutRaw: rep.rutRaw || "",
        repFechaRaw: rep.fechaRaw || "",
        fromDate: win.fromDate,
        toDate: win.toDate,
        attIds: group.map((a) => a.id),
        includeOpenByCita: group.some(isHydratableScheduledOpen),
        scheduledCitaIds: scheduledOpenCitaIds,
      });
    }

    const workersToSpawn = Math.min(maxConcurrency - activeWorkers, queue.length);
    const workerPromises = [];
    for (let i = 0; i < workersToSpawn; i += 1) {
      workerPromises.push(runWorker(token));
    }
    await Promise.all(workerPromises);
  }

  function hydrateVisible(maxItems = 25) {
    if (state.mode !== "mine" || !state.session?.loggedIn) return Promise.resolve();
    const visible = store.getVisibleAttentions();
    if (!visible.length) return Promise.resolve();

    const nearViewportIds = getViewportAttentionIds();
    /** @type {StoreAttention[]} */
    const picked = [];
    /** @type {Set<number>} */
    const seen = new Set();

    /** @param {StoreAttention | null | undefined} att */
    const addIfEligible = (att) => {
      if (
        !att ||
        picked.length >= maxItems ||
        !canHydrateRecord(att) ||
        seen.has(att.id) ||
        att.docsHydrated ||
        hydratingAttIds.has(att.id)
      ) {
        return;
      }
      seen.add(att.id);
      picked.push(att);
    };

    for (const id of nearViewportIds) {
      addIfEligible(store.findAttentionById(id));
    }
    for (const att of visible) {
      addIfEligible(att);
      if (picked.length >= maxItems) break;
    }

    if (!picked.length) return Promise.resolve();
    return enqueueTargets(picked);
  }

  function hydrateAllRemaining() {
    if (state.mode !== "mine" || !state.session?.loggedIn) return Promise.resolve();
    const remaining = state.myAttentions.filter(
      (att) =>
        canHydrateRecord(att) &&
        !att.docsHydrated &&
        !hydratingAttIds.has(att.id)
    );
    if (!remaining.length) {
      notifyProgress();
      return Promise.resolve();
    }
    return enqueueTargets(remaining);
  }

  return {
    cancel,
    hydrateVisible,
    hydrateAllRemaining,
    enqueueTargets,
    getHydrationProgress,
    getStats: () => ({ activeWorkers, queueLength: queue.length, inFlight: hydratingAttIds.size }),
  };
}
