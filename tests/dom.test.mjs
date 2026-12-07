import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import { buildHighlightedNodes, el, createFocusRestorer } from "../ui/dom.js";
import { createCommandPalette } from "../ui/command-palette.js";
import { populatePrintableClinicalDocument } from "../ui/print-document.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

test("buildHighlightedNodes matches accent-insensitively and merges overlapping tokens", () => {
  const env = installFakeDom();
  try {
    const nodes = buildHighlightedNodes("Cefalea por Migraña clásica", "migrana mig");
    assert.equal(nodes.length, 3);
    assert.equal(nodes[0].textContent, "Cefalea por ");
    assert.equal(nodes[1].tagName, "MARK");
    assert.equal(nodes[1].className, "search-hit");
    assert.equal(nodes[1].textContent, "Migraña");
    assert.equal(nodes[2].textContent, " clásica");

    // 1-char query ignored
    const single = buildHighlightedNodes("Hipertensión", "h");
    assert.equal(single.length, 1);
    assert.equal(single[0].nodeType, 3);
  } finally {
    env.restore();
  }
});

test("buildHighlightedNodes and el stay strictly XSS-safe via textContent", () => {
  const env = installFakeDom();
  try {
    const payload = '<img src=x onerror="alert(1)">';
    const nodes = buildHighlightedNodes(payload, "onerror");
    assert.equal(nodes.some((n) => n.tagName === "IMG"), false);
    const reconstructed = nodes.map((n) => n.textContent).join("");
    assert.equal(reconstructed, payload);
    assert.equal(nodes.find((n) => n.tagName === "MARK")?.textContent, "onerror");

    const div = el("div", { text: payload });
    assert.equal(div.textContent, payload);
    assert.equal(div.children.length, 0);
  } finally {
    env.restore();
  }
});

test("populatePrintableClinicalDocument builds XSS-safe clinical print sheet without Pendiente/Por Despachar", () => {
  const fakeDoc = {
    head: createFakeElement("head"),
    body: createFakeElement("body"),
    createElement: createFakeElement,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };

  const att = clinical.normalizeAttention({
    Id: 7701,
    Fecha: "20261203 140000",
    RutPaciente: "12345678K",
    NombreCompleto: "Paciente Impresión <script>alert(1)</script>",
    TipoDeAtencion: "TLM Reumatología",
    Alergias: [{ Descripcion: "Penicilina" }],
    Diagnosticos: [{ DescripcionClasificacion: "Artritis reumatoide (Confirmada)" }],
    Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedadActual: "Evolución favorable" }],
    Recetas: [{ Id: 801, TipoReceta: "Crónica", EstadoReceta: "Por Despachar" }],
    Prescripciones: [
      {
        Id: 1,
        IdReceta: 801,
        Descripcion: "Metotrexato 2,5 mg Comprimidos: 6 Comprimidos cada 7 días por 30 días de la Receta Nº 1234",
        Observacion: "3 comp AM y 3 comp PM 1 vez a la semana",
      },
    ],
    EspecialidadesDerivadas: [{ Id: 901, Descripcion: "Reumatología" }],
  });

  populatePrintableClinicalDocument({
    doc: /** @type {any} */ (fakeDoc),
    title: "Todas las atenciones médicas",
    subtitle: "1 atención médica",
    patient: {
      patientName: att.patientName,
      rutFormatted: att.rutFormatted,
      ageText: "57 años",
      sexLabel: "Mujer",
    },
    attentions: [att],
    clinical,
    nodeName: "Hospital Hanga Roa",
    doctorName: "Dr. Prueba",
    generatedAt: "03-12-2026 15:00",
  });

  const bodyText = collectText(fakeDoc.body);
  assert.ok(bodyText.includes("Todas las atenciones médicas"));
  assert.ok(bodyText.includes("12.345.678-K"));
  assert.ok(bodyText.includes("Penicilina"));
  assert.ok(bodyText.includes("Metotrexato 2,5 mg Comprimidos: 3 comp AM y 3 comp PM 1 vez a la semana"));
  assert.equal(/pendiente|por despachar/i.test(bodyText), false);
  // Zero <script> elements created even when patient name contained a script tag
  const hasScriptTag = (n) =>
    n.tagName === "SCRIPT" || (n.children || []).some(hasScriptTag);
  assert.equal(hasScriptTag(fakeDoc.body), false);
});

test("createFocusRestorer and commandPalette restore prior focus on Esc and avoid yanking focus when running commands", () => {
  const env = installFakeDom();
  try {
    let triggerFocusCount = 0;
    const triggerBtn = createFakeElement("button");
    triggerBtn.isConnected = true;
    triggerBtn.focus = () => {
      triggerFocusCount += 1;
      env.fakeDoc.activeElement = triggerBtn;
    };

    env.fakeDoc.activeElement = triggerBtn;

    // 1. Direct createFocusRestorer restores connected element and skips detached ones
    const restorer = createFocusRestorer();
    restorer.capture();
    env.fakeDoc.activeElement = env.fakeDoc.body;
    restorer.restore();
    assert.equal(triggerFocusCount, 1);

    // Detached element is safely skipped
    env.fakeDoc.activeElement = triggerBtn;
    restorer.capture();
    triggerBtn.isConnected = false;
    restorer.restore();
    assert.equal(triggerFocusCount, 1);

    // 2. Command palette: Esc restores prior focus; selecting a command does NOT steal focus back
    triggerBtn.isConnected = true;
    env.fakeDoc.activeElement = triggerBtn;
    let searchFocusCount = 0;
    const searchInput = createFakeElement("input");
    searchInput.focus = () => {
      searchFocusCount += 1;
      env.fakeDoc.activeElement = searchInput;
    };

    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const palette = createCommandPalette({
      modalEl,
      getCommands: () => [
        {
          id: "focus-search",
          icon: "search",
          title: "Buscar",
          run: () => searchInput.focus(),
        },
      ],
    });

    // Open -> Escape -> restores triggerBtn focus
    palette.open();
    const input = modalEl.querySelector('[data-palette-input="1"]');
    input.dispatch("keydown", { key: "Escape", preventDefault() {} });
    assert.equal(palette.isOpen(), false);
    assert.equal(triggerFocusCount, 2);

    // Open -> Enter -> executes command and keeps focus on searchInput
    palette.open();
    const input2 = modalEl.querySelector('[data-palette-input="1"]');
    input2.dispatch("keydown", { key: "Enter", preventDefault() {} });
    assert.equal(palette.isOpen(), false);
    assert.equal(searchFocusCount, 1);
    assert.equal(triggerFocusCount, 2);
    assert.equal(env.fakeDoc.activeElement, searchInput);
  } finally {
    env.restore();
  }
});
