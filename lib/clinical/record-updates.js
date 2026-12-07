// @ts-check
/**
 * How one normalized attention record changes when Eloísa tells us something new about it.
 * Pure: every function returns a new record and never touches its input, so the store only
 * decides *where* the record lives and these rules decide *what* it becomes.
 */
import Contracts from "./contracts.js";
import { cleanText } from "./formatters.js";
import { buildSearchIndex } from "./normalizer.js";

const { computeIsOpenAttention, classifyAppointmentStatus } = Contracts;

/** @import { Attention } from "./types.js" */

/**
 * A record already in memory meets its fresh copy from a recent-window refetch.
 * - New record: the fresh copy.
 * - Was open: the fresh copy, documents to be read again (the padlock and emitted
 *   documents may have changed).
 * - Closed and already hydrated: keep the hydrated documents and adopt the header
 *   changes (state, amendments, post-close note), the longer diagnosis list and the
 *   longer anamnesis.
 * The user id already resolved is never lost.
 * @param {Attention | null | undefined} prev record in memory (or null)
 * @param {Attention} fresh freshly normalized record
 * @returns {Attention}
 */
export function reconcileRevalidatedAttention(prev, fresh) {
  if (!prev) return fresh;
  const idUsuario = fresh.idUsuario || prev.idUsuario || 0;
  if (prev.flags?.abierta) return { ...fresh, idUsuario, docsHydrated: false };
  if (!prev.docsHydrated) return { ...fresh, idUsuario };

  const freshHistory = fresh.anamnesis[0]?.historia?.length || 0;
  const prevHistory = prev.anamnesis[0]?.historia?.length || 0;
  const merged = {
    ...prev,
    estadoAtencion: fresh.estadoAtencion || prev.estadoAtencion,
    idEstadoPacienteCita: fresh.idEstadoPacienteCita || prev.idEstadoPacienteCita,
    observacionPostCierre: fresh.observacionPostCierre || prev.observacionPostCierre,
    fechaPostCierre: fresh.fechaPostCierre || prev.fechaPostCierre,
    enmendaciones: fresh.enmendaciones.length ? fresh.enmendaciones : prev.enmendaciones,
    diagnosticos: fresh.diagnosticos.length > prev.diagnosticos.length ? fresh.diagnosticos : prev.diagnosticos,
    anamnesis:
      fresh.anamnesis.length && (!prev.anamnesis.length || freshHistory > prevHistory)
        ? fresh.anamnesis
        : prev.anamnesis,
    flags: {
      ...prev.flags,
      abierta: fresh.flags.abierta,
      incompleta: fresh.flags.incompleta,
      enmendada: fresh.flags.enmendada || prev.flags.enmendada,
    },
  };
  merged.searchIndex = buildSearchIndex(merged);
  return merged;
}

/**
 * Applies a resolved user id and/or attention state (`EstadoAtencion`) learned while
 * hydrating. The id is only filled in, never replaced; the open/closed padlock and the
 * appointment status label follow the new state.
 * @param {Attention} existing
 * @param {{ idUsuario?: number, estadoAtencion?: number }} [meta]
 * @returns {{ updated: Attention, changed: boolean, visualChanged: boolean }}
 */
export function withAttentionMeta(existing, { idUsuario = 0, estadoAtencion = 0 } = {}) {
  const nextUid = idUsuario > 0 && !(existing.idUsuario > 0) ? idUsuario : existing.idUsuario;
  const hasEstado = estadoAtencion > 0;
  const nextEstado = hasEstado ? estadoAtencion : existing.estadoAtencion;
  const nextAbierta = hasEstado
    ? computeIsOpenAttention({ estadoAtencion: nextEstado, idEstadoPacienteCita: existing.idEstadoPacienteCita })
    : existing.flags.abierta;
  const visualChanged = existing.flags.abierta !== nextAbierta;
  if (nextUid === existing.idUsuario && nextEstado === existing.estadoAtencion && !visualChanged) {
    return { updated: existing, changed: false, visualChanged: false };
  }
  const status = classifyAppointmentStatus({
    idEstadoPacienteCita: existing.idEstadoPacienteCita,
    estadoAtencion: nextEstado,
    isOpen: nextAbierta,
    hasAttention: !existing.isScheduledOnly,
  });
  const updated = {
    ...existing,
    idUsuario: nextUid,
    estadoAtencion: nextEstado,
    appointmentStatus: status.key,
    appointmentStatusLabel: status.label,
    flags: { ...existing.flags, abierta: nextAbierta, incompleta: nextAbierta },
  };
  return { updated, changed: true, visualChanged };
}

/**
 * The record right after the clinician saved its anamnesis from the panel. Saving opens
 * the attention in Eloísa, so it is shown open; an appointment without attention becomes
 * the attention Eloísa just created (`attId`).
 * @param {Attention} existing
 * @param {{ attId?: number, motivo?: string, historia?: string }} [saved]
 * @returns {Attention}
 */
export function withSavedAnamnesis(existing, { attId = 0, motivo = "", historia = "" } = {}) {
  const prev = Array.isArray(existing.anamnesis) && existing.anamnesis[0] ? existing.anamnesis[0] : null;
  const cleanMotivo = cleanText(motivo);
  const cleanHistoria = cleanText(historia);
  const becomesAttention = Boolean(existing.isScheduledOnly && attId > 0);
  const updated = {
    ...existing,
    id: becomesAttention ? Number(attId) : existing.id,
    isScheduledOnly: becomesAttention ? false : existing.isScheduledOnly,
    estadoAtencion: existing.estadoAtencion || 1,
    anamnesis:
      cleanMotivo || cleanHistoria
        ? [{ id: prev?.id || 0, motivo: cleanMotivo, historia: cleanHistoria, etapa: prev?.etapa || "" }]
        : [],
    flags: { ...existing.flags, abierta: true, incompleta: true },
  };
  updated.searchIndex = buildSearchIndex(updated);
  return updated;
}
