// @ts-check
/**
 * Search box of the list. Free text filters what is loaded; a likely RUN also offers to
 * look the patient up across all of Eloísa (outside the clinician's own list).
 *
 * Owns the input, its clear button and the RUN lookup bar, so "empty the box" and
 * "show the lookup offer" are written once. Zero direct extension API calls.
 */

/**
 * @param {{
 *   dom: {
 *     searchInput: HTMLInputElement,
 *     btnClearSearch: HTMLElement,
 *     rutLookupBar?: HTMLElement | null,
 *     btnLookupByRut: HTMLButtonElement,
 *     rutLookupLabel: HTMLElement,
 *     rutLookupHint?: HTMLElement | null,
 *   },
 *   store: { state: ReturnType<typeof import("./store.js").createStore>["state"] },
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   lookupPatient: (rawQuery: string) => Promise<{ ok?: boolean } | null | undefined>,
 *   onPatientFound?: () => void,
 * }} deps
 */
export function createSearchBar({ dom, store, clinical: C, lookupPatient, onPatientFound = () => {} }) {
  const { state } = store;
  let lookupLoading = false;

  const query = () => String(dom.searchInput.value || "");

  function hideHint() {
    if (!dom.rutLookupHint) return;
    dom.rutLookupHint.textContent = "";
    dom.rutLookupHint.classList.add("hidden");
    dom.rutLookupHint.classList.remove("is-error");
  }

  /**
   * Shows the "Buscar RUN … en todo Eloísa" offer for a likely RUN that is not the patient
   * already on screen, with a gentle check-digit hint.
   */
  function syncLookup(rawQuery = query()) {
    if (!dom.rutLookupBar) return;
    const text = String(rawQuery || "").trim();
    const isLikely = Boolean(state.session?.loggedIn) && C.isLikelyRutQuery(text);
    const currentPatientRut = state.mode === "patientHistory" ? state.patientContext?.rutRaw || "" : "";
    const queryRut = isLikely ? C.normalizeRut(text) : "";
    const show = isLikely && (!currentPatientRut || queryRut !== currentPatientRut);

    dom.rutLookupBar.classList.toggle("hidden", !show);
    if (!show) {
      hideHint();
      return;
    }

    const formatted = C.formatRut(queryRut);
    dom.btnLookupByRut.disabled = lookupLoading;
    dom.rutLookupLabel.textContent = lookupLoading
      ? `Buscando RUN ${formatted} en Eloísa…`
      : `Buscar RUN ${formatted} en todo Eloísa`;

    if (!lookupLoading && dom.rutLookupHint) {
      if (!C.isValidChileanRut(text)) {
        dom.rutLookupHint.textContent = "Verifica el dígito verificador (igual puedes intentar buscar).";
        dom.rutLookupHint.classList.remove("hidden", "is-error");
      } else if (!dom.rutLookupHint.classList.contains("is-error")) {
        dom.rutLookupHint.textContent = "";
        dom.rutLookupHint.classList.add("hidden");
      }
    }
  }

  /**
   * Progress and errors of a running lookup (reported by the data loader).
   * @param {{ loading: boolean, error?: string }} status
   */
  function setLookupStatus({ loading, error = "" }) {
    lookupLoading = Boolean(loading);
    syncLookup();
    if (!dom.rutLookupHint) return;
    if (error) {
      dom.rutLookupHint.textContent = error;
      dom.rutLookupHint.classList.remove("hidden");
      dom.rutLookupHint.classList.add("is-error");
    } else if (!loading) {
      dom.rutLookupHint.classList.remove("is-error");
      syncLookup();
    }
  }

  /** Empties the box (the caller decides whether the list filter changes too). */
  function clear() {
    dom.searchInput.value = "";
    dom.btnClearSearch.classList.add("hidden");
    syncLookup("");
  }

  /** @param {string} text */
  function setQuery(text) {
    dom.searchInput.value = text;
    dom.btnClearSearch.classList.toggle("hidden", !text);
    syncLookup(text);
  }

  /** @param {string} [rawQuery] */
  async function lookupByRut(rawQuery = query()) {
    if (lookupLoading || !state.session?.loggedIn) return;
    const res = await lookupPatient(rawQuery);
    if (res && res.ok) {
      clear();
      onPatientFound();
    }
  }

  /**
   * @param {{ onInput: () => void, onCleared: () => void }} handlers
   *   onInput runs (debounced by the caller) after every keystroke; onCleared after the clear button.
   */
  function bind({ onInput, onCleared }) {
    dom.searchInput.addEventListener("input", () => {
      dom.btnClearSearch.classList.toggle("hidden", !dom.searchInput.value);
      if (dom.rutLookupHint) dom.rutLookupHint.classList.remove("is-error");
      syncLookup();
      onInput();
    });
    dom.searchInput.addEventListener("keydown", (/** @type {KeyboardEvent} */ e) => {
      if (e.key === "Enter" && C.isLikelyRutQuery(query())) {
        e.preventDefault();
        lookupByRut();
      }
    });
    dom.btnLookupByRut.addEventListener("click", () => lookupByRut());
    dom.btnClearSearch.addEventListener("click", () => {
      clear();
      onCleared();
      dom.searchInput.focus();
    });
  }

  return { syncLookup, setLookupStatus, clear, setQuery, lookupByRut, bind, focus: () => dom.searchInput.focus() };
}
