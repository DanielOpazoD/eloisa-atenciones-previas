/**
 * Prescription normalization, clinical regimen simplification,
 * deduplicated indications/controls, and Plan/Conducta extraction.
 */
import { cleanText, stripAccents, formatDisplayDate, toArray } from "./formatters.js";

const DOSAGE_UNIT_LOWER_RE =
  /\b(Comprimidos?|C[aá]psulas?|Gotas?|Pomos?|Tabletas?|Sobres?|Ampollas?|Frascos?|Inhalaci[oó]n(?:es)?|Puffs?|Aplicaci[oó]n(?:es)?|Supositorios?|Parches?|Cucharadas?|Mililitros?|Unidades?)\b/g;

const SUPPRESSED_RECETA_ESTADOS = new Set(["pendiente", "por despachar"]);

/**
 * Strips noisy Rayen pharmacy dispatch statuses ("Pendiente", "Por Despachar")
 * so they never clutter prescription cards, document rows, or summaries.
 */
export function sanitizeRecetaEstado(estado) {
  const clean = cleanText(estado);
  if (!clean) return "";
  return SUPPRESSED_RECETA_ESTADOS.has(stripAccents(clean)) ? "" : clean;
}

export function normalizePrescripciones(prescList, recetasList) {
  const recetaMap = new Map();
  for (const r of toArray(recetasList)) {
    if (r && (r.Id || r.id)) {
      recetaMap.set(Number(r.Id || r.id), {
        id: Number(r.Id || r.id),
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
    .map((p) => {
      const idReceta = Number(p?.IdReceta || p?.idReceta || 0);
      const receta = recetaMap.get(idReceta) || null;
      return {
        id: p?.Id || 0,
        idReceta,
        descripcion: cleanText(
          p?.Descripcion || p?.DescripcionPrescripcion || p?.descripcion
        ),
        observacion: cleanText(p?.Observacion || p?.observacion),
        suspendido: Boolean(p?.Suspendido),
        esExterna: Boolean(p?.EsExterna || receta?.esExterna),
        receta,
      };
    })
    .filter((p) => p.descripcion || p.observacion);
}

export function normalizeRecetas(recetasList) {
  return toArray(recetasList)
    .map((r) => ({
      id: Number(r?.Id || r?.id || 0),
      tipo: cleanText(r?.TipoReceta),
      estado: sanitizeRecetaEstado(r?.EstadoReceta ?? r?.Estado ?? r?.EstadoDespacho),
      esExterna: Boolean(r?.EsExterna),
      esHearts: Boolean(r?.EsIniciativaHearts),
      esDispositivo: Boolean(r?.EsDispositivoMedico),
      fechaGeneracion: formatDisplayDate(r?.FechaGeneracion),
      fechaProximoDespacho: formatDisplayDate(r?.FechaProximoDespacho),
    }))
    .filter((r) => r.id > 0 || r.tipo || r.estado);
}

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

function stripRayenRecipeSuffix(text) {
  return cleanText(text)
    .replace(/\s+de\s+la\s+receta\s+n[°ºo.]?\s*\d+\.?\s*$/i, "")
    .replace(/\s+por\s+\d+\s+(?:d[ií]as?|mes(?:es)?|semanas?)\.?\s*$/i, "")
    .trim();
}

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

function normalizeCompactCompare(str) {
  return stripAccents(str).replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Merges OrdenAtencionInterna, Indicaciones, and OrdenesAtencion into one
 * deduplicated list so Rayen's triple-repeated control orders appear only once.
 */
export function getCleanIndicationsAndControls(att) {
  if (!att) return [];
  const out = [];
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

  const isRedundant = (text) => {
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
          c.cuantosDiasMas > 0 &&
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

export function extractAttentionPlan(att) {
  if (!att) return "";
  const blocks = [];
  for (const a of toArray(att.anamnesis)) {
    const extracted = extractPlanFromText(a.historia);
    if (extracted) blocks.push(extracted);
  }
  return blocks.join("\n\n").trim();
}

export function getFollowUpSignals(att) {
  if (!att) return [];
  const signals = [];
  if (toArray(att.especialidadesDerivadas).some((d) => d.tieneContrarreferencias)) {
    signals.push({ key: "contrarref", label: "Contrarref.", tone: "blue" });
  }
  if (toArray(att.ordenAtencionInterna).length > 0) {
    signals.push({ key: "control", label: "Control", tone: "teal" });
  }
  if (
    toArray(att.examenesSolicitados).length > 0 ||
    toArray(att.pruebasDiagnosticas).length > 0 ||
    toArray(att.ordenesLaboratorio).length > 0
  ) {
    signals.push({ key: "examenes", label: "Exámenes", tone: "slate" });
  }
  return signals;
}
