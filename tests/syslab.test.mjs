import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { createSyslabModal } from "../ui/syslab-modal.js";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const requestSyslab = require("../lib/syslab.js");
const { createBackgroundController } = require("../background.js");
const token = "synthetic-test-key".repeat(3);
const link = "hhr-syslab-remote://report/test-fixture";
const rut = "123456";
const json = (body, status = 200) => Response.json(body, { status });

test("SYSLAB uses the exact optional host and verified routes without cookies, redirects or cache", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url)));
  const pattern = contracts.SYSLAB_ORIGIN + "/*";
  assert.ok(manifest.optional_host_permissions.includes(pattern));
  assert.ok(!manifest.host_permissions.includes(pattern));
  const calls = [];
  const fetchImpl = async (href, options) => {
    const url = new URL(href);
    assert.equal(url.origin, contracts.SYSLAB_ORIGIN);
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(options.headers["ngrok-skip-browser-warning"], "true");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    calls.push(url.pathname);
    if (url.pathname === "/health") return json({ success: true, connected: true });
    if (url.pathname === "/api/exams") {
      assert.deepEqual([...url.searchParams], [["rut", rut]]);
      return json({ success: true, data: [{ date: "01/12/2026", time: "", link, exams: ["Examen sintético"], patientName: "Paciente de prueba" }] });
    }
    if (url.pathname === "/api/exams/details") {
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), { links: [link] });
      return json({ success: true, data: [], omittedUrls: [link] });
    }
    assert.equal(url.searchParams.get("link"), link);
    return new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } });
  };
  const send = (action, payload = {}) => requestSyslab({ action, payload, token, fetchImpl });
  assert.deepEqual(await send("health"), { ok: true });
  assert.deepEqual(await send("search", { rut }), {
    ok: true, data: [{ date: "01/12/2026", time: "", link, exams: ["Examen sintético"] }],
  });
  assert.deepEqual(await send("details", { links: [link] }), { ok: true, data: [], omittedUrls: [link] });
  assert.deepEqual(await send("pdf", { link }), { ok: true, base64: btoa("%PDF-1.7") });
  assert.deepEqual(calls, ["/health", "/api/exams", "/api/exams/details", "/api/exams/pdf"]);
});

test("SYSLAB refuses URL inputs, batches beyond the contract and oversized or invalid PDF responses", async () => {
  let count = 0;
  const send = (action, payload, makeResponse) =>
    requestSyslab({ token, action, payload, fetchImpl: async () => { count += 1; return makeResponse(); } });
  assert.equal((await send("search", { rut: rut + "-0" })).ok, false);
  assert.equal((await send("pdf", { link: "https://example.test/report" })).ok, false);
  assert.equal((await send("details", { links: Array.from({ length: 4 }, (_, i) => link + i) })).ok, false);
  assert.equal(count, 0);
  assert.equal((await send("health", {}, () => new Response("browser warning"))).ok, false);
  assert.equal((await send("health", {}, () => json({}, 401))).needsToken, true);
  assert.equal((await send("pdf", { link }, () => new Response(new Uint8Array(4 * 1024 * 1024 + 1), {
    headers: { "Content-Type": "application/pdf" },
  }))).ok, false);
  assert.equal((await send("details", { links: [link] }, () => json({
    success: true, data: [{ url: link + "other", findings: [] }], omittedUrls: [],
  }))).ok, false);
});

test("SYSLAB worker protects the token, requires the grant and ignores a stale verification after logout", async () => {
  const runtime = { id: "extension-test", getURL: (path) => "chrome-extension://extension-test/" + path,
    sendMessage: async () => {} };
  const sender = { id: runtime.id, url: runtime.getURL("sidepanel.html") };
  const session = new Map();
  let permitted = false;
  let finishHealth;
  let startedHealth;
  const healthStarted = new Promise((resolve) => { startedHealth = resolve; });
  const chromeApi = { runtime, permissions: { contains: async () => permitted }, storage: { session: {
    get: async (key) => ({ [key]: session.get(key) }),
    set: async (data) => { Object.entries(data).forEach(([key, value]) => session.set(key, value)); },
    remove: async (key) => { session.delete(key); },
    clear: async () => { session.clear(); },
  } } };
  const { onMessage } = createBackgroundController({
    chromeApi, contracts, requestSyslab, deleteVaultDb: () => {},
    fetchImpl: async () => {
      startedHealth();
      return new Promise((resolve) => { finishHealth = resolve; });
    },
  });
  const send = (action, payload = {}, source = sender) => new Promise((resolve) =>
    onMessage({ type: contracts.RUNTIME_EVENTS.SYSLAB, payload: { action, ...payload } }, source, resolve));
  assert.equal((await send("saveToken", { token }, { ...sender, url: "https://example.test" })).ok, false);
  assert.equal((await send("status")).needsPermission, true);
  permitted = true;
  assert.equal((await send("status")).needsToken, true);
  const pending = send("saveToken", { token });
  await healthStarted;
  onMessage({ type: contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } }, {}, () => {});
  finishHealth(json({ success: true, connected: true }));
  assert.equal((await pending).ok, false);
  assert.equal(session.size, 0);
});

test("SYSLAB panel discards results when the selected attention changes", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    let reply;
    const calls = [];
    const modal = createSyslabModal({
      modalEl,
      requestPermission: async () => true,
      callSyslab: async (action, payload) => {
        calls.push([action, payload]);
        if (action === "status") return { ok: true };
        return new Promise((resolve) => { reply = resolve; });
      },
      openPdfBytes: () => {},
    });
    modal.open({ id: 10, patientName: "Paciente simulado", rutRaw: "123.456-0" });
    await new Promise(setImmediate);
    const search = [...modalEl.querySelectorAll("button")].find(
      (button) => button.textContent === "Consultar órdenes");
    assert.ok(search);
    search.click();
    assert.deepEqual(calls.at(-1), ["search", { rut }]);
    assert.equal(modal.closeIfPatientChanged(11), true);
    reply({ ok: true, data: [{ link, exams: ["Resultado de prueba"] }] });
    await new Promise(setImmediate);
    assert.equal(modalEl.children.length, 0);
    assert.equal(modal.isOpen(), false);
  } finally {
    env.restore();
  }
});
