/**
 * Pure stateless DOM builder for the in-page Previous-Diagnosis Copier modal
 * (`clinicohangaroa.eloisa.cl/main`).
 *
 * Strictly XSS-safe (`document.createElement` + `textContent` via `domHelper.makeEl`).
 * Loaded immediately before `inpage/diagnosis-copier.js` and via CommonJS fallback in Node tests.
 */
((root) => {
  /**
   * @typedef {{ key: string, code: string, clasificacion: string, descripcion: string, label: string, estadoId: number, estadoLabel: string, esAuge?: boolean, esENO?: boolean, fechaRaw?: string, fechaDisplay?: string, fechaTs?: number, doctorName?: string, count: number }} DxViewItem
   * @typedef {{ status: string, dx: DxViewItem, reason?: string }} DxViewRunOutcome
   * @typedef {(doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement} MakeElFn
   *
   * @param {{
   *   doc: Document,
   *   makeEl: MakeElFn,
   *   state: {
   *     loading: boolean,
   *     running: boolean,
   *     error: string,
   *     manualRut: string,
   *     patientName: string,
   *     patientRut: string,
   *     dxList: DxViewItem[],
   *     filtered: DxViewItem[],
   *     search: string,
   *     incidence: string,
   *     stateOverride: string,
   *     selectedKeys: Set<string>,
   *     runSummary: DxViewRunOutcome[] | null,
   *   },
   *   helpers: {
   *     isDxAlreadyInEncounter: (dx: DxViewItem) => boolean,
   *   },
   *   actions: {
   *     onRefresh: () => void,
   *     onClose: () => void,
   *     onSearchFocus: () => void,
   *     onSearchBlur: () => void,
   *     onSearchInput: (value: string) => void,
   *     onSelectAll: () => void,
   *     onSelectNone: () => void,
   *     onManualRutInput: (value: string) => void,
   *     onManualRutSearch: () => void,
   *     onToggleDx: (key: string, checked: boolean) => void,
   *     onIncidenceChange: (value: string) => void,
   *     onStateOverrideChange: (value: string) => void,
   *     onConfirmCopy: () => void,
   *   },
   * }} opts
   */
  function buildDiagnosisCopierModal({ doc, makeEl, state, helpers, actions }) {
    const selectedCount = state.dxList.filter((d) => state.selectedKeys.has(d.key)).length;
    const subParts = [state.patientName, state.patientRut ? `RUN ${state.patientRut}` : ""].filter(
      Boolean
    );

    const header = makeEl(doc, "div", { className: "eap-rc-header" }, [
      makeEl(doc, "div", { className: "eap-rc-header-main" }, [
        makeEl(doc, "div", {
          className: "eap-rc-title",
          text: "📋 Copiar diagnósticos previos",
        }),
        makeEl(doc, "div", {
          className: "eap-rc-subtitle",
          text: subParts.length
            ? subParts.join(" · ")
            : "Selecciona diagnósticos previos para cargarlos en esta atención",
        }),
      ]),
      makeEl(doc, "div", { className: "eap-rc-header-actions" }, [
        makeEl(doc, "button", {
          className: "eap-rc-icon-btn",
          type: "button",
          disabled: state.loading || state.running,
          text: "↻",
          title: "Actualizar diagnósticos previos",
          onClick: () => actions.onRefresh(),
        }),
        makeEl(doc, "button", {
          className: "eap-rc-icon-btn",
          type: "button",
          disabled: state.running,
          text: "← Volver",
          title: "Volver al formulario (Esc)",
          onClick: () => actions.onClose(),
        }),
      ]),
    ]);

    const searchInput = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
      className: "eap-rc-input",
      type: "search",
      placeholder: "Filtrar por código CIE-10 o diagnóstico…",
      disabled: state.running,
      dataset: { eapDx: "search" },
      value: state.search,
      onFocus: () => actions.onSearchFocus(),
      onBlur: () => actions.onSearchBlur(),
      onInput: (/** @type {Event} */ e) => {
        actions.onSearchInput(/** @type {HTMLInputElement} */ (e.target).value);
      },
    }));
    searchInput.value = state.search;

    const controls =
      !state.loading && state.dxList.length > 0
        ? makeEl(doc, "div", { className: "eap-rc-controls" }, [
            makeEl(doc, "div", { className: "eap-rc-toolbar" }, [
              makeEl(doc, "div", { className: "eap-rc-search-wrap" }, [searchInput]),
              makeEl(doc, "button", {
                className: "eap-rc-btn",
                type: "button",
                disabled: state.running,
                dataset: { eapDx: "selectAll" },
                text: "✓ Todos",
                onClick: () => actions.onSelectAll(),
              }),
              makeEl(doc, "button", {
                className: "eap-rc-btn",
                type: "button",
                disabled: state.running,
                dataset: { eapDx: "selectNone" },
                text: "Ninguno",
                onClick: () => actions.onSelectNone(),
              }),
            ]),
          ])
        : null;

    const bodyNodes = [];
    if (state.loading) {
      bodyNodes.push(
        makeEl(doc, "div", {
          className: "eap-rc-status info",
          text: "Cargando historial de diagnósticos previos del paciente…",
        })
      );
    }

    if (state.error) {
      const rutInput = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
        className: "eap-rc-input",
        type: "text",
        placeholder: "Ej: 12.345.678-9",
        value: state.manualRut,
        onInput: (/** @type {Event} */ e) => {
          actions.onManualRutInput(/** @type {HTMLInputElement} */ (e.target).value);
        },
      }));
      rutInput.value = state.manualRut;
      bodyNodes.push(
        makeEl(doc, "div", { className: "eap-rc-status error" }, [
          makeEl(doc, "div", { text: state.error }),
          makeEl(doc, "div", { className: "eap-rc-rut-row", style: "margin-top:8px" }, [
            rutInput,
            makeEl(doc, "button", {
              className: "eap-rc-btn",
              type: "button",
              text: "Buscar por RUN",
              onClick: () => actions.onManualRutSearch(),
            }),
          ]),
        ])
      );
    }

    if (state.runSummary && state.runSummary.length > 0) {
      const okItems = state.runSummary.filter((r) => r.status === "added" || r.status === "filled");
      const skipItems = state.runSummary.filter((r) => r.status !== "added" && r.status !== "filled");
      const tone = skipItems.length === 0 ? "ok" : okItems.length > 0 ? "warn" : "error";
      bodyNodes.push(
        makeEl(doc, "div", { className: `eap-rc-status ${tone}`, dataset: { eapDx: "summary" } }, [
          makeEl(doc, "div", {
            text: `✓ ${okItems.length} diagnóstico(s) cargado(s)${skipItems.length ? ` · ${skipItems.length} con revisión pendiente` : ""}.`,
          }),
          skipItems.length > 0 &&
            makeEl(
              doc,
              "ul",
              { className: "eap-rc-result-list" },
              skipItems.map((s) =>
                makeEl(doc, "li", { text: `${s.dx.label}: ${s.reason}` })
              )
            ),
        ])
      );
    }

    if (!state.loading && !state.error && state.filtered.length === 0) {
      bodyNodes.push(
        makeEl(doc, "div", {
          className: "eap-rc-status info",
          text:
            state.dxList.length === 0
              ? "No se encontraron diagnósticos previos en los últimos 24 meses."
              : "Sin diagnósticos que coincidan con el filtro.",
        })
      );
    }

    if (!state.loading && state.filtered.length > 0) {
      for (const dx of state.filtered) {
        const already = helpers.isDxAlreadyInEncounter(dx);
        const checked = state.selectedKeys.has(dx.key);
        const badges = [];
        if (dx.code) {
          badges.push(makeEl(doc, "span", { className: "eap-rc-badge blue", text: dx.code }));
        }
        badges.push(
          makeEl(doc, "span", {
            className: `eap-rc-badge ${dx.estadoId === 2 ? "teal" : "amber"}`,
            text: dx.estadoLabel,
          })
        );
        if (dx.esAuge) {
          badges.push(makeEl(doc, "span", { className: "eap-rc-badge red", text: "GES" }));
        }
        if (already) {
          badges.push(makeEl(doc, "span", { className: "eap-rc-badge amber", text: "Ya en atención" }));
        }

        const cb = makeEl(doc, "input", {
          className: "eap-rc-checkbox",
          type: "checkbox",
          checked,
          disabled: state.running,
          dataset: { eapDxKey: dx.key },
          onChange: (/** @type {Event} */ e) => {
            actions.onToggleDx(dx.key, /** @type {HTMLInputElement} */ (e.target).checked);
          },
        });

        const subMeta = [
          dx.fechaDisplay ? `Último: ${dx.fechaDisplay}` : "",
          dx.count > 1 ? `${dx.count} registros` : "",
          dx.doctorName,
        ]
          .filter(Boolean)
          .join(" · ");

        bodyNodes.push(
          makeEl(
            doc,
            "label",
            {
              className: [
                "eap-rc-item",
                checked ? "is-selected" : "",
                already ? "is-muted" : "",
              ]
                .filter(Boolean)
                .join(" "),
            },
            [
              cb,
              makeEl(doc, "div", { className: "eap-rc-item-main" }, [
                makeEl(doc, "div", { className: "eap-rc-item-top" }, [
                  makeEl(doc, "span", { className: "eap-rc-drug-name", text: dx.label }),
                  makeEl(doc, "span", { className: "eap-rc-badges" }, badges),
                ]),
                subMeta && makeEl(doc, "div", { className: "eap-rc-posology", text: subMeta }),
              ]),
            ]
          )
        );
      }
    }

    const incSelect = /** @type {HTMLSelectElement} */ (makeEl(
      doc,
      "select",
      {
        className: "eap-rc-select",
        disabled: state.running,
        dataset: { eapDx: "incidence" },
        onChange: (/** @type {Event} */ e) => {
          actions.onIncidenceChange(/** @type {HTMLSelectElement} */ (e.target).value);
        },
      },
      [
        makeEl(doc, "option", { value: "2", text: "Repetida (recomendado)", selected: state.incidence === "2" || undefined }),
        makeEl(doc, "option", { value: "1", text: "Nueva", selected: state.incidence === "1" || undefined }),
      ]
    ));
    incSelect.value = state.incidence;

    const stateSelect = /** @type {HTMLSelectElement} */ (makeEl(
      doc,
      "select",
      {
        className: "eap-rc-select",
        disabled: state.running,
        dataset: { eapDx: "stateOverride" },
        onChange: (/** @type {Event} */ e) => {
          actions.onStateOverrideChange(/** @type {HTMLSelectElement} */ (e.target).value);
        },
      },
      [
        makeEl(doc, "option", { value: "", text: "Mantener estado previo", selected: state.stateOverride === "" || undefined }),
        makeEl(doc, "option", { value: "2", text: "Confirmado para todos", selected: state.stateOverride === "2" || undefined }),
        makeEl(doc, "option", { value: "1", text: "Sospecha para todos", selected: state.stateOverride === "1" || undefined }),
      ]
    ));
    stateSelect.value = state.stateOverride;

    const footer = makeEl(doc, "div", { className: "eap-rc-footer" }, [
      makeEl(doc, "div", { className: "eap-rc-row" }, [
        makeEl(doc, "label", { className: "eap-rc-field" }, [
          makeEl(doc, "span", { className: "eap-rc-label", text: "Incidencia" }),
          incSelect,
        ]),
        makeEl(doc, "label", { className: "eap-rc-field" }, [
          makeEl(doc, "span", { className: "eap-rc-label", text: "Estado" }),
          stateSelect,
        ]),
      ]),
      makeEl(doc, "div", { className: "eap-rc-footer-actions" }, [
        makeEl(doc, "span", {
          className: "eap-rc-footer-hint",
          text:
            selectedCount === 1
              ? "Rellenará el formulario de Eloísa para que revises y confirmes."
              : "Usa el catálogo CIE-10 oficial de Eloísa en cada diagnóstico.",
        }),
        makeEl(doc, "div", { className: "eap-rc-footer-btns" }, [
          makeEl(doc, "button", {
            className: "eap-rc-btn",
            type: "button",
            disabled: state.running,
            text: state.runSummary ? "Listo — volver" : "← Volver",
            onClick: () => actions.onClose(),
          }),
          makeEl(doc, "button", {
            className: "eap-rc-btn primary",
            type: "button",
            disabled: state.loading || state.running || selectedCount === 0,
            dataset: { eapDx: "confirmCopy" },
            text: state.running
              ? "Cargando…"
              : selectedCount > 0
                ? `Cargar ${selectedCount} diagnóstico${selectedCount === 1 ? "" : "s"}`
                : "Selecciona al menos 1 diagnóstico",
            onClick: () => actions.onConfirmCopy(),
          }),
        ]),
      ]),
    ]);

    return makeEl(doc, "div", { className: "eap-rc-modal" }, [
      header,
      controls,
      makeEl(doc, "div", { className: "eap-rc-body" }, bodyNodes),
      footer,
    ]);
  }

  const api = { buildDiagnosisCopierModal };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaDiagnosisCopierView = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
