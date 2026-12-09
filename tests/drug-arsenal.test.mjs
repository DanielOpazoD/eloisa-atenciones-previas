import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import * as clinical from "../lib/clinical/index.js";
import {
  HHR_DRUG_ARSENAL_ENTRIES,
  lookupHhrShortDrugName,
} from "../lib/clinical/drug-arsenal-hhr.js";
import {
  suggestSimplifiedDrugNames,
  simplifyClinicalDrugName,
  normalizeArsenalDrugItem,
  normalizeDrugArsenalList,
  buildDrugArsenalXlsx,
} from "../lib/clinical/drug-arsenal.js";
import { createSettingsCenterModal } from "../ui/settings-center-modal.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const { createRayenClinicalOrdersHandlers } = require("../inpage/rayen-clinical-orders-handlers.js");

test("HHR curated 383-drug formulary dictionary is complete, clean, and resolves 50-char Rayen truncations", () => {
  assert.equal(HHR_DRUG_ARSENAL_ENTRIES.length, 383);
  const ids = new Set();
  for (const [id, raw, short] of HHR_DRUG_ARSENAL_ENTRIES) {
    assert.ok(id > 0);
    assert.equal(ids.has(id), false, `Duplicate Rayen Id ${id}`);
    ids.add(id);
    assert.ok(raw.length > 0 && short.length > 0);
    assert.equal(/\b(?:comprimidos?|c[aá]psulas?|polvo|pomo|bl[ií]ster|prescribe|frasco)\b/i.test(short), false, short);
    assert.equal(lookupHhrShortDrugName(raw), short);
  }
  // Truncated 50-char Rayen DescripcionArticulo resolves cleanly
  assert.equal(
    lookupHhrShortDrugName("Omeprazol 20 mg Capsulas con Granulos con recubrim"),
    "Omeprazol 20 mg"
  );
  assert.equal(
    simplifyClinicalDrugName("Aciclovir 250 mg Polvo Liofilizado para Solucion Inyectable, frasco ampolla"),
    "Aciclovir 250 mg EV"
  );
  assert.equal(
    simplifyClinicalDrugName("Acetato de Medroxiprogesterona 150mg/1ml Suspension Inyectable, ampolla"),
    "Medroxiprogesterona 150 mg/ml IM"
  );
  assert.equal(
    simplifyClinicalDrugName("Anfebutamona 150 mg Comprimidos (Bupropion)"),
    "Bupropión 150 mg"
  );
});

test("suggestSimplifiedDrugNames returns unified clean clinical/patient names while preserving forms & active salts", () => {
  assert.deepEqual(suggestSimplifiedDrugNames("Paracetamol 500 mg Comprimidos  "), {
    shortName: "Paracetamol 500 mg",
    patientName: "Paracetamol 500 mg",
  });
  assert.deepEqual(suggestSimplifiedDrugNames("Paracetamol 125mg Supositorios"), {
    shortName: "Paracetamol 125 mg sup",
    patientName: "Paracetamol 125 mg sup",
  });
  assert.deepEqual(
    suggestSimplifiedDrugNames(
      "Paracetamol 100 mg/1 ml Solucion para gotas Orales  , frasco 15 ml (1ml=25 gotas=100 mg)"
    ),
    {
      shortName: "Paracetamol 100 mg/ml gotas",
      patientName: "Paracetamol 100 mg/ml gotas",
    }
  );
  assert.deepEqual(
    suggestSimplifiedDrugNames("Paracetamol 10 mg/ml solución para perfusión, ampolla 100 ml"),
    {
      shortName: "Paracetamol 10 mg/ml EV",
      patientName: "Paracetamol 10 mg/ml EV",
    }
  );
  assert.deepEqual(suggestSimplifiedDrugNames("Metformina Clorhidrato 850 mg Comprimidos: 1 Comprimido"), {
    shortName: "Metformina 850 mg",
    patientName: "Metformina 850 mg",
  });
  assert.deepEqual(suggestSimplifiedDrugNames("Levotiroxina Sodico 50 mcg Comprimidos : 0.5 Comprimidos"), {
    shortName: "Levotiroxina 50 mcg",
    patientName: "Levotiroxina 50 mcg",
  });
  assert.deepEqual(
    suggestSimplifiedDrugNames("Metformina Clorhidrato 750 mg Comprimidos de liberacion prolongada"),
    {
      shortName: "Metformina 750 mg LP",
      patientName: "Metformina 750 mg LP",
    }
  );
  // Active mineral compounds must NEVER have "de sodio" / "Sulfato" stripped
  assert.match(suggestSimplifiedDrugNames("Cloruro de sodio 0.9% Solucion Inyectable").shortName, /Cloruro de sodio 0\.9% iny/i);
  assert.match(suggestSimplifiedDrugNames("Sulfato ferroso 200 mg Comprimidos").shortName, /^Sulfato ferroso 200 mg$/);
});

test("normalizeDrugArsenalList extracts ATC/internal codes, filters deleted/inactive, deduplicates and sorts", () => {
  const list = normalizeDrugArsenalList([
    {
      Id: 980128,
      IdArticuloGenerico: 500447,
      CodigoInterno: "No Informado",
      NombreGenerico: "Paracetamol 500 mg Comprimidos  ",
      StockActual: 2500,
      StockMinimo: 10,
      Activo: true,
      EsBorrado: false,
      AplicaUrgencia: true,
      CodigosArticulos: [
        { TipoCodigosArticulos: 1, Codigo: "52359" },
        { TipoCodigosArticulos: 2, Codigo: "N02BE01" },
        { TipoCodigosArticulos: 3, Codigo: "3031" },
      ],
    },
    // Duplicate ID ignored
    { Id: 980128, NombreGenerico: "Duplicado", Activo: true, EsBorrado: false },
    // Deleted / inactive ignored
    { Id: 980999, NombreGenerico: "Borrado", Activo: true, EsBorrado: true },
    { Id: 980998, NombreGenerico: "Inactivo", Activo: false, EsBorrado: false },
    {
      Id: 980100,
      CodigoInterno: "LOS-50",
      NombreGenerico: "Losartan Potasico 50 mg Comprimidos",
      StockActual: 900,
      EsGes: true,
      Activo: true,
      EsBorrado: false,
    },
  ]);

  assert.equal(list.length, 2);
  assert.equal(list[0].id, 980100);
  assert.equal(list[0].shortName, "Losartán 50 mg");
  assert.equal(list[0].codigoInterno, "LOS-50");
  assert.equal(list[0].esGes, true);

  assert.equal(list[1].id, 980128);
  assert.equal(list[1].codigoAtc, "N02BE01");
  assert.equal(list[1].codigoInterno, "3031");
  assert.equal(list[1].aplicaUrgencia, true);
  assert.equal(normalizeArsenalDrugItem(null), null);
});

test("buildDrugArsenalXlsx emits valid PKZIP OOXML archive with XML escaping and UTF-8 Spanish text", () => {
  const items = normalizeDrugArsenalList([
    {
      Id: 1001,
      CodigoInterno: "A&B<1>",
      NombreGenerico: 'Amoxicilina + Ácido Clavulánico 875/125 mg "Recubiertos"',
      StockActual: 120,
      EsGes: true,
      Controlado: false,
      Psicotropico: false,
      AplicaUrgencia: true,
      Activo: true,
      EsBorrado: false,
      CodigosArticulos: [{ TipoCodigosArticulos: 2, Codigo: "J01CR02" }],
    },
  ]);

  const bytes = buildDrugArsenalXlsx(items);
  assert.ok(bytes instanceof Uint8Array);
  // PKZIP Local File Header signature `PK\x03\x04`
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.equal(bytes[2], 0x03);
  assert.equal(bytes[3], 0x04);

  const text = new TextDecoder().decode(bytes);
  assert.ok(text.includes("[Content_Types].xml"));
  assert.ok(text.includes("_rels/.rels"));
  assert.ok(text.includes("xl/workbook.xml"));
  assert.ok(text.includes("xl/_rels/workbook.xml.rels"));
  assert.ok(text.includes("xl/styles.xml"));
  assert.ok(text.includes("xl/worksheets/sheet1.xml"));
  assert.ok(text.includes("Nombre_Ficha_Sugerido"));
  assert.ok(text.includes("Nombre_Paciente_Sugerido"));
  assert.ok(text.includes("A&amp;B&lt;1&gt;"));
  assert.ok(text.includes("&quot;Recubiertos&quot;"));
  assert.ok(text.includes("J01CR02"));
  assert.ok(text.includes("Sí"));
});

test("FETCH_DRUG_ARSENAL handler supports fast full fetch, A-Z/token fallback, deduplication, and fail-closed auth", async () => {
  /** @type {string[]} */
  const calls = [];
  const makeItems = (count, offset = 1) =>
    Array.from({ length: count }, (_, idx) => ({
      Id: offset + idx,
      NombreGenerico: `Farmaco ${offset + idx} 500 mg Comprimidos`,
      Activo: true,
      EsBorrado: false,
    }));

  // 1) Fast 1-shot mode when unfiltered query returns >= 40 items
  const fastHandlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async (_session, path) => {
      calls.push(path);
      return { ok: true, data: makeItems(45, 100) };
    },
    writeInFlight: new Set(),
  });
  const fastRes = await fastHandlers[contracts.ACTIONS.FETCH_DRUG_ARSENAL]({ nodeId: 5576 });
  assert.equal(fastRes.ok, true);
  assert.equal(fastRes.mode, "full");
  assert.equal(fastRes.totalCount, 45);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /Abastecimiento\/ArticuloValidado\/5576\?paramsFiltro=NombreGenerico=;.*EsFarmaco=1;EsInsumo=1/);

  // 2) Alphabet fallback when unfiltered returns empty
  /** @type {string[]} */
  const alphaCalls = [];
  const alphaHandlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async (_session, path) => {
      alphaCalls.push(path);
      const q = (path.match(/NombreGenerico=([^;]*)/) || [])[1] || "";
      if (!q) return { ok: true, data: [] };
      if (q === "A") return { ok: true, data: makeItems(25, 1) };
      if (q === "P") return { ok: true, data: makeItems(25, 20) }; // overlaps 20..25 -> deduped
      return { ok: true, data: [] };
    },
    writeInFlight: new Set(),
  });
  const alphaRes = await alphaHandlers[contracts.ACTIONS.FETCH_DRUG_ARSENAL]({ nodeId: 5576 });
  assert.equal(alphaRes.ok, true);
  assert.equal(alphaRes.mode, "alphabet");
  assert.equal(alphaRes.totalCount, 44);
  assert.equal(alphaCalls.length, 27); // "" + 26 letters

  // 3) Token fallback when both "" and 1-letter A-Z return empty
  const tokenHandlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async (_session, path) => {
      const q = (path.match(/NombreGenerico=([^;]*)/) || [])[1] || "";
      if (q === "mg") return { ok: true, data: makeItems(12, 500) };
      return { ok: true, data: [] };
    },
    writeInFlight: new Set(),
  });
  const tokenRes = await tokenHandlers[contracts.ACTIONS.FETCH_DRUG_ARSENAL]({ nodeId: 5576 });
  assert.equal(tokenRes.ok, true);
  assert.equal(tokenRes.mode, "tokens");
  assert.equal(tokenRes.totalCount, 12);

  // 4) Session expired fails closed immediately
  const authHandlers = createRayenClinicalOrdersHandlers({
    contracts,
    rayenFetch: async () => ({ ok: false, code: contracts.ERROR_CODES.SESSION_EXPIRED, error: "Expirada" }),
    writeInFlight: new Set(),
  });
  const authRes = await authHandlers[contracts.ACTIONS.FETCH_DRUG_ARSENAL]({ nodeId: 5576 });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.code, contracts.ERROR_CODES.SESSION_EXPIRED);

  // 5) Missing nodeId fails closed
  const noNodeRes = await fastHandlers[contracts.ACTIONS.FETCH_DRUG_ARSENAL]({ nodeId: 0 });
  assert.equal(noNodeRes.ok, false);
  assert.equal(noNodeRes.code, contracts.ERROR_CODES.INVALID_WRITE_PAYLOAD);
});

test("Settings Center Bridges tab and Command Palette expose 1-click drug arsenal Excel export", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    let exportedCount = 0;

    const modal = createSettingsCenterModal({
      modalEl,
      getAppearance: () => ({
        theme: "light",
        density: "compact",
        readerExpanded: false,
        canExpand: true,
        privacyMode: false,
      }),
      onSetTheme: () => {},
      onSetDensity: () => {},
      onToggleExpand: () => {},
      onTogglePrivacy: () => {},
      getAccountStatus: () => ({ phase: "signed-out" }),
      getTasksSummary: () => ({ openCount: 0, urgentCount: 0 }),
      onOpenAccount: () => {},
      onSyncAccount: () => {},
      onSetSyncDrafts: () => {},
      onOpenClinicalTasks: () => {},
      onOpenAiAssistant: () => {},
      getBridgeHealth: async () => ({ syslab: "OK", exalab: "OK", mmrad: "OK" }),
      onProbeBridges: async () => {},
      onOpenSyslabConfig: () => {},
      onOpenExalabConfig: () => {},
      onCopyDiagnostics: () => {},
      onExportDrugArsenal: async () => {
        exportedCount += 1;
      },
      getSigningSummary: async () => null,
      onOpenDocumentSigning: () => {},
      showToast: () => {},
    });

    modal.open("bridges");
    await Promise.resolve();
    const btn = modalEl.querySelector("[data-sc-export-arsenal]");
    assert.ok(btn, "Expected Descargar Arsenal (.xlsx) button in Bridges tab");
    btn.click();
    await Promise.resolve();
    assert.equal(exportedCount, 1);

    let paletteCalled = 0;
    const cmds = buildSidePanelCommands({
      state: { mode: "mine", theme: "light", density: "compact" },
      activeAttention: null,
      openCount: 0,
      clinical,
      actions: {
        openSummary: () => {},
        clinicalAction: () => {},
        openRxText: () => {},
        openFullHistory: () => {},
        printOption: () => {},
        copyRut: () => {},
        toggleTimeline: () => {},
        backToMine: () => {},
        toggleOpenOnly: () => {},
        toggleFollowPatient: () => {},
        focusSearch: () => {},
        togglePrivacyMode: () => {},
        toggleExpand: () => {},
        toggleFilters: () => {},
        refresh: () => {},
        exportDrugArsenal: () => {
          paletteCalled += 1;
        },
      },
    });
    const cmd = cmds.find((c) => c.id === "export-drug-arsenal");
    assert.ok(cmd, "Expected export-drug-arsenal command in Ctrl/Cmd+K palette");
    cmd.run();
    assert.equal(paletteCalled, 1);
  } finally {
    env.restore();
  }
});
