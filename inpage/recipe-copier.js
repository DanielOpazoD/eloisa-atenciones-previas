/**
 * In-page Eloísa Previous-Recipe Copier (`clinicohangaroa.eloisa.cl/main`).
 *
 * Injects a native-looking "Copiar receta previa" button directly inside Eloísa's
 * "Agregar receta" / "Modificar receta" drawer (outside the Side Panel) so the clinician
 * can cherry-pick medications from 1 or multiple previous recipes with selection menus
 * and populate Eloísa's own official "Agregar prescripción" form automatically.
 *
 * Design guarantees:
 *  - Strictly XSS-safe (`document.createElement` + `textContent` only; zero `innerHTML`).
 *  - Respects every Eloísa validation, pharmacy stock check, GES restriction, and Vademecum check.
 *  - Never clicks "Agregar"/"Guardar" on the parent Receta — the clinician always reviews and saves.
 *  - Injectable factory (`createRecipeCopierController`) for 100% Node unit testing without Chrome.
 */
((root) => {
  const DEFAULT_TIMING = Object.freeze({
    observerDebounceMs: 180,
    pollMs: 80,
    afterTypeSelectMs: 260,
    drawerOpenTimeoutMs: 4500,
    autocompleteTimeoutMs: 4200,
    afterOptionClickMs: 320,
    posologyTimeoutMs: 2800,
    afterPosologyMs: 220,
    drawerCloseTimeoutMs: 4500,
    betweenDrugsMs: 180,
  });

  const DURATION_OVERRIDES = Object.freeze([
    { value: "", label: "Mantener duración original", duration: 0, unitId: 0 },
    { value: "1:6", label: "1 mes para todos", duration: 1, unitId: 6 },
    { value: "3:6", label: "3 meses para todos", duration: 3, unitId: 6 },
    { value: "6:6", label: "6 meses para todos", duration: 6, unitId: 6 },
    { value: "12:6", label: "12 meses para todos", duration: 12, unitId: 6 },
    { value: "30:4", label: "30 días para todos", duration: 30, unitId: 4 },
  ]);

  /**
   * @typedef {{
   *   id?: number,
   *   idArticulo: number,
   *   idArticuloGenerico?: number,
   *   descripcionArticulo: string,
   *   descripcion?: string,
   *   dosisUnitaria: number,
   *   intervalo: number,
   *   tipoUnidadIntervalo: number,
   *   duracion: number,
   *   tipoUnidadDuracion: number,
   *   observacion?: string,
   *   idDiagnostico: number,
   *   motivoPrescripcion?: string,
   *   idTipoPrescripcion?: number,
   *   suspendido?: boolean,
   *   structured?: boolean,
   *   sourceRecetaId?: number,
   *   sourceTipoLabel?: string,
   *   sourceFechaDisplay?: string,
   *   sourceFechaTs?: number,
   *   sourceEsExterna?: boolean,
   *   posologySummary?: string,
   * }} RecipeDrug
   *
   * @typedef {{
   *   idReceta: number,
   *   idTipoReceta: number,
   *   tipoLabel: string,
   *   esExterna?: boolean,
   *   fechaRaw?: string,
   *   fechaDisplay?: string,
   *   fechaTs?: number,
   *   doctorName?: string,
   *   activeCount?: number,
   *   totalCount?: number,
   *   drugs: RecipeDrug[],
   * }} RecipeSummary
   *
   * @typedef {{ status: string, drug: RecipeDrug, reason?: string }} RecipeRunResult
   * @typedef {{ value: string, label: string }} RecipeTypeOption
   *
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *   sleep: (ms: number) => Promise<void>,
   *   setReactValue: (el: Element | null, rawVal: unknown, win?: Window | null) => void,
   *   registerDomSync?: (doc: Document, win: Window | null, callback: () => void, opts?: { debounceMs?: number }) => () => void,
   *   waitFor?: <T>(predicate: () => T, timeoutMs: number, pollMs?: number) => Promise<T | null>,
   *   dispatchSafeEvent?: (target: EventTarget | null, type: string, CtorName?: string, init?: Record<string, unknown>, win?: Window | null) => void,
   *   isVisibleElement?: (el: Element | null) => boolean,
   *   findModalByText?: (doc: Document | null, pattern: RegExp, ignoreIds?: string[]) => HTMLElement | null,
   *   clickButtonByLabel?: (container: Element | null | undefined, labelRe: RegExp) => boolean,
   * }} RecipeCopierDomHelper
   *
   * @typedef {{
   *   handleAction: (msg: Record<string, unknown>) => Promise<{
   *     ok?: boolean,
   *     error?: string,
   *     patientName?: string,
   *     rutRaw?: string,
   *     recipes?: RecipeSummary[],
   *     allDrugs?: RecipeDrug[],
   *   } | null>,
   * }} RecipeCopierBridge
   *
   * @typedef {{
   *   createRecipeFormDriver: (deps: {
   *     contracts: EloisaContractsApi,
   *     domHelper: RecipeCopierDomHelper,
   *     doc: Document | null,
   *     win: Window | null,
   *     cfg: Record<string, number>,
   *   }) => {
   *     findOpenRecipeDrawer: () => { drawer: Element, addIcon: Element, addButton: HTMLButtonElement, typeSelect: HTMLSelectElement } | null,
   *     readExistingRecipeDrugs: (drawer: Element | null | undefined) => { ids: Set<number>, names: Set<string> },
   *     readRecipeTypeOptions: (typeSelect: HTMLSelectElement | null | undefined) => RecipeTypeOption[],
   *     addSingleDrugToEloisaForm: (drug: RecipeDrug, opts?: { durationOverride?: { duration: number, unitId: number } | null, shouldCancel?: () => boolean }) => Promise<RecipeRunResult>,
   *   },
   * }} RecipeFormDriverModule
   *
   * @typedef {{
   *   buildRecipeCopierModal: (opts: Record<string, unknown>) => HTMLElement,
   * }} RecipeCopierViewModule
   *
   * @param {{
   *   contracts: EloisaContractsApi,
   *   bridge: RecipeCopierBridge,
   *   domHelper?: RecipeCopierDomHelper,
   *   formDriverModule?: RecipeFormDriverModule,
   *   viewModule?: RecipeCopierViewModule,
   *   doc?: Document | null,
   *   win?: Window | null,
   *   timing?: Partial<typeof DEFAULT_TIMING>,
   * }} deps
   */
  function createRecipeCopierController({
    contracts,
    bridge,
    domHelper = root.EloisaInPageDom ||
      (typeof require === "function" ? require("./dom.js") : null),
    formDriverModule = /** @type {RecipeFormDriverModule} */ (
      root.EloisaRecipeFormDriver ||
        (typeof require === "function" ? require("./recipe-form-driver.js") : null)
    ),
    viewModule = /** @type {RecipeCopierViewModule} */ (
      root.EloisaRecipeCopierView ||
        (typeof require === "function" ? require("./recipe-copier-view.js") : null)
    ),
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const { ACTIONS } = contracts;
    const { normalizeText, makeEl, sleep, registerDomSync } = domHelper;
    /** @param {Element | null} el @param {unknown} rawVal */
    const setReactValue = (el, rawVal) => domHelper.setReactValue(el, rawVal, win);
    // Typing into Eloísa's own drawers lives in the form driver; this file is the picker.
    const { findOpenRecipeDrawer, readExistingRecipeDrugs, readRecipeTypeOptions, addSingleDrugToEloisaForm } =
      formDriverModule.createRecipeFormDriver({ contracts, domHelper, doc, win, cfg });

    // --- Modal UI State ---
    /** @type {HTMLElement | null} */
    let overlayEl = null;
    let isModalOpen = false;
    let loading = false;
    let running = false;
    let cancelRequested = false;
    let errorMsg = "";
    let manualRutInput = "";
    let focusedControlKey = "";

    let patientName = "";
    let patientRutRaw = "";
    /** @type {RecipeSummary[]} */
    let recipes = [];
    /** @type {RecipeDrug[]} */
    let allDrugs = [];
    let selectedSource = "__all__";
    let searchFilter = "";
    let showSuspended = false;
    let durationOverrideValue = "";
    let selectedRecipeTypeValue = "";

    /** @type {Set<string>} */
    let selectedKeys = new Set();
    /** @type {{ ids: Set<number>, names: Set<string> }} */
    let existingInRecipe = { ids: new Set(), names: new Set() };
    let progress = { done: 0, total: 0, currentName: "" };
    /** @type {RecipeRunResult[] | null} */
    let runResults = null;

    /** @param {RecipeDrug} drug */
    function drugKey(drug) {
      return `${drug.sourceRecetaId || 0}:${drug.id || 0}:${drug.idArticulo || normalizeText(drug.descripcionArticulo)}`;
    }

    /** @param {RecipeDrug} drug */
    function isAlreadyInOpenRecipe(drug) {
      if (drug.idArticulo > 0 && existingInRecipe.ids.has(drug.idArticulo)) return true;
      const norm = normalizeText(drug.descripcionArticulo);
      if (!norm) return false;
      for (const existingName of existingInRecipe.names) {
        if (existingName === norm || existingName.startsWith(norm) || norm.startsWith(existingName)) {
          return true;
        }
      }
      return false;
    }

    function getSourceDrugList() {
      if (selectedSource === "__all__") return allDrugs;
      const rec = recipes.find((r) => String(r.idReceta) === String(selectedSource));
      return rec ? rec.drugs : [];
    }

    function getFilteredDrugs() {
      const q = normalizeText(searchFilter);
      return getSourceDrugList().filter((drug) => {
        if (!showSuspended && drug.suspendido) return false;
        if (!q) return true;
        const hay = normalizeText(
          `${drug.descripcionArticulo} ${drug.posologySummary} ${drug.observacion} ${drug.sourceTipoLabel}`
        );
        return hay.includes(q);
      });
    }

    function selectAllActiveInCurrentSource() {
      selectedKeys = new Set();
      for (const drug of getSourceDrugList()) {
        if (drug.suspendido) continue;
        if (isAlreadyInOpenRecipe(drug)) continue;
        if (Number(drug.idTipoPrescripcion || 0) === 1) continue;
        selectedKeys.add(drugKey(drug));
      }
    }

    /** @param {RecipeTypeOption[]} recipeTypeOpts */
    function suggestRecipeTypeOption(recipeTypeOpts) {
      if (!recipeTypeOpts.length) return "";
      const activeRec =
        selectedSource !== "__all__"
          ? recipes.find((r) => String(r.idReceta) === String(selectedSource))
          : recipes[0];
      if (activeRec) {
        if (activeRec.idTipoReceta > 0) {
          const byId = recipeTypeOpts.find(
            (o) => Number(o.value) === Number(activeRec.idTipoReceta)
          );
          if (byId) return byId.value;
        }
        const tipoNorm = normalizeText(activeRec.tipoLabel);
        if (tipoNorm) {
          const byName = recipeTypeOpts.find((o) => normalizeText(o.label).includes(tipoNorm));
          if (byName) return byName.value;
        }
      }
      const cronica = recipeTypeOpts.find((o) => /cr[oó]nic/i.test(o.label));
      return cronica ? cronica.value : recipeTypeOpts[0].value;
    }

    async function fetchCatalog({ rutOverride = "" } = {}) {
      loading = true;
      errorMsg = "";
      runResults = null;
      renderModal();

      const recipeCtx = findOpenRecipeDrawer();
      existingInRecipe = readExistingRecipeDrugs(recipeCtx?.drawer);

      try {
        const res = await bridge.handleAction({
          action: ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT,
          rutRaw: rutOverride || undefined,
        });
        if (!isModalOpen) return;

        if (!res || !res.ok) {
          recipes = [];
          allDrugs = [];
          selectedKeys = new Set();
          errorMsg =
            (res && res.error) ||
            "No fue posible cargar las recetas previas del paciente.";
          return;
        }

        patientName = res.patientName || "";
        patientRutRaw = res.rutRaw || rutOverride || "";
        recipes = Array.isArray(res.recipes) ? res.recipes : [];
        allDrugs = Array.isArray(res.allDrugs) ? res.allDrugs : [];
        selectedSource = recipes.length === 1 ? String(recipes[0].idReceta) : "__all__";

        if (recipeCtx && !String(recipeCtx.typeSelect.value || "").trim()) {
          const opts = readRecipeTypeOptions(recipeCtx.typeSelect);
          selectedRecipeTypeValue = suggestRecipeTypeOption(opts);
        } else {
          selectedRecipeTypeValue = "";
        }

        selectAllActiveInCurrentSource();
      } catch (err) {
        if (!isModalOpen) return;
        errorMsg = `Error al cargar recetas previas: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        if (isModalOpen) {
          loading = false;
          renderModal();
        }
      }
    }

    async function handleExecuteCopy() {
      if (running || loading) return;
      const list = getSourceDrugList().filter((d) => selectedKeys.has(drugKey(d)));
      if (!list.length) return;

      const recipeCtx = findOpenRecipeDrawer();
      if (!recipeCtx) {
        errorMsg = "El formulario de receta de Eloísa no está abierto.";
        renderModal();
        return;
      }

      // Ensure Tipo de Receta is selected in Eloísa before opening child drawers
      if (!String(recipeCtx.typeSelect.value || "").trim()) {
        if (!selectedRecipeTypeValue) {
          errorMsg = "Selecciona primero un Tipo de Receta para continuar.";
          renderModal();
          return;
        }
        setReactValue(recipeCtx.typeSelect, selectedRecipeTypeValue);
        await sleep(cfg.afterTypeSelectMs);
      }

      const durMeta =
        DURATION_OVERRIDES.find((d) => d.value === durationOverrideValue) || null;
      const durationOverride =
        durMeta && durMeta.duration > 0
          ? { duration: durMeta.duration, unitId: durMeta.unitId }
          : null;

      running = true;
      cancelRequested = false;
      errorMsg = "";
      runResults = null;
      progress = { done: 0, total: list.length, currentName: list[0].descripcionArticulo };
      renderModal();

      /** @type {RecipeRunResult[]} */
      const results = [];
      for (let i = 0; i < list.length; i += 1) {
        if (cancelRequested || !isModalOpen) break;
        const drug = list[i];
        progress = { done: i, total: list.length, currentName: drug.descripcionArticulo };
        renderModal();

        const outcome = await addSingleDrugToEloisaForm(drug, {
          durationOverride,
          shouldCancel: () => cancelRequested || !isModalOpen,
        });
        results.push(outcome);

        if (outcome.status === "cancelled" || outcome.status === "error") {
          if (outcome.status === "error") break;
          break;
        }
      }

      progress = { done: results.length, total: list.length, currentName: "" };
      running = false;
      runResults = results;
      existingInRecipe = readExistingRecipeDrugs(findOpenRecipeDrawer()?.drawer);

      // Uncheck drugs that were successfully added
      for (const r of results) {
        if (r.status === "added") selectedKeys.delete(drugKey(r.drug));
      }

      renderModal();
    }

    function ensureOverlay() {
      if (!doc || !doc.body) return null;
      if (overlayEl && overlayEl.parentNode) return overlayEl;
      const createdOverlay = makeEl(doc, "div", {
        id: "eapRecipeCopyOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Copiar fármacos de recetas previas",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === createdOverlay && !running) closeModal();
        },
      });
      overlayEl = createdOverlay;
      doc.body.appendChild(createdOverlay);
      return createdOverlay;
    }

    function closeModal() {
      if (running) {
        cancelRequested = true;
        return;
      }
      isModalOpen = false;
      if (overlayEl) {
        overlayEl.classList.add("eap-rc-hidden");
        overlayEl.replaceChildren();
      }
    }

    function openModal() {
      if (!doc) return;
      ensureOverlay();
      if (!overlayEl) return;
      isModalOpen = true;
      searchFilter = "";
      showSuspended = false;
      durationOverrideValue = "";
      runResults = null;
      overlayEl.classList.remove("eap-rc-hidden");
      fetchCatalog();
    }

    function renderModal() {
      if (!isModalOpen || !overlayEl || !doc || !viewModule) return;

      const recipeCtx = findOpenRecipeDrawer();
      const needsRecipeType = Boolean(
        recipeCtx && !String(recipeCtx.typeSelect.value || "").trim()
      );
      const recipeTypeOpts =
        needsRecipeType && recipeCtx ? readRecipeTypeOptions(recipeCtx.typeSelect) : [];
      if (needsRecipeType && !selectedRecipeTypeValue && recipeTypeOpts.length) {
        selectedRecipeTypeValue = suggestRecipeTypeOption(recipeTypeOpts);
      }

      const filteredDrugs = getFilteredDrugs();
      const selectedInSource = getSourceDrugList().filter((d) =>
        selectedKeys.has(drugKey(d))
      );

      const modal = viewModule.buildRecipeCopierModal({
        doc,
        makeEl,
        durationOverrides: DURATION_OVERRIDES,
        state: {
          loading,
          running,
          errorMsg,
          manualRutInput,
          patientName,
          patientRutRaw,
          recipes,
          allDrugs,
          selectedSource,
          searchFilter,
          showSuspended,
          durationOverrideValue,
          selectedRecipeTypeValue,
          selectedKeys,
          progress,
          runResults,
          filteredDrugs,
          selectedInSource,
          needsRecipeType,
          recipeTypeOpts,
        },
        helpers: { drugKey, isAlreadyInOpenRecipe },
        actions: {
          onRefresh: () => fetchCatalog({ rutOverride: manualRutInput }),
          onClose: () => closeModal(),
          onSourceChange: (/** @type {string} */ val) => {
            selectedSource = val;
            selectAllActiveInCurrentSource();
            renderModal();
          },
          onSearchFocus: () => {
            focusedControlKey = "search";
          },
          onSearchBlur: () => {
            if (focusedControlKey === "search") focusedControlKey = "";
          },
          onSearchInput: (/** @type {string} */ val) => {
            focusedControlKey = "search";
            searchFilter = val;
            renderModal();
          },
          onSelectAll: () => {
            selectAllActiveInCurrentSource();
            renderModal();
          },
          onSelectNone: () => {
            selectedKeys = new Set();
            renderModal();
          },
          onToggleShowSuspended: (/** @type {boolean} */ checked) => {
            showSuspended = checked;
            renderModal();
          },
          onToggleDrug: (/** @type {string} */ key, /** @type {boolean} */ checked) => {
            if (checked) selectedKeys.add(key);
            else selectedKeys.delete(key);
            renderModal();
          },
          onManualRutInput: (/** @type {string} */ val) => {
            manualRutInput = val;
          },
          onManualRutSearch: () => fetchCatalog({ rutOverride: manualRutInput }),
          onRecipeTypeChange: (/** @type {string} */ val) => {
            selectedRecipeTypeValue = val;
          },
          onDurationOverrideChange: (/** @type {string} */ val) => {
            durationOverrideValue = val;
          },
          onCancelRun: () => {
            cancelRequested = true;
          },
          onExecuteCopy: () => handleExecuteCopy(),
        },
      });
      overlayEl.replaceChildren(modal);

      if (focusedControlKey) {
        const toFocus = /** @type {HTMLInputElement | null} */ (
          overlayEl.querySelector(`[data-eap-rc="${focusedControlKey}"]`)
        );
        if (toFocus && typeof toFocus.focus === "function") {
          toFocus.focus();
          if (typeof toFocus.setSelectionRange === "function" && typeof toFocus.value === "string") {
            const pos = toFocus.value.length;
            toFocus.setSelectionRange(pos, pos);
          }
        }
      }
    }

    /**
     * Ensures the "📋 Copiar receta previa" trigger button is injected cleanly inside
     * Eloísa's open "Agregar receta" / "Modificar receta" drawer without duplicates.
     */
    function syncTriggerButton() {
      if (!doc) return false;
      const recipeCtx = findOpenRecipeDrawer();
      if (!recipeCtx) return false;

      const existing = recipeCtx.drawer.querySelector('[data-eap-rc-trigger="1"]');
      if (existing) return true;

      const btn = makeEl(doc, "button", {
        className: "eap-rc-trigger-btn",
        type: "button",
        title: "Seleccionar y copiar fármacos desde recetas previas del paciente",
        dataset: { eapRcTrigger: "1" },
        text: "📋 Copiar receta previa",
        onClick: (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          openModal();
        },
      });

      const addBtn = recipeCtx.addButton;
      const headerRow = /** @type {HTMLElement | null} */ (
        (typeof addBtn?.closest === "function" && addBtn.closest(".border-bottom")) ||
        addBtn?.parentNode?.parentNode ||
        null
      );
      const heading = headerRow?.querySelector?.("h5");

      if (heading && heading.parentNode) {
        if (heading.style) {
          heading.style.display = "inline-block";
          heading.style.marginRight = "8px";
        }
        heading.parentNode.appendChild(btn);
      } else if (addBtn && addBtn.parentNode) {
        if (typeof addBtn.parentNode.insertBefore === "function") {
          addBtn.parentNode.insertBefore(btn, addBtn);
        } else {
          addBtn.parentNode.appendChild(btn);
        }
      } else if (recipeCtx.drawer) {
        recipeCtx.drawer.appendChild(btn);
      }
      return true;
    }

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;

    /** @param {KeyboardEvent} e */
    function onDocKeydown(e) {
      if (e.key === "Escape" && isModalOpen && !running) {
        e.preventDefault();
        closeModal();
      }
    }

    function start() {
      if (!doc) return;
      syncTriggerButton();
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("keydown", onDocKeydown);
      }
      if (!unsubscribeDomSync && typeof registerDomSync === "function") {
        unsubscribeDomSync = registerDomSync(doc, win, syncTriggerButton, {
          debounceMs: cfg.observerDebounceMs,
        });
      }
    }

    function stop() {
      if (unsubscribeDomSync) {
        unsubscribeDomSync();
        unsubscribeDomSync = null;
      }
      if (doc && typeof doc.removeEventListener === "function") {
        doc.removeEventListener("keydown", onDocKeydown);
      }
      closeModal();
    }

    return {
      start,
      stop,
      syncTriggerButton,
      openModal,
      closeModal,
      addSingleDrugToEloisaForm,
      isModalOpen: () => isModalOpen,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createRecipeCopierController, DURATION_OVERRIDES };
    return;
  }

  if (root.__ELOISA_RECIPE_COPIER_INITIALIZED__) return;
  root.__ELOISA_RECIPE_COPIER_INITIALIZED__ = true;

  if (root.EloisaContracts && root.__ELOISA_CONTENT_BRIDGE__ && root.EloisaInPageDom) {
    const controller = createRecipeCopierController({
      contracts: root.EloisaContracts,
      bridge: root.__ELOISA_CONTENT_BRIDGE__,
      domHelper: root.EloisaInPageDom,
    });
    controller.start();
    root.EloisaInPageDom.registerContextTeardown?.(() => controller.stop());
    root.__ELOISA_RECIPE_COPIER__ = controller;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
