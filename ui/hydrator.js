/**
 * Bounded-concurrency background encounter hydrator (purely injectable & Node-testable).
 * Resolves IdUsuario + EstadoAtencion in batch via IdsCita, groups multi-visit patients
 * into a single HistorialAtencion call, and routes all mutations cleanly through store actions.
 */

/**
 * @param {{
 *   store: any,
 *   callBridge: (msg: any) => Promise<any>,
 *   clinical: any,
 *   RequestGate: any,
 *   encryptedVault?: any,
 *   getViewportAttentionIds?: () => number[],
 *   onRowUpdated?: (att: any, opts?: any) => void,
 *   onProgress?: (progress: { hydrated: number, total: number, pending: number, active: boolean }) => void,
 *   onSessionExpired?: (msg: string) => void,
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
  onSessionExpired = (_msg) => {},
  maxConcurrency = 3,
}) {
  const { state } = store;
  const { ACTIONS, ERROR_CODES } = clinical;
  const hydrateGate = new RequestGate();
  const hydratingAttIds = new Set();
  let activeToken = hydrateGate.next();
  let queue = [];
  let activeWorkers = 0;

  function getHydrationProgress() {
    const source = state.mode === "mine" ? state.myAttentions : state.patientAttentions;
    let total = 0;
    let hydrated = 0;
    for (const att of source) {
      if (!att || att.isScheduledOnly || !(att.id > 0) || att.flags?.esIntegracion || att.flags?.esVacuna) continue;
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

  function computePatientWindowRange(attentions) {
    const validTs = attentions.map((a) => a.fechaTs).filter((t) => t > 0);
    if (!validTs.length) return { fromDate: "", toDate: "" };
    const minDate = new Date(Math.min(...validTs));
    minDate.setDate(minDate.getDate() - 1);
    const maxDate = new Date(Math.max(...validTs));
    maxDate.setDate(maxDate.getDate() + 1);
    return {
      fromDate: clinical.formatRayenDateParam(minDate, false),
      toDate: clinical.formatRayenDateParam(maxDate, true),
    };
  }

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
            fromDate: job.fromDate,
            toDate: job.toDate,
            fechaRaw: job.repFechaRaw,
          });

          if (!hydrateGate.isCurrent(token)) break;

          if (!res || !res.ok) {
            if (res && res.code === ERROR_CODES.SESSION_EXPIRED) {
              onSessionExpired(res.error);
              break;
            }
            continue;
          }

          const resolvedUid = Number(res.idUsuario || job.idUsuario || 0);
          const returned = Array.isArray(res.attentions) ? res.attentions : [];
          const matchedIds = new Set();

          for (const rawItem of returned) {
            const itemId = Number(rawItem?.Id ?? rawItem?.id ?? 0);
            if (!(itemId > 0)) continue;
            const merged = store.applyFullAttention(itemId, rawItem, resolvedUid);
            if (!merged) continue;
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

  async function enqueueTargets(targets) {
    if (state.mode !== "mine" || !state.session?.loggedIn) return;
    const token = activeToken;
    if (!hydrateGate.isCurrent(token)) return;

    const eligible = targets.filter(
      (att) =>
        att &&
        att.id > 0 &&
        !att.docsHydrated &&
        !att.flags.esIntegracion &&
        !att.flags.esVacuna &&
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
          items: needBatch.map((a) => ({ attentionId: a.id, idCita: a.idCita })),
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
        } else if (batchRes && batchRes.code === ERROR_CODES.SESSION_EXPIRED) {
          for (const att of eligible) hydratingAttIds.delete(att.id);
          onSessionExpired(batchRes.error);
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

    const byPatient = new Map();
    for (const att of remoteTargets) {
      const key = att.idUsuario > 0 ? `U:${att.idUsuario}` : `A:${att.id}`;
      if (!byPatient.has(key)) byPatient.set(key, []);
      byPatient.get(key).push(att);
    }

    for (const group of byPatient.values()) {
      const rep = group[0];
      const win = computePatientWindowRange(group);
      queue.push({
        idUsuario: rep.idUsuario || 0,
        repAttId: rep.id,
        repIdCita: rep.idCita || 0,
        repFechaRaw: rep.fechaRaw || "",
        fromDate: win.fromDate,
        toDate: win.toDate,
        attIds: group.map((a) => a.id),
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
    const picked = [];
    const seen = new Set();

    const addIfEligible = (att) => {
      if (
        picked.length >= maxItems ||
        !att ||
        seen.has(att.id) ||
        att.docsHydrated ||
        att.flags.esIntegracion ||
        att.flags.esVacuna ||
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
        att &&
        att.id > 0 &&
        !att.docsHydrated &&
        !att.flags?.esIntegracion &&
        !att.flags?.esVacuna &&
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
