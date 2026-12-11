import { formatRut } from "../lib/clinical/formatters.js";
import {
  validateExalabBridgeToken,
  buildExalabAnamnesisExcerpt,
} from "../lib/clinical/exalab-bridge.js";
import { createFocusRestorer } from "./dom.js";
import {
  queryExalabModalDom,
  getDefaultExalabDateRange,
  renderExalabConfigDrawer,
  buildExalabFolioRows,
  formatExalabFoliosStatus,
  buildExalabJoinedReportOptions,
  syncExalabModalControls,
  handleExalabTabTrap,
} from "./exalab-results-view.js";
import {
  EXALAB_HOME_URL,
  EXALAB_ORIGIN_PATTERN,
  checkExalabSession,
  exalabErrorCode,
  exalabErrorMessage,
  exalabRut,
  fetchExalabPdf,
  fetchExalabReport,
  searchExalab,
  validExalabDate,
} from "./exalab-client.js";
import { formatExalabBridgeErrorForClinician } from "./exalab-reconnect-card.js";
import { createExalabReconnectController } from "./exalab-reconnect-controller.js";
import {
  requestExalabCookiePermission,
  subscribeExalabSessionSynced,
} from "./bridge.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { ExalabExam } from "./exalab-client.js"
 * @typedef {Attention | null | undefined} ExalabAttentionLike
 * @typedef {{ id: unknown, rut: string, lifetime: AbortController }} ExalabSelection
 */

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   openExternalUrl: (url: string) => void,
 *   openPdfBytes: (report: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: Parameters<ReturnType<typeof import("./pdf-bundle.js").createPdfBundler>["openMerged"]>[0]) => unknown) | null,
 *   client?: {
 *     checkExalabSession?: () => Promise<void>,
 *     searchExalab?: (opts: { rut: string, from: string, to: string, signal: AbortSignal }) => Promise<ExalabExam[]>,
 *     searchExalabAll?: (opts: { rut: string, signal: AbortSignal }) => Promise<ExalabExam[]>,
 *     fetchExalabPdf?: (opts: { exam: ExalabExam, rut: string, signal: AbortSignal }) => Promise<Uint8Array>,
 *     fetchExalabReport?: (opts: { exam: ExalabExam, rut: string, signal: AbortSignal }) => Promise<{ bytes: Uint8Array, text: string }>,
 *     syncBridgeSession?: () => Promise<{ ok: boolean, code: string, error?: string }>,
 *     getLastTransportNote?: () => string,
 *     exalabErrorCode?: (error: unknown) => string,
 *   } | null,
 *   configStore?: ReturnType<typeof import("./exalab-config-store.js").createExalabConfigStore> | null,
 *   requestCookiePermission?: (() => Promise<boolean>) | null,
 *   subscribeSessionSynced?: ((cb: (ev: { ok?: boolean, code?: string, localSessionReady?: boolean, auto?: boolean }) => void) => (() => void)) | null,
 *   clinical?: { canEditAttentionAnamnesis?: (att: import("../lib/clinical/types.js").Attention | null | undefined, session: import("../lib/clinical/types.js").SanitizedSession | null | undefined) => boolean } | null,
 *   onSendToAnamnesisEditor?: ((att: import("../lib/clinical/types.js").Attention | null | undefined, draftText: string, sourceLabel?: string) => void) | null,
 *   onCopy?: ((text: string, msg: string) => Promise<void> | void) | null,
 *   onConfigChanged?: (() => void) | null,
 *   onBridgeEvent?: ((event: { ok: boolean, configured?: boolean, code?: string, detail?: string }) => void) | null,
 *   showToast?: ((msg: string) => void) | null,
 * }} deps
 */
export function createExalabModal({
  modalEl,
  requestPermission,
  openExternalUrl,
  openPdfBytes,
  openMergedPdf = null,
  client = null,
  configStore = null,
  requestCookiePermission = null,
  subscribeSessionSynced = null,
  clinical = null,
  onSendToAnamnesisEditor = null,
  onCopy = null,
  onConfigChanged = null,
  onBridgeEvent = null,
  showToast = null,
}) {
  const exalabClient = { checkExalabSession, searchExalab, fetchExalabPdf, fetchExalabReport, exalabErrorCode, ...(client || {}) };
  const focus = createFocusRestorer();
  const dom = queryExalabModalDom(modalEl);
  const { form, fromInput, toInput, status, results } = dom;
  /** @type {ExalabSelection | null} */ let selection = null;
  /** @type {ExalabAttentionLike} */ let currentAtt = null;
  /** @type {SanitizedSession | null} */ let currentSession = null;
  /** @type {Map<string, string>} */ const verifiedExcerptCache = new Map();
  let busy = false;
  let configExpanded = false;
  let configHealthMsg = "";
  /** @type {"info" | "ok" | "error"} */ let configHealthTone = "info";
  /** @type {ExalabExam[]} */ let listedFolios = [];
  /** @type {ExalabExam[]} */ let outOfRangeFolios = [];

  /** @param {ExalabAttentionLike} att */
  const patientRut = (att) => exalabRut(att?.rutRaw || att?.rutFormatted);
  /** @param {string} text */
  const say = (text, isError = false) => {
    status.classList.toggle("exalab-error", isError);
    status.textContent = text;
  };
  const activeMode = () => (configStore ? configStore.getMode() : "direct");
  const activeOriginPattern = () =>
    configStore ? configStore.getActiveOriginPattern() : EXALAB_ORIGIN_PATTERN;

  const reconnect = createExalabReconnectController({
    hostEl: dom.reconnectHost,
    insertBeforeEl: status,
    configStore,
    syncBridgeSession:
      typeof exalabClient.syncBridgeSession === "function"
        ? () => /** @type {() => Promise<{ ok: boolean, code: string, error?: string }>} */ (exalabClient.syncBridgeSession)()
        : null,
    checkDirectSession: () => checkExalabSession(),
    requestCookiePermission: requestCookiePermission || requestExalabCookiePermission,
    subscribeSessionSynced: subscribeSessionSynced || subscribeExalabSessionSynced,
    openExternalUrl,
    onCopy,
    onReconnected: ({ message }) => {
      configExpanded = false;
      configHealthMsg = "";
      renderConfigDrawer();
      if (selection?.rut && validExalabDate(fromInput.value) && validExalabDate(toInput.value) && fromInput.value <= toInput.value) {
        void runPortalOperation(message, async (active) => {
          await performSearch(active, { from: fromInput.value, to: toInput.value, prefix: message });
        });
      } else {
        say(message);
      }
    },
    onSwitchedToDirect: () => {
      configExpanded = false;
      configHealthMsg = "";
      onConfigChanged?.();
      say("Modo Chrome local activo.");
      syncControls();
    },
    onBridgeEvent,
    showToast,
  });

  function renderConfigDrawer() {
    renderExalabConfigDrawer(dom, {
      configStore,
      configExpanded,
      activeMode: activeMode(),
      busy,
      configHealthMsg,
      configHealthTone,
      onModeChange: (mode) => {
        configStore?.setMode(mode);
        configHealthMsg = "";
        renderConfigDrawer();
      },
      onRestoreDefaultUrl: () => {
        configStore?.restoreDefaultUrl();
        renderConfigDrawer();
      },
      onSaveConfig: () => void handleSaveAndCheckConfig(),
      onTestHealth: () => void handleTestBridgeHealth(),
      onClearToken: () => void handleClearToken(),
    });
  }

  function syncControls() {
    syncExalabModalControls(dom, {
      busy,
      hasValidRut: Boolean(selection?.rut),
      listedCount: listedFolios.length,
      outOfRangeCount: outOfRangeFolios.length,
      canBundle: typeof openMergedPdf === "function",
    });
    renderConfigDrawer();
  }

  function canSendToAnamnesis() {
    return Boolean(
      typeof onSendToAnamnesisEditor === "function" &&
        currentAtt &&
        typeof clinical?.canEditAttentionAnamnesis === "function" &&
        clinical.canEditAttentionAnamnesis(currentAtt, currentSession)
    );
  }

  function close() {
    if (!selection) return;
    selection.lifetime.abort();
    selection = null;
    currentAtt = null;
    currentSession = null;
    verifiedExcerptCache.clear();
    busy = false;
    configExpanded = false;
    configHealthMsg = "";
    reconnect.hide();
    modalEl.classList.add("hidden");
    dom.patientLabel.textContent = "";
    results.replaceChildren();
    listedFolios = [];
    outOfRangeFolios = [];
    syncControls();
    toInput.removeAttribute("aria-invalid");
    say("");
    focus.restore();
  }

  /** @param {string} code */
  function reportBridgeFailure(code) {
    const detail =
      code === "EXALAB_SESSION_EXPIRED"
        ? "Sesión caducada (ClaveÚnica)"
        : code === "EXALAB_AUTH_ERROR"
          ? "Token inválido"
          : "Sin conexión";
    onBridgeEvent?.({ ok: false, configured: true, code: code || "EXALAB_ERROR", detail });
  }

  /** @param {ExalabAttentionLike} [att] @param {SanitizedSession | null} [session] @param {{ openConfig?: boolean, autoReconnect?: boolean }} [opts] */
  function open(att = null, session = null, { openConfig = false, autoReconnect = false } = {}) {
    close();
    focus.capture();
    if (openConfig && configStore) configExpanded = true;
    currentAtt = att || null;
    currentSession = session || null;
    selection = { id: att?.id, rut: patientRut(att), lifetime: new AbortController() };
    const active = selection;
    form.closest("search")?.classList.toggle("hidden", !att);
    const range = getDefaultExalabDateRange();
    fromInput.value = range.from;
    toInput.value = range.to;
    dom.patientLabel.textContent = [att?.patientName, selection.rut && formatRut(selection.rut)].filter(Boolean).join(" · ");
    const invalidPatient = Boolean(att && !selection.rut);
    say(invalidPatient ? "La atención requiere un RUT válido para consultar Exalab." : "", invalidPatient);
    syncControls();
    modalEl.classList.remove("hidden");
    dom.closeButton.focus();
    if (configStore) {
      void reconnect.loadPreference();
      void configStore.ensureLoaded().then(() => {
        if (selection !== active) return;
        const snap = configStore.getSnapshot();
        const tokenValid = validateExalabBridgeToken(snap.tokenValue).ok;
        if (snap.mode === "bridge" && !tokenValid) {
          configExpanded = true;
          configHealthTone = "info";
          configHealthMsg = "Ingresa el token EXALAB_EXTENSION_TOKEN para consultar vía Mac mini.";
        } else if (autoReconnect && snap.mode === "bridge" && tokenValid) {
          configExpanded = false;
          void handleTestBridgeHealth({ closeOnOk: true, active, autoSearch: Boolean(active.rut) });
        }
        renderConfigDrawer();
      });
    }
  }

  /** @param {ExalabAttentionLike} att */
  function closeIfAttentionChanged(att) {
    if (selection?.id == null || (selection.id === att?.id && selection.rut === patientRut(att))) return false;
    close();
    return true;
  }

  /** @param {ExalabExam} exam @param {"copy" | "anamnesis"} mode */
  async function extractFolioToDestination(exam, mode) {
    if (busy || !selection) return;
    if (mode === "anamnesis" && !canSendToAnamnesis()) return;
    const active = selection;
    const cacheKey = `${active.rut}|${exam.id}|${exam.date}`;
    const cached = verifiedExcerptCache.get(cacheKey);
    if (cached) {
      if (mode === "anamnesis") {
        onSendToAnamnesisEditor?.(currentAtt, cached, "Exalab SSMO");
      } else {
        await onCopy?.(cached, `Folio Exalab ${exam.id} copiado`);
      }
      return;
    }
    busy = true;
    syncControls();
    say("Verificando identidad y extrayendo texto del PDF…");
    try {
      const report = await exalabClient.fetchExalabReport({
        exam,
        rut: active.rut,
        signal: active.lifetime.signal,
      });
      if (selection !== active) return;
      const excerpt = buildExalabAnamnesisExcerpt(exam, report?.text || "");
      verifiedExcerptCache.set(cacheKey, excerpt);
      say("");
      if (mode === "anamnesis") {
        onSendToAnamnesisEditor?.(currentAtt, excerpt, "Exalab SSMO");
      } else {
        await onCopy?.(excerpt, `Folio Exalab ${exam.id} copiado`);
      }
    } catch (error) {
      if (selection === active) say(exalabErrorMessage(error), true);
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  /** @param {ExalabExam} exam */
  async function openReport(exam) {
    if (busy || !selection) return;
    const active = selection;
    busy = true;
    syncControls();
    say("Abriendo el PDF original…");
    try {
      const bytes = await exalabClient.fetchExalabPdf({ exam, rut: active.rut, signal: active.lifetime.signal });
      if (selection !== active) return;
      openPdfBytes({
        bytes,
        title: `Exalab · Folio ${exam.id}`,
        fileName: `Exalab_${exam.date}_${exam.id}.pdf`,
      });
      say("");
    } catch (error) {
      if (selection === active) say(exalabErrorMessage(error), true);
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  /**
   * Joins the original PDFs of the listed folios into one document. Each folio goes
   * through the same `fetchExalabPdf` as "Ver PDF", so its patient-identity check
   * still runs per report; a folio that fails it is left out and named in the index.
   */
  function openJoinedReports() {
    if (busy || !selection || typeof openMergedPdf !== "function") return;
    const active = selection;
    const bundleOpts = buildExalabJoinedReportOptions({
      folios: listedFolios,
      fetchPdf: (exam) => exalabClient.fetchExalabPdf({ exam, rut: active.rut, signal: active.lifetime.signal }),
      formatError: exalabErrorMessage,
    });
    if (bundleOpts) openMergedPdf(bundleOpts);
  }

  /**
   * @param {Array<{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }>} folios
   * @param {{ outOfRange?: Array<{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }>, prefix?: string }} [opts]
   */
  function showFolios(folios, { outOfRange = [], prefix = "" } = {}) {
    listedFolios = Array.isArray(folios) ? folios : [];
    outOfRangeFolios = listedFolios.length === 0 && Array.isArray(outOfRange) ? outOfRange : [];
    results.replaceChildren(
      buildExalabFolioRows({
        folios: listedFolios,
        allowCopy: typeof onCopy === "function",
        allowAnamnesis: canSendToAnamnesis(),
        onOpenReport: (exam) => openReport(exam),
        onCopyFolio: (exam) => extractFolioToDestination(exam, "copy"),
        onSendToAnamnesis: (exam) => extractFolioToDestination(exam, "anamnesis"),
      })
    );
    say(formatExalabFoliosStatus({ folios: listedFolios, outOfRange: outOfRangeFolios, prefix }));
    syncControls();
  }

  /**
   * @param {{ id: unknown, rut: string, lifetime: AbortController }} active
   * @param {{ from: string, to: string, prefix?: string }} opts
   */
  async function performSearch(active, { from, to, prefix = "" }) {
    if (typeof exalabClient.searchExalabAll === "function") {
      const all = await exalabClient.searchExalabAll({ rut: active.rut, signal: active.lifetime.signal });
      if (selection !== active) return;
      const transportNote = typeof exalabClient.getLastTransportNote === "function" ? exalabClient.getLastTransportNote() : "";
      const effectivePrefix = prefix || transportNote;
      const inRange = all.filter((exam) => exam.date >= from && exam.date <= to);
      showFolios(inRange, { outOfRange: inRange.length === 0 ? all : [], prefix: effectivePrefix });
      return;
    }
    const folios = await exalabClient.searchExalab({ rut: active.rut, from, to, signal: active.lifetime.signal });
    const transportNote = typeof exalabClient.getLastTransportNote === "function" ? exalabClient.getLastTransportNote() : "";
    if (selection === active) showFolios(folios, { prefix: prefix || transportNote });
  }

  /** @param {Event} event */
  function runSearch(event) {
    event.preventDefault();
    if (busy || !selection?.rut) return;
    const from = fromInput.value;
    const to = toInput.value;
    results.replaceChildren();
    listedFolios = [];
    outOfRangeFolios = [];
    if (!validExalabDate(from) || !validExalabDate(to) || from > to) {
      say("La fecha Hasta debe ser igual o posterior a Desde.", true);
      toInput.setAttribute("aria-invalid", "true");
      toInput.focus();
      return;
    }
    return runPortalOperation("Consultando folios en Exalab…", async (active) => {
      await performSearch(active, { from, to });
    });
  }

  async function handleClearToken() {
    if (!configStore) return;
    await configStore.clearToken();
    if (typeof onConfigChanged === "function") onConfigChanged();
    configHealthTone = "info";
    configHealthMsg = "Token del puente Exalab eliminado.";
    if (typeof showToast === "function") showToast("Token Exalab eliminado");
    renderConfigDrawer();
  }

  async function handleSaveAndCheckConfig() {
    if (!configStore || busy || !selection) return;
    const active = selection;
    const valid = configStore.validateCurrent();
    if (!valid.ok) {
      configHealthTone = "error";
      configHealthMsg = valid.error;
      renderConfigDrawer();
      return;
    }
    if (valid.mode === "bridge") {
      // Request optional host permission synchronously inside the click gesture before awaiting storage.
      const originPattern = configStore.getActiveOriginPattern();
      const allowed = await requestPermission(originPattern);
      if (selection !== active) return;
      if (!allowed) {
        configHealthTone = "error";
        configHealthMsg = `Autoriza el acceso al puente Exalab (${originPattern}) en Chrome para continuar.`;
        say(configExpanded ? "" : configHealthMsg, !configExpanded);
        renderConfigDrawer();
        return;
      }
    }
    const saved = await configStore.persist({ showFeedback: true });
    if (selection !== active) return;
    if (!saved.ok) {
      configHealthTone = "error";
      configHealthMsg = saved.error;
      renderConfigDrawer();
      return;
    }
    if (typeof onConfigChanged === "function") onConfigChanged();
    results.replaceChildren();
    listedFolios = [];
    outOfRangeFolios = [];
    if (saved.mode === "direct") {
      configExpanded = false;
      configHealthMsg = "";
      say("Modo Chrome local activo.");
      syncControls();
      return;
    }
    await handleTestBridgeHealth({ closeOnOk: true, active, permissionGranted: true, autoSearch: true });
  }

  async function handleTestBridgeHealth({ closeOnOk = false, active = selection, permissionGranted = false, autoSearch = false } = {}) {
    if (!configStore || busy || !active) return;
    const valid = configStore.validateCurrent();
    if (!valid.ok) {
      configHealthTone = "error";
      configHealthMsg = valid.error;
      renderConfigDrawer();
      return;
    }
    busy = true;
    configHealthTone = "info";
    configHealthMsg = "Verificando puente Mac mini y sesión Exalab…";
    if (configExpanded) say("");
    syncControls();
    try {
      const originPattern = configStore.getActiveOriginPattern();
      const allowed = permissionGranted ? true : await requestPermission(originPattern);
      if (selection !== active) return;
      if (!allowed) {
        configHealthTone = "error";
        configHealthMsg = `Autoriza el acceso al puente Exalab (${originPattern}) en Chrome para continuar.`;
        if (!configExpanded) say(configHealthMsg, true);
        return;
      }
      await exalabClient.checkExalabSession();
      if (selection !== active) return;
      reconnect.hide();
      configHealthTone = "ok";
      configHealthMsg = "Puente Mac mini conectado y sesión de Exalab activa.";
      onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Sesión activa" });
      if (closeOnOk) configExpanded = false;
      if (autoSearch && active.rut && validExalabDate(fromInput.value) && validExalabDate(toInput.value) && fromInput.value <= toInput.value) {
        say("Puente Mac mini conectado · Consultando folios…");
        await performSearch(active, {
          from: fromInput.value,
          to: toInput.value,
          prefix: "Puente Mac mini conectado y sesión de Exalab activa",
        });
      } else {
        say(configExpanded ? "" : configHealthMsg);
      }
    } catch (error) {
      if (selection !== active) return;
      const rawMsg = exalabErrorMessage(error);
      const code = typeof exalabClient.exalabErrorCode === "function" ? exalabClient.exalabErrorCode(error) : "";
      const msg = formatExalabBridgeErrorForClinician(rawMsg, code);
      reportBridgeFailure(code);
      if (code === "EXALAB_SESSION_EXPIRED" || code === "EXALAB_SYNC_UNSUPPORTED") {
        configHealthTone = "info";
        configHealthMsg = "";
        configExpanded = false;
        reconnect.showExpired({ code });
        say("");
      } else {
        configHealthTone = "error";
        configHealthMsg = msg;
        say(configExpanded ? "" : msg, !configExpanded);
      }
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  /**
   * @param {string} message
   * @param {(active: ExalabSelection) => Promise<void>} action
   */
  async function runPortalOperation(message, action) {
    const active = selection;
    if (busy || !active) return;
    busy = true;
    syncControls();
    say(message);
    try {
      // Request within the submit gesture; Chrome can prompt on the first visit.
      const originPattern = activeOriginPattern();
      const allowed = await (configStore ? requestPermission(originPattern) : requestPermission());
      if (selection !== active) return;
      if (!allowed) {
        say(
          activeMode() === "bridge"
            ? `Autoriza el acceso al puente Exalab (${originPattern}) en Chrome para continuar.`
            : "Autoriza el acceso a Exalab en Chrome para continuar.",
          true
        );
        return;
      }
      await action(active);
      if (selection === active && activeMode() === "bridge") {
        reconnect.hide();
        onBridgeEvent?.({ ok: true, configured: true, code: "OK", detail: "Sesión activa" });
      }
    } catch (error) {
      if (selection === active) {
        const rawMsg = exalabErrorMessage(error);
        const code = typeof exalabClient.exalabErrorCode === "function" ? exalabClient.exalabErrorCode(error) : "";
        const msg = formatExalabBridgeErrorForClinician(rawMsg, code);
        if (activeMode() === "bridge") reportBridgeFailure(code);
        if (configStore && activeMode() === "bridge" && (code === "EXALAB_SESSION_EXPIRED" || code === "EXALAB_SYNC_UNSUPPORTED")) {
          configExpanded = false;
          reconnect.showExpired({ code });
          say("");
        } else if (configStore && (code === "EXALAB_AUTH_ERROR" || code === "EXALAB_INVALID_CONFIG")) {
          configExpanded = true;
          configHealthTone = "error";
          configHealthMsg = msg;
          say("");
        } else {
          say(msg, true);
        }
      }
    } finally {
      if (selection === active) {
        busy = false;
        syncControls();
      }
    }
  }

  form.addEventListener("input", () => {
    results.replaceChildren();
    listedFolios = [];
    outOfRangeFolios = [];
    syncControls();
    toInput.removeAttribute("aria-invalid");
    say("");
  });
  form.addEventListener("submit", runSearch);
  dom.closeButton.addEventListener("click", close);
  dom.portalButton.addEventListener("click", () => openExternalUrl(EXALAB_HOME_URL));
  if (dom.showAllButton) {
    dom.showAllButton.addEventListener("click", () => {
      if (busy || !outOfRangeFolios.length) return;
      const all = [...outOfRangeFolios];
      const dates = all.map((f) => f.date).filter(validExalabDate).sort();
      if (dates.length) {
        if (!fromInput.value || dates[0] < fromInput.value) fromInput.value = dates[0];
        const latest = dates[dates.length - 1];
        if (!toInput.value || latest > toInput.value) toInput.value = latest;
      }
      showFolios(all);
    });
  }
  if (dom.configToggleButton) {
    dom.configToggleButton.addEventListener("click", () => {
      if (!configStore || busy) return;
      configExpanded = !configExpanded;
      configHealthMsg = "";
      renderConfigDrawer();
    });
  }
  if (dom.bundleButton) dom.bundleButton.addEventListener("click", openJoinedReports);
  dom.checkButton.addEventListener("click", () => runPortalOperation(
    activeMode() === "bridge" ? "Comprobando puente Mac mini y sesión Exalab…" : "Comprobando sesión en Exalab…",
    async (active) => {
      await exalabClient.checkExalabSession();
      if (selection === active) {
        say(
          activeMode() === "bridge"
            ? "Puente Mac mini conectado y sesión de Exalab activa."
            : "Sesión de Exalab activa en este perfil de Chrome."
        );
      }
    }
  ));
  modalEl.addEventListener("keydown", (event) => handleExalabTabTrap(modalEl, event));

  return { open, close, closeIfAttentionChanged, isOpen: () => selection !== null };
}
