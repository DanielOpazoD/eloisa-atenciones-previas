import test from "node:test";
import assert from "node:assert/strict";
import {
  detectBinaryKind,
  mergePdfParts,
  describeMergeResult,
  wrapPdfText,
  splitPdfParagraphs,
  createPdfTextFlow,
} from "../lib/clinical/index.js";
import { loadBundledPdfLib, makeSyntheticPdf, TINY_PNG } from "./helpers/pdf-lib.mjs";

const PDFLib = loadBundledPdfLib();

test("detectBinaryKind sniffs PDF, JPEG and PNG by magic bytes and rejects the rest", async () => {
  const pdf = await makeSyntheticPdf(PDFLib);
  assert.equal(detectBinaryKind(pdf), "pdf");
  assert.equal(detectBinaryKind(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength)), "pdf");
  assert.equal(detectBinaryKind(TINY_PNG), "png");
  assert.equal(detectBinaryKind(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00])), "jpeg");
  assert.equal(detectBinaryKind(new TextEncoder().encode("<html>sesion expirada</html>")), "");
  assert.equal(detectBinaryKind(null), "");
  assert.equal(detectBinaryKind(new Uint8Array(2)), "");
  // Scanner output sometimes prefixes a BOM before the PDF header.
  const withBom = new Uint8Array(pdf.length + 3);
  withBom.set([0xef, 0xbb, 0xbf], 0);
  withBom.set(pdf, 3);
  assert.equal(detectBinaryKind(withBom), "pdf");
});

test("mergePdfParts joins official PDFs in order and keeps every page", async () => {
  const first = await makeSyntheticPdf(PDFLib, { pages: 2, marker: "Orden A" });
  const second = await makeSyntheticPdf(PDFLib, { pages: 3, marker: "Orden B" });
  const result = await mergePdfParts({
    pdfLib: PDFLib,
    parts: [
      { bytes: first, label: "Orden 01-10-2026" },
      { bytes: second, label: "Orden 05-10-2026" },
    ],
  });

  const parsed = await PDFLib.PDFDocument.load(result.bytes);
  assert.equal(parsed.getPageCount(), 5);
  assert.equal(result.pageCount, 5);
  assert.deepEqual(
    result.included.map((item) => [item.label, item.pages, item.startPage]),
    [
      ["Orden 01-10-2026", 2, 1],
      ["Orden 05-10-2026", 3, 3],
    ]
  );
  assert.deepEqual(result.skipped, []);
  assert.equal(describeMergeResult(result), "2 documentos · 5 pág.");
});

test("mergePdfParts skips unreadable parts instead of failing the bundle", async () => {
  const good = await makeSyntheticPdf(PDFLib, { pages: 1 });
  const result = await mergePdfParts({
    pdfLib: PDFLib,
    parts: [
      { bytes: good, label: "Receta" },
      { bytes: null, label: "Orden sin respuesta", error: "Token SYSLAB rechazado" },
      { bytes: new TextEncoder().encode("no soy un pdf"), label: "Adjunto DOCX" },
      { bytes: new TextEncoder().encode("%PDF-1.4 truncado"), label: "PDF corrupto" },
      { bytes: TINY_PNG, label: "Imagen escaneada" },
    ],
  });

  assert.equal(result.pageCount, 2, "1 official page + 1 image page");
  assert.deepEqual(
    result.included.map((item) => item.label),
    ["Receta", "Imagen escaneada"]
  );
  assert.deepEqual(
    result.skipped.map((item) => [item.label, item.reason]),
    [
      ["Orden sin respuesta", "Token SYSLAB rechazado"],
      ["Adjunto DOCX", "Formato no compatible para unir (solo PDF, JPG o PNG)"],
      ["PDF corrupto", "PDF ilegible o protegido"],
    ]
  );
  assert.equal(describeMergeResult(result), "2 documentos · 2 pág. · 3 no incluidos");
});

test("mergePdfParts fails closed when nothing is mergeable", async () => {
  await assert.rejects(
    () =>
      mergePdfParts({
        pdfLib: PDFLib,
        parts: [{ bytes: null, label: "Orden", error: "Sin conexión con SYSLAB" }],
      }),
    /No hay documentos válidos para unir \(Sin conexión con SYSLAB\)/
  );
  await assert.rejects(() => mergePdfParts({ pdfLib: null, parts: [] }), /pdf-lib no está disponible/);
});

test("mergePdfParts builds cover, index with final page numbers and a running footer", async () => {
  const rx = await makeSyntheticPdf(PDFLib, { pages: 2, marker: "Receta" });
  const lab = await makeSyntheticPdf(PDFLib, { pages: 1, marker: "Laboratorio" });
  const result = await mergePdfParts({
    pdfLib: PDFLib,
    cover: {
      title: "Ficha clínica completa",
      subtitle: "Paciente Sintetico Prueba",
      facts: [
        ["RUN", "12.345.678-5"],
        ["Generado", "06-12-2026 10:00"],
      ],
      notes: ["Documento generado desde el panel; verifique contra la ficha oficial."],
    },
    pageNumbers: true,
    footerLabel: "Paciente Sintetico Prueba · 12.345.678-5",
    parts: [
      {
        label: "Evoluciones",
        group: "Atenciones",
        write: (flow) => {
          flow.newPage();
          flow.heading("01-10-2026 · Control médico");
          flow.label("Anamnesis");
          flow.paragraph("Paciente refiere mejoría.\nSin fiebre desde hace 48 horas.");
          flow.bullet("Paracetamol 500 mg cada 8 horas por 3 días");
        },
      },
      { bytes: rx, label: "Receta crónica", group: "Recetas", detail: "01-10-2026" },
      { bytes: lab, label: "Orden SYSLAB", group: "Laboratorio" },
      { bytes: null, label: "Informe TAC", group: "Imágenes", error: "Sin permiso para MMRAD" },
    ],
  });

  const parsed = await PDFLib.PDFDocument.load(result.bytes);
  assert.equal(parsed.getPageCount(), result.pageCount);
  // cover/index (1) + evoluciones (1) + receta (2) + lab (1)
  assert.equal(result.pageCount, 5);
  assert.deepEqual(
    result.included.map((item) => [item.group, item.label, item.startPage]),
    [
      ["Atenciones", "Evoluciones", 2],
      ["Recetas", "Receta crónica", 3],
      ["Laboratorio", "Orden SYSLAB", 5],
    ]
  );
  assert.deepEqual(result.skipped, [
    { label: "Informe TAC", group: "Imágenes", reason: "Sin permiso para MMRAD" },
  ]);
  assert.equal(parsed.getCreator(), "Atenciones previas Eloísa");
});

test("mergePdfParts keeps index page numbers right when the index itself spans pages", async () => {
  const one = await makeSyntheticPdf(PDFLib, { pages: 1 });
  const parts = Array.from({ length: 90 }, (_, i) => ({
    bytes: one,
    label: `Documento sintetico ${i + 1}`,
    group: i < 45 ? "Recetas" : "Laboratorio",
  }));
  const result = await mergePdfParts({ pdfLib: PDFLib, cover: { title: "Ficha clínica completa" }, parts });
  const frontPages = result.pageCount - 90;
  assert.ok(frontPages >= 2, `index should overflow to a second page (got ${frontPages})`);
  assert.equal(result.included[0].startPage, frontPages + 1);
  assert.equal(result.included[89].startPage, frontPages + 90);
});

test("wrapPdfText wraps by real font width and hard-splits overlong tokens", async () => {
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  const lines = wrapPdfText(font, "Paciente sintético con evolución favorable — sin fiebre “hoy”…", 10, 120);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(font.widthOfTextAtSize(line, 10) <= 120, line);
  assert.equal(lines.join(" "), 'Paciente sintético con evolución favorable - sin fiebre "hoy"...');

  const long = wrapPdfText(font, "A".repeat(200), 10, 100);
  assert.ok(long.length > 2);
  for (const line of long) assert.ok(font.widthOfTextAtSize(line, 10) <= 100);
  assert.equal(long.join(""), "A".repeat(200));

  assert.deepEqual(wrapPdfText(font, "   ", 10, 100), []);
  assert.deepEqual(splitPdfParagraphs("uno\n\n dos \r\ntres"), ["uno", "dos", "tres"]);
});

test("createPdfTextFlow paginates long clinical text and never draws below the footer reserve", async () => {
  const doc = await PDFLib.PDFDocument.create();
  const flow = await createPdfTextFlow({ pdfLib: PDFLib, doc });
  flow.newPage();
  flow.title("Evoluciones");
  for (let i = 0; i < 160; i += 1) {
    flow.paragraph(`Evolución sintética ${i + 1}: paciente estable, sin cambios relevantes en el examen físico.`);
  }
  assert.ok(flow.pages.length >= 3, `expected several pages, got ${flow.pages.length}`);
  assert.equal(doc.getPageCount(), flow.pages.length);
  const bytes = await doc.save();
  assert.equal(detectBinaryKind(bytes), "pdf");
});
