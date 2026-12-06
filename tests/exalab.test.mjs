import assert from "node:assert/strict";
import test from "node:test";
import { exalabRut, validExalabDate, verifyExalabPdfRut } from "../ui/exalab-client.js";
import { createExalabModal } from "../ui/exalab-modal.js";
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
