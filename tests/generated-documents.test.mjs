import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildGeneratedDocumentHtml,
  GENERATED_DOCUMENTS,
  getDocumentPatient,
  isDocumentImageAllowed,
  matchesDocumentAttention,
} from "../lib/clinical/document-generator.js";

const attention = {
  id: 12,
  idUsuario: 41,
  patientName: "Pacienta Clínica de Prueba",
  rutFormatted: "12.345.678-0",
  birthDateRaw: "1981-05-14",
};
const patient = getDocumentPatient(attention);
const signature = { kind: "signature", dataUrl: "data:image/png;base64,AAA=" };
const officialStamp = { kind: "stamp", dataUrl: "data:image/png;base64,AAB=" };
const neutralStamp = { ...officialStamp, dataUrl: "data:image/png;base64,AAC=", neutral: true };

function logoData(file) {
  const source = readFileSync(new URL("../icons/" + file, import.meta.url), "utf8").trim();
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
}

function htmlFor(type, variant, fields, stamp = officialStamp) {
  return buildGeneratedDocumentHtml({
    type, variant, fields, patient, professional: "Profesional de Prueba", date: "2026-12-06",
    logoUrl: logoData(variant === "hhr" ? "hhr-logo.svg" : "moai.svg"), signature, stamp,
  });
}

test("the document chooser exposes exactly the three requested templates", () => {
  assert.deepEqual(Object.keys(GENERATED_DOCUMENTS), ["orden_externa", "receta_externa", "informe_medico"]);
});

for (const [type, template] of Object.entries(GENERATED_DOCUMENTS)) {
  test(template.title + " renders a stable document body with both headers", () => {
    const fields = Object.fromEntries(template.fields.map(({ key }, index) => [key, "Contenido " + (index + 1)]));
    const hhr = htmlFor(type, "hhr", fields);
    const neutral = htmlFor(type, "neutral", fields);
    assert.match(hhr, /Servicio de Salud Metropolitano Oriente<strong>Hospital Hanga Roa<\/strong>/);
    assert.match(hhr, /alt="Hospital Hanga Roa"/);
    assert.match(neutral, /alt="Moái"/);
    assert.doesNotMatch(neutral, /Hospital Hanga Roa|Servicio de Salud Metropolitano Oriente/);
    for (const html of [hhr, neutral]) {
      assert.ok(html.includes(template.title.toLocaleUpperCase("es-CL")));
      assert.ok(html.includes(patient.name));
      assert.ok(html.includes(patient.run));
      assert.ok(html.includes("14-05-1981"));
      assert.ok(html.includes("06-12-2026"));
      assert.match(html, /<dt>Edad<\/dt><dd>45 años<\/dd>/);
      for (const label of template.fields.map((field) => field.label)) assert.ok(html.includes(label));
      for (const value of Object.values(fields)) assert.ok(html.includes(value));
      assert.match(html, /alt="Firma"/);
    }
    assert.match(hhr, /alt="Timbre"/);
    assert.doesNotMatch(neutral, /alt="Timbre"/);
    assert.match(htmlFor(type, "neutral", fields, neutralStamp), /alt="Timbre"/);
  });
}

test("the patient must be identified and matches both the encounter and known patient identifiers", () => {
  assert.equal(getDocumentPatient({ id: 2, patientName: "Paciente sin identificador" }), null);
  assert.ok(getDocumentPatient({ ...attention, id: -34, rutFormatted: "" }));
  assert.equal(matchesDocumentAttention(patient, { ...attention, rutFormatted: "123456780" }), true);
  assert.equal(matchesDocumentAttention(patient, { ...attention, id: 8 }), false);
  assert.equal(matchesDocumentAttention(patient, { ...attention, idUsuario: 99 }), false);
  assert.equal(matchesDocumentAttention(patient, { ...attention, rutFormatted: "14.444.444-0" }), false);
});

test("document content remains plain text and graphics only accept local raster data", () => {
  const html = htmlFor("informe_medico", "neutral", { historia: '<b title="x">Texto</b>' });
  assert.match(html, /&lt;b title=&quot;x&quot;&gt;Texto&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b title=/);
  assert.equal(isDocumentImageAllowed({ kind: "signature", dataUrl: "https://example.invalid/firma.png" }, "signature", "hhr"), false);
  assert.equal(isDocumentImageAllowed(officialStamp, "stamp", "neutral"), false);
  assert.equal(isDocumentImageAllowed(neutralStamp, "stamp", "neutral"), true);
});
