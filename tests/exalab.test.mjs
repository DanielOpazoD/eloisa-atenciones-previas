import assert from "node:assert/strict";
import test from "node:test";
import { exalabRut, validExalabDate, verifyExalabPdfRut } from "../ui/exalab-client.js";

test("Exalab uses a complete, verified RUN independently of the presentation in Eloísa", () => {
  assert.equal(exalabRut("12.345.678-5"), "12345678-5");
  assert.equal(exalabRut("123456785"), "12345678-5");
  assert.equal(exalabRut("234.567-6"), "234567-6");
  assert.equal(exalabRut("12.345.678-0"), "");
  assert.equal(exalabRut("RUT 12.345.678-5"), "");
  assert.equal(exalabRut("12-34-5678-5"), "");
});

test("Exalab accepts only real calendar dates in YYYY-MM-DD format", () => {
  assert.equal(validExalabDate("2024-02-29"), true);
  assert.equal(validExalabDate("2025-02-29"), false);
  assert.equal(validExalabDate("2026-06-31"), false);
  assert.equal(validExalabDate("01-06-2026"), false);
});

test("Exalab PDF identity rejects a different RUT, a bad verifier, or an unreadable identity", () => {
  assert.doesNotThrow(() => verifyExalabPdfRut("Informe de laboratorio\nRut/Fic: 12.345.678 - 5", "12345678-5"));
  assert.doesNotThrow(() => verifyExalabPdfRut("RUN 234.567-6", "234567-6"));
  assert.throws(() => verifyExalabPdfRut("Identificación: 11.111.111-1", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("RUT: 12.345.678-0", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("RUT: 12.345.678-5\nRUN: 11111111", "12345678-5"));
  assert.throws(() => verifyExalabPdfRut("Paciente de prueba", "12345678-5"));
});
