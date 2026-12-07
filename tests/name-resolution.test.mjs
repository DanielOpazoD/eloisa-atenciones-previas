// When Eloísa shows the open patient's name but no RUN, the copiers resolve the
// patient by name. That guess decides whose prescriptions and diagnoses are
// offered for copying, so it must be whole-word and fail closed when ambiguous.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createRayenDomReader } = require("../inpage/rayen-dom-reader.js");
const { createRayenActionHandlers } = require("../inpage/rayen-action-handlers.js");

const SESSION = { loggedIn: true, nodeId: 5576, fnpId: 100001 };
const { normalizeColHeader } = createRayenDomReader({ doc: null });

function appointment(id, name, rut) {
  return { IdCita: id * 10, UsuarioAps: { Id: id, NombreFormateado: name, Rut: rut } };
}

/** Diagnoses lookup for a page that shows `nameOnScreen` and no RUN. */
async function resolveFor(nameOnScreen, { today = [], recent = [] } = {}) {
  const historyFor = [];
  const handlers = createRayenActionHandlers({
    contracts: Contracts,
    rayenFetch: async () => ({ ok: false, code: "API_ERROR" }),
    fetchSilentRayenGet: async (_s, path) => (path.startsWith("Citas/ListaPacientesCitados") ? today : []),
    fetchChunkedHistorial: async () => ({ ok: true, attentions: recent }),
    fetchSinglePatientFullHistory: async (_s, idUsuario) => {
      historyFor.push(idUsuario);
      return { ok: true, data: [] };
    },
    fetchReportPdf: async () => ({ ok: false }),
    resolveUserId: async () => 0,
    parseUsuarioApsRecord: () => null,
    sanitizeSession: (s) => s,
    domReader: {
      normalizeColHeader,
      readScheduledAppointmentsFromDom: () => [],
      collectDomAppointmentsForRange: () => [],
      readActivePatientFromDom: () => ({ rutRaw: "", name: nameOnScreen }),
    },
  });
  const res = await handlers[Contracts.ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT](SESSION, {});
  return { res, historyFor };
}

test("name on screen: one person whose name starts the same, word by word, is resolved", async () => {
  const { res, historyFor } = await resolveFor("Paciente Sintetico", {
    today: [appointment(9001, "PACIENTE SINTÉTICO PRUEBA", "12.345.678-5")],
  });
  assert.equal(res.ok, true);
  assert.equal(res.idUsuario, 9001);
  assert.deepEqual(historyFor, [9001]);
});

test("name on screen: part of a word is not a match («Juan» is not «Juana»)", async () => {
  const { res, historyFor } = await resolveFor("Juan", {
    today: [appointment(9002, "JUANA SINTETICO PRUEBA", "11.111.111-1")],
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, Contracts.ERROR_CODES.USER_ID_NOT_FOUND);
  assert.deepEqual(historyFor, [], "no history may be read for someone else");
});

test("name on screen: two different people fit, so nobody is guessed and the RUN is asked", async () => {
  const today = [
    appointment(9003, "PACIENTE SINTETICO UNO", "11.111.111-1"),
    appointment(9004, "PACIENTE SINTETICO DOS", "22.222.222-2"),
  ];
  const { res, historyFor } = await resolveFor("Paciente Sintetico", { today });
  assert.equal(res.code, Contracts.ERROR_CODES.USER_ID_NOT_FOUND);
  assert.match(res.error, /RUN/);
  assert.deepEqual(historyFor, []);

  // The same person twice today (two appointments) is still one person.
  const twice = await resolveFor("Paciente Sintetico Uno", {
    today: [today[0], { ...today[0], IdCita: 1 }],
  });
  assert.equal(twice.res.idUsuario, 9003);
});

test("name on screen: with nobody today, the last 30 days decide under the same rule", async () => {
  const recent = [
    { Id: 1, NombreCompleto: "Paciente Sintetico Tres", RutPaciente: "333333333", IdUsuarioAps: 9005 },
    { Id: 2, NombreCompleto: "Paciente Sintetico Tres", RutPaciente: "333333333", IdUsuarioAps: 9005 },
  ];
  const one = await resolveFor("Paciente Sintetico Tres", { recent });
  assert.equal(one.res.idUsuario, 9005);

  const ambiguous = await resolveFor("Paciente Sintetico", {
    recent: [...recent, { Id: 3, NombreCompleto: "Paciente Sintetico Cuatro", RutPaciente: "444444444", IdUsuarioAps: 9006 }],
  });
  assert.equal(ambiguous.res.code, Contracts.ERROR_CODES.USER_ID_NOT_FOUND);
});
