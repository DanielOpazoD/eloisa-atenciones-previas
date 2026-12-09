/**
 * Non-invasive DOM reader for Eloísa (Pacientes citados table & active patient banner).
 * Loaded before `content.js` in the Eloísa tab and via CommonJS fallback in Node tests.
 */
((root) => {
  /**
   * @typedef {{
   *   hora: number,
   *   estado: number,
   *   nombre: number,
   *   tipoCupo?: number | null,
   *   llegada?: number | null,
   *   llamada?: number | null,
   *   razon?: number | null,
   *   tipoAtencion?: number | null,
   * }} PacientesCitadosColMap
   * @typedef {{ rutRaw: string, ageText: string }} DomPatientBannerMeta
   * @typedef {{
   *   findSelectedPatientBanner?: (doc: Document) => DomPatientBannerMeta | null,
   *   findPacientesCitadosTable?: (doc: Document) => { table: Element, colMap: PacientesCitadosColMap } | null,
   * }} RayenDomHelper
   * @typedef {{ fnpId?: number, nodeId?: number, doctorName?: string }} RayenDomSession
   * @typedef {{
   *   _fromDom: boolean,
   *   FechaHoraInicio: string,
   *   NombreUsuarioAps: string,
   *   RutUsuarioAps: string,
   *   AgeText: string,
   *   EstadoCita: { Nombre: string },
   *   TipoCupo: string,
   *   HoraLlegada: string,
   *   HoraLlamada: string,
   *   RazonCita: string,
   *   TipoDeAtencion: string,
   *   FuncionarioPrestador: { Id?: number, IdNodo?: number, NombreCompleto?: string } | null,
   * }} DomScheduledAppointment
   * @param {{ doc?: Document | null, domHelper?: RayenDomHelper | null }} [opts]
   */
  function createRayenDomReader({ doc = null, domHelper = null } = {}) {
    /** @type {Map<string, DomScheduledAppointment[]>} In-memory cache of DOM-read "Pacientes citados" snapshots keyed by YYYYMMDD (never persisted). */
    const domAppointmentsByDay = new Map();
    /** @type {Map<string, DomPatientBannerMeta>} In-memory patient RUT/age enrichment learned when clinician selects a row in "Pacientes citados". */
    const domPatientMetaByName = new Map();

    /** @param {unknown} text */
    function normalizeColHeader(text) {
      return String(text || "")
        .trim()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
    }

    function extractDateKeyFromPacientesCitadosDom() {
      const now = new Date();
      const pad2 = (/** @type {number} */ n) => String(n).padStart(2, "0");
      const fallback = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
      if (!doc) return fallback;
      try {
        const inputs = doc.querySelectorAll("input");
        for (let i = 0; i < Math.min(inputs.length, 30); i += 1) {
          const val = String(/** @type {HTMLInputElement} */ (inputs[i]).value || "").trim();
          const dmy = val.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
          if (dmy) return `${dmy[3]}${dmy[2]}${dmy[1]}`;
          const ymd = val.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/);
          if (ymd) return `${ymd[1]}${ymd[2]}${ymd[3]}`;
        }
      } catch {
        // Fallback to today
      }
      return fallback;
    }

    function extractSelectedBannerInfoFromDom() {
      if (!doc || !domHelper?.findSelectedPatientBanner) return null;
      try {
        const banner = domHelper.findSelectedPatientBanner(doc);
        if (!banner) return null;
        return { rutRaw: banner.rutRaw, ageText: banner.ageText };
      } catch {
        return null;
      }
    }

    /**
     * Reads visible rows from Eloísa's "Pacientes citados" table (same non-invasive pattern
     * as `readActivePatientFromDom`), capturing every appointment state (Agendado, Iniciado,
     * Completado, Inasistente, etc.) and caching by day in RAM.
     * @param {RayenDomSession | null} [session]
     */
    function readScheduledAppointmentsFromDom(session) {
      if (!doc || !domHelper?.findPacientesCitadosTable) return null;
      try {
        const found = domHelper.findPacientesCitadosTable(doc);
        if (!found) return null;
        const { table: targetTable, colMap } = found;

        const ymd = extractDateKeyFromPacientesCitadosDom();
        const bannerInfo = extractSelectedBannerInfoFromDom();
        const bodyRows = targetTable.querySelectorAll("tbody tr");
        const rows = bodyRows.length > 0 ? bodyRows : targetTable.querySelectorAll("tr");
        /** @type {DomScheduledAppointment[]} */
        const parsed = [];

        for (let r = 0; r < rows.length; r += 1) {
          const tr = rows[r];
          const tds = tr.querySelectorAll("td");
          if (tds.length < 3) continue;

          const hora = String(tds[colMap.hora]?.textContent || "").trim();
          const estado = String(tds[colMap.estado]?.textContent || "").trim();
          const nombre = String(tds[colMap.nombre]?.textContent || "").trim();
          if (!nombre || !/^\d{1,2}:\d{2}/.test(hora)) continue;

          const hhmm = hora.replace(/[^0-9]/g, "").padStart(4, "0").slice(0, 4);
          const normName = normalizeColHeader(nombre);
          const isSelectedRow = Boolean(
            tr.classList?.contains("selected") ||
              tr.classList?.contains("table-active") ||
              String(tr.getAttribute?.("style") || "").toLowerCase().includes("background")
          );

          if (isSelectedRow && bannerInfo?.rutRaw) {
            domPatientMetaByName.set(normName, bannerInfo);
          }
          const knownMeta = domPatientMetaByName.get(normName) || (isSelectedRow ? bannerInfo : null);

          parsed.push({
            _fromDom: true,
            FechaHoraInicio: `${ymd} ${hhmm}00`,
            NombreUsuarioAps: nombre,
            RutUsuarioAps: knownMeta?.rutRaw || "",
            AgeText: knownMeta?.ageText || "",
            EstadoCita: { Nombre: estado || "Agendado" },
            TipoCupo: colMap.tipoCupo != null ? String(tds[colMap.tipoCupo]?.textContent || "").trim() : "",
            HoraLlegada: colMap.llegada != null ? String(tds[colMap.llegada]?.textContent || "").trim() : "",
            HoraLlamada: colMap.llamada != null ? String(tds[colMap.llamada]?.textContent || "").trim() : "",
            RazonCita: colMap.razon != null ? String(tds[colMap.razon]?.textContent || "").trim() : "",
            TipoDeAtencion:
              colMap.tipoAtencion != null ? String(tds[colMap.tipoAtencion]?.textContent || "").trim() : "",
            FuncionarioPrestador: session
              ? { Id: session.fnpId, IdNodo: session.nodeId, NombreCompleto: session.doctorName }
              : null,
          });
        }

        if (parsed.length > 0) {
          domAppointmentsByDay.set(ymd, parsed);
        }
        return parsed;
      } catch {
        return null;
      }
    }

    /** @param {string} fromDate @param {string} toDate @param {RayenDomSession | null} [session] */
    function collectDomAppointmentsForRange(fromDate, toDate, session) {
      readScheduledAppointmentsFromDom(session);
      const fromKey = String(fromDate || "").replace(/[^0-9]/g, "").slice(0, 8);
      const toKey = String(toDate || "").replace(/[^0-9]/g, "").slice(0, 8);
      /** @type {DomScheduledAppointment[]} */
      const collected = [];
      for (const [dayKey, items] of domAppointmentsByDay.entries()) {
        if (fromKey && dayKey < fromKey) continue;
        if (toKey && dayKey > toKey) continue;
        collected.push(...items);
      }
      return collected;
    }

    function readActivePatientFromDom() {
      if (!doc) return null;
      try {
        const rutInput = /** @type {HTMLInputElement|null} */ (doc.querySelector("#patientRut"));
        if (rutInput && rutInput.value && rutInput.value.trim().length >= 7) {
          const rut = rutInput.value.trim();
          let name = "";
          const rows = doc.querySelectorAll("table tr");
          for (let i = 0; i < Math.min(rows.length, 20); i += 1) {
            const cells = rows[i].querySelectorAll("td, th");
            if (cells.length >= 2) {
              const label = (cells[0].textContent || "").trim().toLowerCase();
              if (label === "nombre legal" || label === "nombre") {
                name = (cells[1].textContent || "").trim();
                break;
              }
            }
          }
          return { rutRaw: rut.replace(/[^0-9kK]/g, "").toUpperCase(), name };
        }

        const bannerInfo = extractSelectedBannerInfoFromDom();
        if (bannerInfo?.rutRaw) {
          const selectedRow = doc.querySelector(
            "tr.selected, tr.table-active, tr[style*='background']"
          );
          let name = "";
          if (selectedRow) {
            const tds = selectedRow.querySelectorAll("td");
            if (tds.length >= 3) name = (tds[2].textContent || "").trim();
          }
          return {
            rutRaw: bannerInfo.rutRaw,
            name,
          };
        }

        const headers = doc.querySelectorAll(
          "nav button, nav a, .navbar button, .navbar span, [class*='header'] button, [class*='header'] span, .nav-tabs .active, .nav-link.active"
        );
        for (let i = 0; i < Math.min(headers.length, 50); i += 1) {
          const text = (headers[i].textContent || "").trim();
          if (!text || text.length > 160) continue;
          const hcMatch = text.match(/Historia\s+cl[ií]nica\s+de\s+([^\n▾]+)/i);
          if (hcMatch && hcMatch[1]) {
            const rutInline = text.match(/\b(\d{1,2}\.?\d{3}\.?\d{3}-[0-9kK])\b/);
            // A RUN shown next to the name is not part of the name.
            const name = (rutInline ? hcMatch[1].replace(rutInline[1], "") : hcMatch[1])
              .replace(/[\s·|,()-]+$/, "")
              .trim();
            return {
              rutRaw: rutInline ? rutInline[1].replace(/[^0-9kK]/g, "").toUpperCase() : "",
              name,
            };
          }
        }

        // Scan compact header/patient-info badges for an explicit formatted Chilean RUN
        const badges = doc.querySelectorAll(
          "[class*='patient'], [class*='header'] span, [class*='header'] div, .card-header span"
        );
        for (let i = 0; i < Math.min(badges.length, 60); i += 1) {
          const text = (badges[i].textContent || "").trim();
          if (!text || text.length > 120) continue;
          const runMatch = text.match(/(?:RUN|RUT)?\s*:?\s*(\d{1,2}\.\d{3}\.\d{3}-[0-9kK])\b/i);
          if (runMatch && runMatch[1]) {
            return {
              rutRaw: runMatch[1].replace(/[^0-9kK]/g, "").toUpperCase(),
              name: "",
            };
          }
        }
      } catch {
        // Non-critical helper
      }
      return null;
    }

    return {
      normalizeColHeader,
      readScheduledAppointmentsFromDom,
      collectDomAppointmentsForRange,
      readActivePatientFromDom,
      clearDomCache: () => {
        domAppointmentsByDay.clear();
        domPatientMetaByName.clear();
      },
    };
  }

  const api = { createRayenDomReader };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaRayenDomReader = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
