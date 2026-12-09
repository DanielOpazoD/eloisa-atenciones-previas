/**
 * Lazy controller wrapper for Side Panel modals.
 * Defers controller construction, DOM lookups, listener binding, and cache
 * allocation until first active use (`.open(...)` or `.get()`). Passive
 * lifecycle hooks (`close`, `isOpen`, `clearCache`, `refreshIfOpen`,
 * `refreshContext`, `closeIfAttentionChanged`) are zero-cost no-ops while
 * dormant and never instantiate the underlying modal.
 */

/**
 * Wraps a modal factory so the real modal controller is constructed on first
 * `.open(...)` or `.get()`, preserving full `.open(...)` parameter typing with
 * zero explicit `any`.
 *
 * @template {{ open: (...args: never[]) => unknown, close: () => void, isOpen: () => boolean }} T
 * @param {() => T} factory
 */
export function createLazyModal(factory) {
  /** @type {T | null} */
  let instance = null;

  /** @returns {T} */
  function get() {
    if (!instance) instance = factory();
    return instance;
  }

  return {
    get,
    isInstantiated: () => instance !== null,
    /**
     * @param {Parameters<T["open"]>} args
     * @returns {ReturnType<T["open"]>}
     */
    open: (...args) =>
      /** @type {ReturnType<T["open"]>} */ (
        /** @type {(...a: unknown[]) => unknown} */ (get().open)(...args)
      ),
    close: () => {
      if (instance) instance.close();
    },
    isOpen: () => (instance ? instance.isOpen() : false),
    clearCache: () => {
      if (instance && "clearCache" in instance && typeof instance.clearCache === "function") {
        instance.clearCache();
      }
    },
    /** @param {unknown[]} args */
    refreshIfOpen: (...args) => {
      if (instance && "refreshIfOpen" in instance && typeof instance.refreshIfOpen === "function") {
        /** @type {(...a: unknown[]) => unknown} */ (instance.refreshIfOpen)(...args);
      }
    },
    refreshContext: () => {
      if (instance && "refreshContext" in instance && typeof instance.refreshContext === "function") {
        instance.refreshContext();
      }
    },
    /** @param {unknown} att @returns {boolean} */
    closeIfAttentionChanged: (att) => {
      if (
        instance &&
        "closeIfAttentionChanged" in instance &&
        typeof instance.closeIfAttentionChanged === "function"
      ) {
        return Boolean(
          /** @type {(a: unknown) => unknown} */ (instance.closeIfAttentionChanged)(att)
        );
      }
      return false;
    },
  };
}
