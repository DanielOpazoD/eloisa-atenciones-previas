/**
 * Keyboard layer of the encounter in Eloísa (`clinicohangaroa.eloisa.cl/main`):
 *  - `Ctrl/Cmd + S` presses Guardar/Agregar on the topmost open Eloísa drawer (never while one
 *    of the extension's own dialogs is open).
 *  - `Ctrl/Cmd + K` opens a quick-navigation palette over the encounter sections and tools.
 *
 * Built by `inpage/encounter-ux.js`, which hands in the section helpers it owns. Strictly
 * XSS-safe (`createElement` + `textContent`; zero `innerHTML`).
 */
((root) => {
  /**
   * @param {{
   *   domHelper: {
   *     normalizeText: (str: unknown) => string,
   *     makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *     isVisibleElement: (el: Element | null) => boolean,
   *     findOpenAttentionDrawers: (doc: Document | null) => HTMLElement[],
   *   },
   *   doc: Document | null,
   *   showToast: (msg: string) => void,
   *   jumpToElement: (el: HTMLElement | null) => void,
   *   findSectionAnchorByLabel: (labelRe: RegExp, explicitIds?: string[]) => HTMLElement | null,
   *   insertActiveMeds: (textarea: HTMLTextAreaElement) => Promise<boolean> | boolean,
   * }} deps
   */
  function createEncounterQuickNav({
    domHelper,
    doc,
    showToast,
    jumpToElement,
    findSectionAnchorByLabel,
    insertActiveMeds,
  }) {
    const { normalizeText, makeEl, isVisibleElement, findOpenAttentionDrawers } = domHelper;

    function triggerTopDrawerSave() {
      if (!doc) return false;
      // Never fire while one of our own modals is open
      const ownOpen = [
        doc.querySelector("#eapRecipeCopyOverlay"),
        doc.querySelector("#eapDxCopyOverlay"),
        doc.querySelector("#eapQuickNavOverlay"),
      ].some((el) => el && !el.classList?.contains("eap-rc-hidden"));
      if (ownOpen) return false;

      const drawers = findOpenAttentionDrawers(doc);
      if (!drawers.length) return false;

      const topDrawer = drawers[drawers.length - 1];
      const saveBtn = /** @type {HTMLButtonElement|null} */ (
        topDrawer.querySelector(".add-header-button")
      );
      if (!saveBtn || saveBtn.disabled) return false;

      const label = String(
        topDrawer.querySelector(".attention-form-header label")?.textContent || "formulario"
      ).trim();
      saveBtn.click();
      showToast(`✓ ${String(saveBtn.textContent || "Guardar").trim()} · ${label}`);
      return true;
    }

    // --- Quick Navigation Command Palette (Ctrl/Cmd + K) ---
    /** @type {HTMLElement | null} */
    let paletteOverlay = null;
    let paletteOpen = false;
    let paletteQuery = "";
    let paletteIdx = 0;

    function buildPaletteCommands() {
      /** @type {Array<{ id: string, icon: string, title: string, subtitle: string, run: () => unknown }>} */
      const cmds = [];
      /** @param {string} id @param {string} icon @param {string} title @param {string} subtitle @param {RegExp} re @param {string[]} [explicitIds] */
      const addSectionCmd = (id, icon, title, subtitle, re, explicitIds = []) => {
        const el = findSectionAnchorByLabel(re, explicitIds);
        if (!el) return;
        cmds.push({
          id,
          icon,
          title,
          subtitle,
          run: () => jumpToElement(el),
        });
      };

      addSectionCmd("sec-anamnesis", "📝", "Ir a Anamnesis", "Sección de anamnesis y evolución", /^anamnesis\b/);
      addSectionCmd("sec-dx", "🏷️", "Ir a Diagnósticos", "Diagnósticos de la atención actual", /^diagn[oó]sticos?\b/);
      addSectionCmd("sec-recetas", "💊", "Ir a Recetas", "Prescripciones y recetas emitidas", /^recetas\b/, ["recetas"]);
      addSectionCmd("sec-oa", "📅", "Ir a Orden de Atención (OA)", "Próximo control / orden interna", /^orden(?:es)?\s+de\s+atenci[oó]n/, ["attentionOrders"]);
      addSectionCmd("sec-indicaciones", "📋", "Ir a Indicaciones", "Indicaciones generales al paciente", /^indicaciones?\b/);
      addSectionCmd("sec-actividades", "✅", "Ir a Actividades", "Actividades y prestaciones clínicas", /^actividades?\b/);
      addSectionCmd("sec-examenes", "🧪", "Ir a Exámenes", "Solicitudes de exámenes", /^ex[aá]menes\b/);
      addSectionCmd("sec-ic", "↗️", "Ir a Interconsultas", "Derivaciones e interconsultas", /^interconsultas?\b|^derivaci/);

      // Direct triggers for our in-page accelerators when their drawers are open
      const recipeTrigger = /** @type {HTMLElement|null} */ (
        doc?.querySelector?.('[data-eap-rc-trigger="1"]')
      );
      if (recipeTrigger && isVisibleElement(recipeTrigger)) {
        cmds.unshift({
          id: "act-copy-recipe",
          icon: "📋",
          title: "Copiar fármacos de receta previa",
          subtitle: "Abre el selector de renovación de recetas",
          run: () => recipeTrigger.click(),
        });
      }

      const dxTrigger = /** @type {HTMLElement|null} */ (
        doc?.querySelector?.('[data-eap-dx-open-btn="1"]')
      );
      if (dxTrigger && isVisibleElement(dxTrigger)) {
        cmds.unshift({
          id: "act-copy-dx",
          icon: "📋",
          title: "Copiar diagnósticos previos",
          subtitle: "Abre la lista de diagnósticos CIE-10 previos del paciente",
          run: () => dxTrigger.click(),
        });
      }

      const historiaTa = /** @type {HTMLTextAreaElement|null} */ (
        doc?.querySelector?.("#historiaEnfermedad")
      );
      if (historiaTa && isVisibleElement(historiaTa)) {
        cmds.unshift({
          id: "act-paste-meds",
          icon: "💊",
          title: "Pegar fármacos activos en Anamnesis",
          subtitle: "Inserta esquema ultra-breve de medicamentos vigentes",
          run: () => insertActiveMeds(historiaTa),
        });
      }

      const topDrawers = findOpenAttentionDrawers(doc);
      if (topDrawers.length > 0) {
        const top = topDrawers[topDrawers.length - 1];
        const saveBtn = top.querySelector(".add-header-button");
        if (saveBtn) {
          cmds.push({
            id: "act-save-drawer",
            icon: "💾",
            title: `${String(saveBtn.textContent || "Guardar").trim()} cajón actual`,
            subtitle: "Equivale a Ctrl/Cmd + S",
            run: () => triggerTopDrawerSave(),
          });
        }
      }

      const agendaSearch = /** @type {HTMLInputElement|null} */ (
        doc?.querySelector?.('[data-eap-ag-search="1"]')
      );
      if (agendaSearch && isVisibleElement(agendaSearch)) {
        cmds.push({
          id: "act-agenda-search",
          icon: "🔎",
          title: "Filtrar pacientes citados",
          subtitle: "Enfoca el buscador instantáneo de la agenda",
          run: () => {
            if (typeof agendaSearch.focus === "function") agendaSearch.focus();
          },
        });
      }

      const copyRunBtn = /** @type {HTMLButtonElement|null} */ (
        doc?.querySelector?.('[data-eap-ag-copy-run="1"]')
      );
      if (copyRunBtn && isVisibleElement(copyRunBtn)) {
        cmds.push({
          id: "act-copy-run",
          icon: "📋",
          title: "Copiar RUN del paciente seleccionado",
          subtitle: "Copia RUTCONDV desde la barra de Pacientes citados",
          run: () => copyRunBtn.click(),
        });
      }

      return cmds;
    }

    function getFilteredPaletteCommands() {
      const all = buildPaletteCommands();
      const q = normalizeText(paletteQuery);
      if (!q) return all;
      return all.filter((c) => normalizeText(`${c.title} ${c.subtitle}`).includes(q));
    }

    function ensurePaletteOverlay() {
      if (!doc || !doc.body) return null;
      if (paletteOverlay && paletteOverlay.parentNode) return paletteOverlay;
      const overlay = makeEl(doc, "div", {
        id: "eapQuickNavOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Navegación rápida en Eloísa",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === overlay) closeQuickNav();
        },
      });
      paletteOverlay = overlay;
      doc.body.appendChild(overlay);
      return overlay;
    }

    function openQuickNav() {
      if (!doc) return;
      ensurePaletteOverlay();
      if (!paletteOverlay) return;
      paletteOpen = true;
      paletteQuery = "";
      paletteIdx = 0;
      paletteOverlay.classList.remove("eap-rc-hidden");
      renderPalette();
    }

    /** @type {HTMLInputElement | null} */
    let paletteInputEl = null;
    /** @type {HTMLElement | null} */
    let paletteListEl = null;

    function closeQuickNav() {
      paletteOpen = false;
      paletteInputEl = null;
      paletteListEl = null;
      if (paletteOverlay) {
        paletteOverlay.classList.add("eap-rc-hidden");
        paletteOverlay.replaceChildren();
      }
    }

    function renderPaletteList() {
      if (!paletteOpen || !paletteListEl || !doc) return;
      const cmds = getFilteredPaletteCommands();
      if (paletteIdx >= cmds.length) paletteIdx = Math.max(0, cmds.length - 1);

      const listNodes = cmds.length
        ? cmds.map((cmd, i) =>
            makeEl(
              doc,
              "button",
              {
                className: `eap-ux-palette-item${i === paletteIdx ? " is-active" : ""}`,
                type: "button",
                dataset: { eapNavCmd: cmd.id },
                onClick: () => {
                  closeQuickNav();
                  cmd.run();
                },
              },
              [
                makeEl(doc, "span", { className: "eap-ux-palette-icon", text: cmd.icon }),
                makeEl(doc, "span", { className: "eap-ux-palette-copy" }, [
                  makeEl(doc, "span", { className: "eap-ux-palette-title", text: cmd.title }),
                  makeEl(doc, "span", { className: "eap-ux-palette-sub", text: cmd.subtitle }),
                ]),
              ]
            )
          )
        : [
            makeEl(doc, "div", {
              className: "eap-rc-status info",
              text: "No hay secciones clínicas visibles para esta búsqueda.",
            }),
          ];

      paletteListEl.replaceChildren(...listNodes);
    }

    function renderPalette() {
      if (!paletteOpen || !paletteOverlay || !doc) return;

      if (!paletteInputEl || !paletteListEl) {
        const inputEl = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-palette-input",
          type: "search",
          placeholder: "Ir a sección o acción en Eloísa… (↑↓ Enter · Esc)",
          dataset: { eapNavInput: "1" },
          value: paletteQuery,
          onInput: (/** @type {Event} */ e) => {
            paletteQuery = /** @type {HTMLInputElement} */ (e.target).value;
            paletteIdx = 0;
            renderPaletteList();
          },
          onKeydown: (/** @type {KeyboardEvent} */ e) => {
            const cmds = getFilteredPaletteCommands();
            if (e.key === "ArrowDown") {
              e.preventDefault();
              paletteIdx = Math.min(Math.max(0, cmds.length - 1), paletteIdx + 1);
              renderPaletteList();
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              paletteIdx = Math.max(0, paletteIdx - 1);
              renderPaletteList();
            } else if (e.key === "Enter") {
              e.preventDefault();
              const chosen = cmds[paletteIdx];
              if (chosen) {
                closeQuickNav();
                chosen.run();
              }
            } else if (e.key === "Escape") {
              e.preventDefault();
              closeQuickNav();
            }
          },
        }));
        inputEl.value = paletteQuery;
        paletteInputEl = inputEl;

        const listEl = makeEl(doc, "div", { className: "eap-ux-palette-list" });
        paletteListEl = listEl;
        const modal = makeEl(doc, "div", { className: "eap-rc-modal eap-ux-palette-modal" }, [
          makeEl(doc, "div", { className: "eap-ux-palette-head" }, [inputEl]),
          listEl,
        ]);
        paletteOverlay.replaceChildren(modal);
        if (typeof inputEl.focus === "function") {
          inputEl.focus();
        }
      }

      renderPaletteList();
    }

    /** @param {KeyboardEvent} e */
    function onGlobalKeydown(e) {
      const mod = Boolean(e.metaKey || e.ctrlKey) && !e.altKey;
      const key = String(e.key || "").toLowerCase();

      if (mod && key === "k") {
        e.preventDefault();
        if (paletteOpen) closeQuickNav();
        else openQuickNav();
        return;
      }

      if (mod && key === "s") {
        if (triggerTopDrawerSave()) {
          e.preventDefault();
        }
        return;
      }

      if (key === "escape" && paletteOpen) {
        e.preventDefault();
        closeQuickNav();
      }
    }

    return {
      onGlobalKeydown,
      triggerTopDrawerSave,
      openQuickNav,
      closeQuickNav,
      isQuickNavOpen: () => paletteOpen,
    };
  }

  const api = { createEncounterQuickNav };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaEncounterQuickNav = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
