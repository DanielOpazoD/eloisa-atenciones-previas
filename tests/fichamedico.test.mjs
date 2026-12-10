import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createFichaMedicoVault } from "../ui/fichamedico-vault.js";
import { createFichaMedicoClient } from "../ui/fichamedico-client.js";
import { createFichaMedicoModal } from "../ui/fichamedico-modal.js";
import { renderEmittedDocumentsSection } from "../ui/detail-docs-bar.js";
import { createClinicalSources } from "../ui/clinical-sources.js";
import { collectRecordExport } from "../ui/record-export-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const fm = require("../lib/fichamedico.js");
const Contracts = require("../lib/rayen-contracts.js");
const { createBgExternalHandlers } = require("../lib/bg-external-handlers.js");
const { LruCache } = require("../lib/lru.js");

const VALID_RUN = "12345678-5";
const VALID_RUN_CLEAN = "123456785";
const OTHER_RUN_CLEAN = "111111111";
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
const FUTURE_ISO = new Date(Date.now() + 6 * 3600_000).toISOString();

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

function pdfResponse(bytes = PDF_BYTES, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    json: async () => null,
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

test("lib/fichamedico handles browser session probe, 2-step login, facility picker, MFA OTP, and secret scrubbing", async () => {
  // 1. Browser session probe
  const probed = await fm.probeBrowserSession({
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://fichamedico.rayensalud.cl/api/auth/session");
      assert.equal(init.credentials, "include");
      return jsonResponse({
        ok: true,
        session: {
          token: "HSP browser-token-12345",
          expirationDate: FUTURE_ISO,
          facilityId: 5576,
          healthCarePractitionerId: 901,
          healthCarePractitionerRoleId: 12,
          userId: 77,
          fullName: "Dr. Sintetico",
          role: "Médico",
        },
      });
    },
  });
  assert.equal(probed.ok, true);
  assert.equal(probed.session.source, "browser");
  assert.equal(probed.session.facilityId, "5576");

  // 2. Single facility & role completes automatically
  const calls = [];
  const autoLogin = await fm.loginWithCredentials({
    user: "doc.sintetico",
    password: "SuperSecretPassword99!",
    fetchImpl: async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      if (url.endsWith("/api/login")) {
        return jsonResponse({
          responseStatus: 0,
          userId: 77,
          token: "first-token-secret-abc",
          healthCarePractitioner: { fullName: "Dr. Sintetico" },
          facilitiesRol: [
            {
              facility: { id: 5576, name: "Hospital Hanga Roa", domain: "hhr" },
              practitionerRoleList: [{ id: 12, name: "Médico" }],
            },
          ],
        });
      }
      if (url.endsWith("/api/login/accessFacility")) {
        return jsonResponse({
          responseStatus: 0,
          secondTokenInformation: {
            token: "HSP second-token-xyz",
            expirationDate: FUTURE_ISO,
            facilityId: 5576,
            healthCarePractitionerId: 901,
            healthCarePractitionerRoleId: 12,
            userId: 77,
          },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });
  assert.equal(autoLogin.ok, true);
  assert.equal(autoLogin.stage, "authenticated");
  assert.equal(autoLogin.session.token, "HSP second-token-xyz");
  assert.equal(autoLogin.session.facilityName, "Hospital Hanga Roa");
  assert.equal(calls.length, 2);

  // 3. Multiple facilities return select-facility stage
  const multiFac = await fm.loginWithCredentials({
    user: "doc.sintetico",
    password: "SuperSecretPassword99!",
    fetchImpl: async () =>
      jsonResponse({
        responseStatus: 0,
        userId: 77,
        token: "first-token-multi",
        healthCarePractitioner: { fullName: "Dr. Sintetico" },
        facilitiesRol: [
          {
            facility: { id: 1, name: "Hospital A", domain: "a" },
            practitionerRoleList: [{ id: 10, name: "Médico" }],
          },
          {
            facility: { id: 2, name: "Hospital B", domain: "b" },
            practitionerRoleList: [{ id: 20, name: "Urgencia" }],
          },
        ],
      }),
  });
  assert.equal(multiFac.ok, true);
  assert.equal(multiFac.stage, "select-facility");
  assert.equal(multiFac.facilities.length, 2);

  // 4. MFA required -> validate 6-digit OTP -> re-call accessFacility with skipMfa: true
  const mfaStages = [];
  const mfaFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    mfaStages.push([url, body]);
    if (url.endsWith("/api/login/accessFacility") && !body.skipMfa) {
      return jsonResponse({
        responseStatus: 0,
        mfaAuthenticator: { mfaRequired: true, mfaToken: "mfa-tok-999" },
      });
    }
    if (url.endsWith("/api/login/mfaAuthenticator/validate")) {
      assert.equal(body.code, "123456");
      return jsonResponse({ responseStatus: 0 });
    }
    if (url.endsWith("/api/login/accessFacility") && body.skipMfa) {
      return jsonResponse({
        responseStatus: 0,
        secondTokenInformation: {
          token: "HSP post-mfa-token",
          expirationDate: FUTURE_ISO,
          facilityId: 5576,
          healthCarePractitionerId: 901,
          healthCarePractitionerRoleId: 12,
          userId: 77,
        },
      });
    }
    throw new Error(`Unexpected MFA URL ${url}`);
  };
  const stepMfa = await fm.completeFacilityAccess({
    fetchImpl: mfaFetch,
    domain: "hhr",
    facilityId: 5576,
    facilityName: "HHR",
    roleId: 12,
    roleName: "Médico",
    userId: 77,
    firstToken: "ft-1",
    fullName: "Dr. Sintetico",
  });
  assert.equal(stepMfa.ok, true);
  assert.equal(stepMfa.stage, "mfa-otp");
  const afterMfa = await fm.validateMfaAndComplete({
    fetchImpl: mfaFetch,
    code: "123 456",
    mfaToken: stepMfa.mfaToken,
    pendingFacility: stepMfa.pendingFacility,
  });
  assert.equal(afterMfa.ok, true);
  assert.equal(afterMfa.stage, "authenticated");
  assert.equal(afterMfa.session.token, "HSP post-mfa-token");

  // 5. Secret scrubbing never leaks passwords or HSP tokens
  const scrubbed = fm.scrubFichaMedicoError(
    "Falló login con pass SuperSecretPassword99! y header HSP secretTokenValue12345",
    ["SuperSecretPassword99!"]
  );
  assert.doesNotMatch(scrubbed, /SuperSecretPassword99!/);
  assert.doesNotMatch(scrubbed, /secretTokenValue12345/);
  assert.match(scrubbed, /\[REDACTED\]/);
});

test("lib/fichamedico enforces fail-closed identity, deduplicates both indexes, and downloads all 4 official PDFs", async () => {
  // Identity guard invariants
  assert.equal(fm.classifyRowIdentity({ preferredIdentifierCode: VALID_RUN_CLEAN }, VALID_RUN_CLEAN), "unknown");
  assert.equal(
    fm.classifyRowIdentity({ patientIdentifier: VALID_RUN_CLEAN, patientIdentifierTypeId: 2 }, VALID_RUN_CLEAN),
    "match"
  );
  assert.equal(
    fm.classifyRowIdentity({ patientIdentifier: OTHER_RUN_CLEAN, patientIdentifierTypeId: 2 }, VALID_RUN_CLEAN),
    "other"
  );
  assert.equal(
    fm.classifyRowIdentity({ patientIdentifier: VALID_RUN_CLEAN, patientIdentifierTypeId: 1 }, VALID_RUN_CLEAN),
    "other"
  );

  // Dual-index search + deduplication + sorting
  const session = { token: "HSP valid-token", facilityId: "5576", practitionerId: "901" };
  const searched = await fm.searchHospitalizationEpisodes({
    session,
    rut: VALID_RUN,
    fetchImpl: async (url) => {
      if (url.includes("getEncounterHistoryReport")) {
        return jsonResponse([
          {
            encounterId: 2001,
            patientIdentifier: VALID_RUN_CLEAN,
            patientIdentifierTypeId: 2,
            startPeriod: "2026-08-10T14:00:00Z",
            endPeriod: "",
            facilityId: 5576,
            patientName: "Paciente Sintetico",
          },
          {
            encounterId: 9999,
            patientIdentifier: OTHER_RUN_CLEAN,
            patientIdentifierTypeId: 2,
            startPeriod: "2026-11-01T14:00:00Z",
          },
          {
            encounterId: 2002,
            patientIdentifier: VALID_RUN_CLEAN,
            deleted: true,
            startPeriod: "2026-11-05T14:00:00Z",
          },
        ]);
      }
      return jsonResponse([
        {
          encounterId: 2001,
          patient: { identifier: VALID_RUN_CLEAN },
          startPeriod: "2026-08-10T14:00:00Z",
          endPeriod: "2026-08-15T18:00:00Z",
          facilityId: 5576,
        },
        {
          encounterId: 2005,
          patient: { preferredIdentifierCode: VALID_RUN_CLEAN },
          startPeriod: "2026-11-20T14:00:00Z",
          endPeriod: "",
          facilityId: 5576,
        },
      ]);
    },
  });
  assert.equal(searched.ok, true);
  assert.deepEqual(
    searched.episodes.map((e) => e.encId),
    ["2005", "2001"],
    "rejects other patient & deleted rows, deduplicates encId 2001, sorts newest first"
  );
  assert.equal(searched.episodes[1].endDate, "2026-08-15");
  assert.equal(searched.episodes[1].active, false);
  assert.equal(searched.episodes[0].active, true);

  // All 4 official PDFs + nursing 204->200 fallback + single 5xx retry + non-PDF rejection
  let epicrisisAttempts = 0;
  const pdfUrls = [];
  const pdfFetch = async (url) => {
    pdfUrls.push(url);
    if (url.includes("Reporte_Epicrisis.pdf")) {
      epicrisisAttempts += 1;
      return epicrisisAttempts === 1 ? pdfResponse(new Uint8Array(), 500) : pdfResponse();
    }
    if (url.includes("/patientHeaderData/2001/false")) return jsonResponse(null, 204);
    if (url.includes("/patientHeaderData/2001/true")) return jsonResponse({ patID: 44321 });
    if (url.includes("Alta_Enfermeria_Blank_A4.pdf")) return pdfResponse();
    if (url.includes("GetHospitalizedEncounterHistory")) return pdfResponse();
    if (url.includes("GetPharmacologicalCareController")) return pdfResponse();
    throw new Error(`Unexpected PDF URL ${url}`);
  };

  const ep = searched.episodes[1];
  const r1 = await fm.fetchHospitalizationReportPdf({ fetchImpl: pdfFetch, session, encId: ep.encId, reportType: "epicrisis" });
  assert.equal(r1.ok, true);
  assert.equal(epicrisisAttempts, 2, "retries once on HTTP 500");

  const r2 = await fm.fetchHospitalizationReportPdf({
    fetchImpl: pdfFetch,
    session,
    encId: ep.encId,
    reportType: "nursing-epicrisis",
  });
  assert.equal(r2.ok, true);
  assert.ok(pdfUrls.some((u) => u.includes("pat_id=44321") && u.includes("hcp_id=901")));

  const r3 = await fm.fetchHospitalizationReportPdf({
    fetchImpl: pdfFetch,
    session,
    encId: ep.encId,
    reportType: "history",
    startPeriod: ep.startPeriod,
    endPeriod: ep.endPeriod,
  });
  assert.equal(r3.ok, true);

  const r4 = await fm.fetchHospitalizationReportPdf({
    fetchImpl: pdfFetch,
    session,
    encId: ep.encId,
    reportType: "pharmacological",
  });
  assert.equal(r4.ok, true);

  // Rejects non-PDF body
  const nonPdf = await fm.fetchHospitalizationReportPdf({
    fetchImpl: async () => pdfResponse(new TextEncoder().encode("<html>Not ready</html>"), 200),
    session,
    encId: ep.encId,
    reportType: "epicrisis",
  });
  assert.equal(nonPdf.ok, false);
  assert.equal(nonPdf.code, "FICHAMEDICO_REPORT_NOT_AVAILABLE");
});

test("ui/fichamedico-vault encrypts credentials with real Web Crypto AES-256-GCM and stores zero plaintext", async () => {
  const localStore = new Map();
  const sessionStore = new Map();
  const keyStore = makeWebCryptoKeyStore();

  const vault = createFichaMedicoVault({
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
    user: "doc.hhr",
    password: "MySecretPassword!2026",
    facilityId: 5576,
    roleId: 12,
    storageMode: "local",
  });
  assert.equal(saved.ok, true);

  // Raw stored payload must contain ONLY ciphertext + masked hint (zero plaintext user/password)
  const rawStored = JSON.stringify([...localStore.entries()]);
  assert.doesNotMatch(rawStored, /MySecretPassword!2026/);
  assert.doesNotMatch(rawStored, /doc\.hhr/);

  const restored = await vault.loadCredentials();
  assert.equal(restored?.storageMode, "local");
  assert.equal(restored?.user, "doc.hhr");
  assert.equal(restored?.password, "MySecretPassword!2026");
  assert.equal(restored?.facilityId, 5576);

  // Session token is RAM/session-only and cleared independently of local encrypted credentials
  await vault.saveActiveSession({
    token: "HSP ephem-token",
    expirationDate: FUTURE_ISO,
    expiresAtMs: Date.now() + 3600_000,
    facilityId: "5576",
    facilityName: "HHR",
    practitionerId: "901",
    practitionerRoleId: "12",
    userId: "77",
    fullName: "Dr. Sintetico",
    role: "Médico",
    source: "credentials",
  });
  assert.equal((await vault.loadActiveSession())?.token, "HSP ephem-token");
  await vault.clearVolatileSession();
  assert.equal(await vault.loadActiveSession(), null);
  assert.equal((await vault.loadCredentials())?.user, "doc.hhr");

  // Full clear deletes ciphertext + key
  await vault.clearAllCredentials();
  assert.equal(await vault.loadCredentials(), null);
  assert.ok(keyStore.clearedCount >= 1);
});

test("ui/fichamedico-client enforces session precedence, single-flight coalescing, and 401 silent reconnect", async () => {
  const localStore = new Map();
  const sessionStore = new Map();
  const vault = createFichaMedicoVault({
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
    user: "doc.hhr",
    password: "Password123!",
    facilityId: 5576,
    roleId: 12,
    storageMode: "local",
  });

  let loginCalls = 0;
  let searchCalls = 0;
  const client = createFichaMedicoClient({
    LruCache,
    vault,
    hasPermission: async () => true,
    requestPermission: async () => true,
    probeSession: async () => ({ ok: false, code: "FICHAMEDICO_AUTH_REQUIRED" }),
    login: async () => {
      loginCalls += 1;
      return {
        ok: true,
        stage: "authenticated",
        session: {
          token: `HSP tok-${loginCalls}`,
          expirationDate: FUTURE_ISO,
          expiresAtMs: Date.now() + 3600_000,
          facilityId: "5576",
          facilityName: "HHR",
          practitionerId: "901",
          practitionerRoleId: "12",
          userId: "77",
          fullName: "Dr. Sintetico",
          role: "Médico",
          source: "credentials",
        },
      };
    },
    selectFacility: async () => ({ ok: false }),
    validateMfa: async () => ({ ok: false }),
    searchEpisodes: async ({ session }) => {
      searchCalls += 1;
      // First search with tok-1 returns 401 -> client must silently re-login and retry once
      if (session.token === "HSP tok-1") {
        return { ok: false, code: "FICHAMEDICO_AUTH_REQUIRED", error: "Sesión vencida" };
      }
      return {
        ok: true,
        episodes: [
          {
            encId: "3001",
            startDate: "2026-10-01",
            endDate: "2026-10-05",
            startPeriod: "2026-10-01T10:00:00Z",
            endPeriod: "2026-10-05T15:00:00Z",
            active: false,
            facilityId: "5576",
            patientName: "Paciente Sintetico",
          },
        ],
      };
    },
    fetchPdf: async () => ({
      ok: true,
      base64: Buffer.from(PDF_BYTES).toString("base64"),
      fileName: "Epicrisis_medica_3001.pdf",
    }),
    extractPdfText: async () => "DIAGNOSTICO DE ALTA: NAC resuelta.",
  });

  // Single-flight coalescing
  const [s1, s2] = await Promise.all([client.ensureSession(), client.ensureSession()]);
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  assert.equal(loginCalls, 1, "coalesces concurrent auto-login calls");

  const att = clinical.normalizeAttention({
    Id: 100,
    RutPaciente: VALID_RUN,
    NombreCompleto: "Paciente Sintetico",
    Fecha: "20261205 100000",
    EstadoAtencion: 1,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico" }],
  });
  const listed = await client.listPatientEpisodes(att);
  assert.equal(listed.ok, true);
  assert.equal(listed.episodes.length, 1);
  assert.equal(loginCalls, 2, "silently re-authenticated once after 401");
  assert.equal(searchCalls, 2);

  const extracted = await client.extractReportText(listed.episodes[0], "epicrisis");
  assert.equal(extracted.ok, true);
  assert.match(extracted.text, /NAC resuelta/);
  const clip = clinical.buildHospitalizationClipboardText(listed.episodes[0], extracted.text, "epicrisis");
  assert.match(clip, /Epicrisis médica/);
  assert.match(clip, /NAC resuelta/);
});

test("ui/fichamedico-modal & inline detail-docs-bar Hosp chip render episodes, open PDFs, and gate Anamnesis", async () => {
  const env = installFakeDom();
  try {
    const episode = {
      encId: "4001",
      startDate: "2026-09-01",
      endDate: "2026-09-04",
      startPeriod: "2026-09-01T10:00:00Z",
      endPeriod: "2026-09-04T15:00:00Z",
      active: false,
      facilityId: "5576",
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

    // 1. Inline Hosp printable resource chip in Detail Docs Bar
    const openedHosp = [];
    const bar = renderEmittedDocumentsSection(openAtt, {
      clinical,
      hospitalizations: [episode],
      onOpenDoc: () => {},
      onOpenHospitalizationReport: (_att, ep, reportType) => openedHosp.push([ep.encId, reportType]),
    });
    assert.ok(bar, "renders docs bar when patient has hospitalization episodes even with 0 Eloísa docs");
    const chip = bar.querySelector(".doc-hosp-menu-trigger");
    assert.ok(chip, "renders inline Hosp printable resource chip");
    assert.match(collectText(chip), /Hosp/);
    chip.click();
    const epicrisisItem = bar.querySelector('[data-hosp-doc="4001:epicrisis"]');
    assert.ok(epicrisisItem, "menu exposes official Epicrisis PDF item");
    epicrisisItem.click();
    assert.deepEqual(openedHosp, [["4001", "epicrisis"]]);

    // 2. Ficha Médico modal renders episode cards + 4 PDFs + Anamnesis button for own open encounter
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const openedPdfs = [];
    const sentAnamnesis = [];
    const activeSessionObj = {
      token: "HSP ok",
      expirationDate: FUTURE_ISO,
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
    const mockClient = {
      hasPermission: async () => true,
      requestPermission: async () => true,
      vault: {
        loadActiveSession: async () => activeSessionObj,
        getMetadata: async () => ({
          hasSavedCredentials: true,
          storageMode: "local",
          userHint: "do****r",
          facilityId: 5576,
          facilityName: "HHR",
          roleId: 12,
          roleName: "Médico",
          savedAt: Date.now(),
        }),
      },
      listPatientEpisodes: async () => ({ ok: true, episodes: [episode], fromCache: false }),
      downloadReportPdf: async (_ep, reportType) => ({
        ok: true,
        bytes: PDF_BYTES,
        title: `Epicrisis (${reportType})`,
        fileName: `${reportType}.pdf`,
      }),
      extractReportText: async () => ({
        ok: true,
        bytes: PDF_BYTES,
        text: "Epicrisis médica (01-09-2026 al 04-09-2026): Alta favorable.",
        title: "Epicrisis",
        fileName: "epicrisis.pdf",
      }),
      clearCache: () => {},
    };
    const modal = createFichaMedicoModal({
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
    assert.match(collectText(modalEl), /01-09-2026 al 04-09-2026/);

    // Click Epicrisis PDF button
    modalEl.querySelector('[data-fm-report="epicrisis"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(openedPdfs.length, 1);

    // Click A Anamnesis button (allowed on own open encounter)
    modalEl.querySelector('[data-fm-anamnesis="4001"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sentAnamnesis.length, 1);
    assert.match(sentAnamnesis[0].text, /Alta favorable/);
    modal.close();
  } finally {
    env.restore();
  }
});

test("background handleFichaMedicoRequest enforces host permissions & sender auth, and record export includes epicrisis", async () => {
  let permGranted = false;
  let probeCalled = 0;
  const handlers = createBgExternalHandlers({
    chromeApi: /** @type {any} */ ({
      runtime: { id: "ext-id" },
      permissions: { contains: async () => permGranted },
    }),
    contracts: Contracts,
    fichaMedicoApi: /** @type {any} */ ({
      ...fm,
      probeBrowserSession: async () => {
        probeCalled += 1;
        return { ok: true, session: { token: "HSP bg-ok" } };
      },
    }),
    fetchImpl: async () => jsonResponse({}),
    isExtensionPageSender: (sender) => sender?.id === "ext-id",
    rejectUnauthorizedSender: (sendResponse, code) => {
      sendResponse({ ok: false, code, error: "Origen no autorizado" });
      return true;
    },
  });

  // Unauthorized sender rejected
  const unauthReply = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "other-ext" }, resolve);
  });
  assert.equal(unauthReply.ok, false);
  assert.equal(probeCalled, 0);

  // Missing host permission fails closed
  const deniedReply = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "ext-id" }, resolve);
  });
  assert.equal(deniedReply.ok, false);
  assert.equal(deniedReply.code, Contracts.ERROR_CODES.FICHAMEDICO_PERMISSION_DENIED);
  assert.equal(probeCalled, 0);

  // Granted permission routes to fichaMedicoApi
  permGranted = true;
  const okReply = await new Promise((resolve) => {
    const type = Contracts.RUNTIME_EVENTS.FICHAMEDICO_PROBE_SESSION;
    handlers.dispatchExternalMessage(type, { type, payload: {} }, {}, { id: "ext-id" }, resolve);
  });
  assert.equal(okReply.ok, true);
  assert.equal(probeCalled, 1);

  // Record export includes hospitalization epicrisis PDF when available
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
    fichaMedicoClient: /** @type {any} */ ({
      checkReadiness: async () => ({ ready: true, hasPermission: true, status: "Cifrado local OK" }),
      listPatientEpisodes: async () => ({
        ok: true,
        episodes: [
          {
            encId: "5501",
            startDate: "2026-11-10",
            endDate: "2026-11-14",
            startPeriod: "2026-11-10T10:00:00Z",
            endPeriod: "2026-11-14T15:00:00Z",
            active: false,
            facilityId: "5576",
            patientName: "Paciente Sintetico",
          },
        ],
      }),
      downloadReportPdf: async () => ({ ok: true, bytes: PDF_BYTES, title: "Epicrisis", fileName: "ep.pdf" }),
    }),
  });
  assert.equal((await sources.checkHospitalizationAccess()).ok, true);
  const collected = await collectRecordExport({
    att,
    selection: ["hospitalizaciones"],
    period: clinical.resolveRecordExportPeriod("1y", new Date(2026, 11, 6).getTime()),
    clinical,
    loadHistory: async () => ({ ok: true, attentions: [att] }),
    fetchDocBytes: async () => PDF_BYTES,
    loadExtras: async () => null,
    clinicalSources: sources,
  });
  assert.equal(collected.items.length, 1);
  assert.equal(collected.items[0].group, "Epicrisis de hospitalización");
  const loadedBytes = await collected.items[0].load();
  assert.equal(loadedBytes.length, PDF_BYTES.length);
});
