((root, factory) => {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.EloisaClinical = api;
})(typeof globalThis !== "undefined" ? globalThis : window, () => {
  const DIAGNOSIS_STATUS = {
    1: "Sospecha",
    2: "Confirmado",
    3: "Cierre de caso / Alta",
    4: "Alta GES",
    5: "Descarte",
    6: "Tamizaje",
  };

  const DIAGNOSIS_INCIDENCE = {
    1: "Nueva",
    2: "Repetida",
  };

  const ETAPA_LABELS = {
    1: "Embarazada",
    2: "Puérpera",
  };

  const SEX_LABELS = {
    1: "Hombre",
    2: "Mujer",
    3: "Intersexual",
    99: "Desconocido",
  };

  const CATEGORIZACION_LABELS = ["Ninguna", "C1", "C2", "C3", "C4", "C5"];

  function cleanText(val) {
    if (val == null) return "";
    return String(val).trim();
  }

  function stripAccents(str) {
    return cleanText(str)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function normalizeRut(raw) {
    return cleanText(raw).replace(/[^0-9kK]/g, "").toUpperCase();
  }

  function formatRut(raw) {
    const clean = normalizeRut(raw);
    if (clean.length < 2) return cleanText(raw);
    const body = clean.slice(0, -1);
    const dv = clean.slice(-1);
    const formattedBody = body.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `${formattedBody}-${dv}`;
  }

  function isEmptyRayenDate(str) {
    const s = cleanText(str);
    return !s || s.startsWith("00010101") || s.startsWith("0001-01-01");
  }

  function parseRayenDate(str) {
    if (isEmptyRayenDate(str)) return null;
    const s = cleanText(str);

    // Format: YYYYMMDD HHmmss or YYYYMMDD
    const compact = s.match(/^(\d{4})(\d{2})(\d{2})(?:\s+(\d{2})(\d{2})(\d{2}))?$/);
    if (compact) {
      const year = Number(compact[1]);
      const month = Number(compact[2]) - 1;
      const day = Number(compact[3]);
      const hour = Number(compact[4] || 0);
      const min = Number(compact[5] || 0);
      const sec = Number(compact[6] || 0);
      const d = new Date(year, month, day, hour, min, sec);
      return Number.isNaN(d.getTime()) ? null : d;
    }

    // ISO fallback
    const iso = new Date(s);
    return Number.isNaN(iso.getTime()) ? null : iso;
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatRayenDateParam(date, endOfDay = false) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return "";
    const ymd = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
    return `${ymd} ${endOfDay ? "235959" : "000000"}`;
  }

  /**
   * Splits a Rayen date range into contiguous <= maxDays chunks (newest first)
   * so queries spanning > 100 days bypass Eloísa's 100-day server limit cleanly.
   */
  function splitRayenDateRange(fromStr, toStr, maxDays = 90) {
    const from = parseRayenDate(fromStr);
    const to = parseRayenDate(toStr);
    if (!from || !to || from > to) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }

    const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    const endDay = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    const totalDays = Math.round((endDay - startDay) / 86400000) + 1;
    const span = Math.max(1, Number(maxDays) || 90);
    if (totalDays <= span) {
      return [{ fromDate: fromStr, toDate: toStr }];
    }

    const chunks = [];
    let cursorEnd = endDay;
    while (cursorEnd >= startDay && chunks.length < 24) {
      let cursorStart = new Date(
        cursorEnd.getFullYear(),
        cursorEnd.getMonth(),
        cursorEnd.getDate() - (span - 1)
      );
      if (cursorStart < startDay) {
        cursorStart = startDay;
      }
      chunks.push({
        fromDate: formatRayenDateParam(cursorStart, false),
        toDate: formatRayenDateParam(cursorEnd, true),
      });
      if (cursorStart <= startDay) break;
      cursorEnd = new Date(
        cursorStart.getFullYear(),
        cursorStart.getMonth(),
        cursorStart.getDate() - 1
      );
    }
    return chunks;
  }

  function formatInputDate(date) {
    const d = date instanceof Date ? date : new Date(date);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function parseInputDate(yyyyMmDd) {
    const m = cleanText(yyyyMmDd).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function formatDisplayDate(str) {
    const d = str instanceof Date ? str : parseRayenDate(str);
    if (!d) return "";
    return `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}-${d.getFullYear()}`;
  }

  function formatDisplayTime(str) {
    const d = str instanceof Date ? str : parseRayenDate(str);
    if (!d) return "";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatDisplayDateTime(str) {
    const d = str instanceof Date ? str : parseRayenDate(str);
    if (!d) return "";
    return `${formatDisplayDate(d)} ${formatDisplayTime(d)}`;
  }

  function formatRelativeDay(str, now = new Date()) {
    const d = str instanceof Date ? str : parseRayenDate(str);
    if (!d) return "";
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
    if (diffDays === 0) return `Hoy · ${formatDisplayTime(d)}`;
    if (diffDays === 1) return `Ayer · ${formatDisplayTime(d)}`;
    return `${formatDisplayDate(d)} · ${formatDisplayTime(d)}`;
  }

  function formatCompactDateTime(str, now = new Date()) {
    const d = str instanceof Date ? str : parseRayenDate(str);
    if (!d) return "";
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
    const hm = formatDisplayTime(d);
    if (diffDays === 0) return `Hoy ${hm}`;
    if (diffDays === 1) return `Ayer ${hm}`;
    const dm = `${pad2(d.getDate())}-${pad2(d.getMonth() + 1)}`;
    if (d.getFullYear() === now.getFullYear()) return `${dm} ${hm}`;
    return `${dm}-${String(d.getFullYear()).slice(-2)} ${hm}`;
  }

  const SURNAME_PARTICLES = new Set([
    "de",
    "del",
    "la",
    "las",
    "lo",
    "los",
    "da",
    "do",
    "dos",
    "das",
    "san",
    "santa",
    "santo",
    "mc",
    "mac",
    "van",
    "von",
    "y",
  ]);

  /**
   * Shortens Chilean legal full names for compact list rows by dropping the
   * 2nd (maternal) surname while keeping compound particles intact (e.g.
   * "María José Pérez González" -> "María José Pérez",
   * "Juan Pérez De La Cruz" -> "Juan Pérez",
   * "Juan De La Cruz" -> "Juan De La Cruz").
   */
  function formatShortPatientName(fullName) {
    const parts = cleanText(fullName).split(/\s+/).filter(Boolean);
    if (parts.length <= 2) return parts.join(" ");

    let cutIdx = parts.length - 1;
    while (cutIdx > 1 && SURNAME_PARTICLES.has(stripAccents(parts[cutIdx - 1]))) {
      cutIdx -= 1;
    }

    if (cutIdx < 2) {
      return parts.join(" ");
    }
    return parts.slice(0, cutIdx).join(" ");
  }

  function formatCompactAge(ageText) {
    const s = cleanText(ageText);
    if (!s) return "";
    return s
      .replace(/\s+años?\b/gi, "a")
      .replace(/\s+meses?\b/gi, "m")
      .replace(/\s+m\b/gi, "m")
      .replace(/\s+d[ií]as?\b/gi, "d");
  }

  function calculateAgeText(fechaNacimientoStr, refDateStr, edadExacta) {
    const birth = parseRayenDate(fechaNacimientoStr);
    const ref = parseRayenDate(refDateStr) || new Date();
    if (birth && ref >= birth) {
      let years = ref.getFullYear() - birth.getFullYear();
      let months = ref.getMonth() - birth.getMonth();
      let days = ref.getDate() - birth.getDate();
      if (days < 0) {
        months -= 1;
        const prevMonthDays = new Date(ref.getFullYear(), ref.getMonth(), 0).getDate();
        days += prevMonthDays;
      }
      if (months < 0) {
        years -= 1;
        months += 12;
      }
      if (years >= 2) return `${years} años`;
      if (years === 1) return months > 0 ? `1 año ${months} m` : "1 año";
      if (months >= 1) return `${months} meses`;
      return `${Math.max(0, days)} días`;
    }

    if (typeof edadExacta === "number" && edadExacta > 0) {
      const years = Math.floor(edadExacta / 1000000);
      if (years > 0) return `${years} años`;
    }
    return "";
  }

  function toArray(val) {
    return Array.isArray(val) ? val : [];
  }

  function extractUserIdFromAttention(raw) {
    if (!raw || typeof raw !== "object") return 0;
    const direct =
      raw.IdUsuario ??
      raw.idUsuario ??
      raw.IdUsuarioAps ??
      raw.idUsuarioAps ??
      0;
    if (Number(direct) > 0) return Number(direct);

    const ordenes = toArray(raw.OrdenAtencionInterna || raw.ordenAtencionInterna);
    for (const o of ordenes) {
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
        if (item?.EdadGestacional) {
          etapaParts.push(`${item.EdadGestacional} sem EG`);
        }
        if (item?.LactanciaMaterna) {
          etapaParts.push("Lactancia materna");
        }
        return {
          id: item?.Id || item?.id || 0,
          motivo,
          historia,
          etapa: etapaParts.join(" · "),
        };
      })
      .filter((a) => a.motivo || a.historia || a.etapa);
  }

  function stripDiagnosisStatus(text) {
    let s = cleanText(text);
    if (!s) return "";
    // Remove Rayen status/program tags anywhere at end or chained, e.g. "- (Confirmada) (AUGE)"
    const tagRe =
      /\s*[-–—]?\s*\(\s*(?:confirmad[oa]|sospecha|descartad[oa]|descarte|cierre\s+de\s+caso(?:\s+o\s+alta)?|alta\s+ges|tamizaje|nueva|repetida|auge|ges|eno)\s*\)\s*/gi;
    s = s.replace(tagRe, " ");
    s = s.replace(/\s*[-–—]\s*$/, "");
    return s.replace(/\s{2,}/g, " ").trim();
  }

  function getPrimaryDiagnosisLabel(d) {
    if (!d) return "";
    const desc = stripDiagnosisStatus(d.descripcion);
    const clasif = stripDiagnosisStatus(d.clasificacion);
    return desc || clasif || "";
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

  function normalizePrescripciones(prescList, recetasList) {
    const recetaMap = new Map();
    for (const r of toArray(recetasList)) {
      if (r && (r.Id || r.id)) {
        recetaMap.set(Number(r.Id || r.id), {
          id: Number(r.Id || r.id),
          tipo: cleanText(r.TipoReceta),
          estado: cleanText(r.EstadoReceta),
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

  function normalizeRecetas(recetasList) {
    return toArray(recetasList)
      .map((r) => ({
        id: Number(r?.Id || r?.id || 0),
        tipo: cleanText(r?.TipoReceta),
        estado: cleanText(r?.EstadoReceta),
        esExterna: Boolean(r?.EsExterna),
        esHearts: Boolean(r?.EsIniciativaHearts),
        esDispositivo: Boolean(r?.EsDispositivoMedico),
        fechaGeneracion: formatDisplayDate(r?.FechaGeneracion),
        fechaProximoDespacho: formatDisplayDate(r?.FechaProximoDespacho),
      }))
      .filter((r) => r.id > 0 || r.tipo || r.estado);
  }

  function ensureRecetasFromPrescripciones(recetas, prescripciones) {
    const list = [...toArray(recetas)];
    const seenIds = new Set(list.filter((r) => r.id > 0).map((r) => r.id));
    for (const p of toArray(prescripciones)) {
      if (p?.idReceta > 0 && !seenIds.has(p.idReceta)) {
        seenIds.add(p.idReceta);
        list.push({
          id: p.idReceta,
          tipo: p.receta?.tipo || "Receta",
          estado: p.receta?.estado || "",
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

  function normalizeTextItems(list, primaryKeys = ["Descripcion"]) {
    return toArray(list)
      .map((item) => {
        if (typeof item === "string") return { id: 0, text: cleanText(item), extra: "", fecha: "" };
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
          const val = cleanText(item[k]);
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
                c.TipoDato === 4
                  ? formatDisplayDate(val)
                  : formatDisplayDateTime(val);
              if (formatted) val = formatted;
            }
            return {
              etiqueta: cleanText(c?.Etiqueta),
              valor: val,
            };
          })
          .filter((c) => c.etiqueta || c.valor);

        const children = extractSubcats(sc?.SubCategorias);
        if (campos.length || children.length) {
          out.push({
            nombre: cleanText(sc?.Nombre),
            campos,
            subcategorias: children,
          });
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

  function buildSearchIndex(att) {
    const parts = [
      att.patientName,
      att.rutRaw,
      att.rutFormatted,
      att.tipoDeAtencion,
      att.fechaDisplay,
      att.observacionPostCierre,
      att.observacionGrupal,
      ...att.anamnesis.flatMap((a) => [a.motivo, a.historia]),
      ...att.diagnosticos.flatMap((d) => [d.clasificacion, d.descripcion]),
      ...att.prescripciones.flatMap((p) => [p.descripcion, p.observacion]),
      ...att.indicaciones.flatMap((i) => [i.text, i.extra]),
      ...att.examenesSolicitados.flatMap((x) => [x.text, x.extra]),
      ...att.funcionarios.map((f) => `${f.nombre} ${f.instrumento}`),
    ];
    return stripAccents(parts.filter(Boolean).join(" "));
  }

  function normalizeAttention(raw) {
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

    const funcionarios = toArray(
      raw.FuncionariosPrestadores || raw.funcionariosPrestadores
    )
      .map((f) => ({
        id: Number(f?.Id || f?.id || 0),
        nombre: cleanText(f?.NombreCompleto || f?.nombreCompleto),
        instrumento: cleanText(f?.NombreInstrumento || f?.nombreInstrumento),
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
        estado: cleanText(p?.Estado),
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

    const indicaciones = normalizeTextItems(
      raw.Indicaciones || raw.indicaciones,
      ["IndicacionesGenerales", "Descripcion"]
    );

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
    const isAbierta =
      (idEstadoCita === 4 || estadoAtencion === 1) &&
      idEstadoCita !== 5 &&
      idEstadoCita !== 6 &&
      idEstadoCita !== 11;

    const att = {
      id: Number(raw.Id ?? raw.id ?? 0),
      idCita: Number(raw.IdCita ?? raw.idCita ?? 0),
      idNodo: Number(raw.IdNodo ?? raw.idNodo ?? 0),
      idUsuario: extractUserIdFromAttention(raw),
      fechaRaw,
      fechaTs: fechaObj ? fechaObj.getTime() : 0,
      fechaDisplay: formatDisplayDateTime(fechaRaw),
      fechaShort: formatDisplayDate(fechaRaw),
      horaShort: formatDisplayTime(fechaRaw),
      patientName,
      rutRaw,
      rutFormatted,
      ageText: calculateAgeText(
        raw.FechaNacimiento || raw.fechaNacimiento,
        fechaRaw,
        raw.EdadExacta
      ),
      sexLabel: SEX_LABELS[Number(raw.IdSexo || 0)] || "",
      tipoDeAtencion: cleanText(raw.TipoDeAtencion || raw.tipoDeAtencion),
      estadoAtencion,
      idEstadoPacienteCita: idEstadoCita,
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

  function dedupeItems(baseList, extraList, keyFn) {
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

  /**
   * Hydrates a bulk-list encounter with the full per-patient HistorialAtencion
   * record (fetched with IdUsuario) so Recetas, Prescripciones, Órdenes de
   * Atención Interna, Interconsultas, and Pruebas Diagnósticas are complete,
   * while preserving any HistorialAtencionDetalle fields already merged.
   */
  function mergeFullAttention(baseAtt, fullRaw, resolvedUserId = 0) {
    if (!baseAtt) return null;
    const next = {
      ...baseAtt,
      idUsuario: resolvedUserId > 0 ? resolvedUserId : baseAtt.idUsuario,
      docsHydrated: true,
      antecedentes: { ...baseAtt.antecedentes },
      flags: { ...baseAtt.flags },
    };

    if (!fullRaw || typeof fullRaw !== "object") {
      return next;
    }

    const full = normalizeAttention(fullRaw);
    if (!full) return next;

    if (full.idUsuario > 0 && !(next.idUsuario > 0)) {
      next.idUsuario = full.idUsuario;
    }

    // Prefer full per-patient prescriptions/recipes (authoritative IDs & Receta metadata)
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

    // Prefer full.especialidadesDerivadas first so real IdSolicitud wins over ID-less detail rows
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

    if (full.enmendaciones.length) {
      next.enmendaciones = full.enmendaciones;
    }
    if (full.licencias.length) {
      next.licencias = dedupeItems(baseAtt.licencias, full.licencias, (l) => stripAccents(l));
    }
    if (!next.observacionPostCierre && full.observacionPostCierre) {
      next.observacionPostCierre = full.observacionPostCierre;
      next.fechaPostCierre = next.fechaPostCierre || full.fechaPostCierre;
    }

    next.antecedentes = {
      alergias: dedupeItems(next.antecedentes.alergias, full.antecedentes.alergias, (x) =>
        stripAccents(`${x.text}|${x.extra}`)
      ),
      medicos: dedupeItems(next.antecedentes.medicos, full.antecedentes.medicos, (x) =>
        stripAccents(`${x.text}|${x.extra}`)
      ),
      quirurgicos: dedupeItems(
        next.antecedentes.quirurgicos,
        full.antecedentes.quirurgicos,
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      familiares: dedupeItems(next.antecedentes.familiares, full.antecedentes.familiares, (x) =>
        stripAccents(`${x.text}|${x.extra}`)
      ),
      habitos: dedupeItems(next.antecedentes.habitos, full.antecedentes.habitos, (x) =>
        stripAccents(`${x.text}|${x.extra}`)
      ),
      factoresRiesgo: dedupeItems(
        next.antecedentes.factoresRiesgo,
        full.antecedentes.factoresRiesgo,
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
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

  function mergeAttentionDetail(att, detail, resolvedUserId = 0) {
    if (!att) return null;
    const next = {
      ...att,
      idUsuario: resolvedUserId > 0 ? resolvedUserId : att.idUsuario,
      detailLoaded: true,
      detailLoading: false,
      detailError: "",
      antecedentes: { ...att.antecedentes },
    };

    if (!detail || typeof detail !== "object") {
      return next;
    }

    const detailAnamnesis = normalizeAnamnesisList(detail.Anamnesis);
    if (detailAnamnesis.length) {
      // Detail Anamnesis may carry Etapa/EG/Lactancia plus full HistoriaEnfermedad.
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
      if (!next.diagnosticos.length) {
        next.diagnosticos = detailDiags;
      } else {
        // Keep base diagnoses (which carry EsAuge/EsENO) and append only genuinely new ones
        next.diagnosticos = dedupeItems(
          next.diagnosticos,
          detailDiags,
          (d) => stripAccents(getPrimaryDiagnosisLabel(d))
        );
      }
    }

    const detailIndicaciones = normalizeTextItems(detail.Indicaciones, [
      "IndicacionesGenerales",
      "Descripcion",
    ]);
    next.indicaciones = dedupeItems(
      next.indicaciones,
      detailIndicaciones,
      (x) => stripAccents(`${x.text}|${x.extra}`)
    );

    const detailExams = normalizeTextItems(detail.ExamenesSolicitados, [
      "Descripcion",
    ]);
    next.examenesSolicitados = dedupeItems(
      next.examenesSolicitados,
      detailExams,
      (x) => stripAccents(`${x.text}|${x.extra}`)
    );

    const detailOrdenesAtencion = normalizeTextItems(detail.OrdenesAtencion, [
      "Descripcion",
    ]);
    next.ordenesAtencion = dedupeItems(
      next.ordenesAtencion,
      detailOrdenesAtencion,
      (x) => stripAccents(`${x.text}|${x.extra}`)
    );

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
      const detPresc = normalizePrescripciones(
        detail.Prescripciones,
        detail.Recetas || []
      );
      next.prescripciones = dedupeItems(
        next.prescripciones,
        detPresc,
        (x) => stripAccents(`${x.descripcion}|${x.observacion}`)
      );
      next.recetas = ensureRecetasFromPrescripciones(
        dedupeItems(
          next.recetas,
          normalizeRecetas(detail.Recetas || []),
          (r) => (r.id > 0 ? `ID:${r.id}` : stripAccents(`${r.tipo}|${r.estado}`))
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
      if (detActs.length) {
        next.actividades = detActs;
      }
    }

    // Antecedentes
    next.antecedentes = {
      alergias: dedupeItems(
        next.antecedentes.alergias,
        normalizeTextItems(detail.Alergias, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      medicos: dedupeItems(
        next.antecedentes.medicos,
        normalizeTextItems(detail.MorbidosPersonalesMedicos, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      quirurgicos: dedupeItems(
        next.antecedentes.quirurgicos,
        normalizeTextItems(detail.MorbidosPersonalesQuirurgicos, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      familiares: dedupeItems(
        next.antecedentes.familiares,
        normalizeTextItems(detail.MorbidosFamiliares, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      habitos: dedupeItems(
        next.antecedentes.habitos,
        normalizeTextItems(detail.Habitos, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
      factoresRiesgo: dedupeItems(
        next.antecedentes.factoresRiesgo,
        normalizeTextItems(detail.FactoresRiesgos, ["Descripcion"]),
        (x) => stripAccents(`${x.text}|${x.extra}`)
      ),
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

  function filterAttentions(attentions, query, options = {}) {
    const tokens = stripAccents(query)
      .split(/\s+/)
      .filter(Boolean);

    const rutQuery = normalizeRut(query);

    return toArray(attentions).filter((att) => {
      if (options.onlyWithAnamnesis && att.anamnesis.length === 0) {
        return false;
      }
      if (options.hideAmended && att.flags.enmendada) {
        return false;
      }
      if (options.onlyMineFnpId > 0) {
        const isMine = att.funcionarios.some(
          (f) => Number(f.id) === Number(options.onlyMineFnpId)
        );
        if (!isMine) return false;
      }
      if (!tokens.length) return true;

      // Match unformatted RUT directly even if user typed dots/dash
      if (rutQuery.length >= 4 && att.rutRaw && att.rutRaw.includes(rutQuery)) {
        return true;
      }

      return tokens.every((tok) => att.searchIndex.includes(tok));
    });
  }

  function groupByPatient(attentions) {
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

  function buildPlainTextSummary(att) {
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
      lines.push("");
      lines.push("ANAMNESIS:");
      for (const a of att.anamnesis) {
        if (a.motivo) lines.push(`- Motivo de consulta: ${a.motivo}`);
        if (a.etapa) lines.push(`- Etapa: ${a.etapa}`);
        if (a.historia) lines.push(a.historia);
      }
    }

    if (att.diagnosticos.length) {
      lines.push("");
      lines.push("DIAGNÓSTICOS:");
      for (const d of att.diagnosticos) {
        const label = getPrimaryDiagnosisLabel(d);
        lines.push(`- ${label}${d.esENO ? " (ENO)" : ""}`);
      }
    }

    if (att.indicaciones.length) {
      lines.push("");
      lines.push("INDICACIONES:");
      for (const ind of att.indicaciones) {
        lines.push(`- ${[ind.text, ind.extra].filter(Boolean).join(": ")}`);
      }
    }

    if (att.prescripciones.length || att.tratamientoPaciente.length) {
      lines.push("");
      lines.push("PRESCRIPCIONES / FÁRMACOS:");
      for (const p of att.prescripciones) {
        const tag = p.suspendido ? " [SUSPENDIDO]" : "";
        const obs = p.observacion ? ` — ${p.observacion}` : "";
        lines.push(`- ${p.descripcion}${obs}${tag}`);
      }
      for (const t of att.tratamientoPaciente) {
        lines.push(`- ${[t.text, t.extra].filter(Boolean).join(": ")}`);
      }
    }

    if (att.examenesSolicitados.length || att.ordenesLaboratorio.length || att.pruebasDiagnosticas.length) {
      lines.push("");
      lines.push("EXÁMENES / PRUEBAS:");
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
      lines.push("");
      lines.push("DERIVACIONES / CONTROLES:");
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
      lines.push("");
      lines.push(`OBSERVACIÓN POST-CIERRE (${att.fechaPostCierre || ""}): ${att.observacionPostCierre}`);
    }

    return lines.join("\n").trim();
  }

  function hasAnyAntecedentes(ant) {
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

  /**
   * Detects explicit Plan / Conducta / Indicaciones blocks written inside
   * free-text anamnesis (e.g. "Plan/\n- ..." or "Conducta: ...") without
   * mutating the original verbatim anamnesis text.
   */
  function extractPlanFromText(text) {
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

  function extractAttentionPlan(att) {
    if (!att) return "";
    const blocks = [];
    for (const a of toArray(att.anamnesis)) {
      const extracted = extractPlanFromText(a.historia);
      if (extracted) blocks.push(extracted);
    }
    return blocks.join("\n\n").trim();
  }

  /**
   * Compact follow-up indicators for list cards so pending controls,
   * exams, or counter-referrals are visible at a glance.
   */
  function getFollowUpSignals(att) {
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

  const DOSAGE_UNIT_LOWER_RE =
    /\b(Comprimidos?|C[aá]psulas?|Gotas?|Pomos?|Tabletas?|Sobres?|Ampollas?|Frascos?|Inhalaci[oó]n(?:es)?|Puffs?|Aplicaci[oó]n(?:es)?|Supositorios?|Parches?|Cucharadas?|Mililitros?|Unidades?)\b/g;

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
   * Formats a Rayen prescription into one clean clinical line:
   * - Strips Rayen boilerplate ("de la Receta Nº ...", trailing "por N días/meses").
   * - When custom clinician observation exists, uses it as the dosing instruction
   *   and drops any redundant leading drug name before ":".
   * - When no observation exists, uses Rayen's dosing regimen with natural casing.
   */
  function formatSimplifiedPrescription(p) {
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
  function getCleanIndicationsAndControls(att) {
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
   * Formats a single clinical section as clean plain text for 1-click copy.
   */
  function buildSectionPlainText(att, sectionKey) {
    if (!att) return "";
    if (sectionKey === "plan") {
      return extractAttentionPlan(att);
    }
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
        .map((d) => {
          const label = getPrimaryDiagnosisLabel(d);
          return `- ${label}${d.esENO ? " (ENO)" : ""}`;
        })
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

  /**
   * Formats a concise longitudinal timeline of multiple encounters of a patient.
   */
  function buildTimelineTextSummary(attentions, maxItems = 5) {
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
            .map((d) => d.clasificacion || d.descripcion)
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

  function isOwnAttention(att, fnpId) {
    if (!att || !(Number(fnpId) > 0)) return false;
    return toArray(att.funcionarios).some((f) => Number(f.id) === Number(fnpId));
  }

  function sanitizeFilePart(str) {
    return stripAccents(str)
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 32);
  }

  /**
   * Lists all emitted printable/downloadable PDF documents for an encounter:
   * Recetas, Órdenes de Atención Interna, Interconsultas, and Exámenes/Pruebas.
   */
  function getEmittedDocuments(att) {
    if (!att) return [];
    const docs = [];
    const dateSlug = cleanText(att.fechaShort || "").replace(/-/g, "");
    const nameSlug = sanitizeFilePart(att.patientName || "paciente");

    for (const r of toArray(att.recetas)) {
      if (!(r.id > 0)) continue;
      const tags = [r.tipo || "Receta", r.estado, r.esExterna ? "Externa" : "", r.esHearts ? "HEARTS" : ""]
        .filter(Boolean)
        .join(" · ");
      const sub = r.fechaProximoDespacho ? `Próx. despacho: ${r.fechaProximoDespacho}` : "";
      docs.push({
        kind: "receta",
        code: "Rx",
        id: r.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        esExterna: Boolean(r.esExterna),
        label: tags || "Receta emitida",
        sublabel: sub,
        patientName: att.patientName,
        fileName: `Receta_${nameSlug}_${dateSlug || r.id}.pdf`,
      });
    }

    for (const o of toArray(att.ordenAtencionInterna)) {
      if (!(o.id > 0)) continue;
      const sub = [
        o.fechaSugerida ? `Sugerido: ${o.fechaSugerida}` : "",
        o.cuantosDiasMas ? `${o.cuantosDiasMas} días` : "",
        o.prioridadAlta ? "Prioridad alta" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      docs.push({
        kind: "orden",
        code: "OA",
        id: o.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        label: o.motivo ? `Orden atención: ${o.motivo}` : "Orden de atención",
        sublabel: sub,
        patientName: att.patientName,
        fileName: `OrdenAtencion_${nameSlug}_${dateSlug || o.id}.pdf`,
      });
    }

    for (const ic of toArray(att.especialidadesDerivadas)) {
      if (!(ic.id > 0)) continue;
      docs.push({
        kind: "interconsulta",
        code: "IC",
        id: ic.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        label: ic.descripcion ? `Interconsulta: ${ic.descripcion}` : "Interconsulta",
        sublabel: ic.tieneContrarreferencias ? "Con contrarreferencia" : "",
        patientName: att.patientName,
        fileName: `Interconsulta_${nameSlug}_${dateSlug || ic.id}.pdf`,
      });
    }

    for (const pd of toArray(att.pruebasDiagnosticas)) {
      if (!(pd.id > 0)) continue;
      docs.push({
        kind: "examen",
        subkind: "prueba",
        code: "Ex",
        id: pd.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        label: pd.descripcion || "Prueba diagnóstica",
        sublabel: pd.estado || "",
        patientName: att.patientName,
        fileName: `PruebaDiagnostica_${nameSlug}_${dateSlug || pd.id}.pdf`,
      });
    }

    for (const ex of toArray(att.examenesSolicitados)) {
      if (!(ex.id > 0)) continue;
      docs.push({
        kind: "examen",
        subkind: "ordenExamen",
        code: "Ex",
        id: ex.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        label: ex.text || "Orden de exámenes",
        sublabel: ex.extra || "",
        patientName: att.patientName,
        fileName: `OrdenExamen_${nameSlug}_${dateSlug || ex.id}.pdf`,
      });
    }

    for (const lab of toArray(att.ordenesLaboratorio)) {
      if (typeof lab !== "object" || !(lab.id > 0)) continue;
      docs.push({
        kind: "examen",
        subkind: "lab",
        code: "Lab",
        id: lab.id,
        attId: att.id,
        idCita: att.idCita,
        idUsuario: att.idUsuario || 0,
        reportName: lab.reportName || "OrdenDeExamenesReporte",
        label: lab.descripcion || "Orden de laboratorio",
        sublabel: "",
        patientName: att.patientName,
        fileName: `OrdenLab_${nameSlug}_${dateSlug || lab.id}.pdf`,
      });
    }

    return docs;
  }

  /**
   * Serializes Rayen ReportePDF parameters identically to Eloísa's W.t helper.
   */
  function serializeReportParams(params) {
    return Object.keys(params || {})
      .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
      .map((k) => `${k}=${encodeURIComponent(params[k])}`)
      .join(";");
  }

  /**
   * Builds the exact Rayen ReportePDF parameter map for each document kind.
   */
  function buildReportParams(doc, { nodeId, fnpId, idUsuario = 0 } = {}) {
    if (!doc) return null;
    if (doc.kind === "receta") {
      return {
        Nombre: "RecetaEmitida",
        IdNodo: nodeId,
        IdAtencion: Number(doc.attId) === Number(doc.id) ? 0 : Number(doc.attId || 0),
        IdReceta: Number(doc.id),
        IdFuncionarioPrestador: fnpId,
        EsExterna: doc.esExterna ? 1 : 2,
      };
    }
    if (doc.kind === "orden") {
      return {
        Nombre: "OrdenAtencionInterna",
        IdNodo: nodeId,
        IdOrdenAtencion: Number(doc.id),
      };
    }
    if (doc.kind === "interconsulta") {
      return {
        Nombre: "SolicitudInterconsulta",
        IdNodo: nodeId,
        IdNodoQueSolicitaInforme: nodeId,
        IdSolicitud: Number(doc.id),
      };
    }
    if (doc.kind === "examen") {
      if (doc.subkind === "prueba") {
        return {
          Nombre: "OrdenAtencionPruebaDiagnostica",
          IdNodo: nodeId,
          IdOrdenAtencionPruebaDiagnostica: Number(doc.id),
        };
      }
      if (doc.subkind === "lab") {
        return {
          Nombre: doc.reportName || "OrdenDeExamenesReporte",
          IdNodo: nodeId,
          IdFuncionarioPrestador: fnpId,
          IdOrdenAtencionLaboratorio: Number(doc.id),
        };
      }
      return {
        Nombre: "OrdenDeExamenesReporte",
        IdNodo: nodeId,
        IdUsuario: Number(idUsuario || doc.idUsuario || 0),
        IdOrdenExamen: Number(doc.id),
      };
    }
    if (doc.kind === "atencion") {
      return {
        Nombre: "ImpresionAtencion",
        IdAtencion: Number(doc.attId || doc.id),
      };
    }
    return null;
  }

  return {
    cleanText,
    stripAccents,
    normalizeRut,
    formatRut,
    isEmptyRayenDate,
    parseRayenDate,
    formatRayenDateParam,
    splitRayenDateRange,
    formatInputDate,
    parseInputDate,
    formatDisplayDate,
    formatDisplayTime,
    formatDisplayDateTime,
    formatRelativeDay,
    formatCompactDateTime,
    formatShortPatientName,
    formatCompactAge,
    calculateAgeText,
    stripDiagnosisStatus,
    getPrimaryDiagnosisLabel,
    normalizeAttention,
    mergeFullAttention,
    mergeAttentionDetail,
    filterAttentions,
    groupByPatient,
    buildPlainTextSummary,
    hasAnyAntecedentes,
    extractPlanFromText,
    extractAttentionPlan,
    getFollowUpSignals,
    formatSimplifiedPrescription,
    getCleanIndicationsAndControls,
    buildSectionPlainText,
    buildTimelineTextSummary,
    getEmittedDocuments,
    isOwnAttention,
    serializeReportParams,
    buildReportParams,
  };
});
