// @ts-check
/**
 * Pure clinical domain & Rayen wire contract builders for Interconsulta (SIC):
 *  - `GET ReferenciaYContrarreferencia/EspecialidadSICEstablecimientoOrigen/IdNodoOrigen=<nodeId>`
 *  - `GET ReferenciaYContrarreferencia/CodigosEspecialidadOrigen/IDNODOORIGEN=<nodeId>`
 *  - `GET ReferenciaYContrarreferencia/DestinoSICEstablecimiento/IDESPECIALIDADSIC=...`
 *  - `POST ReferenciaYContrarreferencia/SolicitudInterconsulta`
 *  - `DELETE ReferenciaYContrarreferencia/SolicitudInterconsulta/<ID>`
 *
 * Verified field-by-field against live Eloísa HAR. Strictly zero DOM, zero network.
 */

export const SIC_PRIORITIES = Object.freeze([
  { value: 1, label: "Baja" },
  { value: 2, label: "Normal" },
  { value: 3, label: "Alta" },
]);

export const DEFAULT_SIC_MOTIVOS = Object.freeze([
  { id: 1, descripcion: "Confirmación diagnóstica" },
  { id: 2, descripcion: "Paciente en tratamiento" },
  { id: 3, descripcion: "Realizar tratamiento" },
  { id: 4, descripcion: "Seguimiento" },
  { id: 5, descripcion: "Otro" },
]);

/**
 * @typedef {{
 *   idSic: number,
 *   idEspecialidad: number,
 *   nombre: string,
 *   codigoDeis: string,
 *   grupoEtario: number,
 * }} SicSpecialtyOption
 *
 * @typedef {{
 *   id: number,
 *   idNodoDestino: number,
 *   centro: string,
 *   codigoCentro: string,
 *   idSistemaDestino: number,
 *   consultaSubEspecialidad: boolean,
 *   requiereAsa: boolean,
 *   clasificacionesAsa: string[],
 *   falloSolicitarServicios: boolean,
 * }} SicDestinationOption
 *
 * @typedef {{
 *   id: number,
 *   descripcion: string,
 * }} SicMotivoOption
 *
 * @typedef {{
 *   id: number,
 *   idEspecialidad: number,
 *   specialtyName: string,
 *   idMotivo: number,
 *   motivoLabel: string,
 *   observacionMotivo: string,
 *   prioridad: number,
 *   prioridadLabel: string,
 *   fundamentos: string,
 *   fechaHora: string,
 *   esGes: boolean,
 *   estado: number,
 *   codigoEstablecimientoDestino: string,
 * }} LiveSicItem
 *
 * @typedef {{
 *   idDiagnostico: number,
 *   nombre: string,
 *   esPrincipal: boolean,
 *   esAuge?: boolean,
 *   idProblemaSalud?: number,
 *   fecha?: string,
 *   idCodigoTesauro?: number,
 * }} SicDiagnosisRef
 */

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRec(v) {
  return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
}

/** @param {number | string} code */
export function sicPriorityLabel(code) {
  const n = Number(code);
  const found = SIC_PRIORITIES.find((p) => p.value === n);
  return found ? found.label : "Normal";
}

/**
 * Normalizes a catalog of Rayen specialties (`{ id, nombre, codigoDeis }`) into a map by ID.
 * @param {unknown} rawList
 * @returns {Map<number, { id: number, nombre: string, codigoDeis: string }>}
 */
export function buildSpecialtyLookupMap(rawList) {
  /** @type {Map<number, { id: number, nombre: string, codigoDeis: string }>} */
  const map = new Map();
  if (!Array.isArray(rawList)) return map;
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.esBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? rec.IdEspecialidad ?? rec.idEspecialidad ?? 0);
    const nombre = String(rec.Nombre ?? rec.nombre ?? rec.Descripcion ?? rec.descripcion ?? "").trim();
    const codigoDeis = String(
      rec.CodigoDeis ?? rec.codigoDeis ?? rec.CodigoDEIS ?? rec.Codigo ?? ""
    ).trim();
    if (!(id > 0) || !nombre) continue;
    const key = Math.trunc(id);
    const existing = map.get(key);
    if (!existing || (!existing.codigoDeis && codigoDeis)) {
      map.set(key, { id: key, nombre, codigoDeis: codigoDeis || existing?.codigoDeis || "" });
    }
  }
  return map;
}

/**
 * Normalizes `EspecialidadSICEstablecimientoOrigen` rows against the specialty lookup map.
 * @param {unknown} rawOriginRows
 * @param {ReadonlyMap<number, { id: number, nombre: string, codigoDeis: string }>} [specialtyById]
 * @param {number | null} [patientAgeYears]
 * @returns {SicSpecialtyOption[]}
 */
export function normalizeSicSpecialties(rawOriginRows, specialtyById, patientAgeYears = null) {
  if (!Array.isArray(rawOriginRows)) return [];
  const ageGroup =
    typeof patientAgeYears === "number" && Number.isFinite(patientAgeYears)
      ? patientAgeYears < 15
        ? 1
        : 2
      : 0;
  /** @type {Map<number, SicSpecialtyOption>} */
  const bySpecId = new Map();
  for (const item of rawOriginRows) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.esBorrado === true) continue;
    const idSic = Number(rec.Id ?? rec.id ?? 0);
    const idEspecialidad = Number(rec.IdEspecialidad ?? rec.idEspecialidad ?? 0);
    if (!(idSic > 0) || !(idEspecialidad > 0)) continue;
    const grupoEtario = Number(rec.GrupoEtario ?? rec.grupoEtario ?? 0) || 0;
    if (ageGroup > 0 && grupoEtario > 0 && grupoEtario !== ageGroup) continue;
    const specKey = Math.trunc(idEspecialidad);
    const meta = specialtyById?.get(specKey);
    const inlineName = String(rec.Nombre ?? rec.nombre ?? rec.Especialidad ?? "").trim();
    const inlineCode = String(rec.CodigoDeis ?? rec.codigoDeis ?? "").trim();
    const nombre = meta?.nombre || inlineName || `Especialidad #${specKey}`;
    if (!bySpecId.has(specKey)) {
      bySpecId.set(specKey, {
        idSic: Math.trunc(idSic),
        idEspecialidad: specKey,
        nombre,
        codigoDeis: meta?.codigoDeis || inlineCode,
        grupoEtario,
      });
    }
  }
  return [...bySpecId.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/**
 * Normalizes `MotivoInterconsulta` options, falling back to the standard MINSAL 5-item catalog.
 * @param {unknown} rawList
 * @returns {SicMotivoOption[]}
 */
export function normalizeSicMotivos(rawList) {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return DEFAULT_SIC_MOTIVOS.map((m) => ({ ...m }));
  }
  /** @type {Map<number, SicMotivoOption>} */
  const byId = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.esBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const descripcion = String(rec.Descripcion ?? rec.descripcion ?? rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !descripcion) continue;
    byId.set(Math.trunc(id), { id: Math.trunc(id), descripcion });
  }
  if (byId.size === 0) return DEFAULT_SIC_MOTIVOS.map((m) => ({ ...m }));
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * Normalizes `DestinoSICEstablecimiento` rows, deduplicating by `IdNodoDestino`.
 * @param {unknown} rawList
 * @returns {SicDestinationOption[]}
 */
export function normalizeSicDestinations(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, SicDestinationOption>} */
  const byNode = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec || rec.EsBorrado === true || rec.esBorrado === true) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const idNodoDestino = Number(rec.IdNodoDestino ?? rec.idNodoDestino ?? 0);
    if (!(id > 0) || !(idNodoDestino > 0)) continue;
    const sys = asRec(rec.SistemaDestino ?? rec.sistemaDestino);
    const asaObj = asRec(rec.ClasificacionASA ?? rec.clasificacionASA);
    const clasificacionesAsa = Array.isArray(asaObj?.Clasificaciones)
      ? asaObj.Clasificaciones.map((x) => String(x || "").trim()).filter(Boolean)
      : [];
    const centro =
      String(rec.Centro ?? rec.centro ?? rec.NombreCentro ?? "").trim() ||
      `Establecimiento #${Math.trunc(idNodoDestino)}`;
    const key = Math.trunc(idNodoDestino);
    if (!byNode.has(key)) {
      byNode.set(key, {
        id: Math.trunc(id),
        idNodoDestino: key,
        centro,
        codigoCentro: String(rec.CodigoCentro ?? rec.codigoCentro ?? "").trim(),
        idSistemaDestino: Number(rec.IdSistemaDestino ?? sys?.Id ?? sys?.id ?? 1) || 1,
        consultaSubEspecialidad: Boolean(
          rec.ConsultaSubEspecialidad ?? sys?.ConsultaSubEspecialidad ?? false
        ),
        requiereAsa: clasificacionesAsa.length > 0 || Boolean(rec.RequiereASA ?? rec.requiereASA),
        clasificacionesAsa,
        falloSolicitarServicios: Boolean(rec.falloSolicitarServicios),
      });
    }
  }
  return [...byNode.values()];
}

/**
 * Normalizes an existing `RecuperarAtencion.interconsultation` row.
 * @param {unknown} raw
 * @param {ReadonlyMap<number, { id: number, nombre: string, codigoDeis: string }>} [specialtyById]
 * @param {ReadonlyMap<number, string>} [motivoById]
 * @returns {LiveSicItem | null}
 */
export function normalizeExistingSic(raw, specialtyById, motivoById) {
  const rec = asRec(raw);
  if (!rec || rec.EsBorrado === true || rec.esBorrado === true) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  if (!(id > 0)) return null;
  const idEspecialidad = Number(rec.IdEspecialidad ?? rec.idEspecialidad ?? 0) || 0;
  const idMotivo = Number(rec.IdMotivoInterconsulta ?? rec.idMotivoInterconsulta ?? 0) || 0;
  const prioridad = Number(rec.Prioridad ?? rec.prioridad ?? 2) || 2;
  const specMeta = idEspecialidad > 0 ? specialtyById?.get(Math.trunc(idEspecialidad)) : null;
  const defaultMotivo = DEFAULT_SIC_MOTIVOS.find((m) => m.id === idMotivo)?.descripcion || "";
  return {
    id: Math.trunc(id),
    idEspecialidad: Math.trunc(idEspecialidad),
    specialtyName:
      specMeta?.nombre ||
      String(rec.Especialidad ?? rec.NombreEspecialidad ?? "").trim() ||
      (idEspecialidad > 0 ? `Especialidad #${Math.trunc(idEspecialidad)}` : "Especialidad"),
    idMotivo: Math.trunc(idMotivo),
    motivoLabel: motivoById?.get(Math.trunc(idMotivo)) || defaultMotivo || `Motivo #${idMotivo}`,
    observacionMotivo: String(
      rec.ObservacionMotivoInterconsulta ?? rec.observacionMotivoInterconsulta ?? ""
    ).trim(),
    prioridad,
    prioridadLabel: sicPriorityLabel(prioridad),
    fundamentos: String(rec.FundamentosClinicos ?? rec.fundamentosClinicos ?? "").trim(),
    fechaHora: String(rec.FechaHora ?? rec.fechaHora ?? rec.FechaHoraRegistro ?? "").trim(),
    esGes: Boolean(rec.EsGES ?? rec.esGES ?? rec.EsGes),
    estado: Number(rec.Estado ?? rec.estado ?? 0) || 0,
    codigoEstablecimientoDestino: String(rec.XCodigoEstablecimientoDestino ?? "").trim(),
  };
}

/**
 * Deterministically pre-drafts concise `FundamentosClinicos` from the current encounter
 * (anamnesis, diagnoses, physical exam, vitals) without adding boilerplate or PHI.
 * @param {{
 *   anamnesis?: string,
 *   examenFisico?: string,
 *   diagnoses?: readonly SicDiagnosisRef[],
 *   specialtyName?: string,
 *   ageLabel?: string,
 * }} opts
 */
export function buildSicFundamentosDraft({
  anamnesis = "",
  examenFisico = "",
  diagnoses = [],
  specialtyName = "",
  ageLabel = "",
} = {}) {
  const parts = [];
  const dxList = Array.isArray(diagnoses)
    ? diagnoses
        .map((d) => String(d?.nombre || "").trim())
        .filter(Boolean)
    : [];
  const cleanAnam = String(anamnesis || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const cleanEx = String(examenFisico || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (ageLabel && dxList.length > 0) {
    parts.push(`Paciente de ${ageLabel} con ${dxList.slice(0, 3).join("; ")}.`);
  } else if (dxList.length > 0) {
    parts.push(`Diagnóstico(s): ${dxList.slice(0, 3).join("; ")}.`);
  }
  if (cleanAnam) {
    const truncated = cleanAnam.length > 900 ? `${cleanAnam.slice(0, 897).trim()}...` : cleanAnam;
    parts.push(truncated);
  }
  if (cleanEx) {
    const truncated = cleanEx.length > 350 ? `${cleanEx.slice(0, 347).trim()}...` : cleanEx;
    parts.push(`Examen físico: ${truncated}`);
  }
  if (specialtyName) {
    parts.push(`Se solicita evaluación y manejo por ${specialtyName}.`);
  }
  return parts.join("\n\n").trim();
}

/**
 * Builds the exact HAR-verified `POST ReferenciaYContrarreferencia/SolicitudInterconsulta` payload.
 * Fail-closed: returns `null` if any mandatory clinical or relational field is missing.
 * @param {{
 *   idAtencion: number,
 *   idCita?: number,
 *   idUsuario: number,
 *   idFuncionario: number,
 *   idNodoOrigen: number,
 *   idSector?: number,
 *   codigoEstablecimientoOrigen?: string,
 *   especialidadOrigenId?: number,
 *   specialty: SicSpecialtyOption,
 *   destination: SicDestinationOption,
 *   diagnoses: readonly SicDiagnosisRef[],
 *   idMotivoInterconsulta: number,
 *   observacionMotivoInterconsulta?: string,
 *   prioridad?: number,
 *   fundamentosClinicos: string,
 *   examenesRealizados?: string,
 *   esGes?: boolean,
 *   idProblemaSalud?: number,
 *   codigoPsal?: string | null,
 *   fechaHora: string,
 * }} opts
 */
export function buildCreateSicPayload(opts) {
  const idAtencion = Number(opts?.idAtencion || 0);
  const idUsuario = Number(opts?.idUsuario || 0);
  const idFuncionario = Number(opts?.idFuncionario || 0);
  const idNodoOrigen = Number(opts?.idNodoOrigen || 0);
  const idMotivo = Number(opts?.idMotivoInterconsulta || 0);
  const fundamentos = String(opts?.fundamentosClinicos || "").trim();
  const obsMotivo = String(opts?.observacionMotivoInterconsulta || "").trim();
  const spec = opts?.specialty;
  const dest = opts?.destination;
  const fechaHora = String(opts?.fechaHora || "").trim();
  const dxInput = Array.isArray(opts?.diagnoses) ? opts.diagnoses : [];

  if (
    !(idAtencion > 0) ||
    !(idUsuario > 0) ||
    !(idFuncionario > 0) ||
    !(idNodoOrigen > 0) ||
    !(idMotivo > 0) ||
    !spec ||
    !(spec.idEspecialidad > 0) ||
    !dest ||
    !(dest.id > 0) ||
    !(dest.idNodoDestino > 0) ||
    !fundamentos ||
    !fechaHora
  ) {
    return null;
  }
  if (idMotivo === 5 && !obsMotivo) return null;

  const diagnosticos = dxInput
    .filter((d) => Number(d?.idDiagnostico || 0) > 0)
    .map((d) => ({
      FechaConfirmacionDiagnostica: String(d.fecha || fechaHora).trim() || fechaHora,
      IdDiagnostico: Math.trunc(Number(d.idDiagnostico)),
      Descripcion: String(d.nombre || "").trim(),
      EsPrincipal: Boolean(d.esPrincipal),
      IdCodigoTesauro: Number(d.idCodigoTesauro || 0) || 0,
    }));
  if (diagnosticos.length === 0 || !diagnosticos.some((d) => d.EsPrincipal)) {
    return null;
  }

  const prioridad = [1, 2, 3].includes(Number(opts?.prioridad)) ? Number(opts.prioridad) : 2;
  const esGes = Boolean(opts?.esGes);
  const idSector = Number(opts?.idSector || 0) || 0;
  const origSpecId = Number(opts?.especialidadOrigenId || 0) || 0;
  const codigoOrigen = String(opts?.codigoEstablecimientoOrigen || "").trim();

  /** @type {Record<string, unknown>} */
  const entry = {
    IdFuncionarioPrestadorEjecutor: Math.trunc(idFuncionario),
    ObservacionMotivoInterconsulta: idMotivo === 5 ? obsMotivo : obsMotivo,
    IdMotivoInterconsulta: String(Math.trunc(idMotivo)),
    IdEspecialidadUnidad: "",
    FundamentosClinicos: fundamentos,
    ExamenesRealizados: String(opts?.examenesRealizados || "").trim(),
    FechaHoraRegistro: fechaHora,
    FalloDestinoSic: Boolean(dest.falloSolicitarServicios),
    IdProblemaSalud: esGes ? Number(opts?.idProblemaSalud || 0) || 0 : 0,
    CodigoPSAL: esGes && opts?.codigoPsal ? String(opts.codigoPsal).trim() : null,
    IdEspecialidad: String(Math.trunc(spec.idEspecialidad)),
    CodigoServicio: "",
    IdNodoDestino: String(Math.trunc(dest.idNodoDestino)),
    CodigoUnidad: "",
    IdNodoOrigen: Math.trunc(idNodoOrigen),
    Diagnosticos: diagnosticos,
    IdUsuarioAps: Math.trunc(idUsuario),
    IdAtencion: Math.trunc(idAtencion),
    FechaHora: fechaHora,
    Prioridad: String(prioridad),
    Servicio: "",
    Estado: 0,
    EsGES: esGes,
    EspecialidadNodoOrigen:
      origSpecId > 0 ? { id: Math.trunc(origSpecId), idEspecialidad: Math.trunc(origSpecId) } : null,
    IdSector: idSector,
    XCodigoEstablecimiento: codigoOrigen,
    XCodigoEstablecimientoDestino: dest.codigoCentro || codigoOrigen,
    DestinoSIC: {
      Id: Math.trunc(dest.id),
      SistemaDestino: {
        ConsultaSubEspecialidad: Boolean(dest.consultaSubEspecialidad),
        Id: Math.trunc(dest.idSistemaDestino || 1),
      },
      ClasificacionASA: null,
    },
    CSI: { XTipoProfesionalDestino: null },
    unidad: "",
    EsNuevo: true,
    IdCita: Number(opts?.idCita || 0) || 0,
    Sector: idSector > 0 ? { ID: idSector } : null,
    IdsGestorDocumento: null,
  };
  if (spec.codigoDeis) {
    entry.XCodigoEspecialidadEstablecimiento = spec.codigoDeis;
  }
  return [entry];
}
