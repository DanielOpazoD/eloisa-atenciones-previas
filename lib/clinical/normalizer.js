/**
 * Encounter normalization and immutable merging for Rayen HistorialAtencion
 * and HistorialAtencionDetalle records.
 */
import Contracts from "./contracts.js";
import {
  toArray,
  cleanText,
  stripAccents,
  normalizeRut,
  formatRut,
  isEmptyRayenDate,
  parseRayenDate,
  formatInputDate,
  formatDisplayDate,
  formatDisplayTime,
  formatDisplayDateTime,
  calculateAgeText,
  stripDiagnosisStatus,
  getPrimaryDiagnosisLabel,
} from "./formatters.js";
import {
  normalizePrescripciones,
  normalizeRecetas,
  ensureRecetasFromPrescripciones,
  sanitizeRecetaEstado,
} from "./prescriptions.js";
import { normalizeEncounterAttachments } from "./patient-profile.js";

/** @type {Record<number, string>} */
const ETAPA_LABELS = { 1: "Embarazada", 2: "Puérpera" };
/** @type {Record<number, string>} */
const SEX_LABELS = { 1: "Hombre", 2: "Mujer", 3: "Intersexual", 99: "Desconocido" };
const CATEGORIZACION_LABELS = ["Ninguna", "C1", "C2", "C3", "C4", "C5"];

/** @param {any} raw */
function extractUserIdFromAttention(raw) {
  if (!raw || typeof raw !== "object") return 0;
  const direct = Contracts.extractUserIdFromRecord(raw);
  if (direct > 0) return direct;

  for (const o of toArray(raw.OrdenAtencionInterna || raw.ordenAtencionInterna)) {
    const uid = Number(o?.IdUsuarioAps ?? o?.idUsuarioAps ?? 0);
    if (uid > 0) return uid;
  }
  return 0;
}

/** @param {any} list */
function normalizeAnamnesisList(list) {
  return toArray(list)
    .map((item) => {
      const motivo = cleanText(item?.MotivoConsulta || item?.motivoConsulta);
      const historia = cleanText(
        item?.HistoriaEnfermedadActual ||
          item?.historiaEnfermedadActual ||
          item?.HistoriaEnfermedad ||
          item?.historiaEnfermedad
      );
      const etapaCode = Number(item?.Etapa || item?.etapa || 0);
      const etapaParts = [];
      if (ETAPA_LABELS[etapaCode]) etapaParts.push(ETAPA_LABELS[etapaCode]);
      if (item?.EdadGestacional) etapaParts.push(`${item.EdadGestacional} sem EG`);
      if (item?.LactanciaMaterna) etapaParts.push("Lactancia materna");
      return {
        id: item?.Id || item?.id || 0,
        motivo,
        historia,
        etapa: etapaParts.join(" · "),
      };
    })
    .filter((a) => a.motivo || a.historia || a.etapa);
}

/** @param {any} list */
function normalizeDiagnosticos(list) {
  const seen = new Set();
  const out = [];
  for (const d of toArray(list)) {
    const clasificacion = stripDiagnosisStatus(
      d?.DescripcionClasificacion || d?.descripcionClasificacion
    );
    const descripcion = stripDiagnosisStatus(
      d?.DescripcionDiagnostico || d?.descripcionDiagnostico || d?.Diagnostico
    );
    const label = descripcion || clasificacion;
    if (!label) continue;

    const key = stripAccents(label);
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      id: Number(d?.Id || d?.IdDiagnosticoAtencion || 0),
      label,
      clasificacion,
      descripcion,
      esAuge: Boolean(d?.EsAuge),
      esENO: Boolean(d?.EsENO),
    });
  }
  return out;
}

/** @param {any} list @param {string[]} [primaryKeys] @returns {TextClinicalItem[]} */
function normalizeTextItems(list, primaryKeys = ["Descripcion"]) {
  /** @type {TextClinicalItem[]} */
  const out = [];
  for (const item of toArray(list)) {
    if (typeof item === "string") {
      const text = cleanText(item);
      if (text) out.push({ id: 0, text, extra: "", fecha: "" });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    let text = "";
    for (const k of primaryKeys) {
      if (cleanText(item[k])) {
        text = cleanText(item[k]);
        break;
      }
    }
    const extras = [];
    for (const k of ["Observacion", "Diagnostico", "Indice", "Especificacion", "Estado"]) {
      const rawVal = cleanText(item[k]);
      const val = k === "Estado" ? sanitizeRecetaEstado(rawVal) : rawVal;
      if (val && val !== text) extras.push(val);
    }
    const extra = extras.join(" · ");
    if (!text && !extra) continue;
    out.push({
      id: Number(item.Id || item.id || 0),
      text,
      extra,
      fecha: formatDisplayDate(item.Fecha || item.FechaEstado),
    });
  }
  return out;
}

/** @param {any} list @param {number} [attId] */
function normalizeOrdenAtencionInterna(list, attId = 0) {
  return toArray(list)
    .filter((o) => {
      if (o?.EsBorrado) return false;
      const oAttId = Number(o?.IdAtencion ?? o?.idAtencion ?? 0);
      return !(attId > 0 && oAttId > 0 && oAttId !== attId);
    })
    .map((o) => ({
      id: Number(o?.Id || o?.id || 0),
      motivo: cleanText(o?.Motivo),
      cuantosDiasMas: Number(o?.CuantosDiasMas || 0),
      fechaSugerida: formatDisplayDate(o?.FechaSugerida),
      prioridadAlta: Boolean(o?.PrioridadAlta),
    }))
    .filter((o) => o.id > 0 || o.motivo || o.fechaSugerida || o.cuantosDiasMas > 0);
}

/** @param {any} list */
function normalizeFormularios(list) {
  /** @param {any} subcats @returns {any[]} */
  const extractSubcats = (subcats) => {
    /** @type {any[]} */
    const out = [];
    for (const sc of toArray(subcats)) {
      const campos = toArray(sc?.Campos)
        .map((c) => {
          let val = cleanText(c?.Valor);
          if (val && (c?.TipoDato === 4 || c?.TipoDato === 5)) {
            const formatted =
              c.TipoDato === 4 ? formatDisplayDate(val) : formatDisplayDateTime(val);
            if (formatted) val = formatted;
          }
          return { etiqueta: cleanText(c?.Etiqueta), valor: val };
        })
        .filter((c) => c.etiqueta || c.valor);

      const children = extractSubcats(sc?.SubCategorias);
      if (campos.length || children.length) {
        out.push({ nombre: cleanText(sc?.Nombre), campos, subcategorias: children });
      }
    }
    return out;
  };

  return toArray(list)
    .map((f) => {
      const fechas = [];
      if (!isEmptyRayenDate(f?.FechaSolicitud)) {
        fechas.push(`Solicitud: ${formatDisplayDate(f.FechaSolicitud)}`);
      }
      if (!isEmptyRayenDate(f?.FechaTomaExamen)) {
        fechas.push(`Toma: ${formatDisplayDate(f.FechaTomaExamen)}`);
      }
      if (!isEmptyRayenDate(f?.FechaResultado)) {
        fechas.push(`Resultado: ${formatDisplayDate(f.FechaResultado)}`);
      }
      if (!isEmptyRayenDate(f?.FechaRegistro)) {
        fechas.push(`Registro: ${formatDisplayDate(f.FechaRegistro)}`);
      }
      return {
        nombre: cleanText(f?.NombreFormulario) || "Formulario clínico",
        fechas: fechas.join(" | "),
        secciones: extractSubcats(f?.Categoria?.SubCategorias),
      };
    })
    .filter((f) => f.secciones.length > 0 || f.nombre);
}

/**
 * @template T
 * @param {T[]} baseList
 * @param {T[]} extraList
 * @param {(item: T) => string} keyFn
 * @returns {T[]}
 */
export function dedupeItems(baseList, extraList, keyFn) {
  const seen = new Set(baseList.map(keyFn));
  const merged = [...baseList];
  for (const item of extraList) {
    const k = keyFn(item);
    if (k && !seen.has(k)) {
      seen.add(k);
      merged.push(item);
    }
  }
  return merged;
}

/** @import { Attention, Antecedentes, TextClinicalItem } from "./types.js" */

/** @param {Attention} att */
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
    ...att.anamnesis.flatMap((/** @type {any} */ a) => [a.motivo, a.historia]),
    ...att.diagnosticos.flatMap((/** @type {any} */ d) => [d.clasificacion, d.descripcion]),
    ...att.prescripciones.flatMap((/** @type {any} */ p) => [p.descripcion, p.observacion]),
    ...att.indicaciones.flatMap((/** @type {any} */ i) => [i.text, i.extra]),
    ...att.examenesSolicitados.flatMap((/** @type {any} */ x) => [x.text, x.extra]),
    ...att.especialidadesDerivadas.map((/** @type {any} */ d) => d.descripcion),
    ...toArray(att.archivosAdjuntos).flatMap((/** @type {any} */ a) => [
      a.fileName,
      a.studyType?.label,
      a.studyType?.shortLabel,
      a.comentario,
    ]),
    ...att.funcionarios.map((/** @type {any} */ f) => `${f.nombre} ${f.instrumento}`),
  ];
  return stripAccents(parts.filter(Boolean).join(" "));
}

/** @param {any} raw */
export function normalizeAttention(raw) {
  if (!raw || typeof raw !== "object") return null;

  const attId = Number(raw.Id ?? raw.id ?? 0);
  const fechaRaw = cleanText(raw.Fecha || raw.fecha);
  const fechaObj = parseRayenDate(fechaRaw);
  const rutRaw = normalizeRut(raw.RutPaciente || raw.rutPaciente);
  const rutFormatted = formatRut(rutRaw);
  const patientName = cleanText(raw.NombreCompleto || raw.nombreCompleto) || "Paciente sin nombre";

  const rawRecetas = toArray(raw.Recetas || raw.recetas).filter((r) => {
    const rAttId = Number(r?.IdAtencion ?? r?.idAtencion ?? 0);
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
    .map((a) => ({
      id: a?.Id || 0,
      descripcion: cleanText(a?.Descripcion || a?.Actividad),
      cantidad: Number(a?.Cantidad || 1),
      instrumento: cleanText(a?.Instrumento),
      detalle: toArray(a?.Detalle).map(cleanText).filter(Boolean),
    }))
    .filter((a) => a.descripcion);

  const funcionarios = toArray(raw.FuncionariosPrestadores || raw.funcionariosPrestadores)
    .map((f) => ({
      id: Number(f?.Id || f?.id || 0),
      nombre: cleanText(f?.NombreCompleto || f?.nombreCompleto),
      instrumento: cleanText(
        f?.Instrumento || f?.NombreInstrumento || f?.instrumento || f?.nombreInstrumento
      ),
      idInstrumento: Number(f?.IdInstrumento ?? f?.idInstrumento ?? 0),
    }))
    .filter((f) => f.nombre);

  const ordenAtencionInterna = normalizeOrdenAtencionInterna(
    raw.OrdenAtencionInterna || raw.ordenAtencionInterna,
    attId
  );

  const pruebasDiagnosticas = toArray(
    raw.OrdenAtencionPruebaDiagnostica || raw.ordenAtencionPruebaDiagnostica
  )
    .map((p) => ({
      id: Number(p?.Id || p?.id || 0),
      descripcion: cleanText(p?.Descripcion),
      estado: sanitizeRecetaEstado(p?.Estado),
    }))
    .filter((p) => p.descripcion);

  const especialidadesDerivadas = dedupeItems(
    toArray(raw.EspecialidadesDerivadas || raw.especialidadesDerivadas)
      .map((e) => ({
        id: Number(e?.Id || e?.id || 0),
        descripcion: cleanText(e?.Descripcion || e?.Solicitud),
        tieneContrarreferencias: Boolean(e?.TieneContrarreferencias),
      }))
      .filter((e) => e.descripcion),
    toArray(raw.SolicitudesInterconsulta || raw.solicitudesInterconsulta)
      .map((e) => ({
        id: Number(e?.Id || e?.IdSolicitud || e?.id || 0),
        descripcion: cleanText(e?.Descripcion || e?.Solicitud || e?.Especialidad),
        tieneContrarreferencias: Boolean(e?.TieneContrarreferencias),
      }))
      .filter((e) => e.descripcion),
    (e) => (e.id > 0 ? `ID:${e.id}` : stripAccents(e.descripcion))
  );

  const enmendaciones = toArray(raw.Enmendacion || raw.enmendacion)
    .map((e) => ({
      funcionario: cleanText(e?.FuncionarioEnmendacion),
      fecha: formatDisplayDateTime(e?.FechaEnmendacion),
      motivo: cleanText(e?.MotivoEnmendacion),
      justificacion: cleanText(e?.JustificacionEnmendacion),
    }))
    .filter((e) => e.funcionario || e.motivo || e.justificacion);

  const licencias = toArray(
    raw.HistorialLicenciasOtorgadas || raw.historialLicenciasOtorgadas
  )
    .map((l) => cleanText(l?.Descripcion || l?.NumeroLicencia || l?.TipoLicencia))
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

/** @param {any} baseAtt @param {any} fullRaw @param {number} [resolvedUserId] */
export function mergeFullAttention(baseAtt, fullRaw, resolvedUserId = 0) {
  if (!baseAtt) return null;
  const next = {
    ...baseAtt,
    idUsuario: resolvedUserId > 0 ? resolvedUserId : baseAtt.idUsuario,
    docsHydrated: true,
    antecedentes: { ...baseAtt.antecedentes },
    flags: { ...baseAtt.flags },
  };

  if (!fullRaw || typeof fullRaw !== "object") return next;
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

    next.examenesSolicitados = dedupeItems(
    full.examenesSolicitados,
    baseAtt.examenesSolicitados,
    (/** @type {any} */ x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.ordenesAtencion = dedupeItems(
    full.ordenesAtencion,
    baseAtt.ordenesAtencion,
    (/** @type {any} */ x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.indicaciones = dedupeItems(
    baseAtt.indicaciones,
    full.indicaciones,
    (/** @type {any} */ x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.examenesFisicos = dedupeItems(
    baseAtt.examenesFisicos,
    full.examenesFisicos,
    (/** @type {any} */ x) => stripAccents(`${x.text}|${x.extra}`)
  );

  if (full.anamnesis.length) {
    if (!baseAtt.anamnesis.length) {
      next.anamnesis = full.anamnesis;
    } else {
      next.anamnesis = baseAtt.anamnesis.map((/** @type {any} */ existing, /** @type {number} */ idx) => {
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

  /** @param {any[]} a @param {any[]} b */
  const mergeAnt = (a, b) => dedupeItems(a, b, (x) => stripAccents(`${x.text}|${x.extra}`));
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

/** @param {any} att @param {any} detail @param {number} [resolvedUserId] */
export function mergeAttentionDetail(att, detail, resolvedUserId = 0) {
  if (!att) return null;
  const next = {
    ...att,
    idUsuario: resolvedUserId > 0 ? resolvedUserId : att.idUsuario,
    detailLoaded: true,
    detailLoading: false,
    detailError: "",
    antecedentes: { ...att.antecedentes },
  };

  if (!detail || typeof detail !== "object") return next;

  const detailAnamnesis = normalizeAnamnesisList(detail.Anamnesis);
  if (detailAnamnesis.length) {
    if (!next.anamnesis.length) {
      next.anamnesis = detailAnamnesis;
    } else {
      next.anamnesis = next.anamnesis.map((/** @type {any} */ existing, /** @type {number} */ idx) => {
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

  /** @param {any[]} base @param {any} raw @param {string[]} keys */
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
    .map((d) => ({
      id: Number(d?.Id || d?.IdSolicitud || 0),
      descripcion: cleanText(d?.Solicitud || d?.Descripcion),
      tieneContrarreferencias: false,
    }))
    .filter((d) => d.descripcion);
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
    .map((o) => {
      if (typeof o === "string") {
        return { id: 0, descripcion: cleanText(o), reportName: "", labelName: "", isApa: false };
      }
      return {
        id: Number(o?.Id || o?.id || 0),
        descripcion: cleanText(o?.ordenLaboratorio || o?.Descripcion),
        reportName: cleanText(o?.nombreReporte || o?.ReportName),
        labelName: cleanText(o?.nombreEtiqueta || o?.LabelName),
        isApa: Boolean(o?.isApa || o?.IsApa),
      };
    })
    .filter((o) => o.descripcion);

  if (toArray(detail.Actividades).length) {
    const detActs = toArray(detail.Actividades)
      .map((a) => ({
        id: a?.Id || 0,
        descripcion: cleanText(a?.Actividad || a?.Descripcion),
        cantidad: Number(a?.Cantidad || 1),
        instrumento: "",
        detalle: toArray(a?.Detalle).map(cleanText).filter(Boolean),
      }))
      .filter((a) => a.descripcion);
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
      .map((a) => {
        const parts = [
          formatDisplayDate(a?.FechaEstado),
          cleanText(a?.IdsCoaDescripcion),
          cleanText(a?.TextoCompromiso),
          cleanText(a?.OtroCompromiso),
          a?.MonitoreoDistancia ? "Monitoreo a distancia" : "",
          cleanText(a?.estadoDescripcion),
        ].filter(Boolean);
        return { text: parts.join(" · "), extra: "" };
      })
      .filter((a) => a.text),
  };

  next.formulariosRealizados = normalizeFormularios(detail.FormulariosRealizados);

  next.evolucionUrgencia = toArray(detail.EvolucionUrgencia)
    .map((ev) => ({
      fecha: formatDisplayDateTime(ev?.Fecha),
      funcionario: cleanText(ev?.NombreFuncionario),
      texto: cleanText(ev?.HistoriaEnfermedad),
    }))
    .filter((ev) => ev.texto);

  next.categorizacionUrgencia = toArray(detail.CategorizacionUrgencia)
    .map((cat) => ({
      nivel: CATEGORIZACION_LABELS[Number(cat?.TipoCategorizacion || 0)] || "N/A",
      funcionario: cleanText(cat?.Funcionario),
      fecha: formatDisplayDateTime(cat?.FechaHora),
      motivo: cleanText(cat?.MotivoCategorizacion),
    }))
    .filter((c) => c.nivel || c.motivo);

  next.searchIndex = buildSearchIndex(next);
  return next;
}

/** @param {Antecedentes | null | undefined} ant */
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

/** @param {Attention | null | undefined} att @param {number | string | null | undefined} fnpId */
export function isOwnAttention(att, fnpId) {
  if (!att || !(Number(fnpId) > 0)) return false;
  return toArray(att.funcionarios).some((f) => Number(f.id) === Number(fnpId));
}
