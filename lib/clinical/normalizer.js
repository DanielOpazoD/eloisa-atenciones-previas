/**
 * Encounter normalization and immutable merging for Rayen HistorialAtencion
 * and HistorialAtencionDetalle records.
 * Pure ESM, zero DOM/Chrome dependencies, zero explicit `any`.
 */
import Contracts from "./contracts.js";
import { isPlainRecord } from "./coercion.js";
import {
  toArray,
  cleanText,
  stripAccents,
  normalizeRut,
  formatRut,
  parseRayenDate,
  formatInputDate,
  formatDisplayDate,
  formatDisplayTime,
  formatDisplayDateTime,
  calculateAgeText,
  getPrimaryDiagnosisLabel,
} from "./formatters.js";
import {
  normalizePrescripciones,
  normalizeRecetas,
  ensureRecetasFromPrescripciones,
  sanitizeRecetaEstado,
} from "./prescriptions.js";
import { normalizeEncounterAttachments } from "./patient-profile.js";
import {
  asRecord,
  extractUserIdFromAttention,
  normalizeAnamnesisList,
  normalizeDiagnosticos,
  normalizeTextItems,
  normalizeOrdenAtencionInterna,
  normalizeFormularios,
  dedupeItems,
} from "./normalizer-sections.js";

/** @import { Attention, Antecedentes, TextClinicalItem } from "./types.js" */

export { dedupeItems };

/** @type {Readonly<Record<number, string>>} */
const SEX_LABELS = Object.freeze({ 1: "Hombre", 2: "Mujer", 3: "Intersexual", 99: "Desconocido" });
const CATEGORIZACION_LABELS = Object.freeze(["Ninguna", "C1", "C2", "C3", "C4", "C5"]);

/** @param {Attention} att @returns {string} */
export function buildSearchIndex(att) {
  const parts = [
    att.patientName,
    att.rutRaw,
    att.rutFormatted,
    att.tipoDeAtencion,
    att.appointmentStatusLabel,
    att.razonCita,
    att.fechaDisplay,
    att.observacionPostCierre,
    att.observacionGrupal,
    ...att.anamnesis.flatMap((a) => [a.motivo, a.historia]),
    ...att.diagnosticos.flatMap((d) => [d.clasificacion, d.descripcion]),
    ...att.prescripciones.flatMap((p) => [p.descripcion, p.observacion]),
    ...att.indicaciones.flatMap((i) => [i.text, i.extra]),
    ...att.examenesSolicitados.flatMap((x) => [x.text, x.extra]),
    ...att.especialidadesDerivadas.map((d) => d.descripcion),
    ...toArray(att.archivosAdjuntos).flatMap((a) => [
      a.fileName,
      a.studyType?.label,
      a.studyType?.shortLabel,
      a.comentario,
    ]),
    ...att.funcionarios.map((f) => `${f.nombre} ${f.instrumento}`),
  ];
  return stripAccents(parts.filter(Boolean).join(" "));
}

/** @param {unknown} rawInput @returns {Attention | null} */
export function normalizeAttention(rawInput) {
  if (!isPlainRecord(rawInput)) return null;
  const raw = rawInput;

  const attId = Number(raw.Id ?? raw.id ?? 0);
  const fechaRaw = cleanText(raw.Fecha || raw.fecha);
  const fechaObj = parseRayenDate(fechaRaw);
  const rutRaw = normalizeRut(raw.RutPaciente || raw.rutPaciente);
  const rutFormatted = formatRut(rutRaw);
  const patientName = cleanText(raw.NombreCompleto || raw.nombreCompleto) || "Paciente sin nombre";

  const rawRecetas = toArray(raw.Recetas || raw.recetas).filter((rawR) => {
    const r = asRecord(rawR);
    const rAttId = Number(r.IdAtencion ?? r.idAtencion ?? 0);
    return !(attId > 0 && rAttId > 0 && rAttId !== attId);
  });

  const anamnesis = normalizeAnamnesisList(raw.Anamnesis || raw.anamnesis);
  const diagnosticos = normalizeDiagnosticos(raw.Diagnosticos || raw.diagnosticos);
  const prescripciones = normalizePrescripciones(
    raw.Prescripciones || raw.prescripciones,
    rawRecetas
  );
  const recetas = ensureRecetasFromPrescripciones(
    normalizeRecetas(rawRecetas),
    prescripciones
  );

  const actividades = toArray(raw.Actividades || raw.actividades)
    .map((rawA) => {
      const a = asRecord(rawA);
      return {
        id: Number(a.Id || 0),
        descripcion: cleanText(a.Descripcion || a.Actividad),
        cantidad: Number(a.Cantidad || 1),
        instrumento: cleanText(a.Instrumento),
        detalle: toArray(a.Detalle).map(cleanText).filter(Boolean),
      };
    })
    .filter((a) => Boolean(a.descripcion));

  const funcionarios = toArray(raw.FuncionariosPrestadores || raw.funcionariosPrestadores)
    .map((rawF) => {
      const f = asRecord(rawF);
      return {
        id: Number(f.Id || f.id || 0),
        nombre: cleanText(f.NombreCompleto || f.nombreCompleto),
        instrumento: cleanText(
          f.Instrumento || f.NombreInstrumento || f.instrumento || f.nombreInstrumento
        ),
        idInstrumento: Number(f.IdInstrumento ?? f.idInstrumento ?? 0),
      };
    })
    .filter((f) => Boolean(f.nombre));

  const ordenAtencionInterna = normalizeOrdenAtencionInterna(
    raw.OrdenAtencionInterna || raw.ordenAtencionInterna,
    attId
  );

  const pruebasDiagnosticas = toArray(
    raw.OrdenAtencionPruebaDiagnostica || raw.ordenAtencionPruebaDiagnostica
  )
    .map((rawP) => {
      const p = asRecord(rawP);
      return {
        id: Number(p.Id || p.id || 0),
        descripcion: cleanText(p.Descripcion),
        estado: sanitizeRecetaEstado(p.Estado),
      };
    })
    .filter((p) => Boolean(p.descripcion));

  const especialidadesDerivadas = dedupeItems(
    toArray(raw.EspecialidadesDerivadas || raw.especialidadesDerivadas)
      .map((rawE) => {
        const e = asRecord(rawE);
        return {
          id: Number(e.Id || e.id || 0),
          descripcion: cleanText(e.Descripcion || e.Solicitud),
          tieneContrarreferencias: Boolean(e.TieneContrarreferencias),
        };
      })
      .filter((e) => Boolean(e.descripcion)),
    toArray(raw.SolicitudesInterconsulta || raw.solicitudesInterconsulta)
      .map((rawE) => {
        const e = asRecord(rawE);
        return {
          id: Number(e.Id || e.IdSolicitud || e.id || 0),
          descripcion: cleanText(e.Descripcion || e.Solicitud || e.Especialidad),
          tieneContrarreferencias: Boolean(e.TieneContrarreferencias),
        };
      })
      .filter((e) => Boolean(e.descripcion)),
    (e) => (e.id > 0 ? `ID:${e.id}` : stripAccents(e.descripcion))
  );

  const enmendaciones = toArray(raw.Enmendacion || raw.enmendacion)
    .map((rawE) => {
      const e = asRecord(rawE);
      return {
        funcionario: cleanText(e.FuncionarioEnmendacion),
        fecha: formatDisplayDateTime(e.FechaEnmendacion),
        motivo: cleanText(e.MotivoEnmendacion),
        justificacion: cleanText(e.JustificacionEnmendacion),
      };
    })
    .filter((e) => Boolean(e.funcionario || e.motivo || e.justificacion));

  const licencias = toArray(
    raw.HistorialLicenciasOtorgadas || raw.historialLicenciasOtorgadas
  )
    .map((rawL) => {
      const l = asRecord(rawL);
      return cleanText(l.Descripcion || l.NumeroLicencia || l.TipoLicencia);
    })
    .filter(Boolean);

  const indicaciones = normalizeTextItems(raw.Indicaciones || raw.indicaciones, [
    "IndicacionesGenerales",
    "Descripcion",
  ]);
  const examenesSolicitados = normalizeTextItems(
    raw.ExamenesSolicitados || raw.examenesSolicitados,
    ["Descripcion"]
  );
  const examenesFisicos = normalizeTextItems(
    raw.ExamenesFisicos || raw.examenesFisicos,
    ["Descripcion", "Valor", "Nombre"]
  );
  const ordenesAtencion = normalizeTextItems(
    raw.OrdenesAtencion || raw.ordenesAtencion,
    ["Descripcion"]
  );

  /** @type {Antecedentes} */
  const antecedentes = {
    alergias: normalizeTextItems(raw.Alergias || raw.alergias, ["Descripcion"]),
    medicos: normalizeTextItems(
      raw.MorbidosPersonalesMedicos || raw.morbidosPersonalesMedicos,
      ["Descripcion"]
    ),
    quirurgicos: normalizeTextItems(
      raw.MorbidosPersonalesQuirurgicos || raw.morbidosPersonalesQuirurgicos,
      ["Descripcion"]
    ),
    familiares: normalizeTextItems(
      raw.MorbidosFamiliares || raw.morbidosFamiliares,
      ["Descripcion"]
    ),
    habitos: normalizeTextItems(raw.Habitos || raw.habitos, ["Descripcion"]),
    factoresRiesgo: normalizeTextItems(
      raw.FactoresRiesgos || raw.factoresRiesgos,
      ["Descripcion"]
    ),
    acuerdos: [],
  };

  const obsPostCierre = cleanText(
    raw.ObservacionPostCierre || raw.observacionPostCierre
  );
  const fechaPostCierre = formatDisplayDateTime(
    raw.FechaHoraObservacionPostCierre || raw.fechaHoraObservacionPostCierre
  );

  const estadoAtencion = Number(
    raw.EstadoAtencion || raw.IdEstadoAtencion || raw.Estado || 0
  );
  const idEstadoCita = Number(raw.IdEstadoPacienteCita ?? 0);
  const isAbierta = Contracts.computeIsOpenAttention({
    estadoAtencion,
    idEstadoPacienteCita: idEstadoCita,
  });

  const birthDateObj = parseRayenDate(raw.FechaNacimiento || raw.fechaNacimiento);
  const birthDateRaw = birthDateObj ? formatInputDate(birthDateObj) : "";
  const birthDateDisplay = birthDateObj ? formatDisplayDate(birthDateObj) : "";
  const statusMeta = Contracts.classifyAppointmentStatus({
    idEstadoPacienteCita: idEstadoCita,
    estadoAtencion,
    isOpen: isAbierta,
    hasAttention: true,
  });

  const idNodo = Number(raw.IdNodo ?? raw.idNodo ?? 0);
  const idUsuario = extractUserIdFromAttention(raw);
  const archivosAdjuntos = normalizeEncounterAttachments(
    raw.ArchivosAdjunto || raw.archivosAdjunto || raw.ArchivosAdjuntos || raw.archivosAdjuntos,
    { idAtencion: attId, idNodo, idUsuario, fechaRaw }
  );

  /** @type {Attention} */
  const att = {
    id: attId,
    idCita: Number(raw.IdCita ?? raw.idCita ?? 0),
    idNodo,
    idUsuario,
    fechaRaw,
    fechaTs: fechaObj ? fechaObj.getTime() : 0,
    fechaDisplay: formatDisplayDateTime(fechaRaw),
    fechaShort: formatDisplayDate(fechaRaw),
    fechaCitaShort: formatDisplayDate(raw.FechaCita || raw.fechaCita),
    horaShort: formatDisplayTime(fechaRaw),
    patientName,
    rutRaw,
    rutFormatted,
    birthDateRaw,
    birthDateDisplay,
    ageText: calculateAgeText(
      raw.FechaNacimiento || raw.fechaNacimiento,
      fechaRaw,
      raw.EdadExacta
    ),
    sexLabel: SEX_LABELS[Number(raw.IdSexo || 0)] || "",
    tipoDeAtencion: cleanText(raw.TipoDeAtencion || raw.tipoDeAtencion),
    estadoAtencion,
    idEstadoPacienteCita: idEstadoCita,
    appointmentStatus: statusMeta.key,
    appointmentStatusLabel: statusMeta.label,
    isScheduledOnly: false,
    razonCita: "",
    tipoCupo: "",
    horaLlegada: "",
    horaLlamada: "",
    funcionarios,
    anamnesis,
    diagnosticos,
    prescripciones,
    tratamientoPaciente: [],
    recetas,
    actividades,
    indicaciones,
    examenesSolicitados,
    examenesFisicos,
    ordenesLaboratorio: [],
    ordenesAtencion,
    ordenAtencionInterna,
    pruebasDiagnosticas,
    especialidadesDerivadas,
    archivosAdjuntos,
    observacionPostCierre: obsPostCierre,
    fechaPostCierre,
    observacionGrupal: cleanText(raw.ObservacionGrupal),
    enmendaciones,
    licencias,
    antecedentes,
    formulariosRealizados: [],
    evolucionUrgencia: [],
    categorizacionUrgencia: [],
    flags: {
      esUrgencia: Boolean(raw.EsUrgencia || raw.EsUrgenciaSecundaria),
      esOdontologica: Boolean(raw.EsOdontologica),
      esVacuna: Boolean(raw.EsVacuna || raw.EsVacunaIntegracion),
      esAdministrativa: Boolean(raw.EsAdministrativa),
      esGrupal: Boolean(raw.EsGrupal),
      esEspontanea: Boolean(raw.EsEspontanea),
      esIntegracion: Boolean(raw.EsIntegracion),
      esAuge: diagnosticos.some((d) => d.esAuge),
      esENO: diagnosticos.some((d) => d.esENO),
      enmendada: enmendaciones.length > 0,
      abierta: isAbierta,
      incompleta: isAbierta,
    },
    docsHydrated: false,
    detailLoaded: false,
    detailLoading: false,
    detailError: "",
    searchIndex: "",
  };

  att.searchIndex = buildSearchIndex(att);
  return att;
}

/**
 * @param {Attention | null | undefined} baseAtt
 * @param {unknown} fullRaw
 * @param {number} [resolvedUserId]
 * @returns {Attention | null}
 */
export function mergeFullAttention(baseAtt, fullRaw, resolvedUserId = 0) {
  if (!baseAtt) return null;
  /** @type {Attention} */
  const next = {
    ...baseAtt,
    idUsuario: resolvedUserId > 0 ? resolvedUserId : baseAtt.idUsuario,
    docsHydrated: true,
    antecedentes: { ...baseAtt.antecedentes },
    flags: { ...baseAtt.flags },
  };

  if (!isPlainRecord(fullRaw)) return next;
  const full = normalizeAttention(fullRaw);
  if (!full) return next;

  if (full.idUsuario > 0 && !(next.idUsuario > 0)) {
    next.idUsuario = full.idUsuario;
  }
  if (!next.birthDateRaw && full.birthDateRaw) {
    next.birthDateRaw = full.birthDateRaw;
    next.birthDateDisplay = full.birthDateDisplay;
  }

  next.prescripciones = dedupeItems(
    full.prescripciones,
    baseAtt.prescripciones,
    (x) => stripAccents(`${x.descripcion}|${x.observacion}`)
  );
  next.recetas = ensureRecetasFromPrescripciones(
    dedupeItems(
      full.recetas,
      baseAtt.recetas,
      (r) => (r.id > 0 ? `ID:${r.id}` : stripAccents(`${r.tipo}|${r.estado}`))
    ),
    next.prescripciones
  );

  next.ordenAtencionInterna = dedupeItems(
    full.ordenAtencionInterna,
    baseAtt.ordenAtencionInterna,
    (o) => (o.id > 0 ? `ID:${o.id}` : stripAccents(`${o.motivo}|${o.fechaSugerida}`))
  );

  next.especialidadesDerivadas = dedupeItems(
    full.especialidadesDerivadas,
    baseAtt.especialidadesDerivadas,
    (d) => stripAccents(d.descripcion)
  );

  next.archivosAdjuntos = dedupeItems(
    toArray(full.archivosAdjuntos),
    toArray(baseAtt.archivosAdjuntos),
    (a) => String(a?.pathAzure || "").toLowerCase()
  );

  next.pruebasDiagnosticas = dedupeItems(
    full.pruebasDiagnosticas,
    baseAtt.pruebasDiagnosticas,
    (p) => (p.id > 0 ? `ID:${p.id}` : stripAccents(p.descripcion))
  );

  /** @param {TextClinicalItem} x */
  const textItemKey = (x) => stripAccents(`${x.text}|${x.extra}`);
  next.examenesSolicitados = dedupeItems(full.examenesSolicitados, baseAtt.examenesSolicitados, textItemKey);
  next.ordenesAtencion = dedupeItems(full.ordenesAtencion, baseAtt.ordenesAtencion, textItemKey);
  next.indicaciones = dedupeItems(baseAtt.indicaciones, full.indicaciones, textItemKey);
  next.examenesFisicos = dedupeItems(baseAtt.examenesFisicos, full.examenesFisicos, textItemKey);

  if (full.anamnesis.length) {
    if (!baseAtt.anamnesis.length) {
      next.anamnesis = full.anamnesis;
    } else {
      next.anamnesis = baseAtt.anamnesis.map((existing, idx) => {
        const fItem = full.anamnesis[idx] || full.anamnesis[0];
        return {
          ...existing,
          motivo: existing.motivo || fItem.motivo,
          historia:
            fItem.historia && fItem.historia.length > existing.historia.length
              ? fItem.historia
              : existing.historia,
          etapa: existing.etapa || fItem.etapa,
        };
      });
    }
  }

  if (full.diagnosticos.length) {
    next.diagnosticos = dedupeItems(
      baseAtt.diagnosticos.length ? baseAtt.diagnosticos : full.diagnosticos,
      baseAtt.diagnosticos.length ? full.diagnosticos : [],
      (d) => stripAccents(getPrimaryDiagnosisLabel(d))
    );
  }

  if (full.enmendaciones.length) next.enmendaciones = full.enmendaciones;
  if (full.licencias.length) {
    next.licencias = dedupeItems(baseAtt.licencias, full.licencias, (l) => stripAccents(l));
  }
  if (!next.observacionPostCierre && full.observacionPostCierre) {
    next.observacionPostCierre = full.observacionPostCierre;
    next.fechaPostCierre = next.fechaPostCierre || full.fechaPostCierre;
  }

  /** @param {readonly TextClinicalItem[]} a @param {readonly TextClinicalItem[]} b */
  const mergeAnt = (a, b) => dedupeItems(a, b, textItemKey);
  next.antecedentes = {
    alergias: mergeAnt(next.antecedentes.alergias, full.antecedentes.alergias),
    medicos: mergeAnt(next.antecedentes.medicos, full.antecedentes.medicos),
    quirurgicos: mergeAnt(next.antecedentes.quirurgicos, full.antecedentes.quirurgicos),
    familiares: mergeAnt(next.antecedentes.familiares, full.antecedentes.familiares),
    habitos: mergeAnt(next.antecedentes.habitos, full.antecedentes.habitos),
    factoresRiesgo: mergeAnt(next.antecedentes.factoresRiesgo, full.antecedentes.factoresRiesgo),
    acuerdos: next.antecedentes.acuerdos || [],
  };

  if (full.estadoAtencion > 0 || full.idEstadoPacienteCita > 0) {
    next.estadoAtencion = full.estadoAtencion;
    next.idEstadoPacienteCita = full.idEstadoPacienteCita;
    next.flags.abierta = full.flags.abierta;
    next.flags.incompleta = full.flags.incompleta;
    // The label follows the same fresh record as the padlock. A no-show or cancelled
    // appointment keeps its label when the full record brings no appointment state.
    const keepsLabel =
      !(full.idEstadoPacienteCita > 0) &&
      (baseAtt.appointmentStatus === "inasistente" || baseAtt.appointmentStatus === "cancelado");
    if (!keepsLabel) {
      next.appointmentStatus = full.appointmentStatus;
      next.appointmentStatusLabel = full.appointmentStatusLabel;
    }
  }
  next.flags.esAuge = next.flags.esAuge || full.flags.esAuge;
  next.flags.esENO = next.flags.esENO || full.flags.esENO;
  next.flags.enmendada = next.enmendaciones.length > 0;

  next.searchIndex = buildSearchIndex(next);
  return next;
}

/**
 * @param {Attention | null | undefined} att
 * @param {unknown} detailInput
 * @param {number} [resolvedUserId]
 * @returns {Attention | null}
 */
export function mergeAttentionDetail(att, detailInput, resolvedUserId = 0) {
  if (!att) return null;
  /** @type {Attention} */
  const next = {
    ...att,
    idUsuario: resolvedUserId > 0 ? resolvedUserId : att.idUsuario,
    detailLoaded: true,
    detailLoading: false,
    detailError: "",
    antecedentes: { ...att.antecedentes },
  };

  if (!isPlainRecord(detailInput)) return next;
  const detail = detailInput;

  const detailAnamnesis = normalizeAnamnesisList(detail.Anamnesis);
  if (detailAnamnesis.length) {
    if (!next.anamnesis.length) {
      next.anamnesis = detailAnamnesis;
    } else {
      next.anamnesis = next.anamnesis.map((existing, idx) => {
        const dItem = detailAnamnesis[idx] || detailAnamnesis[0];
        return {
          ...existing,
          motivo: existing.motivo || dItem.motivo,
          historia:
            dItem.historia && dItem.historia.length >= existing.historia.length
              ? dItem.historia
              : existing.historia,
          etapa: dItem.etapa || existing.etapa,
        };
      });
    }
  }

  const detailDiags = normalizeDiagnosticos(detail.Diagnosticos);
  if (detailDiags.length) {
    next.diagnosticos = !next.diagnosticos.length
      ? detailDiags
      : dedupeItems(next.diagnosticos, detailDiags, (d) =>
          stripAccents(getPrimaryDiagnosisLabel(d))
        );
  }

  /** @param {readonly TextClinicalItem[]} base @param {unknown} raw @param {string[]} keys */
  const mergeTxt = (base, raw, keys) =>
    dedupeItems(base, normalizeTextItems(raw, keys), (x) =>
      stripAccents(`${x.text}|${x.extra}`)
    );

  next.indicaciones = mergeTxt(next.indicaciones, detail.Indicaciones, [
    "IndicacionesGenerales",
    "Descripcion",
  ]);
  next.examenesSolicitados = mergeTxt(
    next.examenesSolicitados,
    detail.ExamenesSolicitados,
    ["Descripcion"]
  );
  next.ordenesAtencion = mergeTxt(next.ordenesAtencion, detail.OrdenesAtencion, [
    "Descripcion",
  ]);
  const detailOaInterna = normalizeOrdenAtencionInterna(
    detail.OrdenAtencionInterna ||
      detail.ordenAtencionInterna ||
      detail.OrdenesAtencionInterna ||
      detail.ordenesAtencionInterna,
    Number(next.id || 0)
  );
  if (detailOaInterna.length) {
    next.ordenAtencionInterna = dedupeItems(
      next.ordenAtencionInterna,
      detailOaInterna,
      (o) => (o.id > 0 ? `ID:${o.id}` : stripAccents(`${o.motivo}|${o.fechaSugerida}`))
    );
  }

  const detailDeriv = toArray(detail.DerivacionesSolicitadas)
    .map((rawD) => {
      const d = asRecord(rawD);
      return {
        id: Number(d.Id || d.IdSolicitud || 0),
        descripcion: cleanText(d.Solicitud || d.Descripcion),
        tieneContrarreferencias: false,
      };
    })
    .filter((d) => Boolean(d.descripcion));
  next.especialidadesDerivadas = dedupeItems(
    next.especialidadesDerivadas,
    detailDeriv,
    (x) => stripAccents(x.descripcion)
  );

  const detailAttachments = normalizeEncounterAttachments(
    detail.ArchivosAdjunto || detail.archivosAdjunto || detail.ArchivosAdjuntos || detail.archivosAdjuntos,
    {
      idAtencion: Number(next.id || 0),
      idNodo: Number(next.idNodo || 0),
      idUsuario: Number(next.idUsuario || 0),
      fechaRaw: next.fechaRaw || "",
    }
  );
  if (detailAttachments.length) {
    next.archivosAdjuntos = dedupeItems(
      toArray(next.archivosAdjuntos),
      detailAttachments,
      (a) => String(a?.pathAzure || "").toLowerCase()
    );
  }

  next.tratamientoPaciente = normalizeTextItems(
    detail.TratamientoFarmacologicoPaciente,
    ["DescripcionPrescripcion", "Descripcion"]
  );

  if (toArray(detail.Prescripciones).length || toArray(detail.Recetas).length) {
    const detPresc = normalizePrescripciones(detail.Prescripciones, detail.Recetas || []);
    next.prescripciones = dedupeItems(next.prescripciones, detPresc, (x) =>
      stripAccents(`${x.descripcion}|${x.observacion}`)
    );
    next.recetas = ensureRecetasFromPrescripciones(
      dedupeItems(next.recetas, normalizeRecetas(detail.Recetas || []), (r) =>
        r.id > 0 ? `ID:${r.id}` : stripAccents(`${r.tipo}|${r.estado}`)
      ),
      next.prescripciones
    );
  }

  if (!next.observacionPostCierre && cleanText(detail.ObservacionPostCierre)) {
    next.observacionPostCierre = cleanText(detail.ObservacionPostCierre);
  }

  next.ordenesLaboratorio = toArray(detail.OrdenesLaboratorio)
    .map((rawO) => {
      if (typeof rawO === "string") {
        return { id: 0, descripcion: cleanText(rawO), reportName: "", labelName: "", isApa: false };
      }
      const o = asRecord(rawO);
      return {
        id: Number(o.Id || o.id || 0),
        descripcion: cleanText(o.ordenLaboratorio || o.Descripcion),
        reportName: cleanText(o.nombreReporte || o.ReportName),
        labelName: cleanText(o.nombreEtiqueta || o.LabelName),
        isApa: Boolean(o.isApa || o.IsApa),
      };
    })
    .filter((o) => Boolean(o.descripcion));

  if (toArray(detail.Actividades).length) {
    const detActs = toArray(detail.Actividades)
      .map((rawA) => {
        const a = asRecord(rawA);
        return {
          id: Number(a.Id || 0),
          descripcion: cleanText(a.Actividad || a.Descripcion),
          cantidad: Number(a.Cantidad || 1),
          instrumento: "",
          detalle: toArray(a.Detalle).map(cleanText).filter(Boolean),
        };
      })
      .filter((a) => Boolean(a.descripcion));
    if (detActs.length) next.actividades = detActs;
  }

  next.antecedentes = {
    alergias: mergeTxt(next.antecedentes.alergias, detail.Alergias, ["Descripcion"]),
    medicos: mergeTxt(next.antecedentes.medicos, detail.MorbidosPersonalesMedicos, [
      "Descripcion",
    ]),
    quirurgicos: mergeTxt(
      next.antecedentes.quirurgicos,
      detail.MorbidosPersonalesQuirurgicos,
      ["Descripcion"]
    ),
    familiares: mergeTxt(next.antecedentes.familiares, detail.MorbidosFamiliares, [
      "Descripcion",
    ]),
    habitos: mergeTxt(next.antecedentes.habitos, detail.Habitos, ["Descripcion"]),
    factoresRiesgo: mergeTxt(next.antecedentes.factoresRiesgo, detail.FactoresRiesgos, [
      "Descripcion",
    ]),
    acuerdos: toArray(detail.AcuerdosUsuario)
      .map((rawA) => {
        const a = asRecord(rawA);
        const parts = [
          formatDisplayDate(a.FechaEstado),
          cleanText(a.IdsCoaDescripcion),
          cleanText(a.TextoCompromiso),
          cleanText(a.OtroCompromiso),
          a.MonitoreoDistancia ? "Monitoreo a distancia" : "",
          cleanText(a.estadoDescripcion),
        ].filter(Boolean);
        return { id: 0, text: parts.join(" · "), extra: "", fecha: "" };
      })
      .filter((a) => Boolean(a.text)),
  };

  next.formulariosRealizados = normalizeFormularios(detail.FormulariosRealizados);

  next.evolucionUrgencia = toArray(detail.EvolucionUrgencia)
    .map((rawEv) => {
      const ev = asRecord(rawEv);
      return {
        fecha: formatDisplayDateTime(ev.Fecha),
        funcionario: cleanText(ev.NombreFuncionario),
        texto: cleanText(ev.HistoriaEnfermedad),
      };
    })
    .filter((ev) => Boolean(ev.texto));

  next.categorizacionUrgencia = toArray(detail.CategorizacionUrgencia)
    .map((rawCat) => {
      const cat = asRecord(rawCat);
      return {
        nivel: CATEGORIZACION_LABELS[Number(cat.TipoCategorizacion || 0)] || "N/A",
        funcionario: cleanText(cat.Funcionario),
        fecha: formatDisplayDateTime(cat.FechaHora),
        motivo: cleanText(cat.MotivoCategorizacion),
      };
    })
    .filter((c) => Boolean(c.nivel || c.motivo));

  next.searchIndex = buildSearchIndex(next);
  return next;
}

/** @param {Antecedentes | null | undefined} ant @returns {boolean} */
export function hasAnyAntecedentes(ant) {
  if (!ant) return false;
  return (
    ant.alergias.length > 0 ||
    ant.medicos.length > 0 ||
    ant.quirurgicos.length > 0 ||
    ant.familiares.length > 0 ||
    ant.habitos.length > 0 ||
    ant.factoresRiesgo.length > 0 ||
    ant.acuerdos.length > 0
  );
}

/** @param {Attention | null | undefined} att @param {number | string | null | undefined} fnpId @returns {boolean} */
export function isOwnAttention(att, fnpId) {
  if (!att || !(Number(fnpId) > 0)) return false;
  return toArray(att.funcionarios).some((f) => Number(f.id) === Number(fnpId));
}
