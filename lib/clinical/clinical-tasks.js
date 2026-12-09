// @ts-check
/**
 * Pure clinical follow-up tasks domain ("Pendientes Clínicos").
 * Zero DOM, zero storage, zero network — every persisted record is sealed with
 * the clinician's personal E2EE account key before touching storage or Firebase.
 */

import { normalizeRut, formatRut } from "./formatters.js";

/** @import { Attention } from "./types.js" */

export const MAX_TASK_TITLE_LEN = 160;
export const MAX_TASK_NOTE_LEN = 400;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const CLINICAL_TASK_PRESETS = Object.freeze([
  "Revisar biopsia",
  "Revisar TAC",
  "Revisar Exalab",
  "Revisar SYSLAB",
  "Control telefónico",
  "Revisar interconsulta",
]);

export const CLINICAL_TASK_DUE_PRESETS = Object.freeze([
  { id: "today", label: "Hoy", days: 0 },
  { id: "3d", label: "3 días", days: 3 },
  { id: "7d", label: "7 días", days: 7 },
  { id: "14d", label: "14 días", days: 14 },
  { id: "30d", label: "30 días", days: 30 },
]);

/**
 * @typedef {{
 *   patientKey: string,
 *   idUsuario: number,
 *   rutRaw: string,
 *   rutFormatted: string,
 *   patientName: string,
 * }} ClinicalTaskPatientRef
 *
 * @typedef {{
 *   id: string,
 *   patientKey: string,
 *   idUsuario: number,
 *   rutRaw: string,
 *   rutFormatted: string,
 *   patientName: string,
 *   title: string,
 *   note: string,
 *   dueAt: number,
 *   status: "open" | "done",
 *   createdAt: number,
 *   updatedAt: number,
 *   doneAt: number,
 * }} ClinicalTask
 *
 * @typedef {{
 *   bucket: "done" | "overdue" | "today" | "upcoming" | "nodate",
 *   label: string,
 *   tone: "done" | "danger" | "warn" | "info" | "muted",
 *   daysDelta: number | null,
 * }} ClinicalTaskDueState
 *
 * @typedef {{
 *   total: number,
 *   openCount: number,
 *   overdueCount: number,
 *   todayCount: number,
 *   urgentCount: number,
 *   doneCount: number,
 * }} ClinicalTasksSummary
 */

/** @param {number} ts */
function startOfLocalDay(ts) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * Computes a stable local-noon timestamp N calendar days from `now` so DST shifts
 * never change the calendar day across devices.
 * @param {number} days
 * @param {number} [now]
 */
export function computeDueTimestampFromDays(days, now = Date.now()) {
  const safeDays = Number.isFinite(days) ? Math.trunc(days) : 0;
  const base = new Date(now);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + safeDays, 12, 0, 0, 0).getTime();
}

/**
 * Formats an epoch timestamp as `YYYY-MM-DD` for `<input type="date">`.
 * @param {number} ts
 */
export function formatDueDateInput(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Parses `YYYY-MM-DD` from `<input type="date">` into a stable local-noon timestamp (or 0 if invalid).
 * @param {string} raw
 */
export function parseDueDateInput(raw) {
  const match = String(raw || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return 0;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getFullYear() !== year ||
    dt.getMonth() !== month - 1 ||
    dt.getDate() !== day
  ) {
    return 0;
  }
  return dt.getTime();
}

/**
 * Extracts a normalized patient reference from an Attention (or empty ref for general tasks).
 * @param {Partial<Attention> | null | undefined} att
 * @returns {ClinicalTaskPatientRef}
 */
export function buildClinicalTaskPatientRef(att) {
  if (!att || typeof att !== "object") {
    return { patientKey: "", idUsuario: 0, rutRaw: "", rutFormatted: "", patientName: "" };
  }
  const idUsuario = Number(att.idUsuario || 0);
  const safeId = Number.isFinite(idUsuario) && idUsuario > 0 ? Math.trunc(idUsuario) : 0;
  const rutRaw = normalizeRut(att.rutRaw || att.rutFormatted || "");
  const rutFormatted = String(att.rutFormatted || "").trim() || (rutRaw ? formatRut(rutRaw) : "");
  const patientName = String(att.patientName || "").trim().slice(0, 120);
  const patientKey = safeId > 0 ? `u:${safeId}` : rutRaw ? `r:${rutRaw}` : "";
  return { patientKey, idUsuario: safeId, rutRaw, rutFormatted, patientName };
}

/**
 * Generates an opaque, collision-resistant task id (no PHI).
 * @param {number} [now]
 */
export function createClinicalTaskId(now = Date.now()) {
  const stamp = Math.max(0, Math.trunc(now)).toString(36);
  let rand = "";
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    const buf = new Uint8Array(6);
    globalThis.crypto.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(36).slice(2, 12).padEnd(10, "0");
  }
  return `ct_${stamp}_${rand}`;
}

/**
 * Validates and normalizes a clinical task payload. Returns null if invalid or empty title.
 * @param {unknown} raw
 * @param {number} [now]
 * @returns {ClinicalTask | null}
 */
export function normalizeClinicalTask(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const title = String(rec.title || "").replace(/\s+/g, " ").trim().slice(0, MAX_TASK_TITLE_LEN);
  if (!title) return null;

  const id = String(rec.id || "").trim() || createClinicalTaskId(now);
  const note = String(rec.note || "").replace(/\r\n/g, "\n").trim().slice(0, MAX_TASK_NOTE_LEN);
  const idUsuarioNum = Number(rec.idUsuario || 0);
  const idUsuario = Number.isFinite(idUsuarioNum) && idUsuarioNum > 0 ? Math.trunc(idUsuarioNum) : 0;
  const rutRaw = normalizeRut(String(rec.rutRaw || rec.rutFormatted || ""));
  const rutFormatted = String(rec.rutFormatted || "").trim() || (rutRaw ? formatRut(rutRaw) : "");
  const patientName = String(rec.patientName || "").trim().slice(0, 120);
  const explicitKey = String(rec.patientKey || "").trim();
  const patientKey = explicitKey || (idUsuario > 0 ? `u:${idUsuario}` : rutRaw ? `r:${rutRaw}` : "");

  const dueNum = Number(rec.dueAt || 0);
  const dueAt = Number.isFinite(dueNum) && dueNum > 0 ? Math.trunc(dueNum) : 0;
  const status = rec.status === "done" ? "done" : "open";
  const createdNum = Number(rec.createdAt || 0);
  const createdAt = Number.isFinite(createdNum) && createdNum > 0 ? Math.trunc(createdNum) : now;
  const updatedNum = Number(rec.updatedAt || 0);
  const updatedAt = Number.isFinite(updatedNum) && updatedNum > 0 ? Math.trunc(updatedNum) : createdAt;
  const doneNum = Number(rec.doneAt || 0);
  const doneAt = status === "done" ? (Number.isFinite(doneNum) && doneNum > 0 ? Math.trunc(doneNum) : updatedAt) : 0;

  return {
    id,
    patientKey,
    idUsuario,
    rutRaw,
    rutFormatted,
    patientName,
    title,
    note,
    dueAt,
    status,
    createdAt,
    updatedAt,
    doneAt,
  };
}

/**
 * Classifies a task's due date relative to today (local calendar days).
 * @param {Pick<ClinicalTask, "status" | "dueAt">} task
 * @param {number} [now]
 * @returns {ClinicalTaskDueState}
 */
export function classifyTaskDue(task, now = Date.now()) {
  if (task.status === "done") {
    return { bucket: "done", label: "Cerrado", tone: "done", daysDelta: null };
  }
  if (!task.dueAt || !Number.isFinite(task.dueAt) || task.dueAt <= 0) {
    return { bucket: "nodate", label: "Sin fecha", tone: "muted", daysDelta: null };
  }
  const todayStart = startOfLocalDay(now);
  const dueStart = startOfLocalDay(task.dueAt);
  const delta = Math.round((dueStart - todayStart) / DAY_MS);

  if (delta < 0) {
    const ago = Math.abs(delta);
    const label = ago === 1 ? "Vencido ayer" : `Vencido hace ${ago} d`;
    return { bucket: "overdue", label, tone: "danger", daysDelta: delta };
  }
  if (delta === 0) {
    return { bucket: "today", label: "Hoy", tone: "warn", daysDelta: 0 };
  }
  if (delta === 1) {
    return { bucket: "upcoming", label: "Mañana", tone: "info", daysDelta: 1 };
  }
  if (delta <= 14) {
    return { bucket: "upcoming", label: `En ${delta} días`, tone: "info", daysDelta: delta };
  }
  const d = new Date(task.dueAt);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return { bucket: "upcoming", label: `${dd}-${mm}`, tone: "info", daysDelta: delta };
}

/** @param {ClinicalTaskDueState["bucket"]} bucket */
function bucketRank(bucket) {
  if (bucket === "overdue") return 0;
  if (bucket === "today") return 1;
  if (bucket === "upcoming") return 2;
  if (bucket === "nodate") return 3;
  return 4;
}

/**
 * Sorts tasks: open overdue → today → upcoming (soonest first) → no date (newest first) → done (most recently closed first).
 * @param {readonly ClinicalTask[]} tasks
 * @param {number} [now]
 * @returns {ClinicalTask[]}
 */
export function sortClinicalTasks(tasks, now = Date.now()) {
  return [...tasks].sort((a, b) => {
    const ca = classifyTaskDue(a, now);
    const cb = classifyTaskDue(b, now);
    const ra = bucketRank(ca.bucket);
    const rb = bucketRank(cb.bucket);
    if (ra !== rb) return ra - rb;
    if (ca.bucket === "done") return (b.doneAt || b.updatedAt) - (a.doneAt || a.updatedAt);
    if (ca.bucket === "overdue" || ca.bucket === "today" || ca.bucket === "upcoming") {
      if (a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
    }
    return b.updatedAt - a.updatedAt;
  });
}

/**
 * Counts open, overdue, due-today, urgent and closed tasks for badges and filters.
 * @param {readonly ClinicalTask[]} tasks
 * @param {number} [now]
 * @returns {ClinicalTasksSummary}
 */
export function summarizeClinicalTasks(tasks, now = Date.now()) {
  let openCount = 0;
  let overdueCount = 0;
  let todayCount = 0;
  let doneCount = 0;
  for (const task of tasks) {
    if (task.status === "done") {
      doneCount += 1;
      continue;
    }
    openCount += 1;
    const due = classifyTaskDue(task, now);
    if (due.bucket === "overdue") overdueCount += 1;
    else if (due.bucket === "today") todayCount += 1;
  }
  return {
    total: tasks.length,
    openCount,
    overdueCount,
    todayCount,
    urgentCount: overdueCount + todayCount,
    doneCount,
  };
}

/**
 * True when a clinical task belongs to the given attention/patient.
 * @param {Pick<ClinicalTask, "idUsuario" | "rutRaw" | "patientKey">} task
 * @param {Partial<Attention> | null | undefined} att
 */
export function matchesClinicalTaskPatient(task, att) {
  if (!task || !att) return false;
  const ref = buildClinicalTaskPatientRef(att);
  if (task.idUsuario > 0 && ref.idUsuario > 0) return task.idUsuario === ref.idUsuario;
  if (task.rutRaw && ref.rutRaw) return task.rutRaw === ref.rutRaw;
  return Boolean(task.patientKey && ref.patientKey && task.patientKey === ref.patientKey);
}
