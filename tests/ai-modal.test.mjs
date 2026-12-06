import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import {
  createAiAssistantModal,
  renderSafeMarkdownNodes,
  AI_CONFIG_META_KEY,
  AI_KEY_STORAGE_KEY,
  AI_PROMPTS_STORAGE_KEY,
  AI_VAULT_STORAGE_KEY,
} from "../ui/ai-assistant-modal.js";

function makeSyntheticAttention() {
  return clinical.normalizeAttention({
    Id: 9101,
    IdCita: 9201,
    IdUsuario: 88001,
    Fecha: "20261125 110000",
    NombreCompleto: "LORENA PATRICIA CONTRERAS VILLALOBOS",
    RutPaciente: "153456782",
    FechaNacimiento: "19790822",
    IdSexo: 2,
    TipoDeAtencion: "Control Medicina Interna",
    FuncionariosPrestadores: [
      { Id: 1, NombreCompleto: "DR PABLO ESPINOZA", Instrumento: "Médico Cirujano" },
    ],
    Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipotiroidismo primario (Confirmada)" }],
    Anamnesis: [
      {
        Id: 1,
        MotivoConsulta: "Control tiroideo de Lorena Contreras",
        HistoriaEnfermedadActual:
          "Paciente Lorena Contreras (15.345.678-2, tel +56 9 7654 3210) eutiroidea con levotiroxina 75 mcg/d.",
      },
    ],
    Prescripciones: [
      {
        Id: 1,
        IdReceta: 510,
        Descripcion: "Levotiroxina Sodica 75 mcg Comprimidos: 1 comprimido cada 24 horas",
        Suspendido: false,
      },
    ],
    Alergias: [{ Id: 1, Descripcion: "Sin alergias conocidas" }],
  });
}

test("renderSafeMarkdownNodes builds headings, lists, and bold inline text strictly via DOM nodes", () => {
  const env = installFakeDom();
  try {
    const nodes = renderSafeMarkdownNodes(
      "## Resumen clínico\n- **Diagnóstico:** Hipotiroidismo\n- <script>alert(1)</script>\n\n1. Mantener **levotiroxina**\n\nControl en 6 meses."
    );
    assert.equal(nodes.length, 4);
    assert.equal(nodes[0].tagName, "H4");
    assert.equal(nodes[1].tagName, "UL");
    assert.equal(nodes[2].tagName, "OL");
    assert.equal(nodes[3].tagName, "P");
    // Script tag stays inert plain text, never executed or parsed as HTML
    assert.ok(collectText(nodes[1]).includes("<script>alert(1)</script>"));
    assert.equal(nodes[1].querySelector("script"), null);
  } finally {
    env.restore();
  }
});

test("ai-assistant-modal renders zero-PHI preview, copies anonymized case offline, and executes direct API safely", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const localStore = new Map();
    const sessionStore = new Map();
    const copied = [];
    const aiCalls = [];
    const toasts = [];
    let permissionRequested = [];

    const modal = createAiAssistantModal({
      modalEl,
      clinical,
      callAiCompletion: async (payload) => {
        aiCalls.push(payload);
        return {
          ok: true,
          provider: payload.provider,
          model: payload.model,
          text: "## Resumen\n- **Hipotiroidismo** estable con levotiroxina 75 mcg/d.",
          usage: { inputTokens: 210, outputTokens: 48 },
          latencyMs: 920,
        };
      },
      testAiConnection: async () => ({ ok: true, text: "OK", model: "claude-sonnet-4-5", latencyMs: 400 }),
      hasAiHostPermission: async () => false,
      requestAiHostPermission: async (origin) => {
        permissionRequested.push(origin);
        return true;
      },
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      removeStoredValue: async (k) => localStore.delete(k),
      loadSessionValue: async (k) => sessionStore.get(k),
      saveSessionValue: async (k, v) => {
        sessionStore.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => sessionStore.delete(k),
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      showToast: (msg) => toasts.push(msg),
    });

    const att = makeSyntheticAttention();
    await modal.open(att, { loggedIn: true, doctorName: "PABLO ESPINOZA", nodeName: "Hospital Prueba" });
    assert.equal(modal.isOpen(), true);

    // 1. Privacy banner confirms safe de-identification and preview contains ZERO PHI
    const privacy = modalEl.querySelector('[data-ai-privacy-state="safe"]');
    assert.ok(privacy, "Safe privacy banner must render");
    const preview = modalEl.querySelector('[data-ai-preview="markdown"]');
    assert.ok(preview && preview.textContent.includes("Hipotiroidismo primario"));
    for (const forbidden of ["LORENA", "Lorena", "CONTRERAS", "Contreras", "VILLALOBOS", "15.345.678-2", "7654 3210", "ESPINOZA"]) {
      assert.ok(!preview.textContent.includes(forbidden), `PHI leaked in preview: ${forbidden}`);
    }

    // 2. Zero-cost offline copy works with NO API key configured
    modalEl.querySelector('[data-ai-action="copy-case"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(copied.length, 1);
    assert.ok(!copied[0].includes("CONTRERAS"));
    assert.ok(copied[0].includes("Levotiroxina Sodica 75 mcg: 1 comp/d"));

    // 3. Configure API key in RAM-only session mode and save
    const keyInput = modalEl.querySelector('[data-ai-input="apiKey"]');
    keyInput.value = "sk-ant-demo-key-98765";
    keyInput.dispatch("input", { target: keyInput });
    modalEl.querySelector('[data-ai-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 0));

    // Verify key lives ONLY in sessionStore (RAM), NEVER in localStore!
    assert.equal(localStore.has(AI_KEY_STORAGE_KEY), false);
    assert.equal(sessionStore.get(AI_KEY_STORAGE_KEY).anthropic, "sk-ant-demo-key-98765");
    assert.equal(localStore.get(AI_CONFIG_META_KEY).provider, "anthropic");

    // 4. Execute AI completion -> requests optional host permission and dispatches zero-PHI prompt
    modalEl.querySelector('[data-ai-action="run"]').click();
    await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(permissionRequested, ["https://api.anthropic.com/*"]);
    assert.equal(aiCalls.length, 1);
    assert.ok(!aiCalls[0].userPrompt.includes("CONTRERAS"));
    assert.ok(!aiCalls[0].userPrompt.includes("15.345.678-2"));
    assert.ok(aiCalls[0].userPrompt.includes("Hipotiroidismo primario"));

    // 5. Response renders cleanly via safe DOM nodes
    const responseBox = modalEl.querySelector('[data-ai-response="ok"]');
    assert.ok(responseBox && collectText(responseBox).includes("estable con levotiroxina 75 mcg/d"));

    modal.close();
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("ai-assistant-modal switches storage mode cleanly, clears keys from both stores, and loads longitudinal scope", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const localStore = new Map();
    const sessionStore = new Map();
    let bridgeHistoryCalls = 0;

    const modal = createAiAssistantModal({
      modalEl,
      clinical,
      callBridge: async (payload) => {
        if (payload.action === clinical.ACTIONS.FETCH_PATIENT_HISTORY) {
          bridgeHistoryCalls += 1;
          return {
            ok: true,
            items: [
              {
                Id: 9101,
                IdUsuario: 88001,
                Fecha: "20261125 110000",
                NombreCompleto: "LORENA PATRICIA CONTRERAS VILLALOBOS",
                RutPaciente: "153456782",
                FechaNacimiento: "19790822",
                IdSexo: 2,
                TipoDeAtencion: "Control Medicina Interna",
                Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipotiroidismo primario" }],
              },
              {
                Id: 9050,
                IdUsuario: 88001,
                Fecha: "20260910 093000",
                NombreCompleto: "LORENA PATRICIA CONTRERAS VILLALOBOS",
                RutPaciente: "153456782",
                FechaNacimiento: "19790822",
                IdSexo: 2,
                TipoDeAtencion: "Control Crónico",
                Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipotiroidismo primario" }],
              },
            ],
          };
        }
        return { ok: false };
      },
      callAiCompletion: async () => ({ ok: true, text: "OK" }),
      testAiConnection: async () => ({ ok: true, text: "OK" }),
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      removeStoredValue: async (k) => localStore.delete(k),
      loadSessionValue: async (k) => sessionStore.get(k),
      saveSessionValue: async (k, v) => {
        sessionStore.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => sessionStore.delete(k),
    });

    await modal.open(makeSyntheticAttention(), { loggedIn: true });

    // Switch to longitudinal scope -> fetches history via bridge
    modalEl.querySelector('[data-ai-scope="longitudinal"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(bridgeHistoryCalls, 1);
    assert.equal(modal.getLastBundle().caseJson.scope, "longitudinal");
    assert.equal(modal.getLastBundle().caseJson.includedEncounters, 2);

    // Save key in local mode -> moves cleanly to localStore and ensures sessionStore is empty
    const storageSelect = modalEl.querySelector('[data-ai-input="storageMode"]');
    storageSelect.value = "local";
    storageSelect.dispatch("change", { target: storageSelect });
    const keyInput = modalEl.querySelector('[data-ai-input="apiKey"]');
    keyInput.value = "sk-ant-local-12345";
    keyInput.dispatch("input", { target: keyInput });
    modalEl.querySelector('[data-ai-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(localStore.get(AI_KEY_STORAGE_KEY).anthropic, "sk-ant-local-12345");
    assert.equal(sessionStore.has(AI_KEY_STORAGE_KEY), false);

    // Clear key -> wipes BOTH stores
    modalEl.querySelector('[data-ai-action="clear-key"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(localStore.has(AI_KEY_STORAGE_KEY), false);
    assert.equal(sessionStore.has(AI_KEY_STORAGE_KEY), false);

    modal.close();
  } finally {
    env.restore();
  }
});

test("ai-assistant-modal exposes Claude 5.5/5.2 defaults, upgrades legacy saved Sonnet 4.5, and saves/resets per-task prompts", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const localStore = new Map([
      [AI_CONFIG_META_KEY, { provider: "anthropic", model: "claude-sonnet-4-5", storageMode: "session" }],
    ]);
    const syncedStore = new Map();
    const sessionStore = new Map([[AI_KEY_STORAGE_KEY, { anthropic: "sk-ant-test-key" }]]);
    const aiCalls = [];

    const modal = createAiAssistantModal({
      modalEl,
      clinical,
      callAiCompletion: async (payload) => {
        aiCalls.push(payload);
        return { ok: true, provider: payload.provider, model: payload.model, text: "Prosa clínica." };
      },
      testAiConnection: async () => ({ ok: true, text: "OK" }),
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      removeStoredValue: async (k) => localStore.delete(k),
      loadSyncedValue: async (k) => syncedStore.get(k),
      saveSyncedValue: async (k, v) => {
        syncedStore.set(k, v);
        return { ok: true };
      },
      loadSessionValue: async (k) => sessionStore.get(k),
      saveSessionValue: async (k, v) => {
        sessionStore.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => sessionStore.delete(k),
    });

    await modal.open(makeSyntheticAttention(), { loggedIn: true });

    // Open config drawer -> verify legacy Sonnet 4.5 upgraded cleanly to Sonnet 5.5 + all 4 Claude presets appear
    modalEl.querySelector('[data-ai-action="toggle-config"]').click();
    const modelSelect = modalEl.querySelector('[data-ai-input="model"]');
    assert.equal(modelSelect.value, "claude-sonnet-5-5");
    const optionValues = modelSelect.children.map((opt) => opt.value);
    assert.deepEqual(optionValues, [
      "claude-sonnet-5-5",
      "claude-opus-5-5",
      "claude-fable-5-2",
      "claude-haiku-5-5",
      "__custom__",
    ]);

    // Switch directly to task prompt editor via ✎ Editar prompt
    modalEl.querySelector('[data-ai-action="edit-task-prompt"]').click();
    const promptArea = modalEl.querySelector('[data-ai-input="taskPrompt"]');
    assert.ok(promptArea);

    // Guard blocks saving a prompt containing a raw RUT
    promptArea.value = "Resume el caso de 12.345.678-9 en un párrafo.";
    promptArea.dispatch("input");
    modalEl.querySelector('[data-ai-action="save-prompt"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(syncedStore.has(AI_PROMPTS_STORAGE_KEY), false);

    // Save clean custom prompt for summary & verify it feeds into AI execution
    const promptAreaClean = modalEl.querySelector('[data-ai-input="taskPrompt"]');
    promptAreaClean.value = "Redacta resumen clínico narrativo en 3 párrafos sin tablas.";
    promptAreaClean.dispatch("input");
    modalEl.querySelector('[data-ai-action="save-prompt"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(syncedStore.get(AI_PROMPTS_STORAGE_KEY), {
      summary: "Redacta resumen clínico narrativo en 3 párrafos sin tablas.",
    });

    // Save a second prompt for med_review ("Fármacos")
    modalEl.querySelector('[data-ai-prompt-task="med_review"]').click();
    const rxArea = modalEl.querySelector('[data-ai-input="taskPrompt"]');
    rxArea.value = "Lista solo fármacos activos y RAM relevantes.";
    rxArea.dispatch("input");
    modalEl.querySelector('[data-ai-action="save-prompt"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(syncedStore.get(AI_PROMPTS_STORAGE_KEY), {
      summary: "Redacta resumen clínico narrativo en 3 párrafos sin tablas.",
      med_review: "Lista solo fármacos activos y RAM relevantes.",
    });

    // Run AI on summary -> uses saved custom prompt and upgraded claude-sonnet-5-5
    modalEl.querySelector('[data-ai-action="run"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(aiCalls.length, 1);
    assert.equal(aiCalls[0].model, "claude-sonnet-5-5");
    assert.ok(aiCalls[0].userPrompt.includes("Redacta resumen clínico narrativo en 3 párrafos sin tablas."));

    // Reset summary prompt -> removes summary override while keeping med_review
    modalEl.querySelector('[data-ai-prompt-task="summary"]').click();
    modalEl.querySelector('[data-ai-action="reset-prompt"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(syncedStore.get(AI_PROMPTS_STORAGE_KEY), {
      med_review: "Lista solo fármacos activos y RAM relevantes.",
    });

    modal.close();
  } finally {
    env.restore();
  }
});

test("ai-assistant-modal encrypts keys into synced cloud vault on PC 1 and unlocks with PIN on PC 2", async () => {
  const env = installFakeDom();
  try {
    const syncStore = new Map();
    const pc1Local = new Map();
    const pc1Session = new Map();
    const toasts = [];
    const modalEl1 = createFakeElement("div");
    modalEl1.classList.add("hidden");

    const pc1Modal = createAiAssistantModal({
      modalEl: modalEl1,
      clinical,
      callAiCompletion: async () => ({ ok: true, text: "OK" }),
      testAiConnection: async () => ({ ok: true, text: "OK" }),
      loadStoredValue: async (k) => pc1Local.get(k),
      saveStoredValue: (k, v) => pc1Local.set(k, v),
      removeStoredValue: async (k) => pc1Local.delete(k),
      loadSyncedValue: async (k) => syncStore.get(k),
      saveSyncedValue: async (k, v) => {
        syncStore.set(k, structuredClone(v));
        return { localSaved: true, synced: true, reason: "ok" };
      },
      removeSyncedValue: async (k) => {
        syncStore.delete(k);
        pc1Local.delete(k);
        return { localRemoved: true, syncRemoved: true };
      },
      loadSessionValue: async (k) => pc1Session.get(k),
      saveSessionValue: async (k, v) => {
        pc1Session.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => pc1Session.delete(k),
      showToast: (msg) => toasts.push(msg),
    });

    await pc1Modal.open(makeSyntheticAttention(), { loggedIn: true });

    // Switch to encrypted cloud sync mode, enter API key + PIN, and save
    const storageSel = modalEl1.querySelector('[data-ai-input="storageMode"]');
    storageSel.value = "sync";
    storageSel.dispatch("change", { target: storageSel });

    const keyInput = modalEl1.querySelector('[data-ai-input="apiKey"]');
    keyInput.value = "sk-ant-cloud-sync-demo-55556666";
    keyInput.dispatch("input", { target: keyInput });

    // Saving without a PIN must block cleanly and NEVER write plaintext to syncStore
    modalEl1.querySelector('[data-ai-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), false);
    assert.ok(collectText(modalEl1).includes("PIN o frase"));

    // Provide PIN and save -> encrypts into syncStore (zero plaintext) & caches unlocked locally on PC 1
    const pinInput = modalEl1.querySelector('[data-ai-input="vaultPin"]');
    pinInput.value = "739150";
    pinInput.dispatch("input", { target: pinInput });
    modalEl1.querySelector('[data-ai-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), true);
    const syncedEnvelopeJson = JSON.stringify(syncStore.get(AI_VAULT_STORAGE_KEY));
    assert.equal(syncedEnvelopeJson.includes("sk-ant-cloud-sync-demo"), false);
    assert.equal(syncedEnvelopeJson.includes("739150"), false);
    assert.equal(pc1Local.get(AI_KEY_STORAGE_KEY).anthropic, "sk-ant-cloud-sync-demo-55556666");
    assert.equal(pc1Session.has(AI_KEY_STORAGE_KEY), false);
    pc1Modal.close();

    // Reopening on PC 1 requires ZERO PIN and allows changing model without re-entering PIN
    await pc1Modal.open(makeSyntheticAttention(), { loggedIn: true });
    assert.equal(modalEl1.querySelector('[data-ai-vault-state="locked"]'), null);
    modalEl1.querySelector('[data-ai-action="toggle-config"]').click();
    const modelSel = modalEl1.querySelector('[data-ai-input="model"]');
    modelSel.value = "claude-opus-5-5";
    modelSel.dispatch("change", { target: modelSel });
    modalEl1.querySelector('[data-ai-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pc1Local.get(AI_CONFIG_META_KEY).model, "claude-opus-5-5");
    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), true);
    pc1Modal.close();

    // PC 2 (shared hospital computer): empty local/session stores, receives ONLY syncStore
    const pc2Local = new Map();
    const pc2Session = new Map();
    const modalEl2 = createFakeElement("div");
    modalEl2.classList.add("hidden");

    const pc2Modal = createAiAssistantModal({
      modalEl: modalEl2,
      clinical,
      callAiCompletion: async () => ({ ok: true, text: "OK" }),
      testAiConnection: async () => ({ ok: true, text: "OK" }),
      loadStoredValue: async (k) => pc2Local.get(k),
      saveStoredValue: (k, v) => pc2Local.set(k, v),
      removeStoredValue: async (k) => pc2Local.delete(k),
      loadSyncedValue: async (k) => syncStore.get(k),
      saveSyncedValue: async (k, v) => {
        syncStore.set(k, structuredClone(v));
        return { localSaved: true, synced: true, reason: "ok" };
      },
      removeSyncedValue: async (k) => {
        syncStore.delete(k);
        pc2Local.delete(k);
        return { localRemoved: true, syncRemoved: true };
      },
      loadSessionValue: async (k) => pc2Session.get(k),
      saveSessionValue: async (k, v) => {
        pc2Session.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => pc2Session.delete(k),
      showToast: (msg) => toasts.push(msg),
    });

    await pc2Modal.open(makeSyntheticAttention(), { loggedIn: true });
    assert.ok(modalEl2.querySelector('[data-ai-vault-state="locked"]'), "PC 2 must show locked cloud vault card");

    // Wrong PIN fails cleanly without wiping the cloud vault
    const wrongPinInput = modalEl2.querySelector('[data-ai-input="unlockPin"]');
    wrongPinInput.value = "000000";
    wrongPinInput.dispatch("input", { target: wrongPinInput });
    modalEl2.querySelector('[data-ai-action="unlock-vault"]').click();
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(collectText(modalEl2).includes("incorrectos"));
    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), true);

    // Uncheck "Recordar desbloqueada" (shared PC) & enter correct PIN -> unlocks into RAM-only sessionStore!
    const rememberCb = modalEl2.querySelector('[data-ai-input="rememberUnlocked"]');
    rememberCb.checked = false;
    rememberCb.dispatch("change", { target: rememberCb });
    const rightPinInput = modalEl2.querySelector('[data-ai-input="unlockPin"]');
    rightPinInput.value = "739150";
    rightPinInput.dispatch("input", { target: rightPinInput });
    modalEl2.querySelector('[data-ai-action="unlock-vault"]').click();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(pc2Session.get(AI_KEY_STORAGE_KEY).anthropic, "sk-ant-cloud-sync-demo-55556666");
    assert.equal(pc2Local.has(AI_KEY_STORAGE_KEY), false, "Shared PC must keep unlocked key strictly in RAM");
    assert.equal(modalEl2.querySelector('[data-ai-vault-state="locked"]'), null);

    // Delete cloud vault requires 2-click inline confirmation
    modalEl2.querySelector('[data-ai-action="toggle-config"]').click();
    modalEl2.querySelector('[data-ai-action="delete-vault"]').click();
    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), true, "First click only arms confirmation");
    modalEl2.querySelector('[data-ai-action="delete-vault"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(syncStore.has(AI_VAULT_STORAGE_KEY), false, "Second click deletes cloud vault");

    pc2Modal.close();
  } finally {
    env.restore();
  }
});
