/**
 * One-shot read of a patient's whole clinical history for printable reports and
 * exports, independent of the range the panel is currently showing.
 */

/** @import { Attention } from "../lib/clinical/types.js" */

/** 16 years: the widest window Eloísa answers in one history request. */
export const FULL_HISTORY_DAYS = 5840;

/**
 * @param {{
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   callBridge: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, idUsuario?: number, attentions?: unknown[] } | null | undefined>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   att: { id?: number, idCita?: number, idUsuario?: number },
 *   abortKey?: string,
 *   onSessionLost?: (msg?: string) => void,
 * }} opts
 * @returns {Promise<{ ok: true, attentions: Attention[] } | { ok: false, error: string }>}
 *   attentions newest first, with cached encounter details merged in
 */
export async function fetchFullPatientHistory({
  store,
  callBridge,
  clinical,
  att,
  abortKey = "printHistory",
  onSessionLost = () => {},
}) {
  const { state } = store;
  const range = store.computeDateRange(FULL_HISTORY_DAYS);
  const res = await callBridge({
    action: clinical.ACTIONS.FETCH_PATIENT_HISTORY,
    idUsuario: att.idUsuario || state.patientContext?.idUsuario || 0,
    attentionId: att.id,
    idCita: att.idCita,
    fromDate: range.fromDate,
    toDate: range.toDate,
    abortKey,
  });

  if (!res || !res.ok) {
    if (clinical.isSessionLost(res)) onSessionLost(res?.error);
    return {
      ok: false,
      error: (res && res.error) || "No se pudo obtener el historial clínico del paciente desde Eloísa.",
    };
  }

  const fallbackUid = Number(res.idUsuario || att.idUsuario || 0);
  const attentions = (Array.isArray(res.attentions) ? res.attentions : [])
    .map((/** @type {unknown} */ raw) => {
      const norm = clinical.normalizeAttention(raw);
      if (!norm) return null;
      // History rows are full attentions: their emitted documents are already listed.
      const full = { ...norm, idUsuario: norm.idUsuario || fallbackUid, docsHydrated: true };
      if (state.detailCache.has(full.id)) {
        const cached = state.detailCache.get(full.id);
        if (cached) return clinical.mergeAttentionDetail(full, cached.detail, cached.idUsuario);
      }
      return full;
    })
    .filter((a) => a !== null)
    .sort((a, b) => b.fechaTs - a.fechaTs);

  return { ok: true, attentions };
}
