/**
 * Section-level Rayen record normalizers extracted from `lib/clinical/normalizer.js`.
 * Pure ESM, zero DOM/Chrome dependencies, zero explicit `any`.
 */
import Contracts from "./contracts.js";
import { isPlainRecord } from "./coercion.js";
import {
  toArray,
  cleanText,
  stripAccents,
  isEmptyRayenDate,
  formatDisplayDate,
  formatDisplayDateTime,
  stripDiagnosisStatus,
} from "./formatters.js";
import { sanitizeRecetaEstado } from "./prescriptions.js";

/** @import { ClinicalFormRecord, ClinicalFormSubcategory, TextClinicalItem } from "./types.js" */

/** @typedef {Record<string, unknown>} UnknownRecord */

/** @type {Readonly<Record<number, string>>} */
const ETAPA_LABELS = Object.freeze({ 1: "Embarazada", 2: "Puérpera" });

/** @param {unknown} val @returns {UnknownRecord} */
export function asRecord(val) {
  return isPlainRecord(val) ? val : {};
}

/** @param {unknown} raw @returns {number} */
export function extractUserIdFromAttention(raw) {
  if (!isPlainRecord(raw)) return 0;
  const direct = Contracts.extractUserIdFromRecord(raw);
  if (direct > 0) return direct;

  for (const rawO of toArray(raw.OrdenAtencionInterna || raw.ordenAtencionInterna)) {
    const o = asRecord(rawO);
    const uid = Number(o.IdUsuarioAps ?? o.idUsuarioAps ?? 0);
    if (uid > 0) return uid;
  }
  return 0;
}

/**
 * @param {unknown} list
 * @returns {Array<{ id: number, motivo: string, historia: string, etapa: string }>}
 */
export function normalizeAnamnesisList(list) {
  return toArray(list)
    .map((rawItem) => {
      const item = asRecord(rawItem);
      const motivo = cleanText(item.MotivoConsulta || item.motivoConsulta);
      const historia = cleanText(
        item.HistoriaEnfermedadActual ||
          item.historiaEnfermedadActual ||
          item.HistoriaEnfermedad ||
          item.historiaEnfermedad
      );
      const etapaCode = Number(item.Etapa || item.etapa || 0);
      const etapaParts = [];
      if (ETAPA_LABELS[etapaCode]) etapaParts.push(ETAPA_LABELS[etapaCode]);
      if (item.EdadGestacional) etapaParts.push(`${String(item.EdadGestacional)} sem EG`);
      if (item.LactanciaMaterna) etapaParts.push("Lactancia materna");
      return {
        id: Number(item.Id || item.id || 0),
        motivo,
        historia,
        etapa: etapaParts.join(" · "),
      };
    })
    .filter((a) => Boolean(a.motivo || a.historia || a.etapa));
}

/**
 * @param {unknown} list
 * @returns {Array<{ id: number, label: string, clasificacion: string, descripcion: string, esAuge: boolean, esENO: boolean }>}
 */
export function normalizeDiagnosticos(list) {
  const seen = new Set();
  /** @type {Array<{ id: number, label: string, clasificacion: string, descripcion: string, esAuge: boolean, esENO: boolean }>} */
  const out = [];
  for (const rawD of toArray(list)) {
    const d = asRecord(rawD);
    const clasificacion = stripDiagnosisStatus(
      d.DescripcionClasificacion || d.descripcionClasificacion
    );
    const descripcion = stripDiagnosisStatus(
      d.DescripcionDiagnostico || d.descripcionDiagnostico || d.Diagnostico
    );
    const label = descripcion || clasificacion;
    if (!label) continue;

    const key = stripAccents(label);
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({
      id: Number(d.Id || d.IdDiagnosticoAtencion || 0),
      label,
      clasificacion,
      descripcion,
      esAuge: Boolean(d.EsAuge),
      esENO: Boolean(d.EsENO),
    });
  }
  return out;
}

/**
 * @param {unknown} list
 * @param {string[]} [primaryKeys]
 * @returns {TextClinicalItem[]}
 */
export function normalizeTextItems(list, primaryKeys = ["Descripcion"]) {
  /** @type {TextClinicalItem[]} */
  const out = [];
  for (const item of toArray(list)) {
    if (typeof item === "string") {
      const text = cleanText(item);
      if (text) out.push({ id: 0, text, extra: "", fecha: "" });
      continue;
    }
    if (!isPlainRecord(item)) continue;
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

/**
 * @param {unknown} list
 * @param {number} [attId]
 * @returns {Array<{ id: number, motivo: string, cuantosDiasMas: number, fechaSugerida: string, prioridadAlta: boolean }>}
 */
export function normalizeOrdenAtencionInterna(list, attId = 0) {
  return toArray(list)
    .map(asRecord)
    .filter((o) => {
      if (o.EsBorrado) return false;
      const oAttId = Number(o.IdAtencion ?? o.idAtencion ?? 0);
      return !(attId > 0 && oAttId > 0 && oAttId !== attId);
    })
    .map((o) => ({
      id: Number(o.Id || o.id || 0),
      motivo: cleanText(o.Motivo),
      cuantosDiasMas: Number(o.CuantosDiasMas || 0),
      fechaSugerida: formatDisplayDate(o.FechaSugerida),
      prioridadAlta: Boolean(o.PrioridadAlta),
    }))
    .filter((o) => o.id > 0 || Boolean(o.motivo) || Boolean(o.fechaSugerida) || o.cuantosDiasMas > 0);
}

/**
 * @param {unknown} subcats
 * @returns {ClinicalFormSubcategory[]}
 */
function extractFormSubcats(subcats) {
  /** @type {ClinicalFormSubcategory[]} */
  const out = [];
  for (const rawSc of toArray(subcats)) {
    const sc = asRecord(rawSc);
    const campos = toArray(sc.Campos)
      .map((rawC) => {
        const c = asRecord(rawC);
        let val = cleanText(c.Valor);
        if (val && (c.TipoDato === 4 || c.TipoDato === 5)) {
          const formatted =
            c.TipoDato === 4 ? formatDisplayDate(val) : formatDisplayDateTime(val);
          if (formatted) val = formatted;
        }
        return { etiqueta: cleanText(c.Etiqueta), valor: val };
      })
      .filter((c) => Boolean(c.etiqueta || c.valor));

    const children = extractFormSubcats(sc.SubCategorias);
    if (campos.length || children.length) {
      out.push({ nombre: cleanText(sc.Nombre), campos, subcategorias: children });
    }
  }
  return out;
}

/**
 * @param {unknown} list
 * @returns {ClinicalFormRecord[]}
 */
export function normalizeFormularios(list) {
  return toArray(list)
    .map((rawF) => {
      const f = asRecord(rawF);
      const fechas = [];
      if (!isEmptyRayenDate(f.FechaSolicitud)) {
        fechas.push(`Solicitud: ${formatDisplayDate(f.FechaSolicitud)}`);
      }
      if (!isEmptyRayenDate(f.FechaTomaExamen)) {
        fechas.push(`Toma: ${formatDisplayDate(f.FechaTomaExamen)}`);
      }
      if (!isEmptyRayenDate(f.FechaResultado)) {
        fechas.push(`Resultado: ${formatDisplayDate(f.FechaResultado)}`);
      }
      if (!isEmptyRayenDate(f.FechaRegistro)) {
        fechas.push(`Registro: ${formatDisplayDate(f.FechaRegistro)}`);
      }
      const categoria = asRecord(f.Categoria);
      return {
        nombre: cleanText(f.NombreFormulario) || "Formulario clínico",
        fechas: fechas.join(" | "),
        secciones: extractFormSubcats(categoria.SubCategorias),
      };
    })
    .filter((f) => f.secciones.length > 0 || Boolean(f.nombre));
}

/**
 * @template T
 * @param {readonly T[]} baseList
 * @param {readonly T[]} extraList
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
