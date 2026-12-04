import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import { buildHighlightedNodes, el } from "../ui/dom.js";
import { populatePrintableClinicalDocument } from "../ui/print-document.js";

function createFakeElement(tag) {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    dataset: {},
    attributes: {},
    children: [],
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    addEventListener() {},
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    replaceChildren(...items) {
      this.children = items;
    },
  };
}

function collectText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return node.textContent;
  const own = node.textContent || "";
  const kids = (node.children || []).map(collectText).join(" ");
  return [own, kids].filter(Boolean).join(" ");
}

function installMinimalDomStub() {
  const prev = globalThis.document;
  globalThis.document = {
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    createElement: createFakeElement,
  };
  return () => {
    globalThis.document = prev;
  };
}

test("buildHighlightedNodes matches accent-insensitively and merges overlapping tokens", () => {
  const restore = installMinimalDomStub();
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
    restore();
  }
});

test("buildHighlightedNodes and el stay strictly XSS-safe via textContent", () => {
  const restore = installMinimalDomStub();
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
    restore();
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
