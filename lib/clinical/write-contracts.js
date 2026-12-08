/**
 * Clinical write-side eligibility & draft helpers for Eloísa v4.0 (Anamnesis editing & saving).
 * Pure ESM, zero DOM/Chrome dependencies.
 */
import { isOwnAttention } from "./normalizer.js";
import { cleanText } from "./formatters.js";
import { isPlainRecord, toPositiveInt } from "./coercion.js";

/** @import { Attention, SanitizedSession } from "./types.js" */

/**
 * Returns true ONLY when the logged-in clinician may safely open the live
 * Anamnesis editor for `att`:
 *  - Clinician is logged in with a valid positive integer `fnpId`
 *  - Encounter belongs to the active clinician (`isOwnAttention`)
 *  - Either it is an existing open encounter (`id > 0 && flags.abierta`),
 *    OR it is a freshly-started (`Iniciado`) appointment with a valid `idCita`
 *    (server-side `FETCH_OPEN_ATTENTION_FOR_EDIT` still verifies `Estado === 1`
 *    and `IdFuncionarioPrestador === fnpId` before any write).
 * @param {Attention | null | undefined} att
 * @param {SanitizedSession | null | undefined} session
 * @returns {boolean}
 */
export function canEditAttentionAnamnesis(att, session) {
  if (!isPlainRecord(att) || !isPlainRecord(session) || session.loggedIn !== true) return false;
  const fnpId = toPositiveInt(session.fnpId);
  if (fnpId === null) return false;
  if (!isOwnAttention(att, fnpId)) return false;

  if (!att.isScheduledOnly) {
    return toPositiveInt(att.id) !== null && att.flags?.abierta === true;
  }

  return toPositiveInt(att.idCita) !== null && att.appointmentStatus === "iniciado";
}

/**
 * Converts Markdown-formatted AI drafts into clean plain clinical prose suitable
 * for Eloísa's plain-text `HistoriaEnfermedad` field (removes `#`, `**`, backticks).
 * @param {string} markdown
 */
export function stripMarkdownForClinicalNote(markdown) {
  const lines = String(markdown || "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const cleaned = lines.map((line) => {
    let out = line;
    // Turn Markdown headings (`### Plan`) into clean section lines (`Plan:`)
    out = out.replace(/^\s*#{1,6}\s+(.+?)\s*:?\s*$/, "$1:");
    // Unwrap bold / italic / inline code markers without dropping clinical terms
    out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
    out = out.replace(/__([^_]+)__/g, "$1");
    out = out.replace(/`([^`]+)`/g, "$1");
    // Normalize bullet symbols to crisp `- `
    out = out.replace(/^\s*[*•]\s+/, "- ");
    return out.trimEnd();
  });

  return cleaned
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Combines an existing Eloísa `HistoriaEnfermedad` text with a clinical draft safely.
 * @param {string} existingText
 * @param {string} draftText
 * @param {"append"|"replace"} [mode]
 */
export function mergeDraftIntoAnamnesis(existingText, draftText, mode = "append") {
  const current = cleanText(existingText);
  const incoming = stripMarkdownForClinicalNote(draftText);
  if (!incoming) return current;
  if (mode === "replace" || !current) return incoming;
  return `${current}\n\n${incoming}`;
}
