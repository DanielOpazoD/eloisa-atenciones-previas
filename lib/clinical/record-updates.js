// @ts-check
/**
 * How one normalized attention record changes when Eloísa tells us something new about it.
 * Pure: every function returns a new record and never touches its input, so the store only
 * decides *where* the record lives and these rules decide *what* it becomes.
 */
import Contracts from "./contracts.js";
import { cleanText, formatDisplayDate, parseRayenDate } from "./formatters.js";
import { buildSearchIndex, mergeAttentionDetail, normalizeAttention } from "./normalizer.js";
import { LATE_SAVED_ATTENTION_DAYS } from "./scheduled.js";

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

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True when a raw `HistorialAtencion` record corresponds to a scheduled-only `Iniciado`
 * appointment (preferring exact `IdCita`, falling back safely to same day or late-saved
 * open attention by the same clinician when `IdCita` is absent on DOM-captured rows).
 * @param {Attention | null | undefined} sched
 * @param {unknown} rawItem
 * @param {number} [ownFnpId]
 */
export function matchesScheduledOpenRecord(sched, rawItem, ownFnpId = 0) {
  if (!sched || !sched.isScheduledOnly || sched.appointmentStatus !== "iniciado") return false;
  if (!rawItem || typeof rawItem !== "object") return false;
  const item = /** @type {Record<string, unknown>} */ (rawItem);
  const itemId = Number(item.Id ?? item.id ?? 0);
  if (!(itemId > 0)) return false;

  const itemCita = Number(item.IdCita ?? item.idCita ?? 0);
  if (sched.idCita > 0 && itemCita > 0) {
    return itemCita === sched.idCita;
  }

  // Fallback only when one side lacks IdCita (e.g., DOM-only Iniciado row)
  const providers = Array.isArray(item.FuncionariosPrestadores)
    ? item.FuncionariosPrestadores
    : [];
  if (
    ownFnpId > 0 &&
    providers.length > 0 &&
    !providers.some((f) => {
      if (!f || typeof f !== "object") return false;
      const rec = /** @type {Record<string, unknown>} */ (f);
      return Number(rec.Id ?? rec.id ?? 0) === Number(ownFnpId);
    })
  ) {
    return false;
  }

  const rawDate = item.Fecha || item.fecha || "";
  const rawCitaDate = item.FechaCita || item.fechaCita || "";
  if (sched.fechaShort) {
    if (
      formatDisplayDate(rawDate) === sched.fechaShort ||
      (rawCitaDate && formatDisplayDate(rawCitaDate) === sched.fechaShort)
    ) {
      return true;
    }
  }

  const estado = Number(item.EstadoAtencion ?? item.IdEstadoAtencion ?? item.Estado ?? 0);
  const idEstadoCita = Number(item.IdEstadoPacienteCita ?? 0);
  const isOpenRaw = computeIsOpenAttention({
    estadoAtencion: estado,
    idEstadoPacienteCita: idEstadoCita,
  });
  if (isOpenRaw && sched.fechaTs > 0) {
    const dt = parseRayenDate(rawDate);
    if (dt) {
      const ts = dt.getTime();
      const day = new Date(sched.fechaTs);
      const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
      const until = dayStart + (LATE_SAVED_ATTENTION_DAYS + 1) * DAY_MS;
      return ts >= dayStart && ts < until;
    }
  }
  return false;
}

/**
 * Promotes a scheduled-only `Iniciado` appointment into its real hydrated Eloísa `Attention`
 * once single-patient history or `FichaClinica/Atencion` returns the saved open record,
 * preserving agenda metadata and keeping the open padlock when still open.
 * @param {Attention | null | undefined} existing
 * @param {unknown} rawFull
 * @param {number} [resolvedUserId]
 * @param {unknown} [rawDetail]
 * @returns {Attention | null}
 */
export function promoteScheduledAttention(
  existing,
  rawFull,
  resolvedUserId = 0,
  rawDetail = null
) {
  if (!existing || !rawFull || typeof rawFull !== "object") return null;
  const full = normalizeAttention(rawFull);
  if (!full || !(full.id > 0)) return null;

  const uid = resolvedUserId > 0 ? resolvedUserId : full.idUsuario || existing.idUsuario || 0;
  const hasFullDate = Boolean(full.fechaRaw && full.fechaTs > 0);
  const hasFullState = full.estadoAtencion > 0 || full.idEstadoPacienteCita > 0;
  const isOpen = hasFullState ? Boolean(full.flags.abierta) : Boolean(existing.flags?.abierta);
  const estadoAtencion = hasFullState ? full.estadoAtencion : existing.estadoAtencion || 1;
  const idEstadoPacienteCita = hasFullState
    ? full.idEstadoPacienteCita
    : existing.idEstadoPacienteCita || 4;
  const status = classifyAppointmentStatus({
    idEstadoPacienteCita,
    estadoAtencion,
    isOpen,
    hasAttention: true,
  });

  /** @type {Attention} */
  let promoted = {
    ...full,
    idCita: full.idCita || existing.idCita,
    idNodo: full.idNodo || existing.idNodo,
    idUsuario: uid,
    fechaRaw: hasFullDate ? full.fechaRaw : existing.fechaRaw,
    fechaTs: hasFullDate ? full.fechaTs : existing.fechaTs,
    fechaDisplay: hasFullDate ? full.fechaDisplay : existing.fechaDisplay,
    fechaShort: hasFullDate ? full.fechaShort : existing.fechaShort,
    fechaCitaShort: full.fechaCitaShort || existing.fechaShort,
    horaShort: hasFullDate ? full.horaShort : existing.horaShort,
    patientName:
      full.patientName && full.patientName !== "Paciente sin nombre"
        ? full.patientName
        : existing.patientName,
    rutRaw: full.rutRaw || existing.rutRaw,
    rutFormatted: full.rutFormatted || existing.rutFormatted,
    birthDateRaw: full.birthDateRaw || existing.birthDateRaw,
    birthDateDisplay: full.birthDateDisplay || existing.birthDateDisplay,
    ageText: full.ageText || existing.ageText,
    sexLabel: full.sexLabel || existing.sexLabel,
    tipoDeAtencion: full.tipoDeAtencion || existing.tipoDeAtencion,
    razonCita: existing.razonCita || full.razonCita || "",
    tipoCupo: existing.tipoCupo || full.tipoCupo || "",
    horaLlegada: existing.horaLlegada || full.horaLlegada || "",
    horaLlamada: existing.horaLlamada || full.horaLlamada || "",
    funcionarios: full.funcionarios.length ? full.funcionarios : existing.funcionarios,
    estadoAtencion,
    idEstadoPacienteCita,
    appointmentStatus: status.key,
    appointmentStatusLabel: status.label,
    isScheduledOnly: false,
    flags: {
      ...full.flags,
      abierta: isOpen,
      incompleta: isOpen,
    },
    docsHydrated: true,
    detailLoaded: false,
    detailLoading: false,
    detailError: "",
  };

  if (rawDetail && typeof rawDetail === "object") {
    promoted = mergeAttentionDetail(promoted, rawDetail, uid) || promoted;
  } else {
    promoted.searchIndex = buildSearchIndex(promoted);
  }
  return promoted;
}
