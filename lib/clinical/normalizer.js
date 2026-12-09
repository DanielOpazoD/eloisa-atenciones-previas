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
} from "./prescriptions.js";
import {
  extractUserIdFromAttention,
  normalizeAnamnesisList,
  normalizeDiagnosticos,
  normalizeTextItems,
  normalizeOrdenAtencionInterna,
  normalizeFormularios,
  dedupeItems,
} from "./normalizer-sections.js";
import {
  textClinicalItemKey,
  normalizeAttentionPrescriptionsAndRecetas,
  mergePrescriptionsAndRecetas,
  normalizeRawEncounterAttachments,
  dedupeEncounterAttachments,
  normalizeActividades,
  normalizeFuncionarios,
  normalizePruebasDiagnosticas,
  normalizeEspecialidadesDerivadas,
  normalizeDetailDerivaciones,
  normalizeEnmendaciones,
  normalizeLicencias,
  normalizeOrdenesLaboratorio,
  normalizeAntecedentes,
  mergeAntecedentesFromNormalized,
  mergeAntecedentesFromDetail,
  normalizeEvolucionUrgencia,
  normalizeCategorizacionUrgencia,
  mergeAnamnesisEntries,
} from "./normalizer-docs.js";

/** @import { Attention, Antecedentes, TextClinicalItem } from "./types.js" */

export { dedupeItems };

/** @type {Readonly<Record<number, string>>} */
const SEX_LABELS = Object.freeze({ 1: "Hombre", 2: "Mujer", 3: "Intersexual", 99: "Desconocido" });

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

  const anamnesis = normalizeAnamnesisList(raw.Anamnesis || raw.anamnesis);
  const diagnosticos = normalizeDiagnosticos(raw.Diagnosticos || raw.diagnosticos);
  const { prescripciones, recetas } = normalizeAttentionPrescriptionsAndRecetas(
    raw.Prescripciones || raw.prescripciones,
    raw.Recetas || raw.recetas,
    attId
  );

  const actividades = normalizeActividades(raw.Actividades || raw.actividades);
  const funcionarios = normalizeFuncionarios(
    raw.FuncionariosPrestadores || raw.funcionariosPrestadores
  );
  const ordenAtencionInterna = normalizeOrdenAtencionInterna(
    raw.OrdenAtencionInterna || raw.ordenAtencionInterna,
    attId
  );
  const pruebasDiagnosticas = normalizePruebasDiagnosticas(
    raw.OrdenAtencionPruebaDiagnostica || raw.ordenAtencionPruebaDiagnostica
  );
  const especialidadesDerivadas = normalizeEspecialidadesDerivadas(
    raw.EspecialidadesDerivadas || raw.especialidadesDerivadas,
    raw.SolicitudesInterconsulta || raw.solicitudesInterconsulta
  );
  const enmendaciones = normalizeEnmendaciones(raw.Enmendacion || raw.enmendacion);
  const licencias = normalizeLicencias(
    raw.HistorialLicenciasOtorgadas || raw.historialLicenciasOtorgadas
  );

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
  const antecedentes = normalizeAntecedentes(raw);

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
  const archivosAdjuntos = normalizeRawEncounterAttachments(raw, {
    idAtencion: attId,
    idNodo,
    idUsuario,
    fechaRaw,
  });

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

  const mergedRx = mergePrescriptionsAndRecetas(
    full.prescripciones,
    baseAtt.prescripciones,
    full.recetas,
    baseAtt.recetas
  );
  next.prescripciones = mergedRx.prescripciones;
  next.recetas = mergedRx.recetas;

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

  next.archivosAdjuntos = dedupeEncounterAttachments(
    full.archivosAdjuntos,
    baseAtt.archivosAdjuntos
  );

  next.pruebasDiagnosticas = dedupeItems(
    full.pruebasDiagnosticas,
    baseAtt.pruebasDiagnosticas,
    (p) => (p.id > 0 ? `ID:${p.id}` : stripAccents(p.descripcion))
  );

  next.examenesSolicitados = dedupeItems(full.examenesSolicitados, baseAtt.examenesSolicitados, textClinicalItemKey);
  next.ordenesAtencion = dedupeItems(full.ordenesAtencion, baseAtt.ordenesAtencion, textClinicalItemKey);
  next.indicaciones = dedupeItems(baseAtt.indicaciones, full.indicaciones, textClinicalItemKey);
  next.examenesFisicos = dedupeItems(baseAtt.examenesFisicos, full.examenesFisicos, textClinicalItemKey);

  if (full.anamnesis.length) {
    next.anamnesis = mergeAnamnesisEntries(baseAtt.anamnesis, full.anamnesis);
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

  next.antecedentes = mergeAntecedentesFromNormalized(next.antecedentes, full.antecedentes);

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
    next.anamnesis = mergeAnamnesisEntries(next.anamnesis, detailAnamnesis, {
      preferDetail: true,
    });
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
    dedupeItems(base, normalizeTextItems(raw, keys), textClinicalItemKey);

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

  const detailDeriv = normalizeDetailDerivaciones(detail.DerivacionesSolicitadas);
  next.especialidadesDerivadas = dedupeItems(
    next.especialidadesDerivadas,
    detailDeriv,
    (x) => stripAccents(x.descripcion)
  );

  const detailAttachments = normalizeRawEncounterAttachments(detail, {
    idAtencion: Number(next.id || 0),
    idNodo: Number(next.idNodo || 0),
    idUsuario: Number(next.idUsuario || 0),
    fechaRaw: next.fechaRaw || "",
  });
  if (detailAttachments.length) {
    next.archivosAdjuntos = dedupeEncounterAttachments(
      next.archivosAdjuntos,
      detailAttachments
    );
  }

  next.tratamientoPaciente = normalizeTextItems(
    detail.TratamientoFarmacologicoPaciente,
    ["DescripcionPrescripcion", "Descripcion"]
  );

  if (toArray(detail.Prescripciones).length || toArray(detail.Recetas).length) {
    const detPresc = normalizePrescripciones(detail.Prescripciones, detail.Recetas || []);
    const mergedRx = mergePrescriptionsAndRecetas(
      next.prescripciones,
      detPresc,
      next.recetas,
      normalizeRecetas(detail.Recetas || [])
    );
    next.prescripciones = mergedRx.prescripciones;
    next.recetas = mergedRx.recetas;
  }

  if (!next.observacionPostCierre && cleanText(detail.ObservacionPostCierre)) {
    next.observacionPostCierre = cleanText(detail.ObservacionPostCierre);
  }

  next.ordenesLaboratorio = normalizeOrdenesLaboratorio(detail.OrdenesLaboratorio);

  if (toArray(detail.Actividades).length) {
    const detActs = normalizeActividades(detail.Actividades, { detailMode: true });
    if (detActs.length) next.actividades = detActs;
  }

  next.antecedentes = mergeAntecedentesFromDetail(next.antecedentes, detail);
  next.formulariosRealizados = normalizeFormularios(detail.FormulariosRealizados);
  next.evolucionUrgencia = normalizeEvolucionUrgencia(detail.EvolucionUrgencia);
  next.categorizacionUrgencia = normalizeCategorizacionUrgencia(detail.CategorizacionUrgencia);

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
