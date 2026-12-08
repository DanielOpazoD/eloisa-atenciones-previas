/**
 * Prescription normalization, clinical regimen simplification,
 * deduplicated indications/controls, and Plan/Conducta extraction.
 */
import { cleanText, stripAccents, formatDisplayDate, toArray } from "./formatters.js";
import { isPlainRecord } from "./coercion.js";

/** @import { Attention, CleanControlItem, Prescription, Receta } from "./types.js" */

/** @typedef {{ key: string, singular: string, plural: string, daysPerUnit: number }} DurationUnitSpec */
/** @typedef {{ amount: number, unitKey: string, unit: DurationUnitSpec, approxDays: number, label: string }} PrescriptionDuration */
/** @typedef {Record<string, unknown>} UnknownRecord */

/** @param {unknown} val @returns {UnknownRecord} */
function asRec(val) {
  return isPlainRecord(val) ? val : {};
}

const DOSAGE_UNIT_LOWER_RE =
  /\b(Comprimidos?|C[aá]psulas?|Gotas?|Pomos?|Tabletas?|Sobres?|Ampollas?|Frascos?|Inhalaci[oó]n(?:es)?|Puffs?|Aplicaci[oó]n(?:es)?|Supositorios?|Parches?|Cucharadas?|Mililitros?|Unidades?)\b/g;

const GALENIC_SUFFIX_RE =
  /[\s,;\-–—]+(?:comprimidos?|c[aá]psulas?|soluci[oó]n(?:\s+(?:para|oral|inyectable|oft[aá]lmic[ao]|t[oó]pic[ao]|nasal))?|suspensi[oó]n(?:\s+(?:oral|inyectable|oft[aá]lmic[ao]|nasal|para))?|jarabe|gotas\s+(?:orales|oft[aá]lmicas|[oó]ticas|nasales)|tabletas?|grageas?|polvo(?:\s+(?:para|oral|liofilizado))?|sobres?|granulado|crema(?:\s+(?:t[oó]pica|vaginal|d[eé]rmica))?|ung[uü]ento(?:\s+(?:oft[aá]lmico|t[oó]pico|d[eé]rmico))?|pomada|gel(?:\s+(?:t[oó]pico|oft[aá]lmico|oral|d[eé]rmico))?|loci[oó]n|aerosol(?:\s+(?:para|nasal|oral|t[oó]pico))?|inhalador|spray|emulsi[oó]n|supositorios?|[oó]vulos?|parches?(?:\s+transd[eé]rmicos?)?|colirio|elixir|inyectable|frasco(?:\s+ampolla)?|ampollas?|jeringa\s+prellenada|pomo|tubo|envase|bl[ií]ster)\b.*$/i;

const COMPACT_UNIT_TOKEN =
  "(?:comp|cap|gt|puff|apl|cda|cdta|sobre|parche|sup|amp|ml|mg|mcg|UI|U)";
const HOURS_UNIT_RE = "(?:horas?|hrs?|h)(?:\\.(?=\\s|$|[,;])|\\b)";

const SUPPRESSED_RECETA_ESTADOS = new Set(["pendiente", "por despachar"]);

/**
 * Strips noisy Rayen pharmacy dispatch statuses ("Pendiente", "Por Despachar")
 * so they never clutter prescription cards, document rows, or summaries.
 * @param {unknown} estado
 * @returns {string}
 */
export function sanitizeRecetaEstado(estado) {
  const clean = cleanText(estado);
  if (!clean) return "";
  return SUPPRESSED_RECETA_ESTADOS.has(stripAccents(clean)) ? "" : clean;
}

/** @param {unknown} prescList @param {unknown} recetasList @returns {Prescription[]} */
export function normalizePrescripciones(prescList, recetasList) {
  /** @type {Map<number, Receta>} */
  const recetaMap = new Map();
  for (const rawR of toArray(recetasList)) {
    const r = asRec(rawR);
    const id = Number(r.Id || r.id || 0);
    if (id) {
      recetaMap.set(id, {
        id,
        tipo: cleanText(r.TipoReceta),
        estado: sanitizeRecetaEstado(r.EstadoReceta ?? r.Estado ?? r.EstadoDespacho),
        esExterna: Boolean(r.EsExterna),
        esHearts: Boolean(r.EsIniciativaHearts),
        esDispositivo: Boolean(r.EsDispositivoMedico),
        fechaGeneracion: formatDisplayDate(r.FechaGeneracion),
        fechaProximoDespacho: formatDisplayDate(r.FechaProximoDespacho),
      });
    }
  }

  return toArray(prescList)
    .map((rawP) => {
      const p = asRec(rawP);
      const idReceta = Number(p.IdReceta || p.idReceta || 0);
      const receta = recetaMap.get(idReceta) || null;
      return {
        id: Number(p.Id || 0),
        idReceta,
        descripcion: cleanText(
          p.Descripcion || p.DescripcionPrescripcion || p.descripcion
        ),
        observacion: cleanText(p.Observacion || p.observacion),
        duracion: Number(p.Duracion ?? p.duracion ?? 0),
        tipoUnidadDuracion: Number(p.TipoUnidadDuracion ?? p.tipoUnidadDuracion ?? 0),
        suspendido: Boolean(p.Suspendido),
        esExterna: Boolean(p.EsExterna || receta?.esExterna),
        receta,
      };
    })
    .filter((p) => p.descripcion || p.observacion);
}

/** @param {unknown} recetasList @returns {Receta[]} */
export function normalizeRecetas(recetasList) {
  return toArray(recetasList)
    .map((rawR) => {
      const r = asRec(rawR);
      return {
        id: Number(r.Id || r.id || 0),
        tipo: cleanText(r.TipoReceta),
        estado: sanitizeRecetaEstado(r.EstadoReceta ?? r.Estado ?? r.EstadoDespacho),
        esExterna: Boolean(r.EsExterna),
        esHearts: Boolean(r.EsIniciativaHearts),
        esDispositivo: Boolean(r.EsDispositivoMedico),
        fechaGeneracion: formatDisplayDate(r.FechaGeneracion),
        fechaProximoDespacho: formatDisplayDate(r.FechaProximoDespacho),
      };
    })
    .filter((r) => r.id > 0 || r.tipo || r.estado);
}

/** @param {readonly Receta[] | null | undefined} recetas @param {readonly Prescription[] | null | undefined} prescripciones @returns {Receta[]} */
export function ensureRecetasFromPrescripciones(recetas, prescripciones) {
  const list = [...toArray(recetas)];
  const seenIds = new Set(list.filter((r) => r.id > 0).map((r) => r.id));
  for (const p of toArray(prescripciones)) {
    if (p?.idReceta > 0 && !seenIds.has(p.idReceta)) {
      seenIds.add(p.idReceta);
      list.push({
        id: p.idReceta,
        tipo: p.receta?.tipo || "Receta",
        estado: sanitizeRecetaEstado(p.receta?.estado),
        esExterna: Boolean(p.esExterna || p.receta?.esExterna),
        esHearts: Boolean(p.receta?.esHearts),
        esDispositivo: Boolean(p.receta?.esDispositivo),
        fechaGeneracion: p.receta?.fechaGeneracion || "",
        fechaProximoDespacho: p.receta?.fechaProximoDespacho || "",
      });
    }
  }
  return list;
}

const DURATION_UNITS = Object.freeze({
  hora: { key: "hora", singular: "hora", plural: "horas", daysPerUnit: 1 / 24 },
  dia: { key: "dia", singular: "día", plural: "días", daysPerUnit: 1 },
  semana: { key: "semana", singular: "semana", plural: "semanas", daysPerUnit: 7 },
  mes: { key: "mes", singular: "mes", plural: "meses", daysPerUnit: 30 },
  anio: { key: "anio", singular: "año", plural: "años", daysPerUnit: 365 },
});

/** @type {Readonly<Record<number, { key: string, singular: string, plural: string, daysPerUnit: number }>>} */
const RAYEN_DURATION_UNIT_MAP = Object.freeze({
  3: DURATION_UNITS.hora,
  4: DURATION_UNITS.dia,
  5: DURATION_UNITS.semana,
  6: DURATION_UNITS.mes,
  7: DURATION_UNITS.anio,
});

const DURATION_PRIMARY_RE =
  /\b(?:por|durante)\s+(\d+)\s*(d[ií]as?|semanas?|mes(?:es)?|a[ñn]os?|horas?)\b/i;
const DURATION_SHORTHAND_RE =
  /\bx\s*(\d+)\s*(d[ií]as?|semanas?|mes(?:es)?|a[ñn]os?)\b/i;

/** @param {unknown} rawUnit @returns {DurationUnitSpec | null} */
function resolveDurationUnitFromToken(rawUnit) {
  const norm = stripAccents(rawUnit).toLowerCase();
  if (norm.startsWith("dia")) return DURATION_UNITS.dia;
  if (norm.startsWith("sem")) return DURATION_UNITS.semana;
  if (norm.startsWith("mes")) return DURATION_UNITS.mes;
  if (norm.startsWith("ano")) return DURATION_UNITS.anio;
  if (norm.startsWith("hor")) return DURATION_UNITS.hora;
  return null;
}

/** @param {number} amount @param {{ singular: string, plural: string }} unit */
function formatDurationValue(amount, unit) {
  return `${amount} ${amount === 1 ? unit.singular : unit.plural}`;
}

/**
 * Extracts structured or text-embedded treatment duration from a single Rayen prescription
 * (e.g. "por 12 meses" -> "12 meses", "por 180 días" -> "180 días", "por 5 Dias" -> "5 días").
 * @param {unknown} rawP
 * @returns {PrescriptionDuration | null}
 */
export function extractPrescriptionDuration(rawP) {
  if (!isPlainRecord(rawP)) return null;
  const p = rawP;

  const rawDur = Number(p.duracion ?? p.Duracion ?? 0);
  const rawUnitId = Number(p.tipoUnidadDuracion ?? p.TipoUnidadDuracion ?? 0);
  if (rawDur > 0 && RAYEN_DURATION_UNIT_MAP[rawUnitId]) {
    const unit = RAYEN_DURATION_UNIT_MAP[rawUnitId];
    return {
      amount: rawDur,
      unitKey: unit.key,
      unit,
      approxDays: rawDur * unit.daysPerUnit,
      label: formatDurationValue(rawDur, unit),
    };
  }

  const sources = [
    cleanText(p.descripcion || p.Descripcion || p.DescripcionPrescripcion),
    cleanText(p.observacion || p.Observacion),
  ].filter(Boolean);

  for (const text of sources) {
    const match = text.match(DURATION_PRIMARY_RE) || text.match(DURATION_SHORTHAND_RE);
    if (!match) continue;
    const amount = Number(match[1]);
    const unit = resolveDurationUnitFromToken(match[2]);
    if (!(amount > 0) || !unit) continue;
    return {
      amount,
      unitKey: unit.key,
      unit,
      approxDays: amount * unit.daysPerUnit,
      label: formatDurationValue(amount, unit),
    };
  }
  return null;
}

/**
 * Summarizes the duration of an emitted recipe across its associated prescriptions
 * (e.g. "12 meses", "180 días", "3–5 días", "hasta 6 meses").
 * @param {unknown} receta
 * @param {unknown} prescripciones
 * @param {number} [totalRecetasCount]
 * @returns {string}
 */
export function getRecipeDurationLabel(receta, prescripciones, totalRecetasCount = 1) {
  const recetaObj = asRec(receta);
  const rid = Number(recetaObj.id || recetaObj.Id || 0);
  const list = toArray(prescripciones);
  if (!list.length) return "";

  const direct = list.filter((rawP) => {
    const p = asRec(rawP);
    const pRid = Number(p.idReceta ?? p.IdReceta ?? 0);
    if (rid > 0 && pRid === rid) return true;
    return totalRecetasCount === 1 && pRid === 0;
  });
  if (!direct.length) return "";

  const active = direct.filter((rawP) => {
    const p = asRec(rawP);
    return !p.suspendido && !p.Suspendido;
  });
  const pool = active.length ? active : direct;

  /** @type {PrescriptionDuration[]} */
  const found = [];
  const seen = new Set();
  for (const p of pool) {
    const dur = extractPrescriptionDuration(p);
    if (!dur) continue;
    const key = `${dur.unitKey}:${dur.amount}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(dur);
  }
  if (!found.length) return "";
  if (found.length === 1) return found[0].label;

  const sameUnit = found.every((d) => d.unitKey === found[0].unitKey);
  if (sameUnit) {
    found.sort((a, b) => a.amount - b.amount);
    const min = found[0];
    const max = found[found.length - 1];
    return `${min.amount}–${max.amount} ${max.unit.plural}`;
  }

  found.sort((a, b) => b.approxDays - a.approxDays);
  return `hasta ${found[0].label}`;
}

/** @param {unknown} text @returns {string} */
function stripRayenRecipeSuffix(text) {
  return cleanText(text)
    .replace(/\s+de\s+la\s+receta\s+n[°ºo.]?\s*\d+\.?\s*$/i, "")
    .replace(/\s+por\s+\d+\s+(?:d[ií]as?|mes(?:es)?|semanas?)\.?\s*$/i, "")
    .trim();
}

/** @param {unknown} obs @param {string} drugPart @returns {string} */
function stripLeadingDrugPrefix(obs, drugPart) {
  const cleanObs = cleanText(obs);
  if (!cleanObs || !drugPart) return cleanObs;
  const colonMatch = cleanObs.match(/^([^:]{2,70}):\s*(.+)$/);
  if (!colonMatch) return cleanObs;

  const prefixNorm = stripAccents(colonMatch[1]);
  const drugNorm = stripAccents(drugPart);
  const drugWords = drugNorm.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  const prefixWords = prefixNorm.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
  if (!drugWords.length || !prefixWords.length) return cleanObs;

  if (
    prefixWords[0] === drugWords[0] ||
    (drugWords.length >= 2 &&
      prefixWords.includes(drugWords[0]) &&
      prefixWords.includes(drugWords[1]))
  ) {
    return cleanText(colonMatch[2]);
  }
  return cleanObs;
}

/**
 * Formats a Rayen prescription into one crisp clinical line without boilerplate.
 * @param {{ descripcion?: unknown, observacion?: unknown } | null | undefined} p
 * @returns {string}
 */
export function formatSimplifiedPrescription(p) {
  if (!p) return "";
  const rawDesc = cleanText(p.descripcion);
  const rawObs = cleanText(p.observacion);

  let drugPart = rawDesc;
  let rayenDosePart = "";
  const colonIdx = rawDesc.indexOf(":");
  if (colonIdx !== -1) {
    drugPart = rawDesc.slice(0, colonIdx);
    rayenDosePart = rawDesc.slice(colonIdx + 1);
  }
  drugPart = cleanText(drugPart)
    .replace(/\s+,/g, ",")
    .replace(/\s{2,}/g, " ");

  if (rawObs) {
    let obsText = stripLeadingDrugPrefix(rawObs, drugPart);
    obsText = stripRayenRecipeSuffix(obsText);
    if (drugPart && obsText) return `${drugPart}: ${obsText}`;
    return obsText || drugPart;
  }

  let doseText = stripRayenRecipeSuffix(rayenDosePart);
  doseText = doseText.replace(DOSAGE_UNIT_LOWER_RE, (m) => m.toLowerCase());
  if (drugPart && doseText) return `${drugPart}: ${doseText}`;
  return drugPart || doseText;
}

/**
 * Strips verbose galenic form & container boilerplate from Rayen drug names
 * while preserving the generic name and strength/concentration.
 * @param {unknown} drugPart
 * @returns {string}
 */
export function compactDrugName(drugPart) {
  let drug = cleanText(drugPart)
    .replace(/\s+,/g, ",")
    .replace(/\s{2,}/g, " ");
  if (!drug) return "";

  const match = drug.match(GALENIC_SUFFIX_RE);
  if (match && typeof match.index === "number" && match.index >= 3) {
    drug = drug.slice(0, match.index);
  }
  return drug.replace(/[,;\-–—\s]+$/, "").trim();
}

/**
 * Compacts clinical dosing regimens into terse chart-ready shorthand
 * (e.g. "1.5 comprimidos cada 24 horas" -> "1.5 comp/d", "15 gotas cada 12 horas" -> "15 gt c12h").
 * @param {unknown} dosePart
 * @returns {string}
 */
export function compactDoseRegimen(dosePart) {
  let text = cleanText(dosePart);
  if (!text) return "";

  text = text
    .replace(/\bcomprimidos?\b/gi, "comp")
    .replace(/\bc[aá]psulas?\b/gi, "cap")
    .replace(/\bgotas?\b/gi, "gt")
    .replace(/\b(?:inhalaci[oó]n(?:es)?|puffs?)\b/gi, "puff")
    .replace(/\baplicaci[oó]n(?:es)?\b/gi, "apl")
    .replace(/\bcucharaditas?\b/gi, "cdta")
    .replace(/\bcucharadas?\b/gi, "cda")
    .replace(/\bsupositorios?\b/gi, "sup")
    .replace(/\bampollas?\b/gi, "amp")
    .replace(/\bmililitros?\b/gi, "ml")
    .replace(/(\d)\s+unidades?\b/gi, "$1 U");

  text = text.replace(
    new RegExp(
      `\\b(${COMPACT_UNIT_TOKEN})\\s+(?:cada\\s+24\\s*${HOURS_UNIT_RE}|cada\\s+1\\s*d[ií]a\\b|(?:1\\s+vez\\s+)?al\\s+d[ií]a\\b)`,
      "gi"
    ),
    "$1/d"
  );
  text = text.replace(new RegExp(`\\bcada\\s+24\\s*${HOURS_UNIT_RE}`, "gi"), "c24h");

  text = text.replace(
    new RegExp(
      `\\b(${COMPACT_UNIT_TOKEN})\\s+(?:cada\\s+7\\s*d[ií]as?\\b|1\\s+vez\\s+(?:a\\s+la|por)\\s+semana\\b)`,
      "gi"
    ),
    "$1/sem"
  );
  text = text.replace(/\b1\s+vez\s+(?:a\s+la|por)\s+semana\b/gi, "1/sem");
  text = text.replace(/\bcada\s+7\s*d[ií]as?\b/gi, "c7d");

  text = text.replace(new RegExp(`\\bcada\\s+(\\d+)\\s*${HOURS_UNIT_RE}`, "gi"), "c$1h");
  text = text.replace(/\bcada\s+(\d+)\s*d[ií]as?\b/gi, "c$1d");
  text = text.replace(/\bS\.?O\.?S\.?(?=\s|$|[,;])/gi, "SOS");

  return text
    .replace(/\s{2,}/g, " ")
    .replace(/[.\s;,]+$/, "")
    .trim();
}

/**
 * Formats a prescription into ultra-brief clinical shorthand for clipboard export
 * (e.g. "Espironolactona 25 mg: 1.5 comp/d").
 * @param {{ descripcion?: unknown, observacion?: unknown } | null | undefined} p
 * @returns {string}
 */
export function formatCompactPrescription(p) {
  const simplified = formatSimplifiedPrescription(p);
  if (!simplified) return "";
  const colonIdx = simplified.indexOf(":");
  if (colonIdx === -1) {
    return compactDoseRegimen(compactDrugName(simplified));
  }
  const drug = compactDrugName(simplified.slice(0, colonIdx));
  const dose = compactDoseRegimen(simplified.slice(colonIdx + 1));
  if (drug && dose) return `${drug}: ${dose}`;
  return drug || dose;
}

/**
 * Builds clean simplified prescription text for clipboard export in either
 * terse 1-line shorthand (`mode: "inline"`) or bulleted lines (`mode: "list"`).
 * Excludes suspended prescriptions by default.
 * @param {Attention | null | undefined} att
 * @param {{ mode?: "inline" | "list", includeSuspended?: boolean }} [opts]
 * @returns {string}
 */
export function buildSimplifiedPrescriptionText(
  att,
  { mode = "inline", includeSuspended = false } = {}
) {
  if (!att) return "";
  const presc = toArray(att.prescripciones);
  const activeRx = presc
    .filter((p) => !p?.suspendido)
    .map((p) => formatCompactPrescription(p))
    .filter(Boolean);
  const patientTx = toArray(att.tratamientoPaciente)
    .map((t) => formatCompactPrescription({ descripcion: t?.text, observacion: t?.extra }))
    .filter(Boolean);
  const active = [...activeRx, ...patientTx];

  const suspended = includeSuspended
    ? presc
        .filter((p) => p?.suspendido)
        .map((p) => formatCompactPrescription(p))
        .filter(Boolean)
    : [];

  if (mode === "list") {
    const lines = active.map((line) => `- ${line}`);
    if (suspended.length) {
      if (lines.length) lines.push("");
      lines.push("Suspendidos:");
      for (const s of suspended) lines.push(`- ${s}`);
    }
    return lines.join("\n").trim();
  }

  const inline = active.join(", ");
  if (suspended.length) {
    return inline
      ? `${inline} | Suspendidos: ${suspended.join(", ")}`
      : `Suspendidos: ${suspended.join(", ")}`;
  }
  return inline;
}

/** @param {unknown} str @returns {string} */
function normalizeCompactCompare(str) {
  return stripAccents(str).replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Merges OrdenAtencionInterna, Indicaciones, and OrdenesAtencion into one
 * deduplicated list so Rayen's triple-repeated control orders appear only once.
 * @param {Attention | null | undefined} att
 * @returns {CleanControlItem[]}
 */
export function getCleanIndicationsAndControls(att) {
  if (!att) return [];
  /** @type {CleanControlItem[]} */
  const out = [];
  /** @type {string[]} */
  const coveredNorms = [];
  const seenKeys = new Set();

  for (const o of toArray(att.ordenAtencionInterna)) {
    const timing = [
      o.cuantosDiasMas ? `Control en ${o.cuantosDiasMas} días` : "",
      o.fechaSugerida ? `Sugerido: ${o.fechaSugerida}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const main = o.motivo || "Control programado";
    const normMain = normalizeCompactCompare(main);
    const dedupeKey = `${normMain}|${o.fechaSugerida || ""}|${o.cuantosDiasMas || 0}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    if (normMain.length >= 4) coveredNorms.push(normMain);

    out.push({
      kind: "control",
      main,
      sub: timing,
      prioridadAlta: Boolean(o.prioridadAlta),
      cuantosDiasMas: o.cuantosDiasMas || 0,
      fechaSugerida: o.fechaSugerida || "",
    });
  }

  const isRedundant = (/** @type {unknown} */ rawText) => {
    const text = cleanText(rawText);
    const norm = normalizeCompactCompare(text);
    if (!norm) return true;
    for (const prev of coveredNorms) {
      if (norm === prev) return true;
      if (prev.length >= 8 && norm.includes(prev)) return true;
      if (norm.length >= 8 && prev.includes(norm)) return true;
    }
    if (norm.startsWith("proximo control en ") && out.some((c) => c.kind === "control")) {
      for (const c of out) {
        if (c.kind !== "control") continue;
        if (c.fechaSugerida && text.includes(c.fechaSugerida)) return true;
        if (
          Number(c.cuantosDiasMas) > 0 &&
          norm.includes(`proximo control en ${c.cuantosDiasMas} dia`)
        ) {
          return true;
        }
      }
    }
    return false;
  };

  for (const ind of toArray(att.indicaciones)) {
    if (isRedundant(ind.text)) continue;
    coveredNorms.push(normalizeCompactCompare(ind.text));
    out.push({
      kind: "indicacion",
      main: ind.text,
      sub: ind.extra || "",
      prioridadAlta: false,
    });
  }

  for (const oa of toArray(att.ordenesAtencion)) {
    if (isRedundant(oa.text)) continue;
    coveredNorms.push(normalizeCompactCompare(oa.text));
    out.push({
      kind: "orden",
      main: oa.text,
      sub: oa.extra || "",
      prioridadAlta: false,
    });
  }

  return out;
}

/**
 * Detects explicit Plan / Conducta / Indicaciones blocks inside free-text anamnesis
 * (kept available for future clinical summary & decision-support features).
 * @param {unknown} text
 * @returns {string}
 */
export function extractPlanFromText(text) {
  const raw = cleanText(text);
  if (!raw) return "";
  const lines = raw.split(/\r?\n/);
  const planHeaderRe =
    /^\s*(?:plan(?:\s+de\s+manejo|\s+terap[eé]utico)?|conducta|indicaciones?)\s*[:\/\-–—]\s*(.*)$/i;

  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(planHeaderRe);
    if (m) {
      const collected = [];
      const inlineRest = cleanText(m[1]);
      if (inlineRest) collected.push(inlineRest);
      for (let j = i + 1; j < lines.length; j += 1) {
        collected.push(lines[j]);
      }
      const planText = collected.join("\n").trim();
      if (planText.length >= 4) return planText;
    }
  }
  return "";
}

/** @param {Attention | null | undefined} att */
export function extractAttentionPlan(att) {
  if (!att) return "";
  const blocks = [];
  for (const a of toArray(att.anamnesis)) {
    const extracted = extractPlanFromText(a.historia);
    if (extracted) blocks.push(extracted);
  }
  return blocks.join("\n\n").trim();
}
