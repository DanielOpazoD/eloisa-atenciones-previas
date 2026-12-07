import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import MmradClinical from "../lib/clinical/mmrad.js";
import {
  createMmradModal,
  getMmradModalityGroup,
  shouldShowMmradEstado,
} from "../ui/mmrad-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const MmradTransport = require("../lib/mmrad.js");
const Mmrad = { ...MmradTransport, ...MmradClinical };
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

test("lib/mmrad parses 2026 RIS HTML (/portlet_action/pdf/ver, a=1 vs a=3, multi-prestacion CT) and suppresses CR reports", async () => {
  const newSiteHtml = `
    <html><body>
      <table>
        <tr>
          <td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>
          <td></td>
          <td>11/10/2026 10:25</td>
          <td>12345678-5</td>
          <td>JUAN CARLOS PEREZ GOMEZ</td>
          <td>Examen</td>
          <td>CR</td>
          <td></td>
          <td>Por Informar</td>
          <td>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_idexamen=5001');void(0);">Visualizador Universitas</a>
            <a href="javascript:window.open('/ingrad-ris-informehtml/UtilServlet?a=2&amp;u=1&amp;idexamen=5001&amp;idprestacion=0');void(0);">Ver Examen(BETA)</a>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=3&amp;_1_WAR_ingradrisinformehtml_idexamen=5001&amp;_1_WAR_ingradrisinformehtml_idprestacion=0');void(0);">Visualizador DICOM HTML5</a>
            <a href="https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fexamen%2FlogExamenPDFdescargados">Quien Descargo Informe</a>
          </td>
        </tr>
        <tr>
          <td>0</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td>
          <td>22/07/2026 17:14</td>
          <td>22/07/2026 14:32</td>
          <td>12345678-5</td>
          <td>JUAN CARLOS PEREZ GOMEZ</td>
          <td>TC COLUMNA CERVICAL<br/>TC COLUMNA LUMBAR</td>
          <td>CT</td>
          <td>rad1</td>
          <td>Validado</td>
          <td>
            <a href="https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;p_p_state=exclusive&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fpdf%2Fver&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_id=7001&amp;idprestacion=161&amp;flagDescarga=1" target="_new">Descargar Informe TC COLUMNA CERVICAL</a>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;p_p_state=exclusive&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=1&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=161');void(0);">Ver Informe HTML5(BETA) TC COLUMNA CERVICAL</a>
            <a href="https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;p_p_state=exclusive&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fpdf%2Fver&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_id=7001&amp;idprestacion=162&amp;flagDescarga=1" target="_new">Descargar Informe TC COLUMNA LUMBAR</a>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;p_p_state=exclusive&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=1&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=162');void(0);">Ver Informe HTML5(BETA) TC COLUMNA LUMBAR</a>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio&amp;_2_WAR_ingradteleradexamenportlet_INSTANCE_Lm89_idexamen=7001');void(0);">Visualizador Universitas</a>
            <a href="javascript:window.open('https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=1_WAR_ingradrisinformehtml&amp;_1_WAR_ingradrisinformehtml__spage=%2Fportlet_action%2Fprint%2Fstring&amp;_1_WAR_ingradrisinformehtml_a=3&amp;_1_WAR_ingradrisinformehtml_idexamen=7001&amp;_1_WAR_ingradrisinformehtml_idprestacion=0');void(0);">Visualizador DICOM HTML5</a>
          </td>
        </tr>
      </table>
    </body></html>
  `;

  const rows = Mmrad.parseExamRowsFromHTML(newSiteHtml);
  assert.equal(rows.length, 2);

  // CR row NEVER exposes PDF or HTML report (even though a=2 & a=3 contain `informehtml`)
  const cr = rows[0].exam;
  assert.equal(cr.mod, "CR");
  assert.equal(Mmrad.isReportedCtModality(cr.mod, cr.nombre_examen), false);
  assert.equal(cr.pdf_url, null);
  assert.equal(cr.informe_html_url, null);
  assert.deepEqual(cr.informes, []);
  assert.ok(cr.dicom_url.includes("abrirestudio"));

  // Multi-prestacion CT row captures BOTH reports cleanly
  const ct = rows[1].exam;
  assert.equal(ct.mod, "CT");
  assert.equal(ct.nombre_examen, "TC COLUMNA CERVICAL · TC COLUMNA LUMBAR");
  assert.equal(ct.informes.length, 2);
  assert.equal(ct.informes[0].label, "TC COLUMNA CERVICAL");
  assert.equal(ct.informes[0].idprestacion, "161");
  assert.ok(ct.informes[0].pdf_url.includes("pdf%2Fver"));
  assert.ok(ct.informes[0].informe_html_url.includes("_a=1"));
  assert.equal(ct.informes[1].label, "TC COLUMNA LUMBAR");
  assert.equal(ct.informes[1].idprestacion, "162");
  assert.ok(ct.informes[1].pdf_url.includes("idprestacion=162"));
  assert.ok(ct.informes[1].informe_html_url.includes("idprestacion=162"));

  // fetchMmradReport decodes both UTF-8 (2026 RIS) and legacy Latin-1 reports without mojibake
  const utf8Html = `<html><body><div>TOMOGRAF&Iacute;A COMPUTADA DE COLUMNA LUMBAR</div><div>TÉCNICA:</div><div>Adquisición multicorte e imágenes óseas.</div><div>HALLAZGOS:</div><div>Canal raquídeo y forámenes dentro de límites normales.</div><div>IMPRESIÓN:</div><div>Rectificación leve.</div></body></html>`;
  const utf8Bytes = Buffer.from(utf8Html, "utf8");
  const utf8Rep = await Mmrad.fetchMmradReport({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/html; charset=UTF-8" },
      arrayBuffer: async () =>
        utf8Bytes.buffer.slice(utf8Bytes.byteOffset, utf8Bytes.byteOffset + utf8Bytes.byteLength),
    }),
    reportUrl: ct.informes[1].informe_html_url,
  });
  assert.equal(utf8Rep.ok, true);
  assert.equal(utf8Rep.report.title, "TOMOGRAFÍA COMPUTADA DE COLUMNA LUMBAR");
  assert.equal(utf8Rep.report.technique, "Adquisición multicorte e imágenes óseas.");
  assert.equal(utf8Rep.report.findings, "Canal raquídeo y forámenes dentro de límites normales.");
  assert.equal(utf8Rep.report.impression, "Rectificación leve.");

  // fetchMmradPdf decodes embedded Base64 PDF from new "Descargando PDF..." HTML wrapper
  const fakePdfRaw = Buffer.from("%PDF-1.4\n%MMRAD-NEW-WRAPPER\n%%EOF\n");
  const fakePdfB64 = fakePdfRaw.toString("base64");
  const wrapperHtml = `<!DOCTYPE html><html><head><title>Descargando PDF...</title></head><body><script type="text/javascript">/*<![CDATA[*/(function(){var c="${fakePdfB64}";var e="test.pdf";var h=atob(c);})();/*]]>*/</script></body></html>`;
  const wrapperBytes = Buffer.from(wrapperHtml, "utf8");
  const pdfRes = await Mmrad.fetchMmradPdf({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "text/html; charset=UTF-8" },
      arrayBuffer: async () =>
        wrapperBytes.buffer.slice(wrapperBytes.byteOffset, wrapperBytes.byteOffset + wrapperBytes.byteLength),
    }),
    pdfUrl: ct.informes[0].pdf_url,
    fileName: "tc_columna_cervical.pdf",
  });
  assert.equal(pdfRes.ok, true);
  assert.equal(pdfRes.mimeType, "application/pdf");
  assert.equal(pdfRes.size, fakePdfRaw.length);
  assert.equal(Buffer.from(pdfRes.base64, "base64").toString("utf8"), fakePdfRaw.toString("utf8"));

  // ui/mmrad-modal hides reports on CR, renders per-prestacion buttons on multi-CT, and filters Solo TAC
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const fetchedReportUrls = [];
    const fetchedPdfUrls = [];
    const modal = createMmradModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => true,
      requestPermission: async () => true,
      searchExams: async () => ({ ok: true, rut: "12345678-5", examenes: [cr, ct] }),
      fetchReport: async ({ reportUrl }) => {
        fetchedReportUrls.push(reportUrl);
        return {
          ok: true,
          report: { title: "TC COLUMNA LUMBAR", findings: "Sin fracturas.", impression: "Normal." },
        };
      },
      fetchPdf: async ({ pdfUrl, fileName }) => {
        fetchedPdfUrls.push(pdfUrl);
        return { ok: true, base64: fakePdfB64, fileName };
      },
      openPdfBytes: () => {},
      openExternalUrl: () => {},
      onCopy: () => {},
      showToast: () => {},
    });

    await modal.open({ rutRaw: "12345678-5", patientName: "Juan Pérez Gómez" });
    await new Promise((r) => setTimeout(r, 10));

    const cards = modalEl.querySelectorAll('[data-mmrad-exam="1"]');
    assert.equal(cards.length, 2);
    // Card 0 (CR): ONLY DICOM button, ZERO report/PDF buttons
    assert.equal(cards[0].querySelectorAll('[data-mmrad-exam-action="report"]').length, 0);
    assert.equal(cards[0].querySelectorAll('[data-mmrad-exam-action="pdf"]').length, 0);
    assert.equal(cards[0].querySelectorAll('[data-mmrad-exam-action="dicom"]').length, 1);

    // Card 1 (multi-CT): 2 report buttons + 2 PDF buttons + 1 Universitas button
    const ctReportBtns = cards[1].querySelectorAll('[data-mmrad-exam-action="report"]');
    const ctPdfBtns = cards[1].querySelectorAll('[data-mmrad-exam-action="pdf"]');
    assert.equal(ctReportBtns.length, 2);
    assert.equal(ctPdfBtns.length, 2);

    // Click 2nd CT report (Lumbar) and 2nd CT PDF
    ctReportBtns[1].click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(fetchedReportUrls[0].includes("idprestacion=162"));
    assert.ok(collectText(modalEl).includes("Sin fracturas."));

    ctPdfBtns[1].click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(fetchedPdfUrls[0].includes("idprestacion=162"));

    // CT tab filters cleanly to CT only (and suppresses "Por Informar" on CR)
    assert.equal(collectText(cards[0]).includes("Por Informar"), false, "CR must not show Por Informar");
    modalEl.querySelector('[data-mmrad-tab="CT"]').click();
    assert.equal(modalEl.querySelectorAll('[data-mmrad-exam="1"]').length, 1);
    assert.equal(modalEl.querySelectorAll('[data-mmrad-exam="1"]')[0].dataset.mmradGroup, "CT");

    // CR tab shows only CR without Por Informar badge
    modalEl.querySelector('[data-mmrad-tab="CR"]').click();
    const crOnlyCards = modalEl.querySelectorAll('[data-mmrad-exam="1"]');
    assert.equal(crOnlyCards.length, 1);
    assert.equal(crOnlyCards[0].dataset.mmradGroup, "CR");
    assert.equal(collectText(crOnlyCards[0]).includes("Por Informar"), false);
  } finally {
    env.restore();
  }
});

test("ui/mmrad-modal renders US/CR/CT tabs with counts and hides Por informar on CR and US while keeping it on CT", async () => {
  assert.equal(getMmradModalityGroup({ mod: "CT", nombre_examen: "TAC TORAX" }), "CT");
  assert.equal(getMmradModalityGroup({ mod: "CR", nombre_examen: "Examen" }), "CR");
  assert.equal(getMmradModalityGroup({ mod: "DX", nombre_examen: "RX TORAX" }), "CR");
  assert.equal(getMmradModalityGroup({ mod: "US", nombre_examen: "ECOGRAFIA ABDOMINAL" }), "US");
  assert.equal(getMmradModalityGroup({ mod: "MG", nombre_examen: "MAMOGRAFIA" }), "OTHER");

  assert.equal(shouldShowMmradEstado({ mod: "CR", estado: "Por Informar" }), false);
  assert.equal(shouldShowMmradEstado({ mod: "DX", estado: "Por informar" }), false);
  assert.equal(shouldShowMmradEstado({ mod: "US", estado: "Por Informar" }), false);
  assert.equal(shouldShowMmradEstado({ mod: "US", estado: "Pendiente" }), false);
  assert.equal(shouldShowMmradEstado({ mod: "CT", estado: "Por Informar" }), true);
  assert.equal(shouldShowMmradEstado({ mod: "CT", estado: "Validado" }), true);

  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const sampleStudies = [
      {
        nombre_examen: "TC TORAX SIN CONTRASTE",
        fecha_examen: "05/12/2026",
        mod: "CT",
        estado: "Por Informar",
        dicom_url: "https://ris.mmrad.cl/group/hhangaroa?abrirestudio=1",
        informes: [],
      },
      {
        nombre_examen: "RADIOGRAFIA DE TORAX",
        fecha_examen: "04/12/2026",
        mod: "CR",
        estado: "Por Informar",
        dicom_url: "https://ris.mmrad.cl/group/hhangaroa?abrirestudio=2",
        informes: [],
      },
      {
        nombre_examen: "ECOGRAFIA ABDOMINAL",
        fecha_examen: "03/12/2026",
        mod: "US",
        estado: "Por Informar",
        dicom_url: "https://ris.mmrad.cl/group/hhangaroa?abrirestudio=3",
        informes: [],
      },
      {
        nombre_examen: "MAMOGRAFIA BILATERAL",
        fecha_examen: "01/12/2026",
        mod: "MG",
        estado: "Informado",
        dicom_url: "https://ris.mmrad.cl/group/hhangaroa?abrirestudio=4",
        informes: [],
      },
    ];

    const modal = createMmradModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => true,
      requestPermission: async () => true,
      searchExams: async () => ({ ok: true, rut: "12345678-5", examenes: sampleStudies }),
      fetchReport: async () => ({ ok: true, report: null }),
      fetchPdf: async () => ({ ok: false }),
      openPdfBytes: () => {},
      openExternalUrl: () => {},
      onCopy: () => {},
      showToast: () => {},
    });

    await modal.open({ rutRaw: "12345678-5", patientName: "Juan Pérez Gómez" });
    await new Promise((r) => setTimeout(r, 10));

    // All 5 tabs appear when OTHER (MG) exists: Todos, CT, CR, US, Otros
    const tabs = modalEl.querySelectorAll('[role="tab"]').map((t) => t.dataset.mmradTab);
    assert.deepEqual(tabs, ["ALL", "CT", "CR", "US", "OTHER"]);

    // US tab shows only US and NEVER shows Por Informar
    modalEl.querySelector('[data-mmrad-tab="US"]').click();
    const usCards = modalEl.querySelectorAll('[data-mmrad-exam="1"]');
    assert.equal(usCards.length, 1);
    assert.ok(collectText(usCards[0]).includes("ECOGRAFIA ABDOMINAL"));
    assert.equal(collectText(usCards[0]).includes("Por Informar"), false);

    // CR tab shows only CR and NEVER shows Por Informar
    modalEl.querySelector('[data-mmrad-tab="CR"]').click();
    const crCards = modalEl.querySelectorAll('[data-mmrad-exam="1"]');
    assert.equal(crCards.length, 1);
    assert.ok(collectText(crCards[0]).includes("RADIOGRAFIA DE TORAX"));
    assert.equal(collectText(crCards[0]).includes("Por Informar"), false);

    // CT tab DOES preserve Por Informar (CT reports really are pending!)
    modalEl.querySelector('[data-mmrad-tab="CT"]').click();
    const ctCards = modalEl.querySelectorAll('[data-mmrad-exam="1"]');
    assert.equal(ctCards.length, 1);
    assert.ok(collectText(ctCards[0]).includes("Por Informar"));

    modal.close();
  } finally {
    env.restore();
  }
});

test("background.js and sidepanel.html load lib/mmrad-parser.js strictly before lib/mmrad.js", () => {
  const bg = fs.readFileSync(new URL("../background.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../sidepanel.html", import.meta.url), "utf8");
  const bgParserIdx = bg.indexOf('"lib/mmrad-parser.js"');
  const bgMmradIdx = bg.indexOf('"lib/mmrad.js"');
  assert.ok(bgParserIdx > 0 && bgMmradIdx > bgParserIdx, "background.js must importScripts mmrad-parser.js before mmrad.js");
  const htmlParserIdx = html.indexOf('src="lib/mmrad-parser.js"');
  const htmlMmradIdx = html.indexOf('src="lib/mmrad.js"');
  assert.ok(htmlParserIdx > 0 && htmlMmradIdx > htmlParserIdx, "sidepanel.html must load mmrad-parser.js before mmrad.js");
});
