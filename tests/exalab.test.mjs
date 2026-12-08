import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import {
  exalabRut,
  validExalabDate,
  verifyExalabPdfRut,
  exalabErrorMessage,
  checkExalabSession,
  searchExalab,
  fetchExalabPdf,
  fetchExalabReport,
} from "../ui/exalab-client.js";
import { createExalabModal } from "../ui/exalab-modal.js";
import { buildExalabAnamnesisExcerpt } from "../lib/clinical/exalab-bridge.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

function buildExalabModalEl() {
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
  const statusEl = createFakeElement("p");
  statusEl.setAttribute("role", "status");
  const resultsList = createFakeElement("ul");

  modalEl.append(closeBtn, patientSpan, searchWrap, portalBtn, checkBtn, statusEl, resultsList);
  return { modalEl, closeBtn, patientSpan, searchWrap, form, fromInput, toInput, submitBtn, portalBtn, checkBtn, statusEl, resultsList };
}

test("Exalab uses a complete, verified RUN independently of the presentation in Eloísa", () => {
  assert.equal(exalabRut("12.345.678-5"), "12345678-5");
  assert.equal(exalabRut("123456785"), "12345678-5");
  assert.equal(exalabRut("234.567-6"), "234567-6");
  assert.equal(exalabRut("12.345.678-0"), "");
  assert.equal(exalabRut("RUT 12.345.678-5"), "");
  assert.equal(exalabRut("12-34-5678-5"), "");
});

test("Exalab accepts only real calendar dates in YYYY-MM-DD format", () => {
  assert.equal(validExalabDate("2024-02-29"), true);
  assert.equal(validExalabDate("2025-02-29"), false);
  assert.equal(validExalabDate("2026-06-31"), false);
  assert.equal(validExalabDate("01-06-2026"), false);
});

test("Exalab PDF identity rejects a different RUT, a bad verifier, or an unreadable identity", () => {
  assert.doesNotThrow(() => verifyExalabPdfRut("Informe de laboratorio\nRut/Fic: 12.345.678 - 5", "12345678-5"));
  assert.doesNotThrow(() => verifyExalabPdfRut("RUN 234.567-6", "234567-6"));
  assert.throws(() => verifyExalabPdfRut("Identificación: 11.111.111-1", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("RUT: 12.345.678-0", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("RUT: 12.345.678-5\nRUN: 11111111", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("Paciente de prueba", "12345678-5"));
});

test("ui/exalab-modal validates RUT/dates, enforces host permissions, renders folios, opens PDFs, and closes on patient change", async () => {
  const dom = installFakeDom();
  try {
    const parts = buildExalabModalEl();
    let permissionResult = false;
    let searchCalls = 0;
    let sessionChecks = 0;
    const openedUrls = [];
    const openedPdfs = [];
    let lastSignal = null;

    const modal = createExalabModal({
      modalEl: parts.modalEl,
      requestPermission: async () => permissionResult,
      openExternalUrl: (u) => openedUrls.push(u),
      openPdfBytes: (report) => openedPdfs.push(report),
      client: {
        checkExalabSession: async () => {
          sessionChecks += 1;
        },
        searchExalab: async ({ rut, from, to, signal }) => {
          searchCalls += 1;
          lastSignal = signal;
          assert.equal(rut, "12345678-5");
          assert.ok(validExalabDate(from) && validExalabDate(to));
          return [
            {
              id: "994012",
              rut,
              date: "2026-11-15",
              time: "09:30:00",
              laboratory: "H. Salvador",
              exams: "Hemograma, TSH",
              source: "https://localhost/web_ssmo/proactive/getexamen.php?id=994012",
            },
          ];
        },
        fetchExalabPdf: async ({ exam }) => {
          assert.equal(exam.id, "994012");
          return new Uint8Array([0x25, 0x50, 0x44, 0x46]);
        },
      },
    });

    // 1. Open with invalid RUT
    modal.open({ id: 10, patientName: "Paciente Sin Rut", rutRaw: "123456780" });
    assert.equal(modal.isOpen(), true);
    assert.equal(parts.submitBtn.disabled, true);
    assert.match(parts.statusEl.textContent, /RUT válido/i);

    // 2. Open with valid RUT & reject reversed dates
    const validAtt = { id: 20, patientName: "Paciente Sintético", rutRaw: "123456785" };
    modal.open(validAtt);
    assert.equal(parts.submitBtn.disabled, false);
    assert.match(parts.patientSpan.textContent, /12\.345\.678-5/);

    parts.fromInput.value = "2026-12-01";
    parts.toInput.value = "2026-11-01";
    parts.form.dispatch("submit", { preventDefault() {} });
    assert.equal(parts.toInput.getAttribute("aria-invalid"), "true");
    assert.equal(searchCalls, 0);

    // 3. Permission denied stops before calling Exalab
    parts.fromInput.value = "2026-01-01";
    parts.toInput.value = "2026-12-01";
    parts.form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(searchCalls, 0);
    assert.match(parts.statusEl.textContent, /Autoriza el acceso a Exalab/i);

    // 4. Permission granted renders folio and opens PDF bytes
    permissionResult = true;
    parts.form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(searchCalls, 1);
    assert.match(parts.statusEl.textContent, /1 folio encontrado/i);
    assert.match(collectText(parts.resultsList), /Folio 994012/);

    const pdfBtn = parts.resultsList.querySelector("button");
    assert.ok(pdfBtn);
    pdfBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(openedPdfs.length, 1);
    assert.equal(openedPdfs[0].fileName, "Exalab_2026-11-15_994012.pdf");

    // 5. Portal link & session check
    parts.portalBtn.click();
    assert.equal(openedUrls.length, 1);
    assert.match(openedUrls[0], /exalab\.saludoriente\.cl/);

    parts.checkBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sessionChecks, 1);
    assert.match(parts.statusEl.textContent, /Sesión de Exalab activa/i);

    // 6. closeIfAttentionChanged ignores same patient and closes + aborts on switch
    assert.equal(modal.closeIfAttentionChanged(validAtt), false);
    assert.equal(modal.isOpen(), true);
    assert.equal(lastSignal.aborted, false);

    assert.equal(
      modal.closeIfAttentionChanged({ id: 99, patientName: "Otro Paciente", rutRaw: "2345676" }),
      true
    );
    assert.equal(modal.isOpen(), false);
    assert.equal(lastSignal.aborted, true);
    assert.equal(parts.modalEl.classList.contains("hidden"), true);
  } finally {
    dom.restore();
  }
});

/**
 * Minimal detached HTML fragment parser for Exalab's table/object/input responses in Node.
 */
function parseMinimalExalabFragment(html) {
  const root = createFakeElement("div");
  const textOnly = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  root.textContent = textOnly;

  // Match <input id="rut">
  if (/<input\b[^>]*\bid=["']rut["']/i.test(html)) {
    const inp = createFakeElement("input");
    inp.id = "rut";
    root.children.push(inp);
  }

  // Match <object data="..."> / <iframe src="...">
  for (const m of html.matchAll(/<(object|iframe|embed)\b([^>]*)>/gi)) {
    const node = createFakeElement(m[1].toLowerCase());
    const attrs = m[2];
    const dataM = attrs.match(/\bdata=["']([^"']+)["']/i);
    const srcM = attrs.match(/\bsrc=["']([^"']+)["']/i);
    if (dataM) node.setAttribute("data", dataM[1]);
    if (srcM) node.setAttribute("src", srcM[1]);
    root.children.push(node);
  }

  // Match <table>...<tr>...<td>/<th>...
  for (const tm of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const table = createFakeElement("table");
    for (const rm of tm[1].matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi)) {
      const tr = createFakeElement("tr");
      const onclickM = rm[1].match(/\bonclick="([^"]+)"/i) || rm[1].match(/\bonclick='([^']+)'/i);
      if (onclickM) tr.setAttribute("onclick", onclickM[1]);
      for (const cm of rm[2].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        const cell = createFakeElement(cm[1].toLowerCase());
        cell.textContent = cm[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        tr.appendChild(cell);
      }
      table.appendChild(tr);
    }
    root.appendChild(table);
  }

  const origQsa = root.querySelectorAll.bind(root);
  root.querySelectorAll = (sel) => {
    if (sel.includes(":scope > td")) {
      return root.children.filter((c) => c.tagName === "TD" || c.tagName === "TH");
    }
    return origQsa(sel);
  };
  for (const tr of root.querySelectorAll("tr")) {
    const trQsa = tr.querySelectorAll.bind(tr);
    tr.querySelectorAll = (sel) => {
      if (sel.includes(":scope > td")) {
        return tr.children.filter((c) => c.tagName === "TD" || c.tagName === "TH");
      }
      return trQsa(sel);
    };
  }
  return root;
}

function makeStreamResponse(bodyBytes, { status = 200, type = "basic", headers = {} } = {}) {
  const bytes = bodyBytes instanceof Uint8Array ? bodyBytes : new TextEncoder().encode(String(bodyBytes));
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  let sent = false;
  return {
    ok: status >= 200 && status < 300,
    status,
    type,
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) || null },
    body: {
      cancel: async () => {},
      getReader() {
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: bytes };
          },
          cancel: async () => {},
          releaseLock() {},
        };
      },
    },
  };
}

test("ui/exalab-client validates sessions, parses folios, enforces RUT/source safety, and handles HTTP/PDF errors", async () => {
  const dom = installFakeDom();
  const prevFetch = globalThis.fetch;
  const prevLocks = globalThis.navigator?.locks;
  const prevNavigator = globalThis.navigator;

  dom.fakeDoc.implementation = {
    createHTMLDocument: () => ({
      body: createFakeElement("body"),
      createRange: () => ({
        selectNodeContents() {},
        createContextualFragment: (html) => parseMinimalExalabFragment(html),
      }),
    }),
  };

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      ...(prevNavigator || {}),
      // The bundled PDF reader only installs its own stand-in when no language is set.
      language: "es-CL",
      locks: { request: async (_name, _opts, cb) => cb() },
    },
  });

  const HOME_OK = '<form><input id="rut" name="rut"></form>';
  const HEADER_ROW =
    "<tr><th>Num</th><th>N Examen</th><th>Fecha</th><th>Hora</th><th>Rut</th><th>Nombre</th><th>Laboratorio/Procedencia</th><th>Examenes</th></tr>";
  const VALID_TABLE = `
    <table>
      ${HEADER_ROW}
      <tr onclick="ver_ficha_param2('https://localhost/web_ssmo/proactive/getexamen.php?id=1001', 1001, 12345678)">
        <td>1</td><td>1001</td><td>15-03-2026</td><td>08:15:00</td><td>12.345.678-5</td><td>Paciente Sintetico</td><td>H. Salvador</td><td>Hemograma</td>
      </tr>
      <tr onclick="ver_ficha_param2('http://10.10.20.30/syslab/detalleexamenes.php?id=1002', 1002, 12345678)">
        <td>2</td><td>1002</td><td>20-11-2026</td><td>10:00:00</td><td>12.345.678-5</td><td>Paciente Sintetico</td><td>H. Hanga Roa</td><td>TSH, Creatinina</td>
      </tr>
    </table>`;

  let nextHandler = async () => makeStreamResponse(HOME_OK);
  globalThis.fetch = /** @type {any} */ (async (url, init) => nextHandler(String(url), init));

  try {
    // 1. checkExalabSession succeeds when #rut exists
    await checkExalabSession();

    // 2. checkExalabSession throws friendly errors on redirect / 403 / 429 / 500 / login HTML
    nextHandler = async () => makeStreamResponse("", { status: 0, type: "opaqueredirect" });
    await assert.rejects(() => checkExalabSession(), /ClaveÚnica/i);

    nextHandler = async () => makeStreamResponse("", { status: 403 });
    await assert.rejects(() => checkExalabSession(), /rechazó/i);

    nextHandler = async () => makeStreamResponse("", { status: 429 });
    await assert.rejects(() => checkExalabSession(), /demasiadas solicitudes/i);

    nextHandler = async () => makeStreamResponse("", { status: 500 });
    await assert.rejects(() => checkExalabSession(), /no está disponible/i);

    nextHandler = async () => makeStreamResponse("<div>pantallassmo.php</div>");
    await assert.rejects(() => checkExalabSession(), /ClaveÚnica/i);

    // 3. exalabErrorMessage masks unexpected internal errors
    assert.match(exalabErrorMessage(new Error("raw internal stack")), /No se pudo completar/i);

    // 4. searchExalab filters by date range & sorts newest-first
    nextHandler = async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      return makeStreamResponse(VALID_TABLE, { headers: { "Content-Type": "text/html; charset=iso-8859-1" } });
    };
    const ac = new AbortController();
    const folios = await searchExalab({
      rut: "12.345.678-5",
      from: "2026-01-01",
      to: "2026-12-31",
      signal: ac.signal,
    });
    assert.equal(folios.length, 2);
    assert.equal(folios[0].id, "1002");
    assert.equal(folios[1].id, "1001");

    // 5. searchExalab handles empty "Folios Asociados" cleanly
    nextHandler = async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      return makeStreamResponse(`<div>Folios Asociados</div><table>${HEADER_ROW}</table>`);
    };
    const empty = await searchExalab({
      rut: "12345678-5",
      from: "2026-01-01",
      to: "2026-12-31",
      signal: ac.signal,
    });
    assert.deepEqual(empty, []);

    // 6. searchExalab rejects RUT mismatch in returned HTML table
    nextHandler = async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      return makeStreamResponse(`
        <table>${HEADER_ROW}
          <tr onclick="ver_ficha_param2('https://localhost/web_ssmo/proactive/getexamen.php?id=9999', 9999, 11111111)">
            <td>1</td><td>9999</td><td>20-11-2026</td><td>10:00:00</td><td>11.111.111-1</td><td>Otro</td><td>Lab</td><td>Ex</td>
          </tr>
        </table>`);
    };
    await assert.rejects(
      () => searchExalab({ rut: "12345678-5", from: "2026-01-01", to: "2026-12-31", signal: ac.signal }),
      /RUT.*no coincide/i
    );

    // 7. searchExalab rejects invalid RUT or reversed dates before hitting fetch
    await assert.rejects(
      () => searchExalab({ rut: "12345678-0", from: "2026-01-01", to: "2026-12-31", signal: ac.signal }),
      /RUT/i
    );
    await assert.rejects(
      () => searchExalab({ rut: "12345678-5", from: "2026-12-31", to: "2026-01-01", signal: ac.signal }),
      /período válido/i
    );

    // 8. fetchExalabPdf validates exam/rut/source, rejects oversized & non-PDF payloads
    await assert.rejects(
      () => fetchExalabPdf({ exam: { id: "1001", rut: "11111111-1", source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001" }, rut: "12345678-5", signal: ac.signal }),
      /RUT/i
    );
    await assert.rejects(
      () => fetchExalabPdf({ exam: { id: "1001", rut: "12345678-5", source: "https://evil.example/steal?id=1001" }, rut: "12345678-5", signal: ac.signal }),
      /No se pudo verificar/i
    );
    nextHandler = async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      if (url.includes("ventana.php")) {
        return makeStreamResponse('<object data="/web_ssmo/pdf/report_1001.pdf"></object>');
      }
      return makeStreamResponse("<html>pantallassmo.php</html>");
    };
    await assert.rejects(
      () =>
        fetchExalabPdf({
          exam: {
            id: "1001",
            rut: "12345678-5",
            source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001",
          },
          rut: "12345678-5",
          signal: ac.signal,
        }),
      /ClaveÚnica/i
    );

    // Oversized Content-Length header rejected immediately
    nextHandler = async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      if (url.includes("ventana.php")) {
        return makeStreamResponse('<object data="/web_ssmo/pdf/report_1001.pdf"></object>');
      }
      return makeStreamResponse("", { headers: { "Content-Length": String(40 * 1024 * 1024) } });
    };
    await assert.rejects(
      () =>
        fetchExalabPdf({
          exam: {
            id: "1001",
            rut: "12345678-5",
            source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001",
          },
          rut: "12345678-5",
          signal: ac.signal,
        }),
      /excede el tamaño/i
    );

    // 9. fetchExalabReport returns the report text row by row, only after the identity check.
    // Real (synthetic) PDF through the bundled reader: a table drawn cell by cell.
    const { PDFDocument, StandardFonts } = createRequire(import.meta.url)("../vendor/pdf-lib.min.js");
    const buildReportPdf = async (rut) => {
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 842]);
      const font = await pdf.embedFont(StandardFonts.Helvetica);
      const rows = [
        ["LABORATORIO CLINICO SINTETICO"],
        ["Paciente: PACIENTE SINTETICO PRUEBA", `RUT: ${rut}`],
        ["Hemoglobina", "10.2", "g/dL", "13.0 - 17.0"],
        ["VDRL", "No reactivo"],
      ];
      rows.forEach((cells, r) =>
        cells.forEach((cell, c) => page.drawText(cell, { x: 50 + c * 150, y: 780 - r * 18, size: 10, font }))
      );
      return await pdf.save();
    };
    const servePdf = (bytes) => async (url) => {
      if (url.includes("index.php")) return makeStreamResponse(HOME_OK);
      if (url.includes("ventana.php")) {
        return makeStreamResponse('<object data="/web_ssmo/pdf/report_1001.pdf"></object>');
      }
      return makeStreamResponse(bytes);
    };
    const reportExam = {
      id: "1001",
      rut: "12345678-5",
      source: "https://localhost/web_ssmo/proactive/getexamen.php?id=1001",
    };
    nextHandler = servePdf(await buildReportPdf("12.345.678-5"));
    const report = await fetchExalabReport({ exam: reportExam, rut: "12345678-5", signal: ac.signal });
    assert.equal(new TextDecoder().decode(report.bytes.subarray(0, 5)), "%PDF-");
    const reportLines = report.text.split("\n").map((line) => line.replace(/\s+/g, " ").trim());
    assert.ok(reportLines.includes("Hemoglobina 10.2 g/dL 13.0 - 17.0"), "each table row stays on its own line");
    assert.ok(reportLines.includes("VDRL No reactivo"));

    nextHandler = servePdf(await buildReportPdf("11.111.111-1"));
    await assert.rejects(
      () => fetchExalabReport({ exam: reportExam, rut: "12345678-5", signal: ac.signal }),
      /no coincide/i,
      "the text of another patient's report is never returned"
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNavigator });
    } else if (prevLocks !== undefined) {
      globalThis.navigator.locks = prevLocks;
    }
    dom.restore();
  }
});

test("buildExalabAnamnesisExcerpt strips boilerplate headers and createExalabModal sends verified folio text to Anamnesis only on own open encounter", async () => {
  const excerpt = buildExalabAnamnesisExcerpt(
    { id: "4001", date: "2026-12-02", laboratory: "Lab SSMO", exams: "HbA1c" },
    [
      "Servicio de Salud Metropolitano Oriente",
      "RUT: 12.345.678-5",
      "Paciente: Prueba Sintetica",
      "Hemoglobina glicosilada HbA1c 7.4 % (ref 4.0 - 6.0)",
      "Creatinina serica 1.12 mg/dL",
      "Página 1 de 1",
    ].join("\n")
  );
  assert.match(excerpt, /Exalab SSMO \(02-12-2026 · Lab SSMO\) · Folio 4001:/);
  assert.match(excerpt, /HbA1c 7\.4 %/);
  assert.doesNotMatch(excerpt, /12\.345\.678-5/);
  assert.doesNotMatch(excerpt, /Página 1 de 1/);

  const env = installFakeDom();
  try {
    const { modalEl, form } = buildExalabModalEl();
    const sent = [];
    const copied = [];
    let reportFetches = 0;

    const folio = {
      id: "4001",
      rut: "12345678-5",
      date: "2026-12-02",
      time: "09:15",
      laboratory: "Lab SSMO",
      exams: "HbA1c",
      source: "https://exalab.saludoriente.cl/pdf/4001",
    };

    const modal = createExalabModal({
      modalEl,
      requestPermission: async () => true,
      openExternalUrl: () => {},
      openPdfBytes: () => {},
      clinical: {
        canEditAttentionAnamnesis: (att, session) =>
          Boolean(att && session && att.estado === 1 && att.ownerId === session.fnpId),
      },
      onSendToAnamnesisEditor: (att, text, label) => sent.push({ att, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      client: {
        searchExalab: async () => [folio],
        fetchExalabReport: async () => {
          reportFetches += 1;
          return { bytes: new Uint8Array([37, 80, 68, 70]), text: "HbA1c 7.4 %\nTSH 2.1 uUI/mL" };
        },
      },
    });

    const openAtt = { id: 10, rutRaw: "12345678-5", patientName: "Paciente Prueba", estado: 1, ownerId: 9 };
    const session = { fnpId: 9 };
    modal.open(openAtt, session);
    form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 0));

    const sendBtn = modalEl.querySelector('[data-exalab-action="send-anamnesis"]');
    const copyBtn = modalEl.querySelector('[data-exalab-action="copy-folio"]');
    assert.ok(sendBtn, "own open attention exposes A Anamnesis button");
    assert.ok(copyBtn, "folio exposes Copiar button");

    sendBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(reportFetches, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].label, "Exalab SSMO");
    assert.match(sent[0].text, /HbA1c 7\.4 %/);

    // Second click (Copiar) reuses per-session verified cache without re-downloading
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(reportFetches, 1);
    assert.equal(copied.length, 1);

    // Closed encounter must NOT render A Anamnesis
    modal.open({ id: 11, rutRaw: "12345678-5", patientName: "Paciente Prueba", estado: 2, ownerId: 9 }, session);
    form.dispatch("submit", { preventDefault() {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(modalEl.querySelector('[data-exalab-action="send-anamnesis"]'), null);
    modal.close();
  } finally {
    env.restore();
  }
});
