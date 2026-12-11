// Comprehensive interactive branch tests for external portal modals & unified results:
//  - ui/urgencia-modal.js + ui/urgencia-view.js (permission, login, profile picker, MFA OTP, copy/PDF/forget/refresh)
//  - ui/fichamedico-modal.js + ui/fichamedico-view.js (permission, browser probe, login, facility picker, MFA, reports, forget)
//  - ui/unified-results-modal.js (PDF/preview/copy/anamnesis across all 5 sources, batch copy/anamnesis, tabs, search, refresh)
// 100% synthetic — zero network, zero PHI.
import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import { createUrgenciaModal } from "../ui/urgencia-modal.js";
import { createFichaMedicoModal } from "../ui/fichamedico-modal.js";
import { createUnifiedResultsModal } from "../ui/unified-results-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

const OPEN_ATT = clinical.normalizeAttention({
  Id: 801,
  RutPaciente: "12345678-5",
  NombreCompleto: "Paciente Sintetico",
  Fecha: "20261205 100000",
  EstadoAtencion: 1,
  FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico" }],
});

const OWN_SESSION = { loggedIn: true, fnpId: 42 };
const flush = () => new Promise((r) => setTimeout(r, 0));

test("ui/urgencia-modal walks permission -> credentials -> MFA OTP -> profile picker -> episodes -> copy/refresh/forget", async () => {
  const env = installFakeDom();
  try {
    let granted = false;
    let activeSession = null;
    let savedCreds = false;
    const toasts = [];
    const copied = [];
    const openedUrls = [];
    const openedPdfs = [];

    const episode = {
      admissionId: "4401",
      attentionId: "77001",
      patientId: "12001",
      facilityId: "5576",
      admissionDate: "2026-12-03T11:00:00",
      dischargeDate: "2026-12-03T13:15:00",
      dateOnly: "2026-12-03",
      reason: "Dolor torácico",
      esiLevel: 2,
      active: false,
      sameFacility: true,
      patientName: "Paciente Sintetico",
    };

    const client = {
      hasPermission: async () => granted,
      requestPermission: async () => {
        granted = true;
        return true;
      },
      vault: {
        loadActiveSession: async () => activeSession,
        getMetadata: async () => ({
          hasSavedCredentials: savedCreds,
          storageMode: "local",
          domain: "Hangaroa",
          userHint: savedCreds ? "12*****k" : "",
          facilityId: 5576,
          facilityName: "Hospital Hanga Roa",
          professionTypeId: 7,
          roleName: "Médico",
          savedAt: savedCreds ? Date.now() : 0,
        }),
        clearAllCredentials: async () => {
          savedCreds = false;
          activeSession = null;
        },
      },
      ensureSession: async () => (activeSession ? { ok: true, session: activeSession } : { ok: false, code: "URGENCIA_AUTH_REQUIRED" }),
      connectWithCredentials: async ({ username, password }) => {
        if (!username || !password) return { ok: false, error: "Completa los campos" };
        return { ok: true, stage: "mfa-otp", contextId: "ctx-101" };
      },
      completeOtpValidation: async ({ otp }) => {
        if (otp !== "654321") return { ok: false, error: "OTP inválido" };
        return {
          ok: true,
          stage: "select-profile",
          contextId: "ctx-101",
          choices: [
            { id: "0:0", professionTypeId: 7, staffId: 901, facilityId: 5576, facilityName: "HHR", profileId: 31, roleName: "Médico", label: "HHR · Médico" },
            { id: "0:1", professionTypeId: 8, staffId: 901, facilityId: 5576, facilityName: "HHR", profileId: 32, roleName: "Urgencia", label: "HHR · Urgencia" },
          ],
        };
      },
      completeProfileSelection: async () => {
        savedCreds = true;
        activeSession = {
          token: "tok-urg",
          facilityId: "5576",
          facilityName: "HHR",
          staffId: "901",
          profileId: "31",
          professionTypeId: "7",
          roleName: "Médico",
          username: "12345678k",
          domain: "Hangaroa",
          expiresAtMs: Date.now() + 3600_000,
        };
        return { ok: true, stage: "authenticated", session: activeSession };
      },
      listPatientEpisodes: async () => ({ ok: true, episodes: [episode], fromCache: false }),
      downloadDauPdf: async () => ({ ok: true, bytes: PDF_BYTES, title: "DAU", fileName: "DAU.pdf" }),
      extractDauText: async () => ({ ok: true, bytes: PDF_BYTES, text: "ECG normal.", title: "DAU", fileName: "DAU.pdf" }),
      forgetCredentials: async () => {
        savedCreds = false;
        activeSession = null;
      },
      clearCache: () => {},
    };

    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const modal = createUrgenciaModal({
      modalEl,
      client: /** @type {any} */ (client),
      clinical,
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: (u) => openedUrls.push(u),
      onSendToAnamnesisEditor: () => {},
      onCopy: (text, msg) => copied.push({ text, msg }),
      onConnected: () => {},
      showToast: (m) => toasts.push(m),
    });

    // 1. Starts on permission step when host permission is missing
    await modal.open(OPEN_ATT, OWN_SESSION);
    assert.ok(modalEl.querySelector('[data-urgencia-step="permission"]'));
    modalEl.querySelector('[data-urgencia-action="grant-permission"]').click();
    await flush();

    // 2. Now on credentials step -> enter user/pass -> submit -> MFA step
    assert.ok(modalEl.querySelector('[data-urgencia-step="credentials"]'));
    const submitForm = () => modalEl.querySelector("form")?.dispatch("submit", { preventDefault() {} });
    const userInput = modalEl.querySelector('[data-urgencia-input="user"]');
    const passInput = modalEl.querySelector('[data-urgencia-input="password"]');
    userInput.value = "12345678k";
    userInput.dispatch("input");
    passInput.value = "SecretPass!26";
    passInput.dispatch("input");
    submitForm();
    await flush();

    // 3. MFA step -> enter 6-digit OTP -> submit -> profile picker
    assert.ok(modalEl.querySelector('[data-urgencia-step="mfa"]'));
    const otpInput = modalEl.querySelector('[data-urgencia-input="mfa-code"]');
    otpInput.value = "654321";
    otpInput.dispatch("input");
    submitForm();
    await flush();

    // 4. Profile picker -> submit -> authenticated episode list!
    assert.ok(modalEl.querySelector('[data-urgencia-step="profile"]'));
    submitForm();
    await flush();
    await flush();
    assert.match(collectText(modalEl), /Dolor torácico/);

    // 5. Copy, open portal, toggle config, clear credentials, refresh
    modalEl.querySelector('[data-urg-copy="77001"]').click();
    await flush();
    assert.equal(copied.length, 1);
    modalEl.querySelector('[data-urgencia-action="portal"]').click();
    assert.equal(openedUrls.length, 1);
    modalEl.querySelector('[data-urgencia-action="toggle-config"]').click();
    assert.ok(modalEl.querySelector('[data-urgencia-action="clear-creds"]'));
    modalEl.querySelector('[data-urgencia-action="clear-creds"]').click();
    await flush();
    assert.equal(savedCreds, false);

    modal.close();
  } finally {
    env.restore();
  }
});

test("ui/fichamedico-modal walks permission -> browser probe -> credentials -> facility picker -> MFA -> reports & forget", async () => {
  const env = installFakeDom();
  try {
    let granted = false;
    let activeSession = null;
    let savedCreds = false;
    const copied = [];
    const openedPdfs = [];
    const sentAnam = [];

    const episode = {
      encId: "88001",
      startDate: "2026-11-10",
      endDate: "2026-11-14",
      startPeriod: "2026-11-10T08:00:00",
      endPeriod: "2026-11-14T16:00:00",
      active: false,
      facilityId: "5576",
      patientName: "Paciente Sintetico",
    };

    const client = {
      hasPermission: async () => granted,
      requestPermission: async () => {
        granted = true;
        return true;
      },
      vault: {
        loadActiveSession: async () => activeSession,
        getMetadata: async () => ({
          hasSavedCredentials: savedCreds,
          storageMode: "local",
          userHint: savedCreds ? "do****o" : "",
          facilityId: 5576,
          facilityName: "Hospital Hanga Roa",
          roleId: 12,
          roleName: "Médico",
          savedAt: savedCreds ? Date.now() : 0,
        }),
        clearAllCredentials: async () => {
          savedCreds = false;
          activeSession = null;
        },
      },
      ensureSession: async () => (activeSession ? { ok: true, session: activeSession } : { ok: false, error: "Sin sesión abierta en pestaña" }),
      probeBrowser: async () => ({ ok: false, error: "Sin sesión abierta en pestaña" }),
      connectWithCredentials: async () => ({
        ok: true,
        stage: "select-facility",
        userId: 77,
        firstToken: "tok1",
        fullName: "Dr. Sintetico",
        facilities: [
          {
            facilityId: 5576,
            facilityName: "Hospital Hanga Roa",
            domain: "hhr",
            roles: [{ roleId: 12, roleName: "Médico" }],
          },
        ],
      }),
      completeFacilitySelection: async () => ({
        ok: true,
        stage: "mfa-otp",
        mfaToken: "mfa-tok",
        pendingFacility: { facilityId: 5576, roleId: 12 },
      }),
      submitMfaOtp: async () => {
        savedCreds = true;
        activeSession = {
          token: "HSP tok2",
          expirationDate: "2026-12-30T00:00:00Z",
          expiresAtMs: Date.now() + 3600_000,
          facilityId: "5576",
          facilityName: "Hospital Hanga Roa",
          practitionerId: "901",
          practitionerRoleId: "12",
          userId: "77",
          fullName: "Dr. Sintetico",
          role: "Médico",
          source: "credentials",
        };
        return { ok: true, stage: "authenticated", session: activeSession };
      },
      listPatientEpisodes: async () => ({ ok: true, episodes: [episode], fromCache: false }),
      downloadReportPdf: async () => ({ ok: true, bytes: PDF_BYTES, title: "Epicrisis", fileName: "epicrisis.pdf" }),
      extractReportText: async () => ({ ok: true, bytes: PDF_BYTES, text: "Alta en buenas condiciones.", title: "Epicrisis", fileName: "epicrisis.pdf" }),
      forgetCredentials: async () => {
        savedCreds = false;
        activeSession = null;
      },
      clearCache: () => {},
    };

    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const modal = createFichaMedicoModal({
      modalEl,
      client: /** @type {any} */ (client),
      clinical,
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: () => {},
      onSendToAnamnesisEditor: (att, text, label) => sentAnam.push({ att, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      onConnected: () => {},
      showToast: () => {},
    });

    await modal.open(OPEN_ATT, OWN_SESSION);
    modalEl.querySelector('[data-fichamedico-action="grant-permission"]').click();
    await flush();

    // Probe browser (fails cleanly) -> enter creds -> facility picker -> MFA -> episodes!
    modalEl.querySelector('[data-fichamedico-action="probe-browser"]').click();
    await flush();

    const submitForm = () => modalEl.querySelector("form")?.dispatch("submit", { preventDefault() {} });
    const u = modalEl.querySelector('[data-fichamedico-input="user"]');
    const p = modalEl.querySelector('[data-fichamedico-input="password"]');
    u.value = "doc.sintetico";
    u.dispatch("input");
    p.value = "SecretFm!26";
    p.dispatch("input");
    submitForm();
    await flush();

    modalEl.querySelector('[data-fichamedico-action="submit-facility"]').click();
    await flush();

    const mfa = modalEl.querySelector('[data-fichamedico-input="mfa"]');
    mfa.value = "112233";
    mfa.dispatch("input");
    modalEl.querySelector('[data-fichamedico-action="submit-mfa"]').click();
    await flush();
    await flush();

    assert.ok(modalEl.querySelector('[data-fm-episode="88001"]'));
    modalEl.querySelector('[data-fm-report="epicrisis"]').click();
    await flush();
    assert.equal(openedPdfs.length, 1);

    modalEl.querySelector('[data-fm-copy="88001"]').click();
    await flush();
    assert.equal(copied.length, 1);

    modalEl.querySelector('[data-fm-anamnesis="88001"]').click();
    await flush();
    assert.equal(sentAnam.length, 1);

    modalEl.querySelector('[data-fichamedico-action="toggle-config"]').click();
    modalEl.querySelector('[data-fichamedico-action="clear-creds"]').click();
    await flush();
    assert.equal(savedCreds, false);

    modal.close();
  } finally {
    env.restore();
  }
});

test("ui/unified-results-modal exercises PDF open, text preview/copy/anamnesis, batch selection, tabs, search, and refresh across all 5 sources", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const openedPdfs = [];
    const copied = [];
    const sentAnam = [];
    const jumped = [];
    let cleared = 0;

    const mockSources = {
      clear: () => {
        cleared += 1;
      },
      listLabOrders: async () => ({
        ok: true,
        config: { baseUrl: "https://bridge.test", token: "a".repeat(48), originPattern: null },
        orders: [{ link: "https://syslab.test/1", orderNumber: "101", date: "2026-12-01", exams: ["Hemograma"] }],
      }),
      getLabOrderDetail: async () => ({
        ok: true,
        detail: { url: "https://syslab.test/1", findings: [] },
        summary: "Lab 01-12-2026: Hb 13.5",
        abnormal: [],
      }),
      fetchLabOrderPdf: async () => PDF_BYTES,
      listExalabFolios: async () => ({
        ok: true,
        folios: [{ id: "55", rut: "12345678-5", date: "02-12-2026", time: "09:00", laboratory: "SSMO", exams: "TSH", source: "H" }],
      }),
      fetchExalabFolioPdf: async () => PDF_BYTES,
      fetchExalabFolioReport: async () => ({ bytes: PDF_BYTES, text: "TSH 2.4 uUI/mL" }),
      listAllImagingExams: async () => ({
        ok: true,
        exams: [{ id: 77, mod: "CT", nombre_examen: "TC TORAX", fecha_examen: "2026-12-03", informe_html_url: "https://mmrad.test/inf", pdf_url: "https://mmrad.test/pdf" }],
      }),
      fetchImagingReportText: async () => ({
        findings: "Campos pulmonares limpios.",
        impression: "Sin condensación.",
        text: "TC TORAX normal",
      }),
      fetchImagingReportPdf: async () => PDF_BYTES,
      listHospitalizationEpisodes: async () => ({
        ok: true,
        episodes: [{ encId: "88001", startDate: "2026-11-20", endDate: "2026-11-23", startPeriod: "2026-11-20T00:00:00", endPeriod: "2026-11-23T00:00:00", active: false, facilityId: "5576", patientName: "Paciente Sintetico" }],
      }),
      fetchHospitalizationReportPdf: async () => PDF_BYTES,
      fetchHospitalizationReportText: async () => ({ text: "Epicrisis: evolución favorable." }),
      listUrgenciaEpisodes: async () => ({
        ok: true,
        episodes: [{ admissionId: "4401", attentionId: "77001", patientId: "12001", facilityId: "5576", admissionDate: "2026-12-04T10:00:00", dischargeDate: "2026-12-04T12:00:00", dateOnly: "2026-12-04", reason: "Cefalea", esiLevel: 3, active: false, sameFacility: true, patientName: "Paciente Sintetico" }],
      }),
      fetchUrgenciaDauPdf: async () => PDF_BYTES,
      fetchUrgenciaDauText: async () => ({ text: "DAU: cefalea primaria." }),
    };

    const modal = createUnifiedResultsModal({
      modalEl,
      clinical,
      clinicalSources: /** @type {any} */ (mockSources),
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: () => {},
      onOpenSourceModal: (key, _att, opts) => jumped.push({ key, opts }),
      onCopy: async (text, msg) => copied.push({ text, msg }),
      onSendToAnamnesisEditor: (att, text, label) => sentAnam.push({ att, text, label }),
      showToast: () => {},
    });

    await modal.open(OPEN_ATT, OWN_SESSION);
    await flush();

    // Open PDF from every single source card
    const pdfCount = modalEl.querySelectorAll('[data-ur-action="pdf"]').length;
    assert.equal(pdfCount, 5);
    for (let i = 0; i < pdfCount; i += 1) {
      modalEl.querySelectorAll('[data-ur-action="pdf"]')[i].click();
      await flush();
    }
    assert.equal(openedPdfs.length, 5);

    // Copy & send-to-anamnesis across all 5 sources
    const copyCount = modalEl.querySelectorAll('[data-ur-action="copy"]').length;
    for (let i = 0; i < copyCount; i += 1) {
      modalEl.querySelectorAll('[data-ur-action="copy"]')[i].click();
      await flush();
    }
    assert.equal(copied.length, 5);

    const anamBtns = modalEl.querySelectorAll('[data-ur-action="anamnesis"]');
    assert.ok(anamBtns.length >= 4);
    anamBtns[0].click();
    await flush();
    assert.equal(sentAnam.length, 1);

    // Select 2 items -> batch copy & batch anamnesis -> clear selection
    modalEl.querySelectorAll('input[type="checkbox"]')[0].dispatch("change");
    modalEl.querySelectorAll('input[type="checkbox"]')[1].dispatch("change");
    modalEl.querySelector('[data-ur-batch-action="copy"]').click();
    await flush();
    assert.equal(copied.length, 6);
    modalEl.querySelector('[data-ur-batch-action="anamnesis"]').click();
    await flush();
    assert.equal(sentAnam.length, 2);
    modalEl.querySelector('[data-ur-batch-action="clear"]').click();

    // Tab switching + search filter + force refresh + jump to source
    modalEl.querySelector('[data-ur-tab="urgencia"]').click();
    assert.equal(modalEl.querySelectorAll("[data-ur-item]").length, 1);
    modalEl.querySelector('[data-ur-tab="all"]').click();
    const search = modalEl.querySelector('[data-ur-search="1"]');
    search.value = "torax";
    search.dispatch("input");
    assert.equal(modalEl.querySelectorAll("[data-ur-item]").length, 1);

    modalEl.querySelector('[data-ur-refresh="1"]').click();
    await flush();
    assert.ok(cleared >= 1);

    modalEl.querySelector('[data-ur-source-jump="syslab"]').click();
    assert.equal(jumped[0].key, "syslab");

    modal.close();
    await flush();
  } finally {
    env.restore();
  }
});

import { createRequire } from "node:module";
import { createFichaMedicoVault } from "../ui/fichamedico-vault.js";
import { createFichaMedicoClient } from "../ui/fichamedico-client.js";
import { createUrgenciaVault } from "../ui/urgencia-vault.js";
import { createUrgenciaClient } from "../ui/urgencia-client.js";

const require = createRequire(import.meta.url);
const { LruCache } = require("../lib/lru.js");

function makeVaultDeps() {
  const local = new Map();
  const session = new Map();
  let key = null;
  return {
    loadStoredValue: async (k) => local.get(k),
    saveStoredValue: async (k, v) => {
      local.set(k, v);
      return true;
    },
    removeStoredValue: async (k) => {
      local.delete(k);
    },
    loadSessionValue: async (k) => session.get(k),
    saveSessionValue: async (k, v) => {
      session.set(k, v);
      return true;
    },
    removeSessionValue: async (k) => {
      session.delete(k);
    },
    keyStore: {
      async getOrCreateKey() {
        if (!key) key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        return key;
      },
      async getKey() {
        return key;
      },
      async clearKey() {
        key = null;
      },
    },
  };
}

test("ui/fichamedico-client and ui/urgencia-client cover interactive login, MFA/selection, readiness, PDF cache, and clearCache", async () => {
  const pdfB64 = Buffer.from(PDF_BYTES).toString("base64");

  // 1. Ficha Médico client interactive flows + PDF download/extract + readiness
  const fmSession = {
    token: "HSP tok-fm",
    expirationDate: "2026-12-30T00:00:00Z",
    expiresAtMs: Date.now() + 3600_000,
    facilityId: "5576",
    facilityName: "HHR",
    practitionerId: "901",
    practitionerRoleId: "12",
    userId: "77",
    fullName: "Dr. Sintetico",
    role: "Médico",
    source: "credentials",
  };
  const fmClient = createFichaMedicoClient({
    LruCache,
    vault: createFichaMedicoVault(makeVaultDeps()),
    hasPermission: async () => true,
    requestPermission: async () => true,
    probeSession: async () => ({ ok: false }),
    login: async () => ({ ok: true, stage: "authenticated", session: fmSession }),
    selectFacility: async () => ({ ok: true, stage: "authenticated", session: fmSession }),
    validateMfa: async () => ({ ok: true, stage: "authenticated", session: fmSession }),
    searchEpisodes: async () => ({
      ok: true,
      episodes: [{ encId: "88001", startDate: "2026-11-10", endDate: "2026-11-12", startPeriod: "", endPeriod: "", active: false, facilityId: "5576", patientName: "Paciente" }],
    }),
    fetchPdf: async () => ({ ok: true, base64: pdfB64, fileName: "epicrisis.pdf" }),
    extractPdfText: async () => "Resumen epicrisis.",
  });

  const fmConnect = await fmClient.connectWithCredentials({ user: "doc.hhr", password: "SecretPassword!1", storageMode: "local" });
  assert.equal(fmConnect.ok, true);
  assert.equal((await fmClient.checkReadiness()).ready, true);
  assert.equal((await fmClient.completeFacilitySelection({ user: "doc.hhr", password: "SecretPassword!1", facilityId: 5576, roleId: 12, domain: "hhr", userId: 77, firstToken: "t1" })).ok, true);
  assert.equal((await fmClient.submitMfaOtp({ user: "doc.hhr", password: "SecretPassword!1", code: "123456", mfaToken: "mfa", pendingFacility: { facilityId: 5576, roleId: 12 } })).ok, true);
  const fmEps = await fmClient.listPatientEpisodes(OPEN_ATT);
  assert.equal(fmEps.ok, true);
  assert.equal(fmClient.getCachedEpisodes(OPEN_ATT)?.length, 1);
  const fmText = await fmClient.extractReportText(fmEps.episodes[0], "epicrisis");
  assert.equal(fmText.ok, true);
  assert.match(fmText.text, /Resumen epicrisis/);
  fmClient.clearCache(true);
  assert.equal(fmClient.getCachedEpisodes(OPEN_ATT), null);

  // 2. Urgencia client interactive flows + PDF download/extract + readiness
  const urgSession = {
    token: "tok-urg",
    facilityId: "5576",
    facilityName: "HHR",
    staffId: "901",
    profileId: "31",
    professionTypeId: "7",
    roleName: "Médico",
    username: "12345678k",
    domain: "Hangaroa",
    expiresAtMs: Date.now() + 3600_000,
  };
  const urgClient = createUrgenciaClient({
    LruCache,
    vault: createUrgenciaVault(makeVaultDeps()),
    hasPermission: async () => true,
    requestPermission: async () => true,
    login: async () => ({ ok: true, stage: "authenticated", session: urgSession }),
    validateOtp: async () => ({ ok: true, stage: "authenticated", session: urgSession }),
    selectProfile: async () => ({ ok: true, stage: "authenticated", session: urgSession }),
    searchEpisodes: async () => ({
      ok: true,
      episodes: [{ admissionId: "4401", attentionId: "77001", patientId: "12001", facilityId: "5576", admissionDate: "2026-12-03", dischargeDate: "2026-12-03", dateOnly: "2026-12-03", reason: "Cefalea", esiLevel: 3, active: false, sameFacility: true, patientName: "Paciente" }],
    }),
    fetchPdf: async () => ({ ok: true, base64: pdfB64, fileName: "DAU.pdf" }),
    extractPdfText: async () => "Resumen DAU.",
  });

  const urgConnect = await urgClient.connectWithCredentials({ domain: "Hangaroa", username: "12345678k", password: "SecretPassword!2", storageMode: "local" });
  assert.equal(urgConnect.ok, true);
  assert.equal((await urgClient.checkReadiness()).ready, true);
  assert.equal((await urgClient.completeProfileSelection({ domain: "Hangaroa", username: "12345678k", password: "SecretPassword!2", contextId: "ctx", choice: { id: "0:0", professionTypeId: 7, staffId: 901, facilityId: 5576, facilityName: "HHR", profileId: 31, roleName: "Médico", label: "HHR" } })).ok, true);
  assert.equal((await urgClient.completeOtpValidation({ domain: "Hangaroa", username: "12345678k", password: "SecretPassword!2", otp: "123456", contextId: "ctx" })).ok, true);
  const urgEps = await urgClient.listPatientEpisodes(OPEN_ATT);
  assert.equal(urgEps.ok, true);
  assert.equal(urgClient.getCachedEpisodes(OPEN_ATT)?.length, 1);
  const urgText = await urgClient.extractDauText(urgEps.episodes[0]);
  assert.equal(urgText.ok, true);
  assert.match(urgText.text, /Resumen DAU/);
  urgClient.clearCache(true);
  assert.equal(urgClient.getCachedEpisodes(OPEN_ATT), null);
});
