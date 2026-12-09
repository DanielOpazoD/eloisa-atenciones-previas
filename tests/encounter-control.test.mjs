import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import {
  computeSuggestedControlDate,
  formatRayenDateTime,
  formatControlDateDisplay,
  formatControlIntervalLabel,
  summarizeCloseChecklist,
} from "../lib/clinical/encounter-control.js";
import { createEncounterControlModal } from "../ui/encounter-control-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createRayenWriteHandlers } = require("../inpage/rayen-write-handlers.js");

const OPEN_RAW_ATTENTION = {
  Id: 800101,
  IdAtencion: 800101,
  IdCita: 900101,
  IdUsuarioAps: 500101,
  IdFuncionarioPrestador: 42,
  IdFuncionarioRegistrador: 42,
  IdInstrumento: 7,
  IdNodo: 5576,
  IdInstitucionPrevisional: 1,
  IdSector: 3,
  Estado: 1,
  FechaYHoraInicio: "20261208 090000",
  FechaYHoraTermino: "20261208 093000",
  Anamnesis: {
    MotivoConsulta: "Control crónico",
    HistoriaEnfermedad: "Paciente estable en control.",
  },
  TimeStamp: "TS-ATT-V1",
};

test("encounter-control domain computes verified Rayen interval dates (0=days, 2=months) and checklist warnings", () => {
  const base = new Date(2026, 0, 31, 10, 15, 0); // Jan 31, 2026
  const plus1Month = computeSuggestedControlDate(base, 1, 2);
  assert.equal(formatControlDateDisplay(plus1Month), "28-02-2026", "clamps end-of-month cleanly");
  const plus15Days = computeSuggestedControlDate(base, 15, 0);
  assert.equal(formatControlDateDisplay(plus15Days), "15-02-2026");
  assert.match(formatRayenDateTime(base), /^20260131 101500$/);
  assert.equal(formatControlIntervalLabel(3, 2), "3 meses");
  assert.equal(formatControlIntervalLabel(1, 2), "1 mes");
  assert.equal(formatControlIntervalLabel(15, 0), "15 días");

  const emptyCheck = summarizeCloseChecklist({ diagnosesCount: 0 });
  assert.equal(emptyCheck.hasAnamnesis, false);
  assert.equal(emptyCheck.warnings.length, 2);

  const readyCheck = summarizeCloseChecklist({
    motivoConsulta: "Control HTA",
    diagnosesCount: 2,
    prescriptionsCount: 1,
    attentionOrdersCount: 1,
  });
  assert.equal(readyCheck.hasAnamnesis, true);
  assert.equal(readyCheck.warnings.length, 0);
});

test("rayen-write-handlers executes verified POST/PUT/DELETE OrdenAtencionInterna and 2-step close with TimeStamp propagation", async () => {
  const calls = [];
  let closeStatus = 200;

  const handlers = createRayenWriteHandlers({
    contracts: Contracts,
    rayenFetch: async (_session, path, options = {}) => {
      calls.push({ method: options.method || "GET", path, body: options.body });
      if (path.startsWith("FichaClinica/Atencion/EsModificado") || path.startsWith("FichaClinica/Atencion/Id=")) {
        return { ok: true, data: [OPEN_RAW_ATTENTION] };
      }
      if (path.startsWith("FichaClinica/RecuperarAtencion/")) {
        return {
          ok: true,
          data: {
            attentionOrder: [
              {
                Id: 7701,
                IdAtencion: 800101,
                IdUsuarioAps: 500101,
                IdInstrumento: 7,
                FechaEmision: "20261208 091000",
                CuantosDiasMas: 3,
                IdIntervalo: 2,
                FechaSugerida: "20270308 091000",
                PrioridadAlta: false,
                Motivo: "Control previo",
                Estado: 1,
                EsBorrado: false,
                TimeStamp: "TS-OA-1",
              },
            ],
            prescriptions: [{ Id: 1 }],
            diagnosis: [{ Id: 2 }],
            activity: [{ Id: 3 }],
          },
        };
      }
      if (options.method === "POST" && path === "FichaClinica/OrdenAtencionInterna") {
        const sent = options.body[0];
        assert.equal(sent.Id, 0);
        assert.equal(sent.EsNuevo, true);
        assert.equal(sent.EsModificado, false);
        assert.equal(sent.TimeStamp, "");
        return { ok: true, data: [{ ...sent, Id: 7702, TimeStamp: "TS-OA-NEW" }] };
      }
      if (options.method === "PUT" && path === "FichaClinica/OrdenAtencionInterna/7701") {
        const sent = options.body[0];
        assert.equal(sent.Id, 7701);
        assert.equal(sent.EsNuevo, false);
        assert.equal(sent.EsModificado, true);
        assert.equal(sent.TimeStamp, "TS-OA-1");
        return { ok: true, data: [{ ...sent, TimeStamp: "TS-OA-2" }] };
      }
      if (options.method === "DELETE" && path === "FichaClinica/OrdenAtencionInterna/7701") {
        return { ok: true, data: {} };
      }
      if (options.method === "PUT" && path === "FichaClinica/Atencion/800101") {
        assert.equal(options.body[0].Estado, 1);
        assert.equal(options.body[0].TimeStamp, "TS-ATT-V1");
        return { ok: true, data: [{ ...options.body[0], TimeStamp: "TS-ATT-V2" }] };
      }
      if (options.method === "PUT" && path === "FichaClinica/AtencionCambioEstadoCita") {
        assert.equal(options.body.IdEstadoCita, 5);
        assert.equal(options.body.Entidades[0].Estado, 2);
        assert.equal(options.body.Entidades[0].TimeStamp, "TS-ATT-V2");
        if (closeStatus !== 200) {
          return { ok: false, status: closeStatus, error: "Forbidden" };
        }
        return { ok: true, data: [{ ...options.body.Entidades[0], TimeStamp: "TS-ATT-V3" }] };
      }
      return { ok: false, status: 404, error: "Unexpected path " + path };
    },
  });

  const ownSession = { fnpId: 42, nodeId: 5576 };
  const otherSession = { fnpId: 99, nodeId: 5576 };

  // 1. Rejects other clinician fail-closed
  const denied = await handlers[Contracts.ACTIONS.FETCH_OPEN_ATTENTION_STATE](otherSession, {
    attentionId: 800101,
    idCita: 900101,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, Contracts.ERROR_CODES.NOT_OWN_ATTENTION);

  // 2. Reads live open attention state
  const stateRes = await handlers[Contracts.ACTIONS.FETCH_OPEN_ATTENTION_STATE](ownSession, {
    attentionId: 800101,
    idCita: 900101,
  });
  assert.equal(stateRes.ok, true);
  assert.equal(stateRes.attentionOrders.length, 1);
  assert.equal(stateRes.diagnosesCount, 1);

  // 3. Create new OA (POST)
  const created = await handlers[Contracts.ACTIONS.SAVE_ORDEN_ATENCION_INTERNA](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    cuantosDiasMas: 3,
    idIntervalo: 2,
    motivo: "Control con exámenes",
    prioridadAlta: true,
  });
  assert.equal(created.ok, true);
  assert.equal(created.created, true);
  assert.equal(created.order.id, 7702);

  // 4. Update existing OA (PUT with TimeStamp)
  const updated = await handlers[Contracts.ACTIONS.SAVE_ORDEN_ATENCION_INTERNA](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    oaId: 7701,
    timeStamp: "TS-OA-1",
    cuantosDiasMas: 15,
    idIntervalo: 0,
    motivo: "Revisión de resultados",
    prioridadAlta: false,
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.created, false);
  assert.equal(updated.order.timeStamp, "TS-OA-2");

  // 5. Delete OA (DELETE)
  const deleted = await handlers[Contracts.ACTIONS.DELETE_ORDEN_ATENCION_INTERNA](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    oaId: 7701,
  });
  assert.equal(deleted.ok, true);
  assert.equal(deleted.deletedId, 7701);

  // 6. Close rejects without confirmed: true
  const unconfirmed = await handlers[Contracts.ACTIONS.CLOSE_OPEN_ATTENTION](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    confirmed: false,
  });
  assert.equal(unconfirmed.ok, false);

  // 7. Close succeeds atomically when confirmed: true
  const closed = await handlers[Contracts.ACTIONS.CLOSE_OPEN_ATTENTION](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    confirmed: true,
  });
  assert.equal(closed.ok, true);
  assert.equal(closed.closed, true);

  // 8. Graceful fallback when portal enforces UI close (403) without forging headers
  closeStatus = 403;
  const fallback = await handlers[Contracts.ACTIONS.CLOSE_OPEN_ATTENTION](ownSession, {
    attentionId: 800101,
    idCita: 900101,
    confirmed: true,
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.closed, false);
  assert.equal(fallback.savedAttention, true);
  assert.equal(fallback.requiresEloisaUiClose, true);
});

test("createEncounterControlModal enforces own-open guard, creates/edits/deletes OA, and double-confirms close", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const bridgeCalls = [];
    const mutated = [];
    let focusedEloisa = 0;

    let closeFallback = false;
    const modal = createEncounterControlModal({
      modalEl,
      clinical,
      callBridge: async (msg) => {
        bridgeCalls.push(msg);
        if (msg.action === Contracts.ACTIONS.FETCH_OPEN_ATTENTION_STATE) {
          return {
            ok: true,
            record: {
              id: 800101,
              idCita: 900101,
              motivoConsulta: "Control DM2",
              historiaEnfermedad: "Estable",
              timeStamp: "TS-1",
            },
            attentionOrders: [
              {
                id: 7701,
                idAtencion: 800101,
                fechaEmision: "20261208 090000",
                cuantosDiasMas: 3,
                idIntervalo: 2,
                fechaSugerida: "20270308 090000",
                prioridadAlta: false,
                motivo: "Control crónico",
                timeStamp: "TS-OA-1",
              },
            ],
            diagnosesCount: 1,
            prescriptionsCount: 2,
            activitiesCount: 1,
          };
        }
        if (msg.action === Contracts.ACTIONS.SAVE_ORDEN_ATENCION_INTERNA) {
          return { ok: true, created: !msg.oaId };
        }
        if (msg.action === Contracts.ACTIONS.DELETE_ORDEN_ATENCION_INTERNA) {
          return { ok: true, deletedId: msg.oaId };
        }
        if (msg.action === Contracts.ACTIONS.CLOSE_OPEN_ATTENTION) {
          return closeFallback
            ? { ok: true, closed: false, savedAttention: true, requiresEloisaUiClose: true, error: "Finaliza en Eloísa." }
            : { ok: true, closed: true, savedAttention: true };
        }
        return { ok: false };
      },
      onAttentionMutated: (p) => mutated.push(p),
      onFocusEloisaTab: () => {
        focusedEloisa += 1;
      },
      showToast: () => {},
    });

    const session = { loggedIn: true, fnpId: 42 };
    const closedAtt = clinical.normalizeAttention({
      Id: 800102,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261208 090000",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    await modal.open(closedAtt, session);
    assert.equal(modal.isOpen(), false, "closed encounter never opens control modal");

    const openAtt = clinical.normalizeAttention({
      Id: 800101,
      IdCita: 900101,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261208 090000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    await modal.open(openAtt, session);
    assert.equal(modal.isOpen(), true);
    assert.match(collectText(modalEl), /Órdenes de control interno \(1\)/);

    // Emit new OA using preset 6m
    modalEl.querySelector('[data-ec-preset="6m"]').click();
    modalEl.querySelector('[data-ec-action="save-oa"]').click();
    await new Promise((r) => setTimeout(r, 0));
    const saveCall = bridgeCalls.find((c) => c.action === Contracts.ACTIONS.SAVE_ORDEN_ATENCION_INTERNA);
    assert.equal(saveCall.cuantosDiasMas, 6);
    assert.equal(saveCall.idIntervalo, 2);

    // Delete existing OA
    modalEl.querySelector('[data-ec-oa-action="delete"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(bridgeCalls.some((c) => c.action === Contracts.ACTIONS.DELETE_ORDEN_ATENCION_INTERNA));

    // Close button stays disabled until double-confirmation checkbox is checked
    const closeBtn = modalEl.querySelector('[data-ec-action="close-attention"]');
    assert.equal(closeBtn.disabled, true);
    const confirmBox = modalEl.querySelector('[data-ec-input="confirm-close"]');
    confirmBox.checked = true;
    confirmBox.dispatch("change", { target: confirmBox });
    assert.equal(modalEl.querySelector('[data-ec-action="close-attention"]').disabled, false);

    // Portal UI close fallback shows "Ir a Eloísa" button
    closeFallback = true;
    modalEl.querySelector('[data-ec-action="close-attention"]').click();
    await new Promise((r) => setTimeout(r, 0));
    const focusBtn = modalEl.querySelector('[data-ec-focus-eloisa="1"]');
    assert.ok(focusBtn);
    focusBtn.click();
    assert.equal(focusedEloisa, 1);

    // Direct close closes modal and notifies mutation with closed: true
    closeFallback = false;
    modalEl.querySelector('[data-ec-action="close-attention"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(modal.isOpen(), false);
    assert.ok(mutated.some((m) => m.closed === true));
  } finally {
    env.restore();
  }
});
