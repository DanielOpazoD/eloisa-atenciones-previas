/**
 * Filtering, patient grouping, and plain-text clipboard formatters.
 */
import {
  toArray,
  stripAccents,
  normalizeRut,
  getPrimaryDiagnosisLabel,
} from "./formatters.js";
import { formatSimplifiedPrescription, extractAttentionPlan } from "./prescriptions.js";

export function filterAttentions(attentions, query, options = {}) {
  const tokens = stripAccents(query)
    .split(/\s+/)
    .filter(Boolean);
  const rutQuery = normalizeRut(query);

  return toArray(attentions).filter((att) => {
    if (options.onlyWithAnamnesis && att.anamnesis.length === 0) return false;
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
    const activeRx = toArray(att.prescripciones)
      .filter((p) => !p.suspendido)
      .map((p) => `- ${formatSimplifiedPrescription(p)}`);
    const patientTx = toArray(att.tratamientoPaciente).map(
      (t) => `- ${[t.text, t.extra].filter(Boolean).join(": ")}`
    );
    return [...activeRx, ...patientTx].join("\n");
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
    if (activeRx) lines.push(`Fármacos:\n${activeRx}`);
    return lines.join("\n");
  });

  return `${header}\n\n${blocks.join("\n\n---\n\n")}`;
}
