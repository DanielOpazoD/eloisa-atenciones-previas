/**
 * Side Panel session, connectivity, and lifecycle coordinator.
 * Encapsulates Eloísa connection handshake, session-loss cleanup, clinician switch
 * isolation, active-patient polling, offline/online recovery, and zero-PHI global
 * rejection guard so all session invariants are unit-testable in Node.
 */
import Contracts from "../lib/clinical/contracts.js";

const { ACTIONS, ERROR_CODES } = Contracts;

/**
 * @param {{
 *   dom: any,
 *   store: any,
 *   callBridge: (payload: any) => Promise<any>,
 *   dataLoader: any,
 *   hydrator: any,
 *   sessionCache: any,
 *   encryptedVault: any,
 *   patientExtras: any,
 *   followPatientController: any,
 *   closeAllModals: (opts?: { except?: any, includePdf?: boolean }) => void,
 *   onClearExtraCaches?: (() => void) | null,
 *   onClinicianScopeChanged?: ((scope: string) => void | Promise<void>) | null,
 *   showToast: (msg: string) => void,
 *   setGateIcon?: (node: any, iconName: string) => void,
 *   delay?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval,
 *   win?: any,
 *   doc?: any,
 *   nav?: any,
 * }} deps
 */
export function createSessionController({
  dom,
  store,
  callBridge,
  dataLoader,
  hydrator,
  sessionCache,
  encryptedVault,
  patientExtras,
  followPatientController,
  closeAllModals,
  onClearExtraCaches = null,
  onClinicianScopeChanged = null,
  showToast,
  setGateIcon = (node, iconName) => {
    if (node && node.dataset) node.dataset.icon = iconName;
  },
  delay = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
  nav = typeof navigator !== "undefined" ? navigator : null,
}) {
  const { state } = store;

  let isConnecting = false;
  let isOffline = Boolean(nav && nav.onLine === false);
  let lastUnhandledToastAt = 0;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;

  function showGate({ icon, title, message, showOpenBtn = true }) {
    setGateIcon(dom.gateIcon, icon);
    dom.gateTitle.textContent = title;
    dom.gateMessage.textContent = message;
    dom.btnOpenEloisa.classList.toggle("hidden", !showOpenBtn);
    dom.gateView.classList.remove("hidden");
    dom.workspace.classList.add("hidden");
    dom.filtersSection.classList.add("hidden");
    dom.patientHistoryBar.classList.add("hidden");
    dom.activePatientBar.classList.add("hidden");
  }

  function showWorkspace() {
    dom.gateView.classList.add("hidden");
    dom.workspace.classList.remove("hidden");
    dom.filtersSection.classList.remove("hidden");
  }

  const scopeForSession = (s) =>
    s && s.loggedIn && Number(s.nodeId) > 0 && Number(s.fnpId) > 0 ? `${Number(s.nodeId)}:${Number(s.fnpId)}` : "";

  function notifyClinicianScope(scope) {
    if (typeof onClinicianScopeChanged === "function") {
      Promise.resolve(onClinicianScopeChanged(scope)).catch(() => {});
    }
  }

  function resetWorkspaceSession({ purgePersistentCaches = false, clearPdfCache = false } = {}) {
    hydrator.cancel();
    dataLoader.resetTransientState();
    patientExtras.clear();
    followPatientController.reset();
    if (typeof onClearExtraCaches === "function") onClearExtraCaches();
    if (purgePersistentCaches) {
      Promise.resolve(sessionCache.purge()).catch(() => {});
      Promise.resolve(encryptedVault.purge()).catch(() => {});
      notifyClinicianScope("");
    }
    closeAllModals({ includePdf: clearPdfCache });
  }

  function handleSessionLost(message) {
    resetWorkspaceSession({ purgePersistentCaches: true, clearPdfCache: true });
    store.resetForLoggedOut();
    showGate({
      icon: "lock",
      title: "Sesión de Eloísa no activa",
      message:
        message ||
        "Inicia sesión en clinicohangaroa.eloisa.cl/main para cargar tus atenciones previas.",
      showOpenBtn: true,
    });
  }

  async function initializeConnection({ silent = false } = {}) {
    if (isConnecting) return;
    isConnecting = true;

    if (!silent) {
      showGate({
        icon: "hourglass",
        title: "Conectando con Eloísa…",
        message: "Verificando sesión activa en clinicohangaroa.eloisa.cl/main.",
        showOpenBtn: false,
      });
    }

    try {
      let res = await callBridge({ action: ACTIONS.GET_SESSION });
      // Single brief retry on initial connect in case Eloísa tab just woke/finished booting
      if (!silent && (!res || !res.ok || !res.session?.loggedIn)) {
        if (res?.code !== ERROR_CODES.NO_ELOISA_TAB) {
          await delay(350);
          res = await callBridge({ action: ACTIONS.GET_SESSION });
        }
      }

      if (!res || !res.ok || !res.session?.loggedIn) {
        if (!silent) {
          handleSessionLost(
            (res && res.error) ||
              "Inicia sesión en clinicohangaroa.eloisa.cl/main. El panel detectará tu sesión automáticamente."
          );
        }
        return;
      }

      showWorkspace();
      store.setSession(res.session, res.activePatient || null);
      notifyClinicianScope(scopeForSession(res.session));
      await Promise.resolve(encryptedVault.ensureClinicianScope(res.session)).catch(() => {});
      await dataLoader.loadMyAttentions();
      if (state.followActivePatient && (res.activePatient || state.activePatientOnScreen)) {
        followPatientController.applyActivePatient(
          res.activePatient || state.activePatientOnScreen
        );
      }
    } catch (err) {
      if (!silent) {
        handleSessionLost(
          `No se pudo conectar con la pestaña de Eloísa (${
            err && err.message ? err.message : err
          }).`
        );
      }
    } finally {
      isConnecting = false;
    }
  }

  async function handleSessionBroadcast(s) {
    if (s && s.loggedIn) {
      const wasLoggedOut = !state.session?.loggedIn;
      const userChanged = Boolean(
        state.session &&
          (state.session.fnpId !== s.fnpId || state.session.nodeId !== s.nodeId)
      );
      if (wasLoggedOut || userChanged) {
        resetWorkspaceSession({ purgePersistentCaches: userChanged });
        store.clearClinicalMemory();
        showWorkspace();
        store.setSession(s);
        notifyClinicianScope(scopeForSession(s));
        await Promise.resolve(encryptedVault.ensureClinicianScope(s)).catch(() => {});
        await dataLoader.loadMyAttentions();
      } else {
        store.setSession(s);
      }
    } else {
      handleSessionLost(
        "Cerraste sesión en Eloísa. Se limpiaron los datos clínicos de pantalla."
      );
    }
  }

  async function syncActivePatientOnce({ forceFollow = false } = {}) {
    if (doc && doc.visibilityState !== "visible") return;
    if (isOffline || (nav && nav.onLine === false)) return;
    if (!state.session?.loggedIn) {
      await initializeConnection({ silent: true });
      return;
    }
    if (state.mode !== "mine" && !state.followActivePatient) return;
    try {
      const res = await callBridge({ action: ACTIONS.GET_ACTIVE_PATIENT });
      if (res && res.ok) {
        store.setActivePatient(res.activePatient || null);
        if (
          state.mode === "mine" &&
          Array.isArray(res.scheduledAppointments) &&
          res.scheduledAppointments.length > 0
        ) {
          const changed = store.mergeLiveScheduledAppointments(
            res.scheduledAppointments,
            dataLoader.getActiveRangeBounds()
          );
          if (changed) dataLoader.scheduleSessionCacheSync();
        }
        if (state.followActivePatient && res.activePatient) {
          followPatientController.applyActivePatient(res.activePatient, {
            force: forceFollow,
          });
        }
      } else if (Contracts.isSessionLost(res)) {
        handleSessionLost(res?.error);
      }
    } catch {
      // Non-critical background sync
    }
  }

  function stopPolling() {
    if (pollTimer != null) {
      clearIntervalFn(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling(intervalMs = 8000) {
    stopPolling();
    pollTimer = setIntervalFn(() => {
      syncActivePatientOnce();
    }, intervalMs);
  }

  /** @param {{ onPageHide?: (() => void) | null }} [opts] */
  function bindLifecycleEvents({ onPageHide = null } = {}) {
    if (win && typeof win.addEventListener === "function") {
      win.addEventListener("pagehide", () => {
        stopPolling();
        if (typeof onPageHide === "function") onPageHide();
      });
      win.addEventListener("offline", () => {
        isOffline = true;
        showToast("Sin conexión — esperando red…");
      });
      win.addEventListener("online", () => {
        const wasOffline = isOffline;
        isOffline = false;
        if (wasOffline) showToast("Conexión restablecida · sincronizando…");
        if (!state.session?.loggedIn) {
          initializeConnection({ silent: true });
        } else {
          syncActivePatientOnce();
        }
      });
      win.addEventListener("unhandledrejection", (event) => {
        const reason = event?.reason;
        if (reason && reason.name === "AbortError") {
          if (typeof event.preventDefault === "function") event.preventDefault();
          return;
        }
        const ts = now();
        if (ts - lastUnhandledToastAt > 4000) {
          lastUnhandledToastAt = ts;
          showToast("Ocurrió un error inesperado. Intenta actualizar el panel.");
        }
      });
      win.addEventListener("focus", () => {
        syncActivePatientOnce();
      });
    }
    if (doc && typeof doc.addEventListener === "function") {
      doc.addEventListener("visibilitychange", () => {
        if (doc.visibilityState === "visible") syncActivePatientOnce();
      });
    }
  }

  return {
    showGate,
    showWorkspace,
    resetWorkspaceSession,
    handleSessionLost,
    initializeConnection,
    handleSessionBroadcast,
    syncActivePatientOnce,
    startPolling,
    stopPolling,
    bindLifecycleEvents,
    isOffline: () => isOffline,
  };
}
