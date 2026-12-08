import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createFakeElement, installFakeDom, collectText } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createContentBridge } = require("../content.js");
const { createRecipeCopierController } = require("../inpage/recipe-copier.js");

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

test("buildDrugSearchQueries, matchArticleOption, and normalizePreviousRecipesCatalog handle Rayen catalog contracts", () => {
  // 1. Truncated 50-char Rayen drug name builds clean molecule+strength and fallback queries (>= 4 chars)
  const q1 = Contracts.buildDrugSearchQueries(
    "Omeprazol 20 mg Capsulas con Granulos con recubrim"
  );
  assert.equal(q1[0], "Omeprazol 20 mg");
  assert.ok(q1.includes("Omeprazol"));
  assert.ok(q1.every((s) => s.length >= 4));

  const q2 = Contracts.buildDrugSearchQueries("Bisoprolol Fumarato 2,5 mg Comprimidos");
  assert.equal(q2[0], "Bisoprolol Fumarato 2,5 mg");
  assert.ok(q2.includes("Bisoprolol"));

  // 2. Article matching prioritizes exact idArticulo > idArticuloGenerico > name/strength
  const opts = [
    { id: 980008, idArticuloGenerico: 500272, nombreGenerico: "Furosemida 20 mg/1 ml Ampolla", restricted: false },
    { id: 980007, idArticuloGenerico: 500271, nombreGenerico: "Furosemida 40 mg Comprimidos", restricted: false },
  ];
  assert.equal(
    Contracts.matchArticleOption(opts, {
      idArticulo: 980007,
      idArticuloGenerico: 0,
      descripcionArticulo: "Furosemida 40 mg Comprimidos",
    }).id,
    980007
  );
  assert.equal(
    Contracts.matchArticleOption(opts, {
      idArticulo: 111111,
      idArticuloGenerico: 500271,
      descripcionArticulo: "Furosemida 40 mg",
    }).id,
    980007
  );
  assert.equal(
    Contracts.matchArticleOption(opts, {
      idArticulo: 0,
      idArticuloGenerico: 0,
      descripcionArticulo: "Furosemida 40 mg Comprimidos",
    }).id,
    980007
  );

  // 3. Catalog normalizer merges full recipes, sorts newest first, and deduplicates allDrugs
  const catalog = Contracts.normalizePreviousRecipesCatalog({
    rawRecetas: [
      {
        Id: 7001,
        IdTipoReceta: 2,
        EsExterna: false,
        FechaGeneracion: "20261110 100000",
        NombreFuncionarioPrestador: "Dr. Uno",
        Prescripciones: [
          {
            Id: 11,
            IdArticulo: 980007,
            DescripcionArticulo: "Furosemida 40 mg Comprimidos",
            DosisUnitaria: 1,
            Intervalo: 24,
            TipoUnidadIntervalo: 3,
            Duracion: 6,
            TipoUnidadDuracion: 6,
            Observacion: "en la mañana",
            IdDiagnostico: 55,
            SuspenderTratamiento: 0,
          },
          {
            Id: 12,
            IdArticulo: 980142,
            DescripcionArticulo: "Omeprazol 20 mg Capsulas",
            DosisUnitaria: 1,
            Intervalo: 24,
            TipoUnidadIntervalo: 3,
            Duracion: 6,
            TipoUnidadDuracion: 6,
            SuspenderTratamiento: 1,
          },
        ],
      },
      {
        Id: 7002,
        IdTipoReceta: 2,
        EsExterna: false,
        FechaGeneracion: "20261201 110000",
        NombreFuncionarioPrestador: "Dr. Dos",
        Prescripciones: [
          {
            Id: 21,
            IdArticulo: 980007,
            DescripcionArticulo: "Furosemida 40 mg Comprimidos",
            DosisUnitaria: 1.5,
            Intervalo: 24,
            TipoUnidadIntervalo: 3,
            Duracion: 12,
            TipoUnidadDuracion: 6,
            Observacion: "en ayunas",
            IdDiagnostico: 55,
            SuspenderTratamiento: 0,
          },
        ],
      },
    ],
  });

  assert.equal(catalog.recipes.length, 2);
  assert.equal(catalog.recipes[0].idReceta, 7002); // newest first
  assert.equal(catalog.allDrugs.length, 2);
  // Deduplicated Furosemida picks the newer 1.5 dose regimen
  const furo = catalog.allDrugs.find((d) => d.idArticulo === 980007);
  assert.equal(furo.dosisUnitaria, 1.5);
  assert.match(furo.posologySummary, /1\.5 cada 24 horas.*por 12 meses.*en ayunas/);
  const omep = catalog.allDrugs.find((d) => d.idArticulo === 980142);
  assert.equal(omep.suspendido, true);
});

test("content bridge FETCH_PREVIOUS_RECIPES_FOR_PATIENT resolves active DOM patient and fetches structured recipes", async () => {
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
        if (u.includes("FarmacoEnUso/IdUsuario=8801")) {
          return makeJsonResponse(200, [
            { Id: 1, IdReceta: 608719021, FechaReceta: "20261201 100000", IdArticulo: 980007 },
          ]);
        }
        if (u.includes("HistorialAtencion")) {
          return makeJsonResponse(200, [
            {
              Id: 5001,
              Fecha: "20261201 100000",
              NombreCompleto: "Elena Morales Tapia",
              RutPaciente: "123456785",
              FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
              Recetas: [
                {
                  Id: 608719021,
                  TipoReceta: "Crónica",
                  IdTipoReceta: 2,
                  FechaGeneracion: "20261201 100000",
                },
              ],
            },
          ]);
        }
        if (u.includes("Farmacia/Receta/id=608719021")) {
          return makeJsonResponse(200, {
            Resultado: [
              {
                Id: 608719021,
                IdTipoReceta: 2,
                EsExterna: false,
                FechaGeneracion: "20261201 100000",
                NombreFuncionarioPrestador: "Dr. Prueba",
                Prescripciones: [
                  {
                    Id: 901,
                    IdArticulo: 980007,
                    DescripcionArticulo: "Furosemida 40 mg Comprimidos",
                    DosisUnitaria: 1,
                    Intervalo: 24,
                    TipoUnidadIntervalo: 3,
                    Duracion: 12,
                    TipoUnidadDuracion: 6,
                    Observacion: "en la mañana",
                    IdDiagnostico: 44,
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

    const res = await bridge.handleAction({
      action: Contracts.ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT,
    });
    assert.equal(res.ok, true);
    assert.equal(res.idUsuario, 8801);
    assert.equal(res.patientName, "Elena Morales Tapia");
    assert.equal(res.recipes.length, 1);
    assert.equal(res.recipes[0].tipoLabel, "Crónica");
    assert.equal(res.allDrugs.length, 1);
    assert.equal(res.allDrugs[0].idArticulo, 980007);
    assert.equal(res.allDrugs[0].dosisUnitaria, 1);
  } finally {
    env.restore();
  }
});

test("in-page recipe copier injects button into Eloísa drawer, selects drugs, fills official form, and skips unavailable drugs", async () => {
  const env = installFakeDom();
  try {
    // Build realistic fake Eloísa "Agregar receta" drawer matching Chunk 65 DOM
    const recipeDrawer = createFakeElement("div");
    recipeDrawer.className = "attention-forms treatment-anim-open";

    const typeSelect = createFakeElement("select");
    typeSelect.setAttribute("id", "idTipoReceta");
    const optEmpty = createFakeElement("option");
    optEmpty.value = "";
    optEmpty.textContent = "";
    const optCronica = createFakeElement("option");
    optCronica.value = "2";
    optCronica.textContent = "Crónica";
    const optMorb = createFakeElement("option");
    optMorb.value = "1";
    optMorb.textContent = "Morbilidad";
    typeSelect.appendChild(optEmpty);
    typeSelect.appendChild(optCronica);
    typeSelect.appendChild(optMorb);
    typeSelect.value = ""; // Initially unselected!

    const prescHeaderRow = createFakeElement("div");
    prescHeaderRow.className = "row border-bottom border-primary";
    const col10 = createFakeElement("div");
    col10.className = "col-sm-10";
    const h5 = createFakeElement("h5");
    h5.textContent = "Prescripciones";
    col10.appendChild(h5);

    const col2 = createFakeElement("div");
    col2.className = "col-sm-2 pl-0";
    const addPrescBtn = createFakeElement("button");
    addPrescBtn.disabled = true; // Disabled until #idTipoReceta is set (exact Eloísa behavior!)
    const addIcon = createFakeElement("i");
    addIcon.setAttribute("id", "Add-prescription");
    addIcon.className = "add-prescription-button";
    addPrescBtn.appendChild(addIcon);
    col2.appendChild(addPrescBtn);
    prescHeaderRow.appendChild(col10);
    prescHeaderRow.appendChild(col2);

    // One drug already in the open recipe (IdArticulo: 979832) -> must be badged & unchecked by default
    const existingItem = createFakeElement("div");
    existingItem.className = "attention-item";
    const existingTitle = createFakeElement("span");
    existingTitle.className = "medicine-title";
    existingTitle.textContent = "Alopurinol 100 mg Comprimidos";
    const existingDel = createFakeElement("button");
    existingDel.dataset.medicineId = "979832";
    existingItem.appendChild(existingTitle);
    existingItem.appendChild(existingDel);

    recipeDrawer.appendChild(typeSelect);
    recipeDrawer.appendChild(prescHeaderRow);
    recipeDrawer.appendChild(existingItem);
    env.fakeDoc.body.appendChild(recipeDrawer);

    // Enable "+" when #idTipoReceta changes
    typeSelect.addEventListener("change", () => {
      addPrescBtn.disabled = !typeSelect.value;
    });

    // Track every drug submitted through Eloísa's "Agregar prescripción" child drawer
    const submittedDrugs = [];
    let dismissedAlerts = 0;

    // Simulate Eloísa's "Agregar prescripción" child drawer when "+" is clicked
    addPrescBtn.addEventListener("click", () => {
      if (addPrescBtn.disabled) return;
      const childDrawer = createFakeElement("div");
      childDrawer.className = "attention-forms child-add-presc";

      const header = createFakeElement("div");
      header.className = "attention-form-header";
      const backBtn = createFakeElement("button");
      const backIcon = createFakeElement("i");
      backIcon.className = "back-button";
      backBtn.appendChild(backIcon);
      backBtn.addEventListener("click", () => childDrawer.remove());

      const submitBtn = createFakeElement("button");
      submitBtn.className = "add-header-button";
      submitBtn.textContent = "Agregar";
      header.appendChild(backBtn);
      header.appendChild(submitBtn);

      const diagSelect = createFakeElement("select");
      diagSelect.setAttribute("id", "idDiagnostico");
      const dOpt0 = createFakeElement("option");
      dOpt0.value = "";
      const dOpt1 = createFakeElement("option");
      dOpt1.value = "44";
      dOpt1.textContent = "I10 Hipertensión arterial";
      diagSelect.appendChild(dOpt0);
      diagSelect.appendChild(dOpt1);

      const medInput = createFakeElement("textarea");
      medInput.setAttribute("id", "medicine");

      const optionsUl = createFakeElement("ul");
      let selectedMedicineObj = null;
      let capturedStepKey = "";
      let capturedDurKey = "";

      const amountEl = createFakeElement("input");
      amountEl.setAttribute("id", "amount");
      const stepEl = createFakeElement("input");
      stepEl.setAttribute("id", "stepValue");
      stepEl.addEventListener("keydown", (e) => {
        capturedStepKey = e.key || "";
      });
      const durEl = createFakeElement("input");
      durEl.setAttribute("id", "byManyValue");
      durEl.addEventListener("keydown", (e) => {
        capturedDurKey = e.key || "";
      });
      const obsEl = createFakeElement("textarea");
      obsEl.setAttribute("id", "indicationInUse");
      const totalEl = createFakeElement("input");
      totalEl.setAttribute("id", "totalToDispatch");
      durEl.addEventListener("blur", () => {
        totalEl.value = "180";
      });

      const posologyBox = createFakeElement("div");

      medInput.addEventListener("input", () => {
        optionsUl.replaceChildren();
        const q = medInput.value.toLowerCase();
        const catalog = [
          { id: 980007, idArticuloGenerico: 500271, nombreGenerico: "Furosemida 40 mg Comprimidos" },
          { id: 980142, idArticuloGenerico: 500300, nombreGenerico: "Omeprazol 20 mg Capsulas" },
        ];
        const hits = catalog.filter((c) => c.nombreGenerico.toLowerCase().includes(q));
        for (const h of hits) {
          const li = createFakeElement("li");
          li.dataset.medicine = JSON.stringify(h);
          const mainDiv = createFakeElement("div");
          mainDiv.className = "main-dense-text";
          mainDiv.textContent = h.nombreGenerico;
          li.appendChild(mainDiv);
          li.addEventListener("click", () => {
            selectedMedicineObj = h;
            posologyBox.replaceChildren(amountEl, stepEl, durEl, obsEl, totalEl);
          });
          optionsUl.appendChild(li);
        }
      });

      submitBtn.addEventListener("click", () => {
        submittedDrugs.push({
          idArticulo: selectedMedicineObj?.id,
          idDiagnostico: diagSelect.value,
          amount: amountEl.value,
          stepValue: stepEl.value,
          stepKey: capturedStepKey,
          durValue: durEl.value,
          durKey: capturedDurKey,
          obs: obsEl.value,
          recipeType: typeSelect.value,
        });
        childDrawer.remove();

        // Simulate Eloísa's informational "cuenta con una receta activa" modal on first drug
        if (submittedDrugs.length === 1) {
          const alertModal = createFakeElement("div");
          alertModal.className = "modal show";
          alertModal.textContent =
            "El medicamento Furosemida 40 mg cuenta con una receta activa, que puede encontrarse pendiente de despacho.";
          const okBtn = createFakeElement("button");
          okBtn.textContent = "Aceptar";
          okBtn.addEventListener("click", () => {
            dismissedAlerts += 1;
            alertModal.remove();
          });
          alertModal.appendChild(okBtn);
          env.fakeDoc.body.appendChild(alertModal);
        }
      });

      childDrawer.appendChild(header);
      childDrawer.appendChild(diagSelect);
      childDrawer.appendChild(medInput);
      childDrawer.appendChild(optionsUl);
      childDrawer.appendChild(posologyBox);
      env.fakeDoc.body.appendChild(childDrawer);
    });

    const mockBridge = {
      handleAction: async (msg) => {
        assert.equal(msg.action, Contracts.ACTIONS.FETCH_PREVIOUS_RECIPES_FOR_PATIENT);
        return {
          ok: true,
          idUsuario: 8801,
          patientName: "Elena Morales Tapia",
          rutRaw: "123456785",
          recipes: [
            {
              idReceta: 7002,
              idTipoReceta: 2,
              tipoLabel: "Crónica",
              esExterna: false,
              fechaDisplay: "01-12-2026",
              doctorName: "Dr. Prueba",
              activeCount: 3,
              totalCount: 3,
              drugs: [
                {
                  id: 1,
                  idArticulo: 980007,
                  descripcionArticulo: "Furosemida 40 mg Comprimidos",
                  dosisUnitaria: 1,
                  intervalo: 24,
                  tipoUnidadIntervalo: 3,
                  duracion: 12,
                  tipoUnidadDuracion: 6,
                  observacion: "en la mañana",
                  idDiagnostico: 44,
                  suspendido: false,
                  sourceRecetaId: 7002,
                  sourceTipoLabel: "Crónica",
                  sourceFechaDisplay: "01-12-2026",
                  posologySummary: "1 cada 24 horas · por 12 meses · en la mañana",
                },
                {
                  id: 2,
                  idArticulo: 979832,
                  descripcionArticulo: "Alopurinol 100 mg Comprimidos",
                  dosisUnitaria: 1,
                  intervalo: 24,
                  tipoUnidadIntervalo: 3,
                  duracion: 12,
                  tipoUnidadDuracion: 6,
                  observacion: "",
                  idDiagnostico: 44,
                  suspendido: false,
                  sourceRecetaId: 7002,
                  sourceTipoLabel: "Crónica",
                  sourceFechaDisplay: "01-12-2026",
                  posologySummary: "1 cada 24 horas · por 12 meses",
                },
                {
                  id: 3,
                  idArticulo: 999999,
                  descripcionArticulo: "Farmaco Inexistente 500 mg",
                  dosisUnitaria: 1,
                  intervalo: 12,
                  tipoUnidadIntervalo: 3,
                  duracion: 3,
                  tipoUnidadDuracion: 6,
                  observacion: "",
                  idDiagnostico: 44,
                  suspendido: false,
                  sourceRecetaId: 7002,
                  sourceTipoLabel: "Crónica",
                  sourceFechaDisplay: "01-12-2026",
                  posologySummary: "1 cada 12 horas · por 3 meses",
                },
              ],
            },
          ],
          allDrugs: [],
        };
      },
    };
    // Populate allDrugs from recipes[0].drugs
    const origHandle = mockBridge.handleAction;
    mockBridge.handleAction = async (msg) => {
      const r = await origHandle(msg);
      r.allDrugs = r.recipes[0].drugs;
      return r;
    };

    const controller = createRecipeCopierController({
      contracts: Contracts,
      bridge: mockBridge,
      doc: /** @type {any} */ (env.fakeDoc),
      win: /** @type {any} */ (env.fakeWin),
      timing: {
        pollMs: 1,
        afterTypeSelectMs: 1,
        drawerOpenTimeoutMs: 60,
        autocompleteTimeoutMs: 25,
        afterOptionClickMs: 1,
        posologyTimeoutMs: 40,
        afterPosologyMs: 1,
        drawerCloseTimeoutMs: 60,
        betweenDrugsMs: 1,
      },
    });

    // 1. Trigger button injected cleanly beside <h5>Prescripciones</h5> (idempotent)
    assert.equal(controller.syncTriggerButton(), true);
    assert.equal(controller.syncTriggerButton(), true);
    const triggers = recipeDrawer.querySelectorAll('[data-eap-rc-trigger="1"]');
    assert.equal(triggers.length, 1);
    assert.equal(triggers[0].parentNode, col10);

    // 2. Click trigger -> opens modal, loads catalog, unchecks already-in-recipe Alopurinol
    triggers[0].click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(controller.isModalOpen(), true);

    const overlay = env.fakeDoc.querySelector("#eapRecipeCopyOverlay");
    assert.ok(overlay);
    const checkboxes = overlay.querySelectorAll(".eap-rc-checkbox");
    assert.equal(checkboxes.length, 3);
    assert.equal(checkboxes[0].checked, true); // Furosemida
    assert.equal(checkboxes[1].checked, false); // Alopurinol (already in recipe!)
    assert.equal(checkboxes[2].checked, true); // Farmaco Inexistente (will be skipped cleanly)

    // 3. Apply global 6-month renewal duration override
    const durSel = overlay.querySelector('[data-eap-rc="durationOverride"]');
    assert.ok(durSel);
    durSel.value = "6:6";
    durSel.dispatch("change");

    // 4. Confirm copy -> auto-selects TipoReceta=2 ("Crónica"), adds Furosemida with 6m, dismisses alert, skips missing drug
    const copyBtn = overlay.querySelector('[data-eap-rc="confirmCopy"]');
    copyBtn.click();
    await new Promise((r) => setTimeout(r, 140));

    assert.equal(typeSelect.value, "2");
    assert.equal(submittedDrugs.length, 1);
    assert.deepEqual(submittedDrugs[0], {
      idArticulo: 980007,
      idDiagnostico: "44",
      amount: "1",
      stepValue: "24",
      stepKey: "h",
      durValue: "6",
      durKey: "m",
      obs: "en la mañana",
      recipeType: "2",
    });
    assert.equal(dismissedAlerts, 1);

    const summary = overlay.querySelector('[data-eap-rc="summary"]');
    assert.ok(summary, "Expected completion summary banner");
    const summaryTxt = collectText(summary);
    assert.match(summaryTxt, /1 cargado\(s\) · 1 omitido\(s\)/);
    assert.match(summaryTxt, /Farmaco Inexistente 500 mg/);

    controller.stop();
  } finally {
    env.restore();
  }
});

test("in the Eloísa tab every in-page factory loads before the file that uses it", async () => {
  const fs = await import("node:fs");
  const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  const scripts = manifest.content_scripts.flatMap((entry) => entry.js || []);
  // A copier started before its form driver or DOM helper would fail on its first line in the page.
  for (const [before, after] of [
    ["inpage/dom.js", "inpage/recipe-form-driver.js"],
    ["inpage/recipe-form-driver.js", "inpage/recipe-copier.js"],
    ["content.js", "inpage/recipe-copier.js"],
    ["content.js", "inpage/diagnosis-copier.js"],
    ["inpage/rayen-patient-catalogs.js", "inpage/rayen-action-handlers.js"],
    ["inpage/rayen-write-handlers.js", "inpage/rayen-action-handlers.js"],
    ["inpage/rayen-action-handlers.js", "content.js"],
    ["inpage/rayen-read-client.js", "content.js"],
    ["inpage/encounter-quick-nav.js", "inpage/encounter-ux.js"],
  ]) {
    assert.ok(scripts.indexOf(before) !== -1 && scripts.indexOf(before) < scripts.indexOf(after), `${before} before ${after}`);
  }
});
