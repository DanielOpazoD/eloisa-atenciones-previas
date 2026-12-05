/**
 * Interactive Hospital Hanga Roa Laboratory Exam Order modal for the Side Panel.
 * Strictly XSS-safe (createElement/textContent only — zero innerHTML/document.write),
 * zero direct extension API calls (storage & assets injected), zero direct store mutations.
 */
import { el, svgIcon } from "./dom.js";
import { buildOrderPatientCard } from "./order-patient-card.js";

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: any,
 *   pdfViewer: any,
 *   loadLogoDataUrl: () => Promise<string>,
 *   loadStoredGroups: () => Promise<any>,
 *   saveStoredGroups: (groups: any[]) => void,
 *   loadPatientProfile?: (att: any) => Promise<any>,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createLabOrderModal({
  modalEl,
  clinical,
  pdfViewer,
  loadLogoDataUrl,
  loadStoredGroups,
  saveStoredGroups,
  loadPatientProfile = null,
  showToast = () => {},
}) {
  let openState = false;
  let openSeq = 0;
  let draft = null;
  let blankMode = false;
  let editingPatient = false;
  let procedencia = "Policlínico";
  let fonasaLevel = "";
  let prais = false;
  let previsionTouched = false;
  let otros = "";
  let medico = "";
  let copies = 1;
  let searchQuery = "";
  let editingGroup = false;
  /** @type {Set<string>} */
  let selectedKeys = new Set();
  /** @type {Array<{ name: string, keys: string[] }>} */
  let savedGroups = [];
  let selectedGroupKey = "";
  let feedbackText = "";
  let feedbackIsError = false;

  /** @type {Record<string, any>} */
  let refs = {};

  function isOpen() {
    return openState && !modalEl.classList.contains("hidden");
  }

  function close() {
    openState = false;
    draft = null;
    selectedKeys = new Set();
    editingGroup = false;
    searchQuery = "";
    feedbackText = "";
    feedbackIsError = false;
    modalEl.classList.add("hidden");
    modalEl.replaceChildren();
    refs = {};
  }

  function getPrintablePatient() {
    if (blankMode) {
      return { name: "", run: "", birthDate: "", diagnosis: "", ficha: "" };
    }
    if (!draft) return null;
    const p = {
      name: clinical.cleanText(draft.name),
      run: clinical.cleanText(draft.run),
      birthDate: clinical.cleanText(draft.birthDate),
      diagnosis: clinical.cleanText(draft.diagnosis),
      ficha: clinical.cleanText(draft.ficha),
    };
    return Object.values(p).some(Boolean) ? p : null;
  }

  function getSelectedCount() {
    return selectedKeys.size + (clinical.cleanText(otros) ? 1 : 0);
  }

  function setFeedback(text, isError = false) {
    feedbackText = text || "";
    feedbackIsError = Boolean(isError);
    if (!refs.feedback) return;
    refs.feedback.textContent = feedbackText;
    refs.feedback.classList.toggle("hidden", !feedbackText);
    refs.feedback.classList.toggle("is-error", feedbackIsError);
  }

  function syncPrevisionUI() {
    if (Array.isArray(refs.fonasaChipNodes)) {
      for (const item of refs.fonasaChipNodes) {
        const active = item.level === fonasaLevel;
        item.btn.classList.toggle("is-checked", active);
        item.btn.setAttribute("aria-pressed", String(active));
      }
    }
    if (refs.praisCheckbox) {
      refs.praisCheckbox.checked = Boolean(prais);
    }
    if (refs.praisChip) {
      refs.praisChip.classList.toggle("is-checked", Boolean(prais));
    }
  }

  function updateSummaryAndCounts() {
    if (!openState || !refs.printBtn) return;

    const count = getSelectedCount();
    refs.countBadge.textContent = count === 1 ? "1 examen" : `${count} exámenes`;
    refs.countBadge.classList.toggle("is-active", count > 0);

    const printable = getPrintablePatient();
    refs.printBtn.disabled = !printable;
    if (refs.previewBtn) refs.previewBtn.disabled = !printable;

    if (refs.headerPatient) {
      refs.headerPatient.textContent = blankMode
        ? "Sin identificación"
        : draft?.name || draft?.run || "Paciente";
    }

    if (refs.patientCard) {
      let summaryText;
      if (blankMode) {
        summaryText = "Orden en blanco (sin datos de identificación del paciente)";
      } else {
        const parts = [
          draft?.name,
          draft?.run,
          draft?.birthDate ? `F. Nac: ${clinical.formatDateCL(draft.birthDate)}` : "",
          draft?.ficha ? `Ficha: ${draft.ficha}` : "",
          draft?.diagnosis ? `Dx: ${draft.diagnosis}` : "",
        ].filter(Boolean);
        summaryText =
          parts.join(" · ") || "Completa al menos un campo de identificación del paciente.";
      }
      refs.patientCard.sync({ blankMode, editingPatient, summaryText });
    }

    if (refs.btnSaveGroup) {
      refs.btnSaveGroup.disabled = selectedKeys.size === 0;
    }
    if (refs.btnClearSelected) {
      refs.btnClearSelected.classList.toggle("hidden", selectedKeys.size === 0);
    }
  }

  function renderSelectedChips() {
    if (!refs.selectedChips) return;
    if (selectedKeys.size === 0) {
      refs.selectedChips.classList.add("hidden");
      refs.selectedChips.replaceChildren();
      return;
    }
    refs.selectedChips.classList.remove("hidden");
    const chips = [...selectedKeys].map((key) => {
      const label = key.split("|").slice(1).join("|") || key;
      return el(
        "button",
        {
          className: "lab-selected-chip",
          type: "button",
          "aria-label": `Quitar ${label}`,
          onClick: () => {
            selectedKeys.delete(key);
            const checkbox = refs.checkboxByKey?.get(key);
            if (checkbox) checkbox.checked = false;
            renderSelectedChips();
            updateSummaryAndCounts();
          },
        },
        [el("span", { text: label }), el("span", { className: "chip-x", text: "×" })]
      );
    });
    refs.selectedChips.replaceChildren(...chips);
  }

  function applySearchFilter() {
    if (!refs.examRows || !refs.categoryCards) return;
    let visible = 0;
    for (const row of refs.examRows) {
      const match = clinical.matchesLabExamSearch(row.label, searchQuery);
      row.node.classList.toggle("hidden", !match);
      if (match) visible += 1;
    }
    for (const card of refs.categoryCards) {
      const hasVisible = card.rows.some((r) => !r.node.classList.contains("hidden"));
      card.node.classList.toggle("hidden", !hasVisible);
    }
    for (const col of refs.columns || []) {
      const hasVisible = col.cards.some((c) => !c.node.classList.contains("hidden"));
      col.node.classList.toggle("hidden", !hasVisible);
    }
    if (refs.searchStatus) {
      const hasQ = Boolean(clinical.normalizeLabSearchText(searchQuery));
      if (!hasQ) {
        refs.searchStatus.textContent = "";
        refs.searchStatus.classList.add("hidden");
      } else {
        refs.searchStatus.textContent = visible
          ? `${visible} ${visible === 1 ? "examen coincide" : "exámenes coinciden"}`
          : "Sin coincidencias. Prueba otro nombre o abreviatura (ej. cbc, crea, pcr, elp, tsh).";
        refs.searchStatus.classList.remove("hidden");
      }
    }
  }

  function renderGroupsSelect() {
    if (!refs.groupSelect) return;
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
    if (!exists) selectedGroupKey = "";
    refs.groupSelect.value = selectedGroupKey;
    refs.btnApplyGroup.disabled = !selectedGroupKey;
    refs.btnDeleteGroup.disabled = !selectedGroupKey;
  }

  function setGroupEditorOpen(isEditing) {
    editingGroup = Boolean(isEditing);
    if (!refs.groupEditor) return;
    refs.groupEditor.classList.toggle("hidden", !editingGroup);
    if (editingGroup && refs.groupNameInput) {
      refs.groupNameInput.value = "";
      refs.groupNameInput.focus();
    }
  }

  async function handlePrint({ previewOnly = false } = {}) {
    const patient = getPrintablePatient();
    if (!patient) {
      setFeedback("Completa al menos un dato del paciente o elige 'Sin ID'.", true);
      return;
    }

    const parsedCopies = Number(copies);
    if (!Number.isInteger(parsedCopies) || parsedCopies < 1 || parsedCopies > clinical.LAB_MAX_COPIES) {
      setFeedback(`El número de copias debe estar entre 1 y ${clinical.LAB_MAX_COPIES}.`, true);
      return;
    }

    setFeedback("");
    let logoUrl = "";
    try {
      logoUrl = await loadLogoDataUrl();
    } catch {
      logoUrl = "";
    }

    try {
      const html = clinical.buildLabRequestPrintHtml({
        copies: parsedCopies,
        patient: {
          name: patient.name,
          run: patient.run,
          birthDate: patient.birthDate,
        },
        diagnosis: patient.diagnosis,
        ficha: patient.ficha,
        procedencia,
        fonasaLevel,
        prais,
        selected: [...selectedKeys],
        otros: clinical.cleanText(otros),
        medico: clinical.cleanText(medico),
        logoUrl,
      });

      const orderName = clinical.formatOrderPatientName(patient.name);
      const nameSlug = clinical.sanitizeFilePart(orderName || "paciente") || "paciente";
      const payload = {
        html,
        title: `Orden de laboratorio · ${orderName || "Sin identificación"}`,
        fileName: `Orden_Laboratorio_${nameSlug}.html`,
      };
      if (!previewOnly && typeof pdfViewer.printHtmlString === "function") {
        pdfViewer.printHtmlString(payload);
        setFeedback("Orden enviada a impresión. Puedes volver a ajustar exámenes si lo necesitas.");
      } else {
        pdfViewer.openHtmlString(payload);
        setFeedback("Vista previa lista. Puedes imprimir o volver a ajustar exámenes.");
      }
    } catch (err) {
      setFeedback(
        `No se pudo generar la orden: ${err && err.message ? err.message : String(err)}`,
        true
      );
    }
  }

  function buildModalDom() {
    refs = {
      checkboxByKey: new Map(),
      examRows: [],
      categoryCards: [],
      columns: [],
    };

    const headerPatient = el("span", { className: "order-modal-patient phi" });
    refs.headerPatient = headerPatient;

    const countBadge = el("span", { className: "order-count-pill", text: "0 exámenes" });
    refs.countBadge = countBadge;

    const copiesInput = el("input", {
      className: "order-copies-input",
      type: "number",
      min: "1",
      max: String(clinical.LAB_MAX_COPIES),
      step: "1",
      value: String(copies),
      "aria-label": "Número de copias",
      title: `Copias (1 a ${clinical.LAB_MAX_COPIES})`,
      onInput: (e) => {
        copies = Number(/** @type {HTMLInputElement} */ (e.target).value || 1);
      },
    });
    refs.copiesInput = copiesInput;

    const previewBtn = el(
      "button",
      {
        className: "pdf-btn order-preview-btn",
        type: "button",
        dataset: { orderAction: "preview" },
        title: "Ver vista previa antes de imprimir",
        "aria-label": "Ver vista previa antes de imprimir",
        onClick: () => handlePrint({ previewOnly: true }),
      },
      [svgIcon("eye", 13)]
    );
    refs.previewBtn = previewBtn;

    const printBtn = el(
      "button",
      {
        className: "pdf-btn primary",
        type: "button",
        dataset: { orderAction: "print" },
        title: "Imprimir orden oficial en 1 clic",
        onClick: () => handlePrint({ previewOnly: false }),
      },
      [svgIcon("printer", 13), el("span", { text: "Imprimir" })]
    );
    refs.printBtn = printBtn;

    const closeBtn = el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      text: "← Volver",
      title: "Volver a la vista anterior (Esc)",
      "aria-label": "Volver desde orden de laboratorio",
      onClick: close,
    });

    const topbar = el("div", { className: "order-modal-bar" }, [
      closeBtn,
      el("div", { className: "order-modal-title-wrap" }, [
        el("span", { className: "order-modal-icon" }, [svgIcon("flask", 14)]),
        el("span", { className: "order-modal-title", text: "Orden de laboratorio" }),
        headerPatient,
      ]),
      el("div", { className: "order-modal-actions" }, [
        countBadge,
        el("label", { className: "order-copies-wrap" }, [
          el("span", { text: "Copias" }),
          copiesInput,
        ]),
        previewBtn,
        printBtn,
      ]),
    ]);

    // Auto-filled Patient Card (shared order component)
    const patientCardCtrl = buildOrderPatientCard({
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
      onBlankChange: (isBlank) => {
        blankMode = isBlank;
        updateSummaryAndCounts();
      },
      onFieldInput: (key, val) => {
        if (!draft) return;
        draft[key] = val;
        updateSummaryAndCounts();
      },
      onToggleEdit: () => {
        editingPatient = !editingPatient;
        updateSummaryAndCounts();
      },
    });
    refs.patientCard = patientCardCtrl;
    const patientCard = patientCardCtrl.card;

    // Procedencia + Previsión card
    const procChipNodes = [];
    for (const option of clinical.PROCEDENCIA_OPTIONS) {
      const radio = el("input", {
        type: "radio",
        name: "eloisa-lab-procedencia",
        value: option,
        checked: procedencia === option ? true : null,
        onChange: () => {
          procedencia = option;
          for (const item of procChipNodes) {
            item.chip.classList.toggle("is-checked", item.value === procedencia);
          }
        },
      });
      const chip = el(
        "label",
        { className: `order-chip ${procedencia === option ? "is-checked" : ""}`.trim() },
        [radio, el("span", { text: option })]
      );
      procChipNodes.push({ value: option, chip, radio });
    }

    const fonasaChipNodes = [];
    for (const level of clinical.FONASA_LEVELS) {
      const btn = el("button", {
        className: `order-chip order-chip-btn ${fonasaLevel === level ? "is-checked" : ""}`.trim(),
        type: "button",
        dataset: { labFonasa: level },
        "aria-pressed": String(fonasaLevel === level),
        text: level,
        onClick: () => {
          previsionTouched = true;
          fonasaLevel = fonasaLevel === level ? "" : level;
          syncPrevisionUI();
        },
      });
      fonasaChipNodes.push({ level, btn });
    }
    refs.fonasaChipNodes = fonasaChipNodes;

    const praisCheckbox = el("input", {
      type: "checkbox",
      checked: prais ? true : null,
      onChange: (e) => {
        previsionTouched = true;
        prais = /** @type {HTMLInputElement} */ (e.target).checked;
        praisChip.classList.toggle("is-checked", prais);
      },
    });
    const praisChip = el(
      "label",
      {
        className: `order-chip ${prais ? "is-checked" : ""}`.trim(),
        dataset: { labPrais: "1" },
      },
      [praisCheckbox, el("span", { text: "PRAIS" })]
    );
    refs.praisCheckbox = praisCheckbox;
    refs.praisChip = praisChip;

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
    const searchInput = el("input", {
      className: "order-search-input",
      type: "search",
      placeholder: "Buscar examen o sigla (cbc, crea, pcr, elp, tsh, hba1c)…",
      "aria-label": "Buscar exámenes de laboratorio",
      autocomplete: "off",
      onInput: (e) => {
        searchQuery = /** @type {HTMLInputElement} */ (e.target).value;
        applySearchFilter();
      },
    });
    refs.searchInput = searchInput;

    const groupSelect = el("select", {
      className: "order-select",
      "aria-label": "Grupos de exámenes guardados",
      onChange: (e) => {
        selectedGroupKey = /** @type {HTMLSelectElement} */ (e.target).value;
        refs.btnApplyGroup.disabled = !selectedGroupKey;
        refs.btnDeleteGroup.disabled = !selectedGroupKey;
      },
    });
    refs.groupSelect = groupSelect;

    const btnApplyGroup = el("button", {
      className: "order-mini-btn",
      type: "button",
      text: "Añadir grupo",
      disabled: true,
      onClick: () => {
        const group = savedGroups.find((g) => clinical.labGroupKey(g.name) === selectedGroupKey);
        if (!group) return;
        for (const key of group.keys) {
          selectedKeys.add(key);
          const cb = refs.checkboxByKey.get(key);
          if (cb) cb.checked = true;
        }
        renderSelectedChips();
        updateSummaryAndCounts();
        showToast(`Grupo "${group.name}" aplicado`);
      },
    });
    refs.btnApplyGroup = btnApplyGroup;

    const btnSaveGroup = el("button", {
      className: "order-mini-btn",
      type: "button",
      text: "Guardar grupo",
      disabled: true,
      onClick: () => setGroupEditorOpen(!editingGroup),
    });
    refs.btnSaveGroup = btnSaveGroup;

    const btnDeleteGroup = el("button", {
      className: "order-mini-btn danger",
      type: "button",
      text: "×",
      title: "Eliminar grupo seleccionado",
      "aria-label": "Eliminar grupo seleccionado",
      disabled: true,
      onClick: () => {
        const group = savedGroups.find((g) => clinical.labGroupKey(g.name) === selectedGroupKey);
        if (!group) return;
        savedGroups = savedGroups.filter((g) => clinical.labGroupKey(g.name) !== selectedGroupKey);
        selectedGroupKey = "";
        saveStoredGroups(savedGroups);
        renderGroupsSelect();
        showToast(`Grupo "${group.name}" eliminado`);
      },
    });
    refs.btnDeleteGroup = btnDeleteGroup;

    const btnClearSelected = el("button", {
      className: "order-mini-btn danger hidden",
      type: "button",
      text: "Limpiar",
      title: "Desmarcar todos los exámenes",
      onClick: () => {
        selectedKeys.clear();
        for (const cb of refs.checkboxByKey.values()) cb.checked = false;
        renderSelectedChips();
        updateSummaryAndCounts();
      },
    });
    refs.btnClearSelected = btnClearSelected;

    const groupNameInput = el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "48",
      placeholder: "Nombre del grupo (ej. Control crónico)",
      "aria-label": "Nombre del grupo de exámenes",
      onKeydown: (e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setGroupEditorOpen(false);
        } else if (e.key === "Enter") {
          e.preventDefault();
          confirmSaveGroup();
        }
      },
    });
    refs.groupNameInput = groupNameInput;

    function confirmSaveGroup() {
      const name = clinical.cleanText(groupNameInput.value).slice(0, 48);
      if (!name || selectedKeys.size === 0) {
        setFeedback("Escribe un nombre y selecciona al menos un examen.", true);
        return;
      }
      const nextList = clinical.normalizeLabGroups([
        ...savedGroups.filter((g) => clinical.labGroupKey(g.name) !== clinical.labGroupKey(name)),
        { name, keys: [...selectedKeys] },
      ]);
      savedGroups = nextList;
      selectedGroupKey = clinical.labGroupKey(name);
      saveStoredGroups(savedGroups);
      setGroupEditorOpen(false);
      renderGroupsSelect();
      setFeedback(`Grupo "${name}" guardado localmente.`);
    }

    const groupEditor = el("div", { className: "lab-group-editor hidden" }, [
      groupNameInput,
      el("button", {
        className: "primary-sm-btn",
        type: "button",
        text: "Guardar",
        onClick: confirmSaveGroup,
      }),
      el("button", {
        className: "order-mini-btn",
        type: "button",
        text: "Cancelar",
        onClick: () => setGroupEditorOpen(false),
      }),
    ]);
    refs.groupEditor = groupEditor;

    const selectedChips = el("div", {
      className: "lab-selected-chips hidden",
      "aria-label": "Exámenes seleccionados",
    });
    refs.selectedChips = selectedChips;

    const searchStatus = el("div", {
      className: "lab-search-status hidden",
      role: "status",
      "aria-live": "polite",
    });
    refs.searchStatus = searchStatus;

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
    const byId = Object.fromEntries(clinical.EXAM_CATEGORIES.map((c) => [c.id, c]));
    const columnNodes = clinical.LAB_FORM_COLUMNS.map((colIds) => {
      const cardsInCol = colIds.map((catId) => {
        const category = byId[catId];
        const rowsInCat = category.exams.map((examLabel) => {
          const key = `${category.id}|${examLabel}`;
          const checkbox = el("input", {
            type: "checkbox",
            checked: selectedKeys.has(key) ? true : null,
            dataset: { examKey: key },
            onChange: (e) => {
              const checked = /** @type {HTMLInputElement} */ (e.target).checked;
              if (checked) selectedKeys.add(key);
              else selectedKeys.delete(key);
              renderSelectedChips();
              updateSummaryAndCounts();
            },
          });
          refs.checkboxByKey.set(key, checkbox);
          const rowNode = el("label", { className: "lab-exam-row" }, [
            checkbox,
            el("span", { text: examLabel }),
          ]);
          const rowEntry = { key, label: examLabel, node: rowNode };
          refs.examRows.push(rowEntry);
          return rowEntry;
        });

        const cardNode = el("section", { className: "lab-cat-card" }, [
          el("header", { className: "lab-cat-header" }, [
            el("span", { text: category.name }),
            category.tube && el("small", { text: category.tube }),
          ]),
          el("div", { className: "lab-cat-body" }, rowsInCat.map((r) => r.node)),
        ]);
        const cardEntry = { id: catId, node: cardNode, rows: rowsInCat };
        refs.categoryCards.push(cardEntry);
        return cardEntry;
      });

      const colNode = el("div", { className: "lab-grid-col" }, cardsInCol.map((c) => c.node));
      refs.columns.push({ node: colNode, cards: cardsInCol });
      return colNode;
    });

    const examGrid = el("div", { className: "lab-exam-grid" }, columnNodes);

    // Footer fields (Otros + Médico tratante)
    const otrosInput = el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "160",
      autocomplete: "off",
      value: otros,
      placeholder: "Otros exámenes solicitados…",
      "aria-label": "Otros exámenes",
      onInput: (e) => {
        otros = /** @type {HTMLInputElement} */ (e.target).value;
        updateSummaryAndCounts();
      },
    });
    const medicoInput = el("input", {
      className: "order-field-input",
      type: "text",
      maxlength: "120",
      autocomplete: "off",
      value: medico,
      placeholder: "Nombre médico tratante",
      "aria-label": "Médico tratante",
      onInput: (e) => {
        medico = /** @type {HTMLInputElement} */ (e.target).value;
      },
    });
    refs.otrosInput = otrosInput;
    refs.medicoInput = medicoInput;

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

    const feedback = el("div", {
      className: "order-feedback hidden",
      role: "status",
      "aria-live": "polite",
    });
    refs.feedback = feedback;

    const body = el("div", { className: "order-modal-body" }, [
      patientCard,
      metaCard,
      selectionCard,
      examGrid,
      footerCard,
      feedback,
    ]);

    modalEl.replaceChildren(topbar, body);
  }

  /**
   * Opens the Lab Order modal pre-populated with the selected patient's data.
   * @param {any} att
   * @param {any} [session]
   */
  async function open(att, session = null) {
    const seq = ++openSeq;
    draft = clinical.buildOrderPatientDraft(att, session);
    blankMode = false;
    editingPatient = !draft.birthDate || !draft.diagnosis;
    procedencia = draft.procedencia || "Policlínico";
    fonasaLevel = "";
    prais = false;
    previsionTouched = false;
    otros = "";
    medico = draft.physician || "";
    copies = 1;
    searchQuery = "";
    editingGroup = false;
    selectedKeys = new Set();
    selectedGroupKey = "";
    feedbackText = "";
    feedbackIsError = false;
    openState = true;

    buildModalDom();
    modalEl.classList.remove("hidden");
    renderGroupsSelect();
    renderSelectedChips();
    applySearchFilter();
    updateSummaryAndCounts();

    // Auto-populate Previsión (FONASA A/B/C/D and PRAIS) from Rayen usuarioAps;
    // N° Ficha is intentionally left empty per clinical requirement.
    if (typeof loadPatientProfile === "function" && att) {
      Promise.resolve()
        .then(() => loadPatientProfile(att))
        .then((profile) => {
          if (
            !openState ||
            seq !== openSeq ||
            !profile ||
            previsionTouched ||
            blankMode
          ) {
            return;
          }
          let changed = false;
          if (
            !fonasaLevel &&
            profile.fonasaLevel &&
            clinical.FONASA_LEVELS.includes(profile.fonasaLevel)
          ) {
            fonasaLevel = profile.fonasaLevel;
            changed = true;
          }
          if (!prais && profile.prais) {
            prais = true;
            changed = true;
          }
          if (changed) syncPrevisionUI();
        })
        .catch(() => {});
    }

    try {
      const stored = await loadStoredGroups();
      if (!openState || seq !== openSeq) return;
      savedGroups = clinical.normalizeLabGroups(stored);
      renderGroupsSelect();
    } catch {
      // Ignore storage read failures
    }
  }

  return {
    open,
    close,
    isOpen,
  };
}
