// @ts-check
/**
 * 1-click guided Exalab Mac mini session reconnection card.
 *
 * Replaces raw terminal instructions (`npm run exalab-login`) with a calm,
 * zero-jargon clinical flow:
 *  - Opens ClaveÚnica in Chrome and auto-syncs the fresh `PHPSESSID` over HTTPS
 *    Bearer auth to the personal Mac mini bridge (`POST /api/exalab/session/sync`).
 *  - Supports opt-in background auto-reconnect (service worker cookie watcher).
 *  - Falls back cleanly to Chrome's active session when `/api/exalab/session/sync`
 *    has not yet been deployed on the Mac mini, with a 1-click copyable update prompt.
 */
import { el } from "./dom.js";
import { svgIcon } from "./icons.js";

export const EXALAB_AUTO_SYNC_KEY = "eloisa_ap_exalab_auto_sync_v1";

export const MAC_MINI_SYNC_CODEX_PROMPT = [
  "Agrega la ruta POST /api/exalab/session/sync (autenticada con Authorization: Bearer <EXALAB_EXTENSION_TOKEN> en tiempo constante, bajo el mismo mutex de Exalab) para renovar la sesión desde Chrome sin abrir terminal ni usar npm run exalab-login:",
  "1. Recibe JSON { cookies: [{ name, value, domain }], userAgent } y acepta estrictamente solo PHPSESSID (obligatoria) y cf_clearance (opcional) del dominio exalab.saludoriente.cl.",
  "2. Valida la cookie contra GET https://exalab.saludoriente.cl/web_ssmo/index.php verificando #rut en el HTML (si no está activa, responde HTTP 503 { ok: false, code: 'EXALAB_SESSION_EXPIRED', sessionActive: false }).",
  "3. Guarda las cookies válidas en el session jar / almacenamiento persistente del puente (permisos 0600, sin loguear valores ni PHI), reactiva el keep-alive suave cada 6 minutos a index.php (que se detiene si caduca) y responde HTTP 200 { ok: true, connected: true, sessionActive: true, service: 'EXALAB Bridge', sessionCheckedAt }.",
].join("\n");

/**
 * Returns a calm clinical message instead of raw terminal/CLI commands (`npm run exalab-login`).
 * @param {string} rawMessage
 * @param {string} code
 */
export function formatExalabBridgeErrorForClinician(rawMessage, code) {
  if (code === "EXALAB_SESSION_EXPIRED" || /npm\s+run\s+exalab-login/i.test(rawMessage)) {
    return "Sesión de Exalab vencida en el Mac mini. Renuévala aquí en 1 clic con ClaveÚnica.";
  }
  return rawMessage;
}

/**
 * @param {{
 *   waitingForLogin: boolean,
 *   syncing: boolean,
 *   autoSyncEnabled: boolean,
 *   syncUnsupported: boolean,
 *   hasLocalFallback: boolean,
 *   feedbackMsg: string,
 *   feedbackTone: "info" | "ok" | "error",
 *   onStartGuidedRenew: () => void,
 *   onSyncNow: () => void,
 *   onToggleAutoSync: (enabled: boolean) => void,
 *   onSwitchToDirect: () => void,
 *   onCopyMacMiniPrompt: () => void,
 *   onDismiss?: (() => void) | null,
 * }} props
 */
export function buildExalabReconnectCard(props) {
  const autoCb = /** @type {HTMLInputElement} */ (
    el("input", {
      type: "checkbox",
      dataset: { exalabInput: "auto-sync" },
      onChange: (/** @type {Event} */ ev) => {
        props.onToggleAutoSync(/** @type {HTMLInputElement} */ (ev.target).checked);
      },
    })
  );
  autoCb.checked = props.autoSyncEnabled;

  const headline = props.waitingForLogin
    ? "Esperando tu ingreso con ClaveÚnica…"
    : props.syncUnsupported
      ? "Puente Mac mini requiere activar /session/sync"
      : "Sesión de Exalab vencida en el Mac mini";

  const leadText = props.waitingForLogin
    ? "Completa ClaveÚnica en la pestaña de Exalab que se abrió. Al terminar, el panel sincronizará el puente y cargará los exámenes automáticamente."
    : props.syncUnsupported
      ? "Tu puente Mac mini aún no tiene habilitada la ruta de auto-renovación. Mientras lo actualizas, puedes consultar usando tu sesión de este Chrome."
      : "No necesitas abrir terminal ni tocar el Mac mini. Ingresa con ClaveÚnica en Chrome y el puente se reconectará solo.";

  /** @type {Array<HTMLElement | false | null | undefined>} */
  const children = [
    el("div", { className: "exalab-rc-head" }, [
      el("div", { className: "exalab-rc-title-wrap" }, [
        svgIcon(props.waitingForLogin ? "refresh" : "shield", 14),
        el("strong", { className: "exalab-rc-title", text: headline }),
      ]),
      props.autoSyncEnabled &&
        el("span", { className: "exalab-rc-badge", text: "Auto-reconexión" }),
    ]),
    el("p", { className: "exalab-rc-text", text: leadText }),
    el("div", { className: "exalab-rc-actions" }, [
      el("button", {
        type: "button",
        className: "pdf-btn primary",
        disabled: props.syncing,
        dataset: { exalabAction: "guided-renew" },
        iconText: [
          props.waitingForLogin ? "refresh" : "external",
          props.syncing
            ? "Sincronizando…"
            : props.waitingForLogin
              ? "Comprobar y sincronizar ahora"
              : "Renovar con ClaveÚnica (auto)",
          12,
        ],
        onClick: () => (props.waitingForLogin ? props.onSyncNow() : props.onStartGuidedRenew()),
      }),
      !props.waitingForLogin &&
        el("button", {
          type: "button",
          className: "pdf-btn",
          disabled: props.syncing,
          dataset: { exalabAction: "sync-now" },
          iconText: ["refresh", "Ya ingresé · Sincronizar", 12],
          onClick: () => props.onSyncNow(),
        }),
      el("button", {
        type: "button",
        className: "pdf-btn",
        disabled: props.syncing,
        dataset: { exalabAction: "use-local" },
        text: "Usar Chrome local",
        onClick: () => props.onSwitchToDirect(),
      }),
    ]),
    el("label", { className: "exalab-rc-toggle" }, [
      autoCb,
      el("span", {
        text: "Auto-reconectar el puente Mac mini cada vez que inicie sesión en Exalab",
      }),
    ]),
  ];

  if (props.feedbackMsg) {
    children.push(
      el("p", {
        className: `exalab-rc-feedback is-${props.feedbackTone}`,
        role: "status",
        text: props.feedbackMsg,
      })
    );
  }

  if (props.syncUnsupported) {
    children.push(
      el("div", { className: "exalab-rc-upgrade" }, [
        el("span", {
          className: "exalab-rc-upgrade-note",
          text: "Actualiza una sola vez tu servidor del Mac mini pegando este prompt en Codex:",
        }),
        el("button", {
          type: "button",
          className: "pdf-btn",
          dataset: { exalabAction: "copy-mac-prompt" },
          iconText: ["copy", "Copiar instrucciones Mac mini", 12],
          onClick: () => props.onCopyMacMiniPrompt(),
        }),
      ])
    );
  }

  return el(
    "section",
    {
      className: `exalab-rc-card${props.waitingForLogin ? " is-waiting" : ""}${props.syncUnsupported ? " is-info" : ""}`,
      "aria-label": "Reconexión de sesión Exalab",
    },
    children
  );
}
