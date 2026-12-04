/**
 * Shared patient-identification card for clinical order modals
 * (Laboratory, Imaging, and any future order):
 * - "Paciente / Sin ID" segmented toggle
 * - Compact inline patient summary
 * - Collapsible inline field editor
 */
import { el } from "./dom.js";

/**
 * @param {{
 *   draft: Record<string, any> | null,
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

  const patientSummary = el("div", { className: "order-patient-summary phi" });

  const editorFields = fields.map(
    ({ key, label, type = "text", maxLength = 160, wide = false, placeholder = "" }) => {
      const input = el("input", {
        className: "order-field-input phi",
        type,
        value: draft?.[key] || "",
        maxlength: type === "text" ? String(maxLength) : null,
        autocomplete: type === "text" ? "off" : null,
        placeholder,
        dataset: { draftField: key },
        onInput: (e) => {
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
