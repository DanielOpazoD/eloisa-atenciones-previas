// @ts-check
/**
 * Pre-consultation draft at the top of the reader.
 *
 * For an appointment that can still be prepared it offers "Preparar"; once a draft
 * exists it shows the text with copy / insert-into-anamnesis / edit, and marks it
 * "Desactualizado" when the patient's data changed after it was written.
 *
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls.
 */
import { el } from "./dom.js";
import { formatDraftStamp } from "./preconsult-modal.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { PreconsultDraft, SourceFingerprint } from "../lib/clinical/preconsult.js"
 * @typedef {Omit<PreconsultDraft, "fingerprint"> & { fingerprint?: SourceFingerprint }} FreshnessDraftInput
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<typeof import("./store.js").createStore>} SidePanelStore
 * @typedef {
 *   | { kind: "hidden" }
 *   | { kind: "offer", available: boolean }
 *   | { kind: "draft", state: "none" | "ready" | "outdated", canInsert: boolean }
 * } PreconsultCardView
 */

/**
 * What the reader shows for an attention (no DOM).
 * @param {{
 *   att: Attention | null | undefined,
 *   draft: PreconsultDraft | null | undefined,
 *   available: boolean,
 *   accountConfigured?: boolean,
 *   clinical: ClinicalDomainApi,
 *   session: SanitizedSession | null | undefined,
 *   nowTs?: number,
 * }} input
 * @returns {PreconsultCardView}
 */
export function describePreconsultCard({
  att,
  draft,
  available,
  accountConfigured = true,
  clinical,
  session,
  nowTs = Date.now(),
}) {
  if (!att) return { kind: "hidden" };
  if (draft) {
    return {
      kind: "draft",
      state: clinical.getPreconsultDraftState(draft),
      canInsert: !att.isScheduledOnly && clinical.canEditAttentionAnamnesis(att, session),
    };
  }
  if (!clinical.isPreconsultCandidate(att, nowTs)) return { kind: "hidden" };
  if (!accountConfigured) return { kind: "hidden" };
  return { kind: "offer", available };
}

/**
 * @param {{
 *   slotEl: HTMLElement | null,
 *   clinical: ClinicalDomainApi,
 *   store: SidePanelStore,
 *   drafts: ReturnType<typeof import("./preconsult-drafts.js").createPreconsultDrafts>,
 *   onPrepare: (att: Attention) => void,
 *   onInsert: (att: Attention, text: string) => void,
 *   onCopy: (text: string, toast: string) => void,
 *   isAccountConfigured?: () => boolean,
 *   checkFreshness?: (att: Attention, draft: FreshnessDraftInput) => Promise<string[]>,
 *   now?: () => number,
 * }} deps
 */
export function createPreconsultCard({
  slotEl,
  clinical,
  store,
  drafts,
  onPrepare,
  onInsert,
  onCopy,
  isAccountConfigured = () => true,
  checkFreshness = async () => [],
  now = () => Date.now(),
}) {
  const { state } = store;
  let expanded = false;
  let lastKey = "";
  /** Drafts already compared against the patient's current data in this panel session. */
  const checked = new Set();

  /** @param {Attention} att @param {PreconsultDraft} draft */
  function scheduleFreshnessCheck(att, draft) {
    const id = `${draft.key}|${draft.updatedAt}`;
    if (checked.has(id) || draft.outdated) return;
    checked.add(id);
    /** @type {FreshnessDraftInput} */
    const draftArg = draft.fingerprint
      ? /** @type {PreconsultDraft & { fingerprint: SourceFingerprint }} */ (draft)
      : { ...draft, fingerprint: undefined };
    checkFreshness(att, draftArg)
      .then((reasons) => {
        if (reasons.length) return drafts.markOutdated(att, reasons);
        return false;
      })
      .catch(() => {});
  }

  function render() {
    if (!slotEl) return;
    const displayedId = store.getDisplayedAttentionId();
    const att = displayedId != null ? store.findAttentionById(displayedId) : null;
    const draft = att ? drafts.find(att) : null;
    const view = describePreconsultCard({
      att,
      draft,
      available: drafts.isAvailable(),
      accountConfigured: Boolean(isAccountConfigured()),
      clinical,
      session: state.session,
      nowTs: now(),
    });
    slotEl.classList.toggle("hidden", view.kind === "hidden");
    slotEl.dataset.preconsultCard = view.kind;
    if (view.kind === "hidden" || !att) {
      slotEl.replaceChildren();
      lastKey = "";
      return;
    }
    const key = clinical.getAppointmentKey(att);
    if (key !== lastKey) {
      lastKey = key;
      expanded = false;
    }

    if (view.kind === "offer") {
      slotEl.replaceChildren(
        el("span", {
          className: "preconsult-card-text",
          text: view.available ? "Sin molde de preconsulta" : "Preconsulta: requiere tu cuenta desbloqueada",
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          dataset: { preconsultCardAction: "prepare" },
          onClick: () => onPrepare(att),
          iconText: ["edit", "Preparar", 12],
        })
      );
      return;
    }

    if (!draft) return;
    scheduleFreshnessCheck(att, draft);
    const outdatedReasons = draft.outdated ? draft.outdated.reasons.join(", ") : "";
    const outdated = view.state === "outdated";
    const text = clinical.composePreconsultText(draft);
    /** @type {Array<HTMLElement | false>} */
    const nodes = [
      el("div", { className: "preconsult-card-head" }, [
        el("span", { className: "preconsult-card-title", text: "Preconsulta" }),
        el("span", {
          className: `preconsult-chip ${outdated ? "is-outdated" : "is-ready"}`,
          text: outdated ? "Desactualizado" : `Preparado ${formatDraftStamp(draft.updatedAt).slice(0, 5)}`,
          title: outdated ? outdatedReasons : "",
        }),
        el("span", { className: "preconsult-card-spacer" }),
        el("button", {
          className: "chip-btn",
          type: "button",
          title: "Copiar el molde",
          dataset: { preconsultCardAction: "copy" },
          onClick: () => onCopy(text, "Molde copiado"),
          iconText: ["copy", "Copiar", 12],
        }),
        view.canInsert &&
          el("button", {
            className: "chip-btn",
            type: "button",
            title: "Abrir el editor de anamnesis con el molde como borrador",
            dataset: { preconsultCardAction: "insert" },
            onClick: () => onInsert(att, text),
            iconText: ["arrowDown", "Insertar", 12],
          }),
        el("button", {
          className: "chip-btn",
          type: "button",
          title: "Editar o regenerar el molde",
          "aria-label": "Editar el molde",
          dataset: { preconsultCardAction: "edit" },
          onClick: () => onPrepare(att),
          icon: ["edit", 12],
        }),
      ]),
      outdated &&
        el("div", {
          className: "preconsult-card-warn",
          role: "status",
          text: `Hay datos nuevos desde que se preparó: ${outdatedReasons}.`,
        }),
      el("div", {
        className: `preconsult-card-body pii${expanded ? " is-expanded" : ""}`,
        dataset: { preconsultCardBody: "1" },
        text,
      }),
      el("button", {
        className: "mini-link-btn preconsult-card-toggle",
        type: "button",
        text: expanded ? "Ver menos" : "Ver todo",
        dataset: { preconsultCardAction: "toggle" },
        onClick: () => {
          expanded = !expanded;
          render();
        },
      }),
    ];
    // replaceChildren would print a skipped node as the text "false".
    slotEl.replaceChildren(
      ...nodes.filter(/** @returns {node is HTMLElement} */ (node) => Boolean(node))
    );
  }

  return { render };
}
