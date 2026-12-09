// @ts-check
/**
 * Pure clinical domain & Rayen wire contract builders for:
 *  - Quick Activity registration (`POST FichaClinica/ActividadAtencion`)
 *  - Diagnosis Principal & GES verification (`PUT FichaClinica/DiagnosticoAtencion/<ID>`)
 *
 * Verified field-by-field against live Eloísa HAR. Strictly zero DOM, zero network.
 */

export const DIAGNOSIS_STATE_OPTIONS = Object.freeze([
  { value: 1, label: "Sospecha" },
  { value: 2, label: "Confirmado" },
  { value: 3, label: "Descartado" },
]);

/**
 * @typedef {{
 *   id: number,
 *   name: string,
 *   code: string,
 *   duration: number,
 *   esVacuna: boolean,
 *   esOdontologica: boolean,
 *   esProcedimiento: boolean,
 *   esExamen: boolean,
 *   esControl: boolean,
 *   esConsulta: boolean,
 * }} RayenActivityOption
 *
 * @typedef {{
 *   id: number,
 *   idActividad: number,
 *   name: string,
 *   cantidad: number,
 *   fecha: string,
 *   timeStamp: string,
 * }} LiveAttentionActivity
 *
 * @typedef {{
 *   id: number,
 *   idDiagnostico: number,
 *   nombre: string,
 *   estadoDiagnostico: number,
 *   estadoLabel: string,
 *   esPrincipal: boolean,
 *   esAuge: boolean,
 *   notifGes: boolean,
 *   idProblemaSalud: number,
 *   incidencia: number,
 *   etapa: number,
 *   medicoRelevante: boolean,
 *   noPertinente: boolean,
 *   idSector: number,
 *   idInstrumento: number,
 *   idInstitucionPrevisional: number,
 *   idSexo: number,
 *   edadUsuarioAps: number,
 *   edadGestacional: number,
 *   idUsuario: number,
 *   idAtencion: number,
 *   idFuncionario: number,
 *   idNodo: number,
 *   fecha: string,
 *   timeStamp: string,
 * }} LiveAttentionDiagnosis
 */

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRec(v) {
  return v && typeof v === "object" ? /** @type {Record<string, unknown>} */ (v) : null;
}

/** @param {number} code */
export function diagnosisStateLabel(code) {
  const found = DIAGNOSIS_STATE_OPTIONS.find((o) => o.value === Number(code));
  return found ? found.label : "Confirmado";
}

/**
 * Normalizes and deduplicates Rayen `General/Actividad` catalog entries.
 * @param {unknown} rawList
 * @returns {RayenActivityOption[]}
 */
export function normalizeRayenActivityCatalog(rawList) {
  if (!Array.isArray(rawList)) return [];
  /** @type {Map<number, RayenActivityOption>} */
  const byId = new Map();
  for (const item of rawList) {
    const rec = asRec(item);
    if (!rec) continue;
    const id = Number(rec.Id ?? rec.id ?? 0);
    const name = String(rec.Nombre ?? rec.nombre ?? "").trim();
    if (!(id > 0) || !name) continue;
    if (rec.EsBorrado === true) continue;
    if (!byId.has(id)) {
      byId.set(id, {
        id: Math.trunc(id),
        name,
        code: String(rec.CodigoInterno ?? rec.codigoInterno ?? "").trim(),
        duration: Number(rec.Duracion ?? rec.duracion ?? 0) || 0,
        esVacuna: Boolean(rec.EsVacuna),
        esOdontologica: Boolean(rec.EsOdontologica),
        esProcedimiento: Boolean(rec.EsProcedimiento),
        esExamen: Boolean(rec.EsExamen),
        esControl: Boolean(rec.EsControl),
        esConsulta: Boolean(rec.EsConsulta),
      });
    }
  }
  return [...byId.values()];
}

/**
 * Ranks quick-pick activity chips so everyday medical consultation, chronic control,
 * telemedicine, and brief consult appear first in 1 click.
 * @param {readonly RayenActivityOption[]} catalog
 * @param {number} [limit]
 * @returns {RayenActivityOption[]}
 */
export function rankQuickActivities(catalog, limit = 5) {
  /** @param {RayenActivityOption} act */
  const score = (act) => {
    const hay = `${act.name} ${act.code}`.toLowerCase();
    let s = 0;
    if (/consulta\s+m[eé]dica|medicina\s+interna/.test(hay)) s += 50;
    else if (/control\s+cr[oó]n|cr[oó]nico|cardiovascular|pscv/.test(hay)) s += 45;
    else if (/telemed|tlm|remota/.test(hay)) s += 40;
    else if (/consulta\s+abreviada|morbilidad|control/.test(hay)) s += 30;
    if (act.esConsulta) s += 15;
    if (act.esControl) s += 12;
    if (act.esVacuna || act.esOdontologica) s -= 40;
    return s;
  };
  return [...catalog]
    .sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name, "es"))
    .slice(0, Math.max(1, limit));
}

/**
 * Normalizes a live `RecuperarAtencion.activity` entry.
 * @param {unknown} raw
 * @param {ReadonlyMap<number, RayenActivityOption>} [catalogById]
 * @returns {LiveAttentionActivity | null}
 */
export function normalizeLiveActivity(raw, catalogById) {
  const rec = asRec(raw);
  if (!rec || rec.EsBorrado === true) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  const idActividad = Number(rec.IdActividad ?? rec.idActividad ?? 0);
  if (!(idActividad > 0)) return null;
  const cat = catalogById?.get(Math.trunc(idActividad));
  const rawName = String(rec.NombreActividad ?? rec.Nombre ?? rec.Detalle ?? "").trim();
  return {
    id: Math.trunc(id),
    idActividad: Math.trunc(idActividad),
    name: rawName || cat?.name || `Actividad #${Math.trunc(idActividad)}`,
    cantidad: Math.max(1, Number(rec.Cantidad ?? 1) || 1),
    fecha: String(rec.Fecha ?? "").trim(),
    timeStamp: String(rec.TimeStamp ?? "").trim(),
  };
}

/**
 * Normalizes a live `RecuperarAtencion.diagnosis` entry for Principal & GES updates.
 * @param {unknown} raw
 * @returns {LiveAttentionDiagnosis | null}
 */
export function normalizeLiveDiagnosis(raw) {
  const rec = asRec(raw);
  if (!rec || rec.EsBorrado === true) return null;
  const id = Number(rec.Id ?? rec.id ?? 0);
  const idDiagnostico = Number(rec.IdDiagnostico ?? rec.idDiagnostico ?? 0);
  const nombre = String(
    rec.Diagnostico ?? rec.DescripcionDiagnostico ?? rec.Nombre ?? ""
  ).trim();
  if (!(id > 0) || !(idDiagnostico > 0) || !nombre) return null;
  const estado = Number(rec.EstadoDiagnostico ?? 2) || 2;
  return {
    id: Math.trunc(id),
    idDiagnostico: Math.trunc(idDiagnostico),
    nombre,
    estadoDiagnostico: estado,
    estadoLabel: diagnosisStateLabel(estado),
    esPrincipal: Boolean(rec.EsPrincipal),
    esAuge: Boolean(rec.EsAuge),
    notifGes: Boolean(rec.NotifGes ?? rec.notifGes),
    idProblemaSalud: Number(rec.IdProblemaSalud ?? 0) || 0,
    incidencia: Number(rec.Incidencia ?? 1) || 1,
    etapa: Number(rec.Etapa ?? 0) || 0,
    medicoRelevante: Boolean(rec.MedicoRelevante),
    noPertinente: Boolean(rec.NoPertinente),
    idSector: Number(rec.IdSector ?? 0) || 0,
    idInstrumento: Number(rec.IdInstrumento ?? 7) || 7,
    idInstitucionPrevisional: Number(rec.IdInstitucionPrevisional ?? 1) || 1,
    idSexo: Number(rec.IdSexo ?? 0) || 0,
    edadUsuarioAps: Number(rec.EdadUsuarioAps ?? rec.EdadUsuaioAps ?? 0) || 0,
    edadGestacional: Number(rec.EdadGestacional ?? 0) || 0,
    idUsuario: Number(rec.IdUsuario ?? 0) || 0,
    idAtencion: Number(rec.IdAtencion ?? 0) || 0,
    idFuncionario: Number(rec.IdFuncionario ?? 0) || 0,
    idNodo: Number(rec.IdNodo ?? 0) || 0,
    fecha: String(rec.Fecha ?? "").trim(),
    timeStamp: String(rec.TimeStamp ?? "").trim(),
  };
}

/**
 * Builds the exact HAR-verified payload for `POST FichaClinica/ActividadAtencion`.
 * @param {{
 *   idAtencion: number,
 *   idUsuario: number,
 *   idFuncionario: number,
 *   idNodo: number,
 *   idInstrumento: number,
 *   activity: RayenActivityOption,
 *   fecha: string,
 *   edadUsuario?: number,
 *   idInstitucionPrevisional?: number,
 *   idSexoUsuario?: number,
 *   cantidad?: number,
 * }} input
 */
export function buildSaveActivityPayload({
  idAtencion,
  idUsuario,
  idFuncionario,
  idNodo,
  idInstrumento,
  activity,
  fecha,
  edadUsuario = 0,
  idInstitucionPrevisional = 1,
  idSexoUsuario = 0,
  cantidad = 1,
}) {
  if (!(idAtencion > 0) || !(idUsuario > 0) || !(idFuncionario > 0) || !(activity?.id > 0)) {
    return null;
  }
  return [
    {
      EdadUsuario: Math.max(0, Math.trunc(Number(edadUsuario) || 0)),
      Fecha: String(fecha || "").trim(),
      IdUsuario: Math.trunc(idUsuario),
      IdFuncionario: Math.trunc(idFuncionario),
      IdInstrumento: Math.trunc(idInstrumento || 7),
      IdAtencion: Math.trunc(idAtencion),
      IdActividad: Math.trunc(activity.id),
      EsVacuna: Boolean(activity.esVacuna),
      EsOdontologica: Boolean(activity.esOdontologica),
      EsProcedimiento: Boolean(activity.esProcedimiento),
      EsExamen: Boolean(activity.esExamen),
      IdInstitucionPrevisional: Math.trunc(Number(idInstitucionPrevisional) || 1),
      IdSexoUsuario: Math.max(0, Math.trunc(Number(idSexoUsuario) || 0)),
      IdNodo: Math.trunc(idNodo),
      EsNuevo: true,
      EsBorrado: false,
      EsModificado: false,
      Cantidad: Math.max(1, Math.min(20, Math.trunc(Number(cantidad) || 1))),
    },
  ];
}

/**
 * Builds the exact HAR-verified payload for `PUT FichaClinica/DiagnosticoAtencion/<ID>`.
 * Requires live `id > 0` and non-empty `timeStamp` (optimistic concurrency).
 * @param {{
 *   diagnosis: LiveAttentionDiagnosis,
 *   patch: Partial<{ esPrincipal: boolean, esAuge: boolean, notifGes: boolean, estadoDiagnostico: number }>,
 *   nodeId: number,
 *   fnpId: number,
 *   instrumentId?: number,
 * }} input
 */
export function buildUpdateDiagnosisPayload({
  diagnosis,
  patch,
  nodeId,
  fnpId,
  instrumentId = 7,
}) {
  if (!diagnosis || !(diagnosis.id > 0) || !diagnosis.timeStamp) return null;
  const nextEstado =
    patch.estadoDiagnostico != null ? Number(patch.estadoDiagnostico) : diagnosis.estadoDiagnostico;
  if (![1, 2, 3].includes(nextEstado)) return null;

  const esPrincipal =
    patch.esPrincipal != null ? Boolean(patch.esPrincipal) : Boolean(diagnosis.esPrincipal);
  const esAuge = patch.esAuge != null ? Boolean(patch.esAuge) : Boolean(diagnosis.esAuge);
  const notifGes = patch.notifGes != null ? Boolean(patch.notifGes) : Boolean(diagnosis.notifGes);

  return [
    {
      isMain: false,
      IdInstitucionPrevisional: diagnosis.idInstitucionPrevisional || 1,
      EstadoDiagnostico: nextEstado,
      IdProblemaSalud: diagnosis.idProblemaSalud || 0,
      MedicoRelevante: Boolean(diagnosis.medicoRelevante),
      EdadGestacional: diagnosis.edadGestacional || 0,
      IdInstrumento: diagnosis.idInstrumento || instrumentId || 7,
      IdFuncionario: diagnosis.idFuncionario || fnpId,
      IdDiagnostico: diagnosis.idDiagnostico,
      EdadUsuarioAps: diagnosis.edadUsuarioAps || 0,
      EsModificado: true,
      NoPertinente: Boolean(diagnosis.noPertinente),
      Diagnostico: diagnosis.nombre,
      EsPrincipal: esPrincipal,
      Incidencia: diagnosis.incidencia || 1,
      IdAtencion: diagnosis.idAtencion,
      EsBorrado: false,
      IdUsuario: diagnosis.idUsuario,
      IdSector: diagnosis.idSector || 0,
      EsNuevo: false,
      EsAuge: esAuge,
      IdSexo: diagnosis.idSexo || 0,
      IdNodo: diagnosis.idNodo || nodeId,
      Fecha: diagnosis.fecha,
      Etapa: diagnosis.etapa || 0,
      isEdit: true,
      notifGes: esAuge ? notifGes : false,
      TimeStamp: diagnosis.timeStamp,
      Id: diagnosis.id,
      DescripcionDiagnostico: diagnosis.nombre,
    },
  ];
}

/**
 * Computes pre-close verification summary for Activity + Principal Diagnosis + GES Alert.
 * @param {{ activities: readonly LiveAttentionActivity[], diagnoses: readonly LiveAttentionDiagnosis[] }} input
 */
export function summarizeActivityAndGesChecks({ activities, diagnoses }) {
  const hasActivity = activities.length > 0;
  const hasPrincipalDx = diagnoses.some((d) => d.esPrincipal);
  const pendingGesCount = diagnoses.filter((d) => d.esAuge && !d.notifGes).length;
  /** @type {string[]} */
  const warnings = [];
  if (!hasActivity) warnings.push("Falta registrar actividad de la atención antes del cierre.");
  if (diagnoses.length > 0 && !hasPrincipalDx) {
    warnings.push("Ningún diagnóstico está marcado como Principal.");
  }
  if (pendingGesCount > 0) {
    warnings.push(
      `${pendingGesCount} diagnóstico${pendingGesCount === 1 ? "" : "s"} GES/AUGE sin notificación marcada.`
    );
  }
  return { hasActivity, hasPrincipalDx, pendingGesCount, warnings };
}
