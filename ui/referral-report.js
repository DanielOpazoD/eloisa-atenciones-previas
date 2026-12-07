/**
 * "Informe de derivación" action of the Resumen clínico: reads the optional external
 * sources (latest lab results, imaging reports — fail-closed, never prompting) and
 * opens the generated one-page PDF in the viewer, ready to print or attach.
 */

/**
 * @param {{
 *   pdfViewer: { openAsyncPdf: (opts: any) => any },
 *   loadPdfLib: () => Promise<any>,
 *   clinical: any,
 *   clinicalSources: { getLabResults: (att: any, opts?: any) => Promise<any>, getImagingReports: (att: any, opts?: any) => Promise<any> },
 *   getSession?: () => any,
 * }} deps
 */
export function createReferralReportAction({ pdfViewer, loadPdfLib, clinical, clinicalSources, getSession = () => null }) {
  /**
   * @param {any} att patient context used to query the external sources
   * @param {any} summary `buildPatientLongitudinalSummary` result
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
        const unavailable = (reason) => ({ ok: false, reason });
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
