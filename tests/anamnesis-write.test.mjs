import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDetailView } from "../ui/detail-view.js";
import { createAiAssistantModal } from "../ui/ai-assistant-modal.js";
import { createAnamnesisEditorModal } from "../ui/anamnesis-editor-modal.js";
import { createFakeElement, installFakeDom, collectText } from "./helpers/fake-dom.mjs";

const require = createRequire(import.meta.url);
const Contracts = require("../lib/rayen-contracts.js");
const { LruCache, RequestGate } = require("../lib/lru.js");
const { createContentBridge } = require("../content.js");

function makeSessionStorage(fnpId = 100001) {
  const payload = JSON.stringify({
    accessToken: "test-jwt-token",
    nombre: "Profesional",
    apellidoPaterno: "Prueba",
    nodo: JSON.stringify({ id: 5576, razonSocial: "Hospital Prueba" }),
    funcionarioPrestador: JSON.stringify({
      id: fnpId,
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

function makeRawOpenAtencion(overrides = {}) {
  return {
    Id: 500123,
    IdAtencion: 0,
    IdCita: 700456,
    IdUsuarioAps: 9001,
    IdFuncionarioPrestador: 100001,
    IdFuncionarioRegistrador: 0,
    IdInstrumento: 37,
    IdNodo: 5576,
    IdInstitucionPrevisional: 2,
    IdSector: 12,
    Estado: 1,
    FechaYHoraInicio: "20261204 103000",
    FechaYHoraTermino: "20261204 103100",
    EdadUsuarioAps: 54020000,
    EdadGestacional: 0,
    EvaluacionMedicoLegal: 0,
    LactanciaMaterna: false,
    Etapa: 0,
    EsEspontanea: false,
    EsOdontologica: false,
    TimeStamp: "AAAAAA12345=",
    Anamnesis: {
      Id: 8801,
      IdAtencion: 500123,
      MotivoConsulta: "Control crónico",
      HistoriaEnfermedad: "Paciente estable en tratamiento.",
    },
    ...overrides,
  };
}

test("canEditAttentionAnamnesis enforces own-open invariant and draft helpers clean Markdown", () => {
  const session = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Prueba" };
  const ownOpen = clinical.normalizeAttention({
    Id: 500123,
    IdCita: 700456,
    Fecha: "20261204 103000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba",
    EstadoAtencion: 1,
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
  });
  const ownClosed = clinical.normalizeAttention({
    Id: 500124,
    IdCita: 700457,
    Fecha: "20261204 093000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba",
    EstadoAtencion: 2,
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
  });
  const otherOpen = clinical.normalizeAttention({
    Id: 500125,
    IdCita: 700458,
    Fecha: "20261204 093000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba",
    EstadoAtencion: 1,
    FuncionariosPrestadores: [{ Id: 200002, NombreCompleto: "Otro Profesional" }],
  });
  const ownInitiatedScheduled = {
    ...ownOpen,
    id: -12345,
    isScheduledOnly: true,
    appointmentStatus: "iniciado",
  };
  const ownAgendadoScheduled = {
    ...ownOpen,
    id: -12346,
    isScheduledOnly: true,
    appointmentStatus: "agendado",
  };

  assert.equal(clinical.canEditAttentionAnamnesis(ownOpen, session), true);
  assert.equal(clinical.canEditAttentionAnamnesis(ownInitiatedScheduled, session), true);
  assert.equal(clinical.canEditAttentionAnamnesis(ownClosed, session), false);
  assert.equal(clinical.canEditAttentionAnamnesis(otherOpen, session), false);
  assert.equal(clinical.canEditAttentionAnamnesis(ownAgendadoScheduled, session), false);
  assert.equal(clinical.canEditAttentionAnamnesis(ownOpen, { loggedIn: false }), false);

  const clean = clinical.stripMarkdownForClinicalNote(
    "### Evolución clínica\n- **PA:** 128/76 mmHg\n* Sin disnea ni edema."
  );
  assert.equal(clean, "Evolución clínica:\n- PA: 128/76 mmHg\n- Sin disnea ni edema.");
  assert.equal(
    clinical.mergeDraftIntoAnamnesis("Texto previo.", "**Nuevo plan**", "append"),
    "Texto previo.\n\nNuevo plan"
  );
  assert.equal(
    clinical.mergeDraftIntoAnamnesis("Texto previo.", "**Nuevo plan**", "replace"),
    "Nuevo plan"
  );
});

test("extractEditableOpenAttention and buildSaveAnamnesisPayload match exact Rayen PUT contract", () => {
  const session = { fnpId: 100001, nodeId: 5576 };
  const extracted = clinical.extractEditableOpenAttention([makeRawOpenAtencion()], session);
  assert.equal(extracted.ok, true);
  assert.equal(extracted.record.id, 500123);
  assert.equal(extracted.record.timeStamp, "AAAAAA12345=");
  assert.equal(extracted.record.edadUsuarioAps, "54020000");

  const payloadArr = clinical.buildSaveAnamnesisPayload(extracted.record, {
    motivoConsulta: "  Control HTA  ",
    historiaEnfermedad: "  Buena adherencia a losartán.  ",
    fnpId: 100001,
    now: new Date(2026, 11, 4, 15, 20, 5),
  });
  assert.ok(Array.isArray(payloadArr) && payloadArr.length === 1);
  const body = payloadArr[0];
  assert.equal(body.Id, 500123);
  assert.equal(body.IdAtencion, 500123);
  assert.equal(body.IdFuncionarioPrestador, 100001);
  assert.equal(body.IdFuncionarioRegistrador, 100001);
  assert.equal(body.EdadUsuarioAps, "54020000");
  assert.equal(body.FechaYHoraTermino, "20261204 152005");
  assert.equal(body.EsNuevo, false);
  assert.equal(body.EsModificado, true);
  assert.equal(body.TimeStamp, "AAAAAA12345=");
  assert.deepEqual(body.Anamnesis, {
    MotivoConsulta: "Control HTA",
    HistoriaEnfermedad: "Buena adherencia a losartán.",
  });

  // Closed, foreign clinician, and missing TimeStamp must fail closed
  const closed = clinical.extractEditableOpenAttention([makeRawOpenAtencion({ Estado: 2 })], session);
  assert.equal(closed.ok, false);
  assert.equal(closed.code, Contracts.ERROR_CODES.ATTENTION_NOT_OPEN);

  const foreign = clinical.extractEditableOpenAttention(
    [makeRawOpenAtencion({ IdFuncionarioPrestador: 999999 })],
    session
  );
  assert.equal(foreign.ok, false);
  assert.equal(foreign.code, Contracts.ERROR_CODES.NOT_OWN_ATTENTION);

  const noTs = clinical.extractEditableOpenAttention([makeRawOpenAtencion({ TimeStamp: "" })], session);
  assert.equal(noTs.ok, false);
  assert.equal(noTs.code, Contracts.ERROR_CODES.WRITE_CONFLICT);
});

test("content bridge FETCH_OPEN_ATTENTION_FOR_EDIT & SAVE_ANAMNESIS enforce single-flight, headers, and 409 conflicts", async () => {
  const requests = [];
  let releasePut = null;

  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(100001),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
      if (String(url).includes("IdCita=700456")) {
        return makeJsonResponse(200, [makeRawOpenAtencion()]);
      }
      if (init.method === "PUT" && String(url).endsWith("/FichaClinica/Anamnesis/500123")) {
        const parsed = JSON.parse(init.body)[0];
        if (parsed.TimeStamp === "STALE_TS") {
          return makeJsonResponse(409, { Message: "Conflicto de concurrencia TimeStamp" });
        }
        if (releasePut) {
          await new Promise((r) => {
            const done = releasePut;
            releasePut = null;
            done(r);
          });
        }
        return makeJsonResponse(200, [
          makeRawOpenAtencion({
            TimeStamp: "BBBBBB99999=",
            Anamnesis: {
              Id: 8801,
              IdAtencion: 500123,
              MotivoConsulta: parsed.Anamnesis.MotivoConsulta,
              HistoriaEnfermedad: parsed.Anamnesis.HistoriaEnfermedad,
            },
          }),
        ]);
      }
      return makeJsonResponse(200, []);
    },
  });

  // 1. Fetch open attention
  const fetched = await bridge.handleAction({
    action: Contracts.ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT,
    attentionId: 500123,
    idCita: 700456,
  });
  assert.equal(fetched.ok, true);
  assert.equal(fetched.record.timeStamp, "AAAAAA12345=");

  // 2. Concurrent PUT triggers single-flight lock (WRITE_IN_FLIGHT)
  let resumeFirstPut = null;
  releasePut = (resolveFn) => {
    resumeFirstPut = resolveFn;
  };
  const firstSaveP = bridge.handleAction({
    action: Contracts.ACTIONS.SAVE_ANAMNESIS,
    record: fetched.record,
    motivoConsulta: "Control actualizado",
    historiaEnfermedad: "Evolución favorable.",
  });
  await new Promise((r) => setTimeout(r, 10));
  const dupSave = await bridge.handleAction({
    action: Contracts.ACTIONS.SAVE_ANAMNESIS,
    record: fetched.record,
    motivoConsulta: "Duplicado",
    historiaEnfermedad: "No debe enviarse",
  });
  assert.equal(dupSave.ok, false);
  assert.equal(dupSave.code, Contracts.ERROR_CODES.WRITE_IN_FLIGHT);

  resumeFirstPut();
  const saved = await firstSaveP;
  assert.equal(saved.ok, true);
  assert.equal(saved.record.timeStamp, "BBBBBB99999=");
  assert.equal(saved.record.motivoConsulta, "Control actualizado");

  // Verify PUT used standard headers without X-Sec-Ch-Ux
  const putReq = requests.find((r) => r.method === "PUT");
  assert.ok(putReq);
  assert.equal("X-Sec-Ch-Ux" in putReq.headers, false);
  assert.equal(putReq.headers["X-Sec-Ch-Nuf"], "100001");

  // 3. HTTP 409 maps cleanly to WRITE_CONFLICT
  const conflictRes = await bridge.handleAction({
    action: Contracts.ACTIONS.SAVE_ANAMNESIS,
    record: { ...fetched.record, timeStamp: "STALE_TS" },
    motivoConsulta: "Control",
    historiaEnfermedad: "Texto con conflicto",
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.code, Contracts.ERROR_CODES.WRITE_CONFLICT);
});

test("anamnesis-editor-modal safely stages AI drafts, saves to Eloísa, updates store, and handles 409 conflict", async () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const session = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Prueba" };
    const openAtt = clinical.normalizeAttention({
      Id: 500123,
      IdCita: 700456,
      Fecha: "20261204 103000",
      RutPaciente: "111111111",
      NombreCompleto: "Paciente Prueba",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
      Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedad: "Texto existente en Eloísa." }],
    });
    store.setSession(session);
    store.state.myAttentions = [openAtt];
    store.state.detailCache.set(500123, { detail: { Indicaciones: [] }, idUsuario: 9001 });
    store.pinAttention(500123);

    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");

    const savedPayloads = [];
    let simulateConflict = false;
    const copiedTexts = [];

    const editor = createAnamnesisEditorModal({
      modalEl,
      clinical,
      copyText: async (txt) => {
        copiedTexts.push(txt);
        return true;
      },
      callBridge: async (msg) => {
        if (msg.action === clinical.ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT) {
          return {
            ok: true,
            record: clinical.extractEditableOpenAttention([makeRawOpenAtencion()], session).record,
          };
        }
        if (msg.action === clinical.ACTIONS.SAVE_ANAMNESIS) {
          savedPayloads.push(msg);
          if (simulateConflict) {
            return {
              ok: false,
              code: clinical.ERROR_CODES.WRITE_CONFLICT,
              error: "Conflicto de versión en Eloísa",
            };
          }
          return {
            ok: true,
            record: {
              ...msg.record,
              timeStamp: "NEW_TS_2=",
              motivoConsulta: msg.motivoConsulta,
              historiaEnfermedad: msg.historiaEnfermedad,
            },
          };
        }
        return { ok: false };
      },
      onSaved: ({ record, motivo, historia }) => {
        store.applySavedAnamnesis({
          attId: record.id,
          idCita: record.idCita,
          motivo,
          historia,
        });
      },
    });

    // Open with AI draft while Eloísa already has text -> must stage, NOT overwrite
    await editor.open(openAtt, session, {
      draftText: "### Plan\n- **Mantener** terapia actual.",
      draftSourceLabel: "Asistente IA (Evolución)",
    });
    assert.equal(editor.isOpen(), true);
    // Title and safety bar print the patient's identity: all three opt into privacy mode
    const titleIdentity = Array.from(modalEl.querySelectorAll(".pii")).find((n) =>
      n.parentNode?.classList?.contains("order-modal-title")
    );
    assert.ok(titleIdentity, "patient label inside the modal title is its own pii node");
    assert.ok(modalEl.querySelector(".anam-safety-title").classList.contains("pii"));
    assert.ok(modalEl.querySelector(".anam-safety-sub").classList.contains("pii"));
    const historiaEl = modalEl.querySelector('[data-anam-input="historia"]');
    assert.equal(historiaEl.value, "Paciente estable en tratamiento.");
    assert.ok(modalEl.querySelector('[data-anam-draft-banner="pending"]'));

    // Click "Agregar al final"
    modalEl.querySelector('[data-anam-action="draft-append"]').dispatch("click");
    const historiaAfterAppend = modalEl.querySelector('[data-anam-input="historia"]');
    assert.match(historiaAfterAppend.value, /Paciente estable en tratamiento\./);
    assert.match(historiaAfterAppend.value, /Plan:\n- Mantener terapia actual\./);

    // Save -> calls SAVE_ANAMNESIS, updates live TimeStamp, syncs store, clears stale detailCache
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(savedPayloads.length, 1);
    assert.equal(editor.getLiveRecord().timeStamp, "NEW_TS_2=");
    assert.equal(store.state.detailCache.has(500123), false);
    assert.match(store.findAttentionById(500123).anamnesis[0].historia, /Mantener terapia actual/);
    assert.ok(modalEl.querySelector('[data-anam-status="saved"]'));

    // Simulate 409 conflict on second save -> shows copy-unsaved & reload actions
    simulateConflict = true;
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-anam-error="conflict"]'));
    modalEl.querySelector('[data-anam-action="copy-unsaved"]').dispatch("click");
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0], /Mantener terapia actual/);

    editor.close();
    assert.equal(editor.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("detail-view and ai-assistant-modal expose Edit Anamnesis & AI-to-Anamnesis bridge only on own open encounters", async () => {
  const env = installFakeDom();
  try {
    const store = createStore({ LruCache, RequestGate, clinical });
    const session = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Prueba" };
    const ownOpen = clinical.normalizeAttention({
      Id: 500123,
      IdCita: 700456,
      Fecha: "20261204 103000",
      RutPaciente: "111111111",
      NombreCompleto: "Elena Morales Tapia",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
      Anamnesis: [{ MotivoConsulta: "Control", HistoriaEnfermedad: "Estable." }],
    });
    store.setSession(session);
    store.state.myAttentions = [ownOpen];
    store.pinAttention(ownOpen.id);

    const dom = {
      detailEmpty: createFakeElement("div"),
      detailContentWrap: createFakeElement("div"),
      detailBody: createFakeElement("article"),
    };
    const actionsTriggered = [];
    const detail = createDetailView({
      dom,
      store,
      clinical,
      callbacks: {
        onCopy: () => {},
        onOpenHistory: () => {},
        onPrintOption: () => {},
        onClinicalAction: (att, act) => actionsTriggered.push({ id: att.id, act }),
        onOpenDoc: () => {},
        onOpenDocGroup: () => {},
        onSelectFromTimeline: () => {},
      },
    });
    detail.render();

    // 1. Inline Edit button in Anamnesis section header
    const editBtn = dom.detailBody.querySelector('[data-detail-action="edit-anamnesis"]');
    assert.ok(editBtn, "Expected inline Edit Anamnesis button on own open encounter");
    editBtn.dispatch("click");
    assert.deepEqual(actionsTriggered, [{ id: 500123, act: "edit-anamnesis" }]);

    // 2. Actions dropdown prioritizes edit-anamnesis as the first item on own open encounters.
    const items = dom.detailBody.querySelectorAll(".actions-menu-item");
    assert.equal(Array.from(items)[0].dataset.clinicalAction, "edit-anamnesis");

    // 3. AI Assistant modal shows "Llevar a Anamnesis" button after response and forwards draft
    const aiModalEl = createFakeElement("div");
    aiModalEl.classList.add("hidden");
    const forwarded = [];
    const aiModal = createAiAssistantModal({
      modalEl: aiModalEl,
      clinical,
      loadSessionValue: async () => ({ anthropic: "sk-ant-test-key" }),
      callAiCompletion: async () => ({
        ok: true,
        text: "Evolución clínica de prueba lista para revisar.",
        model: "claude-sonnet",
        usage: { inputTokens: 100, outputTokens: 40 },
        latencyMs: 500,
      }),
      testAiConnection: async () => ({ ok: true }),
      onSendToAnamnesisEditor: (att, draft, label) => forwarded.push({ id: att.id, draft, label }),
    });

    await aiModal.open(ownOpen, session);
    aiModalEl.querySelector('[data-ai-action="run"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 20));

    const sendBtn = aiModalEl.querySelector('[data-ai-action="send-to-anamnesis"]');
    assert.ok(sendBtn, "Expected 'Llevar a Anamnesis' button in AI response header");
    assert.match(collectText(sendBtn), /Llevar a Anamnesis/);
    sendBtn.dispatch("click");
    assert.equal(aiModal.isOpen(), false);
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].id, 500123);
    assert.equal(forwarded[0].draft, "Evolución clínica de prueba lista para revisar.");

    detail.destroy();
  } finally {
    env.restore();
  }
});

test("SAVE_ANAMNESIS rejects malformed records instead of assuming an open, own attention", async () => {
  const requests = [];
  const bridge = createContentBridge({
    contracts: Contracts,
    storage: makeSessionStorage(100001),
    doc: null,
    origin: "https://clinicohangaroa.eloisa.cl",
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), method: init.method });
      return makeJsonResponse(200, {});
    },
  });

  const extracted = clinical.extractEditableOpenAttention([makeRawOpenAtencion()], {
    fnpId: 100001,
    nodeId: 5576,
  });
  assert.equal(extracted.ok, true);
  const save = (record) =>
    bridge.handleAction({
      action: "SAVE_ANAMNESIS",
      record,
      motivoConsulta: "Control",
      historiaEnfermedad: "Paciente sintetico estable.",
    });

  const { estado: _estado, ...withoutEstado } = extracted.record;
  const noEstado = await save(withoutEstado);
  assert.equal(noEstado.ok, false);
  assert.equal(noEstado.code, Contracts.ERROR_CODES.ATTENTION_NOT_OPEN);

  const { idFuncionarioPrestador: _prestador, ...withoutPrestador } = extracted.record;
  const noPrestador = await save(withoutPrestador);
  assert.equal(noPrestador.ok, false);
  assert.equal(noPrestador.code, Contracts.ERROR_CODES.NOT_OWN_ATTENTION);

  const foreign = await save({ ...extracted.record, idFuncionarioPrestador: 999999 });
  assert.equal(foreign.code, Contracts.ERROR_CODES.NOT_OWN_ATTENTION);

  assert.equal(
    requests.filter((r) => r.method === "PUT").length,
    0,
    "no PUT may reach Eloísa for a rejected record"
  );
});

test("anamnesis-editor-modal covers rejection, auto-applied AI draft undo, replace/dismiss, Ctrl+S, validation, and error/session branches", async () => {
  const env = installFakeDom();
  try {
    const session = { loggedIn: true, fnpId: 100001, nodeId: 5576, doctorName: "Dr. Prueba" };
    const closedAtt = clinical.normalizeAttention({
      Id: 500200,
      IdCita: 700200,
      Fecha: "20261204 103000",
      RutPaciente: "111111111",
      NombreCompleto: "Paciente Cerrado",
      EstadoAtencion: 2,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
    });
    const openAtt = clinical.normalizeAttention({
      Id: 500201,
      IdCita: 700201,
      Fecha: "20261204 103000",
      RutPaciente: "111111111",
      NombreCompleto: "Paciente Abierto",
      EstadoAtencion: 1,
      FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Dr. Prueba" }],
    });

    const modalEl = createFakeElement("div");
    modalEl.classList.add("hidden");
    const toasts = [];
    const lost = [];
    let fetchMode = "empty-historia";
    let saveMode = "ok";
    let saveCalls = 0;

    const editor = createAnamnesisEditorModal({
      modalEl,
      clinical,
      showToast: (m) => toasts.push(m),
      onSessionLost: (m) => lost.push(m),
      callBridge: async (msg) => {
        if (msg.action === clinical.ACTIONS.FETCH_OPEN_ATTENTION_FOR_EDIT) {
          if (fetchMode === "abort") return { ok: false, code: "ABORTED" };
          if (fetchMode === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Sesión expirada" };
          if (fetchMode === "error") return { ok: false, code: "API_ERROR", error: "Error de carga" };
          if (fetchMode === "throw") throw new Error("fetch boom");
          const raw = makeRawOpenAtencion();
          if (fetchMode === "empty-historia") {
            raw.Anamnesis = { MotivoConsulta: "", HistoriaEnfermedad: "" };
          }
          return {
            ok: true,
            record: clinical.extractEditableOpenAttention([raw], session).record,
          };
        }
        if (msg.action === clinical.ACTIONS.SAVE_ANAMNESIS) {
          saveCalls += 1;
          if (saveMode === "session") return { ok: false, code: "SESSION_EXPIRED", error: "Sesión expirada al guardar" };
          if (saveMode === "error") return { ok: false, code: "API_ERROR", error: "Error 500 al guardar" };
          if (saveMode === "throw") throw new Error("save boom");
          return { ok: true, record: null }; // exercises fallback liveRecord spread
        }
        return { ok: false };
      },
    });

    // 1. Closed encounter rejected before opening
    assert.equal(await editor.open(closedAtt, session), false);
    assert.equal(editor.isOpen(), false);
    assert.equal(toasts.length, 1);

    // 2. Empty Eloísa historia + AI draft -> auto-applied banner + undo restores empty + empty save validation
    await editor.open(openAtt, session, { draftText: "Borrador IA inicial" });
    assert.ok(modalEl.querySelector('[data-anam-draft-banner="applied"]'));
    assert.equal(modalEl.querySelector('[data-anam-input="historia"]').value, "Borrador IA inicial");

    modalEl.querySelector('[data-anam-action="draft-undo"]').dispatch("click");
    assert.equal(modalEl.querySelector('[data-anam-input="historia"]').value, "");

    // Empty motivo & historia blocked from saving
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    assert.equal(saveCalls, 0);
    assert.ok(modalEl.querySelector('[data-anam-error="generic"]'));

    // Typing into motivo & historia + Ctrl+S triggers save
    const motivoEl = modalEl.querySelector('[data-anam-input="motivo"]');
    motivoEl.value = "Control HTA";
    motivoEl.dispatch("input", { target: motivoEl });
    const histEl = modalEl.querySelector('[data-anam-input="historia"]');
    histEl.value = "Evolución redactada";
    histEl.dispatch("input", { target: histEl });
    let prevented = false;
    histEl.dispatch("keydown", { ctrlKey: true, key: "s", preventDefault: () => { prevented = true; } });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(prevented, true);
    assert.equal(saveCalls, 1);

    // Save error & throw & session lost
    saveMode = "error";
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(modalEl.querySelector('[data-anam-error="generic"]'));

    saveMode = "throw";
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 15));
    assert.match(collectText(modalEl), /save boom/);

    saveMode = "session";
    modalEl.querySelector('[data-anam-action="save"]').dispatch("click");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(editor.isOpen(), false);
    assert.equal(lost.length, 1);

    // 3. Pending long AI draft (>260 chars): replace & dismiss + cancel button
    fetchMode = "existing";
    const longDraft = "Evolución clínica detallada ".repeat(14);
    await editor.open(openAtt, session, { draftText: longDraft });
    assert.ok(modalEl.querySelector('[data-anam-draft-banner="pending"]'));
    modalEl.querySelector('[data-anam-action="draft-replace"]').dispatch("click");
    assert.ok(modalEl.querySelector('[data-anam-input="historia"]').value.startsWith("Evolución clínica"));
    assert.equal(collectText(modalEl.querySelector('[data-anam-action="cancel"]')), "Descartar");

    await editor.open(openAtt, session, { draftText: "Otro borrador" });
    modalEl.querySelector('[data-anam-action="draft-dismiss"]').dispatch("click");
    assert.equal(modalEl.querySelector('[data-anam-draft-banner="pending"]'), null);
    modalEl.querySelector('[data-anam-action="cancel"]').dispatch("click");
    assert.equal(editor.isOpen(), false);

    // 4. Load failure paths: abort, generic error, throw, session lost
    fetchMode = "abort";
    await editor.open(openAtt, session);
    assert.equal(modalEl.querySelector('[data-anam-error="generic"]'), null);

    fetchMode = "error";
    await editor.open(openAtt, session);
    assert.ok(modalEl.querySelector('[data-anam-error="generic"]'));

    fetchMode = "throw";
    await editor.open(openAtt, session);
    assert.match(collectText(modalEl), /fetch boom/);

    fetchMode = "session";
    await editor.open(openAtt, session);
    assert.equal(editor.isOpen(), false);
    assert.equal(lost.length, 2);
  } finally {
    env.restore();
  }
});
