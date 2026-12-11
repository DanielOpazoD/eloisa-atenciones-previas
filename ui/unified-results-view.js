// @ts-check
/**
 * Stateless DOM view builders for the Unified Patient Results Modal
 * ("Resultados del paciente": SYSLAB + Exalab SSMO + MMRAD + Ficha Médico).
 * Strictly XSS-safe (`el` + `textContent`; zero `innerHTML`).
 */
import { el } from "./dom.js";

/**
 * @import { UnifiedResultItem, UnifiedSourceKind, UnifiedSourceTab } from "../lib/clinical/unified-results.js"
 * @typedef {{ ok: boolean, loading: boolean, count: number, reason: string }} UnifiedSourceLoadState
 */

/**
 * @param {{
 *   key: UnifiedSourceKind,
 *   label: string,
 *   state: UnifiedSourceLoadState,
 *   onOpen: () => void,
 * }} opts
 */
export function buildUnifiedSourceChip({ key, label, state, onOpen }) {
  const toneClass = state.loading ? "" : state.ok ? "is-ok" : "is-warn";
  const text = state.loading
    ? `${label} · …`
    : state.ok
      ? `${label} (${state.count})`
      : `${label} · Conectar`;
  return el("button", {
    className: `ur-source-chip ${toneClass}`.trim(),
    type: "button",
    dataset: { urSourceJump: key },
    title: state.ok ? `Abrir ${label}` : `${state.reason || "Sin conexión"} — clic para configurar o conectar`,
    text,
    onClick: onOpen,
  });
}

/**
 * @param {{
 *   item: UnifiedResultItem,
 *   isSelected: boolean,
 *   isBusy: boolean,
 *   preview: string,
 *   allowAnamnesis: boolean,
 *   onToggleSelect: () => void,
 *   onOpenPdf: () => void,
 *   onTextAction: (action: "preview" | "copy" | "anamnesis" | "impression") => void,
 *   onOpenExternalUrl: (url: string) => void,
 *   onOpenHospModal?: (() => void) | null,
 * }} opts
 */
export function buildUnifiedItemCard({
  item,
  isSelected,
  isBusy,
  preview,
  allowAnamnesis,
  onToggleSelect,
  onOpenPdf,
  onTextAction,
  onOpenExternalUrl,
  onOpenHospModal = null,
}) {
  const rawMmrad =
    item.source === "mmrad"
      ? /** @type {{ exam?: Record<string, unknown>, primaryReport?: Record<string, unknown> | null }} */ (item.raw)
      : null;
  const dicomUrl = String(rawMmrad?.exam?.dicom_url || "").trim();
  const canReadText =
    item.hasReportHtml ||
    item.source === "exalab" ||
    item.source === "fichamedico" ||
    (item.source === "urgencia" && item.hasPdf);

  return el(
    "article",
    {
      className: `ur-card${isSelected ? " is-selected" : ""}`,
      dataset: { urItem: item.id, urSource: item.source },
    },
    [
      el("div", { className: "ur-card-head" }, [
        el("input", {
          className: "ur-check",
          type: "checkbox",
          checked: isSelected,
          "aria-label": `Seleccionar ${item.title}`,
          onChange: onToggleSelect,
        }),
        el("div", { className: "ur-card-meta" }, [
          el("span", { className: `ur-source-pill is-${item.source}`, text: item.sourceLabel }),
          el("span", { className: "ur-date", text: item.dateDisplay }),
          item.modality && el("span", { className: "ur-date", text: item.modality }),
        ]),
      ]),
      el("div", { className: "ur-title phi", text: item.title }),
      item.subtitle && el("div", { className: "ur-subtitle", text: item.subtitle }),
      item.abnormalFindings.length > 0 &&
        el(
          "div",
          { className: "ur-abnormals" },
          item.abnormalFindings.slice(0, 6).map((abn) =>
            el("span", { className: "ur-abnormal-chip", text: abn })
          )
        ),
      preview && el("p", { className: "ur-preview phi", text: preview }),
      el("div", { className: "ur-card-actions" }, [
        item.hasPdf &&
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            disabled: isBusy,
            dataset: { urAction: "pdf" },
            text: isBusy
              ? "…"
              : item.source === "fichamedico"
                ? "Epicrisis PDF"
                : item.source === "urgencia"
                  ? "DAU PDF"
                  : "Ver PDF",
            onClick: onOpenPdf,
          }),
        canReadText &&
          !preview &&
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            disabled: isBusy,
            dataset: { urAction: "preview" },
            text: item.source === "mmrad" ? "Ver informe" : "Leer texto",
            onClick: () => onTextAction("preview"),
          }),
        el("button", {
          className: "syslab-mini-btn",
          type: "button",
          disabled: isBusy,
          dataset: { urAction: "copy" },
          text: "Copiar",
          onClick: () => onTextAction("copy"),
        }),
        allowAnamnesis &&
          el("button", {
            className: "syslab-mini-btn is-accent",
            type: "button",
            disabled: isBusy,
            dataset: { urAction: "anamnesis" },
            text: item.source === "mmrad" && item.hasReportHtml ? "Conclusión a Anamnesis" : "A Anamnesis",
            onClick: () =>
              onTextAction(item.source === "mmrad" && item.hasReportHtml ? "impression" : "anamnesis"),
          }),
        item.source === "fichamedico" &&
          onOpenHospModal &&
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { urAction: "hosp-all" },
            text: "Todos los informes",
            onClick: onOpenHospModal,
          }),
        dicomUrl &&
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { urAction: "dicom" },
            text: "Imágenes",
            onClick: () => onOpenExternalUrl(dicomUrl),
          }),
      ]),
    ]
  );
}

/**
 * @param {{
 *   patientText: string,
 *   anyLoading: boolean,
 *   tabs: Array<{ id: UnifiedSourceTab, label: string, count: number }>,
 *   activeTab: UnifiedSourceTab,
 *   query: string,
 *   selectedCount: number,
 *   allowAnamnesis: boolean,
 *   sourceChips: HTMLElement[],
 *   hasVisorSsmo: boolean,
 *   cards: HTMLElement[],
 *   onClose: () => void,
 *   onRefresh: () => void,
 *   onOpenVisorSsmo: () => void,
 *   onSelectTab: (tab: UnifiedSourceTab) => void,
 *   onQueryChange: (nextQuery: string) => void,
 *   onBatchAction: (mode: "copy" | "anamnesis") => void,
 *   onClearSelection: () => void,
 * }} opts
 */
export function buildUnifiedModalNodes({
  patientText,
  anyLoading,
  tabs,
  activeTab,
  query,
  selectedCount,
  allowAnamnesis,
  sourceChips,
  hasVisorSsmo,
  cards,
  onClose,
  onRefresh,
  onOpenVisorSsmo,
  onSelectTab,
  onQueryChange,
  onBatchAction,
  onClearSelection,
}) {
  const header = el("div", { className: "order-modal-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      dataset: { urClose: "1" },
      "aria-label": "Volver",
      iconText: ["arrowLeft", "Volver", 12],
      onClick: onClose,
    }),
    el("div", { className: "order-modal-title-wrap" }, [
      el("h2", { className: "order-modal-title", text: "Resultados del paciente" }),
      patientText && el("span", { className: "order-modal-patient phi", text: patientText }),
    ]),
    el("button", {
      className: "pdf-btn",
      type: "button",
      disabled: anyLoading,
      dataset: { urRefresh: "1" },
      title: "Actualizar SYSLAB, Exalab, MMRAD, Hospitalizaciones y Urgencias DAU",
      "aria-label": "Actualizar resultados",
      iconText: ["refresh", anyLoading ? "…" : "Actualizar", 12],
      onClick: onRefresh,
    }),
  ]);

  const body = el("div", { className: "order-modal-body" }, [
    el("div", { className: "ur-sources-bar" }, [
      ...sourceChips,
      hasVisorSsmo &&
        el("button", {
          className: "ur-source-chip is-visor",
          type: "button",
          dataset: { urVisorSsmo: "1" },
          title: "Abrir Visor Clínico SSMO autenticado directo desde Eloísa",
          iconText: ["external", "Visor SSMO", 11],
          onClick: onOpenVisorSsmo,
        }),
    ]),
    el("div", { className: "ur-toolbar" }, [
      el(
        "div",
        { className: "ur-tabs", role: "tablist" },
        tabs.map((t) =>
          el("button", {
            className: `ur-tab${activeTab === t.id ? " is-active" : ""}`,
            type: "button",
            role: "tab",
            "aria-selected": String(activeTab === t.id),
            dataset: { urTab: t.id },
            text: `${t.label} (${t.count})`,
            onClick: () => onSelectTab(t.id),
          })
        )
      ),
      el("input", {
        className: "ur-search",
        type: "search",
        value: query,
        placeholder: "Buscar examen, epicrisis, DAU o modalidad…",
        "aria-label": "Buscar resultados del paciente",
        dataset: { urSearch: "1" },
        onInput: (/** @type {{ target?: { value?: string } }} */ e) => {
          onQueryChange(String(e?.target?.value ?? ""));
        },
      }),
    ]),
    selectedCount > 0 &&
      el("div", { className: "ur-selection-bar", dataset: { urSelectionBar: "1" } }, [
        el("span", {
          text: `${selectedCount} seleccionado${selectedCount === 1 ? "" : "s"}`,
        }),
        el("div", { className: "ur-selection-actions" }, [
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { urBatchAction: "copy" },
            text: "Copiar resumen",
            onClick: () => onBatchAction("copy"),
          }),
          allowAnamnesis &&
            el("button", {
              className: "syslab-mini-btn is-accent",
              type: "button",
              dataset: { urBatchAction: "anamnesis" },
              text: "A Anamnesis",
              onClick: () => onBatchAction("anamnesis"),
            }),
          el("button", {
            className: "syslab-mini-btn",
            type: "button",
            dataset: { urBatchAction: "clear" },
            text: "Limpiar",
            onClick: onClearSelection,
          }),
        ]),
      ]),
    cards.length > 0
      ? el("div", { className: "ur-feed" }, cards)
      : el("p", {
          className: "ur-empty",
          text: anyLoading
            ? "Consultando SYSLAB, Exalab, MMRAD, Ficha Médico y Urgencias…"
            : query
              ? "Sin resultados para el filtro ingresado."
              : "Sin resultados disponibles. Conecta una fuente arriba para consultar.",
        }),
  ]);

  return { header, body };
}
