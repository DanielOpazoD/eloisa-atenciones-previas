/**
 * Drives Eloísa's own recipe drawers for the in-page recipe copier: finds the open
 * "Agregar receta" / "Agregar prescripción" drawers, reads what the recipe already holds,
 * and types one medication through the official form (search, option, posology, duration),
 * dismissing Eloísa's informational alerts on the way. It never saves the recipe.
 *
 * Loaded before `inpage/recipe-copier.js` in the Eloísa tab and via CommonJS in Node tests.
 * Strictly XSS-safe (`createElement` + `textContent`; zero `innerHTML`).
 */
((root) => {
  /**
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   sleep: (ms: number) => Promise<void>,
   *   waitFor: <T>(predicate: () => T, timeoutMs: number, pollMs?: number) => Promise<T | null>,
   *   dispatchSafeEvent: (target: EventTarget | null, type: string, CtorName?: string, init?: Record<string, unknown>, win?: Window | null) => void,
   *   setReactValue: (el: Element | null, rawVal: unknown, win?: Window | null) => void,
   *   isVisibleElement: (el: Element | null) => boolean,
   *   findModalByText: (doc: Document | null, pattern: RegExp, ignoreIds?: string[]) => HTMLElement | null,
   *   clickButtonByLabel: (container: Element | null | undefined, labelRe: RegExp) => boolean,
   * }} RecipeDriverDomHelper
   *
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
   * }} RecipeCatalogDrug
   *
   * @typedef {{
   *   restricted: boolean,
   *   li: HTMLElement,
   *   [key: string]: unknown,
   * }} ArticleAutocompleteOption
   */

  /**
   * @param {{ contracts: EloisaContractsApi, domHelper: RecipeDriverDomHelper, doc: Document | null, win: Window | null, cfg: Record<string, number> }} deps
   *   `cfg` carries the copier's timings (poll, drawer and autocomplete timeouts, pauses).
   */
  function createRecipeFormDriver({ contracts, domHelper, doc, win, cfg }) {
    const { getRayenTimeUnit, buildDrugSearchQueries, matchArticleOption } = contracts;
    const { normalizeText, sleep, isVisibleElement, clickButtonByLabel } = domHelper;

    /** @template T @param {() => T} predicate @param {number} timeoutMs */
    const waitFor = (predicate, timeoutMs) => domHelper.waitFor(predicate, timeoutMs, cfg.pollMs);
    /** @param {EventTarget | null} target @param {string} type @param {string} [CtorName] @param {Record<string, unknown>} [init] */
    const dispatchSafeEvent = (target, type, CtorName = "Event", init = {}) =>
      domHelper.dispatchSafeEvent(target, type, CtorName, init, win);
    /** @param {Element | null} el @param {unknown} rawVal */
    const setReactValue = (el, rawVal) => domHelper.setReactValue(el, rawVal, win);
    /** @param {RegExp} pattern */
    const findModalByText = (pattern) =>
      domHelper.findModalByText(doc, pattern, ["eapRecipeCopyOverlay"]);

    /**
     * Finds Eloísa's currently open "Agregar receta" / "Modificar receta" drawer.
     */
    function findOpenRecipeDrawer() {
      if (!doc) return null;
      const addIcon = doc.querySelector("#Add-prescription");
      if (!addIcon || !isVisibleElement(addIcon)) return null;
      const drawer =
        (typeof addIcon.closest === "function" &&
          (addIcon.closest(".attention-forms") || addIcon.closest(".card"))) ||
        doc.body;
      const typeSelect =
        drawer?.querySelector?.("#idTipoReceta") || doc.querySelector("#idTipoReceta");
      if (!typeSelect || !isVisibleElement(typeSelect)) return null;
      return {
        drawer,
        addIcon,
        addButton: /** @type {HTMLButtonElement} */ (
          (typeof addIcon.closest === "function" && addIcon.closest("button")) || addIcon
        ),
        typeSelect: /** @type {HTMLSelectElement} */ (typeSelect),
      };
    }

    /**
     * Finds Eloísa's currently open "Agregar prescripción" child drawer (`#medicine`).
     */
    function findOpenAddPrescriptionDrawer() {
      if (!doc) return null;
      const medInput = doc.querySelector("#medicine");
      if (!medInput || !isVisibleElement(medInput)) return null;
      const drawer =
        (typeof medInput.closest === "function" &&
          (medInput.closest(".attention-forms") || medInput.closest(".card"))) ||
        doc.body;
      return { drawer, medInput };
    }

    /** @param {Element | null | undefined} drawer */
    function readExistingRecipeDrugs(drawer) {
      /** @type {Set<number>} */
      const ids = new Set();
      /** @type {Set<string>} */
      const names = new Set();
      if (!drawer || typeof drawer.querySelectorAll !== "function") {
        return { ids, names };
      }
      const idNodes = drawer.querySelectorAll("[data-medicine-id]");
      for (const n of idNodes) {
        const idNum = Number(
          /** @type {HTMLElement} */ (n).dataset?.medicineId ?? n.getAttribute?.("data-medicine-id") ?? 0
        );
        if (idNum > 0) ids.add(idNum);
      }
      const titleNodes = drawer.querySelectorAll(".medicine-title");
      for (const t of titleNodes) {
        const norm = normalizeText(t.textContent);
        if (norm) names.add(norm);
      }
      return { ids, names };
    }

    /** @param {HTMLSelectElement | null | undefined} typeSelect */
    function readRecipeTypeOptions(typeSelect) {
      if (!typeSelect || typeof typeSelect.querySelectorAll !== "function") return [];
      const opts = [];
      for (const opt of typeSelect.querySelectorAll("option")) {
        const val = String(opt.value || "").trim();
        const label = String(opt.textContent || "").trim();
        if (val && label) opts.push({ value: val, label });
      }
      return opts;
    }

    async function closeAddPrescriptionDrawerCleanly() {
      const open = findOpenAddPrescriptionDrawer();
      if (!open) return;
      const backBtn = /** @type {HTMLElement | null} */ (
        open.drawer.querySelector(".back-button")?.closest?.("button") ||
          open.drawer.querySelector(".attention-form-header button")
      );
      if (backBtn) backBtn.click();
      await sleep(cfg.pollMs * 2);

      // If Eloísa shows its "Descartar" confirmation modal, confirm discarding the incomplete item
      const discardModal = findModalByText(/descartar|cambios\s+sin\s+guardar|perder[aá]n/i);
      if (discardModal) {
        clickButtonByLabel(discardModal, /^descartar$|^s[ií]$/i);
        await sleep(cfg.pollMs * 2);
      }
    }

    /** @param {Element | null | undefined} drawer */
    function parseVisibleArticleOptions(drawer) {
      if (!drawer || typeof drawer.querySelectorAll !== "function") return [];
      const items = drawer.querySelectorAll("li[data-medicine]");
      /** @type {ArticleAutocompleteOption[]} */
      const parsed = [];
      for (const li of items) {
        const liEl = /** @type {HTMLElement} */ (li);
        const rawJson = liEl.dataset?.medicine || liEl.getAttribute?.("data-medicine") || "";
        if (!rawJson) continue;
        try {
          const obj = JSON.parse(rawJson);
          if (!obj || typeof obj !== "object") continue;
          const hasMainText = Boolean(liEl.querySelector?.(".main-dense-text"));
          const hasSecText = Boolean(liEl.querySelector?.(".secondary-dense-text"));
          parsed.push({
            ...obj,
            restricted: !hasMainText && hasSecText,
            li: liEl,
          });
        } catch {
          // Ignore malformed option metadata
        }
      }
      return parsed;
    }

    /** @param {Element | null | undefined} modal */
    function clickCloseButton(modal) {
      const closeBtn = /** @type {HTMLElement|null} */ (modal?.querySelector?.(".close") || null);
      if (closeBtn && typeof closeBtn.click === "function") closeBtn.click();
    }

    /**
     * Automates a single medication entry through Eloísa's official "Agregar prescripción" drawer.
     * @param {RecipeCatalogDrug} drug
     * @param {{ durationOverride?: { duration: number, unitId: number }|null, shouldCancel?: () => boolean }} [opts]
     */
    async function addSingleDrugToEloisaForm(
      drug,
      { durationOverride = null, shouldCancel = () => false } = {}
    ) {
      if (shouldCancel()) return { status: "cancelled", drug };

      if (Number(drug.idTipoPrescripcion || 0) === 1) {
        return {
          status: "skipped",
          drug,
          reason: "Posología variable (ingresar horarios manualmente en Eloísa)",
        };
      }

      const recipeCtx = findOpenRecipeDrawer();
      if (!recipeCtx) {
        return {
          status: "error",
          drug,
          reason: "El formulario de receta de Eloísa se cerró antes de continuar.",
        };
      }

      if (recipeCtx.addButton.disabled) {
        return {
          status: "error",
          drug,
          reason: "Selecciona un Tipo de Receta en Eloísa para habilitar prescripciones.",
        };
      }

      // 1. Open "Agregar prescripción" drawer
      recipeCtx.addButton.click();
      const child = await waitFor(findOpenAddPrescriptionDrawer, cfg.drawerOpenTimeoutMs);
      if (!child) {
        return {
          status: "error",
          drug,
          reason: "No se abrió el formulario 'Agregar prescripción' en Eloísa.",
        };
      }

      if (shouldCancel()) {
        await closeAddPrescriptionDrawerCleanly();
        return { status: "cancelled", drug };
      }

      // 2. Select diagnosis (#idDiagnostico) — prefer previous exact IdDiagnostico if present in current encounter
      const diagSelect = /** @type {HTMLSelectElement | null} */ (
        child.drawer.querySelector("#idDiagnostico")
      );
      if (diagSelect) {
        const diagOpts = Array.from(diagSelect.querySelectorAll("option"))
          .map((o) => String(o.value || "").trim())
          .filter(Boolean);
        const preferred =
          drug.idDiagnostico > 0 && diagOpts.includes(String(drug.idDiagnostico))
            ? String(drug.idDiagnostico)
            : String(diagSelect.value || "").trim() || diagOpts[0] || "";
        if (preferred) {
          setReactValue(diagSelect, preferred);
        }
      }

      // 3. Search drug in #medicine autocomplete and select exact match
      const queries = buildDrugSearchQueries(drug.descripcionArticulo);
      /** @type {ArticleAutocompleteOption | null} */
      let selectedOpt = null;
      let restrictedMatch = false;

      for (const query of queries) {
        if (shouldCancel()) {
          await closeAddPrescriptionDrawerCleanly();
          return { status: "cancelled", drug };
        }
        setReactValue(child.medInput, query);

        const options = await waitFor(() => {
          const list = parseVisibleArticleOptions(child.drawer);
          return list.length > 0 ? list : null;
        }, cfg.autocompleteTimeoutMs);

        if (options && options.length > 0) {
          const match = /** @type {ArticleAutocompleteOption | null} */ (
            matchArticleOption(options, drug)
          );
          if (match) {
            if (match.restricted) {
              restrictedMatch = true;
              break;
            }
            selectedOpt = match;
            break;
          }
        }
      }

      if (restrictedMatch) {
        await closeAddPrescriptionDrawerCleanly();
        return {
          status: "skipped",
          drug,
          reason: "Fármaco restringido para el instrumento/perfil actual",
        };
      }

      if (!selectedOpt) {
        await closeAddPrescriptionDrawerCleanly();
        return {
          status: "skipped",
          drug,
          reason: "No encontrado en el arsenal de farmacia para este tipo de receta",
        };
      }

      selectedOpt.li.click();
      await sleep(cfg.afterOptionClickMs);

      // 4. Handle GES / Restricted drug modal if triggered by Eloísa
      const gesInput = doc?.querySelector?.("#gesIndications");
      if (gesInput && isVisibleElement(gesInput)) {
        const gesModal =
          (typeof gesInput.closest === "function" && gesInput.closest(".modal, [role='dialog']")) ||
          doc?.body;
        const motivo = String(drug.motivoPrescripcion || "").trim();
        if (motivo.length >= 3) {
          setReactValue(gesInput, motivo);
          await sleep(cfg.pollMs);
          clickButtonByLabel(gesModal, /continuar/i);
          await sleep(cfg.afterOptionClickMs);
        } else {
          clickButtonByLabel(gesModal, /volver/i);
          await sleep(cfg.pollMs * 2);
          await closeAddPrescriptionDrawerCleanly();
          return {
            status: "skipped",
            drug,
            reason: "Requiere motivo de prescripción restringida/GES (ingresar manualmente)",
          };
        }
      }

      // 5. Wait for posology fields (#amount, #stepValue, #byManyValue)
      const posologyReady = await waitFor(() => {
        const amountEl = child.drawer.querySelector("#amount");
        const stepEl = child.drawer.querySelector("#stepValue");
        const durEl = child.drawer.querySelector("#byManyValue");
        return amountEl && stepEl && durEl ? { amountEl, stepEl, durEl } : null;
      }, cfg.posologyTimeoutMs);

      if (!posologyReady) {
        await closeAddPrescriptionDrawerCleanly();
        return {
          status: "skipped",
          drug,
          reason: "No se habilitaron los campos de posología estándar",
        };
      }

      const dose = Number(drug.dosisUnitaria) > 0 ? Number(drug.dosisUnitaria) : 1;
      const interval = Number(drug.intervalo) > 0 ? Number(drug.intervalo) : 24;
      const intervalUnit = getRayenTimeUnit(drug.tipoUnidadIntervalo, 3);
      const effDuration =
        durationOverride && durationOverride.duration > 0
          ? durationOverride.duration
          : Number(drug.duracion) > 0
            ? Number(drug.duracion)
            : 30;
      const effDurationUnit = getRayenTimeUnit(
        durationOverride && durationOverride.unitId > 0
          ? durationOverride.unitId
          : drug.tipoUnidadDuracion,
        4
      );

      setReactValue(posologyReady.amountEl, String(dose));
      dispatchSafeEvent(posologyReady.amountEl, "blur", "FocusEvent");

      setReactValue(posologyReady.stepEl, String(interval));
      if (intervalUnit.prefix) {
        dispatchSafeEvent(posologyReady.stepEl, "keydown", "KeyboardEvent", {
          key: intervalUnit.prefix,
        });
        dispatchSafeEvent(posologyReady.stepEl, "keyup", "KeyboardEvent", {
          key: intervalUnit.prefix,
        });
      }
      dispatchSafeEvent(posologyReady.stepEl, "blur", "FocusEvent");

      setReactValue(posologyReady.durEl, String(effDuration));
      if (effDurationUnit.prefix) {
        dispatchSafeEvent(posologyReady.durEl, "keydown", "KeyboardEvent", {
          key: effDurationUnit.prefix,
        });
        dispatchSafeEvent(posologyReady.durEl, "keyup", "KeyboardEvent", {
          key: effDurationUnit.prefix,
        });
      }
      dispatchSafeEvent(posologyReady.durEl, "blur", "FocusEvent");

      const obsEl = child.drawer.querySelector("#indicationInUse");
      if (obsEl && drug.observacion) {
        setReactValue(obsEl, drug.observacion);
      }

      await sleep(cfg.afterPosologyMs);

      // Ensure Eloísa computed totalToDispatch before submitting
      const totalEl = /** @type {HTMLInputElement | null} */ (
        child.drawer.querySelector("#totalToDispatch")
      );
      if (totalEl && !(Number(totalEl.value) > 0)) {
        dispatchSafeEvent(posologyReady.durEl, "blur", "FocusEvent");
        await sleep(cfg.afterPosologyMs);
      }

      // 6. Submit "Agregar prescripción"
      const submitBtn = /** @type {HTMLElement | null} */ (
        child.drawer.querySelector(".add-header-button")
      );
      if (!submitBtn) {
        await closeAddPrescriptionDrawerCleanly();
        return { status: "error", drug, reason: "No se encontró el botón 'Agregar' del fármaco." };
      }
      submitBtn.click();

      let duplicateDetected = false;
      const closed = await waitFor(() => {
        const activeAlert = findModalByText(/cuenta\s+con\s+una\s+receta\s+activa/i);
        if (activeAlert) {
          if (!clickButtonByLabel(activeAlert, /aceptar|cerrar|ok|entendido/i)) {
            clickCloseButton(activeAlert);
          }
        }
        const dupAlert = findModalByText(/ya\s+han\s+sido\s+ingresados\s+en\s+la\s+receta/i);
        if (dupAlert) {
          duplicateDetected = true;
          if (!clickButtonByLabel(dupAlert, /aceptar|cerrar|ok/i)) {
            clickCloseButton(dupAlert);
          }
          return true;
        }
        return !findOpenAddPrescriptionDrawer();
      }, cfg.drawerCloseTimeoutMs);

      if (duplicateDetected) {
        await closeAddPrescriptionDrawerCleanly();
        return {
          status: "skipped",
          drug,
          reason: "Ya estaba ingresado en esta receta",
        };
      }

      if (!closed) {
        await closeAddPrescriptionDrawerCleanly();
        return {
          status: "skipped",
          drug,
          reason: "Eloísa requirió validación manual para este fármaco",
        };
      }

      // Dismiss any delayed active-recipe informational alert after drawer closes
      await sleep(cfg.betweenDrugsMs);
      const lateAlert = findModalByText(/cuenta\s+con\s+una\s+receta\s+activa/i);
      if (lateAlert) {
        if (!clickButtonByLabel(lateAlert, /aceptar|cerrar|ok|entendido/i)) {
          clickCloseButton(lateAlert);
        }
      }

      return { status: "added", drug };
    }

    return { findOpenRecipeDrawer, readExistingRecipeDrugs, readRecipeTypeOptions, addSingleDrugToEloisaForm };
  }

  const api = { createRecipeFormDriver };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRecipeFormDriver = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
