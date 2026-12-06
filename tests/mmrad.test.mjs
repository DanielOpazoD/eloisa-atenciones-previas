import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createMmradModal } from "../ui/mmrad-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const Mmrad = require("../lib/mmrad.js");
const { createBackgroundController } = require("../background.js");
const { LruCache } = require("../lib/lru.js");

const SAMPLE_DASHBOARD_HTML = `
  <html><body>
    <form action="https://ris.mmrad.cl/group/hhangaroa?p_p_id=examenportlet_WAR_ris" method="post">
      <input name="_examenportlet_idpaciente" value="" />
    </form>
  </body></html>
`;

const SAMPLE_RESULTS_HTML = `
  <html><body>
    <form action="https://ris.mmrad.cl/group/hhangaroa?p_p_id=examenportlet_WAR_ris" method="post">
      <input name="_examenportlet_idpaciente" value="12345678-5" />
    </form>
    <table>
      <tr>
        <td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>
        <td>01/12/2026</td>
        <td>02/12/2026</td>
        <td>12345678-5</td>
        <td>JUAN CARLOS PEREZ GOMEZ</td>
        <td>TOMOGRAFIA COMPUTADA DE TORAX</td>
        <td>CT</td>
        <td>HHR</td>
        <td>Informado</td>
        <td>
          <a href="https://ris.mmrad.cl/informePDF?id=9001">PDF</a>
          <a href="javascript:window.open('/ingrad-ris-informehtml/UtilServlet?a=1&id=9001')">Informe</a>
          <a onclick="window.open('/ingrad-ris-informehtml/UtilServlet?a=3&idexamen=9001')">Legacy</a>
          <a onclick="window.open('https://ris.mmrad.cl/group/hhangaroa?_spage=/portlet_action/examen/abrirestudio&amp;_idexamen=9001')">Universitas</a>
        </td>
      </tr>
    </table>
  </body></html>
`;

const SAMPLE_ALT_DV_HTML = `
  <html><body>
    <input name="_examenportlet_idpaciente" value="12345678-9" />
    <table>
      <tr>
        <td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>
        <td>10/11/2026</td>
        <td>11/11/2026</td>
        <td>12345678-9</td>
        <td>PEREZ GOMEZ JUAN CARLOS</td>
        <td>RADIOGRAFIA DE TORAX AP Y LATERAL</td>
        <td>DX</td>
        <td>HHR</td>
        <td>Informado</td>
        <td>
          <a href="https://ris.mmrad.cl/informePDF?id=9002">PDF</a>
        </td>
      </tr>
      <tr>
        <td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>
        <td>10/11/2026</td>
        <td>11/11/2026</td>
        <td>12345678-9</td>
        <td>OTRA PERSONA DISTINTA</td>
        <td>ECOGRAFIA ABDOMINAL</td>
        <td>US</td>
        <td>HHR</td>
        <td>Informado</td>
        <td></td>
      </tr>
    </table>
  </body></html>
`;

const SAMPLE_REPORT_HTML = `
  <html><body>
    <div>TOMOGRAFIA COMPUTADA DE TORAX</div>
    <div>TÉCNICA:</div>
    <div>Adquisición helicoidal sin contraste EV.</div>
    <div>HALLAZGOS:</div>
    <div>Parénquima pulmonar sin consolidaciones ni derrame pleural.</div>
    <div>IMPRESIÓN:</div>
    <div>Estudio dentro de límites normales.</div>
    <div>SALUDA ATENTAMENTE</div>
    <div>Dr. Radiólogo Prueba</div>
  </body></html>
`;

test("lib/mmrad validates URLs, RIS session state, exam rows (preferring Universitas), report parsing, and mistyped DV identity safety", () => {
  assert.equal(
    Mmrad.normalizeMmradUrl("window.open('/group/hhangaroa?id=1')"),
    "https://ris.mmrad.cl/group/hhangaroa?id=1"
  );
  assert.equal(Mmrad.normalizeMmradUrl("https://evil.example.com/informePDF"), null);
  assert.equal(Mmrad.normalizeMmradUrl("https://user:pass@ris.mmrad.cl/group/hhangaroa"), null);

  assert.equal(Mmrad.isLoggedInRisPage(SAMPLE_DASHBOARD_HTML), true);
  assert.equal(Mmrad.isLoggedInRisPage('<form><input name="_58_login"></form>'), false);
  assert.equal(
    Mmrad.extractSearchActionUrl(SAMPLE_DASHBOARD_HTML),
    "https://ris.mmrad.cl/group/hhangaroa?p_p_id=examenportlet_WAR_ris"
  );

  const rows = Mmrad.parseExamRowsFromHTML(SAMPLE_RESULTS_HTML);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].exam.mod, "CT");
  assert.equal(rows[0].exam.pdf_url, "https://ris.mmrad.cl/informePDF?id=9001");
  assert.equal(
    rows[0].exam.dicom_url,
    "https://ris.mmrad.cl/group/hhangaroa?_spage=/portlet_action/examen/abrirestudio&_idexamen=9001"
  );
  assert.equal(
    rows[0].exam.informe_html_url,
    "https://ris.mmrad.cl/ingrad-ris-informehtml/UtilServlet?a=1&id=9001"
  );

  const report = Mmrad.parseMMRADReportSections(SAMPLE_REPORT_HTML);
  assert.equal(report.title, "TOMOGRAFIA COMPUTADA DE TORAX");
  assert.equal(report.technique, "Adquisición helicoidal sin contraste EV.");
  assert.equal(report.findings, "Parénquima pulmonar sin consolidaciones ni derrame pleural.");
  assert.equal(report.impression, "Estudio dentro de límites normales.");
  assert.equal(report.impression.includes("Radiólogo"), false);

  const clip = Mmrad.buildMMRADReportClipboardText({
    examName: rows[0].exam.nombre_examen,
    examDate: rows[0].exam.fecha_examen,
    ...report,
  });
  assert.ok(clip.startsWith("TAC de Torax (02-12-2026)."));
  assert.ok(clip.includes("Hallazgos: Parénquima pulmonar"));
  assert.ok(clip.includes("Impresión: Estudio dentro de límites normales."));

  assert.equal(Mmrad.cleanRutForMmrad("12.345.678-5"), "12345678-5");
  assert.equal(Mmrad.otherRutVerifierVariants("12.345.678-5").length, 10);
  assert.equal(Mmrad.isSameRutWithOtherVerifier("12.345.678-5", "12345678-9"), true);
  assert.equal(Mmrad.samePersonName("Juan Carlos Pérez Gómez", "PEREZ GOMEZ JUAN"), true);
  assert.equal(Mmrad.samePersonName("Juan Carlos Pérez Gómez", "OTRA PERSONA DISTINTA"), false);
});

test("background handleMmradRequest enforces optional_host_permissions, searches exact + alt-DV sequentially, and fetches reports/PDFs", async () => {
  let permGranted = false;
  const fetchCalls = [];
  const fakeFetch = async (url, init) => {
    fetchCalls.push({ url: String(url), method: init?.method || "GET", body: init?.body || "" });
    const u = String(url);
    if (u === Mmrad.MMRAD_DASHBOARD_URL) {
      return { ok: true, status: 200, text: async () => SAMPLE_DASHBOARD_HTML };
    }
    if (u.includes("examenportlet")) {
      const bodyStr = String(init?.body || "");
      if (bodyStr.includes("12345678-5")) {
        return { ok: true, status: 200, text: async () => SAMPLE_RESULTS_HTML };
      }
      if (bodyStr.includes("12345678-9")) {
        return { ok: true, status: 200, text: async () => SAMPLE_ALT_DV_HTML };
      }
      return { ok: true, status: 200, text: async () => SAMPLE_DASHBOARD_HTML };
    }
    if (u.includes("UtilServlet?a=1")) {
      const latin1Bytes = Buffer.from(SAMPLE_REPORT_HTML, "latin1");
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () =>
          latin1Bytes.buffer.slice(latin1Bytes.byteOffset, latin1Bytes.byteOffset + latin1Bytes.byteLength),
      };
    }
    if (u.includes("informePDF")) {
      const pdfBytes = Buffer.from("%PDF-1.4\n%test");
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/pdf" },
        arrayBuffer: async () =>
          pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength),
      };
    }
    return { ok: false, status: 404, text: async () => "" };
  };

  const ctrl = createBackgroundController({
    contracts: Contracts,
    mmradApi: Mmrad,
    fetchImpl: fakeFetch,
    chromeApi: {
      permissions: { contains: async () => permGranted },
    },
  });

  // 1. Without optional permission -> MMRAD_PERMISSION_DENIED without calling fetch
  const denied = await ctrl.handleMmradRequest(Contracts.RUNTIME_EVENTS.MMRAD_SEARCH, {
    rut: "12.345.678-5",
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.MMRAD_PERMISSION_DENIED);
  assert.equal(fetchCalls.length, 0);

  // 2. With permission -> exact + sequential alt-DV merges matching patient only (rejects "OTRA PERSONA DISTINTA")
  permGranted = true;
  const searchRes = await ctrl.handleMmradRequest(Contracts.RUNTIME_EVENTS.MMRAD_SEARCH, {
    rut: "12.345.678-5",
    patientName: "Juan Carlos Pérez Gómez",
    includeAltDv: true,
  });
  assert.equal(searchRes.ok, true);
  assert.equal(searchRes.check_digit_search, "complete");
  assert.equal(searchRes.examenes.length, 2);
  assert.equal(searchRes.examenes[0].mod, "CT");
  assert.equal(searchRes.examenes[1].mod, "DX");
  assert.equal(searchRes.examenes[1].registered_patient_id, "12345678-9");

  // 3. Report fetch decodes Latin-1 structured report
  const repRes = await ctrl.handleMmradRequest(Contracts.RUNTIME_EVENTS.MMRAD_REPORT, {
    reportUrl: searchRes.examenes[0].informe_html_url,
  });
  assert.equal(repRes.ok, true);
  assert.equal(repRes.report.impression, "Estudio dentro de límites normales.");

  // 4. PDF fetch validates %PDF magic bytes and returns base64
  const pdfRes = await ctrl.handleMmradRequest(Contracts.RUNTIME_EVENTS.MMRAD_PDF, {
    pdfUrl: searchRes.examenes[0].pdf_url,
    fileName: "tac_torax.pdf",
  });
  assert.equal(pdfRes.ok, true);
  assert.equal(pdfRes.mimeType, "application/pdf");
  assert.ok(Buffer.from(pdfRes.base64, "base64").toString("utf8").startsWith("%PDF-1.4"));
});

test("ui/mmrad-modal handles permission -> login -> exams -> report copy -> PDF -> Universitas -> focus restore", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const openerBtn = createFakeElement("button");
    openerBtn.isConnected = true;
    openerBtn.focus = () => {
      env.fakeDoc.activeElement = openerBtn;
    };
    env.fakeDoc.activeElement = openerBtn;

    let granted = false;
    let loggedIn = false;
    const openedUrls = [];
    const openedPdfs = [];
    const copied = [];

    const sampleExam = {
      nombre_examen: "TOMOGRAFIA COMPUTADA DE TORAX",
      fecha_examen: "02/12/2026",
      mod: "CT",
      estado: "Informado",
      pdf_url: "https://ris.mmrad.cl/informePDF?id=9001",
      dicom_url:
        "https://ris.mmrad.cl/group/hhangaroa?_spage=/portlet_action/examen/abrirestudio&_idexamen=9001",
      informe_html_url: "https://ris.mmrad.cl/ingrad-ris-informehtml/UtilServlet?a=1&id=9001",
      report: null,
    };

    const modal = createMmradModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => granted,
      requestPermission: async () => {
        granted = true;
        return true;
      },
      searchExams: async () => {
        if (!loggedIn) {
          return { ok: false, code: Contracts.ERROR_CODES.MMRAD_NOT_LOGGED_IN, error: "Sin sesión" };
        }
        return { ok: true, rut: "12345678-5", examenes: [sampleExam] };
      },
      fetchReport: async () => ({
        ok: true,
        report: {
          title: "TOMOGRAFIA COMPUTADA DE TORAX",
          technique: "Sin contraste.",
          findings: "Pulmones despejados.",
          impression: "Normal.",
        },
      }),
      fetchPdf: async () => ({
        ok: true,
        base64: Buffer.from("%PDF-1.4").toString("base64"),
        fileName: "tac_torax.pdf",
      }),
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: (u) => openedUrls.push(u),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: () => {},
    });

    const att = { rutRaw: "12345678-5", patientName: "Juan Pérez Gómez" };
    await modal.open(att);
    assert.equal(modal.isOpen(), true);

    // 1. Permission gate shown -> grant permission -> lands on login gate
    const grantBtn = modalEl.querySelector('[data-mmrad-action="grant-permission"]');
    assert.ok(grantBtn);
    await grantBtn.click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-mmrad-state="login"]'));

    // 2. Open login -> retry -> renders study card
    modalEl.querySelector('[data-mmrad-action="open-login"]').click();
    assert.equal(openedUrls[0], Mmrad.MMRAD_HOME_URL);
    loggedIn = true;
    modalEl.querySelector('[data-mmrad-action="retry"]').click();
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(collectText(modalEl).includes("TOMOGRAFIA COMPUTADA DE TORAX"));

    // 3. Expand structured report and copy HHR note text
    modalEl.querySelector('[data-mmrad-exam-action="report"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(collectText(modalEl).includes("Pulmones despejados."));
    modalEl.querySelector('[data-mmrad-action="copy-report"]').click();
    assert.equal(copied.length, 1);
    assert.ok(copied[0].text.includes("Impresión: Normal."));

    // 4. Open PDF in pdfViewer and open Universitas in new tab
    modalEl.querySelector('[data-mmrad-exam-action="pdf"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(openedPdfs.length, 1);
    assert.equal(openedPdfs[0].fileName, "tac_torax.pdf");

    modalEl.querySelector('[data-mmrad-exam-action="dicom"]').click();
    assert.equal(openedUrls[1], sampleExam.dicom_url);

    // 5. Close restores opener focus cleanly
    modal.close();
    assert.equal(modal.isOpen(), false);
    assert.equal(env.fakeDoc.activeElement, openerBtn);
  } finally {
    env.restore();
  }
});
