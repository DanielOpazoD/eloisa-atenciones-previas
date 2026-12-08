import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import SyslabClinical from "../lib/clinical/syslab.js";
import { createSyslabModal, SYSLAB_CONFIG_META_KEY, SYSLAB_TOKEN_KEY } from "../ui/syslab-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const SyslabTransport = require("../lib/syslab.js");
const Syslab = { ...SyslabTransport, ...SyslabClinical };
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

  // Conservative clinical range checks (including Chilean thousands separator 1.720 U/L)
  assert.equal(Syslab.evaluateFindingRange("13.4", "12.0 - 16.0"), "normal");
  assert.equal(Syslab.evaluateFindingRange("10,2", "12,0 - 16,0"), "low");
  assert.equal(Syslab.evaluateFindingRange("1.45", "0.60 - 1.10"), "high");
  assert.equal(Syslab.evaluateFindingRange("1.720", "10 - 71", false, "U/L"), "high");
  assert.equal(Syslab.evaluateFindingRange("8.2", "< 5.0"), "high");
  assert.equal(Syslab.evaluateFindingRange("3.1", "< 5.0"), "normal");
  assert.equal(Syslab.evaluateFindingRange("42", ">= 60"), "low");
  assert.equal(Syslab.evaluateFindingRange("Negativo", "Negativo", true), "qualitative");
  assert.equal(Syslab.evaluateFindingRange("14.0", "Hombre: 13-17 / Mujer: 12-16"), "unknown");

  // HHR SYSLAB normalization, validationSignature parsing, exam chips & specimen separation
  assert.equal(Syslab.normalizeSyslabUnit("o/o"), "%");
  assert.equal(Syslab.normalizeSyslabUnit("mg/lt"), "mg/L");
  assert.equal(Syslab.normalizeSyslabUnit("1O^3/ul"), "10^3/ul");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Sodio ( Na )"), "Sodio");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Triglic#ridos"), "Triglicéridos");
  assert.equal(Syslab.normalizeSyslabAnalysisName("LDL Colesterol"), "LDL");
  assert.equal(Syslab.normalizeSyslabAnalysisName("HDL Colesterol"), "HDL");
  assert.equal(Syslab.normalizeSyslabAnalysisName("V.H.S"), "VHS");
  assert.equal(Syslab.normalizeSyslabAnalysisName("T. Protrombina %"), "Protrombina");
  assert.equal(Syslab.normalizeSyslabAnalysisName("PCR SARS-CoV-19", "SARS COV-2"), "PCR SARS-CoV-19");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Relacion Albuminuria/Creatininuria", "ALBUMINURIA / CREATININURIA"), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Relacion Albumina/Creatininuri", "QUIMICA/ORINA"), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Relaci\u00a2n Albumina/Creatininuria", "QUIMICA/ORINA"), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("RELAC. ALBUMINA/CREATINURIA", "GENERAL"), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Relacion Albumina/Creatininuri : 238,9", "GENERAL"), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("", "RELAC. ALBUMINA/CREATINURIA= RAC."), "RAC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Relacion Proteinuria/Creatininuria", "PROTEINURIA / CREATININURIA"), "RPC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Rel. Proteinuria/Creatininuria = RPC", "QUIMICA/ORINA"), "RPC");
  assert.equal(Syslab.normalizeSyslabAnalysisName("Creatininuria", "RELAC. ALBUMINA/CREATINURIA"), "Creatininuria");
  assert.equal(Syslab.formatSyslabExamChip("HEMOGRAMA #NUEVO."), "Hemograma");
  assert.equal(Syslab.formatSyslabExamChip("PROTEINA C REACTIVA."), "PCR");
  assert.equal(Syslab.formatSyslabExamChip("UREMIA - BUN."), "BUN");
  assert.equal(Syslab.formatSyslabExamChip("CREA + VFG MDRD MUJER."), "Creat + VFG");
  assert.equal(Syslab.formatSyslabExamChip("Relac. Albumina/creatinuria"), "RAC");
  assert.equal(Syslab.formatSyslabExamChip("REL. PROTEINURIA/CREATININURIA = RPC"), "RPC");
  assert.equal(Syslab.formatSyslabExamChip("VHS # 2"), "VHS");
  assert.equal(Syslab.formatSyslabExamChip("CK-TOTAL"), "CK Total");
  assert.equal(Syslab.formatSyslabOrigin("HOSPITALIZADO"), "Hosp");
  assert.equal(Syslab.formatSyslabOrigin("URGENCIA"), "Urg");

  const sig = Syslab.parseValidationSignature("HEMOGRAMA #NUEVO.(V)|VIH AG-AC.(P)|VIRUS HEPATITIS B.(P)");
  assert.equal(sig.validatedCount, 1);
  assert.equal(sig.pendingCount, 2);
  assert.deepEqual(sig.pendingExams, ["VIH", "VHB"]);

  // Ultra-compact clinical paragraph matching HHR evolution style (units kept on PCR, Troponina US, RAC/RPC)
  const fullOrder = { id: "ord-full", link: "opaque-full", date: "04/11/2026", time: "07:26", origin: "HOSPITALIZADO" };
  const fullDetail = {
    url: "opaque-full",
    findings: [
      { section: "HEMOGRAMA", analysis: "Hematocrito", result: "44,0", unit: "o/o", refValue: "37 - 47" },
      { section: "HEMOGRAMA", analysis: "Hemoglobina", result: "13,0", unit: "g/dL", refValue: "12,0 - 16,0" },
      { section: "HEMOGRAMA", analysis: "Vol. Corp. Medio VCM", result: "70,0", unit: "fl", refValue: "80 - 100" },
      { section: "HEMOGRAMA", analysis: "Recuento Leucocitos", result: "8,9", unit: "1O^3/ul", refValue: "4,0 - 11,0" },
      { section: "FORMULA", analysis: "Segmentados", result: "70,0", unit: "o/o", refValue: "50 - 70" },
      { section: "FORMULA", analysis: "Linfocitos", result: "20,0", unit: "o/o", refValue: "20 - 40" },
      { section: "HEMOGRAMA", analysis: "Recuento de Plaquetas", result: "261", unit: "1O^3/ul", refValue: "150 - 450" },
      { section: "HEMOGRAMA", analysis: "V.H.S", result: "40", unit: "mm/h", refValue: "< 10" },
      { section: "COAGULACION", analysis: "T. Protrombina %", result: "100,0", unit: "o/o", refValue: "70,0 - 100,0" },
      { section: "HEMOGRAMA", analysis: "RDW", result: "13,3", unit: "o/o", refValue: "11,5 - 14,5" },
      { section: "PERFIL HEPATICO", analysis: "Raz#n A/G", result: "0,90", unit: "", refValue: "" },
      { section: "HBA1C", analysis: "CONTROL BUENO", result: "6,5 -", unit: "", refValue: "8,0 %" },
      { section: "UREMIA-BUN", analysis: "Nitrogeno Ureico", result: "30", unit: "mg/dL", refValue: "7 - 20" },
      { section: "UREMIA-BUN", analysis: "Uremia", result: "64", unit: "mg/dL", refValue: "15 - 45" },
      { section: "CREA + VFG", analysis: "Creatinina", result: "1,2", unit: "mg/dL", refValue: "0,60 - 1,10" },
      { section: "CREATININA", analysis: "Creatinina", result: "1,2", unit: "mg/dL", refValue: "0,60 - 1,10" },
      { section: "ELP", analysis: "Potasio ( K )", result: "4,0", unit: "mmol/L", refValue: "3,5 - 5,1" },
      { section: "ELP", analysis: "Sodio ( Na )", result: "140", unit: "mmol/L", refValue: "136 - 145" },
      { section: "ELP", analysis: "Cloro ( Cl )", result: "108", unit: "mmol/L", refValue: "98 - 107" },
      { section: "PERFIL LIPIDICO", analysis: "Colesterol Total", result: "198", unit: "mg/dL", refValue: "< 200" },
      { section: "PERFIL LIPIDICO", analysis: "LDL Colesterol", result: "80", unit: "mg/dL", refValue: "< 100" },
      { section: "PERFIL LIPIDICO", analysis: "HDL Colesterol", result: "70", unit: "mg/dL", refValue: "> 40" },
      { section: "HEMOGLOBINA GLICOSILADA #2", analysis: "Hemoglobina Glicosilada", result: "6,4", unit: "o/o", refValue: "4,0 - 6,0" },
      { section: "ALBUMINURIA / CREATININURIA", analysis: "Relacion Albumina/Creatininuri", result: "300", unit: "mg/g", refValue: "< 30" },
      { section: "ALBUMINURIA / CREATININURIA", analysis: "Creatininuria", result: "42,5", unit: "mg/dL", refValue: "70,0 - 140,0" },
      { section: "ALBUMINURIA / CREATININURIA", analysis: "Microalbuminuria", result: "221", unit: "mg/L", refValue: "< 250" },
      { section: "PROTEINURIA / CREATININURIA", analysis: "Rel. Proteinuria/Creatininuria = RPC", result: "40", unit: "mg/g", refValue: "< 150" },
      { section: "QUIMICA/ORINA", analysis: "Proteinuria", result: "126", unit: "mg/L", refValue: "10 - 140" },
      { section: "TIROIDES", analysis: "TSH", result: "5,0", unit: "uUI/mL", refValue: "0,27 - 4,20" },
      { section: "TIROIDES", analysis: "T4 Libre", result: "1,2", unit: "ng/dL", refValue: "0,93 - 1,70" },
      { section: "PCR", analysis: "Proteina C Reactiva", result: "50", unit: "mg/lt", refValue: "< 5,0" },
      { section: "CARDIACO", analysis: "Troponina I", result: "14,2", unit: "ng/L", refValue: "< 14" },
      { section: "SEDIMENTO URINARIO", analysis: "Leucocitos", result: "2", unit: "x campo", refValue: "0 - 5" },
    ],
  };

  // Deduplication removes duplicate Creatinina, drops CONTROL BUENO legend, suppresses Uremia + standalone Creatininuria/Microalbuminuria/spot Proteinuria
  const prepared = Syslab.prepareOrderFindings(fullDetail.findings);
  assert.equal(prepared.filter((f) => f.canonicalAnalysis === "Creatinina").length, 1);
  assert.equal(prepared.some((f) => f.canonicalAnalysis === "CONTROL BUENO"), false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "RDW").essential, false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Razón A/G").essential, false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Uremia").suppressed, true);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Uremia").essential, false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Creatininuria").suppressed, true);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Creatininuria").essential, false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Microalbuminuria").suppressed, true);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "Proteinuria").suppressed, true);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "RAC").suppressed, false);
  assert.equal(prepared.find((f) => f.canonicalAnalysis === "RPC").suppressed, false);

  // Even standalone Creatininuria-only / Uremia-only orders never report Uremia or Creatininuria in summaries
  const suppressedOnlyText = Syslab.buildSyslabUltraCompactText(fullOrder, {
    url: "x",
    findings: [
      { section: "GENERAL", analysis: "ORINA FISICO-QUIMICO", result: "", unit: "", refValue: "" },
      { section: "UREMIA-BUN", analysis: "Uremia", result: "90", unit: "mg/dL", refValue: "15 - 45" },
      { section: "QUIMICA/ORINA", analysis: "Creatininuria", result: "40", unit: "mg/dL", refValue: "70 - 140" },
    ],
  });
  assert.equal(suppressedOnlyText, null);

  // Empty-result header rows are dropped and qualitative dipstick Leucocitos stays non-blood
  const dipstickPrepared = Syslab.prepareOrderFindings([
    { section: "GENERAL", analysis: "ORINA FISICO-QUIMICO", result: "", unit: "", refValue: "" },
    { section: "GENERAL", analysis: "Leucocitos", result: "Negativo", unit: "", refValue: "", qualitative: true },
  ]);
  assert.equal(dipstickPrepared.length, 1);
  assert.equal(dipstickPrepared[0].canonicalAnalysis, "Leucocitos");

  const ultra = Syslab.buildSyslabUltraCompactText(fullOrder, fullDetail);
  assert.ok(ultra.startsWith("Lab HHR (04-11-2026): "));
  assert.ok(ultra.includes("HTO 44% Hb 13 VCM 70 RGB 8900 PMN 70% Linf 1780 Plaquetas 261.000"));
  assert.ok(ultra.includes("VHS 40"));
  assert.ok(ultra.includes("TP 100%"));
  assert.ok(ultra.includes("BUN 30"));
  assert.equal(ultra.includes("Uremia"), false, "Should omit redundant Uremia when BUN is present");
  assert.ok(ultra.includes("Creat 1.2"));
  assert.ok(ultra.includes("K 4"));
  assert.ok(ultra.includes("Na 140"));
  assert.ok(ultra.includes("Cl 108"));
  assert.ok(ultra.includes("Col total 198"));
  assert.ok(ultra.includes("LDL 80"));
  assert.ok(ultra.includes("HDL 70"));
  assert.ok(ultra.includes("Hb glic 6.4%"));
  assert.ok(ultra.includes("RAC 300 mg/g"));
  assert.ok(ultra.includes("RPC 40 mg/g"));
  assert.ok(ultra.includes("TSH 5"));
  assert.ok(ultra.includes("T4L 1.2"));
  assert.ok(ultra.includes("PCR 50 mg/L"));
  assert.ok(ultra.includes("Troponina US 14.2 ng/L"));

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
      { section: "CREA + VFG", analysis: "Creatinina", result: "0.94", unit: "mg/dL", refValue: "0.60 - 1.10" },
    ],
  };

  const singleClip = Syslab.buildSyslabOrderClipboardText(order1, detail1);
  assert.ok(singleClip.includes("Laboratorio SYSLAB (01/12/2026 08:30 · Urgencia):"));
  assert.ok(singleClip.includes("Creatinina: 1.45 mg/dL [↑] (Ref: 0.60 - 1.10)"));

  // Comparison orders chronologically oldest -> newest and deduplicates Creatinina across sections
  const cmp = Syslab.buildSyslabComparisonModel([order2, order1], new Map([["opaque-1", detail1], ["opaque-2", detail2]]));
  assert.equal(cmp.columns.length, 2);
  assert.equal(cmp.columns[0].key, "opaque-1");
  assert.equal(cmp.columns[1].key, "opaque-2");
  assert.equal(cmp.rows.filter((r) => r.analysis === "Creatinina").length, 1);
  const cmpClip = Syslab.buildSyslabComparisonClipboardText(cmp);
  assert.ok(cmpClip.includes("Creatinina: 1.45↑ -> 0.94 mg/dL"));

  // Multi-order paragraphs formatted as newest-first `Lab HHR (DD-MM-YYYY): ...` blocks separated by blank line
  const multiParagraphs = Syslab.buildSyslabMultiOrderUltraCompactText(
    [order1, order2],
    new Map([["opaque-1", detail1], ["opaque-2", detail2]])
  );
  assert.ok(multiParagraphs.startsWith("Lab HHR (03-12-2026): Creat 0.94\n\nLab HHR (01-12-2026): Creat 1.45"));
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
    const sentToAnamnesis = [];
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
      onSendToAnamnesisEditor: (attObj, text, label) => sentToAnamnesis.push({ id: attObj.id, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: (msg) => toasts.push(msg),
    });

    const session = { loggedIn: true, fnpId: 42, nodeId: 5576, doctorName: "Dr. Prueba" };
    const att = clinical.normalizeAttention({
      Id: 500,
      RutPaciente: "152345678",
      NombreCompleto: "María José Pérez Gómez",
      Fecha: "20261204 090000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });

    // 1. Opens with no token -> shows Config drawer
    await modal.open(att, session);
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

    // 2b. 1-click quick-copy ⚡ copies ultra-compact paragraph without even expanding the order
    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[0].click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(copied.length, 1);
    assert.ok(copied[0].text.includes("Hb 13.2") && copied[0].text.includes("Creat 0.94"));

    // 3. Expand first order -> renders ultra-compact box with table collapsed by default, then toggles table open
    const detailBtns = modalEl.querySelectorAll('[data-syslab-order-action="details"]');
    detailBtns[0].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(modalEl.querySelector('[data-syslab-compact-box="1"]'));
    assert.equal(modalEl.querySelector('[data-syslab-table="1"]'), null, "Table must be collapsed by default");
    modalEl.querySelector('[data-syslab-action="toggle-table"]').click();
    assert.ok(modalEl.querySelector('[data-syslab-table="1"]'), "Toggle button must expand results table");
    assert.ok(collectText(modalEl).includes("0.94 mg/dL"));
    modalEl.querySelector('[data-syslab-action="copy-compact"]').click();
    assert.equal(copied.length, 2);
    modalEl.querySelector('[data-syslab-action="send-anamnesis"]').click();
    assert.equal(sentToAnamnesis.length, 1);
    assert.ok(sentToAnamnesis[0].text.includes("Creat 0.94"));
    modalEl.querySelector('[data-syslab-action="copy-order"]').click();
    assert.equal(copied.length, 3);
    assert.ok(copied[2].text.includes("Creatinina: 0.94 mg/dL"));

    // 4. Expand pending validation order -> displays pending notice
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[2].click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(modalEl.querySelector('[data-syslab-state="pending-validation"]'));

    // 5. Select 2 orders -> copy multi-order Lab HHR paragraphs directly + open comparison
    const checkboxes = modalEl.querySelectorAll(".syslab-check");
    checkboxes[0].dispatch("change");
    modalEl.querySelectorAll(".syslab-check")[1].dispatch("change");
    const multiCopyBtn = modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]');
    assert.ok(multiCopyBtn);
    multiCopyBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(copied.length, 4);
    assert.ok(
      copied[3].text.includes("Lab HHR (03-12-2026):") &&
        copied[3].text.includes("\n\nLab HHR (01-12-2026):")
    );

    const cmpBtn = modalEl.querySelector('[data-syslab-action="compare"]');
    assert.ok(cmpBtn);
    cmpBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(modalEl.querySelector('[data-syslab-compare="1"]'));
    modalEl.querySelector('[data-syslab-action="copy-compare"]').click();
    assert.equal(copied.length, 5);
    assert.ok(copied[4].text.includes("Creatinina: 1.45↑ -> 0.94 mg/dL"));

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

test("lib/syslab transport handles config validation, HTTP 503/500, malformed JSON, timeouts, batch errors, and PDF guards", async () => {
  // Base URL, origin pattern, RUT & orderKey edge cases
  assert.equal(Syslab.normalizeSyslabBaseUrl(""), null);
  assert.equal(Syslab.normalizeSyslabBaseUrl("not a url"), null);
  assert.equal(
    Syslab.normalizeSyslabBaseUrl("https://bridge.example.org/syslab/"),
    "https://bridge.example.org/syslab"
  );
  assert.equal(Syslab.getSyslabOriginPattern("http://insecure.example.org"), null);
  assert.equal(Syslab.validateSyslabToken("").ok, false);
  assert.equal(Syslab.extractRutBodyForSyslab(""), "");
  assert.equal(Syslab.extractRutBodyForSyslab("abc"), "");
  assert.equal(Syslab.normalizeSyslabRutBody(""), "");
  assert.equal(Syslab.normalizeSyslabRutBody("1234-5"), "");
  assert.equal(Syslab.normalizeSyslabRutBody("1234K"), "");
  assert.equal(Syslab.orderKey({ id: "ord-fallback" }), "ord-fallback");

  // Preflight validation via shared validateTransportArgs
  const noFetch = await Syslab.checkSyslabHealth({ fetchImpl: null, token: TEST_TOKEN });
  assert.equal(noFetch.ok, false);
  assert.equal(noFetch.code, "SYSLAB_ERROR");

  const badUrl = await Syslab.searchSyslabExams({
    fetchImpl: async () => makeJsonResponse(200, {}),
    baseUrl: "http://evil.example.com",
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(badUrl.ok, false);
  assert.equal(badUrl.code, "SYSLAB_INVALID_CONFIG");

  const badTok = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(200, {}),
    token: "short",
    links: ["tok_1"],
  });
  assert.equal(badTok.ok, false);
  assert.equal(badTok.code, "SYSLAB_INVALID_CONFIG");

  // Health: 503, 500, malformed JSON, empty body (connected: false), AbortError, network throw
  const h503 = await Syslab.checkSyslabHealth({
    fetchImpl: async () => makeJsonResponse(503, { error: `Down ${TEST_TOKEN}` }),
    token: TEST_TOKEN,
  });
  assert.equal(h503.ok, false);
  assert.equal(h503.connected, false);
  assert.equal(h503.error.includes(TEST_TOKEN), false);

  const h500 = await Syslab.checkSyslabHealth({
    fetchImpl: async () => makeJsonResponse(500, {}),
    token: TEST_TOKEN,
  });
  assert.equal(h500.ok, false);
  assert.equal(h500.status, 500);

  const hBadJson = await Syslab.checkSyslabHealth({
    fetchImpl: async () => makeJsonResponse(200, "{not-json"),
    token: TEST_TOKEN,
  });
  assert.equal(hBadJson.ok, false);
  assert.match(hBadJson.error, /JSON inválida/);

  const hDisconnected = await Syslab.checkSyslabHealth({
    fetchImpl: async () => makeJsonResponse(200, ""),
    token: TEST_TOKEN,
  });
  assert.equal(hDisconnected.ok, false);
  assert.equal(hDisconnected.connected, false);

  const abortErr = Object.assign(new Error("aborted"), { name: "AbortError" });
  const hAbort = await Syslab.checkSyslabHealth({
    fetchImpl: async () => {
      throw abortErr;
    },
    token: TEST_TOKEN,
  });
  assert.equal(hAbort.ok, false);
  assert.match(hAbort.error, /Tiempo de espera agotado/);

  const hNet = await Syslab.checkSyslabHealth({
    fetchImpl: async () => {
      throw new Error(`ECONNREFUSED ${TEST_TOKEN}`);
    },
    token: TEST_TOKEN,
  });
  assert.equal(hNet.ok, false);
  assert.equal(hNet.error.includes(TEST_TOKEN), false);

  // Search: invalid RUT, HTML interstitial, success: false, AbortError, network throw, bad orders filtered
  const sBadRut = await Syslab.searchSyslabExams({
    fetchImpl: async () => makeJsonResponse(200, {}),
    token: TEST_TOKEN,
    rut: "123",
  });
  assert.equal(sBadRut.ok, false);

  const sHtml = await Syslab.searchSyslabExams({
    fetchImpl: async () => makeJsonResponse(200, "<html>ngrok</html>", "text/html"),
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(sHtml.ok, false);
  assert.match(sHtml.error, /HTML/);

  const sFail = await Syslab.searchSyslabExams({
    fetchImpl: async () => makeJsonResponse(200, { success: false, error: "Sin acceso" }),
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(sFail.ok, false);
  assert.match(sFail.error, /Sin acceso/);

  const sFiltered = await Syslab.searchSyslabExams({
    fetchImpl: async () =>
      makeJsonResponse(200, { success: true, data: [null, {}, { id: "o1", link: "l1", exams: null }] }),
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(sFiltered.ok, true);
  assert.equal(sFiltered.data.length, 1);

  const sAbort = await Syslab.searchSyslabExams({
    fetchImpl: async () => {
      throw abortErr;
    },
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(sAbort.ok, false);
  assert.match(sAbort.error, /tardó demasiado/);

  const sNet = await Syslab.searchSyslabExams({
    fetchImpl: async () => {
      throw new Error("socket reset");
    },
    token: TEST_TOKEN,
    rut: "15234567",
  });
  assert.equal(sNet.ok, false);

  // Details: empty links, HTML, 410 expired, 500, success: false, duplicate URL, item.error, AbortError, throw
  const dEmpty = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(200, {}),
    token: TEST_TOKEN,
    links: ["", "  "],
  });
  assert.equal(dEmpty.ok, false);

  const dHtml = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(200, "<!doctype html><body>err</body>", "text/html"),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dHtml.ok, false);

  const d410 = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(410, {}),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(d410.ok, false);
  assert.equal(d410.status, 410);

  const d500 = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(500, { error: "Bridge 500" }),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(d500.ok, false);
  assert.equal(d500.status, 500);

  const dSuccessFalse = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => makeJsonResponse(200, { success: false }),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dSuccessFalse.ok, false);

  const dDup = await Syslab.fetchSyslabDetails({
    fetchImpl: async () =>
      makeJsonResponse(200, {
        success: true,
        data: [
          { url: "tok_1", findings: [] },
          { url: "tok_1", findings: [] },
        ],
      }),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dDup.ok, false);
  assert.match(dDup.error, /inconsistente/);

  const dItemErr = await Syslab.fetchSyslabDetails({
    fetchImpl: async () =>
      makeJsonResponse(200, {
        success: true,
        data: [null, { url: "tok_1", error: "PDF corrupto en laboratorio" }],
      }),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dItemErr.ok, false);
  assert.match(dItemErr.error, /PDF corrupto/);

  const dNorm = await Syslab.fetchSyslabDetails({
    fetchImpl: async () =>
      makeJsonResponse(200, {
        success: true,
        data: [
          {
            url: "tok_1",
            findings: [
              null,
              { analysis: "", result: "" },
              { analysis: "VDRL", result: "No reactivo", qualitative: true },
            ],
          },
        ],
      }),
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dNorm.ok, true);
  assert.equal(dNorm.data[0].findings.length, 1);
  assert.equal(dNorm.data[0].findings[0].qualitative, true);

  const dAbort = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => {
      throw abortErr;
    },
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dAbort.ok, false);

  const dNet = await Syslab.fetchSyslabDetails({
    fetchImpl: async () => {
      throw new Error("net fail");
    },
    token: TEST_TOKEN,
    links: ["tok_1"],
  });
  assert.equal(dNet.ok, false);

  // PDF: empty link, 500, header > 4MiB, body > 4MiB, empty body, non-PDF bytes, AbortError, network throw
  const pEmptyLink = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => makePdfResponse(new Uint8Array([0x25, 0x50, 0x44, 0x46])),
    token: TEST_TOKEN,
    link: "  ",
  });
  assert.equal(pEmptyLink.ok, false);

  const p500 = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => makeJsonResponse(500, { error: "PDF error" }),
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(p500.ok, false);
  assert.equal(p500.status, 500);

  const pHeaderTooBig = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map([
        ["content-type", "application/pdf"],
        ["content-length", String(Syslab.SYSLAB_MAX_PDF_BYTES + 1)],
      ]),
      arrayBuffer: async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]).buffer,
    }),
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pHeaderTooBig.ok, false);
  assert.match(pHeaderTooBig.error, /4 MiB/);

  const pBodyTooBig = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: new Map([["content-type", "application/pdf"]]),
      arrayBuffer: async () => new Uint8Array(Syslab.SYSLAB_MAX_PDF_BYTES + 1).buffer,
    }),
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pBodyTooBig.ok, false);
  assert.match(pBodyTooBig.error, /4 MiB/);

  const pZero = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => makePdfResponse(new Uint8Array([])),
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pZero.ok, false);
  assert.match(pZero.error, /vacío/);

  const pNotPdf = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => makePdfResponse(new TextEncoder().encode("plain text"), 200, "text/plain"),
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pNotPdf.ok, false);
  assert.match(pNotPdf.error, /PDF válido/);

  const pAbort = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => {
      throw abortErr;
    },
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pAbort.ok, false);

  const pNet = await Syslab.fetchSyslabPdf({
    fetchImpl: async () => {
      throw new Error(`pdf fail ${TEST_TOKEN}`);
    },
    token: TEST_TOKEN,
    link: "tok_1",
  });
  assert.equal(pNet.ok, false);
  assert.equal(pNet.error.includes(TEST_TOKEN), false);
});

test("ui/syslab-modal handles invalid RUT, config drawer (/health ok/error, restoreDefaultUrl, local storage, clearToken), permission gate, and search errors/cache", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const localStore = new Map();
    const sessionStore = new Map();
    let permGranted = false;
    let reqGrantResult = false;
    let healthMode = "error";
    let searchMode = "perm-denied";
    let searchCalls = 0;
    let healthCalls = 0;
    const toasts = [];

    const modal = createSyslabModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => permGranted,
      requestPermission: async () => {
        if (reqGrantResult) permGranted = true;
        return reqGrantResult;
      },
      checkHealth: async () => {
        healthCalls += 1;
        if (healthMode === "error") return { ok: false, error: "Bridge offline" };
        return { ok: true, connected: true, service: "syslab-bridge", version: "2.1.0" };
      },
      searchExams: async ({ rut }) => {
        searchCalls += 1;
        if (searchMode === "perm-denied") {
          return { ok: false, code: Contracts.ERROR_CODES.SYSLAB_PERMISSION_DENIED };
        }
        if (searchMode === "auth-error") {
          return { ok: false, code: Contracts.ERROR_CODES.SYSLAB_AUTH_ERROR, error: "Token rechazado" };
        }
        if (searchMode === "api-error") {
          return { ok: false, error: "Timeout SYSLAB" };
        }
        return {
          ok: true,
          rut,
          data: [
            {
              id: "ord-1",
              link: "opaque_1",
              date: "04/12/2026",
              time: "08:30",
              origin: "Urgencia",
              exams: ["Creatinina"],
            },
          ],
        };
      },
      fetchDetails: async () => ({ ok: true, data: [], omittedUrls: [] }),
      fetchPdf: async () => ({ ok: false }),
      loadStoredValue: async (k) => localStore.get(k),
      saveStoredValue: (k, v) => localStore.set(k, v),
      removeStoredValue: async (k) => localStore.delete(k),
      loadSessionValue: async (k) => sessionStore.get(k),
      saveSessionValue: async (k, v) => {
        sessionStore.set(k, v);
        return true;
      },
      removeSessionValue: async (k) => sessionStore.delete(k),
      openPdfBytes: () => {},
      onCopy: () => {},
      showToast: (msg) => toasts.push(msg),
    });

    // No-op guards and getExportConfig before opening
    await modal.open(null);
    assert.equal(modal.isOpen(), false);
    modal.close();
    const initialCfg = await modal.getExportConfig();
    assert.equal(initialCfg.baseUrl, Syslab.DEFAULT_SYSLAB_BASE_URL);
    assert.equal(initialCfg.token, "");

    // Invalid RUT fails closed without calling searchExams
    await modal.open({ rutRaw: "123", patientName: "Paciente Prueba" });
    assert.equal(searchCalls, 0);
    assert.ok(collectText(modalEl).includes("RUT válido"));

    // Valid synthetic RUT with no token -> shows config drawer
    const validAtt = { rutRaw: "12345678-5", patientName: "Juan Pérez Gómez" };
    await modal.open(validAtt);
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));

    // /health with empty token -> error tone without calling checkHealth
    modalEl.querySelector('[data-syslab-action="test-health"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(healthCalls, 0);
    assert.ok(modalEl.querySelector('[data-syslab-health-tone="error"]'));

    // Invalid custom URL -> save-config fails closed and renders "Restaurar predeterminada"
    const tokInput = modalEl.querySelector('[data-syslab-input="token"]');
    tokInput.value = TEST_TOKEN;
    tokInput.dispatch("input", { target: tokInput });
    const urlInput = modalEl.querySelector('[data-syslab-input="base-url"]');
    urlInput.value = "http://insecure.example.com";
    urlInput.dispatch("input", { target: urlInput });
    modalEl.querySelector('[data-syslab-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-syslab-health-tone="error"]'));

    // Restore default URL button resets URL back to default
    const restoreBtn = modalEl.querySelector(".syslab-link-btn");
    assert.ok(restoreBtn, "Restore default URL button must appear when URL differs from default");
    restoreBtn.click();
    assert.equal(modalEl.querySelector('[data-syslab-input="base-url"]').value, Syslab.DEFAULT_SYSLAB_BASE_URL);

    // Switch persistence to local; denied permission blocks /health and save-config transitions to permission gate
    const storageSelect = modalEl.querySelector('[data-syslab-input="storage-mode"]');
    storageSelect.value = "local";
    storageSelect.dispatch("change", { target: storageSelect });

    modalEl.querySelector('[data-syslab-action="test-health"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(healthCalls, 0);
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="error"]')).includes("Autoriza primero"));

    modalEl.querySelector('[data-syslab-action="save-config"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(localStore.get(SYSLAB_TOKEN_KEY), TEST_TOKEN);
    assert.equal(sessionStore.has(SYSLAB_TOKEN_KEY), false);
    assert.ok(modalEl.querySelector('[data-syslab-state="permission"]'));

    // Reopening with a saved valid token while host permission is still missing lands directly on permission gate
    modal.close();
    await modal.open(validAtt);
    assert.equal(searchCalls, 0);
    assert.ok(modalEl.querySelector('[data-syslab-state="permission"]'));

    // Permission denied on gate stays gated
    modalEl.querySelector('[data-syslab-action="grant-permission"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-syslab-state="permission"]'));

    // Grant permission -> background returns SYSLAB_PERMISSION_DENIED -> returns to gate
    reqGrantResult = true;
    modalEl.querySelector('[data-syslab-action="grant-permission"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(searchCalls, 1);
    assert.ok(modalEl.querySelector('[data-syslab-state="permission"]'));

    // Auth error (401) -> opens config drawer with error tone
    searchMode = "auth-error";
    modalEl.querySelector('[data-syslab-action="grant-permission"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="error"]')).includes("Token rechazado"));

    // /health error tone then success tone
    modalEl.querySelector('[data-syslab-action="test-health"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="error"]')).includes("Bridge offline"));

    healthMode = "ok";
    modalEl.querySelector('[data-syslab-action="test-health"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="ok"]')).includes("syslab-bridge v2.1.0"));

    // Close config drawer -> refresh fails with API error -> retry succeeds
    modalEl.querySelector('[data-syslab-action="toggle-config"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-config="1"]'), null);
    searchMode = "api-error";
    modalEl.querySelector('[data-syslab-action="refresh"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(modalEl.querySelector('[data-syslab-state="error"]'));
    assert.ok(collectText(modalEl).includes("Timeout SYSLAB"));

    searchMode = "ok";
    modalEl.querySelector('[data-syslab-action="retry"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 1);

    // Close & reopen same patient serves from ordersCache with zero extra search calls
    const callsBeforeReopen = searchCalls;
    modal.close();
    await modal.open(validAtt);
    assert.equal(searchCalls, callsBeforeReopen);
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 1);

    // Open config drawer -> clearToken wipes stores, resets orders, shows info banner
    modalEl.querySelector('[data-syslab-action="toggle-config"]').click();
    modalEl.querySelector('[data-syslab-action="clear-token"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(localStore.has(SYSLAB_TOKEN_KEY), false);
    assert.equal(sessionStore.has(SYSLAB_TOKEN_KEY), false);
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="info"]')).includes("Token SYSLAB eliminado"));
    assert.ok(toasts.includes("Token SYSLAB eliminado"));

    // Toggling config open when token is invalid focuses token input
    modalEl.querySelector('[data-syslab-action="toggle-config"]').click();
    modalEl.querySelector('[data-syslab-action="toggle-config"]').click();
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));

    modal.close();
  } finally {
    env.restore();
  }
});

test("ui/syslab-modal handles details errors, toggleTable/openTableAbnormal, quickCopy error recovery, PDF errors, and sendToAnamnesis guards", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const sessionStore = new Map([[SYSLAB_TOKEN_KEY, TEST_TOKEN]]);
    let detailsMode = "api-error";
    let detailCalls = 0;
    let pdfMode = "api-error";
    const copied = [];
    const sentToAnamnesis = [];
    const openedPdfs = [];
    const toasts = [];

    const orders = [
      { id: "o1", link: "lnk_abn", date: "04/12/2026", time: "08:00", origin: "Urgencia", exams: ["Creatinina", "Hemograma"] },
      { id: "o2", link: "lnk_pend", date: "03/12/2026", time: "08:00", origin: "Urgencia", exams: ["Troponina"] },
      { id: "o3", link: "lnk_supp", date: "02/12/2026", time: "08:00", origin: "Policlínico", exams: ["Orina"] },
      { id: "o4", link: "lnk_det", date: "01/12/2026", time: "08:00", origin: "Hospitalizados", exams: ["Creatinina", "Hemograma"] },
    ];

    const modal = createSyslabModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => true,
      requestPermission: async () => true,
      checkHealth: async () => ({ ok: true, connected: true }),
      searchExams: async ({ rut }) => ({ ok: true, rut, data: orders }),
      fetchDetails: async ({ links }) => {
        detailCalls += 1;
        if (detailsMode === "api-error") return { ok: false, error: "Bridge 502" };
        if (detailsMode === "throw") throw new Error("socket reset");
        if (detailsMode === "auth-error") {
          return { ok: false, code: Contracts.ERROR_CODES.SYSLAB_AUTH_ERROR, error: "401 quickCopy" };
        }
        const data = [];
        const omittedUrls = [];
        for (const l of links) {
          if (l === "lnk_pend") {
            omittedUrls.push(l);
          } else if (l === "lnk_supp") {
            data.push({
              url: l,
              findings: [
                { section: "UREMIA-BUN", analysis: "Uremia", result: "80", unit: "mg/dL", refValue: "15 - 45" },
                { section: "QUIMICA/ORINA", analysis: "Creatininuria", result: "40", unit: "mg/dL", refValue: "70 - 140" },
              ],
            });
          } else {
            data.push({
              url: l,
              findings: [
                { section: "Bioquímica", analysis: "Creatinina", result: "1.85", unit: "mg/dL", refValue: "0.60 - 1.10" },
                { section: "Hematología", analysis: "Hemoglobina", result: "13.2", unit: "g/dL", refValue: "12.0 - 16.0" },
              ],
            });
          }
        }
        return { ok: true, data, omittedUrls };
      },
      fetchPdf: async () => {
        if (pdfMode === "auth-error") {
          return { ok: false, code: Contracts.ERROR_CODES.SYSLAB_AUTH_ERROR, error: "401 PDF" };
        }
        return { ok: false, error: "Enlace PDF expirado" };
      },
      loadSessionValue: async (k) => sessionStore.get(k),
      openPdfBytes: (p) => openedPdfs.push(p),
      onSendToAnamnesisEditor: (att, text, label) => sentToAnamnesis.push({ id: att.id, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: (msg) => toasts.push(msg),
    });

    const session = { loggedIn: true, fnpId: 42, nodeId: 5576, doctorName: "Dr. Prueba" };
    const ownOpenAtt = clinical.normalizeAttention({
      Id: 601,
      RutPaciente: "11111111-1",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261204 090000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });

    await modal.open(ownOpenAtt, session);
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 4);

    // 1. quickCopy error recovery: API error -> throw -> auth error -> pending -> non-summarizable -> retry success
    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Bridge 502"));

    detailsMode = "throw";
    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.some((t) => t.includes("socket reset")));

    detailsMode = "auth-error";
    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="error"]')).includes("401 quickCopy"));
    modalEl.querySelector('[data-syslab-action="toggle-config"]').click();

    detailsMode = "ok";
    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[1].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Orden pendiente de validación en SYSLAB"));

    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[2].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Sin resultados resumibles en esta orden"));

    modalEl.querySelectorAll('[data-syslab-order-action="quick-copy"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(copied.length, 1);
    assert.ok(copied[0].text.includes("Creat 1.85"));

    // 2. Order detail errors + throw + recovery + openTableAbnormal + detail filter + toggleTable + sendToAnamnesis + cache
    detailsMode = "api-error";
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl).includes("Bridge 502"));

    // Collapse & retry with thrown error
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    detailsMode = "throw";
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl).includes("Error al leer resultados: socket reset"));

    // Collapse & retry with valid data
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    detailsMode = "ok";
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(modalEl.querySelector('[data-syslab-table="1"]'), null, "Table starts collapsed");

    // openTableAbnormal expands table directly in abnormal mode (Creatinina ↑ only, normal Hemoglobina hidden)
    const abnChip = modalEl.querySelector('[data-syslab-action="open-table-abnormal"]');
    assert.ok(abnChip);
    abnChip.click();
    const abnTable = modalEl.querySelector('[data-syslab-table="1"]');
    assert.ok(abnTable);
    assert.ok(collectText(abnTable).includes("Creatinina"));
    assert.equal(collectText(abnTable).includes("Hemoglobina"), false);

    // Switch filter pill to all -> Hemoglobina appears; toggleTable collapses and re-expands
    modalEl.querySelector('[data-syslab-filter-mode="all"]').click();
    assert.ok(collectText(modalEl.querySelector('[data-syslab-table="1"]')).includes("Hemoglobina"));
    modalEl.querySelector('[data-syslab-action="toggle-table"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-table="1"]'), null);
    modalEl.querySelector('[data-syslab-action="toggle-table"]').click();
    assert.ok(modalEl.querySelector('[data-syslab-table="1"]'));

    // sendToAnamnesis works on own open encounter
    modalEl.querySelector('[data-syslab-action="send-anamnesis"]').click();
    assert.equal(sentToAnamnesis.length, 1);
    assert.equal(sentToAnamnesis[0].id, 601);
    assert.equal(sentToAnamnesis[0].label, "Laboratorio SYSLAB");

    // Collapse & reopen cached order -> zero extra fetchDetails call
    const callsBeforeCachedExpand = detailCalls;
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[3].click();
    assert.equal(detailCalls, callsBeforeCachedExpand);

    // 3. PDF open errors (generic toast & 401 auth error opens config drawer)
    modalEl.querySelectorAll('[data-syslab-order-action="pdf"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Enlace PDF expirado"));
    assert.equal(openedPdfs.length, 0);

    pdfMode = "auth-error";
    modalEl.querySelectorAll('[data-syslab-order-action="pdf"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-syslab-config="1"]'));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-health-tone="error"]')).includes("401 PDF"));

    // 4. Fail-closed: closed encounter MUST NOT render sendToAnamnesis button
    const closedAtt = clinical.normalizeAttention({
      Id: 602,
      RutPaciente: "22222222-2",
      NombreCompleto: "María Pérez Gómez",
      Fecha: "20261204 090000",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    await modal.open(closedAtt, session);
    modalEl.querySelectorAll('[data-syslab-order-action="details"]')[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-syslab-compact-box="1"]'));
    assert.equal(modalEl.querySelector('[data-syslab-action="send-anamnesis"]'), null);

    modal.close();
  } finally {
    env.restore();
  }
});

test("ui/syslab-modal handles trends (errors, CKD-EPI overrides, cache), multi-order copy with omitted orders, PDF bundle menu, and filter focus", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const sessionStore = new Map([[SYSLAB_TOKEN_KEY, TEST_TOKEN]]);
    let detailsMode = "api-error";
    let detailCalls = 0;
    let shrinkOrders = false;
    const copied = [];
    const sentToAnamnesis = [];
    const mergedPdfRequests = [];
    const toasts = [];
    const fakePdfB64 = Buffer.from("%PDF-1.4\n%bundle\n%%EOF").toString("base64");

    const fiveOrders = [
      { id: "o1", link: "lnk_1", date: "04/12/2026", time: "08:30", origin: "Hospitalizados", exams: ["Creatinina", "TSH"] },
      { id: "o2", link: "lnk_2", date: "01/12/2026", time: "09:00", origin: "Urgencia", exams: ["Creatinina", "Hemograma"] },
      { id: "o3", link: "lnk_pend_a", date: "03/12/2026", time: "10:00", origin: "Urgencia", exams: ["Troponina"] },
      { id: "o4", link: "lnk_pend_b", date: "02/12/2026", time: "10:00", origin: "Urgencia", exams: ["PCR"] },
      { id: "o5", link: "lnk_5", date: "25/11/2026", time: "08:00", origin: "Policlínico", exams: ["TSH"] },
    ];

    const modal = createSyslabModal({
      modalEl,
      LruCache,
      clinical,
      hasPermission: async () => true,
      requestPermission: async () => true,
      checkHealth: async () => ({ ok: true, connected: true }),
      searchExams: async ({ rut }) => ({
        ok: true,
        rut,
        data: shrinkOrders ? [fiveOrders[0]] : fiveOrders,
      }),
      fetchDetails: async ({ links }) => {
        detailCalls += 1;
        if (detailsMode === "api-error") return { ok: false, error: "Fallo batch" };
        if (detailsMode === "throw") throw new Error("timeout batch");
        const data = [];
        const omittedUrls = [];
        for (const l of links) {
          if (l === "lnk_pend_a" || l === "lnk_pend_b") {
            omittedUrls.push(l);
          } else if (l === "lnk_1") {
            data.push({
              url: l,
              findings: [
                { section: "Bioquímica", analysis: "Creatinina", result: "1.45", unit: "mg/dL", refValue: "0.60 - 1.10" },
                { section: "Tiroides", analysis: "TSH", result: "3.2", unit: "uUI/mL", refValue: "0.27 - 4.20" },
              ],
            });
          } else if (l === "lnk_2") {
            data.push({
              url: l,
              findings: [
                { section: "Bioquímica", analysis: "Creatinina", result: "0.95", unit: "mg/dL", refValue: "0.60 - 1.10" },
                { section: "Hematología", analysis: "Hemoglobina", result: "13.5", unit: "g/dL", refValue: "12.0 - 16.0" },
              ],
            });
          } else if (l === "lnk_5") {
            data.push({
              url: l,
              findings: [
                { section: "Tiroides", analysis: "TSH", result: "3.8", unit: "uUI/mL", refValue: "0.27 - 4.20" },
              ],
            });
          }
        }
        return { ok: true, data, omittedUrls };
      },
      fetchPdf: async ({ fileName }) => ({
        ok: true,
        base64: fakePdfB64,
        mimeType: "application/pdf",
        fileName,
      }),
      loadSessionValue: async (k) => sessionStore.get(k),
      openPdfBytes: () => {},
      openMergedPdf: (req) => mergedPdfRequests.push(req),
      onSendToAnamnesisEditor: (att, text, label) => sentToAnamnesis.push({ id: att.id, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: (msg) => toasts.push(msg),
    });

    const session = { loggedIn: true, fnpId: 42, nodeId: 5576, doctorName: "Dr. Prueba" };
    const ownOpenAtt = clinical.normalizeAttention({
      Id: 603,
      RutPaciente: "10000004-0",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261204 090000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });

    await modal.open(ownOpenAtt, session);
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 5);

    // 1. copySelectedParagraphs with omitted/pending orders & error recovery
    modalEl.querySelectorAll(".syslab-check")[2].dispatch("change");
    modalEl.querySelectorAll(".syslab-check")[3].dispatch("change");

    modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Fallo batch"));

    detailsMode = "throw";
    modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.some((t) => t.includes("timeout batch")));

    detailsMode = "ok";
    modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(toasts.includes("Sin resultados validados para resumir en las órdenes seleccionadas"));
    assert.equal(copied.length, 0);

    // Unselect 2nd pending order -> select valid ord_1 -> copies valid paragraph cleanly even with 1 pending selected
    modalEl.querySelectorAll(".syslab-check")[3].dispatch("change");
    assert.equal(modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]'), null);
    modalEl.querySelectorAll(".syslab-check")[0].dispatch("change");
    modalEl.querySelector('[data-syslab-action="copy-selected-paragraphs"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(copied.length, 1);
    assert.ok(copied[0].text.includes("Lab HHR (04-12-2026):"));

    // Selection cap (max 3): adding 3rd succeeds, attempting 4th shows toast
    modalEl.querySelectorAll(".syslab-check")[1].dispatch("change");
    modalEl.querySelectorAll(".syslab-check")[4].dispatch("change");
    assert.ok(toasts.some((t) => t.includes("hasta 3 órdenes")));

    // Comparison error + throw + recovery + omitted notice + filter pills + sendToAnamnesis + close + clear-selection
    detailsMode = "api-error";
    modalEl.querySelector('[data-syslab-action="compare"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl).includes("Fallo batch"));

    detailsMode = "throw";
    modalEl.querySelector('[data-syslab-action="compare"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl).includes("Error al comparar resultados: timeout batch"));

    detailsMode = "ok";
    modalEl.querySelector('[data-syslab-action="compare"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl).includes("omitida(s) por estar pendiente(s) de validación"));

    modalEl.querySelector('[data-syslab-filter-mode="abnormal"]').click();
    modalEl.querySelector('[data-syslab-action="send-compare-anamnesis"]').click();
    assert.equal(sentToAnamnesis.length, 1);
    assert.equal(sentToAnamnesis[0].id, 603);
    modalEl.querySelector('[data-syslab-action="close-compare"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-compare="1"]'), null);
    modalEl.querySelector('[data-syslab-action="clear-selection"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-action="compare"]'), null);

    // 2. handleToggleTrends: error -> toggle off -> throw -> close-trends -> success + CKD-EPI overrides + copy/send + cached reopen
    detailsMode = "api-error";
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-trends="1"]')).includes("Fallo batch"));
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-trends="1"]'), null);

    detailsMode = "throw";
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(collectText(modalEl.querySelector('[data-syslab-trends="1"]')).includes("Error al cargar tendencias: timeout batch"));
    modalEl.querySelector('[data-syslab-action="close-trends"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-trends="1"]'), null);

    detailsMode = "ok";
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-syslab-trends="1"]'));
    assert.ok(modalEl.querySelector('[data-lab-trends-demo-fallback="1"]'));

    // Provide missing demographics -> switching sex & entering age computes CKD-EPI 2021 eGFR card
    modalEl.querySelector('[data-lab-trends-sex="Hombre"]').click();
    modalEl.querySelector('[data-lab-trends-sex="Mujer"]').click();
    const ageInput = modalEl.querySelector(".lab-trends-age-input");
    ageInput.value = "54";
    ageInput.dispatch("input", { target: ageInput });
    assert.ok(modalEl.querySelector('[data-lab-trend-id="egfr"]'));

    modalEl.querySelector('[data-syslab-action="copy-trends"]').click();
    assert.equal(copied.length, 2);
    modalEl.querySelector('[data-syslab-action="trends-to-anamnesis"]').click();
    assert.equal(sentToAnamnesis.length, 2);

    // Toggle trends off & reopen when all candidate details are cached -> zero extra fetchDetails call
    const callsBeforeCachedTrends = detailCalls;
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    modalEl.querySelector('[data-syslab-action="toggle-trends"]').click();
    assert.equal(detailCalls, callsBeforeCachedTrends);
    modalEl.querySelector('[data-syslab-action="close-trends"]').click();

    // 3. Multi-order PDF bundle menu (abnormal & visible)
    const abnormalBundleBtn = modalEl.querySelector('[data-syslab-pdf-bundle="abnormal"]');
    assert.ok(abnormalBundleBtn);
    abnormalBundleBtn.click();
    assert.equal(mergedPdfRequests.length, 1);
    const progressMsgs = [];
    const abnItems = await mergedPdfRequests[0].items({ setProgress: (m) => progressMsgs.push(m) });
    assert.equal(abnItems.length, 1, "Only ord_1 has out-of-range Creatinina");
    assert.ok(progressMsgs.length >= 1);
    const pdfBytes = await abnItems[0].load();
    assert.ok(pdfBytes instanceof Uint8Array);
    assert.ok(new TextDecoder("utf-8").decode(pdfBytes).startsWith("%PDF-1.4"));

    modalEl.querySelector('[data-syslab-pdf-bundle="visible"]').click();
    assert.equal(mergedPdfRequests.length, 2);
    const visItems = await mergedPdfRequests[1].items({ setProgress: () => {} });
    assert.equal(visItems.length, 5);

    // 4. Filter text input (>4 orders) + focus & scroll retention
    const bodyEl = modalEl.querySelector(".mmrad-body");
    bodyEl.scrollTop = 36;
    const filterInput = modalEl.querySelector('[data-syslab-input="filter"]');
    assert.ok(filterInput);
    filterInput.selectionStart = 3;
    filterInput.selectionEnd = 3;
    env.fakeDoc.activeElement = filterInput;
    filterInput.value = "TSH";
    filterInput.dispatch("input", { target: filterInput });
    assert.equal(modalEl.querySelectorAll('[data-syslab-order="1"]').length, 2);
    assert.equal(modalEl.querySelector(".mmrad-body").scrollTop, 36);

    // 5. Refresh pruning selected orders closes comparison automatically when < 2 remain
    const clearFilter = modalEl.querySelector('[data-syslab-input="filter"]');
    clearFilter.value = "";
    clearFilter.dispatch("input", { target: clearFilter });
    modalEl.querySelectorAll(".syslab-check")[0].dispatch("change");
    modalEl.querySelectorAll(".syslab-check")[1].dispatch("change");
    modalEl.querySelector('[data-syslab-action="compare"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-syslab-compare="1"]'));
    shrinkOrders = true;
    modalEl.querySelector('[data-syslab-action="refresh"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(modalEl.querySelector('[data-syslab-compare="1"]'), null);

    modal.close();
  } finally {
    env.restore();
  }
});
