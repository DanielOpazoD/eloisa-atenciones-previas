import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../lib/clinical/index.js";

test("formatRut and normalizeRut handle Chilean RUTs cleanly", () => {
  assert.equal(C.formatRut("123456785"), "12.345.678-5");
  assert.equal(C.formatRut("22222222k"), "22.222.222-K");
  assert.equal(C.formatRut("22.222.222-k"), "22.222.222-K");
  assert.equal(C.normalizeRut("12.345.678-k"), "12345678K");
  assert.equal(C.formatRut(""), "");
});

test("Rayen date parsing and formatting", () => {
  assert.equal(C.isEmptyRayenDate("00010101 000000"), true);
  assert.equal(C.parseRayenDate("00010101 000000"), null);

  const d = C.parseRayenDate("20261117 171747");
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 10);
  assert.equal(d.getDate(), 17);
  assert.equal(d.getHours(), 17);
  assert.equal(d.getMinutes(), 17);

  assert.equal(C.formatDisplayDate("20261117 171747"), "17-11-2026");
  assert.equal(C.formatDisplayDateTime("20261117 171747"), "17-11-2026 17:17");
  assert.equal(
    C.formatRayenDateParam(new Date(2026, 11, 3), false),
    "20261203 000000"
  );
  assert.equal(
    C.formatRayenDateParam(new Date(2026, 11, 3), true),
    "20261203 235959"
  );
});

test("formatCompactDateTime distinguishes Hoy, Ayer, and earlier dates", () => {
  const now = new Date(2026, 11, 3, 15, 0, 0);
  assert.equal(C.formatCompactDateTime("20261203 111700", now), "Hoy 11:17");
  assert.equal(C.formatCompactDateTime("20261202 093000", now), "Ayer 09:30");
  assert.equal(C.formatCompactDateTime("20261117 171747", now), "17-11 17:17");
  assert.equal(C.formatCompactDateTime("20250510 081500", now), "10-05-25 08:15");
});

test("calculateAgeText computes accurate years and months", () => {
  assert.equal(C.calculateAgeText("19600510 000000", "20261117 171747"), "66 años");
  assert.equal(C.calculateAgeText("20260401 000000", "20261117 171747"), "7 meses");
  assert.equal(C.calculateAgeText("", "20261117 171747", 40071400), "40 años");
});

test("normalizeAttention maps full HistorialAtencion item accurately", () => {
  const raw = {
    Id: 900001,
    IdCita: 800001,
    IdNodo: 1001,
    Fecha: "20261117 171747",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Prueba Uno",
    FechaNacimiento: "19600510 000000",
    IdSexo: 1,
    TipoDeAtencion: "Medicina Interna CAE - Consulta Repetida",
    EstadoAtencion: 2,
    IdEstadoPacienteCita: 5,
    FuncionariosPrestadores: [
      { Id: 100001, NombreCompleto: "Profesional Prueba", NombreInstrumento: "Médico" },
    ],
    Anamnesis: [
      {
        Id: 1,
        MotivoConsulta: "Control patologías crónicas",
        HistoriaEnfermedadActual: "HTA compensada. Se mantiene esquema actual.",
      },
    ],
    Diagnosticos: [
      {
        Id: 10,
        DescripcionClasificacion: "Hipertensión esencial (primaria)",
        DescripcionDiagnostico: "HTA controlada",
        IdEstadoDiagnostico: 2,
        IdIncidencia: 2,
        EsAuge: true,
        EsENO: false,
      },
    ],
    Recetas: [
      {
        Id: 500,
        TipoReceta: "Crónica",
        EstadoReceta: "Activa",
        EsExterna: false,
        EsIniciativaHearts: true,
        FechaGeneracion: "20261117 171747",
        FechaProximoDespacho: "20261217 000000",
      },
    ],
    Prescripciones: [
      {
        Id: 501,
        IdReceta: 500,
        Descripcion: "Losartán 50 mg cada 12 horas",
        Observacion: "Tomar con agua",
        Suspendido: false,
      },
    ],
    OrdenAtencionInterna: [
      {
        Id: 700,
        IdUsuarioAps: 16599999,
        Motivo: "Control en 3 meses con exámenes",
        CuantosDiasMas: 90,
        FechaSugerida: "20270215 000000",
        PrioridadAlta: false,
        EsBorrado: false,
      },
      {
        Id: 701,
        IdUsuarioAps: 16599999,
        Motivo: "Borrada",
        EsBorrado: true,
      },
    ],
    EspecialidadesDerivadas: [
      { Id: 1, Descripcion: "Cardiología", TieneContrarreferencias: true },
    ],
    OrdenAtencionPruebaDiagnostica: [
      { Id: 2, Descripcion: "Ecocardiograma", Estado: "Solicitado" },
    ],
    Actividades: [{ Id: 3, Descripcion: "Consulta médica", Cantidad: 1 }],
  };

  const att = C.normalizeAttention(raw);
  assert.equal(att.id, 900001);
  assert.equal(att.idUsuario, 16599999);
  assert.equal(att.rutFormatted, "11.111.111-1");
  assert.equal(att.ageText, "66 años");
  assert.equal(att.sexLabel, "Hombre");
  assert.equal(att.flags.esAuge, true);
  assert.equal(att.anamnesis[0].motivo, "Control patologías crónicas");
  assert.equal(att.prescripciones[0].receta.tipo, "Crónica");
  assert.equal(att.prescripciones[0].receta.esHearts, true);
  assert.equal(att.ordenAtencionInterna.length, 1);
  assert.equal(att.especialidadesDerivadas[0].tieneContrarreferencias, true);
});

test("mergeAttentionDetail enriches clinical content without duplicates", () => {
  const base = C.normalizeAttention({
    Id: 900002,
    Fecha: "20261201 100000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Prueba Dos",
    Anamnesis: [{ MotivoConsulta: "Disnea", HistoriaEnfermedadActual: "Texto breve" }],
    Diagnosticos: [{ DescripcionClasificacion: "Asma", DescripcionDiagnostico: "Asma leve" }],
    Indicaciones: [],
    ExamenesSolicitados: [{ Descripcion: "Hemograma" }],
  });

  const detail = {
    Anamnesis: [
      {
        MotivoConsulta: "Disnea",
        HistoriaEnfermedad: "Texto completo de historia de enfermedad con detalle clínico.",
      },
    ],
    Indicaciones: [{ IndicacionesGenerales: "Control en 14 días, uso de inhalador SOS" }],
    ExamenesSolicitados: [{ Descripcion: "Hemograma" }, { Descripcion: "Radiografía de tórax" }],
    Alergias: [{ Fecha: "20200101 000000", Descripcion: "Penicilina", Observacion: "Rash" }],
    FormulariosRealizados: [
      {
        NombreFormulario: "Signos Vitales",
        FechaRegistro: "20261201 100500",
        Categoria: {
          SubCategorias: [
            {
              Nombre: "Antropometría",
              Campos: [
                { Etiqueta: "PA", Valor: "120/75", TipoDato: 1 },
                { Etiqueta: "Fecha control", Valor: "20261215 000000", TipoDato: 4 },
              ],
            },
          ],
        },
      },
    ],
  };

  const merged = C.mergeAttentionDetail(base, detail, 555123);
  assert.equal(merged.detailLoaded, true);
  assert.equal(merged.idUsuario, 555123);
  assert.equal(
    merged.anamnesis[0].historia,
    "Texto completo de historia de enfermedad con detalle clínico."
  );
  assert.equal(merged.indicaciones.length, 1);
  assert.equal(merged.examenesSolicitados.length, 2);
  assert.equal(merged.antecedentes.alergias.length, 1);
  assert.equal(merged.formulariosRealizados.length, 1);
  assert.equal(merged.formulariosRealizados[0].secciones[0].campos[1].valor, "15-12-2026");
});

test("filterAttentions and groupByPatient work with accents, RUTs, and summary generation", () => {
  const a1 = C.normalizeAttention({
    Id: 1,
    Fecha: "20261203 110000",
    RutPaciente: "123456785",
    NombreCompleto: "María José Pérez",
    Anamnesis: [{ MotivoConsulta: "Cefalea", HistoriaEnfermedadActual: "Migraña" }],
    Diagnosticos: [{ DescripcionClasificacion: "Migraña sin aura" }],
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Profesional Prueba" }],
  });
  const a2 = C.normalizeAttention({
    Id: 2,
    Fecha: "20261110 090000",
    RutPaciente: "123456785",
    NombreCompleto: "María José Pérez",
    Anamnesis: [],
    Diagnosticos: [{ DescripcionClasificacion: "Control" }],
    FuncionariosPrestadores: [{ Id: 999, NombreCompleto: "Otro Médico" }],
  });

  // Accent-insensitive search
  assert.equal(C.filterAttentions([a1, a2], "maria migrana").length, 1);
  // Formatted RUT search
  assert.equal(C.filterAttentions([a1, a2], "12.345.678-5").length, 2);
  // Only mine fnpId
  assert.equal(C.filterAttentions([a1, a2], "", { onlyMineFnpId: 100001 }).length, 1);

  const groups = C.groupByPatient([a2, a1]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].attentions.length, 2);
  assert.equal(groups[0].latestAttention.id, 1);
});

test("handles amended encounters, suspended prescriptions, and detail Prescripciones fallback", () => {
  const base = C.normalizeAttention({
    Id: 5001,
    Fecha: "20261202 091500",
    RutPaciente: "333333333",
    NombreCompleto: "Paciente Enmendado",
    Enmendacion: [
      {
        FuncionarioEnmendacion: "Dr. Test",
        FechaEnmendacion: "20261202 100000",
        MotivoEnmendacion: "Error de registro",
        JustificacionEnmendacion: "Corregido en nueva atención",
      },
    ],
    Prescripciones: [],
  });

  assert.equal(base.flags.enmendada, true);
  assert.equal(base.enmendaciones.length, 1);

  const merged = C.mergeAttentionDetail(base, {
    Prescripciones: [
      {
        Id: 1,
        Descripcion: "Metformina 850 mg",
        Observacion: "Suspendida por intolerancia",
        Suspendido: true,
      },
    ],
    ObservacionPostCierre: "Se avisa resultado de examen por teléfono.",
  });

  assert.equal(merged.prescripciones.length, 1);
  assert.equal(merged.prescripciones[0].suspendido, true);
  assert.equal(merged.observacionPostCierre, "Se avisa resultado de examen por teléfono.");
});

test("extractPlanFromText extracts Plan/ and Conducta: blocks cleanly", () => {
  const note1 =
    "Paciente en control de HTA.\nExámenes normales.\n\nPlan/\n- Mantener losartán 50 mg\n- Control en 3 meses";
  assert.equal(
    C.extractPlanFromText(note1),
    "- Mantener losartán 50 mg\n- Control en 3 meses"
  );

  const note2 = "Dolor torácico atípico.\nConducta: Solicitar ECG y troponinas.";
  assert.equal(C.extractPlanFromText(note2), "Solicitar ECG y troponinas.");

  const note3 = "Control sano sin novedades.";
  assert.equal(C.extractPlanFromText(note3), "");
});

test("buildSectionPlainText and buildTimelineTextSummary work accurately", () => {
  const att = C.normalizeAttention({
    Id: 7001,
    Fecha: "20261201 120000",
    RutPaciente: "444444444",
    NombreCompleto: "Paciente Longitudinal",
    TipoDeAtencion: "Medicina Interna",
    FuncionariosPrestadores: [{ Id: 100001, NombreCompleto: "Profesional Prueba" }],
    Anamnesis: [
      {
        MotivoConsulta: "Control crónico",
        HistoriaEnfermedadActual: "Evolución favorable.\nPlan/\n- Control en 60 días\n- Perfil lipídico",
      },
    ],
    Diagnosticos: [{ DescripcionClasificacion: "Dislipidemia", IdEstadoDiagnostico: 2 }],
    Prescripciones: [
      { Id: 1, Descripcion: "Atorvastatina 20 mg noche", Suspendido: false },
      { Id: 2, Descripcion: "Fármaco antiguo", Suspendido: true },
    ],
    OrdenAtencionInterna: [{ Id: 1, Motivo: "Control", CuantosDiasMas: 60, EsBorrado: false }],
    EspecialidadesDerivadas: [{ Id: 1, Descripcion: "Cardiología", TieneContrarreferencias: true }],
    ExamenesSolicitados: [{ Descripcion: "Perfil lipídico" }],
  });

  // Active prescriptions exclude suspended items
  const rxText = C.buildSectionPlainText(att, "prescripciones");
  assert.ok(rxText.includes("Atorvastatina 20 mg noche"));
  assert.ok(!rxText.includes("Fármaco antiguo"));

  const planText = C.buildSectionPlainText(att, "plan");
  assert.ok(planText.includes("Control en 60 días"));

  const timeline = C.buildTimelineTextSummary([att], 5);
  assert.ok(timeline.includes("CRONOLOGÍA CLÍNICA (1 últimas atenciones)"));
  assert.ok(timeline.includes("Dislipidemia"));
  assert.ok(timeline.includes("Atorvastatina 20 mg noche"));
});

test("diagnoses are simplified without Confirmada/Sospecha or duplication", () => {
  const base = C.normalizeAttention({
    Id: 8001,
    Fecha: "20261203 100000",
    RutPaciente: "555555555",
    NombreCompleto: "Paciente Dx",
    Diagnosticos: [
      {
        Id: 1,
        DescripcionClasificacion: "Diabetes mellitus no insulinodependiente- (Confirmada)",
        DescripcionDiagnostico: "Diabetes mellitus tipo 2",
        IdEstadoDiagnostico: 2,
        IdIncidencia: 2,
        EsAuge: true,
      },
      {
        Id: 2,
        DescripcionClasificacion: "Hipertensión esencial (primaria)- (Sospecha)",
        DescripcionDiagnostico: "",
        IdEstadoDiagnostico: 1,
      },
      {
        Id: 3,
        DescripcionClasificacion: "Diabetes mellitus, no especificada- (Confirmada) (AUGE)",
        DescripcionDiagnostico: "",
        IdEstadoDiagnostico: 2,
        EsAuge: true,
      },
    ],
  });

  assert.equal(base.diagnosticos.length, 3);
  assert.equal(C.getPrimaryDiagnosisLabel(base.diagnosticos[0]), "Diabetes mellitus tipo 2");
  assert.equal(
    C.getPrimaryDiagnosisLabel(base.diagnosticos[1]),
    "Hipertensión esencial (primaria)"
  );
  assert.equal(
    C.getPrimaryDiagnosisLabel(base.diagnosticos[2]),
    "Diabetes mellitus, no especificada"
  );

  // Merging detail with Rayen's repeated DiagnosticoEstado must not duplicate or re-add status
  const merged = C.mergeAttentionDetail(base, {
    Diagnosticos: [
      {
        DiagnosticoEstado: "Diabetes mellitus no insulinodependiente (Confirmada)",
        Diagnostico: "Diabetes mellitus tipo 2",
        Incidencia: "Repetida",
      },
    ],
  });
  assert.equal(merged.diagnosticos.length, 3);
  const dxCopy = C.buildSectionPlainText(merged, "diagnosticos");
  assert.ok(dxCopy.includes("Diabetes mellitus tipo 2"));
  assert.ok(!dxCopy.includes("GES"));
  assert.ok(!dxCopy.includes("Confirmada"));
  assert.ok(!dxCopy.includes("Sospecha"));
  assert.ok(!dxCopy.includes("Repetida"));

  assert.equal(C.isOwnAttention({ funcionarios: [{ id: 100001 }] }, 100001), true);
  assert.equal(C.isOwnAttention({ funcionarios: [{ id: 200002 }] }, 100001), false);
});

test("flags.abierta detects open/unclosed encounters and excludes closed or no-show", () => {
  const openAtt = C.normalizeAttention({
    Id: 1,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Abierta",
    EstadoAtencion: 1,
    IdEstadoPacienteCita: 4,
  });
  const closedAtt = C.normalizeAttention({
    Id: 2,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Cerrada",
    EstadoAtencion: 2,
    IdEstadoPacienteCita: 5,
  });
  const noShowAtt = C.normalizeAttention({
    Id: 3,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Inasistente",
    EstadoAtencion: 4,
    IdEstadoPacienteCita: 11,
  });

  assert.equal(openAtt.flags.abierta, true);
  assert.equal(closedAtt.flags.abierta, false);
  assert.equal(noShowAtt.flags.abierta, false);
});

test("getEmittedDocuments and buildReportParams build exact Eloisa ReportePDF contracts", () => {
  const att = C.normalizeAttention({
    Id: 9901,
    IdCita: 8801,
    Fecha: "20261201 143000",
    RutPaciente: "666666666",
    NombreCompleto: "Paciente Docs",
    Recetas: [
      { Id: 301, TipoReceta: "Crónica", EstadoReceta: "Activa", EsExterna: false },
    ],
    OrdenAtencionInterna: [
      { Id: 401, IdUsuarioAps: 7777, Motivo: "Control 3m", FechaSugerida: "20270301 000000", EsBorrado: false },
    ],
    EspecialidadesDerivadas: [
      { Id: 501, Descripcion: "Cardiología", TieneContrarreferencias: true },
    ],
    OrdenAtencionPruebaDiagnostica: [
      { Id: 601, Descripcion: "Holter PA", Estado: "Solicitado" },
    ],
  });

  const docs = C.getEmittedDocuments(att);
  assert.deepEqual(
    docs.map((d) => d.kind),
    ["receta", "orden", "interconsulta", "examen"]
  );

  const ctx = { nodeId: 5576, fnpId: 12345, idUsuario: 7777 };

  const rxParams = C.buildReportParams(docs[0], ctx);
  assert.deepEqual(rxParams, {
    Nombre: "RecetaEmitida",
    IdNodo: 5576,
    IdAtencion: 9901,
    IdReceta: 301,
    IdFuncionarioPrestador: 12345,
    EsExterna: 2,
  });

  const oaParams = C.buildReportParams(docs[1], ctx);
  assert.deepEqual(oaParams, {
    Nombre: "OrdenAtencionInterna",
    IdNodo: 5576,
    IdOrdenAtencion: 401,
  });

  const icParams = C.buildReportParams(docs[2], ctx);
  assert.deepEqual(icParams, {
    Nombre: "SolicitudInterconsulta",
    IdNodo: 5576,
    IdNodoQueSolicitaInforme: 5576,
    IdSolicitud: 501,
  });

  const exParams = C.buildReportParams(docs[3], ctx);
  assert.deepEqual(exParams, {
    Nombre: "OrdenAtencionPruebaDiagnostica",
    IdNodo: 5576,
    IdOrdenAtencionPruebaDiagnostica: 601,
  });

  assert.equal(
    C.serializeReportParams(oaParams),
    "Nombre=OrdenAtencionInterna;IdNodo=5576;IdOrdenAtencion=401"
  );
});

test("formatShortPatientName keeps 1 surname and handles compound surnames safely", () => {
  assert.equal(C.formatShortPatientName("Paciente"), "Paciente");
  assert.equal(C.formatShortPatientName("Juan Pérez"), "Juan Pérez");
  assert.equal(C.formatShortPatientName("Juan Pérez González"), "Juan Pérez");
  assert.equal(C.formatShortPatientName("María José Pérez González"), "María José Pérez");
  assert.equal(C.formatShortPatientName("Juan Pérez De La Cruz"), "Juan Pérez");
  assert.equal(C.formatShortPatientName("María José Rojas Del Río"), "María José Rojas");
  assert.equal(C.formatShortPatientName("Ana López San Martín"), "Ana López");
  assert.equal(C.formatShortPatientName("Juan De La Cruz"), "Juan De La Cruz");
  assert.equal(
    C.formatShortPatientName("Ana María De La Fuente Rojas"),
    "Ana María De La Fuente"
  );
  // Empty-surname registry placeholders ("No Refiere", "Sin Apellido", "S/A") must never mask the real paternal surname
  assert.equal(C.formatShortPatientName("Juan Segundo Morales No Refiere"), "Juan Segundo Morales");
  assert.equal(C.formatShortPatientName("Juan Morales No Refiere"), "Juan Morales");
  assert.equal(C.formatShortPatientName("Ana María De La Cruz No Refiere"), "Ana María De La Cruz");
  assert.equal(C.formatShortPatientName("Pedro Soto S/A"), "Pedro Soto");
  assert.equal(C.formatShortPatientName("Juan No Refiere Morales"), "Juan Morales");
  assert.equal(C.formatShortPatientName(""), "");
});

test("formatCompactAge compacts Spanish age labels cleanly", () => {
  assert.equal(C.formatCompactAge("53 años"), "53a");
  assert.equal(C.formatCompactAge("1 año"), "1a");
  assert.equal(C.formatCompactAge("1 año 4 m"), "1a 4m");
  assert.equal(C.formatCompactAge("7 meses"), "7m");
  assert.equal(C.formatCompactAge("12 días"), "12d");
  assert.equal(C.formatCompactAge(""), "");
});

test("mergeFullAttention hydrates missing Recetas/Prescripciones while preserving Detail fields", () => {
  // Simulates bulk HistorialAtencion (without IdUsuario): diagnoses + anamnesis present, Recetas/Prescripciones omitted
  const bulk = C.normalizeAttention({
    Id: 910001,
    IdCita: 810001,
    Fecha: "20261203 144300",
    RutPaciente: "123456785",
    NombreCompleto: "Ana Sofía López Martínez",
    Diagnosticos: [{ DescripcionClasificacion: "Hipertensión esencial", DescripcionDiagnostico: "Hipertensión arterial" }],
    Anamnesis: [{ MotivoConsulta: "Receta fármacos crónicos", HistoriaEnfermedadActual: "Receta fármacos crónicos" }],
    Recetas: [],
    Prescripciones: [],
    OrdenAtencionInterna: [],
    EspecialidadesDerivadas: [],
  });
  assert.equal(bulk.docsHydrated, false);
  assert.equal(C.getEmittedDocuments(bulk).length, 0);

  // First merge HistorialAtencionDetalle (contains forms & ID-less referral)
  const withDetail = C.mergeAttentionDetail(
    bulk,
    {
      Indicaciones: [{ IndicacionesGenerales: "Control presión arterial domiciliaria" }],
      DerivacionesSolicitadas: [{ Solicitud: "Cardiología" }],
      FormulariosRealizados: [
        {
          NombreFormulario: "Signos Vitales",
          Categoria: { SubCategorias: [{ Nombre: "PA", Campos: [{ Etiqueta: "PA", Valor: "128/78" }] }] },
        },
      ],
    },
    998877
  );
  assert.equal(withDetail.detailLoaded, true);
  assert.equal(withDetail.formulariosRealizados.length, 1);

  // Now merge per-patient HistorialAtencion (fetched WITH IdUsuario)
  const hydrated = C.mergeFullAttention(
    withDetail,
    {
      Id: 910001,
      IdCita: 810001,
      Fecha: "20261203 144300",
      RutPaciente: "123456785",
      NombreCompleto: "Ana Sofía López Martínez",
      Recetas: [
        {
          Id: 500001,
          TipoReceta: "Crónica",
          EstadoReceta: "Pendiente",
          EsExterna: false,
          FechaProximoDespacho: "20270102 000000",
        },
      ],
      Prescripciones: [
        {
          Id: 1,
          IdReceta: 500001,
          Descripcion: "Enalapril 10 mg Comprimidos",
          Suspendido: false,
        },
        {
          Id: 2,
          IdReceta: 500001,
          Descripcion: "Omeprazol 20 mg Capsulas",
          Suspendido: false,
        },
      ],
      OrdenAtencionInterna: [
        { Id: 4100, Motivo: "Control crónico", CuantosDiasMas: 90, EsBorrado: false },
      ],
      EspecialidadesDerivadas: [
        { Id: 5200, Descripcion: "Cardiología", TieneContrarreferencias: false },
      ],
    },
    998877
  );

  assert.equal(hydrated.docsHydrated, true);
  assert.equal(hydrated.detailLoaded, true);
  assert.equal(hydrated.formulariosRealizados.length, 1);
  assert.equal(hydrated.indicaciones.length, 1);
  assert.equal(hydrated.recetas.length, 1);
  assert.equal(hydrated.prescripciones.length, 2);
  assert.equal(hydrated.prescripciones[0].receta.tipo, "Crónica");
  assert.equal(hydrated.ordenAtencionInterna.length, 1);
  // Real IdSolicitud from fullAttention wins over ID-less detail row without duplicating
  assert.equal(hydrated.especialidadesDerivadas.length, 1);
  assert.equal(hydrated.especialidadesDerivadas[0].id, 5200);

  const docs = C.getEmittedDocuments(hydrated);
  assert.deepEqual(
    docs.map((d) => d.kind),
    ["receta", "orden", "interconsulta"]
  );
  // Drug names are now searchable in searchIndex
  assert.equal(C.filterAttentions([hydrated], "enalapril").length, 1);
});

test("normalizeAttention synthesizes Receta from Prescripciones.IdReceta when Recetas header is absent", () => {
  const att = C.normalizeAttention({
    Id: 910002,
    Fecha: "20261203 150000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Sin Cabecera Receta",
    Recetas: [],
    Prescripciones: [
      { Id: 11, IdReceta: 777111, Descripcion: "Paracetamol 500 mg", EsExterna: true },
    ],
  });
  assert.equal(att.recetas.length, 1);
  assert.equal(att.recetas[0].id, 777111);
  assert.equal(att.recetas[0].esExterna, true);
  assert.equal(C.getEmittedDocuments(att).length, 1);
  assert.equal(C.getEmittedDocuments(att)[0].kind, "receta");
});

test("splitRayenDateRange chunks ranges > 90 days contiguously without gaps or overlap", () => {
  // <= 90 days stays single chunk
  const shortChunks = C.splitRayenDateRange("20261101 000000", "20261203 235959", 90);
  assert.equal(shortChunks.length, 1);
  assert.equal(shortChunks[0].fromDate, "20261101 000000");
  assert.equal(shortChunks[0].toDate, "20261203 235959");

  // 181 days (6 months) splits into 3 contiguous chunks <= 90 days newest-first
  const sixMonth = C.splitRayenDateRange("20260606 000000", "20261203 235959", 90);
  assert.equal(sixMonth.length, 3);
  assert.equal(sixMonth[0].toDate, "20261203 235959");
  assert.equal(sixMonth[sixMonth.length - 1].fromDate, "20260606 000000");
  for (let i = 0; i < sixMonth.length; i += 1) {
    const f = C.parseRayenDate(sixMonth[i].fromDate);
    const t = C.parseRayenDate(sixMonth[i].toDate);
    const days = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - f) / 86400000) + 1;
    assert.ok(days >= 1 && days <= 90, `Chunk ${i} span ${days} out of bounds`);
    if (i > 0) {
      const prevFrom = C.parseRayenDate(sixMonth[i - 1].fromDate);
      const currToDay = new Date(t.getFullYear(), t.getMonth(), t.getDate());
      assert.equal(Math.round((prevFrom - currToDay) / 86400000), 1);
    }
  }
});

test("formatSimplifiedPrescription produces crisp single-line regimens without Rayen boilerplate", () => {
  assert.equal(
    C.formatSimplifiedPrescription({
      descripcion:
        "Levotiroxina Sodico 100 mcg Comprimidos : 9 Comprimidos cada 7 días por 12 meses de la Receta Nº 500101",
      observacion:
        "Levotiroxina 100 mcg: 2 comprimidos Lunes y Jueves, resto de los dias 1 comprimido = 9 comprimidos a la semana (900 mcg).",
    }),
    "Levotiroxina Sodico 100 mcg Comprimidos: 2 comprimidos Lunes y Jueves, resto de los dias 1 comprimido = 9 comprimidos a la semana (900 mcg)."
  );

  assert.equal(
    C.formatSimplifiedPrescription({
      descripcion:
        "Metotrexato 2,5 mg Comprimidos : 6 Comprimidos cada 7 días por 30 días de la Receta Nº 500102",
      observacion: "3 comprimidos AM y 3 comprimidos PM 1 vez a la semana por 30 dias.",
    }),
    "Metotrexato 2,5 mg Comprimidos: 3 comprimidos AM y 3 comprimidos PM 1 vez a la semana"
  );

  assert.equal(
    C.formatSimplifiedPrescription({
      descripcion:
        "Calcio Carbonato 500 mg/Vitamina D 400 U.I, Comprimidos: 1 Comprimido cada 12 horas por 30 días de la Receta Nº 500102",
      observacion: "",
    }),
    "Calcio Carbonato 500 mg/Vitamina D 400 U.I, Comprimidos: 1 comprimido cada 12 horas"
  );

  assert.equal(
    C.formatSimplifiedPrescription({
      descripcion:
        "Clobetasol Propionato 0,05% Crema Topica , Pomo 25 gramos: 1 Pomo cada 30 días por 12 meses de la Receta Nº 500101",
      observacion: "1 aplicación cada 12 horas en manos/dedos SOS x 3-5 dias",
    }),
    "Clobetasol Propionato 0,05% Crema Topica, Pomo 25 gramos: 1 aplicación cada 12 horas en manos/dedos SOS x 3-5 dias"
  );

  assert.equal(
    C.formatSimplifiedPrescription({
      descripcion:
        "Acido Folico 5 mg Comprimidos: 1 Comprimido cada 7 días por 30 días de la Receta Nº 500102",
      observacion: "Acido fólico 5mg: 1 comprimido 1 vez a la semana dia después de metotrexato",
    }),
    "Acido Folico 5 mg Comprimidos: 1 comprimido 1 vez a la semana dia después de metotrexato"
  );
});

test("getCleanIndicationsAndControls eliminates triple-repeated internal control orders", () => {
  const att = C.normalizeAttention({
    Id: 920001,
    Fecha: "20261020 120000",
    RutPaciente: "444444444",
    NombreCompleto: "Paciente Controles",
    OrdenAtencionInterna: [
      {
        Id: 4001,
        IdAtencion: 920001,
        Motivo: "Control en Diciembre con examenes de sangre (tomar 1-2 dias antes)",
        CuantosDiasMas: 45,
        FechaSugerida: "20261204 000000",
        EsBorrado: false,
      },
      // Mismatched IdAtencion from another encounter must be ignored
      {
        Id: 4002,
        IdAtencion: 888888,
        Motivo: "Orden de otro episodio",
        CuantosDiasMas: 30,
        EsBorrado: false,
      },
    ],
    Indicaciones: [
      { IndicacionesGenerales: "Control en Diciembre con examenes de sangre (tomar 1-2 dias antes)" },
      { IndicacionesGenerales: "Régimen hiposódico estricto y registro PA domiciliaria" },
    ],
    OrdenesAtencion: [
      {
        Descripcion:
          "Próximo control en 45 Dias, fecha sugerida 04-12-2026, con : Médico, motivo : Control en Diciembre con examenes de sangre (tomar 1-2 dias antes)",
      },
    ],
  });

  assert.equal(att.ordenAtencionInterna.length, 1);
  const clean = C.getCleanIndicationsAndControls(att);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].kind, "control");
  assert.equal(clean[0].main, "Control en Diciembre con examenes de sangre (tomar 1-2 dias antes)");
  assert.equal(clean[0].sub, "Control en 45 días · Sugerido: 04-12-2026");
  assert.equal(clean[1].kind, "indicacion");
  assert.equal(clean[1].main, "Régimen hiposódico estricto y registro PA domiciliaria");
});

test("sanitizeRecetaEstado strips Pendiente and Por Despachar everywhere while keeping Caducada/Despachada", () => {
  assert.equal(C.sanitizeRecetaEstado("Pendiente"), "");
  assert.equal(C.sanitizeRecetaEstado("  pendiente "), "");
  assert.equal(C.sanitizeRecetaEstado("Por Despachar"), "");
  assert.equal(C.sanitizeRecetaEstado("POR DESPACHAR"), "");
  assert.equal(C.sanitizeRecetaEstado("Caducada"), "Caducada");
  assert.equal(C.sanitizeRecetaEstado("Despachada"), "Despachada");

  const att = C.normalizeAttention({
    Id: 930001,
    Fecha: "20261203 100000",
    RutPaciente: "555555555",
    NombreCompleto: "Paciente Receta Limpia",
    Recetas: [
      { Id: 7001, TipoReceta: "Crónica", EstadoReceta: "Pendiente" },
      { Id: 7002, TipoReceta: "Morbilidad", EstadoReceta: "Por Despachar" },
      { Id: 7003, TipoReceta: "Crónica", EstadoReceta: "Caducada" },
    ],
    Prescripciones: [
      { Id: 1, IdReceta: 7001, Descripcion: "Enalapril 10 mg: 1 comp c/12h" },
      { Id: 2, IdReceta: 7002, Descripcion: "Paracetamol 500 mg: 1 comp c/8h" },
      { Id: 3, IdReceta: 7003, Descripcion: "Prednisona 5 mg: 1 comp c/24h" },
    ],
    OrdenAtencionPruebaDiagnostica: [
      { Id: 8001, Descripcion: "Ecografía abdominal", Estado: "Por Despachar" },
    ],
  });

  assert.equal(att.recetas[0].estado, "");
  assert.equal(att.recetas[1].estado, "");
  assert.equal(att.recetas[2].estado, "Caducada");
  assert.equal(att.prescripciones[0].receta.estado, "");
  assert.equal(att.prescripciones[1].receta.estado, "");
  assert.equal(att.prescripciones[2].receta.estado, "Caducada");
  assert.equal(att.pruebasDiagnosticas[0].estado, "");

  const docs = C.getEmittedDocuments(att);
  const rxLabels = docs.filter((d) => d.kind === "receta").map((d) => d.label);
  assert.deepEqual(rxLabels, ["Crónica", "Morbilidad", "Crónica · Caducada"]);
  assert.equal(docs.some((d) => /pendiente|por despachar/i.test(`${d.label} ${d.sublabel}`)), false);
});

test("clinical facets and filters support telemedicine specialties and emitted interconsultas", () => {
  const aReuma = C.normalizeAttention({
    Id: 1001,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Uno",
    TipoDeAtencion: "TLM Reumatología",
    EspecialidadesDerivadas: [{ Id: 501, Descripcion: "Reumatología" }],
  });
  const aPreReuma = C.normalizeAttention({
    Id: 1002,
    Fecha: "20261202 100000",
    RutPaciente: "222222222",
    NombreCompleto: "Paciente Dos",
    TipoDeAtencion: "Pre-TLM Reumatología Adulto - Consulta Nueva",
    EspecialidadesDerivadas: [{ Id: 502, Descripcion: "Telereumatología" }],
  });
  const aGastro = C.normalizeAttention({
    Id: 1003,
    Fecha: "20261201 100000",
    RutPaciente: "333333333",
    NombreCompleto: "Paciente Tres",
    TipoDeAtencion: "TLM Gastroenterología Adulto",
    EspecialidadesDerivadas: [{ Id: 503, Descripcion: "Gastroenterología Adulto" }],
  });
  const aNefro = C.normalizeAttention({
    Id: 1004,
    Fecha: "20261130 100000",
    RutPaciente: "444444444",
    NombreCompleto: "Paciente Cuatro",
    TipoDeAtencion: "Pre-TLM Nefrología",
    EspecialidadesDerivadas: [],
  });
  const aMedInt = C.normalizeAttention({
    Id: 1005,
    Fecha: "20261129 100000",
    RutPaciente: "555555555",
    NombreCompleto: "Paciente Cinco",
    TipoDeAtencion: "Medicina Interna CAE - Consulta Repetida",
    EspecialidadesDerivadas: [],
  });

  const all = [aReuma, aPreReuma, aGastro, aNefro, aMedInt];
  const facets = C.getFilterFacets(all);

  assert.equal(facets.tlmTotal, 4);
  assert.equal(facets.icTotal, 3);
  assert.deepEqual(
    facets.teleSpecialties.map((s) => `${s.label}:${s.count}`),
    ["Telereumatología:2", "Telegastroenterología:1", "Telenefrología:1"]
  );

  // Telemedicina all vs grouped specialty vs exact type
  assert.equal(C.filterAttentions(all, "", { attentionTypeFilter: "__TLM_ALL__" }).length, 4);
  assert.equal(C.filterAttentions(all, "", { attentionTypeFilter: "tlm:reumatologia" }).length, 2);
  assert.equal(C.filterAttentions(all, "", { attentionTypeFilter: "tlm:gastroenterologia" }).length, 1);
  assert.equal(C.filterAttentions(all, "", { attentionTypeFilter: "tlm:nefrologia" }).length, 1);
  assert.equal(
    C.filterAttentions(all, "", {
      attentionTypeFilter: "type:medicina interna cae - consulta repetida",
    }).length,
    1
  );

  // IC filters: any IC vs specific IC specialty + text search
  assert.equal(C.filterAttentions(all, "", { icFilter: "__ANY__" }).length, 3);
  assert.equal(C.filterAttentions(all, "", { icFilter: "ic:reumatologia" }).length, 1);
  assert.equal(C.filterAttentions(all, "", { icFilter: "ic:telereumatologia" }).length, 1);
  assert.equal(C.filterAttentions(all, "", { icFilter: "ic:gastroenterologia adulto" }).length, 1);
  assert.equal(C.filterAttentions(all, "telereumatologia").length, 1);

  // Phone-call encounter names must NOT be misclassified as telemedicine
  assert.equal(C.extractTeleSpecialty("CONTACTO TELEFONICO"), null);
  assert.equal(C.extractTeleSpecialty("rescate telefonico Inmunizacion"), null);
});

test("isMedicalAttention distinguishes physician encounters from nursing/allied-health encounters", () => {
  const medByInstrument = C.normalizeAttention({
    Id: 2001,
    Fecha: "20261203 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Test",
    TipoDeAtencion: "Medicina Interna CAE - Consulta Repetida",
    FuncionariosPrestadores: [{ Id: 10, NombreCompleto: "Dr. Prueba", IdInstrumento: 7, Instrumento: "Médico" }],
  });
  const enfByInstrument = C.normalizeAttention({
    Id: 2002,
    Fecha: "20261202 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Test",
    TipoDeAtencion: "CRONICO PSCV ENF",
    FuncionariosPrestadores: [{ Id: 20, NombreCompleto: "Enf. Prueba", IdInstrumento: 3, Instrumento: "Enfermero(a)" }],
  });
  const tensByInstrument = C.normalizeAttention({
    Id: 2003,
    Fecha: "20261201 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Test",
    TipoDeAtencion: "Control signos",
    FuncionariosPrestadores: [{ Id: 30, NombreCompleto: "TENS Prueba", Instrumento: "Técnico Paramédico" }],
  });
  const tlmFallback = C.normalizeAttention({
    Id: 2004,
    Fecha: "20261130 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Test",
    TipoDeAtencion: "TLM Reumatología",
    FuncionariosPrestadores: [{ Id: 10, NombreCompleto: "Dr. Prueba" }],
  });
  const dentalFallback = C.normalizeAttention({
    Id: 2005,
    Fecha: "20261129 100000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Test",
    EsOdontologica: true,
    TipoDeAtencion: "Control odontológico",
    FuncionariosPrestadores: [{ Id: 40, NombreCompleto: "Odont. Prueba" }],
  });

  assert.equal(C.isMedicalAttention(medByInstrument), true);
  assert.equal(C.isMedicalAttention(enfByInstrument), false);
  assert.equal(C.isMedicalAttention(tensByInstrument), false);
  assert.equal(C.isMedicalAttention(tlmFallback), true);
  assert.equal(C.isMedicalAttention(dentalFallback), false);
});

test("formatCompactPrescription and Copiar activos produce ultra-brief inline clinical lists", () => {
  const att = C.normalizeAttention({
    Id: 3001,
    Fecha: "20261204 090000",
    RutPaciente: "111111111",
    NombreCompleto: "Paciente Polifarmacia",
    Recetas: [{ Id: 9001, TipoReceta: "Crónica", EstadoReceta: "Pendiente" }],
    Prescripciones: [
      {
        Id: 1,
        IdReceta: 9001,
        Descripcion: "Espironolactona 25 mg Comprimidos: 1.5 Comprimidos cada 24 horas por 30 días de la Receta Nº 9001",
      },
      {
        Id: 2,
        IdReceta: 9001,
        Descripcion: "Omeprazol 20 mg Capsulas con Granulos con recubrimiento enterico: 1 Cápsula cada 24 horas por 30 días de la Receta Nº 9001",
      },
      {
        Id: 3,
        IdReceta: 9001,
        Descripcion: "Celecoxib 200 mg Capsulas: 1 Comprimido SOS.",
      },
      {
        Id: 4,
        IdReceta: 9001,
        Descripcion: "Citalopram 20 mg Comprimidos: 1 Comprimido cada 24 horas",
      },
      {
        Id: 5,
        IdReceta: 9001,
        Descripcion:
          "Tramadol Clorhidrato 100 mg/1 ml Solución para gotas Orales,frasco 20 ml (1 ml= 20 gotas=100 mg): 15 Gotas cada 12 horas",
      },
      {
        Id: 6,
        IdReceta: 9001,
        Descripcion: "Paracetamol 500 mg Comprimidos: 2 Comprimidos cada 12 horas",
      },
      {
        Id: 7,
        IdReceta: 9001,
        Descripcion: "Atorvastatina Calcica 20 mg Comprimidos: 1 Comprimido cada 24 horas",
      },
      {
        Id: 8,
        IdReceta: 9001,
        Descripcion: "Zopiclona 7,5 mg Comprimidos: 1 Comprimido cada 24 horas",
      },
      {
        Id: 9,
        IdReceta: 9001,
        Descripcion: "Enalapril 10 mg Comprimidos: 1 Comprimido cada 12 horas",
        Suspendido: true,
      },
    ],
  });

  const copied = C.buildSectionPlainText(att, "prescripciones");
  assert.equal(
    copied,
    [
      "Espironolactona 25 mg: 1.5 comp/d",
      "Omeprazol 20 mg: 1 cap/d",
      "Celecoxib 200 mg: 1 comp SOS",
      "Citalopram 20 mg: 1 comp/d",
      "Tramadol Clorhidrato 100 mg/1 ml: 15 gt c12h",
      "Paracetamol 500 mg: 2 comp c12h",
      "Atorvastatina Calcica 20 mg: 1 comp/d",
      "Zopiclona 7,5 mg: 1 comp/d",
    ].join(", ")
  );

  // Leading form words must never be stripped into an empty drug name
  assert.equal(C.compactDrugName("Solución fisiológica 0,9%"), "Solución fisiológica 0,9%");
  assert.equal(
    C.formatCompactPrescription({
      descripcion: "Salbutamol 100 mcg/dosis Aerosol para Inhalación, Frasco 200 dosis: 2 Inhalaciones cada 6 horas",
      observacion: "",
    }),
    "Salbutamol 100 mcg/dosis: 2 puff c6h"
  );
  assert.equal(
    C.formatCompactPrescription({
      descripcion: "Acido Folico 5 mg Comprimidos: 1 Comprimido cada 7 días",
      observacion: "",
    }),
    "Acido Folico 5 mg: 1 comp/sem"
  );
});

test("getEmittedDocuments replaces Próx. despacho with emission date and prescription duration for single and multiple recipes", () => {
  const att = C.normalizeAttention({
    Id: 4001,
    IdCita: 4101,
    Fecha: "20261204 191530",
    RutPaciente: "123456785",
    NombreCompleto: "Paciente Sintetico Recetas",
    Recetas: [
      {
        Id: 9001,
        IdAtencion: 4001,
        TipoReceta: "Crónica ",
        EstadoReceta: "Por Despachar",
        FechaGeneracion: "20261204 191530",
        FechaProximoDespacho: "20270103 000000",
        EsExterna: false,
      },
      {
        Id: 9002,
        IdAtencion: 4001,
        TipoReceta: "Morbilidad",
        EstadoReceta: "Por Despachar",
        FechaGeneracion: "20261204 191505",
        FechaProximoDespacho: "20261205 000000",
        EsExterna: true,
      },
      {
        Id: 9003,
        IdAtencion: 4001,
        TipoReceta: "Otras Crónicas",
        EstadoReceta: "Pendiente",
        FechaGeneracion: "",
        FechaProximoDespacho: "20270110 000000",
        EsExterna: false,
      },
    ],
    Prescripciones: [
      { Id: 1, IdReceta: 9001, Descripcion: "Losartan 50 mg: 1 comp cada 24 horas por 12 meses" },
      { Id: 2, IdReceta: 9001, Descripcion: "Metformina 850 mg: 1 comp cada 12 horas por 12 meses" },
      { Id: 3, IdReceta: 9002, Descripcion: "Paracetamol 500 mg: 1 comp cada 8 horas por 3 Dias" },
      { Id: 4, IdReceta: 9002, Descripcion: "Amoxicilina 500 mg: 1 cap cada 8 horas por 5 Dias" },
      { Id: 5, IdReceta: 9003, Descripcion: "Atorvastatina 20 mg: 1 comp/d", Duracion: 6, TipoUnidadDuracion: 6 },
    ],
  });

  const rxDocs = C.getEmittedDocuments(att).filter((d) => d.kind === "receta");
  assert.equal(rxDocs.length, 3);

  // Never show Próx. despacho on emitted recipe sublabel
  for (const d of rxDocs) {
    assert.equal(/despacho/i.test(d.sublabel), false, `Unexpected Próx. despacho in: ${d.sublabel}`);
  }

  assert.equal(rxDocs[0].label, "Crónica");
  assert.equal(rxDocs[0].sublabel, "Emitida: 04-12-2026 · Duración: 12 meses");

  assert.equal(rxDocs[1].label, "Morbilidad · Externa");
  assert.equal(rxDocs[1].sublabel, "Emitida: 04-12-2026 · Duración: 3–5 días");

  // Falls back to att.fechaShort when FechaGeneracion is absent and reads structured Duracion/TipoUnidadDuracion
  assert.equal(rxDocs[2].sublabel, "Emitida: 04-12-2026 · Duración: 6 meses");
});
