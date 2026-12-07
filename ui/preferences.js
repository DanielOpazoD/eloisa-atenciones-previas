// @ts-check
/**
 * View preferences that travel with the clinician (browser sync storage and the optional
 * account): which values exist, which are valid, and their stored shape. No clinical data.
 */

export const PREFS_KEY = "eloisa_ap_prefs_v1";

export const THEMES = /** @type {const} */ (["light", "dark", "auto"]);
export const DENSITIES = /** @type {const} */ (["compact", "comfortable"]);
const VIEW_MODES = ["chrono", "patients"];
/** A stored split outside this range is a leftover from an older layout and is ignored. */
const SPLIT_BOUNDS = [0.2, 0.78];

/** @param {unknown} v */
const isSplit = (v) => typeof v === "number" && v >= SPLIT_BOUNDS[0] && v <= SPLIT_BOUNDS[1];

/**
 * The valid subset of stored preferences; unknown, legacy and out-of-range values are dropped.
 * @param {any} prefs
 * @returns {Record<string, any>}
 */
export function sanitizePreferences(prefs) {
  if (!prefs || typeof prefs !== "object") return {};
  /** @type {Record<string, any>} */
  const out = {};
  if (typeof prefs.datePresetDays === "number") out.datePresetDays = prefs.datePresetDays;
  if (VIEW_MODES.includes(prefs.viewMode)) out.viewMode = prefs.viewMode;
  if (isSplit(prefs.splitRatio)) out.splitRatio = prefs.splitRatio;
  if (isSplit(prefs.historySplitRatio)) out.historySplitRatio = prefs.historySplitRatio;
  if (typeof prefs.followActivePatient === "boolean") out.followActivePatient = prefs.followActivePatient;
  if (THEMES.includes(prefs.theme)) out.theme = prefs.theme;
  if (DENSITIES.includes(prefs.density)) out.density = prefs.density;
  return out;
}

/**
 * What is stored. Privacy mode is deliberately absent: it never outlives the panel.
 * @param {any} state
 */
export function serializePreferences(state) {
  return {
    datePresetDays: state.datePresetDays,
    viewMode: state.viewMode,
    splitRatio: state.splitRatio,
    historySplitRatio: state.historySplitRatio,
    followActivePatient: state.followActivePatient,
    theme: state.theme,
    density: state.density,
  };
}

/** @param {string} theme light → dark → auto → light */
export function nextTheme(theme) {
  const idx = THEMES.indexOf(/** @type {any} */ (theme));
  return THEMES[(idx + 1) % THEMES.length];
}
