/**
 * One-shot read of a patient's whole clinical history for printable reports and
 * exports, independent of the range the panel is currently showing.
 */

/** 16 years: the widest window Eloísa answers in one history request. */
export const FULL_HISTORY_DAYS = 5840;

/**
 * @param {{
 *   store: any,
 *   callBridge: (payload: any) => Promise<any>,
 *   clinical: any,
 *   att: any,
 *   abortKey?: string,
 *   onSessionExpired?: (msg?: string) => void,
 * }} opts
 * @returns {Promise<{ ok: true, attentions: any[] } | { ok: false, error: string }>}
 *   attentions newest first, with cached encounter details merged in
 */
export async function fetchFullPatientHistory({
  store,
  callBridge,
  clinical,
  att,
  abortKey = "printHistory",
  onSessionExpired = () => {},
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
    if (res && res.code === clinical.ERROR_CODES.SESSION_EXPIRED) onSessionExpired(res.error);
    return {
      ok: false,
      error: (res && res.error) || "No se pudo obtener el historial clínico del paciente desde Eloísa.",
    };
  }

  const fallbackUid = Number(res.idUsuario || att.idUsuario || 0);
  const attentions = (Array.isArray(res.attentions) ? res.attentions : [])
    .map((raw) => {
      const norm = clinical.normalizeAttention(raw);
      if (!norm) return null;
      // History rows are full attentions: their emitted documents are already listed.
      const full = { ...norm, idUsuario: norm.idUsuario || fallbackUid, docsHydrated: true };
      if (state.detailCache.has(full.id)) {
        const cached = state.detailCache.get(full.id);
        return clinical.mergeAttentionDetail(full, cached.detail, cached.idUsuario);
      }
      return full;
    })
    .filter(Boolean)
    .sort((a, b) => b.fechaTs - a.fechaTs);

  return { ok: true, attentions };
}
