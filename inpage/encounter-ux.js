/**
 * In-Page Eloísa Encounter Ergonomics & Navigation Suite (`clinicohangaroa.eloisa.cl/main`):
 *  - Snippets / `/macro` bar + 1-click "💊 Fármacos activos" inside Anamnesis & Indicaciones
 *  - Non-blocking Pre-Close Readiness Strip (`Anamnesis · Dx · Actividad · Rx · OA`)
 *  - `Ctrl/Cmd + S` and the `Ctrl/Cmd + K` palette, built in `inpage/encounter-quick-nav.js`
 *
 * Strictly XSS-safe (`document.createElement` + `textContent` only; zero `innerHTML`).
 * Zero PHI persisted (only user-defined generic clinical text templates in localStorage).
 */
((root) => {
  const SNIPPETS_STORAGE_KEY = "eloisa_ap_clinical_snippets_v1";

  const DEFAULT_SNIPPETS = Object.freeze([
    {
      id: "control",
      trigger: "/control",
      label: "Control",
      text: "Acude a control ambulatorio. Refiere buena adherencia a tratamiento habitual, sin síntomas de alarma.",
    },
    {
      id: "ef",
      trigger: "/ef",
      label: "EF normal",
      text: "Examen físico: vigil, orientado, hidratado, bien perfundido. RR2T sin soplos. MP(+) SRA. Abdomen blando, depresible, indoloro. EEII sin edema ni signos de TVP.",
    },
    {
      id: "plan",
      trigger: "/plan",
      label: "Plan",
      text: "Plan:\n- Mantener tratamiento habitual.\n- Control con exámenes.\n- Educación sobre signos de alarma.",
    },
    {
      id: "alarma",
      trigger: "/alarma",
      label: "Alarma",
      text: "Consultar en servicio de urgencias ante dolor torácico, disnea, déficit neurológico focal, fiebre persistente o compromiso del estado general.",
    },
  ]);

  const DEFAULT_TIMING = Object.freeze({
    observerDebounceMs: 220,
    toastMs: 1800,
  });

  /**
   * @typedef {{ id: string, trigger: string, label: string, text: string }} ClinicalSnippet
   *
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *   setReactValue: (el: Element | null, rawVal: unknown, win?: Window | null) => void,
   *   insertTextIntoReactTextarea: (textarea: HTMLTextAreaElement, snippet: string, opts?: { win?: Window | null, separator?: string }) => string,
   *   isVisibleElement: (el: Element | null) => boolean,
   *   findOpenDrawerByHeader: (doc: Document, headerRe: RegExp) => HTMLElement | null,
   *   readLocalPrefs: (storage: Storage | null, key: string, fallback: unknown) => unknown,
   *   writeLocalPrefs: (storage: Storage | null, key: string, value: unknown) => boolean,
   *   writeSyncedPrefs?: (storage: Storage | null, key: string, value: unknown, opts?: { chromeApi?: unknown }) => unknown,
   *   hydrateSyncedPrefs?: (storage: Storage | null, key: string, onChange: (val: unknown) => void, opts?: { chromeApi?: unknown }) => () => void,
   *   registerDomSync?: (doc: Document, win: Window | null, callback: () => void, opts?: { debounceMs?: number }) => () => void,
   *   showToast: (doc: Document | null, message: unknown, durationMs?: number) => void,
   *   clearToast: (doc: Document | null) => void,
   * }} EncounterDomHelper
   *
   * @typedef {{
   *   handleAction: (msg: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, text?: string, activeCount?: number } | null>,
   * }} EncounterBridge
   *
   * @typedef {{
   *   createEncounterQuickNav: (deps: {
   *     domHelper: EncounterDomHelper,
   *     doc: Document | null,
   *     showToast: (msg: string) => void,
   *     jumpToElement: (el: HTMLElement | null) => void,
   *     findSectionAnchorByLabel: (labelRe: RegExp, explicitIds?: string[]) => HTMLElement | null,
   *     insertActiveMeds: (textarea: HTMLTextAreaElement) => Promise<boolean>,
   *   }) => {
   *     onGlobalKeydown: (e: KeyboardEvent) => void,
   *     triggerTopDrawerSave: () => boolean,
   *     openQuickNav: () => void,
   *     closeQuickNav: () => void,
   *     isQuickNavOpen: () => boolean,
   *   },
   * }} QuickNavModule
   *
   * @param {{
   *   contracts: EloisaContractsApi,
   *   bridge: EncounterBridge,
   *   domHelper: EncounterDomHelper,
   *   doc?: Document | null,
   *   win?: Window | null,
   *   storage?: Storage | null,
   *   chromeApi?: unknown,
   *   quickNavModule?: QuickNavModule,
   *   timing?: Partial<typeof DEFAULT_TIMING>,
   * }} deps
   */
  function createEloisaUxController({
    contracts,
    bridge,
    domHelper,
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    storage = typeof window !== "undefined" ? window.localStorage : null,
    chromeApi = null,
    quickNavModule = root.EloisaEncounterQuickNav ||
      (typeof require === "function" ? require("./encounter-quick-nav.js") : null),
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const { ACTIONS } = contracts;
    const {
      normalizeText,
      makeEl,
      setReactValue,
      insertTextIntoReactTextarea,
      isVisibleElement,
      findOpenDrawerByHeader,
      readLocalPrefs,
      writeLocalPrefs,
      writeSyncedPrefs,
      hydrateSyncedPrefs,
      registerDomSync,
      showToast: showSharedToast,
      clearToast: clearSharedToast,
    } = domHelper;

    const showToast = (/** @type {string} */ msg) => showSharedToast(doc, msg, cfg.toastMs);

    // =========================================================================
    // 1. SNIPPETS / MACROS + 1-CLIC "💊 FÁRMACOS ACTIVOS" EN ANAMNESIS E INDICACIONES
    // =========================================================================

    /** @returns {ClinicalSnippet[]} */
    function loadSnippets() {
      const saved = readLocalPrefs(storage, SNIPPETS_STORAGE_KEY, null);
      if (Array.isArray(saved) && saved.length > 0) {
        return saved
          .filter((s) => s && typeof s.label === "string" && typeof s.text === "string")
          .map((s) => ({
            id: String(s.id || s.trigger || s.label),
            trigger: normalizeTrigger(s.trigger || s.label),
            label: String(s.label).trim(),
            text: String(s.text).trim(),
          }))
          .filter((s) => s.label && s.text);
      }
      return DEFAULT_SNIPPETS.map((s) => ({ ...s }));
    }

    /** @param {unknown} raw */
    function normalizeTrigger(raw) {
      const clean = normalizeText(raw).replace(/[^a-z0-9_-]/g, "");
      return clean ? `/${clean}` : "";
    }

    /** @param {ReadonlyArray<Partial<ClinicalSnippet>>} list */
    function saveSnippets(list) {
      const clean = (Array.isArray(list) ? list : [])
        .map((s) => ({
          id: String(s.id || Date.now()),
          trigger: normalizeTrigger(s.trigger || s.label),
          label: String(s.label || "").trim().slice(0, 28),
          text: String(s.text || "").trim().slice(0, 1200),
        }))
        .filter((s) => s.label && s.text)
        .slice(0, 20);
      if (typeof writeSyncedPrefs === "function") {
        writeSyncedPrefs(storage, SNIPPETS_STORAGE_KEY, clean, chromeApi ? { chromeApi } : undefined);
      } else {
        writeLocalPrefs(storage, SNIPPETS_STORAGE_KEY, clean);
      }
      return clean;
    }

    function refreshOpenSnippetBars() {
      if (!doc) return;
      for (const { textarea, kind } of findTargetClinicalTextareas()) {
        const bar = /** @type {HTMLElement | null} */ (
          textarea.parentNode?.querySelector?.('[data-eap-ux-snippets="1"]') || null
        );
        if (bar) renderSnippetBar(bar, textarea, kind);
      }
    }

    /** @param {HTMLTextAreaElement | null} textarea @param {HTMLButtonElement | null} btnEl */
    async function handleInsertActiveMeds(textarea, btnEl) {
      if (!textarea) return false;
      const origLabel = btnEl ? btnEl.textContent : "";
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.textContent = "⏳ Buscando fármacos…";
      }
      try {
        const res = await bridge.handleAction({ action: ACTIONS.FETCH_ACTIVE_MEDS_BRIEF });
        if (!res || !res.ok) {
          showToast((res && res.error) || "No se pudieron obtener los fármacos activos.");
          return false;
        }
        if (!res.text) {
          showToast("No se encontraron fármacos activos en recetas previas.");
          return false;
        }
        insertTextIntoReactTextarea(textarea, `Fármacos en uso: ${res.text}.`, {
          win,
          separator: "\n",
        });
        showToast(`✓ ${res.activeCount || ""} fármacos activos insertados`.trim());
        return true;
      } catch (err) {
        showToast(`Error al cargar fármacos: ${err && err.message ? err.message : err}`);
        return false;
      } finally {
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.textContent = origLabel || "💊 Fármacos activos";
        }
      }
    }

    /** Track bound textareas in memory (WeakSet) so extension hot-reloads re-bind cleanly. */
    /** @type {WeakSet<HTMLTextAreaElement>} */
    const boundMacroTextareas = new WeakSet();

    /** @param {HTMLTextAreaElement | null} textarea */
    function bindSlashMacroExpansion(textarea) {
      if (!textarea || boundMacroTextareas.has(textarea)) return;
      boundMacroTextareas.add(textarea);
      let expanding = false;
      textarea.addEventListener("input", () => {
        if (expanding) return;
        const val = String(textarea.value || "");
        const caret =
          typeof textarea.selectionStart === "number" ? textarea.selectionStart : val.length;
        const before = val.slice(0, caret);
        // Match trailing `/trigger ` or `/trigger\n`
        const m = before.match(/(^|\s)(\/[a-z0-9_-]{2,20})([ \n])$/i);
        if (!m) return;

        const typedTrigger = m[2].toLowerCase();
        const after = val.slice(caret);
        const prefixWithoutToken = before.slice(0, before.length - m[2].length - m[3].length);

        if (typedTrigger === "/meds" || typedTrigger === "/farmacos") {
          expanding = true;
          try {
            setReactValue(textarea, `${prefixWithoutToken}${after}`, win);
            if (typeof textarea.setSelectionRange === "function") {
              try {
                textarea.setSelectionRange(prefixWithoutToken.length, prefixWithoutToken.length);
              } catch {
                // Ignore
              }
            }
          } finally {
            expanding = false;
          }
          handleInsertActiveMeds(textarea, null);
          return;
        }

        const snippets = loadSnippets();
        const found = snippets.find((s) => s.trigger === typedTrigger);
        if (!found) return;

        const nextVal = `${prefixWithoutToken}${found.text}${m[3] === "\n" ? "\n" : " "}${after}`;
        const nextCaret = prefixWithoutToken.length + found.text.length + 1;
        expanding = true;
        try {
          setReactValue(textarea, nextVal, win);
          if (typeof textarea.setSelectionRange === "function") {
            try {
              textarea.setSelectionRange(nextCaret, nextCaret);
            } catch {
              // Ignore
            }
          }
        } finally {
          expanding = false;
        }
      });
    }

    function findTargetClinicalTextareas() {
      if (!doc) return [];
      const targets = [];
      const seen = new Set();

      const historia = doc.querySelector("#historiaEnfermedad");
      if (historia && isVisibleElement(historia)) {
        seen.add(historia);
        targets.push({ textarea: /** @type {HTMLTextAreaElement} */ (historia), kind: "anamnesis" });
      }

      const indDrawer = findOpenDrawerByHeader(doc, /indicaci/i);
      if (indDrawer) {
        const ta = indDrawer.querySelector("textarea");
        if (ta && isVisibleElement(ta) && !seen.has(ta)) {
          seen.add(ta);
          targets.push({ textarea: /** @type {HTMLTextAreaElement} */ (ta), kind: "indicaciones" });
        }
      }

      return targets;
    }

    /** @param {HTMLElement | null} barEl @param {HTMLTextAreaElement} textarea @param {string} kind */
    function renderSnippetBar(barEl, textarea, kind) {
      if (!barEl || !doc) return;
      const snippets = loadSnippets();
      const editorOpen = barEl.dataset?.eapEditorOpen === "1";

      const medsBtn = /** @type {HTMLButtonElement} */ (makeEl(doc, "button", {
        className: "eap-acc-chip is-meds",
        type: "button",
        dataset: { eapUxAction: "insert-meds" },
        title: "Insertar esquema breve de fármacos activos del paciente (o escribe /meds )",
        text: "💊 Fármacos activos",
        onClick: (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          handleInsertActiveMeds(textarea, medsBtn);
        },
      }));

      const snippetBtns = snippets.map((sn) =>
        makeEl(doc, "button", {
          className: "eap-acc-chip is-soft",
          type: "button",
          dataset: { eapUxSnippet: sn.trigger || sn.id },
          title: `${sn.trigger ? `${sn.trigger} · ` : ""}${sn.text.slice(0, 90)}`,
          text: sn.label,
          onClick: (/** @type {MouseEvent} */ e) => {
            e.preventDefault();
            e.stopPropagation();
            insertTextIntoReactTextarea(textarea, sn.text, { win, separator: "\n" });
          },
        })
      );

      const configBtn = makeEl(doc, "button", {
        className: "eap-acc-chip is-add",
        type: "button",
        dataset: { eapUxAction: "toggle-snippet-editor" },
        title: "Agregar o quitar plantillas rápidas (/macros)",
        text: editorOpen ? "Listo" : "⚙ Macros",
        onClick: (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          barEl.dataset.eapEditorOpen = editorOpen ? "0" : "1";
          renderSnippetBar(barEl, textarea, kind);
        },
      });

      const nodes = [
        makeEl(doc, "div", { className: "eap-acc-row" }, [
          makeEl(doc, "span", {
            className: "eap-acc-label",
            text: kind === "anamnesis" ? "⚡ Rápido:" : "⚡ Plantillas:",
          }),
          makeEl(doc, "div", { className: "eap-acc-chips" }, [
            medsBtn,
            ...snippetBtns,
            configBtn,
          ]),
        ]),
      ];

      if (editorOpen) {
        const labelInput = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-mini-input",
          type: "text",
          placeholder: "Nombre (ej: Resp. alta)",
          dataset: { eapUxNew: "label" },
        }));
        const trigInput = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-mini-input",
          type: "text",
          placeholder: "/comando (ej: /alta)",
          dataset: { eapUxNew: "trigger" },
        }));
        const textInput = /** @type {HTMLTextAreaElement} */ (makeEl(doc, "textarea", {
          className: "eap-rc-input eap-ux-mini-ta",
          rows: "2",
          placeholder: "Texto de la plantilla (sin datos de pacientes)…",
          dataset: { eapUxNew: "text" },
        }));

        const existingRows = snippets.map((sn) =>
          makeEl(doc, "div", { className: "eap-ux-macro-item" }, [
            makeEl(doc, "span", {
              className: "eap-ux-macro-meta",
              text: `${sn.label} (${sn.trigger})`,
            }),
            makeEl(doc, "button", {
              className: "eap-acc-chip-del eap-ux-macro-del",
              type: "button",
              dataset: { eapUxDelSnippet: sn.id },
              title: `Eliminar plantilla ${sn.label}`,
              text: "×",
              onClick: (/** @type {MouseEvent} */ e) => {
                e.preventDefault();
                e.stopPropagation();
                const next = loadSnippets().filter((x) => x.id !== sn.id);
                saveSnippets(next.length ? next : DEFAULT_SNIPPETS);
                renderSnippetBar(barEl, textarea, kind);
              },
            }),
          ])
        );

        nodes.push(
          makeEl(doc, "div", { className: "eap-ux-macro-editor", dataset: { eapUxMacroEditor: "1" } }, [
            makeEl(doc, "div", { className: "eap-ux-macro-hint", text: "Escribe /comando + espacio dentro del texto para expandir automáticamente (también /meds)." }),
            makeEl(doc, "div", { className: "eap-ux-macro-grid" }, [labelInput, trigInput]),
            textInput,
            makeEl(doc, "div", { className: "eap-acc-row" }, [
              makeEl(doc, "button", {
                className: "eap-rc-btn primary eap-ux-save-macro",
                type: "button",
                dataset: { eapUxAction: "save-snippet" },
                text: "+ Guardar macro",
                onClick: (/** @type {MouseEvent} */ e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const lbl = String(labelInput.value || "").trim();
                  const txt = String(textInput.value || "").trim();
                  const trg = String(trigInput.value || "").trim() || lbl;
                  if (!lbl || !txt) {
                    showToast("Completa nombre y texto para guardar la macro.");
                    return;
                  }
                  const next = [
                    ...loadSnippets(),
                    { id: `u_${Date.now()}`, label: lbl, trigger: trg, text: txt },
                  ];
                  saveSnippets(next);
                  renderSnippetBar(barEl, textarea, kind);
                  showToast(`Macro «${lbl}» guardada`);
                },
              }),
            ]),
            existingRows.length
              ? makeEl(doc, "div", { className: "eap-ux-macro-list" }, existingRows)
              : null,
          ])
        );
      }

      barEl.replaceChildren(...nodes);
    }

    function syncSnippetBars() {
      if (!doc) return 0;
      const targets = findTargetClinicalTextareas();
      let count = 0;
      for (const { textarea, kind } of targets) {
        bindSlashMacroExpansion(textarea);
        const parent = /** @type {HTMLElement | null} */ (textarea.parentNode);
        if (!parent) continue;
        if (!parent.querySelector?.('[data-eap-ux-snippets="1"]')) {
          const bar = makeEl(doc, "div", {
            className: "eap-acc-card eap-ux-snippet-bar",
            dataset: { eapUxSnippets: "1", eapUxKind: kind },
          });
          renderSnippetBar(bar, textarea, kind);
          if (typeof parent.insertBefore === "function") {
            parent.insertBefore(bar, textarea);
          } else {
            parent.appendChild(bar);
          }
        }
        count += 1;
      }
      return count;
    }

    // =========================================================================
    // 2. SEMÁFORO PRE-CIERRE NO BLOQUEANTE
    // =========================================================================

    /** @param {RegExp} labelRe @param {string[]} [explicitIds] @returns {HTMLElement | null} */
    function findSectionAnchorByLabel(labelRe, explicitIds = []) {
      if (!doc) return null;
      for (const id of explicitIds) {
        const byId = doc.querySelector(`#${id}`);
        if (byId && isVisibleElement(byId)) return /** @type {HTMLElement} */ (byId);
      }
      const headings = doc.querySelectorAll(
        ".card-header, h4, h5, h6, .nav-link, [class*='section-title']"
      );
      for (const h of headings) {
        if (!isVisibleElement(h)) continue;
        const txt = normalizeText(h.textContent || "");
        if (txt.length <= 45 && labelRe.test(txt)) {
          return /** @type {HTMLElement} */ (
            (typeof h.closest === "function" && h.closest(".card")) || h
          );
        }
      }
      return null;
    }

    function inspectEncounterReadiness() {
      if (!doc) return null;

      // Detect whether an encounter view is currently mounted
      const recCard = findSectionAnchorByLabel(/^recetas\b/, ["recetas"]);
      const oaCard = findSectionAnchorByLabel(/^orden(?:es)?\s+de\s+atenci[oó]n/, [
        "attentionOrders",
      ]);
      const dxCard = findSectionAnchorByLabel(/^diagn[oó]sticos?\b/);
      const anamCard = findSectionAnchorByLabel(/^anamnesis\b/);
      const actCard = findSectionAnchorByLabel(/^actividades?\b/);

      const hasEncounter = Boolean(recCard || oaCard || dxCard || anamCard || actCard);
      if (!hasEncounter) return null;

      /** @param {HTMLElement | null} card @param {string[]} selectors */
      const countCardItems = (card, selectors) => {
        if (!card) return 0;
        for (const sel of selectors) {
          const items = card.querySelectorAll(sel);
          if (items.length > 0) return items.length;
        }
        return 0;
      };

      const historiaOpenVal = String(
        /** @type {HTMLTextAreaElement|null} */ (doc.querySelector("#historiaEnfermedad"))?.value || ""
      ).trim();
      const anamHasText =
        historiaOpenVal.length > 0 ||
        Boolean(
          anamCard &&
            (anamCard.querySelectorAll(".list-group-item, .attention-item, p").length > 0 &&
              !/no\s+se\s+han\s+registrado|sin\s+anamnesis/i.test(anamCard.textContent || ""))
        );

      const dxCount =
        doc.querySelectorAll('[data-diagnose], #diagnosis-setPrincipal').length ||
        countCardItems(dxCard, [".list-group-item", ".attention-item"]);
      const actCount = countCardItems(actCard, [".list-group-item", ".attention-item"]);
      const rxCount = countCardItems(recCard, [".list-group-item", ".attention-item", "[id^='prescription-']"]);
      const oaCount = countCardItems(oaCard, ["#attentionOrder > li", ".list-group-item", ".attention-item"]);

      return {
        anamnesis: { ok: anamHasText, anchor: anamCard },
        dx: { ok: dxCount > 0, count: dxCount, anchor: dxCard },
        actividad: { ok: actCount > 0, count: actCount, anchor: actCard },
        rx: { ok: rxCount > 0, count: rxCount, anchor: recCard },
        oa: { ok: oaCount > 0, count: oaCount, anchor: oaCard },
      };
    }

    /** @param {HTMLElement | null} el */
    function jumpToElement(el) {
      if (!el) return;
      if (typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      el.classList?.add("eap-ux-flash-target");
      setTimeout(() => el.classList?.remove("eap-ux-flash-target"), 1200);
    }

    function findCloseAttentionAnchor() {
      if (!doc) return null;
      const buttons = doc.querySelectorAll("button, a");
      for (const btn of buttons) {
        if (!isVisibleElement(btn)) continue;
        const txt = normalizeText(btn.textContent || "");
        if (/^(cerrar|finalizar|terminar)\s+atenci[oó]n$/.test(txt)) {
          return /** @type {HTMLElement} */ (btn);
        }
      }
      return null;
    }

    function syncPreCloseIndicator() {
      if (!doc) return false;
      const readiness = inspectEncounterReadiness();
      const existing = doc.querySelector('[data-eap-preclose="1"]');

      if (!readiness) {
        if (existing) existing.remove();
        return false;
      }

      const closeBtn = findCloseAttentionAnchor();
      const host = /** @type {HTMLElement | null} */ (
        (closeBtn && closeBtn.parentNode) ||
        doc.querySelector(".header-underlined") ||
        null
      );
      if (!host) return false;

      let strip = /** @type {HTMLElement|null} */ (existing);
      if (!strip || strip.parentNode !== host) {
        if (strip) strip.remove();
        const createdStrip = makeEl(doc, "div", {
          className: "eap-ux-preclose",
          dataset: { eapPreclose: "1" },
          title: "Semáforo pre-cierre (clic para ir a cada sección)",
        });
        strip = createdStrip;
        if (closeBtn && typeof host.insertBefore === "function") {
          host.insertBefore(createdStrip, closeBtn);
        } else {
          host.appendChild(createdStrip);
        }
      }

      if (!strip) return false;

      const items = [
        { key: "anamnesis", label: "Anamnesis", ok: readiness.anamnesis.ok, required: true, anchor: readiness.anamnesis.anchor },
        { key: "dx", label: readiness.dx.count ? `Dx (${readiness.dx.count})` : "Dx", ok: readiness.dx.ok, required: true, anchor: readiness.dx.anchor },
        { key: "actividad", label: readiness.actividad.count ? `Actividad (${readiness.actividad.count})` : "Actividad", ok: readiness.actividad.ok, required: true, anchor: readiness.actividad.anchor },
        { key: "rx", label: readiness.rx.count ? `Rx (${readiness.rx.count})` : "Rx", ok: readiness.rx.ok, required: false, anchor: readiness.rx.anchor },
        { key: "oa", label: readiness.oa.count ? `OA (${readiness.oa.count})` : "OA", ok: readiness.oa.ok, required: false, anchor: readiness.oa.anchor },
      ];

      strip.replaceChildren(
        ...items.map((it) =>
          makeEl(doc, "button", {
            className: `eap-ux-pill ${it.ok ? "is-ok" : it.required ? "is-missing" : "is-neutral"}`,
            type: "button",
            dataset: { eapPrecloseItem: it.key, eapPrecloseOk: String(it.ok) },
            text: `${it.ok ? "✓" : it.required ? "○" : "·"} ${it.label}`,
            onClick: (/** @type {MouseEvent} */ e) => {
              e.preventDefault();
              e.stopPropagation();
              if (it.anchor) jumpToElement(it.anchor);
              else showToast(`Sección ${it.label} no visible en pantalla`);
            },
          })
        )
      );
      return true;
    }

    // =========================================================================
    // 3. ATAJOS DE TECLADO (`Ctrl/Cmd + S`, `Ctrl/Cmd + K`): inpage/encounter-quick-nav.js
    // =========================================================================

    const quickNav = quickNavModule.createEncounterQuickNav({
      domHelper,
      doc,
      showToast,
      jumpToElement,
      findSectionAnchorByLabel,
      insertActiveMeds: (/** @type {HTMLTextAreaElement} */ textarea) => handleInsertActiveMeds(textarea, null),
    });

    // =========================================================================
    // LIFECYCLE
    // =========================================================================

    function syncAll() {
      syncSnippetBars();
      syncPreCloseIndicator();
    }

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;
    /** @type {(() => void) | null} */
    let unsubscribePrefsSync = null;

    function start() {
      if (!doc) return;
      syncAll();
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("keydown", quickNav.onGlobalKeydown);
      }
      if (!unsubscribeDomSync && typeof registerDomSync === "function") {
        unsubscribeDomSync = registerDomSync(doc, win, syncAll, {
          debounceMs: cfg.observerDebounceMs,
        });
      }
      if (!unsubscribePrefsSync && typeof hydrateSyncedPrefs === "function") {
        unsubscribePrefsSync = hydrateSyncedPrefs(
          storage,
          SNIPPETS_STORAGE_KEY,
          () => refreshOpenSnippetBars(),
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
      clearSharedToast(doc);
      if (doc && typeof doc.removeEventListener === "function") {
        doc.removeEventListener("keydown", quickNav.onGlobalKeydown);
      }
      quickNav.closeQuickNav();
    }

    return {
      start,
      stop,
      syncAll,
      syncSnippetBars,
      syncPreCloseIndicator,
      triggerTopDrawerSave: quickNav.triggerTopDrawerSave,
      openQuickNav: quickNav.openQuickNav,
      closeQuickNav: quickNav.closeQuickNav,
      isQuickNavOpen: quickNav.isQuickNavOpen,
      loadSnippets,
      saveSnippets,
      inspectEncounterReadiness,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = {
      createEloisaUxController,
      DEFAULT_SNIPPETS,
      SNIPPETS_STORAGE_KEY,
    };
    return;
  }

  if (root.__ELOISA_UX_CONTROLLER_INIT__) return;
  root.__ELOISA_UX_CONTROLLER_INIT__ = true;

  if (root.EloisaContracts && root.__ELOISA_CONTENT_BRIDGE__ && root.EloisaInPageDom) {
    const ctrl = createEloisaUxController({
      contracts: root.EloisaContracts,
      bridge: root.__ELOISA_CONTENT_BRIDGE__,
      domHelper: root.EloisaInPageDom,
    });
    ctrl.start();
    root.EloisaInPageDom.registerContextTeardown?.(() => ctrl.stop());
    root.__ELOISA_UX_CONTROLLER__ = ctrl;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
