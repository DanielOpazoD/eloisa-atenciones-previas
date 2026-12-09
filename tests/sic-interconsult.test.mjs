import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import * as clinical from "../lib/clinical/index.js";
import {
  buildSpecialtyLookupMap,
  normalizeSicSpecialties,
  normalizeSicMotivos,
  normalizeSicDestinations,
  normalizeExistingSic,
  buildSicFundamentosDraft,
  buildCreateSicPayload,
} from "../lib/clinical/sic-interconsult.js";
import { createSicInterconsultModal } from "../ui/sic-interconsult-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const { createRayenClinicalOrdersHandlers } = require("../inpage/rayen-clinical-orders-handlers.js");

test("sic-interconsult pure domain normalizes specialties/destinations, pre-drafts fundamentos, and validates HAR payload fail-closed", () => {
  const lookup = buildSpecialtyLookupMap([
    { Id: 127, Nombre: "Gastroenterología Adulto", CodigoDeis: "07-110-2" },
    { Id: 6, Nombre: "Cardiología Adulto", CodigoDeis: "07-105-0" },
    { Id: 99, Nombre: "Borrada", EsBorrado: true },
  ]);
  const specs = normalizeSicSpecialties(
    [
      { Id: 93845, IdEspecialidad: 127, GrupoEtario: 2, EsBorrado: false },
      { Id: 93790, IdEspecialidad: 6, GrupoEtario: 0, EsBorrado: false },
      { Id: 93900, IdEspecialidad: 200, GrupoEtario: 1, EsBorrado: false },
    ],
    lookup,
    48
  );
  assert.equal(specs.length, 2);
  assert.equal(specs[0].nombre, "Cardiología Adulto");
  assert.equal(specs[1].idSic, 93845);
  assert.equal(specs[1].codigoDeis, "07-110-2");

  const motivos = normalizeSicMotivos([]);
  assert.equal(motivos.length, 5);
  assert.equal(motivos[4].descripcion, "Otro");

  const dests = normalizeSicDestinations([
    {
      Id: 451865,
      IdNodoDestino: 5576,
      Centro: "Hospital Hanga Roa",
      CodigoCentro: "12-107",
      IdSistemaDestino: 1,
      SistemaDestino: { Id: 1, ConsultaSubEspecialidad: false },
    },
    { Id: 451866, IdNodoDestino: 5576, Centro: "Duplicado" },
  ]);
  assert.equal(dests.length, 1);
  assert.equal(dests[0].centro, "Hospital Hanga Roa");

  const draft = buildSicFundamentosDraft({
    anamnesis: "Dispepsia crónica de 6 meses sin respuesta a IBP.",
    examenFisico: "Abdomen blando, indoloro.",
    diagnoses: [{ idDiagnostico: 8355, nombre: "Dispepsia funcional", esPrincipal: true }],
    specialtyName: "Gastroenterología Adulto",
    ageLabel: "48a",
  });
  assert.match(draft, /48a/);
  assert.match(draft, /Dispepsia funcional/);
  assert.match(draft, /Gastroenterología Adulto/);

  // Fail-closed: missing principal diagnosis returns null
  assert.equal(
    buildCreateSicPayload({
      idAtencion: 756752461,
      idUsuario: 6954209,
      idFuncionario: 439550,
      idNodoOrigen: 5576,
      specialty: specs[1],
      destination: dests[0],
      diagnoses: [{ idDiagnostico: 8355, nombre: "Dispepsia", esPrincipal: false }],
      idMotivoInterconsulta: 3,
      fundamentosClinicos: draft,
      fechaHora: "20261208 203545",
    }),
    null
  );

  // Fail-closed: motivo 5 ("Otro") requires observacionMotivoInterconsulta
  assert.equal(
    buildCreateSicPayload({
      idAtencion: 756752461,
      idUsuario: 6954209,
      idFuncionario: 439550,
      idNodoOrigen: 5576,
      specialty: specs[1],
      destination: dests[0],
      diagnoses: [{ idDiagnostico: 8355, nombre: "Dispepsia", esPrincipal: true }],
      idMotivoInterconsulta: 5,
      observacionMotivoInterconsulta: "",
      fundamentosClinicos: draft,
      fechaHora: "20261208 203545",
    }),
    null
  );

  const wire = buildCreateSicPayload({
    idAtencion: 756752461,
    idCita: 825408861,
    idUsuario: 6954209,
    idFuncionario: 439550,
    idNodoOrigen: 5576,
    idSector: 35329,
    codigoEstablecimientoOrigen: "12-107",
    especialidadOrigenId: 73,
    specialty: specs[1],
    destination: dests[0],
    diagnoses: [{ idDiagnostico: 8355, nombre: "Dispepsia", esPrincipal: true }],
    idMotivoInterconsulta: 3,
    prioridad: 3,
    fundamentosClinicos: draft,
    fechaHora: "20261208 203545",
  });
  assert.ok(Array.isArray(wire) && wire.length === 1);
  assert.equal(wire[0].IdEspecialidad, "127");
  assert.equal(wire[0].IdNodoDestino, "5576");
  assert.equal(wire[0].Prioridad, "3");
  assert.equal(wire[0].XCodigoEspecialidadEstablecimiento, "07-110-2");
  assert.equal(/** @type {any} */ (wire[0].DestinoSIC).Id, 451865);

  const existing = normalizeExistingSic(
    { Id: 22022546, IdEspecialidad: 127, IdMotivoInterconsulta: 3, Prioridad: 3, FundamentosClinicos: "Estudio" },
    lookup
  );
  assert.equal(existing?.specialtyName, "Gastroenterología Adulto");
  assert.equal(existing?.prioridadLabel, "Alta");
});

test("rayen-clinical-orders-handlers executes SIC context, destinations, POST create, and DELETE", async () => {
  /** @type {Array<{ path: string, method: string }>} */
  const calls = [];
  const handlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async (_session, path, options = {}) => {
      calls.push({ path, method: String(options.method || "GET") });
      if (path.startsWith("FichaClinica/Atencion/")) {
        return {
          ok: true,
          data: {
            Id: 756752461,
            IdCita: 825408861,
            IdUsuarioAps: 6954209,
            IdFuncionarioPrestador: 439550,
            IdNodo: 5576,
            Estado: 1,
            Anamnesis: "Control",
            TimeStamp: "TS1",
          },
        };
      }
      if (path.startsWith("FichaClinica/RecuperarAtencion/")) {
        return {
          ok: true,
          data: {
            diagnosis: [{ Id: 1, IdDiagnostico: 8355, Diagnostico: "HTA", EsPrincipal: true }],
            interconsultation: [{ Id: 22022546, IdEspecialidad: 127, IdMotivoInterconsulta: 3, Prioridad: 2 }],
          },
        };
      }
      if (path.startsWith("ReferenciaYContrarreferencia/EspecialidadSICEstablecimientoOrigen/")) {
        return { ok: true, data: [{ Id: 93845, IdEspecialidad: 127, GrupoEtario: 0 }] };
      }
      if (path.startsWith("ReferenciaYContrarreferencia/CodigosEspecialidadOrigen/")) {
        return { ok: true, data: [{ Id: 73, Nombre: "Medicina Familiar" }] };
      }
      if (path.startsWith("ReferenciaYContrarreferencia/DestinoSICEstablecimiento/")) {
        return {
          ok: true,
          data: [{ Id: 451865, IdNodoDestino: 5576, Centro: "Hospital Hanga Roa", CodigoCentro: "12-107" }],
        };
      }
      if (path === "ReferenciaYContrarreferencia/SolicitudInterconsulta") {
        return { ok: true, data: [{ Id: 22022599 }] };
      }
      if (path === "ReferenciaYContrarreferencia/SolicitudInterconsulta/22022546") {
        return { ok: true, data: {} };
      }
      return { ok: true, data: [] };
    },
  });

  const session = { nodeId: 5576, fnpId: 439550, codigoDeis: "12-107" };
  const ctx = await handlers[contracts.ACTIONS.FETCH_SIC_CONTEXT](session, { attentionId: 756752461 });
  assert.equal(ctx.ok, true);
  assert.equal(/** @type {any[]} */ (ctx.existingSics).length, 1);

  const dest = await handlers[contracts.ACTIONS.FETCH_SIC_DESTINATIONS](session, {
    idEspecialidadSic: 93845,
    idUsuario: 6954209,
    idDiagnostico: 8355,
    esGes: false,
  });
  assert.equal(dest.ok, true);
  assert.equal(/** @type {any[]} */ (dest.destinations).length, 1);

  const created = await handlers[contracts.ACTIONS.CREATE_SIC](session, {
    attentionId: 756752461,
    payload: [{ IdEspecialidad: "127" }],
  });
  assert.equal(created.ok, true);

  const deleted = await handlers[contracts.ACTIONS.DELETE_SIC](session, {
    attentionId: 756752461,
    sicId: 22022546,
  });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deletedId, 22022546);
  assert.ok(calls.some((c) => c.method === "POST" && c.path.includes("SolicitudInterconsulta")));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.path.endsWith("/22022546")));
});

test("createSicInterconsultModal drafts fundamentos, loads SSMO destinations, emits SIC, and deletes with confirm", async () => {
  const domEnv = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    /** @type {string[]} */
    const actionsSent = [];
    let existingSics = [
      { Id: 22022546, IdEspecialidad: 127, IdMotivoInterconsulta: 3, Prioridad: 2, FundamentosClinicos: "Previo" },
    ];
    const modal = createSicInterconsultModal({
      modalEl: /** @type {any} */ (modalEl),
      clinical,
      callBridge: async (msg) => {
        actionsSent.push(String(msg.action));
        if (msg.action === clinical.ACTIONS.FETCH_SIC_CONTEXT) {
          return {
            ok: true,
            record: { id: 756752461, idCita: 825408861, idUsuarioAps: 6954209, idNodo: 5576, anamnesis: "Pirosis crónica" },
            diagnoses: [{ Id: 1, IdDiagnostico: 8355, Diagnostico: "ERGE", EsPrincipal: true, IdSector: 35329 }],
            existingSics,
            sicSpecialtiesOrigin: [{ Id: 93845, IdEspecialidad: 127, GrupoEtario: 0 }],
            originSpecialties: [{ Id: 73, Nombre: "Medicina Familiar" }],
            specialtyCatalog: [{ Id: 127, Nombre: "Gastroenterología", CodigoDeis: "07-110-2" }],
            motivosCatalog: [],
            codigoDeisOrigen: "12-107",
          };
        }
        if (msg.action === clinical.ACTIONS.FETCH_SIC_DESTINATIONS) {
          return {
            ok: true,
            destinations: [{ Id: 451865, IdNodoDestino: 5576, Centro: "Hospital Hanga Roa", CodigoCentro: "12-107" }],
          };
        }
        if (msg.action === clinical.ACTIONS.CREATE_SIC) {
          existingSics = [...existingSics, { Id: 22022599, IdEspecialidad: 127, IdMotivoInterconsulta: 1, Prioridad: 2, FundamentosClinicos: "Nuevo" }];
          return { ok: true, sic: { Id: 22022599 } };
        }
        if (msg.action === clinical.ACTIONS.DELETE_SIC) {
          existingSics = existingSics.filter((s) => s.Id !== msg.sicId);
          return { ok: true, deletedId: Number(msg.sicId) };
        }
        return { ok: false };
      },
      onPolishFundamentos: async () => ({ ok: true, text: "Paciente con ERGE refractario a terapia estándar." }),
    });

    modal.open(
      /** @type {any} */ ({ id: 756752461, idCita: 825408861, idUsuario: 6954209, patientName: "Paciente Prueba", ageText: "48a" }),
      /** @type {any} */ ({ fnpId: 439550, nodeId: 5576, codigoDeis: "12-107" })
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(modal.isOpen(), true);
    assert.ok(actionsSent.includes(clinical.ACTIONS.FETCH_SIC_CONTEXT));

    // Select specialty -> loads SSMO destination automatically
    const selects = modalEl.querySelectorAll("select");
    selects[0].value = "127";
    selects[0].dispatch("change", { target: selects[0] });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(actionsSent.includes(clinical.ACTIONS.FETCH_SIC_DESTINATIONS));

    const deepText = (/** @type {any} */ node) =>
      `${node?.textContent || ""}${(node?.children || []).map(deepText).join("")}`;

    // Click AI polish button
    const polishBtn = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("Pulir con IA"));
    assert.ok(polishBtn);
    polishBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(modalEl.querySelector("textarea")?.value || "", /ERGE refractario/);

    // Click Emitir SIC en Eloísa
    const emitBtn = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("Emitir SIC en Eloísa"));
    assert.ok(emitBtn && !emitBtn.disabled);
    emitBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(actionsSent.includes(clinical.ACTIONS.CREATE_SIC));

    // Delete existing SIC (two-step inline confirmation)
    const delBtn = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("Eliminar"));
    assert.ok(delBtn);
    delBtn.click();
    const confirmBtn = modalEl.querySelectorAll("button").find((b) => deepText(b) === "Confirmar");
    assert.ok(confirmBtn);
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(actionsSent.includes(clinical.ACTIONS.DELETE_SIC));
  } finally {
    domEnv.restore();
  }
});
