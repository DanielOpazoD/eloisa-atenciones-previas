/**
 * Shared patient-identification card for clinical order modals
 * (Laboratory, Imaging, and any future order):
 * - "Paciente / Sin ID" segmented toggle
 * - Compact inline patient summary
 * - Collapsible inline field editor
 */
import { el, svgIcon } from "./dom.js";

/**
 * Resolves a sanitized patient record for printable clinical orders, returning an
 * empty blank-template object when `blankMode` is active or `null` if no fields exist.
 * @param {{
 *   draft: Record<string, unknown> | null,
 *   blankMode: boolean,
 *   fields: string[],
 *   cleanText: (v: unknown) => string,
 * }} opts
 */
export function resolvePrintableOrderPatient({ draft, blankMode, fields, cleanText }) {
  if (blankMode) {
    /** @type {Record<string, string>} */
    const empty = {};
    for (const k of fields) empty[k] = "";
    return empty;
  }
  if (!draft) return null;
  /** @type {Record<string, string>} */
  const out = {};
  let hasAny = false;
  for (const k of fields) {
    const val = cleanText(draft[k]);
    out[k] = val;
    if (val) hasAny = true;
  }
  return hasAny ? out : null;
}

/**
 * Updates an order modal status/error feedback banner cleanly.
 * @param {HTMLElement | null | undefined} feedbackEl
 * @param {string} text
 * @param {boolean} [isError]
 */
export function applyOrderFeedback(feedbackEl, text, isError = false) {
  if (!feedbackEl) return;
  const msg = text || "";
  feedbackEl.textContent = msg;
  feedbackEl.classList.toggle("hidden", !msg);
  feedbackEl.classList.toggle("is-error", Boolean(isError));
}

/**
 * Shared topbar for clinical order modals (back button, icon + title + patient chip,
 * custom extra actions, discreet eye preview button, and 1-click primary print button).
 * @param {{
 *   icon: string,
 *   title: string,
 *   titleId?: string,
 *   backAriaLabel: string,
 *   headerPatient: HTMLElement,
 *   extraActions?: Array<Node | string | false | null | undefined>,
 *   previewTitle: string,
 *   printTitle: string,
 *   onClose: () => void,
 *   onPreview: () => void,
 *   onPrint: () => void,
 * }} opts
 */
export function buildOrderModalTopbar({
  icon,
  title,
  titleId,
  backAriaLabel,
  headerPatient,
  extraActions = [],
  previewTitle,
  printTitle,
  onClose,
  onPreview,
  onPrint,
}) {
  const previewBtn = el(
    "button",
    {
      className: "pdf-btn order-preview-btn",
      type: "button",
      dataset: { orderAction: "preview" },
      title: previewTitle,
      "aria-label": previewTitle,
      onClick: onPreview,
    },
    [svgIcon("eye", 13)]
  );

  const printBtnLabel = el("span", { text: "Imprimir" });
  const printBtn = el(
    "button",
    {
      className: "pdf-btn primary",
      type: "button",
      dataset: { orderAction: "print" },
      title: printTitle,
      onClick: onPrint,
    },
    [svgIcon("printer", 13), printBtnLabel]
  );

  const closeBtn = el("button", {
    className: "pdf-btn back-nav-btn",
    type: "button",
    iconText: ["arrowLeft", "Volver"],
    title: "Volver a la vista anterior (Esc)",
    "aria-label": backAriaLabel,
    onClick: onClose,
  });

  const topbar = el("div", { className: "order-modal-bar" }, [
    closeBtn,
    el("div", { className: "order-modal-title-wrap" }, [
      el("span", { className: "order-modal-icon" }, [svgIcon(icon, 14)]),
      el(titleId ? "h1" : "span", { id: titleId, className: "order-modal-title", text: title }),
      headerPatient,
    ]),
    el("div", { className: "order-modal-actions" }, [
      ...extraActions.filter(Boolean),
      previewBtn,
      printBtn,
    ]),
  ]);

  return { topbar, previewBtn, printBtn, printBtnLabel };
}

/**
 * @param {{
 *   draft: Record<string, unknown> | null,
 *   fields: Array<{ key: string, label: string, type?: string, maxLength?: number, wide?: boolean, placeholder?: string }>,
 *   compact?: boolean,
 *   editHideLabel?: string,
 *   editing?: boolean,
 *   onBlankChange: (blank: boolean) => void,
 *   onFieldInput: (key: string, value: string) => void,
 *   onToggleEdit: () => void,
 * }} opts
 */
export function buildOrderPatientCard({
  draft,
  fields,
  compact = false,
  editHideLabel = "Ocultar campos",
  editing = false,
  onBlankChange,
  onFieldInput,
  onToggleEdit,
}) {
  const btnSourcePatient = el("button", {
    className: "seg-btn active",
    type: "button",
    text: "Paciente",
    "aria-pressed": "true",
    onClick: () => onBlankChange(false),
  });
  const btnSourceBlank = el("button", {
    className: "seg-btn",
    type: "button",
    text: "Sin ID",
    "aria-pressed": "false",
    onClick: () => onBlankChange(true),
  });

  const btnEditPatient = el("button", {
    className: "order-mini-btn",
    type: "button",
    text: editing ? editHideLabel : "Editar datos",
    onClick: () => onToggleEdit(),
  });

  const patientSummary = el("div", { className: "order-patient-summary phi pii" });

  const editorFields = fields.map(
    ({ key, label, type = "text", maxLength = 160, wide = false, placeholder = "" }) => {
      const input = el("input", {
        className: "order-field-input phi pii",
        type,
        value: draft?.[key] || "",
        maxlength: type === "text" ? String(maxLength) : null,
        autocomplete: type === "text" ? "off" : null,
        placeholder,
        dataset: { draftField: key },
        onInput: (/** @type {Event} */ e) => {
          onFieldInput(key, /** @type {HTMLInputElement} */ (e.target).value);
        },
      });
      return el("label", { className: `order-field ${wide ? "is-wide" : ""}`.trim() }, [
        el("span", { text: label }),
        input,
      ]);
    }
  );

  const patientEditor = el("div", { className: "order-patient-fields" }, editorFields);

  const card = el(
    "section",
    { className: `order-card order-patient-card${compact ? " compact" : ""}` },
    [
      el("div", { className: "order-patient-head" }, [
        el("div", { className: "segmented", role: "group", "aria-label": "Origen de paciente" }, [
          btnSourcePatient,
          btnSourceBlank,
        ]),
        patientSummary,
        btnEditPatient,
      ]),
      patientEditor,
    ]
  );

  /** @param {{ blankMode: boolean, editingPatient: boolean, summaryText: string }} opts */
  function sync({ blankMode, editingPatient, summaryText }) {
    patientSummary.textContent = summaryText;
    patientEditor.classList.toggle("hidden", blankMode || !editingPatient);
    btnEditPatient.classList.toggle("hidden", blankMode);
    btnEditPatient.textContent = editingPatient ? editHideLabel : "Editar datos";
    btnSourcePatient.setAttribute("aria-pressed", String(!blankMode));
    btnSourcePatient.classList.toggle("active", !blankMode);
    btnSourceBlank.setAttribute("aria-pressed", String(blankMode));
    btnSourceBlank.classList.toggle("active", blankMode);
  }

  return { card, sync };
}
