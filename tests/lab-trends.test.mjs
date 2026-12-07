import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import {
  normalizeBiologicalSex,
  classifyKdigoStage,
  computeEgfrCkdEpi2021,
  buildLabTrendSeries,
  formatLabTrendsSummary,
} from "../lib/clinical/lab-trends.js";
import { createSyslabModal } from "../ui/syslab-modal.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache } = require("../lib/lru.js");

test("CKD-EPI 2021 race-free equation matches published NKF reference values and clinical safeguards", () => {
  // Published CKD-EPI 2021 reference values:
  // 1) 60yo Male, Scr 1.0 mg/dL -> ~86 mL/min/1.73m² (G2)
  const m60 = computeEgfrCkdEpi2021({ creatinineMgDl: 1.0, ageYears: 60, sex: "Hombre" });
  assert.ok(m60);
  assert.equal(m60.egfr, 86);
  assert.equal(m60.stage, "G2");
  assert.equal(m60.formula, "CKD-EPI 2021");

  // 2) 60yo Female, Scr 1.0 mg/dL -> ~65 mL/min/1.73m² (G2)
  const f60 = computeEgfrCkdEpi2021({ creatinineMgDl: 1.0, ageYears: 60, sex: "Mujer" });
  assert.ok(f60);
  assert.ok(f60.egfr === 64 || f60.egfr === 65, `expected 64-65, got ${f60.egfr}`);
  assert.equal(f60.stage, "G2");

  // 3) 70yo Female, Scr 1.4 mg/dL -> ~40 mL/min/1.73m² (G3b)
  const f70 = computeEgfrCkdEpi2021({ creatinineMgDl: 1.4, ageYears: 70, sex: 2 });
  assert.ok(f70);
  assert.equal(f70.egfr, 40);
  assert.equal(f70.stage, "G3b");

  // 4) 45yo Female, Scr 0.6 mg/dL (below kappa 0.7) -> ~113 mL/min/1.73m² (G1)
  const f45 = computeEgfrCkdEpi2021({ creatinineMgDl: 0.6, ageYears: 45, sex: "F" });
  assert.ok(f45);
  assert.equal(f45.egfr, 113);
  assert.equal(f45.stage, "G1");

  // 5) Severe CKD: 75yo Male, Scr 4.5 mg/dL -> G5 (<15)
  const g5 = computeEgfrCkdEpi2021({ creatinineMgDl: 4.5, ageYears: 75, sex: 1 });
  assert.ok(g5);
  assert.equal(g5.stage, "G5");
  assert.ok(g5.egfr < 15);

  // Safeguards: reject pediatric (<18), ambiguous single-letter "M", invalid creatinine
  assert.equal(computeEgfrCkdEpi2021({ creatinineMgDl: 0.7, ageYears: 14, sex: "Mujer" }), null);
  assert.equal(computeEgfrCkdEpi2021({ creatinineMgDl: 1.0, ageYears: 50, sex: "M" }), null);
  assert.equal(normalizeBiologicalSex("M"), null);
  assert.equal(normalizeBiologicalSex("Hombre"), "male");
  assert.equal(normalizeBiologicalSex("Mujer"), "female");
  assert.equal(computeEgfrCkdEpi2021({ creatinineMgDl: 0, ageYears: 50, sex: "Hombre" }), null);
  assert.equal(classifyKdigoStage(52).stage, "G3a");
  assert.equal(classifyKdigoStage(22).stage, "G4");
});

test("buildLabTrendSeries isolates urine specimens, derives CKD-EPI 2021 chronologically, and formats summary", () => {
  const orders = [
    { id: "o3", date: "04-12-2026", time: "09:10", link: "https://lab.example/o3", exams: ["Creatinina", "HbA1c"] },
    { id: "o1", date: "02-06-2026", time: "08:30", link: "https://lab.example/o1", exams: ["Creatinina", "HbA1c", "RAC"] },
    { id: "o2", date: "05-09-2026", time: "08:45", link: "https://lab.example/o2", exams: ["Creatinina", "Orina"] },
  ];
  const detailsMap = new Map([
    [
      "https://lab.example/o1",
      {
        findings: [
          { section: "Bioquímica", analysis: "Creatinina", result: "1,05", unit: "mg/dL", refValue: "0.6-1.1" },
          { section: "Bioquímica", analysis: "HbA1c", result: "8,1", unit: "%", refValue: "4.0-6.0" },
          { section: "Orina", analysis: "RAC", result: "42,5", unit: "mg/g", refValue: "<30" },
        ],
      },
    ],
    [
      "https://lab.example/o2",
      {
        findings: [
          { section: "Bioquímica", analysis: "Creatinina", result: "1,20", unit: "mg/dL", refValue: "0.6-1.1" },
          // Urine creatinine must NEVER pollute systemic blood creatinine or eGFR!
          { section: "Orina", analysis: "Creatininuria", result: "145", unit: "mg/dL", refValue: "" },
        ],
      },
    ],
    [
      "https://lab.example/o3",
      {
        findings: [
          { section: "Bioquímica", analysis: "Creatinina", result: "1,40", unit: "mg/dL", refValue: "0.6-1.1" },
          { section: "Bioquímica", analysis: "HbA1c", result: "7,2", unit: "%", refValue: "4.0-6.0" },
          { section: "Perfil Lipídico", analysis: "Colesterol LDL", result: "88", unit: "mg/dL", refValue: "<100" },
        ],
      },
    ],
  ]);

  const report = buildLabTrendSeries({
    orders,
    detailsMap,
    patient: { birthDateRaw: "1956-05-10", sexLabel: "Mujer" },
  });

  assert.equal(report.analyzedOrdersCount, 3);
  assert.equal(report.egfrMissingDemographics, false);
  assert.equal(report.series[0].id, "egfr", "eGFR CKD-EPI 2021 always leads trends");
  assert.equal(report.series[0].points.length, 3);
  assert.equal(report.series[0].latest.value, 40);
  assert.equal(report.series[0].kdigoStage, "G3b");
  assert.equal(report.series[0].direction, "down");
  assert.equal(report.series[0].isAlert, true);

  const creat = report.series.find((s) => s.id === "creatinina");
  assert.ok(creat);
  assert.deepEqual(
    creat.points.map((p) => p.value),
    [1.05, 1.2, 1.4]
  );

  const hba1c = report.series.find((s) => s.id === "hba1c");
  assert.ok(hba1c);
  assert.equal(hba1c.direction, "down");
  assert.equal(hba1c.isWorsening, false);

  const rac = report.series.find((s) => s.id === "rac");
  assert.ok(rac, "urine RAC ratio is tracked");
  assert.equal(rac.latest.value, 42.5);

  const summary = formatLabTrendsSummary(report);
  assert.match(summary, /Tendencias Lab HHR:/);
  assert.match(summary, /VFG \(CKD-EPI 2021\) 40 mL\/min \(G3b/);
  assert.match(summary, /HbA1c 7,2%/);
});

test("SYSLAB modal 1-click Tendencias button loads recent orders, renders SVG sparklines, and copies/sends summary", async () => {
  const env = installFakeDom();
  const modalEl = createFakeElement("div");
  modalEl.classList.add("hidden");
  const copied = [];
  const sent = [];
  let detailsFetchedLinks = [];

  const validToken = "t".repeat(40);
  const orders = [
    { id: "102", date: "04-12-2026", time: "10:00", origin: "Policlínico", link: "https://lab.example/102", exams: ["Creatinina", "HbA1c"] },
    { id: "101", date: "04-06-2026", time: "09:00", origin: "Policlínico", link: "https://lab.example/101", exams: ["Creatinina", "HbA1c"] },
  ];

  const modal = createSyslabModal({
    modalEl,
    LruCache,
    clinical,
    hasPermission: async () => true,
    requestPermission: async () => true,
    checkHealth: async () => ({ ok: true, connected: true }),
    searchExams: async () => ({ ok: true, data: orders }),
    fetchDetails: async ({ links }) => {
      detailsFetchedLinks = links;
      return {
        ok: true,
        data: [
          {
            url: "https://lab.example/102",
            findings: [
              { section: "Bioquímica", analysis: "Creatinina", result: "1.3", unit: "mg/dL", refValue: "0.6-1.2" },
              { section: "Bioquímica", analysis: "HbA1c", result: "6.9", unit: "%", refValue: "4.0-6.0" },
            ],
          },
          {
            url: "https://lab.example/101",
            findings: [
              { section: "Bioquímica", analysis: "Creatinina", result: "1.0", unit: "mg/dL", refValue: "0.6-1.2" },
              { section: "Bioquímica", analysis: "HbA1c", result: "7.8", unit: "%", refValue: "4.0-6.0" },
            ],
          },
        ],
        omittedUrls: [],
      };
    },
    fetchPdf: async () => ({ ok: false }),
    loadStoredValue: async () => undefined,
    loadSessionValue: async () => validToken,
    openPdfBytes: () => {},
    onSendToAnamnesisEditor: (att, text, label) => sent.push({ attId: att.id, text, label }),
    onCopy: (text, msg) => copied.push({ text, msg }),
    showToast: () => {},
  });

  try {
    const att = clinical.normalizeAttention({
      Id: 8001,
      Fecha: "20261204 103000",
      EstadoAtencion: 1,
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Lab",
      FechaNacimiento: "19660512",
      IdSexo: 1,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
    });
    const session = { loggedIn: true, fnpId: 100001 };

    await modal.open(att, session);

    const trendsBtn = modalEl.querySelector('[data-syslab-action="toggle-trends"]');
    assert.ok(trendsBtn, "1-click Tendencias button renders in SYSLAB toolbar");
    trendsBtn.click();
    await new Promise((r) => setTimeout(r, 15));

    assert.deepEqual(detailsFetchedLinks, ["https://lab.example/102", "https://lab.example/101"]);
    const panel = modalEl.querySelector('[data-syslab-trends="1"]');
    assert.ok(panel, "trends panel renders inside SYSLAB modal");
    assert.match(collectText(panel), /VFG \(CKD-EPI 2021\)/);
    assert.ok(panel.querySelector('[data-lab-trend-id="egfr"]'), "eGFR card present");
    assert.ok(panel.querySelector('[data-lab-trend-id="hba1c"]'), "HbA1c card present");
    assert.ok(panel.querySelectorAll("polyline.lab-sparkline-line").length >= 2, "pure SVG sparklines plotted");

    panel.querySelector('[data-syslab-action="copy-trends"]').click();
    assert.equal(copied.length, 1);
    assert.match(copied[0].text, /VFG \(CKD-EPI 2021\)/);

    const toAnamBtn = panel.querySelector('[data-syslab-action="trends-to-anamnesis"]');
    assert.ok(toAnamBtn, "A Anamnesis action available on own open attention");
    toAnamBtn.click();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Tendencias Lab HHR:/);

    panel.querySelector('[data-syslab-action="close-trends"]').click();
    assert.equal(modalEl.querySelector('[data-syslab-trends="1"]'), null);
    modal.close();
  } finally {
    env.restore();
  }
});
