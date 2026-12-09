import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import ExalabBridgeFacade from "../lib/clinical/exalab-bridge.js";
import { createExalabConfigStore, EXALAB_CONFIG_META_KEY, EXALAB_TOKEN_KEY } from "../ui/exalab-config-store.js";
import { SYSLAB_CONFIG_META_KEY } from "../ui/syslab-config-store.js";
import {
  EXALAB_ORIGIN_PATTERN,
  createExalabClient,
  exalabErrorCode,
  exalabErrorMessage,
  validateBridgeExalabList,
} from "../ui/exalab-client.js";
import { createExalabModal } from "../ui/exalab-modal.js";
import { createClinicalSources } from "../ui/clinical-sources.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const ExalabBridge = require("../lib/exalab-bridge.js");
const { createBackgroundController } = require("../background.js");
const { LruCache } = require("../lib/lru.js");
const { PDFDocument, StandardFonts } = require("../vendor/pdf-lib.min.js");

const TEST_TOKEN = "exalab_ext_test_token_0123456789abcdef_synthetic";
const CUSTOM_TUNNEL = "https://custom-macmini.ngrok-free.dev";

function makeJsonResponse(status, body, contentType = "application/json") {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([["content-type", contentType]]),
    text: async () => text,
  };
}

function makePdfResponse(bytes, status = 200, contentType = "application/pdf") {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([
      ["content-type", contentType],
      ["content-length", String(bytes.length)],
    ]),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    text: async () => new TextDecoder("utf-8").decode(bytes),
  };
}

async function buildSyntheticExalabPdf(rutFormatted) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const rows = [
    ["LABORATORIO EXALAB SINTETICO"],
    ["Paciente: PACIENTE SINTETICO PRUEBA", `RUT: ${rutFormatted}`],
    ["Creatinina", "0.92", "mg/dL", "0.60 - 1.20"],
  ];
  rows.forEach((cells, r) =>
    cells.forEach((cell, c) => page.drawText(cell, { x: 50 + c * 150, y: 780 - r * 18, size: 10, font }))
  );
  return new Uint8Array(await pdf.save());
}

function buildFullExalabModalShell() {
  const modalEl = createFakeElement("div");
  modalEl.classList.add("order-modal", "hidden");

  const closeBtn = createFakeElement("button");
  closeBtn.dataset.exalabClose = "";
  const patientSpan = createFakeElement("span");
  patientSpan.dataset.exalabPatient = "";

  const searchWrap = createFakeElement("search");
  const form = createFakeElement("form");
  const fromInput = createFakeElement("input");
  fromInput.setAttribute("name", "from");
  const toInput = createFakeElement("input");
  toInput.setAttribute("name", "to");
  const submitBtn = createFakeElement("button");
  submitBtn.setAttribute("type", "submit");
  form.append(fromInput, toInput, submitBtn);
  searchWrap.append(form);

  const portalBtn = createFakeElement("button");
  portalBtn.dataset.exalabPortal = "";
  const checkBtn = createFakeElement("button");
  checkBtn.dataset.exalabCheck = "";
  const configToggleBtn = createFakeElement("button");
  configToggleBtn.dataset.exalabConfigToggle = "";
  const configLabel = createFakeElement("span");
  configLabel.dataset.exalabConfigLabel = "";
  configToggleBtn.append(configLabel);
  const showAllBtn = createFakeElement("button");
  showAllBtn.classList.add("hidden");
  showAllBtn.dataset.exalabShowAll = "";
  const showAllLabel = createFakeElement("span");
  showAllLabel.dataset.exalabShowAllLabel = "";
  showAllBtn.append(showAllLabel);
  const configHost = createFakeElement("div");
  configHost.classList.add("exalab-config-host", "hidden");
  configHost.dataset.exalabConfigHost = "";
  const statusEl = createFakeElement("p");
  statusEl.setAttribute("role", "status");
  const resultsList = createFakeElement("ul");

  modalEl.append(
    closeBtn,
    patientSpan,
    searchWrap,
    portalBtn,
    checkBtn,
    configToggleBtn,
    showAllBtn,
    configHost,
    statusEl,
    resultsList
  );
  return {
    modalEl,
    closeBtn,
    patientSpan,
    form,
    fromInput,
    toInput,
    submitBtn,
    portalBtn,
    checkBtn,
    configToggleBtn,
    configLabel,
    showAllBtn,
    showAllLabel,
    configHost,
    statusEl,
    resultsList,
  };
}

test("lib/exalab-bridge validates URLs, tokens, RUTs, headers, session-expired vs auth errors, and PDF guards", async () => {
  assert.equal(ExalabBridgeFacade.EXALAB_BRIDGE_MIN_TOKEN_LENGTH, 32);
  assert.equal(ExalabBridge.normalizeExalabBridgeBaseUrl(`${CUSTOM_TUNNEL}/`), CUSTOM_TUNNEL);
  assert.equal(ExalabBridge.normalizeExalabBridgeBaseUrl("http://127.0.0.1:3100/"), "http://127.0.0.1:3100");
  assert.equal(ExalabBridge.normalizeExalabBridgeBaseUrl("http://insecure.example.com"), null);
  assert.equal(ExalabBridge.normalizeExalabBridgeBaseUrl("https://user:pass@example.ngrok-free.dev"), null);
  assert.equal(ExalabBridge.getExalabBridgeOriginPattern(`${CUSTOM_TUNNEL}/v1`), `${CUSTOM_TUNNEL}/*`);

  assert.equal(ExalabBridge.validateExalabBridgeToken("too-short").ok, false);
  assert.equal(ExalabBridge.validateExalabBridgeToken(TEST_TOKEN).ok, true);
  assert.equal(ExalabBridge.normalizeExalabRutParam("12.345.678-5"), "12345678-5");
  assert.equal(ExalabBridge.normalizeExalabRutParam("12.345.678-0"), "");

  const scrubbed = ExalabBridge.sanitizeExalabBridgeError(`Leak ${TEST_TOKEN} Bearer secret_token_999999`, TEST_TOKEN);
  assert.equal(scrubbed.includes(TEST_TOKEN), false);
  assert.equal(scrubbed.includes("secret_token_999999"), false);

  const calls = [];
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);

  let mode = "ok";
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (mode === "auth401") return makeJsonResponse(401, { error: "Token inválido" });
    if (mode === "expired") {
      return makeJsonResponse(503, {
        ok: false,
        connected: true,
        sessionActive: false,
        code: "EXALAB_SESSION_EXPIRED",
        error: "Sesión ClaveÚnica vencida en Mac mini.",
      });
    }
    if (mode === "html") return makeJsonResponse(200, "<!DOCTYPE html><html>ngrok interstitial</html>", "text/html");
    if (url.endsWith("/api/exalab/health")) {
      return makeJsonResponse(200, { ok: true, connected: true, sessionActive: true, service: "EXALAB Bridge", version: "1.0" });
    }
    if (url.includes("/api/exalab/exams?rut=")) {
      return makeJsonResponse(200, {
        ok: true,
        rut: "12345678-5",
        data: [
          {
            id: "994012",
            rut: "12345678-5",
            date: "2026-11-15",
            time: "09:30:00",
            laboratory: "H. Salvador",
            exams: "Creatinina",
            source: "https://localhost/web_ssmo/proactive/getexamen.php?id=994012",
          },
        ],
      });
    }
    if (url.endsWith("/api/exalab/pdf")) {
      if (mode === "badPdf") return makePdfResponse(new TextEncoder().encode("NOT-A-PDF"));
      return makePdfResponse(pdfBytes);
    }
    return makeJsonResponse(404, { error: "Not found" });
  };

  // 1. Health OK + headers & credentials hygiene
  const hOk = await ExalabBridge.checkExalabBridgeHealth({ fetchImpl: fakeFetch, baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN });
  assert.equal(hOk.ok, true);
  assert.equal(hOk.sessionActive, true);
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TEST_TOKEN}`);
  assert.equal(calls[0].init.headers["ngrok-skip-browser-warning"], "true");

  // 2. Search OK
  const sOk = await ExalabBridge.searchExalabBridgeExams({ fetchImpl: fakeFetch, baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN, rut: "12.345.678-5" });
  assert.equal(sOk.ok, true);
  assert.equal(sOk.data.length, 1);
  assert.equal(sOk.data[0].id, "994012");

  // 3. PDF OK + rejects non-PDF
  const pOk = await ExalabBridge.fetchExalabBridgePdf({
    fetchImpl: fakeFetch,
    baseUrl: CUSTOM_TUNNEL,
    token: TEST_TOKEN,
    source: "https://localhost/web_ssmo/proactive/getexamen.php?id=994012",
    id: "994012",
    rut: "12345678-5",
  });
  assert.equal(pOk.ok, true);
  assert.equal(pOk.size, pdfBytes.length);

  mode = "badPdf";
  const pBad = await ExalabBridge.fetchExalabBridgePdf({
    fetchImpl: fakeFetch,
    baseUrl: CUSTOM_TUNNEL,
    token: TEST_TOKEN,
    source: "https://localhost/web_ssmo/proactive/getexamen.php?id=994012",
    id: "994012",
    rut: "12345678-5",
  });
  assert.equal(pBad.ok, false);
  assert.equal(pBad.code, "EXALAB_ERROR");

  // 4. Distinct error classification: 401 token error vs ClaveÚnica session expired vs HTML interstitial
  mode = "auth401";
  const hAuth = await ExalabBridge.checkExalabBridgeHealth({ fetchImpl: fakeFetch, baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN });
  assert.equal(hAuth.code, "EXALAB_AUTH_ERROR");

  mode = "expired";
  const hExp = await ExalabBridge.checkExalabBridgeHealth({ fetchImpl: fakeFetch, baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN });
  assert.equal(hExp.code, "EXALAB_SESSION_EXPIRED");
  assert.equal(hExp.sessionActive, false);

  mode = "html";
  const sHtml = await ExalabBridge.searchExalabBridgeExams({ fetchImpl: fakeFetch, baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN, rut: "12345678-5" });
  assert.equal(sHtml.ok, false);
  assert.match(sHtml.error, /HTML en lugar de JSON/i);
});

test("background handleExalabRequest enforces optional_host_permissions, keepalive, sender checks, and token scrubbing", async () => {
  const bgSrc = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
  const spHtml = fs.readFileSync(new URL("../sidepanel.html", import.meta.url), "utf8");
  assert.ok(
    bgSrc.indexOf('"lib/mac-bridge-http.js"') > 0 &&
      bgSrc.indexOf('"lib/mac-bridge-http.js"') < bgSrc.indexOf('"lib/syslab.js"') &&
      bgSrc.indexOf('"lib/mac-bridge-http.js"') < bgSrc.indexOf('"lib/exalab-bridge.js"'),
    "background.js must importScripts mac-bridge-http.js before syslab.js and exalab-bridge.js"
  );
  assert.ok(
    spHtml.indexOf('src="lib/mac-bridge-http.js"') > 0 &&
      spHtml.indexOf('src="lib/mac-bridge-http.js"') < spHtml.indexOf('src="lib/syslab.js"') &&
      spHtml.indexOf('src="lib/mac-bridge-http.js"') < spHtml.indexOf('src="lib/exalab-bridge.js"'),
    "sidepanel.html must load mac-bridge-http.js before syslab.js and exalab-bridge.js"
  );

  let permissionGranted = false;
  let keepalivePings = 0;
  let shouldThrowWithToken = false;

  const controller = createBackgroundController({
    chromeApi: {
      runtime: {
        id: "ext-test-id",
        getPlatformInfo: async () => {
          keepalivePings += 1;
          return { os: "mac" };
        },
      },
      permissions: {
        contains: async () => permissionGranted,
      },
      tabs: { query: async () => [] },
      windows: { getLastFocused: async () => null },
    },
    contracts: Contracts,
    exalabBridgeApi: ExalabBridge,
    keepaliveIntervalMs: 10,
    fetchImpl: async () => {
      await new Promise((r) => setTimeout(r, 25));
      if (shouldThrowWithToken) {
        throw new Error(`Socket failed with ${TEST_TOKEN}`);
      }
      return makeJsonResponse(200, { ok: true, connected: true, sessionActive: true, service: "EXALAB Bridge" });
    },
  });

  // 1. Permission denied fails closed before fetch
  const denied = await controller.handleExalabRequest(Contracts.RUNTIME_EVENTS.EXALAB_HEALTH, {
    baseUrl: CUSTOM_TUNNEL,
    token: TEST_TOKEN,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.EXALAB_PERMISSION_DENIED);

  // 2. Unauthorized content-script sender blocked
  const rejected = await new Promise((resolve) => {
    controller.onMessage(
      { type: Contracts.RUNTIME_EVENTS.EXALAB_HEALTH, payload: { baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN } },
      { id: "ext-test-id", tab: { id: 9, url: "https://clinicohangaroa.eloisa.cl/main" } },
      resolve
    );
  });
  assert.equal(rejected.ok, false);

  // 3. Permitted extension-page call runs keepalive and succeeds
  permissionGranted = true;
  const okRes = await new Promise((resolve) => {
    controller.onMessage(
      { type: Contracts.RUNTIME_EVENTS.EXALAB_HEALTH, payload: { baseUrl: CUSTOM_TUNNEL, token: TEST_TOKEN } },
      { id: "ext-test-id" },
      resolve
    );
  });
  assert.equal(okRes.ok, true);
  assert.ok(keepalivePings >= 1, "keepalive must ping during slower Exalab bridge calls");

  // 4. Token scrubbed from thrown fetch errors
  shouldThrowWithToken = true;
  const errRes = await controller.handleExalabRequest(Contracts.RUNTIME_EVENTS.EXALAB_HEALTH, {
    baseUrl: CUSTOM_TUNNEL,
    token: TEST_TOKEN,
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error.includes(TEST_TOKEN), false);
});

test("exalab-config-store + dual exalab-client enforce client-side RUT & PDF identity checks via Mac Mini bridge", async () => {
  const localStore = new Map([[SYSLAB_CONFIG_META_KEY, { baseUrl: CUSTOM_TUNNEL, storageMode: "session" }]]);
  const sessionStore = new Map();

  const configStore = createExalabConfigStore({
    hasPermission: async () => true,
    requestPermission: async () => true,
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

  // Inherits SYSLAB custom tunnel URL on first load while staying in safe "direct" mode
  const initial = await configStore.load();
  assert.equal(initial.mode, "direct");
  assert.equal(initial.baseUrl, CUSTOM_TUNNEL);
  assert.equal(initial.originPattern, EXALAB_ORIGIN_PATTERN);

  // Switch to bridge mode and persist in RAM session only
  configStore.setMode("bridge");
  configStore.setTokenValue(TEST_TOKEN);
  configStore.setStorageMode("session");
  const saved = await configStore.persist({ showFeedback: false });
  assert.equal(saved.ok, true);
  assert.equal(sessionStore.get(EXALAB_TOKEN_KEY), TEST_TOKEN);
  assert.equal(localStore.has(EXALAB_TOKEN_KEY), false);
  assert.equal(localStore.get(EXALAB_CONFIG_META_KEY).mode, "bridge");
  assert.equal(configStore.getActiveOriginPattern(), `${CUSTOM_TUNNEL}/*`);

  // validateBridgeExalabList rejects wrong patient RUT and disallowed source URL
  assert.throws(
    () =>
      validateBridgeExalabList(
        [
          {
            id: "1001",
            rut: "11111111-1",
            date: "2026-11-15",
            time: "09:30:00",
            laboratory: "H. Salvador",
            exams: "Hemograma",
            source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001",
          },
        ],
        "12345678-5"
      ),
    /no coincide/i
  );
  assert.throws(
    () =>
      validateBridgeExalabList(
        [
          {
            id: "1001",
            rut: "12345678-5",
            date: "2026-11-15",
            time: "09:30:00",
            laboratory: "H. Salvador",
            exams: "Hemograma",
            source: "https://evil.example.com/getexamen.php?id=1001",
          },
        ],
        "12345678-5"
      ),
    /No se pudo verificar/i
  );

  // Build real synthetic PDFs (matching patient vs wrong patient) to verify client-side PDF RUT check
  const matchingPdf = await buildSyntheticExalabPdf("12.345.678-5");
  const wrongPatientPdf = await buildSyntheticExalabPdf("11.111.111-1");
  let activePdfBytes = matchingPdf;

  const client = createExalabClient({
    configStore,
    checkBridgeHealth: async () => ({ ok: true, connected: true, sessionActive: true }),
    searchBridgeExams: async ({ rut }) => ({
      ok: true,
      rut,
      data: [
        {
          id: "1002",
          rut: "12345678-5",
          date: "2026-11-20",
          time: "10:15:00",
          laboratory: "H. Salvador",
          exams: "Creatinina",
          source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1002",
        },
        {
          id: "1001",
          rut: "12345678-5",
          date: "2024-01-10",
          time: "08:00:00",
          laboratory: "H. Salvador",
          exams: "Perfil lipídico",
          source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001",
        },
      ],
    }),
    fetchBridgePdf: async () => ({
      ok: true,
      base64: Buffer.from(activePdfBytes).toString("base64"),
      mimeType: "application/pdf",
      size: activePdfBytes.length,
    }),
  });

  const ac = new AbortController();
  const folios = await client.searchExalab({ rut: "12.345.678-5", from: "2026-01-01", to: "2026-12-31", signal: ac.signal });
  assert.equal(folios.length, 1);
  assert.equal(folios[0].id, "1002");

  // Matching patient PDF passes local pdf.js text + RUT verification
  const report = await client.fetchExalabReport({ exam: folios[0], rut: "12345678-5", signal: ac.signal });
  assert.equal(new TextDecoder().decode(report.bytes.subarray(0, 5)), "%PDF-");
  assert.match(report.text, /Creatinina/);

  // Wrong patient PDF from bridge MUST fail closed before display/AI
  activePdfBytes = wrongPatientPdf;
  await assert.rejects(
    () => client.fetchExalabReport({ exam: folios[0], rut: "12345678-5", signal: ac.signal }),
    /no coincide/i
  );

  // Logout wipes volatile session token
  configStore.clearSessionTokenIfVolatile();
  assert.equal(configStore.getSnapshot().tokenValue, "");
});

test("exalab-modal bridge config flow + clinical-sources permission routing work end to end", async () => {
  const dom = installFakeDom();
  try {
    const localStore = new Map();
    const sessionStore = new Map();
    const requestedOrigins = [];
    const checkedOrigins = [];
    let healthMode = "ok";

    const configStore = createExalabConfigStore({
      hasPermission: async (origin) => {
        checkedOrigins.push(origin);
        return true;
      },
      requestPermission: async (origin) => {
        requestedOrigins.push(origin);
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
    });

    let searchCalls = 0;
    let bridgeFolios = [];
    const client = createExalabClient({
      configStore,
      checkBridgeHealth: async () => {
        if (healthMode === "auth") {
          return { ok: false, code: "EXALAB_AUTH_ERROR", error: "Token Exalab rechazado (HTTP 401)." };
        }
        if (healthMode === "expired") {
          return {
            ok: false,
            code: "EXALAB_SESSION_EXPIRED",
            sessionActive: false,
            error: "Sesión de Exalab expirada en el puente Mac mini.",
          };
        }
        return { ok: true, connected: true, sessionActive: true };
      },
      searchBridgeExams: async () => {
        searchCalls += 1;
        if (healthMode === "auth") {
          return { ok: false, code: "EXALAB_AUTH_ERROR", error: "Token Exalab rechazado (HTTP 401)." };
        }
        return { ok: true, rut: "12345678-5", data: bridgeFolios };
      },
      fetchBridgePdf: async () => ({ ok: false, code: "EXALAB_ERROR", error: "No usado" }),
    });

    const parts = buildFullExalabModalShell();
    let configChangeCount = 0;
    const modal = createExalabModal({
      modalEl: parts.modalEl,
      requestPermission: async (origin) => {
        requestedOrigins.push(origin);
        return true;
      },
      openExternalUrl: () => {},
      openPdfBytes: () => {},
      client,
      configStore,
      onConfigChanged: () => {
        configChangeCount += 1;
      },
    });

    modal.open({ id: 50, patientName: "Paciente Sintético", rutRaw: "123456785" });
    await new Promise((r) => setTimeout(r, 15));

    // Toggle config drawer, switch to Mac Mini bridge, enter token & custom URL, Save & Check
    parts.configToggleBtn.click();
    assert.equal(parts.configHost.classList.contains("hidden"), false);

    const modeSelect = parts.configHost.querySelector('[data-exalab-input="mode"]');
    modeSelect.value = "bridge";
    modeSelect.dispatch("change", { target: modeSelect });

    const tokenInput = parts.configHost.querySelector('[data-exalab-input="token"]');
    const urlInput = parts.configHost.querySelector('[data-exalab-input="base-url"]');
    tokenInput.value = TEST_TOKEN;
    tokenInput.dispatch("input", { target: tokenInput });
    urlInput.value = CUSTOM_TUNNEL;
    urlInput.dispatch("input", { target: urlInput });

    const saveBtn = parts.configHost.querySelector('[data-exalab-action="save-config"]');
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(requestedOrigins.at(-1), `${CUSTOM_TUNNEL}/*`);
    assert.equal(configChangeCount, 1);
    assert.equal(searchCalls, 1, "Save & Check should auto-query folios once bridge connects");
    assert.equal(parts.configLabel.textContent, "Puente Mac mini");
    assert.match(parts.statusEl.textContent, /Puente Mac mini conectado y sesión de Exalab activa/i);
    assert.equal(parts.configHost.classList.contains("hidden"), true);

    // Out-of-range folios show explicit hint + 1-click "Ver todos" without extra network call
    bridgeFolios = [
      {
        id: "770101",
        rut: "12345678-5",
        date: "2023-05-14",
        time: "08:45:00",
        laboratory: "H. Salvador",
        exams: "Perfil bioquímico",
        source: "https://localhost/web_ssmo/proactive/getexamen.php?id=770101",
      },
    ];
    parts.fromInput.value = "2026-01-01";
    parts.toInput.value = "2026-12-31";
    parts.form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(searchCalls, 2);
    assert.match(parts.statusEl.textContent, /hay 1 folio fuera del rango; más reciente: 14-05-2023/i);
    assert.equal(parts.showAllBtn.classList.contains("hidden"), false);
    assert.equal(parts.showAllLabel.textContent, "Ver todos (1)");
    parts.showAllBtn.click();
    assert.equal(searchCalls, 2, "Ver todos reveals already-fetched folios with zero extra requests");
    assert.equal(parts.fromInput.value, "2023-05-14");
    assert.match(collectText(parts.resultsList), /Folio 770101/);
    assert.equal(parts.showAllBtn.classList.contains("hidden"), true);
    bridgeFolios = [];

    // clinicalSources uses bridge origin pattern dynamically when bridge mode is active
    const sources = createClinicalSources({
      LruCache,
      getSyslabConfig: async () => null,
      hasSyslabPermission: async () => false,
      searchSyslabExams: async () => ({ ok: false }),
      fetchSyslabDetails: async () => ({ ok: false }),
      fetchSyslabPdf: async () => ({ ok: false }),
      hasMmradPermission: async () => false,
      searchMmradExams: async () => ({ ok: false }),
      fetchMmradReport: async () => ({ ok: false }),
      fetchMmradPdf: async () => ({ ok: false }),
      hasExalabPermission: async (origin) => {
        checkedOrigins.push(origin);
        return true;
      },
      exalabClient: client,
    });
    const access = await sources.checkExalabAccess();
    assert.equal(access.ok, true);
    assert.equal(checkedOrigins.at(-1), `${CUSTOM_TUNNEL}/*`);

    // Auth 401 error during search auto-opens config drawer without duplicating status text
    healthMode = "auth";
    parts.fromInput.value = "2026-01-01";
    parts.toInput.value = "2026-12-31";
    parts.form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(parts.configHost.classList.contains("hidden"), false);
    assert.match(collectText(parts.configHost), /Token Exalab rechazado/i);
    assert.equal(parts.statusEl.textContent, "", "Avoid duplicate error message outside open config drawer");

    // ClaveÚnica expired on Mac Mini collapses raw token config and presents the 1-click guided renewal card
    healthMode = "expired";
    const healthBtn = parts.configHost.querySelector('[data-exalab-action="test-health"]');
    healthBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(collectText(parts.modalEl), /Sesión de Exalab vencida en el Mac mini/i);
    assert.match(collectText(parts.modalEl), /Renovar con ClaveÚnica/i);
    assert.equal(parts.statusEl.textContent, "");
    assert.equal(exalabErrorCode(new Error("plain")), "");
    assert.match(exalabErrorMessage(new Error("plain")), /No se pudo completar/i);
  } finally {
    dom.restore();
  }
});
