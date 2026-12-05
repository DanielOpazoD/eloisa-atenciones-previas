/**
 * Filtering, dynamic clinical facets, medical-encounter classification,
 * patient grouping, and plain-text clipboard formatters.
 */
import Contracts from "./contracts.js";
import {
  toArray,
  cleanText,
  stripAccents,
  normalizeRut,
  getPrimaryDiagnosisLabel,
} from "./formatters.js";
import {
  formatSimplifiedPrescription,
  buildSimplifiedPrescriptionText,
  extractAttentionPlan,
} from "./prescriptions.js";

const TELE_SPECIALTY_LABELS = [
  { match: /^reumatolog/, key: "reumatologia", label: "Telereumatología" },
  { match: /^gastroenterolog/, key: "gastroenterologia", label: "Telegastroenterología" },
  { match: /^nefrolog/, key: "nefrologia", label: "Telenefrología" },
  { match: /^broncopulmonar/, key: "broncopulmonar", label: "Telebroncopulmonar" },
  { match: /^endocrinolog/, key: "endocrinologia", label: "Teleendocrinología" },
  { match: /^neurocirug/, key: "neurocirugia", label: "Teleneurocirugía" },
  { match: /^neurolog/, key: "neurologia", label: "Teleneurología" },
  { match: /^diabetolog/, key: "diabetologia", label: "Telediabetología" },
  { match: /^cardiolog/, key: "cardiologia", label: "Telecardiología" },
  { match: /^dermatolog/, key: "dermatologia", label: "Teledermatología" },
  { match: /^hematolog/, key: "hematologia", label: "Telehematología" },
  { match: /^urolog/, key: "urologia", label: "Teleurología" },
  { match: /^traumatolog/, key: "traumatologia", label: "Teletraumatología" },
  { match: /^psiquiatr/, key: "psiquiatria", label: "Telepsiquiatría" },
  { match: /^infectolog/, key: "infectologia", label: "Teleinfectología" },
  { match: /^nutricion/, key: "nutricion", label: "Telenutrición" },
  { match: /^cirugia\s+vascular/, key: "cirugia-vascular", label: "TLM Cirugía Vascular" },
  { match: /^cirugia\s+cabeza/, key: "cirugia-cabeza-cuello", label: "TLM Cirugía Cabeza y Cuello" },
  { match: /^saos\b/, key: "saos", label: "TLM SAOS" },
];

/**
 * Extracts a canonical telemedicine specialty from Rayen attention types such as
 * "TLM Reumatología", "Pre-TLM Gastroenterología Adulto", or "Telenefrología".
 */
export function extractTeleSpecialty(tipoDeAtencion) {
  const raw = cleanText(tipoDeAtencion);
  if (!raw) return null;
  const norm = stripAccents(raw);
  const m =
    norm.match(/\b(?:pre[-\s]*)?(?:tlm|telemedicina)[-\s:]+(.+)$/) ||
    norm.match(/\btele(?!fon)[-\s:]*([a-z]{4,}.*)$/);
  if (!m) return null;

  const rest = m[1]
    .replace(/\s*[-–—]\s*(?:consulta\s+(?:nueva|repetida|abreviada|post[-\s]*alta)|control.*|ingreso.*).*$/i, "")
    .replace(/\b(?:adultos?|infantil(?:es)?|pediatric[oa]s?|hhr|cae)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!rest) return null;

  for (const rule of TELE_SPECIALTY_LABELS) {
    if (rule.match.test(rest)) {
      return { key: rule.key, label: rule.label };
    }
  }

  const key = rest.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!key) return null;
  const pretty = rest
    .split(/\s+/)
    .map((w) => (w.length > 2 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
  return { key, label: `TLM ${pretty}` };
}

export function matchesAttentionTypeFilter(att, filterValue) {
  const f = cleanText(filterValue);
  if (!f) return true;
  if (!att) return false;
  if (f === "__TLM_ALL__") {
    return Boolean(extractTeleSpecialty(att.tipoDeAtencion));
  }
  if (f.startsWith("tlm:")) {
    const targetKey = f.slice(4);
    return extractTeleSpecialty(att.tipoDeAtencion)?.key === targetKey;
  }
  if (f.startsWith("type:")) {
    const targetNorm = f.slice(5);
    return stripAccents(att.tipoDeAtencion) === targetNorm;
  }
  return stripAccents(att.tipoDeAtencion).includes(stripAccents(f));
}

export function matchesIcFilter(att, filterValue) {
  const f = cleanText(filterValue);
  if (!f) return true;
  const ics = toArray(att?.especialidadesDerivadas);
  if (f === "__ANY__") return ics.length > 0;
  if (f.startsWith("ic:")) {
    const targetNorm = f.slice(3);
    return ics.some((d) => stripAccents(d.descripcion) === targetNorm);
  }
  const needle = stripAccents(f);
  return ics.some((d) => stripAccents(d.descripcion).includes(needle));
}

export function matchesStatusFilter(att, filterValue) {
  const f = cleanText(filterValue).toLowerCase();
  if (!f) return true;
  if (!att) return false;
  const attStatus =
    cleanText(att.appointmentStatus).toLowerCase() ||
    Contracts.classifyAppointmentStatus({
      idEstadoPacienteCita: att.idEstadoPacienteCita,
      estadoAtencion: att.estadoAtencion,
      isOpen: Boolean(att.flags?.abierta),
      hasAttention: !att.isScheduledOnly,
    }).key;
  return attStatus === f;
}

/**
 * Returns true when an encounter is an actual open/unclosed clinical attention
 * (excludes scheduled-only appointments that have not started an attention yet).
 */
export function isOwnOpenAttention(att) {
  return Boolean(att && !att.isScheduledOnly && att.flags?.abierta);
}

/**
 * Computes dynamic clinical filter facets (appointment statuses, Telemedicina specialties,
 * exact attention types, emitted IC specialties, and unclosed open-attention count)
 * from the loaded encounters.
 */
export function getFilterFacets(attentions) {
  const list = toArray(attentions);
  const teleMap = new Map();
  const typeMap = new Map();
  const icMap = new Map();
  const statusCounts = new Map();
  let tlmTotal = 0;
  let icTotal = 0;
  let openCount = 0;

  for (const att of list) {
    if (!att) continue;
    if (isOwnOpenAttention(att)) openCount += 1;
    const statusKey =
      cleanText(att.appointmentStatus).toLowerCase() ||
      Contracts.classifyAppointmentStatus({
        idEstadoPacienteCita: att.idEstadoPacienteCita,
        estadoAtencion: att.estadoAtencion,
        isOpen: Boolean(att.flags?.abierta),
        hasAttention: !att.isScheduledOnly,
      }).key;
    statusCounts.set(statusKey, (statusCounts.get(statusKey) || 0) + 1);

    const rawType = cleanText(att.tipoDeAtencion);
    const tele = extractTeleSpecialty(rawType);
    if (tele) {
      tlmTotal += 1;
      const prev = teleMap.get(tele.key);
      if (prev) prev.count += 1;
      else teleMap.set(tele.key, { value: `tlm:${tele.key}`, label: tele.label, count: 1 });
    }
    if (rawType) {
      const typeNorm = stripAccents(rawType);
      const prev = typeMap.get(typeNorm);
      if (prev) prev.count += 1;
      else {
        typeMap.set(typeNorm, {
          value: `type:${typeNorm}`,
          label: rawType,
          count: 1,
          isTlm: Boolean(tele),
        });
      }
    }

    const ics = toArray(att.especialidadesDerivadas);
    if (ics.length > 0) {
      icTotal += 1;
      const seenInAtt = new Set();
      for (const ic of ics) {
        const desc = cleanText(ic?.descripcion);
        const norm = stripAccents(desc);
        if (!norm || seenInAtt.has(norm)) continue;
        seenInAtt.add(norm);
        const prev = icMap.get(norm);
        if (prev) prev.count += 1;
        else icMap.set(norm, { value: `ic:${norm}`, label: desc, count: 1 });
      }
    }
  }

  const byFreqThenAlpha = (a, b) =>
    b.count - a.count || a.label.localeCompare(b.label, "es");

  const statuses = Contracts.APPOINTMENT_STATUSES.map((def) => ({
    value: def.key,
    label: def.label,
    tone: def.tone,
    count: statusCounts.get(def.key) || 0,
  })).filter((s) => s.count > 0);

  return {
    statuses,
    tlmTotal,
    teleSpecialties: Array.from(teleMap.values()).sort(byFreqThenAlpha),
    exactTypes: Array.from(typeMap.values()).sort(byFreqThenAlpha),
    icTotal,
    icSpecialties: Array.from(icMap.values()).sort(byFreqThenAlpha),
    openCount,
  };
}

function isMedicalInstrumentName(instrumento) {
  const norm = stripAccents(instrumento);
  if (!norm) return false;
  if (/(?:paramedic|tecnico|odont|enferm|matron|kinesi|nutric|psicolog|social|terap|fonoaud|podolog)/.test(norm)) {
    return false;
  }
  return /(?:^|\b)medic[oa]/.test(norm);
}

const NON_MEDICAL_TYPE_RE =
  /(?:enfermer|pscv\s+enf|matron|kinesiolog|nutricion|psicolog|trabajador[a]?\s+social|terapia\s+ocupacional|terapeuta|odontolog|fonoaudiolog|podolog|\btens\b|vacun|curacion|toma\s+de\s+muestra|electrocardiograma|mamografia)/;

const MEDICAL_TYPE_RE =
  /(?:medic|\btlm\b|pre-?tlm|tele|reumatolog|gastroenterolog|nefrolog|cardiolog|neurolog|broncopulmonar|endocrinolog|diabetolog|dermatolog|hematolog|psiquiatr|pediatr|cirug|traumatolog|urolog|anestesiolog|ginecolog|morbilidad|consulta\s+(?:nueva|repetida|abreviada)|post-?alta|urgencia|poli\s+choque)/;

/**
 * Classifies whether an encounter corresponds to a medical (physician) attention
 * using Rayen IdInstrumento/Instrumento metadata first, with safe clinical fallbacks.
 */
export function isMedicalAttention(att) {
  if (!att) return false;

  const funcsWithInstr = toArray(att.funcionarios).filter(
    (f) => Number(f?.idInstrumento) > 0 || cleanText(f?.instrumento)
  );
  if (funcsWithInstr.length > 0) {
    return funcsWithInstr.some(
      (f) => Number(f.idInstrumento) === 7 || isMedicalInstrumentName(f.instrumento)
    );
  }

  const actsWithInstr = toArray(att.actividades).filter((a) => cleanText(a?.instrumento));
  if (actsWithInstr.length > 0) {
    return actsWithInstr.some((a) => isMedicalInstrumentName(a.instrumento));
  }

  if (att.flags?.esOdontologica || att.flags?.esVacuna || att.flags?.esAdministrativa) {
    return false;
  }

  const normType = stripAccents(att.tipoDeAtencion);
  if (normType && NON_MEDICAL_TYPE_RE.test(normType)) return false;
  if (normType && MEDICAL_TYPE_RE.test(normType)) return true;

  return (
    toArray(att.diagnosticos).length > 0 ||
    toArray(att.prescripciones).length > 0 ||
    toArray(att.recetas).length > 0
  );
}

export function filterAttentions(attentions, query, options = {}) {
  const tokens = stripAccents(query)
    .split(/\s+/)
    .filter(Boolean);
  const rutQuery = normalizeRut(query);

  return toArray(attentions).filter((att) => {
    if (options.openOnly && !isOwnOpenAttention(att)) {
      return false;
    }
    if (options.statusFilter && !matchesStatusFilter(att, options.statusFilter)) {
      return false;
    }
    if (options.attentionTypeFilter && !matchesAttentionTypeFilter(att, options.attentionTypeFilter)) {
      return false;
    }
    if (options.icFilter && !matchesIcFilter(att, options.icFilter)) {
      return false;
    }
    if (options.hideAmended && att.flags.enmendada) return false;
    if (options.onlyMineFnpId > 0) {
      const isMine = att.funcionarios.some(
        (f) => Number(f.id) === Number(options.onlyMineFnpId)
      );
      if (!isMine) return false;
    }
    if (!tokens.length) return true;
    if (rutQuery.length >= 4 && att.rutRaw && att.rutRaw.includes(rutQuery)) {
      return true;
    }
    return tokens.every((tok) => att.searchIndex.includes(tok));
  });
}

export function groupByPatient(attentions) {
  const map = new Map();
  const sorted = [...toArray(attentions)].sort((a, b) => b.fechaTs - a.fechaTs);

  for (const att of sorted) {
    const key = att.rutRaw || `NAME:${stripAccents(att.patientName)}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        patientName: att.patientName,
        rutRaw: att.rutRaw,
        rutFormatted: att.rutFormatted,
        ageText: att.ageText,
        sexLabel: att.sexLabel,
        idUsuario: att.idUsuario || 0,
        latestDateTs: att.fechaTs,
        latestDateDisplay: att.fechaDisplay,
        latestAttention: att,
        attentions: [],
      });
    }
    const group = map.get(key);
    if (!group.idUsuario && att.idUsuario) group.idUsuario = att.idUsuario;
    group.attentions.push(att);
  }

  return Array.from(map.values()).sort((a, b) => b.latestDateTs - a.latestDateTs);
}

export function buildSectionPlainText(att, sectionKey) {
  if (!att) return "";
  if (sectionKey === "plan") return extractAttentionPlan(att);
  if (sectionKey === "anamnesis") {
    return toArray(att.anamnesis)
      .map((a) =>
        [a.motivo ? `Motivo de consulta: ${a.motivo}` : "", a.etapa, a.historia]
          .filter(Boolean)
          .join("\n")
      )
      .filter(Boolean)
      .join("\n\n");
  }
  if (sectionKey === "diagnosticos") {
    return toArray(att.diagnosticos)
      .map((d) => `- ${getPrimaryDiagnosisLabel(d)}${d.esENO ? " (ENO)" : ""}`)
      .join("\n");
  }
  if (sectionKey === "prescripciones") {
    return buildSimplifiedPrescriptionText(att, { mode: "inline" });
  }
  return "";
}

export function buildPlainTextSummary(att) {
  if (!att) return "";
  const lines = [];
  lines.push(`ATENCIÓN PREVIA — ${att.fechaDisplay || "Sin fecha"}`);
  const idLine = [
    att.patientName,
    att.rutFormatted ? `RUN ${att.rutFormatted}` : "",
    att.ageText,
  ]
    .filter(Boolean)
    .join(" | ");
  lines.push(`Paciente: ${idLine}`);
  if (att.tipoDeAtencion) lines.push(`Tipo: ${att.tipoDeAtencion}`);
  if (att.funcionarios.length) {
    lines.push(
      `Prestador: ${att.funcionarios
        .map((f) => (f.instrumento ? `${f.nombre} (${f.instrumento})` : f.nombre))
        .join(", ")}`
    );
  }

  if (att.anamnesis.length) {
    lines.push("", "ANAMNESIS:");
    for (const a of att.anamnesis) {
      if (a.motivo) lines.push(`- Motivo de consulta: ${a.motivo}`);
      if (a.etapa) lines.push(`- Etapa: ${a.etapa}`);
      if (a.historia) lines.push(a.historia);
    }
  }

  if (att.diagnosticos.length) {
    lines.push("", "DIAGNÓSTICOS:");
    for (const d of att.diagnosticos) {
      lines.push(`- ${getPrimaryDiagnosisLabel(d)}${d.esENO ? " (ENO)" : ""}`);
    }
  }

  if (att.indicaciones.length) {
    lines.push("", "INDICACIONES:");
    for (const ind of att.indicaciones) {
      lines.push(`- ${[ind.text, ind.extra].filter(Boolean).join(": ")}`);
    }
  }

  if (att.prescripciones.length || att.tratamientoPaciente.length) {
    lines.push("", "PRESCRIPCIONES / FÁRMACOS:");
    for (const p of att.prescripciones) {
      const tag = p.suspendido ? " [SUSPENDIDO]" : "";
      lines.push(`- ${formatSimplifiedPrescription(p)}${tag}`);
    }
    for (const t of att.tratamientoPaciente) {
      lines.push(`- ${[t.text, t.extra].filter(Boolean).join(": ")}`);
    }
  }

  if (
    att.examenesSolicitados.length ||
    att.ordenesLaboratorio.length ||
    att.pruebasDiagnosticas.length
  ) {
    lines.push("", "EXÁMENES / PRUEBAS:");
    for (const x of att.examenesSolicitados) {
      lines.push(`- ${[x.text, x.extra].filter(Boolean).join(": ")}`);
    }
    for (const lab of att.ordenesLaboratorio) {
      lines.push(`- ${typeof lab === "string" ? lab : lab.descripcion}`);
    }
    for (const pd of att.pruebasDiagnosticas) {
      lines.push(`- ${pd.descripcion}${pd.estado ? ` (${pd.estado})` : ""}`);
    }
  }

  if (att.especialidadesDerivadas.length || att.ordenAtencionInterna.length) {
    lines.push("", "DERIVACIONES / CONTROLES:");
    for (const d of att.especialidadesDerivadas) {
      lines.push(`- Interconsulta: ${d.descripcion}`);
    }
    for (const o of att.ordenAtencionInterna) {
      const when = o.fechaSugerida
        ? `sugerido ${o.fechaSugerida}`
        : o.cuantosDiasMas
        ? `en ${o.cuantosDiasMas} días`
        : "";
      lines.push(`- Control interno: ${[o.motivo, when].filter(Boolean).join(" — ")}`);
    }
  }

  if (att.observacionPostCierre) {
    lines.push(
      "",
      `OBSERVACIÓN POST-CIERRE (${att.fechaPostCierre || ""}): ${att.observacionPostCierre}`
    );
  }

  return lines.join("\n").trim();
}

export function buildTimelineTextSummary(attentions, maxItems = 5) {
  const list = toArray(attentions).slice(0, maxItems);
  if (!list.length) return "";
  const first = list[0];
  const header = [
    `CRONOLOGÍA CLÍNICA (${list.length} últimas atenciones)`,
    `Paciente: ${first.patientName}${first.rutFormatted ? ` | RUN ${first.rutFormatted}` : ""}`,
  ].join("\n");

  const blocks = list.map((att) => {
    const lines = [
      `[${att.fechaDisplay || "Sin fecha"}] ${att.tipoDeAtencion || "Atención"}${
        att.funcionarios[0]?.nombre ? ` · ${att.funcionarios[0].nombre}` : ""
      }`,
    ];
    if (att.diagnosticos.length) {
      lines.push(
        `Dx: ${att.diagnosticos
          .map((d) => getPrimaryDiagnosisLabel(d))
          .filter(Boolean)
          .join("; ")}`
      );
    }
    const plan = extractAttentionPlan(att);
    if (plan) {
      lines.push(`Plan:\n${plan}`);
    } else if (att.anamnesis[0]?.historia) {
      lines.push(att.anamnesis[0].historia);
    }
    const activeRx = buildSectionPlainText(att, "prescripciones");
    if (activeRx) lines.push(`Fármacos: ${activeRx}`);
    return lines.join("\n");
  });

  return `${header}\n\n${blocks.join("\n\n---\n\n")}`;
}
