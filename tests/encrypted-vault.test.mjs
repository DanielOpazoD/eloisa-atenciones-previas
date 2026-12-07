import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as C from "../lib/clinical/index.js";
import { createStore } from "../ui/store.js";
import { createDataLoader } from "../ui/data-loader.js";
import { createHydrator } from "../ui/hydrator.js";
import {
  createEncryptedVault,
  createIndexedDbVaultBackend,
  computeEncounterFingerprint,
  isEligibleForVault,
  VAULT_TTL_MS,
} from "../ui/encrypted-vault.js";
import { createMemoryVaultBackend } from "./helpers/memory-vault-backend.mjs";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");
const Contracts = require("../lib/rayen-contracts.js");
const { createBackgroundController } = require("../background.js");

const SESSION_A = { loggedIn: true, nodeId: 5576, fnpId: 101, professionalName: "Dr. Uno" };
const SESSION_B = { loggedIn: true, nodeId: 5576, fnpId: 202, professionalName: "Dra. Dos" };

function makeClosedAttention(overrides = {}) {
  return {
    id: 5001,
    idCita: 9001,
    idUsuario: 777,
    fechaRaw: "20261201 103000",
    fechaTs: Date.parse("2026-12-01T10:30:00Z"),
    estadoAtencion: 2,
    idEstadoPacienteCita: 5,
    isScheduledOnly: false,
    enmendaciones: [],
    fechaPostCierre: "",
    flags: {
      abierta: false,
      enmendada: false,
      esIntegracion: false,
      esVacuna: false,
    },
    docsHydrated: false,
    detailLoaded: false,
    ...overrides,
  };
}

test("encrypted-vault encrypts closed encounters with non-extractable AES-GCM 256 key and zero plaintext at rest", async () => {
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({ backend });
  const att = makeClosedAttention();

  const detailPayload = {
    Anamnesis: [{ MotivoConsulta: "Cefalea tensional crónica", HistoriaEnfermedadActual: "Sin banderas rojas" }],
    Indicaciones: [{ Descripcion: "Losartán 50 mg cada 24 h" }],
  };
  const fullPayload = {
    Id: att.id,
    IdCita: att.idCita,
    IdUsuarioAps: att.idUsuario,
    EstadoAtencion: 2,
    Fecha: att.fechaRaw,
    NombreCompleto: "Paciente Simulado",
    RutPaciente: "111111111",
    Recetas: [{ Id: 88, IdAtencion: att.id, TipoReceta: "Crónica" }],
  };

  const saved = await vault.putClosedEncounter(SESSION_A, att, {
    detail: detailPayload,
    fullAttention: fullPayload,
    idUsuario: 777,
  });
  assert.equal(saved, true);

  // Key must be strictly non-extractable
  const masterKey = backend._keys.get("master");
  assert.ok(masterKey);
  assert.equal(masterKey.extractable, false);
  await assert.rejects(() => globalThis.crypto.subtle.exportKey("raw", masterKey));

  // Stored record must contain zero plaintext clinical or patient strings
  const rawRecord = backend._encounters.get(att.id);
  assert.ok(rawRecord);
  assert.equal(rawRecord.iv.length, 12);
  const cipherLatin1 = Buffer.from(rawRecord.ciphertext).toString("utf8");
  assert.equal(cipherLatin1.includes("Cefalea"), false);
  assert.equal(cipherLatin1.includes("Losart"), false);
  assert.equal(cipherLatin1.includes("Paciente Simulado"), false);
  assert.equal(JSON.stringify({ ...rawRecord, ciphertext: null, iv: null }).includes("Cefalea"), false);

  // Round-trip decrypt returns exact payload for clinician A
  const hit = await vault.getClosedEncounter(SESSION_A, att);
  assert.ok(hit);
  assert.deepEqual(hit.detail, detailPayload);
  assert.deepEqual(hit.fullAttention, fullPayload);
  assert.equal(hit.idUsuario, 777);
});

test("encrypted-vault enforces clinician isolation via AES-GCM AAD, detects tampering, and purges on clinician switch", async () => {
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({ backend });
  const att = makeClosedAttention({ id: 5002 });

  await vault.putClosedEncounter(SESSION_A, att, {
    detail: { Indicaciones: [{ Descripcion: "Control en 3 meses" }] },
    idUsuario: 777,
  });

  // Clinician B cannot decrypt clinician A's record (AAD mismatch fails AES-GCM tag verification)
  const crossClinicianHit = await vault.getClosedEncounter(SESSION_B, att);
  assert.equal(crossClinicianHit, null);

  // Bit-flip tampering invalidates authentication tag even for Clinician A
  const tampered = backend._encounters.get(att.id);
  const originalByte = tampered.ciphertext[0];
  tampered.ciphertext[0] = originalByte ^ 0xff;
  assert.equal(await vault.getClosedEncounter(SESSION_A, att), null);
  tampered.ciphertext[0] = originalByte;
  assert.ok(await vault.getClosedEncounter(SESSION_A, att));

  // Switching clinician scope physically wipes all prior keys and ciphertexts
  await vault.ensureClinicianScope(SESSION_B);
  assert.equal(backend._encounters.size, 0);
  assert.equal(backend._keys.get("scope"), "5576:202");
});

test("encrypted-vault rejects open/scheduled/recent-unverified encounters and invalidates on post-close amendments", async () => {
  const nowMs = Date.parse("2026-12-05T12:00:00Z");
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({ backend, now: () => nowMs });

  // Open encounter -> strictly rejected
  assert.equal(
    isEligibleForVault(makeClosedAttention({ estadoAtencion: 1, flags: { abierta: true } }), nowMs),
    false
  );
  assert.equal(
    await vault.putClosedEncounter(
      SESSION_A,
      makeClosedAttention({ id: 6001, estadoAtencion: 1, flags: { abierta: true } }),
      { detail: { Anamnesis: [] } }
    ),
    false
  );

  // Scheduled-only appointment -> strictly rejected
  assert.equal(
    isEligibleForVault(makeClosedAttention({ isScheduledOnly: true }), nowMs),
    false
  );

  // Recent (<24h) unverified estadoAtencion === 0 -> rejected; older (>24h) historical -> accepted
  assert.equal(
    isEligibleForVault(
      makeClosedAttention({
        estadoAtencion: 0,
        idEstadoPacienteCita: 0,
        fechaTs: nowMs - 2 * 60 * 60 * 1000,
      }),
      nowMs
    ),
    false
  );
  assert.equal(
    isEligibleForVault(
      makeClosedAttention({
        estadoAtencion: 0,
        idEstadoPacienteCita: 0,
        fechaTs: nowMs - 48 * 60 * 60 * 1000,
      }),
      nowMs
    ),
    true
  );

  // Amendment / post-close observation changes fingerprint and auto-evicts cached record
  const baseAtt = makeClosedAttention({ id: 6002 });
  await vault.putClosedEncounter(SESSION_A, baseAtt, {
    detail: { Indicaciones: [{ Descripcion: "Original" }] },
  });
  assert.ok(await vault.getClosedEncounter(SESSION_A, baseAtt));

  const amendedAtt = makeClosedAttention({
    id: 6002,
    enmendaciones: [{ motivo: "Corrección dosis" }],
    flags: { ...baseAtt.flags, enmendada: true },
  });
  assert.notEqual(computeEncounterFingerprint(baseAtt), computeEncounterFingerprint(amendedAtt));
  assert.equal(await vault.getClosedEncounter(SESSION_A, amendedAtt), null);
  assert.equal(backend._encounters.has(6002), false);
});

test("encrypted-vault merges detail + fullAttention slices, enforces 72h TTL, LRU maxEntries, and full purge", async () => {
  let clock = Date.parse("2026-12-01T12:00:00Z");
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({
    backend,
    now: () => clock,
    ttlMs: VAULT_TTL_MS,
    maxEntries: 2,
  });

  const att1 = makeClosedAttention({ id: 7001 });
  // Step 1: hydrator stores fullAttention slice
  await vault.putClosedEncounter(SESSION_A, att1, {
    fullAttention: { Id: 7001, EstadoAtencion: 2, Recetas: [{ Id: 11, IdAtencion: 7001 }] },
    idUsuario: 777,
  });
  // Step 2: detail loader stores detail slice -> must preserve previously stored fullAttention!
  await vault.putClosedEncounter(SESSION_A, att1, {
    detail: { Indicaciones: [{ Descripcion: "Mantener esquema" }] },
    idUsuario: 777,
  });
  const combined = await vault.getClosedEncounter(SESSION_A, att1);
  assert.ok(combined?.fullAttention);
  assert.ok(combined?.detail);
  assert.equal(combined.fullAttention.Recetas[0].Id, 11);

  // LRU eviction when exceeding maxEntries = 2
  clock += 1000;
  await vault.putClosedEncounter(SESSION_A, makeClosedAttention({ id: 7002 }), {
    detail: { Indicaciones: [] },
  });
  clock += 1000;
  await vault.putClosedEncounter(SESSION_A, makeClosedAttention({ id: 7003 }), {
    detail: { Indicaciones: [] },
  });
  assert.equal(backend._encounters.size, 2);
  assert.equal(backend._encounters.has(7001), false);
  assert.equal(backend._encounters.has(7002), true);
  assert.equal(backend._encounters.has(7003), true);

  // TTL expiration past 72 hours
  clock += VAULT_TTL_MS + 60_000;
  assert.equal(await vault.getClosedEncounter(SESSION_A, makeClosedAttention({ id: 7003 })), null);
  assert.equal(backend._encounters.has(7003), false);

  // Full purge clears keys and encounters
  await vault.purge();
  assert.equal(backend._keys.size, 0);
  assert.equal(backend._encounters.size, 0);
});

test("hydrator + data-loader serve closed encounters from encrypted vault with zero HTTP calls after cold restart", async () => {
  const backend = createMemoryVaultBackend();
  const vault = createEncryptedVault({ backend });

  const rawListItem = {
    Id: 8001,
    IdCita: 9101,
    IdUsuarioAps: 0,
    Fecha: "20261201 090000",
    NombreCompleto: "Persona Ejemplo",
    RutPaciente: "123456789",
    TipoDeAtencion: "Control médico",
  };
  const rawFullItem = {
    ...rawListItem,
    IdUsuarioAps: 505,
    EstadoAtencion: 2,
    Recetas: [{ Id: 301, IdAtencion: 8001, TipoReceta: "Crónica" }],
    Prescripciones: [{ IdReceta: 301, Descripcion: "Metformina 850 mg" }],
  };
  const rawDetail = {
    Anamnesis: [{ MotivoConsulta: "Control DM2", HistoriaEnfermedadActual: "Estable en domicilio" }],
    Indicaciones: [{ Descripcion: "Control en 3 meses con HbA1c" }],
  };

  // --- Session 1 (cold network fetch populates encrypted vault) ---
  let hydrateCalls = 0;
  let detailCalls = 0;
  const bridge1 = async (msg) => {
    if (msg.action === C.ACTIONS.BATCH_RESOLVE_USER_IDS) {
      return {
        ok: true,
        byAttentionId: { 8001: 505 },
        byCitaId: { 9101: 505 },
        estadoByAttentionId: { 8001: 2 },
        estadoByCitaId: { 9101: 2 },
      };
    }
    if (msg.action === C.ACTIONS.HYDRATE_PATIENT_ATTENTIONS) {
      hydrateCalls += 1;
      return { ok: true, idUsuario: 505, attentions: [rawFullItem] };
    }
    if (msg.action === C.ACTIONS.FETCH_ATTENTION_DETAIL) {
      detailCalls += 1;
      return { ok: true, idUsuario: 505, detail: rawDetail, fullAttention: null };
    }
    return { ok: false };
  };

  const store1 = createStore({ clinical: C, LruCache, RequestGate });
  store1.applyMyAttentionsResult({
    session: SESSION_A,
    rawAttentions: [rawListItem],
    hitCap: false,
  });
  const hydrator1 = createHydrator({
    store: store1,
    callBridge: bridge1,
    clinical: C,
    RequestGate,
    encryptedVault: vault,
  });
  const loader1 = createDataLoader({
    store: store1,
    clinical: C,
    callBridge: bridge1,
    sessionCache: { readRange: async () => null, writeRange: async () => {} },
    encryptedVault: vault,
    hydrator: hydrator1,
    showWorkspace: () => {},
    showToast: () => {},
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
  });

  await hydrator1.enqueueTargets(store1.state.myAttentions);
  await loader1.ensureAttentionDetail(store1.findAttentionById(8001));
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(hydrateCalls, 1);
  assert.equal(detailCalls, 1);
  assert.equal(backend._encounters.has(8001), true);

  // --- Session 2 (fresh store after browser restart -> 0 HYDRATE & 0 DETAIL HTTP calls!) ---
  hydrateCalls = 0;
  detailCalls = 0;
  const store2 = createStore({ clinical: C, LruCache, RequestGate });
  store2.applyMyAttentionsResult({
    session: SESSION_A,
    rawAttentions: [rawListItem],
    hitCap: false,
  });
  const hydrator2 = createHydrator({
    store: store2,
    callBridge: bridge1,
    clinical: C,
    RequestGate,
    encryptedVault: vault,
  });
  const loader2 = createDataLoader({
    store: store2,
    clinical: C,
    callBridge: bridge1,
    sessionCache: { readRange: async () => null, writeRange: async () => {} },
    encryptedVault: vault,
    hydrator: hydrator2,
    showWorkspace: () => {},
    showToast: () => {},
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
  });

  await hydrator2.enqueueTargets(store2.state.myAttentions);
  const restored = store2.findAttentionById(8001);
  assert.equal(hydrateCalls, 0);
  assert.equal(restored.docsHydrated, true);
  assert.equal(restored.detailLoaded, true);
  assert.equal(restored.recetas.length, 1);
  assert.equal(restored.anamnesis[0].motivo, "Control DM2");

  // Even calling ensureAttentionDetail on an unhydrated fresh store restores in 0 HTTP calls
  const store3 = createStore({ clinical: C, LruCache, RequestGate });
  store3.applyMyAttentionsResult({
    session: SESSION_A,
    rawAttentions: [{ ...rawListItem, EstadoAtencion: 2 }],
    hitCap: false,
  });
  const loader3 = createDataLoader({
    store: store3,
    clinical: C,
    callBridge: bridge1,
    sessionCache: { readRange: async () => null, writeRange: async () => {} },
    encryptedVault: vault,
    hydrator: { cancel: () => {}, enqueueTargets: () => {}, hydrateVisible: () => {} },
    showWorkspace: () => {},
    showToast: () => {},
    onSessionLost: () => {},
    onRowUpdated: () => {},
    onRenderDetail: () => {},
    setRefreshing: () => {},
    syncCustomDateInputs: () => {},
  });
  await loader3.ensureAttentionDetail(store3.findAttentionById(8001));
  assert.equal(detailCalls, 0);
  assert.equal(store3.findAttentionById(8001).detailLoaded, true);
  assert.equal(store3.findAttentionById(8001).recetas.length, 1);
});

test("background service worker deletes encrypted vault database on Eloísa logout even when side panel is closed", () => {
  let sessionCleared = 0;
  let vaultDeleted = 0;
  const ctrl = createBackgroundController({
    chromeApi: {
      storage: {
        session: {
          clear() {
            sessionCleared += 1;
            return Promise.resolve();
          },
        },
      },
      runtime: {
        sendMessage: () => Promise.reject(new Error("Side panel closed")),
      },
    },
    contracts: Contracts,
    deleteVaultDb: () => {
      vaultDeleted += 1;
    },
  });

  ctrl.onMessage(
    { type: Contracts.RUNTIME_EVENTS.SESSION_CHANGED, session: { loggedIn: false } },
    { tab: { id: 10 } },
    () => {}
  );

  assert.equal(sessionCleared, 1);
  assert.equal(vaultDeleted, 1);
});

/** Minimal IDBFactory double whose open request only completes when the test says so. */
function makeControllableIdb() {
  const rows = new Map();
  const requests = [];
  const fireLater = (req, result) => {
    req.result = result;
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({
      objectStore: () => ({
        get: (id) => fireLater({}, rows.get(id)),
        put: (row) => {
          rows.set(row.id, row);
          return fireLater({}, row.id);
        },
      }),
    }),
    close() {},
  };
  return {
    requests,
    rows,
    open() {
      const req = { result: null };
      requests.push(req);
      return req;
    },
    completeOpen(index = 0) {
      requests[index].result = db;
      requests[index].onsuccess();
    },
  };
}

test("IndexedDB vault backend stops waiting for a hung open and revives when it completes late", async () => {
  const idb = makeControllableIdb();
  const backend = createIndexedDbVaultBackend(/** @type {any} */ (idb), { openTimeoutMs: 15 });

  const startedAt = Date.now();
  assert.equal(await backend.getKey("scope"), null, "a hung open resolves as vault-unavailable");
  assert.ok(Date.now() - startedAt < 1000, "the wait is bounded by openTimeoutMs");

  // While the same request is still pending, callers are not made to wait again
  const again = Date.now();
  await backend.putKey("scope", "5576:101");
  assert.equal(await backend.getKey("scope"), null);
  assert.ok(Date.now() - again < 10);
  assert.equal(idb.requests.length, 1, "no second open while the first is pending");
  assert.equal(idb.rows.size, 0);

  // The browser finally grants the connection: the vault works from then on
  idb.completeOpen();
  await backend.putKey("scope", "5576:101");
  assert.equal(await backend.getKey("scope"), "5576:101");
});

test("ensureClinicianScope is not trusted until persisted, so the foreign-clinician purge still runs later", async () => {
  const backend = createMemoryVaultBackend();
  let available = true;
  let purges = 0;
  const flaky = {
    ...backend,
    getKey: async (id) => (available ? backend.getKey(id) : null),
    putKey: async (id, value) => {
      if (available) await backend.putKey(id, value);
    },
    purge: async () => {
      purges += 1;
      await backend.purge();
    },
  };

  // Clinician B used this browser profile and never logged out explicitly
  assert.equal(await createEncryptedVault({ backend: flaky }).ensureClinicianScope(SESSION_B), true);

  // Clinician A opens the panel while the database cannot be reached
  const vaultA = createEncryptedVault({ backend: flaky });
  available = false;
  assert.equal(await vaultA.ensureClinicianScope(SESSION_A), false);
  assert.equal(purges, 0);

  // Once it is reachable, the check must run again instead of being remembered as done
  available = true;
  assert.equal(await vaultA.ensureClinicianScope(SESSION_A), true);
  assert.equal(purges, 1, "the purge deferred by the unavailable database ran on the next call");
});
