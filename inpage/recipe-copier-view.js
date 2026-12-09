/**
 * Pure stateless DOM builder for the in-page Previous-Recipe Copier modal
 * (`clinicohangaroa.eloisa.cl/main`).
 *
 * Strictly XSS-safe (`document.createElement` + `textContent` via `domHelper.makeEl`).
 * Loaded right before `inpage/recipe-copier.js` (and fallback-required in Node unit tests).
 */
((root) => {
  /**
   * @typedef {{
   *   id?: number,
   *   idArticulo?: number,
   *   descripcionArticulo: string,
   *   descripcion?: string,
   *   idTipoPrescripcion?: number,
   *   suspendido?: boolean,
   *   sourceTipoLabel?: string,
   *   sourceFechaDisplay?: string,
   *   sourceEsExterna?: boolean,
   *   posologySummary?: string,
   * }} RecipeCopierDrug
   * @typedef {{
   *   idReceta: number | string,
   *   fechaDisplay?: string,
   *   tipoLabel?: string,
   *   activeCount: number,
   *   totalCount: number,
   *   doctorName?: string,
   * }} RecipeCopierSummary
   * @typedef {{ status: string, drug: RecipeCopierDrug, reason?: string }} RecipeCopierRunResult
   * @typedef {(doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement} RecipeCopierMakeEl
   *
   * Builds the complete `.eap-rc-modal` subtree for the Previous-Recipe Copier.
   * @param {{
   *   doc: Document,
   *   makeEl: RecipeCopierMakeEl,
   *   durationOverrides: ReadonlyArray<{ value: string, label: string, duration: number, unitId: number }>,
   *   state: {
   *     loading: boolean,
   *     running: boolean,
   *     errorMsg: string,
   *     manualRutInput: string,
   *     patientName: string,
   *     patientRutRaw: string,
   *     recipes: RecipeCopierSummary[],
   *     allDrugs: RecipeCopierDrug[],
   *     selectedSource: string,
   *     searchFilter: string,
   *     showSuspended: boolean,
   *     durationOverrideValue: string,
   *     selectedRecipeTypeValue: string,
   *     selectedKeys: Set<string>,
   *     progress: { done: number, total: number, currentName: string },
   *     runResults: RecipeCopierRunResult[] | null,
   *     filteredDrugs: RecipeCopierDrug[],
   *     selectedInSource: RecipeCopierDrug[],
   *     needsRecipeType: boolean,
   *     recipeTypeOpts: Array<{ value: string, label: string }>,
   *   },
   *   helpers: {
   *     drugKey: (drug: RecipeCopierDrug) => string,
   *     isAlreadyInOpenRecipe: (drug: RecipeCopierDrug) => boolean,
   *   },
   *   actions: {
   *     onRefresh: () => void,
   *     onClose: () => void,
   *     onSourceChange: (value: string) => void,
   *     onSearchFocus: () => void,
   *     onSearchBlur: () => void,
   *     onSearchInput: (value: string) => void,
   *     onSelectAll: () => void,
   *     onSelectNone: () => void,
   *     onToggleShowSuspended: (checked: boolean) => void,
   *     onToggleDrug: (key: string, checked: boolean) => void,
   *     onManualRutInput: (value: string) => void,
   *     onManualRutSearch: () => void,
   *     onRecipeTypeChange: (value: string) => void,
   *     onDurationOverrideChange: (value: string) => void,
   *     onCancelRun: () => void,
   *     onExecuteCopy: () => void,
   *   },
   * }} opts
   */
  function buildRecipeCopierModal({ doc, makeEl, durationOverrides, state, helpers, actions }) {
    function buildHeader() {
      const subParts = [state.patientName, state.patientRutRaw ? `RUN ${state.patientRutRaw}` : ""].filter(
        Boolean
      );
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
            disabled: state.loading || state.running,
            title: "Actualizar recetas previas",
            text: "↻",
            dataset: { eapRc: "refresh" },
            onClick: actions.onRefresh,
          }),
          makeEl(doc, "button", {
            className: "eap-rc-icon-btn",
            type: "button",
            disabled: state.running,
            title: "Volver a la receta (Esc)",
            text: "← Volver",
            dataset: { eapRc: "close" },
            onClick: actions.onClose,
          }),
        ]),
      ]);
    }

    function buildControls() {
      if (state.loading || (state.recipes.length === 0 && state.allDrugs.length === 0)) return null;

      const activeAllCount = state.allDrugs.filter((d) => !d.suspendido).length;
      const recipeSelect = /** @type {HTMLSelectElement} */ (
        makeEl(
          doc,
          "select",
          {
            className: "eap-rc-select",
            disabled: state.running,
            dataset: { eapRc: "recipeSelect" },
            onChange: (/** @type {Event} */ e) =>
              actions.onSourceChange(/** @type {HTMLSelectElement} */ (e.target).value),
          },
          [
            makeEl(doc, "option", {
              value: "__all__",
              text: `★ Todas las recetas previas (${activeAllCount} fármacos activos únicos)`,
              selected: state.selectedSource === "__all__" || undefined,
            }),
            ...state.recipes.map((rec) => {
              const labelParts = [
                rec.fechaDisplay || "Sin fecha",
                rec.tipoLabel,
                `(${rec.activeCount} activos${rec.totalCount > rec.activeCount ? ` / ${rec.totalCount}` : ""})`,
                rec.doctorName,
              ].filter(Boolean);
              return makeEl(doc, "option", {
                value: String(rec.idReceta),
                text: labelParts.join(" · "),
                selected: String(state.selectedSource) === String(rec.idReceta) || undefined,
              });
            }),
          ]
        )
      );
      recipeSelect.value = state.selectedSource;

      const searchInput = /** @type {HTMLInputElement} */ (
        makeEl(doc, "input", {
          className: "eap-rc-input",
          type: "search",
          placeholder: "Filtrar fármaco o indicación…",
          disabled: state.running,
          dataset: { eapRc: "search" },
          value: state.searchFilter,
          onFocus: actions.onSearchFocus,
          onBlur: actions.onSearchBlur,
          onInput: (/** @type {Event} */ e) =>
            actions.onSearchInput(/** @type {HTMLInputElement} */ (e.target).value),
        })
      );
      searchInput.value = state.searchFilter;

      const suspCheckbox = makeEl(doc, "input", {
        type: "checkbox",
        checked: state.showSuspended,
        disabled: state.running,
        dataset: { eapRc: "showSuspended" },
        onChange: (/** @type {Event} */ e) =>
          actions.onToggleShowSuspended(Boolean(/** @type {HTMLInputElement} */ (e.target).checked)),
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
            disabled: state.running,
            dataset: { eapRc: "selectAll" },
            text: "✓ Todos activos",
            onClick: actions.onSelectAll,
          }),
          makeEl(doc, "button", {
            className: "eap-rc-btn",
            type: "button",
            disabled: state.running,
            dataset: { eapRc: "selectNone" },
            text: "Ninguno",
            onClick: actions.onSelectNone,
          }),
          makeEl(doc, "label", { className: "eap-rc-check-inline" }, [
            suspCheckbox,
            makeEl(doc, "span", { text: "Ver suspendidos" }),
          ]),
        ]),
      ]);
    }

    /** @param {RecipeCopierDrug} drug */
    function buildDrugRow(drug) {
      const key = helpers.drugKey(drug);
      const alreadyIn = helpers.isAlreadyInOpenRecipe(drug);
      const isChecked = state.selectedKeys.has(key);
      const isVariable = Number(drug.idTipoPrescripcion || 0) === 1;

      const badges = [];
      if (state.selectedSource === "__all__") {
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
        disabled: state.running,
        dataset: { eapRcDrug: key },
        onChange: (/** @type {Event} */ e) =>
          actions.onToggleDrug(key, Boolean(/** @type {HTMLInputElement} */ (e.target).checked)),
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

    function buildBody() {
      const bodyNodes = [];

      if (state.loading) {
        bodyNodes.push(
          makeEl(doc, "div", {
            className: "eap-rc-status info",
            text: "Buscando recetas previas y posologías del paciente en Eloísa…",
          })
        );
      }

      if (state.errorMsg) {
        const rutInput = /** @type {HTMLInputElement} */ (
          makeEl(doc, "input", {
            className: "eap-rc-input",
            type: "text",
            placeholder: "Ej: 12.345.678-9",
            dataset: { eapRc: "manualRut" },
            value: state.manualRutInput,
            onInput: (/** @type {Event} */ e) =>
              actions.onManualRutInput(/** @type {HTMLInputElement} */ (e.target).value),
          })
        );
        rutInput.value = state.manualRutInput;

        bodyNodes.push(
          makeEl(doc, "div", { className: "eap-rc-status error", dataset: { eapRc: "error" } }, [
            makeEl(doc, "div", { text: state.errorMsg }),
            makeEl(doc, "div", { className: "eap-rc-rut-row", style: "margin-top:8px" }, [
              rutInput,
              makeEl(doc, "button", {
                className: "eap-rc-btn",
                type: "button",
                dataset: { eapRc: "manualRutSearch" },
                text: "Buscar por RUN",
                onClick: actions.onManualRutSearch,
              }),
            ]),
          ])
        );
      }

      if (state.running) {
        const pct =
          state.progress.total > 0 ? Math.round((state.progress.done / state.progress.total) * 100) : 0;
        const fill = makeEl(doc, "div", { className: "eap-rc-progress-fill" });
        fill.style.width = `${pct}%`;
        bodyNodes.push(
          makeEl(doc, "div", { className: "eap-rc-progress-wrap", dataset: { eapRc: "progress" } }, [
            makeEl(doc, "div", {
              text: `Agregando ${Math.min(state.progress.done + 1, state.progress.total)} de ${state.progress.total}: ${state.progress.currentName}`,
            }),
            makeEl(doc, "div", { className: "eap-rc-progress-track" }, [fill]),
          ])
        );
      }

      if (state.runResults && state.runResults.length > 0) {
        const added = state.runResults.filter((r) => r.status === "added");
        const skipped = state.runResults.filter((r) => r.status !== "added");
        const tone = skipped.length === 0 ? "ok" : added.length > 0 ? "warn" : "error";
        const summaryTitle =
          skipped.length === 0
            ? `✓ ${added.length} de ${state.runResults.length} fármaco(s) cargados en tu receta. Revisa y pulsa «Agregar / Guardar» en Eloísa.`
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

      if (!state.loading && !state.errorMsg && state.filteredDrugs.length === 0) {
        bodyNodes.push(
          makeEl(doc, "div", {
            className: "eap-rc-status info",
            text:
              state.recipes.length === 0
                ? "No se encontraron recetas previas registradas para este paciente en los últimos 18 meses."
                : "No hay fármacos que coincidan con el filtro actual.",
          })
        );
      }

      if (!state.loading && state.filteredDrugs.length > 0) {
        for (const drug of state.filteredDrugs) {
          bodyNodes.push(buildDrugRow(drug));
        }
      }

      return makeEl(doc, "div", { className: "eap-rc-body" }, bodyNodes);
    }

    function buildFooter() {
      const footerRows = [];
      const overrideFields = [];

      if (state.needsRecipeType && state.recipeTypeOpts.length > 0) {
        const typeSel = /** @type {HTMLSelectElement} */ (
          makeEl(
            doc,
            "select",
            {
              className: "eap-rc-select",
              disabled: state.running,
              dataset: { eapRc: "recipeTypeSelect" },
              onChange: (/** @type {Event} */ e) =>
                actions.onRecipeTypeChange(/** @type {HTMLSelectElement} */ (e.target).value),
            },
            state.recipeTypeOpts.map((o) =>
              makeEl(doc, "option", {
                value: o.value,
                text: o.label,
                selected: o.value === state.selectedRecipeTypeValue || undefined,
              })
            )
          )
        );
        typeSel.value = state.selectedRecipeTypeValue;
        overrideFields.push(
          makeEl(doc, "label", { className: "eap-rc-field" }, [
            makeEl(doc, "span", { className: "eap-rc-label", text: "Tipo de receta (destino)" }),
            typeSel,
          ])
        );
      }

      if (!state.loading && state.allDrugs.length > 0) {
        const durSel = /** @type {HTMLSelectElement} */ (
          makeEl(
            doc,
            "select",
            {
              className: "eap-rc-select",
              disabled: state.running,
              dataset: { eapRc: "durationOverride" },
              onChange: (/** @type {Event} */ e) =>
                actions.onDurationOverrideChange(/** @type {HTMLSelectElement} */ (e.target).value),
            },
            durationOverrides.map((d) =>
              makeEl(doc, "option", {
                value: d.value,
                text: d.label,
                selected: d.value === state.durationOverrideValue || undefined,
              })
            )
          )
        );
        durSel.value = state.durationOverrideValue;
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

      const footerButtons = state.running
        ? [
            makeEl(doc, "button", {
              className: "eap-rc-btn danger",
              type: "button",
              dataset: { eapRc: "cancelRun" },
              text: "Detener",
              onClick: actions.onCancelRun,
            }),
          ]
        : [
            makeEl(doc, "button", {
              className: "eap-rc-btn",
              type: "button",
              dataset: { eapRc: "cancel" },
              text: state.runResults ? "Listo — volver a la receta" : "← Volver",
              onClick: actions.onClose,
            }),
            makeEl(doc, "button", {
              className: "eap-rc-btn primary",
              type: "button",
              disabled: state.loading || state.selectedInSource.length === 0,
              dataset: { eapRc: "confirmCopy" },
              text:
                state.selectedInSource.length > 0
                  ? `Copiar ${state.selectedInSource.length} fármaco${state.selectedInSource.length === 1 ? "" : "s"} a esta receta`
                  : "Selecciona al menos 1 fármaco",
              onClick: actions.onExecuteCopy,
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

    return makeEl(doc, "div", { className: "eap-rc-modal" }, [
      buildHeader(),
      buildControls(),
      buildBody(),
      buildFooter(),
    ]);
  }

  const api = { buildRecipeCopierModal };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRecipeCopierView = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
