import test from "node:test";
import assert from "node:assert/strict";
import {
  summarizeBridgeStatus,
  createBridgeStatusIndicator,
  createMacMiniBridgeProber,
} from "../ui/bridge-status-indicator.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const SYNTH_TOKEN = "a".repeat(48);

test("summarizeBridgeStatus hides indicator when no Mac mini bridge is configured and prioritizes error > warn > ok", () => {
  const hidden = summarizeBridgeStatus({
    syslab: { key: "syslab", label: "SYSLAB HHR", configured: false, tone: "unconfigured", detail: "Sin token" },
    exalab: { key: "exalab", label: "Exalab SSMO", configured: false, tone: "unconfigured", detail: "Modo Chrome local" },
  });
  assert.equal(hidden.visible, false);

  const okSummary = summarizeBridgeStatus({
    syslab: { key: "syslab", label: "SYSLAB HHR", configured: true, tone: "ok", detail: "Conectado" },
    exalab: { key: "exalab", label: "Exalab SSMO", configured: true, tone: "ok", detail: "Sesión activa" },
  });
  assert.equal(okSummary.visible, true);
  assert.equal(okSummary.overallTone, "ok");
  assert.match(okSummary.tooltip, /SYSLAB: OK/);
  assert.match(okSummary.tooltip, /Exalab: OK/);

  const warnSummary = summarizeBridgeStatus({
    syslab: { key: "syslab", label: "SYSLAB HHR", configured: true, tone: "ok", detail: "Conectado" },
    exalab: {
      key: "exalab",
      label: "Exalab SSMO",
      configured: true,
      tone: "warn",
      code: "EXALAB_SESSION_EXPIRED",
      detail: "Sesión caducada (ClaveÚnica)",
    },
  });
  assert.equal(warnSummary.overallTone, "warn");
  assert.match(warnSummary.headline, /Exalab caducada/i);

  const errSummary = summarizeBridgeStatus({
    syslab: { key: "syslab", label: "SYSLAB HHR", configured: true, tone: "error", detail: "Sin conexión" },
    exalab: {
      key: "exalab",
      label: "Exalab SSMO",
      configured: true,
      tone: "warn",
      code: "EXALAB_SESSION_EXPIRED",
      detail: "Sesión caducada",
    },
  });
  assert.equal(errSummary.overallTone, "error");
});

test("createMacMiniBridgeProber probes SYSLAB + Exalab fail-closed without triggering permission prompts", async () => {
  let clock = 1000;
  const now = () => (clock += 45);

  const proberOk = createMacMiniBridgeProber({
    getSyslabConfig: async () => ({
      baseUrl: "https://bridge.example.test",
      token: SYNTH_TOKEN,
      originPattern: "https://bridge.example.test/*",
    }),
    hasSyslabPermission: async () => true,
    checkSyslabHealth: async () => ({ ok: true, status: 200 }),
    getExalabConfig: async () => ({
      mode: "bridge",
      baseUrl: "https://bridge.example.test",
      tokenValue: SYNTH_TOKEN,
      originPattern: "https://bridge.example.test/*",
    }),
    hasExalabPermission: async () => true,
    checkExalabSession: async () => ({ ok: true }),
    exalabErrorCode: () => "",
    now,
  });

  const resOk = await proberOk({ silent: true });
  assert.equal(resOk.syslab.tone, "ok");
  assert.equal(resOk.exalab.tone, "ok");
  assert.ok((resOk.syslab.latencyMs || 0) > 0);
  assert.ok(!JSON.stringify(resOk).includes(SYNTH_TOKEN));

  // Missing permission + EXALAB_SESSION_EXPIRED stay warn (fail-closed)
  const proberWarn = createMacMiniBridgeProber({
    getSyslabConfig: async () => ({
      baseUrl: "https://bridge.example.test",
      token: SYNTH_TOKEN,
      originPattern: "https://bridge.example.test/*",
    }),
    hasSyslabPermission: async () => false,
    checkSyslabHealth: async () => {
      throw new Error("should not call health without host permission");
    },
    getExalabConfig: async () => ({
      mode: "bridge",
      baseUrl: "https://bridge.example.test",
      tokenValue: SYNTH_TOKEN,
      originPattern: "https://bridge.example.test/*",
    }),
    hasExalabPermission: async () => true,
    checkExalabSession: async () => {
      throw Object.assign(new Error("expired"), { code: "EXALAB_SESSION_EXPIRED" });
    },
    exalabErrorCode: (e) => /** @type {{ code?: string }} */ (e)?.code || "",
    now,
  });

  const resWarn = await proberWarn({ silent: true });
  assert.equal(resWarn.syslab.tone, "warn");
  assert.equal(resWarn.syslab.code, "PERMISSION_MISSING");
  assert.equal(resWarn.exalab.tone, "warn");
  assert.equal(resWarn.exalab.code, "EXALAB_SESSION_EXPIRED");
});

test("createBridgeStatusIndicator renders pill, toggles popover, flips live on events, and opens services", async () => {
  const env = installFakeDom();
  try {
    const mount = createFakeElement("div");
    let openedSyslab = 0;
    let openedExalab = 0;
    let copiedDiag = 0;
    let probeCalls = 0;
    const toasts = [];

    const indicator = createBridgeStatusIndicator({
      mount,
      probeBridges: async () => {
        probeCalls += 1;
        return {
          syslab: {
            key: "syslab",
            label: "SYSLAB HHR",
            configured: true,
            tone: "ok",
            detail: "Conectado",
            latencyMs: 112,
            checkedAt: Date.now(),
          },
          exalab: {
            key: "exalab",
            label: "Exalab SSMO",
            configured: true,
            tone: "ok",
            detail: "Sesión activa",
            latencyMs: 185,
            checkedAt: Date.now(),
          },
        };
      },
      onOpenSyslab: () => {
        openedSyslab += 1;
      },
      onOpenExalab: () => {
        openedExalab += 1;
      },
      onCopyDiagnostics: () => {
        copiedDiag += 1;
      },
      showToast: (m) => toasts.push(m),
    });

    await indicator.probe({ silent: true });
    const trigger = mount.querySelector("#btnBridgeStatus");
    assert.ok(trigger, "pill button renders once a Mac mini bridge is configured");
    assert.equal(trigger.dataset.bridgeTone, "ok");

    // Live reactive downgrade when Exalab session expires mid-consultation
    indicator.recordEvent("exalab", {
      ok: false,
      configured: true,
      code: "EXALAB_SESSION_EXPIRED",
      detail: "Sesión caducada (ClaveÚnica)",
    });
    assert.equal(mount.querySelector("#btnBridgeStatus").dataset.bridgeTone, "warn");

    // Open popover
    mount.querySelector("#btnBridgeStatus").click();
    assert.equal(indicator.isOpen(), true);
    const pop = mount.querySelector('[data-bridge-popover="1"]');
    assert.ok(pop);
    assert.match(collectText(pop), /Sesión caducada/);
    assert.match(collectText(pop), /Reconectar/);

    // Manual probe button inside popover triggers live check + toast
    pop.querySelector('[data-bridge-action="probe"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(probeCalls, 2);
    assert.equal(mount.querySelector("#btnBridgeStatus").dataset.bridgeTone, "ok");
    assert.ok(toasts.length >= 1);

    // Clicking Abrir on Exalab closes popover and invokes callback
    mount.querySelector('[data-bridge-open="exalab"]').click();
    assert.equal(openedExalab, 1);
    assert.equal(indicator.isOpen(), false);

    // Reopen and click SYSLAB + Diagnostics
    mount.querySelector("#btnBridgeStatus").click();
    mount.querySelector('[data-bridge-open="syslab"]').click();
    assert.equal(openedSyslab, 1);

    mount.querySelector("#btnBridgeStatus").click();
    mount.querySelector('[data-bridge-action="diagnostics"]').click();
    assert.equal(copiedDiag, 1);

    indicator.destroy();
  } finally {
    env.restore();
  }
});
