import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createFakeFirebase } from "./helpers/fake-firebase.mjs";
import { installFakeDom, createFakeElement, collectText } from "./helpers/fake-dom.mjs";
import * as clinical from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createListView } from "../ui/list-view.js";
import { createAccountSession } from "../ui/account-session.js";
import { createAccount } from "../ui/account.js";
import { createPreconsultDrafts, PRECONSULT_DRAFTS_KEY } from "../ui/preconsult-drafts.js";
import { createPreconsultGenerator } from "../ui/preconsult-generator.js";
import { createClinicalSources } from "../ui/clinical-sources.js";
import { createPreconsultModal, describeDraftSources, formatDraftStamp } from "../ui/preconsult-modal.js";
import { createPreconsultCard, describePreconsultCard } from "../ui/preconsult-card.js";
import { buildSidePanelCommands } from "../ui/command-palette.js";

const require = createRequire(import.meta.url);
const Firebase = require("../lib/firebase.js");
const { LruCache, RequestGate } = require("../lib/lru.js");

// Synthetic data only (0 PHI): invented names, fictitious RUNs, fixed clock.
const EMAIL = "medico.sintetico@example.com";
const PASSWORD = "clave-sintetica-123";
const PASSPHRASE = "frase sintetica de prueba";
const UID = "uidSintetico0001";
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date(2026, 11, 4, 10, 0, 0).getTime(); // Friday 04-12-2026 10:00
const SESSION = { loggedIn: true, fnpId: 439550, nodeId: 5576, doctorName: "Dr. Clinico Prueba" };
const SUMMARY = "Paciente con hipertensión arterial en tratamiento con losartán 50 mg cada 12 horas.";

const stamp = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}00`;
};

const rawAppointment = (id, ts, name, rut, userId) => ({
  Id: id,
  FechaHoraInicio: stamp(ts),
  NombreUsuarioAps: name,
  UsuarioAps: { Id: userId, Rut: rut },
  EstadoCita: { Id: 3, EsAgendado: true, Nombre: "Agendada" },
  TipoDeAtencion: { Nombre: "Medicina Interna CAE" },
});
const appointment = (id, ts, name = "PACIENTE SINTETICO PRUEBA", rut = "123456785", userId = 71001) =>
  clinical.normalizeScheduledAppointment(rawAppointment(id, ts, name, rut, userId), SESSION);

const rawAttention = (id, ts, extra = {}) => ({
  Id: id,
  IdUsuarioAps: 71001,
  Fecha: stamp(ts),
  NombreCompleto: "PACIENTE SINTETICO PRUEBA",
  RutPaciente: "123456785",
  FechaNacimiento: "19600110",
  IdSexo: 1,
  EstadoAtencion: 2,
  TipoDeAtencion: "Control",
  Diagnosticos: [{ Id: 1, DescripcionDiagnostico: "Hipertensión esencial" }],
  ...extra,
});

/** One simulated computer: its own storage and account, sharing the fake Firebase. */
function createMachine(server, clock) {
  const local = new Map();
  const sessionArea = new Map();
  const keys = new Map();
  const storage = {
    loadStoredValue: async (key) => structuredClone(local.get(key)),
    saveStoredValue: async (key, value) => void local.set(key, structuredClone(value)),
    removeStoredValue: async (key) => void local.delete(key),
    loadSessionValue: async (key) => structuredClone(sessionArea.get(key)),
    saveSessionValue: async (key, value) => void sessionArea.set(key, structuredClone(value)),
    removeSessionValue: async (key) => void sessionArea.delete(key),
  };
  const callFirebase = (payload) => Firebase.executeFirebaseOperation({ fetchImpl: server.fetchImpl, payload });
  const account = createAccount({
    session: createAccountSession({ callFirebase, ...storage, now: clock }),
    keyStore: {
      load: async (uid) => keys.get(uid) || null,
      save: async (uid, key) => void keys.set(uid, key),
      clear: async () => keys.clear(),
    },
    getItems: () => [],
    ...storage,
    now: clock,
  });
  const drafts = createPreconsultDrafts({ getVault: () => account.getDraftVault(), ...storage, clinical, now: clock });
  const unlock = async ({ syncDrafts = true } = {}) => {
    await account.init();
    assert.equal((await account.saveConfig(server.config)).ok, true);
    assert.equal((await account.signIn(EMAIL, PASSWORD, { remember: true })).ok, true);
    assert.equal((await account.unlock(PASSPHRASE)).ok, true);
    if (syncDrafts) await account.setSyncDrafts(true);
    assert.equal(await drafts.load(), true);
  };
  return { local, account, drafts, unlock };
}

function createWorld() {
  const server = createFakeFirebase();
  server.addUser(EMAIL, PASSWORD, UID);
  let t = T0;
  const clock = () => (t += 1000);
  return { server, clock, advance: (ms) => (t += ms), machine: () => createMachine(server, clock) };
}

test("pre-consultation rules: appointment keys, candidates, stale detection, expiry and agenda walk", () => {
  const tomorrow = appointment(7001, T0 + DAY);
  assert.deepEqual(clinical.getAppointmentKeys(tomorrow), ["c7001", "r123456785-20261205"]);
  assert.equal(clinical.getAppointmentKey({ fechaTs: T0 }), "", "a row without appointment id or RUN cannot hold a draft");

  assert.equal(clinical.isPreconsultCandidate(tomorrow, T0), true);
  assert.equal(clinical.isPreconsultCandidate(appointment(7002, T0 - DAY), T0), false, "past appointments are not prepared");
  assert.equal(clinical.isPreconsultCandidate({ ...tomorrow, appointmentStatus: "cancelado" }, T0), false);
  const openToday = clinical.normalizeAttention(rawAttention(9001, T0, { IdCita: 7003, EstadoAtencion: 1 }));
  const closedToday = clinical.normalizeAttention(rawAttention(9002, T0, { IdCita: 7004 }));
  assert.equal(clinical.isPreconsultCandidate(openToday, T0), true, "today's open attention can still be prepared");
  assert.equal(clinical.isPreconsultCandidate(closedToday, T0), false);
  assert.equal(clinical.isAttentionCompleted(closedToday), true);
  assert.equal(clinical.isAttentionCompleted(openToday), false);
  assert.equal(clinical.isAttentionCompleted(tomorrow), false);

  const history = [rawAttention(8001, T0 - 30 * DAY), rawAttention(8002, T0 - 90 * DAY)].map((raw) => clinical.normalizeAttention(raw));
  const before = clinical.buildSourceFingerprint({
    attentions: history,
    appointment: tomorrow,
    labs: { count: 2, lastTs: T0 - 40 * DAY },
    imaging: null,
    farmacos: ["Losartán 50 mg", "Metformina 850 mg"],
  });
  assert.deepEqual(before.att, { n: 2, last: history[0].fechaTs });
  assert.equal(before.img, null);
  assert.deepEqual(clinical.diffSourceFingerprint(before, before), []);

  // The appointment's own attention, started on the day, is not "new data".
  const ownAttention = clinical.normalizeAttention(rawAttention(9100, T0 + DAY, { IdCita: 7001, EstadoAtencion: 1 }));
  const sameDay = clinical.buildSourceFingerprint({
    attentions: [ownAttention, ...history],
    appointment: tomorrow,
    labs: { count: 2, lastTs: T0 - 40 * DAY },
    imaging: { count: 4, lastTs: T0 },
    farmacos: ["Metformina 850 mg", "Losartán 50 mg"],
  });
  assert.deepEqual(clinical.diffSourceFingerprint(before, sameDay), [], "an unreadable source and a reordered drug list change nothing");

  const after = clinical.buildSourceFingerprint({
    attentions: [clinical.normalizeAttention(rawAttention(8003, T0 - DAY)), ...history],
    appointment: tomorrow,
    labs: { count: 3, lastTs: T0 - DAY },
    imaging: null,
    farmacos: ["Losartán 50 mg"],
  });
  assert.deepEqual(clinical.diffSourceFingerprint(before, after), [
    "nueva atención registrada",
    "nuevo examen de laboratorio",
    "cambio en fármacos en uso",
  ]);

  const draft = clinical.createPreconsultDraft({ att: tomorrow, summary: `  ${SUMMARY}  `, pending: "Pedir HbA1c", fingerprint: before, now: T0 });
  assert.equal(draft.key, "c7001");
  assert.equal(draft.summary, SUMMARY);
  assert.equal(clinical.getPreconsultDraftState(draft), "ready");
  assert.equal(clinical.getPreconsultDraftState(null), "none");
  assert.equal(clinical.getPreconsultDraftState({ ...draft, outdated: { since: T0, reasons: ["x"] } }), "outdated");
  assert.equal(clinical.composePreconsultText(draft), `${SUMMARY}\n\nPendientes:\nPedir HbA1c`);
  assert.deepEqual(clinical.normalizePreconsultDraft(JSON.parse(JSON.stringify(draft))), draft);
  assert.equal(clinical.normalizePreconsultDraft({ ...draft, v: 99 }), null);
  assert.equal(clinical.normalizePreconsultDraft({ ...draft, appointmentTs: 0 }), null);

  // No expiry before the appointment, however far away; gone a week after its date.
  assert.equal(clinical.isPreconsultDraftExpired({ appointmentTs: T0 + 200 * DAY }, T0), false);
  assert.equal(clinical.isPreconsultDraftExpired({ appointmentTs: T0 }, T0 + clinical.PRECONSULT_SAFETY_DAYS * DAY), false);
  assert.equal(clinical.isPreconsultDraftExpired({ appointmentTs: T0 }, T0 + (clinical.PRECONSULT_SAFETY_DAYS + 1) * DAY), true);

  const first = appointment(7101, T0 + DAY, "PACIENTE SINTETICO UNO", "111111111", 71011);
  const second = appointment(7102, T0 + DAY + 1800000, "PACIENTE SINTETICO DOS", "222222222", 71012);
  const third = appointment(7103, T0 + DAY + 3600000, "PACIENTE SINTETICO TRES", "333333333", 71013);
  const otherDay = appointment(7104, T0 + 2 * DAY, "PACIENTE SINTETICO CUATRO", "444444444", 71014);
  const rows = [otherDay, third, first, second];
  assert.equal(clinical.pickNextToPrepare(rows, first, () => false), second);
  assert.equal(clinical.pickNextToPrepare(rows, second, (att) => att === third), first, "wraps to the earlier ones of the same day");
  assert.equal(clinical.pickNextToPrepare(rows, third, () => true), null);
  assert.equal(clinical.pickNextToPrepare(rows, otherDay, () => false), null, "never jumps to another day");
});

test("drafts are sealed before they are stored, sync between computers and need an unlocked account", async () => {
  const world = createWorld();
  const a = world.machine();
  const att = appointment(7001, T0 + DAY);
  const draft = clinical.createPreconsultDraft({ att, summary: SUMMARY, pending: "Pedir HbA1c", now: T0 });

  // Locked account: nothing is written anywhere.
  assert.equal(a.drafts.isAvailable(), false);
  assert.equal((await a.drafts.save(draft)).ok, false);
  assert.equal(a.local.has(PRECONSULT_DRAFTS_KEY), false);

  await a.unlock();
  a.drafts.forget();
  assert.equal((await a.drafts.save(draft)).ok, true, "saving reads the stored drafts first when needed");
  assert.equal(a.drafts.isLoaded(), true);
  assert.equal(a.drafts.stateFor(att), "ready");
  assert.equal(a.drafts.find(att).summary, SUMMARY);
  assert.equal(await a.drafts.hasPending(), true);

  const localJson = JSON.stringify(a.local.get(PRECONSULT_DRAFTS_KEY));
  for (const secret of ["hipertensión", "losartán", "HbA1c", "123456785", "c7001", "7001"]) {
    assert.equal(localJson.includes(secret), false, `local copy must not hold "${secret}" in clear`);
  }

  const pushed = await a.drafts.sync();
  assert.deepEqual([pushed.ok, pushed.pushed, pushed.pulled], [true, 1, 0]);
  assert.equal(await a.drafts.hasPending(), false);
  const draftDocs = [...world.server.docs.keys()].filter((path) => path.includes("/drafts/"));
  assert.equal(draftDocs.length, 1);
  assert.match(draftDocs[0], new RegExp(`${UID}/drafts/d[0-9a-f]{40}$`), "opaque document id");
  const dump = world.server.dump();
  for (const secret of ["hipertensión", "losartán", "HbA1c", "123456785", "SINTETICO", "c7001"]) {
    assert.equal(dump.includes(secret), false, `the account must not hold "${secret}" in clear`);
  }

  // A second computer of the same account reads it after unlocking with the passphrase.
  const b = world.machine();
  await b.unlock();
  assert.equal(b.drafts.find(att), null);
  const pulled = await b.drafts.sync();
  assert.deepEqual([pulled.ok, pulled.pushed, pulled.pulled], [true, 0, 1]);
  assert.equal(b.drafts.find(att).pending, "Pedir HbA1c");
  // The patient-and-day key finds it too (agenda rows read from the page have no appointment id).
  assert.equal(b.drafts.find({ rutRaw: "123456785", fechaTs: att.fechaTs }).summary, SUMMARY);

  // "Outdated" travels: last write wins per draft.
  assert.equal(await b.drafts.markOutdated(att, ["nueva atención registrada"]), true);
  assert.equal(b.drafts.stateFor(att), "outdated");
  await b.drafts.sync();
  await a.drafts.sync();
  assert.equal(a.drafts.stateFor(att), "outdated");
  assert.deepEqual(a.drafts.find(att).outdated.reasons, ["nueva atención registrada"]);

  // Saving again (after regenerating) clears the mark.
  const renewed = clinical.createPreconsultDraft({ att, summary: `${SUMMARY} Control en 3 meses.`, previous: a.drafts.find(att), now: world.clock() });
  assert.equal((await a.drafts.save(renewed)).ok, true);
  assert.equal(a.drafts.stateFor(att), "ready");

  // Locking the account drops the decrypted copies from memory.
  await b.account.signOut();
  b.drafts.forget();
  assert.equal(b.drafts.find(att), null);
  assert.equal(b.drafts.isLoaded(), false);
});

test("draft cloud sync is opt-in (off by default): drafts encrypt locally without touching Firebase until authorized", async () => {
  const world = createWorld();
  const a = world.machine();
  const att = appointment(7099, T0 + DAY);
  const draft = clinical.createPreconsultDraft({ att, summary: SUMMARY, pending: "Control PA", now: T0 });

  await a.unlock({ syncDrafts: false });
  assert.equal(a.account.getStatus().syncDrafts, false);
  assert.equal((await a.drafts.save(draft)).ok, true);
  assert.equal(a.drafts.find(att).summary, SUMMARY);
  assert.equal(await a.drafts.hasPending(), false, "local-only mode reports no cloud sync pending");

  const localOnlySync = await a.drafts.sync();
  assert.equal(localOnlySync.ok, true);
  assert.equal(localOnlySync.localOnly, true);
  assert.equal(localOnlySync.pushed, 0);
  assert.equal([...world.server.docs.keys()].filter((p) => p.includes("/drafts/")).length, 0, "0 drafts uploaded by default");

  // Explicit clinician opt-in enables encrypted upload
  await a.account.setSyncDrafts(true);
  assert.equal(a.account.getStatus().syncDrafts, true);
  assert.equal(await a.drafts.hasPending(), true);
  const uploaded = await a.drafts.sync();
  assert.deepEqual([uploaded.ok, uploaded.pushed], [true, 1]);
  assert.equal([...world.server.docs.keys()].filter((p) => p.includes("/drafts/")).length, 1);
});

test("draft lifecycle: deleted when the attention is completed and by the safety limit, on every computer", async () => {
  const world = createWorld();
  const a = world.machine();
  const b = world.machine();
  await a.unlock();
  await b.unlock();

  const attended = appointment(7001, T0 + DAY);
  const pendingAppointment = appointment(7002, T0 + 2 * DAY, "PACIENTE SINTETICO DOS", "222222222", 71002);
  const farAway = appointment(7003, T0 + 90 * DAY, "PACIENTE SINTETICO TRES", "333333333", 71003);
  for (const att of [attended, pendingAppointment, farAway]) {
    assert.equal((await a.drafts.save(clinical.createPreconsultDraft({ att, summary: SUMMARY, now: T0 }))).ok, true);
  }
  await a.drafts.sync();
  await b.drafts.sync();
  assert.equal(b.drafts.count(), 3);

  // An open attention for the appointment keeps the draft; the completed one removes it.
  const open = clinical.normalizeAttention(rawAttention(9100, T0 + DAY, { IdCita: 7001, EstadoAtencion: 1 }));
  assert.equal(await a.drafts.sweep({ attentions: [open] }), 0);
  assert.equal(a.drafts.find(open).summary, SUMMARY, "on the day the draft is found from the attention");
  const completed = clinical.normalizeAttention(rawAttention(9100, T0 + DAY, { IdCita: 7001, EstadoAtencion: 2 }));
  assert.equal(await a.drafts.sweep({ attentions: [completed] }), 1);
  assert.equal(a.drafts.find(attended), null);
  await a.drafts.sync();
  assert.equal([...world.server.docs.keys()].filter((path) => path.includes("/drafts/")).length, 2);
  const afterDelete = await b.drafts.sync();
  assert.equal(afterDelete.removed, 1);
  assert.equal(b.drafts.find(attended), null);

  // Another appointment of the same patient that same day is a different draft.
  const otherVisit = clinical.normalizeAttention(rawAttention(9200, T0 + 2 * DAY, { IdCita: 7999, RutPaciente: "222222222" }));
  assert.equal(a.drafts.find(otherVisit), null);
  assert.equal(await a.drafts.sweep({ attentions: [otherVisit] }), 0);
  assert.ok(a.drafts.find(pendingAppointment));

  // Safety limit: 8 days after the appointment of day +2 the draft goes, the far one stays.
  world.advance(10 * DAY + 3600000);
  assert.equal(await a.drafts.sweep(), 1);
  assert.equal(a.drafts.find(pendingAppointment), null);
  assert.equal(a.drafts.find(farAway).summary, SUMMARY, "no expiry before the appointment");
  await a.drafts.sync();
  assert.equal([...world.server.docs.keys()].filter((path) => path.includes("/drafts/")).length, 1);

  // A computer that is locked still drops its expired local copy, without the key.
  const before = Object.keys(b.local.get(PRECONSULT_DRAFTS_KEY).users[UID]).length;
  await b.account.signOut();
  assert.equal(await b.drafts.load(), false);
  const entries = Object.values(b.local.get(PRECONSULT_DRAFTS_KEY).users[UID]);
  assert.equal(before, 2);
  assert.equal(entries.filter((entry) => entry.p).length, 1, "only the future appointment's ciphertext remains");
});

function createGeneratorHarness({
  apiKey = "sk-sintetica-000",
  history = [rawAttention(8001, T0 - 30 * DAY), rawAttention(8002, T0 - 90 * DAY)],
  labOrders = null,
  exalab = null,
} = {}) {
  const bridgeCalls = [];
  const aiCalls = [];
  const generator = createPreconsultGenerator({
    clinical,
    callBridge: async (payload) => {
      bridgeCalls.push(payload);
      return { ok: true, attentions: history };
    },
    callAiCompletion: async (payload) => {
      aiCalls.push(payload);
      return { ok: true, text: `  ${SUMMARY}  `, model: "modelo-sintetico" };
    },
    aiConfig: {
      loadSavedConfig: async () => {},
      getActiveProvider: () => ({ id: "anthropic", label: "Claude (Anthropic)", shortLabel: "Claude", originPattern: "https://api.anthropic.com/*" }),
      getActiveApiKey: () => apiKey,
      getActiveModel: () => "modelo-sintetico",
      needsVaultUnlock: () => false,
    },
    loadPatientExtras: async () => ({ farmacosEnUso: [{ descripcion: "Losartán 50 mg" }, { descripcion: "Metformina 850 mg" }] }),
    clinicalSources: {
      listLabOrders: async () => (labOrders ? { ok: true, orders: labOrders } : { ok: false, reason: "SYSLAB sin token" }),
      listImagingReports: async () => ({ ok: false, reason: "MMRAD sin permiso" }),
      getLabResults: async () => ({ ok: true, entries: [{ date: "01-12-2026", label: "Perfil bioquímico", summary: "Creatinina 1,4 mg/dL", abnormal: ["Creatinina 1,4"] }] }),
      getImagingReports: async () => ({ ok: true, entries: [] }),
      listExalabFolios: async (att) =>
        exalab ? exalab.listExalabFolios(att) : { ok: false, reason: "Exalab sin permiso de acceso en este navegador" },
      getExalabReports: async (att, opts) => exalab.getExalabReports(att, opts),
    },
    getSession: () => SESSION,
    now: () => new Date(T0),
  });
  return { generator, bridgeCalls, aiCalls };
}

test("generator sends only the de-identified case, with the pre-consultation instruction, and reports its sources", async () => {
  const att = appointment(7001, T0 + DAY);
  const { generator, bridgeCalls, aiCalls } = createGeneratorHarness({ labOrders: [{ link: "x", date: "01-12-2026" }] });

  const res = await generator.generate(att);
  assert.equal(res.ok, true);
  assert.equal(res.text, SUMMARY);
  assert.equal(res.model, "Claude · modelo-sintetico");
  assert.deepEqual(
    res.sources.map((source) => `${source.id}:${source.status}:${source.count}`),
    ["atenciones:ok:2", "farmacos:ok:2", "laboratorio:ok:1", "imagenes:unavailable:0", "exalab:unavailable:0"]
  );
  assert.equal(res.fingerprint.exa, null, "Exalab without a session is unknown, not empty");
  assert.deepEqual(res.fingerprint.att.n, 2);
  assert.equal(res.fingerprint.img, null, "an unreadable source is recorded as unknown, not as empty");

  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].action, clinical.ACTIONS.FETCH_PATIENT_HISTORY);
  assert.equal(bridgeCalls[0].idCita, 7001);
  assert.equal(bridgeCalls[0].attentionId, 0, "a scheduled row has no attention id to send");

  assert.equal(aiCalls.length, 1);
  const outgoing = `${aiCalls[0].systemPrompt}\n${aiCalls[0].userPrompt}`;
  assert.match(outgoing, /preparar su próxima consulta/);
  assert.match(outgoing, /Hipertensión esencial/);
  assert.match(outgoing, /Losartán 50 mg/);
  for (const identifier of ["SINTETICO", "Sintetico", "123456785", "12.345.678-5", "Clinico Prueba"]) {
    assert.equal(outgoing.includes(identifier), false, `"${identifier}" must not reach the provider`);
  }

  // Later check: same data → fresh; a new attention → stale with the reason.
  const draft = clinical.createPreconsultDraft({ att, summary: res.text, fingerprint: res.fingerprint, now: T0 });
  assert.deepEqual(await generator.checkFreshness(att, draft), []);
  const later = createGeneratorHarness({
    history: [rawAttention(8003, T0 - DAY), rawAttention(8001, T0 - 30 * DAY), rawAttention(8002, T0 - 90 * DAY)],
    labOrders: [{ link: "x", date: "01-12-2026" }],
  });
  assert.deepEqual(await later.generator.checkFreshness(att, draft), ["nueva atención registrada"]);
  assert.equal(later.aiCalls.length, 0, "checking freshness never calls the provider");
});

test("generator fails closed: no key, no history, and nothing is sent in either case", async () => {
  const att = appointment(7001, T0 + DAY);
  const noKey = createGeneratorHarness({ apiKey: "" });
  const keyRes = await noKey.generator.generate(att);
  assert.deepEqual([keyRes.ok, keyRes.code], [false, "needs-key"]);
  assert.equal(noKey.aiCalls.length, 0);
  assert.equal(noKey.bridgeCalls.length, 0);

  const noHistory = createGeneratorHarness({ history: [] });
  const historyRes = await noHistory.generator.generate(att);
  assert.deepEqual([historyRes.ok, historyRes.code], [false, "no-history"]);
  assert.equal(noHistory.aiCalls.length, 0);
});

// A synthetic Exalab report as its PDF text reads line by line: header, identity,
// requester and signature around the result rows.
const EXALAB_REPORT_TEXT = [
  "LABORATORIO CLINICO SINTETICO",
  "Paciente: PACIENTE SINTETICO PRUEBA",
  "RUT: 12.345.678-5   Edad: 66 años   Sexo: M",
  "Médico solicitante: Dr. Clinico Prueba",
  "Procedencia: Policlínico Sintetico",
  "Fecha toma de muestra: 01-12-2026 08:30",
  "HEMATOLOGIA",
  "Hemoglobina 10.2 g/dL 13.0 - 17.0",
  "Leucocitos 7.800 /uL 4.000 - 10.000",
  "Creatinina 1,45 mg/dL (01-12-2026 09:10)",
  "VDRL No reactivo",
  "Validado por TM. Tecnologo Inventado",
  "Página 1 de 1",
].join("\n");
const folio = (id, date, exams) => ({
  id,
  rut: "12345678-5",
  date,
  time: "08:30:00",
  laboratory: "Laboratorio Sintetico",
  exams,
  source: `https://localhost/web_ssmo/proactive/getexamen.php?id=${id}`,
});

function createExalabSources({ granted = true, folios = [folio("1002", "2026-12-01", "HEMOGRAMA, CREATININA"), folio("1001", "2026-10-05", "PERFIL LIPIDICO")], searchError = null } = {}) {
  const calls = [];
  class FakeExalabError extends Error {}
  const sources = createClinicalSources({
    LruCache,
    getSyslabConfig: async () => ({ baseUrl: "", token: "", originPattern: null }),
    hasSyslabPermission: async () => false,
    searchSyslabExams: async () => ({ ok: false }),
    fetchSyslabDetails: async () => ({ ok: false }),
    fetchSyslabPdf: async () => ({ ok: false }),
    hasMmradPermission: async () => false,
    searchMmradExams: async () => ({ ok: false }),
    fetchMmradReport: async () => ({ ok: false }),
    fetchMmradPdf: async () => ({ ok: false }),
    hasExalabPermission: async () => granted,
    exalabClient: {
      exalabRut: (value) => (String(value || "").replace(/[^0-9kK]/g, "") === "123456785" ? "12345678-5" : ""),
      exalabErrorMessage: (error) => (error instanceof FakeExalabError ? error.message : "No se pudo completar la consulta."),
      searchExalab: async ({ rut, from, to, signal }) => {
        calls.push(["search", rut, from, to, signal instanceof AbortSignal]);
        if (searchError) throw new FakeExalabError(searchError);
        return folios;
      },
      fetchExalabReport: async ({ exam, rut }) => {
        calls.push(["report", exam.id, rut]);
        // The second folio stands for a PDF that fails the client's identity check.
        if (exam.id === "1001") throw new FakeExalabError("El RUT del listado o del PDF no coincide");
        return { bytes: new Uint8Array([37, 80, 68, 70]), text: EXALAB_REPORT_TEXT };
      },
    },
    now: () => new Date(T0),
  });
  return { sources, calls };
}

test("Exalab report text gives up only its result rows", () => {
  assert.deepEqual(clinical.extractLabReportResultLines(EXALAB_REPORT_TEXT), [
    "Hemoglobina 10.2 g/dL 13.0 - 17.0",
    "Leucocitos 7.800 /uL 4.000 - 10.000",
    "Creatinina 1,45 mg/dL",
    "VDRL No reactivo",
  ]);
  // A report whose text lost its line breaks cannot be split safely: nothing goes out.
  assert.deepEqual(clinical.extractLabReportResultLines(EXALAB_REPORT_TEXT.replace(/\n/g, " ")), []);
  assert.deepEqual(clinical.extractLabReportResultLines(""), []);
  assert.deepEqual(clinical.extractLabReportResultLines("R.U.T.: 12345678-5\nT.M. Tecnologo Inventado 2026\nN° 4455"), []);

  const [section] = clinical.buildAiExtraSections({
    sources: {
      exalab: [
        { date: "2026-12-01", exams: "HEMOGRAMA, CREATININA", text: EXALAB_REPORT_TEXT },
        { date: "2026-10-05", exams: "PERFIL LIPIDICO", text: "" },
      ],
    },
    refTs: T0,
  });
  assert.equal(section.id, "exalab");
  assert.match(section.items[0], /^T-3d: HEMOGRAMA, CREATININA — Hemoglobina 10\.2 g\/dL/);
  assert.match(section.items[1], /PERFIL LIPIDICO — resultados no leídos/);
  for (const leak of ["SINTETICO", "12.345.678-5", "Clinico Prueba", "Tecnologo", "Policlínico", "01-12-2026", "08:30"]) {
    assert.equal(section.markdown.includes(leak), false, `"${leak}" must stay out of the Exalab section`);
  }
});

test("headless Exalab reader never prompts: no permission or no session means unavailable", async () => {
  const att = appointment(7001, T0 + DAY);

  const denied = createExalabSources({ granted: false });
  const deniedRes = await denied.sources.listExalabFolios(att);
  assert.deepEqual([deniedRes.ok, deniedRes.reason], [false, "Exalab sin permiso de acceso en este navegador"]);
  assert.equal(denied.calls.length, 0, "without the host permission the portal is never contacted");

  const noSession = createExalabSources({ searchError: "Abre Exalab e ingresa con ClaveÚnica en este perfil de Chrome." });
  const noSessionRes = await noSession.sources.listExalabFolios(att);
  assert.equal(noSessionRes.ok, false);
  assert.match(noSessionRes.reason, /ClaveÚnica/);
  assert.equal((await noSession.sources.getExalabReports(att)).ok, false);

  const invalid = createExalabSources();
  assert.equal((await invalid.sources.listExalabFolios(appointment(7002, T0 + DAY, "PACIENTE SINTETICO DOS", "111"))).ok, false);
  assert.equal(invalid.calls.length, 0);

  const ready = createExalabSources();
  const listed = await ready.sources.listExalabFolios(att);
  assert.deepEqual([listed.ok, listed.folios.length], [true, 2]);
  assert.deepEqual(ready.calls[0], ["search", "12345678-5", "2024-12-04", "2026-12-04", true], "two years back, up to today");
  await ready.sources.listExalabFolios(att);
  assert.equal(ready.calls.filter(([kind]) => kind === "search").length, 1, "the listing is cached per patient");

  const read = await ready.sources.getExalabReports(att, { maxReports: 4 });
  assert.equal(read.ok, true);
  assert.deepEqual(
    read.entries.map((entry) => [entry.date, entry.exams, entry.text.length > 0]),
    [
      ["2026-12-01", "HEMOGRAMA, CREATININA", true],
      ["2026-10-05", "PERFIL LIPIDICO", false],
    ],
    "a report that fails the identity check is listed without its text"
  );
});

test("Exalab is a source of the draft: de-identified results, source count and staleness", async () => {
  const att = appointment(7001, T0 + DAY);
  const exalab = createExalabSources();
  const { generator, aiCalls } = createGeneratorHarness({ exalab: exalab.sources });

  const res = await generator.generate(att);
  assert.equal(res.ok, true);
  assert.equal(res.sources.find((source) => source.id === "exalab").count, 2);
  assert.match(describeDraftSources(res.sources), /Laboratorio \(Exalab\) \(2\)/);
  assert.equal(res.fingerprint.exa.n, 2);
  assert.equal(res.fingerprint.exa.last, new Date(2026, 11, 1).getTime());

  const outgoing = `${aiCalls[0].systemPrompt}\n${aiCalls[0].userPrompt}`;
  assert.match(outgoing, /Laboratorio Exalab/);
  assert.match(outgoing, /Hemoglobina 10\.2 g\/dL/);
  assert.match(outgoing, /VDRL No reactivo/);
  for (const identifier of ["SINTETICO", "Sintetico", "123456785", "12.345.678-5", "Clinico Prueba", "Tecnologo Inventado", "01-12-2026"]) {
    assert.equal(outgoing.includes(identifier), false, `"${identifier}" must not reach the provider`);
  }

  // Same folios later → still fresh; one more folio → stale with its reason.
  const draft = clinical.createPreconsultDraft({ att, summary: res.text, fingerprint: res.fingerprint, now: T0 });
  assert.deepEqual(await generator.checkFreshness(att, draft), []);
  assert.equal(exalab.calls.filter(([kind]) => kind === "report").length, 2, "freshness reads the listing only, never a PDF");
  const grown = createExalabSources({
    folios: [folio("1003", "2026-12-03", "ORINA COMPLETA"), folio("1002", "2026-12-01", "HEMOGRAMA, CREATININA"), folio("1001", "2026-10-05", "PERFIL LIPIDICO")],
  });
  const later = createGeneratorHarness({ exalab: grown.sources });
  assert.deepEqual(await later.generator.checkFreshness(att, draft), ["nuevo examen en Exalab"]);
  assert.equal(grown.calls.some(([kind]) => kind === "report"), false);

  // Unknown is not "changed": a lost Exalab session, or a draft written before Exalab was a source.
  const lost = createGeneratorHarness({ exalab: createExalabSources({ granted: false }).sources });
  assert.deepEqual(await lost.generator.checkFreshness(att, draft), []);
  const { exa: _exa, ...oldFingerprint } = res.fingerprint;
  const oldDraft = clinical.createPreconsultDraft({ att, summary: res.text, fingerprint: oldFingerprint, now: T0 });
  assert.deepEqual(await later.generator.checkFreshness(att, oldDraft), []);
});

function mountUi({ generatorResult } = {}) {
  let t = T0;
  const now = () => (t += 1000);
  const saved = new Map();
  /** In-memory stand-in for the encrypted store (the real one is covered above). */
  const listeners = new Set();
  let available = true;
  const drafts = {
    isAvailable: () => available,
    isLoaded: () => available,
    find: (att) => clinical.getAppointmentKeys(att).map((key) => saved.get(key)).find(Boolean) || null,
    stateFor: (att) => clinical.getPreconsultDraftState(drafts.find(att)),
    save: async (draft) => {
      if (!available) return { ok: false, error: "Desbloquea tu cuenta para guardar el molde." };
      for (const key of draft.keys) saved.set(key, draft);
      for (const fn of listeners) fn();
      return { ok: true, error: "", draft };
    },
    remove: async (att) => {
      for (const key of clinical.getAppointmentKeys(att)) saved.delete(key);
      for (const fn of listeners) fn();
      return 1;
    },
    markOutdated: async (att, reasons) => {
      const draft = drafts.find(att);
      if (!draft) return false;
      await drafts.save({ ...draft, outdated: { since: now(), reasons } });
      return true;
    },
    sync: async () => ({ ok: true }),
    subscribe: (fn) => void listeners.add(fn),
  };
  const store = createStore({ LruCache, RequestGate, clinical });
  store.applyMyAttentionsResult({ session: SESSION, rawAttentions: [rawAttention(8001, T0 - DAY)] });
  const dayOne = T0 + DAY;
  store.applyUpcomingAppointments(
    [
      rawAppointment(7101, dayOne, "PACIENTE SINTETICO UNO", "111111111", 71011),
      rawAppointment(7102, dayOne + 1800000, "PACIENTE SINTETICO DOS", "222222222", 71012),
    ],
    { fromTs: T0, throughTs: T0 + 14 * DAY }
  );
  const [second, first] = store.state.upcomingAttentions;
  const generated = [];
  const toasts = [];
  const navigated = [];
  const modalEl = createFakeElement("div");
  modalEl.classList.add("hidden");
  const modal = createPreconsultModal({
    modalEl,
    clinical,
    drafts: /** @type {any} */ (drafts),
    generator: {
      generate: async (att) => {
        generated.push(att.idCita);
        return (
          generatorResult || {
            ok: true,
            text: SUMMARY,
            fingerprint: { att: { n: 1, last: T0 - DAY }, lab: null, img: null, rx: null },
            sources: [
              { id: "atenciones", label: "Atenciones previas", status: "ok", count: 1 },
              { id: "laboratorio", label: "Laboratorio (SYSLAB)", status: "unavailable", count: 0 },
            ],
            model: "Claude · modelo-sintetico",
          }
        );
      },
    },
    getNextAppointment: (att) =>
      clinical.pickNextToPrepare(store.state.upcomingAttentions, att, (row) => Boolean(drafts.find(row))),
    onNavigate: (att) => navigated.push(att.idCita),
    showToast: (msg) => toasts.push(msg),
    now,
  });
  const click = (action) => modalEl.querySelector(`[data-preconsult-action="${action}"]`).click();
  const field = (name) => modalEl.querySelector(`[data-preconsult-field="${name}"]`);
  const type = (name, value) => {
    const node = field(name);
    node.value = value;
    node.dispatch("input");
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { store, drafts, saved, modal, modalEl, first, second, generated, toasts, navigated, click, field, type, flush, now, setAvailable: (v) => (available = v) };
}

test("dialog: AI drafts the antecedents, the clinician edits and adds pending items, then walks the day", async () => {
  const env = installFakeDom();
  try {
    const ui = mountUi();
    ui.modal.open(ui.first);
    assert.equal(ui.modal.isOpen(), true);
    assert.match(collectText(ui.modalEl), /Preparar preconsulta/);
    assert.equal(ui.field("summary").value, "");
    assert.equal(ui.generated.length, 0, "opening never calls the AI by itself");

    ui.click("generate");
    await ui.flush();
    assert.deepEqual(ui.generated, [7101]);
    assert.equal(ui.field("summary").value, SUMMARY);
    assert.match(collectText(ui.modalEl), /Atenciones previas \(1\) · Laboratorio \(SYSLAB\): no disponible/);

    ui.type("summary", `${SUMMARY} Refiere buena adherencia.`);
    ui.type("pending", "Pedir HbA1c\nRevisar fondo de ojo");
    ui.click("save-next");
    await ui.flush();
    await ui.flush();

    const firstDraft = ui.drafts.find(ui.first);
    assert.equal(firstDraft.summary, `${SUMMARY} Refiere buena adherencia.`);
    assert.equal(firstDraft.pending, "Pedir HbA1c\nRevisar fondo de ojo");
    assert.equal(firstDraft.model, "Claude · modelo-sintetico");
    assert.ok(firstDraft.generatedAt > 0);
    assert.equal(firstDraft.fingerprint.att.n, 1);

    // "Guardar y siguiente" moved to the next appointment of that day and started its draft.
    assert.deepEqual(ui.navigated, [7102]);
    assert.deepEqual(ui.generated, [7101, 7102]);
    assert.equal(ui.field("pending").value, "");
    ui.click("save-next");
    await ui.flush();
    assert.ok(ui.drafts.find(ui.second));
    assert.equal(ui.modal.isOpen(), false, "the day is done");
    assert.match(ui.toasts.at(-1), /No quedan citas sin preparar/);

    // Reopening shows the saved text; regenerating over it asks first; delete asks first.
    ui.modal.open(ui.first);
    assert.equal(ui.field("pending").value, "Pedir HbA1c\nRevisar fondo de ojo");
    ui.click("generate");
    assert.equal(ui.generated.length, 2, "first click only asks whether to replace the text");
    assert.match(collectText(ui.modalEl), /¿Reemplazar el texto\?/);
    ui.click("delete");
    assert.ok(ui.drafts.find(ui.first), "first click only asks");
    ui.click("delete");
    await ui.flush();
    assert.equal(ui.drafts.find(ui.first), null);
    assert.equal(ui.modal.isOpen(), false);
  } finally {
    env.restore();
  }
});

test("dialog: without an unlocked account it explains and cannot save; AI errors offer the assistant", async () => {
  const env = installFakeDom();
  try {
    const ui = mountUi({ generatorResult: { ok: false, code: "needs-key", error: "Configura tu clave API de Claude en el Asistente IA para generar el resumen." } });
    ui.setAvailable(false);
    ui.modal.open(ui.first);
    assert.match(collectText(ui.modalEl), /se guardan cifrados con tu cuenta/);
    assert.ok(ui.modalEl.querySelector('[data-preconsult-action="open-account"]'));
    assert.equal(ui.modalEl.querySelector('[data-preconsult-action="save"]').disabled, true);

    ui.click("generate");
    await ui.flush();
    assert.match(collectText(ui.modalEl), /Configura tu clave API/);
    assert.ok(ui.modalEl.querySelector('[data-preconsult-action="open-ai"]'));
    assert.equal(ui.field("summary").value, "");
  } finally {
    env.restore();
  }
});

test("reader card and list marks: offer, prepared, outdated, and insert only into an open attention", async () => {
  const env = installFakeDom();
  try {
    const ui = mountUi();
    const { store, drafts } = ui;
    const slotEl = createFakeElement("div");
    const prepared = [];
    const inserted = [];
    const copied = [];
    let freshness = [];
    const card = createPreconsultCard({
      slotEl,
      clinical,
      store,
      drafts: /** @type {any} */ (drafts),
      onPrepare: (att) => prepared.push(att.idCita),
      onInsert: (att, text) => inserted.push([att.id, text]),
      onCopy: (text) => copied.push(text),
      checkFreshness: async () => freshness,
      now: ui.now,
    });
    const listDom = {
      attentionList: createFakeElement("div"),
      listLoading: createFakeElement("div"),
      listLoadingText: createFakeElement("span"),
      listError: createFakeElement("div"),
      listCapWarning: createFakeElement("div"),
      resultCount: createFakeElement("span"),
    };
    const listView = createListView({
      dom: listDom,
      store,
      clinical,
      callbacks: {
        onPin: () => {},
        onExpand: () => {},
        onOpenDocGroup: () => {},
        onTogglePatientGroup: () => {},
        getDraftState: (att) => {
          const draftState = drafts.stateFor(att);
          return draftState !== "none" ? draftState : clinical.isPreconsultCandidate(att, T0) ? "none" : null;
        },
      },
    });
    drafts.subscribe(() => {
      card.render();
      listView.refreshDraftMarks();
    });
    const mark = (att) => listDom.attentionList.querySelector(`[data-draft-slot="${att.id}"]`).children[0];

    listView.render();
    assert.equal(mark(ui.first).dataset.draftState, "none");
    assert.equal(mark(ui.first).getAttribute("aria-label"), "Preconsulta sin preparar");
    const pastRow = store.state.myAttentions[0];
    assert.equal(listDom.attentionList.querySelector(`[data-draft-slot="${pastRow.id}"]`).children.length, 0, "past attentions carry no mark");

    // Nothing selected → no card. Future appointment without draft → the offer.
    card.render();
    assert.equal(slotEl.classList.contains("hidden"), true);
    store.pinAttention(ui.first.id);
    card.render();
    assert.equal(slotEl.dataset.preconsultCard, "offer");
    slotEl.querySelector('[data-preconsult-card-action="prepare"]').click();
    assert.deepEqual(prepared, [7101]);

    // Saved draft → card with the text, and the row mark follows without re-rendering the list.
    await drafts.save(clinical.createPreconsultDraft({ att: ui.first, summary: SUMMARY, pending: "Pedir HbA1c", now: T0 }));
    assert.equal(slotEl.dataset.preconsultCard, "draft");
    assert.match(collectText(slotEl), /Preparado 04-12/);
    assert.match(collectText(slotEl), /Pendientes:\s*Pedir HbA1c/);
    assert.equal(mark(ui.first).dataset.draftState, "ready");
    assert.equal(slotEl.querySelector('[data-preconsult-card-action="insert"]'), null, "nothing to insert into before the attention exists");
    slotEl.querySelector('[data-preconsult-card-action="copy"]').click();
    assert.deepEqual(copied, [`${SUMMARY}\n\nPendientes:\nPedir HbA1c`]);

    // New patient data found by the freshness check → outdated, on the card and on the row.
    const secondDraft = clinical.createPreconsultDraft({ att: ui.second, summary: SUMMARY, fingerprint: { att: { n: 1, last: 1 } }, now: T0 });
    await drafts.save(secondDraft);
    freshness = ["nuevo examen de laboratorio"];
    store.pinAttention(ui.second.id);
    card.render();
    await ui.flush();
    await ui.flush();
    assert.match(collectText(slotEl), /Desactualizado/);
    assert.match(collectText(slotEl), /nuevo examen de laboratorio/);
    assert.equal(mark(ui.second).dataset.draftState, "outdated");

    // On the day, the open attention of that appointment shows the draft with "Insertar".
    const view = describePreconsultCard({
      att: clinical.normalizeAttention(rawAttention(9100, T0 + DAY, { IdCita: 7101, EstadoAtencion: 1, FuncionariosPrestadores: [{ Id: SESSION.fnpId }] })),
      draft: drafts.find(ui.first),
      available: true,
      clinical: { ...clinical, canEditAttentionAnamnesis: () => true },
      session: SESSION,
      nowTs: T0 + DAY,
    });
    assert.deepEqual(view, { kind: "draft", state: "ready", canInsert: true });
    assert.equal(describePreconsultCard({ att: pastRow, draft: null, available: true, clinical, session: SESSION, nowTs: T0 }).kind, "hidden");
    assert.equal(
      describePreconsultCard({
        att: ui.first,
        draft: null,
        available: false,
        accountConfigured: false,
        clinical,
        session: SESSION,
        nowTs: T0,
      }).kind,
      "hidden",
      "no intrusive offer banner when Firebase account is not configured"
    );

    assert.equal(formatDraftStamp(new Date(2026, 11, 4, 9, 5).getTime()), "04-12 09:05");
    assert.equal(describeDraftSources([{ label: "Fármacos en uso", status: "ok", count: 3 }]), "Fármacos en uso (3)");

    const cmds = buildSidePanelCommands({
      state: store.state,
      // The palette reads the real clock: any appointment still ahead qualifies.
      activeAttention: { ...ui.first, fechaTs: Date.now() + DAY },
      clinical,
      actions: /** @type {any} */ ({ preparePreconsult: (att) => prepared.push(att.idCita), refresh() {}, toggleFilters() {} }),
    });
    cmds.find((cmd) => cmd.id === "preconsult").run();
    assert.deepEqual(prepared, [7101, 7101]);
  } finally {
    env.restore();
  }
});
