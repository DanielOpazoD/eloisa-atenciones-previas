import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDataLoader } from "../ui/data-loader.js";
import { createListView } from "../ui/list-view.js";
import { createFakeElement, installFakeDom, collectText } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { LruCache, RequestGate } = require("../lib/lru.js");
const { createContentBridge } = require("../content.js");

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

test("Chilean RUT helpers detect likely RUTs, validate Mod-11 DV, and reject dates/free text", () => {
  assert.equal(clinical.computeChileanRutDv("11111111"), "1");
  assert.equal(clinical.computeChileanRutDv("12345678"), "5");
  assert.equal(clinical.computeChileanRutDv("10000004"), "0");
  assert.equal(clinical.computeChileanRutDv("10000013"), "K");

  assert.equal(clinical.isLikelyRutQuery("11.111.111-1"), true);
  assert.equal(clinical.isLikelyRutQuery("12345678-5"), true);
  assert.equal(clinical.isLikelyRutQuery("123456785"), true);
  assert.equal(clinical.isLikelyRutQuery("10000013k"), true);
  assert.equal(clinical.isLikelyRutQuery(" 12.345.678-5 "), true);

  assert.equal(clinical.isValidChileanRut("11.111.111-1"), true);
  assert.equal(clinical.isValidChileanRut("12.345.678-5"), true);
  assert.equal(clinical.isValidChileanRut("10.000.004-0"), true);
  assert.equal(clinical.isValidChileanRut("10.000.013-K"), true);
  assert.equal(clinical.isValidChileanRut("12.345.678-9"), false);
  // Still likely enough to allow attempting lookup (e.g. provisional RUN)
  assert.equal(clinical.isLikelyRutQuery("12.345.678-9"), true);

  // Must never match dates, diagnoses, medications, or short numbers
  assert.equal(clinical.isLikelyRutQuery("04-12-2026"), false);
  assert.equal(clinical.isLikelyRutQuery("2026-12-04"), false);
  assert.equal(clinical.isLikelyRutQuery("hipertension"), false);
  assert.equal(clinical.isLikelyRutQuery("losartan 50"), false);
  assert.equal(clinical.isLikelyRutQuery("12345"), false);
  assert.equal(clinical.isLikelyRutQuery(""), false);
});

test("content bridge LOOKUP_PATIENT_BY_RUT resolves local node, cross-node /0 fallback, and errors", async () => {
  const seenUrls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).endsWith("/UsuarioApsRut/111111111/5576")) {
        return makeJsonResponse(200, [
          {
            Id: 4001,
            Rut: "111111111",
            NombreFormateado: "Paciente Local Uno",
            FechaDeNacimiento: "19800515 000000",
            Sexo: { Id: 1, Nombre: "Femenino" },
            NumeroDeFicha: "9001",
          },
        ]);
      }
      if (String(url).endsWith("/UsuarioApsRut/123456785/5576")) {
        return makeJsonResponse(200, []);
      }
      if (String(url).endsWith("/UsuarioApsRut/123456785/0")) {
        return makeJsonResponse(200, [
          {
            Id: 4002,
            Rut: "123456785",
            Nombres: "Paciente",
            ApellidoPaterno: "Externo",
            ApellidoMaterno: "Red",
            FechaDeNacimiento: "19750110 000000",
            Sexo: { Id: 2, Nombre: "Masculino" },
          },
        ]);
      }
      return makeJsonResponse(200, []);
    },
  });

  // 1. Local node hit
  const localRes = await bridge.handleAction({
    action: Contracts.ACTIONS.LOOKUP_PATIENT_BY_RUT,
    rutRaw: "11.111.111-1",
  });
  assert.equal(localRes.ok, true);
  assert.equal(localRes.patient.idUsuario, 4001);
  assert.equal(localRes.patient.patientName, "Paciente Local Uno");
  assert.equal(localRes.patient.sexLabel, "Femenino");

  // 2. Cross-node /0 fallback for patient never registered in current node
  const crossRes = await bridge.handleAction({
    action: Contracts.ACTIONS.LOOKUP_PATIENT_BY_RUT,
    rutRaw: "12.345.678-5",
  });
  assert.equal(crossRes.ok, true);
  assert.equal(crossRes.patient.idUsuario, 4002);
  assert.equal(crossRes.patient.patientName, "Paciente Externo Red");
  assert.ok(seenUrls.some((u) => u.endsWith("/UsuarioApsRut/123456785/5576")));
  assert.ok(seenUrls.some((u) => u.endsWith("/UsuarioApsRut/123456785/0")));

  // 3. Not found returns USER_ID_NOT_FOUND
  const missingRes = await bridge.handleAction({
    action: Contracts.ACTIONS.LOOKUP_PATIENT_BY_RUT,
    rutRaw: "22.222.222-2",
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.code, Contracts.ERROR_CODES.USER_ID_NOT_FOUND);

  // 4. Invalid format rejected before hitting network
  const countBefore = seenUrls.length;
  const badRes = await bridge.handleAction({
    action: Contracts.ACTIONS.LOOKUP_PATIENT_BY_RUT,
    rutRaw: "abc",
  });
  assert.equal(badRes.ok, false);
  assert.equal(seenUrls.length, countBefore);
});

test("data-loader lookupPatientByRut opens full history for unseen patient and auto-pins latest encounter", async () => {
  const store = createStore({ LruCache, RequestGate, clinical });
  const session = {
    loggedIn: true,
    nodeId: 5576,
    fnpId: 100001,
    doctorName: "Dr. Test",
    nodeName: "HHR",
  };
  store.setSession(session);

  const lookupStates = [];
  const toasts = [];
  const bridgeCalls = [];

  const loader = createDataLoader({
    store,
    clinical,
    sessionCache: { readRange: async () => null, writeRange: async () => true, purge: async () => {} },
    hydrator: { cancel() {}, hydrateVisible() {}, hydrateAllRemaining() {}, enqueueTargets() {} },
    showWorkspace: () => {},
    showToast: (m) => toasts.push(m),
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
    onRutLookupState: (st) => lookupStates.push(st),
    callBridge: async (msg) => {
      bridgeCalls.push(msg);
      if (msg.action === clinical.ACTIONS.LOOKUP_PATIENT_BY_RUT) {
        if (msg.rutRaw === "999999999") {
          return {
            ok: false,
            code: clinical.ERROR_CODES.USER_ID_NOT_FOUND,
            error: "No encontrado",
          };
        }
        return {
          ok: true,
          patient: {
            idUsuario: 7777,
            rutRaw: "123456785",
            patientName: "Paciente Dirigido Prueba",
            birthDateRaw: "19850320 000000",
            sexLabel: "Masculino",
          },
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_PATIENT_HISTORY) {
        return {
          ok: true,
          idUsuario: 7777,
          attentions: [
            {
              Id: 8801,
              IdCita: 9901,
              Fecha: "20261120 093000",
              RutPaciente: "123456785",
              NombreCompleto: "Paciente Dirigido Prueba",
              EstadoAtencion: 2,
              FuncionariosPrestadores: [{ Id: 200002, NombreCompleto: "Otro Colega" }],
            },
          ],
          hitCap: false,
        };
      }
      if (msg.action === clinical.ACTIONS.FETCH_ATTENTION_DETAIL) {
        return { ok: true, idUsuario: 7777, detail: { Indicaciones: [] } };
      }
      return { ok: false };
    },
  });

  // Not found keeps mode = "mine" and surfaces error
  const failRes = await loader.lookupPatientByRut("99.999.999-9");
  assert.equal(failRes.ok, false);
  assert.equal(store.state.mode, "mine");
  assert.ok(toasts.some((t) => t.includes("No encontrado")));

  // Found opens patientHistory, fetches all encounters (including other doctors'), and pins latest
  const okRes = await loader.lookupPatientByRut("12.345.678-5");
  assert.equal(okRes.ok, true);
  assert.equal(store.state.mode, "patientHistory");
  assert.equal(store.state.patientContext.idUsuario, 7777);
  assert.equal(store.state.patientContext.rutFormatted, "12.345.678-5");
  assert.equal(store.state.patientAttentions.length, 1);
  assert.equal(store.state.pinnedId, 8801);
  assert.ok(
    bridgeCalls.some(
      (c) => c.action === clinical.ACTIONS.FETCH_PATIENT_HISTORY && c.idUsuario === 7777
    )
  );
  assert.ok(lookupStates.some((s) => s.loading === true));
  assert.equal(lookupStates[lookupStates.length - 1].loading, false);
});

test("list-view renders direct Eloísa RUT lookup CTA when local search has 0 matches", () => {
  const domEnv = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    store.setSession({ loggedIn: true, nodeId: 5576, fnpId: 100001, doctorName: "Dr. Test" });

    const dom = {
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listCapWarning: createFakeElement("div"),
      listError: createFakeElement("div"),
      resultCount: createFakeElement("span"),
      attentionList: createFakeElement("div"),
    };

    const lookedUp = [];
    const view = createListView({
      dom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: () => {},
        onTogglePatientGroup: () => {},
        onLookupRut: (q) => lookedUp.push(q),
      },
    });

    // Likely RUT with 0 local matches renders CTA button
    store.setSearchQuery("12.345.678-5");
    view.render();
    const ctaBtn = dom.attentionList.querySelector(".list-rut-lookup-btn");
    assert.ok(ctaBtn, "Expected global RUT lookup CTA button");
    assert.match(collectText(ctaBtn), /12\.345\.678-5/);
    ctaBtn.dispatch("click");
    assert.deepEqual(lookedUp, ["12.345.678-5"]);

    // Non-RUT text query does NOT render RUT CTA
    store.setSearchQuery("cefalea");
    view.render();
    assert.equal(dom.attentionList.querySelector(".list-rut-lookup-btn"), null);
  } finally {
    domEnv.restore();
  }
});
