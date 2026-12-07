import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createPdfBundler, mapWithConcurrency, PDF_BUNDLE_MAX_DOCS } from "../ui/pdf-bundle.js";
import {
  SYSLAB_PDF_BUNDLE_MAX,
  parseSyslabOrderDate,
  orderHasAbnormalFindings,
  pickSyslabOrdersForPdf,
  describeSyslabOrder,
  fetchSyslabOrderPdf,
  isSyslabAuthError,
  buildSyslabPdfBundleRequest,
  buildSyslabPdfMenu,
} from "../ui/syslab-pdf-menu.js";
import { createSyslabModal } from "../ui/syslab-modal.js";
import { createExalabModal } from "../ui/exalab-modal.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { loadBundledPdfLib, makeSyntheticPdf } from "./helpers/pdf-lib.mjs";

const require = createRequire(import.meta.url);
const { LruCache } = require("../lib/lru.js");
const PDFLib = loadBundledPdfLib();
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** Viewer double: runs the loader like the real modal and records the outcome. */
function makeViewerDouble() {
  const calls = [];
  return {
    calls,
    openAsyncPdf: async ({ title, loadingMessage, loadPdf }) => {
      const progress = [];
      const result = await loadPdf({ setProgress: (t) => progress.push(t), isCurrent: () => true });
      calls.push({ title, loadingMessage, progress, result });
    },
  };
}

const ORDERS = [
  { id: "o4", link: "l4", date: "04/12/2026", origin: "Urgencia", exams: ["Troponina"] },
  { id: "o3", link: "l3", date: "20/11/2026", origin: "Hospitalizados", exams: ["Hemograma"] },
  { id: "o2", link: "l2", date: "01/10/2026", origin: "Policlínico", exams: ["Creatinina"] },
  { id: "o1", link: "", date: "01/09/2026", origin: "Policlínico", exams: ["TSH"] },
];
const DETAILS = {
  l4: { findings: [{ section: "Bioquímica", analysis: "Creatinina", result: "1.45", unit: "mg/dL", refValue: "0.60 - 1.10" }] },
  l3: { findings: [{ section: "Bioquímica", analysis: "Creatinina", result: "0.94", unit: "mg/dL", refValue: "0.60 - 1.10" }] },
  l2: { findings: [{ section: "Hematología", analysis: "Hemoglobina", result: "9.1", unit: "g/dL", refValue: "12.0 - 16.0" }] },
};
const NOW = new Date(2026, 11, 6).getTime();

test("mapWithConcurrency keeps input order and never exceeds the limit", async () => {
  let inFlight = 0;
  let peak = 0;
  const out = await mapWithConcurrency([30, 5, 20, 1, 10], 2, async (ms, i) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await tick(ms);
    inFlight -= 1;
    return `${i}:${ms}`;
  });
  assert.deepEqual(out, ["0:30", "1:5", "2:20", "3:1", "4:10"]);
  assert.equal(peak, 2);
  assert.deepEqual(await mapWithConcurrency([], 3, async () => 1), []);
});

test("createPdfBundler joins fetched documents, narrates progress and reports the ones left out", async () => {
  const viewer = makeViewerDouble();
  const bundler = createPdfBundler({ pdfViewer: viewer, loadPdfLib: async () => PDFLib, clinical });
  const two = await makeSyntheticPdf(PDFLib, { pages: 2 });
  const one = await makeSyntheticPdf(PDFLib, { pages: 1 });

  await bundler.openMerged({
    title: "Laboratorio SYSLAB · Paciente Sintetico Prueba",
    fileName: "syslab_unido.pdf",
    items: [
      { label: "Orden A", load: async () => two },
      {
        label: "Orden B",
        load: async () => {
          throw new Error("Token SYSLAB rechazado");
        },
      },
      { label: "Orden C", load: async () => one },
    ],
  });

  const { result, progress } = viewer.calls[0];
  assert.equal(result.ok, true);
  assert.equal(result.fileName, "syslab_unido.pdf");
  assert.equal(result.title, "Laboratorio SYSLAB · Paciente Sintetico Prueba · 2 documentos · 3 pág. · 1 no incluido");
  assert.equal(result.notice, "PDF unido sin 1 documento: Orden B");
  assert.equal((await PDFLib.PDFDocument.load(result.bytes)).getPageCount(), 3);
  assert.equal(progress[0], "Obteniendo documentos (0 de 3)…");
  assert.ok(progress.includes("Obteniendo documentos (3 de 3)…"));
  assert.equal(progress.at(-1), "Uniendo en un solo PDF…");
});

test("createPdfBundler fails with a readable message for empty sets, failing collectors and unreadable sets", async () => {
  const viewer = makeViewerDouble();
  const bundler = createPdfBundler({ pdfViewer: viewer, loadPdfLib: async () => PDFLib, clinical });

  await bundler.openMerged({ title: "t", fileName: "f.pdf", items: [], emptyMessage: "Ninguna orden visible tiene valores alterados." });
  assert.deepEqual(viewer.calls[0].result, { ok: false, error: "Ninguna orden visible tiene valores alterados." });

  await bundler.openMerged({
    title: "t",
    fileName: "f.pdf",
    items: async () => {
      throw new Error("No se pudieron leer los resultados de laboratorio.");
    },
  });
  assert.deepEqual(viewer.calls[1].result, { ok: false, error: "No se pudieron leer los resultados de laboratorio." });

  await bundler.openMerged({
    title: "t",
    fileName: "f.pdf",
    items: [
      {
        label: "Folio 1",
        load: async () => {
          throw new Error("Sesión de Exalab expirada");
        },
      },
    ],
  });
  assert.equal(viewer.calls[2].result.ok, false);
  assert.match(viewer.calls[2].result.error, /No hay documentos válidos para unir \(Sesión de Exalab expirada\)/);
});

test("SYSLAB order selection covers selected, visible, last 30 days and abnormal-only", () => {
  assert.equal(parseSyslabOrderDate({ date: "04/12/2026" }), new Date(2026, 11, 4).getTime());
  assert.equal(parseSyslabOrderDate({ date: "04-12-2026" }), new Date(2026, 11, 4).getTime());
  assert.ok(Number.isNaN(parseSyslabOrderDate({ date: "2026-12-04" })));
  assert.ok(Number.isNaN(parseSyslabOrderDate(null)));

  assert.equal(orderHasAbnormalFindings(DETAILS.l4), true);
  assert.equal(orderHasAbnormalFindings(DETAILS.l3), false);
  assert.equal(orderHasAbnormalFindings(null), false);

  const ctx = {
    orders: ORDERS,
    visibleOrders: ORDERS.slice(1),
    selectedKeys: new Set(["l4", "l2"]),
    getDetail: (o) => DETAILS[o.link],
    now: NOW,
  };
  const ids = (mode) => pickSyslabOrdersForPdf(mode, ctx).orders.map((o) => o.id);
  assert.deepEqual(ids("selected"), ["o4", "o2"]);
  assert.deepEqual(ids("visible"), ["o3", "o2"], "orders without a PDF link are never offered");
  assert.deepEqual(ids("recent"), ["o4", "o3"]);
  assert.deepEqual(ids("abnormal"), ["o2"]);
  assert.deepEqual(ids("otro"), []);

  const many = Array.from({ length: 27 }, (_, i) => ({ id: `m${i}`, link: `lm${i}`, date: "01/12/2026" }));
  const capped = pickSyslabOrdersForPdf("visible", { orders: many });
  assert.equal(SYSLAB_PDF_BUNDLE_MAX, PDF_BUNDLE_MAX_DOCS);
  assert.equal(capped.orders.length, SYSLAB_PDF_BUNDLE_MAX);
  assert.equal(capped.total, 27);
  assert.equal(capped.truncated, 27 - SYSLAB_PDF_BUNDLE_MAX);

  assert.equal(describeSyslabOrder(ORDERS[0]), "04/12/2026 · Urg · SYSLAB");
  assert.equal(describeSyslabOrder({}), "SYSLAB");
});

test("fetchSyslabOrderPdf returns bytes and surfaces bridge errors with their code", async () => {
  const seen = [];
  const file = await fetchSyslabOrderPdf({
    baseUrl: "https://demo.ngrok-free.dev",
    token: "tok",
    order: ORDERS[0],
    fetchPdf: async (payload) => {
      seen.push(payload);
      return { ok: true, base64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"), fileName: "" };
    },
  });
  assert.equal(seen[0].link, "l4");
  assert.equal(seen[0].token, "tok");
  assert.match(file.fileName, /^syslab_04[-_]12[-_]2026_Urgencia\.pdf$/);
  assert.equal(new TextDecoder().decode(file.bytes).slice(0, 4), "%PDF");

  await assert.rejects(
    () =>
      fetchSyslabOrderPdf({
        baseUrl: "b",
        token: "t",
        order: ORDERS[0],
        fetchPdf: async () => ({ ok: false, code: clinical.ERROR_CODES.SYSLAB_AUTH_ERROR, error: "Token SYSLAB rechazado." }),
      }),
    (err) => isSyslabAuthError(err) && err.message === "Token SYSLAB rechazado."
  );
  await assert.rejects(
    () => fetchSyslabOrderPdf({ baseUrl: "b", token: "t", order: ORDERS[0], fetchPdf: async () => null }),
    (err) => !isSyslabAuthError(err) && /No se pudo descargar el PDF de SYSLAB/.test(err.message)
  );
});

test("buildSyslabPdfBundleRequest reads results first for abnormal-only and fails closed if it cannot", async () => {
  const ensured = [];
  const fetched = [];
  const base = {
    orders: ORDERS,
    visibleOrders: ORDERS,
    selectedKeys: new Set(),
    patientName: "Paciente Sintetico Prueba",
    getDetail: (o) => DETAILS[o.link],
    fetchOrderBytes: async (order) => {
      fetched.push(order.id);
      return new Uint8Array([1]);
    },
  };

  const abnormal = buildSyslabPdfBundleRequest({
    ...base,
    mode: "abnormal",
    ensureDetails: async (links) => {
      ensured.push(links);
      return { ok: true };
    },
  });
  assert.equal(abnormal.title, "Laboratorio SYSLAB · Paciente Sintetico Prueba");
  assert.match(abnormal.fileName, /^syslab_Paciente_Sintetico_Prueba_unido\.pdf$/);
  assert.equal(abnormal.emptyMessage, "Ninguna orden visible tiene valores alterados.");
  const progress = [];
  const items = await abnormal.items({ setProgress: (t) => progress.push(t) });
  assert.deepEqual(ensured, [["l4", "l3", "l2"]]);
  assert.deepEqual(progress, ["Leyendo resultados de 3 órdenes…"]);
  assert.deepEqual(items.map((i) => i.label), ["04/12/2026 · Urg · SYSLAB", "01/10/2026 · Poli · SYSLAB"]);
  await items[0].load();
  assert.deepEqual(fetched, ["o4"]);

  const visible = buildSyslabPdfBundleRequest({ ...base, mode: "visible", ensureDetails: async () => assert.fail("no details needed") });
  assert.equal((await visible.items({ setProgress() {} })).length, 3);

  const broken = buildSyslabPdfBundleRequest({
    ...base,
    mode: "abnormal",
    ensureDetails: async () => ({ ok: false, error: "Token SYSLAB rechazado." }),
  });
  await assert.rejects(() => broken.items({ setProgress() {} }), /Token SYSLAB rechazado\./);
});

test("SYSLAB toolbar shows the PDF menu with live counts and routes each option", () => {
  const env = installFakeDom();
  try {
    const chosen = [];
    const view = { orders: ORDERS, selectedKeys: new Set(["l4"]) };
    const wrap = buildSyslabPdfMenu(view, ORDERS.slice(0, 2), { onOpenPdfBundle: (mode) => chosen.push(mode) });
    const trigger = wrap.querySelector(".syslab-pdf-menu-trigger");
    assert.equal(collectText(trigger), "PDF unido ▾");
    assert.ok(trigger.querySelector('[data-icon-name="printer"]'));
    assert.equal(trigger.getAttribute("aria-label"), "Unir PDF oficiales de SYSLAB");

    const labels = wrap.querySelectorAll(".doc-group-menu-main").map((n) => n.textContent);
    assert.equal(labels[0], "Órdenes seleccionadas (1)");
    assert.equal(labels[1], "Órdenes visibles (2)");
    assert.match(labels[2], /^Últimos 30 días \(\d\)$/);
    assert.equal(labels[3], "Solo con valores alterados");

    wrap.querySelector('[data-syslab-pdf-bundle="visible"]').click();
    wrap.querySelector('[data-syslab-pdf-bundle="abnormal"]').click();
    assert.deepEqual(chosen, ["visible", "abnormal"]);

    const none = buildSyslabPdfMenu({ orders: ORDERS, selectedKeys: new Set() }, ORDERS, { onOpenPdfBundle() {} });
    assert.equal(none.querySelector('[data-syslab-pdf-bundle="selected"]').disabled, true);
    assert.equal(buildSyslabPdfMenu({ orders: [], selectedKeys: new Set() }, [], { onOpenPdfBundle() {} }), null);
  } finally {
    env.restore();
  }
});

test("ui/syslab-modal joins the visible orders' official PDFs through the bundler", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    const merged = [];
    const pdfLinks = [];
    const modal = createSyslabModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => true,
      requestPermission: async () => true,
      checkHealth: async () => ({ ok: true }),
      searchExams: async () => ({ ok: true, data: ORDERS }),
      fetchDetails: async ({ links }) => ({
        ok: true,
        data: links.filter((l) => DETAILS[l]).map((l) => ({ url: l, ...DETAILS[l] })),
        omittedUrls: [],
      }),
      fetchPdf: async ({ link, fileName }) => {
        pdfLinks.push(link);
        return { ok: true, base64: Buffer.from("%PDF-1.4\n%%EOF").toString("base64"), fileName };
      },
      loadStoredValue: async (k) =>
        k.includes("token") ? "syslab_test_token_0123456789abcdef0123456789abcdef" : undefined,
      openPdfBytes: () => {},
      openMergedPdf: (request) => merged.push(request),
      onCopy: () => {},
      showToast: () => {},
    });

    const att = clinical.normalizeAttention({
      Id: 500,
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Prueba",
      Fecha: "20261204 090000",
      EstadoAtencion: 1,
    });
    await modal.open(att, { loggedIn: true });
    await tick();

    const menu = modalEl.querySelector(".syslab-pdf-menu-wrap");
    assert.ok(menu, "PDF menu is rendered next to the order count");
    assert.match(collectText(modalEl.querySelector(".syslab-toolbar-lead")), /4 órdenes en SYSLAB/);

    modalEl.querySelector('[data-syslab-pdf-bundle="visible"]').click();
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, "Laboratorio SYSLAB · Paciente Sintetico Prueba");
    const items = await merged[0].items({ setProgress() {} });
    assert.deepEqual(items.map((i) => i.label), [
      "04/12/2026 · Urg · SYSLAB",
      "20/11/2026 · Hosp · SYSLAB",
      "01/10/2026 · Poli · SYSLAB",
    ]);
    const bytes = await items[1].load();
    assert.deepEqual(pdfLinks, ["l3"]);
    assert.equal(new TextDecoder().decode(bytes).slice(0, 4), "%PDF");

    modalEl.querySelector('[data-syslab-pdf-bundle="abnormal"]').click();
    const abnormalItems = await merged[1].items({ setProgress() {} });
    assert.deepEqual(abnormalItems.map((i) => i.label), ["04/12/2026 · Urg · SYSLAB", "01/10/2026 · Poli · SYSLAB"]);
  } finally {
    env.restore();
  }
});

test("ui/exalab-modal offers one joined PDF for the listed folios and keeps the per-folio identity check", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    const mk = (tag, key) => {
      const node = createFakeElement(tag);
      if (key) node.dataset[key] = "";
      return node;
    };
    const closeBtn = mk("button", "exalabClose");
    const patientSpan = mk("span", "exalabPatient");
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
    const portalBtn = mk("button", "exalabPortal");
    const checkBtn = mk("button", "exalabCheck");
    const bundleBtn = mk("button", "exalabBundle");
    bundleBtn.classList.add("hidden");
    const bundleLabel = mk("span", "exalabBundleLabel");
    bundleBtn.append(bundleLabel);
    const statusEl = createFakeElement("p");
    statusEl.setAttribute("role", "status");
    const resultsList = createFakeElement("ul");
    modalEl.append(closeBtn, patientSpan, searchWrap, portalBtn, checkBtn, bundleBtn, statusEl, resultsList);

    const merged = [];
    const fetchedIds = [];
    const folio = (id, date) => ({ id, rut: "12345678-5", date, time: "09:30:00", laboratory: "H. Sintetico", exams: "Hemograma", source: "s" });
    let folios = [folio("994012", "2026-11-15"), folio("994013", "2026-11-20")];

    const modal = createExalabModal({
      modalEl,
      requestPermission: async () => true,
      openExternalUrl: () => {},
      openPdfBytes: () => {},
      openMergedPdf: (request) => merged.push(request),
      client: {
        checkExalabSession: async () => {},
        searchExalab: async () => folios,
        fetchExalabPdf: async ({ exam, rut }) => {
          fetchedIds.push(exam.id);
          assert.equal(rut, "12345678-5");
          if (exam.id === "994013") throw new Error("identidad no verificada");
          return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
        },
      },
    });

    modal.open({ id: 20, patientName: "Paciente Sintetico Prueba", rutRaw: "123456785" });
    assert.equal(bundleBtn.classList.contains("hidden"), true, "hidden until folios are listed");

    form.dispatch("submit", { preventDefault() {} });
    await tick();
    assert.equal(bundleBtn.classList.contains("hidden"), false);
    assert.equal(bundleLabel.textContent, "PDF unido (2)");

    bundleBtn.dispatch("click", {});
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, "Exalab · 2 folios");
    assert.deepEqual(merged[0].items.map((i) => [i.label, i.detail]), [
      ["Folio 994012", "15-11-2026 · H. Sintetico"],
      ["Folio 994013", "20-11-2026 · H. Sintetico"],
    ]);
    assert.deepEqual([...(await merged[0].items[0].load())], [0x25, 0x50, 0x44, 0x46]);
    await assert.rejects(() => merged[0].items[1].load(), Error);
    assert.deepEqual(fetchedIds, ["994012", "994013"]);

    // A single folio needs no join; editing the period clears the stale list.
    folios = [folio("994014", "2026-12-01")];
    form.dispatch("submit", { preventDefault() {} });
    await tick();
    assert.equal(bundleBtn.classList.contains("hidden"), true);
    modal.close();
    assert.equal(bundleBtn.classList.contains("hidden"), true);
  } finally {
    env.restore();
  }
});
