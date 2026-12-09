// @ts-check
/**
 * Pure editorial classification & month/year grouping for clinical encounters.
 * Zero DOM, zero network, zero PHI persistence.
 *
 * Categories (each maps to a semantic 3px bar & subtle icon in light/dark mode):
 *  - `emergency`    Urgencia / SAPU / SUR / SAR
 *  - `inpatient`    Hospitalización / Alta / Epicrisis / Sala
 *  - `telemedicine` Telemedicina / Teleconsulta / Remota
 *  - `nursing`      Enfermería / Matrona / TENS / Equipo clínico no médico
 *  - `medical`      Consulta médica / Control crónico
 */

/**
 * @typedef {"medical" | "emergency" | "inpatient" | "telemedicine" | "nursing"} EditorialAttentionKind
 * @typedef {{
 *   kind: EditorialAttentionKind,
 *   label: string,
 *   icon: "stethoscope" | "zap" | "clipboard" | "phone" | "shield",
 *   cssClass: string,
 * }} EditorialIdentity
 */

const SPANISH_MONTHS = Object.freeze([
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
]);

const EMERGENCY_RE = /\b(?:urgenc\w*|sapu|sar|sur|emergenc\w*)\b/i;
const INPATIENT_RE = /\b(?:hospit\w*|epicris\w*|alta\s+hosp\w*|egreso|sala\s+de|uci|uti|pabell[oó]n)\b/i;
const TELEMED_RE = /\b(?:telemed\w*|telecons\w*|tlm|telef[oó]nic\w*|videocons\w*|remota)\b/i;
const NURSING_RE =
  /\b(?:enferm\w*|matron\w*|tens|nutric\w*|kines\w*|fonoaud\w*|psic[oó]log\w*|odont\w*|curaci[oó]n|vacun\w*|procedim\w*)\b/i;

/** @type {Readonly<Record<EditorialAttentionKind, EditorialIdentity>>} */
const IDENTITIES = Object.freeze({
  medical: {
    kind: "medical",
    label: "Consulta médica",
    icon: "stethoscope",
    cssClass: "kind-medical",
  },
  emergency: {
    kind: "emergency",
    label: "Urgencia",
    icon: "zap",
    cssClass: "kind-emergency",
  },
  inpatient: {
    kind: "inpatient",
    label: "Hospitalización / Alta",
    icon: "clipboard",
    cssClass: "kind-inpatient",
  },
  telemedicine: {
    kind: "telemedicine",
    label: "Telemedicina",
    icon: "phone",
    cssClass: "kind-telemedicine",
  },
  nursing: {
    kind: "nursing",
    label: "Enfermería / Equipo",
    icon: "shield",
    cssClass: "kind-nursing",
  },
});

/**
 * Classifies an encounter into one of 5 editorial clinical identities.
 * @param {import("./types.js").Attention | Record<string, unknown> | null | undefined} att
 * @param {{ isMedical?: boolean }} [opts]
 * @returns {EditorialIdentity}
 */
export function classifyAttentionIdentity(att, opts = {}) {
  const rec = /** @type {Record<string, unknown>} */ (att || {});
  const flags = /** @type {Record<string, unknown>} */ (rec.flags || {});
  const tipo = String(rec.tipoDeAtencion || "");
  const razon = String(rec.razonCita || "");
  const funcs = Array.isArray(rec.funcionarios) ? rec.funcionarios : [];
  const instr = funcs
    .map((f) => String(/** @type {Record<string, unknown>} */ (f || {}).instrumento || ""))
    .join(" ");
  const text = `${tipo} ${razon} ${instr}`.trim();

  if (flags.esUrgencia || EMERGENCY_RE.test(text)) return IDENTITIES.emergency;
  if (INPATIENT_RE.test(text)) return IDENTITIES.inpatient;
  if (TELEMED_RE.test(text)) return IDENTITIES.telemedicine;
  if (opts.isMedical === false || NURSING_RE.test(text)) return IDENTITIES.nursing;
  return IDENTITIES.medical;
}

/**
 * Extracts normalized month/year divider metadata for an encounter.
 * @param {{ fechaTs?: number, fechaRaw?: string, fechaDisplay?: string } | null | undefined} att
 * @returns {{ key: string, year: string, monthLabel: string, fullLabel: string } | null}
 */
export function extractMonthYearDivider(att) {
  if (!att) return null;
  let year = 0;
  let monthIdx = -1;

  if (typeof att.fechaTs === "number" && att.fechaTs > 0 && Number.isFinite(att.fechaTs)) {
    const d = new Date(att.fechaTs);
    if (!Number.isNaN(d.getTime())) {
      year = d.getFullYear();
      monthIdx = d.getMonth();
    }
  }
  if (monthIdx < 0) {
    const raw = String(att.fechaRaw || "");
    const mCompact = raw.match(/^(\d{4})(\d{2})/);
    if (mCompact) {
      year = Number(mCompact[1]);
      monthIdx = Number(mCompact[2]) - 1;
    } else {
      const disp = String(att.fechaDisplay || "");
      const mDmy = disp.match(/\b(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b/);
      if (mDmy) {
        year = Number(mDmy[3]);
        monthIdx = Number(mDmy[2]) - 1;
      }
    }
  }
  if (!(year >= 1900 && monthIdx >= 0 && monthIdx <= 11)) return null;
  const monthLabel = SPANISH_MONTHS[monthIdx];
  const mm = String(monthIdx + 1).padStart(2, "0");
  return {
    key: `${year}-${mm}`,
    year: String(year),
    monthLabel,
    fullLabel: `${monthLabel} ${year}`,
  };
}
