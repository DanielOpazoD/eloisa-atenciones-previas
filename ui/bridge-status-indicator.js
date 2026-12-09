// @ts-check
/**
 * Discreet topbar Mac mini bridge status indicator (SYSLAB + Exalab SSMO).
 *
 * Strictly zero-PHI and fail-closed:
 *  - Shows only when at least one Mac mini bridge (SYSLAB token or Exalab bridge mode) is configured.
 *  - Never triggers interactive host-permission prompts during silent background probes.
 *  - Reports only service health tones, short status codes/labels, and latencies (never tokens or URLs).
 */
import { el } from "./dom.js";

/**
 * @typedef {"ok" | "warn" | "error" | "checking" | "idle" | "unconfigured"} BridgeTone
 * @typedef {{
 *   key: "syslab" | "exalab",
 *   label: string,
 *   configured: boolean,
 *   tone: BridgeTone,
 *   detail: string,
 *   latencyMs?: number,
 *   checkedAt?: number,
 *   code?: string,
 * }} BridgeServiceStatus
 * @typedef {{
 *   syslab: BridgeServiceStatus,
 *   exalab: BridgeServiceStatus,
 * }} BridgeStatusMap
 * @typedef {{
 *   visible: boolean,
 *   overallTone: BridgeTone,
 *   headline: string,
 *   tooltip: string,
 * }} BridgeStatusSummary
 */

/** @param {BridgeTone} tone */
function toneRank(tone) {
  if (tone === "error") return 4;
  if (tone === "warn") return 3;
  if (tone === "checking") return 2;
  if (tone === "ok") return 1;
  return 0;
}

/** @param {BridgeServiceStatus} svc */
function shortServiceState(svc) {
  if (!svc.configured) return "sin configurar";
  if (svc.tone === "ok") return "OK";
  if (svc.tone === "warn") return svc.code === "EXALAB_SESSION_EXPIRED" ? "sesión caducada" : "atención";
  if (svc.tone === "error") return "sin conexión";
  if (svc.tone === "checking") return "comprobando";
  return "pendiente";
}

/**
 * Pure summary of Mac mini bridge status for topbar badge & accessible tooltip.
 * @param {BridgeStatusMap} status
 * @returns {BridgeStatusSummary}
 */
export function summarizeBridgeStatus(status) {
  const active = [status.syslab, status.exalab].filter((svc) => svc.configured);
  if (!active.length) {
    return {
      visible: false,
      overallTone: "unconfigured",
      headline: "Sin puente Mac mini",
      tooltip: "Puente Mac mini no configurado",
    };
  }

  let overallTone = /** @type {BridgeTone} */ ("idle");
  for (const svc of active) {
    if (toneRank(svc.tone) > toneRank(overallTone)) overallTone = svc.tone;
  }

  const parts = active.map((svc) => `${svc.key === "syslab" ? "SYSLAB" : "Exalab"}: ${shortServiceState(svc)}`);
  let headline = "Puente Mac mini";
  if (overallTone === "ok") headline = "Puente Mac mini conectado";
  else if (overallTone === "warn") {
    headline =
      status.exalab.configured && status.exalab.code === "EXALAB_SESSION_EXPIRED"
        ? "Sesión Exalab caducada"
        : "Puente requiere atención";
  } else if (overallTone === "error") {
    headline = "Puente Mac mini sin conexión";
  } else if (overallTone === "checking") {
    headline = "Comprobando puente…";
  }

  return {
    visible: true,
    overallTone,
    headline,
    tooltip: `${headline} (${parts.join(" · ")})`,
  };
}

/** @param {number | undefined} ts */
function formatCheckedTime(ts) {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** @returns {BridgeStatusMap} */
function defaultStatusMap() {
  return {
    syslab: {
      key: "syslab",
      label: "SYSLAB HHR",
      configured: false,
      tone: "unconfigured",
      detail: "Sin token configurado",
    },
    exalab: {
      key: "exalab",
      label: "Exalab SSMO",
      configured: false,
      tone: "unconfigured",
      detail: "Modo Chrome local",
    },
  };
}

/**
 * Mounts the discreet Mac mini status pill and popover inside `#bridgeStatusSlot`.
 * @param {{
 *   mount: HTMLElement | null,
 *   probeBridges: (opts: { silent: boolean }) => Promise<BridgeStatusMap>,
 *   onOpenSyslab: () => void,
 *   onOpenExalab: () => void,
 *   onCopyDiagnostics?: () => void,
 *   showToast?: (msg: string) => void,
 *   now?: () => number,
 * }} opts
 */
export function createBridgeStatusIndicator({
  mount,
  probeBridges,
  onOpenSyslab,
  onOpenExalab,
  onCopyDiagnostics = () => {},
  showToast = () => {},
  now = () => Date.now(),
}) {
  /** @type {BridgeStatusMap} */
  let status = defaultStatusMap();
  let popoverOpen = false;
  let probing = false;
  let probeSeq = 0;

  /** @type {HTMLButtonElement | null} */
  let triggerBtn = null;
  /** @type {HTMLElement | null} */
  let popoverEl = null;

  /** @param {KeyboardEvent} e */
  function handleDocKeydown(e) {
    if (e.key === "Escape" && popoverOpen) {
      e.preventDefault();
      close();
      triggerBtn?.focus?.();
    }
  }

  /** @param {MouseEvent} e */
  function handleDocMouseDown(e) {
    if (!popoverOpen || !mount) return;
    const target = /** @type {Node | null} */ (e.target);
    if (target && mount.contains(target)) return;
    close();
  }

  function bindGlobalDismiss() {
    if (typeof document === "undefined") return;
    document.addEventListener("keydown", handleDocKeydown);
    document.addEventListener("mousedown", handleDocMouseDown);
  }

  function unbindGlobalDismiss() {
    if (typeof document === "undefined") return;
    document.removeEventListener("keydown", handleDocKeydown);
    document.removeEventListener("mousedown", handleDocMouseDown);
  }

  function close() {
    if (!popoverOpen) return;
    popoverOpen = false;
    unbindGlobalDismiss();
    render();
  }

  function toggle() {
    popoverOpen = !popoverOpen;
    if (popoverOpen) {
      bindGlobalDismiss();
      render();
      if (!probing && (!status.syslab.checkedAt && !status.exalab.checkedAt)) {
        void probe({ silent: true });
      }
    } else {
      unbindGlobalDismiss();
      render();
    }
  }

  /** @param {BridgeServiceStatus} svc @param {() => void} onOpen */
  function buildServiceRow(svc, onOpen) {
    const metaParts = [svc.detail];
    if (svc.tone === "ok" && svc.latencyMs && svc.latencyMs > 0) {
      metaParts.push(`${Math.round(svc.latencyMs)} ms`);
    }
    const clock = formatCheckedTime(svc.checkedAt);
    if (clock) metaParts.push(clock);

    return el("div", { className: `bridge-pop-row is-${svc.tone}`, dataset: { bridgeService: svc.key } }, [
      el("span", { className: `bridge-dot is-${svc.tone}`, ariaHidden: "true" }),
      el("div", { className: "bridge-pop-info" }, [
        el("div", { className: "bridge-pop-name", text: svc.label }),
        el("div", { className: "bridge-pop-detail", text: metaParts.filter(Boolean).join(" · ") }),
      ]),
      el("button", {
        className: "bridge-pop-open-btn",
        type: "button",
        dataset: { bridgeOpen: svc.key },
        text: svc.configured && svc.tone !== "ok" ? "Reconectar" : "Abrir",
        onClick: () => {
          close();
          onOpen();
        },
      }),
    ]);
  }

  function render() {
    if (!mount) return;
    const summary = summarizeBridgeStatus(status);
    if (!summary.visible && !popoverOpen) {
      mount.replaceChildren();
      triggerBtn = null;
      popoverEl = null;
      return;
    }

    const trigger = /** @type {HTMLButtonElement} */ (
      el(
        "button",
        {
          id: "btnBridgeStatus",
          className: `icon-btn bridge-status-btn is-${summary.overallTone}`,
          type: "button",
          title: summary.tooltip,
          ariaLabel: summary.tooltip,
          ariaHaspopup: "dialog",
          ariaExpanded: String(popoverOpen),
          dataset: { bridgeTone: summary.overallTone },
          onClick: toggle,
        },
        [
          el("span", { className: `bridge-dot is-${summary.overallTone}`, ariaHidden: "true" }),
          el("span", { className: "bridge-status-tag", text: "Mac" }),
        ]
      )
    );
    triggerBtn = trigger;

    if (!popoverOpen) {
      popoverEl = null;
      mount.replaceChildren(trigger);
      return;
    }

    const pop = el(
      "div",
      {
        className: "bridge-status-popover",
        role: "dialog",
        ariaLabel: "Estado del puente Mac mini",
        dataset: { bridgePopover: "1" },
      },
      [
        el("div", { className: "bridge-pop-head" }, [
          el("div", { className: "bridge-pop-title-wrap" }, [
            el("span", { className: "bridge-pop-title", text: "Puente Mac mini" }),
            el("span", {
              className: `bridge-pop-pill is-${summary.overallTone}`,
              text: probing ? "Comprobando…" : summary.headline,
            }),
          ]),
          el("button", {
            className: "bridge-pop-check-btn",
            type: "button",
            disabled: probing,
            dataset: { bridgeAction: "probe" },
            title: "Comprobar /health en SYSLAB y Exalab ahora",
            "aria-label": "Comprobar puente Mac mini ahora",
            iconText: ["refresh", probing ? "…" : "Comprobar", 11],
            onClick: () => void probe({ silent: false }),
          }),
        ]),
        el("div", { className: "bridge-pop-list" }, [
          buildServiceRow(status.syslab, onOpenSyslab),
          buildServiceRow(status.exalab, onOpenExalab),
        ]),
        el("div", { className: "bridge-pop-foot" }, [
          el("button", {
            className: "bridge-pop-diag-btn",
            type: "button",
            dataset: { bridgeAction: "diagnostics" },
            text: "Copiar diagnóstico (0 PHI)",
            onClick: () => {
              close();
              onCopyDiagnostics();
            },
          }),
        ]),
      ]
    );
    popoverEl = pop;
    mount.replaceChildren(trigger, pop);
  }

  /** @param {{ silent?: boolean }} [opts] */
  async function probe({ silent = true } = {}) {
    const seq = ++probeSeq;
    probing = true;
    status = {
      syslab: status.syslab.configured ? { ...status.syslab, tone: "checking" } : status.syslab,
      exalab: status.exalab.configured ? { ...status.exalab, tone: "checking" } : status.exalab,
    };
    render();
    try {
      const next = await probeBridges({ silent });
      if (seq !== probeSeq) return status;
      status = next;
      probing = false;
      render();
      if (!silent) {
        const summary = summarizeBridgeStatus(status);
        showToast(summary.tooltip);
      }
      return status;
    } catch {
      if (seq !== probeSeq) return status;
      probing = false;
      render();
      return status;
    }
  }

  /**
   * Instant reactive update from live clinical operations (avoids waiting for next poll).
   * @param {"syslab" | "exalab"} service
   * @param {{ ok: boolean, configured?: boolean, code?: string, detail?: string, latencyMs?: number }} event
   */
  function recordEvent(service, event) {
    const current = status[service];
    if (!current) return;
    const configured = event.configured !== undefined ? Boolean(event.configured) : current.configured;
    /** @type {BridgeTone} */
    let tone = "unconfigured";
    if (configured) {
      if (event.ok) tone = "ok";
      else if (event.code === "EXALAB_SESSION_EXPIRED" || event.code === "PERMISSION_MISSING") tone = "warn";
      else tone = "error";
    }
    status = {
      ...status,
      [service]: {
        ...current,
        configured,
        tone,
        code: event.code || (event.ok ? "OK" : "ERROR"),
        detail:
          event.detail ||
          (event.ok
            ? service === "exalab"
              ? "Sesión activa"
              : "Conectado"
            : event.code === "EXALAB_SESSION_EXPIRED"
              ? "Sesión caducada (ClaveÚnica)"
              : "Sin conexión"),
        latencyMs: event.latencyMs ?? current.latencyMs,
        checkedAt: now(),
      },
    };
    render();
  }

  function destroy() {
    unbindGlobalDismiss();
    popoverOpen = false;
    if (mount) mount.replaceChildren();
    triggerBtn = null;
    popoverEl = null;
  }

  return {
    probe,
    recordEvent,
    close,
    destroy,
    isOpen: () => popoverOpen,
    getState: () => ({ ...status, summary: summarizeBridgeStatus(status), popoverEl: Boolean(popoverEl) }),
  };
}

/**
 * Builds the zero-PHI fail-closed prober for SYSLAB + Exalab Mac mini bridges.
 * Never prompts for Chrome host permissions during probes.
 * @param {{
 *   getSyslabConfig: () => Promise<{ baseUrl?: string, token?: string, originPattern?: string | null } | null>,
 *   hasSyslabPermission: (originPattern?: string) => Promise<boolean>,
 *   checkSyslabHealth: (payload: { baseUrl: string, token: string }) => Promise<{ ok?: boolean, code?: string, status?: number } | null>,
 *   getExalabConfig: () => Promise<{ mode?: string, baseUrl?: string, tokenValue?: string, originPattern?: string } | null>,
 *   hasExalabPermission: (originPattern?: string) => Promise<boolean>,
 *   checkExalabSession: () => Promise<unknown>,
 *   exalabErrorCode?: (error: unknown) => string,
 *   now?: () => number,
 * }} deps
 * @returns {(opts: { silent: boolean }) => Promise<BridgeStatusMap>}
 */
export function createMacMiniBridgeProber({
  getSyslabConfig,
  hasSyslabPermission,
  checkSyslabHealth,
  getExalabConfig,
  hasExalabPermission,
  checkExalabSession,
  exalabErrorCode = () => "",
  now = () => Date.now(),
}) {
  async function probeSyslab() {
    const cfg = await getSyslabConfig().catch(() => null);
    const token = String(cfg?.token || "").trim();
    const baseUrl = String(cfg?.baseUrl || "").trim();
    if (token.length < 32 || !baseUrl) {
      return /** @type {BridgeServiceStatus} */ ({
        key: "syslab",
        label: "SYSLAB HHR",
        configured: false,
        tone: "unconfigured",
        detail: "Sin token configurado",
      });
    }
    const perm = await hasSyslabPermission(cfg?.originPattern || undefined).catch(() => false);
    if (!perm) {
      return /** @type {BridgeServiceStatus} */ ({
        key: "syslab",
        label: "SYSLAB HHR",
        configured: true,
        tone: "warn",
        code: "PERMISSION_MISSING",
        detail: "Sin permiso de host",
        checkedAt: now(),
      });
    }
    const t0 = now();
    const res = await checkSyslabHealth({ baseUrl, token }).catch(() => null);
    const latencyMs = Math.max(0, now() - t0);
    if (res?.ok) {
      return /** @type {BridgeServiceStatus} */ ({
        key: "syslab",
        label: "SYSLAB HHR",
        configured: true,
        tone: "ok",
        code: "OK",
        detail: "Conectado",
        latencyMs,
        checkedAt: now(),
      });
    }
    const code = String(res?.code || (res?.status === 401 ? "SYSLAB_AUTH_ERROR" : "SYSLAB_ERROR"));
    return /** @type {BridgeServiceStatus} */ ({
      key: "syslab",
      label: "SYSLAB HHR",
      configured: true,
      tone: "error",
      code,
      detail: code === "SYSLAB_AUTH_ERROR" ? "Token inválido" : "Puente sin respuesta",
      checkedAt: now(),
    });
  }

  async function probeExalab() {
    const cfg = await getExalabConfig().catch(() => null);
    if (!cfg || cfg.mode !== "bridge") {
      return /** @type {BridgeServiceStatus} */ ({
        key: "exalab",
        label: "Exalab SSMO",
        configured: false,
        tone: "unconfigured",
        detail: "Modo Chrome local",
      });
    }
    const token = String(cfg.tokenValue || "").trim();
    if (token.length < 32) {
      return /** @type {BridgeServiceStatus} */ ({
        key: "exalab",
        label: "Exalab SSMO",
        configured: true,
        tone: "warn",
        code: "EXALAB_INVALID_CONFIG",
        detail: "Sin token configurado",
        checkedAt: now(),
      });
    }
    const perm = await hasExalabPermission(cfg.originPattern).catch(() => false);
    if (!perm) {
      return /** @type {BridgeServiceStatus} */ ({
        key: "exalab",
        label: "Exalab SSMO",
        configured: true,
        tone: "warn",
        code: "PERMISSION_MISSING",
        detail: "Sin permiso de host",
        checkedAt: now(),
      });
    }
    const t0 = now();
    try {
      await checkExalabSession();
      return /** @type {BridgeServiceStatus} */ ({
        key: "exalab",
        label: "Exalab SSMO",
        configured: true,
        tone: "ok",
        code: "OK",
        detail: "Sesión activa",
        latencyMs: Math.max(0, now() - t0),
        checkedAt: now(),
      });
    } catch (error) {
      const code = String(exalabErrorCode(error) || "EXALAB_ERROR");
      const isExpired = code === "EXALAB_SESSION_EXPIRED";
      return /** @type {BridgeServiceStatus} */ ({
        key: "exalab",
        label: "Exalab SSMO",
        configured: true,
        tone: isExpired ? "warn" : "error",
        code,
        detail: isExpired
          ? "Sesión caducada (ClaveÚnica)"
          : code === "EXALAB_AUTH_ERROR"
            ? "Token inválido"
            : "Puente sin respuesta",
        checkedAt: now(),
      });
    }
  }

  return async () => {
    const [syslab, exalab] = await Promise.all([probeSyslab(), probeExalab()]);
    return { syslab, exalab };
  };
}

/**
 * Summarizes configured host-permission & token readiness across SYSLAB, Exalab, and MMRAD.
 * @param {{
 *   getSyslabConfig: () => ({ token?: string, originPattern?: string } | null | undefined) | Promise<{ token?: string, originPattern?: string } | null | undefined>,
 *   getExalabConfig: () => Promise<{ mode?: string, tokenValue?: string, originPattern?: string } | null | undefined>,
 *   hasSyslabPermission: (origin?: string) => Promise<boolean>,
 *   hasExalabPermission: (origin?: string) => Promise<boolean>,
 *   hasMmradPermission: () => Promise<boolean>,
 * }} deps
 */
export async function buildConnectionHealthSummary({
  getSyslabConfig,
  getExalabConfig,
  hasSyslabPermission,
  hasExalabPermission,
  hasMmradPermission,
}) {
  const [sysCfg, exSnap, mmradPerm] = await Promise.all([
    Promise.resolve(getSyslabConfig()).catch(() => null),
    Promise.resolve(getExalabConfig()).catch(() => null),
    hasMmradPermission().catch(() => false),
  ]);
  const syslabReady = Boolean(sysCfg && sysCfg.token);
  const syslabPerm = syslabReady ? await hasSyslabPermission(sysCfg?.originPattern || undefined).catch(() => false) : false;
  const exBridge = exSnap?.mode === "bridge";
  const exHasTok = Boolean(exBridge && exSnap?.tokenValue && exSnap.tokenValue.length >= 32);
  const exPerm = await hasExalabPermission(exSnap?.originPattern).catch(() => false);
  return {
    syslab: !syslabReady ? "Sin token" : syslabPerm ? "Mac mini OK" : "Sin permiso",
    exalab: exBridge
      ? !exHasTok ? "Mac mini (sin token)" : exPerm ? "Mac mini OK" : "Mac mini (sin permiso)"
      : exPerm ? "Chrome local OK" : "Chrome local (sin permiso)",
    mmrad: mmradPerm ? "Permiso OK" : "Sin permiso",
  };
}
