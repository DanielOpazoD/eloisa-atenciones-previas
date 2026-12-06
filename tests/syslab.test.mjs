import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createSyslabModal, SYSLAB_CONFIG_META_KEY, SYSLAB_TOKEN_KEY } from "../ui/syslab-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const Syslab = require("../lib/syslab.js");
const { createBackgroundController } = require("../background.js");
const { LruCache } = require("../lib/lru.js");

const TEST_TOKEN = "syslab_ext_test_token_0123456789abcdef_synthetic";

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

test("lib/syslab validates base URLs, tokens, RUT body extraction (5-9 digits), range classification, and clinical summaries", () => {
  assert.equal(
    Syslab.normalizeSyslabBaseUrl("https://elm-rented-cinnamon.ngrok-free.dev/"),
    "https://elm-rented-cinnamon.ngrok-free.dev"
  );
  assert.equal(Syslab.normalizeSyslabBaseUrl("http://127.0.0.1:3100/"), "http://127.0.0.1:3100");
  assert.equal(Syslab.normalizeSyslabBaseUrl("http://insecure.example.com"), null);
  assert.equal(Syslab.normalizeSyslabBaseUrl("https://user:pass@elm-rented-cinnamon.ngrok-free.dev"), null);
  assert.equal(Syslab.normalizeSyslabBaseUrl("https://elm-rented-cinnamon.ngrok-free.dev?x=1"), null);
  assert.equal(
    Syslab.getSyslabOriginPattern("https://elm-rented-cinnamon.ngrok-free.dev/sub"),
    "https://elm-rented-cinnamon.ngrok-free.dev/*"
  );

  assert.equal(Syslab.validateSyslabToken("short-token").ok, false);
  assert.equal(Syslab.validateSyslabToken(TEST_TOKEN).ok, true);

  const scrubbed = Syslab.sanitizeSyslabError(`Failed with ${TEST_TOKEN} and Bearer abcdefgh12345`, TEST_TOKEN);
  assert.equal(scrubbed.includes(TEST_TOKEN), false);
  assert.equal(scrubbed.includes("abcdefgh12345"), false);

  // Full RUT+DV from Eloísa -> numeric body only (no DV, no dots, no hyphen)
  assert.equal(Syslab.extractRutBodyForSyslab("15.234.567-8"), "15234567");
  assert.equal(Syslab.extractRutBodyForSyslab("152345678"), "15234567");
  assert.equal(Syslab.extractRutBodyForSyslab("9.876.543-K"), "9876543");
  assert.equal(Syslab.extractRutBodyForSyslab("9876543k"), "9876543");
  assert.equal(Syslab.extractRutBodyForSyslab("987.654-0"), "987654");
  assert.equal(Syslab.extractRutBodyForSyslab("1234-5"), "");

  // Already-stripped 5-9 digit RUT body accepted cleanly by normalizeSyslabRutBody
  assert.equal(Syslab.normalizeSyslabRutBody("15234567"), "15234567");
  assert.equal(Syslab.normalizeSyslabRutBody("15.234.567-8"), "15234567");
  assert.equal(Syslab.normalizeSyslabRutBody("9876543K"), "9876543");
  assert.equal(Syslab.normalizeSyslabRutBody("1234"), "");
  assert.equal(Syslab.normalizeSyslabRutBody("1234567890"), "");

  // Conservative clinical range checks
  assert.equal(Syslab.evaluateFindingRange("13.4", "12.0 - 16.0"), "normal");
  assert.equal(Syslab.evaluateFindingRange("10,2", "12,0 - 16,0"), "low");
  assert.equal(Syslab.evaluateFindingRange("1.45", "0.60 - 1.10"), "high");
  assert.equal(Syslab.evaluateFindingRange("8.2", "< 5.0"), "high");
  assert.equal(Syslab.evaluateFindingRange("3.1", "< 5.0"), "normal");
  assert.equal(Syslab.evaluateFindingRange("42", ">= 60"), "low");
  assert.equal(Syslab.evaluateFindingRange("Negativo", "Negativo", true), "qualitative");
  assert.equal(Syslab.evaluateFindingRange("14.0", "Hombre: 13-17 / Mujer: 12-16"), "unknown");

  const order1 = { id: "1", link: "opaque-1", date: "01/12/2026", time: "08:30", origin: "Urgencia" };
  const order2 = { id: "2", link: "opaque-2", date: "03/12/2026", time: "09:15", origin: "Hospitalizados" };
  const detail1 = {
    url: "opaque-1",
    findings: [
      { section: "Bioquímica", analysis: "Creatinina", result: "1.45", unit: "mg/dL", refValue: "0.60 - 1.10" },
      { section: "Inmunología", analysis: "VDRL", result: "No reactivo", unit: "", refValue: "No reactivo", qualitative: true },
    ],
  };
  const detail2 = {
    url: "opaque-2",
    findings: [
      { section: "Bioquímica", analysis: "Creatinina", result: "0.94", unit: "mg/dL", refValue: "0.60 - 1.10" },
    ],
  };

  const singleClip = Syslab.buildSyslabOrderClipboardText(order1, detail1);
  assert.ok(singleClip.includes("Laboratorio SYSLAB (01/12/2026 08:30 · Urgencia):"));
  assert.ok(singleClip.includes("Creatinina: 1.45 mg/dL [↑] (Ref: 0.60 - 1.10)"));

  // Comparison orders chronologically oldest -> newest even if supplied newest first
  const cmp = Syslab.buildSyslabComparisonModel([order2, order1], new Map([["opaque-1", detail1], ["opaque-2", detail2]]));
  assert.equal(cmp.columns.length, 2);
  assert.equal(cmp.columns[0].key, "opaque-1");
  assert.equal(cmp.columns[1].key, "opaque-2");
  const cmpClip = Syslab.buildSyslabComparisonClipboardText(cmp);
  assert.ok(cmpClip.includes("Creatinina: 1.45↑ -> 0.94 mg/dL"));
});

test("lib/syslab transport sends ngrok header + Bearer auth, chunks details in batches of 3, validates PDFs, and handles errors safely", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const u = String(url);

    // Every request MUST carry Bearer token, ngrok-skip-browser-warning, and credentials: omit
    assert.equal(init.headers.Authorization, `Bearer ${TEST_TOKEN}`);
    assert.equal(init.headers["ngrok-skip-browser-warning"], "true");
    assert.equal(init.credentials, "omit");

    if (u.endsWith("/health")) {
      return makeJsonResponse(200, {
        success: true,
        connected: true,
        service: "syslab-bridge",
        version: "1.4.0",
      });
    }
    if (u.includes("/api/exams?rut=15234567")) {
      return makeJsonResponse(200, {
        success: true,
        data: [
          {
            id: "ord-1",
            link: "tok_link_1",
            date: "03/12/2026",
            time: "09:15",
            patientName: "PACIENTE PRUEBA",
            origin: "Urgencia",
            exams: ["Hemograma", "Creatinina"],
            validationSignature: "TM Prueba",
          },
        ],
      });
    }
    if (u.endsWith("/api/exams/details")) {
      const body = JSON.parse(init.body);
      assert.ok(body.links.length >= 1 && body.links.length <= 3, "Batch size must be 1..3");
      const data = [];
      const omittedUrls = [];
      for (const l of body.links) {
        if (l === "tok_pending") {
          omittedUrls.push(l);
        } else {
          data.push({
            url: l,
            findings: [
              { section: "Química", analysis: "PCR", result: "12.5", unit: "mg/L", refValue: "< 5.0" },
            ],
          });
        }
      }
      return makeJsonResponse(200, { success: true, data, omittedUrls });
    }
    if (u.includes("/api/exams/pdf?link=tok_link_1")) {
      return makePdfResponse(new TextEncoder().encode("%PDF-1.4\n%syslab-synthetic\n%%EOF"));
    }
    if (u.includes("/api/exams/pdf?link=tok_expired")) {
      return makeJsonResponse(400, { success: false, error: "Enlace expirado" });
    }
    return makeJsonResponse(404, { success: false, error: "Not found" });
  };

  const health = await Syslab.checkSyslabHealth({ fetchImpl: fakeFetch, token: TEST_TOKEN });
  assert.equal(health.ok, true);
  assert.equal(health.connected, true);
  assert.equal(health.service, "syslab-bridge");

  const list = await Syslab.searchSyslabExams({
    fetchImpl: fakeFetch,
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(list.ok, true);
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].link, "tok_link_1");

  // 4 distinct links -> 2 sequential POST calls of [3, 1]
  const details = await Syslab.fetchSyslabDetails({
    fetchImpl: fakeFetch,
    token: TEST_TOKEN,
    links: ["tok_1", "tok_2", "tok_pending", "tok_4", "tok_1"],
  });
  assert.equal(details.ok, true);
  assert.equal(details.data.length, 3);
  assert.deepEqual(details.omittedUrls, ["tok_pending"]);
  const detailPosts = calls.filter((c) => c.url.endsWith("/api/exams/details"));
  assert.equal(detailPosts.length, 2);
  assert.equal(JSON.parse(detailPosts[0].init.body).links.length, 3);
  assert.equal(JSON.parse(detailPosts[1].init.body).links.length, 1);

  // Valid PDF
  const pdf = await Syslab.fetchSyslabPdf({
    fetchImpl: fakeFetch,
    token: TEST_TOKEN,
    link: "tok_link_1",
  });
  assert.equal(pdf.ok, true);
  assert.equal(pdf.mimeType, "application/pdf");
  assert.ok(pdf.base64.length > 8);

  // Expired link PDF
  const expired = await Syslab.fetchSyslabPdf({
    fetchImpl: fakeFetch,
    token: TEST_TOKEN,
    link: "tok_expired",
  });
  assert.equal(expired.ok, false);
  assert.ok(expired.error.includes("Expirado") || expired.error.includes("expirado"));

  // HTML ngrok interstitial detection
  const htmlRes = await Syslab.checkSyslabHealth({
    fetchImpl: async () => makeJsonResponse(200, "<!DOCTYPE html><html>ngrok warning</html>", "text/html"),
    token: TEST_TOKEN,
  });
  assert.equal(htmlRes.ok, false);
  assert.ok(htmlRes.error.includes("HTML"));

  // 401 maps to SYSLAB_AUTH_ERROR and never leaks token
  const authFail = await Syslab.searchSyslabExams({
    fetchImpl: async () => makeJsonResponse(401, { error: `Unauthorized ${TEST_TOKEN}` }),
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(authFail.ok, false);
  assert.equal(authFail.code, "SYSLAB_AUTH_ERROR");
  assert.equal(authFail.error.includes(TEST_TOKEN), false);

  // Incomplete details batch must fail closed
  const partialFail = await Syslab.fetchSyslabDetails({
    fetchImpl: async () =>
      makeJsonResponse(200, {
        success: true,
        data: [{ url: "tok_1", findings: [] }],
        omittedUrls: [],
      }),
    token: TEST_TOKEN,
    links: ["tok_1", "tok_2"],
  });
  assert.equal(partialFail.ok, false);
  assert.ok(partialFail.error.includes("incompleto"));
});

test("background handleSyslabRequest enforces optional_host_permissions, runs keepalive during slow fetches, and scrubs errors", async () => {
  let permGranted = false;
  let keepalivePings = 0;

  const ctrl = createBackgroundController({
    chromeApi: {
      permissions: {
        contains: async ({ origins }) => {
          assert.deepEqual(origins, [Syslab.DEFAULT_SYSLAB_ORIGIN_PATTERN]);
          return permGranted;
        },
      },
      runtime: {
        getPlatformInfo: async () => {
          keepalivePings += 1;
          return { os: "mac" };
        },
      },
      tabs: { query: async () => [] },
      windows: { getLastFocused: async () => null },
    },
    contracts: Contracts,
    syslabApi: Syslab,
    keepaliveIntervalMs: 15,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/health")) {
        await new Promise((r) => setTimeout(r, 40));
        return makeJsonResponse(200, {
          success: true,
          connected: true,
          service: "cl.hhr.syslab",
          version: "1.0.0",
        });
      }
      throw new Error(`Boom with ${TEST_TOKEN}`);
    },
  });

  // 1. Permission denied when host permission is not yet granted
  const denied = await ctrl.handleSyslabRequest(Contracts.RUNTIME_EVENTS.SYSLAB_HEALTH, {
    token: TEST_TOKEN,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.SYSLAB_PERMISSION_DENIED);

  // 2. Permission granted -> executes health check with MV3 keepalive pings and stops interval cleanly
  permGranted = true;
  const okRes = await ctrl.handleSyslabRequest(Contracts.RUNTIME_EVENTS.SYSLAB_HEALTH, {
    token: TEST_TOKEN,
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.connected, true);
  assert.ok(keepalivePings >= 1, "Expected MV3 keepalive ping during slow SYSLAB fetch");
  const pingsAfterFinish = keepalivePings;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(keepalivePings, pingsAfterFinish, "Keepalive interval must be cleared on completion");

  // 3. Thrown fetch error scrubs token
  const errRes = await ctrl.handleSyslabRequest(Contracts.RUNTIME_EVENTS.SYSLAB_SEARCH, {
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.error.includes(TEST_TOKEN), false);
});

test("ui/syslab-modal handles onboarding config, search, details copy, 2-order comparison, PDF opening, focus restore, and cache purge", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const triggerEl = createFakeElement("button");
    let triggerRefocused = false;
    triggerEl.focus = () => {
      triggerRefocused = true;
    };
    globalThis.document.activeElement = triggerEl;

    const localStore = new Map();
    const sessionStore = new Map();
    let permGranted = false;
    const copied = [];
    const openedPdfs = [];
    const toasts = [];
    let searchCalls = 0;

    const sampleOrders = [
      {
        id: "ord-2",
        link: "opaque_ord_2",
        date: "03/12/2026",
        time: "09:15",
        patientName: "PACIENTE PRUEBA",
        origin: "Hospitalizados",
        exams: ["Creatinina", "Hemograma"],
        validationSignature: "TM Prueba",
      },
      {
        id: "ord-1",
        link: "opaque_ord_1",
        date: "01/12/2026",
        time: "08:00",
        patientName: "PACIENTE PRUEBA",
        origin: "Urgencia",
        exams: ["Creatinina"],
        validationSignature: "TM Prueba",
      },
      {
        id: "ord-3",
        link: "opaque_ord_pending",
        date: "04/12/2026",
        time: "10:00",
        patientName: "PACIENTE PRUEBA",
        origin: "Urgencia",
        exams: ["Troponina"],
        validationSignature: "",
      },
    ];

    const modal = createSyslabModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => permGranted,
      requestPermission: async () => {
        permGranted = true;
        return true;
      },
      checkHealth: async () => ({
        ok: true,
        connected: true,
        service: "cl.hhr.syslab",
        version: "1.0.0",
      }),
      searchExams: async ({ rut }) => {
        searchCalls += 1;
        assert.equal(rut, "15234567");
        return { ok: true, rut, data: sampleOrders };
      },
      fetchDetails: async ({ links }) => {
        const data = [];
        const omittedUrls = [];
        for (const l of links) {
          if (l === "opaque_ord_pending") {
            omittedUrls.push(l);
          } else if (l === "opaque_ord_1") {
            data.push({
              url: l,
              findings: [
                { section: "Bioquímica", analysis: "Creatinina", result: "1.45", unit: "mg/dL", refValue: "0.60 - 1.10" },
              ],
            });
          } else if (l === "opaque_ord_2") {
            data.push({
              url: l,
              findings: [
                { section: "Bioquímica", analysis: "Creatinina", result: "0.94", unit: "mg/dL", refValue: "0.60 - 1.10" },
                { section: "Hematología", analysis: "Hemoglobina", result: "13.2", unit: "g/dL", refValue: "12.0 - 16.0" },
              ],
            });
          }
        }
        return { ok: true, data, omittedUrls };
      },
      fetchPdf: async ({ fileName }) => ({
        ok: true,
        base64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"),
        mimeType: "application/pdf",
        fileName,
        size: 14,
      }),
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      removeStoredValue: async (k) => localStore.delete(k),
      loadSessionValue: async (k) => sessionStore.get(k),
      saveSessionValue: async (k, v) => {
        sessionStore.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => sessionStore.delete(k),
      openPdfBytes: (opts) => openedPdfs.push(opts),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: (msg) => toasts.push(msg),
    });

    const att = clinical.normalizeAttention({
      Id: 500,
      RutPaciente: "152345678",
      NombreCompleto: "María José Pérez Gómez",
      Fecha: "20261204 090000",
    });

    // 1. Opens with no token -> shows Config drawer
    await modal.open(att);
    assert.equal(modal.isOpen(), true);
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));

    // 2. Enter token, save & connect -> stores token in session RAM only, grants permission, loads orders
    const tokInput = modalEl.querySelector('[data-syslab-input="token"]');
    tokInput.value = TEST_TOKEN;
    tokInput.dispatch("input", { target: tokInput });
    modalEl.querySelector('[data-syslab-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(sessionStore.get(SYSLAB_TOKEN_KEY), TEST_TOKEN);
    assert.equal(localStore.has(SYSLAB_TOKEN_KEY), false);
    assert.equal(localStore.get(SYSLAB_CONFIG_META_KEY).storageMode, "session");
    assert.equal(searchCalls, 1);
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 3);

    // 3. Expand first order -> renders findings & copies clinical summary
    const detailBtns = modalEl.querySelectorAll('[data-syslab-order-action="details"]');
    detailBtns[0].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(collectText(modalEl).includes("0.94 mg/dL"));
    modalEl.querySelector('[data-syslab-action="copy-order"]').click();
    assert.equal(copied.length, 1);
    assert.ok(copied[0].text.includes("Creatinina: 0.94 mg/dL"));

    // 4. Expand pending validation order -> displays pending notice
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[2].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(modalEl.querySelector('[data-syslab-state="pending-validation"]'));

    // 5. Select 2 orders -> open comparison -> copy longitudinal trend
    const checkboxes = modalEl.querySelectorAll(".syslab-check");
    checkboxes[0].dispatch("change");
    modalEl.querySelectorAll(".syslab-check")[1].dispatch("change");
    const cmpBtn = modalEl.querySelector('[data-syslab-action="compare"]');
    assert.ok(cmpBtn);
    cmpBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(modalEl.querySelector('[data-syslab-compare="1"]'));
    modalEl.querySelector('[data-syslab-action="copy-compare"]').click();
    assert.equal(copied.length, 2);
    assert.ok(copied[1].text.includes("Creatinina: 1.45↑ -> 0.94 mg/dL"));

    // 6. Open official PDF
    modalEl.querySelectorAll('[data-syslab-order-action="pdf"]')[0].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(openedPdfs.length, 1);
    assert.ok(openedPdfs[0].bytes instanceof Uint8Array);

    // 7. Close restores focus & clearCache purges RAM state
    modalEl.querySelector('[data-syslab-action="close"]').click();
    assert.equal(modal.isOpen(), false);
    assert.equal(triggerRefocused, true);
    modal.clearCache();
    assert.ok(toasts.length >= 1);
  } finally {
    env.restore();
  }
});
