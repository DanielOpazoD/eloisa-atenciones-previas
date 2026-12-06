import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DOCUMENT_PAGE_SIZES,
  GENERATED_DOCUMENTS,
  appendSnippetToText,
  buildGeneratedDocumentHtml,
  computePlacedImageBox,
  createDefaultDocumentSections,
  extractDocumentPrefillSnippets,
  getDocumentPatient,
  isDocumentImageAllowed,
  isEmbeddedDocumentLogo,
  matchesDocumentAttention,
  normalizeImagePlacement,
  resolveDocumentPatientName,
  resolvePrintableSections,
} from "../lib/clinical/document-generator.js";
import { normalizeSigningProfile } from "../ui/document-signing-assets.js";
import { createDocumentGenerator } from "../ui/document-generator.js";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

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
  if (file.endsWith(".png")) {
    const raw = readFileSync(new URL("../icons/" + file, import.meta.url));
    return "data:image/png;base64," + raw.toString("base64");
  }
  const source = readFileSync(new URL("../icons/" + file, import.meta.url), "utf8").trim();
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source);
}

function htmlFor(type, variant, fieldsOrOpts = {}, stamp = officialStamp) {
  const isOpts =
    fieldsOrOpts &&
    typeof fieldsOrOpts === "object" &&
    ("sections" in fieldsOrOpts ||
      "fields" in fieldsOrOpts ||
      "pageSize" in fieldsOrOpts ||
      "patientNameOverride" in fieldsOrOpts ||
      "professionalSubtitle" in fieldsOrOpts);
  const opts = isOpts ? fieldsOrOpts : { fields: fieldsOrOpts };
  return buildGeneratedDocumentHtml({
    type,
    variant,
    patient,
    professional: "Profesional de Prueba",
    date: "2026-12-06",
    logoUrl: logoData(variant === "hhr" ? "hhr-logo.svg" : "tangata-manu.png"),
    signature,
    stamp,
    ...opts,
  });
}

test("the document chooser exposes exactly the three requested templates and A4/Carta sizes", () => {
  assert.deepEqual(Object.keys(GENERATED_DOCUMENTS), ["orden_externa", "receta_externa", "informe_medico"]);
  assert.deepEqual(Object.keys(DOCUMENT_PAGE_SIZES), ["a4", "letter"]);
});

for (const [type, template] of Object.entries(GENERATED_DOCUMENTS)) {
  test(template.title + " renders a stable document body with HHR SVG and Tangata Manu PNG headers", () => {
    const fields = Object.fromEntries(template.fields.map(({ key }, index) => [key, "Contenido " + (index + 1)]));
    const hhr = htmlFor(type, "hhr", fields);
    const neutral = htmlFor(type, "neutral", fields);
    assert.match(hhr, /Servicio de Salud Metropolitano Oriente<strong>Hospital Hanga Roa<\/strong>/);
    assert.match(hhr, /alt="Hospital Hanga Roa"/);
    assert.match(neutral, /alt="Tangata Manu"/);
    assert.match(neutral, /src="data:image\/png;base64,/);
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

test("supports printing in both A4 and Carta (Letter) page formats", () => {
  const a4Html = htmlFor("orden_externa", "hhr", {
    pageSize: "a4",
    fields: { solicitud: "Hemograma" },
  });
  const letterHtml = htmlFor("orden_externa", "neutral", {
    pageSize: "letter",
    fields: { solicitud: "Hemograma" },
  });
  assert.match(a4Html, /@page\{size:A4;margin:16mm\}/);
  assert.match(a4Html, /max-inline-size:210mm/);
  assert.match(letterHtml, /@page\{size:letter;margin:16mm\}/);
  assert.match(letterHtml, /max-inline-size:215\.9mm/);
});

test("dynamic sections support reordering, renaming, adding, deleting, and omitting empty headings on print", () => {
  const defaults = createDefaultDocumentSections("informe_medico");
  assert.equal(defaults.length, 4);

  const customSections = [
    { id: "s2", label: "Plan terapéutico", value: "Control en 15 días" },
    { id: "s1", label: "Antecedentes vacíos", value: "   " },
    { id: "s3", label: "Conclusión", value: "Paciente estable" },
  ];
  const html = htmlFor("informe_medico", "hhr", { sections: customSections });
  assert.ok(html.includes("Plan terapéutico"));
  assert.ok(html.includes("Conclusión"));
  assert.ok(!html.includes("Antecedentes vacíos"), "Empty sections must be omitted when another section has content");
  assert.ok(html.indexOf("Plan terapéutico") < html.indexOf("Conclusión"), "Custom section order must be preserved");

  // Blank form fallback: keeps headings if every section is empty
  const blank = resolvePrintableSections([
    { label: "Exámenes o procedimientos", value: "" },
    { label: "Indicación clínica", value: "" },
  ]);
  assert.equal(blank.length, 2);

  // Explicitly empty section array stays empty
  const noSectionsHtml = htmlFor("orden_externa", "hhr", { sections: [] });
  assert.doesNotMatch(noSectionsHtml, /class="clinical-section"/);
});

test("manual patient name override changes display only while preserving strict encounter identity matching", () => {
  const overridden = htmlFor("receta_externa", "neutral", {
    patientNameOverride: "Paciente Clínica Corregida",
    fields: { prescripcion: "Paracetamol 500 mg" },
  });
  assert.ok(overridden.includes("Paciente Clínica Corregida"));
  assert.ok(!overridden.includes(patient.name));
  assert.equal(resolveDocumentPatientName(patient, "   "), patient.name);

  // Canonical patient identity stays untouched for encounter/RUT verification
  assert.equal(matchesDocumentAttention(patient, { ...attention, rutFormatted: "123456780" }), true);
  assert.equal(matchesDocumentAttention(patient, { ...attention, id: 8 }), false);
  assert.equal(matchesDocumentAttention(patient, { ...attention, idUsuario: 99 }), false);
  assert.equal(matchesDocumentAttention(patient, { ...attention, rutFormatted: "14.444.444-0" }), false);
  assert.equal(getDocumentPatient({ id: 2, patientName: "Paciente sin identificador" }), null);
  assert.ok(getDocumentPatient({ ...attention, id: -34, rutFormatted: "" }));
});

test("renders optional professional subtitle safely and rejects unsafe logos or graphics", () => {
  const html = htmlFor("informe_medico", "neutral", {
    professionalSubtitle: "Medicina Interna · Reg. SIS 12345 <script>x</script>",
    fields: { historia: '<b title="x">Texto</b>' },
  });
  assert.match(html, /&lt;b title=&quot;x&quot;&gt;Texto&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b title=/);
  assert.match(html, /Medicina Interna · Reg\. SIS 12345 &lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);

  assert.equal(isEmbeddedDocumentLogo(logoData("hhr-logo.svg")), true);
  assert.equal(isEmbeddedDocumentLogo(logoData("tangata-manu.png")), true);
  assert.equal(isEmbeddedDocumentLogo("https://example.invalid/logo.png"), false);
  assert.equal(isEmbeddedDocumentLogo("data:text/html,<svg>"), false);

  assert.equal(
    isDocumentImageAllowed({ kind: "signature", dataUrl: "https://example.invalid/firma.png" }, "signature", "hhr"),
    false
  );
  assert.equal(isDocumentImageAllowed(officialStamp, "stamp", "neutral"), false);
  assert.equal(isDocumentImageAllowed(neutralStamp, "stamp", "neutral"), true);
});

test("extracts 1-click clinical prefill snippets from an attention and appends non-destructively", () => {
  const richAttention = {
    ...attention,
    diagnosticos: [
      { descripcion: "Hipertensión esencial" },
      { descripcion: "Hipertensión esencial" },
      { descripcion: "Diabetes mellitus tipo 2" },
    ],
    anamnesis: [
      {
        motivo: "Control crónico",
        historia: "Asintomática.\nPlan: Control con exámenes en 3 meses.",
      },
    ],
    indicaciones: [{ text: "Dieta hiposódica", extra: "" }],
    prescripciones: [
      { descripcion: "Losartán 50 mg: 1 comprimido cada 12 horas", suspendido: false },
      { descripcion: "Enalapril 10 mg", suspendido: true },
    ],
  };

  const snippets = extractDocumentPrefillSnippets(richAttention);
  const byKey = Object.fromEntries(snippets.map((s) => [s.key, s]));
  assert.deepEqual(Object.keys(byKey), ["diagnosticos", "anamnesis", "indicaciones", "recetas"]);
  assert.match(byKey.diagnosticos.text, /Hipertensión esencial/);
  assert.match(byKey.diagnosticos.text, /Diabetes mellitus tipo 2/);
  assert.match(byKey.anamnesis.text, /Control crónico/);
  assert.match(byKey.indicaciones.text, /Control con exámenes en 3 meses/);
  assert.match(byKey.indicaciones.text, /Dieta hiposódica/);
  assert.match(byKey.recetas.text, /Losartán 50 mg/);
  assert.doesNotMatch(byKey.recetas.text, /Enalapril/);

  // Non-destructive append + idempotent deduplication
  const first = appendSnippetToText("Nota previa del médico", byKey.diagnosticos.text);
  assert.match(first, /^Nota previa del médico\n\n- Hipertensión esencial/);
  const second = appendSnippetToText(first, byKey.diagnosticos.text);
  assert.equal(second, first);
});

test("normalizes placement bounds and legacy IndexedDB clinician profiles cleanly", () => {
  const placement = normalizeImagePlacement({
    signature: { x: 150, y: -10, width: 99 },
    stamp: { x: "bad", y: 50, width: 10 },
  });
  assert.deepEqual(placement, {
    signature: { x: 100, y: 0, width: 75 },
    stamp: { x: 8, y: 50, width: 18 },
  });
  const box = computePlacedImageBox(placement.signature, "signature");
  assert.equal(box.width, 75);
  assert.equal(box.left, 25);
  assert.equal(box.top, 0);

  const migrated = normalizeSigningProfile({ assets: [signature], defaults: { signature: "s1" } });
  assert.equal(migrated.assets.length, 1);
  assert.equal(migrated.preferredVariant, "hhr");
  assert.equal(migrated.preferredPageSize, "a4");
  assert.equal(migrated.professionalSubtitle, "");
  assert.deepEqual(migrated.placement, normalizeImagePlacement());
});

test("createDocumentGenerator edits live on the sheet: patient name, section reorder/delete/undo, prefill, Carta/Neutra, Vista limpia, and Cmd+P", async () => {
  const dom = installFakeDom();
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCss = globalThis.CSS;
  globalThis.requestAnimationFrame = (fn) => {
    fn(0);
    return 0;
  };
  globalThis.CSS = /** @type {any} */ ({ escape: (s) => String(s) });

  try {
    const dialog = /** @type {any} */ (createFakeElement("dialog"));
    dialog.open = false;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
      dialog.dispatch("close");
    };

    const richAttention = {
      ...attention,
      diagnosticos: [{ descripcion: "Hipertensión esencial" }],
      prescripciones: [{ descripcion: "Losartán 50 mg: 1 comprimido cada 12 horas", suspendido: false }],
    };
    let activeAttention = richAttention;
    let activeScreenPatient = { rutRaw: "12345678-0", name: attention.patientName };
    /** @type {any[]} */
    const printed = [];
    /** @type {any[]} */
    const savedPrefs = [];
    const profile = normalizeSigningProfile({
      assets: [signature, neutralStamp],
      defaults: { signature: "sig1", neutralStamp: "st1" },
      professionalSubtitle: "Medicina Interna · Reg. SIS 99999",
    });
    profile.assets[0] = { ...signature, id: "sig1", name: "Mi firma", neutral: false };
    profile.assets[1] = { ...neutralStamp, id: "st1", name: "Timbre neutro" };

    const generator = createDocumentGenerator({
      dialog,
      getContext: () => ({
        attention: activeAttention,
        scope: "clinician-1",
        screenPatient: activeScreenPatient,
      }),
      signingStore: /** @type {any} */ ({
        load: async () => profile,
        add: async () => profile,
        setDefault: async () => profile,
        remove: async () => profile,
        savePreferences: async (_scope, patch) => {
          savedPrefs.push(patch);
          return normalizeSigningProfile({ ...profile, ...patch });
        },
      }),
      loadLogo: async (variant) => logoData(variant === "hhr" ? "hhr-logo.svg" : "tangata-manu.png"),
      printHtml: (payload) => {
        printed.push(payload);
        return true;
      },
      showToast: () => {},
    });

    generator.open(richAttention, { doctorName: "Dra. Prueba" });
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Patch validity helper for fake date input
    const dateInput = dialog.querySelector(".paper-date-input");
    assert.ok(dateInput);
    dateInput.validity = { valid: true };
    dateInput.reportValidity = () => true;

    // 1. Edit patient name inline & verify Restaurar toggles cleanly
    const nameInput = dialog.querySelector(".paper-patient-name");
    const resetNameBtn = dialog.querySelector(".paper-reset-name-btn");
    assert.equal(resetNameBtn.hidden, true);
    nameInput.value = "Paciente Corregida";
    nameInput.dispatch("input");
    assert.equal(resetNameBtn.hidden, false);

    // 2. Click 1-click prefill chip (+ Diagnósticos) -> inserts into Indicación clínica
    const chips = dialog.querySelectorAll(".document-prefill-chip");
    assert.equal(chips.length, 2);
    chips[0].click();
    const bodiesAfterPrefill = dialog.querySelectorAll(".paper-section-body");
    assert.match(bodiesAfterPrefill[1].value, /Hipertensión esencial/);

    // 3. Reorder section 2 up to position 1
    const moveUpBtns = dialog
      .querySelectorAll(".paper-section-btn")
      .filter((btn) => btn.attributes.title === "Mover arriba");
    moveUpBtns[1].click();
    const titlesAfterMove = dialog.querySelectorAll(".paper-section-title").map((n) => n.value);
    assert.equal(titlesAfterMove[0], "Indicación clínica");

    // 4. Delete last section & restore via Deshacer
    const removeBtns = dialog
      .querySelectorAll(".paper-section-btn")
      .filter((btn) => btn.attributes.title === "Eliminar sección");
    const countBeforeDelete = removeBtns.length;
    removeBtns[countBeforeDelete - 1].click();
    assert.equal(dialog.querySelectorAll(".paper-section").length, countBeforeDelete - 1);
    const undoBtn = dialog.querySelector(".document-undo-btn");
    assert.ok(undoBtn);
    undoBtn.click();
    assert.equal(dialog.querySelectorAll(".paper-section").length, countBeforeDelete);

    // 5. Add a custom section
    const addBtn = dialog.querySelector(".paper-add-section-btn");
    addBtn.click();
    const sectionsAfterAdd = dialog.querySelectorAll(".paper-section");
    assert.equal(sectionsAfterAdd.length, countBeforeDelete + 1);
    const addedBody = dialog.querySelectorAll(".paper-section-body")[countBeforeDelete];
    addedBody.value = "Detalle personalizado";
    addedBody.dispatch("input");

    // 6. Switch to Neutral (Tangata Manu) + Carta (letter)
    const neutralRadio = dialog.querySelector('input[value="neutral"]');
    neutralRadio.checked = true;
    neutralRadio.dispatch("change");
    const letterRadio = dialog.querySelector('input[value="letter"]');
    letterRadio.checked = true;
    letterRadio.dispatch("change");

    // 7. Toggle Vista limpia -> omits untouched empty sections on screen
    const previewBtn = dialog.querySelector('[data-order-action="preview"]');
    previewBtn.click();
    const cleanSections = dialog.querySelectorAll(".paper-section.is-clean");
    assert.equal(cleanSections.length, 2, "Only the 2 populated sections should appear in Vista limpia");

    // 8. Print via Cmd+P keyboard shortcut
    dialog.dispatch("keydown", {
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      key: "p",
    });
    assert.equal(printed.length, 1);
    const outHtml = printed[0].html;
    assert.match(outHtml, /@page\{size:letter;margin:16mm\}/);
    assert.match(outHtml, /alt="Tangata Manu"/);
    assert.ok(outHtml.includes("Paciente Corregida"));
    assert.ok(outHtml.includes("Hipertensión esencial"));
    assert.ok(outHtml.includes("Detalle personalizado"));
    assert.ok(outHtml.includes("Medicina Interna · Reg. SIS 99999"));
    assert.ok(outHtml.indexOf("Indicación clínica") < outHtml.indexOf("Nueva sección"));

    // 9. Context drift guard STILL triggers even after manual patient name edit!
    activeAttention = { ...richAttention, id: 999 };
    assert.equal(generator.refreshContext(), false);
    const printBtn = dialog.querySelector('[data-order-action="print"]');
    assert.equal(printBtn.disabled, true);

    generator.close();
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.CSS = prevCss;
    dom.restore();
  }
});
