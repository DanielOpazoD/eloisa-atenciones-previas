import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createUrgenciaVault } from "../ui/urgencia-vault.js";
import { createUrgenciaClient } from "../ui/urgencia-client.js";
import { createUrgenciaModal } from "../ui/urgencia-modal.js";
import { renderEmittedDocumentsSection } from "../ui/detail-docs-bar.js";
import { createClinicalSources } from "../ui/clinical-sources.js";
import { collectRecordExport } from "../ui/record-export-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const urg = require("../lib/urgencia.js");
const Contracts = require("../lib/rayen-contracts.js");
const { createBgExternalHandlers } = require("../lib/bg-external-handlers.js");
const { LruCache } = require("../lib/lru.js");

const VALID_RUN = "12345678-5";
const VALID_RUN_CLEAN = "123456785";
const OTHER_RUN_CLEAN = "111111111";
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
const ENCODED_TICKET = Buffer.from("synthetic-sdx-ticket-token").toString("base64");

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function pdfResponse(bytes = PDF_BYTES, status = 200, contentType = "application/pdf") {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (String(k).toLowerCase() === "content-type" ? contentType : "") },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    json: async () => null,
  };
}

function makeNativeProfile({ facilityId = 5576, staffId = 901, profileId = 31 } = {}) {
  return {
    Id: profileId,
    IsDeleted: false,
    Permissions: ["READ_PATIENT_HISTORY"],
    StaffMember: {
      IdStaffMember: staffId,
      IdHealthCareCenter: facilityId,
      IsDeleted: false,
    },
  };
}

function makeWebCryptoKeyStore() {
  /** @type {CryptoKey | null} */
  let key = null;
  let clearedCount = 0;
  return {
    get clearedCount() {
      return clearedCount;
    },
    async getOrCreateKey() {
      if (!key) {
        key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      }
      return key;
    },
    async getKey() {
      return key;
    },
    async clearKey() {
      key = null;
      clearedCount += 1;
    },
  };
}

test("lib/urgencia handles native login, profile picker, MFA OTP, SDX-TICKET exchange, and secret scrubbing", async () => {
  // 1. Single profile auto-completes login + /api/tokenAcceso/
  const loginCalls = [];
  const autoRes = await urg.loginWithCredentials({
    domain: "Hangaroa",
    username: "12345678k",
    password: "SuperSecretUrgPassword!26",
    fetchImpl: async (url, init) => {
      loginCalls.push([url, JSON.parse(init.body)]);
      if (url.endsWith("/api/usuario/login")) {
        return jsonResponse({
          ContextId: "ctx-secret-001",
          StatusMFA: 200,
          Usuarios: [
            {
              IsDeleted: false,
              HealthCareCenter: "Hospital Hanga Roa",
              Profile: makeNativeProfile(),
              HealthPractitionerTypes: [{ Id: 7, Name: "Médico Cirujano", IsDeleted: false }],
            },
          ],
        });
      }
      if (url.endsWith("/api/tokenAcceso/")) {
        return jsonResponse({
          EncodedToken: ENCODED_TICKET,
          Profile: makeNativeProfile(),
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });
  assert.equal(autoRes.ok, true);
  assert.equal(autoRes.stage, "authenticated");
  assert.equal(autoRes.session.token, ENCODED_TICKET);
  assert.equal(autoRes.session.facilityId, "5576");
  assert.equal(autoRes.session.domain, "Hangaroa");
  assert.equal(loginCalls.length, 2);
  assert.equal(loginCalls[0][1].Domain, "Hangaroa");

  // 2. Multiple profiles return select-profile stage
  const multiRes = await urg.loginWithCredentials({
    domain: "Hangaroa",
    username: "12345678k",
    password: "SuperSecretUrgPassword!26",
    fetchImpl: async () =>
      jsonResponse({
        ContextId: "ctx-multi-002",
        StatusMFA: 200,
        Usuarios: [
          {
            IsDeleted: false,
            HealthCareCenter: "Hospital Hanga Roa",
            Profile: makeNativeProfile({ facilityId: 5576, staffId: 901, profileId: 31 }),
            HealthPractitionerTypes: [
              { Id: 7, Name: "Médico", IsDeleted: false },
              { Id: 8, Name: "Urgencia", IsDeleted: false },
            ],
          },
        ],
      }),
  });
  assert.equal(multiRes.ok, true);
  assert.equal(multiRes.stage, "select-profile");
  assert.equal(multiRes.choices.length, 2);

  // 3. MFA required (StatusMFA === 99999) -> validate 6-digit OTP -> /api/tokenAcceso/
  const mfaFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith("/api/usuario/login")) {
      return jsonResponse({ ContextId: "ctx-mfa-003", StatusMFA: 99999 });
    }
    if (url.endsWith("/api/emergencyAccess/Validate")) {
      assert.equal(body.Codigo, "654321");
      assert.equal(body.ContextId, "ctx-mfa-003");
      return jsonResponse([
        {
          Valido: true,
          Usuarios: [
            {
              IsDeleted: false,
              HealthCareCenter: "Hospital Hanga Roa",
              Profile: makeNativeProfile(),
              HealthPractitionerTypes: [{ Id: 7, Name: "Médico", IsDeleted: false }],
            },
          ],
        },
      ]);
    }
    if (url.endsWith("/api/tokenAcceso/")) {
      return jsonResponse({ EncodedToken: ENCODED_TICKET, Profile: makeNativeProfile() });
    }
    throw new Error(`Unexpected MFA URL ${url}`);
  };
  const stepMfa = await urg.loginWithCredentials({
    domain: "Hangaroa",
    username: "12345678k",
    password: "SuperSecretUrgPassword!26",
    fetchImpl: mfaFetch,
  });
  assert.equal(stepMfa.ok, true);
  assert.equal(stepMfa.stage, "mfa-otp");
  const afterOtp = await urg.validateOtpAndComplete({
    fetchImpl: mfaFetch,
    domain: "Hangaroa",
    username: "12345678k",
    otp: "654 321",
    contextId: stepMfa.contextId,
  });
  assert.equal(afterOtp.ok, true);
  assert.equal(afterOtp.stage, "authenticated");
  assert.equal(afterOtp.session.token, ENCODED_TICKET);

  // 4. Secret scrubbing never leaks password or SDX-TICKET
  const scrubbed = urg.scrubUrgenciaError(
    "Error con pass SuperSecretUrgPassword!26 y SDX-TICKET secretTicketToken99999",
    ["SuperSecretUrgPassword!26"]
  );
  assert.doesNotMatch(scrubbed, /SuperSecretUrgPassword!26/);
  assert.doesNotMatch(scrubbed, /secretTicketToken99999/);
  assert.match(scrubbed, /\[REDACTED\]/);
});

test("lib/urgencia enforces fail-closed RUN & encounter verification and downloads DAU_C.pdf with 5xx retry", async () => {
  const session = { token: ENCODED_TICKET, facilityId: "5576" };
  const searched = await urg.searchPatientDauEpisodes({
    session,
    rut: VALID_RUN,
    fetchImpl: async (url, init) => {
      assert.equal(init.headers.Authorization, `SDX-TICKET ${ENCODED_TICKET}`);
      assert.match(url, /\/api\/emergencyAdmissionsByPatient\/\?Rut=123456785&IdIdentificationType=0$/);
      return jsonResponse([
        {
          Id: 65001,
          IdFacility: 5576,
          IsDeleted: false,
          AdmissionDateTime: "2026-12-02T14:20:00",
          DateTimeDischarge: "2026-12-02T16:10:00",
          Reason: "Dolor torácico",
          Priority: 2,
          Patient: { Id: 12001, Rut: VALID_RUN_CLEAN, Name: "Paciente", FathersFamilyName: "Sintetico", IsDeleted: false },
          PatientCare: {
            Id: 76001,
            IdHealthCareCenter: 5576,
            IsDeleted: false,
            ESICategorizations: [{ ESICategorization: 2, Reason: "Dolor torácico" }],
          },
        },
        {
          // Other patient must be rejected fail-closed
          Id: 99999,
          IdFacility: 5576,
          IsDeleted: false,
          AdmissionDateTime: "2026-12-04T10:00:00",
          Patient: { Id: 88888, Rut: OTHER_RUN_CLEAN, IsDeleted: false },
          PatientCare: { Id: 77777, IdHealthCareCenter: 5576, IsDeleted: false },
        },
        {
          // Deleted row must be ignored
          Id: 65002,
          IdFacility: 5576,
          IsDeleted: true,
          Patient: { Id: 12001, Rut: VALID_RUN_CLEAN, IsDeleted: false },
          PatientCare: { Id: 76002, IdHealthCareCenter: 5576, IsDeleted: false },
        },
      ]);
    },
  });
  assert.equal(searched.ok, true);
  assert.equal(searched.episodes.length, 1);
  const ep = searched.episodes[0];
  assert.equal(ep.admissionId, "65001");
  assert.equal(ep.attentionId, "76001");
  assert.equal(ep.patientId, "12001");
  assert.equal(ep.esiLevel, 2);
  assert.equal(ep.sameFacility, true);

  // Download DAU_C.pdf verifies encounter first and retries once on 500
  let dauAttempts = 0;
  const seenUrls = [];
  const pdfRes = await urg.fetchDauPdf({
    session,
    admissionId: ep.admissionId,
    attentionId: ep.attentionId,
    patientId: ep.patientId,
    facilityId: ep.facilityId,
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes("/encounters/76001")) {
        return jsonResponse({
          Id: 76001,
          IsDeleted: false,
          IsEmergency: true,
          IdPatient: 12001,
          IdEmergencyAdmission: 65001,
          IdHealthCareCenter: 5576,
        });
      }
      if (url.includes("/api/reportes/DAU_C.pdf")) {
        dauAttempts += 1;
        return dauAttempts === 1 ? pdfResponse(new Uint8Array(), 500) : pdfResponse();
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });
  assert.equal(pdfRes.ok, true);
  assert.equal(dauAttempts, 2);
  assert.ok(seenUrls.some((u) => u.includes("nodId=5576&iurgId=65001&atenId=76001&uspId=12001")));

  // Rejects encounter identity mismatch fail-closed (never calls DAU_C.pdf)
  const mismatchRes = await urg.fetchDauPdf({
    session,
    admissionId: ep.admissionId,
    attentionId: ep.attentionId,
    patientId: ep.patientId,
    facilityId: ep.facilityId,
    fetchImpl: async (url) => {
      assert.ok(url.includes("/encounters/"), "must fail before requesting PDF");
      return jsonResponse({
        Id: 76001,
        IsDeleted: false,
        IsEmergency: true,
        IdPatient: 999999, // Wrong patient!
        IdEmergencyAdmission: 65001,
        IdHealthCareCenter: 5576,
      });
    },
  });
  assert.equal(mismatchRes.ok, false);
  assert.equal(mismatchRes.code, "URGENCIA_IDENTITY_MISMATCH");
});

test("ui/urgencia-vault encrypts credentials with real Web Crypto AES-256-GCM and stores zero plaintext", async () => {
  const localStore = new Map();
  const sessionStore = new Map();
  const keyStore = makeWebCryptoKeyStore();

  const vault = createUrgenciaVault({
    loadStoredValue: async (k) => localStore.get(k),
    saveStoredValue: async (k, v) => {
      localStore.set(k, v);
      return true;
    },
    removeStoredValue: async (k) => {
      localStore.delete(k);
    },
    loadSessionValue: async (k) => sessionStore.get(k),
    saveSessionValue: async (k, v) => {
      sessionStore.set(k, v);
      return true;
    },
    removeSessionValue: async (k) => {
      sessionStore.delete(k);
    },
    keyStore,
  });

  const saved = await vault.saveCredentials({
    domain: "Hangaroa",
    username: "12345678k",
    password: "SecretUrgencyPass!2026",
    facilityId: 5576,
    professionTypeId: 7,
    storageMode: "local",
  });
  assert.equal(saved.ok, true);

  const rawStored = JSON.stringify([...localStore.entries()]);
  assert.doesNotMatch(rawStored, /SecretUrgencyPass!2026/);
  assert.doesNotMatch(rawStored, /12345678k/);

  const restored = await vault.loadCredentials();
  assert.equal(restored?.domain, "Hangaroa");
  assert.equal(restored?.username, "12345678k");
  assert.equal(restored?.password, "SecretUrgencyPass!2026");
  assert.equal(restored?.facilityId, 5576);

  await vault.saveActiveSession({
    token: ENCODED_TICKET,
    facilityId: "5576",
    facilityName: "Hospital Hanga Roa",
    staffId: "901",
    profileId: "31",
    professionTypeId: "7",
    roleName: "Médico",
    username: "12345678k",
    domain: "Hangaroa",
    expiresAtMs: Date.now() + 3600_000,
  });
  assert.equal((await vault.loadActiveSession())?.token, ENCODED_TICKET);
  await vault.clearVolatileSession();
  assert.equal(await vault.loadActiveSession(), null);
  assert.equal((await vault.loadCredentials())?.username, "12345678k");

  await vault.clearAllCredentials();
  assert.equal(await vault.loadCredentials(), null);
  assert.ok(keyStore.clearedCount >= 1);
});

test("ui/urgencia-client coalesces auto-login and silently reconnects once after 401", async () => {
  const localStore = new Map();
  const sessionStore = new Map();
  const vault = createUrgenciaVault({
    loadStoredValue: async (k) => localStore.get(k),
    saveStoredValue: async (k, v) => {
      localStore.set(k, v);
      return true;
    },
    removeStoredValue: async (k) => {
      localStore.delete(k);
    },
    loadSessionValue: async (k) => sessionStore.get(k),
    saveSessionValue: async (k, v) => {
      sessionStore.set(k, v);
      return true;
    },
    removeSessionValue: async (k) => {
      sessionStore.delete(k);
    },
    keyStore: makeWebCryptoKeyStore(),
  });
  await vault.saveCredentials({
    domain: "Hangaroa",
    username: "12345678k",
    password: "Password!2026",
    facilityId: 5576,
    professionTypeId: 7,
    storageMode: "local",
  });

  let loginCalls = 0;
  let searchCalls = 0;
  const client = createUrgenciaClient({
    LruCache,
    vault,
    hasPermission: async () => true,
    requestPermission: async () => true,
    login: async () => {
      loginCalls += 1;
      return {
        ok: true,
        stage: "authenticated",
        session: {
          token: `tok-${loginCalls}`,
          facilityId: "5576",
          facilityName: "HHR",
          staffId: "901",
          profileId: "31",
          professionTypeId: "7",
          roleName: "Médico",
          username: "12345678k",
          domain: "Hangaroa",
          expiresAtMs: Date.now() + 3600_000,
        },
      };
    },
    validateOtp: async () => ({ ok: false }),
    selectProfile: async () => ({ ok: false }),
    searchEpisodes: async ({ session }) => {
      searchCalls += 1;
      if (session.token === "tok-1") {
        return { ok: false, code: "URGENCIA_AUTH_REQUIRED", error: "Sesión vencida" };
      }
      return {
        ok: true,
        episodes: [
          {
            admissionId: "65001",
            attentionId: "76001",
            patientId: "12001",
            facilityId: "5576",
            admissionDate: "2026-12-02T14:20:00",
            dischargeDate: "2026-12-02T16:10:00",
            dateOnly: "2026-12-02",
            reason: "Fiebre",
            esiLevel: 3,
            active: false,
            sameFacility: true,
            patientName: "Paciente Sintetico",
          },
        ],
      };
    },
    fetchPdf: async () => ({
      ok: true,
      base64: Buffer.from(PDF_BYTES).toString("base64"),
      fileName: "DAU_76001.pdf",
    }),
    extractPdfText: async () => "DIAGNOSTICO: Cuadro viral respiratorio.",
  });

  const [s1, s2] = await Promise.all([client.ensureSession(), client.ensureSession()]);
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  assert.equal(loginCalls, 1);

  const att = clinical.normalizeAttention({
    Id: 201,
    RutPaciente: VALID_RUN,
    NombreCompleto: "Paciente Sintetico",
    Fecha: "20261205 100000",
    EstadoAtencion: 1,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico" }],
  });
  const listed = await client.listPatientEpisodes(att);
  assert.equal(listed.ok, true);
  assert.equal(listed.episodes.length, 1);
  assert.equal(loginCalls, 2);
  assert.equal(searchCalls, 2);

  const extracted = await client.extractDauText(listed.episodes[0]);
  assert.equal(extracted.ok, true);
  assert.match(extracted.text, /Cuadro viral/);
});

test("ui/urgencia-modal & inline detail-docs-bar DAU chip render episodes, open PDF, and gate Anamnesis", async () => {
  const env = installFakeDom();
  try {
    const episode = {
      admissionId: "65001",
      attentionId: "76001",
      patientId: "12001",
      facilityId: "5576",
      admissionDate: "2026-12-02T14:20:00",
      dischargeDate: "2026-12-02T16:10:00",
      dateOnly: "2026-12-02",
      reason: "Cefalea intensa",
      esiLevel: 3,
      active: false,
      sameFacility: true,
      patientName: "Paciente Sintetico",
    };
    const openAtt = clinical.normalizeAttention({
      Id: 501,
      RutPaciente: VALID_RUN,
      NombreCompleto: "Paciente Sintetico",
      Fecha: "20261205 100000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico" }],
    });

    // 1. Inline DAU printable chip in detail docs bar
    const openedDau = [];
    const bar = renderEmittedDocumentsSection(openAtt, {
      clinical,
      urgencias: [episode],
      onOpenDoc: () => {},
      onOpenUrgenciaDau: (_att, ep) => openedDau.push(ep.attentionId),
    });
    assert.ok(bar);
    const chip = bar.querySelector(".doc-dau-menu-trigger");
    assert.ok(chip);
    assert.match(collectText(chip), /DAU/);
    chip.click();
    bar.querySelector('[data-dau-doc="76001"]').click();
    assert.deepEqual(openedDau, ["76001"]);

    // 2. Modal renders episode card, PDF button, and Anamnesis button for own open encounter
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const openedPdfs = [];
    const sentAnamnesis = [];
    const mockClient = {
      hasPermission: async () => true,
      requestPermission: async () => true,
      vault: {
        loadActiveSession: async () => ({
          token: ENCODED_TICKET,
          facilityId: "5576",
          facilityName: "HHR",
          staffId: "901",
          profileId: "31",
          professionTypeId: "7",
          roleName: "Médico",
          username: "12345678k",
          domain: "Hangaroa",
          expiresAtMs: Date.now() + 3600_000,
        }),
        getMetadata: async () => ({
          hasSavedCredentials: true,
          storageMode: "local",
          domain: "Hangaroa",
          userHint: "12*****k",
          facilityId: 5576,
          facilityName: "HHR",
          professionTypeId: 7,
          roleName: "Médico",
          savedAt: Date.now(),
        }),
      },
      listPatientEpisodes: async () => ({ ok: true, episodes: [episode], fromCache: false }),
      downloadDauPdf: async () => ({ ok: true, bytes: PDF_BYTES, title: "DAU (02-12-2026)", fileName: "DAU.pdf" }),
      extractDauText: async () => ({ ok: true, bytes: PDF_BYTES, text: "Cefalea tensional.", title: "DAU", fileName: "DAU.pdf" }),
      clearCache: () => {},
    };
    const modal = createUrgenciaModal({
      modalEl,
      client: /** @type {any} */ (mockClient),
      clinical,
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: () => {},
      onSendToAnamnesisEditor: (att, text, label) => sentAnamnesis.push({ att, text, label }),
      onCopy: () => {},
      showToast: () => {},
    });
    await modal.open(openAtt, { loggedIn: true, fnpId: 42 });
    assert.equal(modal.isOpen(), true);
    assert.match(collectText(modalEl), /Cefalea intensa/);
    modalEl.querySelector('[data-urg-pdf="76001"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(openedPdfs.length, 1);

    modalEl.querySelector('[data-urg-anamnesis="76001"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sentAnamnesis.length, 1);
    assert.match(sentAnamnesis[0].text, /DAU Urgencias/);
    assert.match(sentAnamnesis[0].text, /Cefalea tensional/);
    modal.close();
  } finally {
    env.restore();
  }
});

test("background handleUrgenciaRequest enforces permissions & sender auth, and Full-Record PDF export includes DAU", async () => {
  let permGranted = false;
  let searchCalled = 0;
  const handlers = createBgExternalHandlers({
    chromeApi: /** @type {any} */ ({
      runtime: { id: "ext-id" },
      permissions: { contains: async () => permGranted },
    }),
    contracts: Contracts,
    urgenciaApi: /** @type {any} */ ({
      ...urg,
      searchPatientDauEpisodes: async () => {
        searchCalled += 1;
        return { ok: true, episodes: [] };
      },
    }),
    fetchImpl: async () => jsonResponse({}),
    isExtensionPageSender: (sender) => sender?.id === "ext-id",
    rejectUnauthorizedSender: (sendResponse, code) => {
      sendResponse({ ok: false, code, error: "Origen no autorizado" });
      return true;
    },
  });

  const unauth = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "other-ext" }, resolve);
  });
  assert.equal(unauth.ok, false);
  assert.equal(searchCalled, 0);

  const denied = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "ext-id" }, resolve);
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.URGENCIA_PERMISSION_DENIED);
  assert.equal(searchCalled, 0);

  permGranted = true;
  const ok = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.URGENCIA_SEARCH_EPISODES;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "ext-id" }, resolve);
  });
  assert.equal(ok.ok, true);
  assert.equal(searchCalled, 1);

  // Full-Record PDF export includes DAU PDFs
  const att = clinical.normalizeAttention({
    Id: 700,
    RutPaciente: VALID_RUN,
    NombreCompleto: "Paciente Sintetico",
    Fecha: "20261205 100000",
    EstadoAtencion: 2,
  });
  const sources = createClinicalSources({
    LruCache,
    getSyslabConfig: async () => ({ baseUrl: "", token: "", originPattern: null }),
    hasSyslabPermission: async () => false,
    searchSyslabExams: async () => ({ ok: false }),
    fetchSyslabDetails: async () => ({ ok: false }),
    fetchSyslabPdf: async () => ({ ok: false }),
    hasMmradPermission: async () => false,
    searchMmradExams: async () => ({ ok: false }),
    fetchMmradReport: async () => ({ ok: false }),
    fetchMmradPdf: async () => ({ ok: false }),
    hasExalabPermission: async () => false,
    urgenciaClient: /** @type {any} */ ({
      checkReadiness: async () => ({ ready: true, hasPermission: true, status: "OK (Cifrado local)" }),
      listPatientEpisodes: async () => ({
        ok: true,
        episodes: [
          {
            admissionId: "65001",
            attentionId: "76001",
            patientId: "12001",
            facilityId: "5576",
            admissionDate: "2026-11-12T18:00:00",
            dischargeDate: "2026-11-12T20:00:00",
            dateOnly: "2026-11-12",
            reason: "Crisis hipertensiva",
            esiLevel: 2,
            active: false,
            sameFacility: true,
            patientName: "Paciente Sintetico",
          },
        ],
      }),
      downloadDauPdf: async () => ({ ok: true, bytes: PDF_BYTES, title: "DAU", fileName: "DAU.pdf" }),
    }),
  });
  assert.equal((await sources.checkUrgenciaAccess()).ok, true);
  const collected = await collectRecordExport({
    att,
    selection: ["urgencias"],
    period: clinical.resolveRecordExportPeriod("1y", new Date(2026, 11, 6).getTime()),
    clinical,
    loadHistory: async () => ({ ok: true, attentions: [att] }),
    fetchDocBytes: async () => PDF_BYTES,
    loadExtras: async () => null,
    clinicalSources: sources,
  });
  assert.equal(collected.items.length, 1);
  assert.equal(collected.items[0].group, "Atenciones de urgencia (DAU)");
  const loadedBytes = await collected.items[0].load();
  assert.equal(loadedBytes.length, PDF_BYTES.length);
});
