import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import {
  normalizeUnifiedResults,
  countUnifiedBySource,
  filterUnifiedResults,
  buildCombinedUnifiedText,
} from "../lib/clinical/unified-results.js";
import { createUnifiedResultsModal } from "../ui/unified-results-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

test("unified-results domain normalizes, sorts newest-first, filters accent-insensitively, and combines selections", () => {
  const syslabDetails = new Map([
    [
      "https://syslab.example.test/order/101",
      {
        url: "https://syslab.example.test/order/101",
        findings: [
          {
            analysis: "Creatinina sérica",
            result: "1.65",
            unit: "mg/dL",
            refValue: "0.60 - 1.10",
            status: "high",
          },
        ],
      },
    ],
  ]);

  const items = normalizeUnifiedResults({
    syslabOrders: [
      {
        link: "https://syslab.example.test/order/101",
        orderNumber: "101",
        date: "2026-12-01",
        origin: "Policlínico",
        exams: ["Perfil Bioquímico", "Hemograma"],
      },
    ],
    syslabDetailsByKey: syslabDetails,
    exalabFolios: [
      {
        id: "7001",
        rut: "12345678-5",
        date: "2026-12-05",
        time: "10:20",
        laboratory: "Lab SSMO",
        exams: "HbA1c, TSH",
        source: "https://exalab.saludoriente.cl/pdf/7001",
      },
    ],
    mmradExams: [
      {
        id: 55,
        mod: "CT",
        nombre_examen: "TC TÓRAX CON CONTRASTE",
        fecha_examen: "2026-12-03",
        informe_html_url: "https://mmrad.example.test/inf/55",
        pdf_url: "https://mmrad.example.test/pdf/55",
      },
    ],
    hospitalizations: [
      {
        encId: "88001",
        startDate: "2026-12-01",
        endDate: "2026-12-04",
        startPeriod: "2026-12-01T10:00:00Z",
        endPeriod: "2026-12-04T12:00:00Z",
        active: false,
        facilityId: "123",
        patientName: "Paciente Prueba",
      },
    ],
    urgencias: [
      {
        admissionId: "65001",
        attentionId: "76001",
        patientId: "12001",
        facilityId: "5576",
        admissionDate: "2026-12-02T14:20:00",
        dischargeDate: "2026-12-02T16:10:00",
        dateOnly: "2026-12-02",
        reason: "Dolor abdominal agudo",
        esiLevel: 3,
        active: false,
        sameFacility: true,
        patientName: "Paciente Prueba",
      },
    ],
  });

  assert.deepEqual(
    items.map((i) => i.source),
    ["exalab", "fichamedico", "mmrad", "urgencia", "syslab"],
    "items are sorted newest-first across all 5 sources"
  );
  assert.deepEqual(countUnifiedBySource(items), {
    all: 5,
    syslab: 1,
    exalab: 1,
    mmrad: 1,
    fichamedico: 1,
    urgencia: 1,
  });
  assert.equal(items[4].abnormalFindings.length, 1);
  assert.match(items[4].abnormalFindings[0], /Creatinina.*1\.65.*alto/i);

  assert.equal(filterUnifiedResults(items, { tab: "mmrad" }).length, 1);
  assert.equal(filterUnifiedResults(items, { tab: "fichamedico" }).length, 1);
  assert.equal(filterUnifiedResults(items, { tab: "urgencia" }).length, 1);
  assert.equal(filterUnifiedResults(items, { query: "dau" }).length, 1);
  assert.equal(filterUnifiedResults(items, { query: "epicrisis" }).length, 1);
  assert.equal(filterUnifiedResults(items, { query: "torax" }).length, 1);
  assert.equal(filterUnifiedResults(items, { query: "creatinina" }).length, 1);

  const combined = buildCombinedUnifiedText(
    [items[0], items[4]],
    new Map([[items[0].id, "Exalab SSMO (05-12-2026): HbA1c 7.1%"]])
  );
  assert.match(combined, /Exalab SSMO \(05-12-2026\): HbA1c 7\.1%/);
  assert.match(combined, /Lab HHR \(01-12-2026\)/);
  assert.match(combined, /Creatinina/);
});

test("createUnifiedResultsModal loads sources in parallel, degrades gracefully, and gates Anamnesis strictly", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");

    const openedPdfs = [];
    const sentDrafts = [];
    const copied = [];
    const jumpedSources = [];

    const mockSources = {
      clear() {},
      listLabOrders: async () => ({
        ok: true,
        config: { baseUrl: "https://bridge.example.test", token: "a".repeat(48), originPattern: null },
        orders: [
          {
            link: "https://syslab.example.test/o/1",
            orderNumber: "9001",
            date: "2026-12-04",
            exams: ["Hemograma"],
          },
        ],
      }),
      getLabOrderDetail: async () => ({
        ok: true,
        detail: {
          url: "https://syslab.example.test/o/1",
          findings: [{ analysis: "Hemoglobina", result: "9.8", unit: "g/dL", refValue: "12-16", status: "low" }],
        },
        summary: "Lab 04-12-2026: Hb 9.8 g/dL (bajo)",
        abnormal: ["Hemoglobina 9.8 g/dL (bajo)"],
      }),
      fetchLabOrderPdf: async () => new Uint8Array([37, 80, 68, 70]),
      listExalabFolios: async () => ({ ok: false, reason: "Sesión Exalab caducada" }),
      fetchExalabFolioPdf: async () => new Uint8Array([37, 80, 68, 70]),
      fetchExalabFolioReport: async () => ({ bytes: new Uint8Array([37, 80, 68, 70]), text: "" }),
      listAllImagingExams: async () => ({
        ok: true,
        exams: [
          {
            id: 77,
            mod: "CT",
            nombre_examen: "TC ABDOMEN",
            fecha_examen: "2026-12-05",
            informe_html_url: "https://mmrad.example.test/inf/77",
            pdf_url: "https://mmrad.example.test/pdf/77",
          },
        ],
      }),
      fetchImagingReportText: async () => ({
        text: "Hallazgos normales. Impresión: Sin patología aguda.",
        findings: "Hallazgos normales.",
        impression: "Sin patología aguda.",
      }),
      fetchImagingReportPdf: async () => new Uint8Array([37, 80, 68, 70]),
    };

    const modal = createUnifiedResultsModal({
      modalEl,
      clinical,
      clinicalSources: /** @type {any} */ (mockSources),
      openPdfBytes: (p) => openedPdfs.push(p),
      openExternalUrl: () => {},
      onOpenSourceModal: (source, att, opts) => jumpedSources.push({ source, att, opts }),
      onSendToAnamnesisEditor: (att, text, label) => sentDrafts.push({ att, text, label }),
      onCopy: (text, msg) => copied.push({ text, msg }),
      showToast: () => {},
    });

    const openAtt = clinical.normalizeAttention({
      Id: 601,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261205 100000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    const session = { loggedIn: true, fnpId: 42 };

    await modal.open(openAtt, session);
    assert.equal(modal.isOpen(), true);
    assert.equal(modalEl.querySelectorAll("[data-ur-item]").length, 2);

    // Unavailable Exalab shows Conectar chip without blocking SYSLAB/MMRAD
    const exalabChip = modalEl.querySelector('[data-ur-source-jump="exalab"]');
    assert.match(collectText(exalabChip), /Conectar/);

    // First item is MMRAD (newest): send impression to Anamnesis
    const firstCard = modalEl.querySelector('[data-ur-source="mmrad"]');
    firstCard.querySelector('[data-ur-action="anamnesis"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sentDrafts.length, 1);
    assert.equal(sentDrafts[0].label, "Conclusión MMRAD");
    assert.match(sentDrafts[0].text, /Sin patología aguda/);

    // Open PDF on SYSLAB card
    const syslabCard = modalEl.querySelector('[data-ur-source="syslab"]');
    syslabCard.querySelector('[data-ur-action="pdf"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(openedPdfs.length, 1);

    // Multi-select batch copy
    const checkboxes = modalEl.querySelectorAll(".ur-check");
    checkboxes[0].dispatch("change", { target: checkboxes[0] });
    checkboxes[1].dispatch("change", { target: checkboxes[1] });
    const batchBar = modalEl.querySelector('[data-ur-selection-bar="1"]');
    assert.ok(batchBar);
    batchBar.querySelector('[data-ur-batch-action="copy"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(copied.length, 1);
    assert.match(copied[0].text, /Hb 9\.8/);

    // Clicking disconnected Exalab chip closes unified tray and opens Exalab config
    modalEl.querySelector('[data-ur-source-jump="exalab"]').click();
    assert.equal(modal.isOpen(), false);
    assert.equal(jumpedSources.length, 1);
    assert.equal(jumpedSources[0].source, "exalab");
    assert.equal(jumpedSources[0].opts.openConfig, true);

    // Closed encounter must NOT show A Anamnesis buttons
    const closedAtt = clinical.normalizeAttention({
      Id: 602,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261205 100000",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    await modal.open(closedAtt, session);
    assert.equal(modalEl.querySelector('[data-ur-action="anamnesis"]'), null);
    modal.close();
  } finally {
    env.restore();
  }
});
