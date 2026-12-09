import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import * as clinical from "../lib/clinical/index.js";
import {
  normalizeRayenActivityCatalog,
  rankQuickActivities,
  normalizeLiveDiagnosis,
  buildSaveActivityPayload,
  buildUpdateDiagnosisPayload,
  summarizeActivityAndGesChecks,
} from "../lib/clinical/activity-ges.js";
import { createEncounterControlModal } from "../ui/encounter-control-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const { createRayenClinicalOrdersHandlers } = require("../inpage/rayen-clinical-orders-handlers.js");

test("activity-ges pure domain normalizes catalogs, ranks quick activities, builds HAR payloads, and summarizes GES checks", () => {
  const catalog = normalizeRayenActivityCatalog([
    { Id: 10, Nombre: "Curación", CodigoInterno: "CUR", EsProcedimiento: true },
    { Id: 7084, Nombre: "Consulta Médica Medicina Interna", CodigoInterno: "CMMI", EsConsulta: true },
    { Id: 7090, Nombre: "Telemedicina Control Crónico", CodigoInterno: "TLM", EsControl: true },
    { Id: 7084, Nombre: "Duplicada", CodigoInterno: "DUP" },
    { Id: 99, Nombre: "Borrada", EsBorrado: true },
  ]);
  assert.equal(catalog.length, 3);
  const ranked = rankQuickActivities(catalog, 2);
  assert.equal(ranked[0].id, 7084);
  assert.equal(ranked[1].id, 7090);

  const actPayload = buildSaveActivityPayload({
    idAtencion: 756752461,
    idUsuario: 6954209,
    idFuncionario: 439550,
    idNodo: 5576,
    idInstrumento: 7,
    activity: ranked[0],
    fecha: "20261208 202801",
    edadUsuario: 53060220,
    idInstitucionPrevisional: 1,
    idSexoUsuario: 2,
  });
  assert.equal(actPayload?.[0]?.IdActividad, 7084);
  assert.equal(actPayload?.[0]?.EsNuevo, true);
  assert.equal(actPayload?.[0]?.Cantidad, 1);

  const dx = normalizeLiveDiagnosis({
    Id: 884110235,
    IdDiagnostico: 8355,
    Diagnostico: "Hipertensión esencial primaria",
    EstadoDiagnostico: 2,
    EsPrincipal: false,
    EsAuge: true,
    NotifGes: false,
    IdProblemaSalud: 21,
    IdAtencion: 756752461,
    IdUsuario: 6954209,
    IdSector: 35329,
    TimeStamp: "00000008E3509534",
  });
  assert.ok(dx);
  const putBody = buildUpdateDiagnosisPayload({
    diagnosis: dx,
    patch: { esPrincipal: true, notifGes: true },
    nodeId: 5576,
    fnpId: 439550,
  });
  assert.equal(putBody?.[0]?.EsPrincipal, true);
  assert.equal(putBody?.[0]?.EsAuge, true);
  assert.equal(putBody?.[0]?.notifGes, true);
  assert.equal(putBody?.[0]?.TimeStamp, "00000008E3509534");

  const summary = summarizeActivityAndGesChecks({ activities: [], diagnoses: [dx] });
  assert.equal(summary.hasActivity, false);
  assert.equal(summary.hasPrincipalDx, false);
  assert.equal(summary.pendingGesCount, 1);
  assert.equal(summary.warnings.length, 3);
});

test("rayen-clinical-orders-handlers executes POST ActividadAtencion, PUT DiagnosticoAtencion/<ID>, and guards 409 conflicts", async () => {
  /** @type {Array<{ path: string, method: string, body?: unknown }>} */
  const calls = [];
  let nextPutStatus = 200;

  const handlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async (_session, path, options = {}) => {
      calls.push({ path, method: String(options.method || "GET"), body: options.body });
      if (path.startsWith("General/Actividad/Ids=")) {
        return { ok: true, data: [{ Id: 7084, Nombre: "Consulta Médica", CodigoInterno: "CMMI" }] };
      }
      if (path === "General/Actividad/") {
        return { ok: true, data: [{ Id: 1001, Nombre: "Consulta Abreviada", CodigoInterno: "CABRE" }] };
      }
      if (path.startsWith("FichaClinica/Atencion/")) {
        return {
          ok: true,
          data: {
            Id: 756752461,
            IdUsuarioAps: 6954209,
            IdFuncionarioRegistrador: 439550,
            IdInstrumento: 7,
            Estado: 1,
            TimeStamp: "TS-ATT-1",
          },
        };
      }
      if (path.startsWith("FichaClinica/RecuperarAtencion/")) {
        return {
          ok: true,
          data: {
            diagnosis: [
              {
                Id: 884110235,
                IdDiagnostico: 8355,
                EdadUsuarioAps: 53060220,
                IdInstitucionPrevisional: 1,
                IdSexo: 2,
              },
            ],
            activity: [],
          },
        };
      }
      if (path === "FichaClinica/ActividadAtencion") {
        return { ok: true, data: [{ Id: 1141756949, IdActividad: 7084, Cantidad: 1 }] };
      }
      if (path.startsWith("FichaClinica/DiagnosticoAtencion/")) {
        if (nextPutStatus === 409) {
          return { ok: false, status: 409, error: "Conflict TimeStamp" };
        }
        return { ok: true, data: [{ Id: 884110235, EsPrincipal: true, EsAuge: true, NotifGes: true }] };
      }
      return { ok: false, error: "Unexpected path" };
    },
  });

  const session = { nodeId: 5576, fnpId: 439550, instrumentId: 7, activityIds: [7084] };

  const catRes = await handlers[contracts.ACTIONS.FETCH_ACTIVITY_CATALOG](session, {});
  assert.equal(catRes.ok, true);
  assert.equal(/** @type {unknown[]} */ (catRes.activities).length, 2);

  const actRes = await handlers[contracts.ACTIONS.REGISTER_ATTENTION_ACTIVITY](session, {
    attentionId: 756752461,
    activity: { id: 7084, esVacuna: false, esOdontologica: false, esProcedimiento: false, esExamen: false },
  });
  assert.equal(actRes.ok, true);
  const postCall = calls.find((c) => c.path === "FichaClinica/ActividadAtencion");
  assert.ok(postCall);
  assert.equal(postCall.method, "POST");
  assert.equal(/** @type {Array<Record<string, unknown>>} */ (postCall.body)[0].EdadUsuario, 53060220);

  const dxRes = await handlers[contracts.ACTIONS.UPDATE_ATTENTION_DIAGNOSIS](session, {
    attentionId: 756752461,
    diagnosis: {
      id: 884110235,
      idDiagnostico: 8355,
      nombre: "Hipertensión esencial",
      estadoDiagnostico: 2,
      esPrincipal: false,
      esAuge: true,
      notifGes: false,
      timeStamp: "00000008E3509534",
    },
    patch: { esPrincipal: true, notifGes: true },
  });
  assert.equal(dxRes.ok, true);

  nextPutStatus = 409;
  const conflictRes = await handlers[contracts.ACTIONS.UPDATE_ATTENTION_DIAGNOSIS](session, {
    attentionId: 756752461,
    diagnosis: { id: 884110235, idDiagnostico: 8355, nombre: "HTA", timeStamp: "OLD" },
    patch: { esPrincipal: true },
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.code, contracts.ERROR_CODES.WRITE_CONFLICT);
});

test("encounter-control-modal renders quick activity chips and Principal/GES diagnosis toggles", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    /** @type {string[]} */
    const bridgeActions = [];

    const modal = createEncounterControlModal({
      modalEl,
      clinical,
      callBridge: async (msg) => {
        bridgeActions.push(String(msg.action));
        if (msg.action === clinical.ACTIONS.FETCH_ACTIVITY_CATALOG) {
          return {
            ok: true,
            activities: [{ Id: 7084, Nombre: "Consulta Médica", CodigoInterno: "CMMI", EsConsulta: true }],
          };
        }
        if (msg.action === clinical.ACTIONS.FETCH_OPEN_ATTENTION_STATE) {
          return {
            ok: true,
            record: { id: 501, idUsuarioAps: 9001, motivoConsulta: "Control" },
            attentionOrders: [],
            diagnoses: [
              {
                Id: 884110235,
                IdDiagnostico: 8355,
                Diagnostico: "Hipertensión esencial",
                EstadoDiagnostico: 2,
                EsPrincipal: false,
                EsAuge: true,
                NotifGes: false,
                TimeStamp: "TS-DX-1",
              },
            ],
            activities: [],
            diagnosesCount: 1,
            prescriptionsCount: 0,
            activitiesCount: 0,
          };
        }
        return { ok: true };
      },
      showToast: () => {},
    });

    await modal.open(
      {
        id: 501,
        idUsuario: 9001,
        patientName: "Paciente GES Demo",
        rutFormatted: "12.345.678-5",
        flags: { abierta: true },
        funcionarios: [{ id: 1001, nombre: "Dr. Prueba", instrumento: "Médico" }],
      },
      { loggedIn: true, fnpId: 1001, nodeId: 5576, doctorName: "Dr. Prueba" }
    );

    const quickActBtn = modalEl.querySelector('[data-ec-quick-activity="7084"]');
    assert.ok(quickActBtn, "Quick 1-click activity chip must render");
    quickActBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(bridgeActions.includes(clinical.ACTIONS.REGISTER_ATTENTION_ACTIVITY));

    const notifGesBtn = modalEl.querySelector('[data-ec-dx-toggle="notif-ges"]');
    assert.ok(notifGesBtn, "GES diagnosis must show Notificar GES toggle");
    notifGesBtn.click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(bridgeActions.includes(clinical.ACTIONS.UPDATE_ATTENTION_DIAGNOSIS));
    modal.close();
  } finally {
    env.restore();
  }
});
