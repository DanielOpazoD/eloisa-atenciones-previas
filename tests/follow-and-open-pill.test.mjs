import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createFilterBar } from "../ui/filter-bar.js";
import { createPatientSummaryModal } from "../ui/patient-summary-modal.js";
import { createFollowPatientController } from "../ui/follow-patient.js";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { LruCache, RequestGate } = require("../lib/lru.js");
const { createContentBridge } = require("../content.js");
const { createBackgroundController } = require("../background.js");

function makeSessionStorage() {
  const payload = JSON.stringify({
    accessToken: "synthetic-test-token",
    nombre: "Profesional",
    apellidoPaterno: "Prueba",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
    funcionarioPrestador: JSON.stringify({
      id: 100001,
      instrumentos: [{ Nombre: "Médico" }],
    }),
  });
  return { getItem: (k) => (k === "userSession" ? payload : null) };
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

function makeRawAttention(overrides = {}) {
  return {
    Id: 920001,
    IdCita: 820001,
    IdUsuarioAps: 78001,
    IdNodo: 5576,
    Fecha: "20261204 090000",
    RutPaciente: "111111111",
    NombreCompleto: "Carlos Alberto Ejemplo Prueba",
    FechaNacimiento: "19680510 000000",
    IdSexo: 1,
    TipoDeAtencion: "Control crónico",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [
      { Id: 100001, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" },
    ],
    Diagnosticos: [{ DescripcionDiagnostico: "Hipertensión arterial", EsAuge: true }],
    ...overrides,
  };
}

function makeAttention(overrides = {}) {
  return clinical.normalizeAttention(makeRawAttention(overrides));
}

test("normalizeFarmacosEnUso and buildPatientLongitudinalSummary merge longitudinal active meds without resurrecting suspended drugs", () => {
  const recentVisit = makeAttention({
    Id: 920010,
    Fecha: "20261201 100000",
    Prescripciones: [
      {
        IdReceta: 501,
        Descripcion: "Losartán 100 mg comprimido: 1 comprimido cada 24 horas",
        Suspendido: false,
      },
      {
        IdReceta: 501,
        Descripcion: "Enalapril 10 mg comprimido: 1 comprimido cada 12 horas",
        Suspendido: true,
      },
    ],
  });

  const normalized = clinical.normalizeFarmacosEnUso([
    {
      Id: 1,
      IdReceta: 400,
      IdTipoReceta: 2,
      FechaReceta: "20260815 090000",
      Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
      EsBorrado: false,
    },
    {
      Id: 2,
      IdReceta: 401,
      IdTipoReceta: 2,
      FechaReceta: "20260701 090000",
      Descripcion: "Losartán 50 mg comprimido: 1 comprimido cada 24 horas", // older than Dec 100 mg -> must NOT downgrade
      EsBorrado: false,
    },
    {
      Id: 3,
      IdReceta: 402,
      IdTipoReceta: 2,
      FechaReceta: "20260610 090000",
      Descripcion: "Enalapril 10 mg comprimido: 1 comprimido cada 12 horas", // suspended on Dec 1 -> must stay excluded
      EsBorrado: false,
    },
    {
      Id: 4,
      IdReceta: 403,
      IdTipoReceta: 1,
      FechaReceta: "20261203 110000",
      Descripcion: "Atorvastatina 20 mg comprimido: 1 comprimido cada 24 horas",
      EsBorrado: false,
    },
    {
      Id: 5,
      IdReceta: 404,
      FechaReceta: "20261204 110000",
      Descripcion: "Borrado 10 mg",
      EsBorrado: true,
    },
  ]);

  assert.equal(normalized.length, 4);
  assert.equal(normalized[0].id, 4);
  assert.equal(normalized[0].isExternal, true);

  const summary = clinical.buildPatientLongitudinalSummary([recentVisit], {
    patientContext: recentVisit,
    isFullHistory: false,
    rangeDays: 30,
    farmacosEnUso: normalized,
  });

  const activeCompacts = summary.medications.active.map((m) => m.compact);
  assert.equal(activeCompacts.some((x) => x.includes("Losartán 100 mg")), true);
  assert.equal(activeCompacts.some((x) => x.includes("Losartán 50 mg")), false);
  assert.equal(activeCompacts.some((x) => x.includes("Metformina 850 mg")), true);
  assert.equal(activeCompacts.some((x) => x.includes("Atorvastatina 20 mg")), true);
  assert.equal(activeCompacts.some((x) => x.includes("Enalapril")), false);

  const metItem = summary.medications.active.find((m) => m.compact.includes("Metformina"));
  assert.equal(metItem.fromFarmacoEnUso, true);

  // Formatted summary text includes merged FarmacoEnUso drugs
  const briefText = clinical.formatPatientSummaryText(summary, { format: "brief" });
  assert.equal(briefText.includes("Metformina 850 mg"), true);
  assert.equal(briefText.includes("Atorvastatina 20 mg"), true);

  // Patient summary modal renders discreet "En uso" badge on FarmacoEnUso items
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const modal = createPatientSummaryModal({
      modalEl,
      clinical,
      onCopy: () => {},
      getLiveContext: () => ({
        attentions: [recentVisit],
        patientContext: recentVisit,
        isFullHistory: false,
        rangeDays: 30,
        farmacosEnUso: normalized,
      }),
    });
    modal.open(recentVisit);
    const inUseBadges = modalEl.querySelectorAll('[data-ps-farmaco-en-uso="1"]');
    assert.equal(inUseBadges.length, 2);
    assert.equal(inUseBadges[0].textContent, "En uso");
    modal.close();
  } finally {
    env.restore();
  }
});

test("content bridge FETCH_PATIENT_PROFILE_AND_ATTACHMENTS loads FarmacoEnUso in parallel and never calls ECICEP/Vigencia endpoints", async () => {
  const seenUrls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes("inscripcion/usuarioAps")) {
        return makeJsonResponse(200, [{ Id: 78001, InstitucionPrevisional: { Nombre: "Fonasa" } }]);
      }
      if (String(url).includes("General/GestorDocumento")) {
        return makeJsonResponse(200, []);
      }
      if (String(url).includes("FichaClinica/FarmacoEnUso/IdUsuario=78001")) {
        return makeJsonResponse(200, [
          {
            Id: 901,
            IdReceta: 300,
            FechaReceta: "20261010 080000",
            Descripcion: "Metformina 850 mg comprimido: 1 comprimido cada 12 horas",
            EsBorrado: false,
          },
        ]);
      }
      return makeJsonResponse(404, {});
    },
  });

  const res = await bridge.handleAction({
    action: Contracts.ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS,
    idUsuario: 78001,
  });

  assert.equal(res.ok, true);
  assert.equal(res.farmacosEnUso.length, 1);
  assert.equal(seenUrls.some((u) => u.includes("FichaClinica/FarmacoEnUso/IdUsuario=78001")), true);
  assert.equal(seenUrls.some((u) => u.includes("RiesgoMultiMorbilidad")), false);
  assert.equal(seenUrls.some((u) => u.includes("VigenciaExamenesUsuario")), false);
});

test("background relays ACTIVE_PATIENT_CHANGED as zero-PHI ACTIVE_PATIENT_BROADCAST", () => {
  const sent = [];
  const bg = createBackgroundController({
    chromeApi: {
      runtime: {
        sendMessage: (msg) => {
          sent.push(msg);
          return Promise.resolve();
        },
      },
      tabs: { query: async () => [] },
      sidePanel: {},
      storage: {},
    },
    contracts: Contracts,
  });

  bg.onMessage(
    { type: Contracts.RUNTIME_EVENTS.ACTIVE_PATIENT_CHANGED },
    { tab: { id: 42 } },
    () => {}
  );

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: Contracts.RUNTIME_EVENTS.ACTIVE_PATIENT_BROADCAST,
    tabId: 42,
  });
});

test("Follow Active Patient controller jumps to loaded patient, falls back to RUN lookup, respects open modals, and persists pref", () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  const session = { loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" };
  store.setSession(session);

  // Preference persistence + zero-PHI sync safety
  store.toggleFollowActivePatient();
  assert.equal(store.state.followActivePatient, true);
  const serialized = store.serializePreferences();
  assert.equal(serialized.followActivePatient, true);
  assert.equal(Contracts.canSyncPreferenceSafely("eloisa_ap_prefs_v1", serialized).ok, true);

  const rawA = makeRawAttention({
    Id: 920101,
    IdUsuarioAps: 78001,
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Uno Ejemplo",
    Fecha: "20261204 090000",
  });
  const rawB = makeRawAttention({
    Id: 920102,
    IdUsuarioAps: 78002,
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Dos Ejemplo",
    Fecha: "20261204 100000",
  });
  store.applyMyAttentionsResult({ session, rawAttentions: [rawA, rawB], hitCap: false });
  const attA = store.findAttentionById(920101);

  let modalOpen = false;
  const selected = [];
  const histories = [];
  const lookups = [];
  let clearedFilters = 0;

  const ctrl = createFollowPatientController({
    store,
    clinical,
    isBlockedByModal: () => modalOpen,
    selectAttention: (att) => {
      selected.push(att.id);
      store.pinAttention(att.id);
    },
    openFullHistory: (att) => {
      histories.push(att.id);
      store.enterPatientHistory(att);
    },
    lookupByRut: (rut) => lookups.push(rut),
    clearConflictingFilters: () => {
      clearedFilters += 1;
      store.setSearchQuery("", { silent: true });
      store.clearClinicalFilters();
    },
  });

  // 1. Deferred when modal is open (never hijacks active work)
  modalOpen = true;
  assert.equal(
    ctrl.applyActivePatient({ rutRaw: "111111111", name: "Paciente Uno" }).action,
    "deferred_modal"
  );
  assert.equal(selected.length, 0);

  // 2. Pins loaded patient in mine mode and clears conflicting search filter
  modalOpen = false;
  store.setSearchQuery("inexistente");
  const r1 = ctrl.applyActivePatient({ rutRaw: "111111111", name: "Paciente Uno" });
  assert.equal(r1.action, "pinned_mine");
  assert.equal(selected[0], 920101);
  assert.equal(clearedFilters, 1);

  // 3. Repeated signal for the already-viewed patient is a clean no-op
  assert.equal(
    ctrl.applyActivePatient({ rutRaw: "111111111", name: "Paciente Uno" }).action,
    "noop_already_viewing"
  );

  // 4. Unseen patient falls back directly to RUN lookup in Eloísa
  const r2 = ctrl.applyActivePatient({ rutRaw: "333333333", name: "Paciente Nuevo" });
  assert.equal(r2.action, "lookup_rut");
  assert.equal(lookups[0], "333333333");

  // 5. While in patientHistory mode, switching to another loaded patient opens their full history
  store.enterPatientHistory(attA);
  const r3 = ctrl.applyActivePatient({ rutRaw: "222222222", name: "Paciente Dos" });
  assert.equal(r3.action, "opened_full_history");
  assert.equal(histories[0], 920102);
});

test("Open-encounters micro-pill appears only when unclosed attentions exist, excludes scheduled-only, and filters in 1 click", () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const session = { loggedIn: true, fnpId: 100001, doctorName: "Dr. Test", nodeName: "HHR" };
    store.setSession(session);

    const dom = {
      selectStatusFilter: createFakeElement("select"),
      selectAttentionType: createFakeElement("select"),
      selectIcFilter: createFakeElement("select"),
      btnClearFilters: createFakeElement("button"),
      activeFiltersStrip: createFakeElement("div"),
      optionsDrawer: createFakeElement("div"),
      icHydrationHint: createFakeElement("div"),
    };
    dom.activeFiltersStrip.classList.add("hidden");
    dom.btnClearFilters.classList.add("hidden");

    const filterBar = createFilterBar({ dom, store });

    // 1. Only closed encounters -> micro-pill stays completely hidden (0 noise)
    const closedRaw = makeRawAttention({ Id: 921001, EstadoAtencion: 2 });
    store.applyMyAttentionsResult({ session, rawAttentions: [closedRaw], hitCap: false });
    filterBar.sync();

    assert.equal(store.getFilterFacets().openCount, 0);
    assert.equal(dom.activeFiltersStrip.classList.contains("hidden"), true);
    assert.equal(dom.activeFiltersStrip.querySelector('[data-filter-open-only="1"]'), null);

    // 2. Add 2 real open attentions + 1 scheduled-only appointment (must NOT count as open)
    const openRaw1 = makeRawAttention({ Id: 921002, EstadoAtencion: 1, RutPaciente: "111111111" });
    const openRaw2 = makeRawAttention({ Id: 921003, EstadoAtencion: 1, RutPaciente: "222222222" });
    const scheduledOnly = {
      ...makeAttention({ Id: -921004, EstadoAtencion: 1 }),
      id: -921004,
      isScheduledOnly: true,
    };
    store.applyMyAttentionsResult({
      session,
      rawAttentions: [closedRaw, openRaw1, openRaw2],
      hitCap: false,
    });
    store.state.myAttentions.push(scheduledOnly);

    filterBar.sync();
    assert.equal(store.getFilterFacets().openCount, 2);
    assert.equal(dom.activeFiltersStrip.classList.contains("hidden"), false);
    assert.equal(dom.btnClearFilters.classList.contains("hidden"), true);

    const openPill = dom.activeFiltersStrip.querySelector('[data-filter-open-only="1"]');
    assert.ok(openPill, "Open-encounters micro-pill must render when openCount > 0");
    assert.equal(collectText(openPill), "2 abiertas");
    assert.ok(openPill.querySelector('[data-icon-name="unlock"]'), "Open pill uses the unlock stroke icon, not an emoji");
    assert.equal(openPill.classList.contains("is-active"), false);

    // 3. 1-click toggles openOnlyFilter -> shows strictly the 2 unclosed attentions
    openPill.click();
    assert.equal(store.state.openOnlyFilter, true);
    const visible = store.getVisibleAttentions();
    assert.deepEqual(
      visible.map((a) => a.id),
      [921002, 921003]
    );

    filterBar.sync();
    const activePill = dom.activeFiltersStrip.querySelector('[data-filter-open-only="1"]');
    assert.equal(activePill.classList.contains("is-active"), true);
    assert.equal(dom.btnClearFilters.classList.contains("hidden"), false);

    // 4. Clicking again clears filter cleanly
    activePill.click();
    assert.equal(store.state.openOnlyFilter, false);
    assert.equal(store.getVisibleAttentions().length, 4);
  } finally {
    env.restore();
  }
});
