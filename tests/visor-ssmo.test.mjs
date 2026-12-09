import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  normalizeVisorRut,
  buildVisorSsmoPayload,
  validateVisorSsmoUrl,
} from "../lib/clinical/visor-ssmo.js";
import * as clinical from "../lib/clinical/index.js";
import { createUnifiedResultsModal } from "../ui/unified-results-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const contracts = require("../lib/rayen-contracts.js");
const { createContentBridge } = require("../content.js");

test("visor-ssmo pure contract normalizes RUTs, builds payload, and validates saludoriente.cl URLs fail-closed", () => {
  assert.equal(normalizeVisorRut("12.345.678-k"), "12345678K");
  assert.equal(normalizeVisorRut("15222333-4@HANGAROA"), "152223334");
  assert.equal(normalizeVisorRut("123"), "");

  assert.deepEqual(
    buildVisorSsmoPayload({ patientRut: "12.345.678-5", professionalRut: "11.222.333-k" }),
    {
      TipoIdentificacionPaciente: 0,
      NumeroIdentificacionPaciente: "123456785",
      Numeroidentificacionprofesional: "11222333K",
    }
  );
  assert.equal(buildVisorSsmoPayload({ patientRut: "", professionalRut: "11222333K" }), null);

  assert.equal(
    validateVisorSsmoUrl("https://visorclinico.saludoriente.cl/visorClinico.php?cod=abc123"),
    "https://visorclinico.saludoriente.cl/visorClinico.php?cod=abc123"
  );
  assert.equal(validateVisorSsmoUrl("http://visorclinico.saludoriente.cl/visorClinico.php?cod=1"), "");
  assert.equal(validateVisorSsmoUrl("https://evil.example.com/visorClinico.php?cod=1"), "");
  assert.equal(validateVisorSsmoUrl("javascript:alert(1)"), "");
});

test("content bridge FETCH_VISOR_SSMO_URL posts exact ConsultaVisorSSMO payload and rejects untrusted URLs", async () => {
  /** @type {Array<{ url: string, method: string, body: unknown }>} */
  const calls = [];
  let nextResponseUrl = "https://visorclinico.saludoriente.cl/visorClinico.php?cod=TOKEN_DEMO";

  const fakeSession = {
    accessToken: "tok-demo",
    refreshToken: "ref-demo",
    userName: "11222333K@HANGAROA",
    nombre: "Dr.",
    apellidoPaterno: "Prueba",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Demo", codigoDeis: "12-107" }),
    funcionarioPrestador: JSON.stringify({
      id: 439550,
      rut: "11222333K",
      instrumentos: [{ Id: 7, Nombre: "Médico" }],
      idsActividades: [7084, 7085],
    }),
  };

  const bridge = createContentBridge({
    contracts,
    origin: "https://clinicohangaroa.eloisa.cl",
    getHref: () => "https://clinicohangaroa.eloisa.cl/main",
    storage: {
      getItem: (k) => (k === "userSession" ? JSON.stringify(fakeSession) : null),
      setItem: () => {},
    },
    sessionStore: { getItem: () => null, setItem: () => {} },
    fetchImpl: async (url, init = {}) => {
      calls.push({
        url: String(url),
        method: String(init.method || "GET"),
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({
          filtro: "Paciente",
          tipo_busqueda: "1",
          id_busqueda: "12345678-5",
          url_visor: nextResponseUrl,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  const okRes = await bridge.handleAction({
    action: contracts.ACTIONS.FETCH_VISOR_SSMO_URL,
    rutRaw: "12.345.678-5",
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.url, "https://visorclinico.saludoriente.cl/visorClinico.php?cod=TOKEN_DEMO");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("/API/api/rayen/FichaClinica/ConsultaVisorSSMO"));
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, {
    TipoIdentificacionPaciente: 0,
    NumeroIdentificacionPaciente: "123456785",
    Numeroidentificacionprofesional: "11222333K",
  });

  // Fail-closed on untrusted host
  nextResponseUrl = "https://phishing.test/visor";
  const badRes = await bridge.handleAction({
    action: contracts.ACTIONS.FETCH_VISOR_SSMO_URL,
    rutRaw: "123456785",
  });
  assert.equal(badRes.ok, false);
});

test("unified-results-modal renders 1-click Visor SSMO button and invokes callback with active patient", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    /** @type {string[]} */
    const openedRuts = [];

    const modal = createUnifiedResultsModal({
      modalEl,
      clinical,
      clinicalSources: {
        listLabOrders: async () => ({ ok: false, reason: "Sin token" }),
        listExalabFolios: async () => ({ ok: false, reason: "Sin sesión" }),
        listAllImagingExams: async () => ({ ok: false, reason: "Sin permiso" }),
      },
      openPdfBytes: () => {},
      openExternalUrl: () => {},
      onOpenSourceModal: () => {},
      onOpenVisorSsmo: (att) => {
        openedRuts.push(String(att?.rutRaw || ""));
      },
      onCopy: () => {},
      showToast: () => {},
    });

    await modal.open({
      id: 1,
      idUsuario: 9001,
      patientName: "Paciente Prueba Visor",
      rutRaw: "123456785",
      rutFormatted: "12.345.678-5",
      flags: {},
    });

    const visorBtn = modalEl.querySelector("[data-ur-visor-ssmo]");
    assert.ok(visorBtn, "Unified Results Tray must expose 1-click Visor SSMO button");
    visorBtn.click();
    assert.deepEqual(openedRuts, ["123456785"]);
    modal.close();
  } finally {
    env.restore();
  }
});
