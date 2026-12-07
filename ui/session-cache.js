/**
 * RAM-only session cache backed by browser session storage (never written to disk).
 * Scoped strictly to (nodeId, fnpId), bounded by TTL, range count, and byte budget,
 * and strips reconstructible searchIndex/loading fields to halve RAM footprint.
 */

export const SESSION_CACHE_KEY = "eloisa_ap_session_ram_v1";
export const SESSION_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const MAX_CACHED_RANGES = 2;
export const MAX_CACHE_BYTES = 4_500_000; // safe margin under Chrome's 10 MB session quota

/** @param {number | string} n */
function pad2(n) {
  return String(n).padStart(2, "0");
}

/** @param {number} ts */
function getLocalDayStamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

/** @param {any} session */
export function buildScopeKey(session) {
  if (!session || !session.loggedIn) return "";
  const nodeId = Number(session.nodeId || 0);
  const fnpId = Number(session.fnpId || 0);
  if (!(nodeId > 0) || !(fnpId > 0)) return "";
  return `${nodeId}:${fnpId}`;
}

/** @param {{ datePresetDays: number, fromDate?: string, toDate?: string }} range @param {number} [nowTs] */
export function buildRangeKey({ datePresetDays, fromDate, toDate }, nowTs = Date.now()) {
  const preset = Number(datePresetDays);
  if (preset >= 0) {
    return `preset:${preset}:${getLocalDayStamp(nowTs)}`;
  }
  return `custom:${String(fromDate || "").trim()}|${String(toDate || "").trim()}`;
}

/** @param {any} att */
function stripTransientForCache(att) {
  if (!att || typeof att !== "object") return null;
  const { searchIndex: _s, detailLoading: _l, detailError: _e, ...rest } = att;
  return rest;
}

/** @param {any} raw @param {any} clinical */
function rehydrateAttention(raw, clinical) {
  if (!raw || typeof raw !== "object") return null;
  const att = {
    ...raw,
    detailLoading: false,
    detailError: "",
    searchIndex: "",
  };
  att.searchIndex = clinical.buildSearchIndex(att);
  return att;
}

/** @param {any} obj */
function estimatePayloadBytes(obj) {
  try {
    return JSON.stringify(obj).length * 2;
  } catch {
    return Infinity;
  }
}

/**
 * @param {{
 *   load: (key: string) => Promise<any>,
 *   save: (key: string, value: any) => Promise<boolean>,
 *   clear: () => Promise<void>,
 *   clinical: any,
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

  /** @param {{ session: any, datePresetDays: number, fromDate?: string, toDate?: string }} req */
  async function readRange({ session, datePresetDays, fromDate, toDate }) {
    const scope = buildScopeKey(session);
    if (!scope) return null;

    const blob = await load(SESSION_CACHE_KEY);
    if (!blob || typeof blob !== "object") return null;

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

    const attentions = entry.attentions
      .map((/** @type {any} */ item) => rehydrateAttention(item, clinical))
      .filter(Boolean);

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
   *   session: any,
   *   datePresetDays: number,
   *   fromDate?: string,
   *   toDate?: string,
   *   attentions: any[],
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
      .filter(Boolean);

    const existing = await load(SESSION_CACHE_KEY);
    const sameAppVersion =
      !normalizedAppVersion ||
      String(existing?.appVersion || "") === normalizedAppVersion;
    /** @type {Record<string, any>} */
    const nextRanges =
      existing &&
      typeof existing === "object" &&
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
