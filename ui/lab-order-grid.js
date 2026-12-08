/**
 * Interactive 3-column HHR lab exam grid, search filter, selected chips bar,
 * and miniature draggable `FIRMA:` footer preview extracted from `ui/lab-order-modal.js`.
 * Strictly XSS-safe (`createElement`/`textContent` only) and zero explicit `any`.
 */
import { el, svgIcon } from "./dom.js";
import { createDraggableSigningOverlay } from "./order-signing-overlay.js";

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   tube?: string,
 *   exams: readonly string[],
 * }} LabExamCategory
 * @typedef {{
 *   key: string,
 *   label: string,
 *   node: HTMLElement,
 * }} LabExamRowEntry
 * @typedef {{
 *   id: string,
 *   node: HTMLElement,
 *   rows: LabExamRowEntry[],
 * }} LabCategoryCardEntry
 * @typedef {{
 *   node: HTMLElement,
 *   cards: LabCategoryCardEntry[],
 * }} LabColumnEntry
 * @typedef {{
 *   EXAM_CATEGORIES: readonly LabExamCategory[],
 *   LAB_FORM_COLUMNS: readonly (readonly string[])[],
 *   cleanText: (text: unknown) => string,
 *   matchesLabExamSearch: (label: string, query: string) => boolean,
 *   normalizeLabSearchText: (query: string) => string,
 *   getOrderSigningBounds: (docId: string) => {
 *     minX: number,
 *     maxX: number,
 *     minY: number,
 *     maxY: number,
 *     minWidth?: number,
 *     maxWidth?: number,
 *   },
 * }} LabGridClinicalApi
 * @typedef {{
 *   dataUrl: string,
 *   placement: { x: number, y: number, width: number },
 * }} SigningPlacementItem
 * @typedef {{
 *   getSigningForDoc: (docId: string) => ({ signature?: SigningPlacementItem | null, stamp?: SigningPlacementItem | null } | null),
 *   updatePlacement: (kind: "signature" | "stamp", next: Partial<{ x: number, y: number, width: number }>) => void,
 * }} LabSigningPanelHandle
 */

/**
 * Builds the 3-column official Hospital Hanga Roa exam grid and its interactive lookup maps.
 * @param {{
 *   clinical: LabGridClinicalApi,
 *   selectedKeys: Set<string>,
 *   onToggle: (key: string, checked: boolean) => void,
 * }} opts
 */
export function buildLabExamGrid({ clinical, selectedKeys, onToggle }) {
  /** @type {Map<string, HTMLInputElement>} */
  const checkboxByKey = new Map();
  /** @type {LabExamRowEntry[]} */
  const examRows = [];
  /** @type {LabCategoryCardEntry[]} */
  const categoryCards = [];
  /** @type {LabColumnEntry[]} */
  const columns = [];

  /** @type {Record<string, LabExamCategory>} */
  const byId = Object.fromEntries(clinical.EXAM_CATEGORIES.map((c) => [c.id, c]));

  const columnNodes = clinical.LAB_FORM_COLUMNS.map((colIds) => {
    const cardsInCol = colIds.map((catId) => {
      const category = byId[catId];
      const rowsInCat = category.exams.map((examLabel) => {
        const key = `${category.id}|${examLabel}`;
        const checkbox = /** @type {HTMLInputElement} */ (
          el("input", {
            type: "checkbox",
            checked: selectedKeys.has(key) ? true : null,
            dataset: { examKey: key },
            onChange: (/** @type {Event} */ e) => {
              const checked = /** @type {HTMLInputElement} */ (e.target).checked;
              onToggle(key, checked);
            },
          })
        );
        checkboxByKey.set(key, checkbox);
        const rowNode = el("label", { className: "lab-exam-row" }, [
          checkbox,
          el("span", { text: examLabel }),
        ]);
        const rowEntry = { key, label: examLabel, node: rowNode };
        examRows.push(rowEntry);
        return rowEntry;
      });

      const cardNode = el("section", { className: "lab-cat-card" }, [
        el("header", { className: "lab-cat-header" }, [
          el("span", { text: category.name }),
          category.tube && el("small", { text: category.tube }),
        ]),
        el(
          "div",
          { className: "lab-cat-body" },
          rowsInCat.map((r) => r.node)
        ),
      ]);
      const cardEntry = { id: catId, node: cardNode, rows: rowsInCat };
      categoryCards.push(cardEntry);
      return cardEntry;
    });

    const colNode = el(
      "div",
      { className: "lab-grid-col" },
      cardsInCol.map((c) => c.node)
    );
    columns.push({ node: colNode, cards: cardsInCol });
    return colNode;
  });

  const examGrid = el("div", { className: "lab-exam-grid" }, columnNodes);
  return { examGrid, checkboxByKey, examRows, categoryCards, columns };
}

/**
 * Renders removable pill chips for every currently selected laboratory exam.
 * @param {{
 *   container: HTMLElement | null | undefined,
 *   selectedKeys: Set<string>,
 *   checkboxByKey: Map<string, HTMLInputElement> | undefined,
 *   onRemove: (key: string) => void,
 * }} opts
 */
export function renderLabSelectedChips({ container, selectedKeys, checkboxByKey, onRemove }) {
  if (!container) return;
  if (selectedKeys.size === 0) {
    container.classList.add("hidden");
    container.replaceChildren();
    return;
  }
  container.classList.remove("hidden");
  const chips = [...selectedKeys].map((key) => {
    const label = key.split("|").slice(1).join("|") || key;
    return el(
      "button",
      {
        className: "lab-selected-chip",
        type: "button",
        "aria-label": `Quitar ${label}`,
        onClick: () => {
          const checkbox = checkboxByKey?.get(key);
          if (checkbox) checkbox.checked = false;
          onRemove(key);
        },
      },
      [el("span", { text: label }), el("span", { className: "chip-x" }, [svgIcon("close", 9)])]
    );
  });
  container.replaceChildren(...chips);
}

/**
 * Applies live exam search filtering across rows, category cards, and columns.
 * @param {{
 *   clinical: LabGridClinicalApi,
 *   examRows: LabExamRowEntry[] | undefined,
 *   categoryCards: LabCategoryCardEntry[] | undefined,
 *   columns: LabColumnEntry[] | undefined,
 *   searchStatus: HTMLElement | null | undefined,
 *   searchQuery: string,
 * }} opts
 */
export function applyLabExamSearchFilter({
  clinical,
  examRows,
  categoryCards,
  columns,
  searchStatus,
  searchQuery,
}) {
  if (!examRows || !categoryCards) return;
  let visible = 0;
  for (const row of examRows) {
    const match = clinical.matchesLabExamSearch(row.label, searchQuery);
    row.node.classList.toggle("hidden", !match);
    if (match) visible += 1;
  }
  for (const card of categoryCards) {
    const hasVisible = card.rows.some((r) => !r.node.classList.contains("hidden"));
    card.node.classList.toggle("hidden", !hasVisible);
  }
  for (const col of columns || []) {
    const hasVisible = col.cards.some((c) => !c.node.classList.contains("hidden"));
    col.node.classList.toggle("hidden", !hasVisible);
  }
  if (searchStatus) {
    const hasQ = Boolean(clinical.normalizeLabSearchText(searchQuery));
    if (!hasQ) {
      searchStatus.textContent = "";
      searchStatus.classList.add("hidden");
    } else {
      searchStatus.textContent = visible
        ? `${visible} ${visible === 1 ? "examen coincide" : "exámenes coinciden"}`
        : "Sin coincidencias. Prueba otro nombre o abreviatura (ej. cbc, crea, pcr, elp, tsh).";
      searchStatus.classList.remove("hidden");
    }
  }
}

/**
 * Builds the miniature lab footer preview card showing physician name and draggable `FIRMA:` slot.
 */
export function buildLabFirmaPreviewCard() {
  const labFirmaDoctor = el("span", { className: "lab-firma-preview-val" });
  const labFirmaSlot = el("span", { className: "lab-firma-preview-slot" });
  const labFirmaPreview = el("div", { className: "lab-firma-preview hidden" }, [
    el("div", {
      className: "lab-firma-preview-caption",
      text: "Vista previa del pie de firma (arrastra para ajustar)",
    }),
    el("div", { className: "lab-firma-preview-sheet" }, [
      el("div", { className: "lab-firma-preview-line" }, [
        el("b", { text: "MEDICO TRATANTE:" }),
        labFirmaDoctor,
      ]),
      el("div", { className: "lab-firma-preview-line is-firma" }, [
        el("b", { text: "FIRMA:" }),
        labFirmaSlot,
      ]),
    ]),
  ]);
  return { labFirmaPreview, labFirmaDoctor, labFirmaSlot };
}

/**
 * Renders live draggable signature and stamp overlays inside the miniature `FIRMA:` preview.
 * @param {{
 *   labFirmaPreview: HTMLElement | null | undefined,
 *   labFirmaDoctor: HTMLElement | null | undefined,
 *   labFirmaSlot: HTMLElement | null | undefined,
 *   signingPanel: LabSigningPanelHandle | null | undefined,
 *   clinical: LabGridClinicalApi,
 *   medico: string,
 * }} opts
 */
export function renderLabFirmaPreviewNodes({
  labFirmaPreview,
  labFirmaDoctor,
  labFirmaSlot,
  signingPanel,
  clinical,
  medico,
}) {
  if (!labFirmaPreview || !labFirmaSlot || !signingPanel) return;
  const signing = signingPanel.getSigningForDoc("lab");
  const hasAny = Boolean(signing?.signature || signing?.stamp);
  labFirmaPreview.classList.toggle("hidden", !hasAny);
  if (labFirmaDoctor) {
    labFirmaDoctor.textContent = clinical.cleanText(medico).toUpperCase();
  }
  if (!hasAny || !signing) {
    labFirmaSlot.replaceChildren();
    return;
  }
  const bounds = clinical.getOrderSigningBounds("lab");
  /** @type {HTMLElement[]} */
  const nodes = [];
  /** @type {readonly ("stamp" | "signature")[]} */
  const kinds = ["stamp", "signature"];
  for (const kind of kinds) {
    const item = signing[kind];
    if (!item) continue;
    nodes.push(
      createDraggableSigningOverlay({
        kind,
        dataUrl: item.dataUrl,
        box: item.placement,
        bounds,
        className: "lab-firma-overlay",
        maxHeightStyle: "32cqw",
        getContainerRect: () =>
          typeof labFirmaSlot.getBoundingClientRect === "function"
            ? labFirmaSlot.getBoundingClientRect()
            : { width: 320, height: 22 },
        onCommit: (next) => signingPanel.updatePlacement(kind, next),
      })
    );
  }
  labFirmaSlot.replaceChildren(...nodes);
}
