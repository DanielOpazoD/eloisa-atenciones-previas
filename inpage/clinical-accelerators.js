/**
 * Tier 1 In-Page Eloísa Clinical Accelerators (`clinicohangaroa.eloisa.cl/main`):
 *  1. Presets de 1 clic en Orden de Atención Interna (OA: `15d/1m/2m/3m/6m/12m` + motivos frecuentes)
 *  2. Actividades favoritas en 1 clic (`★ Actividades favoritas` + guardar/eliminar personalizadas)
 * "Copiar diagnósticos previos" lives in its own file, `inpage/diagnosis-copier.js`.
 *
 * Design guarantees:
 *  - Strictly XSS-safe (`document.createElement` + `textContent` only; zero `innerHTML`).
 *  - Zero PHI stored in localStorage (only clinician's favorite activity labels).
 *  - Injectable factory (`createClinicalAcceleratorsController`) for 100% Node unit tests.
 */
((root) => {
  const FAV_ACTIVITIES_KEY = "eloisa_ap_fav_activities_v1";
  const DEFAULT_FAV_ACTIVITIES = Object.freeze([
    "Consulta médica",
    "Control crónico",
    "Telemedicina",
  ]);

  const OA_TIME_PRESETS = Object.freeze([
    { id: "15d", label: "15 días", value: "15", unitKey: "D" },
    { id: "1m", label: "1 mes", value: "1", unitKey: "M" },
    { id: "2m", label: "2 meses", value: "2", unitKey: "M" },
    { id: "3m", label: "3 meses", value: "3", unitKey: "M" },
    { id: "6m", label: "6 meses", value: "6", unitKey: "M" },
    { id: "12m", label: "12 meses", value: "12", unitKey: "M" },
  ]);

  const OA_MOTIVO_PRESETS = Object.freeze([
    "Control crónico",
    "Control con exámenes",
    "Control post-alta",
    "Control telemedicina",
    "Revisión de resultados",
  ]);

  const DEFAULT_TIMING = Object.freeze({
    observerDebounceMs: 180,
    pollMs: 70,
    autocompleteTimeoutMs: 4000,
    drawerTransitionTimeoutMs: 4000,
    afterClickMs: 180,
  });

  /**
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *   sleep: (ms: number) => Promise<void>,
   *   waitFor: <T>(predicate: () => T, timeoutMs: number, pollMs?: number) => Promise<T | null>,
   *   dispatchSafeEvent: (target: EventTarget | null, type: string, CtorName?: string, init?: Record<string, unknown>, win?: Window | null) => void,
   *   setReactValue: (el: Element | null, rawVal: unknown, win?: Window | null) => void,
   *   isVisibleElement: (el: Element | null) => boolean,
   *   readLocalPrefs: (storage: Storage | null, key: string, fallback: unknown) => unknown,
   *   writeLocalPrefs: (storage: Storage | null, key: string, value: unknown) => boolean,
   *   writeSyncedPrefs?: (storage: Storage | null, key: string, value: unknown, opts?: { chromeApi?: unknown }) => unknown,
   *   hydrateSyncedPrefs?: (storage: Storage | null, key: string, onChange: (val: unknown) => void, opts?: { chromeApi?: unknown }) => () => void,
   *   registerDomSync?: (doc: Document, win: Window | null, callback: () => void, opts?: { debounceMs?: number }) => () => void,
   * }} ClinicalAccDomHelper
   *
   * @typedef {{ drawer: Element, daysInput: HTMLInputElement, motivoEl: HTMLTextAreaElement, instrSelect: HTMLSelectElement | null }} OaDrawerCtx
   * @typedef {{ drawer: Element, actInput: HTMLTextAreaElement, qtyInput: HTMLInputElement | null }} ActivityDrawerCtx
   * @typedef {(typeof OA_TIME_PRESETS)[number]} OaTimePreset
   *
   * @param {{
   *   domHelper: ClinicalAccDomHelper,
   *   doc?: Document | null,
   *   win?: Window | null,
   *   storage?: Storage | null,
   *   chromeApi?: unknown,
   *   timing?: Partial<typeof DEFAULT_TIMING>,
   * }} deps
   */
  function createClinicalAcceleratorsController({
    domHelper,
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    storage = typeof window !== "undefined" ? window.localStorage : null,
    chromeApi = null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const {
      normalizeText,
      makeEl,
      sleep,
      waitFor,
      dispatchSafeEvent,
      setReactValue,
      isVisibleElement,
      readLocalPrefs,
      writeLocalPrefs,
      writeSyncedPrefs,
      hydrateSyncedPrefs,
    } = domHelper;

    // =========================================================================
    // 1. PRESETS DE 1 CLIC EN ORDEN DE ATENCIÓN INTERNA (OA)
    // =========================================================================

    function findOpenOaDrawer() {
      if (!doc) return null;
      const daysInput = doc.querySelector("#cuantosDiasMas");
      if (!daysInput || !isVisibleElement(daysInput)) return null;
      const drawer =
        (typeof daysInput.closest === "function" &&
          (daysInput.closest(".attention-forms") || daysInput.closest(".card"))) ||
        doc.body;
      const motivoEl = drawer?.querySelector?.("#motivo") || doc.querySelector("#motivo");
      if (!motivoEl || !isVisibleElement(motivoEl)) return null;
      const instrSelect =
        drawer?.querySelector?.("#idInstrumento") || doc.querySelector("#idInstrumento");
      return {
        drawer,
        daysInput: /** @type {HTMLInputElement} */ (daysInput),
        motivoEl: /** @type {HTMLTextAreaElement} */ (motivoEl),
        instrSelect: /** @type {HTMLSelectElement|null} */ (instrSelect),
      };
    }

    /** @param {HTMLSelectElement | null} instrSelect */
    function autoSelectClinicianInstrument(instrSelect) {
      if (!instrSelect || String(instrSelect.value || "").trim()) return;
      const options = Array.from(instrSelect.querySelectorAll("option"))
        .map((o) => ({
          value: String(/** @type {HTMLOptionElement} */ (o).value || "").trim(),
          label: normalizeText(o.textContent || ""),
        }))
        .filter((o) => o.value);
      if (!options.length) return;
      const preferred =
        options.find((o) => /^medic/.test(o.label)) ||
        options.find((o) => o.label.includes("medic")) ||
        options[0];
      if (preferred) {
        setReactValue(instrSelect, preferred.value, win);
      }
    }

    /** @param {OaDrawerCtx | null} oaCtx @param {OaTimePreset | null} preset */
    function applyOaTimePreset(oaCtx, preset) {
      if (!oaCtx || !preset) return;
      autoSelectClinicianInstrument(oaCtx.instrSelect);
      if (typeof oaCtx.daysInput.focus === "function") oaCtx.daysInput.focus();
      // First keydown sets unit (D/S/M/A) in Eloísa Chunk 101; value change + second keydown updates Fecha Sugerida
      dispatchSafeEvent(
        oaCtx.daysInput,
        "keydown",
        "KeyboardEvent",
        { key: preset.unitKey },
        win
      );
      setReactValue(oaCtx.daysInput, preset.value, win);
      dispatchSafeEvent(
        oaCtx.daysInput,
        "keydown",
        "KeyboardEvent",
        { key: preset.unitKey },
        win
      );
      dispatchSafeEvent(oaCtx.daysInput, "blur", "FocusEvent", {}, win);
    }

    function syncOaPresetsBar() {
      const oaCtx = findOpenOaDrawer();
      if (!oaCtx || !doc) return false;
      if (oaCtx.drawer.querySelector('[data-eap-oa-presets="1"]')) return true;

      const cardBody =
        oaCtx.drawer.querySelector(".attention-forms-card-body") || oaCtx.drawer;

      const timeChips = OA_TIME_PRESETS.map((preset) =>
        makeEl(doc, "button", {
          className: "eap-acc-chip",
          type: "button",
          dataset: { eapOaTime: preset.id },
          text: preset.label,
          onClick: (/** @type {MouseEvent} */ e) => {
            e.preventDefault();
            e.stopPropagation();
            const live = findOpenOaDrawer() || oaCtx;
            applyOaTimePreset(live, preset);
          },
        })
      );

      const motivoChips = OA_MOTIVO_PRESETS.map((label) =>
        makeEl(doc, "button", {
          className: "eap-acc-chip is-soft",
          type: "button",
          dataset: { eapOaMotivo: label },
          text: label,
          onClick: (/** @type {MouseEvent} */ e) => {
            e.preventDefault();
            e.stopPropagation();
            const live = findOpenOaDrawer() || oaCtx;
            autoSelectClinicianInstrument(live.instrSelect);
            setReactValue(live.motivoEl, label, win);
            dispatchSafeEvent(live.motivoEl, "blur", "FocusEvent", {}, win);
          },
        })
      );

      const box = makeEl(
        doc,
        "div",
        { className: "eap-acc-card", dataset: { eapOaPresets: "1" } },
        [
          makeEl(doc, "div", { className: "eap-acc-row" }, [
            makeEl(doc, "span", { className: "eap-acc-label", text: "⚡ Próximo control:" }),
            makeEl(doc, "div", { className: "eap-acc-chips" }, timeChips),
          ]),
          makeEl(doc, "div", { className: "eap-acc-row" }, [
            makeEl(doc, "span", { className: "eap-acc-label", text: "Motivo:" }),
            makeEl(doc, "div", { className: "eap-acc-chips" }, motivoChips),
          ]),
        ]
      );

      if (cardBody.children && cardBody.children.length > 0 && typeof cardBody.insertBefore === "function") {
        cardBody.insertBefore(box, cardBody.children[0]);
      } else {
        cardBody.appendChild(box);
      }
      return true;
    }

    // =========================================================================
    // 2. ACTIVIDADES FAVORITAS EN 1 CLIC
    // =========================================================================

    function findOpenActivityDrawer() {
      if (!doc) return null;
      const actInput = doc.querySelector("#activity");
      if (!actInput || !isVisibleElement(actInput)) return null;
      const drawer =
        (typeof actInput.closest === "function" &&
          (actInput.closest(".attention-forms") || actInput.closest(".modal") || actInput.closest(".card"))) ||
        doc.body;
      const qtyInput = drawer?.querySelector?.("#cantidad") || doc.querySelector("#cantidad");
      return {
        drawer,
        actInput: /** @type {HTMLTextAreaElement} */ (actInput),
        qtyInput: /** @type {HTMLInputElement|null} */ (qtyInput),
      };
    }

    function loadFavoriteActivities() {
      const saved = readLocalPrefs(storage, FAV_ACTIVITIES_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) {
        return saved.map((s) => String(s || "").trim()).filter((s) => s.length >= 4);
      }
      return [...DEFAULT_FAV_ACTIVITIES];
    }

    /** @param {string[]} list */
    function saveFavoriteActivities(list) {
      /** @type {string[]} */
      const clean = [];
      for (const item of list) {
        const s = String(item || "").trim();
        if (s.length < 4) continue;
        if (!clean.some((x) => normalizeText(x) === normalizeText(s))) {
          clean.push(s);
        }
      }
      const sliced = clean.slice(0, 12);
      if (typeof writeSyncedPrefs === "function") {
        writeSyncedPrefs(storage, FAV_ACTIVITIES_KEY, sliced, chromeApi ? { chromeApi } : undefined);
      } else {
        writeLocalPrefs(storage, FAV_ACTIVITIES_KEY, sliced);
      }
      return clean;
    }

    function refreshActivityFavsBar() {
      const actCtx = findOpenActivityDrawer();
      if (!actCtx) return;
      const bar = actCtx.drawer.querySelector?.('[data-eap-act-favs="1"]');
      if (bar) renderActivityFavsBar(bar, actCtx);
    }

    /** @param {ActivityDrawerCtx | null} actCtx @param {string} favName @param {HTMLElement | null} statusEl */
    async function selectFavoriteActivity(actCtx, favName, statusEl) {
      if (!actCtx || !favName) return false;
      if (statusEl) {
        statusEl.textContent = `Buscando «${favName}»…`;
        statusEl.classList.remove("eap-rc-hidden");
      }

      setReactValue(actCtx.actInput, favName, win);

      const options = await waitFor(
        () => {
          const items = Array.from(actCtx.drawer.querySelectorAll("ul.options li"));
          const realItems = items.filter((li) => !li.classList?.contains("alert-message"));
          return realItems.length > 0 ? realItems : null;
        },
        cfg.autocompleteTimeoutMs,
        cfg.pollMs
      );

      if (!options || !options.length) {
        if (statusEl) {
          statusEl.textContent = `Sin sugerencias exactas para «${favName}». Ajusta el texto en el buscador.`;
        }
        return false;
      }

      const targetNorm = normalizeText(favName);
      const best =
        options.find((li) => normalizeText(li.textContent) === targetNorm) ||
        options.find((li) => normalizeText(li.textContent).startsWith(targetNorm)) ||
        options.find((li) => normalizeText(li.textContent).includes(targetNorm)) ||
        options[0];

      /** @type {HTMLElement} */ (best).click();
      await sleep(cfg.afterClickMs);

      if (actCtx.qtyInput && !String(actCtx.qtyInput.value || "").trim()) {
        setReactValue(actCtx.qtyInput, "1", win);
      }

      if (statusEl) {
        statusEl.textContent = `✓ Seleccionada: ${String(best.textContent || favName).trim()}`;
      }
      return true;
    }

    /** @param {Element | null} box @param {ActivityDrawerCtx} actCtx */
    function renderActivityFavsBar(box, actCtx) {
      if (!box || !doc) return;
      const favs = loadFavoriteActivities();
      const statusEl = makeEl(doc, "div", {
        className: "eap-acc-status eap-rc-hidden",
        dataset: { eapActStatus: "1" },
      });

      const pills = favs.map((name) =>
        makeEl(doc, "span", { className: "eap-acc-pill-group" }, [
          makeEl(doc, "button", {
            className: "eap-acc-chip",
            type: "button",
            dataset: { eapActFav: name },
            title: `Buscar y seleccionar «${name}»`,
            text: `★ ${name}`,
            onClick: (/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              e.stopPropagation();
              const live = findOpenActivityDrawer() || actCtx;
              selectFavoriteActivity(live, name, statusEl);
            },
          }),
          makeEl(doc, "button", {
            className: "eap-acc-chip-del",
            type: "button",
            dataset: { eapActDel: name },
            title: `Quitar «${name}» de favoritos`,
            text: "×",
            onClick: (/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              e.stopPropagation();
              const next = loadFavoriteActivities().filter(
                (f) => normalizeText(f) !== normalizeText(name)
              );
              saveFavoriteActivities(next.length ? next : []);
              renderActivityFavsBar(box, actCtx);
            },
          }),
        ])
      );

      const addCurrentBtn = makeEl(doc, "button", {
        className: "eap-acc-chip is-add",
        type: "button",
        dataset: { eapActAddFav: "1" },
        title: "Guardar el texto actual del buscador como actividad favorita",
        text: "+ Guardar actual",
        onClick: (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          const live = findOpenActivityDrawer() || actCtx;
          const val = String(live.actInput.value || "").trim();
          if (val.length < 4) {
            statusEl.textContent = "Escribe o selecciona una actividad (mín. 4 caracteres) para guardarla.";
            statusEl.classList.remove("eap-rc-hidden");
            return;
          }
          const next = saveFavoriteActivities([...loadFavoriteActivities(), val]);
          renderActivityFavsBar(box, actCtx);
          const refreshedStatus = box.querySelector('[data-eap-act-status="1"]');
          if (refreshedStatus) {
            refreshedStatus.textContent = `★ Guardada en favoritos (${next.length})`;
            refreshedStatus.classList.remove("eap-rc-hidden");
          }
        },
      });

      box.replaceChildren(
        makeEl(doc, "div", { className: "eap-acc-row" }, [
          makeEl(doc, "span", { className: "eap-acc-label", text: "★ Favoritas:" }),
          makeEl(doc, "div", { className: "eap-acc-chips" }, [...pills, addCurrentBtn]),
        ]),
        statusEl
      );
    }

    function syncActivityFavsBar() {
      const actCtx = findOpenActivityDrawer();
      if (!actCtx || !doc) return false;
      if (actCtx.drawer.querySelector('[data-eap-act-favs="1"]')) return true;

      const cardBody =
        actCtx.drawer.querySelector(".attention-forms-card-body") || actCtx.drawer;
      const box = makeEl(doc, "div", {
        className: "eap-acc-card",
        dataset: { eapActFavs: "1" },
      });
      renderActivityFavsBar(box, actCtx);

      if (cardBody.children && cardBody.children.length > 0 && typeof cardBody.insertBefore === "function") {
        cardBody.insertBefore(box, cardBody.children[0]);
      } else {
        cardBody.appendChild(box);
      }
      return true;
    }

    function syncAll() {
      syncOaPresetsBar();
      syncActivityFavsBar();
    }

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;
    /** @type {(() => void) | null} */
    let unsubscribePrefsSync = null;

    function start() {
      if (!doc) return;
      syncAll();
      if (!unsubscribeDomSync && typeof domHelper.registerDomSync === "function") {
        unsubscribeDomSync = domHelper.registerDomSync(doc, win, syncAll, {
          debounceMs: cfg.observerDebounceMs,
        });
      }
      if (!unsubscribePrefsSync && typeof hydrateSyncedPrefs === "function") {
        unsubscribePrefsSync = hydrateSyncedPrefs(
          storage,
          FAV_ACTIVITIES_KEY,
          () => refreshActivityFavsBar(),
          chromeApi ? { chromeApi } : undefined
        );
      }
    }

    function stop() {
      if (unsubscribeDomSync) {
        unsubscribeDomSync();
        unsubscribeDomSync = null;
      }
      if (unsubscribePrefsSync) {
        unsubscribePrefsSync();
        unsubscribePrefsSync = null;
      }
    }

    return {
      start,
      stop,
      syncAll,
      syncOaPresetsBar,
      syncActivityFavsBar,
      loadFavoriteActivities,
      saveFavoriteActivities,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = {
      createClinicalAcceleratorsController,
      OA_TIME_PRESETS,
      OA_MOTIVO_PRESETS,
      DEFAULT_FAV_ACTIVITIES,
      FAV_ACTIVITIES_KEY,
    };
    return;
  }

  if (root.__ELOISA_CLINICAL_ACCELERATORS_INIT__) return;
  root.__ELOISA_CLINICAL_ACCELERATORS_INIT__ = true;

  if (root.EloisaContracts && root.__ELOISA_CONTENT_BRIDGE__ && root.EloisaInPageDom) {
    const ctrl = createClinicalAcceleratorsController({ domHelper: root.EloisaInPageDom });
    ctrl.start();
    root.EloisaInPageDom.registerContextTeardown?.(() => ctrl.stop());
    root.__ELOISA_CLINICAL_ACCELERATORS__ = ctrl;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
