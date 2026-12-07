import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { createContentBridge } = require("../content.js");

function makeSessionStorage(loggedIn = true) {
  const payload = loggedIn
    ? JSON.stringify({
        accessToken: "secret-jwt-token-must-never-leak",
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

test("content bridge sanitizes session and never exposes accessToken", async () => {
  const loggedOut = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(false),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    getHref: () => "https://clinicohangaroa.eloisa.cl/main",
  });

  const outRes = await loggedOut.handleAction({ action: "GET_SESSION" });
  assert.equal(outRes.ok, true);
  assert.equal(outRes.session.loggedIn, false);

  const authRes = await loggedOut.handleAction({ action: "FETCH_MY_ATTENTIONS" });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.code, "NOT_LOGGED_IN");

  const loggedIn = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    getHref: () => "https://clinicohangaroa.eloisa.cl/main",
  });

  const inRes = await loggedIn.handleAction({ action: "GET_SESSION" });
  assert.equal(inRes.ok, true);
  assert.equal(inRes.session.loggedIn, true);
  assert.equal(inRes.session.nodeId, 5576);
  assert.equal(inRes.session.fnpId, 100001);
  assert.equal("accessToken" in inRes.session, false);
});

test("FETCH_MY_ATTENTIONS chunks >100-day ranges into <=90-day slices and deduplicates", async () => {
  const calls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, from: body.FechaInicio, to: body.FechaTermino });
      // Return overlapping item Id: 500 across chunks to verify dedupe
      return makeJsonResponse(200, [
        { Id: 500, Fecha: "20261110 100000" },
        { Id: 500 + calls.length, Fecha: "20261001 100000" },
      ]);
    },
  });

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20260606 000000",
    toDate: "20261203 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(res.chunked, true);
  assert.equal(calls.length, 3);
  // 1 shared Id (500) + 3 unique chunk Ids = 4 total
  assert.equal(res.attentions.length, 4);
});

test("FETCH_MY_ATTENTIONS falls back to lightweight mode and surfaces 401 as SESSION_EXPIRED", async () => {
  let attempt = 0;
  const fallbackBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      if (String(url).includes("ListaPacientesCitados")) {
        return makeJsonResponse(200, []);
      }
      attempt += 1;
      const body = JSON.parse(init.body);
      if (body.TraerAnamnesis === true) {
        return makeJsonResponse(500, { Message: "Internal error" });
      }
      return makeJsonResponse(200, [{ Id: 701, Fecha: "20261203 110000" }]);
    },
  });

  const fbRes = await fallbackBridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261115 000000",
    toDate: "20261203 235959",
  });
  assert.equal(fbRes.ok, true);
  assert.equal(fbRes.lightweight, true);
  assert.equal(fbRes.attentions.length, 1);
  assert.equal(attempt, 2);

  const expiredBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async () => makeJsonResponse(401, { Message: "Unauthorized" }),
  });

  const expRes = await expiredBridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261115 000000",
    toDate: "20261203 235959",
  });
  assert.equal(expRes.ok, false);
  assert.equal(expRes.code, "SESSION_EXPIRED");
});

test("FETCH_PATIENT_HISTORY auto-chunks when Rayen rejects >100 days with HTTP 400", async () => {
  const calls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ from: body.FechaInicio, to: body.FechaTermino });
      if (calls.length === 1) {
        return makeJsonResponse(400, { Message: "Rango de fechas supera los 100 días." });
      }
      return makeJsonResponse(200, [{ Id: 800 + calls.length }]);
    },
  });

  const res = await bridge.handleAction({
    action: "FETCH_PATIENT_HISTORY",
    idUsuario: 99901,
    fromDate: "20260606 000000",
    toDate: "20261203 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(calls.length, 4); // 1 rejected full call + 3 chunk calls
  assert.equal(res.attentions.length, 3);
});

test("BATCH_RESOLVE_USER_IDS resolves IdUsuario and EstadoAtencion via IdsCita", async () => {
  let requestedUrl = "";
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      requestedUrl = url;
      return makeJsonResponse(200, [
        { Id: 10, IdCita: 100, IdUsuarioAps: 5001, Estado: 1 },
        { Id: 11, IdCita: 101, IdUsuarioAps: 5002, Estado: 2 },
      ]);
    },
  });

  const res = await bridge.handleAction({
    action: "BATCH_RESOLVE_USER_IDS",
    items: [
      { attentionId: 10, idCita: 100 },
      { attentionId: 11, idCita: 101 },
    ],
  });

  assert.equal(res.ok, true);
  assert.ok(requestedUrl.includes("FichaClinica/Atencion/?paramsFiltro=IdsCita=100%2C101"));
  assert.equal(res.byAttentionId[10], 5001);
  assert.equal(res.byCitaId[101], 5002);
  assert.equal(res.estadoByAttentionId[10], 1);
  assert.equal(res.estadoByCitaId[101], 2);
});

test("FETCH_ATTENTION_DETAIL runs detail and ±1 day full hydration in parallel", async () => {
  const urls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      urls.push(url);
      if (url.includes("HistorialAtencionDetalle")) {
        return makeJsonResponse(200, { Indicaciones: [{ Descripcion: "Control PA" }] });
      }
      if (url.includes("HistorialAtencion")) {
        const body = JSON.parse(init.body);
        assert.equal(body.IdUsuario, 777);
        assert.equal(body.FechaInicio, "20261202 000000");
        assert.equal(body.FechaTermino, "20261204 235959");
        return makeJsonResponse(200, [
          { Id: 901, Recetas: [{ Id: 40001, TipoReceta: "Crónica" }] },
        ]);
      }
      return makeJsonResponse(404, {});
    },
  });

  const res = await bridge.handleAction({
    action: "FETCH_ATTENTION_DETAIL",
    attentionId: 901,
    idCita: 801,
    idUsuario: 777,
    fechaRaw: "20261203 144300",
    skipFullHydrate: false,
  });

  assert.equal(res.ok, true);
  assert.equal(urls.length, 2);
  assert.equal(res.detail.Indicaciones.length, 1);
  assert.equal(res.fullAttention.Recetas[0].Id, 40001);
});

test("FETCH_DOCUMENT_PDF builds exact ReportePDF URL and handles JSON or empty errors", async () => {
  let pdfUrl = "";
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      pdfUrl = url;
      if (url.includes("IdReceta=999")) {
        return {
          ok: true,
          status: 200,
          headers: new Map([["content-type", "application/json"]]),
          json: async () => ({ Message: "Receta no encontrada" }),
        };
      }
      if (url.includes("IdReceta=998")) {
        return {
          ok: true,
          status: 200,
          headers: new Map([["content-type", "application/pdf"]]),
          arrayBuffer: async () => new Uint8Array([]).buffer,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([["content-type", "application/pdf"]]),
        arrayBuffer: async () => pdfBytes.buffer,
      };
    },
  });

  const okRes = await bridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 301, attId: 901, esExterna: false, fileName: "rx.pdf" },
  });
  assert.equal(okRes.ok, true);
  assert.ok(
    pdfUrl.endsWith(
      "/reporte/ReportePDF/Nombre=RecetaEmitida;IdNodo=5576;IdAtencion=901;IdReceta=301;IdFuncionarioPrestador=100001;EsExterna=2"
    )
  );
  assert.equal(okRes.size, 5);
  assert.equal(Buffer.from(okRes.base64, "base64").toString("ascii"), "%PDF-");

  const jsonErr = await bridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 999, attId: 901, esExterna: false },
  });
  assert.equal(jsonErr.ok, false);
  assert.equal(jsonErr.code, "PDF_ERROR");

  const emptyErr = await bridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 998, attId: 901, esExterna: false },
  });
  assert.equal(emptyErr.ok, false);
  assert.equal(emptyErr.code, "EMPTY_PDF");
});

test("rayenFetch auto-recovers from HTTP 412/401 via Eloísa refreshToken without exposing tokens", async () => {
  const storeMap = new Map([
    [
      "userSession",
      JSON.stringify({
        accessToken: "expired-jwt",
        refreshToken: "valid-refresh-tok",
        nombre: "Profesional",
        apellidoPaterno: "Prueba",
        nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Hanga Roa" }),
        funcionarioPrestador: JSON.stringify({ id: 100001 }),
      }),
    ],
  ]);
  const storage = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, v),
  };

  const calls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage,
    sessionStore: null,
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      if (String(url).includes("ListaPacientesCitados")) {
        return { ok: true, status: 200, text: async () => "[]" };
      }
      calls.push({ url, auth: init?.headers?.Authorization || "", body: init?.body || "" });
      if (url.endsWith("/API/tokenAcceso")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              access_token: "fresh-jwt-2",
              refresh_token: "fresh-refresh-2",
              expires_in: 1800,
            }),
        };
      }
      if (init?.headers?.Authorization === "Bearer expired-jwt") {
        return { ok: false, status: 412, statusText: "Precondition Failed", text: async () => "" };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ Id: 77, Fecha: "20261204 100000" }]),
      };
    },
  });

  // sanitizeSession must NEVER expose accessToken or refreshToken
  const sessRes = await bridge.handleAction({ action: "GET_SESSION" });
  assert.equal(sessRes.session.loggedIn, true);
  assert.equal("accessToken" in sessRes.session, false);
  assert.equal("refreshToken" in sessRes.session, false);

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261201 000000",
    toDate: "20261204 235959",
  });

  assert.equal(res.ok, true);
  assert.equal(res.attentions.length, 1);
  assert.equal(res.attentions[0].Id, 77);
  // First call failed with 412 -> tokenAcceso refresh -> retried with fresh-jwt-2
  assert.equal(calls.length, 3);
  assert.ok(calls[1].url.endsWith("/API/tokenAcceso"));
  assert.equal(calls[2].auth, "Bearer fresh-jwt-2");

  // Updated userSession persisted back to storage preserving funcionarioPrestador & nodo
  const saved = JSON.parse(storeMap.get("userSession"));
  assert.equal(saved.accessToken, "fresh-jwt-2");
  assert.equal(saved.refreshToken, "fresh-refresh-2");
  assert.equal(JSON.parse(saved.funcionarioPrestador).id, 100001);
});

test("rayenFetch treats HTTP 410 as revoked SESSION_EXPIRED without attempting refresh", async () => {
  let refreshCalled = false;
  const storeMap = new Map([
    [
      "userSession",
      JSON.stringify({
        accessToken: "revoked-jwt",
        refreshToken: "should-not-use",
        nodo: JSON.stringify({ id: 5576 }),
        funcionarioPrestador: JSON.stringify({ id: 100001 }),
      }),
    ],
  ]);
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: { getItem: (k) => storeMap.get(k) ?? null, setItem: (k, v) => storeMap.set(k, v) },
    sessionStore: null,
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      if (url.includes("token")) {
        refreshCalled = true;
      }
      return { ok: false, status: 410, statusText: "Gone", text: async () => "" };
    },
  });

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261201 000000",
    toDate: "20261204 235959",
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, "SESSION_EXPIRED");
  assert.equal(refreshCalled, false);
});

test("rayenFetch retries once on transient 502/503/network errors for safe reads, never for 404 or PUT writes", async () => {
  // 1. Direct GET transient 503 -> retries once and succeeds
  let getCalls = 0;
  const retryGetBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      getCalls += 1;
      if (getCalls === 1) return makeJsonResponse(503, { Message: "Service Unavailable" });
      return makeJsonResponse(200, {
        connection: "https://storage.example.blob.core.windows.net/docs/99",
        sas: "sv=2024-01-01&sig=ok",
      });
    },
  });
  const r1 = await retryGetBridge.handleAction({
    action: "RESOLVE_ATTACHMENT_URL",
    patientId: 99,
    nodeId: 5576,
    pathAzure: "docs/a.pdf",
  });
  assert.equal(r1.ok, true);
  assert.equal(getCalls, 2);

  // 2. Read-only POST (HistorialAtencionDetalle) transient network error -> retries once and succeeds
  let netCalls = 0;
  const retryNetBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      netCalls += 1;
      if (netCalls === 1) throw new TypeError("Failed to fetch");
      return makeJsonResponse(200, { IdAtencion: 778 });
    },
  });
  const r2 = await retryNetBridge.handleAction({
    action: "FETCH_ATTENTION_DETAIL",
    attentionId: 778,
    idCita: 1778,
    idUsuario: 99,
    skipFullHydrate: true,
  });
  assert.equal(r2.ok, true);
  assert.equal(netCalls, 2);

  // 3. POST HistorialAtencion (retrySafe read) transient 502 -> retries once and succeeds
  let histCalls = 0;
  const retryHistBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      if (String(url).includes("ListaPacientesCitados")) return makeJsonResponse(200, []);
      histCalls += 1;
      if (histCalls === 1) return makeJsonResponse(502, { Message: "Bad Gateway" });
      return makeJsonResponse(200, [{ Id: 801, Fecha: "20261203 100000" }]);
    },
  });
  const r3 = await retryHistBridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261201 000000",
    toDate: "20261204 235959",
  });
  assert.equal(r3.ok, true);
  assert.equal(histCalls, 2);

  // 4. GET HTTP 404 must NOT retry
  let notFoundCalls = 0;
  const notFoundBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      notFoundCalls += 1;
      return makeJsonResponse(404, { Message: "Not Found" });
    },
  });
  const r4 = await notFoundBridge.handleAction({
    action: "FETCH_ATTENTION_DETAIL",
    attentionId: 779,
    idCita: 1779,
    idUsuario: 99,
    skipFullHydrate: true,
  });
  assert.equal(r4.ok, false);
  assert.equal(notFoundCalls, 1);

  // 5. PUT SAVE_ANAMNESIS must NEVER retry on 503 (strict write idempotency safety)
  let putCalls = 0;
  const writeBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async (_url, init) => {
      if (init?.method === "PUT") {
        putCalls += 1;
        return makeJsonResponse(503, { Message: "Unavailable" });
      }
      return makeJsonResponse(200, [
        {
          Id: 9001,
          IdAtencion: 9001,
          IdCita: 19001,
          IdUsuarioAps: 500,
          IdFuncionarioPrestador: 100001,
          IdNodo: 5576,
          Estado: 1,
          TimeStamp: "ts-1",
          Anamnesis: { MotivoConsulta: "Control", HistoriaEnfermedad: "Previo" },
        },
      ]);
    },
  });
  const fetched = await writeBridge.handleAction({
    action: "FETCH_OPEN_ATTENTION_FOR_EDIT",
    idCita: 19001,
    attentionId: 9001,
  });
  assert.equal(fetched.ok, true);
  const r5 = await writeBridge.handleAction({
    action: "SAVE_ANAMNESIS",
    record: fetched.record,
    motivoConsulta: "Control",
    historiaEnfermedad: "Actualizado",
  });
  assert.equal(r5.ok, false);
  assert.equal(putCalls, 1);
});

test("content bridge fetchReportPdf retries once on transient 503/network blips and never retries 404", async () => {
  const makePdfResponse = () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { get: (h) => (String(h).toLowerCase() === "content-type" ? "application/pdf" : "") },
    arrayBuffer: async () => Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 52]).buffer,
  });

  // 1. 503 on first PDF fetch retries once and succeeds
  let pdf503Calls = 0;
  const pdf503Bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      pdf503Calls += 1;
      if (pdf503Calls === 1) return makeJsonResponse(503, { Message: "Gateway busy" });
      return makePdfResponse();
    },
  });
  const p1 = await pdf503Bridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 901, attId: 100, fileName: "Receta_901.pdf" },
  });
  assert.equal(p1.ok, true);
  assert.equal(pdf503Calls, 2);

  // 2. Network drop on first PDF fetch retries once and succeeds
  let pdfNetCalls = 0;
  const pdfNetBridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      pdfNetCalls += 1;
      if (pdfNetCalls === 1) throw new TypeError("Failed to fetch");
      return makePdfResponse();
    },
  });
  const p2 = await pdfNetBridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 902, attId: 101, fileName: "Receta_902.pdf" },
  });
  assert.equal(p2.ok, true);
  assert.equal(pdfNetCalls, 2);

  // 3. 404 PDF error must NOT retry
  let pdf404Calls = 0;
  const pdf404Bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async () => {
      pdf404Calls += 1;
      return makeJsonResponse(404, { Message: "Not Found" });
    },
  });
  const p3 = await pdf404Bridge.handleAction({
    action: "FETCH_DOCUMENT_PDF",
    doc: { kind: "receta", id: 903, attId: 102, fileName: "Receta_903.pdf" },
  });
  assert.equal(p3.ok, false);
  assert.equal(pdf404Calls, 1);
});

test("fetchReportPdf shares the transport: 412 recovers with the refreshed token, 410 does not refresh", async () => {
  const pdfBytes = Uint8Array.from([37, 80, 68, 70, 45]); // "%PDF-"
  const makeStorage = () => {
    const storeMap = new Map([
      [
        "userSession",
        JSON.stringify({
          accessToken: "expired-jwt",
          refreshToken: "valid-refresh-tok",
          nombre: "Profesional",
          apellidoPaterno: "Prueba",
          nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
          funcionarioPrestador: JSON.stringify({ id: 100001 }),
        }),
      ],
    ]);
    return { getItem: (k) => storeMap.get(k) ?? null, setItem: (k, v) => storeMap.set(k, v) };
  };
  const doc = { kind: "receta", id: 301, attId: 901, esExterna: false, fileName: "rx.pdf" };

  const calls = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeStorage(),
    sessionStore: null,
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), auth: init?.headers?.Authorization || "", accept: init?.headers?.Accept || "" });
      if (String(url).endsWith("/API/tokenAcceso")) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ access_token: "fresh-jwt", refresh_token: "fresh-refresh", expires_in: 1800 }),
        };
      }
      if (init?.headers?.Authorization === "Bearer expired-jwt") {
        return { ok: false, status: 412, statusText: "Precondition Failed", text: async () => "" };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([["content-type", "application/pdf"]]),
        arrayBuffer: async () => pdfBytes.buffer,
      };
    },
  });
  const res = await bridge.handleAction({ action: "FETCH_DOCUMENT_PDF", doc });
  assert.equal(res.ok, true);
  assert.equal(res.size, 5);
  assert.equal(calls.length, 3);
  assert.ok(calls[1].url.endsWith("/API/tokenAcceso"));
  assert.equal(calls[2].auth, "Bearer fresh-jwt");
  assert.ok(calls[2].url.includes("/reporte/ReportePDF/"));
  assert.match(calls[2].accept, /application\/pdf/);

  let refreshCalled = false;
  const revoked = createContentBridge({
    contracts: Contracts,
    storage: makeStorage(),
    sessionStore: null,
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/API/tokenAcceso")) refreshCalled = true;
      return { ok: false, status: 410, statusText: "Gone", text: async () => "" };
    },
  });
  const gone = await revoked.handleAction({ action: "FETCH_DOCUMENT_PDF", doc });
  assert.equal(gone.ok, false);
  assert.equal(gone.code, "SESSION_EXPIRED");
  assert.match(gone.error, /obtener el PDF/);
  assert.equal(refreshCalled, false);
});

test("fetchSilentRayenGet delegates to rayenFetch (retries 503 and stays fail-soft on hard error)", async () => {
  let citasCalls = 0;
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(true),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    retryDelayMs: 0,
    fetchImpl: async (url) => {
      if (String(url).includes("ListaPacientesCitados")) {
        citasCalls += 1;
        if (citasCalls === 1) return makeJsonResponse(503, { Message: "Temp gateway" });
        return makeJsonResponse(200, [
          {
            IdCita: 8801,
            FechaHora: "20261205 090000",
            EstadoCita: 3,
            IdUsuarioAps: 4201,
            NombreCompleto: "Paciente Agenda Prueba",
          },
        ]);
      }
      return makeJsonResponse(200, []);
    },
  });

  const res = await bridge.handleAction({
    action: "FETCH_MY_ATTENTIONS",
    fromDate: "20261205 000000",
    toDate: "20261205 235959",
  });
  assert.equal(res.ok, true);
  assert.equal(citasCalls, 2);
  assert.equal(res.appointments.length, 1);
  assert.equal(res.appointments[0].IdCita, 8801);
});
