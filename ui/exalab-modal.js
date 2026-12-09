import { formatInputDate, formatRut } from "../lib/clinical/formatters.js";
import {
  DEFAULT_EXALAB_BRIDGE_BASE_URL,
  EXALAB_BRIDGE_MIN_TOKEN_LENGTH,
  validateExalabBridgeToken,
  buildExalabAnamnesisExcerpt,
} from "../lib/clinical/exalab-bridge.js";
import { createFocusRestorer, el } from "./dom.js";
import {
  resolveMacBridgeTokenBadge,
  buildMacBridgeFields,
  buildMacBridgeConfigCard,
} from "./mac-bridge-config-card.js";
import { PDF_BUNDLE_MAX_DOCS } from "./pdf-bundle.js";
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
 * @import { ExalabExam } from "./exalab-client.js"
 * @typedef {{ id?: unknown, rutRaw?: string, rutFormatted?: string, patientName?: string } | null | undefined} ExalabAttentionLike
 * @typedef {{ id: unknown, rut: string, lifetime: AbortController }} ExalabSelection
 */

/**
 * @param {{
 *   modalEl: HTMLElement,
 *   requestPermission: (originPattern?: string) => Promise<boolean>,
 *   openExternalUrl: (url: string) => void,
 *   openPdfBytes: (report: { bytes: Uint8Array, title: string, fileName: string }) => void,
 *   openMergedPdf?: ((opts: Record<string, unknown>) => unknown) | null,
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
 *   clinical?: { canEditAttentionAnamnesis?: (att: unknown, session: unknown) => boolean } | null,
 *   onSendToAnamnesisEditor?: ((att: ExalabAttentionLike, draftText: string, sourceLabel?: string) => void) | null,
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
  /** @param {string} sel */
  const q = (sel) => modalEl.querySelector(sel);
  const closeButton = /** @type {HTMLButtonElement} */ (q("button[data-exalab-close]"));
  const portalButton = /** @type {HTMLButtonElement} */ (q("button[data-exalab-portal]"));
  const checkButton = /** @type {HTMLButtonElement} */ (q("button[data-exalab-check]"));
  const configToggleButton = /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-config-toggle]"));
  const configToggleLabel = /** @type {HTMLElement | null} */ (q("[data-exalab-config-label]"));
  const configHost = /** @type {HTMLElement | null} */ (q("[data-exalab-config-host]"));
  const reconnectHost = /** @type {HTMLElement | null} */ (q("[data-exalab-reconnect-host]"));
  const bundleButton = /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-bundle]"));
  const bundleLabel = /** @type {HTMLElement | null} */ (q("[data-exalab-bundle-label]"));
  const showAllButton = /** @type {HTMLButtonElement | null} */ (q("button[data-exalab-show-all]"));
  const showAllLabel = /** @type {HTMLElement | null} */ (q("[data-exalab-show-all-label]"));
  const patientLabel = /** @type {HTMLElement} */ (q("[data-exalab-patient]"));
  const form = /** @type {HTMLFormElement} */ (q("form"));
  const fromInput = /** @type {HTMLInputElement} */ (form.querySelector("input[name=from]"));
  const toInput = /** @type {HTMLInputElement} */ (form.querySelector("input[name=to]"));
  const submit = /** @type {HTMLButtonElement} */ (form.querySelector("button[type=submit]"));
  const status = /** @type {HTMLElement} */ (q("[role=status]"));
  const results = /** @type {HTMLUListElement} */ (q("ul"));
  /** @type {ExalabSelection | null} */ let selection = null;
  /** @type {ExalabAttentionLike} */ let currentAtt = null;
  /** @type {unknown} */ let currentSession = null;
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
    hostEl: reconnectHost,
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
    if (configToggleButton) {
      const hasConfig = Boolean(configStore);
      configToggleButton.classList.toggle("hidden", !hasConfig);
      configToggleButton.classList.toggle("is-bridge-active", hasConfig && activeMode() === "bridge");
      configToggleButton.setAttribute("aria-expanded", String(Boolean(hasConfig && configExpanded)));
      configToggleButton.disabled = busy;
      if (configToggleLabel) {
        configToggleLabel.textContent = activeMode() === "bridge" ? "Puente Mac mini" : "Conexión";
      }
    }
    if (!configHost) return;
    if (!configStore || !configExpanded) {
      configHost.classList.add("hidden");
      configHost.replaceChildren();
      return;
    }

    const snap = configStore.getSnapshot();
    const isBridge = snap.mode === "bridge";
    const badge = isBridge
      ? resolveMacBridgeTokenBadge({
          tokenValue: snap.tokenValue,
          tokenValid: validateExalabBridgeToken(snap.tokenValue).ok,
        })
      : { text: "Chrome local", badgeClass: "badge-teal" };

    const modeSelect = /** @type {HTMLSelectElement} */ (
      el(
        "select",
        {
          className: "syslab-select",
          dataset: { exalabInput: "mode" },
          onChange: (/** @type {Event} */ e) => {
            const target = /** @type {HTMLSelectElement} */ (e.target);
            configStore.setMode(target.value === "bridge" ? "bridge" : "direct");
            configHealthMsg = "";
            renderConfigDrawer();
          },
        },
        [
          el("option", { value: "direct", text: "Chrome local (ClaveÚnica en este equipo)" }),
          el("option", { value: "bridge", text: "Puente Mac mini (Bearer Token)" }),
        ]
      )
    );
    modeSelect.value = snap.mode;

    /** @type {Array<HTMLElement | false | null | undefined>} */
    const bodyNodes = [
      el("label", { className: "syslab-field" }, [
        el("span", { className: "syslab-field-label", text: "Modo de conexión" }),
        modeSelect,
      ]),
    ];

    if (!isBridge) {
      bodyNodes.push(
        el("p", {
          className: "syslab-config-note",
          text: "Usa la sesión activa con ClaveÚnica en una pestaña de este perfil de Chrome.",
        }),
        el("div", { className: "syslab-config-actions" }, [
          el("button", {
            className: "primary-sm-btn",
            type: "button",
            disabled: busy,
            dataset: { exalabAction: "save-config" },
            text: "Usar Chrome local",
            onClick: () => void handleSaveAndCheckConfig(),
          }),
        ])
      );
    } else {
      bodyNodes.push(
        ...buildMacBridgeFields({
          prefix: "exalab",
          tokenEnvName: "EXALAB_EXTENSION_TOKEN",
          minTokenLength: EXALAB_BRIDGE_MIN_TOKEN_LENGTH,
          defaultBaseUrl: DEFAULT_EXALAB_BRIDGE_BASE_URL,
          note: "La sesión con ClaveÚnica se mantiene en tu Mac mini (uso personal). El token nunca se sincroniza ni se guarda en código.",
          saveLabel: "Guardar y comprobar",
          tokenValue: snap.tokenValue,
          baseUrl: snap.baseUrl,
          storageMode: snap.storageMode,
          saveDisabled: busy,
          healthDisabled: busy,
          healthBusy: busy,
          clearDisabled: busy,
          onTokenChange: (val) => configStore.setTokenValue(val),
          onBaseUrlChange: (val) => configStore.setBaseUrl(val),
          onStorageModeChange: (mode) => configStore.setStorageMode(mode),
          onRestoreDefaultUrl: () => {
            configStore.restoreDefaultUrl();
            renderConfigDrawer();
          },
          onSave: () => void handleSaveAndCheckConfig(),
          onTestHealth: () => void handleTestBridgeHealth(),
          onClearToken: () => void handleClearToken(),
        })
      );
    }

    configHost.classList.remove("hidden");
    configHost.replaceChildren(
      buildMacBridgeConfigCard({
        prefix: "exalab",
        title: "Conexión Exalab SSMO",
        badgeText: badge.text,
        badgeClass: badge.badgeClass,
        bodyNodes,
        healthMsg: configHealthMsg,
        healthTone: configHealthTone,
      })
    );
  }

  function syncControls() {
    fromInput.disabled = busy;
    toInput.disabled = busy;
    submit.disabled = busy || !selection?.rut;
    checkButton.disabled = busy;
    if (configToggleButton) configToggleButton.disabled = busy;
    if (showAllButton) {
      const hasHidden = listedFolios.length === 0 && outOfRangeFolios.length > 0;
      showAllButton.classList.toggle("hidden", !hasHidden);
      showAllButton.disabled = busy;
      if (showAllLabel && hasHidden) {
        showAllLabel.textContent = `Ver todos (${outOfRangeFolios.length})`;
      }
    }
    if (bundleButton) {
      const joinable = typeof openMergedPdf === "function" && listedFolios.length >= 2;
      bundleButton.classList.toggle("hidden", !joinable);
      bundleButton.disabled = busy;
      if (bundleLabel) {
        bundleLabel.textContent = `PDF unido (${Math.min(listedFolios.length, PDF_BUNDLE_MAX_DOCS)})`;
      }
    }
    for (const button of results.querySelectorAll("button")) {
      button.setAttribute("aria-disabled", String(busy));
    }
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
    patientLabel.textContent = "";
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

  /** @param {ExalabAttentionLike} [att] @param {unknown} [session] @param {{ openConfig?: boolean, autoReconnect?: boolean }} [opts] */
  function open(att = null, session = null, { openConfig = false, autoReconnect = false } = {}) {
    close();
    focus.capture();
    if (openConfig && configStore) configExpanded = true;
    currentAtt = att || null;
    currentSession = session || null;
    selection = { id: att?.id, rut: patientRut(att), lifetime: new AbortController() };
    const active = selection;
    form.closest("search")?.classList.toggle("hidden", !att);
    const today = new Date();
    const from = new Date(today);
    from.setFullYear(from.getFullYear() - 1);
    if (from.getMonth() !== today.getMonth()) from.setDate(0);
    fromInput.value = formatInputDate(from);
    toInput.value = formatInputDate(today);
    patientLabel.textContent = [att?.patientName, selection.rut && formatRut(selection.rut)].filter(Boolean).join(" · ");
    const invalidPatient = Boolean(att && !selection.rut);
    say(invalidPatient ? "La atención requiere un RUT válido para consultar Exalab." : "", invalidPatient);
    syncControls();
    modalEl.classList.remove("hidden");
    closeButton.focus();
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
    const folios = listedFolios.slice(0, PDF_BUNDLE_MAX_DOCS);
    if (folios.length < 2) return;
    openMergedPdf({
      title: `Exalab · ${folios.length} folios`,
      fileName: `Exalab_${folios.length}_folios.pdf`,
      loadingMessage: "Preparando los PDF originales de Exalab…",
      emptyMessage: "No hay folios de Exalab para unir.",
      items: folios.map((exam) => ({
        label: `Folio ${exam.id}`,
        detail: [exam.date.split("-").reverse().join("-"), exam.laboratory].filter(Boolean).join(" · "),
        load: async () => {
          try {
            return await exalabClient.fetchExalabPdf({ exam, rut: active.rut, signal: active.lifetime.signal });
          } catch (error) {
            throw new Error(exalabErrorMessage(error));
          }
        },
      })),
    });
  }

  /**
   * @param {Array<{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }>} folios
   * @param {{ outOfRange?: Array<{ id: string, rut: string, date: string, time: string, laboratory: string, exams: string, source: string }>, prefix?: string }} [opts]
   */
  function showFolios(folios, { outOfRange = [], prefix = "" } = {}) {
    listedFolios = Array.isArray(folios) ? folios : [];
    outOfRangeFolios = listedFolios.length === 0 && Array.isArray(outOfRange) ? outOfRange : [];
    const rows = document.createDocumentFragment();
    const allowAnamnesis = canSendToAnamnesis();
    const allowCopy = typeof onCopy === "function";
    for (const exam of listedFolios) {
      const date = exam.date.split("-").reverse().join("-");
      rows.append(el("li", { className: "exalab-folio" }, [
        el("div", { className: "exalab-folio-info" }, [
          el("strong", { text: `Folio ${exam.id}` }),
          el("span", { className: "exalab-folio-meta", text: [date, exam.time, exam.laboratory].filter(Boolean).join(" · ") }),
          exam.exams && el("span", { className: "exalab-folio-exams", text: exam.exams }),
        ]),
        el("div", { className: "exalab-folio-actions" }, [
          el("button", {
            className: "pdf-btn",
            type: "button",
            text: "Ver PDF",
            "aria-label": `Ver PDF del folio ${exam.id}`,
            onClick: () => openReport(exam),
          }),
          allowCopy &&
            el("button", {
              className: "pdf-btn",
              type: "button",
              dataset: { exalabAction: "copy-folio", folioId: exam.id },
              text: "Copiar",
              "aria-label": `Copiar texto verificado del folio ${exam.id}`,
              onClick: () => extractFolioToDestination(exam, "copy"),
            }),
          allowAnamnesis &&
            el("button", {
              className: "pdf-btn primary",
              type: "button",
              dataset: { exalabAction: "send-anamnesis", folioId: exam.id },
              text: "A Anamnesis",
              title: "Verificar identidad del PDF e insertar hallazgos en la Anamnesis abierta",
              "aria-label": `Insertar folio ${exam.id} en Anamnesis`,
              onClick: () => extractFolioToDestination(exam, "anamnesis"),
            }),
        ]),
      ]));
    }
    results.replaceChildren(rows);
    const lead = prefix ? `${prefix} · ` : "";
    if (listedFolios.length === 0 && outOfRangeFolios.length > 0) {
      const latest = outOfRangeFolios[0]?.date ? outOfRangeFolios[0].date.split("-").reverse().join("-") : "";
      const countLabel = outOfRangeFolios.length === 1 ? "hay 1 folio fuera del rango" : `hay ${outOfRangeFolios.length} folios fuera del rango`;
      say(`${lead}Sin folios en este período (${countLabel}${latest ? `; más reciente: ${latest}` : ""}).`);
    } else {
      say(
        listedFolios.length === 0
          ? `${lead}Sin folios de Exalab en el período seleccionado.`
          : listedFolios.length === 1
            ? `${lead}1 folio encontrado.`
            : `${lead}${listedFolios.length} folios encontrados.`
      );
    }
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
  closeButton.addEventListener("click", close);
  portalButton.addEventListener("click", () => openExternalUrl(EXALAB_HOME_URL));
  if (showAllButton) {
    showAllButton.addEventListener("click", () => {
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
  if (configToggleButton) {
    configToggleButton.addEventListener("click", () => {
      if (!configStore || busy) return;
      configExpanded = !configExpanded;
      configHealthMsg = "";
      renderConfigDrawer();
    });
  }
  if (bundleButton) bundleButton.addEventListener("click", openJoinedReports);
  checkButton.addEventListener("click", () => runPortalOperation(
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
  modalEl.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = /** @type {HTMLElement[]} */ ([
      ...modalEl.querySelectorAll("button:not(:disabled), input:not(:disabled), select:not(:disabled), summary"),
    ]).filter((control) => !control.closest(".hidden"));
    const first = controls[0];
    const last = controls.at(-1);
    if (!first || !last) return;
    const active = document.activeElement;
    const wrap = event.shiftKey ? active === first : active === last;
    if (wrap) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });

  return { open, close, closeIfAttentionChanged, isOpen: () => selection !== null };
}
