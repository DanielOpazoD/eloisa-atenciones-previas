/**
 * Shared Mac Mini Bearer-token bridge configuration card used by both SYSLAB
 * (`ui/syslab-panels-view.js`) and Exalab SSMO (`ui/exalab-modal.js`).
 * Preserves service-specific `data-<prefix>-*` attributes, zero explicit `any`.
 */
import { el } from "./dom.js";

/**
 * Computes the token-status badge label & tone for a Mac Mini Bearer bridge.
 * @param {{ tokenValue: string, tokenValid: boolean }} opts
 */
export function resolveMacBridgeTokenBadge({ tokenValue, tokenValid }) {
  const tokLen = String(tokenValue || "").trim().length;
  const looksDuplicated = tokLen > 100;
  const text = !tokenValid
    ? "Sin token"
    : looksDuplicated
      ? `${tokLen} car. · ¿duplicado?`
      : `${tokLen} car. · OK`;
  const badgeClass = !tokenValid || looksDuplicated ? "badge-amber" : "badge-teal";
  return { text, badgeClass };
}

/**
 * Builds the shared Mac Mini bridge fields (note, Bearer token input, storage persistence,
 * collapsible advanced URL drawer with restore default, and save/health/clear buttons).
 * @param {{
 *   prefix: "syslab" | "exalab",
 *   tokenEnvName: string,
 *   minTokenLength: number,
 *   defaultBaseUrl: string,
 *   note: string,
 *   saveLabel: string,
 *   tokenValue: string,
 *   baseUrl: string,
 *   storageMode: "session" | "local",
 *   saveDisabled: boolean,
 *   healthDisabled: boolean,
 *   healthBusy: boolean,
 *   clearDisabled?: boolean,
 *   onTokenChange: (val: string) => void,
 *   onBaseUrlChange: (val: string) => void,
 *   onStorageModeChange: (mode: "session" | "local") => void,
 *   onRestoreDefaultUrl: () => void,
 *   onSave: () => void,
 *   onTestHealth: () => void,
 *   onClearToken: () => void,
 * }} opts
 * @returns {HTMLElement[]}
 */
export function buildMacBridgeFields({
  prefix,
  tokenEnvName,
  minTokenLength,
  defaultBaseUrl,
  note,
  saveLabel,
  tokenValue,
  baseUrl,
  storageMode,
  saveDisabled,
  healthDisabled,
  healthBusy,
  clearDisabled = false,
  onTokenChange,
  onBaseUrlChange,
  onStorageModeChange,
  onRestoreDefaultUrl,
  onSave,
  onTestHealth,
  onClearToken,
}) {
  const inputKey = `${prefix}Input`;
  const actionKey = `${prefix}Action`;

  const tokenInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "syslab-input",
      type: "password",
      placeholder: `Pega ${tokenEnvName} (≥ ${minTokenLength} caracteres)`,
      autocomplete: "off",
      spellcheck: "false",
      dataset: { [inputKey]: "token" },
      value: tokenValue,
      onInput: (/** @type {Event} */ e) => {
        onTokenChange(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );
  tokenInput.value = tokenValue;

  const urlInput = /** @type {HTMLInputElement} */ (
    el("input", {
      className: "syslab-input",
      type: "url",
      placeholder: defaultBaseUrl,
      autocomplete: "off",
      spellcheck: "false",
      dataset: { [inputKey]: "base-url" },
      value: baseUrl,
      onInput: (/** @type {Event} */ e) => {
        onBaseUrlChange(/** @type {HTMLInputElement} */ (e.target).value);
      },
    })
  );
  urlInput.value = baseUrl;

  const storageSelect = /** @type {HTMLSelectElement} */ (
    el(
      "select",
      {
        className: "syslab-select",
        dataset: { [inputKey]: "storage-mode" },
        onChange: (/** @type {Event} */ e) => {
          const val = /** @type {HTMLSelectElement} */ (e.target).value;
          onStorageModeChange(val === "local" ? "local" : "session");
        },
      },
      [
        el("option", { value: "session", text: "Solo RAM de sesión (recomendado)" }),
        el("option", { value: "local", text: "Guardar en este navegador (local)" }),
      ]
    )
  );
  storageSelect.value = storageMode;

  const hostLabel = String(baseUrl || defaultBaseUrl).replace(/^https?:\/\//i, "");

  return [
    el("p", { className: "syslab-config-note", text: note }),
    el("label", { className: "syslab-field" }, [
      el("span", { className: "syslab-field-label", text: `Token Bearer (${tokenEnvName})` }),
      tokenInput,
    ]),
    el("label", { className: "syslab-field" }, [
      el("span", { className: "syslab-field-label", text: "Persistencia del token" }),
      storageSelect,
    ]),
    el(
      "details",
      {
        className: "syslab-adv-details",
        open: baseUrl !== defaultBaseUrl ? true : undefined,
      },
      [
        el("summary", {
          className: "syslab-adv-summary",
          text: `Avanzado · ${hostLabel}`,
        }),
        el("label", { className: "syslab-field", style: "margin-top:6px" }, [
          el("span", { className: "syslab-field-label" }, [
            "URL del puente",
            baseUrl !== defaultBaseUrl &&
              el("button", {
                className: "syslab-link-btn",
                type: "button",
                text: "Restaurar predeterminada",
                onClick: onRestoreDefaultUrl,
              }),
          ]),
          urlInput,
        ]),
      ]
    ),
    el("div", { className: "syslab-config-actions" }, [
      el("button", {
        className: "primary-sm-btn",
        type: "button",
        disabled: saveDisabled,
        dataset: { [actionKey]: "save-config" },
        text: saveLabel,
        onClick: onSave,
      }),
      el("button", {
        className: "chip-btn",
        type: "button",
        disabled: healthDisabled,
        dataset: { [actionKey]: "test-health" },
        text: healthBusy ? "Probando…" : "Probar /health",
        onClick: onTestHealth,
      }),
      tokenValue &&
        el("button", {
          className: "chip-btn",
          type: "button",
          disabled: clearDisabled,
          dataset: { [actionKey]: "clear-token" },
          text: "Borrar token",
          onClick: onClearToken,
        }),
    ]),
  ];
}

/**
 * Builds the outer `.syslab-config-card` shell with title/badge header, custom body nodes,
 * and optional inline health status banner.
 * @param {{
 *   prefix: "syslab" | "exalab",
 *   title: string,
 *   badgeText: string,
 *   badgeClass: string,
 *   bodyNodes: Array<HTMLElement | false | null | undefined>,
 *   healthMsg?: string,
 *   healthTone?: string,
 * }} opts
 * @returns {HTMLElement}
 */
export function buildMacBridgeConfigCard({
  prefix,
  title,
  badgeText,
  badgeClass,
  bodyNodes,
  healthMsg = "",
  healthTone = "info",
}) {
  const cardKey = `${prefix}Config`;
  const toneKey = `${prefix}HealthTone`;
  return el("section", { className: "syslab-config-card", dataset: { [cardKey]: "1" } }, [
    el("div", { className: "syslab-config-head" }, [
      el("span", { className: "syslab-config-title", text: title }),
      el("span", { className: `badge ${badgeClass}`, text: badgeText }),
    ]),
    ...bodyNodes,
    healthMsg &&
      el("div", {
        className: `syslab-health-status is-${healthTone}`,
        dataset: { [toneKey]: healthTone },
        text: healthMsg,
      }),
  ]);
}
