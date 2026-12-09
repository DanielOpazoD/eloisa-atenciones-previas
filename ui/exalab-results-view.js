/**
 * Pure DOM renderers, modal DOM query, and control-sync helpers for `ui/exalab-modal.js`:
 * Mac mini / Chrome local config card, folio list rows, status line, PDF bundle payload,
 * control states, and modal Tab focus trapping.
 */
import { formatInputDate } from "../lib/clinical/formatters.js";
import {
  DEFAULT_EXALAB_BRIDGE_BASE_URL,
  EXALAB_BRIDGE_MIN_TOKEN_LENGTH,
  validateExalabBridgeToken,
} from "../lib/clinical/exalab-bridge.js";
import { el } from "./dom.js";
import {
  resolveMacBridgeTokenBadge,
  buildMacBridgeFields,
  buildMacBridgeConfigCard,
} from "./mac-bridge-config-card.js";
import { PDF_BUNDLE_MAX_DOCS } from "./pdf-bundle.js";

/**
 * @import { ExalabExam } from "./exalab-client.js"
 * @typedef {ReturnType<typeof import("./exalab-config-store.js").createExalabConfigStore>} ExalabConfigStore
 * @typedef {ReturnType<typeof queryExalabModalDom>} ExalabModalDom
 */

/**
 * Queries all interactive and display elements inside the Exalab modal shell.
 *
 * @param {HTMLElement} modalEl
 */
export function queryExalabModalDom(modalEl) {
  /** @param {string} sel */
  const q = (sel) => modalEl.querySelector(sel);
  const form = /** @type {HTMLFormElement} */ (q("form"));
  return {
    closeButton: /** @type {HTMLButtonElement} */ (q("button[data-exalab-close]")),
    portalButton: /** @type {HTMLButtonElement} */ (q("button[data-exalab-portal]")),
    checkButton: /** @type {HTMLButtonElement} */ (q("button[data-exalab-check]")),
    configToggleButton: /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-config-toggle]")),
    configToggleLabel: /** @type {HTMLElement | null} */ (q("[data-exalab-config-label]")),
    configHost: /** @type {HTMLElement | null} */ (q("[data-exalab-config-host]")),
    reconnectHost: /** @type {HTMLElement | null} */ (q("[data-exalab-reconnect-host]")),
    bundleButton: /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-bundle]")),
    bundleLabel: /** @type {HTMLElement | null} */ (q("[data-exalab-bundle-label]")),
    showAllButton: /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-show-all]")),
    showAllLabel: /** @type {HTMLElement | null} */ (q("[data-exalab-show-all-label]")),
    patientLabel: /** @type {HTMLElement} */ (q("[data-exalab-patient]")),
    form,
    fromInput: /** @type {HTMLInputElement} */ (form.querySelector("input[name=from]")),
    toInput: /** @type {HTMLInputElement} */ (form.querySelector("input[name=to]")),
    submit: /** @type {HTMLButtonElement} */ (form.querySelector("button[type=submit]")),
    status: /** @type {HTMLElement} */ (q("[role=status]")),
    results: /** @type {HTMLUListElement} */ (q("ul")),
  };
}

/**
 * Computes the default 1-year trailing date range formatted for `<input type="date">`.
 *
 * @param {Date} [today]
 */
export function getDefaultExalabDateRange(today = new Date()) {
  const from = new Date(today);
  from.setFullYear(from.getFullYear() - 1);
  if (from.getMonth() !== today.getMonth()) from.setDate(0);
  return { from: formatInputDate(from), to: formatInputDate(today) };
}

/**
 * Renders the Exalab connection toggle button state and collapsible config card.
 *
 * @param {ExalabModalDom} dom
 * @param {{
 *   configStore: ExalabConfigStore | null,
 *   configExpanded: boolean,
 *   activeMode: "direct" | "bridge",
 *   busy: boolean,
 *   configHealthMsg: string,
 *   configHealthTone: "info" | "ok" | "error",
 *   onModeChange: (mode: "direct" | "bridge") => void,
 *   onRestoreDefaultUrl: () => void,
 *   onSaveConfig: () => void,
 *   onTestHealth: () => void,
 *   onClearToken: () => void,
 * }} opts
 */
export function renderExalabConfigDrawer(
  dom,
  {
    configStore,
    configExpanded,
    activeMode,
    busy,
    configHealthMsg,
    configHealthTone,
    onModeChange,
    onRestoreDefaultUrl,
    onSaveConfig,
    onTestHealth,
    onClearToken,
  }
) {
  const { configToggleButton, configToggleLabel, configHost } = dom;
  if (configToggleButton) {
    const hasConfig = Boolean(configStore);
    configToggleButton.classList.toggle("hidden", !hasConfig);
    configToggleButton.classList.toggle("is-bridge-active", hasConfig && activeMode === "bridge");
    configToggleButton.setAttribute("aria-expanded", String(Boolean(hasConfig && configExpanded)));
    configToggleButton.disabled = busy;
    if (configToggleLabel) {
      configToggleLabel.textContent = activeMode === "bridge" ? "Puente Mac mini" : "Conexión";
    }
  }
  if (!configHost) return;
  if (!configStore || !configExpanded) {
    configHost.classList.add("hidden");
    configHost.replaceChildren();
    return;
  }

  const snap = configStore.getSnapshot();
  const isBridge = snap.mode === "bridge";
  const badge = isBridge
    ? resolveMacBridgeTokenBadge({
        tokenValue: snap.tokenValue,
        tokenValid: validateExalabBridgeToken(snap.tokenValue).ok,
      })
    : { text: "Chrome local", badgeClass: "badge-teal" };

  const modeSelect = /** @type {HTMLSelectElement} */ (
    el(
      "select",
      {
        className: "syslab-select",
        dataset: { exalabInput: "mode" },
        onChange: (/** @type {Event} */ e) => {
          const target = /** @type {HTMLSelectElement} */ (e.target);
          onModeChange(target.value === "bridge" ? "bridge" : "direct");
        },
      },
      [
        el("option", { value: "direct", text: "Chrome local (ClaveÚnica en este equipo)" }),
        el("option", { value: "bridge", text: "Puente Mac mini (Bearer Token)" }),
      ]
    )
  );
  modeSelect.value = snap.mode;

  /** @type {Array<HTMLElement | false | null | undefined>} */
  const bodyNodes = [
    el("label", { className: "syslab-field" }, [
      el("span", { className: "syslab-field-label", text: "Modo de conexión" }),
      modeSelect,
    ]),
  ];

  if (!isBridge) {
    bodyNodes.push(
      el("p", {
        className: "syslab-config-note",
        text: "Usa la sesión activa con ClaveÚnica en una pestaña de este perfil de Chrome.",
      }),
      el("div", { className: "syslab-config-actions" }, [
        el("button", {
          className: "primary-sm-btn",
          type: "button",
          disabled: busy,
          dataset: { exalabAction: "save-config" },
          text: "Usar Chrome local",
          onClick: onSaveConfig,
        }),
      ])
    );
  } else {
    bodyNodes.push(
      ...buildMacBridgeFields({
        prefix: "exalab",
        tokenEnvName: "EXALAB_EXTENSION_TOKEN",
        minTokenLength: EXALAB_BRIDGE_MIN_TOKEN_LENGTH,
        defaultBaseUrl: DEFAULT_EXALAB_BRIDGE_BASE_URL,
        note: "La sesión con ClaveÚnica se mantiene en tu Mac mini (uso personal). El token nunca se sincroniza ni se guarda en código.",
        saveLabel: "Guardar y comprobar",
        tokenValue: snap.tokenValue,
        baseUrl: snap.baseUrl,
        storageMode: snap.storageMode,
        saveDisabled: busy,
        healthDisabled: busy,
        healthBusy: busy,
        clearDisabled: busy,
        onTokenChange: (val) => configStore.setTokenValue(val),
        onBaseUrlChange: (val) => configStore.setBaseUrl(val),
        onStorageModeChange: (mode) => configStore.setStorageMode(mode),
        onRestoreDefaultUrl,
        onSave: onSaveConfig,
        onTestHealth,
        onClearToken,
      })
    );
  }

  configHost.classList.remove("hidden");
  configHost.replaceChildren(
    buildMacBridgeConfigCard({
      prefix: "exalab",
      title: "Conexión Exalab SSMO",
      badgeText: badge.text,
      badgeClass: badge.badgeClass,
      bodyNodes,
      healthMsg: configHealthMsg,
      healthTone: configHealthTone,
    })
  );
}

/**
 * Builds the DocumentFragment of `li.exalab-folio` rows for the listed folios.
 *
 * @param {{
 *   folios: ExalabExam[],
 *   allowCopy: boolean,
 *   allowAnamnesis: boolean,
 *   onOpenReport: (exam: ExalabExam) => void,
 *   onCopyFolio: (exam: ExalabExam) => void,
 *   onSendToAnamnesis: (exam: ExalabExam) => void,
 * }} opts
 */
export function buildExalabFolioRows({
  folios,
  allowCopy,
  allowAnamnesis,
  onOpenReport,
  onCopyFolio,
  onSendToAnamnesis,
}) {
  const rows = document.createDocumentFragment();
  for (const exam of folios) {
    const date = exam.date.split("-").reverse().join("-");
    rows.append(
      el("li", { className: "exalab-folio" }, [
        el("div", { className: "exalab-folio-info" }, [
          el("strong", { text: `Folio ${exam.id}` }),
          el("span", {
            className: "exalab-folio-meta",
            text: [date, exam.time, exam.laboratory].filter(Boolean).join(" · "),
          }),
          exam.exams && el("span", { className: "exalab-folio-exams", text: exam.exams }),
        ]),
        el("div", { className: "exalab-folio-actions" }, [
          el("button", {
            className: "pdf-btn",
            type: "button",
            text: "Ver PDF",
            "aria-label": `Ver PDF del folio ${exam.id}`,
            onClick: () => onOpenReport(exam),
          }),
          allowCopy &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              dataset: { exalabAction: "copy-folio", folioId: exam.id },
              text: "Copiar",
              "aria-label": `Copiar texto verificado del folio ${exam.id}`,
              onClick: () => onCopyFolio(exam),
            }),
          allowAnamnesis &&
            el("button", {
              className: "pdf-btn primary",
              type: "button",
              dataset: { exalabAction: "send-anamnesis", folioId: exam.id },
              text: "A Anamnesis",
              title: "Verificar identidad del PDF e insertar hallazgos en la Anamnesis abierta",
              "aria-label": `Insertar folio ${exam.id} en Anamnesis`,
              onClick: () => onSendToAnamnesis(exam),
            }),
        ]),
      ])
    );
  }
  return rows;
}

/**
 * Formats the status banner string after displaying a folio search result.
 *
 * @param {{ folios: ExalabExam[], outOfRange: ExalabExam[], prefix?: string }} opts
 * @returns {string}
 */
export function formatExalabFoliosStatus({ folios, outOfRange, prefix = "" }) {
  const lead = prefix ? `${prefix} · ` : "";
  if (folios.length === 0 && outOfRange.length > 0) {
    const latest = outOfRange[0]?.date ? outOfRange[0].date.split("-").reverse().join("-") : "";
    const countLabel =
      outOfRange.length === 1
        ? "hay 1 folio fuera del rango"
        : `hay ${outOfRange.length} folios fuera del rango`;
    return `${lead}Sin folios en este período (${countLabel}${latest ? `; más reciente: ${latest}` : ""}).`;
  }
  return folios.length === 0
    ? `${lead}Sin folios de Exalab en el período seleccionado.`
    : folios.length === 1
      ? `${lead}1 folio encontrado.`
      : `${lead}${folios.length} folios encontrados.`;
}

/**
 * Builds the `openMergedPdf` payload for joining the listed Exalab folios.
 *
 * @param {{
 *   folios: ExalabExam[],
 *   fetchPdf: (exam: ExalabExam) => Promise<Uint8Array>,
 *   formatError: (error: unknown) => string,
 * }} opts
 */
export function buildExalabJoinedReportOptions({ folios, fetchPdf, formatError }) {
  const capped = folios.slice(0, PDF_BUNDLE_MAX_DOCS);
  if (capped.length < 2) return null;
  return {
    title: `Exalab · ${capped.length} folios`,
    fileName: `Exalab_${capped.length}_folios.pdf`,
    loadingMessage: "Preparando los PDF originales de Exalab…",
    emptyMessage: "No hay folios de Exalab para unir.",
    items: capped.map((exam) => ({
      label: `Folio ${exam.id}`,
      detail: [exam.date.split("-").reverse().join("-"), exam.laboratory].filter(Boolean).join(" · "),
      load: async () => {
        try {
          return await fetchPdf(exam);
        } catch (error) {
          throw new Error(formatError(error));
        }
      },
    })),
  };
}

/**
 * Synchronizes disabled/hidden/label states for the Exalab modal controls.
 *
 * @param {ExalabModalDom} dom
 * @param {{
 *   busy: boolean,
 *   hasValidRut: boolean,
 *   listedCount: number,
 *   outOfRangeCount: number,
 *   canBundle: boolean,
 * }} opts
 */
export function syncExalabModalControls(
  dom,
  { busy, hasValidRut, listedCount, outOfRangeCount, canBundle }
) {
  dom.fromInput.disabled = busy;
  dom.toInput.disabled = busy;
  dom.submit.disabled = busy || !hasValidRut;
  dom.checkButton.disabled = busy;
  if (dom.configToggleButton) dom.configToggleButton.disabled = busy;
  if (dom.showAllButton) {
    const hasHidden = listedCount === 0 && outOfRangeCount > 0;
    dom.showAllButton.classList.toggle("hidden", !hasHidden);
    dom.showAllButton.disabled = busy;
    if (dom.showAllLabel && hasHidden) {
      dom.showAllLabel.textContent = `Ver todos (${outOfRangeCount})`;
    }
  }
  if (dom.bundleButton) {
    const joinable = canBundle && listedCount >= 2;
    dom.bundleButton.classList.toggle("hidden", !joinable);
    dom.bundleButton.disabled = busy;
    if (dom.bundleLabel) {
      dom.bundleLabel.textContent = `PDF unido (${Math.min(listedCount, PDF_BUNDLE_MAX_DOCS)})`;
    }
  }
  for (const button of dom.results.querySelectorAll("button")) {
    button.setAttribute("aria-disabled", String(busy));
  }
}

/**
 * Keeps keyboard Tab navigation wrapped inside visible controls of the Exalab modal.
 *
 * @param {HTMLElement} modalEl
 * @param {KeyboardEvent} event
 */
export function handleExalabTabTrap(modalEl, event) {
  if (event.key !== "Tab") return;
  const controls = /** @type {HTMLElement[]} */ ([
    ...modalEl.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), summary"),
  ]).filter((control) => !control.closest(".hidden"));
  const first = controls[0];
  const last = controls.at(-1);
  if (!first || !last) return;
  const active = document.activeElement;
  const wrap = event.shiftKey ? active === first : active === last;
  if (wrap) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
