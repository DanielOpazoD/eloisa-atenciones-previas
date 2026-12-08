/**
 * Pure stateless DOM builders for the SYSLAB Laboratory Results Modal.
 * Owns visual presentation only (header, config drawer, filter pills, order
 * cards, expandable findings table, ultra-compact summary box, longitudinal
 * comparison table); all network state, caching, and focus lifecycle live in
 * `ui/syslab-modal.js`.
 */
import { el, svgIcon } from "./dom.js";
import { buildSyslabPdfMenu } from "./syslab-pdf-menu.js";
import { buildLabTrendsPanel } from "./lab-trends-view.js";
import { buildSyslabConfigDrawer, buildSyslabComparisonPanel } from "./syslab-panels-view.js";
import {
  SYSLAB_DETAILS_MAX_BATCH,
  orderKey,
  prepareOrderFindings,
  parseValidationSignature,
  formatSyslabExamChip,
  formatSyslabOrigin,
  buildSyslabUltraCompactText,
  buildSyslabOrderClipboardText,
} from "../lib/clinical/syslab.js";

/**
 * @typedef {"essential" | "abnormal" | "all"} SyslabFilterMode
 * @typedef {import("./syslab-pdf-menu.js").SyslabPdfBundleMode} SyslabPdfBundleMode
 * @typedef {{
 *   link?: string,
 *   date?: string,
 *   time?: string,
 *   origin?: string,
 *   orderNumber?: string,
 *   folio?: string,
 *   validationSignature?: string,
 *   exams?: string[],
 *   [key: string]: unknown,
 * }} SyslabOrder
 * @typedef {{ findings?: unknown[], [key: string]: unknown }} SyslabDetail
 * @typedef {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   currentPatientName: string,
 *   currentRutDisplay: string,
 *   currentRutBody: string,
 *   loading: boolean,
 *   configExpanded: boolean,
 *   needsConfig: boolean,
 *   needsPermission: boolean,
 *   activeOriginPattern: string,
 *   errorMsg: string,
 *   healthMsg: string,
 *   filterText: string,
 *   detailViewFilter: SyslabFilterMode,
 *   orders: SyslabOrder[],
 *   expandedOrderKeys: Set<string>,
 *   expandedTableKeys: Set<string>,
 *   loadingDetailKeys: Set<string>,
 *   loadingPdfKeys: Set<string>,
 *   loadingQuickCopyKeys: Set<string>,
 *   selectedKeys: Set<string>,
 *   omittedLinks: Set<string>,
 *   detailErrors: Map<string, string>,
 *   detailsCache: { get: (key: string) => SyslabDetail | undefined },
 *   canSendToAnamnesis: boolean,
 *   trendsOpen?: boolean,
 *   trendsLoading?: boolean,
 *   multiCopyLoading?: boolean,
 *   comparisonLoading?: boolean,
 *   [key: string]: unknown,
 * }} SyslabViewState
 * @typedef {{
 *   onClose: () => void,
 *   onRefresh: () => void,
 *   onToggleConfig: () => void,
 *   onGrantPermission: () => void,
 *   onRetry: () => void,
 *   onCopy: (text: string, msg: string) => void,
 *   onSendToAnamnesis: (text: string) => void,
 *   onToggleTable: (key: string) => void,
 *   onOpenTableAbnormal: (key: string) => void,
 *   onDetailFilterChange: (mode: SyslabFilterMode) => void,
 *   onToggleSelect: (order: SyslabOrder) => void,
 *   onQuickCopy: (order: SyslabOrder) => void,
 *   onToggleOrderDetails: (order: SyslabOrder) => void,
 *   onOpenPdf: (order: SyslabOrder) => void,
 *   onOpenPdfBundle?: ((mode: SyslabPdfBundleMode) => void) | null,
 *   onToggleTrends?: () => void,
 *   onCopySelectedParagraphs: () => void,
 *   onOpenComparison: () => void,
 *   onClearSelection: () => void,
 *   onFilterChange: (val: string) => void,
 *   [key: string]: unknown,
 * }} SyslabViewActions
 */

/** @param {SyslabOrder | null | undefined} order */
function formatCompactOrderDateLabel(order) {
  const d = String(order?.date || "").trim();
  const t = String(order?.time || "").trim().slice(0, 5);
  const m = d.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  const shortDate = m ? `${m[1]}/${m[2]}/${m[3].slice(-2)}` : d;
  return [shortDate, t].filter(Boolean).join(" · ") || "Sin fecha";
}

/** @param {string} shortOrigin */
function originBadgeTone(shortOrigin) {
  if (shortOrigin === "Urg") return "badge-amber";
  if (shortOrigin === "Hosp") return "badge-blue";
  if (shortOrigin === "Poli") return "badge-teal";
  return "badge-slate";
}

/**
 * @param {SyslabFilterMode} currentMode
 * @param {{ totalCount: number, essentialCount: number, abnormalCount: number }} counts
 * @param {(mode: SyslabFilterMode) => void} onChange
 */
export function buildSyslabFilterPills(
  currentMode,
  { totalCount, essentialCount, abnormalCount },
  onChange
) {
  /** @param {SyslabFilterMode} mode @param {string} label */
  const makePill = (mode, label) =>
    el("button", {
      className: `syslab-seg-btn${currentMode === mode ? " is-active" : ""}`,
      type: "button",
      dataset: { syslabFilterMode: mode },
      text: label,
      onClick: () => onChange(mode),
    });

  return el("div", { className: "syslab-seg-group", role: "group", "aria-label": "Filtrar resultados" }, [
    makePill("essential", `Esenciales (${essentialCount})`),
    makePill("abnormal", `Alterados (${abnormalCount})`),
    makePill("all", `Todos (${totalCount})`),
  ]);
}

/** @param {SyslabViewState} view @param {SyslabViewActions} actions */
export function buildSyslabHeader(view, actions) {
  const subParts = [
    view.currentPatientName ? view.clinical.formatShortPatientName(view.currentPatientName) : "",
    view.currentRutDisplay || view.currentRutBody,
  ].filter(Boolean);

  return el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { syslabAction: "close" },
      title: "Volver a la vista anterior (Esc)",
      iconText: ["arrowLeft", "Volver"],
      onClick: actions.onClose,
    }),
    el("div", { className: "order-modal-title-wrap" }, [
      el("span", { className: "order-modal-icon" }, [svgIcon("flask", 13)]),
      el("span", { className: "order-modal-title", text: "Laboratorio SYSLAB" }),
      subParts.length > 0 &&
        el("span", {
          className: "order-count-pill phi",
          title: subParts.join(" · "),
          text: subParts.join(" · "),
        }),
    ]),
    el("div", { className: "mmrad-bar-actions" }, [
      el("button", {
        className: "pdf-btn",
        type: "button",
        disabled: view.loading,
        dataset: { syslabAction: "refresh" },
        title: "Actualizar órdenes y renovar enlaces temporales (vigencia 30 min)",
        "aria-label": "Actualizar órdenes SYSLAB",
        icon: "refresh",
        onClick: actions.onRefresh,
      }),
      el("button", {
        className: `pdf-btn${view.configExpanded ? " primary" : ""}`,
        type: "button",
        dataset: { syslabAction: "toggle-config" },
        title: "Configurar puente Mac Mini y token SYSLAB",
        iconText: ["settings", "Config"],
        onClick: actions.onToggleConfig,
      }),
    ]),
  ]);
}

/**
 * @param {SyslabOrder} order
 * @param {string} k
 * @param {SyslabViewState} view
 * @param {SyslabViewActions} actions
 */
function buildOrderFindingsBox(order, k, view, actions) {
  if (!view.expandedOrderKeys.has(k)) return null;

  if (view.loadingDetailKeys.has(k)) {
    return el("div", { className: "syslab-detail-box" }, [
      el("div", { className: "mmrad-inline-loading" }, [
        el("span", { className: "spinner spinner-xs" }),
        el("span", { text: "Leyendo resultados desde SYSLAB…" }),
      ]),
    ]);
  }

  const err = view.detailErrors.get(k);
  if (err) {
    return el("div", { className: "syslab-detail-box inline-error", text: err });
  }

  if (view.omittedLinks.has(k)) {
    return el("div", {
      className: "syslab-detail-box syslab-pending-note",
      dataset: { syslabState: "pending-validation" },
      text: "Informe pendiente de validación en SYSLAB (sin resultados definitivos aún).",
    });
  }

  const detail = view.detailsCache.get(k);
  const prepared = prepareOrderFindings(detail?.findings || []);
  if (!prepared.length) {
    return el("div", {
      className: "syslab-detail-box mmrad-empty-note",
      text: "Esta orden no contiene resultados estructurados disponibles.",
    });
  }

  const compactText = buildSyslabUltraCompactText(order, detail);
  const detailedListText = buildSyslabOrderClipboardText(order, detail);
  const essentialList = prepared.filter((f) => f.essential && !f.suppressed);
  const nonSuppressedList = prepared.filter((f) => !f.suppressed);
  const abnormalList = prepared.filter(
    (f) => !f.suppressed && (f.status === "high" || f.status === "low")
  );
  const hasUrineRatio = prepared.some(
    (f) => f.canonicalAnalysis === "RAC" || f.canonicalAnalysis === "RPC"
  );
  const hasOnlySuppressedUrine =
    !compactText &&
    nonSuppressedList.length === 0 &&
    !hasUrineRatio &&
    prepared.some((f) => f.suppressed && f.specimen === "urine");
  const tableExpanded = (!compactText && !hasOnlySuppressedUrine) || view.expandedTableKeys.has(k);

  const visibleRows =
    view.detailViewFilter === "abnormal"
      ? abnormalList
      : view.detailViewFilter === "essential"
        ? essentialList.length > 0
          ? essentialList
          : nonSuppressedList
        : prepared;

  const summaryCard = compactText
    ? el("div", { className: "syslab-summary-card", dataset: { syslabCompactBox: "1" } }, [
        el("div", { className: "syslab-summary-head" }, [
          el("span", { className: "syslab-summary-label", text: "Párrafo ultra-resumido" }),
          el("div", { className: "syslab-summary-actions" }, [
            el("button", {
              className: "syslab-copy-primary-btn",
              type: "button",
              dataset: { syslabAction: "copy-compact" },
              iconText: ["copy", "Copiar párrafo", 11],
              onClick: () => actions.onCopy(compactText, "Párrafo clínico ultra-resumido copiado"),
            }),
            view.canSendToAnamnesis &&
              el("button", {
                className: "syslab-mini-btn is-accent",
                type: "button",
                dataset: { syslabAction: "send-anamnesis" },
                title: "Llevar este párrafo al editor de Anamnesis abierta en Eloísa",
                iconText: ["edit", "A Anamnesis", 10],
                onClick: () => actions.onSendToAnamnesis(compactText),
              }),
            detailedListText &&
              el("button", {
                className: "syslab-mini-btn",
                type: "button",
                dataset: { syslabAction: "copy-order" },
                title: "Copiar lista completa con rangos de referencia",
                text: "Lista",
                onClick: () => actions.onCopy(detailedListText, "Lista detallada SYSLAB copiada"),
              }),
          ]),
        ]),
        el("p", { className: "syslab-summary-text", text: compactText }),
      ])
    : null;

  const urinePdfHint = hasOnlySuppressedUrine
    ? el("div", {
        className: "syslab-pending-note",
        dataset: { syslabUrinePdfHint: "1" },
        text: "Relación RAC / RPC no viene en el resumen estructurado de SYSLAB — revisa el botón PDF para ver el informe oficial.",
      })
    : null;

  const tableToggleBar =
    compactText || hasOnlySuppressedUrine
      ? el("div", { className: "syslab-table-toggle-bar" }, [
          el("button", {
            className: `syslab-table-toggle-btn${tableExpanded ? " is-open" : ""}`,
            type: "button",
            dataset: { syslabAction: "toggle-table" },
            "aria-expanded": String(tableExpanded),
            text: tableExpanded
              ? "▾ Ocultar tabla de resultados"
              : `▸ Ver tabla de resultados (${essentialList.length || nonSuppressedList.length || prepared.length})`,
            onClick: () => actions.onToggleTable(k),
          }),
          !tableExpanded &&
            abnormalList.length > 0 &&
            el("button", {
              className: "syslab-abnormal-chip",
              type: "button",
              dataset: { syslabAction: "open-table-abnormal" },
              title: "Desplegar únicamente los resultados fuera de rango",
              text: `↑↓ ${abnormalList.length} alterado${abnormalList.length === 1 ? "" : "s"}`,
              onClick: () => actions.onOpenTableAbnormal(k),
            }),
        ])
      : null;

  const tableSectionNodes = [];
  if (tableExpanded) {
    const tableRows = visibleRows.map((f) => {
      const flagText = f.status === "high" ? " ↑" : f.status === "low" ? " ↓" : "";
      const unitOut = f.cleanUnit === "%" ? "%" : f.cleanUnit ? ` ${f.cleanUnit}` : "";
      const valDisplay = `${f.result}${unitOut}${flagText}`.trim();
      const rowTone = f.status === "high" || f.status === "low" ? `is-${f.status}` : "";
      const nameExtra =
        f.specimen === "urine" && !/orina/i.test(f.canonicalAnalysis) ? " (orina)" : "";

      return el("tr", { className: rowTone }, [
        el("td", {
          className: "syslab-col-name",
          text: `${f.canonicalAnalysis}${nameExtra}`,
          title: f.section || undefined,
        }),
        el("td", {
          className: `syslab-col-val${rowTone ? ` ${rowTone}` : ""}`,
          text: valDisplay || "—",
        }),
        el("td", { className: "syslab-col-ref" }, [
          f.qualitative
            ? el("span", { className: "badge badge-slate", text: f.refValue || "Cualit." })
            : f.refValue || "—",
        ]),
      ]);
    });

    tableSectionNodes.push(
      el("div", { className: "syslab-detail-toolbar" }, [
        buildSyslabFilterPills(
          view.detailViewFilter,
          {
            totalCount: prepared.length,
            essentialCount: essentialList.length || nonSuppressedList.length,
            abnormalCount: abnormalList.length,
          },
          actions.onDetailFilterChange
        ),
      ]),
      visibleRows.length === 0
        ? el("div", {
            className: "mmrad-empty-note",
            text:
              view.detailViewFilter === "abnormal"
                ? "Todos los resultados de esta orden están dentro de rango."
                : "Sin parámetros esenciales visibles (usa 'Todos' para ver filas ocultas).",
          })
        : el("table", { className: "syslab-table", dataset: { syslabTable: "1" } }, [
            el("thead", {}, [
              el("tr", {}, [
                el("th", { text: "Parámetro" }),
                el("th", { text: "Resultado" }),
                el("th", { text: "Ref." }),
              ]),
            ]),
            el("tbody", {}, tableRows),
          ])
    );
  }

  return el("div", { className: "syslab-detail-box", dataset: { syslabDetail: "1" } }, [
    summaryCard,
    urinePdfHint,
    tableToggleBar,
    ...tableSectionNodes,
  ]);
}

/** @param {SyslabOrder} order @param {SyslabViewState} view @param {SyslabViewActions} actions */
function buildOrderCard(order, view, actions) {
  const k = orderKey(order);
  const expanded = view.expandedOrderKeys.has(k);
  const pdfBusy = view.loadingPdfKeys.has(k);
  const quickBusy = view.loadingQuickCopyKeys.has(k);
  const checked = view.selectedKeys.has(k);
  const isOmitted = view.omittedLinks.has(k);
  const selectDisabled = !order.link || (!checked && view.selectedKeys.size >= SYSLAB_DETAILS_MAX_BATCH);

  const checkbox = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "syslab-check",
      type: "checkbox",
      disabled: selectDisabled,
      title: `Seleccionar para comparar (máx. ${SYSLAB_DETAILS_MAX_BATCH})`,
      dataset: { syslabSelect: k },
      onChange: () => actions.onToggleSelect(order),
    })
  );
  checkbox.checked = checked;

  const shortOrigin = formatSyslabOrigin(order.origin);
  const sigInfo = parseValidationSignature(order.validationSignature);
  const pendingSet = new Set(sigInfo.pendingExams.map((x) => x.toLowerCase()));

  const rawCleanLabels = [];
  const seenExam = new Set();
  for (const rawEx of order.exams || []) {
    const label = formatSyslabExamChip(rawEx);
    if (!label) continue;
    const low = label.toLowerCase();
    if (seenExam.has(low)) continue;
    seenExam.add(low);
    rawCleanLabels.push({ label, low, pending: pendingSet.has(low) });
  }
  const hasCreatVfg = seenExam.has("creat + vfg");
  const cleanExamLabels = hasCreatVfg
    ? rawCleanLabels.filter((x) => x.low !== "creatinina")
    : rawCleanLabels;

  /** @type {HTMLElement[]} */
  const examNodes = [];
  cleanExamLabels.forEach((item, idx) => {
    if (idx > 0) examNodes.push(el("span", { className: "syslab-exam-sep", text: "·" }));
    examNodes.push(
      el("span", {
        className: `syslab-exam-token${item.pending ? " is-pending" : ""}`,
        title: item.pending ? `${item.label} (pendiente de validación)` : undefined,
        text: item.pending ? `● ${item.label}` : item.label,
      })
    );
  });

  return el(
    "article",
    {
      className: `syslab-order-card${checked ? " is-selected" : ""}${expanded ? " is-expanded" : ""}`,
      dataset: { syslabOrder: "1" },
    },
    [
      el("div", { className: "syslab-order-head" }, [
        el("div", { className: "syslab-order-meta" }, [
          checkbox,
          el("span", { className: "syslab-order-date", text: formatCompactOrderDateLabel(order) }),
          shortOrigin &&
            el("span", {
              className: `badge ${originBadgeTone(shortOrigin)}`,
              title: order.origin,
              text: shortOrigin,
            }),
          (isOmitted || sigInfo.pendingCount > 0) &&
            el("span", {
              className: "badge badge-amber",
              title: sigInfo.pendingExams.length
                ? `Pendiente validación: ${sigInfo.pendingExams.join(", ")}`
                : "Pendiente de validación",
              text:
                sigInfo.pendingCount > 0
                  ? `${sigInfo.pendingCount} pend.`
                  : "Pendiente",
            }),
        ]),
        el("div", { className: "syslab-order-actions" }, [
          order.link &&
            el("button", {
              className: "syslab-mini-btn is-accent",
              type: "button",
              disabled: quickBusy,
              dataset: { syslabOrderAction: "quick-copy" },
              title: "Copiar párrafo clínico ultra-resumido en 1 clic",
              iconText: ["zap", quickBusy ? "…" : "Párrafo", 10],
              onClick: () => actions.onQuickCopy(order),
            }),
          order.link &&
            el("button", {
              className: `syslab-mini-btn${expanded ? " is-active" : ""}`,
              type: "button",
              dataset: { syslabOrderAction: "details" },
              text: expanded ? "Ocultar" : "Ver",
              onClick: () => actions.onToggleOrderDetails(order),
            }),
          order.link &&
            el("button", {
              className: "syslab-mini-btn",
              type: "button",
              disabled: pdfBusy,
              dataset: { syslabOrderAction: "pdf" },
              title: "Abrir PDF oficial de SYSLAB",
              text: pdfBusy ? "…" : "PDF",
              onClick: () => actions.onOpenPdf(order),
            }),
        ]),
      ]),
      examNodes.length > 0 && el("div", { className: "syslab-exam-line" }, examNodes),
      buildOrderFindingsBox(order, k, view, actions),
    ]
  );
}

/**
 * Orders matching the free-text filter (exam, clean chip label, date or origin).
 * Shared by the list and by the "PDF unido" menu so both act on the same set.
 * @param {SyslabViewState} view
 */
export function getVisibleSyslabOrders(view) {
  const q = view.clinical.stripAccents(view.filterText || "").toLowerCase().trim();
  if (!q) return view.orders;
  return view.orders.filter((o) => {
    const cleanLabels = (o.exams || []).map(formatSyslabExamChip).join(" ");
    const hay = view.clinical
      .stripAccents(`${o.date || ""} ${o.origin || ""} ${(o.exams || []).join(" ")} ${cleanLabels}`)
      .toLowerCase();
    return hay.includes(q);
  });
}

/** @param {SyslabViewState} view @param {SyslabViewActions} actions */
export function buildSyslabBody(view, actions) {
  const nodes = [];
  const configNode = buildSyslabConfigDrawer(view, actions);
  if (configNode) nodes.push(configNode);

  if (view.needsConfig) {
    return el("div", { className: "mmrad-body", dataset: { syslabState: "config" } }, nodes);
  }

  if (view.needsPermission) {
    const origin = view.activeOriginPattern;
    nodes.push(
      el("div", { className: "mmrad-gate-card", dataset: { syslabState: "permission" } }, [
        el("div", { className: "mmrad-gate-title", text: "Autorizar acceso opcional al puente SYSLAB" }),
        el("p", {
          className: "mmrad-gate-text",
          text: `Permite a la extensión consultar ${origin} mediante tu token personal (SYSLAB_EXTENSION_TOKEN).`,
        }),
        el("button", {
          className: "primary-btn",
          type: "button",
          dataset: { syslabAction: "grant-permission" },
          text: `Autorizar ${origin}`,
          onClick: actions.onGrantPermission,
        }),
      ])
    );
    return el("div", { className: "mmrad-body" }, nodes);
  }

  if (view.loading) {
    nodes.push(
      el("div", { className: "detail-skeleton", "aria-busy": "true" }, [
        el("div", { className: "detail-loading-pill" }, [
          el("span", { className: "spinner" }),
          el("span", { text: "Consultando órdenes de laboratorio en SYSLAB…" }),
        ]),
        el("div", { className: "skeleton-line is-w60", "aria-hidden": "true" }),
        el("div", { className: "skeleton-line is-w95", "aria-hidden": "true" }),
        el("div", { className: "skeleton-line is-w78", "aria-hidden": "true" }),
      ])
    );
    return el("div", { className: "mmrad-body" }, nodes);
  }

  if (view.errorMsg) {
    nodes.push(
      el("div", { className: "inline-error", dataset: { syslabState: "error" } }, [
        el("div", { text: view.errorMsg }),
        el("button", {
          className: "chip-btn",
          type: "button",
          style: "margin-top:6px",
          dataset: { syslabAction: "retry" },
          text: "Reintentar",
          onClick: actions.onRetry,
        }),
      ])
    );
  }

  const visibleOrders = getVisibleSyslabOrders(view);
  const onOpenPdfBundle = actions.onOpenPdfBundle;
  const pdfMenu =
    typeof onOpenPdfBundle === "function"
      ? buildSyslabPdfMenu(view, visibleOrders, { onOpenPdfBundle })
      : null;
  const toolbarItems = [
    el("div", { className: "syslab-toolbar-lead" }, [
      el("span", {
        className: "mmrad-count-label",
        text: `${view.orders.length} ${view.orders.length === 1 ? "orden" : "órdenes"} en SYSLAB`,
      }),
      view.orders.length >= 1 &&
        typeof actions.onToggleTrends === "function" &&
        el("button", {
          className: `chip-btn syslab-trends-btn${view.trendsOpen ? " active" : ""}`,
          type: "button",
          disabled: view.trendsLoading,
          "aria-pressed": String(Boolean(view.trendsOpen)),
          dataset: { syslabAction: "toggle-trends" },
          title: "Ver curvas longitudinales automáticas de laboratorio y VFG (CKD-EPI 2021)",
          iconText: ["trendingUp", view.trendsLoading ? "Calculando…" : "Tendencias", 11],
          onClick: actions.onToggleTrends,
        }),
      pdfMenu,
    ]),
  ];
  if (view.selectedKeys.size >= 2) {
    toolbarItems.push(
      el("div", { className: "mmrad-bar-actions" }, [
        el("button", {
          className: "primary-sm-btn",
          type: "button",
          disabled: view.multiCopyLoading || view.comparisonLoading,
          dataset: { syslabAction: "copy-selected-paragraphs" },
          title: "Copiar las órdenes seleccionadas como párrafos Lab HHR (DD-MM-YYYY)",
          iconText: [
            "copy",
            view.multiCopyLoading ? "Copiando…" : `Párrafos (${view.selectedKeys.size})`,
          ],
          onClick: actions.onCopySelectedParagraphs,
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          disabled: view.comparisonLoading || view.multiCopyLoading,
          dataset: { syslabAction: "compare" },
          text: `Comparar (${view.selectedKeys.size}/${SYSLAB_DETAILS_MAX_BATCH})`,
          onClick: actions.onOpenComparison,
        }),
        el("button", {
          className: "chip-btn",
          type: "button",
          dataset: { syslabAction: "clear-selection" },
          text: "Limpiar",
          onClick: actions.onClearSelection,
        }),
      ])
    );
  } else if (view.orders.length >= 2) {
    toolbarItems.push(
      el("span", {
        className: "syslab-hint-label",
        text: "Marca 2–3 para copiar párrafos o comparar",
      })
    );
  }
  nodes.push(el("div", { className: "mmrad-toolbar" }, toolbarItems));

  const trendsNode = buildLabTrendsPanel(view, actions);
  if (trendsNode) nodes.push(trendsNode);

  const compareNode = buildSyslabComparisonPanel(view, actions, buildSyslabFilterPills);
  if (compareNode) nodes.push(compareNode);

  if (view.orders.length > 4) {
    const searchInput = /** @type {HTMLInputElement} */ (
      el("input", {
        className: "mmrad-filter-input",
        type: "search",
        placeholder: "Filtrar por examen o procedencia (ej: hemograma, TSH, urg)…",
        dataset: { syslabInput: "filter" },
        value: view.filterText,
        onInput: (/** @type {Event} */ e) =>
          actions.onFilterChange(/** @type {HTMLInputElement} */ (e.target).value),
      })
    );
    searchInput.value = view.filterText;
    nodes.push(searchInput);
  }

  if (!view.errorMsg && !view.healthMsg && visibleOrders.length === 0) {
    nodes.push(
      el("div", {
        className: "mmrad-empty-note",
        text:
          view.orders.length === 0
            ? "No se encontraron órdenes de laboratorio en SYSLAB para este RUT."
            : "Ninguna orden coincide con el filtro actual.",
      })
    );
  } else if (visibleOrders.length > 0) {
    for (const order of visibleOrders) {
      nodes.push(buildOrderCard(order, view, actions));
    }
  }

  return el("div", { className: "mmrad-body" }, nodes);
}
