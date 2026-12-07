// Modal header bar guards: at the narrow Side Panel width (400px) the title, the patient pill and
// the actions of the clinical modals (lab order, imaging order, MMRAD, SYSLAB) must never overlap.
// Static CSS contract + the header DOM those modals really build (fake DOM). 100% synthetic, 0 PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createLabOrderModal } from "../ui/lab-order-modal.js";
import { createImagingOrderModal } from "../ui/imaging-order-modal.js";
import { createMmradModal } from "../ui/mmrad-modal.js";
import { buildSyslabHeader } from "../ui/syslab-results-view.js";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";
import { declaration, parseCssRules } from "./helpers/css-rules.mjs";

const require = createRequire(import.meta.url);
const { LruCache } = require("../lib/lru.js");

const ROOT = new URL("../", import.meta.url);
const STYLE_SHEETS = fs
  .readdirSync(new URL("styles/", ROOT))
  .filter((name) => name.endsWith(".css"))
  .sort()
  .map((name) => `styles/${name}`);
const rulesOf = (rel) => parseCssRules(fs.readFileSync(new URL(rel, ROOT), "utf8"));
const selectorsOf = (rule) => rule.selector.split(",").map((s) => s.trim());

/** Value the first rule listing exactly `selector` declares for `prop` (the base rule of the sheet). */
function base(rel, selector, prop) {
  const rule = rulesOf(rel).find((r) => selectorsOf(r).includes(selector) && declaration(r.body, prop) !== undefined);
  return rule ? declaration(rule.body, prop) : undefined;
}

const PILL_IN_TITLE_WRAP = [
  ".order-modal-title-wrap > .order-modal-patient", // lab + imaging orders
  ".order-modal-title-wrap > .order-count-pill", // MMRAD + SYSLAB
];

test("modal header bar: the title keeps its text, the pill is the flexible piece and actions wrap instead of overlapping", () => {
  const orders = "styles/orders.css";

  // The bar may break into a second row: actions drop below when title + actions do not fit.
  assert.equal(base(orders, ".order-modal-bar", "flex-wrap"), "wrap");

  // The title never shrinks or breaks, and its wrap can never be squeezed (or clipped) under icon + title.
  assert.equal(base(orders, ".order-modal-title", "flex-shrink"), "0");
  assert.equal(base(orders, ".order-modal-title", "white-space"), "nowrap");
  assert.equal(base(orders, ".order-modal-title-wrap", "min-width"), "min-content");
  assert.equal(base(orders, ".order-modal-title-wrap", "overflow"), undefined, "the title wrap must not clip the title");

  // The pill beside the title starts from zero width (so it adds nothing to the wrap's minimum),
  // grows up to its own text and truncates with an ellipsis.
  for (const selector of PILL_IN_TITLE_WRAP) {
    assert.equal(base(orders, selector, "flex"), "1 1 auto", `${selector}: flex`);
    assert.equal(base(orders, selector, "width"), "0", `${selector}: width`);
    assert.equal(base(orders, selector, "min-width"), "0", `${selector}: min-width`);
    assert.equal(base(orders, selector, "max-width"), "max-content", `${selector}: max-width`);
    assert.equal(base(orders, selector, "overflow"), "hidden", `${selector}: overflow`);
    assert.equal(base(orders, selector, "text-overflow"), "ellipsis", `${selector}: text-overflow`);
  }
  for (const selector of [".order-modal-patient", ".order-count-pill"]) {
    assert.equal(base(orders, selector, "white-space"), "nowrap", `${selector} must stay on one line for the ellipsis`);
  }

  // Back button and both action groups keep their width; a wrapped action group stays right-aligned.
  assert.equal(base("styles/modal.css", ".pdf-btn.back-nav-btn", "flex-shrink"), "0");
  for (const [rel, selector] of [
    [orders, ".order-modal-actions"],
    ["styles/mmrad.css", ".mmrad-bar-actions"],
  ]) {
    assert.equal(base(rel, selector, "flex-shrink"), "0", `${selector}: flex-shrink`);
    assert.equal(base(rel, selector, "margin-inline-start"), "auto", `${selector}: margin-inline-start`);
  }

  // No sheet may undo the contract for the single-row layout. Two headers own a different layout and
  // opt out on purpose: Exalab stacks title + patient in a column, and the document generator lets
  // its title wrap onto two lines.
  const ownLayout = (selector) => /^(#exalabModal|\.document-generator) /.test(selector);
  for (const rel of STYLE_SHEETS) {
    for (const rule of rulesOf(rel)) {
      for (const selector of selectorsOf(rule)) {
        const where = `${rel} → ${selector}`;
        if (selector.endsWith(".order-modal-bar")) {
          const wrap = declaration(rule.body, "flex-wrap");
          assert.ok(wrap === undefined || wrap === "wrap", `${where}: the bar must stay wrappable`);
        }
        if (ownLayout(selector)) continue;
        if (selector.endsWith(".order-modal-title-wrap")) {
          const min = declaration(rule.body, "min-width");
          assert.ok(min === undefined || min === "min-content", `${where}: min-width ${min} lets the title be squeezed`);
        }
        if (selector.endsWith(".order-modal-title")) {
          const shrink = declaration(rule.body, "flex-shrink");
          assert.ok(shrink === undefined || shrink === "0", `${where}: the title must not shrink`);
        }
        if (selector.endsWith(".order-modal-patient") || selector.endsWith(".order-modal-title-wrap > .order-count-pill")) {
          const width = declaration(rule.body, "width");
          assert.ok(width === undefined || width === "0", `${where}: width ${width} re-inflates the title wrap's minimum`);
        }
      }
    }
  }
});

const elementChildren = (node) => node.children.filter((c) => c.nodeType === 1);

/** Asserts `back · title wrap (… title, pill) · actions` and returns the pill. */
function assertHeaderShape(bar, { pillClass, actionsClass }, label) {
  assert.ok(bar, `${label}: header bar not rendered`);
  const [back, titleWrap, actions, ...extra] = elementChildren(bar);
  assert.ok(back?.classList.contains("back-nav-btn"), `${label}: back button first`);
  assert.ok(titleWrap?.classList.contains("order-modal-title-wrap"), `${label}: title wrap second`);
  assert.ok(actions?.classList.contains(actionsClass), `${label}: .${actionsClass} last`);
  assert.equal(extra.length, 0, `${label}: unexpected extra children in the bar`);

  // The flexible-pill rule targets direct children of the title wrap, placed after the title.
  const inWrap = elementChildren(titleWrap);
  const titleIndex = inWrap.findIndex((n) => n.classList.contains("order-modal-title"));
  const pillIndex = inWrap.findIndex((n) => n.classList.contains(pillClass));
  assert.notEqual(titleIndex, -1, `${label}: title inside the wrap`);
  assert.ok(pillIndex > titleIndex, `${label}: .${pillClass} must be a direct child of the title wrap, after the title`);
  assert.equal(
    inWrap.filter((n) => n.classList.contains("order-modal-patient") || n.classList.contains("order-count-pill")).length,
    1,
    `${label}: exactly one pill beside the title`
  );
  return inWrap[pillIndex];
}

test("modal header bar: lab, imaging, MMRAD and SYSLAB build the structure the flexible-pill rule targets", async () => {
  const env = installFakeDom();
  try {
    const att = clinical.normalizeAttention({
      Id: 910001,
      IdCita: 810001,
      IdNodo: 5576,
      Fecha: "20261203 101500",
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Prueba",
      FechaNacimiento: "19580312 000000",
      IdSexo: 2,
      TipoDeAtencion: "Control",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" }],
    });
    const session = { doctorName: "Dr. Clinico Prueba" };

    // Orden de laboratorio
    const labEl = createFakeElement("div");
    const labModal = createLabOrderModal({
      modalEl: labEl,
      clinical,
      pdfViewer: {},
      loadLogoDataUrl: async () => "",
      loadStoredGroups: async () => [],
      saveStoredGroups: () => {},
    });
    await labModal.open(att, session);
    const labPill = assertHeaderShape(
      labEl.querySelector(".order-modal-bar"),
      { pillClass: "order-modal-patient", actionsClass: "order-modal-actions" },
      "lab order"
    );
    assert.ok(labPill.textContent.includes("Sintetico"), "lab order: the pill carries the patient");
    labModal.close();

    // Orden de imágenes
    const imagingEl = createFakeElement("div");
    const imagingModal = createImagingOrderModal({
      modalEl: imagingEl,
      clinical,
      pdfViewer: {},
      getAssetUrl: (rel) => rel,
      loadPdfLib: async () => ({}),
      fetchImpl: /** @type {any} */ (async () => ({ ok: false, arrayBuffer: async () => new ArrayBuffer(0) })),
    });
    await imagingModal.open(att, session);
    assertHeaderShape(
      imagingEl.querySelector(".order-modal-bar"),
      { pillClass: "order-modal-patient", actionsClass: "order-modal-actions" },
      "imaging order"
    );
    imagingModal.close();

    // Imágenes MMRAD (permission gate state: the header is the same in every state)
    const mmradEl = createFakeElement("div");
    const mmradModal = createMmradModal({
      modalEl: mmradEl,
      LruCache,
      clinical,
      hasPermission: async () => false,
      requestPermission: async () => false,
      searchExams: async () => ({ ok: true, rut: "12345678-5", examenes: [] }),
      fetchReport: async () => ({ ok: false }),
      fetchPdf: async () => ({ ok: false }),
      openPdfBytes: () => {},
      openExternalUrl: () => {},
      onCopy: () => {},
      showToast: () => {},
    });
    await mmradModal.open({ rutRaw: "12345678-5", patientName: "Paciente Sintetico Prueba" });
    const mmradPill = assertHeaderShape(
      mmradEl.querySelector(".order-modal-bar"),
      { pillClass: "order-count-pill", actionsClass: "mmrad-bar-actions" },
      "MMRAD"
    );
    assert.ok(mmradPill.textContent.includes("12.345.678-5"));
    assert.equal(mmradPill.getAttribute("title"), mmradPill.textContent, "MMRAD: full text stays reachable when truncated");
    mmradModal.close();

    // Laboratorio SYSLAB
    const syslabBar = buildSyslabHeader(
      {
        clinical,
        currentPatientName: "Paciente Sintetico Prueba",
        currentRutDisplay: "12.345.678-5",
        currentRutBody: "12345678",
        loading: false,
        configExpanded: false,
      },
      { onClose: () => {}, onRefresh: () => {}, onToggleConfig: () => {} }
    );
    const syslabPill = assertHeaderShape(
      syslabBar,
      { pillClass: "order-count-pill", actionsClass: "mmrad-bar-actions" },
      "SYSLAB"
    );
    assert.ok(syslabPill.textContent.includes("12.345.678-5"));
    assert.equal(syslabPill.getAttribute("title"), syslabPill.textContent, "SYSLAB: full text stays reachable when truncated");
  } finally {
    env.restore();
  }
});
