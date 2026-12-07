import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createClinicalSources, describeAbnormalFindings, parseLooseDate } from "../ui/clinical-sources.js";
import { collectRecordExport, createRecordExportModal } from "../ui/record-export-modal.js";
import { fetchFullPatientHistory } from "../ui/patient-history-fetch.js";
import { createPdfBundler } from "../ui/pdf-bundle.js";
import { collectText, createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { loadBundledPdfLib, makeSyntheticPdf } from "./helpers/pdf-lib.mjs";

const require = createRequire(import.meta.url);
const { LruCache } = require("../lib/lru.js");
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const SYNTHETIC_TOKEN = "t".repeat(40);

function rawAttention(overrides = {}) {
  return {
    Id: 7701,
    IdCita: 8801,
    IdNodo: 5576,
    Fecha: "20261203 140000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Prueba",
    TipoDeAtencion: "Consulta Morbilidad",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Sintetico", Instrumento: "Médico" }],
    Diagnosticos: [{ DescripcionDiagnostico: "Hipertensión arterial (Confirmada)" }],
    Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedadActual: "Evolución favorable\nSin dolor" }],
    Recetas: [{ Id: 801, TipoReceta: "Crónica" }],
    Prescripciones: [
      { Id: 1, IdReceta: 801, Descripcion: "Losartán 50 mg Comprimidos: 1 Comprimido cada 12 horas por 30 días" },
    ],
    Indicaciones: [{ IndicacionesGenerales: "Control en 14 días" }],
    OrdenAtencionInterna: [{ Id: 502, Motivo: "Control enfermería" }],
    EspecialidadesDerivadas: [{ Id: 901, Descripcion: "Cardiología" }],
    ExamenesSolicitados: [{ Id: 301, Descripcion: "Hemograma" }],
    ...overrides,
  };
}

const makeAttention = (overrides = {}) => clinical.normalizeAttention(rawAttention(overrides));

function makeHistory() {
  return [
    makeAttention(),
    makeAttention({
      Id: 7702,
      IdCita: 8802,
      Fecha: "20250610 090000",
      Recetas: [{ Id: 811, TipoReceta: "Aguda" }],
      OrdenAtencionInterna: [],
      EspecialidadesDerivadas: [],
      ExamenesSolicitados: [],
    }),
    makeAttention({
      Id: 7703,
      IdCita: 8803,
      Fecha: "20220115 100000",
      Recetas: [{ Id: 821, TipoReceta: "Crónica" }],
      OrdenAtencionInterna: [],
      EspecialidadesDerivadas: [],
      ExamenesSolicitados: [],
    }),
  ];
}

function makeSources(overrides = {}) {
  const calls = [];
  const sources = createClinicalSources({
    LruCache,
    getSyslabConfig: async () => ({
      baseUrl: "https://syslab.test",
      token: SYNTHETIC_TOKEN,
      originPattern: "https://syslab.test/*",
    }),
    hasSyslabPermission: async () => true,
    searchSyslabExams: async (payload) => {
      calls.push(["lab-search", payload.rut]);
      return {
        ok: true,
        data: [
          { id: "o1", link: "opaque-1", date: "01/12/2026", origin: "URGENCIA" },
          { id: "o2", link: "opaque-2", date: "02/01/2020", origin: "HOSPITALIZADO" },
        ],
      };
    },
    fetchSyslabDetails: async (payload) => {
      calls.push(["lab-details", payload.links.length]);
      return {
        ok: true,
        data: payload.links.map((url) => ({
          url,
          findings: [
            { section: "CREATININA", analysis: "Creatinina", result: "1,8", unit: "mg/dL", refValue: "0,60 - 1,10" },
            { section: "ELP", analysis: "Potasio ( K )", result: "4,0", unit: "mmol/L", refValue: "3,5 - 5,1" },
          ],
        })),
      };
    },
    fetchSyslabPdf: async () => ({ ok: true, base64: Buffer.from("%PDF-sintetico").toString("base64") }),
    hasMmradPermission: async () => true,
    searchMmradExams: async (payload) => {
      calls.push(["mmrad-search", payload.rut]);
      return {
        ok: true,
        examenes: [
          {
            id: "ex-1",
            mod: "CT",
            nombre_examen: "TOMOGRAFIA COMPUTADA DE TORAX",
            fecha_examen: "05-11-2026 10:00",
            pdf_url: "https://mmrad.test/informe-1.pdf",
            informe_html_url: "https://mmrad.test/informe-1",
            report: { title: "TC de tórax", findings: "Sin nódulos.", impression: "Estudio normal." },
          },
          { id: "ex-2", mod: "CR", nombre_examen: "RX TORAX", fecha_examen: "06-11-2026" },
        ],
      };
    },
    fetchMmradReport: async () => ({ ok: false }),
    fetchMmradPdf: async () => ({ ok: true, base64: Buffer.from("%PDF-mmrad").toString("base64") }),
    hasExalabPermission: async () => true,
    exalabClient: makeExalabClient(calls),
    now: () => new Date(2026, 11, 6),
    ...overrides,
  });
  return { sources, calls };
}

class FakeExalabError extends Error {}
const exalabFolio = (id, date, exams) => ({
  id,
  rut: "12345678-5",
  date,
  time: "08:30:00",
  laboratory: "Laboratorio Sintetico",
  exams,
  source: `https://localhost/web_ssmo/proactive/getexamen.php?id=${id}`,
});

/** Synthetic Exalab portal: two folios, the older one fails the PDF identity check. */
function makeExalabClient(calls, { session = true } = {}) {
  const folios = [exalabFolio("1002", "2026-12-01", "HEMOGRAMA, CREATININA"), exalabFolio("1001", "2024-03-10", "PERFIL LIPIDICO")];
  const needSession = () => {
    if (!session) throw new FakeExalabError("Abre Exalab e ingresa con ClaveÚnica en este perfil de Chrome.");
  };
  return {
    exalabRut: (value) => (String(value || "").replace(/[^0-9kK]/g, "") === "123456785" ? "12345678-5" : ""),
    exalabErrorMessage: (error) => (error instanceof FakeExalabError ? error.message : "No se pudo completar la consulta."),
    checkExalabSession: async () => {
      calls.push(["exalab-session"]);
      needSession();
    },
    searchExalab: async ({ rut, from, to }) => {
      calls.push(["exalab-search", rut, from, to]);
      needSession();
      return folios.filter((folio) => folio.date >= from && folio.date <= to);
    },
    fetchExalabReport: async ({ exam, rut }) => {
      calls.push(["exalab-pdf", exam.id, rut]);
      if (exam.id === "1001") throw new FakeExalabError("El RUT del listado o del PDF no coincide con el paciente seleccionado.");
      return { bytes: new TextEncoder().encode("%PDF-exalab"), text: "Hemoglobina 10.2 g/dL" };
    },
  };
}

test("record export period, selection and encounter filter are deterministic", () => {
  const now = new Date(2026, 11, 6).getTime();
  const year = clinical.resolveRecordExportPeriod("1y", now);
  assert.equal(year.label, "Último año");
  assert.equal(year.sinceTs, now - 365 * 24 * 60 * 60 * 1000);
  assert.equal(clinical.resolveRecordExportPeriod("all", now).sinceTs, 0);
  assert.equal(clinical.resolveRecordExportPeriod("desconocido", now).id, "1y");

  assert.deepEqual(clinical.normalizeRecordExportSelection(["adjuntos", "x", "recetas"]), ["recetas", "adjuntos"]);

  const history = makeHistory();
  const recent = clinical.selectRecordAttentions([history[2], history[0], history[1]], year.sinceTs);
  assert.deepEqual(recent.map((a) => a.id), [7701]);
  assert.deepEqual(clinical.selectRecordAttentions(history, 0).map((a) => a.id), [7701, 7702, 7703]);
});

test("encounter text sections mirror the printable report without status noise", () => {
  const att = makeAttention();
  const sections = clinical.getEncounterTextSections(att);
  const labels = sections.map((s) => s.label);
  assert.deepEqual(labels, [
    "Diagnósticos",
    "Anamnesis / Evolución",
    "Recetas",
    "Indicaciones y controles",
    "Interconsultas emitidas",
    "Exámenes y pruebas diagnósticas",
  ]);
  const anamnesis = sections.find((s) => s.label === "Anamnesis / Evolución");
  assert.deepEqual(anamnesis.lines, ["MC: Control", "Evolución favorable", "Sin dolor"]);
  assert.equal(anamnesis.prose, true);
  assert.match(clinical.describeEncounterHeading(att), /Consulta Morbilidad · Dr\. Sintetico \(Médico\)/);
  assert.deepEqual(clinical.getEncounterTextSections(null), []);
});

test("planRecordDocuments keeps the newest official documents, grouped by source", () => {
  const history = makeHistory();
  const all = clinical.planRecordDocuments(history, ["recetas", "ordenes", "interconsultas", "examenes"]);
  assert.equal(all.total, 6);
  assert.equal(all.omitted, 0);
  assert.deepEqual(
    all.entries.map((e) => `${e.group}:${e.doc.id}`),
    [
      "Recetas:801",
      "Recetas:811",
      "Recetas:821",
      "Órdenes de atención:502",
      "Interconsultas:901",
      "Órdenes de examen:301",
    ]
  );

  const onlyRx = clinical.planRecordDocuments(history, ["recetas"], { maxDocs: 2 });
  assert.deepEqual(onlyRx.entries.map((e) => e.doc.id), [801, 811]);
  assert.equal(onlyRx.omitted, 1);
  assert.equal(
    clinical.describeRecordTruncation("Recetas", onlyRx.entries.length, onlyRx.total),
    "Recetas: se incluyeron los 2 más recientes de 3."
  );
  assert.equal(clinical.describeRecordTruncation("Recetas", 3, 3), "");

  // The same document listed twice (history overlap) is planned once.
  const duplicated = clinical.planRecordDocuments([history[0], history[0]], ["recetas"]);
  assert.equal(duplicated.total, 1);
  assert.deepEqual(clinical.planRecordDocuments(history, ["evoluciones"]).entries, []);
});

test("record cover lists patient facts, included sources and notes", () => {
  const cover = clinical.buildRecordCover({
    patient: { patientName: "Paciente Sintetico Prueba", rutFormatted: "12.345.678-5" },
    nodeName: "Hospital Sintetico",
    periodLabel: "Último año",
    selection: ["adjuntos", "evoluciones"],
    attentionCount: 3,
    notes: ["Laboratorio no incluido: SYSLAB sin configurar.", ""],
  });
  assert.equal(cover.title, "Ficha clínica");
  assert.equal(cover.subtitle, "Hospital Sintetico · Eloísa");
  const facts = Object.fromEntries(cover.facts);
  assert.equal(facts.Paciente, "Paciente Sintetico Prueba");
  assert.equal(facts.Incluye, "Evoluciones y atenciones, Archivos adjuntos");
  assert.equal(facts["Atenciones en el período"], "3");
  assert.equal(facts.Edad, undefined);
  assert.equal(cover.notes.length, 2);
  assert.equal(clinical.buildRecordExportFileName("Paciente Sintetico Prueba"), "Ficha_Clinica_paciente_sintetico_prueba.pdf");
});

test("encounter text parts render into one PDF with cover, index and page numbers", async () => {
  const PDFLib = loadBundledPdfLib();
  const history = makeHistory().map((att, index) => ({
    ...att,
    antecedentes: {
      ...att.antecedentes,
      alergias: index === 0 ? [{ text: "Penicilina" }] : [{ text: "penicilina" }],
    },
  }));
  const parts = clinical.buildEncounterTextParts(history);
  assert.deepEqual(parts.map((p) => p.label), [
    "Antecedentes consolidados",
    "Atenciones 2026",
    "Atenciones 2025",
    "Atenciones 2022",
  ]);
  assert.equal(parts[1].detail, "1 atención");
  assert.deepEqual(clinical.collectConsolidatedAntecedentes(history).alergias, ["Penicilina"]);
  assert.deepEqual(clinical.buildEncounterTextParts([]), []);

  const official = await makeSyntheticPdf(PDFLib, { pages: 2, marker: "Receta sintetica" });
  const result = await clinical.mergePdfParts({
    pdfLib: PDFLib,
    parts: [...parts, { bytes: official, label: "Crónica", group: "Recetas", detail: "03-12-2026" }],
    cover: clinical.buildRecordCover({
      patient: { patientName: "Paciente Sintetico Prueba" },
      selection: ["evoluciones", "recetas"],
    }),
    pageNumbers: true,
    footerLabel: "Ficha clínica · Paciente Sintetico Prueba",
  });
  assert.equal(result.skipped.length, 0);
  assert.equal(result.included.length, 5);
  // 1 cover/index page + 4 generated text sections + 2 official pages.
  assert.equal(result.pageCount, 7);
  assert.equal(result.included[4].startPage, 6);
  const reopened = await PDFLib.PDFDocument.load(result.bytes);
  assert.equal(reopened.getPageCount(), 7);
});

test("clinical sources are fail-closed and never prompt when a service is not ready", async () => {
  const att = makeAttention();
  assert.ok(Number.isNaN(parseLooseDate("sin fecha")));
  assert.equal(parseLooseDate("05-11-2026 10:00"), new Date(2026, 10, 5).getTime());
  assert.equal(parseLooseDate("2026-11-05T10:00"), new Date(2026, 10, 5).getTime());

  const noToken = makeSources({
    getSyslabConfig: async () => ({ baseUrl: "https://syslab.test", token: "", originPattern: "" }),
  });
  const labAccess = await noToken.sources.checkLabAccess();
  assert.equal(labAccess.ok, false);
  assert.match(labAccess.reason, /sin configurar/);
  assert.equal((await noToken.sources.listLabOrders(att)).ok, false);
  assert.equal((await noToken.sources.getLabResults(att)).ok, false);
  assert.deepEqual(noToken.calls, []);

  const noPermission = makeSources({ hasSyslabPermission: async () => false, hasMmradPermission: async () => false });
  assert.match((await noPermission.sources.checkLabAccess()).reason, /sin permiso/);
  assert.match((await noPermission.sources.checkImagingAccess()).reason, /sin permiso/);
  assert.equal((await noPermission.sources.listImagingReports(att)).ok, false);
  assert.deepEqual(noPermission.calls, []);

  const failing = makeSources({ searchSyslabExams: async () => ({ ok: false, error: "Puente caído" }) });
  assert.deepEqual(await failing.sources.listLabOrders(att), { ok: false, reason: "Puente caído" });
  assert.equal((await makeSources().sources.listLabOrders({})).ok, false);
});

test("clinical sources read lab results and imaging reports once and cache them", async () => {
  const att = makeAttention();
  const { sources, calls } = makeSources();

  const labs = await sources.getLabResults(att, { maxOrders: 1 });
  assert.equal(labs.ok, true);
  assert.equal(labs.entries.length, 1);
  assert.equal(labs.entries[0].date, "01/12/2026");
  assert.equal(labs.entries[0].abnormal.length, 1);
  assert.match(labs.entries[0].abnormal[0], /^Creatinina 1,8 mg\/dL \(alto; ref 0,60 - 1,10\)$/);
  assert.match(labs.entries[0].summary, /Crea/i);
  await sources.getLabResults(att, { maxOrders: 1 });
  assert.deepEqual(calls.filter((c) => c[0].startsWith("lab")), [["lab-search", "12345678"], ["lab-details", 1]]);

  const listed = await sources.listLabOrders(att);
  const since = new Date(2026, 0, 1).getTime();
  assert.deepEqual(sources.filterLabOrdersSince(listed.orders, since).map((o) => o.id), ["o1"]);
  const pdf = await sources.fetchLabOrderPdf(listed.orders[0], listed.config);
  assert.equal(Buffer.from(pdf).toString(), "%PDF-sintetico");

  const imaging = await sources.listImagingReports(att);
  assert.equal(imaging.ok, true);
  // Plain radiographs carry no radiologist report: only the CT is offered.
  assert.equal(imaging.reports.length, 1);
  assert.equal(imaging.reports[0].date, "05-11-2026 10:00");
  assert.deepEqual(sources.filterImagingReportsSince(imaging.reports, new Date(2027, 0, 1).getTime()), []);
  assert.equal(Buffer.from(await sources.fetchImagingReportPdf(imaging.reports[0])).toString(), "%PDF-mmrad");
  await assert.rejects(() => sources.fetchImagingReportPdf({ pdfUrl: "" }), /sin PDF/);

  const texts = await sources.getImagingReports(att);
  assert.equal(texts.entries.length, 1);
  assert.match(texts.entries[0].text, /Estudio normal/);
  await sources.listImagingReports(att);
  assert.equal(calls.filter((c) => c[0] === "mmrad-search").length, 1);

  sources.clear();
  await sources.listImagingReports(att);
  assert.equal(calls.filter((c) => c[0] === "mmrad-search").length, 2);
  assert.deepEqual(describeAbnormalFindings({ findings: [] }), []);
});

test("collectRecordExport gathers every selected source and reports what was left out", async () => {
  const history = makeHistory();
  const att = history[0];
  const { sources } = makeSources();
  const fetched = [];
  const progress = [];
  const period = clinical.resolveRecordExportPeriod("all");

  const collected = await collectRecordExport({
    att,
    selection: clinical.RECORD_EXPORT_SOURCES.map((s) => s.id),
    period,
    clinical,
    session: { nodeName: "Hospital Sintetico", doctorName: "Dr. Sintetico" },
    setProgress: (text) => progress.push(text),
    loadHistory: async () => ({ ok: true, attentions: history }),
    fetchDocBytes: async (doc) => {
      fetched.push(`${doc.kind}:${doc.id}`);
      return new Uint8Array([1]);
    },
    loadExtras: async () => ({
      attachments: clinical.normalizePatientAttachments([
        { Id: 1, NombreArchivo: "eco_abdominal.pdf", PathAzure: "5576/a/eco_abdominal.pdf", Fecha: "20261101 100000" },
      ]),
    }),
    clinicalSources: sources,
  });

  const groups = [...new Set(collected.items.map((item) => item.group))];
  assert.deepEqual(groups, [
    "Evoluciones y atenciones",
    "Recetas",
    "Órdenes de atención",
    "Interconsultas",
    "Órdenes de examen",
    "Laboratorio",
    "Laboratorio Exalab",
    "Informes de imágenes",
    "Archivos adjuntos",
  ]);
  assert.equal(collected.items.filter((item) => typeof item.write === "function").length, 3);
  assert.equal(collected.items.filter((item) => item.group === "Laboratorio").length, 2);
  const facts = Object.fromEntries(collected.cover.facts);
  assert.equal(facts["Atenciones en el período"], "3");
  assert.match(facts.Incluye, /Laboratorio, Laboratorio Exalab, Informes de imágenes, Archivos adjuntos$/);
  assert.equal(facts["Emitido por"], "Dr. Sintetico");
  assert.ok(progress.some((text) => /SYSLAB/.test(text)));

  // Nothing is downloaded while planning; loaders run only when the bundler asks.
  assert.deepEqual(fetched, []);
  await collected.items.find((item) => item.group === "Recetas").load();
  await collected.items.find((item) => item.group === "Archivos adjuntos").load();
  assert.deepEqual(fetched, ["receta:801", "adjunto:5576/a/eco_abdominal.pdf"]);

  // An optional source that is not ready is skipped and explained on the cover.
  const offline = makeSources({ hasSyslabPermission: async () => false, hasMmradPermission: async () => false });
  const partial = await collectRecordExport({
    att,
    selection: ["recetas", "laboratorio", "imagenes"],
    period: clinical.resolveRecordExportPeriod("1y", new Date(2026, 11, 6).getTime()),
    clinical,
    loadHistory: async () => ({ ok: true, attentions: history }),
    fetchDocBytes: async () => new Uint8Array([1]),
    loadExtras: async () => null,
    clinicalSources: offline.sources,
  });
  assert.deepEqual(partial.items.map((item) => item.label), ["Crónica"]);
  assert.equal(Object.fromEntries(partial.cover.facts).Incluye, "Recetas");
  assert.ok(partial.cover.notes.some((note) => /^Laboratorio no incluido: SYSLAB sin permiso/.test(note)));
  assert.ok(partial.cover.notes.some((note) => /^Informes de imágenes no incluidos: MMRAD sin permiso/.test(note)));

  await assert.rejects(
    () =>
      collectRecordExport({
        att,
        selection: ["recetas"],
        period,
        clinical,
        loadHistory: async () => ({ ok: false, error: "Sesión expirada" }),
        fetchDocBytes: async () => new Uint8Array(),
        loadExtras: async () => null,
        clinicalSources: sources,
      }),
    /Sesión expirada/
  );
});

test("full record includes Exalab folios with their identity check, by period, and explains when Exalab is not ready", async () => {
  const history = makeHistory();
  const att = history[0];
  const base = {
    att,
    selection: ["exalab"],
    clinical,
    loadHistory: async () => ({ ok: true, attentions: history }),
    fetchDocBytes: async () => new Uint8Array([1]),
    loadExtras: async () => null,
  };
  const now = new Date(2026, 11, 6).getTime();

  // Whole record: both folios, newest first, described for the index.
  const all = makeSources();
  const progress = [];
  const whole = await collectRecordExport({
    ...base,
    period: clinical.resolveRecordExportPeriod("all", now),
    clinicalSources: all.sources,
    setProgress: (text) => progress.push(text),
  });
  assert.ok(progress.some((text) => /Exalab/.test(text)));
  assert.deepEqual(
    whole.items.map((item) => [item.group, item.label, item.detail]),
    [
      ["Laboratorio Exalab", "Folio 1002 · HEMOGRAMA, CREATININA", "01-12-2026 · Laboratorio Sintetico"],
      ["Laboratorio Exalab", "Folio 1001 · PERFIL LIPIDICO", "10-03-2024 · Laboratorio Sintetico"],
    ]
  );
  assert.equal(Object.fromEntries(whole.cover.facts).Incluye, "Laboratorio Exalab");
  assert.deepEqual(all.calls.at(-1), ["exalab-search", "12345678-5", "2000-01-01", "2026-12-06"]);

  // Nothing is downloaded while planning; each PDF is verified against the attention's RUN when loaded.
  assert.equal(all.calls.some(([kind]) => kind === "exalab-pdf"), false);
  const bytes = await whole.items[0].load();
  assert.equal(new TextDecoder().decode(bytes), "%PDF-exalab");
  assert.deepEqual(all.calls.at(-1), ["exalab-pdf", "1002", "12345678-5"]);
  // A folio that fails the identity check is refused: the bundler lists it as omitted.
  await assert.rejects(() => whole.items[1].load(), /no coincide con el paciente/);

  // Last year: only the folio inside the period is asked for.
  const year = makeSources();
  const recent = await collectRecordExport({
    ...base,
    period: clinical.resolveRecordExportPeriod("1y", now),
    clinicalSources: year.sources,
  });
  assert.deepEqual(recent.items.map((item) => item.label), ["Folio 1002 · HEMOGRAMA, CREATININA"]);
  assert.deepEqual(year.calls.at(-1), ["exalab-search", "12345678-5", "2025-12-06", "2026-12-06"]);

  // More folios than the cap: the newest are kept and the cover says so.
  const many = Array.from({ length: 12 }, (_, i) => exalabFolio(String(2000 + i), "2026-11-01", "ORINA COMPLETA"));
  const crowded = makeSources({ exalabClient: { ...makeExalabClient([]), searchExalab: async () => many } });
  const capped = await collectRecordExport({
    ...base,
    period: clinical.resolveRecordExportPeriod("all", now),
    clinicalSources: crowded.sources,
  });
  assert.equal(capped.items.length, clinical.RECORD_EXPORT_LIMITS.exalab);
  assert.ok(capped.cover.notes.some((note) => /^Laboratorio Exalab: se incluyeron los 10 más recientes de 12/.test(note)));

  // Not ready: no permission never touches the portal; no session is explained on the cover.
  const denied = makeSources({ hasExalabPermission: async () => false });
  assert.match((await denied.sources.checkExalabAccess()).reason, /sin permiso/);
  const without = await collectRecordExport({
    ...base,
    period: clinical.resolveRecordExportPeriod("all", now),
    clinicalSources: denied.sources,
  });
  assert.deepEqual(without.items, []);
  assert.ok(without.cover.notes.some((note) => /^Laboratorio Exalab no incluido: Exalab sin permiso/.test(note)));
  assert.equal(denied.calls.some(([kind]) => String(kind).startsWith("exalab")), false);

  const loggedOutCalls = [];
  const loggedOut = makeSources({ exalabClient: makeExalabClient(loggedOutCalls, { session: false }) });
  assert.match((await loggedOut.sources.checkExalabAccess()).reason, /ClaveÚnica/);
  assert.deepEqual(loggedOutCalls, [["exalab-session"]], "the readiness probe names no patient");
  const noSession = await collectRecordExport({
    ...base,
    period: clinical.resolveRecordExportPeriod("all", now),
    clinicalSources: loggedOut.sources,
  });
  assert.ok(noSession.cover.notes.some((note) => /^Laboratorio Exalab no incluido: Abre Exalab e ingresa con ClaveÚnica/.test(note)));
  assert.equal((await makeSources().sources.checkExalabAccess()).ok, true);

  assert.deepEqual(clinical.describeExalabFolio({ id: "7", date: "", exams: "", laboratory: "" }), { label: "Folio 7", detail: "" });
  assert.equal(clinical.describeExalabFolio({ id: "8", exams: "A".repeat(80) }).label.length, "Folio 8 · ".length + 60);
});

test("fetchFullPatientHistory normalizes history rows as document-hydrated encounters", async () => {
  const payloads = [];
  const expired = [];
  const store = {
    state: { patientContext: { idUsuario: 9001 }, detailCache: new LruCache(5) },
    computeDateRange: () => ({ fromDate: "20101206 000000", toDate: "20261206 235959" }),
  };
  const att = makeAttention();
  const ok = await fetchFullPatientHistory({
    store,
    clinical,
    att,
    abortKey: "recordExport",
    callBridge: async (payload) => {
      payloads.push(payload);
      return {
        ok: true,
        idUsuario: 9001,
        attentions: [rawAttention({ Id: 1, Fecha: "20250101 100000" }), rawAttention({ Id: 2 }), null],
      };
    },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.attentions.map((a) => a.id), [2, 1]);
  assert.ok(ok.attentions.every((a) => a.docsHydrated && a.idUsuario === 9001));
  assert.equal(payloads[0].action, clinical.ACTIONS.FETCH_PATIENT_HISTORY);
  assert.equal(payloads[0].abortKey, "recordExport");
  assert.equal(payloads[0].idUsuario, 9001);

  const failed = await fetchFullPatientHistory({
    store,
    clinical,
    att,
    onSessionExpired: (msg) => expired.push(msg),
    callBridge: async () => ({ ok: false, code: clinical.ERROR_CODES.SESSION_EXPIRED, error: "Sesión expirada" }),
  });
  assert.deepEqual(failed, { ok: false, error: "Sesión expirada" });
  assert.deepEqual(expired, ["Sesión expirada"]);
});

test("record export dialog toggles sources, disables unavailable ones and generates through the bundler", async () => {
  installFakeDom();
  const modalEl = createFakeElement("div");
  modalEl.classList.add("hidden");
  const merged = [];
  const { sources } = makeSources({ hasMmradPermission: async () => false });
  const history = makeHistory();
  const modal = createRecordExportModal({
    modalEl,
    clinical,
    store: {
      state: { patientContext: null, detailCache: new LruCache(5) },
      computeDateRange: () => ({ fromDate: "a", toDate: "b" }),
    },
    callBridge: async () => ({ ok: true, attentions: [rawAttention()] }),
    pdfViewer: { fetchDocBytes: async () => new Uint8Array([1]) },
    pdfBundler: { openMerged: (opts) => merged.push(opts) },
    patientExtras: { load: async () => null },
    clinicalSources: sources,
  });

  assert.equal(modal.isOpen(), false);
  modal.open(history[0], { nodeName: "Hospital Sintetico" });
  assert.equal(modal.isOpen(), true);
  assert.match(collectText(modalEl), /Ficha completa en un PDF/);
  assert.match(collectText(modalEl), /Paciente Sintetico Prueba/);
  // External sources stay disabled until their access check answers.
  assert.equal(modalEl.querySelector('[data-record-source="laboratorio"]').disabled, true);
  await tick();
  assert.equal(modalEl.querySelector('[data-record-source="laboratorio"]').disabled, false);
  assert.equal(modalEl.querySelector('[data-record-source="imagenes"]').disabled, true);
  assert.match(collectText(modalEl), /MMRAD sin permiso de acceso/);
  const exalabBox = modalEl.querySelector('[data-record-source="exalab"]');
  assert.deepEqual([exalabBox.disabled, exalabBox.checked], [false, true], "Exalab is offered and ticked once its session answers");
  assert.match(collectText(modalEl), /Laboratorio Exalab/);
  assert.match(collectText(modalEl), /10 folios de Exalab/);

  const periodChip = modalEl.querySelector('[data-record-period="all"]');
  assert.equal(periodChip.getAttribute("aria-pressed"), "false");
  periodChip.click();
  assert.equal(modalEl.querySelector('[data-record-period="all"]').getAttribute("aria-pressed"), "true");

  for (const id of ["evoluciones", "ordenes", "interconsultas", "examenes", "laboratorio", "exalab", "adjuntos"]) {
    const box = modalEl.querySelector(`[data-record-source="${id}"]`);
    box.checked = false;
    box.dispatch("change");
  }
  assert.equal(modalEl.querySelector('[data-record-export="generate"]').disabled, false);
  const rx = modalEl.querySelector('[data-record-source="recetas"]');
  rx.checked = false;
  rx.dispatch("change");
  assert.equal(modalEl.querySelector('[data-record-export="generate"]').disabled, true);
  assert.match(collectText(modalEl), /Marca al menos una fuente/);
  const rxAgain = modalEl.querySelector('[data-record-source="recetas"]');
  rxAgain.checked = true;
  rxAgain.dispatch("change");

  modalEl.querySelector('[data-record-export="generate"]').click();
  assert.equal(modal.isOpen(), false);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].pageNumbers, true);
  assert.equal(merged[0].fileName, "Ficha_Clinica_paciente_sintetico_prueba.pdf");
  assert.match(merged[0].footerLabel, /^Ficha clínica · Paciente Sintetico Prueba/);
  const collected = await merged[0].items({ setProgress: () => {} });
  assert.deepEqual(collected.items.map((item) => item.group), ["Recetas"]);
  assert.equal(Object.fromEntries(collected.cover.facts)["Período"], "Toda la ficha");

  // The choice is remembered for the next export in this panel session.
  modal.open(history[0], null);
  await tick();
  assert.equal(modalEl.querySelector('[data-record-period="all"]').getAttribute("aria-pressed"), "true");
  assert.equal(modalEl.querySelector('[data-record-source="evoluciones"]').checked, false);
  modalEl.querySelector('[data-record-export="close"]').click();
  assert.equal(modal.isOpen(), false);
  assert.equal(modalEl.children.length, 0);
});

test("full record export produces a real merged PDF end to end through the bundler", async () => {
  const PDFLib = loadBundledPdfLib();
  const official = await makeSyntheticPdf(PDFLib, { pages: 1, marker: "Documento oficial sintetico" });
  const history = makeHistory();
  const { sources } = makeSources({
    fetchSyslabPdf: async () => ({ ok: true, base64: Buffer.from(official).toString("base64") }),
    fetchMmradPdf: async () => ({ ok: false, error: "Informe no disponible" }),
  });
  let opened = null;
  const bundler = createPdfBundler({
    pdfViewer: {
      openAsyncPdf: async ({ loadPdf }) => {
        opened = await loadPdf({ setProgress: () => {}, isCurrent: () => true });
      },
    },
    loadPdfLib: async () => PDFLib,
    clinical,
  });
  const period = clinical.resolveRecordExportPeriod("all");
  await bundler.openMerged({
    title: "Ficha completa · Paciente Sintetico Prueba",
    fileName: "Ficha_Clinica_paciente_sintetico_prueba.pdf",
    pageNumbers: true,
    footerLabel: "Ficha clínica",
    items: ({ setProgress }) =>
      collectRecordExport({
        att: history[0],
        selection: ["evoluciones", "recetas", "laboratorio", "imagenes"],
        period,
        clinical,
        setProgress,
        loadHistory: async () => ({ ok: true, attentions: history }),
        fetchDocBytes: async () => official,
        loadExtras: async () => null,
        clinicalSources: sources,
      }),
  });
  assert.equal(opened.ok, true);
  // 3 text sections + 3 recetas + 2 lab orders; the MMRAD report failed and is listed as skipped.
  assert.match(opened.title, /8 documentos · \d+ pág\. · 1 no incluido$/);
  assert.match(opened.notice, /PDF unido sin 1 documento/);
  const doc = await PDFLib.PDFDocument.load(opened.bytes);
  assert.ok(doc.getPageCount() >= 9);
});
