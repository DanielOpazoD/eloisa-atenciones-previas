/**
 * Encounter HUD & Snippet Toolbar DOM builders for Eloísa (`clinicohangaroa.eloisa.cl/main`):
 *  - Inline snippet / macro bar + custom macro editor inside Anamnesis & Indicaciones
 *  - Non-blocking Pre-Close Readiness Strip (`Anamnesis · Dx · Actividad · Rx · OA`)
 *  - Section anchor lookup & smooth jump highlight
 *
 * Strictly XSS-safe (`document.createElement` + `textContent` via `domHelper.makeEl`).
 * Loaded immediately before `inpage/encounter-ux.js` and via CommonJS fallback in Node tests.
 */
((root) => {
  /**
   * @typedef {{ id: string, trigger: string, label: string, text: string }} HudClinicalSnippet
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *   insertTextIntoReactTextarea: (textarea: HTMLTextAreaElement, snippet: string, opts?: { win?: Window | null, separator?: string }) => string,
   *   isVisibleElement: (el: Element | null) => boolean,
   * }} HudDomHelper
   *
   * @param {{
   *   domHelper: HudDomHelper,
   *   doc: Document | null,
   *   win: Window | null,
   *   showToast: (msg: string) => void,
   *   loadSnippets: () => HudClinicalSnippet[],
   *   saveSnippets: (list: ReadonlyArray<Partial<HudClinicalSnippet>>) => HudClinicalSnippet[],
   *   defaultSnippets: ReadonlyArray<HudClinicalSnippet>,
   *   handleInsertActiveMeds: (textarea: HTMLTextAreaElement | null, btnEl: HTMLButtonElement | null) => Promise<boolean>,
   * }} deps
   */
  function createEncounterHud({
    domHelper,
    doc,
    win,
    showToast,
    loadSnippets,
    saveSnippets,
    defaultSnippets,
    handleInsertActiveMeds,
  }) {
    const { normalizeText, makeEl, insertTextIntoReactTextarea, isVisibleElement } = domHelper;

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
                saveSnippets(next.length ? next : defaultSnippets);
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

    return {
      renderSnippetBar,
      findSectionAnchorByLabel,
      inspectEncounterReadiness,
      jumpToElement,
      syncPreCloseIndicator,
    };
  }

  const api = { createEncounterHud };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaEncounterHud = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
