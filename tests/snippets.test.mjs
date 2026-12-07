import test from "node:test";
import assert from "node:assert/strict";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import {
  DEFAULT_CLINICAL_SNIPPETS,
  normalizeSlashTrigger,
  validateClinicalSnippet,
  normalizeClinicalSnippets,
  findSlashTrigger,
  filterClinicalSnippets,
  buildSnippetContextFromAttention,
  expandSnippetBody,
  applySnippetAtTrigger,
} from "../lib/clinical/snippets.js";
import {
  createClinicalSnippetsStore,
  attachSlashSnippetPicker,
} from "../ui/snippet-picker.js";
import { createAnamnesisEditorModal } from "../ui/anamnesis-editor-modal.js";

test("slash trigger detection activates only on clean word boundaries and never on URLs/units/dates", () => {
  assert.deepEqual(findSlashTrigger("/", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(findSlashTrigger("/hta", 4), { start: 0, end: 4, query: "hta" });
  assert.deepEqual(findSlashTrigger("Control crónico /dm2", 20), { start: 16, end: 20, query: "dm2" });
  assert.deepEqual(findSlashTrigger("Línea 1\n/ef", 11), { start: 8, end: 11, query: "ef" });
  assert.deepEqual(findSlashTrigger("Nota (/plan", 11), { start: 6, end: 11, query: "plan" });

  // Must NOT trigger inside doses, dates, or URLs
  assert.equal(findSlashTrigger("Creat 1.2 mg/dL", 15), null);
  assert.equal(findSlashTrigger("Fecha 12/2026", 13), null);
  assert.equal(findSlashTrigger("https://example.org/test", 24), null);
  assert.equal(findSlashTrigger("Texto sin barra", 15), null);
});

test("clinical snippets enforce zero-PHI / zero-secret validation and expand clinical placeholders", () => {
  assert.equal(normalizeSlashTrigger(" /HTA_Control "), "hta_control");

  // Rejects Chilean RUT, email, and API key secrets
  assert.equal(
    validateClinicalSnippet({ trigger: "test", label: "Test", body: "Paciente 12.345.678-5 control" }).ok,
    false
  );
  assert.equal(
    validateClinicalSnippet({ trigger: "mail", label: "Mail", body: "Enviar a medico@ejemplo.cl" }).ok,
    false
  );
  assert.equal(
    validateClinicalSnippet({ trigger: "key", label: "Key", body: "sk-1234567890abcdefghij1234" }).ok,
    false
  );

  const ok = validateClinicalSnippet({
    trigger: "icc",
    label: "Control IC",
    body: "Control insuficiencia cardíaca ({fecha}). Fármacos: {farmacos}.",
  });
  assert.equal(ok.ok, true);

  assert.equal(normalizeClinicalSnippets(null).length, DEFAULT_CLINICAL_SNIPPETS.length);
  assert.equal(filterClinicalSnippets(DEFAULT_CLINICAL_SNIPPETS, "ht")[0].trigger, "hta");

  const att = clinical.normalizeAttention({
    Id: 9001,
    Fecha: "20261204 103000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Snippet",
    FechaNacimiento: "19640512",
    IdSexo: 2,
    Diagnosticos: [{ DescripcionDiagnostico: "Hipertensión esencial" }],
    Prescripciones: [{ Descripcion: "Losartán 50 mg cada 12 h" }],
  });
  const ctx = buildSnippetContextFromAttention(att, new Date(2026, 11, 4));
  const expanded = expandSnippetBody("Control {fecha}, {edad} ({sexo}), dx: {dx}. Rx: {farmacos}.", ctx);
  assert.match(expanded, /04-12-2026/);
  assert.match(expanded, /62 años/);
  assert.match(expanded, /Mujer/);
  assert.match(expanded, /Hipertensión esencial/);
  assert.match(expanded, /Losartán 50 mg/);

  const applied = applySnippetAtTrigger("Nota: /hta listo", { start: 6, end: 10 }, "HTA controlada");
  assert.equal(applied.nextText, "Nota: HTA controlada listo");
  assert.equal(applied.nextCaret, 20);
});

test("attachSlashSnippetPicker navigates via keyboard and replaces /trigger cleanly", () => {
  const env = installFakeDom();
  try {
    const wrap = createFakeElement("div");
    const ta = createFakeElement("textarea");
    wrap.appendChild(ta);

    const appliedEvents = [];
    const picker = attachSlashSnippetPicker({
      textarea: /** @type {any} */ (ta),
      getSnippets: () => DEFAULT_CLINICAL_SNIPPETS,
      getContext: () => ({ edad: "60 años", sexo: "Mujer", dx: "HTA", farmacos: "Losartán 50 mg", fecha: "04-12-2026" }),
      onValueApplied: (nextVal, snip) => appliedEvents.push({ nextVal, trigger: snip.trigger }),
    });

    ta.value = "Evolución: /ef";
    ta.selectionStart = ta.value.length;
    ta.dispatch("input");

    assert.equal(picker.isOpen(), true);
    const popover = wrap.querySelector('[data-snippet-popover="1"]');
    assert.ok(popover, "autocomplete popover mounts as sibling");
    assert.match(collectText(popover), /\/ef/);

    // Escape dismisses without inserting
    ta.dispatch("keydown", { key: "Escape" });
    assert.equal(picker.isOpen(), false);

    // Re-trigger with /h -> Enter inserts /hta expanded
    ta.value = "Evolución: /h";
    ta.selectionStart = ta.value.length;
    ta.dispatch("input");
    assert.equal(picker.isOpen(), true);
    ta.dispatch("keydown", { key: "Enter" });

    assert.equal(picker.isOpen(), false);
    assert.equal(appliedEvents.length, 1);
    assert.equal(appliedEvents[0].trigger, "hta");
    assert.match(ta.value, /Losartán 50 mg/);
    assert.doesNotMatch(ta.value, /\/h/);

    picker.destroy();
  } finally {
    env.restore();
  }
});

test("Anamnesis editor integrates slash snippets picker and CRUD drawer with synced persistence", async () => {
  const env = installFakeDom();
  const persisted = new Map();
  const snippetsStore = createClinicalSnippetsStore({
    loadSyncedValue: async (k) => persisted.get(k),
    saveSyncedValue: async (k, v) => {
      persisted.set(k, v);
      return { ok: true };
    },
  });

  const modalEl = createFakeElement("div");
  modalEl.classList.add("hidden");

  const editor = createAnamnesisEditorModal({
    modalEl: /** @type {any} */ (modalEl),
    clinical,
    snippetsStore,
    callBridge: async () => ({
      ok: true,
      record: {
        id: 7001,
        idCita: 0,
        idUsuarioAps: 100,
        timeStamp: "ts-1",
        motivoConsulta: "Control",
        historiaEnfermedad: "",
      },
    }),
    showToast: () => {},
  });

  try {
    const att = clinical.normalizeAttention({
      Id: 7001,
      Fecha: "20261204 103000",
      EstadoAtencion: 1,
      RutPaciente: "123456785",
      NombreCompleto: "Paciente Sintetico Editor",
      FechaNacimiento: "19640512",
      IdSexo: 2,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba", Instrumento: "Médico" }],
      Prescripciones: [{ Descripcion: "Enalapril 10 mg cada 12 h" }],
    });
    await editor.open(att, { loggedIn: true, fnpId: 100001 });

    // Open snippet drawer, add custom snippet, insert it
    modalEl.querySelector('[data-anam-action="toggle-snippets"]').click();
    const drawer = modalEl.querySelector('[data-snippet-drawer="1"]');
    assert.ok(drawer, "snippet manager drawer renders in anamnesis editor");

    drawer.querySelector('[data-snippet-action="toggle-form"]').click();
    const trigIn = drawer.querySelector('[data-snippet-input="trigger"]');
    const labelIn = drawer.querySelector('[data-snippet-input="label"]');
    const bodyIn = drawer.querySelector('[data-snippet-input="body"]');
    trigIn.value = "epoc";
    trigIn.dispatch("input");
    labelIn.value = "Control EPOC";
    labelIn.dispatch("input");
    bodyIn.value = "Control EPOC estable, mMRC 1, sin exacerbaciones recientes.";
    bodyIn.dispatch("input");
    drawer.querySelector('[data-snippet-action="save"]').click();
    await new Promise((r) => setTimeout(r, 10));

    assert.ok(snippetsStore.getAll().some((s) => s.trigger === "epoc"), "custom snippet persisted");

    // Click insert chip -> appends to historiaDraft
    drawer.querySelector('[data-snippet-insert="epoc"]').click();
    const ta = modalEl.querySelector('[data-anam-input="historia"]');
    assert.match(ta.value, /Control EPOC estable/);

    editor.close();
  } finally {
    env.restore();
  }
});
