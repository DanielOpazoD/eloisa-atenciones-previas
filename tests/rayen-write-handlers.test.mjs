// The only code that writes to Eloísa: every refusal must stop before the PUT,
// and the fresh read before editing must fail closed on an expired session.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createRayenWriteHandlers } = require("../inpage/rayen-write-handlers.js");

const { ACTIONS, ERROR_CODES } = Contracts;
const SESSION = { fnpId: 100001, nodeId: 5576 };

function rawOpenAttention(overrides = {}) {
  return {
    Id: 500123,
    IdCita: 700456,
    IdUsuarioAps: 9001,
    IdFuncionarioPrestador: 100001,
    IdInstrumento: 37,
    IdNodo: 5576,
    Estado: 1,
    FechaYHoraInicio: "20261204 103000",
    TimeStamp: "AAAAAA12345=",
    Anamnesis: { Id: 8801, IdAtencion: 500123, MotivoConsulta: "", HistoriaEnfermedad: "" },
    ...overrides,
  };
}

/** Handlers over a scripted rayenFetch that records every call. */
function setup(answer, contracts = Contracts) {
  const calls = [];
  const rayenFetch = async (_session, path, options = {}) => {
    calls.push({ path, method: options.method || "GET" });
    return answer(path, options);
  };
  const handlers = createRayenWriteHandlers({ contracts, rayenFetch });
  return { calls, handlers, puts: () => calls.filter((c) => c.method === "PUT").length };
}

function openRecord() {
  const extracted = Contracts.extractEditableOpenAttention([rawOpenAttention()], SESSION);
  assert.equal(extracted.ok, true);
  return extracted.record;
}

test("fresh read before editing: no ids is refused without a request", async () => {
  const { calls, handlers } = setup(() => ({ ok: true, data: [] }));
  const res = await handlers[ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT](SESSION, {});
  assert.equal(res.code, ERROR_CODES.ATTENTION_NOT_OPEN);
  assert.equal(calls.length, 0);
});

test("fresh read before editing: an expired session by appointment stops, no fallback read", async () => {
  const { calls, handlers } = setup(() => ({ ok: false, code: ERROR_CODES.SESSION_EXPIRED }));
  const res = await handlers[ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT](SESSION, {
    attentionId: 500123,
    idCita: 700456,
  });
  assert.equal(res.code, ERROR_CODES.SESSION_EXPIRED);
  assert.equal(calls.length, 1);
});

test("fresh read before editing: falls back to the attention Id, and reports its failure", async () => {
  // The appointment lookup answers with an API error: the attention Id is read instead.
  const fallback = setup((path) =>
    path.includes("IdCita=")
      ? { ok: false, code: ERROR_CODES.API_ERROR }
      : { ok: true, data: [rawOpenAttention()] }
  );
  const ok = await fallback.handlers[ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT](SESSION, {
    attentionId: 500123,
    idCita: 700456,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.record.id, 500123);
  assert.equal(fallback.calls.length, 2);
  assert.ok(fallback.calls[1].path.endsWith("FichaClinica/Atencion/Id=500123"));

  // An object answer (not an array) by appointment is used as is.
  const byObject = setup(() => ({ ok: true, data: rawOpenAttention() }));
  const single = await byObject.handlers[ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT](SESSION, {
    attentionId: 500123,
    idCita: 700456,
  });
  assert.equal(single.ok, true);
  assert.equal(byObject.calls.length, 1);

  // Nothing by appointment and the Id read fails: that failure is the answer.
  const failing = setup((path) =>
    path.includes("IdCita=")
      ? { ok: true, data: [] }
      : { ok: false, code: ERROR_CODES.TIMEOUT, error: "lento" }
  );
  const res = await failing.handlers[ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT](SESSION, {
    attentionId: 500123,
    idCita: 700456,
  });
  assert.equal(res.code, ERROR_CODES.TIMEOUT);
});

test("SAVE_ANAMNESIS refusals never reach the PUT", async () => {
  const { handlers, puts } = setup(() => ({ ok: true, data: {} }));
  const save = (record, motivoConsulta = "Control", historiaEnfermedad = "") =>
    handlers[ACTIONS.SAVE_ANAMNESIS](SESSION, { record, motivoConsulta, historiaEnfermedad });

  const noRecord = await save(null);
  assert.equal(noRecord.code, ERROR_CODES.INVALID_WRITE_PAYLOAD);
  const noTimeStamp = await save({ ...openRecord(), timeStamp: "  " });
  assert.equal(noTimeStamp.code, ERROR_CODES.INVALID_WRITE_PAYLOAD);
  const empty = await save(openRecord(), "  ", "");
  assert.equal(empty.code, ERROR_CODES.INVALID_WRITE_PAYLOAD);

  // Even if the payload cannot be built, nothing is sent.
  const noPayload = setup(() => ({ ok: true, data: {} }), {
    ...Contracts,
    buildSaveAnamnesisPayload: () => null,
  });
  const res = await noPayload.handlers[ACTIONS.SAVE_ANAMNESIS](SESSION, {
    record: openRecord(),
    motivoConsulta: "Control",
  });
  assert.equal(res.code, ERROR_CODES.INVALID_WRITE_PAYLOAD);

  assert.equal(puts() + noPayload.puts(), 0);
});

test("SAVE_ANAMNESIS: a locked record is a conflict, other errors pass through, an unreadable answer keeps the text", async () => {
  const locked = setup(() => ({
    ok: false,
    code: ERROR_CODES.API_ERROR,
    status: 500,
    error: "Error en Eloísa (500): La atención se encuentra bloqueada",
  }));
  const conflict = await locked.handlers[ACTIONS.SAVE_ANAMNESIS](SESSION, {
    record: openRecord(),
    motivoConsulta: "Control",
  });
  assert.equal(conflict.code, ERROR_CODES.WRITE_CONFLICT);

  const generic = setup(() => ({ ok: false, code: ERROR_CODES.API_ERROR, status: 500, error: "x" }));
  const passed = await generic.handlers[ACTIONS.SAVE_ANAMNESIS](SESSION, {
    record: openRecord(),
    motivoConsulta: "Control",
  });
  assert.equal(passed.code, ERROR_CODES.API_ERROR);

  // Eloísa saved but answered something that is not an attention: keep what was written.
  const unreadable = setup(() => ({ ok: true, data: null }));
  const saved = await unreadable.handlers[ACTIONS.SAVE_ANAMNESIS](SESSION, {
    record: openRecord(),
    motivoConsulta: "Control sintetico",
    historiaEnfermedad: "Paciente Sintetico Prueba estable.",
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.record.id, 500123);
  assert.equal(saved.record.motivoConsulta, "Control sintetico");
  assert.equal(saved.record.historiaEnfermedad, "Paciente Sintetico Prueba estable.");
  assert.equal(unreadable.puts(), 1);
});
