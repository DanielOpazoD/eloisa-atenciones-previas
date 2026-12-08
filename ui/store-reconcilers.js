/**
 * Pure, mutation-free state initialization, memoization, and list-reconciliation
 * helpers extracted from `ui/store.js`.
 *
 * All live `state.*` mutations stay strictly inside `ui/store.js`.
 * Zero Chrome/DOM dependencies, zero explicit `any`.
 */

/** @import { Attention, SanitizedSession } from "../lib/clinical/types.js" */

/**
 * @typedef {Attention & { isUpcoming?: boolean }} StoreAttention
 * @typedef {{
 *   idUsuario: number,
 *   attentionId: number,
 *   idCita: number,
 *   patientName: string,
 *   rutFormatted: string,
 *   rutRaw: string,
 *   ageText: string,
 *   sexLabel: string,
 * }} PatientHistoryContext
 * @typedef {{
 *   has(key: number): boolean,
 *   get(key: number): { fullAttention?: unknown, detail?: unknown, idUsuario?: number } | undefined,
 *   set(key: number, value: { fullAttention?: unknown, detail?: unknown, idUsuario?: number }): unknown,
 *   delete(key: number): unknown,
 *   clear(): void,
 * }} AttentionLruCache
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 */

/**
 * Remembers the last result and recomputes only when an input changed (compared with ===).
 * `clear()` forgets it, so derived lists never keep clinical data alive after the source goes.
 * @template {readonly unknown[]} Args
 * @template T
 * @param {(...inputs: Args) => T} compute
 * @returns {((...inputs: Args) => T) & { clear: () => void }}
 */
export function memoizeLast(compute) {
  /** @type {Args | null} */
  let last = null;
  /** @type {T | undefined} */
  let value;
  const memo = Object.assign(
    /** @param {Args} inputs @returns {T} */
    (...inputs) => {
      const prev = last;
      if (!prev || prev.length !== inputs.length || inputs.some((v, i) => v !== prev[i])) {
        value = compute(...inputs);
        last = inputs;
      }
      return /** @type {T} */ (value);
    },
    {
      clear() {
        last = null;
        value = undefined;
      },
    }
  );
  return memo;
}

/**
 * Constructs the initial reactive store state object.
 * @param {{ detailCache: AttentionLruCache, fullAttCache: AttentionLruCache }} caches
 */
export function createInitialStoreState({ detailCache, fullAttCache }) {
  return {
    /** @type {SanitizedSession | null} */
    session: null,
    /** @type {{ rutRaw?: string, name?: string } | null} */
    activePatientOnScreen: null,
    activePatientDismissed: false,
    followActivePatient: false,

    /** @type {"mine" | "patientHistory"} */
    mode: "mine",

    // My attentions
    datePresetDays: 30,
    customFrom: "",
    customTo: "",
    /** @type {StoreAttention[]} */
    myAttentions: [],
    myRawCount: 0,
    myHitCap: false,
    /** Some 90-day windows failed on the last load: the list has a date gap. */
    myPartial: false,
    /** Session cache is on screen and the background revalidation failed. */
    myStale: false,
    myLoading: false,
    myError: "",

    // Own future agenda, loaded on demand above the list (memory only, never cached)
    /** @type {StoreAttention[]} */
    upcomingAttentions: [],
    /** Exclusive end of the future window already loaded (0 = nothing loaded). */
    upcomingThroughTs: 0,
    upcomingLoading: false,
    /** The "load the next two weeks?" question is on screen. */
    upcomingPrompt: false,

    // Patient full history drill-down
    /** @type {PatientHistoryContext | null} */
    patientContext: null,
    patientHistoryRangeDays: 365,
    patientHistoryOnlyMine: false,
    timelineOnlyMedical: false,
    /** @type {"individual" | "timeline"} */
    patientHistoryView: "individual",
    /** @type {StoreAttention[]} */
    patientAttentions: [],
    patientRawCount: 0,
    patientHitCap: false,
    patientPartial: false,
    patientLoading: false,
    patientError: "",

    // Filters & view
    searchQuery: "",
    /** @type {"chrono" | "patients"} */
    viewMode: "chrono",
    statusFilter: "",
    attentionTypeFilter: "",
    icFilter: "",
    openOnlyFilter: false,
    /** @type {Set<string>} */
    expandedPatients: new Set(),

    // Selection & Reader
    /** @type {number | null} */
    pinnedId: null,
    readerExpanded: false,
    privacyMode: false,
    /** @type {"light" | "dark" | "auto"} */
    theme: "light",
    /** @type {"compact" | "comfortable"} */
    density: "compact",
    splitRatio: 0.36,
    historySplitRatio: 0.30,

    // Bounded in-memory LRU caches (never persisted to disk)
    detailCache,
    fullAttCache,
  };
}

/**
 * Merges cached full-attention and detail payloads into a normalized attention immutably.
 * @param {StoreAttention | null | undefined} att
 * @param {{ clinical: ClinicalDomainApi, fullAttCache: AttentionLruCache, detailCache: AttentionLruCache }} deps
 * @returns {StoreAttention | null}
 */
export function applyCachedAttentionData(att, { clinical, fullAttCache, detailCache }) {
  if (!att) return null;
  /** @type {StoreAttention} */
  let out = att;
  if (fullAttCache.has(out.id)) {
    const fullCached = fullAttCache.get(out.id);
    if (fullCached) {
      out = clinical.mergeFullAttention(out, fullCached.fullAttention, fullCached.idUsuario || 0) || out;
    }
  }
  if (detailCache.has(out.id)) {
    const detCached = detailCache.get(out.id);
    if (detCached) {
      out = clinical.mergeAttentionDetail(out, detCached.detail, detCached.idUsuario || 0) || out;
    }
  }
  return out;
}

/**
 * Reconciles one loaded future window `[fromTs, throughTs)` into upcoming appointments.
 * @param {StoreAttention[]} existingUpcoming
 * @param {unknown[]} rawAppointments
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   session: SanitizedSession | null,
 *   fromTs: number,
 *   throughTs: number,
 *   replace?: boolean,
 * }} opts
 * @returns {{ nextUpcoming: StoreAttention[], addedCount: number }}
 */
export function buildMergedUpcomingList(
  existingUpcoming,
  rawAppointments,
  { clinical, session, fromTs, throughTs, replace = false }
) {
  const incoming = /** @type {StoreAttention[]} */ (
    clinical
      .mergeAttentionsWithScheduled([], rawAppointments, session)
      .filter((att) => att.isScheduledOnly && att.fechaTs >= fromTs && att.fechaTs < throughTs)
      .map((att) => ({ ...att, isUpcoming: true }))
  );
  const kept = replace ? [] : existingUpcoming;
  const seen = new Set(kept.map((att) => att.id));
  const added = incoming.filter((att) => !seen.has(att.id));
  const nextUpcoming = [...kept, ...added].sort((a, b) => b.fechaTs - a.fechaTs);
  return { nextUpcoming, addedCount: added.length };
}

/**
 * Reconciles a fresh recent-window fetch into existing attentions without losing
 * older cached records or hydrated documents.
 * @param {StoreAttention[]} existingMine
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   session: SanitizedSession | null,
 *   rawAttentions: unknown[],
 *   rawAppointments?: unknown[],
 *   windowFromTs: number,
 *   hydrate: (att: StoreAttention) => StoreAttention | null,
 * }} opts
 * @returns {StoreAttention[]}
 */
export function buildReconciledRecentList(
  existingMine,
  { clinical, session, rawAttentions, rawAppointments = [], windowFromTs, hydrate }
) {
  /** @type {Map<number, StoreAttention>} */
  const existingById = new Map();
  for (const att of existingMine) {
    if (att && att.id > 0) existingById.set(att.id, att);
  }

  /** @type {StoreAttention[]} */
  const freshNormalized = [];
  for (const raw of Array.isArray(rawAttentions) ? rawAttentions : []) {
    const norm = clinical.normalizeAttention(raw);
    if (norm) freshNormalized.push(norm);
  }

  /** @type {Set<number>} */
  const freshIds = new Set();
  /** @type {StoreAttention[]} */
  const mergedRecent = [];
  for (const fresh of freshNormalized) {
    freshIds.add(fresh.id);
    const reconciled = clinical.reconcileRevalidatedAttention(existingById.get(fresh.id), fresh);
    const hydrated = hydrate(reconciled);
    if (hydrated) mergedRecent.push(hydrated);
  }

  const preservedOlder = existingMine.filter(
    (att) => att && !freshIds.has(att.id) && att.fechaTs < windowFromTs
  );

  return /** @type {StoreAttention[]} */ (
    clinical.mergeAttentionsWithScheduled([...mergedRecent, ...preservedOlder], rawAppointments, session)
  );
}

/**
 * Produces a lightweight visual fingerprint for detecting live scheduled-list changes.
 * @param {StoreAttention[]} list
 */
function fingerprintScheduledList(list) {
  return list
    .map(
      (a) =>
        `${a.id}|${a.appointmentStatus || ""}|${a.rutRaw || ""}|${a.patientName || ""}|${a.horaShort || ""}`
    )
    .join("\n");
}

/**
 * Merges live DOM-read "Pacientes citados" rows within `[rangeFromTs, rangeToTs]` if changed.
 * @param {StoreAttention[]} existingMine
 * @param {unknown[]} rawAppointments
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   session: SanitizedSession | null,
 *   rangeFromTs?: number,
 *   rangeToTs?: number,
 * }} opts
 * @returns {StoreAttention[] | null}
 */
export function buildLiveScheduledMerge(
  existingMine,
  rawAppointments,
  { clinical, session, rangeFromTs = 0, rangeToTs = Infinity }
) {
  const incoming = (Array.isArray(rawAppointments) ? rawAppointments : []).filter(Boolean);
  if (!incoming.length) return null;

  const inRange = incoming.filter((raw) => {
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const dt = clinical.parseRayenDate(rec?.FechaHoraInicio || rec?.fechaHoraInicio || "");
    if (!dt) return false;
    const ts = dt.getTime();
    return ts >= rangeFromTs && ts <= rangeToTs;
  });
  if (!inRange.length) return null;

  const beforeFp = fingerprintScheduledList(existingMine);
  const merged = /** @type {StoreAttention[]} */ (
    clinical.mergeAttentionsWithScheduled(existingMine, inRange, session)
  );
  if (fingerprintScheduledList(merged) === beforeFp) return null;
  return merged;
}

/**
 * Resets `docsHydrated` on cached open encounters so padlock and document chips stay accurate.
 * @param {StoreAttention[]} existingMine
 * @param {ClinicalDomainApi} clinical
 * @returns {{ nextMine: StoreAttention[], openTargets: StoreAttention[], changed: boolean }}
 */
export function buildResetOpenHydrationList(existingMine, clinical) {
  /** @type {StoreAttention[]} */
  const openTargets = [];
  let changed = false;
  const nextMine = existingMine.map((att) => {
    const canReset =
      Boolean(att) &&
      Boolean(att.flags?.abierta) &&
      (!att.isScheduledOnly ||
        (typeof clinical.isHydratableScheduledOpen === "function" &&
          clinical.isHydratableScheduledOpen(att)));
    if (canReset && att.docsHydrated) {
      changed = true;
      const next = { ...att, docsHydrated: false };
      openTargets.push(next);
      return next;
    }
    if (canReset) openTargets.push(att);
    return att;
  });
  return { nextMine, openTargets, changed };
}

/**
 * Extracts compact `PatientHistoryContext` metadata from an encounter.
 * @param {StoreAttention} att
 * @returns {PatientHistoryContext}
 */
export function buildPatientContextFromAttention(att) {
  return {
    idUsuario: att.idUsuario || 0,
    attentionId: att.id,
    idCita: att.idCita,
    patientName: att.patientName,
    rutFormatted: att.rutFormatted,
    rutRaw: att.rutRaw,
    ageText: att.ageText,
    sexLabel: att.sexLabel,
  };
}

/**
 * Computes Eloísa Rayen API date parameters and `<input type="date">` values for a day span.
 * @param {number} days
 * @param {ClinicalDomainApi} clinical
 * @param {Date} [now]
 */
export function computeStoreDateRange(days, clinical, now = new Date()) {
  const to = new Date(now.getTime());
  const from = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  if (days > 0) from.setDate(from.getDate() - days);
  return {
    fromDate: clinical.formatRayenDateParam(from, false),
    toDate: clinical.formatRayenDateParam(to, true),
    fromInput: clinical.formatInputDate(from),
    toInput: clinical.formatInputDate(to),
  };
}
