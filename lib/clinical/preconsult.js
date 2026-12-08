// @ts-check
/**
 * Pre-consultation drafts ("moldes"): pure rules, zero DOM and zero network.
 *
 * A draft belongs to one appointment. It holds the antecedents summary written
 * before the patient arrives, free-text pending items and a fingerprint of the
 * sources it was written from, so the panel can tell when it has gone stale.
 *
 * Lifecycle: it never expires before the appointment; it is deleted when that
 * appointment's attention is completed, and in any case a few days after the
 * appointment date.
 */

const PRECONSULT_DRAFT_VERSION = 1;
/** Safety deletion: days a draft may outlive its appointment date. */
export const PRECONSULT_SAFETY_DAYS = 7;
const PRECONSULT_SUMMARY_MAX_CHARS = 12000;
const PRECONSULT_PENDING_MAX_CHARS = 4000;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Instruction sent with the de-identified case (same path as the AI assistant). */
export const PRECONSULT_INSTRUCTION =
  "Redacta los antecedentes del paciente para preparar su próxima consulta, en prosa clínica breve lista para pegar en la anamnesis.\n" +
  "Formato obligatorio: sin título, sin subtítulos Markdown (# o ##), sin tablas, sin separadores (---), sin emojis y sin códigos internos (E1, E2, T-Xd).\n\n" +
  "Estructura por párrafos cortos:\n" +
  "- Antecedentes: sexo, edad, alergias documentadas (o «sin alergias documentadas»), diagnósticos crónicos y antecedentes relevantes con su estado actual.\n" +
  "- Evolución reciente: qué se vio y decidió en las últimas atenciones, en orden temporal y en lenguaje natural.\n" +
  "- Tratamiento vigente: fármacos en uso con dosis y posología; suspensiones o RAM si constan.\n" +
  "- Exámenes: resultados de laboratorio e informes de imágenes relevantes, con lo alterado primero; interconsultas o derivaciones emitidas y su estado si consta.\n" +
  "- Pendientes detectados en los registros (exámenes solicitados sin resultado, controles o derivaciones sin respuesta), en una frase.\n" +
  "No inventes datos: si algo no consta en los registros, no lo menciones.";

/** @param {unknown} value @param {number} max */
const cleanText = (value, max) =>
  String(value ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, max);

/** @param {number} ts */
function preconsultDayKey(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** @param {number} ts */
const startOfDayTs = (ts) => {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** @import { Attention } from "./types.js" */

/**
 * @typedef {{ n: number, last: number }} SourceCountStamp
 * @typedef {{
 *   att: SourceCountStamp,
 *   lab: SourceCountStamp | null,
 *   img: SourceCountStamp | null,
 *   exa: SourceCountStamp | null,
 *   rx: { n: number, sig: string } | null,
 * }} SourceFingerprint
 * @typedef {{ id: string, label: string, status: string, count?: number }} PreconsultSourceStatus
 * @typedef {{ since: number, reasons: string[] }} PreconsultOutdated
 * @typedef {{
 *   v: number,
 *   key: string,
 *   keys: string[],
 *   idCita: number,
 *   idUsuario: number,
 *   rutRaw: string,
 *   appointmentTs: number,
 *   summary: string,
 *   pending: string,
 *   fingerprint: SourceFingerprint | null,
 *   sources: PreconsultSourceStatus[],
 *   model: string,
 *   generatedAt: number,
 *   createdAt: number,
 *   updatedAt: number,
 *   outdated: PreconsultOutdated | null,
 * }} PreconsultDraft
 */

/**
 * Keys an attention or appointment row answers to: the appointment id when Eloísa
 * gives one, and patient + day as a fallback (rows read from the agenda table).
 * @param {Attention | null | undefined} att
 * @returns {string[]} most specific first; empty when the row cannot hold a draft
 */
export function getAppointmentKeys(att) {
  if (!att) return [];
  const keys = [];
  const idCita = Number(att.idCita || 0);
  if (idCita > 0) keys.push(`c${idCita}`);
  const rut = String(att.rutRaw || "").trim();
  const day = att.fechaTs > 0 ? preconsultDayKey(att.fechaTs) : "";
  if (rut && day) keys.push(`r${rut}-${day}`);
  return keys;
}

/** @param {Attention | null | undefined} att */
export function getAppointmentKey(att) {
  return getAppointmentKeys(att)[0] || "";
}

/**
 * Rows that can be prepared: a pending appointment from today on, or today's
 * attention while it is still open.
 * @param {Attention | null | undefined} att @param {number} [nowTs]
 */
export function isPreconsultCandidate(att, nowTs = Date.now()) {
  if (!att || !getAppointmentKey(att)) return false;
  if (!(att.fechaTs >= startOfDayTs(nowTs))) return false;
  if (att.isScheduledOnly) {
    return !["cancelado", "inasistente", "completado"].includes(String(att.appointmentStatus || ""));
  }
  return Boolean(att.flags?.abierta) && preconsultDayKey(att.fechaTs) === preconsultDayKey(nowTs);
}

/** The appointment was attended and its attention closed. @param {Attention | null | undefined} att */
export function isAttentionCompleted(att) {
  if (!att || att.isScheduledOnly) return false;
  if (att.flags?.abierta) return false;
  return String(att.appointmentStatus || "") === "completado";
}

/**
 * Snapshot of what a draft was written from. The appointment's own attention is
 * left out, so starting it on the day does not make the draft look stale.
 * @param {{
 *   attentions?: Attention[],
 *   appointment?: Attention | null,
 *   labs?: { count: number, lastTs: number } | null,
 *   imaging?: { count: number, lastTs: number } | null,
 *   exalab?: { count: number, lastTs: number } | null,
 *   farmacos?: string[] | null,
 * }} [input]  `null` for a source that could not be read
 */
export function buildSourceFingerprint({
  attentions = [],
  appointment = null,
  labs = null,
  imaging = null,
  exalab = null,
  farmacos = null,
} = {}) {
  const ownKeys = new Set(getAppointmentKeys(appointment));
  const previous = (Array.isArray(attentions) ? attentions : []).filter(
    (att) => att && !att.isScheduledOnly && att.id > 0 && !getAppointmentKeys(att).some((key) => ownKeys.has(key))
  );
  /** @param {{ count: number, lastTs: number } | null} source */
  const stamp = (source) =>
    source ? { n: Math.max(0, Number(source.count) || 0), last: Math.max(0, Number(source.lastTs) || 0) } : null;
  return {
    att: { n: previous.length, last: Math.max(0, ...previous.map((att) => Number(att.fechaTs || 0))) },
    lab: stamp(labs),
    img: stamp(imaging),
    exa: stamp(exalab),
    rx: Array.isArray(farmacos)
      ? { n: farmacos.length, sig: [...farmacos].map((name) => String(name).trim().toLowerCase()).sort().join("|") }
      : null,
  };
}

/**
 * Why a draft no longer matches the patient's data. A source that could not be
 * read on either side is not compared (unknown is not "changed").
 * @param {SourceFingerprint | null | undefined} before
 * @param {SourceFingerprint | null | undefined} after
 * @returns {string[]} human-readable reasons, empty when nothing new was found
 */
export function diffSourceFingerprint(before, after) {
  if (!before || !after) return [];
  const reasons = [];
  /** @param {SourceCountStamp | null | undefined} a @param {SourceCountStamp | null | undefined} b */
  const grew = (a, b) => Boolean(a && b && (b.n > a.n || b.last > a.last));
  if (grew(before.att, after.att)) reasons.push("nueva atención registrada");
  if (grew(before.lab, after.lab)) reasons.push("nuevo examen de laboratorio");
  if (grew(before.img, after.img)) reasons.push("nuevo informe de imágenes");
  if (grew(before.exa, after.exa)) reasons.push("nuevo examen en Exalab");
  if (before.rx && after.rx && before.rx.sig !== after.rx.sig) reasons.push("cambio en fármacos en uso");
  return reasons;
}

/**
 * @param {{
 *   att: Attention | null | undefined,
 *   summary?: string,
 *   pending?: string,
 *   fingerprint?: SourceFingerprint | null,
 *   sources?: PreconsultSourceStatus[],
 *   model?: string,
 *   generatedAt?: number,
 *   previous?: PreconsultDraft | null,
 *   now?: number,
 * }} input
 * @returns {PreconsultDraft | null}
 */
export function createPreconsultDraft({
  att,
  summary = "",
  pending = "",
  fingerprint = null,
  sources = [],
  model = "",
  generatedAt = 0,
  previous = null,
  now = Date.now(),
}) {
  const keys = getAppointmentKeys(att);
  if (!att || !keys.length) return null;
  return {
    v: PRECONSULT_DRAFT_VERSION,
    key: previous?.key || keys[0],
    keys: [...new Set([...(previous?.keys || []), ...keys])],
    idCita: Number(att.idCita || previous?.idCita || 0),
    idUsuario: Number(att.idUsuario || previous?.idUsuario || 0),
    rutRaw: String(att.rutRaw || previous?.rutRaw || ""),
    appointmentTs: Number(att.fechaTs || previous?.appointmentTs || 0),
    summary: cleanText(summary, PRECONSULT_SUMMARY_MAX_CHARS),
    pending: cleanText(pending, PRECONSULT_PENDING_MAX_CHARS),
    fingerprint: fingerprint || previous?.fingerprint || null,
    sources: Array.isArray(sources) && sources.length ? sources : previous?.sources || [],
    model: String(model || previous?.model || ""),
    generatedAt: Number(generatedAt || previous?.generatedAt || 0),
    createdAt: Number(previous?.createdAt || now),
    updatedAt: now,
    outdated: null,
  };
}

/**
 * Validates a decrypted draft; anything malformed is treated as absent.
 * @param {unknown} raw
 * @returns {PreconsultDraft | null}
 */
export function normalizePreconsultDraft(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  if (r.v !== PRECONSULT_DRAFT_VERSION) return null;
  const key = String(r.key || "");
  const appointmentTs = Number(r.appointmentTs || 0);
  if (!key || !(appointmentTs > 0)) return null;
  const keys = Array.isArray(r.keys) ? r.keys.map(String).filter(Boolean) : [];
  const rawOutdated =
    r.outdated && typeof r.outdated === "object"
      ? /** @type {Record<string, unknown>} */ (r.outdated)
      : null;
  const outdated =
    rawOutdated && Array.isArray(rawOutdated.reasons) && rawOutdated.reasons.length
      ? { since: Number(rawOutdated.since || 0), reasons: rawOutdated.reasons.map(String).slice(0, 6) }
      : null;
  return {
    v: PRECONSULT_DRAFT_VERSION,
    key,
    keys: keys.includes(key) ? keys : [key, ...keys],
    idCita: Number(r.idCita || 0),
    idUsuario: Number(r.idUsuario || 0),
    rutRaw: String(r.rutRaw || ""),
    appointmentTs,
    summary: cleanText(r.summary, PRECONSULT_SUMMARY_MAX_CHARS),
    pending: cleanText(r.pending, PRECONSULT_PENDING_MAX_CHARS),
    fingerprint:
      r.fingerprint && typeof r.fingerprint === "object"
        ? /** @type {SourceFingerprint} */ (r.fingerprint)
        : null,
    sources: Array.isArray(r.sources)
      ? /** @type {PreconsultSourceStatus[]} */ (r.sources.slice(0, 8))
      : [],
    model: String(r.model || ""),
    generatedAt: Number(r.generatedAt || 0),
    createdAt: Number(r.createdAt || 0),
    updatedAt: Number(r.updatedAt || 0),
    outdated,
  };
}

/** @param {{ outdated?: PreconsultOutdated | null } | null | undefined} draft @returns {"none" | "ready" | "outdated"} */
export function getPreconsultDraftState(draft) {
  if (!draft) return "none";
  return draft.outdated ? "outdated" : "ready";
}

/**
 * Safety deletion: true once the appointment date is more than `days` days old.
 * @param {{ appointmentTs: number }} draft @param {number} [nowTs] @param {number} [days]
 */
export function isPreconsultDraftExpired(draft, nowTs = Date.now(), days = PRECONSULT_SAFETY_DAYS) {
  const appointmentTs = Number(draft?.appointmentTs || 0);
  if (!(appointmentTs > 0)) return true;
  return startOfDayTs(nowTs) - startOfDayTs(appointmentTs) > days * DAY_MS;
}

/** Text for the clipboard and the anamnesis editor. @param {{ summary?: string, pending?: string } | null | undefined} draft */
export function composePreconsultText(draft) {
  if (!draft) return "";
  const parts = [];
  if (draft.summary) parts.push(draft.summary);
  if (draft.pending) parts.push(`Pendientes:\n${draft.pending}`);
  return parts.join("\n\n");
}

/**
 * Next appointment of the same day still without a draft ("Preparar y siguiente"):
 * the following ones in agenda order first, then the earlier ones.
 * @param {readonly Attention[]} rows candidate rows of any day
 * @param {Attention | null | undefined} current
 * @param {(att: Attention) => boolean} hasDraft
 * @returns {Attention | null}
 */
export function pickNextToPrepare(rows, current, hasDraft) {
  if (!current) return null;
  const day = preconsultDayKey(current.fechaTs);
  const currentKey = getAppointmentKey(current);
  const sameDay = (Array.isArray(rows) ? rows : [])
    .filter((att) => att && preconsultDayKey(att.fechaTs) === day && getAppointmentKey(att))
    .sort((a, b) => a.fechaTs - b.fechaTs);
  const index = sameDay.findIndex((att) => getAppointmentKey(att) === currentKey);
  const ordered = index >= 0 ? [...sameDay.slice(index + 1), ...sameDay.slice(0, index)] : sameDay;
  return ordered.find((att) => getAppointmentKey(att) !== currentKey && !hasDraft(att)) || null;
}
