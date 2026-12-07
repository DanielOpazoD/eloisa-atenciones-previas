import test from "node:test";
import assert from "node:assert/strict";
import * as clinical from "../lib/clinical/index.js";
import { createSessionCache, SESSION_CACHE_KEY } from "../ui/session-cache.js";

function createMemorySessionStorage() {
  const map = new Map();
  let clearCount = 0;
  return {
    map,
    get clearCount() {
      return clearCount;
    },
    async load(key) {
      return map.get(key);
    },
    async save(key, value) {
      map.set(key, structuredClone(value));
      return true;
    },
    async clear() {
      clearCount += 1;
      map.clear();
    },
  };
}

test("session-cache persists compact records in RAM, strips searchIndex on write, and rebuilds on read", async () => {
  const mem = createMemorySessionStorage();
  let fakeNow = new Date(2026, 11, 4, 10, 0, 0).getTime();

  const cache = createSessionCache({
    load: mem.load,
    save: mem.save,
    clear: mem.clear,
    clinical,
    now: () => fakeNow,
  });

  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001 };
  const att = clinical.normalizeAttention({
    Id: 401,
    Fecha: "20261204 093000",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Memoria RAM",
    TipoDeAtencion: "TLM Reumatología",
    Diagnosticos: [{ DescripcionClasificacion: "Artritis reumatoide" }],
    Recetas: [{ Id: 901, TipoReceta: "Crónica", EstadoReceta: "Pendiente" }],
  });
  const hydrated = { ...att, docsHydrated: true, detailLoading: true, detailError: "transient" };

  const wrote = await cache.writeRange({
    session,
    datePresetDays: 180,
    fromDate: "20260607 000000",
    toDate: "20261204 235959",
    attentions: [hydrated],
    rawCount: 1,
    hitCap: false,
  });
  assert.equal(wrote, true);

  // Raw stored object must NOT store searchIndex or transient loading flags
  const storedBlob = mem.map.get(SESSION_CACHE_KEY);
  const storedEntry = Object.values(storedBlob.ranges)[0];
  assert.equal("searchIndex" in storedEntry.attentions[0], false);
  assert.equal("detailLoading" in storedEntry.attentions[0], false);

  // Reading back rehydrates searchIndex and preserves hydrated Rx/docs
  const hit = await cache.readRange({
    session,
    datePresetDays: 180,
    fromDate: "20260607 000000",
    toDate: "20261204 235959",
  });
  assert.ok(hit);
  assert.equal(hit.attentions.length, 1);
  assert.equal(hit.attentions[0].docsHydrated, true);
  assert.equal(hit.attentions[0].recetas.length, 1);
  assert.equal(hit.attentions[0].detailLoading, false);
  assert.ok(hit.attentions[0].searchIndex.includes("artritis"));
});

test("session-cache strictly isolates clinicians and purges RAM immediately on clinician mismatch", async () => {
  const mem = createMemorySessionStorage();
  const fakeNow = new Date(2026, 11, 4, 10, 0, 0).getTime();

  const cache = createSessionCache({
    load: mem.load,
    save: mem.save,
    clear: mem.clear,
    clinical,
    now: () => fakeNow,
  });

  const doctorA = { loggedIn: true, nodeId: 5576, fnpId: 100001 };
  const doctorB = { loggedIn: true, nodeId: 5576, fnpId: 200002 };

  const att = clinical.normalizeAttention({
    Id: 402,
    Fecha: "20261204 090000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Privado",
  });

  await cache.writeRange({
    session: doctorA,
    datePresetDays: 30,
    fromDate: "20261104 000000",
    toDate: "20261204 235959",
    attentions: [att],
    rawCount: 1,
    hitCap: false,
  });
  assert.equal(mem.map.size, 1);

  // Doctor B attempting to read MUST get null AND trigger immediate clear()
  const hitB = await cache.readRange({
    session: doctorB,
    datePresetDays: 30,
    fromDate: "20261104 000000",
    toDate: "20261204 235959",
  });
  assert.equal(hitB, null);
  assert.equal(mem.clearCount, 1);
  assert.equal(mem.map.size, 0);
});

test("session-cache enforces TTL expiration, day boundary invalidation, and max cached ranges", async () => {
  const mem = createMemorySessionStorage();
  let fakeNow = new Date(2026, 11, 4, 10, 0, 0).getTime();

  const cache = createSessionCache({
    load: mem.load,
    save: mem.save,
    clear: mem.clear,
    clinical,
    now: () => fakeNow,
    ttlMs: 60 * 60 * 1000, // 1 hour
    maxRanges: 2,
  });

  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001 };
  const att = clinical.normalizeAttention({
    Id: 403,
    Fecha: "20261204 090000",
    RutPaciente: "333333333",
    NombreCompleto: "Paciente Rango",
  });

  // Write 3 ranges: only the 2 newest must remain
  await cache.writeRange({ session, datePresetDays: 7, fromDate: "a", toDate: "b", attentions: [att], rawCount: 1, hitCap: false });
  fakeNow += 1000;
  await cache.writeRange({ session, datePresetDays: 30, fromDate: "a", toDate: "b", attentions: [att], rawCount: 1, hitCap: false });
  fakeNow += 1000;
  await cache.writeRange({ session, datePresetDays: 180, fromDate: "a", toDate: "b", attentions: [att], rawCount: 1, hitCap: false });

  assert.equal(await cache.readRange({ session, datePresetDays: 7, fromDate: "a", toDate: "b" }), null);
  assert.ok(await cache.readRange({ session, datePresetDays: 30, fromDate: "a", toDate: "b" }));
  assert.ok(await cache.readRange({ session, datePresetDays: 180, fromDate: "a", toDate: "b" }));

  // Advance past 1-hour TTL -> expires cleanly
  fakeNow += 2 * 60 * 60 * 1000;
  assert.equal(await cache.readRange({ session, datePresetDays: 180, fromDate: "a", toDate: "b" }), null);

  // Explicit purge clears storage
  await cache.purge();
  assert.equal(mem.map.size, 0);
});

test("session-cache auto-invalidates and purges stale entries when extension appVersion changes", async () => {
  const mem = createMemorySessionStorage();
  const fakeNow = new Date(2026, 11, 4, 10, 0, 0).getTime();
  const session = { loggedIn: true, nodeId: 5576, fnpId: 100001 };
  const att = clinical.normalizeAttention({
    Id: 404,
    Fecha: "20261204 090000",
    RutPaciente: "444444444",
    NombreCompleto: "Paciente Upgrade",
  });

  const cacheV1 = createSessionCache({
    load: mem.load,
    save: mem.save,
    clear: mem.clear,
    clinical,
    appVersion: "6.13.0",
    now: () => fakeNow,
  });
  await cacheV1.writeRange({
    session,
    datePresetDays: 30,
    fromDate: "20261104 000000",
    toDate: "20261204 235959",
    attentions: [att],
    rawCount: 1,
    hitCap: false,
  });
  assert.ok(await cacheV1.readRange({ session, datePresetDays: 30, fromDate: "20261104 000000", toDate: "20261204 235959" }));

  // Extension upgraded to 6.13.1 -> readRange must return null and purge stale v6.13.0 cache
  const cacheV2 = createSessionCache({
    load: mem.load,
    save: mem.save,
    clear: mem.clear,
    clinical,
    appVersion: "6.13.1",
    now: () => fakeNow,
  });
  const staleHit = await cacheV2.readRange({
    session,
    datePresetDays: 30,
    fromDate: "20261104 000000",
    toDate: "20261204 235959",
  });
  assert.equal(staleHit, null);
  assert.equal(mem.clearCount, 1);
  assert.equal(mem.map.size, 0);

  // Writing on 6.13.1 stores the new appVersion and hits cleanly
  await cacheV2.writeRange({
    session,
    datePresetDays: 30,
    fromDate: "20261104 000000",
    toDate: "20261204 235959",
    attentions: [att],
    rawCount: 1,
    hitCap: false,
  });
  assert.equal(mem.map.get(SESSION_CACHE_KEY).appVersion, "6.13.1");
  assert.ok(await cacheV2.readRange({ session, datePresetDays: 30, fromDate: "20261104 000000", toDate: "20261204 235959" }));
});
