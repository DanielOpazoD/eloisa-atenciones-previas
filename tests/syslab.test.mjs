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
