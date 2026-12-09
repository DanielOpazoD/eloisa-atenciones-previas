// @ts-check
/**
 * Pure clinical domain & Rayen wire contract builders for:
 *  - Internal Lab Orders (`Laboratorio/GrupoExamenLaboratorio`, `Laboratorio/PruebaDiagnostica`,
 *    `Laboratorio/HistorialExamenesDeLaboratorio`, `POST/DELETE Laboratorio/OrdenAtencionLaboratorio`)
 *  - Diagnostic Procedures / Endoscopy (EDA) / Imaging Orders (OAP)
 *    (`ReferenciaYContrarreferencia/TipoPrueba`, `SeccionProcedimientoDiagnostico`,
 *    `PruebaDiagnostica`, `PdiEstablecimientoOrigen`, `DestinoOAP` with `RequiereASA`,
 *    `HistorialOrdenesImagenologia`, `POST/DELETE ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica`)
 *
 * Verified field-by-field against live Eloísa HAR. Strictly zero DOM, zero network.
 */

export const OAP_TEST_TYPES = Object.freeze([
  { id: 1, label: "Endoscopía (EDA)", shortLabel: "EDA", usesSections: false },
  { id: 2, label: "Imágenes (Rx / Eco / TAC)", shortLabel: "Imágenes", usesSections: true },
  { id: 6, label: "Procedimientos", shortLabel: "Proced.", usesSections: true },
  { id: 5, label: "Otras pruebas (Holter / ECG)", shortLabel: "Otras", usesSections: false },
]);

export const OAP_PRIORITIES = Object.freeze([
  { value: 1, label: "Baja" },
  { value: 2, label: "Normal" },
  { value: 3, label: "Alta" },
]);

/**
 * @typedef {{
 *   id: number,
 *   nombre: string,
 *   idNodo: number,
 * }} LabGroupOption
 *
 * @typedef {{
 *   id: number,
 *   nombre: string,
 *   codigoFonasa: string,
 *   codigoInterno: string,
 *   codigoFlorence: string,
 *   formularioEstructura: string,
 * }} LabExamOption
 *
 * @typedef {{
 *   id: number,
 *   nombre: string,
 *   codigoFonasa: string,
 *   fechaRaw: string,
 *   fechaDisplay: string,
 *   daysAgo: number | null,
 *   estado: string,
 * }} ExamHistoryItem
 *
 * @typedef {{
 *   id: number,
 *   fechaHora: string,
 *   observaciones: string,
 *   examNames: string[],
 *   examCount: number,
 *   esUrgente: boolean,
 * }} LiveLabOrderItem
 *
 * @typedef {{
 *   id: number,
 *   nombre: string,
 *   tipoDePrueba: number,
 * }} OapSectionOption
 *
 * @typedef {{
 *   id: number,
 *   idSeccion: number,
 *   nombre: string,
 *   codigoInterno: string,
 *   codigoFonasa: string,
 *   codigoFlorence: string,
 *   tipoDePrueba: number,
 *   timeStamp: string,
 * }} OapExamOption
 *
 * @typedef {{
 *   id: number,
 *   idNodoDestino: number,
 *   idPdiEstablecimientoOrigen: number,
 *   usaSistemaDerivacion: boolean,
 *   requiereAsa: boolean,
 *   tipoIntegracion: number,
 *   codigoRis: string,
 *   timeStamp: string,
 *   sistemaDestino: Record<string, unknown> | null,
 *   raw: Record<string, unknown>,
 * }} OapDestinationOption
 *
 * @typedef {{
 *   id: number,
 *   fechaHora: string,
 *   tipoDePrueba: number,
 *   prioridad: number,
 *   prioridadLabel: string,
 *   fundamentos: string,
 *   examNames: string[],
 * }} LiveOapOrderItem
 *
 * @typedef {{
 *   idDiagnostico: number,
 *   nombre: string,
 *   esPrincipal: boolean,
 *   esAuge?: boolean,
 *   idProblemaSalud?: number,
 * }} OrderDiagnosisRef
 */

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRec(v) {
  return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
}

/** @param {string} raw */
function foldKey(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** @param {string} raw @param {Date} [now] */
function parseRayenDateInfo(raw, now = new Date()) {
  const s = String(raw || "").trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return { fechaDisplay: s.slice(0, 10), daysAgo: null };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1950) return { fechaDisplay: "", daysAgo: null };
  const dt = new Date(year, month - 1, day);
  const diffDays = Math.floor((now.getTime() - dt.getTime()) / 86400000);
  return {
    fechaDisplay: `${String(day).padStart(2, "0")}-${String(month).padStart(2, "0")}-${year}`,
    daysAgo: Number.isFinite(diffDays) ? Math.max(0, diffDays) : null,
  };
}

/** @param {number | string} code */
export function oapPriorityLabel(code) {
  const found = OAP_PRIORITIES.find((p) => p.value === Number(code));
  return found ? found.label : "Normal";
}

/** @param {unknown} rawList @returns {LabGroupOption[]} */
export function normalizeRayenLabGroups(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, LabGroupOption>} */
  const byId = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.Eliminado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const nombre = String(rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !nombre) continue;
    if (!byId.has(Math.trunc(id))) {
      byId.set(Math.trunc(id), {
        id: Math.trunc(id),
        nombre,
        idNodo: Number(rec.IdNodo ?? rec.idNodo ?? 0) || 0,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** @param {unknown} rawList @returns {LabExamOption[]} */
export function normalizeLabExams(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, LabExamOption>} */
  const byId = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const nombre = String(rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !nombre) continue;
    const key = Math.trunc(id);
    if (!byId.has(key)) {
      const codigoFonasa = String(
        rec.CodigoFonasa ?? rec.codigoFonasa ?? rec.CodigoInterno ?? ""
      ).trim();
      byId.set(key, {
        id: key,
        nombre,
        codigoFonasa,
        codigoInterno: String(rec.CodigoInterno ?? codigoFonasa).trim(),
        codigoFlorence: String(rec.CodigoFlorence ?? codigoFonasa).trim(),
        formularioEstructura: String(rec.FormularioEstructura ?? "").trim(),
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** @param {unknown} rawList @param {Date} [now] @returns {ExamHistoryItem[]} */
export function normalizeExamHistory(rawList, now = new Date()) {
  if (!Array.isArray(rawList)) return [];
  /** @type {ExamHistoryItem[]} */
  const out = [];
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.Eliminado === true) continue;
    const prueba = asRec(rec.PruebaDiagnostica ?? rec.pruebaDiagnostica);
    const nombre = String(
      rec.NombrePrueba ??
        rec.NombreExamen ??
        rec.Nombre ??
        rec.Descripcion ??
        prueba?.Nombre ??
        ""
    ).trim();
    const codigoFonasa = String(
      rec.CodigoFonasa ?? rec.CodigoInterno ?? prueba?.CodigoFonasa ?? ""
    ).trim();
    const fechaRaw = String(
      rec.FechaHora ??
        rec.FechaGeneracionExamen ??
        rec.FechaHoraExamen ??
        rec.FechaOrden ??
        rec.Fecha ??
        rec.FechaHoraRegistro ??
        ""
    ).trim();
    if (!nombre) continue;
    const { fechaDisplay, daysAgo } = parseRayenDateInfo(fechaRaw, now);
    out.push({
      id: Number(rec.Id ?? rec.IdPruebaDiagnostica ?? prueba?.Id ?? 0) || 0,
      nombre,
      codigoFonasa,
      fechaRaw,
      fechaDisplay,
      daysAgo,
      estado: String(rec.EstadoNombre ?? rec.EstadoDescripcion ?? "").trim(),
    });
  }
  return out.sort((a, b) => (a.daysAgo ?? 9999) - (b.daysAgo ?? 9999));
}

/**
 * Flags selected exams/procedures that appear in recent patient history (`<= windowDays`).
 * @param {readonly { id?: number, nombre: string, codigoFonasa?: string }[]} selectedExams
 * @param {readonly ExamHistoryItem[]} history
 * @param {number} [windowDays]
 * @returns {Array<{ examName: string, lastDate: string, daysAgo: number | null }>}
 */
export function findRecentDuplicateExams(selectedExams, history, windowDays = 30) {
  if (!Array.isArray(selectedExams) || !Array.isArray(history) || history.length === 0) {
    return [];
  }
  const recent = history.filter((h) => h.daysAgo == null || h.daysAgo <= windowDays);
  /** @type {Array<{ examName: string, lastDate: string, daysAgo: number | null }>} */
  const matches = [];
  for (const sel of selectedExams) {
    const selCode = String(sel.codigoFonasa || "").replace(/[^0-9a-z]/gi, "").toLowerCase();
    const selKey = foldKey(sel.nombre);
    const hit = recent.find((h) => {
      const hCode = String(h.codigoFonasa || "").replace(/[^0-9a-z]/gi, "").toLowerCase();
      if (selCode && hCode && selCode === hCode) return true;
      const hKey = foldKey(h.nombre);
      return Boolean(selKey && hKey && (hKey === selKey || hKey.includes(selKey) || selKey.includes(hKey)));
    });
    if (hit) {
      matches.push({
        examName: sel.nombre,
        lastDate: hit.fechaDisplay || hit.fechaRaw,
        daysAgo: hit.daysAgo,
      });
    }
  }
  return matches;
}

/** @param {unknown} raw @returns {LiveLabOrderItem | null} */
export function normalizeExistingLabOrder(raw) {
  const rec = asRec(raw);
  if (!rec || rec.EsBorrado === true || rec.Eliminado === true) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  if (!(id > 0)) return null;
  const rawExams = Array.isArray(rec.ExamenesDeLaboratorio)
    ? rec.ExamenesDeLaboratorio
    : Array.isArray(rec.examenesDeLaboratorio)
      ? rec.examenesDeLaboratorio
      : [];
  const examNames = rawExams
    .map((ex) => {
      const exRec = asRec(ex);
      const pr = asRec(exRec?.PruebaDiagnostica ?? exRec?.pruebaDiagnostica);
      return String(pr?.Nombre ?? pr?.nombre ?? exRec?.Nombre ?? "").trim();
    })
    .filter(Boolean);
  return {
    id: Math.trunc(id),
    fechaHora: String(rec.FechaHoraExamen ?? rec.FechaHoraRegistro ?? rec.fechaHoraExamen ?? "").trim(),
    observaciones: String(rec.ObservacionesClinicas ?? rec.observacionesClinicas ?? "").trim(),
    examNames,
    examCount: examNames.length || rawExams.length,
    esUrgente: Number(rec.Prioridad ?? 0) > 0,
  };
}

/**
 * Builds the exact HAR-verified `POST Laboratorio/OrdenAtencionLaboratorio` payload.
 * @param {{
 *   idAtencion: number,
 *   idUsuario: number,
 *   idFuncionario: number,
 *   idInstrumento?: number,
 *   idNodoOrigen: number,
 *   diagnoses: readonly OrderDiagnosisRef[],
 *   exams: readonly LabExamOption[],
 *   observacionesClinicas?: string,
 *   esUrgente?: boolean,
 *   esGes?: boolean,
 *   idProblemaSalud?: number | null,
 *   fechaHora: string,
 * }} opts
 */
export function buildCreateLabOrderPayload(opts) {
  const idAtencion = Number(opts?.idAtencion || 0);
  const idUsuario = Number(opts?.idUsuario || 0);
  const idFuncionario = Number(opts?.idFuncionario || 0);
  const idNodoOrigen = Number(opts?.idNodoOrigen || 0);
  const fechaHora = String(opts?.fechaHora || "").trim();
  const exams = Array.isArray(opts?.exams) ? opts.exams.filter((e) => Number(e?.id) > 0) : [];
  if (
    !(idAtencion > 0) ||
    !(idUsuario > 0) ||
    !(idFuncionario > 0) ||
    !(idNodoOrigen > 0) ||
    !fechaHora ||
    exams.length === 0
  ) {
    return null;
  }
  const dxList = (Array.isArray(opts?.diagnoses) ? opts.diagnoses : [])
    .filter((d) => Number(d?.idDiagnostico || 0) > 0)
    .map((d) => ({
      IdDiagnostico: Math.trunc(Number(d.idDiagnostico)),
      EsPrincipal: Boolean(d.esPrincipal),
      Descripcion: String(d.nombre || "").trim(),
      IdCodigoTesauro: 0,
    }));
  if (dxList.length === 0) return null;

  const esUrgente = Boolean(opts?.esUrgente);
  const esGes = Boolean(opts?.esGes);
  const idInstrumento = Number(opts?.idInstrumento || 7) || 7;

  return [
    {
      EsNuevo: true,
      EsGes: esGes,
      IdProblemaSalud: esGes && opts?.idProblemaSalud ? Number(opts.idProblemaSalud) : null,
      IdAtencion: Math.trunc(idAtencion),
      IdFuncionarioSolicita: Math.trunc(idFuncionario),
      IdInstrumento: Math.trunc(idInstrumento),
      IdUsuario: Math.trunc(idUsuario),
      ObservacionesClinicas: String(opts?.observacionesClinicas || "").trim(),
      FechaHoraExamen: fechaHora,
      FechaHoraRegistro: fechaHora,
      Prioridad: esUrgente ? 1 : 0,
      Estado: 0,
      EsExterna: false,
      IdNodoOrigen: Math.trunc(idNodoOrigen),
      DiagnosticosSolicitud: dxList,
      ExamenesDeLaboratorio: exams.map((ex) => ({
        EsNuevo: true,
        Observacion: "",
        LaboratorioDestino: 0,
        EsUrgente: esUrgente,
        FechaGeneracionExamen: fechaHora,
        AceptacionSIC: false,
        EsGes: esGes,
        EsExterna: false,
        IdNodoTomado: 0,
        IdNodoEmitido: Math.trunc(idNodoOrigen),
        IdNodoRealizado: 0,
        IdPruebaDiagnostica: Math.trunc(ex.id),
        IdUsuarioAps: Math.trunc(idUsuario),
        IdFuncionarioPrestador: Math.trunc(idFuncionario),
        IdOrdenAtencionLaboratorio: 0,
        Eliminado: false,
        EstadoExamen: 31,
        IdAtencion: Math.trunc(idAtencion),
        IdActividadAtencion: 0,
        IdFormulario: 0,
        IdMetaFormulario: 0,
        PruebaDiagnostica: {
          CodigoFonasa: ex.codigoFonasa || ex.codigoInterno || "",
          Id: Math.trunc(ex.id),
          Nombre: ex.nombre,
          FormularioEstructura: ex.formularioEstructura || "",
        },
        FormularioExamen: null,
      })),
    },
  ];
}

/** @param {unknown} rawList @returns {OapSectionOption[]} */
export function normalizeOapSections(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {OapSectionOption[]} */
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const nombre = String(rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !nombre || seen.has(Math.trunc(id))) continue;
    seen.add(Math.trunc(id));
    out.push({
      id: Math.trunc(id),
      nombre,
      tipoDePrueba: Number(rec.TipoDePrueba ?? rec.tipoDePrueba ?? 0) || 0,
    });
  }
  return out.sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** @param {unknown} rawList @returns {OapExamOption[]} */
export function normalizeOapExams(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, OapExamOption>} */
  const byId = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const nombre = String(rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !nombre) continue;
    const key = Math.trunc(id);
    if (!byId.has(key)) {
      byId.set(key, {
        id: key,
        idSeccion: Number(rec.IdSeccion ?? rec.idSeccion ?? 0) || 0,
        nombre,
        codigoInterno: String(rec.CodigoInterno ?? rec.codigoInterno ?? "").trim(),
        codigoFonasa: String(rec.CodigoFonasa ?? rec.codigoFonasa ?? "").trim(),
        codigoFlorence: String(rec.CodigoFlorence ?? rec.codigoFlorence ?? "").trim(),
        tipoDePrueba: Number(rec.TipoDePrueba ?? rec.tipoDePrueba ?? 0) || 0,
        timeStamp: String(rec.TimeStamp ?? rec.timeStamp ?? "").trim(),
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** @param {unknown} rawList @returns {OapDestinationOption[]} */
export function normalizeOapDestinations(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {OapDestinationOption[]} */
  const out = [];
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const idNodoDestino = Number(rec.IdNodoDestino ?? rec.idNodoDestino ?? 0);
    if (!(id > 0) || !(idNodoDestino > 0)) continue;
    out.push({
      id: Math.trunc(id),
      idNodoDestino: Math.trunc(idNodoDestino),
      idPdiEstablecimientoOrigen: Number(rec.IdPdiEstablecimientoOrigen ?? 0) || 0,
      usaSistemaDerivacion: Boolean(rec.UsaSistemaDerivacion),
      requiereAsa: Boolean(rec.RequiereASA ?? rec.requiereASA),
      tipoIntegracion: Number(rec.TipoIntegracion ?? 1) || 1,
      codigoRis: String(rec.CodigoRis ?? "").trim(),
      timeStamp: String(rec.TimeStamp ?? "").trim(),
      sistemaDestino: asRec(rec.SistemaDestino ?? rec.sistemaDestino),
      raw: rec,
    });
  }
  return out;
}

/**
 * Evaluates whether a selected OAP exam/procedure requires ASA pre-anesthetic risk assessment
 * and/or informed consent alert before issuing.
 * @param {OapExamOption | null | undefined} exam
 * @param {OapDestinationOption | null | undefined} destino
 */
export function evaluateOapClinicalSafety(exam, destino) {
  const needsAsa = Boolean(destino?.requiereAsa);
  const name = String(exam?.nombre || "");
  const isEndoscopy = Number(exam?.tipoDePrueba) === 1 || /endoscop|colonoscop|gastroduoden/i.test(name);
  const isInvasiveOrContrast = /contraste|gadolinio|biopsia|punci[oó]n|extirpaci[oó]n|sedaci[oó]n/i.test(name);
  const needsConsent = needsAsa || isEndoscopy || isInvasiveOrContrast;
  /** @type {string[]} */
  const reasons = [];
  if (needsAsa) {
    reasons.push("DestinoOAP exige evaluación ASA (riesgo anestésico) antes de agendar.");
  }
  if (isEndoscopy) {
    reasons.push("Procedimiento endoscópico: verificar ayuno, anticoagulación y consentimiento informado.");
  } else if (isInvasiveOrContrast) {
    reasons.push("Estudio con contraste/procedimiento: verificar función renal, alergias y consentimiento.");
  }
  return {
    needsAsa,
    needsConsent,
    summary: reasons.join(" "),
  };
}

/** @param {unknown} raw @returns {LiveOapOrderItem | null} */
export function normalizeExistingOapOrder(raw) {
  const rec = asRec(raw);
  if (!rec || rec.EsBorrado === true || rec.Eliminado === true) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  if (!(id > 0)) return null;
  const rawPruebas = Array.isArray(rec.PruebasDiagnosticas)
    ? rec.PruebasDiagnosticas
    : Array.isArray(rec.pruebasDiagnosticas)
      ? rec.pruebasDiagnosticas
      : [];
  const examNames = rawPruebas
    .map((p) => String(asRec(p)?.Nombre ?? asRec(p)?.nombre ?? "").trim())
    .filter(Boolean);
  const prioridad = Number(rec.Prioridad ?? rec.prioridad ?? 2) || 2;
  return {
    id: Math.trunc(id),
    fechaHora: String(rec.FechaHora ?? rec.FechaHoraRegistro ?? rec.fechaHora ?? "").trim(),
    tipoDePrueba: Number(rec.TipoDePrueba ?? rec.tipoDePrueba ?? 0) || 0,
    prioridad,
    prioridadLabel: oapPriorityLabel(prioridad),
    fundamentos: String(rec.FundamentosClinicos ?? rec.fundamentosClinicos ?? "").trim(),
    examNames,
  };
}

/**
 * Builds the exact HAR-verified `POST ReferenciaYContrarreferencia/OrdenAtencionPruebaDiagnostica` payload.
 * @param {{
 *   idAtencion: number,
 *   idCita?: number,
 *   idUsuario: number,
 *   idFuncionario: number,
 *   idNodoOrigen: number,
 *   idSector?: number,
 *   exam: OapExamOption,
 *   destino: OapDestinationOption,
 *   diagnoses: readonly OrderDiagnosisRef[],
 *   prioridad?: number,
 *   fundamentosClinicos: string,
 *   esGes?: boolean,
 *   idProblemaSalud?: number | null,
 *   derivarAContralor?: boolean,
 *   fechaHora: string,
 * }} opts
 */
export function buildCreateOapOrderPayload(opts) {
  const idAtencion = Number(opts?.idAtencion || 0);
  const idUsuario = Number(opts?.idUsuario || 0);
  const idFuncionario = Number(opts?.idFuncionario || 0);
  const idNodoOrigen = Number(opts?.idNodoOrigen || 0);
  const exam = opts?.exam;
  const dest = opts?.destino;
  const fundamentos = String(opts?.fundamentosClinicos || "").trim();
  const fechaHora = String(opts?.fechaHora || "").trim();
  if (
    !(idAtencion > 0) ||
    !(idUsuario > 0) ||
    !(idFuncionario > 0) ||
    !(idNodoOrigen > 0) ||
    !exam ||
    !(exam.id > 0) ||
    !dest ||
    !(dest.id > 0) ||
    !fundamentos ||
    !fechaHora
  ) {
    return null;
  }
  const dxList = (Array.isArray(opts?.diagnoses) ? opts.diagnoses : [])
    .filter((d) => Number(d?.idDiagnostico || 0) > 0)
    .map((d) => ({
      IdDiagnostico: Math.trunc(Number(d.idDiagnostico)),
      EsPrincipal: Boolean(d.esPrincipal),
      IdCodigoTesauro: 0,
    }));
  if (dxList.length === 0) return null;

  const prioridad = [1, 2, 3].includes(Number(opts?.prioridad)) ? Number(opts.prioridad) : 2;
  const esGes = Boolean(opts?.esGes);

  /** @type {Record<string, unknown>} */
  const pruebaWire = {
    CodigoFlorence: exam.codigoFlorence || exam.codigoFonasa || exam.codigoInterno || "",
    CodigoFonasa: exam.codigoFonasa || exam.codigoInterno || "",
    CodigoInterno: exam.codigoInterno || exam.codigoFonasa || "",
    Id: Math.trunc(exam.id),
    Nombre: exam.nombre,
    TimeStamp: exam.timeStamp || "",
    TipoDePrueba: Math.trunc(exam.tipoDePrueba || 1),
  };
  if (exam.idSeccion > 0) {
    pruebaWire.IdSeccion = Math.trunc(exam.idSeccion);
  }

  return [
    {
      EsNuevo: true,
      Prioridad: prioridad,
      FundamentosClinicos: fundamentos,
      FechaHora: fechaHora,
      FechaHoraRegistro: fechaHora,
      IdAtencion: Math.trunc(idAtencion),
      EsGes: esGes,
      IdProblemaSalud: esGes && opts?.idProblemaSalud ? Number(opts.idProblemaSalud) : null,
      CodigoPSAL: null,
      IdFuncionarioSolicita: Math.trunc(idFuncionario),
      IdCita: Number(opts?.idCita || 0) || 0,
      IdNodoOrigen: Math.trunc(idNodoOrigen),
      IdNodoDestino: Math.trunc(dest.idNodoDestino),
      IdUsuarioAps: Math.trunc(idUsuario),
      IdNodEmite: Math.trunc(idNodoOrigen),
      IdSector: Number(opts?.idSector || 0) || 0,
      TipoDePrueba: Math.trunc(exam.tipoDePrueba || 1),
      ProgramaResolutividad: false,
      DerivarAContralor: opts?.derivarAContralor !== false,
      EsExterna: false,
      DestinoOAP: {
        UsaSistemaDerivacion: dest.usaSistemaDerivacion,
        SistemaDestino: dest.sistemaDestino || { Id: 1 },
        IdNodoDestino: Math.trunc(dest.idNodoDestino),
        IdPdiEstablecimientoOrigen: Math.trunc(dest.idPdiEstablecimientoOrigen),
        RequiereASA: dest.requiereAsa,
        TipoIntegracion: Math.trunc(dest.tipoIntegracion || 1),
        Id: Math.trunc(dest.id),
        TimeStamp: dest.timeStamp || "",
      },
      Diagnosticos: dxList,
      PruebasDiagnosticas: [pruebaWire],
      IdFuncionarioRegistrador: Math.trunc(idFuncionario),
    },
  ];
}
