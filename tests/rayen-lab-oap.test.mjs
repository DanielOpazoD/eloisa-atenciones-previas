import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import * as clinical from "../lib/clinical/index.js";
import {
  normalizeRayenLabGroups,
  normalizeLabExams,
  normalizeExamHistory,
  findRecentDuplicateExams,
  buildCreateLabOrderPayload,
  normalizeOapSections,
  normalizeOapExams,
  normalizeOapDestinations,
  evaluateOapClinicalSafety,
  buildCreateOapOrderPayload,
} from "../lib/clinical/rayen-lab-oap.js";
import { createRayenOrdersModal } from "../ui/rayen-orders-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const { createRayenClinicalOrdersHandlers } = require("../inpage/rayen-clinical-orders-handlers.js");

const deepText = (/** @type {any} */ node) =>
  `${node?.textContent || ""}${(node?.children || []).map(deepText).join("")}`;

test("rayen-lab-oap pure domain builds exact HAR Lab & OAP payloads, flags duplicates, and evaluates ASA/consent", () => {
  const groups = normalizeRayenLabGroups([
    { Id: 11917, Nombre: "Cardiología", IdNodo: 5576, Eliminado: false },
    { Id: 11901, Nombre: "Cartera Local", IdNodo: 5576, Eliminado: false },
    { Id: 99, Nombre: "Borrado", Eliminado: true },
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].id, 11917);

  const exams = normalizeLabExams([
    { Id: 514, Nombre: "Creatinina en Sangre", CodigoFonasa: "0302023", FormularioEstructura: "" },
    { Id: 560, Nombre: "Colesterol total (proc. aut.)", CodigoFonasa: "0302067" },
  ]);
  const now = new Date(2026, 11, 8);
  const hist = normalizeExamHistory(
    [{ Id: 1, Nombre: "Creatinina en Sangre", CodigoFonasa: "0302023", FechaHoraExamen: "20261125 090000" }],
    now
  );
  const dupes = findRecentDuplicateExams(exams, hist, 30);
  assert.equal(dupes.length, 1);
  assert.equal(dupes[0].examName, "Creatinina en Sangre");

  const labWire = buildCreateLabOrderPayload({
    idAtencion: 756752461,
    idUsuario: 6954209,
    idFuncionario: 439550,
    idInstrumento: 7,
    idNodoOrigen: 5576,
    diagnoses: [{ idDiagnostico: 8355, nombre: "HTA", esPrincipal: true }],
    exams,
    observacionesClinicas: "Ayunas 12h",
    esUrgente: false,
    fechaHora: "20261208 203520",
  });
  assert.ok(Array.isArray(labWire) && labWire.length === 1);
  assert.equal(labWire[0].ExamenesDeLaboratorio.length, 2);
  assert.equal(labWire[0].ExamenesDeLaboratorio[0].EstadoExamen, 31);
  assert.equal(labWire[0].ExamenesDeLaboratorio[0].PruebaDiagnostica.CodigoFonasa, "0302067");

  const sections = normalizeOapSections([
    { Id: 4, Nombre: "Ecografías", TipoDePrueba: 2 },
    { Id: 1, Nombre: "Estudios Mamarios", TipoDePrueba: 2 },
  ]);
  assert.equal(sections.length, 2);

  const oapExams = normalizeOapExams([
    {
      Id: 1670,
      IdSeccion: 12,
      Nombre: "Gastroduodenoscopia (incluye esofagoscopia)",
      CodigoInterno: "18-01-001",
      CodigoFonasa: "18-01-001",
      CodigoFlorence: "18-01-001",
      TipoDePrueba: 1,
      TimeStamp: "00000005BD415BF2",
    },
  ]);
  const dests = normalizeOapDestinations([
    {
      Id: 824561,
      IdNodoDestino: 5576,
      IdPdiEstablecimientoOrigen: 759048,
      UsaSistemaDerivacion: true,
      RequiereASA: true,
      TipoIntegracion: 1,
      TimeStamp: "000000088FFC5B70",
      SistemaDestino: { Id: 1, DescripcionSDD: "Rayen" },
    },
  ]);
  const safety = evaluateOapClinicalSafety(oapExams[0], dests[0]);
  assert.equal(safety.needsAsa, true);
  assert.equal(safety.needsConsent, true);
  assert.match(safety.summary, /ASA/);
  assert.match(safety.summary, /endoscópico/i);

  const oapWire = buildCreateOapOrderPayload({
    idAtencion: 756752461,
    idCita: 825408861,
    idUsuario: 6954209,
    idFuncionario: 439550,
    idNodoOrigen: 5576,
    idSector: 35329,
    exam: oapExams[0],
    destino: dests[0],
    diagnoses: [{ idDiagnostico: 8355, nombre: "Dispepsia", esPrincipal: true }],
    prioridad: 2,
    fundamentosClinicos: "Dispepsia refractaria con signos de alarma.",
    fechaHora: "20261208 203417",
  });
  assert.ok(Array.isArray(oapWire) && oapWire.length === 1);
  assert.equal(oapWire[0].TipoDePrueba, 1);
  assert.equal(oapWire[0].IdNodEmite, 5576);
  assert.equal(oapWire[0].DestinoOAP.RequiereASA, true);
  assert.equal(oapWire[0].PruebasDiagnosticas[0].Id, 1670);
});

test("rayen-oap-handlers executes Lab & OAP context, DestinoOAP, POST create, and DELETE", async () => {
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
            TimeStamp: "TS1",
          },
        };
      }
      if (path.startsWith("FichaClinica/RecuperarAtencion/")) {
        return {
          ok: true,
          data: {
            diagnosis: [{ Id: 1, IdDiagnostico: 8355, Diagnostico: "HTA", EsPrincipal: true }],
            laboratory: [{ Id: 21862211, ExamenesDeLaboratorio: [{ PruebaDiagnostica: { Nombre: "Glicemia" } }] }],
            examOrders: [{ Id: 11387314, Prioridad: 2, PruebasDiagnosticas: [{ Nombre: "Gastroduodenoscopia" }] }],
          },
        };
      }
      if (path.startsWith("Laboratorio/GrupoExamenLaboratorio/")) return { ok: true, data: [{ Id: 11917, Nombre: "Cardiología" }] };
      if (path.startsWith("Laboratorio/PruebaDiagnostica/")) return { ok: true, data: [{ Id: 514, Nombre: "Creatinina", CodigoFonasa: "0302023" }] };
      if (path === "Laboratorio/OrdenAtencionLaboratorio") return { ok: true, data: [{ Id: 21862299 }] };
      if (path === "Laboratorio/OrdenAtencionLaboratorio/21862211") return { ok: true, data: {} };
      if (path.startsWith("ReferenciaYContrarreferencia/PdiEstablecimientoOrigen/")) return { ok: true, data: [{ Id: 759048 }] };
      if (path.startsWith("ReferenciaYContrarreferencia/DestinoOAP/")) {
        return { ok: true, data: [{ Id: 824561, IdNodoDestino: 5576, IdPdiEstablecimientoOrigen: 759048, RequiereASA: true }] };
      }
      if (path === "ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica") return { ok: true, data: [{ Id: 11387399 }] };
      if (path === "ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica/11387314") return { ok: true, data: {} };
      return { ok: true, data: [] };
    },
  });

  const session = { nodeId: 5576, fnpId: 439550 };
  const labCtx = await handlers[contracts.ACTIONS.FETCH_RAYEN_LAB_CONTEXT](session, { attentionId: 756752461 });
  assert.equal(labCtx.ok, true);
  const labCreated = await handlers[contracts.ACTIONS.CREATE_RAYEN_LAB_ORDER](session, {
    attentionId: 756752461,
    payload: [{ IdAtencion: 756752461 }],
  });
  assert.equal(labCreated.ok, true);
  const labDeleted = await handlers[contracts.ACTIONS.DELETE_RAYEN_LAB_ORDER](session, {
    attentionId: 756752461,
    orderId: 21862211,
  });
  assert.equal(labDeleted.deletedId, 21862211);

  const destRes = await handlers[contracts.ACTIONS.FETCH_RAYEN_OAP_DESTINO](session, { pruebaId: 1670 });
  assert.equal(destRes.ok, true);
  assert.equal(/** @type {any[]} */ (destRes.destinations)[0].RequiereASA, true);
  const oapCreated = await handlers[contracts.ACTIONS.CREATE_RAYEN_OAP_ORDER](session, {
    attentionId: 756752461,
    payload: [{ IdAtencion: 756752461 }],
  });
  assert.equal(oapCreated.ok, true);
  const oapDeleted = await handlers[contracts.ACTIONS.DELETE_RAYEN_OAP_ORDER](session, {
    attentionId: 756752461,
    orderId: 11387314,
  });
  assert.equal(oapDeleted.deletedId, 11387314);
  assert.ok(calls.some((c) => c.method === "POST" && c.path === "Laboratorio/OrdenAtencionLaboratorio"));
  assert.ok(calls.some((c) => c.method === "POST" && c.path === "ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica"));
});

test("createRayenOrdersModal handles Lab duplicate warnings + emit and OAP EDA ASA alert + emit", async () => {
  const domEnv = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    /** @type {string[]} */
    const actionsSent = [];
    const modal = createRayenOrdersModal({
      modalEl: /** @type {any} */ (modalEl),
      clinical,
      callBridge: async (msg) => {
        actionsSent.push(String(msg.action));
        if (msg.action === clinical.ACTIONS.FETCH_RAYEN_LAB_CONTEXT) {
          return {
            ok: true,
            record: { id: 756752461, idCita: 825408861, idUsuarioAps: 6954209, idNodo: 5576, anamnesis: "Control crónico" },
            diagnoses: [{ Id: 1, IdDiagnostico: 8355, Diagnostico: "HTA", EsPrincipal: true }],
            existingLabOrders: [],
            groups: [{ Id: 11917, Nombre: "Cardiología" }],
            history: [{ Id: 1, Nombre: "Creatinina", CodigoFonasa: "0302023", FechaHoraExamen: "20261205 100000" }],
          };
        }
        if (msg.action === clinical.ACTIONS.FETCH_RAYEN_LAB_GROUP_EXAMS) {
          return { ok: true, exams: [{ Id: 514, Nombre: "Creatinina", CodigoFonasa: "0302023" }] };
        }
        if (msg.action === clinical.ACTIONS.CREATE_RAYEN_LAB_ORDER) return { ok: true, order: { Id: 21862299 } };
        if (msg.action === clinical.ACTIONS.FETCH_RAYEN_OAP_CONTEXT) {
          return {
            ok: true,
            record: { id: 756752461, idCita: 825408861, idUsuarioAps: 6954209, idNodo: 5576, anamnesis: "Dispepsia" },
            diagnoses: [{ Id: 1, IdDiagnostico: 8355, Diagnostico: "Dispepsia", EsPrincipal: true }],
            existingOapOrders: [],
            sections: [],
            history: [],
          };
        }
        if (msg.action === clinical.ACTIONS.FETCH_RAYEN_OAP_EXAMS) {
          return {
            ok: true,
            exams: [{ Id: 1670, IdSeccion: 12, Nombre: "Gastroduodenoscopia", CodigoFonasa: "18-01-001", TipoDePrueba: 1 }],
          };
        }
        if (msg.action === clinical.ACTIONS.FETCH_RAYEN_OAP_DESTINO) {
          return {
            ok: true,
            destinations: [{ Id: 824561, IdNodoDestino: 5576, IdPdiEstablecimientoOrigen: 759048, RequiereASA: true }],
          };
        }
        if (msg.action === clinical.ACTIONS.CREATE_RAYEN_OAP_ORDER) return { ok: true, order: { Id: 11387399 } };
        return { ok: true };
      },
    });

    modal.open(
      /** @type {any} */ ({ id: 756752461, idCita: 825408861, idUsuario: 6954209, patientName: "Paciente Prueba", ageText: "52a" }),
      /** @type {any} */ ({ fnpId: 439550, nodeId: 5576 }),
      { tab: "lab" }
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(actionsSent.includes(clinical.ACTIONS.FETCH_RAYEN_LAB_GROUP_EXAMS));

    // Select Creatinina -> duplicate alert appears -> emit Lab
    const cbs = modalEl.querySelectorAll("input").filter((i) => i.getAttribute("type") === "checkbox");
    assert.ok(cbs.length >= 1);
    cbs[0].dispatch("change", { target: cbs[0] });
    assert.match(deepText(modalEl), /Posible duplicación reciente/);

    const emitLabBtn = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("Emitir Lab"));
    assert.ok(emitLabBtn && !emitLabBtn.disabled);
    emitLabBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(actionsSent.includes(clinical.ACTIONS.CREATE_RAYEN_LAB_ORDER));

    // Switch to OAP / EDA tab -> pick Gastroduodenoscopia -> ASA alert appears -> emit OAP
    const oapTab = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("EDA / Imágenes"));
    assert.ok(oapTab);
    oapTab.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(actionsSent.includes(clinical.ACTIONS.FETCH_RAYEN_OAP_EXAMS));

    const radios = modalEl.querySelectorAll("input").filter((i) => i.getAttribute("type") === "radio");
    assert.ok(radios.length >= 1);
    radios[0].dispatch("change", { target: radios[0] });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(actionsSent.includes(clinical.ACTIONS.FETCH_RAYEN_OAP_DESTINO));
    assert.match(deepText(modalEl), /Requiere evaluación ASA/);

    const emitOapBtn = modalEl.querySelectorAll("button").find((b) => deepText(b).includes("Emitir orden en Eloísa"));
    assert.ok(emitOapBtn && !emitOapBtn.disabled);
    emitOapBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(actionsSent.includes(clinical.ACTIONS.CREATE_RAYEN_OAP_ORDER));
  } finally {
    domEnv.restore();
  }
});
