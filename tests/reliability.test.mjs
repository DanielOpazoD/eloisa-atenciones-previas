import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");
const Contracts = require("../lib/rayen-contracts.js");

test("LruCache evicts least-recently used entries when full", () => {
  const cache = new LruCache(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.size, 3);

  // Access "a" so "b" becomes least recently used
  assert.equal(cache.get("a"), 1);
  cache.set("d", 4);

  assert.equal(cache.size, 3);
  assert.equal(cache.has("b"), false);
  assert.equal(cache.has("a"), true);
  assert.equal(cache.has("c"), true);
  assert.equal(cache.has("d"), true);
});

test("LruCache updates existing keys without growing size", () => {
  const cache = new LruCache(2);
  cache.set(10, "old");
  cache.set(20, "two");
  cache.set(10, "new");
  cache.set(30, "three");

  assert.equal(cache.size, 2);
  assert.equal(cache.get(10), "new");
  assert.equal(cache.has(20), false);
  assert.equal(cache.get(30), "three");
});

test("RequestGate invalidates out-of-order async requests cleanly", async () => {
  const gate = new RequestGate();
  const applied = [];

  async function simulatedLoad(label, delayMs) {
    const token = gate.next();
    await new Promise((r) => setTimeout(r, delayMs));
    if (!gate.isCurrent(token)) return;
    applied.push(label);
  }

  // First request is slower than second request; only second must apply
  const p1 = simulatedLoad("patient-A-stale", 40);
  const p2 = simulatedLoad("patient-B-fresh", 5);
  await Promise.all([p1, p2]);

  assert.deepEqual(applied, ["patient-B-fresh"]);

  // Explicit invalidate discards any in-flight work
  const t3 = gate.next();
  gate.invalidate();
  assert.equal(gate.isCurrent(t3), false);
});

test("LruCache fires onEvict on overflow, overwrite, delete, and clear", () => {
  const evicted = [];
  const cache = new LruCache(2, {
    onEvict: (val, key) => evicted.push(`${key}:${val}`),
  });

  cache.set("a", "url-a");
  cache.set("b", "url-b");
  cache.set("a", "url-a2"); // overwrite
  cache.set("c", "url-c"); // evicts "b"
  cache.delete("a"); // explicit delete
  cache.clear(); // evicts "c"

  assert.deepEqual(evicted, ["a:url-a", "b:url-b", "a:url-a2", "c:url-c"]);
});

test("EloisaContracts provides canonical Rayen API & domain helpers", () => {
  assert.equal(Contracts.computeIsOpenAttention({ estadoAtencion: 1, idEstadoPacienteCita: 4 }), true);
  assert.equal(Contracts.computeIsOpenAttention({ estadoAtencion: 1, idEstadoPacienteCita: 5 }), false);
  assert.equal(Contracts.computeIsOpenAttention({ estadoAtencion: 2, idEstadoPacienteCita: 5 }), false);
  assert.equal(Contracts.computeIsOpenAttention({ estadoAtencion: 4, idEstadoPacienteCita: 11 }), false);

  assert.equal(Contracts.extractUserIdFromRecord({ IdUsuarioAps: 777 }), 777);
  assert.equal(Contracts.extractUserIdFromRecord([{ idUsuario: 888 }]), 888);
  assert.equal(Contracts.extractUserIdFromRecord(null), 0);

  const win = Contracts.buildDayWindowAroundRayenDate("20261203 005200", 1);
  assert.deepEqual(win, {
    fromDate: "20261202 000000",
    toDate: "20261204 235959",
  });

  const std = Contracts.buildHistorialPayload({
    nodeId: 10,
    fnpId: 20,
    fromDate: "20261101 000000",
    toDate: "20261201 235959",
    mode: "standard",
  });
  assert.equal(std.TraerRecetas, true);
  assert.equal(std.TraerOrdenesAtencionInterna, true);
  assert.equal(std.IdNodo, 10);

  const light = Contracts.buildHistorialPayload({
    nodeId: 10,
    fnpId: 20,
    fromDate: "20261101 000000",
    toDate: "20261201 235959",
    mode: "lightweight",
  });
  assert.equal(light.TraerRecetas, false);
  assert.equal(light.TraerDiagnosticos, true);
});
