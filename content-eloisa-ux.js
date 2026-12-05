/**
 * Tier 2 & Tier 3 In-Page Eloísa Ergonomics & Navigation Suite (`clinicohangaroa.eloisa.cl/main`):
 *  - Snippets / `/macro` bar + 1-click "💊 Fármacos activos" inside Anamnesis & Indicaciones
 *  - Smart `Ctrl/Cmd + S` to trigger Guardar/Agregar on the topmost open Eloísa drawer
 *  - `Ctrl/Cmd + K` Quick Navigation Command Palette across Eloísa encounter sections & tools
 *  - Non-blocking Pre-Close Readiness Strip (`Anamnesis · Dx · Actividad · Rx · OA`)
 *  - "Pacientes citados" ergonomics: React-safe state coloring, live day summary, instant filter bar,
 *    and 1-click "📋 Copiar RUN" button inside the patient info banner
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

  function createEloisaUxController({
    contracts,
    bridge,
    domHelper,
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    storage = typeof window !== "undefined" ? window.localStorage : null,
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
      findOpenAttentionDrawers,
      findOpenDrawerByHeader,
      readLocalPrefs,
      writeLocalPrefs,
      copyTextSafe,
    } = domHelper;

    // =========================================================================
    // FLOATING MICRO-TOAST (non-intrusive feedback inside Eloísa)
    // =========================================================================

    let toastEl = null;
    let toastTimer = null;

    function showToast(msg) {
      if (!doc || !doc.body || !msg) return;
      if (!toastEl || !toastEl.parentNode) {
        toastEl = makeEl(doc, "div", {
          id: "eapUxToast",
          className: "eap-ux-toast eap-rc-hidden",
          role: "status",
          "aria-live": "polite",
        });
        doc.body.appendChild(toastEl);
      }
      toastEl.textContent = String(msg);
      toastEl.classList.remove("eap-rc-hidden");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        if (toastEl) toastEl.classList.add("eap-rc-hidden");
      }, cfg.toastMs);
    }

    // =========================================================================
    // 1. SNIPPETS / MACROS + 1-CLIC "💊 FÁRMACOS ACTIVOS" EN ANAMNESIS E INDICACIONES
    // =========================================================================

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

    function normalizeTrigger(raw) {
      const clean = normalizeText(raw).replace(/[^a-z0-9_-]/g, "");
      return clean ? `/${clean}` : "";
    }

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
      writeLocalPrefs(storage, SNIPPETS_STORAGE_KEY, clean);
      return clean;
    }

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

    function bindSlashMacroExpansion(textarea) {
      if (!textarea || textarea.dataset?.eapMacroBound === "1") return;
      textarea.dataset.eapMacroBound = "1";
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

    function renderSnippetBar(barEl, textarea, kind) {
      if (!barEl || !doc) return;
      const snippets = loadSnippets();
      const editorOpen = barEl.dataset?.eapEditorOpen === "1";

      const medsBtn = makeEl(doc, "button", {
        className: "eap-acc-chip is-meds",
        type: "button",
        dataset: { eapUxAction: "insert-meds" },
        title: "Insertar esquema breve de fármacos activos del paciente (o escribe /meds )",
        text: "💊 Fármacos activos",
        onClick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          handleInsertActiveMeds(textarea, medsBtn);
        },
      });

      const snippetBtns = snippets.map((sn) =>
        makeEl(doc, "button", {
          className: "eap-acc-chip is-soft",
          type: "button",
          dataset: { eapUxSnippet: sn.trigger || sn.id },
          title: `${sn.trigger ? `${sn.trigger} · ` : ""}${sn.text.slice(0, 90)}`,
          text: sn.label,
          onClick: (e) => {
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
        onClick: (e) => {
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
        const labelInput = makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-mini-input",
          type: "text",
          placeholder: "Nombre (ej: Resp. alta)",
          dataset: { eapUxNew: "label" },
        });
        const trigInput = makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-mini-input",
          type: "text",
          placeholder: "/comando (ej: /alta)",
          dataset: { eapUxNew: "trigger" },
        });
        const textInput = makeEl(doc, "textarea", {
          className: "eap-rc-input eap-ux-mini-ta",
          rows: "2",
          placeholder: "Texto de la plantilla (sin datos de pacientes)…",
          dataset: { eapUxNew: "text" },
        });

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
              onClick: (e) => {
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
                onClick: (e) => {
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
        const parent = textarea.parentNode;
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
      const host =
        (closeBtn && closeBtn.parentNode) ||
        doc.querySelector(".header-underlined") ||
        null;
      if (!host) return false;

      let strip = /** @type {HTMLElement|null} */ (existing);
      if (!strip || strip.parentNode !== host) {
        if (strip) strip.remove();
        strip = makeEl(doc, "div", {
          className: "eap-ux-preclose",
          dataset: { eapPreclose: "1" },
          title: "Semáforo pre-cierre (clic para ir a cada sección)",
        });
        if (closeBtn && typeof host.insertBefore === "function") {
          host.insertBefore(strip, closeBtn);
        } else {
          host.appendChild(strip);
        }
      }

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
            onClick: (e) => {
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
    // 3. ATAJOS DE TECLADO NATIVOS (`Ctrl/Cmd + S` y `Ctrl/Cmd + K` PALETA RÁPIDA)
    // =========================================================================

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
    let paletteOverlay = null;
    let paletteOpen = false;
    let paletteQuery = "";
    let paletteIdx = 0;

    function buildPaletteCommands() {
      const cmds = [];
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
          run: () => handleInsertActiveMeds(historiaTa, null),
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
      paletteOverlay = makeEl(doc, "div", {
        id: "eapQuickNavOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Navegación rápida en Eloísa",
        onClick: (e) => {
          if (e.target === paletteOverlay) closeQuickNav();
        },
      });
      doc.body.appendChild(paletteOverlay);
      return paletteOverlay;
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

    let paletteInputEl = null;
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
        paletteInputEl = makeEl(doc, "input", {
          className: "eap-rc-input eap-ux-palette-input",
          type: "search",
          placeholder: "Ir a sección o acción en Eloísa… (↑↓ Enter · Esc)",
          dataset: { eapNavInput: "1" },
          value: paletteQuery,
          onInput: (e) => {
            paletteQuery = e.target.value;
            paletteIdx = 0;
            renderPaletteList();
          },
          onKeydown: (e) => {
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
        });
        paletteInputEl.value = paletteQuery;

        paletteListEl = makeEl(doc, "div", { className: "eap-ux-palette-list" });
        const modal = makeEl(doc, "div", { className: "eap-rc-modal eap-ux-palette-modal" }, [
          makeEl(doc, "div", { className: "eap-ux-palette-head" }, [paletteInputEl]),
          paletteListEl,
        ]);
        paletteOverlay.replaceChildren(modal);
        if (typeof paletteInputEl.focus === "function") {
          paletteInputEl.focus();
        }
      }

      renderPaletteList();
    }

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

    // =========================================================================
    // 4. TIER 3: ERGONOMÍA DE "PACIENTES CITADOS" + COPIAR RUN 1-CLIC
    //    (100 % React-safe: solo clases CSS en <tr>/<td>, nunca muta nodos texto)
    // =========================================================================

    const STATUS_CLASSES = [
      "eap-ag-st-agendado",
      "eap-ag-st-espera",
      "eap-ag-st-iniciado",
      "eap-ag-st-completado",
      "eap-ag-st-inasistente",
      "eap-ag-st-pendiente",
      "eap-ag-st-cancelado",
    ];

    let agendaFilterQuery = "";
    let agendaFilterState = "all"; // "all" | "pending" | "iniciado" | "completado" | "inasistente"
    let agendaBarEl = null;
    let agendaSearchInputEl = null;
    let agendaSummaryEl = null;
    let agendaChipsEl = null;
    let lastAgendaSig = "";

    function findPacientesCitadosTable() {
      if (!doc) return null;
      const tables = doc.querySelectorAll("table");
      for (let t = 0; t < Math.min(tables.length, 12); t += 1) {
        const table = tables[t];
        if (!isVisibleElement(table)) continue;
        const headerCells = table.querySelectorAll("thead th, thead td");
        const rowCells =
          headerCells.length > 0
            ? headerCells
            : table.querySelector("tr")?.querySelectorAll("th, td") || [];
        if (rowCells.length < 3) continue;

        /** @type {{ hora?: number, estado?: number, nombre?: number, razon?: number, tipoAtencion?: number }} */
        const colMap = {};
        for (let c = 0; c < rowCells.length; c += 1) {
          const h = normalizeText(rowCells[c].textContent || "");
          if (h.includes("hora cita")) colMap.hora = c;
          else if (h === "estado") colMap.estado = c;
          else if (h === "nombre") colMap.nombre = c;
          else if (h.includes("razon")) colMap.razon = c;
          else if (h.includes("tipo de atencion") || h.includes("tipo atencion")) colMap.tipoAtencion = c;
        }
        if (colMap.hora != null && colMap.estado != null && colMap.nombre != null) {
          return { table, colMap };
        }
      }
      return null;
    }

    function ensureAgendaBar(table) {
      if (!doc || !table) return null;
      const anchor =
        (table.parentNode &&
          table.parentNode.classList?.contains("table-responsive") &&
          table.parentNode.parentNode)
          ? table.parentNode
          : table;
      const host = anchor.parentNode;
      if (!host) return null;

      if (agendaBarEl && agendaBarEl.parentNode === host) {
        return agendaBarEl;
      }

      const stale = doc.querySelector('[data-eap-agenda-bar="1"]');
      if (stale) stale.remove();

      agendaSummaryEl = makeEl(doc, "div", {
        className: "eap-ag-summary",
        dataset: { eapAgSummary: "1" },
      });

      agendaChipsEl = makeEl(doc, "div", {
        className: "eap-ag-chips",
        dataset: { eapAgChips: "1" },
      });

      agendaSearchInputEl = makeEl(doc, "input", {
        className: "eap-rc-input eap-ag-search",
        type: "search",
        placeholder: "Filtrar citados por nombre, estado o tipo…",
        "aria-label": "Filtrar pacientes citados",
        dataset: { eapAgSearch: "1" },
        value: agendaFilterQuery,
        onInput: (e) => {
          agendaFilterQuery = String(e.target.value || "");
          syncAgendaErgonomics();
        },
        onKeydown: (e) => {
          if (e.key === "Escape" && agendaFilterQuery) {
            e.preventDefault();
            agendaFilterQuery = "";
            agendaSearchInputEl.value = "";
            syncAgendaErgonomics();
          }
        },
      });
      agendaSearchInputEl.value = agendaFilterQuery;

      agendaBarEl = makeEl(
        doc,
        "div",
        {
          className: "eap-ag-bar",
          dataset: { eapAgendaBar: "1" },
        },
        [
          makeEl(doc, "div", { className: "eap-ag-row-top" }, [
            agendaSummaryEl,
            agendaSearchInputEl,
          ]),
          agendaChipsEl,
        ]
      );

      if (typeof host.insertBefore === "function") {
        host.insertBefore(agendaBarEl, anchor);
      } else {
        host.appendChild(agendaBarEl);
      }
      lastAgendaSig = "";
      return agendaBarEl;
    }

    function matchesAgendaFilter(statusKey, searchableText) {
      if (agendaFilterState === "pending") {
        if (
          statusKey !== "agendado" &&
          statusKey !== "espera" &&
          statusKey !== "iniciado" &&
          statusKey !== "pendiente"
        ) {
          return false;
        }
      } else if (agendaFilterState !== "all" && statusKey !== agendaFilterState) {
        return false;
      }

      const q = normalizeText(agendaFilterQuery);
      if (!q) return true;
      const tokens = q.split(" ").filter(Boolean);
      return tokens.every((tok) => searchableText.includes(tok));
    }

    function syncAgendaErgonomics() {
      if (!doc) return null;
      const found = findPacientesCitadosTable();
      if (!found) {
        if (agendaBarEl) {
          agendaBarEl.remove();
          agendaBarEl = null;
          agendaSearchInputEl = null;
          agendaSummaryEl = null;
          agendaChipsEl = null;
          lastAgendaSig = "";
          agendaFilterQuery = "";
          agendaFilterState = "all";
        }
        return null;
      }

      const { table, colMap } = found;
      ensureAgendaBar(table);

      const bodyRows = table.querySelectorAll("tbody tr");
      const rows = bodyRows.length > 0 ? bodyRows : table.querySelectorAll("tr");

      const counts = {
        total: 0,
        shown: 0,
        iniciado: 0,
        agendado: 0,
        espera: 0,
        completado: 0,
        inasistente: 0,
        pendiente: 0,
        cancelado: 0,
      };

      for (let r = 0; r < rows.length; r += 1) {
        const tr = rows[r];
        const tds = tr.querySelectorAll("td");
        if (tds.length < 3) continue;

        const hora = String(tds[colMap.hora]?.textContent || "").trim();
        const estadoRaw = String(tds[colMap.estado]?.textContent || "").trim();
        const nombre = String(tds[colMap.nombre]?.textContent || "").trim();
        const statusTd = tds[colMap.estado];

        // Empty filler rows in Eloísa's agenda table: ensure untouched and visible
        if (!nombre || !/^\d{1,2}:\d{2}/.test(hora)) {
          tr.classList?.remove("eap-ag-row-hidden");
          if (statusTd?.classList) {
            statusTd.classList.remove("eap-ag-status-cell", ...STATUS_CLASSES);
          }
          continue;
        }

        const classified =
          typeof contracts.classifyAppointmentStatus === "function"
            ? contracts.classifyAppointmentStatus({ estadoCita: estadoRaw })
            : { key: "agendado", label: estadoRaw || "Agendado" };
        const statusKey = classified.key || "agendado";

        counts.total += 1;
        if (statusKey in counts) counts[statusKey] += 1;

        // Strictly CSS-only styling on React-owned <td> (zero text-node mutation)
        if (statusTd?.classList) {
          const targetClass = `eap-ag-st-${statusKey}`;
          for (const cls of STATUS_CLASSES) {
            if (cls !== targetClass) statusTd.classList.remove(cls);
          }
          statusTd.classList.add("eap-ag-status-cell", targetClass);
        }

        const razon = colMap.razon != null ? String(tds[colMap.razon]?.textContent || "") : "";
        const tipoAt =
          colMap.tipoAtencion != null ? String(tds[colMap.tipoAtencion]?.textContent || "") : "";
        const searchable = normalizeText(`${hora} ${estadoRaw} ${nombre} ${razon} ${tipoAt}`);

        const visible = matchesAgendaFilter(statusKey, searchable);
        tr.classList?.toggle("eap-ag-row-hidden", !visible);
        if (visible) counts.shown += 1;
      }

      const toAttend = counts.iniciado + counts.agendado + counts.espera + counts.pendiente;
      const sig = `${counts.total}|${counts.shown}|${counts.completado}|${counts.iniciado}|${toAttend}|${counts.inasistente}|${agendaFilterState}|${agendaFilterQuery}`;

      if (sig !== lastAgendaSig && agendaSummaryEl && agendaChipsEl) {
        lastAgendaSig = sig;

        const summaryNodes = [
          makeEl(doc, "span", {
            className: "eap-ag-stat is-total",
            text: `Citados: ${counts.total}`,
          }),
          makeEl(doc, "span", {
            className: "eap-ag-stat is-done",
            text: `✓ ${counts.completado} completados`,
          }),
          makeEl(doc, "span", {
            className: "eap-ag-stat is-open",
            text: `🔓 ${counts.iniciado} iniciados`,
          }),
          makeEl(doc, "span", {
            className: "eap-ag-stat is-pending",
            text: `⏳ ${counts.agendado + counts.espera + counts.pendiente} por iniciar`,
          }),
        ];
        if (counts.inasistente > 0) {
          summaryNodes.push(
            makeEl(doc, "span", {
              className: "eap-ag-stat is-noshow",
              text: `✕ ${counts.inasistente} inasistentes`,
            })
          );
        }
        if (agendaFilterState !== "all" || agendaFilterQuery.trim()) {
          summaryNodes.push(
            makeEl(doc, "span", {
              className: "eap-ag-stat is-filtered",
              text: `Mostrando ${counts.shown}/${counts.total}`,
            })
          );
        }
        agendaSummaryEl.replaceChildren(...summaryNodes);

        const filterDefs = [
          { key: "all", label: `Todos (${counts.total})`, show: true },
          { key: "pending", label: `Por atender (${toAttend})`, show: true },
          {
            key: "iniciado",
            label: `Iniciados (${counts.iniciado})`,
            show: counts.iniciado > 0 || agendaFilterState === "iniciado",
          },
          { key: "completado", label: `Completados (${counts.completado})`, show: true },
          {
            key: "inasistente",
            label: `Inasistentes (${counts.inasistente})`,
            show: counts.inasistente > 0 || agendaFilterState === "inasistente",
          },
        ];

        agendaChipsEl.replaceChildren(
          ...filterDefs
            .filter((f) => f.show)
            .map((f) =>
              makeEl(doc, "button", {
                className: `eap-ag-chip${agendaFilterState === f.key ? " is-active" : ""}`,
                type: "button",
                dataset: { eapAgFilter: f.key },
                text: f.label,
                onClick: (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  agendaFilterState = f.key;
                  syncAgendaErgonomics();
                },
              })
            )
        );
      }

      return counts;
    }

    function syncCopyRunButton() {
      if (!doc) return null;
      const alerts = doc.querySelectorAll(".alert, .alert-info, [role='alert'], .card-body > div");
      let matchedBanner = null;
      let cleanRun = "";

      for (let i = 0; i < Math.min(alerts.length, 20); i += 1) {
        const el = /** @type {HTMLElement} */ (alerts[i]);
        if (!isVisibleElement(el)) continue;
        // Skip our own containers
        if (el.dataset?.eapAgendaBar === "1" || el.dataset?.eapPreclose === "1") continue;
        const txt = String(el.textContent || "").trim();
        if (!txt || txt.length > 320) continue;
        const m = txt.match(/su\s+run\s+es\s+([0-9.\-kK]{7,13})/i);
        if (m && m[1]) {
          matchedBanner = el;
          cleanRun = m[1].replace(/[^0-9kK]/g, "").toUpperCase();
          break;
        }
      }

      const existing = /** @type {HTMLButtonElement|null} */ (
        doc.querySelector('[data-eap-ag-copy-run="1"]')
      );

      if (!matchedBanner || !cleanRun) {
        if (existing) existing.remove();
        return null;
      }

      if (existing && existing.parentNode === matchedBanner) {
        existing.dataset.runValue = cleanRun;
        return cleanRun;
      }

      if (existing) existing.remove();

      const btn = makeEl(doc, "button", {
        className: "eap-ag-copy-run-btn",
        type: "button",
        dataset: { eapAgCopyRun: "1", runValue: cleanRun },
        title: "Copiar RUN sin puntos ni guion (RUTCONDV)",
        text: "📋 Copiar RUN",
        onClick: async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const currentRun = btn.dataset.runValue || cleanRun;
          if (!currentRun) return;
          const ok = await copyTextSafe(currentRun, win, doc);
          if (ok) {
            btn.textContent = "✓ RUN copiado";
            showToast(`✓ RUN copiado (${currentRun})`);
            setTimeout(() => {
              if (btn) btn.textContent = "📋 Copiar RUN";
            }, 1400);
          } else {
            showToast("No se pudo copiar el RUN al portapapeles.");
          }
        },
      });
      matchedBanner.appendChild(btn);
      return cleanRun;
    }

    // =========================================================================
    // LIFECYCLE
    // =========================================================================

    function syncAll() {
      syncSnippetBars();
      syncPreCloseIndicator();
      syncAgendaErgonomics();
      syncCopyRunButton();
    }

    let observer = null;
    let syncTimer = null;

    function start() {
      if (!doc) return;
      syncAll();
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("keydown", onGlobalKeydown);
      }
      const ObserverCtor = win?.MutationObserver || globalThis.MutationObserver;
      if (typeof ObserverCtor === "function" && doc.body) {
        observer = new ObserverCtor(() => {
          if (syncTimer) clearTimeout(syncTimer);
          syncTimer = setTimeout(syncAll, cfg.observerDebounceMs);
        });
        observer.observe(doc.body, { childList: true, subtree: true });
      }
    }

    function stop() {
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (doc && typeof doc.removeEventListener === "function") {
        doc.removeEventListener("keydown", onGlobalKeydown);
      }
      closeQuickNav();
    }

    return {
      start,
      stop,
      syncAll,
      syncSnippetBars,
      syncPreCloseIndicator,
      syncAgendaErgonomics,
      syncCopyRunButton,
      triggerTopDrawerSave,
      openQuickNav,
      closeQuickNav,
      isQuickNavOpen: () => paletteOpen,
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
    root.__ELOISA_UX_CONTROLLER__ = ctrl;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
