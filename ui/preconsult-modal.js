// @ts-check
/**
 * "Preparar preconsulta" dialog: write (or let the AI draft) the antecedents of a
 * patient before the appointment, add free-text pending items and save the draft
 * encrypted. "Guardar y siguiente" walks the rest of that day's agenda.
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls.
 */
import { el, createFocusRestorer } from "./dom.js";

/** @import { Attention } from "../lib/clinical/types.js" */

/** @param {number} n */
const pad2 = (n) => String(n).padStart(2, "0");

/** @param {number} ts */
export function formatDraftStamp(ts) {
  const d = new Date(ts);
  if (!(ts > 0) || Number.isNaN(d.getTime())) return "";
  return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * One line telling which sources the summary was written from.
 * @param {Array<{ label: string, status: string, count?: number }>} sources
 */
export function describeDraftSources(sources) {
  return (Array.isArray(sources) ? sources : [])
    .map((source) => (source.status === "ok" ? `${source.label} (${Number(source.count || 0)})` : `${source.label}: no disponible`))
    .join(" · ");
}

/**
 * @typedef {ReturnType<typeof import("../lib/clinical/preconsult.js").buildSourceFingerprint>} SourceFingerprint
 * @typedef {{ id: string, label: string, status: string, count?: number }} PreconsultSourceStatus
 * @typedef {{ ok: true, text: string, fingerprint: SourceFingerprint, sources: PreconsultSourceStatus[], model: string } | { ok: false, code?: string, error?: string }} GenerateDraftResult
 *
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   drafts: ReturnType<typeof import("./preconsult-drafts.js").createPreconsultDrafts>,
 *   generator: { generate: (att: Attention) => Promise<GenerateDraftResult> },
 *   getNextAppointment?: (att: Attention | null) => Attention | null,
 *   onNavigate?: (att: Attention) => void,
 *   onOpenAccount?: () => void,
 *   onOpenAiAssistant?: (att: Attention | null) => void,
 *   showToast?: (msg: string) => void,
 *   now?: () => number,
 * }} deps
 */
export function createPreconsultModal({
  modalEl,
  clinical,
  drafts,
  generator,
  getNextAppointment = () => null,
  onNavigate = () => {},
  onOpenAccount = () => {},
  onOpenAiAssistant = () => {},
  showToast = () => {},
  now = () => Date.now(),
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {Attention | null} */
  let att = null;
  let summary = "";
  let pending = "";
  /** @type {{ fingerprint: SourceFingerprint, sources: PreconsultSourceStatus[], model: string, generatedAt: number } | null} */
  let generated = null;
  let generating = false;
  let saving = false;
  let confirmReplace = false;
  let confirmDelete = false;
  let message = "";
  let messageCode = "";
  let runToken = 0;

  const existing = () => (att ? drafts.find(att) : null);

  /** @param {Attention} nextAtt */
  function load(nextAtt) {
    att = nextAtt;
    const draft = existing();
    summary = draft ? draft.summary : "";
    pending = draft ? draft.pending : "";
    generated = null;
    generating = false;
    saving = false;
    confirmReplace = false;
    confirmDelete = false;
    message = "";
    messageCode = "";
    runToken += 1;
  }

  async function runGenerate() {
    if (!att || generating) return;
    if (summary.trim() && !confirmReplace) {
      confirmReplace = true;
      render();
      return;
    }
    confirmReplace = false;
    generating = true;
    message = "";
    messageCode = "";
    const token = (runToken += 1);
    render();
    /** @type {GenerateDraftResult | null} */
    let res = null;
    try {
      res = await generator.generate(att);
    } catch {
      res = { ok: false, code: "error", error: "No se pudo generar el resumen." };
    }
    if (token !== runToken) return;
    generating = false;
    if (res && res.ok) {
      summary = res.text;
      generated = { fingerprint: res.fingerprint, sources: res.sources, model: res.model, generatedAt: now() };
    } else {
      message = (res && res.error) || "No se pudo generar el resumen.";
      messageCode = (res && res.code) || "error";
    }
    render();
  }

  /** @returns {Promise<boolean>} */
  async function save() {
    if (!att || saving) return false;
    if (!summary.trim() && !pending.trim()) {
      message = "Escribe los antecedentes o al menos un pendiente antes de guardar.";
      messageCode = "error";
      render();
      return false;
    }
    saving = true;
    message = "";
    render();
    const draft = clinical.createPreconsultDraft({
      att,
      summary,
      pending,
      previous: existing(),
      fingerprint: generated?.fingerprint,
      sources: generated?.sources,
      model: generated?.model,
      generatedAt: generated?.generatedAt,
      now: now(),
    });
    const res = draft ? await drafts.save(draft) : { ok: false, error: "Esta cita no admite un molde." };
    saving = false;
    if (!res.ok) {
      message = res.error || "No se pudo guardar el molde.";
      messageCode = "error";
      render();
      return false;
    }
    generated = null;
    drafts.sync().catch(() => {});
    return true;
  }

  async function saveAndClose() {
    if (await save()) {
      showToast("Molde guardado (cifrado)");
      close();
    }
  }

  async function saveAndNext() {
    const current = att;
    if (!(await save())) return;
    const next = getNextAppointment(current);
    if (!next) {
      showToast("Molde guardado. No quedan citas sin preparar ese día.");
      close();
      return;
    }
    load(next);
    onNavigate(next);
    render();
    runGenerate();
  }

  async function removeDraft() {
    if (!att) return;
    if (!confirmDelete) {
      confirmDelete = true;
      render();
      return;
    }
    await drafts.remove(att);
    drafts.sync().catch(() => {});
    showToast("Molde eliminado");
    close();
  }

  function renderBody() {
    const activeAtt = att;
    if (!activeAtt) return [];
    const draft = existing();
    const available = drafts.isAvailable();
    const shown = generated || draft;
    const stamp = shown && shown.generatedAt ? formatDraftStamp(shown.generatedAt) : "";
    const sourcesLine = shown ? describeDraftSources(shown.sources) : "";
    const busy = generating || saving;

    return [
      el("div", { className: "preconsult-patient" }, [
        el("span", {
          className: "preconsult-patient-name pii",
          text: clinical.formatOrderPatientName(activeAtt.patientName) || activeAtt.patientName || "Paciente",
        }),
        activeAtt.rutFormatted && el("span", { className: "preconsult-patient-rut pii", text: activeAtt.rutFormatted }),
        el("span", { className: "preconsult-patient-date", text: `Cita ${activeAtt.fechaDisplay || ""}`.trim() }),
      ]),
      !available &&
        el("div", { className: "preconsult-note is-warn", role: "status" }, [
          el("span", {
            text: "Los moldes se guardan cifrados con tu cuenta. Inicia sesión y desbloquéala para poder guardarlos.",
          }),
          el("button", {
            className: "chip-btn",
            type: "button",
            text: "Abrir cuenta",
            dataset: { preconsultAction: "open-account" },
            onClick: () => onOpenAccount(),
          }),
        ]),
      draft &&
        draft.outdated &&
        !generated &&
        el("div", {
          className: "preconsult-note is-warn",
          role: "status",
          text: `Desactualizado: ${draft.outdated.reasons.join(", ")}. Regenera o revisa el texto.`,
        }),
      el("div", { className: "preconsult-field-head" }, [
        el("label", { className: "preconsult-label", for: "preconsultSummary", text: "Antecedentes" }),
        el("button", {
          className: "chip-btn",
          type: "button",
          disabled: busy,
          dataset: { preconsultAction: "generate" },
          onClick: runGenerate,
          iconText: [
            "spark",
            generating ? "Generando…" : confirmReplace ? "¿Reemplazar el texto?" : summary.trim() ? "Regenerar con IA" : "Generar con IA",
            12,
          ],
        }),
      ]),
      el("textarea", {
        id: "preconsultSummary",
        className: "preconsult-input preconsult-summary pii",
        rows: "11",
        placeholder: "Resumen de antecedentes para tener a mano al iniciar la atención.",
        disabled: generating,
        dataset: { preconsultField: "summary" },
        onInput: (/** @type {Event} */ event) => {
          summary = /** @type {HTMLTextAreaElement} */ (event.target).value;
          confirmReplace = false;
        },
      }),
      generating &&
        el("div", { className: "preconsult-status", role: "status" }, [
          el("span", { className: "spinner", "aria-hidden": "true" }),
          el("span", { text: "Leyendo atenciones, fármacos, laboratorio e imágenes; la IA recibe el caso sin datos identificatorios…" }),
        ]),
      (sourcesLine || stamp) &&
        el("p", {
          className: "preconsult-meta",
          text: [stamp && `Generado ${stamp}`, shown && shown.model, sourcesLine].filter(Boolean).join(" · "),
        }),
      el("label", { className: "preconsult-label", for: "preconsultPending", text: "Pendientes" }),
      el("textarea", {
        id: "preconsultPending",
        className: "preconsult-input preconsult-pending pii",
        rows: "3",
        placeholder: "Texto libre: qué preguntar, qué revisar, qué solicitar.",
        dataset: { preconsultField: "pending" },
        onInput: (/** @type {Event} */ event) => {
          pending = /** @type {HTMLTextAreaElement} */ (event.target).value;
        },
      }),
      message &&
        el("div", { className: "inline-error preconsult-error", role: "alert" }, [
          el("span", { text: message }),
          (messageCode === "needs-key" || messageCode === "needs-permission") &&
            el("button", {
              className: "chip-btn",
              type: "button",
              text: "Abrir Asistente IA",
              dataset: { preconsultAction: "open-ai" },
              onClick: () => onOpenAiAssistant(att),
            }),
        ]),
      el("div", { className: "preconsult-actions" }, [
        el("button", {
          className: "primary-sm-btn",
          type: "button",
          text: saving ? "Guardando…" : "Guardar",
          disabled: busy || !available,
          dataset: { preconsultAction: "save" },
          onClick: saveAndClose,
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          text: "Guardar y siguiente",
          title: "Guarda este molde y prepara la siguiente cita sin molde de ese día",
          disabled: busy || !available,
          dataset: { preconsultAction: "save-next" },
          onClick: saveAndNext,
        }),
        draft &&
          el("button", {
            className: "mini-link-btn preconsult-delete",
            type: "button",
            text: confirmDelete ? "¿Eliminar el molde?" : "Eliminar",
            disabled: busy,
            dataset: { preconsultAction: "delete" },
            onClick: removeDraft,
          }),
      ]),
      el("p", {
        className: "preconsult-meta",
        text: `Se guarda cifrado en este equipo y en tu cuenta. Se borra solo al completar la atención o ${clinical.PRECONSULT_SAFETY_DAYS} días después de la cita.`,
      }),
    ];
  }

  function render() {
    if (!openFlag || !modalEl || !att) return;
    const bar = el("div", { className: "order-modal-bar" }, [
      el("button", {
        className: "pdf-btn back-nav-btn",
        type: "button",
        title: "Volver (Esc)",
        dataset: { preconsultAction: "close" },
        onClick: close,
        iconText: ["arrowLeft", "Volver", 12],
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Preparar preconsulta" }),
      ]),
    ]);
    modalEl.replaceChildren(bar, el("div", { className: "order-modal-body preconsult-body" }, renderBody().filter(Boolean)));
    // Values are set as properties: the text is clinical and never goes through markup.
    const fields = modalEl.querySelectorAll("textarea");
    for (const field of fields) {
      field.value = field.dataset.preconsultField === "summary" ? summary : pending;
    }
  }

  /** @param {Attention} nextAtt @param {{ generate?: boolean }} [opts] */
  function open(nextAtt, { generate = false } = {}) {
    if (!nextAtt || !modalEl) return;
    if (!openFlag) focusRestorer.capture();
    load(nextAtt);
    openFlag = true;
    modalEl.classList.remove("hidden");
    render();
    if (generate && !summary.trim()) runGenerate();
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    runToken += 1;
    att = null;
    summary = "";
    pending = "";
    generated = null;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.textContent = "";
    }
    if (wasOpen) focusRestorer.restore();
  }

  return {
    open,
    close,
    isOpen: () => openFlag,
    /** Re-renders when the draft store or the account state changes underneath. */
    refreshIfOpen: () => {
      if (openFlag && !generating && !saving) render();
    },
  };
}
