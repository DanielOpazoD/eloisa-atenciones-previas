import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildOrderPatientCard } from "../ui/order-patient-card.js";
import { installFakeDom } from "./helpers/fake-dom.mjs";

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("privacy mode blurs every node tagged `pii` and reveals it on hover or keyboard focus", () => {
  const css = read("styles/layout.css");
  const blurBlock = css.match(/([^{}]*\.app\.is-privacy-mode \.pii\s*)\{([^}]*)\}/);
  assert.ok(blurBlock, "a .pii rule exists under .is-privacy-mode");
  assert.match(blurBlock[2], /filter:\s*blur\(/);

  const revealBlock = css.match(/([^{}]*\.app\.is-privacy-mode \.pii:focus-within\s*)\{([^}]*)\}/);
  assert.ok(revealBlock, "a reveal rule exists for .pii");
  assert.match(revealBlock[1], /\.pii:hover/);
  assert.match(revealBlock[2], /filter:\s*none/);
});

test("identity nodes outside the legacy selector list opt into privacy mode with `pii`", () => {
  // Markup and builders that print the patient's name or RUN on their own surface
  assert.match(read("sidepanel.html"), /id="pdfModalTitle" class="[^"]*\bpii\b/);
  assert.match(read("ui/document-sheet-view.js"), /className: "paper-patient phi pii"/);

  const env = installFakeDom();
  try {
    const { card, sync } = buildOrderPatientCard({
      draft: { name: "Paciente Sintetico Prueba", rut: "12.345.678-5" },
      fields: [
        { key: "name", label: "Nombre" },
        { key: "rut", label: "RUN" },
      ],
      editing: true,
      onBlankChange() {},
      onFieldInput() {},
      onToggleEdit() {},
    });
    sync({ blankMode: false, editingPatient: true, summaryText: "Paciente Sintetico Prueba · 12.345.678-5" });

    const summary = card.querySelector(".order-patient-summary");
    assert.ok(summary.classList.contains("pii"));
    const inputs = card.querySelectorAll(".order-field-input");
    assert.equal(inputs.length, 2);
    for (const input of inputs) assert.ok(input.classList.contains("pii"));
  } finally {
    env.restore?.();
  }
});
