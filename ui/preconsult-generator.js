// @ts-check
/**
 * Gathers what the panel already knows how to read about a patient and asks the
 * configured AI provider for the antecedents summary of a pre-consultation draft.
 *
 * Nothing new leaves the computer here: it is the AI assistant's de-identified
 * path (`buildAiPromptBundle` + fail-closed verification) with a fixed instruction.
 * Sources that are not ready (no SYSLAB token, no MMRAD permission, no Exalab
 * session) are left out and reported, never prompted for.
 */
import { parseSyslabOrderDate } from "./syslab-pdf-menu.js";
import { parseLooseDate } from "./clinical-sources.js";

const HISTORY_DAYS = 730;

/** @param {number[]} values */
const latest = (values) => Math.max(0, ...values.filter((ts) => Number.isFinite(ts) && ts > 0));

/**
 * @import { Attention, SanitizedSession, AiCompletionResult } from "../lib/clinical/types.js"
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {{ id: string, label: string, status: "ok" | "unavailable", count: number }} PreconsultSourceStatus
 * @typedef {ReturnType<ClinicalDomainApi["buildSourceFingerprint"]>} SourceFingerprint
 * @typedef {{ date?: string, origin?: string, link?: string }} LabOrderListing
 * @typedef {{ date?: string }} DatedSourceListing
 * @typedef {{
 *   listLabOrders: (att: Attention) => Promise<{ ok?: boolean, orders?: LabOrderListing[] } | null>,
 *   listImagingReports: (att: Attention) => Promise<{ ok?: boolean, reports?: DatedSourceListing[] } | null>,
 *   listExalabFolios?: (att: Attention) => Promise<{ ok?: boolean, folios?: DatedSourceListing[] } | null>,
 *   getLabResults: (att: Attention, opts?: { maxOrders?: number }) => Promise<{ ok?: boolean, entries?: unknown[] } | null>,
 *   getImagingReports: (att: Attention, opts?: { maxReports?: number }) => Promise<{ ok?: boolean, entries?: unknown[] } | null>,
 *   getExalabReports: (att: Attention, opts?: { maxReports?: number }) => Promise<{ ok?: boolean, entries?: unknown[] } | null>,
 * }} PreconsultClinicalSources
 * @typedef {{
 *   loadSavedConfig: (taskId?: string) => Promise<unknown>,
 *   getActiveProvider: () => { id: string, label: string, shortLabel?: string, originPattern: string },
 *   getActiveApiKey: () => string,
 *   getActiveModel: () => string,
 *   needsVaultUnlock: () => boolean,
 * }} PreconsultAiConfig
 * @typedef {{
 *   ok: true,
 *   error: string,
 *   attentions: Attention[],
 *   extraSources: {
 *     farmacosEnUso: Array<{ descripcion?: string }> | null,
 *     labs: unknown[] | null,
 *     imaging: unknown[] | null,
 *     exalab: unknown[] | null,
 *   },
 *   fingerprint: SourceFingerprint,
 *   sources: PreconsultSourceStatus[],
 * } | { ok: false, error: string }} PreconsultCollectResult
 */

/**
 * @param {{
 *   clinical: ClinicalDomainApi,
 *   callBridge: (payload: Record<string, unknown>) => Promise<{ ok?: boolean, error?: string, attentions?: unknown[] } | null>,
 *   callAiCompletion: (payload: Record<string, unknown>) => Promise<AiCompletionResult | null>,
 *   aiConfig: PreconsultAiConfig,
 *   hasAiHostPermission?: (origin: string) => Promise<boolean>,
 *   requestAiHostPermission?: (origin: string) => Promise<boolean>,
 *   loadPatientExtras?: (att: Attention) => Promise<{ farmacosEnUso?: Array<{ descripcion?: string }> } | null>,
 *   clinicalSources?: PreconsultClinicalSources | null,
 *   getSession?: () => SanitizedSession | null,
 *   onSessionLost?: (msg?: string) => void,
 *   now?: () => Date,
 * }} deps
 */
export function createPreconsultGenerator({
  clinical,
  callBridge,
  callAiCompletion,
  aiConfig,
  hasAiHostPermission = async () => true,
  requestAiHostPermission = async () => true,
  loadPatientExtras = async () => null,
  clinicalSources = null,
  getSession = () => null,
  onSessionLost = () => {},
  now = () => new Date(),
}) {
  /** @param {Attention} att @param {string} abortKey */
  async function readHistory(att, abortKey) {
    const today = now();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - HISTORY_DAYS);
    const res = await callBridge({
      action: clinical.ACTIONS.FETCH_PATIENT_HISTORY,
      idUsuario: att.idUsuario || 0,
      attentionId: att.id > 0 ? att.id : 0,
      idCita: att.idCita || 0,
      rutRaw: att.rutRaw || "",
      fromDate: clinical.formatRayenDateParam(from, false),
      toDate: clinical.formatRayenDateParam(today, true),
      abortKey,
    }).catch(() => null);
    if (!res || !res.ok) {
      if (clinical.isSessionLost(res)) onSessionLost(res?.error);
      return { ok: false, error: (res && res.error) || "No se pudo leer el historial del paciente en Eloísa.", attentions: /** @type {Attention[]} */ ([]) };
    }
    const attentions = (Array.isArray(res.attentions) ? res.attentions : [])
      .map((/** @type {unknown} */ raw) => clinical.normalizeAttention(raw))
      .filter((/** @type {Attention | null} */ a) => Boolean(a))
      .sort((a, b) => /** @type {Attention} */ (b).fechaTs - /** @type {Attention} */ (a).fechaTs);
    return { ok: true, error: "", attentions: /** @type {Attention[]} */ (attentions) };
  }

  /**
   * Reads every source. `deep` also downloads lab results and imaging report text
   * (needed to write the summary); without it only the cheap listings are read,
   * which is enough to tell whether something new appeared.
   * @param {Attention} att @param {{ deep?: boolean }} [opts]
   * @returns {Promise<PreconsultCollectResult>}
   */
  async function collect(att, { deep = true } = {}) {
    // Writing a draft and checking another one for new data never cancel each other.
    const abortKey = deep ? "preconsultHistory" : "preconsultFreshness";
    const limits = clinical.AI_SOURCE_LIMITS;
    /** @template T @param {Promise<T> | T} promise @returns {Promise<T | null>} */
    const guard = (promise) => Promise.resolve(promise).catch(() => null);
    const [history, extras, labList, imagingList, exalabList] = await Promise.all([
      readHistory(att, abortKey),
      guard(loadPatientExtras(att)),
      clinicalSources ? guard(clinicalSources.listLabOrders(att)) : null,
      clinicalSources ? guard(clinicalSources.listImagingReports(att)) : null,
      clinicalSources && clinicalSources.listExalabFolios ? guard(clinicalSources.listExalabFolios(att)) : null,
    ]);
    if (!history.ok) return { ok: false, error: history.error };

    const farmacos = extras && Array.isArray(extras.farmacosEnUso) ? extras.farmacosEnUso : null;
    const labOrders = labList && labList.ok ? labList.orders || [] : null;
    const imagingReports = imagingList && imagingList.ok ? imagingList.reports || [] : null;
    const exalabFolios = exalabList && exalabList.ok ? exalabList.folios || [] : null;

    /** @type {unknown[] | null} */
    let labs = null;
    /** @type {unknown[] | null} */
    let imaging = null;
    /** @type {unknown[] | null} */
    let exalab = null;
    if (deep && clinicalSources) {
      const [labRes, imagingRes, exalabRes] = await Promise.all([
        labOrders && labOrders.length ? guard(clinicalSources.getLabResults(att, { maxOrders: limits.labOrders })) : null,
        imagingReports && imagingReports.length
          ? guard(clinicalSources.getImagingReports(att, { maxReports: limits.imagingReports }))
          : null,
        exalabFolios && exalabFolios.length
          ? guard(clinicalSources.getExalabReports(att, { maxReports: limits.exalabReports }))
          : null,
      ]);
      labs = labRes && labRes.ok ? labRes.entries || [] : labOrders ? [] : null;
      imaging = imagingRes && imagingRes.ok ? imagingRes.entries || [] : imagingReports ? [] : null;
      exalab = exalabRes && exalabRes.ok ? exalabRes.entries || [] : exalabFolios ? [] : null;
    }

    const fingerprint = clinical.buildSourceFingerprint({
      attentions: history.attentions,
      appointment: att,
      labs: labOrders && { count: labOrders.length, lastTs: latest(labOrders.map((order) => parseSyslabOrderDate(order))) },
      imaging:
        imagingReports && {
          count: imagingReports.length,
          lastTs: latest(imagingReports.map((report) => parseLooseDate(report.date))),
        },
      exalab:
        exalabFolios && {
          count: exalabFolios.length,
          lastTs: latest(exalabFolios.map((folio) => parseLooseDate(folio.date))),
        },
      farmacos: farmacos && farmacos.map((item) => item.descripcion || ""),
    });

    /** @type {PreconsultSourceStatus[]} */
    const sources = [
      { id: "atenciones", label: "Atenciones previas", status: "ok", count: fingerprint.att.n },
      farmacos
        ? { id: "farmacos", label: "Fármacos en uso", status: "ok", count: farmacos.length }
        : { id: "farmacos", label: "Fármacos en uso", status: "unavailable", count: 0 },
      labOrders
        ? { id: "laboratorio", label: "Laboratorio (SYSLAB)", status: "ok", count: labOrders.length }
        : { id: "laboratorio", label: "Laboratorio (SYSLAB)", status: "unavailable", count: 0 },
      imagingReports
        ? { id: "imagenes", label: "Imágenes (MMRAD)", status: "ok", count: imagingReports.length }
        : { id: "imagenes", label: "Imágenes (MMRAD)", status: "unavailable", count: 0 },
      exalabFolios
        ? { id: "exalab", label: "Laboratorio (Exalab)", status: "ok", count: exalabFolios.length }
        : { id: "exalab", label: "Laboratorio (Exalab)", status: "unavailable", count: 0 },
    ];

    return {
      ok: true,
      error: "",
      attentions: history.attentions,
      extraSources: { farmacosEnUso: farmacos, labs, imaging, exalab },
      fingerprint,
      sources,
    };
  }

  /**
   * @param {Attention} att
   * @returns {Promise<{ ok: true, text: string, fingerprint: SourceFingerprint, sources: PreconsultSourceStatus[], model: string } |
   *   { ok: false, code: string, error: string }>}
   */
  async function generate(att) {
    await aiConfig.loadSavedConfig("summary");
    const provider = aiConfig.getActiveProvider();
    const apiKey = aiConfig.getActiveApiKey();
    if (!apiKey) {
      return {
        ok: false,
        code: "needs-key",
        error: aiConfig.needsVaultUnlock()
          ? "Desbloquea tus claves API en el Asistente IA para generar el resumen."
          : `Configura tu clave API de ${provider.label} en el Asistente IA para generar el resumen.`,
      };
    }
    const granted =
      (await hasAiHostPermission(provider.originPattern).catch(() => false)) ||
      (await requestAiHostPermission(provider.originPattern).catch(() => false));
    if (!granted) {
      return { ok: false, code: "needs-permission", error: `Falta autorizar el acceso a ${provider.originPattern}.` };
    }

    const collected = await collect(att, { deep: true });
    if (!collected.ok) return { ok: false, code: "error", error: collected.error || "No se pudieron leer las fuentes." };
    const previous = collected.attentions.filter((item) => !item.isScheduledOnly);
    if (!previous.length) {
      return {
        ok: false,
        code: "no-history",
        error: "Sin atenciones previas en los últimos 2 años: escribe los antecedentes a mano.",
      };
    }

    const bundle = clinical.buildAiPromptBundle({
      attentions: previous,
      session: getSession(),
      taskId: "summary",
      customInstruction: clinical.PRECONSULT_INSTRUCTION,
      includeAntecedentes: true,
      extraSources: collected.extraSources,
    });
    if (!bundle.verification.safe) {
      return {
        ok: false,
        code: "blocked",
        error: `Envío bloqueado: ${bundle.verification.violations[0] || "se detectó un dato identificatorio residual."}`,
      };
    }

    const model = aiConfig.getActiveModel();
    /** @type {AiCompletionResult | null} */
    let res = null;
    try {
      res = await callAiCompletion({
        provider: provider.id,
        apiKey,
        model,
        systemPrompt: bundle.systemPrompt,
        userPrompt: bundle.userPrompt,
        maxTokens: 1500,
        temperature: 0.2,
      });
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : String(err);
      return { ok: false, code: "error", error: clinical.sanitizeErrorMessage(message, apiKey) };
    }
    if (!res || !res.ok || !String(res.text || "").trim()) {
      return { ok: false, code: "error", error: (res && res.error) || `No se pudo consultar ${provider.label}.` };
    }
    return {
      ok: true,
      text: String(res.text).trim(),
      fingerprint: collected.fingerprint,
      sources: collected.sources,
      model: `${provider.shortLabel || provider.label} · ${res.model || model}`,
    };
  }

  /**
   * Reasons a saved draft no longer matches the patient's data (empty when it does,
   * or when the sources could not be read).
   * @param {Attention} att
   * @param {{ fingerprint?: SourceFingerprint } | null | undefined} draft
   * @returns {Promise<string[]>}
   */
  async function checkFreshness(att, draft) {
    if (!draft || !draft.fingerprint) return [];
    const collected = await collect(att, { deep: false }).catch(() => null);
    if (!collected || !collected.ok) return [];
    return clinical.diffSourceFingerprint(draft.fingerprint, collected.fingerprint);
  }

  return { collect, generate, checkFreshness };
}
