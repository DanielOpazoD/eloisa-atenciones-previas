import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createLabOrderModal } from "../ui/lab-order-modal.js";
import { createPatientSummaryModal } from "../ui/patient-summary-modal.js";
import { installFakeDom, createFakeElement } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createContentBridge } = require("../content.js");

function makeSessionStorage(loggedIn = true) {
  const payload = loggedIn
    ? JSON.stringify({
        accessToken: "synthetic-test-token",
        nombre: "Profesional",
        apellidoPaterno: "Prueba",
        nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
        funcionarioPrestador: JSON.stringify({
          id: 100001,
          instrumentos: [{ Nombre: "Médico" }],
        }),
      })
    : null;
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

function collectText(node) {
  if (!node) return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  const kids = Array.isArray(node.children) ? node.children.map(collectText).join(" ") : "";
  return `${own} ${kids}`.trim();
}

function makeSampleAttention(overrides = {}) {
  return clinical.normalizeAttention({
    Id: 915001,
    IdCita: 815001,
    IdUsuarioAps: 77001,
    IdNodo: 5576,
    Fecha: "20261204 093000",
    RutPaciente: "111111111",
    NombreCompleto: "Ana María Ejemplo Prueba",
    FechaNacimiento: "19800312 000000",
    IdSexo: 2,
    TipoDeAtencion: "Control crónico",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [
      { Id: 42, NombreCompleto: "Dr. Clinico Prueba", Instrumento: "Médico" },
    ],
    Diagnosticos: [{ DescripcionDiagnostico: "Hipertensión arterial", EsAuge: true }],
    ...overrides,
  });
}

test("normalizePatientProfile extracts FONASA A/B/C/D, PRAIS, and deduplicated Chilean phones without exposing NumeroDeFicha", () => {
  const profile = clinical.normalizePatientProfile([
    {
      Id: 77001,
      NumeroDeFicha: "998877",
      InstitucionPrevisional: { Nombre: "Fonasa" },
      ConvenioPrevisional: { Nombre: "Fonasa B" },
      EsPRAIS: true,
      Telefonos: [
        {
          TelefonoDescripcion: "912345678",
          CodigoPais: 56,
          CodigoArea: 9,
          EtiquetaTelefono: "Celular",
          Eliminado: false,
        },
        {
          TelefonoDescripcion: "999999999",
          CodigoPais: 56,
          CodigoArea: 9,
          Eliminado: true,
        },
        {
          TelefonoDescripcion: "2551234",
          CodigoPais: 56,
          CodigoArea: 32,
          EtiquetaTelefono: "Casa",
          EsBorrado: false,
        },
      ],
      DatosDeContacto: {
        Telefono1: "+56912345678", // duplicate of first mobile -> deduped
        Telefono2: "987654321",
      },
    },
  ]);

  assert.equal(profile.fonasaLevel, "B");
  assert.equal(profile.prais, true);
  assert.equal(profile.previsionLabel, "FONASA B · PRAIS");
  assert.equal(profile.primaryPhone, "+56 9 1234 5678");
  assert.deepEqual(
    profile.phones.map((p) => p.display),
    ["+56 9 1234 5678", "+56 32 2551234", "+56 9 8765 4321"]
  );
  assert.equal("ficha" in profile, false);
  assert.equal("numeroDeFicha" in profile, false);

  // Non-FONASA (ISAPRE) preserves label and keeps fonasaLevel empty
  const isapre = clinical.normalizePatientProfile({
    InstitucionPrevisional: { Nombre: "ISAPRE" },
    ConvenioPrevisional: { Nombre: "Banmédica" },
    EsPRAIS: false,
  });
  assert.equal(isapre.fonasaLevel, "");
  assert.equal(isapre.prais, false);
  assert.equal(isapre.previsionLabel, "Banmédica");
});

test("normalizePatientAttachments filters deleted rows, formats sizes, preserves restricted flag, and sorts newest-first", () => {
  const docs = clinical.normalizePatientAttachments([
    {
      Id: 10,
      IdNodo: 5576,
      IdUsuario: 77001,
      Fecha: "20260115 081500",
      Origen: "Imagenología",
      Comentario: "TAC tórax externo",
      PathAzure: "docs/tac-torax.pdf",
      NombreArchivo: "TAC_Torax.pdf",
      TamanoArchivo: 1536, // 1.5 MB
      Eliminado: false,
      RestringidoPorAsociacion: false,
    },
    {
      Id: 11,
      IdNodo: 5576,
      IdUsuario: 77001,
      Fecha: "20261120 140000",
      Origen: "Hospital continente",
      Comentario: "Epicrisis alta",
      PathAzure: "docs/epicrisis.pdf",
      NombreArchivo: "Epicrisis.pdf",
      TamanoArchivo: 342.4,
      Eliminado: false,
      RestringidoPorAsociacion: true,
    },
    {
      Id: 12,
      IdNodo: 5576,
      IdUsuario: 77001,
      Fecha: "20261201 100000",
      PathAzure: "docs/borrado.pdf",
      NombreArchivo: "Borrado.pdf",
      Eliminado: true,
    },
    {
      Id: 10, // duplicate ID ignored
      IdNodo: 5576,
      IdUsuario: 77001,
      Fecha: "20260115 081500",
      PathAzure: "docs/tac-torax.pdf",
      NombreArchivo: "TAC_Torax.pdf",
    },
  ]);

  assert.equal(docs.length, 2);
  assert.equal(docs[0].id, 11);
  assert.equal(docs[0].sizeLabel, "342 KB");
  assert.equal(docs[0].restricted, true);
  assert.equal(docs[0].isPdf, true);

  assert.equal(docs[1].id, 10);
  assert.equal(docs[1].sizeLabel, "1,5 MB");
  assert.equal(docs[1].restricted, false);
  assert.equal(docs[1].origen, "Imagenología");
});

test("buildGestorDocumentoUrl matches Eloísa Azure SAS contract and rejects non-HTTPS or incomplete tokens", () => {
  const url = Contracts.buildGestorDocumentoUrl({
    tokenData: {
      connection: "https://storage.example.blob.core.windows.net/docs/77001",
      sas: "?sv=2024-01-01&sig=abc123",
    },
    patientId: 77001,
    pathAzure: "carpeta/Informe Rayos X.pdf",
  });
  assert.equal(
    url,
    "https://storage.example.blob.core.windows.net/docs/77001/carpeta/Informe%20Rayos%20X.pdf?sv=2024-01-01&sig=abc123"
  );

  // Already absolute https PathAzure
  const fullUrl = Contracts.buildGestorDocumentoUrl({
    tokenData: { sas: "sv=2024-01-01&sig=xyz" },
    patientId: 77001,
    pathAzure: "https://storage.example.blob.core.windows.net/docs/77001/a.pdf",
  });
  assert.equal(
    fullUrl,
    "https://storage.example.blob.core.windows.net/docs/77001/a.pdf?sv=2024-01-01&sig=xyz"
  );

  // Rejects insecure http:// and javascript: schemes or missing SAS
  assert.equal(
    Contracts.buildGestorDocumentoUrl({
      tokenData: { connection: "http://insecure.example/docs/77001", sas: "sig=1" },
      patientId: 77001,
      pathAzure: "file.pdf",
    }),
    ""
  );
  assert.equal(
    Contracts.buildGestorDocumentoUrl({
      tokenData: { connection: "https://storage.example/docs/77001", sas: "" },
      patientId: 77001,
      pathAzure: "file.pdf",
    }),
    ""
  );
  assert.equal(
    Contracts.buildGestorDocumentoUrl({
      tokenData: { sas: "sig=1" },
      patientId: 77001,
      pathAzure: "javascript:alert(1)",
    }),
    ""
  );
});

test("content bridge fetches patient profile & attachments with independent fail-soft and resolves SAS URLs", async () => {
  const seenUrls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (String(url).includes("inscripcion/usuarioAps")) {
        return makeJsonResponse(200, [
          {
            Id: 77001,
            InstitucionPrevisional: { Nombre: "Fonasa" },
            ConvenioPrevisional: { Nombre: "Fonasa C" },
          },
        ]);
      }
      if (String(url).includes("General/GestorDocumento")) {
        return makeJsonResponse(500, { error: "Temporary failure" });
      }
      if (String(url).includes("Autentificacion/TokenGestorDocumento/77001/5576")) {
        return makeJsonResponse(200, {
          connection: "https://storage.example.blob.core.windows.net/docs/77001",
          sas: "sv=2024-01-01&sig=valid",
        });
      }
      return makeJsonResponse(404, {});
    },
  });

  // 1. Profile succeeds even if GestorDocumento fails (independent fail-soft)
  const extrasRes = await bridge.handleAction({
    action: Contracts.ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS,
    idUsuario: 77001,
  });
  assert.equal(extrasRes.ok, true);
  assert.equal(extrasRes.idUsuario, 77001);
  assert.equal(extrasRes.userAps.ConvenioPrevisional.Nombre, "Fonasa C");
  assert.deepEqual(extrasRes.attachments, []);
  assert.equal(
    seenUrls.some((u) => u.includes("inscripcion/usuarioAps/ids=77001;TraerTutor=true")),
    true
  );
  assert.equal(
    seenUrls.some((u) =>
      u.includes("General/GestorDocumento/IdUsuario=77001;TraerAsociacionDocumentos=true")
    ),
    true
  );

  // 2. RESOLVE_ATTACHMENT_URL returns strict https SAS link
  const urlRes = await bridge.handleAction({
    action: Contracts.ACTIONS.RESOLVE_ATTACHMENT_URL,
    patientId: 77001,
    nodeId: 5576,
    pathAzure: "externos/rx.pdf",
  });
  assert.equal(urlRes.ok, true);
  assert.equal(
    urlRes.url,
    "https://storage.example.blob.core.windows.net/docs/77001/externos/rx.pdf?sv=2024-01-01&sig=valid"
  );

  // 3. Session expiry propagates cleanly
  const expiredBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async () => makeJsonResponse(401, {}),
  });
  const expiredRes = await expiredBridge.handleAction({
    action: Contracts.ACTIONS.FETCH_PATIENT_PROFILE_AND_ATTACHMENTS,
    idUsuario: 77001,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.code, Contracts.ERROR_CODES.SESSION_EXPIRED);
});

test("Lab Order auto-fills FONASA and PRAIS while keeping N° Ficha strictly empty and respecting manual clicks", async () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const printedHtml = [];
    let resolvePrint = null;
    const waitPrint = () => new Promise((r) => { resolvePrint = r; });

    let resolveProfile = null;
    const labModal = createLabOrderModal({
      modalEl,
      clinical,
      pdfViewer: {
        printHtmlString: (p) => {
          printedHtml.push(p.html);
          if (resolvePrint) {
            const fn = resolvePrint;
            resolvePrint = null;
            fn(p.html);
          }
        },
        openHtmlString: () => {},
      },
      loadLogoDataUrl: async () => "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      loadStoredGroups: async () => [],
      saveStoredGroups: () => {},
      loadPatientProfile: () =>
        new Promise((resolve) => {
          resolveProfile = resolve;
        }),
      showToast: () => {},
    });

    const att = makeSampleAttention();
    await labModal.open(att, { doctorName: "Dr. Clinico Prueba" });

    // Deliver profile asynchronously with FONASA B + PRAIS
    resolveProfile({
      fonasaLevel: "B",
      prais: true,
      previsionLabel: "FONASA B · PRAIS",
      phones: [],
      primaryPhone: "",
    });
    await new Promise((r) => setTimeout(r, 0));

    // Verify UI chips toggled and Ficha input remains strictly empty
    const chipB = modalEl.querySelector('[data-lab-fonasa="B"]');
    const praisChip = modalEl.querySelector('[data-lab-prais="1"]');
    assert.ok(chipB, "FONASA B chip should exist");
    assert.ok(praisChip, "PRAIS chip should exist");
    assert.equal(chipB.classList.contains("is-checked"), true);
    assert.equal(praisChip.classList.contains("is-checked"), true);

    const p1 = waitPrint();
    modalEl.querySelector('[data-order-action="print"]').click();
    const html1 = await p1;
    assert.equal(
      html1.includes('<span class="prev-item">B <span class="box on">&times;</span></span>'),
      true,
      "FONASA B box must be checked"
    );
    assert.equal(
      html1.includes('<span class="prev-item">A <span class="box"></span></span>'),
      true,
      "FONASA A box must remain unchecked"
    );
    assert.equal(
      html1.includes('PRAIS <span class="box on">&times;</span>'),
      true,
      "PRAIS box must be checked"
    );
    // Ficha cell in official HHR lab order must remain strictly empty
    assert.equal(
      html1.includes("<b>FICHA:</b><span></span>"),
      true,
      "N° FICHA must stay strictly empty"
    );

    labModal.close();

    // Second open: clinician manually clicks FONASA D before async profile resolves -> manual choice wins
    await labModal.open(att, { doctorName: "Dr. Clinico Prueba" });
    const chipD = modalEl.querySelector('[data-lab-fonasa="D"]');
    chipD.click();
    resolveProfile({
      fonasaLevel: "A",
      prais: true,
      previsionLabel: "FONASA A · PRAIS",
      phones: [],
      primaryPhone: "",
    });
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(chipD.classList.contains("is-checked"), true);
    assert.equal(
      modalEl.querySelector('[data-lab-prais="1"]').classList.contains("is-checked"),
      false
    );
    labModal.close();
  } finally {
    env.restore();
  }
});

test("Patient Summary modal renders Previsión badge, 1-click copyable phone, and external attachments with Abrir ↗ / Restringido", () => {
  const env = installFakeDom();
  try {
    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const copied = [];
    const openedDocs = [];

    const att = makeSampleAttention();
    const modal = createPatientSummaryModal({
      modalEl,
      clinical,
      onCopy: (text, msg) => copied.push({ text, msg }),
      onOpenAttachment: (doc) => openedDocs.push(doc),
      getLiveContext: () => ({
        attentions: [att],
        patientContext: att,
        isFullHistory: true,
        rangeDays: 365,
        profile: {
          fonasaLevel: "B",
          prais: true,
          previsionLabel: "FONASA B · PRAIS",
          phones: [{ display: "+56 9 1234 5678", digits: "56912345678", label: "Celular" }],
          primaryPhone: "+56 9 1234 5678",
        },
        attachments: [
          {
            id: 501,
            idNodo: 5576,
            idUsuario: 77001,
            fileName: "Informe_Eco_Abdominal.pdf",
            pathAzure: "docs/eco.pdf",
            fechaShort: "02/12/2026",
            origen: "Imagenología",
            comentario: "Control anual",
            sizeLabel: "420 KB",
            restricted: false,
            isPdf: true,
          },
          {
            id: 502,
            idNodo: 5576,
            idUsuario: 77001,
            fileName: "Documento_Restringido.pdf",
            pathAzure: "docs/priv.pdf",
            fechaShort: "01/12/2026",
            origen: "Externo",
            comentario: "",
            sizeLabel: "180 KB",
            restricted: true,
            isPdf: true,
          },
        ],
      }),
    });

    modal.open(att);

    // Previsión badge + 1-click phone button
    const prevBadge = modalEl.querySelector('[data-ps-prevision="1"]');
    assert.ok(prevBadge);
    assert.equal(prevBadge.textContent, "FONASA B · PRAIS");

    const phoneBtn = modalEl.querySelector('[data-ps-copy-phone="56912345678"]');
    assert.ok(phoneBtn);
    assert.equal(phoneBtn.classList.contains("phi"), true);
    phoneBtn.click();
    assert.equal(copied.length, 1);
    assert.equal(copied[0].text, "+56 9 1234 5678");

    // External attachments section
    const attachSection = modalEl.querySelector('[data-ps-section="attachments"]');
    assert.ok(attachSection);
    const attachText = collectText(attachSection);
    assert.equal(attachText.includes("Adjuntos externos (2)"), true);
    assert.equal(attachText.includes("Informe_Eco_Abdominal.pdf"), true);
    assert.equal(attachText.includes("Restringido"), true);

    const openBtn = modalEl.querySelector('[data-ps-open-attachment="501"]');
    assert.ok(openBtn, "Active attachment must render Abrir ↗ button");
    openBtn.click();
    assert.equal(openedDocs.length, 1);
    assert.equal(openedDocs[0].id, 501);

    // Restricted attachment must NOT render an open button
    assert.equal(modalEl.querySelector('[data-ps-open-attachment="502"]'), null);
    modal.close();
  } finally {
    env.restore();
  }
});

test("classifyClinicalAttachment identifies Holter ritmo/PA, Ecocardiograma, EDA, Colonoscopía and other clinical studies", () => {
  const cases = [
    ["HOLTER DE RITMO PACIENTE PRUEBA 12345678-0.pdf", "holter_ritmo", "Holter de ritmo", true],
    ["Holter_24h_control.pdf", "holter_ritmo", "Holter de ritmo", true],
    ["HOLTER DE PRESION ARTERIAL 2026.pdf", "holter_presion", "Holter de presión", true],
    ["MAPA_24H_RESULTADO.pdf", "holter_presion", "Holter de presión", true],
    ["INFORME_ECOCARDIOGRAMA_TT.pdf", "ecocardiograma", "Ecocardiograma", true],
    ["EcoTT_control.pdf", "ecocardiograma", "Ecocardiograma", true],
    ["Informe_EDA_2026.pdf", "eda", "Endoscopía alta (EDA)", true],
    ["Endoscopia_digestiva_alta.pdf", "eda", "Endoscopía alta (EDA)", true],
    ["INFORME_COLONOSCOPIA_TOTAL.pdf", "colonoscopia", "Colonoscopía", true],
    ["Ecografia_Abdominal.pdf", "ecografia", "Ecografía", true],
    ["Espirometria_basal_post_BD.pdf", "espirometria", "Espirometría", true],
    ["Test_de_esfuerzo_cardiologia.pdf", "test_esfuerzo", "Test de esfuerzo", true],
    ["Biopsia_gastrica_AP.pdf", "biopsia", "Anatomía patológica", true],
    ["Documento_varios_sin_tipo.pdf", "adjunto", "Archivo adjunto", false],
  ];
  for (const [fileName, expectedCat, expectedLabel, expectedSpecific] of cases) {
    const res = clinical.classifyClinicalAttachment({ fileName });
    assert.equal(res.category, expectedCat, `Failed category for ${fileName}`);
    assert.equal(res.label, expectedLabel, `Failed label for ${fileName}`);
    assert.equal(res.isSpecific, expectedSpecific, `Failed isSpecific for ${fileName}`);
  }
});

test("normalizeAttention parses HistorialAtencion.ArchivosAdjunto and mergeClinicalAttachments deduplicates cleanly", () => {
  const att = clinical.normalizeAttention({
    Id: 4001,
    IdCita: 4002,
    IdNodo: 5576,
    Fecha: "20261204 104700",
    NombreCompleto: "Paciente Sintetico Prueba",
    RutPaciente: "123456780",
    ArchivosAdjunto: [
      {
        NombreArchivo: "HOLTER DE RITMO PACIENTE SINTETICO 12345678-0.pdf",
        PathAzure: "990001.pdf",
      },
    ],
  });

  assert.equal(att.archivosAdjuntos.length, 1);
  assert.equal(att.archivosAdjuntos[0].studyType.category, "holter_ritmo");
  assert.equal(att.archivosAdjuntos[0].studyType.label, "Holter de ritmo");
  assert.ok(att.searchIndex.includes("holter de ritmo"));

  const patientAttachments = clinical.normalizePatientAttachments([
    {
      Id: 801,
      IdAtencion: 4001,
      IdNodo: 5576,
      IdUsuario: 99123,
      NombreArchivo: "HOLTER DE RITMO PACIENTE SINTETICO 12345678-0.pdf",
      PathAzure: "990001.pdf",
      Fecha: "20261204 104700",
      Origen: "Cardiología",
      TamanoArchivo: 512,
    },
    {
      Id: 802,
      IdAtencion: 0,
      IdNodo: 5576,
      IdUsuario: 99123,
      NombreArchivo: "Informe_EDA_2026.pdf",
      PathAzure: "990002.pdf",
      Fecha: "20261110 090000",
      Origen: "Gastroenterología",
      TamanoArchivo: 320,
    },
  ]);

  const merged = clinical.mergeClinicalAttachments(att, patientAttachments);
  assert.equal(merged.all.length, 2, "Duplicate pathAzure must be merged into 1 record");
  assert.equal(merged.encounter.length, 1);
  assert.equal(merged.encounter[0].id, 801, "Richer GestorDocumento metadata should enrich encounter attachment");
  assert.equal(merged.encounter[0].studyType.category, "holter_ritmo");
  assert.equal(merged.other.length, 1);
  assert.equal(merged.other[0].studyType.category, "eda");
});
