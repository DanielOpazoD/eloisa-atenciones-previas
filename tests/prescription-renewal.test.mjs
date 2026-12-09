import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import {
  classifyRecipeExpiry,
  computePrescriptionTotals,
  diffRenewalItem,
} from "../lib/clinical/prescription-renewal.js";
import { createPrescriptionRenewalModal } from "../ui/prescription-renewal-modal.js";
import { createFakeElement, collectText, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createRayenRecipeWriteHandlers } = require("../inpage/rayen-recipe-write-handlers.js");

const OPEN_RAW_ATT = {
  Id: 800201,
  IdAtencion: 800201,
  IdCita: 900201,
  IdUsuarioAps: 500201,
  IdFuncionarioPrestador: 42,
  IdFuncionarioRegistrador: 42,
  IdInstrumento: 7,
  IdNodo: 5576,
  IdInstitucionPrevisional: 1,
  IdSector: 3,
  Estado: 1,
  FechaYHoraInicio: "20261208 090000",
  EdadUsuarioAps: "54 años",
  Anamnesis: { MotivoConsulta: "Control crónico", HistoriaEnfermedad: "Estable." },
  TimeStamp: "TS-ATT-1",
};

test("prescription-renewal domain classifies expiry, matches exact Rayen totals, and diffs Antes/Después", () => {
  const now = new Date(2026, 11, 8); // 08-12-2026
  assert.equal(classifyRecipeExpiry("20261201 000000", now).tone, "expired");
  assert.equal(classifyRecipeExpiry("20261215 000000", now).tone, "expiring");
  assert.equal(classifyRecipeExpiry("20270310 000000", now).tone, "active");
  assert.equal(classifyRecipeExpiry("", now).tone, "unknown");

  // Matches live HAR #334 morbidity (2 comp c/8h x 5d -> 30 total, 0 perCycle)
  const morb = computePrescriptionTotals({
    dosisUnitaria: 2,
    intervalo: 8,
    tipoUnidadIntervalo: 3,
    duracion: 5,
    tipoUnidadDuracion: 4,
    periodicidad: 1,
  });
  assert.equal(morb.totalRecetado, 30);
  assert.equal(morb.cantidadPorPrescripcion, 0);

  // Matches live HAR #99 chronic (1 comp c/24h x 12m, periodicidad 30 -> 360 total, 30/cycle)
  const cron = computePrescriptionTotals({
    dosisUnitaria: 1,
    intervalo: 24,
    tipoUnidadIntervalo: 3,
    duracion: 12,
    tipoUnidadDuracion: 6,
    periodicidad: 30,
  });
  assert.equal(cron.totalRecetado, 360);
  assert.equal(cron.cantidadPorPrescripcion, 30);
  assert.equal(cron.aDespacharPorPeriodicidad, 30);

  const orig = {
    dosisUnitaria: 1,
    intervalo: 24,
    tipoUnidadIntervalo: 3,
    duracion: 3,
    tipoUnidadDuracion: 6,
    observacion: "",
  };
  assert.equal(diffRenewalItem(orig, { ...orig }).changed, false);
  const diff = diffRenewalItem(orig, { ...orig, dosisUnitaria: 2, duracion: 6 });
  assert.equal(diff.changed, true);
  assert.ok(diff.changes.some((c) => c.includes("1 → 2")));
  assert.ok(diff.changes.some((c) => c.includes("3 m → 6 m")));
});

test("rayen-recipe-write-handlers validates formulary fail-closed and sends verified POST Farmacia/Recetas/ & DELETE", async () => {
  const calls = [];
  let articleActive = true;

  const handlers = createRayenRecipeWriteHandlers({
    contracts: Contracts,
    rayenFetch: async (_session, path, options = {}) => {
      calls.push({ method: options.method || "GET", path, body: options.body });
      if (path.startsWith("FichaClinica/Atencion/")) return { ok: true, data: [OPEN_RAW_ATT] };
      if (path.startsWith("Farmacia/ObtenerTipoRecetaPorIdNodo/")) {
        return {
          ok: true,
          data: [
            { Id: 2, Descripcion: "Crónica" },
            { Id: 48, Descripcion: "Crónica Salud Cardiovascular" },
          ],
        };
      }
      if (path.startsWith("FichaClinica/RecuperarAtencion/")) {
        return { ok: true, data: { prescriptions: [{ Id: 5001, Prescripciones: [] }], diagnosis: [{ IdDiagnostico: 3995, DescripcionDiagnostico: "HTA" }] } };
      }
      if (path.startsWith("Farmacia/Receta/id=")) {
        return {
          ok: true,
          data: {
            Resultado: [
              {
                Id: 4001,
                IdTipoReceta: 2,
                FechaGeneracion: "20260901 090000",
                TerminoVigencia: "20261201 090000",
                EsExterna: false,
                Periodicidad: 30,
                Prescripciones: [
                  {
                    Id: 11,
                    IdArticulo: 901,
                    IdArticuloGenerico: 801,
                    IdUnidadAdministracion: 10,
                    IdDiagnostico: 3995,
                    DescripcionArticulo: "LOSARTAN 50 MG COMPRIMIDO",
                    DosisUnitaria: 1,
                    Intervalo: 24,
                    TipoUnidadIntervalo: 3,
                    Duracion: 6,
                    TipoUnidadDuracion: 6,
                    Observacion: "Mañana",
                  },
                ],
              },
            ],
          },
        };
      }
      if (path.startsWith("Abastecimiento/ArticuloValidado/")) {
        return {
          ok: true,
          data: [
            {
              id: 901,
              idArticuloGenerico: 801,
              nombreGenerico: "LOSARTAN 50 MG COMPRIMIDO",
              activo: articleActive,
              unidadesAdministracion: [{ id: 10 }],
            },
          ],
        };
      }
      if (options.method === "POST" && path === "Farmacia/Recetas/") {
        const wire = options.body[0];
        assert.equal(wire.EsNuevo, true);
        assert.equal(wire.EsBorrado, false);
        assert.equal(wire.IdFuncionarRegistrador, 42);
        assert.equal(wire.Periodicidad, 30);
        assert.equal(wire.Prescripciones[0].TotalRecetado, 180);
        assert.equal(wire.Prescripciones[0].CantidadPorPrescripcion, 30);
        assert.equal(wire.Prescripciones[0].Articulo.id, 901);
        return { ok: true, data: [{ Id: 6001, TimeStamp: "TS-REC-NEW" }] };
      }
      if (options.method === "DELETE" && path === "Farmacia/Receta/5001/0") {
        return { ok: true, data: {} };
      }
      return { ok: false, status: 404, error: "Unexpected " + path };
    },
  });

  const session = { fnpId: 42, nodeId: 5576, doctorName: "Dr. Prueba" };
  const ctx = await handlers[Contracts.ACTIONS.FETCH_RECIPE_RENEWAL_CONTEXT](session, {
    attentionId: 800201,
    idCita: 900201,
    recipeIds: [4001],
  });
  assert.equal(ctx.ok, true);
  assert.equal(ctx.canEmit, true);
  assert.equal(ctx.recipeTypes.length, 2);
  assert.equal(ctx.previousRecipes.length, 1);

  // Fail-closed when article is inactive in hospital formulary (must NOT call POST)
  articleActive = false;
  const blocked = await handlers[Contracts.ACTIONS.CREATE_RENEWED_RECIPE](session, {
    attentionId: 800201,
    idCita: 900201,
    confirmed: true,
    idTipoReceta: 2,
    periodicidad: 30,
    esExterna: false,
    items: [
      {
        idArticulo: 901,
        idArticuloGenerico: 801,
        idUnidadAdministracion: 10,
        idDiagnostico: 3995,
        descripcionArticulo: "LOSARTAN 50 MG COMPRIMIDO",
        dosisUnitaria: 1,
        intervalo: 24,
        tipoUnidadIntervalo: 3,
        duracion: 6,
        tipoUnidadDuracion: 6,
      },
    ],
  });
  assert.equal(blocked.ok, false);
  assert.ok(!calls.some((c) => c.method === "POST"));

  // Active article -> emits exact POST Farmacia/Recetas/
  articleActive = true;
  const created = await handlers[Contracts.ACTIONS.CREATE_RENEWED_RECIPE](session, {
    attentionId: 800201,
    idCita: 900201,
    confirmed: true,
    idTipoReceta: 2,
    periodicidad: 30,
    esExterna: false,
    items: [
      {
        idArticulo: 901,
        idArticuloGenerico: 801,
        idUnidadAdministracion: 10,
        idDiagnostico: 3995,
        descripcionArticulo: "LOSARTAN 50 MG COMPRIMIDO",
        dosisUnitaria: 1,
        intervalo: 24,
        tipoUnidadIntervalo: 3,
        duracion: 6,
        tipoUnidadDuracion: 6,
      },
    ],
  });
  assert.equal(created.ok, true);
  assert.equal(created.recipeId, 6001);

  // Delete open recipe -> DELETE Farmacia/Receta/5001/0
  const del = await handlers[Contracts.ACTIONS.DELETE_OPEN_RECIPE](session, {
    attentionId: 800201,
    idCita: 900201,
    recetaId: 5001,
  });
  assert.equal(del.ok, true);
  assert.equal(del.deletedId, 5001);
});

test("createPrescriptionRenewalModal displays expiry alerts read-only on closed encounters and emits with diff on own open encounters", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("order-modal", "hidden");
    const bridgeCalls = [];
    let mutatedCount = 0;
    let mockCanEmit = true;

    const modal = createPrescriptionRenewalModal({
      modalEl,
      clinical,
      callBridge: async (msg) => {
        bridgeCalls.push(msg);
        if (msg.action === Contracts.ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT) {
          return { ok: true, recipes: [{ idReceta: 4001 }] };
        }
        if (msg.action === Contracts.ACTIONS.FETCH_RECIPE_RENEWAL_CONTEXT) {
          return {
            ok: true,
            canEmit: mockCanEmit,
            recipeTypes: [
              { id: 2, label: "Crónica" },
              { id: 48, label: "Crónica Salud Cardiovascular" },
            ],
            openRecipes: mockCanEmit ? [{ Id: 5001, Prescripciones: [{ DescripcionArticulo: "METFORMINA 850 MG" }] }] : [],
            openDiagnoses: [{ id: 3995, label: "HTA" }],
            previousRecipes: [
              {
                Id: 4001,
                IdTipoReceta: 2,
                FechaGeneracion: "20260901 090000",
                TerminoVigencia: "20261201 090000",
                EsExterna: false,
                Periodicidad: 30,
                Prescripciones: [
                  {
                    IdArticulo: 901,
                    IdArticuloGenerico: 801,
                    IdUnidadAdministracion: 10,
                    IdDiagnostico: 3995,
                    DescripcionArticulo: "LOSARTAN 50 MG COMPRIMIDO",
                    DosisUnitaria: 1,
                    Intervalo: 24,
                    TipoUnidadIntervalo: 3,
                    Duracion: 3,
                    TipoUnidadDuracion: 6,
                    Observacion: "",
                  },
                ],
              },
            ],
          };
        }
        if (msg.action === Contracts.ACTIONS.CREATE_RENEWED_RECIPE) return { ok: true, recipeId: 6001 };
        if (msg.action === Contracts.ACTIONS.DELETE_OPEN_RECIPE) return { ok: true, deletedId: msg.recetaId };
        return { ok: false };
      },
      onAttentionMutated: () => {
        mutatedCount += 1;
      },
      showToast: () => {},
    });

    const session = { loggedIn: true, fnpId: 42 };
    const openAtt = clinical.normalizeAttention({
      Id: 800201,
      IdCita: 900201,
      IdUsuario: 500201,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261208 090000",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });

    await modal.open(openAtt, session);
    assert.equal(modal.isOpen(), true);
    assert.match(collectText(modalEl), /Losartan 50 mg/);
    assert.match(collectText(modalEl), /Vencida/);

    // Select chronic drugs, tweak dose, confirm, and emit
    modalEl.querySelector('[data-pr-action="select-chronic"]').click();
    const dosisInput = modalEl.querySelector('[data-pr-field="dosis"]');
    dosisInput.value = "2";
    dosisInput.dispatch("change", { target: dosisInput });
    assert.match(collectText(modalEl), /Antes: 1 c\/24 h × 3 meses → Ahora: 2 c\/24 h × 3 meses/);

    const emitBtnBefore = modalEl.querySelector('[data-pr-action="emit"]');
    assert.equal(emitBtnBefore.disabled, true);
    const confirmBox = modalEl.querySelector('[data-pr-input="confirm-emit"]');
    confirmBox.checked = true;
    confirmBox.dispatch("change", { target: confirmBox });

    modalEl.querySelector('[data-pr-action="emit"]').click();
    await new Promise((r) => setTimeout(r, 0));
    const emitCall = bridgeCalls.find((c) => c.action === Contracts.ACTIONS.CREATE_RENEWED_RECIPE);
    assert.ok(emitCall);
    assert.equal(emitCall.items[0].dosisUnitaria, 2);
    assert.equal(emitCall.items[0].descripcionArticulo, "LOSARTAN 50 MG COMPRIMIDO");
    assert.ok(mutatedCount >= 1);

    // Delete open recipe
    modalEl.querySelector('[data-pr-delete-recipe="5001"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(bridgeCalls.some((c) => c.action === Contracts.ACTIONS.DELETE_OPEN_RECIPE));

    // Closed encounter shows read-only banner and zero checkboxes / delete buttons
    mockCanEmit = false;
    const closedAtt = clinical.normalizeAttention({
      Id: 800202,
      IdUsuario: 500201,
      RutPaciente: "10000013-K",
      NombreCompleto: "Paciente Prueba",
      Fecha: "20261208 090000",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 42, NombreCompleto: "Dr. Prueba" }],
    });
    await modal.open(closedAtt, session);
    assert.match(collectText(modalEl), /solo lectura/i);
    assert.equal(modalEl.querySelector('[data-pr-action="emit"]'), null);
    assert.equal(modalEl.querySelector('[data-pr-delete-recipe="5001"]'), null);

    modal.close();
  } finally {
    env.restore();
  }
});
