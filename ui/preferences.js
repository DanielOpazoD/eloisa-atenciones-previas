// @ts-check
/**
 * View preferences that travel with the clinician (browser sync storage and the optional
 * account): which values exist, which are valid, and their stored shape. No clinical data.
 */

export const PREFS_KEY = "eloisa_ap_prefs_v1";

export const THEMES = /** @type {const} */ (["light", "dark", "auto"]);
export const DENSITIES = /** @type {const} */ (["compact", "comfortable"]);
const VIEW_MODES = /** @type {const} */ (["chrono", "patients"]);
/** A stored split outside this range is a leftover from an older layout and is ignored. */
const SPLIT_BOUNDS = [0.2, 0.78];

/**
 * @typedef {(typeof THEMES)[number]} ThemePreference
 * @typedef {(typeof DENSITIES)[number]} DensityPreference
 * @typedef {(typeof VIEW_MODES)[number]} ViewModePreference
 * @typedef {{
 *   datePresetDays?: number,
 *   viewMode?: ViewModePreference,
 *   splitRatio?: number,
 *   historySplitRatio?: number,
 *   followActivePatient?: boolean,
 *   theme?: ThemePreference,
 *   density?: DensityPreference,
 * }} ViewPreferences
 */

/** @param {unknown} v @returns {v is number} */
const isSplit = (v) => typeof v === "number" && v >= SPLIT_BOUNDS[0] && v <= SPLIT_BOUNDS[1];

/** @template {string} T @param {readonly T[]} list @param {unknown} v @returns {v is T} */
const isOneOf = (list, v) => typeof v === "string" && list.some((item) => item === v);

/**
 * The valid subset of stored preferences; unknown, legacy and out-of-range values are dropped.
 * @param {unknown} prefs
 * @returns {ViewPreferences}
 */
export function sanitizePreferences(prefs) {
  if (!prefs || typeof prefs !== "object") return {};
  const raw = /** @type {Record<string, unknown>} */ (prefs);
  /** @type {ViewPreferences} */
  const out = {};
  if (typeof raw.datePresetDays === "number") out.datePresetDays = raw.datePresetDays;
  if (isOneOf(VIEW_MODES, raw.viewMode)) out.viewMode = raw.viewMode;
  if (isSplit(raw.splitRatio)) out.splitRatio = raw.splitRatio;
  if (isSplit(raw.historySplitRatio)) out.historySplitRatio = raw.historySplitRatio;
  if (typeof raw.followActivePatient === "boolean") out.followActivePatient = raw.followActivePatient;
  if (isOneOf(THEMES, raw.theme)) out.theme = raw.theme;
  if (isOneOf(DENSITIES, raw.density)) out.density = raw.density;
  return out;
}

/**
 * What is stored. Privacy mode is deliberately absent: it never outlives the panel.
 * @param {ViewPreferences} state
 * @returns {ViewPreferences}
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

/** @param {string} theme cycles light, dark, auto, light */
export function nextTheme(theme) {
  const idx = THEMES.findIndex((t) => t === theme);
  return THEMES[(idx + 1) % THEMES.length];
}
