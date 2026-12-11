/**
 * Strictly zero-PHI diagnostic status builder & RAM-only network latency/error ring buffer
 * for `Ctrl/Cmd + K` -> "Estado del panel".
 * Reports only allowlisted service/op names, HTTP codes, latencies, and structural counters
 * (never patient identifiers, URLs, or free-text error payloads).
 */

const ALLOWED_SERVICES = new Set(["eloisa", "syslab", "mmrad", "exalab", "fichamedico", "urgencia", "ai", "firebase"]);
const ALLOWED_DIAG_SCOPES = new Set(["vault", "sync", "account", "prefs", "preload", "bridge", "storage", "pdf", "other"]);
const MAX_SAMPLES = 60;
const MAX_ERRORS = 10;
const MAX_DIAG_EVENTS = 25;

/** @param {unknown} raw @param {string} fallback */
function sanitizeToken(raw, fallback) {
  const clean = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40);
  return clean || fallback;
}

/** @param {unknown} raw */
function sanitizeService(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return ALLOWED_SERVICES.has(s) ? s : "other";
}

/** @param {number} ts */
function formatClockTime(ts) {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "00:00:00";
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** @param {number[]} sorted @param {number} pct */
function percentile(sorted, pct) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * RAM-only zero-PHI network telemetry ring buffer (latency p50/p95 + last 10 errors).
 * @param {{ maxSamples?: number, maxErrors?: number, now?: () => number }} [opts]
 */
export function createNetTelemetry({
  maxSamples = MAX_SAMPLES,
  maxErrors = MAX_ERRORS,
  now = () => Date.now(),
} = {}) {
  /** @type {Array<{ service: string, op: string, ok: boolean, durationMs: number }>} */
  const samples = [];
  /** @type {Array<{ ts: number, service: string, op: string, code: string, status: number, durationMs: number }>} */
  const errors = [];
  /** @type {Map<string, { calls: number, errors: number }>} */
  const byService = new Map();
  let totalCalls = 0;
  let totalErrors = 0;

  /**
   * @param {{
   *   service?: string,
   *   op?: string,
   *   ok?: boolean,
   *   durationMs?: number,
   *   status?: number,
   *   code?: string,
   * }} entry
   */
  function record(entry) {
    if (!entry || typeof entry !== "object") return;
    const service = sanitizeService(entry.service);
    const op = sanitizeToken(entry.op, "CALL");
    const ok = Boolean(entry.ok);
    const durationMs = Math.max(0, Math.min(600000, Math.round(Number(entry.durationMs) || 0)));
    const rawStatus = Math.round(Number(entry.status) || 0);
    const status = rawStatus >= 100 && rawStatus <= 599 ? rawStatus : 0;
    const code = sanitizeToken(entry.code, ok ? "OK" : "ERROR");

    // Aborted superseding requests are expected concurrency control, not failures
    if (!ok && code === "ABORTED") return;

    totalCalls += 1;
    const svc = byService.get(service) || { calls: 0, errors: 0 };
    svc.calls += 1;
    if (!ok) {
      totalErrors += 1;
      svc.errors += 1;
      errors.push({ ts: now(), service, op, code, status, durationMs });
      if (errors.length > maxErrors) errors.shift();
    }
    byService.set(service, svc);

    samples.push({ service, op, ok, durationMs });
    if (samples.length > maxSamples) samples.shift();
  }

  function getSnapshot() {
    const durations = samples.map((s) => s.durationMs).sort((a, b) => a - b);
    /** @type {Record<string, { calls: number, errors: number }>} */
    const services = {};
    for (const [k, v] of byService.entries()) {
      services[k] = { calls: v.calls, errors: v.errors };
    }
    return {
      totalCalls,
      totalErrors,
      sampleCount: samples.length,
      p50Ms: percentile(durations, 50),
      p95Ms: percentile(durations, 95),
      services,
      recentErrors: errors.map((e) => ({ ...e })),
    };
  }

  function clear() {
    samples.length = 0;
    errors.length = 0;
    byService.clear();
    totalCalls = 0;
    totalErrors = 0;
  }

  return { record, getSnapshot, clear };
}

/**
 * RAM-only zero-PHI diagnostic event ring buffer (allowlisted scope + sanitized token code only).
 * Captures recoverable background failures (sync, IndexedDB, preloads) without ever storing text or PHI.
 * @param {{ maxEvents?: number, now?: () => number }} [opts]
 */
export function createDiagnosticLog({ maxEvents = MAX_DIAG_EVENTS, now = () => Date.now() } = {}) {
  /** @type {Array<{ ts: number, scope: string, code: string }>} */
  const events = [];

  /** @param {string} scope @param {string} code */
  function record(scope, code) {
    const cleanScope = String(scope || "").trim().toLowerCase();
    const safeScope = ALLOWED_DIAG_SCOPES.has(cleanScope) ? cleanScope : "other";
    const safeCode = sanitizeToken(code, "WARN");
    events.push({ ts: now(), scope: safeScope, code: safeCode });
    if (events.length > maxEvents) events.shift();
  }

  function getSnapshot() {
    return events.map((ev) => ({ ...ev }));
  }

  function clear() {
    events.length = 0;
  }

  return { record, getSnapshot, clear };
}

const panelDiagnosticLog = createDiagnosticLog();

/** @param {string} scope @param {string} code */
export function recordDiagnosticEvent(scope, code) {
  panelDiagnosticLog.record(scope, code);
}

export function getDiagnosticEventsSnapshot() {
  return panelDiagnosticLog.getSnapshot();
}

export function clearDiagnosticEvents() {
  panelDiagnosticLog.clear();
}

/** @param {unknown} datePresetDays */
function formatRangeLabel(datePresetDays) {
  const d = Number(datePresetDays);
  if (d === 0) return "Hoy";
  if (d === -1) return "Fechas personalizadas";
  if (d > 0) return `${d}d`;
  return "N/D";
}

/**
 * @param {{
 *   version?: string,
 *   connected?: boolean,
 *   nodeId?: number,
 *   loadedCount?: number,
 *   openCount?: number,
 *   datePresetDays?: number,
 *   vaultStats?: { available?: boolean, scopeActive?: boolean, entries?: number } | null,
 *   syncAvailable?: boolean,
 *   followActivePatient?: boolean,
 *   privacyMode?: boolean,
 *   connections?: {
 *     syslab?: string,
 *     exalab?: string,
 *     mmrad?: string,
 *     fichamedico?: string,
 *     urgencia?: string,
 *     ai?: string,
 *   } | null,
 *   telemetry?: {
 *     totalCalls?: number,
 *     totalErrors?: number,
 *     p50Ms?: number,
 *     p95Ms?: number,
 *     services?: Record<string, { calls: number, errors: number }>,
 *     recentErrors?: Array<{ ts: number, service: string, op: string, code: string, status: number, durationMs: number }>,
 *   } | null,
 *   diagnostics?: Array<{ ts: number, scope: string, code: string }> | null,
 * }} [info]
 */
export function buildExtensionHealthReport(info = {}) {
  const versionLabel = info.version ? `v${String(info.version).replace(/^v/i, "")}` : "v4.x";
  const connected = Boolean(info.connected);
  const nodeNum = Number(info.nodeId || 0);
  const loadedCount = Math.max(0, Number(info.loadedCount || 0));
  const openCount = Math.max(0, Number(info.openCount || 0));
  const vaultAvail = Boolean(info.vaultStats?.available);
  const vaultEntries = Math.max(0, Number(info.vaultStats?.entries || 0));
  const vaultActive = Boolean(info.vaultStats?.scopeActive);
  const syncOk = Boolean(info.syncAvailable);
  const followOn = Boolean(info.followActivePatient);
  const privacyOn = Boolean(info.privacyMode);

  const sessionText = connected
    ? nodeNum > 0
      ? `Conectada (Nodo #${nodeNum})`
      : "Conectada"
    : "Sin sesión activa";

  const vaultText = !vaultAvail
    ? "No disponible"
    : vaultActive
      ? `Activa (${vaultEntries} cerradas cifradas)`
      : `Lista (${vaultEntries} cerradas cifradas)`;

  const lines = [
    "Atenciones Previas — Estado del panel (sin PHI)",
    `Versión: ${versionLabel}`,
    `Sesión Eloísa: ${sessionText}`,
    `Atenciones en RAM: ${loadedCount} (${openCount} abiertas) · Rango: ${formatRangeLabel(
      info.datePresetDays
    )}`,
    `Bóveda local AES-GCM 256: ${vaultText}`,
    `Sincronización de preferencias: ${syncOk ? "Disponible" : "Solo local"}`,
    `Modos activos: Seguir paciente=${followOn ? "Sí" : "No"} · Privacidad=${
      privacyOn ? "Sí" : "No"
    }`,
  ];

  if (info.connections && typeof info.connections === "object") {
    const connParts = [];
    if (info.connections.syslab) connParts.push(`SYSLAB=${String(info.connections.syslab).slice(0, 48)}`);
    if (info.connections.exalab) connParts.push(`Exalab=${String(info.connections.exalab).slice(0, 48)}`);
    if (info.connections.mmrad) connParts.push(`MMRAD=${String(info.connections.mmrad).slice(0, 48)}`);
    if (info.connections.fichamedico) connParts.push(`FichaMedico=${String(info.connections.fichamedico).slice(0, 48)}`);
    if (info.connections.urgencia) connParts.push(`UrgenciasDAU=${String(info.connections.urgencia).slice(0, 48)}`);
    if (info.connections.ai) connParts.push(`IA=${String(info.connections.ai).slice(0, 48)}`);
    if (connParts.length) {
      lines.push(`Integraciones: ${connParts.join(" · ")}`);
    }
  }

  const tel = info.telemetry;
  if (tel && Number(tel.totalCalls || 0) > 0) {
    const svcParts = Object.entries(tel.services || {})
      .sort((a, b) => b[1].calls - a[1].calls)
      .map(([name, st]) => (st.errors > 0 ? `${name}: ${st.calls} (${st.errors} err)` : `${name}: ${st.calls}`));
    lines.push(
      `Red (RAM): ${tel.totalCalls} llamadas · p50 ${tel.p50Ms || 0} ms · p95 ${
        tel.p95Ms || 0
      } ms · errores ${tel.totalErrors || 0}${svcParts.length ? ` (${svcParts.join(", ")})` : ""}`
    );
    const recErrs = Array.isArray(tel.recentErrors) ? tel.recentErrors.slice(-MAX_ERRORS) : [];
    if (recErrs.length) {
      lines.push("Últimos errores de red (sin PHI):");
      for (const e of recErrs) {
        const httpPart = e.status > 0 ? ` HTTP ${e.status}` : "";
        lines.push(
          `  - ${formatClockTime(e.ts)} ${e.service}/${e.op} ${e.code}${httpPart} (${e.durationMs} ms)`
        );
      }
    }
  }

  const diagList = Array.isArray(info.diagnostics) ? info.diagnostics.slice(-MAX_DIAG_EVENTS) : [];
  if (diagList.length) {
    lines.push("Eventos internos recientes (sin PHI):");
    for (const ev of diagList) {
      lines.push(`  - ${formatClockTime(ev.ts)} ${ev.scope}/${ev.code}`);
    }
  }

  const toast = `${versionLabel} · ${
    connected ? "Conectada" : "Sin sesión"
  } · ${loadedCount} at. · Bóveda: ${vaultEntries} · Sync ${
    syncOk ? "OK" : "local"
  } (copiado sin PHI)`;

  return {
    text: lines.join("\n"),
    toast,
  };
}
