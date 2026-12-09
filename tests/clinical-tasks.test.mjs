import test from "node:test";
import assert from "node:assert/strict";

import * as clinical from "../lib/clinical/index.js";
import {
  CLINICAL_TASK_PRESETS,
  buildClinicalTaskPatientRef,
  computeDueTimestampFromDays,
  formatDueDateInput,
  parseDueDateInput,
  normalizeClinicalTask,
  classifyTaskDue,
  sortClinicalTasks,
  summarizeClinicalTasks,
  matchesClinicalTaskPatient,
} from "../lib/clinical/clinical-tasks.js";
import { deriveAccountKey, sealJson, openJson } from "../ui/account-crypto.js";
import { createClinicalTasksStore, CLINICAL_TASKS_KEY } from "../ui/clinical-tasks-store.js";
import { createPreconsultDrafts } from "../ui/preconsult-drafts.js";
import {
  createClinicalTasksIndicator,
  createClinicalTasksModal,
} from "../ui/clinical-tasks-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const BASE_NOW = new Date(2026, 4, 15, 10, 0, 0).getTime(); // 2026-05-15 10:00 local

/** Builds an in-memory encrypted vault backed by real Web Crypto AES-256-GCM. */
async function createRealE2eeEnv(uid = "uid-clinician-1") {
  const derived = await deriveAccountKey("frase-secreta-clinica-prueba");
  /** @type {Map<string, { payload: string, updatedAt: number }>} */
  const remoteDocs = new Map();
  let remoteOnline = true;

  const vault = {
    uid,
    cloudSync: true,
    seal: (id, value) => sealJson(derived.key, uid, id, value),
    open: (id, payload) => openJson(derived.key, uid, id, payload),
    list: async () => {
      if (!remoteOnline) return { ok: false, error: "Sin red" };
      return {
        ok: true,
        docs: [...remoteDocs.entries()].map(([id, doc]) => ({ id, updatedAt: doc.updatedAt })),
      };
    },
    get: async (id) => {
      if (!remoteOnline) return { ok: false, error: "Sin red" };
      const doc = remoteDocs.get(id);
      return doc ? { ok: true, found: true, doc } : { ok: true, found: false };
    },
    put: async (id, payload, updatedAt) => {
      if (!remoteOnline) return { ok: false, error: "Sin red" };
      remoteDocs.set(id, { payload, updatedAt });
      return { ok: true };
    },
    remove: async (id) => {
      if (!remoteOnline) return { ok: false, error: "Sin red" };
      remoteDocs.delete(id);
      return { ok: true };
    },
  };

  return {
    vault,
    remoteDocs,
    setOnline: (flag) => {
      remoteOnline = flag;
    },
  };
}

test("clinical-tasks domain normalizes, classifies due buckets, sorts by urgency, and summarizes", () => {
  assert.ok(CLINICAL_TASK_PRESETS.includes("Revisar biopsia"));

  const att = {
    id: 101,
    idUsuario: 42001,
    rutRaw: "123456785",
    rutFormatted: "12.345.678-5",
    patientName: "Paciente Prueba Uno",
  };
  const ref = buildClinicalTaskPatientRef(att);
  assert.equal(ref.patientKey, "u:42001");
  assert.equal(ref.rutRaw, "123456785");

  const dueIn7 = computeDueTimestampFromDays(7, BASE_NOW);
  const iso7 = formatDueDateInput(dueIn7);
  assert.equal(iso7, "2026-05-22");
  assert.equal(formatDueDateInput(parseDueDateInput(iso7)), "2026-05-22");
  assert.equal(parseDueDateInput("2026-02-31"), 0);

  const overdueTask = normalizeClinicalTask(
    {
      ...ref,
      id: "t-overdue",
      title: "Revisar biopsia",
      dueAt: computeDueTimestampFromDays(-2, BASE_NOW),
    },
    BASE_NOW
  );
  const todayTask = normalizeClinicalTask(
    {
      ...ref,
      id: "t-today",
      title: "Revisar Exalab",
      dueAt: computeDueTimestampFromDays(0, BASE_NOW),
    },
    BASE_NOW
  );
  const futureTask = normalizeClinicalTask(
    {
      id: "t-future",
      title: "Revisar TAC",
      dueAt: dueIn7,
    },
    BASE_NOW
  );
  const noDateTask = normalizeClinicalTask(
    {
      id: "t-nodate",
      title: "Control telefónico",
      dueAt: 0,
    },
    BASE_NOW
  );
  const doneTask = normalizeClinicalTask(
    {
      id: "t-done",
      title: "Revisar SYSLAB",
      dueAt: computeDueTimestampFromDays(-5, BASE_NOW),
      status: "done",
    },
    BASE_NOW
  );

  assert.equal(classifyTaskDue(overdueTask, BASE_NOW).bucket, "overdue");
  assert.equal(classifyTaskDue(overdueTask, BASE_NOW).label, "Vencido hace 2 d");
  assert.equal(classifyTaskDue(todayTask, BASE_NOW).bucket, "today");
  assert.equal(classifyTaskDue(todayTask, BASE_NOW).label, "Hoy");
  assert.equal(classifyTaskDue(futureTask, BASE_NOW).label, "En 7 días");
  assert.equal(classifyTaskDue(noDateTask, BASE_NOW).bucket, "nodate");
  assert.equal(classifyTaskDue(doneTask, BASE_NOW).bucket, "done");

  const sorted = sortClinicalTasks([doneTask, noDateTask, futureTask, todayTask, overdueTask], BASE_NOW);
  assert.deepEqual(
    sorted.map((t) => t.id),
    ["t-overdue", "t-today", "t-future", "t-nodate", "t-done"]
  );

  const summary = summarizeClinicalTasks(sorted, BASE_NOW);
  assert.deepEqual(summary, {
    total: 5,
    openCount: 4,
    overdueCount: 1,
    todayCount: 1,
    urgentCount: 2,
    doneCount: 1,
  });

  assert.equal(matchesClinicalTaskPatient(overdueTask, att), true);
  assert.equal(matchesClinicalTaskPatient(futureTask, att), false);
});

test("clinical-tasks store seals 0-PHI ciphertexts with AES-256-GCM, syncs across devices, and isolates from d* preconsult drafts", async () => {
  const { vault, remoteDocs, setOnline } = await createRealE2eeEnv();
  let clock = BASE_NOW;
  const now = () => {
    clock += 1000;
    return clock;
  };

  /** @type {Record<string, unknown>} */
  const deviceAStorage = {};
  /** @type {Record<string, unknown>} */
  const deviceBStorage = {};
  let unlockedA = true;

  const storeA = createClinicalTasksStore({
    getVault: () => (unlockedA ? vault : null),
    loadStoredValue: async (k) => deviceAStorage[k],
    saveStoredValue: async (k, v) => {
      deviceAStorage[k] = structuredClone(v);
    },
    now,
  });

  const storeB = createClinicalTasksStore({
    getVault: () => vault,
    loadStoredValue: async (k) => deviceBStorage[k],
    saveStoredValue: async (k, v) => {
      deviceBStorage[k] = structuredClone(v);
    },
    now,
  });

  // Also seed a pre-consultation draft (`d*`) in the exact same Firebase collection
  const preconsultStore = createPreconsultDrafts({
    getVault: () => vault,
    loadStoredValue: async (k) => deviceAStorage[k],
    saveStoredValue: async (k, v) => {
      deviceAStorage[k] = structuredClone(v);
    },
    clinical,
    now: () => BASE_NOW,
  });

  const draftObj = clinical.createPreconsultDraft({
    att: {
      id: 0,
      idCita: 777,
      idUsuario: 42001,
      rutRaw: "123456785",
      fechaTs: BASE_NOW + 2 * 24 * 60 * 60 * 1000,
    },
    summary: "Borrador sintetico de preconsulta",
    now: BASE_NOW,
  });
  const savedDraft = await preconsultStore.save(draftObj);
  assert.equal(savedDraft.ok, true);
  const preSync1 = await preconsultStore.sync();
  assert.equal(preSync1.ok, true);
  assert.equal(preSync1.pushed, 1);

  // Save a clinical task on Device A
  const saved = await storeA.save({
    idUsuario: 42001,
    rutRaw: "123456785",
    rutFormatted: "12.345.678-5",
    patientName: "Paciente Sintetico Confidencial",
    title: "Revisar biopsia colonica en 7 dias",
    note: "Pendiente anatomia patologica HHR",
    dueAt: computeDueTimestampFromDays(7, BASE_NOW),
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.synced, true);
  assert.ok(saved.task);

  // Zero PHI in plaintext in both local chrome.storage and remote Firestore
  const localDump = JSON.stringify(deviceAStorage[CLINICAL_TASKS_KEY]);
  const remoteDump = JSON.stringify([...remoteDocs.entries()]);
  for (const sensitive of [
    "Paciente Sintetico Confidencial",
    "123456785",
    "12.345.678-5",
    "biopsia colonica",
    "anatomia patologica",
  ]) {
    assert.equal(localDump.includes(sensitive), false, `Local storage leaked plaintext: ${sensitive}`);
    assert.equal(remoteDump.includes(sensitive), false, `Remote Firestore leaked plaintext: ${sensitive}`);
  }

  // Both namespaces (`d*` and `t*`) coexist cleanly in the same Firestore `drafts` collection
  const remoteIds = [...remoteDocs.keys()];
  assert.equal(remoteIds.filter((id) => id.startsWith("d")).length, 1);
  assert.equal(remoteIds.filter((id) => id.startsWith("t")).length, 1);

  // Running preconsult sync MUST NOT touch `t*` clinical task docs
  const preSync2 = await preconsultStore.sync();
  assert.equal(preSync2.ok, true);
  assert.equal(remoteIds.filter((id) => id.startsWith("t")).length, 1);
  assert.equal([...remoteDocs.keys()].filter((id) => id.startsWith("t")).length, 1);

  // Device B pulls & decrypts the clinical task from Firebase
  const pullB = await storeB.sync();
  assert.equal(pullB.ok, true);
  assert.equal(pullB.pulled, 1);
  assert.equal(storeB.list().length, 1);
  assert.equal(storeB.list()[0].title, "Revisar biopsia colonica en 7 dias");
  assert.equal(storeB.list()[0].patientName, "Paciente Sintetico Confidencial");

  // Device B marks it done -> Device A pulls updated status
  const toggled = await storeB.toggleDone(saved.task.id);
  assert.equal(toggled.ok, true);
  assert.equal(toggled.task.status, "done");

  const pullA = await storeA.sync();
  assert.equal(pullA.ok, true);
  assert.equal(pullA.pulled, 1);
  assert.equal(storeA.list({ status: "done" }).length, 1);
  assert.equal(storeA.getSummary().openCount, 0);

  // Locking account wipes decrypted memory immediately
  unlockedA = false;
  storeA.forget();
  assert.equal(storeA.list().length, 0);
  assert.equal(storeA.getSummary().total, 0);

  // Offline delete creates tombstone and deletes remote doc on next sync
  unlockedA = true;
  await storeA.load();
  assert.equal(storeA.list().length, 1);
  setOnline(false);
  const removedOffline = await storeA.remove(saved.task.id);
  assert.equal(removedOffline.ok, true);
  assert.equal(await storeA.hasPending(), true);
  assert.equal([...remoteDocs.keys()].filter((id) => id.startsWith("t")).length, 1);

  setOnline(true);
  const syncAfterDelete = await storeA.sync();
  assert.equal(syncAfterDelete.ok, true);
  assert.equal([...remoteDocs.keys()].filter((id) => id.startsWith("t")).length, 0);
  // Preconsult `d*` doc must remain untouched!
  assert.equal([...remoteDocs.keys()].filter((id) => id.startsWith("d")).length, 1);
});

test("clinical-tasks topbar indicator and modal render locked CTA, add/toggle/jump/delete tasks", async () => {
  const env = installFakeDom();
  try {
    const { vault } = await createRealE2eeEnv();
    /** @type {Record<string, unknown>} */
    const storage = {};
    let accountPhase = /** @type {"locked" | "ready"} */ ("locked");
    let openedAccountCount = 0;
    /** @type {Array<{ idUsuario: number, title: string }>} */
    const jumpedPatients = [];
    /** @type {string[]} */
    const toasts = [];

    const tasksStore = createClinicalTasksStore({
      getVault: () => (accountPhase === "ready" ? vault : null),
      loadStoredValue: async (k) => storage[k],
      saveStoredValue: async (k, v) => {
        storage[k] = structuredClone(v);
      },
      now: () => BASE_NOW,
    });

    const slot = createFakeElement("div");
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const activeAtt = {
      id: 901,
      idUsuario: 77001,
      rutRaw: "191112223",
      rutFormatted: "19.111.222-3",
      patientName: "Paciente Prueba Dos",
    };

    const modal = createClinicalTasksModal({
      modalEl,
      tasksStore,
      getAccountStatus: () => ({ phase: accountPhase, email: "doc@ejemplo.test" }),
      getActiveAttention: () => activeAtt,
      onOpenAccount: () => {
        openedAccountCount += 1;
      },
      onOpenPatient: (task) => {
        jumpedPatients.push({ idUsuario: task.idUsuario, title: task.title });
      },
      showToast: (msg) => toasts.push(msg),
      now: () => BASE_NOW,
    });

    const indicator = createClinicalTasksIndicator({
      mount: slot,
      tasksStore,
      getAccountPhase: () => accountPhase,
      onOpen: () => modal.open(null),
    });

    // Locked state: trigger button exists without numeric counter, modal shows unlock CTA
    assert.ok(slot.querySelector("#btnClinicalTasks"));
    assert.equal(slot.querySelector(".clinical-tasks-count"), null);

    modal.open(activeAtt);
    assert.equal(modal.isOpen(), true);
    const unlockBtn = modalEl.querySelector("[data-open-account-btn]");
    assert.ok(unlockBtn, "Locked state must guide clinician to unlock Firebase account");
    unlockBtn.click();
    assert.equal(openedAccountCount, 1);
    assert.equal(modal.isOpen(), false);

    // Unlock account, reopen modal, add a task due today -> urgent badge appears on topbar
    accountPhase = "ready";
    await tasksStore.load();
    indicator.render();
    modal.open(activeAtt);

    const presetBtn = Array.from(modalEl.querySelectorAll(".ct-chip")).find(
      (b) => b.textContent === "Revisar biopsia"
    );
    assert.ok(presetBtn);
    presetBtn.click();

    const todayBtn = Array.from(modalEl.querySelectorAll(".ct-chip")).find(
      (b) => b.textContent === "Hoy"
    );
    assert.ok(todayBtn);
    todayBtn.click();

    const saveBtn = modalEl.querySelector("[data-ct-save-btn]");
    assert.ok(saveBtn);
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(tasksStore.list().length, 1);
    assert.ok(modalEl.querySelector(".ct-card.is-today"));

    const badge = slot.querySelector(".clinical-tasks-count");
    assert.ok(badge, "Topbar indicator must show subtle open count badge");
    assert.equal(badge.textContent, "1");
    assert.equal(badge.classList.contains("is-urgent"), true);

    // Clicking "Ficha" closes modal and navigates to patient history
    const jumpBtn = modalEl.querySelector("[data-ct-jump-btn]");
    assert.ok(jumpBtn);
    jumpBtn.click();
    assert.equal(modal.isOpen(), false);
    assert.deepEqual(jumpedPatients, [{ idUsuario: 77001, title: "Revisar biopsia" }]);

    // Reopen, toggle done -> topbar counter disappears
    modal.open(activeAtt);
    const checkBtn = modalEl.querySelector(".ct-check-btn");
    assert.ok(checkBtn);
    checkBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(tasksStore.getSummary().openCount, 0);
    assert.equal(slot.querySelector(".clinical-tasks-count"), null);
    assert.ok(toasts.some((t) => /Firebase/i.test(t)));
  } finally {
    env.restore();
  }
});
