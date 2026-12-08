/**
 * In-Page Eloísa Agenda Ergonomics (`clinicohangaroa.eloisa.cl/main` — "Pacientes citados"):
 *  - React-safe state visual styling on native `Estado` `<td>` cells (CSS classes only; zero text-node mutation)
 *  - Compact live day summary & non-destructive instant search/state filter bar
 *  - 1-click "📋 Copiar RUN" (`RUTCONDV`) inside Eloísa's selected-patient alert banner
 *
 * Strictly XSS-safe (`document.createElement` + `textContent` only; zero `innerHTML`).
 * Zero PHI persisted. Coalesces onto `inpage/dom.js`'s single shared `MutationObserver`.
 */
((root) => {
  const DEFAULT_TIMING = Object.freeze({
    observerDebounceMs: 220,
    toastMs: 1800,
  });

  const STATUS_CLASSES = Object.freeze([
    "eap-ag-st-agendado",
    "eap-ag-st-espera",
    "eap-ag-st-iniciado",
    "eap-ag-st-completado",
    "eap-ag-st-inasistente",
    "eap-ag-st-pendiente",
    "eap-ag-st-cancelado",
  ]);

  /**
   * @typedef {{
   *   normalizeText: (str: unknown) => string,
   *   makeEl: (doc: Document, tag: string, attrs?: Record<string, unknown>, children?: unknown) => HTMLElement,
   *   copyTextSafe: (text: unknown, win?: Window | null, doc?: Document | null) => Promise<boolean>,
   *   registerDomSync?: (doc: Document, win: Window | null, callback: () => void, opts?: { debounceMs?: number }) => () => void,
   *   findPacientesCitadosTable: (doc: Document) => { table: HTMLElement, colMap: { hora: number, estado: number, nombre: number, razon?: number, tipoAtencion?: number } } | null,
   *   findSelectedPatientBanner: (doc: Document) => { element: HTMLElement, rutRaw: string, ageText: string } | null,
   *   showToast: (doc: Document | null, message: unknown, durationMs?: number) => void,
   *   clearToast: (doc: Document | null) => void,
   * }} AgendaDomHelper
   *
   * @param {{
   *   contracts: EloisaContractsApi,
   *   domHelper?: AgendaDomHelper,
   *   doc?: Document | null,
   *   win?: Window | null,
   *   timing?: Partial<typeof DEFAULT_TIMING>,
   * }} deps
   */
  function createAgendaUxController({
    contracts,
    domHelper = root.EloisaInPageDom ||
      (typeof require === "function" ? require("./dom.js") : null),
    doc = typeof document !== "undefined" ? document : null,
    win = typeof window !== "undefined" ? window : null,
    timing = {},
  }) {
    const cfg = { ...DEFAULT_TIMING, ...timing };
    const {
      normalizeText,
      makeEl,
      copyTextSafe,
      registerDomSync,
      findPacientesCitadosTable,
      findSelectedPatientBanner,
      showToast: showSharedToast,
      clearToast: clearSharedToast,
    } = domHelper;

    const showToast = (/** @type {string} */ msg) => showSharedToast(doc, msg, cfg.toastMs);

    let agendaFilterQuery = "";
    let agendaFilterState = "all"; // "all" | "pending" | "iniciado" | "completado" | "inasistente"
    /** @type {HTMLElement | null} */
    let agendaBarEl = null;
    /** @type {HTMLInputElement | null} */
    let agendaSearchInputEl = null;
    /** @type {HTMLElement | null} */
    let agendaChipsEl = null;
    /** @type {HTMLElement | null} */
    let agendaShownBadgeEl = null;
    let lastAgendaSig = "";

    /** @param {HTMLElement | null} table */
    function ensureAgendaBar(table) {
      if (!doc || !table) return null;
      const parentEl = /** @type {HTMLElement | null} */ (table.parentNode);
      const anchor =
        parentEl &&
        parentEl.classList?.contains("table-responsive") &&
        parentEl.parentNode
          ? parentEl
          : table;
      const host = /** @type {HTMLElement | null} */ (anchor.parentNode);
      if (!host) return null;

      if (agendaBarEl && agendaBarEl.parentNode === host) {
        return agendaBarEl;
      }

      const stale = doc.querySelector('[data-eap-agenda-bar="1"]');
      if (stale) stale.remove();

      agendaChipsEl = makeEl(doc, "div", {
        className: "eap-ag-chips",
        dataset: { eapAgChips: "1" },
      });

      agendaShownBadgeEl = makeEl(doc, "span", {
        className: "eap-ag-shown eap-rc-hidden",
        dataset: { eapAgShown: "1" },
      });

      const searchInput = /** @type {HTMLInputElement} */ (makeEl(doc, "input", {
        className: "eap-rc-input eap-ag-search",
        type: "search",
        placeholder: "Filtrar citados…",
        "aria-label": "Filtrar pacientes citados",
        dataset: { eapAgSearch: "1" },
        value: agendaFilterQuery,
        onInput: (/** @type {Event} */ e) => {
          agendaFilterQuery = String(/** @type {HTMLInputElement | null} */ (e.target)?.value || "");
          syncAgendaErgonomics();
        },
        onKeydown: (/** @type {KeyboardEvent} */ e) => {
          if (e.key === "Escape" && agendaFilterQuery) {
            e.preventDefault();
            agendaFilterQuery = "";
            searchInput.value = "";
            syncAgendaErgonomics();
          }
        },
      }));
      searchInput.value = agendaFilterQuery;
      agendaSearchInputEl = searchInput;

      agendaBarEl = makeEl(
        doc,
        "div",
        {
          className: "eap-ag-bar",
          dataset: { eapAgendaBar: "1" },
        },
        [
          agendaChipsEl,
          makeEl(doc, "div", { className: "eap-ag-search-wrap" }, [
            agendaShownBadgeEl,
            agendaSearchInputEl,
          ]),
        ]
      );

      if (typeof host.insertBefore === "function") {
        host.insertBefore(agendaBarEl, anchor);
      } else {
        host.appendChild(agendaBarEl);
      }
      lastAgendaSig = "";
      return agendaBarEl;
    }

    /** @param {string} statusKey @param {string} searchableText */
    function matchesAgendaFilter(statusKey, searchableText) {
      if (agendaFilterState === "pending") {
        if (
          statusKey !== "agendado" &&
          statusKey !== "espera" &&
          statusKey !== "iniciado" &&
          statusKey !== "pendiente"
        ) {
          return false;
        }
      } else if (agendaFilterState !== "all" && statusKey !== agendaFilterState) {
        return false;
      }

      const q = normalizeText(agendaFilterQuery);
      if (!q) return true;
      const tokens = q.split(" ").filter(Boolean);
      return tokens.every((tok) => searchableText.includes(tok));
    }

    function syncAgendaErgonomics() {
      if (!doc) return null;
      const found = findPacientesCitadosTable(doc);
      if (!found) {
        if (agendaBarEl) {
          agendaBarEl.remove();
          agendaBarEl = null;
          agendaSearchInputEl = null;
          agendaChipsEl = null;
          agendaShownBadgeEl = null;
          lastAgendaSig = "";
          agendaFilterQuery = "";
          agendaFilterState = "all";
        }
        return null;
      }

      const { table, colMap } = found;
      ensureAgendaBar(table);

      const bodyRows = table.querySelectorAll("tbody tr");
      const rows = bodyRows.length > 0 ? bodyRows : table.querySelectorAll("tr");

      /** @type {{ [key: string]: number, total: number, shown: number, iniciado: number, agendado: number, espera: number, completado: number, inasistente: number, pendiente: number, cancelado: number }} */
      const counts = {
        total: 0,
        shown: 0,
        iniciado: 0,
        agendado: 0,
        espera: 0,
        completado: 0,
        inasistente: 0,
        pendiente: 0,
        cancelado: 0,
      };

      for (let r = 0; r < rows.length; r += 1) {
        const tr = rows[r];
        const tds = tr.querySelectorAll("td");
        if (tds.length < 3) continue;

        const hora = String(tds[colMap.hora]?.textContent || "").trim();
        const estadoRaw = String(tds[colMap.estado]?.textContent || "").trim();
        const nombre = String(tds[colMap.nombre]?.textContent || "").trim();
        const statusTd = tds[colMap.estado];

        // Empty filler rows in Eloísa's agenda table: keep untouched and visible
        if (!nombre || !/^\d{1,2}:\d{2}/.test(hora)) {
          tr.classList?.remove("eap-ag-row-hidden");
          if (statusTd?.classList) {
            statusTd.classList.remove("eap-ag-status-cell", ...STATUS_CLASSES);
          }
          continue;
        }

        const classified =
          typeof contracts.classifyAppointmentStatus === "function"
            ? contracts.classifyAppointmentStatus({ estadoCita: estadoRaw })
            : { key: "agendado", label: estadoRaw || "Agendado" };
        const statusKey = classified.key || "agendado";

        counts.total += 1;
        if (statusKey in counts) counts[statusKey] += 1;

        // Strictly CSS-only styling on React-owned <td> (zero text-node mutation)
        if (statusTd?.classList) {
          const targetClass = `eap-ag-st-${statusKey}`;
          for (const cls of STATUS_CLASSES) {
            if (cls !== targetClass) statusTd.classList.remove(cls);
          }
          statusTd.classList.add("eap-ag-status-cell", targetClass);
        }

        const razon = colMap.razon != null ? String(tds[colMap.razon]?.textContent || "") : "";
        const tipoAt =
          colMap.tipoAtencion != null ? String(tds[colMap.tipoAtencion]?.textContent || "") : "";
        const searchable = normalizeText(`${hora} ${estadoRaw} ${nombre} ${razon} ${tipoAt}`);

        const visible = matchesAgendaFilter(statusKey, searchable);
        tr.classList?.toggle("eap-ag-row-hidden", !visible);
        if (visible) counts.shown += 1;
      }

      const toAttend = counts.iniciado + counts.agendado + counts.espera + counts.pendiente;
      const sig = `${counts.total}|${counts.shown}|${counts.completado}|${counts.iniciado}|${toAttend}|${counts.inasistente}|${agendaFilterState}|${agendaFilterQuery}`;

      if (sig !== lastAgendaSig && agendaChipsEl) {
        lastAgendaSig = sig;

        // Single-line unified bar: live counters ARE the clickable filter pills
        const filterDefs = [
          { key: "all", tone: "total", label: `Citados (${counts.total})`, show: true },
          { key: "pending", tone: "pending", label: `⏳ Por atender (${toAttend})`, show: true },
          {
            key: "iniciado",
            tone: "open",
            label: `🔓 Iniciados (${counts.iniciado})`,
            show: counts.iniciado > 0 || agendaFilterState === "iniciado",
          },
          { key: "completado", tone: "done", label: `✓ Completados (${counts.completado})`, show: true },
          {
            key: "inasistente",
            tone: "noshow",
            label: `✕ Inasistentes (${counts.inasistente})`,
            show: counts.inasistente > 0 || agendaFilterState === "inasistente",
          },
        ];

        agendaChipsEl.replaceChildren(
          ...filterDefs
            .filter((f) => f.show)
            .map((f) =>
              makeEl(doc, "button", {
                className: `eap-ag-chip is-${f.tone}${agendaFilterState === f.key ? " is-active" : ""}`,
                type: "button",
                dataset: { eapAgFilter: f.key },
                text: f.label,
                onClick: (/** @type {MouseEvent} */ e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  agendaFilterState = f.key;
                  syncAgendaErgonomics();
                },
              })
            )
        );

        if (agendaShownBadgeEl) {
          const isFiltered = agendaFilterState !== "all" || Boolean(agendaFilterQuery.trim());
          agendaShownBadgeEl.textContent = isFiltered ? `${counts.shown}/${counts.total}` : "";
          agendaShownBadgeEl.classList.toggle("eap-rc-hidden", !isFiltered);
        }
      }

      return counts;
    }

    function syncCopyRunButton() {
      if (!doc) return null;
      const banner = findSelectedPatientBanner(doc);
      const matchedBanner = banner ? banner.element : null;
      const cleanRun = banner ? banner.rutRaw : "";

      const existing = /** @type {HTMLButtonElement|null} */ (
        doc.querySelector('[data-eap-ag-copy-run="1"]')
      );

      if (!matchedBanner || !cleanRun) {
        if (existing) existing.remove();
        return null;
      }

      if (existing && existing.parentNode === matchedBanner) {
        existing.dataset.runValue = cleanRun;
        return cleanRun;
      }

      if (existing) existing.remove();

      const btn = makeEl(doc, "button", {
        className: "eap-ag-copy-run-btn",
        type: "button",
        dataset: { eapAgCopyRun: "1", runValue: cleanRun },
        title: "Copiar RUN sin puntos ni guion (RUTCONDV)",
        text: "📋 Copiar RUN",
        onClick: async (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          const currentRun = btn.dataset.runValue || cleanRun;
          if (!currentRun) return;
          const ok = await copyTextSafe(currentRun, win, doc);
          if (ok) {
            btn.textContent = "✓ RUN copiado";
            showToast(`✓ RUN copiado (${currentRun})`);
            setTimeout(() => {
              if (btn) btn.textContent = "📋 Copiar RUN";
            }, 1400);
          } else {
            showToast("No se pudo copiar el RUN al portapapeles.");
          }
        },
      });
      matchedBanner.appendChild(btn);
      return cleanRun;
    }

    function syncAll() {
      syncAgendaErgonomics();
      syncCopyRunButton();
    }

    /** @type {(() => void) | null} */
    let unsubscribeDomSync = null;

    function start() {
      if (!doc) return;
      syncAll();
      if (!unsubscribeDomSync && typeof registerDomSync === "function") {
        unsubscribeDomSync = registerDomSync(doc, win, syncAll, {
          debounceMs: cfg.observerDebounceMs,
        });
      }
    }

    function stop() {
      if (unsubscribeDomSync) {
        unsubscribeDomSync();
        unsubscribeDomSync = null;
      }
      clearSharedToast(doc);
    }

    return {
      start,
      stop,
      syncAll,
      syncAgendaErgonomics,
      syncCopyRunButton,
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createAgendaUxController, STATUS_CLASSES };
    return;
  }

  if (root.__ELOISA_AGENDA_UX_INIT__) return;
  root.__ELOISA_AGENDA_UX_INIT__ = true;

  if (root.EloisaContracts && root.EloisaInPageDom) {
    const ctrl = createAgendaUxController({
      contracts: root.EloisaContracts,
      domHelper: root.EloisaInPageDom,
    });
    ctrl.start();
    root.EloisaInPageDom.registerContextTeardown?.(() => ctrl.stop());
    root.__ELOISA_AGENDA_UX__ = ctrl;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
