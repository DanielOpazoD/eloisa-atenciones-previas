/**
 * Stable facade re-exporting all Hospital Hanga Roa clinical order helpers:
 * - orders-common.js: patient naming, dates/age, order drafts, PDF helpers
 * - orders-lab.js: laboratory exam catalog, aliases, groups, printable HTML
 * - orders-imaging.js: 3 official imaging forms, overlays, pdf-lib filler & merger
 */
export * from "./orders-common.js";
export * from "./order-signing.js";
export * from "./orders-lab.js";
export * from "./orders-imaging.js";
