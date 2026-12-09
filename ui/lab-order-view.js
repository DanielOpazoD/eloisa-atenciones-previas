/**
 * Pure DOM view builders and UI-sync helpers for `ui/lab-order-modal.js`:
 * modal topbar, patient card, procedencia/previsión chips, search & saved-groups panel,
 * 3-column exam grid wiring, footer fields, signing panel, and feedback container.
 */
import { el } from "./dom.js";
import { buildOrderPatientCard, buildOrderModalTopbar } from "./order-patient-card.js";
import { createOrderSigningPanel } from "./order-signing-panel.js";
import { buildLabExamGrid, buildLabFirmaPreviewCard } from "./lab-order-grid.js";

/**
 * @import { OrderPatientDraft } from "../lib/clinical/types.js"
 * @typedef {{ name: string, keys: string[] }} LabGroup
 * @typedef {ReturnType<typeof buildLabOrderModalDom>["refs"]} LabOrderRefs
 */

/**
 * Synchronizes the FONASA level chips and PRAIS checkbox visual states.
 *
 * @param {LabOrderRefs | null} refs
 * @param {{ fonasaLevel: string, prais: boolean }} state
 */
export function syncLabPrevisionUi(refs, { fonasaLevel, prais }) {
  if (!refs) return;
  for (const item of refs.fonasaChipNodes) {
    const active = item.level === fonasaLevel;
    item.btn.classList.toggle("is-checked", active);
    item.btn.setAttribute("aria-pressed", String(active));
  }
  refs.praisCheckbox.checked = Boolean(prais);
  refs.praisChip.classList.toggle("is-checked", Boolean(prais));
}

/**
 * Renders the saved custom lab groups dropdown and updates apply/delete button states.
 *
 * @param {{
 *   refs: LabOrderRefs | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   savedGroups: LabGroup[],
 *   selectedGroupKey: string,
 * }} opts
 * @returns {string} normalized selectedGroupKey (cleared if group no longer exists)
 */
export function renderLabGroupsSelect({ refs, clinical, savedGroups, selectedGroupKey }) {
  if (!refs) return selectedGroupKey;
  const opts = [el("option", { value: "", text: "Mis grupos…" })];
  for (const group of savedGroups) {
    const key = clinical.labGroupKey(group.name);
    opts.push(
      el("option", {
        value: key,
        text: `${group.name} (${group.keys.length})`,
      })
    );
  }
  refs.groupSelect.replaceChildren(...opts);
  const exists = savedGroups.some((g) => clinical.labGroupKey(g.name) === selectedGroupKey);
  const nextSelectedKey = exists ? selectedGroupKey : "";
  refs.groupSelect.value = nextSelectedKey;
  refs.btnApplyGroup.disabled = !nextSelectedKey;
  refs.btnDeleteGroup.disabled = !nextSelectedKey;
  return nextSelectedKey;
}

/**
 * Builds the complete DOM tree and typed element references for the laboratory order modal.
 *
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   draft: (OrderPatientDraft & Record<string, unknown>) | null,
 *   editingPatient: boolean,
 *   procedencia: string,
 *   fonasaLevel: string,
 *   prais: boolean,
 *   otros: string,
 *   medico: string,
 *   copies: number,
 *   selectedKeys: Set<string>,
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore> | null,
 *   readSigningImageImpl?: typeof import("./document-signing-assets.js").readSigningImage,
 *   showToast: (msg: string) => void,
 *   onClose: () => void,
 *   onPreview: () => void,
 *   onPrint: () => void,
 *   onCopiesInput: (val: number) => void,
 *   onBlankChange: (isBlank: boolean) => void,
 *   onFieldInput: (key: string, val: string) => void,
 *   onToggleEditPatient: () => void,
 *   onProcedenciaChange: (option: string) => void,
 *   onToggleFonasa: (level: string) => void,
 *   onTogglePrais: (checked: boolean) => void,
 *   onSearchInput: (query: string) => void,
 *   onGroupSelectChange: (groupKey: string) => void,
 *   onApplyGroup: () => void,
 *   onToggleGroupEditor: () => void,
 *   onDeleteGroup: () => void,
 *   onClearSelected: () => void,
 *   onConfirmSaveGroup: () => void,
 *   onCancelGroupEditor: () => void,
 *   onToggleExam: (key: string, checked: boolean) => void,
 *   onOtrosInput: (val: string) => void,
 *   onMedicoInput: (val: string) => void,
 *   onSigningChange: () => void,
 * }} opts
 */
export function buildLabOrderModalDom({
  clinical,
  draft,
  editingPatient,
  procedencia,
  fonasaLevel,
  prais,
  otros,
  medico,
  copies,
  selectedKeys,
  signingStore,
  readSigningImageImpl,
  showToast,
  onClose,
  onPreview,
  onPrint,
  onCopiesInput,
  onBlankChange,
  onFieldInput,
  onToggleEditPatient,
  onProcedenciaChange,
  onToggleFonasa,
  onTogglePrais,
  onSearchInput,
  onGroupSelectChange,
  onApplyGroup,
  onToggleGroupEditor,
  onDeleteGroup,
  onClearSelected,
  onConfirmSaveGroup,
  onCancelGroupEditor,
  onToggleExam,
  onOtrosInput,
  onMedicoInput,
  onSigningChange,
}) {
  const headerPatient = el("span", { className: "order-modal-patient phi" });
  const countBadge = el("span", { className: "order-count-pill", text: "0 exámenes" });

  const copiesInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-copies-input",
      type: "number",
      min: "1",
      max: String(clinical.LAB_MAX_COPIES),
      step: "1",
      value: String(copies),
      "aria-label": "Número de copias",
      title: `Copias (1 a ${clinical.LAB_MAX_COPIES})`,
      onInput: (/** @type {Event} */ e) => {
        onCopiesInput(Number(/** @type {HTMLInputElement} */ (e.target).value || 1));
      },
    })
  );

  const { topbar, previewBtn, printBtn } = buildOrderModalTopbar({
    icon: "flask",
    title: "Orden de laboratorio",
    backAriaLabel: "Volver desde orden de laboratorio",
    headerPatient,
    extraActions: [
      countBadge,
      el("label", { className: "order-copies-wrap" }, [
        el("span", { text: "Copias" }),
        copiesInput,
      ]),
    ],
    previewTitle: "Ver vista previa antes de imprimir",
    printTitle: "Imprimir orden oficial en 1 clic",
    onClose,
    onPreview,
    onPrint,
  });

  const patientCard = buildOrderPatientCard({
    draft,
    editing: editingPatient,
    editHideLabel: "Ocultar campos",
    fields: [
      { key: "name", label: "Nombre y apellidos", maxLength: 160, wide: true },
      { key: "run", label: "RUT o pasaporte", maxLength: 20 },
      { key: "birthDate", label: "Fecha nacimiento", type: "date" },
      { key: "ficha", label: "N° Ficha", maxLength: 40, placeholder: "Opcional" },
      { key: "diagnosis", label: "Diagnóstico", maxLength: 180, wide: true },
    ],
    onBlankChange,
    onFieldInput,
    onToggleEdit: onToggleEditPatient,
  });

  // Procedencia + Previsión card
  /** @type {Array<{ value: string, chip: HTMLElement, radio: HTMLInputElement }>} */
  const procChipNodes = [];
  for (const option of clinical.PROCEDENCIA_OPTIONS) {
    const radio = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "radio",
        name: "eloisa-lab-procedencia",
        value: option,
        checked: procedencia === option ? true : null,
        onChange: () => {
          onProcedenciaChange(option);
          for (const item of procChipNodes) {
            item.chip.classList.toggle("is-checked", item.value === option);
          }
        },
      })
    );
    const chip = el(
      "label",
      { className: `order-chip ${procedencia === option ? "is-checked" : ""}`.trim() },
      [radio, el("span", { text: option })]
    );
    procChipNodes.push({ value: option, chip, radio });
  }

  /** @type {Array<{ level: string, btn: HTMLButtonElement }>} */
  const fonasaChipNodes = [];
  for (const level of clinical.FONASA_LEVELS) {
    const btn = /** @type {HTMLButtonElement} */ (
      el("button", {
        className: `order-chip order-chip-btn ${fonasaLevel === level ? "is-checked" : ""}`.trim(),
        type: "button",
        dataset: { labFonasa: level },
        "aria-pressed": String(fonasaLevel === level),
        text: level,
        onClick: () => onToggleFonasa(level),
      })
    );
    fonasaChipNodes.push({ level, btn });
  }

  const praisCheckbox = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      checked: prais ? true : null,
      onChange: (/** @type {Event} */ e) => {
        const checked = /** @type {HTMLInputElement} */ (e.target).checked;
        praisChip.classList.toggle("is-checked", checked);
        onTogglePrais(checked);
      },
    })
  );
  const praisChip = el(
    "label",
    {
      className: `order-chip ${prais ? "is-checked" : ""}`.trim(),
      dataset: { labPrais: "1" },
    },
    [praisCheckbox, el("span", { text: "PRAIS" })]
  );

  const metaCard = el("section", { className: "order-card lab-meta-card" }, [
    el("div", { className: "lab-meta-row" }, [
      el("span", { className: "lab-meta-label", text: "Procedencia" }),
      el(
        "div",
        { className: "lab-chip-group", role: "radiogroup", "aria-label": "Procedencia" },
        procChipNodes.map((i) => i.chip)
      ),
    ]),
    el("div", { className: "lab-meta-row" }, [
      el("span", { className: "lab-meta-label", text: "Previsión" }),
      el("div", { className: "lab-chip-group", role: "group", "aria-label": "FONASA y PRAIS" }, [
        el("span", { className: "lab-meta-sub", text: "FONASA:" }),
        ...fonasaChipNodes.map((i) => i.btn),
        praisChip,
      ]),
    ]),
  ]);

  // Search + Saved Groups + Selected Chips
  const searchInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-search-input",
      type: "search",
      placeholder: "Buscar examen o sigla (cbc, crea, pcr, elp, tsh, hba1c)…",
      "aria-label": "Buscar exámenes de laboratorio",
      autocomplete: "off",
      onInput: (/** @type {Event} */ e) => {
        onSearchInput(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );

  const groupSelect = /** @type {HTMLSelectElement} */ (
    el("select", {
      className: "order-select",
      "aria-label": "Grupos de exámenes guardados",
      onChange: (/** @type {Event} */ e) => {
        onGroupSelectChange(/** @type {HTMLSelectElement} */ (e.target).value);
      },
    })
  );

  const btnApplyGroup = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn",
      type: "button",
      text: "Añadir grupo",
      disabled: true,
      onClick: onApplyGroup,
    })
  );

  const btnSaveGroup = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn",
      type: "button",
      text: "Guardar grupo",
      disabled: true,
      onClick: onToggleGroupEditor,
    })
  );

  const btnDeleteGroup = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn danger",
      type: "button",
      icon: ["close", 11],
      title: "Eliminar grupo seleccionado",
      "aria-label": "Eliminar grupo seleccionado",
      disabled: true,
      onClick: onDeleteGroup,
    })
  );

  const btnClearSelected = /** @type {HTMLButtonElement} */ (
    el("button", {
      className: "order-mini-btn danger hidden",
      type: "button",
      text: "Limpiar",
      title: "Desmarcar todos los exámenes",
      onClick: onClearSelected,
    })
  );

  const groupNameInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "48",
      placeholder: "Nombre del grupo (ej. Control crónico)",
      "aria-label": "Nombre del grupo de exámenes",
      onKeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancelGroupEditor();
        } else if (e.key === "Enter") {
          e.preventDefault();
          onConfirmSaveGroup();
        }
      },
    })
  );

  const groupEditor = el("div", { className: "lab-group-editor hidden" }, [
    groupNameInput,
    el("button", {
      className: "primary-sm-btn",
      type: "button",
      text: "Guardar",
      onClick: onConfirmSaveGroup,
    }),
    el("button", {
      className: "order-mini-btn",
      type: "button",
      text: "Cancelar",
      onClick: onCancelGroupEditor,
    }),
  ]);

  const selectedChips = el("div", {
    className: "lab-selected-chips hidden",
    "aria-label": "Exámenes seleccionados",
  });

  const searchStatus = el("div", {
    className: "lab-search-status hidden",
    role: "status",
    "aria-live": "polite",
  });

  const selectionCard = el("section", { className: "order-card lab-selection-card" }, [
    el("div", { className: "lab-selection-row" }, [searchInput, btnClearSelected]),
    el("div", { className: "lab-groups-row" }, [
      groupSelect,
      btnApplyGroup,
      btnSaveGroup,
      btnDeleteGroup,
    ]),
    groupEditor,
    selectedChips,
    searchStatus,
  ]);

  // 3-Column Official HHR Exam Grid
  const { examGrid, checkboxByKey, examRows, categoryCards, columns } = buildLabExamGrid({
    clinical,
    selectedKeys,
    onToggle: onToggleExam,
  });

  // Footer fields (Otros + Médico tratante)
  const otrosInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "160",
      autocomplete: "off",
      value: otros,
      placeholder: "Otros exámenes solicitados…",
      "aria-label": "Otros exámenes",
      onInput: (/** @type {Event} */ e) => {
        onOtrosInput(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );
  const medicoInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "120",
      autocomplete: "off",
      value: medico,
      placeholder: "Nombre médico tratante",
      "aria-label": "Médico tratante",
      onInput: (/** @type {Event} */ e) => {
        onMedicoInput(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );

  const footerCard = el("section", { className: "order-card lab-footer-card" }, [
    el("label", { className: "order-field" }, [
      el("span", { text: "Otros exámenes" }),
      otrosInput,
    ]),
    el("label", { className: "order-field" }, [
      el("span", { text: "Médico tratante" }),
      medicoInput,
    ]),
  ]);

  const signingPanel = createOrderSigningPanel({
    clinical,
    signingStore,
    initialDocId: "lab",
    compact: false,
    draggableHint: true,
    ...(readSigningImageImpl ? { readImageImpl: readSigningImageImpl } : {}),
    onChange: onSigningChange,
    showToast,
  });

  const { labFirmaPreview, labFirmaDoctor, labFirmaSlot } = buildLabFirmaPreviewCard();
  signingPanel.el.appendChild(labFirmaPreview);

  const feedback = el("div", {
    className: "order-feedback hidden",
    role: "status",
    "aria-live": "polite",
  });

  const body = el("div", { className: "order-modal-body" }, [
    patientCard.card,
    metaCard,
    selectionCard,
    examGrid,
    footerCard,
    signingPanel.el,
    feedback,
  ]);

  return {
    topbar,
    body,
    refs: {
      checkboxByKey,
      examRows,
      categoryCards,
      columns,
      headerPatient,
      countBadge,
      copiesInput,
      previewBtn: /** @type {HTMLButtonElement} */ (previewBtn),
      printBtn: /** @type {HTMLButtonElement} */ (printBtn),
      patientCard,
      fonasaChipNodes,
      praisCheckbox,
      praisChip,
      searchInput,
      groupSelect,
      btnApplyGroup,
      btnSaveGroup,
      btnDeleteGroup,
      btnClearSelected,
      groupNameInput,
      groupEditor,
      selectedChips,
      searchStatus,
      otrosInput,
      medicoInput,
      signingPanel,
      labFirmaPreview,
      labFirmaDoctor,
      labFirmaSlot,
      feedback,
    },
  };
}
