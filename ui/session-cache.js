/**
 * RAM-only session cache backed by browser session storage (never written to disk).
 * Scoped strictly to (nodeId, fnpId), bounded by TTL, range count, and byte budget,
 * and strips reconstructible searchIndex/loading fields to halve RAM footprint.
 */

export const SESSION_CACHE_KEY = "eloisa_ap_session_ram_v1";
const SESSION_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const MAX_CACHED_RANGES = 2;
const MAX_CACHE_BYTES = 4_500_000; // safe margin under Chrome's 10 MB session quota

/** @param {number | string} n */
function pad2(n) {
  return String(n).padStart(2, "0");
}

/** @param {number} ts */
function getLocalDayStamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").SanitizedSession} SanitizedSession
 * @typedef {Omit<Attention, "searchIndex" | "detailLoading" | "detailError">} CompactAttention
 * @typedef {{
 *   savedAt?: number,
 *   rawCount?: number,
 *   hitCap?: boolean,
 *   attentions?: unknown[],
 * }} CachedRangeEntry
 * @typedef {{
 *   version?: number,
 *   appVersion?: string,
 *   scope?: string,
 *   ranges?: Record<string, CachedRangeEntry>,
 * }} SessionCacheBlob
 * @typedef {{
 *   buildSearchIndex: (att: Attention) => string,
 * }} SessionCacheClinicalApi
 */

/** @param {SanitizedSession | null | undefined} session */
function buildScopeKey(session) {
  if (!session || !session.loggedIn) return "";
  const nodeId = Number(session.nodeId || 0);
  const fnpId = Number(session.fnpId || 0);
  if (!(nodeId > 0) || !(fnpId > 0)) return "";
  return `${nodeId}:${fnpId}`;
}

/** @param {{ datePresetDays: number, fromDate?: string, toDate?: string }} range @param {number} [nowTs] */
function buildRangeKey({ datePresetDays, fromDate, toDate }, nowTs = Date.now()) {
  const preset = Number(datePresetDays);
  if (preset >= 0) {
    return `preset:${preset}:${getLocalDayStamp(nowTs)}`;
  }
  return `custom:${String(fromDate || "").trim()}|${String(toDate || "").trim()}`;
}

/**
 * @param {Attention | null | undefined} att
 * @returns {CompactAttention | null}
 */
function stripTransientForCache(att) {
  if (!att || typeof att !== "object") return null;
  const { searchIndex: _s, detailLoading: _l, detailError: _e, ...rest } = att;
  return rest;
}

/**
 * @param {unknown} raw
 * @param {SessionCacheClinicalApi} clinical
 * @returns {Attention | null}
 */
function rehydrateAttention(raw, clinical) {
  if (!raw || typeof raw !== "object") return null;
  const att = /** @type {Attention} */ ({
    .../** @type {Record<string, unknown>} */ (raw),
    detailLoading: false,
    detailError: "",
    searchIndex: "",
  });
  att.searchIndex = clinical.buildSearchIndex(att);
  return att;
}

/** @param {unknown} obj */
function estimatePayloadBytes(obj) {
  try {
    return JSON.stringify(obj).length * 2;
  } catch {
    return Infinity;
  }
}

/**
 * @param {{
 *   load: (key: string) => Promise<unknown>,
 *   save: (key: string, value: unknown) => Promise<boolean>,
 *   clear: () => Promise<void>,
 *   clinical: SessionCacheClinicalApi,
 *   appVersion?: string,
 *   now?: () => number,
 *   ttlMs?: number,
 *   maxRanges?: number,
 *   maxBytes?: number,
 * }} opts
 */
export function createSessionCache({
  load,
  save,
  clear,
  clinical,
  appVersion = "",
  now = () => Date.now(),
  ttlMs = SESSION_CACHE_TTL_MS,
  maxRanges = MAX_CACHED_RANGES,
  maxBytes = MAX_CACHE_BYTES,
}) {
  const normalizedAppVersion = String(appVersion || "").trim();

  async function purge() {
    await clear();
  }

  /** @param {{ session: SanitizedSession | null | undefined, datePresetDays: number, fromDate?: string, toDate?: string }} req */
  async function readRange({ session, datePresetDays, fromDate, toDate }) {
    const scope = buildScopeKey(session);
    if (!scope) return null;

    const rawBlob = await load(SESSION_CACHE_KEY);
    if (!rawBlob || typeof rawBlob !== "object") return null;
    const blob = /** @type {SessionCacheBlob} */ (rawBlob);

    // Auto-invalidate RAM cache when the extension upgrades to a new version (new normalizer/hydration rules)
    if (normalizedAppVersion && String(blob.appVersion || "") !== normalizedAppVersion) {
      await clear();
      return null;
    }

    // Strict clinician/node isolation: wipe immediately if another clinician signed in
    if (blob.scope !== scope) {
      await clear();
      return null;
    }

    const nowTs = now();
    const rangeKey = buildRangeKey({ datePresetDays, fromDate, toDate }, nowTs);
    const entry = blob.ranges && blob.ranges[rangeKey];
    if (!entry || !Array.isArray(entry.attentions)) return null;

    const ageMs = nowTs - Number(entry.savedAt || 0);
    if (ageMs < 0 || ageMs > ttlMs) return null;

    /** @type {Attention[]} */
    const attentions = [];
    for (const item of entry.attentions) {
      const hydrated = rehydrateAttention(item, clinical);
      if (hydrated) attentions.push(hydrated);
    }

    return {
      attentions,
      rawCount: Number(entry.rawCount || attentions.length),
      hitCap: Boolean(entry.hitCap),
      savedAt: Number(entry.savedAt || 0),
      ageMs,
    };
  }

  /**
   * @param {{
   *   session: SanitizedSession | null | undefined,
   *   datePresetDays: number,
   *   fromDate?: string,
   *   toDate?: string,
   *   attentions: Attention[],
   *   rawCount?: number,
   *   hitCap?: boolean,
   * }} params
   */
  async function writeRange({
    session,
    datePresetDays,
    fromDate,
    toDate,
    attentions,
    rawCount,
    hitCap,
  }) {
    const scope = buildScopeKey(session);
    if (!scope) return false;

    const nowTs = now();
    const rangeKey = buildRangeKey({ datePresetDays, fromDate, toDate }, nowTs);
    const compactAtts = (Array.isArray(attentions) ? attentions : [])
      .map(stripTransientForCache)
      .filter((item) => item !== null);

    const rawExisting = await load(SESSION_CACHE_KEY);
    const existing =
      rawExisting && typeof rawExisting === "object"
        ? /** @type {SessionCacheBlob} */ (rawExisting)
        : null;
    const sameAppVersion =
      !normalizedAppVersion ||
      String(existing?.appVersion || "") === normalizedAppVersion;
    /** @type {Record<string, CachedRangeEntry>} */
    const nextRanges =
      existing &&
      sameAppVersion &&
      existing.scope === scope &&
      existing.ranges
        ? { ...existing.ranges }
        : {};

    // Prune expired ranges before writing
    for (const [k, v] of Object.entries(nextRanges)) {
      if (!v || nowTs - Number(v.savedAt || 0) > ttlMs) {
        delete nextRanges[k];
      }
    }

    nextRanges[rangeKey] = {
      savedAt: nowTs,
      rawCount: Number(rawCount || compactAtts.length),
      hitCap: Boolean(hitCap),
      attentions: compactAtts,
    };

    // Enforce bounded number of cached ranges (keep newest)
    const keysByNewest = Object.keys(nextRanges).sort(
      (a, b) => Number(nextRanges[b]?.savedAt || 0) - Number(nextRanges[a]?.savedAt || 0)
    );
    for (const staleKey of keysByNewest.slice(maxRanges)) {
      delete nextRanges[staleKey];
    }

    const baseMeta = {
      version: 1,
      ...(normalizedAppVersion ? { appVersion: normalizedAppVersion } : {}),
      scope,
    };
    let payload = { ...baseMeta, ranges: nextRanges };

    // Enforce byte budget: drop older ranges first; skip caching if even single range exceeds budget
    if (estimatePayloadBytes(payload) > maxBytes) {
      const single = { ...baseMeta, ranges: { [rangeKey]: nextRanges[rangeKey] } };
      if (estimatePayloadBytes(single) > maxBytes) {
        return false;
      }
      payload = single;
    }

    const ok = await save(SESSION_CACHE_KEY, payload);
    if (!ok) {
      // Fallback: clear session cache and retry storing only the active range
      await clear();
      return await save(SESSION_CACHE_KEY, {
        ...baseMeta,
        ranges: { [rangeKey]: nextRanges[rangeKey] },
      });
    }
    return true;
  }

  return {
    readRange,
    writeRange,
    purge,
  };
}
