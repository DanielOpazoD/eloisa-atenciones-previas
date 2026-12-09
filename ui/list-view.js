/**
 * Encapsulated master list view with progressive rendering (zero module-level mutable state).
 * Row markup is built by `ui/list-row.js`.
 */
import { el, buildHighlightedNodes } from "./dom.js";
import { ELOISA_SERVER_CAP } from "./store.js";
import { buildListDataWarnings } from "./list-warnings.js";
import {
  buildRxMenuItems,
  buildDocGroupMenuItems,
  buildAttachmentMenuItems,
  renderPopoverMenuItems,
} from "./doc-menus.js";
import {
  buildCompactRow,
  buildOpenLockNode,
  updateRowIndicators,
  syncListSelectionClasses,
  syncDraftMarks,
} from "./list-row.js";
import { formatUpcomingDayLabel } from "./upcoming-agenda.js";
import { extractMonthYearDivider } from "../lib/clinical/attention-identity.js";

export const INITIAL_RENDER_LIMIT = 80;
const RENDER_INCREMENT = 80;

/** Where the first loaded future agenda leaves "today" inside the list viewport (0–1). */
const UPCOMING_REVEAL_RATIO = 0.6;

/** @param {number} n @param {string} one @param {string} many */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** @param {number} ts */
const dayKeyOf = (ts) => {
  const d = new Date(ts);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
};

/**
 * Readable list counter ("10 atenciones · 6 pacientes"). A patient's own history
 * has a single patient, so it only counts attentions.
 * @param {number} attentionCount
 * @param {number} patientCount
 * @param {boolean} isHistory
 */
export function formatResultCount(attentionCount, patientCount, isHistory) {
  const attentions = plural(attentionCount, "atención", "atenciones");
  if (isHistory) return attentions;
  return `${attentions} · ${plural(patientCount, "paciente", "pacientes")}`;
}

/**
 * @typedef {import("../lib/clinical/types.js").Attention & { isUpcoming?: boolean }} ListAttention
 * @typedef {import("../lib/clinical/types.js").EmittedDocument} EmittedDocument
 * @typedef {{
 *   attentionList: HTMLElement,
 *   listLoading: HTMLElement,
 *   listLoadingText: HTMLElement,
 *   listCapWarning: HTMLElement,
 *   listError: HTMLElement,
 *   resultCount?: HTMLElement | null,
 * }} ListViewDom
 * @typedef {{
 *   onPin: (att: ListAttention) => void,
 *   onExpand: (att: ListAttention) => void,
 *   onOpenDocGroup?: ((att: ListAttention, docs: EmittedDocument[]) => void) | null,
 *   onOpenRxText?: ((att: ListAttention, docs: EmittedDocument[]) => void) | null,
 *   onOpenAttachment?: ((att: ListAttention, attachment: unknown) => void) | null,
 *   onTogglePatientGroup: (key: string) => void,
 *   onLookupRut?: ((query: string) => void) | null,
 *   getPatientExtras?: ((att: ListAttention) => unknown) | null,
 *   getDraftState?: ((att: ListAttention) => "none" | "ready" | "outdated" | null) | null,
 * }} ListViewCallbacks
 */

/**
 * @param {{
 *   dom: ListViewDom,
 *   store: ReturnType<typeof import("./store.js").createStore>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   callbacks: ListViewCallbacks,
 * }} deps
 */
export function createListView({ dom, store, clinical, callbacks }) {
  /** @type {{ items: ListAttention[], renderedCount: number, rowBase: Parameters<typeof buildCompactRow>[1] | null, compactPatient: boolean, dayKey: number, sawUpcoming: boolean, todayMarked: boolean, showMonthDividers: boolean, monthKey: string }} */
  let progressive = {
    items: [],
    renderedCount: 0,
    rowBase: null,
    compactPatient: false,
    dayKey: 0,
    sawUpcoming: false,
    todayMarked: false,
    showMonthDividers: false,
    monthKey: "",
  };
  /** Future appointments held by the store at the previous render. */
  let lastUpcomingCount = 0;

  const findTodayDivider = () =>
    typeof dom.attentionList.querySelector === "function"
      ? dom.attentionList.querySelector(".list-day-divider.is-today")
      : null;

  /** Distance from the top of the list viewport to the "today" divider, or null. */
  function measureTodayOffset() {
    const divider = findTodayDivider();
    if (!divider || typeof divider.getBoundingClientRect !== "function") return null;
    if (typeof dom.attentionList.getBoundingClientRect !== "function") return null;
    return divider.getBoundingClientRect().top - dom.attentionList.getBoundingClientRect().top;
  }

  /**
   * Day dividers of the future agenda: one per future day and one where today begins.
   * @param {ListAttention} att @param {DocumentFragment} frag
   */
  function appendDayDividerIfNeeded(att, frag) {
    if (att.isUpcoming) {
      const key = dayKeyOf(att.fechaTs);
      if (key !== progressive.dayKey) {
        progressive.dayKey = key;
        frag.appendChild(
          el("div", {
            className: "list-day-divider",
            role: "presentation",
            text: formatUpcomingDayLabel(att.fechaTs),
          })
        );
      }
      progressive.sawUpcoming = true;
      return;
    }
    if (progressive.sawUpcoming && !progressive.todayMarked) {
      progressive.todayMarked = true;
      frag.appendChild(
        el("div", {
          className: "list-day-divider is-today",
          role: "presentation",
          text: "Hoy y anteriores",
        })
      );
    }
    if (progressive.showMonthDividers) {
      const m = extractMonthYearDivider(att);
      if (m && m.key !== progressive.monthKey) {
        progressive.monthKey = m.key;
        frag.appendChild(
          el("div", {
            className: "list-month-divider",
            role: "presentation",
            dataset: { listMonth: m.key },
            text: m.fullLabel,
          })
        );
      }
    }
  }

  /** @type {{ el: HTMLElement, anchor: HTMLElement | null } | null} */
  let openRxPopover = null;

  function closeMenus() {
    if (!openRxPopover) return false;
    if (openRxPopover.anchor) {
      openRxPopover.anchor.setAttribute("aria-expanded", "false");
    }
    openRxPopover.el.remove();
    openRxPopover = null;
    return true;
  }

  /**
   * @param {HTMLElement} menuEl
   * @param {HTMLElement | null | undefined} anchorEl
   * @param {{ minW?: number, estH?: number }} [opts]
   */
  function positionAndMountPopover(menuEl, anchorEl, { minW = 196, estH = 74 } = {}) {
    if (anchorEl && typeof anchorEl.getBoundingClientRect === "function") {
      const rect = anchorEl.getBoundingClientRect();
      const vw = (typeof window !== "undefined" && window.innerWidth) || 400;
      const vh = (typeof window !== "undefined" && window.innerHeight) || 640;
      const menuW = minW;
      const menuH = estH;
      const preferBelow = rect.bottom + 4 + menuH <= vh - 8;
      const top = preferBelow ? rect.bottom + 4 : Math.max(8, rect.top - menuH - 4);
      const left = Math.max(8, Math.min(rect.right - menuW, vw - menuW - 8));
      menuEl.style.top = `${Math.round(top)}px`;
      menuEl.style.left = `${Math.round(left)}px`;
    }
    if (anchorEl) anchorEl.setAttribute("aria-expanded", "true");
    if (typeof document !== "undefined" && document.body) {
      document.body.appendChild(menuEl);
    }
    openRxPopover = { el: menuEl, anchor: anchorEl || null };
  }

  /**
   * @param {ListAttention} att
   * @param {EmittedDocument[]} group
   * @param {HTMLElement | null} anchorEl
   */
  function openRxMenu(att, group, anchorEl) {
    if (typeof callbacks.onOpenRxText !== "function" && group.length <= 1) {
      if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, group);
      return;
    }
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const itemDefs = buildRxMenuItems(att, group, {
      onOpenRxText: callbacks.onOpenRxText || null,
      onOpenSingleDoc: (doc) => {
        if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, [doc]);
      },
      onOpenAllDocs: (docs) => {
        if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, docs);
      },
    });
    const isMulti = group.length > 1;
    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover list-doc-popover",
        role: "menu",
        "aria-label": isMulti ? `Recetas (${group.length})` : "Opciones de receta",
      },
      renderPopoverMenuItems(itemDefs, closeMenus)
    );

    positionAndMountPopover(menuEl, anchorEl, {
      minW: 244,
      estH: Math.min(280, itemDefs.length * 44 + 14),
    });
  }

  /**
   * @param {ListAttention} att
   * @param {{ kind: string, name: string }} meta
   * @param {EmittedDocument[]} group
   * @param {HTMLElement | null} anchorEl
   */
  function openDocGroupMenu(att, meta, group, anchorEl) {
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const itemDefs = buildDocGroupMenuItems(group, {
      kind: meta.kind,
      fallbackName: meta.name,
      onOpenSingleDoc: (doc) => {
        if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, [doc]);
      },
      onOpenAllDocs: (docs) => {
        if (callbacks.onOpenDocGroup) callbacks.onOpenDocGroup(att, docs);
      },
    });

    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover list-doc-popover",
        role: "menu",
        "aria-label": `Detalle de ${meta.name}`,
      },
      renderPopoverMenuItems(itemDefs, closeMenus)
    );
    positionAndMountPopover(menuEl, anchorEl, {
      minW: 236,
      estH: Math.min(260, itemDefs.length * 42 + 12),
    });
  }

  /**
   * @param {ListAttention} att
   * @param {unknown[]} attachments
   * @param {HTMLElement | null} anchorEl
   */
  function openAttachmentsMenu(att, attachments, anchorEl) {
    if (openRxPopover && openRxPopover.anchor === anchorEl) {
      closeMenus();
      return;
    }
    closeMenus();

    const itemDefs = buildAttachmentMenuItems(att, attachments, {
      onOpenAttachment: callbacks.onOpenAttachment || null,
    });

    const menuEl = el(
      "div",
      {
        className: "print-menu list-rx-popover list-doc-popover",
        role: "menu",
        "aria-label": "Archivos adjuntos de la atención",
      },
      renderPopoverMenuItems(itemDefs, closeMenus)
    );
    positionAndMountPopover(menuEl, anchorEl, {
      minW: 244,
      estH: Math.min(260, itemDefs.length * 44 + 12),
    });
  }

  /** @param {PointerEvent} e */
  function onDocPointerDown(e) {
    if (!openRxPopover) return;
    const target = /** @type {Node | null} */ (e.target);
    if (target && (openRxPopover.el.contains(target) || openRxPopover.anchor?.contains(target))) {
      return;
    }
    closeMenus();
  }

  function onListScroll() {
    if (openRxPopover) closeMenus();
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("pointerdown", onDocPointerDown);
  }
  if (dom.attentionList && typeof dom.attentionList.addEventListener === "function") {
    dom.attentionList.addEventListener("scroll", onListScroll, { passive: true });
  }

  function destroy() {
    closeMenus();
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("pointerdown", onDocPointerDown);
    }
    if (dom.attentionList && typeof dom.attentionList.removeEventListener === "function") {
      dom.attentionList.removeEventListener("scroll", onListScroll);
    }
  }

  const rxMenuHandler = typeof callbacks.onOpenRxText === "function" ? openRxMenu : null;
  const docMenuHandler = openDocGroupMenu;
  const attachMenuHandler =
    typeof callbacks.onOpenAttachment === "function" ? openAttachmentsMenu : null;

  function appendNextFlatSlice(count = RENDER_INCREMENT) {
    const { items, renderedCount, rowBase, compactPatient } = progressive;
    if (!rowBase || renderedCount >= items.length) return false;

    const existingBtn = dom.attentionList.querySelector(".list-load-more");
    if (existingBtn) existingBtn.remove();

    const nextEnd = Math.min(items.length, renderedCount + count);
    const frag = document.createDocumentFragment();
    for (let i = renderedCount; i < nextEnd; i += 1) {
      appendDayDividerIfNeeded(items[i], frag);
      frag.appendChild(buildCompactRow(items[i], { ...rowBase, compactPatient }));
    }

    progressive.renderedCount = nextEnd;

    if (nextEnd < items.length) {
      const remaining = items.length - nextEnd;
      frag.appendChild(
        el("button", {
          className: "list-load-more",
          type: "button",
          text: `Mostrar más (${remaining} restantes)`,
          onClick: () => appendNextFlatSlice(RENDER_INCREMENT),
        })
      );
    }

    dom.attentionList.appendChild(frag);
    return true;
  }

  function appendMoreIfNearBottom() {
    if (progressive.renderedCount >= progressive.items.length) return false;
    const listEl = dom.attentionList;
    if (listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight - 160) {
      return false;
    }
    return appendNextFlatSlice(RENDER_INCREMENT);
  }

  /** @param {number} attId */
  function ensureRendered(attId) {
    if (!progressive.items.length || progressive.renderedCount >= progressive.items.length) {
      return;
    }
    const targetIdx = progressive.items.findIndex((a) => a.id === attId);
    if (targetIdx >= progressive.renderedCount) {
      appendNextFlatSlice(targetIdx - progressive.renderedCount + 20);
    }
  }

  function render() {
    closeMenus();
    const { state } = store;
    const isHistory = state.mode === "patientHistory";
    const loading = isHistory ? state.patientLoading : state.myLoading;
    const error = isHistory ? state.patientError : state.myError;
    const rawCount = isHistory ? state.patientRawCount : state.myRawCount;
    const flaggedCap = isHistory ? state.patientHitCap : state.myHitCap;
    const flaggedPartial = isHistory ? state.patientPartial : state.myPartial;

    dom.listLoading.classList.toggle("hidden", !loading);
    if (loading) {
      if (isHistory) {
        dom.listLoadingText.textContent = "Cargando historial del paciente…";
      } else if (state.datePresetDays > 100 || state.datePresetDays === -1) {
        dom.listLoadingText.textContent = "Cargando atenciones en tramos de 90 días…";
      } else {
        dom.listLoadingText.textContent = "Cargando tus atenciones…";
      }
    }

    const hitCap =
      !loading &&
      !error &&
      (flaggedCap === true || (flaggedCap == null && rawCount >= ELOISA_SERVER_CAP));
    const dataWarnings =
      loading || error
        ? []
        : buildListDataWarnings({
            hitCap,
            partial: flaggedPartial === true,
            stale: !isHistory && state.myStale === true,
          });
    dom.listCapWarning.classList.toggle("hidden", dataWarnings.length === 0);
    dom.listCapWarning.textContent = dataWarnings.join(" ");

    dom.listError.classList.toggle("hidden", !error);
    dom.listError.textContent = error || "";

    const visible = store.getVisibleAttentions();
    const groups = clinical.groupByPatient(visible);

    if (dom.resultCount) {
      // While the first load is in flight there is nothing to count yet.
      dom.resultCount.textContent =
        loading && !visible.length
          ? ""
          : formatResultCount(visible.length, groups.length, isHistory);
    }

    const upcomingCount = store.canShowUpcoming() ? state.upcomingAttentions.length : 0;
    const previousTodayOffset = measureTodayOffset();
    const revealUpcoming = upcomingCount > 0 && lastUpcomingCount === 0;
    lastUpcomingCount = upcomingCount;

    progressive = {
      items: [],
      renderedCount: 0,
      rowBase: null,
      compactPatient: false,
      dayKey: 0,
      sawUpcoming: false,
      todayMarked: false,
      showMonthDividers: false,
      monthKey: "",
    };
    dom.attentionList.replaceChildren();

    if (!visible.length && !loading) {
      const hasClinicalFilter = Boolean(
        state.statusFilter || state.attentionTypeFilter || state.icFilter || state.openOnlyFilter
      );
      const canGlobalRutLookup =
        typeof clinical.isLikelyRutQuery === "function" &&
        clinical.isLikelyRutQuery(state.searchQuery) &&
        typeof callbacks.onLookupRut === "function";
      const emptyMsg = state.searchQuery
        ? `Sin resultados en tu lista para "${state.searchQuery}".`
        : hasClinicalFilter
        ? "Sin atenciones que coincidan con los filtros activos."
        : isHistory
        ? "Sin atenciones registradas en este rango. Prueba ampliar a 2 o 5 años."
        : "No hay atenciones en este rango de fechas.";

      if (canGlobalRutLookup) {
        const formatted = clinical.formatRut(state.searchQuery);
        dom.attentionList.appendChild(
          el("div", { className: "list-empty list-empty-rut" }, [
            el("p", { className: "list-empty-msg", text: emptyMsg }),
            el("button", {
              className: "list-rut-lookup-btn",
              type: "button",
              iconText: ["search", `Buscar RUN ${formatted} en todo Eloísa`],
              onClick: () => callbacks.onLookupRut?.(state.searchQuery),
            }),
            el("p", {
              className: "list-empty-sub",
              text: "Abre el historial completo del paciente aunque nunca lo hayas atendido.",
            }),
          ])
        );
      } else {
        dom.attentionList.appendChild(el("div", { className: "list-empty", text: emptyMsg }));
      }
      return;
    }

    const rowBase = {
      state,
      clinical,
      compactPatient: isHistory,
      getPatientExtras: callbacks.getPatientExtras || null,
      onPin: callbacks.onPin,
      onExpand: callbacks.onExpand,
      onOpenDocGroup: callbacks.onOpenDocGroup,
      onOpenRxMenu: rxMenuHandler,
      onOpenDocMenu: docMenuHandler,
      onOpenAttachment: callbacks.onOpenAttachment || null,
      onOpenAttachmentMenu: attachMenuHandler,
      getDraftState: callbacks.getDraftState || null,
    };

    if (!isHistory && state.viewMode === "patients") {
      const frag = document.createDocumentFragment();
      for (const group of groups) {
        const isExpanded =
          state.expandedPatients.has(group.key) || groups.length <= 3;
        const shortGroupName =
          clinical.formatOrderPatientName(group.patientName) || group.patientName;
        const compactAge = clinical.formatCompactAge(group.ageText);
        const hasOpen = group.attentions.some((/** @type {ListAttention} */ a) => a.flags.abierta);

        const header = el(
          "button",
          {
            className: "patient-group-header",
            type: "button",
            onClick: () => callbacks.onTogglePatientGroup(group.key),
          },
          [
            el("div", { className: "patient-group-main" }, [
              el("div", { className: "att-top" }, [
                el("div", { className: "att-name-wrap" }, [
                  el(
                    "span",
                    { className: "att-patient phi", title: group.patientName },
                    buildHighlightedNodes(shortGroupName, state.searchQuery)
                  ),
                  hasOpen && buildOpenLockNode("Tiene al menos una atención abierta"),
                ]),
                el("span", {
                  className: "patient-group-count",
                  text: `${group.attentions.length}`,
                }),
              ]),
              el("div", { className: "att-meta" }, [
                el("div", { className: "att-meta-left" }, [
                  group.rutFormatted &&
                    el(
                      "span",
                      { className: "att-rut phi" },
                      buildHighlightedNodes(group.rutFormatted, state.searchQuery)
                    ),
                  group.rutFormatted &&
                    compactAge &&
                    el("span", { className: "att-meta-sep", text: "·" }),
                  compactAge &&
                    el("span", { className: "att-age", text: compactAge, title: group.ageText }),
                ]),
                el("span", {
                  className: "att-date",
                  text: clinical.formatCompactDateTime(group.latestAttention.fechaRaw),
                }),
              ]),
            ]),
          ]
        );

        const groupNode = el("div", { className: "patient-group" }, [header]);
        if (isExpanded) {
          groupNode.appendChild(
            el(
              "div",
              { className: "patient-group-items" },
              group.attentions.map((/** @type {ListAttention} */ att) =>
                buildCompactRow(att, { ...rowBase, compactPatient: true })
              )
            )
          );
        }
        frag.appendChild(groupNode);
      }
      dom.attentionList.appendChild(frag);
      return;
    }

    const pastMonthKeys = new Set();
    for (const rawAtt of visible) {
      const att = /** @type {ListAttention} */ (rawAtt);
      if (att.isUpcoming) continue;
      const m = extractMonthYearDivider(att);
      if (m) {
        pastMonthKeys.add(m.key);
        if (pastMonthKeys.size > 1) break;
      }
    }

    progressive = {
      items: visible,
      renderedCount: 0,
      rowBase,
      compactPatient: isHistory,
      dayKey: 0,
      sawUpcoming: false,
      todayMarked: false,
      showMonthDividers: pastMonthKeys.size > 1,
      monthKey: "",
    };
    appendNextFlatSlice(INITIAL_RENDER_LIMIT);
    if (upcomingCount > 0) keepTodayInPlace(visible, previousTodayOffset, revealUpcoming);
  }

  /**
   * The future agenda grows above the list, so a re-render must not move what the
   * clinician is reading: "today" stays where it was, and the first load leaves it
   * in the lower part of the viewport with the nearest future days just above.
   * @param {ListAttention[]} visible @param {number | null} previousOffset @param {boolean} reveal
   */
  function keepTodayInPlace(visible, previousOffset, reveal) {
    if (previousOffset == null && !reveal) return;
    const firstPast = visible.findIndex((att) => !att.isUpcoming);
    if (firstPast >= progressive.renderedCount) {
      appendNextFlatSlice(firstPast - progressive.renderedCount + 20);
    }
    const listEl = dom.attentionList;
    const offset = measureTodayOffset();
    if (offset == null) {
      // Only future rows are visible: the nearest ones are at the bottom.
      if (reveal) listEl.scrollTop = listEl.scrollHeight;
      return;
    }
    const target =
      previousOffset != null
        ? previousOffset
        : Math.round((Number(listEl.clientHeight) || 0) * UPCOMING_REVEAL_RATIO);
    listEl.scrollTop = Math.max(0, (Number(listEl.scrollTop) || 0) + offset - target);
  }

  function syncSelection() {
    syncListSelectionClasses(dom.attentionList, store.state);
  }

  /** @param {ListAttention} att */
  function updateRow(att) {
    updateRowIndicators(dom.attentionList, att, {
      clinical,
      getPatientExtras: callbacks.getPatientExtras || null,
      onOpenDocGroup: callbacks.onOpenDocGroup,
      onOpenRxMenu: rxMenuHandler,
      onOpenDocMenu: docMenuHandler,
      onOpenAttachment: callbacks.onOpenAttachment || null,
      onOpenAttachmentMenu: attachMenuHandler,
    });
  }

  /** Draft marks follow the draft store without rebuilding the list. */
  function refreshDraftMarks() {
    syncDraftMarks(dom.attentionList, (id) => store.findAttentionById(id), callbacks.getDraftState || null);
  }

  return {
    render,
    syncSelection,
    updateRow,
    refreshDraftMarks,
    appendMoreIfNearBottom,
    ensureRendered,
    closeMenus,
    destroy,
  };
}
