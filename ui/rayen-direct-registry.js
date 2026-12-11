// @ts-check
/**
 * Sub-registry for direct-write Eloísa clinical modals:
 *  - `encounterControlModal` (Activity + Principal/GES + OA Interna + Close)
 *  - `prescriptionRenewalModal` (Chronic Rx Renewal)
 *  - `sicInterconsultModal` (Assisted Interconsulta SIC)
 */
import { createLazyModal } from "./lazy-modal.js";
import { createEncounterControlModal } from "./encounter-control-modal.js";
import { createPrescriptionRenewalModal } from "./prescription-renewal-modal.js";
import { createSicInterconsultModal } from "./sic-interconsult-modal.js";
import { createRayenOrdersModal } from "./rayen-orders-modal.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 */

/**
 * @param {{
 *   dom: Record<string, HTMLElement | null>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callEloisaBridge: typeof import("./bridge.js").callEloisaBridge,
 *   aiAssistantModal: {
 *     runQuickZeroPhiPrompt: (opts: { systemPrompt: string, userPrompt: string }) => Promise<{ ok: boolean, text?: string, error?: string }>,
 *   },
 *   onOpenEncounterControl: (att: Attention) => void,
 *   onAttentionMutated: (payload: { att: Attention | null, closed?: boolean }) => void,
 *   onFocusEloisaTab: () => void,
 *   onSessionLost: (msg?: string) => void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createRayenDirectModals({
  dom,
  clinical,
  callEloisaBridge,
  aiAssistantModal,
  onOpenEncounterControl,
  onAttentionMutated,
  onFocusEloisaTab,
  onSessionLost,
  showToast,
}) {
  const encounterControlModal = createLazyModal(() =>
    createEncounterControlModal({
      modalEl: dom.encounterControlModal || null,
      clinical,
      callBridge: callEloisaBridge,
      onAttentionMutated,
      onFocusEloisaTab,
      onSessionLost,
      showToast,
    })
  );

  const prescriptionRenewalModal = createLazyModal(() =>
    createPrescriptionRenewalModal({
      modalEl: dom.prescriptionRenewalModal || null,
      clinical,
      callBridge: callEloisaBridge,
      onAttentionMutated,
      onSessionLost,
      showToast,
    })
  );

  const sicInterconsultModal = createLazyModal(() =>
    createSicInterconsultModal({
      modalEl: dom.sicInterconsultModal || null,
      clinical,
      callBridge: callEloisaBridge,
      onPolishFundamentos: async ({ specialtyName, draft }) =>
        aiAssistantModal.runQuickZeroPhiPrompt({
          systemPrompt:
            "Eres un médico clínico en Chile redactando el campo Fundamentos Clínicos de una Solicitud de Interconsulta (SIC) para la red pública SSMO. Devuelve solo texto plano profesional en español (1 o 2 párrafos concisos, sin Markdown, sin títulos, sin inventar datos ni incluir nombres/RUT).",
          userPrompt: `Especialidad destino: ${specialtyName || "Especialidad"}.\n\nBorrador clínico a pulir:\n${draft}`,
        }),
      onOpenEncounterControl,
      onAttentionMutated,
      onSessionLost,
      showToast,
    })
  );

  const rayenOrdersModal = createLazyModal(() =>
    createRayenOrdersModal({
      modalEl: dom.rayenOrdersModal || null,
      clinical,
      callBridge: callEloisaBridge,
      onPolishFundamentos: async ({ examName, draft }) =>
        aiAssistantModal.runQuickZeroPhiPrompt({
          systemPrompt:
            "Eres un médico clínico en Chile redactando los fundamentos clínicos de una orden de examen diagnóstico o endoscopía en el sistema público. Devuelve solo texto plano breve en español (1 párrafo conciso, sin Markdown, sin nombres ni RUT).",
          userPrompt: `Estudio solicitado: ${examName || "Procedimiento / Imagen"}.\n\nBorrador clínico a pulir:\n${draft}`,
        }),
      onAttentionMutated,
      onSessionLost,
      showToast,
    })
  );

  let exportingArsenal = false;

  /**
   * Queries the clinician's live Eloísa formulary (`Abastecimiento/ArticuloValidado/<nodeId>`),
   * builds a zero-dependency `.xlsx` workbook with suggested chart/patient abbreviations, and
   * triggers a direct browser download.
   */
  async function exportDrugArsenalExcel() {
    if (exportingArsenal) {
      showToast("Ya se está descargando el arsenal…");
      return { ok: false, busy: true };
    }
    exportingArsenal = true;
    showToast("Consultando arsenal farmacológico en Eloísa…");
    try {
      const res = await callEloisaBridge({ action: clinical.ACTIONS.FETCH_DRUG_ARSENAL });
      if (!res?.ok) {
        const errText = typeof res?.error === "string" ? res.error : "";
        if (clinical.isSessionLost(res)) {
          onSessionLost(errText || undefined);
        } else {
          showToast(errText || "No se pudo consultar el arsenal en Eloísa.");
        }
        return { ok: false, error: errText || "Error al consultar arsenal." };
      }
      const items = clinical.normalizeDrugArsenalList(res.items);
      if (!items.length) {
        showToast("Eloísa no devolvió fármacos activos para este establecimiento.");
        return { ok: false, count: 0 };
      }
      const xlsxBytes = clinical.buildDrugArsenalXlsx(items);
      const blob = new Blob([/** @type {BlobPart} */ (xlsxBytes)], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yyyy = now.getFullYear();
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const dd = String(now.getDate()).padStart(2, "0");
      const filename = `Arsenal_Farmacologico_HHR_${yyyy}-${mm}-${dd}.xlsx`;
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Arsenal descargado (${items.length} fármacos en Excel .xlsx)`);
      return { ok: true, count: items.length, filename };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "No se pudo generar el Excel del arsenal.";
      showToast(msg);
      return { ok: false, error: msg };
    } finally {
      exportingArsenal = false;
    }
  }

  return {
    encounterControlModal,
    prescriptionRenewalModal,
    sicInterconsultModal,
    rayenOrdersModal,
    exportDrugArsenalExcel,
  };
}
