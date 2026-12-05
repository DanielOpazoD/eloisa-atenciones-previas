/**
 * Strictly zero-PHI diagnostic status builder for `Ctrl/Cmd + K` -> "Estado del panel".
 * Reports only structural counters and feature flags (never patient or clinician identifiers).
 */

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
 * }} info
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
