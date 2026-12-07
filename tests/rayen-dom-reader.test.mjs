// Which patient is open in Eloísa: four readings in a fixed order of trust,
// all synthetic. A wrong reading would label the panel with another patient.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const { createRayenDomReader } = require("../inpage/rayen-dom-reader.js");

function node(tag, { text = "", className = "", attrs = {}, children = [] } = {}) {
  const n = createFakeElement(tag);
  if (className) n.className = className;
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text) n.textContent = text;
  for (const c of children) n.appendChild(c);
  return n;
}

function docWith(...children) {
  const body = node("body", { children });
  return {
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
}

const row = (...cells) => node("tr", { children: cells.map((t) => node("td", { text: t })) });

function rutInput(value) {
  const input = node("input", { attrs: { id: "patientRut" } });
  input.value = value;
  return input;
}

test("active patient: the RUN field and its «Nombre legal» row come first", () => {
  const doc = docWith(
    rutInput("12.345.678-5"),
    node("table", { children: [row("Edad", "54 años"), row("Nombre legal", "Paciente Sintetico Prueba")] }),
    node("nav", { children: [node("button", { text: "Historia clínica de Otro Paciente 11.111.111-1" })] })
  );
  const reader = createRayenDomReader({ doc });
  assert.deepEqual(reader.readActivePatientFromDom(), {
    rutRaw: "123456785",
    name: "Paciente Sintetico Prueba",
  });
});

test("active patient: a short RUN field is ignored; the selected banner row is next", () => {
  const selected = node("tr", {
    className: "selected",
    children: [node("td", { text: "09:00" }), node("td", { text: "Agendado" }), node("td", { text: "Paciente Sintetico Dos" })],
  });
  const doc = docWith(rutInput("123"), node("table", { children: [selected] }));
  const domHelper = { findSelectedPatientBanner: () => ({ rutRaw: "222222222", ageText: "40 años" }) };
  const reader = createRayenDomReader({ doc, domHelper });
  assert.deepEqual(reader.readActivePatientFromDom(), { rutRaw: "222222222", name: "Paciente Sintetico Dos" });
});

test("active patient: the «Historia clínica de …» header gives name and inline RUN, apart", () => {
  const read = (label) =>
    createRayenDomReader({
      doc: docWith(node("nav", { children: [node("button", { text: label })] })),
    }).readActivePatientFromDom();

  assert.deepEqual(read("Historia clínica de Paciente Sintetico Tres 12.345.678-5 ▾"), {
    rutRaw: "123456785",
    name: "Paciente Sintetico Tres",
  });
  assert.deepEqual(read("Historia clínica de Paciente Sintetico Tres (12.345.678-5)"), {
    rutRaw: "123456785",
    name: "Paciente Sintetico Tres",
  });
  assert.deepEqual(read("Historia clínica de Paciente Sintetico Tres"), {
    rutRaw: "",
    name: "Paciente Sintetico Tres",
  });
});

test("active patient: a formatted RUN badge is the last resort; nothing on screen is null", () => {
  const doc = docWith(
    node("div", { className: "patient-card", text: "RUN: 12.345.678-K" }),
    node("div", { className: "patient-card", text: "Ficha 4455" })
  );
  assert.deepEqual(createRayenDomReader({ doc }).readActivePatientFromDom(), { rutRaw: "12345678K", name: "" });

  const empty = docWith(node("div", { className: "patient-card", text: "Sin paciente" }));
  assert.equal(createRayenDomReader({ doc: empty }).readActivePatientFromDom(), null);
  assert.equal(createRayenDomReader({ doc: null }).readActivePatientFromDom(), null);
});
