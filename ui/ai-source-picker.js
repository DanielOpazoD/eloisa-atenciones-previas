/**
 * Source picker of the AI assistant: one checkbox per clinical source with the
 * tokens it adds, lazy loading of the optional services and a remembered choice.
 *
 * The picker only gathers raw data; de-identification and the fail-closed PHI check
 * stay in `lib/clinical/ai-context.js`. Sources are read fail-closed too: a service
 * that is not ready is reported next to its checkbox and simply left out.
 * Strictly XSS-safe (`el`, `textContent`); zero direct extension API calls.
 */
import { el } from "./dom.js";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {"farmacos" | "laboratorio" | "imagenes"} ReaderId
 * @typedef {{ id: string, label: string, hint: string }} AiContextSourceItem
 * @typedef {{ status: string, items: unknown[], reason: string }} SourceEntryState
 * @typedef {{ ok: true, items: unknown[] } | { ok: false, reason: string }} SourceReadResult
 * @typedef {{ sourceTokens?: Record<string, number>, tokenEstimate?: number } | null} AiPromptBundleSummary
 */

const idle = () => ({ status: "idle", items: /** @type {unknown[]} */ ([]), reason: "" });
/** @param {number | null | undefined} n */
const formatTokens = (n) => `~${Number(n || 0).toLocaleString("es-CL")}`;

/**
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   loadExtras?: (att: Attention) => Promise<{ farmacosEnUso?: unknown[] } | null>,
 *   clinicalSources?: {
 *     getLabResults: (att: Attention, opts?: { maxOrders?: number }) => Promise<{ ok: boolean, entries?: unknown[], reason?: string } | null>,
 *     getImagingReports: (att: Attention, opts?: { maxReports?: number }) => Promise<{ ok: boolean, entries?: unknown[], reason?: string } | null>,
 *   } | null,
 *   loadStoredValue?: (key: string) => Promise<unknown>,
 *   saveStoredValue?: (key: string, value: unknown) => unknown,
 *   onChange?: (info: { userToggled: boolean }) => void,
 * }} deps
 */
export function createAiSourcePicker({
  clinical,
  loadExtras = async () => null,
  clinicalSources = null,
  loadStoredValue = async () => undefined,
  saveStoredValue = () => {},
  onChange = () => {},
}) {
  const sources = clinical.AI_CONTEXT_SOURCES;
  const limits = clinical.AI_SOURCE_LIMITS;
  let selected = new Set(clinical.normalizeAiSourceSelection(undefined));
  let prefsLoaded = false;
  /** @type {Attention | null} */
  let att = null;
  let patientKey = "";
  let epoch = 0;
  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();
  /** @type {Record<string, SourceEntryState>} */
  let data = { farmacos: idle(), laboratorio: idle(), imagenes: idle() };

  async function loadPreferences() {
    if (prefsLoaded) return;
    prefsLoaded = true;
    try {
      const saved = await loadStoredValue(clinical.AI_SOURCES_STORAGE_KEY);
      if (Array.isArray(saved)) selected = new Set(clinical.normalizeAiSourceSelection(saved));
    } catch {
      // Keep the defaults when storage is unavailable.
    }
  }

  /**
   * New patient → drop everything read for the previous one.
   * @param {Attention | null} nextAtt
   * @param {string} key
   */
  function setPatient(nextAtt, key) {
    att = nextAtt;
    if (key === patientKey) return;
    patientKey = key;
    epoch += 1;
    data = { farmacos: idle(), laboratorio: idle(), imagenes: idle() };
  }

  /** @type {Record<ReaderId, (target: Attention) => Promise<SourceReadResult>>} */
  const READERS = {
    farmacos: async (target) => {
      const extras = await loadExtras(target);
      if (!extras) return { ok: false, reason: "No se pudo leer el registro de fármacos en uso" };
      return { ok: true, items: Array.isArray(extras.farmacosEnUso) ? extras.farmacosEnUso : [] };
    },
    laboratorio: async (target) => {
      if (!clinicalSources) return { ok: false, reason: "SYSLAB no disponible" };
      const res = await clinicalSources.getLabResults(target, { maxOrders: limits.labOrders });
      return res && res.ok ? { ok: true, items: res.entries || [] } : { ok: false, reason: res?.reason || "SYSLAB no disponible" };
    },
    imagenes: async (target) => {
      if (!clinicalSources) return { ok: false, reason: "MMRAD no disponible" };
      const res = await clinicalSources.getImagingReports(target, { maxReports: limits.imagingReports });
      return res && res.ok ? { ok: true, items: res.entries || [] } : { ok: false, reason: res?.reason || "MMRAD no disponible" };
    },
  };

  /** Reads the ticked sources that have not been read yet for this patient. */
  function ensureLoaded() {
    const run = readPendingSources();
    inFlight.add(run);
    run.finally(() => inFlight.delete(run));
    return run;
  }

  /** Resolves once every read in progress has finished (used before sending or copying). */
  async function whenSettled() {
    while (inFlight.size) await Promise.all([...inFlight]);
  }

  async function readPendingSources() {
    if (!att) return;
    const target = att;
    const callEpoch = epoch;
    const pending = /** @type {ReaderId[]} */ (Object.keys(READERS)).filter(
      (id) => selected.has(id) && data[id].status === "idle"
    );
    if (!pending.length) return;
    for (const id of pending) data[id] = { ...idle(), status: "loading" };
    onChange({ userToggled: false });
    await Promise.all(
      pending.map(async (id) => {
        /** @type {SourceReadResult} */
        let result;
        try {
          result = await READERS[id](target);
        } catch {
          result = { ok: false, reason: "No se pudo consultar esta fuente" };
        }
        if (callEpoch !== epoch) return;
        data[id] = result.ok
          ? { status: "ready", items: result.items, reason: "" }
          : { status: "unavailable", items: [], reason: result.reason };
        onChange({ userToggled: false });
      })
    );
  }

  /** @param {string} id @param {boolean} on */
  function toggle(id, on) {
    if (on) selected.add(id);
    else selected.delete(id);
    try {
      saveStoredValue(clinical.AI_SOURCES_STORAGE_KEY, clinical.normalizeAiSourceSelection([...selected]));
    } catch {
      // The choice still applies to this session.
    }
    onChange({ userToggled: true });
    if (on) ensureLoaded();
  }

  /** @param {ReaderId} id */
  const ready = (id) => (selected.has(id) && data[id].status === "ready" ? data[id].items : null);

  /** Options for `clinical.buildAiPromptBundle` reflecting the ticked, readable sources. */
  function getBundleOptions() {
    return {
      includeAntecedentes: selected.has("antecedentes"),
      extraSources: { farmacosEnUso: ready("farmacos"), labs: ready("laboratorio"), imaging: ready("imagenes") },
    };
  }

  function isLoading() {
    return Object.keys(READERS).some((id) => selected.has(id) && data[id].status === "loading");
  }

  /** @param {AiContextSourceItem} source @param {number} tokens */
  function describe(source, tokens) {
    if (!selected.has(source.id)) return { meta: "", state: "off", note: "" };
    const entry = data[source.id];
    if (entry?.status === "loading" || entry?.status === "idle") return { meta: "cargando…", state: "loading", note: "" };
    if (entry?.status === "unavailable") {
      return { meta: "no disponible", state: "unavailable", note: `${source.label}: ${entry.reason}` };
    }
    return tokens > 0
      ? { meta: formatTokens(tokens), state: "ready", note: "" }
      : { meta: "sin datos", state: "empty", note: "" };
  }

  /**
   * The "Fuentes" row: checkboxes with per-source tokens and the total of the prompt.
   * @param {AiPromptBundleSummary} bundle result of `buildAiPromptBundle` (may be null while loading)
   */
  function buildRow(bundle) {
    const perSource = bundle?.sourceTokens || {};
    /** @type {string[]} */
    const notes = [];
    const chips = sources.map((/** @type {AiContextSourceItem} */ source) => {
      const { meta, state, note } = describe(source, Number(perSource[source.id] || 0));
      if (note) notes.push(note);
      return el(
        "label",
        {
          className: `ai-source-chip is-${state}`,
          title: note || source.hint,
        },
        [
          el("input", {
            type: "checkbox",
            checked: selected.has(source.id),
            dataset: { aiSource: source.id },
            onChange: (/** @type {Event} */ event) =>
              toggle(source.id, Boolean(/** @type {HTMLInputElement} */ (event.target).checked)),
          }),
          el("span", { className: "ai-source-name", text: source.label }),
          meta && el("span", { className: "ai-source-meta", text: meta }),
        ]
      );
    });

    return el("div", { className: "ai-sources", dataset: { aiSources: "1" } }, [
      el("div", { className: "ai-sources-row", role: "group", "aria-label": "Fuentes clínicas incluidas" }, [
        el("span", { className: "ai-sources-label", text: "Fuentes" }),
        ...chips,
        el("span", {
          className: "ai-sources-total",
          title: "Tokens aproximados del envío completo (instrucciones + datos clínicos)",
          dataset: { aiTokens: String(bundle?.tokenEstimate || 0) },
          text: `${formatTokens(bundle?.tokenEstimate)} tok`,
        }),
      ]),
      notes.length > 0 && el("div", { className: "ai-sources-note", text: notes.join(" · ") }),
    ]);
  }

  return { loadPreferences, setPatient, ensureLoaded, whenSettled, getBundleOptions, isLoading, buildRow };
}
