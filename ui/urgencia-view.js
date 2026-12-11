/**
 * Stateless DOM view builders for the Urgencias SaludEnRed (DAU) modal.
 * Strictly XSS-safe (`el` + `svgIcon` + `textContent`; zero `innerHTML`, zero `any`).
 */
import { el, svgIcon } from "./dom.js";
import {
  URGENCIA_HOME_URL,
  formatDauDateTime,
  formatDauEsiLabel,
} from "../lib/clinical/urgencia.js";

/**
 * @import { UrgenciaDauEpisode } from "../lib/clinical/urgencia.js"
 * @import { UrgenciaCredMetadata, UrgenciaCredStorageMode, UrgenciaSessionRecord } from "./urgencia-vault.js"
 * @typedef {{ id: string, professionTypeId: number, staffId: number, facilityId: number, facilityName: string, profileId: number, roleName: string, label: string }} UrgenciaProfileChoice
 */

/**
 * Top navigation bar for the Urgencias DAU modal.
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
export function buildUrgenciaHeader({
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
      dataset: { urgenciaAction: "close" },
      iconText: ["arrowLeft", "Volver", 12],
      onClick: onClose,
    }),
    el("div", { className: "pdf-modal-title-wrap" }, [
      el("span", { className: "pdf-modal-title" }, [
        svgIcon("pulse", 13),
        el("span", { text: " Urgencias · DAU" }),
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
          title: "Actualizar atenciones DAU de Urgencias",
          "aria-label": "Actualizar informes DAU",
          dataset: { urgenciaAction: "refresh" },
          onClick: onRefresh,
        },
        [svgIcon("refresh", 12)]
      ),
      el(
        "button",
        {
          className: `pdf-btn${configExpanded ? " is-active" : ""}`,
          type: "button",
          title: "Configurar sesión y credenciales cifradas de Urgencias",
          "aria-label": "Configurar Urgencias DAU",
          "aria-expanded": String(configExpanded),
          dataset: { urgenciaAction: "toggle-config" },
          onClick: onToggleConfig,
        },
        [svgIcon("lock", 12)]
      ),
      el(
        "button",
        {
          className: "pdf-btn",
          type: "button",
          title: "Abrir portal urgencia.saludenred.cl en pestaña nueva",
          "aria-label": "Abrir portal Urgencias",
          dataset: { urgenciaAction: "portal" },
          onClick: onOpenPortal,
        },
        [svgIcon("external", 12)]
      ),
    ]),
  ]);
}

/**
 * Encrypted credentials / profile-picker / MFA OTP setup card for Urgencias SaludEnRed.
 * @param {{
 *   hasPermission: boolean,
 *   activeSession: UrgenciaSessionRecord | null,
 *   credMeta: UrgenciaCredMetadata,
 *   draftDomain: string,
 *   draftUser: string,
 *   draftPassword: string,
 *   draftStorageMode: UrgenciaCredStorageMode,
 *   authBusy: boolean,
 *   authNotice: string,
 *   authNoticeTone: "info" | "ok" | "error",
 *   pendingChoices: UrgenciaProfileChoice[],
 *   selectedChoiceId: string,
 *   mfaRequired: boolean,
 *   mfaCode: string,
 *   onRequestPermission: () => void,
 *   onDomainInput: (val: string) => void,
 *   onUserInput: (val: string) => void,
 *   onPasswordInput: (val: string) => void,
 *   onStorageModeChange: (mode: UrgenciaCredStorageMode) => void,
 *   onSubmitCredentials: () => void,
 *   onClearCredentials: () => void,
 *   onChoiceChange: (id: string) => void,
 *   onSubmitProfile: () => void,
 *   onMfaCodeInput: (code: string) => void,
 *   onSubmitMfa: () => void,
 *   onCancelInteractive: () => void,
 * }} opts
 */
export function buildUrgenciaAuthCard(opts) {
  const {
    hasPermission,
    activeSession,
    credMeta,
    draftDomain,
    draftUser,
    draftPassword,
    draftStorageMode,
    authBusy,
    authNotice,
    authNoticeTone,
    pendingChoices,
    selectedChoiceId,
    mfaRequired,
    mfaCode,
  } = opts;

  if (!hasPermission) {
    return el("section", { className: "fm-auth-card", dataset: { urgenciaStep: "permission" } }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("shield", 14),
        el("span", { text: "Autorizar acceso a Urgencias SaludEnRed" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Para consultar atenciones y descargar el DAU oficial en PDF, autoriza una sola vez el permiso opcional para api.saludenred.cl.",
      }),
      authNotice &&
        el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
      el("div", { className: "fm-auth-actions" }, [
        el("button", {
          className: "pdf-btn primary",
          type: "button",
          disabled: authBusy,
          dataset: { urgenciaAction: "grant-permission" },
          text: authBusy ? "Autorizando…" : "Autorizar api.saludenred.cl",
          onClick: opts.onRequestPermission,
        }),
      ]),
    ]);
  }

  if (mfaRequired) {
    return el("section", { className: "fm-auth-card", dataset: { urgenciaStep: "mfa" } }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("shield", 14),
        el("span", { text: "Verificación en dos pasos (MFA)" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Rayen Urgencias solicita el código de 6 dígitos de tu aplicación autenticadora para completar la conexión.",
      }),
      el(
        "form",
        {
          className: "fm-auth-form",
          onSubmit: (/** @type {Event} */ e) => {
            e.preventDefault();
            opts.onSubmitMfa();
          },
        },
        [
          el("label", { className: "fm-field" }, [
            el("span", { className: "fm-field-label", text: "Código de 6 dígitos" }),
            el("input", {
              className: "fm-input",
              type: "text",
              inputMode: "numeric",
              autocomplete: "one-time-code",
              maxLength: 6,
              placeholder: "000000",
              value: mfaCode,
              disabled: authBusy,
              dataset: { urgenciaInput: "mfa-code" },
              onInput: (/** @type {Event} */ e) =>
                opts.onMfaCodeInput(/** @type {HTMLInputElement} */ (e.target).value),
            }),
          ]),
          authNotice &&
            el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
          el("div", { className: "fm-auth-actions" }, [
            el("button", {
              className: "pdf-btn primary",
              type: "submit",
              disabled: authBusy,
              dataset: { urgenciaAction: "submit-mfa" },
              text: authBusy ? "Verificando…" : "Validar código",
            }),
            el("button", {
              className: "pdf-btn",
              type: "button",
              disabled: authBusy,
              dataset: { urgenciaAction: "cancel-interactive" },
              text: "Cancelar",
              onClick: opts.onCancelInteractive,
            }),
          ]),
        ]
      ),
    ]);
  }

  if (pendingChoices.length > 0) {
    return el("section", { className: "fm-auth-card", dataset: { urgenciaStep: "profile" } }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("pulse", 14),
        el("span", { text: "Seleccionar establecimiento y perfil clínico" }),
      ]),
      el("p", {
        className: "fm-auth-copy",
        text: "Elige tu perfil de Urgencias. Se recordará cifrado para no pedirlo en las siguientes sesiones.",
      }),
      el(
        "form",
        {
          className: "fm-auth-form",
          onSubmit: (/** @type {Event} */ e) => {
            e.preventDefault();
            opts.onSubmitProfile();
          },
        },
        [
          el("label", { className: "fm-field" }, [
            el("span", { className: "fm-field-label", text: "Establecimiento · Perfil" }),
            el(
              "select",
              {
                className: "fm-input",
                disabled: authBusy,
                dataset: { urgenciaSelect: "profile" },
                onChange: (/** @type {Event} */ e) =>
                  opts.onChoiceChange(/** @type {HTMLSelectElement} */ (e.target).value),
              },
              pendingChoices.map((c) =>
                el("option", {
                  value: c.id,
                  selected: c.id === selectedChoiceId,
                  text: c.label,
                })
              )
            ),
          ]),
          authNotice &&
            el("div", { className: `fm-notice is-${authNoticeTone}`, role: "status", text: authNotice }),
          el("div", { className: "fm-auth-actions" }, [
            el("button", {
              className: "pdf-btn primary",
              type: "submit",
              disabled: authBusy,
              dataset: { urgenciaAction: "submit-profile" },
              text: authBusy ? "Conectando…" : "Confirmar perfil",
            }),
            el("button", {
              className: "pdf-btn",
              type: "button",
              disabled: authBusy,
              dataset: { urgenciaAction: "cancel-interactive" },
              text: "Volver",
              onClick: opts.onCancelInteractive,
            }),
          ]),
        ]
      ),
    ]);
  }

  const savedSummary = credMeta.hasSavedCredentials
    ? [
        credMeta.storageMode === "local" ? "Cifrado AES-256 en este navegador" : "Guardado solo en RAM (sesión)",
        credMeta.domain,
        credMeta.userHint,
        credMeta.facilityName,
        credMeta.roleName,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return el("section", { className: "fm-auth-card", dataset: { urgenciaStep: "credentials" } }, [
    el("div", { className: "fm-auth-header" }, [
      el("div", { className: "fm-auth-title" }, [
        svgIcon("lock", 14),
        el("span", { text: "Acceso a Urgencias SaludEnRed (DAU)" }),
      ]),
      activeSession && el("span", { className: "fm-badge-ok", text: "Sesión activa" }),
    ]),
    el("p", {
      className: "fm-auth-copy",
      text: "Registra tu dominio, usuario y contraseña una sola vez: se cifran con AES-256-GCM en este navegador (nunca en texto plano ni sincronizados) y renuevan el acceso automáticamente para descargar los DAU.",
    }),
    savedSummary &&
      el("div", { className: "fm-saved-banner" }, [
        svgIcon("shield", 12),
        el("span", { text: savedSummary }),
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
          el("span", { className: "fm-field-label", text: "Dominio / Establecimiento" }),
          el("input", {
            className: "fm-input",
            type: "text",
            autocomplete: "organization",
            placeholder: "Hangaroa",
            value: draftDomain,
            disabled: authBusy,
            dataset: { urgenciaInput: "domain" },
            onInput: (/** @type {Event} */ e) =>
              opts.onDomainInput(/** @type {HTMLInputElement} */ (e.target).value),
          }),
        ]),
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Usuario Urgencias (RUN sin puntos ni guion)" }),
          el("input", {
            className: "fm-input",
            type: "text",
            autocomplete: "username",
            placeholder: credMeta.hasSavedCredentials
              ? "Nuevo usuario (opcional para actualizar)"
              : "Ej: 12345678k",
            value: draftUser,
            disabled: authBusy,
            dataset: { urgenciaInput: "user" },
            onInput: (/** @type {Event} */ e) =>
              opts.onUserInput(/** @type {HTMLInputElement} */ (e.target).value),
          }),
        ]),
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Contraseña" }),
          el("input", {
            className: "fm-input",
            type: "password",
            autocomplete: "current-password",
            placeholder: credMeta.hasSavedCredentials ? "•••••••• (guardada cifrada)" : "Tu contraseña de Urgencias",
            value: draftPassword,
            disabled: authBusy,
            dataset: { urgenciaInput: "password" },
            onInput: (/** @type {Event} */ e) =>
              opts.onPasswordInput(/** @type {HTMLInputElement} */ (e.target).value),
          }),
        ]),
        el("label", { className: "fm-field" }, [
          el("span", { className: "fm-field-label", text: "Persistencia de credenciales" }),
          el(
            "select",
            {
              className: "fm-input",
              disabled: authBusy,
              dataset: { urgenciaSelect: "storage-mode" },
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
            dataset: { urgenciaAction: "save-login" },
            text: authBusy ? "Conectando…" : "Conectar y guardar cifrado",
          }),
          credMeta.hasSavedCredentials &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              disabled: authBusy,
              dataset: { urgenciaAction: "clear-creds" },
              text: "Borrar credenciales",
              onClick: opts.onClearCredentials,
            }),
        ]),
      ]
    ),
  ]);
}

/**
 * List of patient DAU episodes with 1-click official PDF download, text copy, and Anamnesis insertion.
 * @param {{
 *   episodes: readonly UrgenciaDauEpisode[],
 *   loading: boolean,
 *   errorMsg: string,
 *   busyKeys: ReadonlySet<string>,
 *   canSendToAnamnesis: boolean,
 *   hasContext: boolean,
 *   onOpenPdf: (ep: UrgenciaDauEpisode) => void,
 *   onCopyText: (ep: UrgenciaDauEpisode) => void,
 *   onSendToAnamnesis: (ep: UrgenciaDauEpisode) => void,
 *   onOpenPortal: (url: string) => void,
 * }} opts
 */
export function buildUrgenciaEpisodesBody({
  episodes,
  loading,
  errorMsg,
  busyKeys,
  canSendToAnamnesis,
  hasContext,
  onOpenPdf,
  onCopyText,
  onSendToAnamnesis,
  onOpenPortal,
}) {
  if (!hasContext) {
    return el("div", {
      className: "fm-empty",
      text: "Selecciona un paciente con RUN válido para consultar sus atenciones DAU de Urgencias.",
    });
  }
  if (loading) {
    return el("div", { className: "pdf-status" }, [
      el("span", { className: "spinner", "aria-hidden": "true" }),
      el("span", { text: "Buscando atenciones DAU en Urgencias SaludEnRed…" }),
    ]);
  }
  if (errorMsg) {
    return el("div", { className: "inline-error", role: "alert", text: errorMsg });
  }
  if (!episodes.length) {
    return el("div", {
      className: "fm-empty",
      text: "No se encontraron atenciones DAU registradas para este paciente en Urgencias.",
    });
  }

  return el(
    "div",
    { className: "fm-episodes-list" },
    episodes.map((ep) => {
      const pdfKey = `${ep.attentionId}:pdf`;
      const copyKey = `${ep.attentionId}:copy`;
      const anamKey = `${ep.attentionId}:anamnesis`;
      const esiLabel = formatDauEsiLabel(ep.esiLevel);
      const dateText = formatDauDateTime(ep.admissionDate || ep.dateOnly);
      return el("article", { className: "fm-episode-card", dataset: { urgEpisode: ep.attentionId } }, [
        el("div", { className: "fm-episode-head" }, [
          el("span", {
            className: `badge ${ep.active ? "badge-amber" : "badge-teal"}`,
            text: ep.active ? "En atención" : "Alta urgencia",
          }),
          esiLabel &&
            el("span", {
              className: `badge ${ep.esiLevel && ep.esiLevel <= 2 ? "badge-amber" : ""}`.trim(),
              text: esiLabel,
            }),
          el("span", { className: "fm-episode-period", text: dateText || "Sin fecha" }),
          el("span", { className: "fm-episode-id", text: `#${ep.attentionId}` }),
        ]),
        ep.reason && el("p", { className: "fm-auth-copy phi", text: `Motivo: ${ep.reason}` }),
        !ep.sameFacility &&
          el("p", {
            className: "fm-auth-copy",
            text: "Atención registrada en otro establecimiento distinto a tu sesión actual de Urgencias.",
          }),
        el("div", { className: "fm-report-buttons" }, [
          el(
            "button",
            {
              className: "pdf-btn fm-report-btn primary",
              type: "button",
              disabled: !ep.sameFacility || busyKeys.has(pdfKey),
              title: ep.sameFacility
                ? "Abrir e imprimir el Dato de Atención de Urgencia (DAU_C.pdf) oficial"
                : "Solo descargable desde el establecimiento de origen",
              dataset: { urgPdf: ep.attentionId },
              onClick: () => onOpenPdf(ep),
            },
            [
              svgIcon("printer", 12),
              el("span", { text: busyKeys.has(pdfKey) ? "Descargando DAU…" : "Ver / Imprimir DAU (PDF)" }),
            ]
          ),
        ]),
        el("div", { className: "fm-episode-secondary" }, [
          ep.sameFacility &&
            el(
              "button",
              {
                className: "fm-link-btn",
                type: "button",
                disabled: busyKeys.has(copyKey),
                title: "Extraer texto del PDF DAU y copiarlo al portapapeles",
                dataset: { urgCopy: ep.attentionId },
                onClick: () => onCopyText(ep),
              },
              [svgIcon("copy", 11), el("span", { text: busyKeys.has(copyKey) ? "Extrayendo…" : "Copiar DAU" })]
            ),
          ep.sameFacility &&
            canSendToAnamnesis &&
            el(
              "button",
              {
                className: "fm-link-btn is-accent",
                type: "button",
                disabled: busyKeys.has(anamKey),
                title: "Insertar extracto del DAU en la anamnesis de tu atención abierta",
                dataset: { urgAnamnesis: ep.attentionId },
                onClick: () => onSendToAnamnesis(ep),
              },
              [svgIcon("edit", 11), el("span", { text: busyKeys.has(anamKey) ? "Preparando…" : "A Anamnesis" })]
            ),
          el(
            "button",
            {
              className: "fm-link-btn",
              type: "button",
              title: "Abrir urgencia.saludenred.cl en nueva pestaña",
              dataset: { urgExternal: ep.attentionId },
              onClick: () => onOpenPortal(URGENCIA_HOME_URL),
            },
            [svgIcon("external", 11), el("span", { text: "Abrir Urgencias" })]
          ),
        ]),
      ]);
    })
  );
}
