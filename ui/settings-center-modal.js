// @ts-check
/**
 * Unified Settings Center ("Centro de Ajustes Unificado"):
 * consolidates Appearance, Account/Sync, AI, Mac mini Bridges, Signature/Stamp,
 * and Keyboard Shortcuts into one calm tabbed modal, replacing scattered topbar
 * dropdown clutter with real Zen subtraction.
 *
 * Strictly XSS-safe (`el`, `svgIcon`, `textContent` only; zero `innerHTML`).
 */
import { el, svgIcon, createModalShell } from "./dom.js";

/**
 * @typedef {"appearance" | "account" | "ai" | "bridges" | "signing" | "shortcuts"} SettingsTabId
 * @typedef {{
 *   theme: string,
 *   density: string,
 *   readerExpanded: boolean,
 *   canExpand: boolean,
 *   privacyMode: boolean,
 * }} AppearanceSnapshot
 * @typedef {{
 *   phase: "no-config" | "signed-out" | "locked" | "ready",
 *   email?: string,
 *   syncDrafts?: boolean,
 *   syncing?: boolean,
 * }} AccountSnapshot
 * @typedef {{
 *   syslab: string,
 *   exalab: string,
 *   mmrad: string,
 *   fichamedico?: string,
 *   urgencia?: string,
 * }} BridgeHealthSnapshot
 * @typedef {{
 *   signatureCount: number,
 *   stampCount: number,
 *   subtitle: string,
 *   variant: string,
 *   pageSize: string,
 * }} SigningSummarySnapshot
 */

export const SETTINGS_CENTER_TABS = Object.freeze([
  { id: /** @type {const} */ ("appearance"), label: "Apariencia", icon: "sun" },
  { id: /** @type {const} */ ("account"), label: "Cuenta", icon: "shield" },
  { id: /** @type {const} */ ("ai"), label: "IA", icon: "spark" },
  { id: /** @type {const} */ ("bridges"), label: "Puentes", icon: "link" },
  { id: /** @type {const} */ ("signing"), label: "Firma", icon: "edit" },
  { id: /** @type {const} */ ("shortcuts"), label: "Atajos", icon: "list" },
]);

const SHORTCUT_ITEMS = Object.freeze([
  { keys: "Ctrl / Cmd + K", desc: "Abrir paleta universal de acciones rápidas" },
  { keys: "/", desc: "Enfocar buscador de pacientes, RUN o diagnósticos" },
  { keys: "↑ / ↓", desc: "Navegar entre atenciones de la lista" },
  { keys: "Ctrl / Cmd + F", desc: "Buscar y resaltar texto dentro del Visor PDF" },
  { keys: "Alt + P", desc: "Alternar modo privacidad (difuminar nombre y RUN)" },
  { keys: "Esc", desc: "Cerrar búsqueda, modal activo o volver a vista dividida" },
]);

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   getAppearance: () => AppearanceSnapshot,
 *   onSetTheme: (theme: string) => void,
 *   onSetDensity: (density: string) => void,
 *   onToggleExpand: () => void,
 *   onTogglePrivacy: () => void,
 *   getAccountStatus: () => AccountSnapshot,
 *   getTasksSummary: () => { openCount: number, urgentCount: number },
 *   onOpenAccount: () => void,
 *   onSyncAccount: () => Promise<unknown> | unknown,
 *   onSetSyncDrafts: (enabled: boolean) => Promise<unknown> | unknown,
 *   onOpenClinicalTasks: () => void,
 *   onOpenAiAssistant: () => void,
 *   getBridgeHealth: () => Promise<BridgeHealthSnapshot>,
 *   onProbeBridges: () => Promise<unknown>,
 *   onOpenSyslabConfig: () => void,
 *   onOpenExalabConfig: () => void,
 *   onOpenFichaMedicoConfig?: () => void,
 *   onOpenUrgenciaConfig?: () => void,
 *   onCopyDiagnostics: () => void,
 *   onExportDrugArsenal?: () => Promise<unknown> | unknown,
 *   getSigningSummary: () => Promise<SigningSummarySnapshot | null>,
 *   onOpenDocumentSigning: () => void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createSettingsCenterModal({
  modalEl,
  getAppearance,
  onSetTheme,
  onSetDensity,
  onToggleExpand,
  onTogglePrivacy,
  getAccountStatus,
  getTasksSummary,
  onOpenAccount,
  onSyncAccount,
  onSetSyncDrafts,
  onOpenClinicalTasks,
  onOpenAiAssistant,
  getBridgeHealth,
  onProbeBridges,
  onOpenSyslabConfig,
  onOpenExalabConfig,
  onOpenFichaMedicoConfig,
  onOpenUrgenciaConfig,
  onCopyDiagnostics,
  onExportDrugArsenal,
  getSigningSummary,
  onOpenDocumentSigning,
  showToast,
}) {
  const shell = createModalShell(modalEl);

  /** @type {SettingsTabId} */
  let activeTab = "appearance";
  /** @type {BridgeHealthSnapshot | null} */
  let bridgeHealth = null;
  let bridgesLoading = false;
  let exportingArsenal = false;
  /** @type {SigningSummarySnapshot | null} */
  let signingSummary = null;
  let signingLoaded = false;

  async function refreshBridgeHealth({ probe = false } = {}) {
    bridgesLoading = true;
    render();
    try {
      if (probe) await Promise.resolve(onProbeBridges()).catch(() => {});
      bridgeHealth = await Promise.resolve(getBridgeHealth()).catch(() => null);
    } finally {
      bridgesLoading = false;
      render();
    }
  }

  async function refreshSigningSummary() {
    signingSummary = await Promise.resolve(getSigningSummary()).catch(() => null);
    signingLoaded = true;
    render();
  }

  /** @param {string} statusText */
  function bridgeTone(statusText) {
    if (/OK/i.test(statusText)) return "ok";
    if (/sin permiso|sin token/i.test(statusText)) return "warn";
    return "muted";
  }

  function renderAppearanceTab() {
    const ap = getAppearance();
    const themeChoices = [
      { value: "light", label: "Claro", icon: "sun" },
      { value: "dark", label: "Oscuro", icon: "moon" },
      { value: "auto", label: "Automático", icon: "contrast" },
    ];
    const densityChoices = [
      { value: "compact", label: "Compacta", sub: "Máxima información visible" },
      { value: "comfortable", label: "Cómoda", sub: "Texto y aire más amplio" },
    ];

    return el("div", { className: "sc-panel", dataset: { scPanel: "appearance" } }, [
      el("div", { className: "sc-group" }, [
        el("div", { className: "sc-label", text: "Tema visual" }),
        el(
          "div",
          { className: "sc-seg-row", role: "radiogroup", "aria-label": "Tema visual" },
          themeChoices.map((opt) => {
            const active = (ap.theme || "light") === opt.value;
            return el(
              "button",
              {
                type: "button",
                role: "radio",
                className: `sc-seg-btn${active ? " is-active" : ""}`,
                "aria-checked": String(active),
                dataset: { scTheme: opt.value },
                onClick: () => {
                  onSetTheme(opt.value);
                  render();
                },
              },
              [svgIcon(opt.icon, 13), el("span", { text: opt.label })]
            );
          })
        ),
      ]),
      el("div", { className: "sc-group" }, [
        el("div", { className: "sc-label", text: "Densidad de lectura" }),
        el(
          "div",
          { className: "sc-grid-2", role: "radiogroup", "aria-label": "Densidad de lectura" },
          densityChoices.map((opt) => {
            const active = (ap.density || "compact") === opt.value;
            return el(
              "button",
              {
                type: "button",
                role: "radio",
                className: `sc-card-btn${active ? " is-active" : ""}`,
                "aria-checked": String(active),
                dataset: { scDensity: opt.value },
                onClick: () => {
                  onSetDensity(opt.value);
                  render();
                },
              },
              [
                el("span", { className: "sc-card-title", text: opt.label }),
                el("span", { className: "sc-card-sub", text: opt.sub }),
              ]
            );
          })
        ),
      ]),
      el("div", { className: "sc-group" }, [
        el("div", { className: "sc-label", text: "Visor y pantalla compartida" }),
        el("div", { className: "sc-toggle-row" }, [
          el("div", { className: "sc-toggle-copy" }, [
            el("span", { className: "sc-toggle-title", text: "Visor clínico ampliado" }),
            el("span", {
              className: "sc-toggle-sub",
              text: ap.canExpand
                ? "Oculta la lista para leer la ficha a ancho completo"
                : "No aplica mientras ves la cronología continua",
            }),
          ]),
          el("button", {
            type: "button",
            className: `sc-action-btn${ap.readerExpanded ? " is-active" : ""}`,
            disabled: !ap.canExpand,
            dataset: { scToggleExpand: "1" },
            text: ap.readerExpanded ? "Vista dividida" : "Ampliar",
            onClick: () => {
              onToggleExpand();
              render();
            },
          }),
        ]),
        el("div", { className: "sc-toggle-row" }, [
          el("div", { className: "sc-toggle-copy" }, [
            el("span", { className: "sc-toggle-title", text: "Modo privacidad (Alt+P)" }),
            el("span", {
              className: "sc-toggle-sub",
              text: "Difumina nombres y RUN en pantalla; revela al pasar el cursor",
            }),
          ]),
          el("button", {
            type: "button",
            className: `sc-action-btn${ap.privacyMode ? " is-active" : ""}`,
            dataset: { scTogglePrivacy: "1" },
            text: ap.privacyMode ? "Activado" : "Activar",
            onClick: () => {
              onTogglePrivacy();
              render();
            },
          }),
        ]),
      ]),
    ]);
  }

  function renderAccountTab() {
    const acc = getAccountStatus();
    const tasks = getTasksSummary();
    const phaseLabel =
      acc.phase === "ready"
        ? `Conectada y desbloqueada (${acc.email || "Firebase"})`
        : acc.phase === "locked"
          ? `Sesión iniciada, bóveda bloqueada (${acc.email || ""})`
          : acc.phase === "signed-out"
            ? "Firebase configurado · sesión cerrada"
            : "Cuenta Firebase opcional sin configurar";

    const syncDraftsInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "checkbox",
        disabled: acc.phase !== "ready",
        dataset: { scSyncDrafts: "1" },
        onChange: async (/** @type {Event} */ e) => {
          const checked = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
          await Promise.resolve(onSetSyncDrafts(checked));
          showToast(
            checked
              ? "Borradores de preconsulta sincronizados (E2EE)"
              : "Borradores de preconsulta solo locales"
          );
          render();
        },
      })
    );
    syncDraftsInput.checked = Boolean(acc.syncDrafts);

    return el("div", { className: "sc-panel", dataset: { scPanel: "account" } }, [
      el("div", { className: "sc-status-card" }, [
        el("div", { className: "sc-status-head" }, [
          svgIcon("shield", 15),
          el("span", { className: "sc-card-title", text: "Cuenta personal Firebase (E2EE)" }),
        ]),
        el("p", { className: "sc-card-sub", text: phaseLabel }),
        el("div", { className: "sc-btn-row" }, [
          el("button", {
            type: "button",
            className: "pdf-btn primary",
            dataset: { scOpenAccount: "1" },
            text: acc.phase === "ready" ? "Administrar cuenta" : "Configurar / Desbloquear",
            onClick: () => {
              close();
              onOpenAccount();
            },
          }),
          acc.phase === "ready" &&
            el("button", {
              type: "button",
              className: "sc-action-btn",
              disabled: Boolean(acc.syncing),
              dataset: { scSyncNow: "1" },
              iconText: ["refresh", acc.syncing ? "Sincronizando…" : "Sincronizar ahora", 11],
              onClick: async () => {
                await Promise.resolve(onSyncAccount());
                showToast("Sincronización completada");
                render();
              },
            }),
        ]),
      ]),
      el("div", { className: "sc-status-card" }, [
        el("div", { className: "sc-toggle-row" }, [
          el("div", { className: "sc-toggle-copy" }, [
            el("span", { className: "sc-toggle-title", text: "Pendientes clínicos (cifrados)" }),
            el("span", {
              className: "sc-toggle-sub",
              text:
                acc.phase === "ready"
                  ? `${tasks.openCount} abierto${tasks.openCount === 1 ? "" : "s"}${
                      tasks.urgentCount > 0 ? ` · ${tasks.urgentCount} urgente${tasks.urgentCount === 1 ? "" : "s"}` : ""
                    }`
                  : "Requiere cuenta desbloqueada para leer o sincronizar",
            }),
          ]),
          el("button", {
            type: "button",
            className: "sc-action-btn",
            dataset: { scOpenTasks: "1" },
            text: "Abrir lista",
            onClick: () => {
              close();
              onOpenClinicalTasks();
            },
          }),
        ]),
        el("label", { className: "sc-check-row" }, [
          syncDraftsInput,
          el("span", {
            text: "Subir borradores cifrados de preconsulta a mi cuenta Firebase",
          }),
        ]),
      ]),
    ]);
  }

  function renderAiTab() {
    return el("div", { className: "sc-panel", dataset: { scPanel: "ai" } }, [
      el("div", { className: "sc-status-card" }, [
        el("div", { className: "sc-status-head" }, [
          svgIcon("spark", 15),
          el("span", { className: "sc-card-title", text: "Asistente IA clínico (0 PHI)" }),
        ]),
        el("p", {
          className: "sc-card-sub",
          text: "Desidentifica automáticamente nombre, RUN, teléfono y dirección antes de copiar o consultar APIs (Claude, OpenAI, DeepSeek). Las claves API se protegen en bóveda cifrada por PIN.",
        }),
        el("div", { className: "sc-btn-row" }, [
          el("button", {
            type: "button",
            className: "pdf-btn primary",
            dataset: { scOpenAi: "1" },
            text: "Abrir Asistente y claves IA",
            onClick: () => {
              close();
              onOpenAiAssistant();
            },
          }),
        ]),
      ]),
    ]);
  }

  function renderBridgesTab() {
    const items = [
      {
        label: "SYSLAB HHR",
        value: bridgesLoading ? "Comprobando…" : bridgeHealth?.syslab || "Sin comprobar",
        onConfig: () => {
          close();
          onOpenSyslabConfig();
        },
      },
      {
        label: "Exalab SSMO",
        value: bridgesLoading ? "Comprobando…" : bridgeHealth?.exalab || "Sin comprobar",
        onConfig: () => {
          close();
          onOpenExalabConfig();
        },
      },
      {
        label: "Imágenes MMRAD",
        value: bridgesLoading ? "Comprobando…" : bridgeHealth?.mmrad || "Sin comprobar",
        onConfig: null,
      },
      {
        label: "Hospitalización (Ficha Médico)",
        value: bridgesLoading ? "Comprobando…" : bridgeHealth?.fichamedico || "Sin comprobar",
        onConfig:
          typeof onOpenFichaMedicoConfig === "function"
            ? () => {
                close();
                onOpenFichaMedicoConfig();
              }
            : null,
      },
      {
        label: "Urgencias DAU (SaludEnRed)",
        value: bridgesLoading ? "Comprobando…" : bridgeHealth?.urgencia || "Sin comprobar",
        onConfig:
          typeof onOpenUrgenciaConfig === "function"
            ? () => {
                close();
                onOpenUrgenciaConfig();
              }
            : null,
      },
    ];

    return el("div", { className: "sc-panel", dataset: { scPanel: "bridges" } }, [
      el(
        "div",
        { className: "sc-group" },
        items.map((item) =>
          el("div", { className: "sc-bridge-row" }, [
            el("div", { className: "sc-toggle-copy" }, [
              el("span", { className: "sc-toggle-title", text: item.label }),
              el("span", {
                className: `sc-bridge-badge tone-${bridgeTone(item.value)}`,
                text: item.value,
              }),
            ]),
            item.onConfig &&
              el("button", {
                type: "button",
                className: "sc-action-btn",
                text: "Configurar",
                onClick: item.onConfig,
              }),
          ])
        )
      ),
      el("div", { className: "sc-btn-row" }, [
        el("button", {
          type: "button",
          className: "pdf-btn primary",
          disabled: bridgesLoading,
          dataset: { scCheckBridges: "1" },
          iconText: ["refresh", bridgesLoading ? "Comprobando…" : "Comprobar puentes", 11],
          onClick: () => void refreshBridgeHealth({ probe: true }),
        }),
        el("button", {
          type: "button",
          className: "sc-action-btn",
          dataset: { scCopyDiag: "1" },
          iconText: ["copy", "Diagnóstico sin PHI", 11],
          onClick: () => onCopyDiagnostics(),
        }),
      ]),
      typeof onExportDrugArsenal === "function" &&
        el("div", { className: "sc-status-card" }, [
          el("div", { className: "sc-status-head" }, [
            svgIcon("pill", 15),
            el("span", { className: "sc-card-title", text: "Arsenal farmacológico (Eloísa)" }),
          ]),
          el("p", {
            className: "sc-card-sub",
            text: "Descarga el vademécum activo de tu establecimiento en Excel (.xlsx) con sugerencias de nombres breves para ficha y pacientes.",
          }),
          el("div", { className: "sc-btn-row" }, [
            el("button", {
              type: "button",
              className: "sc-action-btn",
              disabled: exportingArsenal,
              dataset: { scExportArsenal: "1" },
              iconText: [
                "download",
                exportingArsenal ? "Descargando arsenal…" : "Descargar Arsenal (.xlsx)",
                11,
              ],
              onClick: async () => {
                if (exportingArsenal) return;
                exportingArsenal = true;
                render();
                try {
                  await onExportDrugArsenal();
                } finally {
                  exportingArsenal = false;
                  render();
                }
              },
            }),
          ]),
        ]),
    ]);
  }

  function renderSigningTab() {
    const sig = signingSummary;
    return el("div", { className: "sc-panel", dataset: { scPanel: "signing" } }, [
      el("div", { className: "sc-status-card" }, [
        el("div", { className: "sc-status-head" }, [
          svgIcon("edit", 15),
          el("span", { className: "sc-card-title", text: "Firma, timbre y membrete" }),
        ]),
        el("p", {
          className: "sc-card-sub",
          text: !signingLoaded
            ? "Cargando perfil profesional…"
            : sig
              ? `Firmas cargadas: ${sig.signatureCount} · Timbres: ${sig.stampCount} · Membrete: ${sig.variant === "neutral" ? "Neutro" : "Hospital Hanga Roa"} · Hoja: ${sig.pageSize.toUpperCase()}`
              : "Sin perfil de firma cargado todavía para este profesional.",
        }),
        sig?.subtitle &&
          el("p", { className: "sc-card-sub", text: `Subtítulo: ${sig.subtitle}` }),
        el("div", { className: "sc-btn-row" }, [
          el("button", {
            type: "button",
            className: "pdf-btn primary",
            dataset: { scOpenSigning: "1" },
            text: "Editar firma y membrete",
            onClick: () => {
              close();
              onOpenDocumentSigning();
            },
          }),
        ]),
      ]),
    ]);
  }

  function renderShortcutsTab() {
    return el("div", { className: "sc-panel", dataset: { scPanel: "shortcuts" } }, [
      el(
        "div",
        { className: "sc-shortcuts-list" },
        SHORTCUT_ITEMS.map((item) =>
          el("div", { className: "sc-shortcut-row" }, [
            el("kbd", { className: "sc-kbd", text: item.keys }),
            el("span", { className: "sc-shortcut-desc", text: item.desc }),
          ])
        )
      ),
    ]);
  }

  function renderActivePanel() {
    if (activeTab === "account") return renderAccountTab();
    if (activeTab === "ai") return renderAiTab();
    if (activeTab === "bridges") return renderBridgesTab();
    if (activeTab === "signing") return renderSigningTab();
    if (activeTab === "shortcuts") return renderShortcutsTab();
    return renderAppearanceTab();
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        type: "button",
        className: "pdf-btn back-nav-btn",
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: () => close(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Centro de Ajustes" }),
        el("span", { className: "order-modal-patient", text: "Preferencias, cuenta, puentes y atajos" }),
      ]),
    ]);

    const tabBar = el(
      "div",
      { className: "sc-tabs", role: "tablist", "aria-label": "Secciones de ajustes" },
      SETTINGS_CENTER_TABS.map((tab) => {
        const active = activeTab === tab.id;
        return el(
          "button",
          {
            type: "button",
            role: "tab",
            className: `sc-tab${active ? " is-active" : ""}`,
            "aria-selected": String(active),
            dataset: { scTab: tab.id },
            onClick: () => {
              activeTab = tab.id;
              render();
              if (tab.id === "bridges" && !bridgeHealth && !bridgesLoading) {
                void refreshBridgeHealth({ probe: false });
              } else if (tab.id === "signing" && !signingLoaded) {
                void refreshSigningSummary();
              }
            },
          },
          [svgIcon(tab.icon, 11), el("span", { text: tab.label })]
        );
      })
    );

    const body = el("div", { className: "order-modal-body sc-body" }, [tabBar, renderActivePanel()]);
    modalEl.replaceChildren(header, body);
  }

  /** @param {SettingsTabId} [initialTab] */
  function open(initialTab = "appearance") {
    if (!modalEl) return;
    activeTab = initialTab;
    bridgeHealth = null;
    signingLoaded = false;
    shell.show();
    render();
    if (activeTab === "bridges") void refreshBridgeHealth({ probe: false });
    if (activeTab === "signing") void refreshSigningSummary();
  }

  function close() {
    shell.hide();
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
    refreshIfOpen: () => {
      if (shell.isOpen()) render();
    },
  };
}
