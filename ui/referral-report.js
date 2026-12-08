/**
 * "Informe de derivación" action of the Resumen clínico: reads the optional external
 * sources (latest lab results, imaging reports — fail-closed, never prompting) and
 * opens the generated one-page PDF in the viewer, ready to print or attach.
 */

/** @import { Attention, SanitizedSession } from "../lib/clinical/types.js" */

/**
 * @typedef {{ ok: boolean, reason?: string, entries?: Array<{ date: string, label: string, abnormal: string[] }> }} ReferralLabSource
 * @typedef {{ ok: boolean, reason?: string, entries?: Array<{ date: string, label: string, text: string, impression?: string }> }} ReferralImagingSource
 * @typedef {ReturnType<typeof import("../lib/clinical/patient-summary.js").buildPatientLongitudinalSummary>} LongitudinalSummary
 *
 * @param {{
 *   pdfViewer: {
 *     openAsyncPdf: (opts: {
 *       title: string,
 *       loadingMessage: string,
 *       loadPdf: (ctx: { setProgress: (text: string) => void, isCurrent: () => boolean }) => Promise<Record<string, unknown> | null>,
 *     }) => unknown,
 *   },
 *   loadPdfLib: () => Promise<unknown>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   clinicalSources: {
 *     getLabResults: (att: Attention, opts?: { maxOrders?: number }) => Promise<ReferralLabSource>,
 *     getImagingReports: (att: Attention, opts?: { maxReports?: number }) => Promise<ReferralImagingSource>,
 *   },
 *   getSession?: () => SanitizedSession | null,
 * }} deps
 */
export function createReferralReportAction({ pdfViewer, loadPdfLib, clinical, clinicalSources, getSession = () => null }) {
  /**
   * @param {Attention | null | undefined} att patient context used to query the external sources
   * @param {LongitudinalSummary | null | undefined} summary `buildPatientLongitudinalSummary` result
   */
  function open(att, summary) {
    if (!summary) return;
    const patientName = summary.patient?.cleanName || summary.patient?.fullName || "Paciente";
    const title = `Informe de derivación · ${patientName}`;
    return pdfViewer.openAsyncPdf({
      title,
      loadingMessage: "Preparando informe de derivación…",
      loadPdf: async ({ setProgress, isCurrent }) => {
        const limits = clinical.REFERRAL_LIMITS;
        setProgress("Consultando laboratorio e imágenes…");
        const unavailable = (/** @type {string} */ reason) => ({ ok: false, reason });
        const [labs, imaging] = await Promise.all([
          att
            ? clinicalSources.getLabResults(att, { maxOrders: limits.labOrders }).catch(() => unavailable("SYSLAB no disponible"))
            : null,
          att
            ? clinicalSources.getImagingReports(att, { maxReports: limits.imaging }).catch(() => unavailable("MMRAD no disponible"))
            : null,
        ]);
        if (!isCurrent()) return null;
        const session = getSession();
        const model = clinical.buildReferralReportModel({
          summary,
          labs,
          imaging,
          nodeName: session?.nodeName || "Hospital Hanga Roa",
          doctorName: session?.doctorName || "",
          generatedAt: clinical.formatDisplayDateTime(new Date()),
        });
        setProgress("Generando PDF…");
        const pdfLib = await loadPdfLib();
        const { bytes } = await clinical.renderReferralReportPdf({ pdfLib, model });
        return {
          ok: true,
          bytes,
          title,
          fileName: clinical.buildReferralReportFileName(summary.patient?.fullName || patientName),
        };
      },
    });
  }

  return { open };
}
