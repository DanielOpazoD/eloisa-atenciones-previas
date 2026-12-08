/**
 * Normalization and reconciliation of Rayen scheduled appointments
 * (`Citas/ListaPacientesCitados` and visible Eloísa "Pacientes citados" DOM rows)
 * against historical encounters (`HistorialAtencion`).
 */
import { isPlainRecord } from "./coercion.js";
import Contracts from "./contracts.js";
import {
  toArray,
  cleanText,
  stripAccents,
  normalizeRut,
  formatRut,
  parseRayenDate,
  formatInputDate,
  formatDisplayDate,
  formatDisplayTime,
  formatDisplayDateTime,
  calculateAgeText,
} from "./formatters.js";
import { buildSearchIndex } from "./normalizer.js";

/** @import { Attention, SanitizedSession } from "./types.js" */

/**
 * @typedef {Record<string, unknown>} ScheduledRawRecord
 * @typedef {Attention & { linkedAttentionId?: number, fromDom?: boolean }} ScheduledAttention
 */

/** @type {Record<number, string>} */
const SEX_LABELS = { 1: "Hombre", 2: "Mujer", 3: "Intersexual", 99: "Desconocido" };

/** @param {unknown} val @returns {ScheduledRawRecord | null} */
function asRecOrNull(val) {
  return val && typeof val === "object" ? /** @type {ScheduledRawRecord} */ (val) : null;
}

/** @param {unknown} val @returns {val is ScheduledAttention} */
function isNormalizedScheduled(val) {
  const rec = asRecOrNull(val);
  return Boolean(rec && rec.isScheduledOnly && rec.appointmentStatus);
}

/** @param {unknown} seed */
function hashStableNegativeId(seed) {
  let h = 2166136261;
  const s = String(seed || "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return -((Math.abs(h) % 900000000) + 1000000);
}

/** @param {unknown} val */
function readNamedField(val) {
  if (!val) return "";
  if (typeof val === "string") return cleanText(val);
  const rec = asRecOrNull(val);
  if (rec) {
    return cleanText(
      rec.Nombre ?? rec.nombre ?? rec.Descripcion ?? rec.descripcion ?? rec.NombreFormateado ?? ""
    );
  }
  return "";
}

/** @param {unknown} raw */
function normalizeDisplayTimeText(raw) {
  const s = cleanText(raw);
  if (!s) return "";
  if (/^\d{1,2}:\d{2}$/.test(s)) return s.padStart(5, "0");
  return formatDisplayTime(s) || "";
}

/** @param {ScheduledRawRecord} raw @param {ScheduledRawRecord | null} user */
function extractAppointmentPatientName(raw, user) {
  const direct = cleanText(
    raw.NombreUsuarioAps ??
      raw.nombreUsuarioAps ??
      raw.NombreCompleto ??
      raw.nombreCompleto ??
      raw.NombrePaciente ??
      raw.nombrePaciente ??
      user?.NombreFormateado ??
      user?.nombreFormateado ??
      user?.NombreCompleto ??
      user?.nombreCompleto
  );
  if (direct) return direct;
  const parts = [
    user?.Nombres ?? user?.nombres ?? user?.Nombre ?? user?.nombre,
    user?.ApellidoPaterno ?? user?.apellidoPaterno,
    user?.ApellidoMaterno ?? user?.apellidoMaterno,
  ]
    .map(cleanText)
    .filter(Boolean);
  return parts.join(" ") || "Paciente citado";
}

/**
 * True when a scheduled-only appointment is already marked "Iniciado" and carries
 * enough identity (`idCita`, `idUsuario`, or `rutRaw`) to probe Eloísa for an open
 * saved `Atencion` (which multi-patient `HistorialAtencion` often omits before close).
 * @param {Partial<Attention> | null | undefined} att
 */
export function isHydratableScheduledOpen(att) {
  return Boolean(
    att &&
      att.isScheduledOnly &&
      att.appointmentStatus === "iniciado" &&
      ((att.idCita || 0) > 0 || (att.idUsuario || 0) > 0 || Boolean(att.rutRaw))
  );
}

/**
 * Normalizes a scheduled appointment item from `Citas/ListaPacientesCitados` or Eloísa's
 * visible "Pacientes citados" DOM table into an `Attention`-compatible clinical record.
 *
 * @param {unknown} raw
 * @param {SanitizedSession | null} [session]
 * @returns {ScheduledAttention | null}
 */
export function normalizeScheduledAppointment(raw, session = null) {
  const rec = asRecOrNull(raw);
  if (!rec) return null;

  const user = asRecOrNull(rec.UsuarioAps || rec.usuarioAps || rec.Paciente || rec.paciente);
  const instancia = asRecOrNull(rec.Instancia || rec.instancia);
  const idCita = Number(rec.Id ?? rec.id ?? rec.IdCita ?? rec.idCita ?? 0);
  const linkedAttentionId = Number(
    rec.IdAtencion ?? rec.idAtencion ?? instancia?.IdAtencion ?? instancia?.idAtencion ?? 0
  );
  const idUsuario = Number(
    user?.Id ??
      user?.id ??
      rec.IdUsuarioAps ??
      rec.idUsuarioAps ??
      rec.IdUsuario ??
      rec.idUsuario ??
      instancia?.IdUsuarioAps ??
      0
  );

  const fechaRaw = cleanText(
    rec.FechaHoraInicio ??
      rec.fechaHoraInicio ??
      rec.FechaCita ??
      rec.fechaCita ??
      rec.Fecha ??
      rec.fecha
  );
  const fechaObj = parseRayenDate(fechaRaw);
  const patientName = extractAppointmentPatientName(rec, user);

  const rutRaw = normalizeRut(
    rec.RutUsuarioAps ??
      rec.rutUsuarioAps ??
      rec.RutPaciente ??
      rec.rutPaciente ??
      rec.Rut ??
      rec.rut ??
      user?.Rut ??
      user?.rut ??
      user?.NumeroIdentificacion ??
      user?.numeroIdentificacion
  );
  const rutFormatted = formatRut(rutRaw);

  const birthRawInput =
    user?.FechaDeNacimiento ??
    user?.fechaDeNacimiento ??
    user?.FechaNacimiento ??
    rec.FechaDeNacimiento ??
    rec.FechaNacimiento ??
    "";
  const birthDateObj = parseRayenDate(birthRawInput);
  const birthDateRaw = birthDateObj ? formatInputDate(birthDateObj) : "";
  const birthDateDisplay = birthDateObj ? formatDisplayDate(birthDateObj) : "";

  const rawAgeText = cleanText(rec.AgeText ?? rec.ageText);
  const ageText =
    rawAgeText ||
    calculateAgeText(
      birthRawInput,
      fechaRaw,
      Number(user?.EdadExacta ?? rec.EdadExacta ?? 0) || undefined
    );

  const userSexo = asRecOrNull(user?.Sexo ?? user?.sexo);
  const sexId = Number(
    userSexo?.Id ??
      user?.IdSexo ??
      user?.idSexo ??
      rec.IdSexo ??
      0
  );
  const sexLabel =
    SEX_LABELS[sexId] ||
    cleanText(userSexo?.Nombre ?? rec.SexLabel ?? "");

  const estadoObj = rec.EstadoCita ?? rec.estadoCita ?? rec.Estado ?? rec.estado ?? null;
  const rawEstadoId = Number(
    rec.IdEstado ??
      rec.idEstado ??
      rec.IdEstadoCita ??
      rec.idEstadoCita ??
      rec.IdEstadoPacienteCita ??
      0
  );
  const statusMeta = Contracts.classifyAppointmentStatus({
    estadoCita: estadoObj,
    idEstadoPacienteCita: rawEstadoId,
    estadoAtencion: 0,
    isOpen: false,
    hasAttention: false,
  });

  const tipoDeAtencion =
    readNamedField(rec.TipoDeAtencion ?? rec.tipoDeAtencion ?? instancia?.TipoDeAtencion) ||
    cleanText(rec.NombreTipoDeAtencion ?? rec.nombreTipoDeAtencion);
  const razonCita =
    readNamedField(rec.Razon ?? rec.razon ?? rec.RazonCita ?? rec.razonCita ?? instancia?.Razon) ||
    cleanText(rec.RazonDeLaCita ?? rec.razonDeLaCita);
  const tipoCupo =
    readNamedField(rec.TipoCupo ?? rec.tipoCupo ?? rec.TipoDeCupo ?? rec.tipoDeCupo) ||
    cleanText(rec.NombreTipoCupo ?? rec.nombreTipoCupo);

  const horaLlegada = normalizeDisplayTimeText(
    rec.HoraLlegada ??
      rec.horaLlegada ??
      rec.FechaHoraLlegada ??
      instancia?.FechaHoraLlegada ??
      instancia?.HoraLlegada
  );
  const llamados = toArray(instancia?.LlamadosPaciente ?? rec.LlamadosPaciente);
  const rawLastCall = llamados.length ? llamados[llamados.length - 1] : null;
  const lastCall = isPlainRecord(rawLastCall) ? rawLastCall : null;
  const horaLlamada = normalizeDisplayTimeText(
    rec.HoraLlamada ??
      rec.horaLlamada ??
      lastCall?.FechaHora ??
      lastCall?.HoraLlamado ??
      lastCall?.FechaHoraLlamado
  );

  const fnpObj = asRecOrNull(rec.FuncionarioPrestador || rec.funcionarioPrestador);
  const instrObj = asRecOrNull(rec.Instrumento || rec.instrumento);
  const fnpId = Number(fnpObj?.Id ?? fnpObj?.id ?? session?.fnpId ?? 0);
  const fnpName = cleanText(
    fnpObj?.NombreCompleto ?? fnpObj?.Nombre ?? fnpObj?.nombre ?? session?.doctorName ?? ""
  );
  const instrName = readNamedField(instrObj) || cleanText(session?.instruments?.[0] || "");
  const instrId = Number(instrObj?.Id ?? instrObj?.id ?? 0);

  const isAbierta = statusMeta.key === "iniciado";
  const canHydrateOpen = isAbierta && (idCita > 0 || idUsuario > 0 || Boolean(rutRaw));
  const fechaShort = formatDisplayDate(fechaRaw);
  const horaShort = formatDisplayTime(fechaRaw);
  const syntheticId =
    idCita > 0
      ? -idCita
      : hashStableNegativeId(`${fechaShort}|${horaShort}|${stripAccents(patientName)}`);

  /** @type {ScheduledAttention} */
  const att = {
    id: syntheticId,
    idCita,
    linkedAttentionId,
    idNodo: Number(rec.IdNodo ?? rec.idNodo ?? fnpObj?.IdNodo ?? session?.nodeId ?? 0),
    idUsuario,
    fechaRaw,
    fechaTs: fechaObj ? fechaObj.getTime() : 0,
    fechaDisplay: formatDisplayDateTime(fechaRaw),
    fechaShort,
    horaShort,
    patientName,
    rutRaw,
    rutFormatted,
    birthDateRaw,
    birthDateDisplay,
    ageText,
    sexLabel,
    tipoDeAtencion,
    estadoAtencion: isAbierta ? 1 : 0,
    idEstadoPacienteCita: statusMeta.id,
    appointmentStatus: statusMeta.key,
    appointmentStatusLabel: statusMeta.label,
    isScheduledOnly: true,
    /** Read from the table on the page (kept per day while the tab lives), not from the API. */
    fromDom: Boolean(rec._fromDom),
    razonCita,
    tipoCupo,
    horaLlegada,
    horaLlamada,
    funcionarios: fnpName
      ? [{ id: fnpId, nombre: fnpName, instrumento: instrName, idInstrumento: instrId }]
      : [],
    anamnesis: [],
    diagnosticos: [],
    prescripciones: [],
    tratamientoPaciente: [],
    recetas: [],
    actividades: [],
    indicaciones: [],
    examenesSolicitados: [],
    examenesFisicos: [],
    ordenesLaboratorio: [],
    ordenesAtencion: [],
    ordenAtencionInterna: [],
    pruebasDiagnosticas: [],
    especialidadesDerivadas: [],
    archivosAdjuntos: [],
    observacionPostCierre: "",
    fechaPostCierre: "",
    observacionGrupal: "",
    enmendaciones: [],
    licencias: [],
    antecedentes: {
      alergias: [],
      medicos: [],
      quirurgicos: [],
      familiares: [],
      habitos: [],
      factoresRiesgo: [],
      acuerdos: [],
    },
    formulariosRealizados: [],
    evolucionUrgencia: [],
    categorizacionUrgencia: [],
    flags: {
      esUrgencia: Boolean(rec.EsUrgencia),
      esOdontologica: Boolean(rec.EsOdontologica),
      esVacuna: Boolean(rec.EsVacuna),
      esAdministrativa: Boolean(rec.EsAdministrativa),
      esGrupal: Boolean(rec.EsGrupal),
      esEspontanea: Boolean(rec.EsAtencionEspontanea ?? rec.esAtencionEspontanea ?? rec.EsEspontanea),
      esIntegracion: false,
      esAuge: false,
      esENO: false,
      enmendada: false,
      abierta: isAbierta,
      incompleta: isAbierta,
    },
    docsHydrated: !canHydrateOpen,
    detailLoaded: !canHydrateOpen,
    detailLoading: false,
    detailError: "",
    searchIndex: "",
  };

  att.searchIndex = buildSearchIndex(att);
  return att;
}

/** @param {unknown} a @param {unknown} b */
function namesMatchWithEllipsis(a, b) {
  const na = stripAccents(a).replace(/\.{2,}|…/g, "").trim();
  const nb = stripAccents(b).replace(/\.{2,}|…/g, "").trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const aTrunc = /(?:\.{2,}|…)\s*$/.test(cleanText(a));
  const bTrunc = /(?:\.{2,}|…)\s*$/.test(cleanText(b));
  if (aTrunc && na.length >= 10 && nb.startsWith(na)) return true;
  if (bTrunc && nb.length >= 10 && na.startsWith(nb)) return true;
  return false;
}

/**
 * An attention is often written, saved and closed some days after the appointment
 * it belongs to. How many days later it is still taken as that appointment's attention.
 */
export const LATE_SAVED_ATTENTION_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Index of the attention of the same patient saved on a later day (the earliest
 * one inside the window) that no appointment has claimed yet, or -1.
 * An appointment explicitly marked as no-show or cancelled never takes one.
 * @param {ScheduledAttention} appt
 * @param {readonly ScheduledAttention[]} attentions
 * @param {Set<number>} claimed
 */
function findLateSavedAttention(appt, attentions, claimed) {
  if (!(appt.fechaTs > 0)) return -1;
  if (appt.appointmentStatus === "inasistente" || appt.appointmentStatus === "cancelado") return -1;
  const day = new Date(appt.fechaTs);
  const from = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const until = from + LATE_SAVED_ATTENTION_DAYS * DAY_MS;
  let best = -1;
  for (let i = 0; i < attentions.length; i += 1) {
    const att = attentions[i];
    if (claimed.has(i) || att.isScheduledOnly || !(att.id > 0)) continue;
    if (!(att.fechaTs >= from && att.fechaTs < until)) continue;
    // An attention already tied to another appointment is not this one's.
    if (att.idCita > 0 && appt.idCita > 0 && att.idCita !== appt.idCita) continue;
    const samePatient =
      (appt.rutRaw && att.rutRaw && appt.rutRaw === att.rutRaw) ||
      (appt.idUsuario > 0 && att.idUsuario > 0 && appt.idUsuario === att.idUsuario);
    if (!samePatient) continue;
    if (best === -1 || att.fechaTs < attentions[best].fechaTs) best = i;
  }
  return best;
}

/**
 * Reconciles `HistorialAtencion` records with scheduled appointments (`ListaPacientesCitados`
 * and/or visible DOM rows):
 *  - Deduplicates appointments that already have an `Atencion`: the attention takes the agenda
 *    data (reason, slot, arrival) and the API state, except a pre-attention state once the
 *    attention's own state is known. Rows read from the page never change an attention's state.
 *  - Drops an appointment whose attention was saved on a later day (same patient, within
 *    `LATE_SAVED_ATTENTION_DAYS`): the attention row stands for both.
 *  - Appends scheduled-only patients (Agendado, En espera, Iniciado sin guardar, Inasistente, etc.).
 *  - Cross-populates missing demographics (`idUsuario`, `rutRaw`, `ageText`, `birthDateRaw`) on
 *    DOM-captured scheduled rows from any matching historical encounter of the same patient.
 * @param {readonly ScheduledAttention[] | null | undefined} normalizedAttentions
 * @param {readonly unknown[] | null | undefined} rawAppointments
 * @param {SanitizedSession | null} [session]
 * @returns {ScheduledAttention[]}
 */
export function mergeAttentionsWithScheduled(normalizedAttentions, rawAppointments, session = null) {
  const baseList = toArray(normalizedAttentions).filter(Boolean);
  const rawAppts = toArray(rawAppointments).filter(Boolean);
  if (!rawAppts.length) {
    return [...baseList].sort((a, b) => b.fechaTs - a.fechaTs);
  }

  const result = baseList.map((a) => ({ ...a }));
  /** @type {Map<number, number>} */
  const byAttId = new Map();
  /** @type {Map<number, number>} */
  const byCitaId = new Map();
  /** @type {Map<number, ScheduledAttention>} */
  const demoByUserId = new Map();
  /** @type {Map<string, ScheduledAttention>} */
  const demoByRut = new Map();
  /** @type {ScheduledAttention[]} */
  const demoPool = [];

  for (let i = 0; i < result.length; i += 1) {
    const att = result[i];
    if (att.id > 0) byAttId.set(att.id, i);
    if (att.idCita > 0) byCitaId.set(att.idCita, i);
    if (att.idUsuario > 0 && !demoByUserId.has(att.idUsuario)) demoByUserId.set(att.idUsuario, att);
    if (att.rutRaw && !demoByRut.has(att.rutRaw)) demoByRut.set(att.rutRaw, att);
    if (att.patientName) demoPool.push(att);
  }

  /** @type {ScheduledAttention[]} */
  const addedScheduled = [];
  /** Attentions already matched to an appointment by id, appointment id or same day. @type {Set<number>} */
  const claimed = new Set();

  for (const raw of rawAppts) {
    const appt = isNormalizedScheduled(raw)
      ? { ...raw }
      : normalizeScheduledAppointment(raw, session);
    if (!appt) continue;

    // 1. Check if this appointment already corresponds to an existing HistorialAtencion record
    let matchIdx = -1;
    const linkedAttId = appt.linkedAttentionId || 0;
    if (linkedAttId > 0 && byAttId.has(linkedAttId)) {
      matchIdx = byAttId.get(linkedAttId) ?? -1;
    } else if (appt.idCita > 0 && byCitaId.has(appt.idCita)) {
      matchIdx = byCitaId.get(appt.idCita) ?? -1;
    } else if (appt.fechaShort) {
      matchIdx = result.findIndex((att) => {
        const sameDay =
          att.fechaShort === appt.fechaShort ||
          (att.fechaCitaShort && att.fechaCitaShort === appt.fechaShort);
        if (!sameDay) return false;
        // An attention already tied to another appointment is not this one's.
        if (att.idCita > 0 && appt.idCita > 0 && att.idCita !== appt.idCita) return false;
        if (appt.rutRaw && att.rutRaw && appt.rutRaw === att.rutRaw) return true;
        if (appt.idUsuario > 0 && att.idUsuario > 0 && appt.idUsuario === att.idUsuario) return true;
        return namesMatchWithEllipsis(att.patientName, appt.patientName);
      });
    }

    if (matchIdx !== -1) {
      const existing = result[matchIdx];
      // A row remembered from the page may be hours old: it never changes the state of an
      // attention. Nor does a state from before the attention ("Agendado", "En espera",
      // "Pendiente") once the attention's own state is known. An API appointment that says
      // started, completed, no-show or cancelled is still applied as before: which side
      // wins when it contradicts the attention is pending review against real cases.
      const beforeAttention = ["agendado", "espera", "pendiente"].includes(appt.appointmentStatus || "");
      const takesState = !appt.fromDom && !(beforeAttention && existing.estadoAtencion > 0);
      const isOpen = !takesState
        ? existing.flags.abierta
        : appt.appointmentStatus === "iniciado"
          ? true
          : appt.appointmentStatus === "completado" ||
              appt.appointmentStatus === "inasistente" ||
              appt.appointmentStatus === "cancelado"
            ? false
            : existing.flags.abierta;
      const state = takesState ? appt : existing;
      const merged = {
        ...existing,
        idCita: existing.idCita || appt.idCita,
        idUsuario: existing.idUsuario || appt.idUsuario,
        idEstadoPacienteCita: state.idEstadoPacienteCita || existing.idEstadoPacienteCita,
        appointmentStatus: state.appointmentStatus || existing.appointmentStatus,
        appointmentStatusLabel: state.appointmentStatusLabel || existing.appointmentStatusLabel,
        razonCita: appt.razonCita || existing.razonCita || "",
        tipoCupo: appt.tipoCupo || existing.tipoCupo || "",
        horaLlegada: appt.horaLlegada || existing.horaLlegada || "",
        horaLlamada: appt.horaLlamada || existing.horaLlamada || "",
        tipoDeAtencion: existing.tipoDeAtencion || appt.tipoDeAtencion,
        flags: {
          ...existing.flags,
          abierta: isOpen,
          incompleta: isOpen,
        },
      };
      merged.searchIndex = buildSearchIndex(merged);
      result[matchIdx] = merged;
      claimed.add(matchIdx);
      if (merged.idCita > 0) byCitaId.set(merged.idCita, matchIdx);
      continue;
    }

    // 2. Deduplicate among scheduled-only appointments (e.g., API + DOM overlap)
    const dupIdx = addedScheduled.findIndex((prev) => {
      if (appt.idCita > 0 && prev.idCita > 0 && appt.idCita === prev.idCita) return true;
      if (prev.fechaShort !== appt.fechaShort) return false;
      if (prev.horaShort && appt.horaShort && prev.horaShort !== appt.horaShort) return false;
      if (appt.rutRaw && prev.rutRaw && appt.rutRaw === prev.rutRaw) return true;
      return namesMatchWithEllipsis(prev.patientName, appt.patientName);
    });

    if (dupIdx !== -1) {
      const prev = addedScheduled[dupIdx];
      const combined = {
        ...prev,
        id: prev.idCita > 0 ? prev.id : appt.id,
        idCita: prev.idCita || appt.idCita,
        idUsuario: prev.idUsuario || appt.idUsuario,
        patientName:
          prev.patientName.length >= appt.patientName.length ? prev.patientName : appt.patientName,
        rutRaw: prev.rutRaw || appt.rutRaw,
        rutFormatted: prev.rutFormatted || appt.rutFormatted,
        birthDateRaw: prev.birthDateRaw || appt.birthDateRaw,
        birthDateDisplay: prev.birthDateDisplay || appt.birthDateDisplay,
        ageText: prev.ageText || appt.ageText,
        sexLabel: prev.sexLabel || appt.sexLabel,
        tipoDeAtencion: prev.tipoDeAtencion || appt.tipoDeAtencion,
        razonCita: prev.razonCita || appt.razonCita,
        tipoCupo: prev.tipoCupo || appt.tipoCupo,
        horaLlegada: prev.horaLlegada || appt.horaLlegada,
        horaLlamada: prev.horaLlamada || appt.horaLlamada,
      };
      combined.searchIndex = buildSearchIndex(combined);
      addedScheduled[dupIdx] = combined;
      continue;
    }

    // 3. Inherit missing patient demographics from any prior encounter of the same patient
    const demo =
      (appt.idUsuario > 0 && demoByUserId.get(appt.idUsuario)) ||
      (appt.rutRaw && demoByRut.get(appt.rutRaw)) ||
      demoPool.find((p) => namesMatchWithEllipsis(p.patientName, appt.patientName)) ||
      null;

    if (demo) {
      appt.idUsuario = appt.idUsuario || demo.idUsuario;
      appt.patientName =
        /(?:\.{2,}|…)\s*$/.test(appt.patientName) && demo.patientName
          ? demo.patientName
          : appt.patientName;
      appt.rutRaw = appt.rutRaw || demo.rutRaw;
      appt.rutFormatted = appt.rutFormatted || demo.rutFormatted;
      appt.birthDateRaw = appt.birthDateRaw || demo.birthDateRaw;
      appt.birthDateDisplay = appt.birthDateDisplay || demo.birthDateDisplay;
      appt.ageText = appt.ageText || demo.ageText;
      appt.sexLabel = appt.sexLabel || demo.sexLabel;
      if (isHydratableScheduledOpen(appt)) {
        appt.docsHydrated = false;
        appt.detailLoaded = false;
      }
      appt.searchIndex = buildSearchIndex(appt);
    }

    addedScheduled.push(appt);
  }

  // 4. Appointments left without an attention: oldest first, each may take the patient's
  //    next unclaimed attention saved on a later day. The attention keeps its own data and
  //    state (the appointment's state is stale by then) and only learns its appointment id.
  const stillScheduled = [];
  for (const appt of [...addedScheduled].sort((a, b) => a.fechaTs - b.fechaTs)) {
    const lateIdx = findLateSavedAttention(appt, result, claimed);
    if (lateIdx === -1) {
      stillScheduled.push(appt);
      continue;
    }
    claimed.add(lateIdx);
    const late = result[lateIdx];
    if (!(late.idCita > 0) && appt.idCita > 0) result[lateIdx] = { ...late, idCita: appt.idCita };
  }

  return [...result, ...stillScheduled].sort((a, b) => b.fechaTs - a.fechaTs);
}
