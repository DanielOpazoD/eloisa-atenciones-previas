((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaReliability = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  /**
   * Bounded in-memory LRU cache (never persisted to disk).
   * Supports an optional `onEvict(value, key)` hook for releasing resources
   * such as Blob object URLs on eviction, overwrite, delete, or clear.
   * @template [K=unknown]
   * @template [V=unknown]
   */
  class LruCache {
    /** @param {number} [maxEntries] @param {{ onEvict?: (val: V, key: K) => void }} [options] */
    constructor(maxEntries = 80, options = {}) {
      this.maxEntries = Math.max(1, Number(maxEntries) || 80);
      this._onEvict =
        options && typeof options.onEvict === "function" ? options.onEvict : null;
      /** @type {Map<K, V>} */
      this._map = new Map();
    }

    /** @param {V} value @param {K} key */
    _notifyEvict(value, key) {
      if (!this._onEvict) return;
      try {
        this._onEvict(value, key);
      } catch {
        // Never allow cleanup callback to break cache operations
      }
    }

    get size() {
      return this._map.size;
    }

    /** @param {K} key */
    has(key) {
      return this._map.has(key);
    }

    /** @param {K} key @returns {V | undefined} */
    get(key) {
      if (!this._map.has(key)) return undefined;
      const val = /** @type {V} */ (this._map.get(key));
      // Promote to most-recently used
      this._map.delete(key);
      this._map.set(key, val);
      return val;
    }

    /** @param {K} key @param {V} value */
    set(key, value) {
      if (this._map.has(key)) {
        const prev = /** @type {V} */ (this._map.get(key));
        this._map.delete(key);
        if (prev !== value) this._notifyEvict(prev, key);
      } else if (this._map.size >= this.maxEntries) {
        const oldest = this._map.keys().next();
        if (!oldest.done) {
          const oldestKey = oldest.value;
          const oldestVal = /** @type {V} */ (this._map.get(oldestKey));
          this._map.delete(oldestKey);
          this._notifyEvict(oldestVal, oldestKey);
        }
      }
      this._map.set(key, value);
      return this;
    }

    /** @param {K} key */
    delete(key) {
      if (!this._map.has(key)) return false;
      const prev = /** @type {V} */ (this._map.get(key));
      this._map.delete(key);
      this._notifyEvict(prev, key);
      return true;
    }

    clear() {
      if (this._onEvict) {
        for (const [key, val] of this._map.entries()) {
          this._notifyEvict(val, key);
        }
      }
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

    /** @param {number} token */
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
