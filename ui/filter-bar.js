/**
 * Clinical filter bar: renders the dynamic selects (attention type / Telemedicina
 * specialties, emitted interconsultas), removable active filter pills and the IC
 * hydration hint, and wires its own controls and options drawer (`bind`).
 */
import { el, svgIcon } from "./dom.js";

/**
 * @typedef {{ value: string, label: string, count: number }} FilterFacetOption
 * @typedef {{
 *   statuses?: FilterFacetOption[],
 *   tlmTotal: number,
 *   teleSpecialties: FilterFacetOption[],
 *   exactTypes: FilterFacetOption[],
 *   icTotal: number,
 *   icSpecialties: FilterFacetOption[],
 *   openCount?: number,
 * }} FilterFacets
 * @typedef {{
 *   selectStatusFilter?: HTMLSelectElement | null,
 *   selectAttentionType: HTMLSelectElement,
 *   selectIcFilter: HTMLSelectElement,
 *   selectDatePreset: HTMLSelectElement,
 *   btnClearFilters: HTMLButtonElement,
 *   activeFiltersStrip: HTMLElement,
 *   optionsDrawer: HTMLElement,
 *   btnToggleOptions: HTMLButtonElement,
 *   customDateRow: HTMLElement,
 *   btnApplyDates: HTMLButtonElement,
 *   inputFromDate: HTMLInputElement,
 *   inputToDate: HTMLInputElement,
 *   btnViewChrono: HTMLButtonElement,
 *   btnViewPatients: HTMLButtonElement,
 *   icHydrationHint: HTMLElement,
 * }} FilterBarDom
 * @typedef {{
 *   state: ReturnType<typeof import("./store.js").createStore>["state"],
 *   getFilterFacets: () => FilterFacets,
 *   toggleOpenOnlyFilter: () => void,
 *   setStatusFilter: (val: string) => void,
 *   setAttentionTypeFilter: (val: string) => void,
 *   setIcFilter: (val: string) => void,
 *   setDatePreset: (days: number) => void,
 *   setCustomDateRange: (fromVal: string, toVal: string) => void,
 *   setViewMode: (mode: "chrono" | "patients") => void,
 *   clearClinicalFilters: () => void,
 * }} FilterBarStore
 * @typedef {{
 *   hydrateVisible: (limit?: number) => void,
 *   hydrateAllRemaining: () => void,
 *   getHydrationProgress: () => { hydrated: number, total: number, pending: number, active: boolean },
 * }} FilterBarHydrator
 */

/** @type {Readonly<Record<string, string>>} */
const STATUS_FALLBACK_LABELS = Object.freeze({
  agendado: "Agendado",
  espera: "En espera",
  iniciado: "Iniciado",
  completado: "Completado",
  inasistente: "Inasistente",
  pendiente: "Pendiente",
  cancelado: "Cancelado",
});

function pillRemoveIcon() {
  return el("span", { className: "pill-x", "aria-hidden": "true" }, [svgIcon("close", 9)]);
}

/** @param {string} value @param {FilterFacets | null | undefined} facets */
export function describeStatusFilter(value, facets) {
  if (!value) return "";
  const hit = (facets?.statuses || []).find((s) => s.value === value);
  if (hit) return hit.label;
  return STATUS_FALLBACK_LABELS[value] || value;
}

/** @param {string} value @param {FilterFacets} facets */
export function describeAttentionTypeFilter(value, facets) {
  if (!value) return "";
  if (value === "__TLM_ALL__") return "Telemedicina (todas)";
  const tele = facets.teleSpecialties.find((f) => f.value === value);
  if (tele) return tele.label;
  const exact = facets.exactTypes.find((f) => f.value === value);
  if (exact) return exact.label;
  return value.replace(/^(?:tlm|type):/, "");
}

/** @param {string} value @param {FilterFacets} facets */
export function describeIcFilter(value, facets) {
  if (!value) return "";
  if (value === "__ANY__") return "Con IC emitida";
  const spec = facets.icSpecialties.find((f) => f.value === value);
  if (spec) return `IC: ${spec.label}`;
  return `IC: ${value.replace(/^ic:/, "")}`;
}

/** @param {{ dom: FilterBarDom, store: FilterBarStore }} deps */
export function createFilterBar({ dom, store }) {
  /** @type {FilterFacets | null} */
  let lastStatusFacets = null;
  /** @type {string | null} */
  let lastStatusVal = null;
  /** @type {FilterFacets | null} */
  let lastTypeFacets = null;
  /** @type {string | null} */
  let lastTypeVal = null;
  /** @type {FilterFacets | null} */
  let lastIcFacets = null;
  /** @type {string | null} */
  let lastIcVal = null;

  function sync() {
    const { state } = store;
    const facets = store.getFilterFacets();

    // Populate Estado de cita / atención select only when facets or selected value changed
    if (dom.selectStatusFilter) {
      if (facets !== lastStatusFacets || state.statusFilter !== lastStatusVal) {
        const statusChildren = [el("option", { value: "", text: "Todos los estados" })];
        const statusValues = new Set([""]);
        for (const item of facets.statuses || []) {
          statusValues.add(item.value);
          statusChildren.push(
            el("option", { value: item.value, text: `${item.label} (${item.count})` })
          );
        }
        if (state.statusFilter && !statusValues.has(state.statusFilter)) {
          statusChildren.push(
            el("option", {
              value: state.statusFilter,
              text: `${describeStatusFilter(state.statusFilter, facets)} (0)`,
            })
          );
        }
        dom.selectStatusFilter.replaceChildren(...statusChildren);
        dom.selectStatusFilter.value = state.statusFilter;
        lastStatusFacets = facets;
        lastStatusVal = state.statusFilter;
      }
    }

    // Populate Tipo / Especialidad select only when facets or selected value changed
    if (facets !== lastTypeFacets || state.attentionTypeFilter !== lastTypeVal) {
      const typeChildren = [el("option", { value: "", text: "Todas las atenciones" })];
      const typeValues = new Set([""]);

      if (facets.tlmTotal > 0) {
        const teleOpts = [
          el("option", {
            value: "__TLM_ALL__",
            text: `Todas Telemedicina (${facets.tlmTotal})`,
          }),
        ];
        typeValues.add("__TLM_ALL__");
        for (const item of facets.teleSpecialties) {
          typeValues.add(item.value);
          teleOpts.push(
            el("option", { value: item.value, text: `${item.label} (${item.count})` })
          );
        }
        typeChildren.push(el("optgroup", { label: "Telemedicina / TLM" }, teleOpts));
      }

      if (facets.exactTypes.length > 0) {
        const exactOpts = facets.exactTypes.map((item) => {
          typeValues.add(item.value);
          return el("option", { value: item.value, text: `${item.label} (${item.count})` });
        });
        typeChildren.push(el("optgroup", { label: "Tipo exacto de atención" }, exactOpts));
      }

      if (state.attentionTypeFilter && !typeValues.has(state.attentionTypeFilter)) {
        typeChildren.push(
          el("option", {
            value: state.attentionTypeFilter,
            text: `${describeAttentionTypeFilter(state.attentionTypeFilter, facets)} (0)`,
          })
        );
      }
      dom.selectAttentionType.replaceChildren(...typeChildren);
      dom.selectAttentionType.value = state.attentionTypeFilter;
      lastTypeFacets = facets;
      lastTypeVal = state.attentionTypeFilter;
    }

    // Populate Interconsultas (IC) select only when facets or selected value changed
    if (facets !== lastIcFacets || state.icFilter !== lastIcVal) {
      const icChildren = [
        el("option", { value: "", text: "Sin filtro IC" }),
        el("option", {
          value: "__ANY__",
          text: `Con cualquier IC emitida (${facets.icTotal})`,
        }),
      ];
      const icValues = new Set(["", "__ANY__"]);

      if (facets.icSpecialties.length > 0) {
        const icOpts = facets.icSpecialties.map((item) => {
          icValues.add(item.value);
          return el("option", { value: item.value, text: `IC · ${item.label} (${item.count})` });
        });
        icChildren.push(el("optgroup", { label: "IC por especialidad" }, icOpts));
      }

      if (state.icFilter && !icValues.has(state.icFilter)) {
        icChildren.push(
          el("option", {
            value: state.icFilter,
            text: `${describeIcFilter(state.icFilter, facets)} (0)`,
          })
        );
      }
      dom.selectIcFilter.replaceChildren(...icChildren);
      dom.selectIcFilter.value = state.icFilter;
      lastIcFacets = facets;
      lastIcVal = state.icFilter;
    }

    // Active clinical filter chips below search bar
    const hasClinicalFilter = Boolean(
      state.statusFilter || state.attentionTypeFilter || state.icFilter || state.openOnlyFilter
    );
    dom.btnClearFilters.classList.toggle("hidden", !hasClinicalFilter);

    const pills = [];
    const openCount = Number(facets.openCount || 0);
    if (state.mode === "mine" && (openCount > 0 || state.openOnlyFilter)) {
      const label = openCount === 1 ? "1 abierta" : `${openCount} abiertas`;
      pills.push(
        el(
          "button",
          {
            className: `active-filter-pill open-alert-pill${
              state.openOnlyFilter ? " is-active" : ""
            }`,
            type: "button",
            dataset: { filterOpenOnly: "1" },
            "aria-pressed": String(Boolean(state.openOnlyFilter)),
            title: state.openOnlyFilter
              ? "Quitar filtro de atenciones abiertas"
              : "Mostrar solo tus atenciones abiertas sin cerrar (revisión fin de turno)",
            onClick: () => store.toggleOpenOnlyFilter(),
          },
          [
            svgIcon("unlock", 11),
            el("span", { text: label }),
            state.openOnlyFilter && pillRemoveIcon(),
          ]
        )
      );
    }
    if (state.statusFilter) {
      pills.push(
        el(
          "button",
          {
            className: "active-filter-pill status-pill",
            type: "button",
            title: "Quitar filtro de estado",
            onClick: () => store.setStatusFilter(""),
          },
          [
            el("span", { text: `Estado: ${describeStatusFilter(state.statusFilter, facets)}` }),
            pillRemoveIcon(),
          ]
        )
      );
    }
    if (state.attentionTypeFilter) {
      pills.push(
        el(
          "button",
          {
            className: "active-filter-pill",
            type: "button",
            title: "Quitar filtro de tipo/especialidad",
            onClick: () => store.setAttentionTypeFilter(""),
          },
          [
            el("span", { text: describeAttentionTypeFilter(state.attentionTypeFilter, facets) }),
            pillRemoveIcon(),
          ]
        )
      );
    }
    if (state.icFilter) {
      pills.push(
        el(
          "button",
          {
            className: "active-filter-pill ic-pill",
            type: "button",
            title: "Quitar filtro de interconsultas",
            onClick: () => store.setIcFilter(""),
          },
          [
            el("span", { text: describeIcFilter(state.icFilter, facets) }),
            pillRemoveIcon(),
          ]
        )
      );
    }
    dom.activeFiltersStrip.replaceChildren(...pills);
    dom.activeFiltersStrip.classList.toggle("hidden", pills.length === 0);

    return { hasClinicalFilter };
  }

  /** @param {{ hydrated: number, total: number, pending: number, active: boolean } | null | undefined} progress */
  function updateHydrationHint(progress) {
    const { state } = store;
    const drawerOpen = !dom.optionsDrawer.classList.contains("hidden");
    const showHint =
      state.mode === "mine" &&
      progress &&
      progress.pending > 0 &&
      progress.active &&
      (drawerOpen || Boolean(state.icFilter));

    if (showHint) {
      dom.icHydrationHint.textContent = `Verificando IC y documentos emitidos (${progress.hydrated}/${progress.total})…`;
      dom.icHydrationHint.classList.remove("hidden");
    } else {
      dom.icHydrationHint.classList.add("hidden");
    }
  }

  /**
   * Wires the filter controls and the options drawer (dates, view mode,
   * status / type / IC selects, clear button).
   * @param {{ hydrator: FilterBarHydrator, reloadMine: () => void, showToast: (msg: string) => void }} deps
   */
  function bind({ hydrator, reloadMine, showToast }) {
    dom.selectDatePreset.addEventListener("change", () => {
      const val = Number(dom.selectDatePreset.value);
      if (val === -1) {
        dom.optionsDrawer.classList.remove("hidden");
        dom.btnToggleOptions.setAttribute("aria-expanded", "true");
        dom.customDateRow.classList.remove("hidden");
        return;
      }
      dom.customDateRow.classList.add("hidden");
      store.setDatePreset(val);
      reloadMine();
    });

    dom.btnToggleOptions.addEventListener("click", () => {
      const opening = dom.optionsDrawer.classList.contains("hidden");
      dom.optionsDrawer.classList.toggle("hidden", !opening);
      dom.btnToggleOptions.setAttribute("aria-expanded", String(opening));
      updateHydrationHint(hydrator.getHydrationProgress());
    });

    dom.btnApplyDates.addEventListener("click", () => {
      const fromVal = dom.inputFromDate.value;
      const toVal = dom.inputToDate.value;
      if (!fromVal || !toVal) return showToast("Selecciona fecha de inicio y término");
      if (fromVal > toVal) return showToast("La fecha inicial no puede ser mayor a la final");
      dom.optionsDrawer.classList.add("hidden");
      dom.btnToggleOptions.setAttribute("aria-expanded", "false");
      store.setCustomDateRange(fromVal, toVal);
      reloadMine();
    });

    dom.btnViewChrono.addEventListener("click", () => store.setViewMode("chrono"));
    dom.btnViewPatients.addEventListener("click", () => store.setViewMode("patients"));
    dom.selectStatusFilter?.addEventListener("change", () => {
      store.setStatusFilter(dom.selectStatusFilter?.value || "");
      hydrator.hydrateVisible(20);
    });
    dom.selectAttentionType.addEventListener("change", () => {
      store.setAttentionTypeFilter(dom.selectAttentionType.value);
      hydrator.hydrateVisible(20);
    });
    const triggerLazyIcHydration = () => {
      if (store.state.mode === "mine" && store.state.session?.loggedIn) {
        hydrator.hydrateAllRemaining();
        updateHydrationHint(hydrator.getHydrationProgress());
      }
    };
    dom.selectIcFilter.addEventListener("pointerdown", triggerLazyIcHydration);
    dom.selectIcFilter.addEventListener("focus", triggerLazyIcHydration);
    dom.selectIcFilter.addEventListener("change", () => {
      const val = dom.selectIcFilter.value;
      store.setIcFilter(val);
      if (val) triggerLazyIcHydration();
      else updateHydrationHint(hydrator.getHydrationProgress());
    });
    dom.btnClearFilters.addEventListener("click", () => {
      store.clearClinicalFilters();
      hydrator.hydrateVisible(20);
    });
  }

  return { sync, updateHydrationHint, bind };
}
