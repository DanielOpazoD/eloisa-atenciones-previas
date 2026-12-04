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

const ETAPA_LABELS = { 1: "Embarazada", 2: "Puérpera" };
const SEX_LABELS = { 1: "Hombre", 2: "Mujer", 3: "Intersexual", 99: "Desconocido" };
const CATEGORIZACION_LABELS = ["Ninguna", "C1", "C2", "C3", "C4", "C5"];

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

function normalizeTextItems(list, primaryKeys = ["Descripcion"]) {
  return toArray(list)
    .map((item) => {
      if (typeof item === "string") {
        return { id: 0, text: cleanText(item), extra: "", fecha: "" };
      }
      if (!item || typeof item !== "object") return null;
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
      return {
        id: Number(item.Id || item.id || 0),
        text,
        extra: extras.join(" · "),
        fecha: formatDisplayDate(item.Fecha || item.FechaEstado),
      };
    })
    .filter((x) => x && (x.text || x.extra));
}

function normalizeFormularios(list) {
  const extractSubcats = (subcats) => {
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
    ...att.funcionarios.map((f) => `${f.nombre} ${f.instrumento}`),
  ];
  return stripAccents(parts.filter(Boolean).join(" "));
}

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

  const ordenAtencionInterna = toArray(
    raw.OrdenAtencionInterna || raw.ordenAtencionInterna
  )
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

  const pruebasDiagnosticas = toArray(
    raw.OrdenAtencionPruebaDiagnostica || raw.ordenAtencionPruebaDiagnostica
  )
    .map((p) => ({
      id: Number(p?.Id || p?.id || 0),
      descripcion: cleanText(p?.Descripcion),
      estado: sanitizeRecetaEstado(p?.Estado),
    }))
    .filter((p) => p.descripcion);

  const especialidadesDerivadas = toArray(
    raw.EspecialidadesDerivadas || raw.especialidadesDerivadas
  )
    .map((e) => ({
      id: Number(e?.Id || e?.id || 0),
      descripcion: cleanText(e?.Descripcion || e?.Solicitud),
      tieneContrarreferencias: Boolean(e?.TieneContrarreferencias),
    }))
    .filter((e) => e.descripcion);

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

  const att = {
    id: attId,
    idCita: Number(raw.IdCita ?? raw.idCita ?? 0),
    idNodo: Number(raw.IdNodo ?? raw.idNodo ?? 0),
    idUsuario: extractUserIdFromAttention(raw),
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

  next.pruebasDiagnosticas = dedupeItems(
    full.pruebasDiagnosticas,
    baseAtt.pruebasDiagnosticas,
    (p) => (p.id > 0 ? `ID:${p.id}` : stripAccents(p.descripcion))
  );

  next.examenesSolicitados = dedupeItems(
    full.examenesSolicitados,
    baseAtt.examenesSolicitados,
    (x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.ordenesAtencion = dedupeItems(
    full.ordenesAtencion,
    baseAtt.ordenesAtencion,
    (x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.indicaciones = dedupeItems(
    baseAtt.indicaciones,
    full.indicaciones,
    (x) => stripAccents(`${x.text}|${x.extra}`)
  );

  next.examenesFisicos = dedupeItems(
    baseAtt.examenesFisicos,
    full.examenesFisicos,
    (x) => stripAccents(`${x.text}|${x.extra}`)
  );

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
  }
  next.flags.esAuge = next.flags.esAuge || full.flags.esAuge;
  next.flags.esENO = next.flags.esENO || full.flags.esENO;
  next.flags.enmendada = next.enmendaciones.length > 0;

  next.searchIndex = buildSearchIndex(next);
  return next;
}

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

export function isOwnAttention(att, fnpId) {
  if (!att || !(Number(fnpId) > 0)) return false;
  return toArray(att.funcionarios).some((f) => Number(f.id) === Number(fnpId));
}

function hashStableNegativeId(seed) {
  let h = 2166136261;
  const s = String(seed || "");
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return -((Math.abs(h) % 900000000) + 1000000);
}

function readNamedField(val) {
  if (!val) return "";
  if (typeof val === "string") return cleanText(val);
  if (typeof val === "object") {
    return cleanText(
      val.Nombre ?? val.nombre ?? val.Descripcion ?? val.descripcion ?? val.NombreFormateado ?? ""
    );
  }
  return "";
}

function normalizeDisplayTimeText(raw) {
  const s = cleanText(raw);
  if (!s) return "";
  if (/^\d{1,2}:\d{2}$/.test(s)) return s.padStart(5, "0");
  return formatDisplayTime(s) || "";
}

function extractAppointmentPatientName(raw, user) {
  const direct = cleanText(
    raw.NombreUsuarioAps ??
      raw.nombreUsuarioAps ??
      raw.NombreCompleto ??
      raw.nombreCompleto ??
      raw.NombrePaciente ??
      raw.nombrePaciente ??
      user?.NombreFormateado ??
      user?.nombreFormateado ??
      user?.NombreCompleto ??
      user?.nombreCompleto
  );
  if (direct) return direct;
  const parts = [
    user?.Nombres ?? user?.nombres ?? user?.Nombre ?? user?.nombre,
    user?.ApellidoPaterno ?? user?.apellidoPaterno,
    user?.ApellidoMaterno ?? user?.apellidoMaterno,
  ]
    .map(cleanText)
    .filter(Boolean);
  return parts.join(" ") || "Paciente citado";
}

/**
 * Normalizes a scheduled appointment item from `Citas/ListaPacientesCitados` or Eloísa's
 * visible "Pacientes citados" DOM table into an `Attention`-compatible clinical record.
 */
export function normalizeScheduledAppointment(raw, session = null) {
  if (!raw || typeof raw !== "object") return null;

  const user = raw.UsuarioAps || raw.usuarioAps || raw.Paciente || raw.paciente || null;
  const instancia = raw.Instancia || raw.instancia || null;
  const idCita = Number(raw.Id ?? raw.id ?? raw.IdCita ?? raw.idCita ?? 0);
  const linkedAttentionId = Number(
    raw.IdAtencion ?? raw.idAtencion ?? instancia?.IdAtencion ?? instancia?.idAtencion ?? 0
  );
  const idUsuario = Number(
    user?.Id ??
      user?.id ??
      raw.IdUsuarioAps ??
      raw.idUsuarioAps ??
      raw.IdUsuario ??
      raw.idUsuario ??
      instancia?.IdUsuarioAps ??
      0
  );

  const fechaRaw = cleanText(
    raw.FechaHoraInicio ??
      raw.fechaHoraInicio ??
      raw.FechaCita ??
      raw.fechaCita ??
      raw.Fecha ??
      raw.fecha
  );
  const fechaObj = parseRayenDate(fechaRaw);
  const patientName = extractAppointmentPatientName(raw, user);

  const rutRaw = normalizeRut(
    raw.RutUsuarioAps ??
      raw.rutUsuarioAps ??
      raw.RutPaciente ??
      raw.rutPaciente ??
      raw.Rut ??
      raw.rut ??
      user?.Rut ??
      user?.rut ??
      user?.NumeroIdentificacion ??
      user?.numeroIdentificacion
  );
  const rutFormatted = formatRut(rutRaw);

  const birthRawInput =
    user?.FechaDeNacimiento ??
    user?.fechaDeNacimiento ??
    user?.FechaNacimiento ??
    raw.FechaDeNacimiento ??
    raw.FechaNacimiento ??
    "";
  const birthDateObj = parseRayenDate(birthRawInput);
  const birthDateRaw = birthDateObj ? formatInputDate(birthDateObj) : "";
  const birthDateDisplay = birthDateObj ? formatDisplayDate(birthDateObj) : "";

  const rawAgeText = cleanText(raw.AgeText ?? raw.ageText);
  const ageText =
    rawAgeText ||
    calculateAgeText(
      birthRawInput,
      fechaRaw,
      Number(user?.EdadExacta ?? raw.EdadExacta ?? 0) || undefined
    );

  const sexId = Number(
    user?.Sexo?.Id ??
      user?.sexo?.Id ??
      user?.IdSexo ??
      user?.idSexo ??
      raw.IdSexo ??
      0
  );
  const sexLabel =
    SEX_LABELS[sexId] ||
    cleanText(user?.Sexo?.Nombre ?? user?.sexo?.Nombre ?? raw.SexLabel ?? "");

  const estadoObj = raw.EstadoCita ?? raw.estadoCita ?? raw.Estado ?? raw.estado ?? null;
  const rawEstadoId = Number(
    raw.IdEstado ??
      raw.idEstado ??
      raw.IdEstadoCita ??
      raw.idEstadoCita ??
      raw.IdEstadoPacienteCita ??
      0
  );
  const statusMeta = Contracts.classifyAppointmentStatus({
    estadoCita: estadoObj,
    idEstadoPacienteCita: rawEstadoId,
    estadoAtencion: 0,
    isOpen: false,
    hasAttention: false,
  });

  const tipoDeAtencion =
    readNamedField(raw.TipoDeAtencion ?? raw.tipoDeAtencion ?? instancia?.TipoDeAtencion) ||
    cleanText(raw.NombreTipoDeAtencion ?? raw.nombreTipoDeAtencion);
  const razonCita =
    readNamedField(raw.Razon ?? raw.razon ?? raw.RazonCita ?? raw.razonCita ?? instancia?.Razon) ||
    cleanText(raw.RazonDeLaCita ?? raw.razonDeLaCita);
  const tipoCupo =
    readNamedField(raw.TipoCupo ?? raw.tipoCupo ?? raw.TipoDeCupo ?? raw.tipoDeCupo) ||
    cleanText(raw.NombreTipoCupo ?? raw.nombreTipoCupo);

  const horaLlegada = normalizeDisplayTimeText(
    raw.HoraLlegada ??
      raw.horaLlegada ??
      raw.FechaHoraLlegada ??
      instancia?.FechaHoraLlegada ??
      instancia?.HoraLlegada
  );
  const llamados = toArray(instancia?.LlamadosPaciente ?? raw.LlamadosPaciente);
  const lastCall = llamados.length ? llamados[llamados.length - 1] : null;
  const horaLlamada = normalizeDisplayTimeText(
    raw.HoraLlamada ??
      raw.horaLlamada ??
      lastCall?.FechaHora ??
      lastCall?.HoraLlamado ??
      lastCall?.FechaHoraLlamado
  );

  const fnpObj = raw.FuncionarioPrestador || raw.funcionarioPrestador || null;
  const instrObj = raw.Instrumento || raw.instrumento || null;
  const fnpId = Number(fnpObj?.Id ?? fnpObj?.id ?? session?.fnpId ?? 0);
  const fnpName = cleanText(
    fnpObj?.NombreCompleto ?? fnpObj?.Nombre ?? fnpObj?.nombre ?? session?.doctorName ?? ""
  );
  const instrName = readNamedField(instrObj) || cleanText(session?.instruments?.[0] || "");
  const instrId = Number(instrObj?.Id ?? instrObj?.id ?? 0);

  const isAbierta = statusMeta.key === "iniciado";
  const fechaShort = formatDisplayDate(fechaRaw);
  const horaShort = formatDisplayTime(fechaRaw);
  const syntheticId =
    idCita > 0
      ? -idCita
      : hashStableNegativeId(`${fechaShort}|${horaShort}|${stripAccents(patientName)}`);

  const att = {
    id: syntheticId,
    idCita,
    linkedAttentionId,
    idNodo: Number(raw.IdNodo ?? raw.idNodo ?? fnpObj?.IdNodo ?? session?.nodeId ?? 0),
    idUsuario,
    fechaRaw,
    fechaTs: fechaObj ? fechaObj.getTime() : 0,
    fechaDisplay: formatDisplayDateTime(fechaRaw),
    fechaShort,
    horaShort,
    patientName,
    rutRaw,
    rutFormatted,
    birthDateRaw,
    birthDateDisplay,
    ageText,
    sexLabel,
    tipoDeAtencion,
    estadoAtencion: isAbierta ? 1 : 0,
    idEstadoPacienteCita: statusMeta.id,
    appointmentStatus: statusMeta.key,
    appointmentStatusLabel: statusMeta.label,
    isScheduledOnly: true,
    razonCita,
    tipoCupo,
    horaLlegada,
    horaLlamada,
    funcionarios: fnpName
      ? [{ id: fnpId, nombre: fnpName, instrumento: instrName, idInstrumento: instrId }]
      : [],
    anamnesis: [],
    diagnosticos: [],
    prescripciones: [],
    tratamientoPaciente: [],
    recetas: [],
    actividades: [],
    indicaciones: [],
    examenesSolicitados: [],
    examenesFisicos: [],
    ordenesLaboratorio: [],
    ordenesAtencion: [],
    ordenAtencionInterna: [],
    pruebasDiagnosticas: [],
    especialidadesDerivadas: [],
    observacionPostCierre: "",
    fechaPostCierre: "",
    observacionGrupal: "",
    enmendaciones: [],
    licencias: [],
    antecedentes: {
      alergias: [],
      medicos: [],
      quirurgicos: [],
      familiares: [],
      habitos: [],
      factoresRiesgo: [],
      acuerdos: [],
    },
    formulariosRealizados: [],
    evolucionUrgencia: [],
    categorizacionUrgencia: [],
    flags: {
      esUrgencia: Boolean(raw.EsUrgencia),
      esOdontologica: Boolean(raw.EsOdontologica),
      esVacuna: Boolean(raw.EsVacuna),
      esAdministrativa: Boolean(raw.EsAdministrativa),
      esGrupal: Boolean(raw.EsGrupal),
      esEspontanea: Boolean(raw.EsAtencionEspontanea ?? raw.esAtencionEspontanea ?? raw.EsEspontanea),
      esIntegracion: false,
      esAuge: false,
      esENO: false,
      enmendada: false,
      abierta: isAbierta,
      incompleta: isAbierta,
    },
    docsHydrated: true,
    detailLoaded: true,
    detailLoading: false,
    detailError: "",
    searchIndex: "",
  };

  att.searchIndex = buildSearchIndex(att);
  return att;
}

function namesMatchWithEllipsis(a, b) {
  const na = stripAccents(a).replace(/\.{2,}|…/g, "").trim();
  const nb = stripAccents(b).replace(/\.{2,}|…/g, "").trim();
  if (!na || !nb) return false;
  if (na === nb) return true;
  const aTrunc = /(?:\.{2,}|…)\s*$/.test(cleanText(a));
  const bTrunc = /(?:\.{2,}|…)\s*$/.test(cleanText(b));
  if (aTrunc && na.length >= 10 && nb.startsWith(na)) return true;
  if (bTrunc && nb.length >= 10 && na.startsWith(nb)) return true;
  return false;
}

/**
 * Reconciles `HistorialAtencion` records with scheduled appointments (`ListaPacientesCitados`
 * and/or visible DOM rows):
 *  - Deduplicates appointments that already have an `Atencion` (enriching live status/metadata).
 *  - Appends scheduled-only patients (Agendado, En espera, Iniciado sin guardar, Inasistente, etc.).
 *  - Cross-populates missing demographics (`idUsuario`, `rutRaw`, `ageText`, `birthDateRaw`) on
 *    DOM-captured scheduled rows from any matching historical encounter of the same patient.
 */
export function mergeAttentionsWithScheduled(normalizedAttentions, rawAppointments, session = null) {
  const baseList = toArray(normalizedAttentions).filter(Boolean);
  const rawAppts = toArray(rawAppointments).filter(Boolean);
  if (!rawAppts.length) {
    return [...baseList].sort((a, b) => b.fechaTs - a.fechaTs);
  }

  const result = baseList.map((a) => ({ ...a }));
  const byAttId = new Map();
  const byCitaId = new Map();
  const demoByUserId = new Map();
  const demoByRut = new Map();
  const demoPool = [];

  for (let i = 0; i < result.length; i += 1) {
    const att = result[i];
    if (att.id > 0) byAttId.set(att.id, i);
    if (att.idCita > 0) byCitaId.set(att.idCita, i);
    if (att.idUsuario > 0 && !demoByUserId.has(att.idUsuario)) demoByUserId.set(att.idUsuario, att);
    if (att.rutRaw && !demoByRut.has(att.rutRaw)) demoByRut.set(att.rutRaw, att);
    if (att.patientName) demoPool.push(att);
  }

  const addedScheduled = [];

  for (const raw of rawAppts) {
    const appt =
      raw && raw.isScheduledOnly && raw.appointmentStatus
        ? { ...raw }
        : normalizeScheduledAppointment(raw, session);
    if (!appt) continue;

    // 1. Check if this appointment already corresponds to an existing HistorialAtencion record
    let matchIdx = -1;
    if (appt.linkedAttentionId > 0 && byAttId.has(appt.linkedAttentionId)) {
      matchIdx = byAttId.get(appt.linkedAttentionId);
    } else if (appt.idCita > 0 && byCitaId.has(appt.idCita)) {
      matchIdx = byCitaId.get(appt.idCita);
    } else if (appt.fechaShort) {
      matchIdx = result.findIndex((att) => {
        const sameDay =
          att.fechaShort === appt.fechaShort ||
          (att.fechaCitaShort && att.fechaCitaShort === appt.fechaShort);
        if (!sameDay) return false;
        if (appt.rutRaw && att.rutRaw && appt.rutRaw === att.rutRaw) return true;
        if (appt.idUsuario > 0 && att.idUsuario > 0 && appt.idUsuario === att.idUsuario) return true;
        return namesMatchWithEllipsis(att.patientName, appt.patientName);
      });
    }

    if (matchIdx !== -1) {
      const existing = result[matchIdx];
      const isOpen =
        appt.appointmentStatus === "iniciado"
          ? true
          : appt.appointmentStatus === "completado" ||
              appt.appointmentStatus === "inasistente" ||
              appt.appointmentStatus === "cancelado"
            ? false
            : existing.flags.abierta;
      const merged = {
        ...existing,
        idCita: existing.idCita || appt.idCita,
        idUsuario: existing.idUsuario || appt.idUsuario,
        idEstadoPacienteCita: appt.idEstadoPacienteCita || existing.idEstadoPacienteCita,
        appointmentStatus: appt.appointmentStatus || existing.appointmentStatus,
        appointmentStatusLabel: appt.appointmentStatusLabel || existing.appointmentStatusLabel,
        razonCita: appt.razonCita || existing.razonCita || "",
        tipoCupo: appt.tipoCupo || existing.tipoCupo || "",
        horaLlegada: appt.horaLlegada || existing.horaLlegada || "",
        horaLlamada: appt.horaLlamada || existing.horaLlamada || "",
        tipoDeAtencion: existing.tipoDeAtencion || appt.tipoDeAtencion,
        flags: {
          ...existing.flags,
          abierta: isOpen,
          incompleta: isOpen,
        },
      };
      merged.searchIndex = buildSearchIndex(merged);
      result[matchIdx] = merged;
      if (merged.idCita > 0) byCitaId.set(merged.idCita, matchIdx);
      continue;
    }

    // 2. Deduplicate among scheduled-only appointments (e.g., API + DOM overlap)
    const dupIdx = addedScheduled.findIndex((prev) => {
      if (appt.idCita > 0 && prev.idCita > 0 && appt.idCita === prev.idCita) return true;
      if (prev.fechaShort !== appt.fechaShort) return false;
      if (prev.horaShort && appt.horaShort && prev.horaShort !== appt.horaShort) return false;
      if (appt.rutRaw && prev.rutRaw && appt.rutRaw === prev.rutRaw) return true;
      return namesMatchWithEllipsis(prev.patientName, appt.patientName);
    });

    if (dupIdx !== -1) {
      const prev = addedScheduled[dupIdx];
      const combined = {
        ...prev,
        id: prev.idCita > 0 ? prev.id : appt.id,
        idCita: prev.idCita || appt.idCita,
        idUsuario: prev.idUsuario || appt.idUsuario,
        patientName:
          prev.patientName.length >= appt.patientName.length ? prev.patientName : appt.patientName,
        rutRaw: prev.rutRaw || appt.rutRaw,
        rutFormatted: prev.rutFormatted || appt.rutFormatted,
        birthDateRaw: prev.birthDateRaw || appt.birthDateRaw,
        birthDateDisplay: prev.birthDateDisplay || appt.birthDateDisplay,
        ageText: prev.ageText || appt.ageText,
        sexLabel: prev.sexLabel || appt.sexLabel,
        tipoDeAtencion: prev.tipoDeAtencion || appt.tipoDeAtencion,
        razonCita: prev.razonCita || appt.razonCita,
        tipoCupo: prev.tipoCupo || appt.tipoCupo,
        horaLlegada: prev.horaLlegada || appt.horaLlegada,
        horaLlamada: prev.horaLlamada || appt.horaLlamada,
      };
      combined.searchIndex = buildSearchIndex(combined);
      addedScheduled[dupIdx] = combined;
      continue;
    }

    // 3. Inherit missing patient demographics from any prior encounter of the same patient
    const demo =
      (appt.idUsuario > 0 && demoByUserId.get(appt.idUsuario)) ||
      (appt.rutRaw && demoByRut.get(appt.rutRaw)) ||
      demoPool.find((p) => namesMatchWithEllipsis(p.patientName, appt.patientName)) ||
      null;

    if (demo) {
      appt.idUsuario = appt.idUsuario || demo.idUsuario;
      appt.patientName =
        /(?:\.{2,}|…)\s*$/.test(appt.patientName) && demo.patientName
          ? demo.patientName
          : appt.patientName;
      appt.rutRaw = appt.rutRaw || demo.rutRaw;
      appt.rutFormatted = appt.rutFormatted || demo.rutFormatted;
      appt.birthDateRaw = appt.birthDateRaw || demo.birthDateRaw;
      appt.birthDateDisplay = appt.birthDateDisplay || demo.birthDateDisplay;
      appt.ageText = appt.ageText || demo.ageText;
      appt.sexLabel = appt.sexLabel || demo.sexLabel;
      appt.searchIndex = buildSearchIndex(appt);
    }

    addedScheduled.push(appt);
  }

  return [...result, ...addedScheduled].sort((a, b) => b.fechaTs - a.fechaTs);
}
