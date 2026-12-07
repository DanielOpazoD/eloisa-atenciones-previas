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

  function createRecipeCopierController({
    contracts,
    bridge,
    domHelper = root.EloisaInPageDom ||
      (typeof require === "function" ? require("./dom.js") : null),
    formDriverModule = root.EloisaRecipeFormDriver ||
      (typeof require === "function" ? require("./recipe-form-driver.js") : null),
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const { ACTIONS } = contracts;
    const { normalizeText, makeEl, sleep, registerDomSync } = domHelper;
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
    /** @type {any[] | null} */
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
      const createdOverlay = makeEl(doc, "div", {
        id: "eapRecipeCopyOverlay",
        className: "eap-rc-overlay eap-rc-hidden",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Copiar fármacos de recetas previas",
        onClick: (e) => {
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

    function buildModalHeader() {
      const subParts = [patientName, patientRutRaw ? `RUN ${patientRutRaw}` : ""].filter(Boolean);
      return makeEl(doc, "div", { className: "eap-rc-header" }, [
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
            title: "Volver a la receta (Esc)",
            text: "← Volver",
            dataset: { eapRc: "close" },
            onClick: () => closeModal(),
          }),
        ]),
      ]);
    }

    function buildModalControls() {
      if (loading || (recipes.length === 0 && allDrugs.length === 0)) return null;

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

      return makeEl(doc, "div", { className: "eap-rc-controls" }, [
        makeEl(doc, "div", { className: "eap-rc-row" }, [
          makeEl(doc, "label", { className: "eap-rc-field" }, [
            makeEl(doc, "span", { className: "eap-rc-label", text: "Receta de origen" }),
            recipeSelect,
          ]),
        ]),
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
        ]),
      ]);
    }

    function buildDrugRow(drug) {
      const key = drugKey(drug);
      const alreadyIn = isAlreadyInOpenRecipe(drug);
      const isChecked = selectedKeys.has(key);
      const isVariable = Number(drug.idTipoPrescripcion || 0) === 1;

      const badges = [];
      if (selectedSource === "__all__") {
        const srcLabel = [drug.sourceTipoLabel, drug.sourceFechaDisplay].filter(Boolean).join(" · ");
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

      return makeEl(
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
    }

    function buildModalBody(filteredDrugs) {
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
          bodyNodes.push(buildDrugRow(drug));
        }
      }

      return makeEl(doc, "div", { className: "eap-rc-body" }, bodyNodes);
    }

    function buildModalFooter({ needsRecipeType, recipeTypeOpts, selectedInSource }) {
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

      const footerButtons = running
        ? [
            makeEl(doc, "button", {
              className: "eap-rc-btn danger",
              type: "button",
              dataset: { eapRc: "cancelRun" },
              text: "Detener",
              onClick: () => {
                cancelRequested = true;
              },
            }),
          ]
        : [
            makeEl(doc, "button", {
              className: "eap-rc-btn",
              type: "button",
              dataset: { eapRc: "cancel" },
              text: runResults ? "Listo — volver a la receta" : "← Volver",
              onClick: () => closeModal(),
            }),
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
            }),
          ];

      footerRows.push(
        makeEl(doc, "div", { className: "eap-rc-footer-actions" }, [
          makeEl(doc, "span", {
            className: "eap-rc-footer-hint",
            text: "Carga cada fármaco usando el formulario oficial de Eloísa sin guardar la receta automáticamente.",
          }),
          makeEl(doc, "div", { className: "eap-rc-footer-btns" }, footerButtons),
        ])
      );

      return makeEl(doc, "div", { className: "eap-rc-footer" }, footerRows);
    }

    function renderModal() {
      if (!isModalOpen || !overlayEl || !doc) return;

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

      const modal = makeEl(doc, "div", { className: "eap-rc-modal" }, [
        buildModalHeader(),
        buildModalControls(),
        buildModalBody(filteredDrugs),
        buildModalFooter({ needsRecipeType, recipeTypeOpts, selectedInSource }),
      ]);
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

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;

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
