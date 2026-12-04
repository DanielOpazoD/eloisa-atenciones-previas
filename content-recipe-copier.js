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

  function normalizeText(str) {
    return String(str || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  function makeEl(doc, tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "className") node.className = v;
      else if (k === "text") node.textContent = String(v);
      else if (k === "value") node.value = String(v);
      else if (k === "checked") node.checked = Boolean(v);
      else if (k === "disabled") node.disabled = Boolean(v);
      else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child == null || child === false) continue;
      node.appendChild(
        typeof child === "string" ? doc.createTextNode(child) : child
      );
    }
    return node;
  }

  function createRecipeCopierController({
    contracts,
    bridge,
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const {
      ACTIONS,
      getRayenTimeUnit,
      buildDrugSearchQueries,
      matchArticleOption,
    } = contracts;

    const sleep = (ms) =>
      ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

    async function waitFor(predicate, timeoutMs) {
      const start = Date.now();
      while (true) {
        const res = predicate();
        if (res) return res;
        if (Date.now() - start >= timeoutMs) return null;
        await sleep(cfg.pollMs);
      }
    }

    function dispatchSafeEvent(target, type, CtorName = "Event", init = {}) {
      if (!target) return;
      if (typeof target.dispatchEvent === "function") {
        const Ctor = (win && win[CtorName]) || globalThis[CtorName] || globalThis.Event;
        if (typeof Ctor === "function") {
          target.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, ...init }));
          return;
        }
      }
      if (typeof target.dispatch === "function") {
        target.dispatch(type, init);
      }
    }

    /**
     * Sets an input/textarea/select value using React-compatible native prototype setters
     * so React controlled components always receive the updated value cleanly.
     */
    function setReactValue(el, rawVal) {
      if (!el) return;
      const val = String(rawVal ?? "");
      try {
        const tag = String(el.tagName || "").toUpperCase();
        const proto =
          tag === "TEXTAREA"
            ? win?.HTMLTextAreaElement?.prototype
            : tag === "SELECT"
              ? win?.HTMLSelectElement?.prototype
              : win?.HTMLInputElement?.prototype;
        const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
        if (desc && typeof desc.set === "function") {
          desc.set.call(el, val);
        } else {
          el.value = val;
        }
      } catch {
        el.value = val;
      }
      dispatchSafeEvent(el, "input", "Event");
      dispatchSafeEvent(el, "change", "Event");
    }

    function isVisibleElement(el) {
      if (!el) return false;
      if (el.classList?.contains("treatment-anim-close") || el.classList?.contains("addDocument-anim-close")) {
        return false;
      }
      if (typeof el.closest === "function") {
        const closedDrawer = el.closest(".treatment-anim-close, .addDocument-anim-close");
        if (closedDrawer) return false;
      }
      return true;
    }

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

    function readExistingRecipeDrugs(drawer) {
      const ids = new Set();
      const names = new Set();
      if (!drawer || typeof drawer.querySelectorAll !== "function") {
        return { ids, names };
      }
      const idNodes = drawer.querySelectorAll("[data-medicine-id]");
      for (const n of idNodes) {
        const idNum = Number(n.dataset?.medicineId ?? n.getAttribute?.("data-medicine-id") ?? 0);
        if (idNum > 0) ids.add(idNum);
      }
      const titleNodes = drawer.querySelectorAll(".medicine-title");
      for (const t of titleNodes) {
        const norm = normalizeText(t.textContent);
        if (norm) names.add(norm);
      }
      return { ids, names };
    }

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

    function findModalByText(pattern) {
      if (!doc) return null;
      const modals = doc.querySelectorAll(".modal.show, .modal[role='dialog'], [role='dialog']");
      for (const m of modals) {
        if (m.id === "eapRecipeCopyOverlay") continue;
        const txt = String(m.textContent || "");
        if (pattern.test(txt)) return m;
      }
      return null;
    }

    function clickButtonByLabel(container, labelRe) {
      if (!container || typeof container.querySelectorAll !== "function") return false;
      const buttons = container.querySelectorAll("button");
      for (const btn of buttons) {
        if (btn.disabled) continue;
        const txt = String(btn.textContent || "").trim();
        if (labelRe.test(txt)) {
          btn.click();
          return true;
        }
      }
      return false;
    }

    async function closeAddPrescriptionDrawerCleanly() {
      const open = findOpenAddPrescriptionDrawer();
      if (!open) return;
      const backBtn =
        open.drawer.querySelector(".back-button")?.closest?.("button") ||
        open.drawer.querySelector(".attention-form-header button");
      if (backBtn) backBtn.click();
      await sleep(cfg.pollMs * 2);

      // If Eloísa shows its "Descartar" confirmation modal, confirm discarding the incomplete item
      const discardModal = findModalByText(/descartar|cambios\s+sin\s+guardar|perder[aá]n/i);
      if (discardModal) {
        clickButtonByLabel(discardModal, /^descartar$|^s[ií]$/i);
        await sleep(cfg.pollMs * 2);
      }
    }

    function parseVisibleArticleOptions(drawer) {
      if (!drawer || typeof drawer.querySelectorAll !== "function") return [];
      const items = drawer.querySelectorAll("li[data-medicine]");
      const parsed = [];
      for (const li of items) {
        const rawJson = li.dataset?.medicine || li.getAttribute?.("data-medicine") || "";
        if (!rawJson) continue;
        try {
          const obj = JSON.parse(rawJson);
          if (!obj || typeof obj !== "object") continue;
          const hasMainText = Boolean(li.querySelector?.(".main-dense-text"));
          const hasSecText = Boolean(li.querySelector?.(".secondary-dense-text"));
          parsed.push({
            ...obj,
            restricted: !hasMainText && hasSecText,
            li,
          });
        } catch {
          // Ignore malformed option metadata
        }
      }
      return parsed;
    }

    function clickCloseButton(modal) {
      const closeBtn = /** @type {HTMLElement|null} */ (modal?.querySelector?.(".close") || null);
      if (closeBtn && typeof closeBtn.click === "function") closeBtn.click();
    }

    /**
     * Automates a single medication entry through Eloísa's official "Agregar prescripción" drawer.
     * @param {any} drug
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
      const diagSelect = child.drawer.querySelector("#idDiagnostico");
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
          const match = matchArticleOption(options, drug);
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
      const gesInput = doc.querySelector("#gesIndications");
      if (gesInput && isVisibleElement(gesInput)) {
        const gesModal =
          (typeof gesInput.closest === "function" && gesInput.closest(".modal, [role='dialog']")) ||
          doc.body;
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
      const totalEl = child.drawer.querySelector("#totalToDispatch");
      if (totalEl && !(Number(totalEl.value) > 0)) {
        dispatchSafeEvent(posologyReady.durEl, "blur", "FocusEvent");
        await sleep(cfg.afterPosologyMs);
      }

      // 6. Submit "Agregar prescripción"
      const submitBtn = child.drawer.querySelector(".add-header-button");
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

    // --- Modal UI State ---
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
    let recipes = [];
    let allDrugs = [];
    let selectedSource = "__all__";
    let searchFilter = "";
    let showSuspended = false;
    let durationOverrideValue = "";
    let selectedRecipeTypeValue = "";

    /** @type {Set<string>} */
    let selectedKeys = new Set();
    let existingInRecipe = { ids: new Set(), names: new Set() };
    let progress = { done: 0, total: 0, currentName: "" };
    let runResults = null;

    function drugKey(drug) {
      return `${drug.sourceRecetaId || 0}:${drug.id || 0}:${drug.idArticulo || normalizeText(drug.descripcionArticulo)}`;
    }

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
        errorMsg = `Error al cargar recetas previas: ${err && err.message ? err.message : err}`;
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
      overlayEl = makeEl(doc, "div", {
        id: "eapRecipeCopyOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Copiar fármacos de recetas previas",
        onClick: (e) => {
          if (e.target === overlayEl && !running) closeModal();
        },
      });
      doc.body.appendChild(overlayEl);
      return overlayEl;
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
      if (!isModalOpen || !overlayEl || !doc) return;

      const recipeCtx = findOpenRecipeDrawer();
      const needsRecipeType = Boolean(
        recipeCtx && !String(recipeCtx.typeSelect.value || "").trim()
      );
      const recipeTypeOpts = needsRecipeType
        ? readRecipeTypeOptions(recipeCtx.typeSelect)
        : [];
      if (needsRecipeType && !selectedRecipeTypeValue && recipeTypeOpts.length) {
        selectedRecipeTypeValue = suggestRecipeTypeOption(recipeTypeOpts);
      }

      const filteredDrugs = getFilteredDrugs();
      const selectedInSource = getSourceDrugList().filter((d) =>
        selectedKeys.has(drugKey(d))
      );

      // 1. Header
      const subParts = [patientName, patientRutRaw ? `RUN ${patientRutRaw}` : ""].filter(Boolean);
      const header = makeEl(doc, "div", { className: "eap-rc-header" }, [
        makeEl(doc, "div", { className: "eap-rc-header-main" }, [
          makeEl(doc, "div", {
            className: "eap-rc-title",
            text: "📋 Copiar fármacos de recetas previas",
          }),
          makeEl(doc, "div", {
            className: "eap-rc-subtitle",
            text: subParts.length
              ? subParts.join(" · ")
              : "Selecciona los fármacos para cargarlos directo en esta receta",
          }),
        ]),
        makeEl(doc, "div", { className: "eap-rc-header-actions" }, [
          makeEl(doc, "button", {
            className: "eap-rc-icon-btn",
            type: "button",
            disabled: loading || running,
            title: "Actualizar recetas previas",
            text: "↻",
            dataset: { eapRc: "refresh" },
            onClick: () => fetchCatalog({ rutOverride: manualRutInput }),
          }),
          makeEl(doc, "button", {
            className: "eap-rc-icon-btn",
            type: "button",
            disabled: running,
            title: "Cerrar (Esc)",
            text: "✕",
            dataset: { eapRc: "close" },
            onClick: () => closeModal(),
          }),
        ]),
      ]);

      // 2. Controls (Source recipe selector + search + bulk selection)
      const controlsChildren = [];

      if (!loading && (recipes.length > 0 || allDrugs.length > 0)) {
        const activeAllCount = allDrugs.filter((d) => !d.suspendido).length;
        const recipeSelect = makeEl(
          doc,
          "select",
          {
            className: "eap-rc-select",
            disabled: running,
            dataset: { eapRc: "recipeSelect" },
            onChange: (e) => {
              selectedSource = e.target.value;
              selectAllActiveInCurrentSource();
              renderModal();
            },
          },
          [
            makeEl(doc, "option", {
              value: "__all__",
              text: `★ Todas las recetas previas (${activeAllCount} fármacos activos únicos)`,
              selected: selectedSource === "__all__" || undefined,
            }),
            ...recipes.map((rec) => {
              const labelParts = [
                rec.fechaDisplay || "Sin fecha",
                rec.tipoLabel,
                `(${rec.activeCount} activos${rec.totalCount > rec.activeCount ? ` / ${rec.totalCount}` : ""})`,
                rec.doctorName,
              ].filter(Boolean);
              return makeEl(doc, "option", {
                value: String(rec.idReceta),
                text: labelParts.join(" · "),
                selected: String(selectedSource) === String(rec.idReceta) || undefined,
              });
            }),
          ]
        );
        recipeSelect.value = selectedSource;

        controlsChildren.push(
          makeEl(doc, "div", { className: "eap-rc-row" }, [
            makeEl(doc, "label", { className: "eap-rc-field" }, [
              makeEl(doc, "span", { className: "eap-rc-label", text: "Receta de origen" }),
              recipeSelect,
            ]),
          ])
        );

        const searchInput = makeEl(doc, "input", {
          className: "eap-rc-input",
          type: "search",
          placeholder: "Filtrar fármaco o indicación…",
          disabled: running,
          dataset: { eapRc: "search" },
          value: searchFilter,
          onFocus: () => {
            focusedControlKey = "search";
          },
          onBlur: () => {
            if (focusedControlKey === "search") focusedControlKey = "";
          },
          onInput: (e) => {
            focusedControlKey = "search";
            searchFilter = e.target.value;
            renderModal();
          },
        });
        searchInput.value = searchFilter;

        const suspCheckbox = makeEl(doc, "input", {
          type: "checkbox",
          checked: showSuspended,
          disabled: running,
          dataset: { eapRc: "showSuspended" },
          onChange: (e) => {
            showSuspended = Boolean(e.target.checked);
            renderModal();
          },
        });

        controlsChildren.push(
          makeEl(doc, "div", { className: "eap-rc-toolbar" }, [
            makeEl(doc, "div", { className: "eap-rc-search-wrap" }, [searchInput]),
            makeEl(doc, "button", {
              className: "eap-rc-btn",
              type: "button",
              disabled: running,
              dataset: { eapRc: "selectAll" },
              text: "✓ Todos activos",
              onClick: () => {
                selectAllActiveInCurrentSource();
                renderModal();
              },
            }),
            makeEl(doc, "button", {
              className: "eap-rc-btn",
              type: "button",
              disabled: running,
              dataset: { eapRc: "selectNone" },
              text: "Ninguno",
              onClick: () => {
                selectedKeys = new Set();
                renderModal();
              },
            }),
            makeEl(doc, "label", { className: "eap-rc-check-inline" }, [
              suspCheckbox,
              makeEl(doc, "span", { text: "Ver suspendidos" }),
            ]),
          ])
        );
      }

      const controls = controlsChildren.length
        ? makeEl(doc, "div", { className: "eap-rc-controls" }, controlsChildren)
        : null;

      // 3. Body (loading / error+manual RUN / progress / results / drug checklist)
      const bodyNodes = [];

      if (loading) {
        bodyNodes.push(
          makeEl(doc, "div", {
            className: "eap-rc-status info",
            text: "Buscando recetas previas y posologías del paciente en Eloísa…",
          })
        );
      }

      if (errorMsg) {
        const rutInput = makeEl(doc, "input", {
          className: "eap-rc-input",
          type: "text",
          placeholder: "Ej: 12.345.678-9",
          dataset: { eapRc: "manualRut" },
          value: manualRutInput,
          onInput: (e) => {
            manualRutInput = e.target.value;
          },
        });
        rutInput.value = manualRutInput;

        bodyNodes.push(
          makeEl(doc, "div", { className: "eap-rc-status error", dataset: { eapRc: "error" } }, [
            makeEl(doc, "div", { text: errorMsg }),
            makeEl(doc, "div", { className: "eap-rc-rut-row", style: "margin-top:8px" }, [
              rutInput,
              makeEl(doc, "button", {
                className: "eap-rc-btn",
                type: "button",
                dataset: { eapRc: "manualRutSearch" },
                text: "Buscar por RUN",
                onClick: () => fetchCatalog({ rutOverride: manualRutInput }),
              }),
            ]),
          ])
        );
      }

      if (running) {
        const pct = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
        const fill = makeEl(doc, "div", { className: "eap-rc-progress-fill" });
        fill.style.width = `${pct}%`;
        bodyNodes.push(
          makeEl(doc, "div", { className: "eap-rc-progress-wrap", dataset: { eapRc: "progress" } }, [
            makeEl(doc, "div", {
              text: `Agregando ${Math.min(progress.done + 1, progress.total)} de ${progress.total}: ${progress.currentName}`,
            }),
            makeEl(doc, "div", { className: "eap-rc-progress-track" }, [fill]),
          ])
        );
      }

      if (runResults && runResults.length > 0) {
        const added = runResults.filter((r) => r.status === "added");
        const skipped = runResults.filter((r) => r.status !== "added");
        const tone = skipped.length === 0 ? "ok" : added.length > 0 ? "warn" : "error";
        const summaryTitle =
          skipped.length === 0
            ? `✓ ${added.length} de ${runResults.length} fármaco(s) cargados en tu receta. Revisa y pulsa «Agregar / Guardar» en Eloísa.`
            : `✓ ${added.length} cargado(s) · ${skipped.length} omitido(s) (revisa el detalle abajo):`;

        bodyNodes.push(
          makeEl(doc, "div", { className: `eap-rc-status ${tone}`, dataset: { eapRc: "summary" } }, [
            makeEl(doc, "div", { text: summaryTitle }),
            skipped.length > 0 &&
              makeEl(
                doc,
                "ul",
                { className: "eap-rc-result-list" },
                skipped.map((s) =>
                  makeEl(doc, "li", {
                    text: `${s.drug.descripcionArticulo}: ${s.reason || "Omitido"}`,
                  })
                )
              ),
          ])
        );
      }

      if (!loading && !errorMsg && filteredDrugs.length === 0) {
        bodyNodes.push(
          makeEl(doc, "div", {
            className: "eap-rc-status info",
            text:
              recipes.length === 0
                ? "No se encontraron recetas previas registradas para este paciente en los últimos 18 meses."
                : "No hay fármacos que coincidan con el filtro actual.",
          })
        );
      }

      if (!loading && filteredDrugs.length > 0) {
        for (const drug of filteredDrugs) {
          const key = drugKey(drug);
          const alreadyIn = isAlreadyInOpenRecipe(drug);
          const isChecked = selectedKeys.has(key);
          const isVariable = Number(drug.idTipoPrescripcion || 0) === 1;

          const badges = [];
          if (selectedSource === "__all__") {
            const srcLabel = [drug.sourceTipoLabel, drug.sourceFechaDisplay]
              .filter(Boolean)
              .join(" · ");
            if (srcLabel) {
              badges.push(
                makeEl(doc, "span", {
                  className: `eap-rc-badge ${drug.sourceEsExterna ? "blue" : "teal"}`,
                  text: srcLabel,
                })
              );
            }
          }
          if (alreadyIn) {
            badges.push(makeEl(doc, "span", { className: "eap-rc-badge amber", text: "Ya en receta" }));
          }
          if (drug.suspendido) {
            badges.push(makeEl(doc, "span", { className: "eap-rc-badge red", text: "Suspendido" }));
          }
          if (isVariable) {
            badges.push(
              makeEl(doc, "span", { className: "eap-rc-badge amber", text: "Posología variable" })
            );
          }

          const checkbox = makeEl(doc, "input", {
            className: "eap-rc-checkbox",
            type: "checkbox",
            checked: isChecked,
            disabled: running,
            dataset: { eapRcDrug: key },
            onChange: (e) => {
              if (e.target.checked) selectedKeys.add(key);
              else selectedKeys.delete(key);
              renderModal();
            },
          });

          const rowEl = makeEl(
            doc,
            "label",
            {
              className: [
                "eap-rc-item",
                isChecked ? "is-selected" : "",
                alreadyIn || drug.suspendido ? "is-muted" : "",
              ]
                .filter(Boolean)
                .join(" "),
            },
            [
              checkbox,
              makeEl(doc, "div", { className: "eap-rc-item-main" }, [
                makeEl(doc, "div", { className: "eap-rc-item-top" }, [
                  makeEl(doc, "span", {
                    className: `eap-rc-drug-name${drug.suspendido ? " is-suspended" : ""}`,
                    text: drug.descripcionArticulo,
                  }),
                  badges.length ? makeEl(doc, "span", { className: "eap-rc-badges" }, badges) : null,
                ]),
                makeEl(doc, "div", {
                  className: "eap-rc-posology",
                  text: drug.posologySummary || drug.descripcion || "Sin posología registrada",
                }),
              ]),
            ]
          );
          bodyNodes.push(rowEl);
        }
      }

      const body = makeEl(doc, "div", { className: "eap-rc-body" }, bodyNodes);

      // 4. Footer (optional Tipo de Receta + Duration override + primary copy button)
      const footerRows = [];
      const overrideFields = [];

      if (needsRecipeType && recipeTypeOpts.length > 0) {
        const typeSel = makeEl(
          doc,
          "select",
          {
            className: "eap-rc-select",
            disabled: running,
            dataset: { eapRc: "recipeTypeSelect" },
            onChange: (e) => {
              selectedRecipeTypeValue = e.target.value;
            },
          },
          recipeTypeOpts.map((o) =>
            makeEl(doc, "option", {
              value: o.value,
              text: o.label,
              selected: o.value === selectedRecipeTypeValue || undefined,
            })
          )
        );
        typeSel.value = selectedRecipeTypeValue;
        overrideFields.push(
          makeEl(doc, "label", { className: "eap-rc-field" }, [
            makeEl(doc, "span", { className: "eap-rc-label", text: "Tipo de receta (destino)" }),
            typeSel,
          ])
        );
      }

      if (!loading && allDrugs.length > 0) {
        const durSel = makeEl(
          doc,
          "select",
          {
            className: "eap-rc-select",
            disabled: running,
            dataset: { eapRc: "durationOverride" },
            onChange: (e) => {
              durationOverrideValue = e.target.value;
            },
          },
          DURATION_OVERRIDES.map((d) =>
            makeEl(doc, "option", {
              value: d.value,
              text: d.label,
              selected: d.value === durationOverrideValue || undefined,
            })
          )
        );
        durSel.value = durationOverrideValue;
        overrideFields.push(
          makeEl(doc, "label", { className: "eap-rc-field" }, [
            makeEl(doc, "span", { className: "eap-rc-label", text: "Duración al renovar" }),
            durSel,
          ])
        );
      }

      if (overrideFields.length > 0) {
        footerRows.push(makeEl(doc, "div", { className: "eap-rc-row" }, overrideFields));
      }

      const footerButtons = [];
      if (running) {
        footerButtons.push(
          makeEl(doc, "button", {
            className: "eap-rc-btn danger",
            type: "button",
            dataset: { eapRc: "cancelRun" },
            text: "Detener",
            onClick: () => {
              cancelRequested = true;
            },
          })
        );
      } else {
        footerButtons.push(
          makeEl(doc, "button", {
            className: "eap-rc-btn",
            type: "button",
            dataset: { eapRc: "cancel" },
            text: runResults ? "Listo — volver a la receta" : "Cancelar",
            onClick: () => closeModal(),
          })
        );
        footerButtons.push(
          makeEl(doc, "button", {
            className: "eap-rc-btn primary",
            type: "button",
            disabled: loading || selectedInSource.length === 0,
            dataset: { eapRc: "confirmCopy" },
            text:
              selectedInSource.length > 0
                ? `Copiar ${selectedInSource.length} fármaco${selectedInSource.length === 1 ? "" : "s"} a esta receta`
                : "Selecciona al menos 1 fármaco",
            onClick: () => handleExecuteCopy(),
          })
        );
      }

      footerRows.push(
        makeEl(doc, "div", { className: "eap-rc-footer-actions" }, [
          makeEl(doc, "span", {
            className: "eap-rc-footer-hint",
            text: "Carga cada fármaco usando el formulario oficial de Eloísa sin guardar la receta automáticamente.",
          }),
          makeEl(doc, "div", { className: "eap-rc-footer-btns" }, footerButtons),
        ])
      );

      const footer = makeEl(doc, "div", { className: "eap-rc-footer" }, footerRows);

      const modal = makeEl(doc, "div", { className: "eap-rc-modal" }, [
        header,
        controls,
        body,
        footer,
      ]);
      overlayEl.replaceChildren(modal);

      if (focusedControlKey) {
        const toFocus = overlayEl.querySelector(`[data-eap-rc="${focusedControlKey}"]`);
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
        onClick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          openModal();
        },
      });

      const addBtn = recipeCtx.addButton;
      const headerRow =
        (typeof addBtn?.closest === "function" && addBtn.closest(".border-bottom")) ||
        addBtn?.parentNode?.parentNode ||
        null;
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

    let observer = null;
    let syncTimer = null;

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
      const ObserverCtor = win?.MutationObserver || globalThis.MutationObserver;
      if (typeof ObserverCtor === "function" && doc.body) {
        observer = new ObserverCtor(() => {
          if (syncTimer) clearTimeout(syncTimer);
          syncTimer = setTimeout(syncTriggerButton, cfg.observerDebounceMs);
        });
        observer.observe(doc.body, { childList: true, subtree: true });
      }
    }

    function stop() {
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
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

  if (root.EloisaContracts && root.__ELOISA_CONTENT_BRIDGE__) {
    const controller = createRecipeCopierController({
      contracts: root.EloisaContracts,
      bridge: root.__ELOISA_CONTENT_BRIDGE__,
    });
    controller.start();
    root.__ELOISA_RECIPE_COPIER__ = controller;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
