((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaReliability = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  /**
   * Bounded in-memory LRU cache (never persisted to disk).
   */
  class LruCache {
    constructor(maxEntries = 80) {
      this.maxEntries = Math.max(1, Number(maxEntries) || 80);
      this._map = new Map();
    }

    get size() {
      return this._map.size;
    }

    has(key) {
      return this._map.has(key);
    }

    get(key) {
      if (!this._map.has(key)) return undefined;
      const val = this._map.get(key);
      // Promote to most-recently used
      this._map.delete(key);
      this._map.set(key, val);
      return val;
    }

    set(key, value) {
      if (this._map.has(key)) {
        this._map.delete(key);
      } else if (this._map.size >= this.maxEntries) {
        const oldestKey = this._map.keys().next().value;
        this._map.delete(oldestKey);
      }
      this._map.set(key, value);
      return this;
    }

    delete(key) {
      return this._map.delete(key);
    }

    clear() {
      this._map.clear();
    }
  }

  /**
   * Monotonic sequence gate to prevent out-of-order async responses
   * from overwriting newer UI/patient state.
   */
  class RequestGate {
    constructor() {
      this._seq = 0;
    }

    next() {
      this._seq += 1;
      return this._seq;
    }

    isCurrent(token) {
      return token === this._seq;
    }

    invalidate() {
      this._seq += 1;
    }
  }

  return {
    LruCache,
    RequestGate,
  };
});
