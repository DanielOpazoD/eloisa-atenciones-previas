// Unit tests for strict fail-closed coercion helpers and Rayen wire-contract integration.
// 100% synthetic — zero PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isPlainRecord,
  toFiniteNumber,
  toPositiveInt,
  toNonNegativeInt,
  toNonEmptyString,
  toStrictBoolean,
  pickRecordField,
  canEditAttentionAnamnesis,
  buildSaveAnamnesisPayload,
} from "../lib/clinical/index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("isPlainRecord accepts plain objects and rejects null, primitives, arrays, Date, and RegExp", () => {
  assert.equal(isPlainRecord({}), true);
  assert.equal(isPlainRecord({ id: 1 }), true);
  assert.equal(isPlainRecord(Object.create(null)), true);

  for (const invalid of [null, undefined, 0, 1, "x", true, false, [], [1], new Date(), /abc/]) {
    assert.equal(isPlainRecord(invalid), false, `expected false for ${String(invalid)}`);
  }
});

test("toFiniteNumber, toPositiveInt, and toNonNegativeInt reject JS weak-coercion traps", () => {
  // Valid values
  assert.equal(toFiniteNumber(0), 0);
  assert.equal(toFiniteNumber(-4.5), -4.5);
  assert.equal(toFiniteNumber(" 42.25 "), 42.25);

  assert.equal(toPositiveInt(1), 1);
  assert.equal(toPositiveInt(" 8801 "), 8801);

  assert.equal(toNonNegativeInt(0), 0);
  assert.equal(toNonNegativeInt("0"), 0);
  assert.equal(toNonNegativeInt("15"), 15);

  // Classic JS traps that Number(...) silently coerces
  for (const trap of [true, false, "", "   ", null, undefined, [], [1], {}, NaN, Infinity, -Infinity, "12px", "0x10"]) {
    assert.equal(toFiniteNumber(trap), null, `toFiniteNumber must reject ${JSON.stringify(trap)}`);
    assert.equal(toPositiveInt(trap), null, `toPositiveInt must reject ${JSON.stringify(trap)}`);
    assert.equal(toNonNegativeInt(trap), null, `toNonNegativeInt must reject ${JSON.stringify(trap)}`);
  }

  // Integer / sign bounds
  assert.equal(toPositiveInt(0), null);
  assert.equal(toPositiveInt(-5), null);
  assert.equal(toPositiveInt(1.5), null);
  assert.equal(toPositiveInt(Number.MAX_SAFE_INTEGER + 1), null);

  assert.equal(toNonNegativeInt(-1), null);
  assert.equal(toNonNegativeInt(2.5), null);
});

test("toNonEmptyString rejects non-strings and blank strings without stringifying objects", () => {
  assert.equal(toNonEmptyString("  Control crónico  "), "Control crónico");
  assert.equal(toNonEmptyString("A"), "A");

  for (const invalid of ["", "   \n\t ", null, undefined, 0, 123, true, false, {}, [], new Date()]) {
    assert.equal(toNonEmptyString(invalid), null, `toNonEmptyString must reject ${String(invalid)}`);
  }
});

test("toStrictBoolean parses explicit flags and fails closed on ambiguous strings", () => {
  for (const truthy of [true, 1, "true", " TRUE ", "1", "si", "Sí", "yes"]) {
    assert.equal(toStrictBoolean(truthy), true, `expected true for ${String(truthy)}`);
  }
  for (const falsy of [false, 0, "false", " FALSE ", "0", "no", " NO "]) {
    assert.equal(toStrictBoolean(falsy), false, `expected false for ${String(falsy)}`);
  }
  for (const invalid of ["", "   ", "media", "unknown", "2", 2, -1, NaN, null, undefined, {}, []]) {
    assert.equal(toStrictBoolean(invalid), null, `expected null for ${String(invalid)}`);
  }
});

test("pickRecordField resolves ordered aliases and distinguishes explicit falsy/null from omitted", () => {
  const rec = { id: 42, PrioridadAlta: false, CuantosDiasMas: 0, FechaSugerida: null };
  assert.deepEqual(pickRecordField(rec, ["Id", "id"]), { found: true, value: 42 });
  assert.deepEqual(pickRecordField(rec, ["PrioridadAlta", "prioridadAlta"]), { found: true, value: false });
  assert.deepEqual(pickRecordField(rec, ["CuantosDiasMas", "cuantosDiasMas"]), { found: true, value: 0 });
  assert.deepEqual(pickRecordField(rec, ["FechaSugerida", "fechaSugerida"]), { found: true, value: null });
  assert.deepEqual(pickRecordField(rec, ["Motivo", "motivo"]), { found: false, value: undefined });
  assert.deepEqual(pickRecordField(null, ["Id"]), { found: false, value: undefined });
  assert.deepEqual(pickRecordField([], ["0"]), { found: false, value: undefined });
});

test("canEditAttentionAnamnesis rejects boolean-spoofed IDs and non-plain inputs via strict coercion", () => {
  const validSession = { loggedIn: true, fnpId: 777 };
  const validAtt = {
    id: 9001,
    isScheduledOnly: false,
    funcionarios: [{ id: 777, nombre: "Dr. Prueba Sintetica", rol: "Prestador" }],
    flags: { abierta: true },
  };
  assert.equal(canEditAttentionAnamnesis(/** @type {any} */ (validAtt), /** @type {any} */ (validSession)), true);

  // Boolean true must NEVER pass as fnpId = 1 or id = 1
  assert.equal(
    canEditAttentionAnamnesis(
      /** @type {any} */ ({ ...validAtt, id: true }),
      /** @type {any} */ (validSession)
    ),
    false
  );
  assert.equal(
    canEditAttentionAnamnesis(
      /** @type {any} */ ({ ...validAtt, funcionarios: [{ id: 1, nombre: "Dr. Prueba", rol: "Prestador" }] }),
      /** @type {any} */ ({ loggedIn: true, fnpId: true })
    ),
    false
  );
  assert.equal(
    canEditAttentionAnamnesis(
      /** @type {any} */ ({ ...validAtt, flags: { abierta: "false" } }),
      /** @type {any} */ (validSession)
    ),
    false
  );
  assert.equal(canEditAttentionAnamnesis(/** @type {any} */ ([]), /** @type {any} */ (validSession)), false);
});

test("types/rayen-wire.d.ts declares all 5 executable Rayen PUT envelopes and matches buildSaveAnamnesisPayload", () => {
  const wireDts = fs.readFileSync(path.join(ROOT, "types/rayen-wire.d.ts"), "utf8");
  for (const symbol of [
    "type RayenAnamnesisPutBody = readonly [RayenAnamnesisPutWire];",
    "type RayenOrdenAtencionPutBody = readonly [RayenOrdenAtencionWire];",
    "type RayenRecetaPutBody = readonly [RayenRecetaWire];",
    "type RayenAtencionPutBody = readonly [RayenAtencionPutWire];",
    "interface RayenAtencionCambioEstadoCitaBody",
    "interface RayenWriteContractMap",
  ]) {
    assert.ok(wireDts.includes(symbol), `types/rayen-wire.d.ts must declare ${symbol}`);
  }

  const body = buildSaveAnamnesisPayload(
    { id: 1001, idFuncionarioPrestador: 50, timeStamp: "SYNTHETIC_TS==" },
    { motivoConsulta: "Control sintético", historiaEnfermedad: "Evolución sintética", fnpId: 50 },
    new Date(2026, 11, 7, 9, 30, 0)
  );
  assert.ok(Array.isArray(body) && body.length === 1);
  assert.equal(body[0].EsNuevo, false);
  assert.equal(body[0].EsModificado, true);
  assert.equal(body[0].TimeStamp, "SYNTHETIC_TS==");

  // Strict fail-closed rejection on coerced traps in buildSaveAnamnesisPayload
  assert.equal(buildSaveAnamnesisPayload(/** @type {any} */ ([])), null);
  assert.equal(
    buildSaveAnamnesisPayload({ id: /** @type {any} */ (true), timeStamp: "SYNTHETIC_TS==" }),
    null
  );
  assert.equal(
    buildSaveAnamnesisPayload({ id: 1001, timeStamp: "   " }),
    null
  );
  assert.equal(
    buildSaveAnamnesisPayload({ id: 1001, timeStamp: /** @type {any} */ ({}) }),
    null
  );
});
