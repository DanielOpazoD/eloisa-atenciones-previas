// @ts-check
/**
 * Sub-registry for direct-write Eloísa clinical modals:
 *  - `encounterControlModal` (Activity + Principal/GES + OA Interna + Close)
 *  - `prescriptionRenewalModal` (Chronic Rx Renewal)
 *  - `sicInterconsultModal` (Assisted Interconsulta SIC)
 */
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
  const encounterControlModal = createEncounterControlModal({
    modalEl: dom.encounterControlModal || null,
    clinical,
    callBridge: callEloisaBridge,
    onAttentionMutated,
    onFocusEloisaTab,
    onSessionLost,
    showToast,
  });

  const prescriptionRenewalModal = createPrescriptionRenewalModal({
    modalEl: dom.prescriptionRenewalModal || null,
    clinical,
    callBridge: callEloisaBridge,
    onAttentionMutated,
    onSessionLost,
    showToast,
  });

  const sicInterconsultModal = createSicInterconsultModal({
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
  });

  const rayenOrdersModal = createRayenOrdersModal({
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
  });

  return {
    encounterControlModal,
    prescriptionRenewalModal,
    sicInterconsultModal,
    rayenOrdersModal,
  };
}
