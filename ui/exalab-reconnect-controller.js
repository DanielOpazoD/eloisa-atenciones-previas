// @ts-check
/**
 * State & event controller for 1-click guided Exalab Mac mini session reconnection.
 * Coordinates:
 *  - Chrome optional `cookies` + `exalab.saludoriente.cl` permission request inside click gesture
 *  - Immediate sync attempt (zero tab opened if Chrome already has an active ClaveÚnica session)
 *  - Guided ClaveÚnica login tab + automatic detection via SW `EXALAB_SESSION_SYNCED` broadcast
 *    and window-focus return
 *  - Graceful fallback when Mac mini bridge does not yet expose `/api/exalab/session/sync`
 */
import {
  buildExalabReconnectCard,
  MAC_MINI_SYNC_CODEX_PROMPT,
} from "./exalab-reconnect-card.js";
import { EXALAB_HOME_URL } from "./exalab-client.js";
import { el } from "./dom.js";

/**
 * @param {{
 *   hostEl: HTMLElement | null,
 *   insertBeforeEl?: HTMLElement | null,
 *   configStore?: {
 *     getMode: () => "direct" | "bridge",
 *     isAutoSyncEnabled?: () => Promise<boolean>,
 *     setAutoSyncEnabled?: (enabled: boolean) => Promise<void>,
 *     setMode: (mode: "direct" | "bridge") => void,
 *     persist: (opts?: { showFeedback?: boolean }) => Promise<{ ok: boolean, error?: string }>,
 *   } | null,
 *   syncBridgeSession?: (() => Promise<{ ok: boolean, code: string, error?: string }>) | null,
 *   checkDirectSession?: (() => Promise<void>) | null,
 *   requestCookiePermission?: (() => Promise<boolean>) | null,
 *   subscribeSessionSynced?: ((cb: (ev: { ok?: boolean, code?: string, localSessionReady?: boolean, auto?: boolean }) => void) => (() => void)) | null,
 *   openExternalUrl: (url: string) => void,
 *   onCopy?: ((text: string, msg: string) => Promise<void> | void) | null,
 *   onReconnected: (info: { viaLocalFallback: boolean, message: string }) => void,
 *   onSwitchedToDirect: () => void,
 *   onBridgeEvent?: ((event: { ok: boolean, configured?: boolean, code?: string, detail?: string }) => void) | null,
 *   showToast?: ((msg: string) => void) | null,
 * }} deps
 */
export function createExalabReconnectController({
  hostEl,
  insertBeforeEl = null,
  configStore = null,
  syncBridgeSession = null,
  checkDirectSession = null,
  requestCookiePermission = null,
  subscribeSessionSynced = null,
  openExternalUrl,
  onCopy = null,
  onReconnected,
  onSwitchedToDirect,
  onBridgeEvent = null,
  showToast = null,
}) {
  let mountEl = hostEl;
  let visible = false;
  let waitingForLogin = false;
  let syncing = false;
  let autoSyncEnabled = false;
  let syncUnsupported = false;
  let feedbackMsg = "";
  /** @type {"info" | "ok" | "error"} */
  let feedbackTone = "info";
  /** @type {(() => void) | null} */
  let unsubscribeBroadcast = null;
  let focusBound = false;

  function ensureMount() {
    if (mountEl) return mountEl;
    if (insertBeforeEl?.parentNode) {
      const node = el("div", { className: "exalab-reconnect-host hidden" });
      insertBeforeEl.parentNode.insertBefore(node, insertBeforeEl);
      mountEl = node;
    }
    return mountEl;
  }

  function render() {
    const target = ensureMount();
    if (!target) return;
    if (!visible || !configStore || configStore.getMode() !== "bridge") {
      target.classList.add("hidden");
      target.replaceChildren();
      return;
    }
    target.classList.remove("hidden");
    target.replaceChildren(
      buildExalabReconnectCard({
        waitingForLogin,
        syncing,
        autoSyncEnabled,
        syncUnsupported,
        hasLocalFallback: syncUnsupported,
        feedbackMsg,
        feedbackTone,
        onStartGuidedRenew: () => void startGuidedRenew(),
        onSyncNow: () => void runSyncAttempt({ openPortalIfMissing: false }),
        onToggleAutoSync: (enabled) => void handleToggleAutoSync(enabled),
        onSwitchToDirect: () => void handleSwitchToDirect(),
        onCopyMacMiniPrompt: () => void handleCopyPrompt(),
      })
    );
  }

  function unbindFocus() {
    if (!focusBound || typeof window === "undefined") return;
    window.removeEventListener("focus", handleWindowFocus);
    focusBound = false;
  }

  function bindFocus() {
    if (focusBound || typeof window === "undefined") return;
    window.addEventListener("focus", handleWindowFocus);
    focusBound = true;
  }

  function handleWindowFocus() {
    if (!visible || !waitingForLogin || syncing) return;
    void runSyncAttempt({ openPortalIfMissing: false, silentNoCookie: true });
  }

  /** @param {{ ok?: boolean, code?: string, localSessionReady?: boolean, auto?: boolean }} ev */
  function handleBroadcast(ev) {
    if (!ev || !configStore || configStore.getMode() !== "bridge") return;
    if (ev.ok) {
      waitingForLogin = false;
      syncUnsupported = false;
      visible = false;
      feedbackMsg = "";
      unbindFocus();
      onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Sesión activa" });
      render();
      onReconnected({
        viaLocalFallback: false,
        message: "Puente Mac mini reconectado automáticamente tras tu ingreso con ClaveÚnica.",
      });
      return;
    }
    if (ev.code === "EXALAB_SYNC_UNSUPPORTED" && ev.localSessionReady && visible) {
      waitingForLogin = false;
      syncUnsupported = true;
      unbindFocus();
      feedbackTone = "info";
      feedbackMsg = "Ingreso detectado en Chrome. Consultando con tu sesión local mientras actualizas el Mac mini.";
      render();
      onReconnected({
        viaLocalFallback: true,
        message: "Sesión de Exalab activa en Chrome · consultando automáticamente.",
      });
    }
  }

  async function loadPreference() {
    if (typeof configStore?.isAutoSyncEnabled === "function") {
      autoSyncEnabled = await configStore.isAutoSyncEnabled().catch(() => false);
    }
    if (!unsubscribeBroadcast && typeof subscribeSessionSynced === "function") {
      unsubscribeBroadcast = subscribeSessionSynced(handleBroadcast);
    }
  }

  /** @param {boolean} enabled */
  async function handleToggleAutoSync(enabled) {
    if (enabled && typeof requestCookiePermission === "function") {
      const granted = await requestCookiePermission();
      if (!granted) {
        autoSyncEnabled = false;
        feedbackTone = "error";
        feedbackMsg = "Autoriza el permiso opcional de Exalab en Chrome para activar la auto-reconexión.";
        render();
        return;
      }
    }
    autoSyncEnabled = Boolean(enabled);
    await configStore?.setAutoSyncEnabled?.(autoSyncEnabled);
    feedbackTone = "info";
    feedbackMsg = autoSyncEnabled
      ? "Auto-reconexión activada: al ingresar a Exalab en Chrome se renovará el puente solo."
      : "Auto-reconexión desactivada.";
    render();
  }

  async function handleSwitchToDirect() {
    if (!configStore) return;
    configStore.setMode("direct");
    await configStore.persist({ showFeedback: true });
    hide();
    onSwitchedToDirect();
  }

  async function handleCopyPrompt() {
    if (typeof onCopy === "function") {
      await onCopy(MAC_MINI_SYNC_CODEX_PROMPT, "Instrucciones para actualizar el Mac mini copiadas");
      return;
    }
    try {
      await navigator.clipboard?.writeText?.(MAC_MINI_SYNC_CODEX_PROMPT);
      showToast?.("Instrucciones para actualizar el Mac mini copiadas");
    } catch {
      showToast?.("No se pudo copiar al portapapeles");
    }
  }

  /** @param {{ openPortalIfMissing: boolean, silentNoCookie?: boolean }} opts */
  async function runSyncAttempt({ openPortalIfMissing, silentNoCookie = false }) {
    if (syncing) return;
    if (typeof syncBridgeSession !== "function") return;
    syncing = true;
    feedbackTone = "info";
    feedbackMsg = "Verificando sesión de Exalab en Chrome y sincronizando con el Mac mini…";
    render();
    try {
      const res = await syncBridgeSession();
      if (res?.ok) {
        waitingForLogin = false;
        syncUnsupported = false;
        visible = false;
        feedbackMsg = "";
        unbindFocus();
        onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Sesión activa" });
        showToast?.("Puente Exalab reconectado");
        render();
        onReconnected({
          viaLocalFallback: false,
          message: "Puente Mac mini reconectado y sesión de Exalab activa.",
        });
        return;
      }

      if (res?.code === "EXALAB_SYNC_UNSUPPORTED") {
        syncUnsupported = true;
        waitingForLogin = false;
        unbindFocus();
        let localOk = false;
        if (typeof checkDirectSession === "function") {
          try {
            await checkDirectSession();
            localOk = true;
          } catch {
            localOk = false;
          }
        }
        if (localOk) {
          feedbackTone = "info";
          feedbackMsg =
            "Tu sesión en Chrome está activa y ya se usa como respaldo automático. Actualiza el Mac mini una vez para activar /session/sync.";
          render();
          onReconnected({
            viaLocalFallback: true,
            message: "Sesión activa en Chrome · consultando automáticamente.",
          });
          return;
        }
        if (openPortalIfMissing) {
          waitingForLogin = true;
          bindFocus();
          openExternalUrl(EXALAB_HOME_URL);
        }
        feedbackTone = "info";
        feedbackMsg = "Ingresa con ClaveÚnica en Chrome; el panel usará tu sesión automáticamente.";
        render();
        return;
      }

      if (
        res?.code === "EXALAB_NO_LOCAL_COOKIE" ||
        res?.code === "EXALAB_SESSION_EXPIRED"
      ) {
        if (openPortalIfMissing) {
          waitingForLogin = true;
          bindFocus();
          feedbackTone = "info";
          feedbackMsg = "Se abrió Exalab en una pestaña nueva. Ingresa con ClaveÚnica y vuelve aquí.";
          openExternalUrl(EXALAB_HOME_URL);
        } else if (!silentNoCookie) {
          feedbackTone = "info";
          feedbackMsg = "Aún no detectamos una sesión activa en Chrome. Completa ClaveÚnica en la pestaña de Exalab.";
        }
        render();
        return;
      }

      feedbackTone = "error";
      feedbackMsg = res?.error || "No se pudo sincronizar la sesión con el puente Mac mini.";
      render();
    } finally {
      syncing = false;
      render();
    }
  }

  async function startGuidedRenew() {
    if (syncing) return;
    // Request optional permissions synchronously inside the click gesture before awaiting storage.
    if (typeof requestCookiePermission === "function") {
      const granted = await requestCookiePermission();
      if (!granted) {
        feedbackTone = "error";
        feedbackMsg =
          "Sin el permiso opcional no podemos leer la sesión automáticamente. Puedes usar «Usar Chrome local» o volver a autorizar.";
        render();
        return;
      }
    }
    if (!autoSyncEnabled) {
      autoSyncEnabled = true;
      await configStore?.setAutoSyncEnabled?.(true);
    }
    await runSyncAttempt({ openPortalIfMissing: true });
  }

  /** @param {{ code?: string }} [opts] */
  function showExpired({ code = "" } = {}) {
    visible = true;
    if (code === "EXALAB_SYNC_UNSUPPORTED") syncUnsupported = true;
    feedbackMsg = "";
    void loadPreference().then(() => render());
    render();
  }

  function hide() {
    visible = false;
    waitingForLogin = false;
    syncing = false;
    feedbackMsg = "";
    unbindFocus();
    render();
  }

  function destroy() {
    hide();
    unsubscribeBroadcast?.();
    unsubscribeBroadcast = null;
  }

  return {
    loadPreference,
    showExpired,
    hide,
    destroy,
    render,
    startGuidedRenew,
    isVisible: () => visible,
  };
}
