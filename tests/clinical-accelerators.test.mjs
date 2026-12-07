import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createFakeElement, installFakeDom } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const DomHelper = require("../inpage/dom.js");
const { createContentBridge } = require("../content.js");
const { createClinicalAcceleratorsController } = require("../inpage/clinical-accelerators.js");
const { createDiagnosisCopierController } = require("../inpage/diagnosis-copier.js");

function makeSessionStorage() {
  const payload = JSON.stringify({
    accessToken: "test-jwt-token",
    nombre: "Profesional",
    apellidoPaterno: "Prueba",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
    funcionarioPrestador: JSON.stringify({
      id: 100001,
      instrumentos: [{ Nombre: "Médico" }],
    }),
  });
  return {
    getItem: (key) => (key === "userSession" ? payload : null),
  };
}

function makeJsonResponse(status, body) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    headers: new Map([["content-type", "application/json"]]),
    text: async () => text,
    json: async () => (typeof body === "string" ? JSON.parse(body) : body),
  };
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("diagnosis catalog normalizer, search queries, CIE-10 matching, and brief active meds formatter", () => {
  const dxList = Contracts.normalizePreviousDiagnosesCatalog({
    rawAttentions: [
      {
        Fecha: "20261001 090000",
        FuncionariosPrestadores: [{ NombreCompleto: "Dr. Uno" }],
        Diagnosticos: [
          {
            ClasificacionDiagnostica: "I10 Hipertensión esencial (primaria)",
            DescripcionDiagnostico: "Hipertensión arterial (Confirmada)",
            EsAuge: true,
          },
        ],
      },
      {
        Fecha: "20261201 100000",
        FuncionariosPrestadores: [{ NombreCompleto: "Dr. Dos" }],
        Diagnosticos: [
          {
            CodigoEstandar: "I10",
            ClasificacionDiagnostica: "Hipertensión esencial (primaria)",
            DescripcionDiagnostico: "HTA controlada (Confirmada)",
          },
          {
            CodigoEstandar: "E11.9",
            ClasificacionDiagnostica: "Diabetes mellitus no insulinodependiente",
            DescripcionDiagnostico: "DM2 (Sospecha)",
          },
        ],
      },
    ],
  });

  assert.equal(dxList.length, 2);
  const hta = dxList.find((d) => d.code === "I10");
  assert.equal(hta.count, 2);
  assert.equal(hta.esAuge, true);
  assert.equal(hta.estadoId, 2);

  const dm2 = dxList.find((d) => d.code === "E11.9");
  assert.equal(dm2.estadoId, 1);

  const queries = Contracts.buildDiagnosisSearchQueries(dm2);
  assert.equal(queries[0], "E11.9");
  assert.ok(queries.some((q) => /Diabetes mellitus/i.test(q)));

  const matched = Contracts.matchDiagnosisOption(
    [
      { text: "E10.9 Diabetes mellitus insulinodependiente" },
      { text: "E11.9 Diabetes mellitus no insulinodependiente" },
    ],
    dm2
  );
  assert.equal(matched.text, "E11.9 Diabetes mellitus no insulinodependiente");

  const brief = Contracts.formatActiveMedsBriefList([
    {
      descripcionArticulo: "Espironolactona 25 mg Comprimidos",
      dosisUnitaria: 1.5,
      intervalo: 24,
      tipoUnidadIntervalo: 3,
      observacion: "",
      suspendido: false,
    },
    {
      descripcionArticulo: "Omeprazol 20 mg Capsulas con Granulos",
      dosisUnitaria: 1,
      intervalo: 24,
      tipoUnidadIntervalo: 3,
      observacion: "",
      suspendido: false,
    },
    {
      descripcionArticulo: "Tramadol Clorhidrato 100 mg/1 ml Solucion para gotas Orales, frasco 20 ml",
      dosisUnitaria: 15,
      intervalo: 12,
      tipoUnidadIntervalo: 3,
      observacion: "",
      suspendido: false,
    },
    {
      descripcionArticulo: "Celecoxib 200 mg Capsulas",
      dosisUnitaria: 1,
      intervalo: 24,
      tipoUnidadIntervalo: 3,
      observacion: "SOS dolor",
      suspendido: false,
    },
    {
      descripcionArticulo: "Zopiclona 7,5 mg Comprimidos",
      dosisUnitaria: 1,
      intervalo: 24,
      tipoUnidadIntervalo: 3,
      suspendido: true,
    },
  ]);
  assert.equal(
    brief,
    "Espironolactona 25 mg: 1.5 comp/d, Omeprazol 20 mg: 1 cap/d, Tramadol Clorhidrato 100 mg/1 ml: 15 gt c12h, Celecoxib 200 mg: 1 cap SOS"
  );
});

test("content bridge FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT & FETCH_ACTIVE_MEDS_BRIEF work seamlessly", async () => {
  const env = installFakeDom();
  try {
    const rutInput = createFakeElement("input");
    rutInput.setAttribute("id", "patientRut");
    rutInput.value = "12.345.678-5";
    env.fakeDoc.body.appendChild(rutInput);

    const bridge = createContentBridge({
      contracts: Contracts,
      storage: makeSessionStorage(),
      doc: /** @type {any} */ (env.fakeDoc),
      origin: "https://clinicohangaroa.eloisa.cl",
      getHref: () => "https://clinicohangaroa.eloisa.cl/main",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("UsuarioApsRut/123456785/5576")) {
          return makeJsonResponse(200, [
            { Id: 8801, Rut: "123456785", NombreFormateado: "Elena Morales Tapia" },
          ]);
        }
        if (u.includes("FarmacoEnUso")) {
          return makeJsonResponse(200, [{ Id: 1, IdReceta: 7001, FechaReceta: "20261201 100000" }]);
        }
        if (u.includes("HistorialAtencion")) {
          return makeJsonResponse(200, [
            {
              Id: 5001,
              Fecha: "20261201 100000",
              NombreCompleto: "Elena Morales Tapia",
              RutPaciente: "123456785",
              Diagnosticos: [
                {
                  CodigoEstandar: "I10",
                  ClasificacionDiagnostica: "Hipertensión esencial",
                  DescripcionDiagnostico: "HTA (Confirmada)",
                },
              ],
            },
          ]);
        }
        if (u.includes("Farmacia/Receta/id=7001")) {
          return makeJsonResponse(200, {
            Resultado: [
              {
                Id: 7001,
                IdTipoReceta: 2,
                FechaGeneracion: "20261201 100000",
                Prescripciones: [
                  {
                    Id: 1,
                    IdArticulo: 980007,
                    DescripcionArticulo: "Losartan Potasico 50 mg Comprimidos",
                    DosisUnitaria: 1,
                    Intervalo: 12,
                    TipoUnidadIntervalo: 3,
                    Duracion: 12,
                    TipoUnidadDuracion: 6,
                    SuspenderTratamiento: 0,
                  },
                ],
              },
            ],
          });
        }
        return makeJsonResponse(200, []);
      },
    });

    const dxRes = await bridge.handleAction({
      action: Contracts.ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT,
    });
    assert.equal(dxRes.ok, true);
    assert.equal(dxRes.diagnoses.length, 1);
    assert.equal(dxRes.diagnoses[0].code, "I10");

    const medRes = await bridge.handleAction({
      action: Contracts.ACTIONS.FETCH_ACTIVE_MEDS_BRIEF,
    });
    assert.equal(medRes.ok, true);
    assert.equal(medRes.text, "Losartan Potasico 50 mg: 1 comp c12h");
  } finally {
    env.restore();
  }
});

test("OA presets apply timeframe (M/D keydown), motivo, and auto-select Médico instrument", () => {
  const env = installFakeDom();
  try {
    const oaDrawer = createFakeElement("div");
    oaDrawer.className = "attention-forms treatment-anim-open";
    const body = createFakeElement("div");
    body.className = "attention-forms-card-body";

    const motivoEl = createFakeElement("textarea");
    motivoEl.setAttribute("id", "motivo");
    const instrSel = createFakeElement("select");
    instrSel.setAttribute("id", "idInstrumento");
    const opt0 = createFakeElement("option");
    opt0.value = "";
    const optEnf = createFakeElement("option");
    optEnf.value = "12";
    optEnf.textContent = "Enfermera";
    const optMed = createFakeElement("option");
    optMed.value = "7";
    optMed.textContent = "Médico";
    instrSel.appendChild(opt0);
    instrSel.appendChild(optEnf);
    instrSel.appendChild(optMed);
    instrSel.value = "";

    const daysInput = createFakeElement("input");
    daysInput.setAttribute("id", "cuantosDiasMas");
    const keydowns = [];
    daysInput.addEventListener("keydown", (e) => keydowns.push({ key: e.key, val: daysInput.value }));

    body.appendChild(motivoEl);
    body.appendChild(instrSel);
    body.appendChild(daysInput);
    oaDrawer.appendChild(body);
    env.fakeDoc.body.appendChild(oaDrawer);

    const ctrl = createClinicalAcceleratorsController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc: /** @type {any} */ (env.fakeDoc),
      win: /** @type {any} */ (env.fakeWin),
      storage: makeMemoryStorage(),
      timing: { pollMs: 1, afterClickMs: 1, autocompleteTimeoutMs: 25 },
    });

    assert.equal(ctrl.syncOaPresetsBar(), true);
    assert.equal(ctrl.syncOaPresetsBar(), true); // idempotent
    assert.equal(oaDrawer.querySelectorAll('[data-eap-oa-presets="1"]').length, 1);

    // Click "3 meses" preset
    oaDrawer.querySelector('[data-eap-oa-time="3m"]').click();
    assert.equal(daysInput.value, "3");
    assert.equal(instrSel.value, "7"); // Auto-selected Médico!
    assert.deepEqual(
      keydowns.map((k) => k.key),
      ["M", "M"]
    );
    assert.equal(keydowns[1].val, "3");

    // Click "Control con exámenes" motivo preset
    oaDrawer.querySelector('[data-eap-oa-motivo="Control con exámenes"]').click();
    assert.equal(motivoEl.value, "Control con exámenes");
  } finally {
    env.restore();
  }
});

test("favorite activities bar selects autocomplete match, persists custom favorites, and deletes cleanly", async () => {
  const env = installFakeDom();
  try {
    const store = makeMemoryStorage();
    const actDrawer = createFakeElement("div");
    actDrawer.className = "attention-forms attention-form-anim-open";
    const body = createFakeElement("div");
    body.className = "attention-forms-card-body";

    const actInput = createFakeElement("textarea");
    actInput.setAttribute("id", "activity");
    const qtyInput = createFakeElement("input");
    qtyInput.setAttribute("id", "cantidad");
    qtyInput.value = "";
    const optionsUl = createFakeElement("ul");
    optionsUl.className = "options";

    let chosenActivity = "";
    actInput.addEventListener("input", () => {
      optionsUl.replaceChildren();
      if (actInput.value.toLowerCase().includes("consulta")) {
        const li = createFakeElement("li");
        li.textContent = "Consulta médica especialidad medicina interna";
        li.addEventListener("click", () => {
          chosenActivity = li.textContent;
          actInput.value = li.textContent;
        });
        optionsUl.appendChild(li);
      }
    });

    body.appendChild(actInput);
    body.appendChild(optionsUl);
    body.appendChild(qtyInput);
    actDrawer.appendChild(body);
    env.fakeDoc.body.appendChild(actDrawer);

    const ctrl = createClinicalAcceleratorsController({
      contracts: Contracts,
      bridge: { handleAction: async () => ({ ok: true }) },
      domHelper: DomHelper,
      doc: /** @type {any} */ (env.fakeDoc),
      win: /** @type {any} */ (env.fakeWin),
      storage: store,
      timing: { pollMs: 1, afterClickMs: 1, autocompleteTimeoutMs: 30 },
    });

    assert.equal(ctrl.syncActivityFavsBar(), true);

    // Click default favorite "Consulta médica"
    actDrawer.querySelector('[data-eap-act-fav="Consulta médica"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(chosenActivity, "Consulta médica especialidad medicina interna");
    assert.equal(qtyInput.value, "1");

    // Save custom favorite from current input
    actDrawer.querySelector('[data-eap-act-add-fav="1"]').click();
    assert.ok(
      ctrl.loadFavoriteActivities().includes("Consulta médica especialidad medicina interna")
    );

    // Remove default favorite
    actDrawer.querySelector('[data-eap-act-del="Telemedicina"]').click();
    assert.equal(ctrl.loadFavoriteActivities().includes("Telemedicina"), false);
  } finally {
    env.restore();
  }
});

test("copy previous diagnoses unchecks 'Sólo frecuentes' on miss and fills Eloísa diagnosis form", async () => {
  const env = installFakeDom();
  try {
    const dxDrawer = createFakeElement("div");
    dxDrawer.className = "attention-forms attention-form-anim-open";
    const body = createFakeElement("div");
    body.className = "attention-forms-card-body";

    const descEl = createFakeElement("textarea");
    descEl.setAttribute("id", "diagnoseDescription");
    const incNew = createFakeElement("button");
    incNew.setAttribute("id", "diagnostico-1");
    const incRep = createFakeElement("button");
    incRep.setAttribute("id", "diagnostico-2");
    let clickedRep = false;
    incRep.addEventListener("click", () => {
      clickedRep = true;
    });

    const stateSel = createFakeElement("select");
    stateSel.setAttribute("id", "estado-diagnostico");
    for (const [val, txt] of [["1", "Sospecha"], ["2", "Confirmado"]]) {
      const o = createFakeElement("option");
      o.value = val;
      o.textContent = txt;
      stateSel.appendChild(o);
    }

    const onlyFreq = createFakeElement("input");
    onlyFreq.setAttribute("id", "solo-frecuentes-diagnostico");
    onlyFreq.checked = true;
    onlyFreq.addEventListener("click", () => {
      onlyFreq.checked = !onlyFreq.checked;
    });

    const diagInput = createFakeElement("input");
    diagInput.setAttribute("id", "diagnosis");
    const optionsUl = createFakeElement("ul");
    optionsUl.className = "options";
    let pickedCie10 = "";

    diagInput.addEventListener("input", () => {
      optionsUl.replaceChildren();
      // Only return E11.9 once "Sólo frecuentes" is unchecked!
      if (!onlyFreq.checked && diagInput.value.toUpperCase().includes("E11.9")) {
        const li = createFakeElement("li");
        li.textContent = "E11.9 Diabetes mellitus no insulinodependiente";
        li.addEventListener("click", () => {
          pickedCie10 = li.textContent;
        });
        optionsUl.appendChild(li);
      }
    });

    body.appendChild(descEl);
    body.appendChild(incNew);
    body.appendChild(incRep);
    body.appendChild(stateSel);
    body.appendChild(onlyFreq);
    body.appendChild(diagInput);
    body.appendChild(optionsUl);
    dxDrawer.appendChild(body);
    env.fakeDoc.body.appendChild(dxDrawer);

    const ctrl = createDiagnosisCopierController({
      contracts: Contracts,
      bridge: {
        handleAction: async (msg) => {
          assert.equal(msg.action, Contracts.ACTIONS.FETCH_PREVIOUS_DIAGNOSES_FOR_PATIENT);
          return {
            ok: true,
            patientName: "Elena Morales Tapia",
            rutRaw: "123456785",
            diagnoses: [
              {
                key: "c:E11.9",
                code: "E11.9",
                clasificacion: "Diabetes mellitus no insulinodependiente",
                descripcion: "DM2 en control",
                label: "Diabetes mellitus no insulinodependiente",
                estadoId: 2,
                estadoLabel: "Confirmado",
                esAuge: false,
                fechaDisplay: "01-12-2026",
                count: 3,
              },
            ],
          };
        },
      },
      domHelper: DomHelper,
      doc: /** @type {any} */ (env.fakeDoc),
      win: /** @type {any} */ (env.fakeWin),
      storage: makeMemoryStorage(),
      timing: { pollMs: 1, afterClickMs: 1, autocompleteTimeoutMs: 25, drawerTransitionTimeoutMs: 30 },
    });

    assert.equal(ctrl.syncDiagnosisTriggerButton(), true);
    dxDrawer.querySelector('[data-eap-dx-open-btn="1"]').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(ctrl.isDxModalOpen(), true);

    const overlay = env.fakeDoc.querySelector("#eapDxCopyOverlay");
    overlay.querySelector('[data-eap-dx="confirmCopy"]').click();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(onlyFreq.checked, false);
    assert.equal(clickedRep, true);
    assert.equal(descEl.value, "DM2 en control");
    assert.equal(stateSel.value, "2");
    assert.equal(pickedCie10, "E11.9 Diabetes mellitus no insulinodependiente");
    assert.equal(ctrl.isDxModalOpen(), false);
  } finally {
    env.restore();
  }
});
