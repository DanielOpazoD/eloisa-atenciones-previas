/**
 * Single-encounter hydration, scheduled-row promotion, detail response, and saved-anamnesis
 * actions extracted from `ui/store.js`.
 *
 * Strictly zero direct `state.*` mutations — all writes flow through injected store commit
 * primitives so `ui/store.js` remains the sole reactive state writer. Zero explicit `any`.
 */

/**
 * @import { StoreAttention, ClinicalDomainApi } from "./store-reconcilers.js"
 */

/**
 * Builds the 7 per-encounter record actions bound to `ui/store.js` commit primitives.
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   findAttentionById: (id: number | null | undefined) => StoreAttention | null,
 *   findAttentionByIdOrCita: (attId: number | null, idCita: number) => StoreAttention | null,
 *   replaceAttention: (updated: StoreAttention | null | undefined) => void,
 *   cacheFullAttention: (attId: number, fullAttention: unknown, idUsuario: number) => void,
 *   cacheDetail: (attId: number, detail: unknown, idUsuario: number) => void,
 *   commitPromotedAttention: (opts: {
 *     syntheticId: number,
 *     promoted: StoreAttention,
 *     onDuplicateReal: () => StoreAttention | null,
 *   }) => StoreAttention,
 *   commitSavedAnamnesis: (opts: {
 *     oldId: number,
 *     idCita: number,
 *     updated: StoreAttention,
 *   }) => void,
 * }} deps
 */
export function createStoreAttentionActions({
  clinical,
  findAttentionById,
  findAttentionByIdOrCita,
  replaceAttention,
  cacheFullAttention,
  cacheDetail,
  commitPromotedAttention,
  commitSavedAnamnesis,
}) {
  /**
   * Immutably updates resolved userId and/or open-attention state for an encounter.
   * @param {number} attId
   * @param {{ idUsuario?: number, estadoAtencion?: number }} [meta]
   */
  function patchAttentionMeta(attId, meta = {}) {
    const existing = findAttentionById(attId);
    if (!existing) return { updated: null, visualChanged: false };
    const { updated, changed, visualChanged } = clinical.withAttentionMeta(existing, meta);
    if (changed) replaceAttention(updated);
    return { updated, visualChanged };
  }

  /**
   * Immutably hydrates an encounter with a full per-patient HistorialAtencion record.
   * @param {number} attId
   * @param {unknown} rawFull
   * @param {number} [resolvedUid]
   */
  function applyFullAttention(attId, rawFull, resolvedUid = 0) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    const uid = resolvedUid > 0 ? resolvedUid : existing.idUsuario || 0;
    cacheFullAttention(attId, rawFull, uid);
    const merged = clinical.mergeFullAttention(existing, rawFull, uid);
    replaceAttention(merged);
    return merged;
  }

  /**
   * Promotes a scheduled-only `Iniciado` row (`id: -idCita`) into its real Eloísa
   * `Attention` (`id > 0`) once single-patient history or `FichaClinica/Atencion`
   * returns the saved open encounter, keeping the pinned selection and re-rendering
   * the list row with real `data-id` and emitted-document chips (`Rx`, `OA`, `IC`).
   * @param {number} syntheticId
   * @param {unknown} rawFull
   * @param {number} [resolvedUid]
   * @param {unknown} [rawDetail]
   */
  function promoteScheduledAttention(syntheticId, rawFull, resolvedUid = 0, rawDetail = null) {
    const existing = findAttentionById(syntheticId);
    if (!existing || !existing.isScheduledOnly) return null;

    const promoted = clinical.promoteScheduledAttention(
      existing,
      rawFull,
      resolvedUid,
      rawDetail
    );
    if (!promoted || !(promoted.id > 0)) return null;

    const uid = promoted.idUsuario || resolvedUid || 0;
    cacheFullAttention(promoted.id, rawFull, uid);
    if (rawDetail) cacheDetail(promoted.id, rawDetail, uid);

    return commitPromotedAttention({
      syntheticId,
      promoted,
      onDuplicateReal: () => applyFullAttention(promoted.id, rawFull, uid),
    });
  }

  /** @param {number} attId @param {number} [resolvedUid] */
  function markDocsHydrated(attId, resolvedUid = 0) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    if (existing.docsHydrated && !(resolvedUid > 0 && !(existing.idUsuario > 0))) {
      return existing;
    }
    const updated = {
      ...existing,
      idUsuario: resolvedUid > 0 ? resolvedUid : existing.idUsuario,
      docsHydrated: true,
    };
    replaceAttention(updated);
    return updated;
  }

  /** @param {number} attId @param {{ detail?: unknown, fullAttention?: unknown, idUsuario?: number }} res */
  function applyDetailResponse(attId, { detail, fullAttention, idUsuario = 0 }) {
    const current = findAttentionById(attId);
    if (!current) return null;
    const resolvedUid = idUsuario || current.idUsuario || 0;
    let merged = current;

    if (fullAttention) {
      merged = applyFullAttention(current.id, fullAttention, resolvedUid) || current;
    } else if (!current.docsHydrated) {
      merged = markDocsHydrated(current.id, resolvedUid) || current;
    }

    if (detail) {
      cacheDetail(current.id, detail, resolvedUid);
      merged = clinical.mergeAttentionDetail(merged, detail, resolvedUid) || merged;
    } else {
      merged = { ...merged, detailLoaded: true, detailLoading: false, detailError: "" };
    }

    replaceAttention(merged);
    return merged;
  }

  /** @param {number} attId @param {{ loading?: boolean, error?: string }} nextState */
  function setDetailLoadingState(attId, { loading, error = "" }) {
    const existing = findAttentionById(attId);
    if (!existing) return null;
    const updated = { ...existing, detailLoading: Boolean(loading), detailError: error };
    replaceAttention(updated);
    return updated;
  }

  /**
   * Synchronizes freshly saved Anamnesis prose back into local store lists and invalidates
   * stale detail/full caches so the clinical viewer reflects the saved Eloísa state instantly.
   * @param {{ attId?: number, idCita?: number, motivo?: string, historia?: string }} [saved]
   */
  function applySavedAnamnesis({ attId = 0, idCita = 0, motivo = "", historia = "" } = {}) {
    const existing = findAttentionByIdOrCita(attId > 0 ? attId : null, idCita);
    if (!existing) return null;

    const updated = clinical.withSavedAnamnesis(existing, { attId, motivo, historia });
    commitSavedAnamnesis({ oldId: existing.id, idCita, updated });
    return updated;
  }

  return {
    patchAttentionMeta,
    applyFullAttention,
    promoteScheduledAttention,
    markDocsHydrated,
    applyDetailResponse,
    setDetailLoadingState,
    applySavedAnamnesis,
  };
}
