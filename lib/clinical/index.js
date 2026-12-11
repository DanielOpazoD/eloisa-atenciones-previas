/**
 * Unified ES Module facade for clinical domain logic.
 * Pure, framework-free, zero-build-step (native Chrome ESM + Node 22 ESM).
 */
import Contracts from "./contracts.js";

export * from "./coercion.js";
export * from "./formatters.js";
export * from "./prescriptions.js";
export * from "./normalizer.js";
export * from "./scheduled.js";
export * from "./documents.js";
export * from "./queries.js";
export * from "./patient-summary.js";
export * from "./patient-profile.js";
export * from "./orders.js";
export * from "./pdf-text.js";
export * from "./pdf-merge.js";
export * from "./pdf-viewer-text.js";
export * from "./record-export.js";
export * from "./referral-report.js";
export * from "./deidentify.js";
export * from "./ai-context.js";
export * from "./ai-sources.js";
export * from "./ai-providers.js";
export * from "./write-contracts.js";
export * from "./preconsult.js";
export * from "./record-updates.js";
export * from "./lab-trends.js";
export * from "./snippets.js";
export * from "./clinical-tasks.js";
export * from "./visor-ssmo.js";
export * from "./medication-schedule.js";
export * from "./activity-ges.js";
export * from "./sic-interconsult.js";
export * from "./rayen-lab-oap.js";
export * from "./drug-arsenal-hhr.js";
export * from "./drug-arsenal.js";
export * from "./fichamedico.js";
export * from "./urgencia.js";

export const {
  ACTIONS,
  ERROR_CODES,
  isSessionLost,
  RUNTIME_EVENTS,
  APPOINTMENT_STATUSES,
  RAYEN_TIME_UNITS,
  getRayenTimeUnit,
  formatPrescriptionPosologySummary,
  buildDrugSearchQueries,
  matchArticleOption,
  normalizePreviousRecipesCatalog,
  DIAGNOSIS_STATUS_LABELS,
  normalizePreviousDiagnosesCatalog,
  buildDiagnosisSearchQueries,
  matchDiagnosisOption,
  formatActiveMedsBriefList,
  classifyAppointmentStatus,
  buildScheduledAppointmentsWindow,
  formatRayenDateParam,
  formatRayenDateTimeNow,
  parseRayenDay,
  splitRayenDateRange,
  buildDayWindowAroundRayenDate,
  extractUserIdFromRecord,
  computeIsOpenAttention,
  buildHistorialPayload,
  serializeReportParams,
  buildReportParams,
  extractEditableOpenAttention,
  buildSaveAnamnesisPayload,
  buildGestorDocumentoUrl,
} = Contracts;
