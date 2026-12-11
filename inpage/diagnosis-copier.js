/**
 * In-page "Copiar diagnósticos previos" for Eloísa (`clinicohangaroa.eloisa.cl/main`).
 *
 * Inside Eloísa's "Agregar diagnóstico" drawer, a button opens a picker with the patient's
 * previous diagnoses (CIE-10 code, state); the chosen ones are typed into Eloísa's own form one
 * by one, unchecking "Sólo frecuentes" when the code is not among the frequent ones.
 *
 * Design guarantees (same as `inpage/recipe-copier.js`):
 *  - Strictly XSS-safe (`document.createElement` + `textContent` only; zero `innerHTML`).
 *  - Eloísa validates and saves; the clinician always reviews the encounter.
 *  - Injectable factory (`createDiagnosisCopierController`) for Node unit tests without Chrome.
 */
((root) => {
  const DEFAULT_TIMING = Object.freeze({
    observerDebounceMs: 180,
    pollMs: 70,
    autocompleteTimeoutMs: 4000,
    drawerTransitionTimeoutMs: 4000,
    afterClickMs: 180,
  });

  /** @typedef {{ key: string, code: string, clasificacion: string, descripcion: string, label: string, estadoId: number, estadoLabel: string, esAuge?: boolean, esENO?: boolean, fechaRaw?: string, fechaDisplay?: string, fechaTs?: number, doctorName?: string, count: number }} DxItem */
  /** @typedef {{ status: string, dx: DxItem, reason?: string }} DxRunOutcome */
  /** @typedef {{ normalizeText: (s: unknown) => string, makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement, sleep: (ms: number) => Promise<void>, waitFor: <T>(fn: () => T, ms: number, poll?: number) => Promise<T | null>, setReactValue: (el: Element | null, v: unknown, win?: Window | null) => void, isVisibleElement: (el: Element | null) => boolean, registerDomSync?: (doc: Document, win: Window | null, cb: () => void, opts?: { debounceMs?: number }) => () => void }} DxDomHelper */
  /** @typedef {{ handleAction: (msg: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, patientName?: string, rutRaw?: string, diagnoses?: DxItem[] } | null> }} DxBridge */
  /** @typedef {{ buildDiagnosisCopierModal: (opts: Record<string, unknown>) => HTMLElement }} DxViewModule */
  /** @param {{ contracts: EloisaContractsApi, bridge: DxBridge, domHelper: DxDomHelper, viewModule?: DxViewModule | null, doc?: Document | null, win?: Window | null, timing?: Partial<typeof DEFAULT_TIMING> }} deps */
  function createDiagnosisCopierController({
    contracts,
    bridge,
    domHelper,
    viewModule = /** @type {DxViewModule | null} */ (
      root.EloisaDiagnosisCopierView ||
      (typeof require === "function" ? require("./diagnosis-copier-view.js") : null)
    ),
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const { ACTIONS, buildDiagnosisSearchQueries, matchDiagnosisOption } = contracts;
    const {
      normalizeText,
      makeEl,
      sleep,
      waitFor,
      setReactValue,
      isVisibleElement,
    } = domHelper;

    function findOpenDiagnosisDrawer() {
      if (!doc) return null;
      const diagInput = doc.querySelector("#diagnosis");
      if (!diagInput || !isVisibleElement(diagInput)) return null;
      const drawer =
        (typeof diagInput.closest === "function" &&
          (diagInput.closest(".attention-forms") || diagInput.closest(".card"))) ||
        doc.body;
      const descEl =
        drawer?.querySelector?.("#diagnoseDescription") || doc.querySelector("#diagnoseDescription");
      const stateSelect =
        drawer?.querySelector?.("#estado-diagnostico") || doc.querySelector("#estado-diagnostico");
      const onlyFreqCheck =
        drawer?.querySelector?.("#solo-frecuentes-diagnostico") ||
        doc.querySelector("#solo-frecuentes-diagnostico");
      return {
        drawer,
        diagInput: /** @type {HTMLInputElement} */ (diagInput),
        descEl: /** @type {HTMLTextAreaElement|null} */ (descEl),
        stateSelect: /** @type {HTMLSelectElement|null} */ (stateSelect),
        onlyFreqCheck: /** @type {HTMLInputElement|null} */ (onlyFreqCheck),
      };
    }

    function readExistingEncounterDiagnoses() {
      /** @type {Set<string>} */ const codes = new Set();
      /** @type {Set<string>} */ const labels = new Set();
      if (!doc) return { codes, labels };
      const nodes = doc.querySelectorAll('[data-diagnose], #diagnosis-setPrincipal');
      for (const n of nodes) {
        const raw =
          /** @type {HTMLElement} */ (n).dataset?.diagnose ||
          n.getAttribute?.("data-diagnose") ||
          "";
        if (raw) {
          try {
            const obj = JSON.parse(raw);
            const code = normalizeText(obj?.codigo || obj?.codigoEstandar || "");
            const name = normalizeText(obj?.nombre || obj?.descripcion || "");
            if (code) codes.add(code);
            if (name) labels.add(name);
          } catch {
            // Ignore
          }
        }
      }
      return { codes, labels };
    }

    function findReopenDiagnosisButton() {
      if (!doc) return null;
      // Eloísa's Diagnosis list card "+" button or section header trigger
      const candidates = doc.querySelectorAll("button, a");
      for (const el of candidates) {
        if (!isVisibleElement(el)) continue;
        const title = normalizeText(
          `${el.getAttribute?.("title") || ""} ${el.getAttribute?.("aria-label") || ""} ${el.textContent || ""}`
        );
        if (/agregar\s+diagn[oó]stico/.test(title)) return /** @type {HTMLElement} */ (el);
      }
      return null;
    }

    /**
     * Fills Eloísa's currently open "Agregar diagnóstico" drawer with a previous diagnosis.
     * @param {DxItem} dx @param {{ incidence?: string, stateOverride?: string }} [opts] @returns {Promise<DxRunOutcome>}
     */
    async function fillDiagnosisDrawer(dx, { incidence = "2", stateOverride = "" } = {}) {
      const ctx = findOpenDiagnosisDrawer();
      if (!ctx) {
        return { status: "error", dx, reason: "El formulario 'Agregar diagnóstico' no está abierto." };
      }

      // 1. Description
      if (ctx.descEl) {
        setReactValue(ctx.descEl, dx.descripcion || dx.clasificacion || dx.label, win);
      }

      // 2. Incidence (1=Nueva, 2=Repetida)
      const incBtn = /** @type {HTMLElement|null} */ (
        ctx.drawer.querySelector(incidence === "1" ? "#diagnostico-1" : "#diagnostico-2")
      );
      if (incBtn && typeof incBtn.click === "function") {
        incBtn.click();
      }

      // 3. Estado (#estado-diagnostico)
      if (ctx.stateSelect) {
        const desiredState = stateOverride || String(dx.estadoId || 2);
        setReactValue(ctx.stateSelect, desiredState, win);
      }

      // 4. CIE-10 autocomplete (#diagnosis)
      const queries = buildDiagnosisSearchQueries(dx);
      /** @type {{ text: string, li: HTMLElement } | null} */
      let matched = null;

      const searchOnce = async (/** @type {string} */ q) => {
        setReactValue(ctx.diagInput, q, win);
        const options = await waitFor(
          () => {
            const lis = Array.from(ctx.drawer.querySelectorAll("ul.options li")).filter(
              (li) => !li.classList?.contains("alert-message")
            );
            return lis.length > 0 ? lis : null;
          },
          cfg.autocompleteTimeoutMs,
          cfg.pollMs
        );
        if (!options || !options.length) return null;
        const parsed = options.map((li) => ({
          text: String(li.textContent || "").trim(),
          li: /** @type {HTMLElement} */ (li),
        }));
        return /** @type {{ text: string, li: HTMLElement } | null} */ (matchDiagnosisOption(parsed, dx));
      };

      for (const q of queries) {
        matched = await searchOnce(q);
        if (matched) break;
      }

      // If not found while "Sólo frecuentes" is enabled, uncheck it and retry full CIE-10 catalog!
      if (!matched && ctx.onlyFreqCheck && ctx.onlyFreqCheck.checked) {
        ctx.onlyFreqCheck.click();
        await sleep(cfg.afterClickMs);
        for (const q of queries) {
          matched = await searchOnce(q);
          if (matched) break;
        }
      }

      if (!matched) {
        return {
          status: "skipped",
          dx,
          reason: "No se encontró coincidencia exacta en el catálogo CIE-10",
        };
      }

      matched.li.click();
      await sleep(cfg.afterClickMs);

      // Re-apply status in case CIE-10 selection reset #estado-diagnostico
      if (ctx.stateSelect) {
        const desiredState = stateOverride || String(dx.estadoId || 2);
        if (String(ctx.stateSelect.value || "") !== desiredState) {
          setReactValue(ctx.stateSelect, desiredState, win);
        }
      }

      return { status: "filled", dx };
    }

    // --- Dx Modal UI State ---
    /** @type {HTMLElement | null} */
    let dxOverlay = null;
    let dxModalOpen = false;
    let dxLoading = false;
    let dxRunning = false;
    let dxError = "";
    let dxManualRut = "";
    let dxPatientName = "";
    let dxPatientRut = "";
    /** @type {DxItem[]} */ let dxList = [];
    let dxSearch = "";
    let dxIncidence = "2"; // Repetida by default for chronic renewals
    let dxStateOverride = ""; // "" = keep previous
    /** @type {Set<string>} */ let dxSelectedKeys = new Set();
    /** @type {{ codes: Set<string>, labels: Set<string> }} */ let dxExisting = { codes: new Set(), labels: new Set() };
    /** @type {DxRunOutcome[] | null} */
    let dxRunSummary = null;
    let dxFocusedKey = "";

    /** @param {DxItem} dx */
    function isDxAlreadyInEncounter(dx) {
      if (dx.code && dxExisting.codes.has(normalizeText(dx.code))) return true;
      const norm = normalizeText(dx.clasificacion || dx.label);
      return Boolean(norm && dxExisting.labels.has(norm));
    }

    function getFilteredDxList() {
      const q = normalizeText(dxSearch);
      if (!q) return dxList;
      return dxList.filter((dx) =>
        normalizeText(`${dx.code} ${dx.clasificacion} ${dx.descripcion} ${dx.estadoLabel}`).includes(q)
      );
    }

    async function fetchDxCatalog({ rutOverride = "" } = {}) {
      dxLoading = true;
      dxError = "";
      dxRunSummary = null;
      dxExisting = readExistingEncounterDiagnoses();
      renderDxModal();

      try {
        const res = await bridge.handleAction({
          action: ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT,
          rutRaw: rutOverride || undefined,
        });
        if (!dxModalOpen) return;

        if (!res || !res.ok) {
          dxList = [];
          dxSelectedKeys = new Set();
          dxError = (res && res.error) || "No se pudieron cargar los diagnósticos previos.";
          return;
        }

        dxPatientName = res.patientName || "";
        dxPatientRut = res.rutRaw || rutOverride || "";
        dxList = Array.isArray(res.diagnoses) ? res.diagnoses : [];
        dxSelectedKeys = new Set();
        for (const dx of dxList) {
          if (!isDxAlreadyInEncounter(dx) && dx.estadoId !== 5) {
            dxSelectedKeys.add(dx.key);
          }
        }
      } catch (err) {
        if (!dxModalOpen) return;
        dxError = `Error al cargar diagnósticos: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        if (dxModalOpen) {
          dxLoading = false;
          renderDxModal();
        }
      }
    }

    async function handleExecuteDxCopy({ autoSubmitSingle = false } = {}) {
      if (dxRunning || dxLoading) return;
      const targets = dxList.filter((dx) => dxSelectedKeys.has(dx.key));
      if (!targets.length) return;

      dxRunning = true;
      dxError = "";
      dxRunSummary = null;
      renderDxModal();

      const results = [];
      const shouldSubmitEach = targets.length > 1 || autoSubmitSingle;

      for (let i = 0; i < targets.length; i += 1) {
        const dx = targets[i];
        if (!findOpenDiagnosisDrawer()) {
          const reopen = findReopenDiagnosisButton();
          if (reopen) {
            reopen.click();
            await waitFor(findOpenDiagnosisDrawer, cfg.drawerTransitionTimeoutMs, cfg.pollMs);
          }
        }

        const outcome = await fillDiagnosisDrawer(dx, {
          incidence: dxIncidence,
          stateOverride: dxStateOverride,
        });

        if (outcome.status !== "filled") {
          results.push(outcome);
          continue;
        }

        const openCtx = findOpenDiagnosisDrawer();
        // If GES toggle/select appeared and needs clinician attention, leave open & stop batch cleanly
        const gesCheck = openCtx?.drawer?.querySelector?.("#ges");
        if (gesCheck && isVisibleElement(gesCheck)) {
          results.push({
            status: "filled_pending_ges",
            dx,
            reason: "Diagnóstico GES cargado en el formulario: revisa la opción GES y pulsa Agregar.",
          });
          break;
        }

        if (shouldSubmitEach && openCtx) {
          const submitBtn = /** @type {HTMLElement|null} */ (
            openCtx.drawer.querySelector(".add-header-button")
          );
          if (submitBtn) {
            submitBtn.click();
            const closed = await waitFor(
              () => !findOpenDiagnosisDrawer(),
              cfg.drawerTransitionTimeoutMs,
              cfg.pollMs
            );
            if (closed) {
              results.push({ status: "added", dx });
              dxSelectedKeys.delete(dx.key);
              continue;
            }
          }
        }

        results.push({ status: "filled", dx });
        dxSelectedKeys.delete(dx.key);
        if (!shouldSubmitEach) break;
      }

      dxRunning = false;
      dxRunSummary = results;

      // For single-diagnosis fill (without auto-submit) or GES pause, close modal immediately so user sees filled Eloísa drawer
      if (
        results.length === 1 &&
        (results[0].status === "filled" || results[0].status === "filled_pending_ges")
      ) {
        closeDxModal();
        return;
      }

      renderDxModal();
    }

    function ensureDxOverlay() {
      if (!doc || !doc.body) return null;
      if (dxOverlay && dxOverlay.parentNode) return dxOverlay;
      const overlay = makeEl(doc, "div", {
        id: "eapDxCopyOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Copiar diagnósticos previos",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === overlay && !dxRunning) closeDxModal();
        },
      });
      dxOverlay = overlay;
      doc.body.appendChild(overlay);
      return overlay;
    }

    function closeDxModal() {
      if (dxRunning) return;
      dxModalOpen = false;
      if (dxOverlay) {
        dxOverlay.classList.add("eap-rc-hidden");
        dxOverlay.replaceChildren();
      }
    }

    function openDiagnosisCopier() {
      if (!doc) return;
      ensureDxOverlay();
      if (!dxOverlay) return;
      dxModalOpen = true;
      dxSearch = "";
      dxRunSummary = null;
      dxOverlay.classList.remove("eap-rc-hidden");
      fetchDxCatalog();
    }

    function renderDxModal() {
      if (!dxModalOpen || !dxOverlay || !doc || !viewModule) return;
      const modalEl = viewModule.buildDiagnosisCopierModal({
        doc,
        makeEl,
        state: {
          loading: dxLoading,
          running: dxRunning,
          error: dxError,
          manualRut: dxManualRut,
          patientName: dxPatientName,
          patientRut: dxPatientRut,
          dxList,
          filtered: getFilteredDxList(),
          search: dxSearch,
          incidence: dxIncidence,
          stateOverride: dxStateOverride,
          selectedKeys: dxSelectedKeys,
          runSummary: dxRunSummary,
        },
        helpers: {
          isDxAlreadyInEncounter,
        },
        actions: {
          onRefresh: () => fetchDxCatalog({ rutOverride: dxManualRut }),
          onClose: () => closeDxModal(),
          onSearchFocus: () => {
            dxFocusedKey = "search";
          },
          onSearchBlur: () => {
            if (dxFocusedKey === "search") dxFocusedKey = "";
          },
          onSearchInput: (/** @type {string} */ val) => {
            dxFocusedKey = "search";
            dxSearch = val;
            renderDxModal();
          },
          onSelectAll: () => {
            dxSelectedKeys = new Set(
              dxList
                .filter((d) => !isDxAlreadyInEncounter(d) && d.estadoId !== 5)
                .map((d) => d.key)
            );
            renderDxModal();
          },
          onSelectNone: () => {
            dxSelectedKeys = new Set();
            renderDxModal();
          },
          onManualRutInput: (/** @type {string} */ val) => {
            dxManualRut = val;
          },
          onManualRutSearch: () => fetchDxCatalog({ rutOverride: dxManualRut }),
          onToggleDx: (/** @type {string} */ key, /** @type {boolean} */ checked) => {
            if (checked) dxSelectedKeys.add(key);
            else dxSelectedKeys.delete(key);
            renderDxModal();
          },
          onIncidenceChange: (/** @type {string} */ val) => {
            dxIncidence = val;
          },
          onStateOverrideChange: (/** @type {string} */ val) => {
            dxStateOverride = val;
          },
          onConfirmCopy: () => handleExecuteDxCopy(),
        },
      });

      dxOverlay.replaceChildren(modalEl);

      if (dxFocusedKey) {
        const inp = /** @type {HTMLInputElement | null} */ (
          dxOverlay.querySelector(`[data-eap-dx="${dxFocusedKey}"]`)
        );
        if (inp && typeof inp.focus === "function") {
          inp.focus();
          if (typeof inp.setSelectionRange === "function" && typeof inp.value === "string") {
            const p = inp.value.length;
            inp.setSelectionRange(p, p);
          }
        }
      }
    }

    function syncDiagnosisTriggerButton() {
      const dxCtx = findOpenDiagnosisDrawer();
      if (!dxCtx || !doc) return false;
      if (dxCtx.drawer.querySelector('[data-eap-dx-trigger="1"]')) return true;

      const cardBody =
        dxCtx.drawer.querySelector(".attention-forms-card-body") || dxCtx.drawer;
      const bar = makeEl(
        doc,
        "div",
        { className: "eap-acc-dx-bar", dataset: { eapDxTrigger: "1" } },
        [
          makeEl(doc, "button", {
            className: "eap-rc-trigger-btn eap-acc-dx-btn",
            type: "button",
            dataset: { eapDxOpenBtn: "1" },
            title: "Ver y copiar diagnósticos previos del paciente con su código CIE-10",
            text: "📋 Copiar diagnósticos previos del paciente",
            onClick: (/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              e.stopPropagation();
              openDiagnosisCopier();
            },
          }),
        ]
      );

      if (cardBody.children && cardBody.children.length > 0 && typeof cardBody.insertBefore === "function") {
        cardBody.insertBefore(bar, cardBody.children[0]);
      } else {
        cardBody.appendChild(bar);
      }
      return true;
    }

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;

    /** @param {KeyboardEvent} e */
    function onDocKeydown(e) {
      if (e.key === "Escape" && dxModalOpen && !dxRunning) {
        e.preventDefault();
        closeDxModal();
      }
    }

    function start() {
      if (!doc) return;
      syncDiagnosisTriggerButton();
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("keydown", onDocKeydown);
      }
      if (!unsubscribeDomSync && typeof domHelper.registerDomSync === "function") {
        unsubscribeDomSync = domHelper.registerDomSync(doc, win, syncDiagnosisTriggerButton, {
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
      closeDxModal();
    }

    return {
      start,
      stop,
      syncDiagnosisTriggerButton,
      openDiagnosisCopier,
      closeDxModal,
      isDxModalOpen: () => dxModalOpen,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createDiagnosisCopierController };
    return;
  }

  if (root.__ELOISA_DIAGNOSIS_COPIER_INIT__) return;
  root.__ELOISA_DIAGNOSIS_COPIER_INIT__ = true;

  if (root.EloisaContracts && root.__ELOISA_CONTENT_BRIDGE__ && root.EloisaInPageDom) {
    const ctrl = createDiagnosisCopierController({
      contracts: root.EloisaContracts,
      bridge: root.__ELOISA_CONTENT_BRIDGE__,
      domHelper: root.EloisaInPageDom,
    });
    ctrl.start();
    root.EloisaInPageDom.registerContextTeardown?.(() => ctrl.stop());
    root.__ELOISA_DIAGNOSIS_COPIER__ = ctrl;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
