import test from "node:test";
import assert from "node:assert/strict";

import {
  SETTINGS_CENTER_TABS,
  createSettingsCenterModal,
} from "../ui/settings-center-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

test("createSettingsCenterModal renders all 6 tabs and routes appearance, account, AI, bridges, signing, and shortcuts", async () => {
  const env = installFakeDom();
  try {
    assert.equal(SETTINGS_CENTER_TABS.length, 6);
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const appearance = {
      theme: "light",
      density: "compact",
      readerExpanded: false,
      canExpand: true,
      privacyMode: false,
    };
    const accountState = {
      phase: /** @type {"ready"} */ ("ready"),
      email: "doc@ejemplo.test",
      syncDrafts: false,
      syncing: false,
    };
    /** @type {string[]} */
    const events = [];

    const modal = createSettingsCenterModal({
      modalEl,
      getAppearance: () => appearance,
      onSetTheme: (t) => {
        appearance.theme = t;
        events.push(`theme:${t}`);
      },
      onSetDensity: (d) => {
        appearance.density = d;
        events.push(`density:${d}`);
      },
      onToggleExpand: () => {
        appearance.readerExpanded = !appearance.readerExpanded;
        events.push("expand");
      },
      onTogglePrivacy: () => {
        appearance.privacyMode = !appearance.privacyMode;
        events.push("privacy");
      },
      getAccountStatus: () => accountState,
      getTasksSummary: () => ({ openCount: 3, urgentCount: 1 }),
      onOpenAccount: () => events.push("open-account"),
      onSyncAccount: async () => {
        events.push("sync-now");
      },
      onSetSyncDrafts: async (flag) => {
        accountState.syncDrafts = flag;
        events.push(`sync-drafts:${flag}`);
      },
      onOpenClinicalTasks: () => events.push("open-tasks"),
      onOpenAiAssistant: () => events.push("open-ai"),
      getBridgeHealth: async () => ({
        syslab: "Mac mini OK",
        exalab: "Mac mini OK",
        mmrad: "Permiso OK",
        fichamedico: "Cifrado local OK",
        urgencia: "OK (Cifrado local)",
      }),
      onProbeBridges: async () => {
        events.push("probe-bridges");
      },
      onOpenSyslabConfig: () => events.push("config-syslab"),
      onOpenExalabConfig: () => events.push("config-exalab"),
      onOpenFichaMedicoConfig: () => events.push("config-fichamedico"),
      onOpenUrgenciaConfig: () => events.push("config-urgencia"),
      onCopyDiagnostics: () => events.push("copy-diag"),
      getSigningSummary: async () => ({
        signatureCount: 1,
        stampCount: 1,
        subtitle: "Medicina Interna",
        variant: "hhr",
        pageSize: "a4",
      }),
      onOpenDocumentSigning: () => events.push("open-signing"),
      showToast: () => {},
    });

    modal.open("appearance");
    assert.equal(modal.isOpen(), true);
    assert.equal(modalEl.querySelectorAll('[role="tab"]').length, 6);

    // Tab 1: Appearance
    modalEl.querySelector('[data-sc-theme="dark"]').click();
    modalEl.querySelector('[data-sc-density="comfortable"]').click();
    modalEl.querySelector("[data-sc-toggle-expand]").click();
    modalEl.querySelector("[data-sc-toggle-privacy]").click();
    assert.deepEqual(events, ["theme:dark", "density:comfortable", "expand", "privacy"]);

    // Tab 2: Account & Sync
    modalEl.querySelector('[data-sc-tab="account"]').click();
    assert.ok(modalEl.querySelector('[data-sc-panel="account"]'));
    modalEl.querySelector("[data-sc-sync-now]").click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(events.includes("sync-now"));

    // Tab 3: AI
    modalEl.querySelector('[data-sc-tab="ai"]').click();
    assert.ok(modalEl.querySelector('[data-sc-panel="ai"]'));

    // Tab 4: Bridges
    modalEl.querySelector('[data-sc-tab="bridges"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-sc-panel="bridges"]'));
    modalEl.querySelector("[data-sc-check-bridges]").click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(events.includes("probe-bridges"));
    modalEl.querySelector("[data-sc-copy-diag]").click();
    assert.ok(events.includes("copy-diag"));

    // Tab 5: Signing
    modalEl.querySelector('[data-sc-tab="signing"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-sc-panel="signing"]'));

    // Tab 6: Shortcuts
    modalEl.querySelector('[data-sc-tab="shortcuts"]').click();
    assert.ok(modalEl.querySelector('[data-sc-panel="shortcuts"]'));
    assert.ok(modalEl.querySelectorAll(".sc-shortcut-row").length >= 5);

    modal.close();
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});
