import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { LruCache, RequestGate } = require("../lib/lru.js");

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
