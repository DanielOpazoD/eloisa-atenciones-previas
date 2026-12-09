/**
 * Interactive Hospital Hanga Roa Laboratory Exam Order modal for the Side Panel.
 * Strictly XSS-safe (createElement/textContent only — zero innerHTML/document.write),
 * zero direct extension API calls (storage & assets injected), zero direct store mutations.
 */
import { createModalShell } from "./dom.js";
import {
  resolvePrintableOrderPatient,
  applyOrderFeedback,
} from "./order-patient-card.js";
import { resolveOrderClinicianScope } from "./order-signing-panel.js";
import {
  renderLabSelectedChips,
  applyLabExamSearchFilter,
  renderLabFirmaPreviewNodes,
} from "./lab-order-grid.js";
import {
  buildLabOrderModalDom,
  renderLabGroupsSelect,
  syncLabPrevisionUi,
} from "./lab-order-view.js";

/**
 * @import { Attention, OrderPatientDraft, SanitizedSession } from "../lib/clinical/types.js"
 * @import { LabGroup, LabOrderRefs } from "./lab-order-view.js"
 * @param {{
 *   modalEl: HTMLElement,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   pdfViewer: { openHtmlString: (p: { html: string, title: string, fileName: string }) => unknown, printHtmlString?: (p: { html: string, title: string, fileName: string }) => unknown },
 *   loadLogoDataUrl: () => Promise<string>,
 *   loadStoredGroups: () => Promise<unknown>,
 *   saveStoredGroups: (groups: LabGroup[]) => void,
 *   loadPatientProfile?: ((att: Attention) => Promise<{ fonasaLevel?: string, prais?: boolean } | null>) | null,
 *   signingStore?: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore> | null,
 *   getClinicianScope?: ((session?: Record<string, unknown> | null) => string) | null,
 *   readSigningImageImpl?: typeof import("./document-signing-assets.js").readSigningImage,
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
  signingStore = null,
  getClinicianScope = null,
  readSigningImageImpl = undefined,
  showToast = () => {},
}) {
  const shell = createModalShell(modalEl);
  let openSeq = 0;
  /** @type {(OrderPatientDraft & Record<string, unknown>) | null} */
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
  /** @type {LabGroup[]} */
  let savedGroups = [];
  let selectedGroupKey = "";
  let feedbackText = "";
  let feedbackIsError = false;

  /** @type {LabOrderRefs | null} */
  let refs = null;

  const isOpen = shell.isOpen;

  function close() {
    refs?.signingPanel?.destroy?.();
    draft = null;
    selectedKeys = new Set();
    editingGroup = false;
    searchQuery = "";
    feedbackText = "";
    feedbackIsError = false;
    refs = null;
    shell.hide();
  }

  function renderLabFirmaPreview() {
    if (!refs) return;
    renderLabFirmaPreviewNodes({
      labFirmaPreview: refs.labFirmaPreview,
      labFirmaDoctor: refs.labFirmaDoctor,
      labFirmaSlot: refs.labFirmaSlot,
      signingPanel: refs.signingPanel,
      clinical,
      medico,
    });
  }

  function getPrintablePatient() {
    return resolvePrintableOrderPatient({
      draft,
      blankMode,
      fields: ["name", "run", "birthDate", "diagnosis", "ficha"],
      cleanText: clinical.cleanText,
    });
  }

  function getSelectedCount() {
    return selectedKeys.size + (clinical.cleanText(otros) ? 1 : 0);
  }

  /** @param {string} text */
  function setFeedback(text, isError = false) {
    feedbackText = text || "";
    feedbackIsError = Boolean(isError);
    applyOrderFeedback(refs?.feedback, feedbackText, feedbackIsError);
  }

  function syncPrevisionUI() {
    syncLabPrevisionUi(refs, { fonasaLevel, prais });
  }

  function updateSummaryAndCounts() {
    if (!isOpen() || !refs) return;

    const count = getSelectedCount();
    refs.countBadge.textContent = count === 1 ? "1 examen" : `${count} exámenes`;
    refs.countBadge.classList.toggle("is-active", count > 0);

    const printable = getPrintablePatient();
    refs.printBtn.disabled = !printable;
    refs.previewBtn.disabled = !printable;

    refs.headerPatient.textContent = blankMode
      ? "Sin identificación"
      : draft?.name || draft?.run || "Paciente";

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

    refs.btnSaveGroup.disabled = selectedKeys.size === 0;
    refs.btnClearSelected.classList.toggle("hidden", selectedKeys.size === 0);
  }

  function renderSelectedChips() {
    if (!refs) return;
    renderLabSelectedChips({
      container: refs.selectedChips,
      selectedKeys,
      checkboxByKey: refs.checkboxByKey,
      onRemove: (key) => {
        selectedKeys.delete(key);
        renderSelectedChips();
        updateSummaryAndCounts();
      },
    });
  }

  function applySearchFilter() {
    applyLabExamSearchFilter({
      clinical,
      examRows: refs?.examRows || [],
      categoryCards: refs?.categoryCards || [],
      columns: refs?.columns || [],
      searchStatus: refs?.searchStatus,
      searchQuery,
    });
  }

  function renderGroupsSelect() {
    selectedGroupKey = renderLabGroupsSelect({
      refs,
      clinical,
      savedGroups,
      selectedGroupKey,
    });
  }

  /** @param {boolean} isEditing */
  function setGroupEditorOpen(isEditing) {
    editingGroup = Boolean(isEditing);
    if (!refs) return;
    refs.groupEditor.classList.toggle("hidden", !editingGroup);
    if (editingGroup) {
      refs.groupNameInput.value = "";
      refs.groupNameInput.focus();
    }
  }

  function confirmSaveGroup() {
    if (!refs) return;
    const name = clinical.cleanText(refs.groupNameInput.value).slice(0, 48);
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
        signing: refs?.signingPanel ? refs.signingPanel.getSigningForDoc("lab") : null,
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
        `No se pudo generar la orden: ${err instanceof Error && err.message ? err.message : String(err)}`,
        true
      );
    }
  }

  function buildModalDom() {
    const built = buildLabOrderModalDom({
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
      onClose: close,
      onPreview: () => void handlePrint({ previewOnly: true }),
      onPrint: () => void handlePrint({ previewOnly: false }),
      onCopiesInput: (val) => {
        copies = val;
      },
      onBlankChange: (isBlank) => {
        blankMode = isBlank;
        updateSummaryAndCounts();
      },
      onFieldInput: (key, val) => {
        if (!draft) return;
        draft[key] = val;
        updateSummaryAndCounts();
      },
      onToggleEditPatient: () => {
        editingPatient = !editingPatient;
        updateSummaryAndCounts();
      },
      onProcedenciaChange: (option) => {
        procedencia = option;
      },
      onToggleFonasa: (level) => {
        previsionTouched = true;
        fonasaLevel = fonasaLevel === level ? "" : level;
        syncPrevisionUI();
      },
      onTogglePrais: (checked) => {
        previsionTouched = true;
        prais = checked;
      },
      onSearchInput: (query) => {
        searchQuery = query;
        applySearchFilter();
      },
      onGroupSelectChange: (groupKey) => {
        selectedGroupKey = groupKey;
        if (refs) {
          refs.btnApplyGroup.disabled = !selectedGroupKey;
          refs.btnDeleteGroup.disabled = !selectedGroupKey;
        }
      },
      onApplyGroup: () => {
        const group = savedGroups.find((g) => clinical.labGroupKey(g.name) === selectedGroupKey);
        if (!group) return;
        for (const key of group.keys) {
          selectedKeys.add(key);
          const cb = refs?.checkboxByKey.get(key);
          if (cb) cb.checked = true;
        }
        renderSelectedChips();
        updateSummaryAndCounts();
        showToast(`Grupo "${group.name}" aplicado`);
      },
      onToggleGroupEditor: () => setGroupEditorOpen(!editingGroup),
      onDeleteGroup: () => {
        const group = savedGroups.find((g) => clinical.labGroupKey(g.name) === selectedGroupKey);
        if (!group) return;
        savedGroups = savedGroups.filter((g) => clinical.labGroupKey(g.name) !== selectedGroupKey);
        selectedGroupKey = "";
        saveStoredGroups(savedGroups);
        renderGroupsSelect();
        showToast(`Grupo "${group.name}" eliminado`);
      },
      onClearSelected: () => {
        selectedKeys.clear();
        for (const cb of refs?.checkboxByKey.values() || []) cb.checked = false;
        renderSelectedChips();
        updateSummaryAndCounts();
      },
      onConfirmSaveGroup: confirmSaveGroup,
      onCancelGroupEditor: () => setGroupEditorOpen(false),
      onToggleExam: (key, checked) => {
        if (checked) selectedKeys.add(key);
        else selectedKeys.delete(key);
        renderSelectedChips();
        updateSummaryAndCounts();
      },
      onOtrosInput: (val) => {
        otros = val;
        updateSummaryAndCounts();
      },
      onMedicoInput: (val) => {
        medico = val;
        renderLabFirmaPreview();
      },
      onSigningChange: renderLabFirmaPreview,
    });

    refs = built.refs;
    modalEl.replaceChildren(built.topbar, built.body);
  }

  /**
   * Opens the Lab Order modal pre-populated with the selected patient's data.
   * @param {Attention | null | undefined} att
   * @param {SanitizedSession | null} [session]
   */
  async function open(att, session = null) {
    shell.show();
    const seq = ++openSeq;
    const nextDraft = /** @type {OrderPatientDraft & Record<string, unknown>} */ (
      clinical.buildOrderPatientDraft(att, session)
    );
    draft = nextDraft;
    blankMode = false;
    editingPatient = !nextDraft.birthDate || !nextDraft.diagnosis;
    procedencia = nextDraft.procedencia || "Policlínico";
    fonasaLevel = "";
    prais = false;
    previsionTouched = false;
    otros = "";
    medico = nextDraft.physician || "";
    copies = 1;
    searchQuery = "";
    editingGroup = false;
    selectedKeys = new Set();
    selectedGroupKey = "";
    feedbackText = "";
    feedbackIsError = false;

    buildModalDom();
    renderGroupsSelect();
    renderSelectedChips();
    applySearchFilter();
    updateSummaryAndCounts();
    void refs?.signingPanel?.load(
      resolveOrderClinicianScope(
        getClinicianScope,
        /** @type {Record<string, unknown> | null} */ (/** @type {unknown} */ (session))
      )
    );

    // Auto-populate Previsión (FONASA A/B/C/D and PRAIS) from Rayen usuarioAps;
    // N° Ficha is intentionally left empty per clinical requirement.
    if (typeof loadPatientProfile === "function" && att) {
      Promise.resolve()
        .then(() => loadPatientProfile(att))
        .then((profile) => {
          if (
            !isOpen() ||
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
      if (!isOpen() || seq !== openSeq) return;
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
