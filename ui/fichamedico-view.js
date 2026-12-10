/**
 * Stateless DOM view builders for the Ficha Médico Hospitalization Reports modal.
 * Strictly XSS-safe (`el` + `svgIcon` + `textContent`; zero `innerHTML`, zero `any`).
 */
import { el, svgIcon } from "./dom.js";
import {
  HOSPITALIZATION_REPORT_TYPES,
  formatHospitalizationPeriod,
  buildHospitalizationHistoryWebUrl,
} from "../lib/clinical/fichamedico.js";

/**
 * @import { HospitalizationEpisode, HospitalizationReportType } from "../lib/clinical/fichamedico.js"
 * @import { FichaMedicoCredMetadata, FichaMedicoCredStorageMode, FichaMedicoSessionRecord } from "./fichamedico-vault.js"
 * @typedef {{ roleId: number, roleName: string }} FacilityRoleChoice
 * @typedef {{ facilityId: number, facilityName: string, domain: string, roles: FacilityRoleChoice[] }} FacilityChoice
 */

/**
 * Builds the top navigation bar of the Ficha Médico modal.
 * @param {{
 *   patientName: string,
 *   rutDisplay: string,
 *   loading: boolean,
 *   configExpanded: boolean,
 *   statusBadge: string,
 *   onClose: () => void,
 *   onRefresh: () => void,
 *   onToggleConfig: () => void,
 *   onOpenPortal: () => void,
 * }} opts
 */
export function buildFichaMedicoHeader({
  patientName,
  rutDisplay,
  loading,
  configExpanded,
  statusBadge,
  onClose,
  onRefresh,
  onToggleConfig,
  onOpenPortal,
}) {
  return el("div", { className: "pdf-modal-bar modal-bar-primary fm-header-bar" }, [
    el("button", {
      className: "pdf-btn back-nav-btn",
      type: "button",
      title: "Volver a la ficha (Esc)",
      "aria-label": "Volver",
      dataset: { fichamedicoAction: "close" },
      iconText: ["arrowLeft", "Volver", 12],
      onClick: onClose,
    }),
    el("div", { className: "pdf-modal-title-wrap" }, [
      el("span", { className: "pdf-modal-title" }, [
        svgIcon("hospital", 13),
        el("span", { text: " Hospitalización" }),
      ]),
      (patientName || rutDisplay) &&
        el("span", {
          className: "mmrad-header-patient phi pii",
          text: [patientName, rutDisplay].filter(Boolean).join(" · "),
        }),
    ]),
    el("div", { className: "pdf-modal-actions" }, [
      statusBadge && el("span", { className: "fm-status-pill", text: statusBadge }),
      el(
        "button",
        {
          className: "pdf-btn",
          type: "button",
          disabled: loading,
          title: "Actualizar informes de hospitalización",
          "aria-label": "Actualizar informes de hospitalización",
          dataset: { fichamedicoAction: "refresh" },
          onClick: onRefresh,
        },
        [svgIcon("refresh", 12)]
      ),
      el(
        "button",
        {
          className: `pdf-btn${configExpanded ? " is-active" : ""}`,
          type: "button",
          title: "Configurar sesión y credenciales cifradas de Ficha Médico",
          "aria-label": "Configurar Ficha Médico",
          "aria-expanded": String(configExpanded),
          dataset: { fichamedicoAction: "toggle-config" },
          onClick: onToggleConfig,
        },
        [svgIcon("lock", 12)]
      ),
      el(
        "button",
        {
          className: "pdf-btn",
          type: "button",
          title: "Abrir portal fichamedico.rayensalud.cl en pestaña nueva",
          "aria-label": "Abrir portal Ficha Médico",
          dataset: { fichamedicoAction: "portal" },
          onClick: onOpenPortal,
        },
        [svgIcon("external", 12)]
      ),
    ]),
  ]);
}

/**
 * Builds the encrypted credentials / browser-session / facility-picker / MFA panel.
 * @param {{
 *   hasPermission: boolean,
 *   activeSession: FichaMedicoSessionRecord | null,
 *   credMeta: FichaMedicoCredMetadata,
 *   draftUser: string,
 *   draftPassword: string,
 *   draftStorageMode: FichaMedicoCredStorageMode,
 *   authBusy: boolean,
 *   authNotice: string,
 *   authNoticeTone: "info" | "ok" | "error",
 *   pendingFacilities: FacilityChoice[],
 *   selectedFacilityId: number,
 *   selectedRoleId: number,
 *   mfaRequired: boolean,
 *   mfaCode: string,
 *   onRequestPermission: () => void,
 *   onProbeBrowser: () => void,
 *   onUserInput: (val: string) => void,
 *   onPasswordInput: (val: string) => void,
 *   onStorageModeChange: (mode: FichaMedicoCredStorageMode) => void,
 *   onSubmitCredentials: () => void,
 *   onClearCredentials: () => void,
 *   onFacilityChange: (facId: number) => void,
 *   onRoleChange: (roleId: number) => void,
 *   onSubmitFacility: () => void,
 *   onMfaCodeInput: (code: string) => void,
 *   onSubmitMfa: () => void,
 *   onCancelInteractive: () => void,
 * }} opts
 */
export function buildFichaMedicoAuthCard(opts) {
  const {
    hasPermission,
    activeSession,
    credMeta,
    draftUser,
    draftPassword,
    draftStorageMode,
    authBusy,
    authNotice,
    authNoticeTone,
    pendingFacilities,
    selectedFacilityId,
    selectedRoleId,
    mfaRequired,
    mfaCode,
  } = opts;

  if (!hasPermission) {
    return el("section", { className: "fm-auth-card" }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("shield", 14),
        el("span", { text: "Permiso requerido para Ficha Médico" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Autoriza el acceso opcional a fichamedico.rayensalud.cl para consultar y descargar epicrisis e informes de hospitalización.",
      }),
      el("div", { className: "fm-auth-actions" }, [
        el("button", {
          className: "pdf-btn primary",
          type: "button",
          disabled: authBusy,
          dataset: { fichamedicoAction: "grant-permission" },
          text: "Autorizar acceso a Ficha Médico",
          onClick: opts.onRequestPermission,
        }),
      ]),
    ]);
  }

  if (mfaRequired) {
    return el("section", { className: "fm-auth-card" }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("shield", 14),
        el("span", { text: "Verificación multifactor (Authenticator)" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Ingresa el código de 6 dígitos de tu aplicación autenticadora para completar el acceso a Ficha Médico.",
      }),
      el("div", { className: "fm-field-row" }, [
        el("input", {
          className: "fm-input",
          type: "text",
          inputMode: "numeric",
          maxLength: 6,
          placeholder: "Ej. 123456",
          value: mfaCode,
          disabled: authBusy,
          "aria-label": "Código de verificación de 6 dígitos",
          dataset: { fichamedicoInput: "mfa" },
          onInput: (/** @type {Event} */ e) => {
            opts.onMfaCodeInput(/** @type {HTMLInputElement} */ (e.target).value);
          },
        }),
      ]),
      authNotice && el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
      el("div", { className: "fm-auth-actions" }, [
        el("button", {
          className: "pdf-btn primary",
          type: "button",
          disabled: authBusy || !/^\d{6}$/.test(mfaCode.trim()),
          dataset: { fichamedicoAction: "submit-mfa" },
          text: authBusy ? "Verificando…" : "Verificar código",
          onClick: opts.onSubmitMfa,
        }),
        el("button", {
          className: "pdf-btn",
          type: "button",
          disabled: authBusy,
          text: "Cancelar",
          onClick: opts.onCancelInteractive,
        }),
      ]),
    ]);
  }

  if (pendingFacilities.length > 0) {
    const activeFac =
      pendingFacilities.find((f) => f.facilityId === selectedFacilityId) || pendingFacilities[0];
    const roles = activeFac ? activeFac.roles : [];
    return el("section", { className: "fm-auth-card" }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("hospital", 14),
        el("span", { text: "Selecciona tu establecimiento y rol" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Esta selección se guardará cifrada junto a tu cuenta para los próximos inicios automáticos.",
      }),
      el("label", { className: "fm-field" }, [
        el("span", { className: "fm-field-label", text: "Establecimiento" }),
        el(
          "select",
          {
            className: "fm-input",
            disabled: authBusy,
            dataset: { fichamedicoSelect: "facility" },
            onChange: (/** @type {Event} */ e) => {
              opts.onFacilityChange(Number(/** @type {HTMLSelectElement} */ (e.target).value));
            },
          },
          pendingFacilities.map((f) =>
            el("option", {
              value: String(f.facilityId),
              selected: f.facilityId === (activeFac?.facilityId || 0),
              text: f.facilityName,
            })
          )
        ),
      ]),
      el("label", { className: "fm-field" }, [
        el("span", { className: "fm-field-label", text: "Rol clínico" }),
        el(
          "select",
          {
            className: "fm-input",
            disabled: authBusy,
            dataset: { fichamedicoSelect: "role" },
            onChange: (/** @type {Event} */ e) => {
              opts.onRoleChange(Number(/** @type {HTMLSelectElement} */ (e.target).value));
            },
          },
          roles.map((r) =>
            el("option", {
              value: String(r.roleId),
              selected: r.roleId === selectedRoleId,
              text: r.roleName,
            })
          )
        ),
      ]),
      authNotice && el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
      el("div", { className: "fm-auth-actions" }, [
        el("button", {
          className: "pdf-btn primary",
          type: "button",
          disabled: authBusy,
          dataset: { fichamedicoAction: "submit-facility" },
          text: authBusy ? "Ingresando…" : "Guardar y conectar",
          onClick: opts.onSubmitFacility,
        }),
        el("button", {
          className: "pdf-btn",
          type: "button",
          disabled: authBusy,
          text: "Cancelar",
          onClick: opts.onCancelInteractive,
        }),
      ]),
    ]);
  }

  const savedSummaryParts = [];
  if (credMeta.hasSavedCredentials) {
    savedSummaryParts.push(
      credMeta.storageMode === "local" ? "Cifrado AES-256 en este navegador" : "En RAM de esta sesión"
    );
    if (credMeta.userHint) savedSummaryParts.push(credMeta.userHint);
    if (credMeta.facilityName) savedSummaryParts.push(credMeta.facilityName);
    if (credMeta.roleName) savedSummaryParts.push(credMeta.roleName);
  }

  return el("section", { className: "fm-auth-card" }, [
    el("div", { className: "fm-auth-header" }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("lock", 13),
        el("span", { text: "Acceso a Ficha Médico (Hospitalizados)" }),
      ]),
      activeSession &&
        el("span", {
          className: "fm-badge-ok",
          text: activeSession.source === "browser" ? "Sesión navegador" : "Sesión activa",
        }),
    ]),
    el("p", {
      className: "fm-auth-copy",
      text: "Registra tus credenciales una sola vez: se cifran con AES-256-GCM en este navegador (nunca se sincronizan ni guardan en texto plano) y renuevan la sesión automáticamente. También puedes usar una sesión ya abierta en Chrome.",
    }),
    savedSummaryParts.length > 0 &&
      el("div", { className: "fm-saved-banner" }, [
        svgIcon("shield", 12),
        el("span", { text: savedSummaryParts.join(" · ") }),
      ]),
    el(
      "form",
      {
        className: "fm-auth-form",
        onSubmit: (/** @type {Event} */ e) => {
          e.preventDefault();
          opts.onSubmitCredentials();
        },
      },
      [
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Usuario Ficha Médico" }),
          el("input", {
            className: "fm-input",
            type: "text",
            autocomplete: "username",
            placeholder: credMeta.hasSavedCredentials ? "Nuevo usuario (opcional para actualizar)" : "Tu usuario Rayen",
            value: draftUser,
            disabled: authBusy,
            dataset: { fichamedicoInput: "user" },
            onInput: (/** @type {Event} */ e) => {
              opts.onUserInput(/** @type {HTMLInputElement} */ (e.target).value);
            },
          }),
        ]),
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Contraseña" }),
          el("input", {
            className: "fm-input",
            type: "password",
            autocomplete: "current-password",
            placeholder: credMeta.hasSavedCredentials ? "•••••••• (guardada cifrada)" : "Tu contraseña Rayen",
            value: draftPassword,
            disabled: authBusy,
            dataset: { fichamedicoInput: "password" },
            onInput: (/** @type {Event} */ e) => {
              opts.onPasswordInput(/** @type {HTMLInputElement} */ (e.target).value);
            },
          }),
        ]),
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Persistencia de credenciales" }),
          el(
            "select",
            {
              className: "fm-input",
              disabled: authBusy,
              dataset: { fichamedicoSelect: "storage-mode" },
              onChange: (/** @type {Event} */ e) => {
                const v = /** @type {HTMLSelectElement} */ (e.target).value;
                opts.onStorageModeChange(v === "session" ? "session" : "local");
              },
            },
            [
              el("option", {
                value: "local",
                selected: draftStorageMode === "local",
                text: "Recordar cifrado AES-256 (auto-conexión)",
              }),
              el("option", {
                value: "session",
                selected: draftStorageMode === "session",
                text: "Solo esta sesión en RAM (PC compartido)",
              }),
            ]
          ),
        ]),
        authNotice &&
          el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
        el("div", { className: "fm-auth-actions" }, [
          el("button", {
            className: "pdf-btn primary",
            type: "submit",
            disabled: authBusy,
            dataset: { fichamedicoAction: "save-login" },
            text: authBusy ? "Conectando…" : "Conectar y guardar cifrado",
          }),
          el("button", {
            className: "pdf-btn",
            type: "button",
            disabled: authBusy,
            dataset: { fichamedicoAction: "probe-browser" },
            title: "Detectar si ya tienes fichamedico.rayensalud.cl abierto en Chrome",
            text: "Usar sesión Chrome",
            onClick: opts.onProbeBrowser,
          }),
          credMeta.hasSavedCredentials &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              disabled: authBusy,
              dataset: { fichamedicoAction: "clear-creds" },
              text: "Borrar credenciales",
              onClick: opts.onClearCredentials,
            }),
        ]),
      ]
    ),
  ]);
}

/**
 * Builds the list of hospitalization episodes with 1-click official PDF buttons,
 * text copy, optional Anamnesis insertion, and external portal link.
 * @param {{
 *   episodes: readonly HospitalizationEpisode[],
 *   loading: boolean,
 *   errorMsg: string,
 *   busyKeys: ReadonlySet<string>,
 *   canSendToAnamnesis: boolean,
 *   hasContext: boolean,
 *   onOpenPdf: (ep: HospitalizationEpisode, type: HospitalizationReportType) => void,
 *   onCopyText: (ep: HospitalizationEpisode) => void,
 *   onSendToAnamnesis: (ep: HospitalizationEpisode) => void,
 *   onOpenExternal: (url: string) => void,
 * }} opts
 */
export function buildFichaMedicoEpisodesBody({
  episodes,
  loading,
  errorMsg,
  busyKeys,
  canSendToAnamnesis,
  hasContext,
  onOpenPdf,
  onCopyText,
  onSendToAnamnesis,
  onOpenExternal,
}) {
  if (!hasContext) {
    return el("div", {
      className: "fm-empty",
      text: "Selecciona un paciente con RUN válido para consultar sus informes de hospitalización.",
    });
  }
  if (loading) {
    return el("div", { className: "pdf-status" }, [
      el("span", { className: "spinner", "aria-hidden": "true" }),
      el("span", { text: "Buscando informes de hospitalización en Ficha Médico…" }),
    ]);
  }
  if (errorMsg) {
    return el("div", { className: "inline-error", role: "alert", text: errorMsg });
  }
  if (!episodes.length) {
    return el("div", {
      className: "fm-empty",
      text: "No se encontraron hospitalizaciones registradas para este paciente en Ficha Médico.",
    });
  }

  return el(
    "div",
    { className: "fm-episodes-list" },
    episodes.map((ep) => {
      const period = formatHospitalizationPeriod(ep);
      const webUrl = buildHospitalizationHistoryWebUrl(ep);
      const copyKey = `${ep.encId}:copy`;
      const anamKey = `${ep.encId}:anamnesis`;
      return el("article", { className: "fm-episode-card", dataset: { fmEpisode: ep.encId } }, [
        el("div", { className: "fm-episode-head" }, [
          el("span", {
            className: `badge ${ep.active ? "badge-amber" : "badge-teal"}`,
            text: ep.active ? "Hospitalizado (en curso)" : "Alta médica",
          }),
          el("span", { className: "fm-episode-period", text: period }),
          el("span", { className: "fm-episode-id", text: `#${ep.encId}` }),
        ]),
        el(
          "div",
          { className: "fm-report-buttons" },
          HOSPITALIZATION_REPORT_TYPES.map((rt, idx) => {
            const key = `${ep.encId}:${rt.id}`;
            const isBusy = busyKeys.has(key);
            return el(
              "button",
              {
                className: `pdf-btn fm-report-btn${idx === 0 ? " primary" : ""}`,
                type: "button",
                disabled: isBusy,
                title: rt.description,
                dataset: { fmReport: rt.id, fmEncId: ep.encId },
                onClick: () => onOpenPdf(ep, rt.id),
              },
              [
                svgIcon(idx === 0 ? "printer" : "fileText", 12),
                el("span", { text: isBusy ? "Cargando…" : rt.label }),
              ]
            );
          })
        ),
        el("div", { className: "fm-episode-secondary" }, [
          el(
            "button",
            {
              className: "fm-link-btn",
              type: "button",
              disabled: busyKeys.has(copyKey),
              title: "Extraer texto de la epicrisis médica y copiarlo al portapapeles",
              dataset: { fmCopy: ep.encId },
              onClick: () => onCopyText(ep),
            },
            [svgIcon("copy", 11), el("span", { text: busyKeys.has(copyKey) ? "Extrayendo…" : "Copiar epicrisis" })]
          ),
          canSendToAnamnesis &&
            el(
              "button",
              {
                className: "fm-link-btn is-accent",
                type: "button",
                disabled: busyKeys.has(anamKey),
                title: "Insertar extracto de la epicrisis en la anamnesis de tu atención abierta",
                dataset: { fmAnamnesis: ep.encId },
                onClick: () => onSendToAnamnesis(ep),
              },
              [svgIcon("edit", 11), el("span", { text: busyKeys.has(anamKey) ? "Preparando…" : "A Anamnesis" })]
            ),
          el(
            "button",
            {
              className: "fm-link-btn",
              type: "button",
              title: "Abrir historial del episodio en fichamedico.rayensalud.cl",
              dataset: { fmExternal: ep.encId },
              onClick: () => onOpenExternal(webUrl),
            },
            [svgIcon("external", 11), el("span", { text: "Abrir en Ficha Médico" })]
          ),
        ]),
      ]);
    })
  );
}
