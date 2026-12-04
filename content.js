(() => {
  if (window.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__) return;
  window.__ELOISA_ATENCIONES_PREVIAS_BRIDGE__ = true;

  function ensureCompatStyles() {
    if (document.getElementById("eloisa-ap-compat-style")) return;
    const style = document.createElement("style");
    style.id = "eloisa-ap-compat-style";
    style.textContent = [
      ".rescheck-modal, .rescheck-modal.rescheck-modal-enable {",
      "  display: none !important;",
      "  visibility: hidden !important;",
      "  pointer-events: none !important;",
      "}",
      "html, body { overflow-x: auto !important; }",
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  ensureCompatStyles();

  const API_BASE = `${window.location.origin}/API/api/rayen`;
  const PRODUCTO = "5";
  const VERSION_PRODUCTO = "2";
  const REQUEST_TIMEOUT_MS = 30000;
  const activeControllers = new Map();

  function abortInFlight(key) {
    const prev = activeControllers.get(key);
    if (prev) {
      prev.abort();
      activeControllers.delete(key);
    }
  }

  function safeJsonParse(value) {
    if (value == null) return null;
    if (typeof value === "object") return value;
    if (typeof value !== "string") return null;
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  function readRayenSession() {
    const raw = window.localStorage.getItem("userSession");
    if (!raw) return null;
    const data = safeJsonParse(raw);
    if (!data || typeof data !== "object" || data.error) return null;

    const accessToken = data.accessToken || data.access_token || "";
    const nodo = safeJsonParse(data.nodo);
    const fnp = safeJsonParse(data.funcionarioPrestador);
    const perfil = safeJsonParse(data.perfil);
    const roles = safeJsonParse(data.roles) || [];

    const nodeId = Number(nodo?.id ?? nodo?.Id ?? -1);
    const fnpId = Number(
      fnp?.id ?? fnp?.Id ?? perfil?.idFuncionario ?? perfil?.IdFuncionario ?? -1
    );

    if (!accessToken || !(nodeId > 0) || !(fnpId > 0)) {
      return null;
    }

    const nameParts = [data.nombre, data.apellidoPaterno, data.apellidoMaterno]
      .map((s) => (typeof s === "string" ? s.trim() : ""))
      .filter(Boolean);

    const instruments = Array.isArray(fnp?.instrumentos || fnp?.Instrumentos)
      ? (fnp.instrumentos || fnp.Instrumentos)
          .map((item) => item?.Nombre || item?.nombre || "")
          .filter(Boolean)
      : [];

    return {
      accessToken,
      nodeId,
      nodeName: nodo?.razonSocial || nodo?.RazonSocial || "Hospital Hanga Roa",
      fnpId,
      doctorName: nameParts.join(" ") || data.userName || "Profesional",
      instruments,
      roles: Array.isArray(roles) ? roles : [],
      url: window.location.href,
    };
  }

  function sanitizeSession(session) {
    if (!session) {
      return {
        loggedIn: false,
        url: window.location.href,
      };
    }
    return {
      loggedIn: true,
      nodeId: session.nodeId,
      nodeName: session.nodeName,
      fnpId: session.fnpId,
      doctorName: session.doctorName,
      instruments: session.instruments,
      url: session.url,
    };
  }

  function buildHeaders(session) {
    return {
      Accept: "application/json",
      "Content-Type": "application/json; charset=utf-8",
      VersionProducto: VERSION_PRODUCTO,
      Producto: PRODUCTO,
      NodeId: String(session.nodeId),
      "X-Sec-Ch-Nuf": String(session.fnpId),
      Authorization: `Bearer ${session.accessToken}`,
    };
  }

  async function rayenFetch(session, path, options = {}) {
    const controller = new AbortController();
    let timedOut = false;
    let externalAborted = false;
    if (options.abortKey) {
      abortInFlight(options.abortKey);
      activeControllers.set(options.abortKey, controller);
    }

    const onExternalAbort = () => {
      externalAborted = true;
      controller.abort();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        return {
          ok: false,
          code: "ABORTED",
          error: "Consulta reemplazada por una solicitud más reciente.",
        };
      }
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs || REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`${API_BASE}/${path}`, {
        method: options.method || "GET",
        headers: buildHeaders(session),
        credentials: "same-origin",
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 410) {
        return {
          ok: false,
          code: "SESSION_EXPIRED",
          status: response.status,
          error:
            "Tu sesión en Eloísa expiró o requiere reingreso. Inicia sesión nuevamente en Eloísa.",
        };
      }

      const rawText = await response.text();
      const parsed = rawText ? safeJsonParse(rawText) : null;

      if (!response.ok) {
        const serverMsg =
          parsed?.Message ||
          parsed?.CustomMessage ||
          parsed?.error_description ||
          response.statusText ||
          `HTTP ${response.status}`;
        return {
          ok: false,
          code: "API_ERROR",
          status: response.status,
          error: `Error en Eloísa (${response.status}): ${serverMsg}`,
        };
      }

      if (parsed && !Array.isArray(parsed) && (parsed.Message || parsed.error)) {
        return {
          ok: false,
          code: "API_ERROR",
          status: response.status,
          error: parsed.Message || parsed.CustomMessage || String(parsed.error),
        };
      }

      return { ok: true, status: response.status, data: parsed };
    } catch (err) {
      if (err && err.name === "AbortError") {
        if (!timedOut || externalAborted) {
          return {
            ok: false,
            code: "ABORTED",
            error: "Consulta reemplazada por una solicitud más reciente.",
          };
        }
        return {
          ok: false,
          code: "TIMEOUT",
          error:
            "La consulta tardó demasiado en responder. Intenta con un rango de fechas más acotado.",
        };
      }
      return {
        ok: false,
        code: "NETWORK_ERROR",
        error: `No fue posible comunicarse con Eloísa: ${
          err && err.message ? err.message : String(err)
        }`,
      };
    } finally {
      clearTimeout(timer);
      if (options.signal) {
        options.signal.removeEventListener("abort", onExternalAbort);
      }
      if (
        options.abortKey &&
        activeControllers.get(options.abortKey) === controller
      ) {
        activeControllers.delete(options.abortKey);
      }
    }
  }

  function buildHistorialPayload({
    nodeId = 0,
    fromDate,
    toDate,
    fnpId = null,
    userId = null,
    mode = "standard",
  }) {
    if (mode === "lightweight") {
      const payload = {
        FechaInicio: fromDate,
        FechaTermino: toDate,
        TraerActividades: true,
        TraerDiagnosticos: true,
        TraerPrescripciones: false,
        TraerExamenesSolicitados: false,
        TraerEspecialidadesDerivadas: false,
        TraerExamenesFisicos: false,
        TraerItemsExamenesSegmentarios: false,
        TraerIndicaciones: false,
        TraerPrescripcionesExtraConsultorio: false,
        TraerOrdenesAtencionInterna: false,
        TraerAnamnesis: false,
        TraerFuncionariosPrestadores: true,
        TraerRecetas: false,
        TraerOrdenAtencionPruebaDiagnostica: false,
        TraerEpisodioAtencion: false,
        TraerEnmendaciones: false,
        TraerLicenciasMedicasElectronicasOtorgadas: false,
      };
      if (nodeId > 0) payload.IdNodo = nodeId;
      if (fnpId != null) payload.IdFuncionarioPrestador = fnpId;
      if (userId > 0) payload.IdUsuario = userId;
      return payload;
    }

    // Standard payload matching Eloísa's own HistorialAtencion call
    const payload = {
      FechaInicio: fromDate,
      FechaTermino: toDate,
      TraerOrdenAtencionPruebaDiagnostica: true,
      TraerOrdenesAtencionInterna: true,
      TraerFuncionariosPrestadores: true,
      TraerEspecialidadesDerivadas: true,
      TraerExamenesSolicitados: true,
      TraerPrescripciones: true,
      TraerEnmendaciones: true,
      TraerDiagnosticos: true,
      TraerActividades: true,
      TraerAnamnesis: true,
      TraerRecetas: true,
      TraerEpisodioAtencion: true,
      TraerLicenciasMedicasElectronicasOtorgadas: true,
      IdFuncionarioPrestador: fnpId,
    };

    if (nodeId > 0) {
      payload.IdNodo = nodeId;
    }
    if (userId > 0) {
      payload.IdUsuario = userId;
    }
    return payload;
  }

  function extractUserIdFromRecord(obj) {
    if (!obj) return 0;
    const item = Array.isArray(obj) ? obj[0] : obj;
    if (!item || typeof item !== "object") return 0;
    const candidate =
      item.IdUsuarioAps ??
      item.idUsuarioAps ??
      item.IdUsuario ??
      item.idUsuario ??
      item.IdUsuarioAPS ??
      0;
    return Number(candidate) > 0 ? Number(candidate) : 0;
  }

  function formatRayenDay(date, endOfDay = false) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}${m}${d} ${endOfDay ? "235959" : "000000"}`;
  }

  function parseRayenDay(str) {
    const m = String(str || "").trim().match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  /**
   * Splits ranges > 90 days into contiguous <= 90-day chunks (newest first)
   * because Eloísa rejects multi-patient HistorialAtencion queries > 100 days (HTTP 400).
   */
  function splitRayenDateRange(fromStr, toStr, maxDays = 90) {
    const startDay = parseRayenDay(fromStr);
    const endDay = parseRayenDay(toStr);
    if (!startDay || !endDay || startDay > endDay) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }
    const totalDays = Math.round((endDay - startDay) / 86400000) + 1;
    if (totalDays <= maxDays) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }

    const chunks = [];
    let cursorEnd = endDay;
    while (cursorEnd >= startDay && chunks.length < 24) {
      let cursorStart = new Date(
        cursorEnd.getFullYear(),
        cursorEnd.getMonth(),
        cursorEnd.getDate() - (maxDays - 1)
      );
      if (cursorStart < startDay) cursorStart = startDay;
      chunks.push({
        fromDate: formatRayenDay(cursorStart, false),
        toDate: formatRayenDay(cursorEnd, true),
      });
      if (cursorStart <= startDay) break;
      cursorEnd = new Date(
        cursorStart.getFullYear(),
        cursorStart.getMonth(),
        cursorStart.getDate() - 1
      );
    }
    return chunks;
  }

  async function fetchHistorialChunk(
    session,
    { nodeId, fnpId, userId, fromDate, toDate, signal, allowLightweightFallback }
  ) {
    const standardBody = buildHistorialPayload({
      nodeId,
      fromDate,
      toDate,
      fnpId,
      userId,
      mode: "standard",
    });

    let res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
      method: "POST",
      body: standardBody,
      timeoutMs: 35000,
      signal,
    });

    let usedLightweightFallback = false;
    if (
      allowLightweightFallback &&
      !res.ok &&
      res.code !== "SESSION_EXPIRED" &&
      res.code !== "ABORTED"
    ) {
      const lightBody = buildHistorialPayload({
        nodeId,
        fromDate,
        toDate,
        fnpId,
        userId,
        mode: "lightweight",
      });
      const fallbackRes = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body: lightBody,
        timeoutMs: 25000,
        signal,
      });
      if (fallbackRes.ok) {
        res = fallbackRes;
        usedLightweightFallback = true;
      }
    }

    return { res, usedLightweightFallback };
  }

  async function fetchChunkedHistorial(
    session,
    { nodeId, fnpId, userId, fromDate, toDate, abortKey, allowLightweightFallback = true }
  ) {
    abortInFlight(abortKey);
    const groupController = new AbortController();
    activeControllers.set(abortKey, groupController);

    try {
      const chunks = splitRayenDateRange(fromDate, toDate, 90);
      const mergedById = new Map();
      const extraNoId = [];
      let anyLightweight = false;
      let anyHitCap = false;
      let firstError = null;
      let succeededChunks = 0;

      // Process up to 2 chunks in parallel (6 months = 1 wave, 1 year = 2 waves)
      for (let i = 0; i < chunks.length; i += 2) {
        if (groupController.signal.aborted) {
          return {
            ok: false,
            code: "ABORTED",
            error: "Consulta reemplazada por una solicitud más reciente.",
          };
        }

        const batch = chunks.slice(i, i + 2);
        const results = await Promise.all(
          batch.map((ch) =>
            fetchHistorialChunk(session, {
              nodeId,
              fnpId,
              userId,
              fromDate: ch.fromDate,
              toDate: ch.toDate,
              signal: groupController.signal,
              allowLightweightFallback,
            })
          )
        );

        for (const { res, usedLightweightFallback } of results) {
          if (!res.ok) {
            if (res.code === "SESSION_EXPIRED" || res.code === "ABORTED") {
              groupController.abort();
              return res;
            }
            if (!firstError) firstError = res;
            continue;
          }
          succeededChunks += 1;
          if (usedLightweightFallback) anyLightweight = true;
          const rows = Array.isArray(res.data) ? res.data : [];
          if (rows.length >= 600) anyHitCap = true;
          for (const item of rows) {
            const id = Number(item?.Id ?? item?.id ?? 0);
            if (id > 0) {
              if (!mergedById.has(id)) mergedById.set(id, item);
            } else {
              extraNoId.push(item);
            }
          }
        }
      }

      if (succeededChunks === 0 && firstError) {
        return firstError;
      }

      const list = [...mergedById.values(), ...extraNoId];
      return {
        ok: true,
        attentions: list,
        lightweight: anyLightweight,
        hitCap: anyHitCap,
        chunked: chunks.length > 1,
      };
    } finally {
      if (activeControllers.get(abortKey) === groupController) {
        activeControllers.delete(abortKey);
      }
    }
  }

  function buildDayWindowAroundRayenDate(fechaRaw, padDays = 1) {
    const match = String(fechaRaw || "").trim().match(/^(\d{4})(\d{2})(\d{2})/);
    if (match) {
      const base = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      const from = new Date(base.getTime());
      from.setDate(from.getDate() - padDays);
      const to = new Date(base.getTime());
      to.setDate(to.getDate() + padDays);
      return {
        fromDate: formatRayenDay(from, false),
        toDate: formatRayenDay(to, true),
      };
    }
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 365);
    const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    return {
      fromDate: formatRayenDay(from, false),
      toDate: formatRayenDay(to, true),
    };
  }

  async function fetchSinglePatientFullHistory(
    session,
    userId,
    fromDate,
    toDate,
    timeoutMs = 18000
  ) {
    const body = buildHistorialPayload({
      nodeId: 0,
      fromDate,
      toDate,
      fnpId: null,
      userId: Number(userId),
      mode: "standard",
    });
    return await rayenFetch(session, "FichaClinica/HistorialAtencion", {
      method: "POST",
      body,
      timeoutMs,
    });
  }

  async function resolveUserId(session, { idUsuario, attentionId, idCita }) {
    if (Number(idUsuario) > 0) {
      return Number(idUsuario);
    }

    if (Number(attentionId) > 0) {
      const resById = await rayenFetch(
        session,
        `FichaClinica/Atencion/Id=${encodeURIComponent(attentionId)}`,
        { method: "GET", timeoutMs: 12000 }
      );
      if (resById.ok) {
        const uid = extractUserIdFromRecord(resById.data);
        if (uid > 0) return uid;
      }
    }

    if (Number(idCita) > 0) {
      const resByCita = await rayenFetch(
        session,
        `FichaClinica/Atencion/idCita=${encodeURIComponent(idCita)}`,
        { method: "GET", timeoutMs: 12000 }
      );
      if (resByCita.ok) {
        const uid = extractUserIdFromRecord(resByCita.data);
        if (uid > 0) return uid;
      }
    }

    return 0;
  }

  function readActivePatientFromDom() {
    try {
      // 1) "Agregar documento" search input (#patientRut) — zero full-page reflow
      const rutInput = document.querySelector("#patientRut");
      if (rutInput && rutInput.value && rutInput.value.trim().length >= 7) {
        const rut = rutInput.value.trim();
        let name = "";
        const rows = document.querySelectorAll("table tr");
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

      // 2) "Pacientes citados" info banner: "... y su run es 123456785" (targeted selector only)
      const alerts = document.querySelectorAll(
        ".alert, .alert-info, [role='alert'], .card-body > div"
      );
      for (let i = 0; i < Math.min(alerts.length, 15); i += 1) {
        const text = alerts[i].textContent || "";
        if (text.length > 260) continue;
        const runMatch = text.match(/su\s+run\s+es\s+([0-9.\-kK]{7,13})/i);
        if (runMatch && runMatch[1]) {
          const selectedRow = document.querySelector(
            "tr.selected, tr.table-active, tr[style*='background']"
          );
          let name = "";
          if (selectedRow) {
            const tds = selectedRow.querySelectorAll("td");
            if (tds.length >= 3) name = (tds[2].textContent || "").trim();
          }
          return {
            rutRaw: runMatch[1].replace(/[^0-9kK]/g, "").toUpperCase(),
            name,
          };
        }
      }

      // 3) "Historia clínica de <Nombre>" header in Ficha Clínica (targeted navbar/header scan)
      const headers = document.querySelectorAll(
        "nav button, nav a, .navbar button, .navbar span, [class*='header'] button, [class*='header'] span"
      );
      for (let i = 0; i < Math.min(headers.length, 40); i += 1) {
        const text = (headers[i].textContent || "").trim();
        if (!text || text.length > 140) continue;
        const hcMatch = text.match(/Historia\s+cl[ií]nica\s+de\s+([^\n▾]+)/i);
        if (hcMatch && hcMatch[1]) {
          return { rutRaw: "", name: hcMatch[1].trim() };
        }
      }
    } catch {
      // Non-critical helper
    }
    return null;
  }

  function serializeReportParams(params) {
    return Object.keys(params || {})
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
      .map((k) => `${k}=${encodeURIComponent(params[k])}`)
      .join(";");
  }

  function buildDocumentReportParams(doc, session, resolvedUserId = 0) {
    if (!doc) return null;
    if (doc.kind === "receta") {
      return {
        Nombre: "RecetaEmitida",
        IdNodo: session.nodeId,
        IdAtencion: Number(doc.attId) === Number(doc.id) ? 0 : Number(doc.attId || 0),
        IdReceta: Number(doc.id),
        IdFuncionarioPrestador: session.fnpId,
        EsExterna: doc.esExterna ? 1 : 2,
      };
    }
    if (doc.kind === "orden") {
      return {
        Nombre: "OrdenAtencionInterna",
        IdNodo: session.nodeId,
        IdOrdenAtencion: Number(doc.id),
      };
    }
    if (doc.kind === "interconsulta") {
      return {
        Nombre: "SolicitudInterconsulta",
        IdNodo: session.nodeId,
        IdNodoQueSolicitaInforme: session.nodeId,
        IdSolicitud: Number(doc.id),
      };
    }
    if (doc.kind === "examen") {
      if (doc.subkind === "prueba") {
        return {
          Nombre: "OrdenAtencionPruebaDiagnostica",
          IdNodo: session.nodeId,
          IdOrdenAtencionPruebaDiagnostica: Number(doc.id),
        };
      }
      if (doc.subkind === "lab") {
        return {
          Nombre: doc.reportName || "OrdenDeExamenesReporte",
          IdNodo: session.nodeId,
          IdFuncionarioPrestador: session.fnpId,
          IdOrdenAtencionLaboratorio: Number(doc.id),
        };
      }
      return {
        Nombre: "OrdenDeExamenesReporte",
        IdNodo: session.nodeId,
        IdUsuario: Number(resolvedUserId || doc.idUsuario || 0),
        IdOrdenExamen: Number(doc.id),
      };
    }
    if (doc.kind === "atencion") {
      return {
        Nombre: "ImpresionAtencion",
        IdAtencion: Number(doc.attId || doc.id),
      };
    }
    return null;
  }

  function uint8ToBase64(bytes) {
    const CHUNK = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  async function fetchReportPdf(session, doc) {
    let resolvedUserId = Number(doc?.idUsuario || 0);
    if (doc?.kind === "examen" && doc?.subkind === "ordenExamen" && !(resolvedUserId > 0)) {
      resolvedUserId = await resolveUserId(session, {
        idUsuario: doc.idUsuario,
        attentionId: doc.attId,
        idCita: doc.idCita,
      });
    }

    const params = buildDocumentReportParams(doc, session, resolvedUserId);
    if (!params) {
      return { ok: false, code: "INVALID_DOC", error: "Tipo de documento no soportado." };
    }

    const serialized = serializeReportParams(params);
    const url = `${API_BASE}/reporte/ReportePDF/${serialized}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);

    try {
      const headers = buildHeaders(session);
      headers.Accept = "application/pdf, application/json, */*";

      const response = await fetch(url, {
        method: "GET",
        headers,
        credentials: "same-origin",
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 410) {
        return {
          ok: false,
          code: "SESSION_EXPIRED",
          status: response.status,
          error: "Tu sesión en Eloísa expiró. Vuelve a iniciar sesión para obtener el PDF.",
        };
      }

      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const parsed = safeJsonParse(errText);
        const msg = parsed?.Message || parsed?.CustomMessage || response.statusText || `HTTP ${response.status}`;
        return {
          ok: false,
          code: "PDF_ERROR",
          status: response.status,
          error: `No se pudo generar el PDF (${response.status}): ${msg}`,
        };
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("application/json")) {
        const errJson = await response.json().catch(() => null);
        return {
          ok: false,
          code: "PDF_ERROR",
          error:
            errJson?.Message ||
            errJson?.CustomMessage ||
            "Eloísa no devolvió un archivo PDF válido para este documento.",
        };
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.length === 0) {
        return {
          ok: false,
          code: "EMPTY_PDF",
          error: "Eloísa devolvió un PDF vacío para este documento.",
        };
      }

      return {
        ok: true,
        base64: uint8ToBase64(bytes),
        mimeType: contentType.includes("pdf") ? "application/pdf" : contentType || "application/pdf",
        fileName: doc.fileName || "documento_eloisa.pdf",
        size: bytes.length,
      };
    } catch (err) {
      if (err && err.name === "AbortError") {
        return { ok: false, code: "TIMEOUT", error: "La descarga del PDF tardó demasiado." };
      }
      return {
        ok: false,
        code: "NETWORK_ERROR",
        error: `Error al descargar PDF: ${err && err.message ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async function handleAction(message) {
    if (!message || !message.action) {
      return { ok: false, error: "Acción inválida." };
    }

    if (message.action === "PING") {
      return { ok: true };
    }

    const session = readRayenSession();

    if (message.action === "GET_SESSION") {
      return {
        ok: true,
        session: sanitizeSession(session),
        activePatient: session ? readActivePatientFromDom() : null,
      };
    }

    if (!session) {
      return {
        ok: false,
        code: "NOT_LOGGED_IN",
        error: "Inicia sesión en Eloísa para ver tus atenciones previas.",
        session: sanitizeSession(null),
      };
    }

    if (message.action === "GET_ACTIVE_PATIENT") {
      return {
        ok: true,
        activePatient: readActivePatientFromDom(),
        session: sanitizeSession(session),
      };
    }

    if (message.action === "FETCH_MY_ATTENTIONS") {
      const { fromDate, toDate } = message;
      const chunkRes = await fetchChunkedHistorial(session, {
        nodeId: session.nodeId,
        fnpId: session.fnpId,
        userId: null,
        fromDate,
        toDate,
        abortKey: "myAttentions",
        allowLightweightFallback: true,
      });

      if (!chunkRes.ok) {
        return { ...chunkRes, session: sanitizeSession(session) };
      }

      return {
        ok: true,
        attentions: chunkRes.attentions,
        lightweight: chunkRes.lightweight,
        hitCap: chunkRes.hitCap,
        chunked: chunkRes.chunked,
        session: sanitizeSession(session),
        activePatient: readActivePatientFromDom(),
      };
    }

    if (message.action === "FETCH_ATTENTION_DETAIL") {
      const { attentionId, idCita, idUsuario, fechaRaw, skipFullHydrate } = message;
      const resolvedUserId = await resolveUserId(session, {
        idUsuario,
        attentionId,
        idCita,
      });

      const detailPromise = rayenFetch(
        session,
        "FichaClinica/HistorialAtencionDetalle",
        {
          method: "POST",
          body: {
            Id: Number(attentionId),
            IdUsuario: resolvedUserId,
          },
          timeoutMs: 20000,
        }
      );

      // Rayen's multi-patient HistorialAtencion omits Recetas/Prescripciones unless
      // queried WITH IdUsuario. Fetch a narrow ±1-day single-patient slice in parallel.
      const fullPromise =
        resolvedUserId > 0 && !skipFullHydrate
          ? (() => {
              const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
              return fetchSinglePatientFullHistory(
                session,
                resolvedUserId,
                win.fromDate,
                win.toDate,
                18000
              );
            })()
          : Promise.resolve(null);

      const [detailRes, fullRes] = await Promise.all([detailPromise, fullPromise]);

      if (detailRes && detailRes.code === "SESSION_EXPIRED") {
        return { ...detailRes, idUsuario: resolvedUserId };
      }
      if (fullRes && fullRes.code === "SESSION_EXPIRED") {
        return { ...fullRes, idUsuario: resolvedUserId };
      }

      let fullAttention = null;
      if (fullRes && fullRes.ok && Array.isArray(fullRes.data)) {
        const targetId = Number(attentionId);
        const targetCita = Number(idCita);
        fullAttention =
          fullRes.data.find((x) => Number(x?.Id) === targetId) ||
          (targetCita > 0
            ? fullRes.data.find((x) => Number(x?.IdCita) === targetCita)
            : null) ||
          null;
      }

      if (!detailRes.ok && !fullAttention) {
        return {
          ...detailRes,
          idUsuario: resolvedUserId,
        };
      }

      return {
        ok: true,
        detail: detailRes.ok ? detailRes.data || null : null,
        fullAttention,
        idUsuario: resolvedUserId,
      };
    }

    if (message.action === "BATCH_RESOLVE_USER_IDS") {
      const items = Array.isArray(message.items) ? message.items : [];
      const uniqueCitas = Array.from(
        new Set(
          items
            .map((it) => Number(it?.idCita || 0))
            .filter((n) => n > 0)
        )
      );

      const byAttentionId = {};
      const byCitaId = {};
      const estadoByAttentionId = {};
      const estadoByCitaId = {};

      for (let i = 0; i < uniqueCitas.length; i += 40) {
        const chunk = uniqueCitas.slice(i, i + 40);
        const res = await rayenFetch(
          session,
          `FichaClinica/Atencion/?paramsFiltro=IdsCita=${encodeURIComponent(
            chunk.join(",")
          )}`,
          { method: "GET", timeoutMs: 15000 }
        );
        if (!res.ok) {
          if (res.code === "SESSION_EXPIRED") return res;
          continue;
        }
        const rows = Array.isArray(res.data) ? res.data : [];
        for (const row of rows) {
          const attId = Number(row?.Id ?? row?.id ?? 0);
          const citaId = Number(row?.IdCita ?? row?.idCita ?? 0);
          const uid = extractUserIdFromRecord(row);
          if (uid > 0) {
            if (attId > 0) byAttentionId[attId] = uid;
            if (citaId > 0) byCitaId[citaId] = uid;
          }
          const estado = Number(
            row?.Estado ?? row?.EstadoAtencion ?? row?.IdEstadoAtencion ?? 0
          );
          if (estado > 0) {
            if (attId > 0) estadoByAttentionId[attId] = estado;
            if (citaId > 0) estadoByCitaId[citaId] = estado;
          }
        }
      }

      return { ok: true, byAttentionId, byCitaId, estadoByAttentionId, estadoByCitaId };
    }

    if (message.action === "HYDRATE_PATIENT_ATTENTIONS") {
      const { idUsuario, attentionId, idCita, fromDate, toDate, fechaRaw } = message;
      const resolvedUserId = await resolveUserId(session, {
        idUsuario,
        attentionId,
        idCita,
      });

      if (!(resolvedUserId > 0)) {
        return { ok: true, idUsuario: 0, attentions: [] };
      }

      let rangeFrom = fromDate;
      let rangeTo = toDate;
      if (!rangeFrom || !rangeTo) {
        const win = buildDayWindowAroundRayenDate(fechaRaw, 1);
        rangeFrom = win.fromDate;
        rangeTo = win.toDate;
      }

      const res = await fetchSinglePatientFullHistory(
        session,
        resolvedUserId,
        rangeFrom,
        rangeTo,
        15000
      );

      if (!res.ok) {
        return res;
      }

      return {
        ok: true,
        idUsuario: resolvedUserId,
        attentions: Array.isArray(res.data) ? res.data : [],
      };
    }

    if (message.action === "FETCH_PATIENT_HISTORY") {
      const { idUsuario, attentionId, idCita, fromDate, toDate } = message;
      const resolvedUserId = await resolveUserId(session, {
        idUsuario,
        attentionId,
        idCita,
      });

      if (!resolvedUserId) {
        return {
          ok: false,
          code: "USER_ID_NOT_FOUND",
          error:
            "No fue posible identificar el ID interno del paciente para cargar su historial completo.",
        };
      }

      const body = buildHistorialPayload({
        nodeId: 0, // Omit IdNodo so encounters across other establishments are also included
        fromDate,
        toDate,
        fnpId: null,
        userId: resolvedUserId,
        mode: "standard",
      });

      const res = await rayenFetch(session, "FichaClinica/HistorialAtencion", {
        method: "POST",
        body,
        timeoutMs: 30000,
        abortKey: "patientHistory",
      });

      if (!res.ok) {
        if (
          res.status === 400 &&
          /100|rango|supera/i.test(String(res.error || ""))
        ) {
          const chunkRes = await fetchChunkedHistorial(session, {
            nodeId: 0,
            fnpId: null,
            userId: resolvedUserId,
            fromDate,
            toDate,
            abortKey: "patientHistory",
            allowLightweightFallback: false,
          });
          if (!chunkRes.ok) return chunkRes;
          return {
            ok: true,
            idUsuario: resolvedUserId,
            attentions: chunkRes.attentions,
            hitCap: chunkRes.hitCap,
          };
        }
        return res;
      }

      const list = Array.isArray(res.data) ? res.data : [];
      return {
        ok: true,
        idUsuario: resolvedUserId,
        attentions: list,
        hitCap: list.length >= 600,
      };
    }

    if (message.action === "FETCH_DOCUMENT_PDF") {
      return await fetchReportPdf(session, message.doc);
    }

    return { ok: false, error: `Acción desconocida: ${message.action}` };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.action) return false;
    handleAction(message)
      .then((res) => sendResponse(res))
      .catch((err) =>
        sendResponse({
          ok: false,
          code: "CONTENT_ERROR",
          error: String(err && err.message ? err.message : err),
        })
      );
    return true;
  });

  // Notify side panel whenever login/logout state changes in Eloísa (event-driven, zero background polling).
  let lastSessionFingerprint = "";
  function checkSessionChange() {
    const session = readRayenSession();
    const fp = session
      ? `${session.nodeId}:${session.fnpId}:${Boolean(session.accessToken)}`
      : "LOGGED_OUT";
    if (fp !== lastSessionFingerprint) {
      lastSessionFingerprint = fp;
      chrome.runtime
        .sendMessage({
          type: "ELOISA_SESSION_CHANGED",
          session: sanitizeSession(session),
        })
        .catch(() => {});
    }
  }

  checkSessionChange();
  window.addEventListener("storage", (event) => {
    if (!event.key || event.key === "userSession") {
      checkSessionChange();
    }
  });
  window.addEventListener("focus", checkSessionChange);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkSessionChange();
    }
  });
})();
