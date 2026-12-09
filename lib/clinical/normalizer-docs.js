/**
 * Document, prescription, attachment, order, referral, urgency, and
 * antecedentes normalization & merge helpers for `lib/clinical/normalizer.js`.
 * Pure ESM, zero DOM/Chrome dependencies, zero explicit `any`.
 */
import {
  toArray,
  cleanText,
  stripAccents,
  formatDisplayDate,
  formatDisplayDateTime,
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
  normalizeTextItems,
  dedupeItems,
} from "./normalizer-sections.js";

/** @import { Antecedentes, Prescription, Receta, TextClinicalItem } from "./types.js" */

/** @typedef {Record<string, unknown>} UnknownRecord */
/** @typedef {{ id: number, motivo: string, historia: string, etapa: string }} AnamnesisEntry */

const CATEGORIZACION_LABELS = Object.freeze(["Ninguna", "C1", "C2", "C3", "C4", "C5"]);

/** @param {TextClinicalItem} x */
export function textClinicalItemKey(x) {
  return stripAccents(`${x.text}|${x.extra}`);
}

/**
 * Normalizes prescriptions and recipes belonging to an encounter, dropping recipes
 * explicitly stamped with a different `IdAtencion`.
 * @param {unknown} rawPrescripciones
 * @param {unknown} rawRecetasInput
 * @param {number} attId
 * @returns {{ prescripciones: Prescription[], recetas: Receta[] }}
 */
export function normalizeAttentionPrescriptionsAndRecetas(rawPrescripciones, rawRecetasInput, attId) {
  const rawRecetas = toArray(rawRecetasInput).filter((rawR) => {
    const r = asRecord(rawR);
    const rAttId = Number(r.IdAtencion ?? r.idAtencion ?? 0);
    return !(attId > 0 && rAttId > 0 && rAttId !== attId);
  });
  const prescripciones = normalizePrescripciones(rawPrescripciones, rawRecetas);
  const recetas = ensureRecetasFromPrescripciones(normalizeRecetas(rawRecetas), prescripciones);
  return { prescripciones, recetas };
}

/**
 * Deduplicates and merges two prescription/recipe pairs (primary taking precedence)
 * and synthesizes any missing recipe headers referenced by prescriptions.
 * @param {readonly Prescription[]} primaryPresc
 * @param {readonly Prescription[]} secondaryPresc
 * @param {readonly Receta[]} primaryRecetas
 * @param {readonly Receta[]} secondaryRecetas
 * @returns {{ prescripciones: Prescription[], recetas: Receta[] }}
 */
export function mergePrescriptionsAndRecetas(
  primaryPresc,
  secondaryPresc,
  primaryRecetas,
  secondaryRecetas
) {
  const prescripciones = dedupeItems(
    primaryPresc,
    secondaryPresc,
    (x) => stripAccents(`${x.descripcion}|${x.observacion}`)
  );
  const recetas = ensureRecetasFromPrescripciones(
    dedupeItems(
      primaryRecetas,
      secondaryRecetas,
      (r) => (r.id > 0 ? `ID:${r.id}` : stripAccents(`${r.tipo}|${r.estado}`))
    ),
    prescripciones
  );
  return { prescripciones, recetas };
}

/**
 * Normalizes encounter-level Rayen attachment arrays (`ArchivosAdjunto` / `ArchivosAdjuntos`).
 * @param {UnknownRecord} raw
 * @param {{ idAtencion?: number, idNodo?: number, idUsuario?: number, fechaRaw?: string }} ctx
 */
export function normalizeRawEncounterAttachments(raw, ctx) {
  return normalizeEncounterAttachments(
    raw.ArchivosAdjunto || raw.archivosAdjunto || raw.ArchivosAdjuntos || raw.archivosAdjuntos,
    ctx
  );
}

/**
 * Deduplicates normalized encounter attachments by lowercased `pathAzure`.
 * @template {{ pathAzure?: string }} T
 * @param {readonly T[] | null | undefined} primary
 * @param {readonly T[] | null | undefined} secondary
 * @returns {T[]}
 */
export function dedupeEncounterAttachments(primary, secondary) {
  return dedupeItems(
    Array.isArray(primary) ? primary : [],
    Array.isArray(secondary) ? secondary : [],
    (a) => String(a?.pathAzure || "").toLowerCase()
  );
}

/**
 * @param {unknown} list
 * @param {{ detailMode?: boolean }} [opts]
 */
export function normalizeActividades(list, { detailMode = false } = {}) {
  return toArray(list)
    .map((rawA) => {
      const a = asRecord(rawA);
      return {
        id: Number(a.Id || 0),
        descripcion: detailMode
          ? cleanText(a.Actividad || a.Descripcion)
          : cleanText(a.Descripcion || a.Actividad),
        cantidad: Number(a.Cantidad || 1),
        instrumento: detailMode ? "" : cleanText(a.Instrumento),
        detalle: toArray(a.Detalle).map(cleanText).filter(Boolean),
      };
    })
    .filter((a) => Boolean(a.descripcion));
}

/** @param {unknown} list */
export function normalizeFuncionarios(list) {
  return toArray(list)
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
}

/** @param {unknown} list */
export function normalizePruebasDiagnosticas(list) {
  return toArray(list)
    .map((rawP) => {
      const p = asRecord(rawP);
      return {
        id: Number(p.Id || p.id || 0),
        descripcion: cleanText(p.Descripcion),
        estado: sanitizeRecetaEstado(p.Estado),
      };
    })
    .filter((p) => Boolean(p.descripcion));
}

/**
 * @param {unknown} rawEspecialidades
 * @param {unknown} rawSolicitudes
 */
export function normalizeEspecialidadesDerivadas(rawEspecialidades, rawSolicitudes) {
  return dedupeItems(
    toArray(rawEspecialidades)
      .map((rawE) => {
        const e = asRecord(rawE);
        return {
          id: Number(e.Id || e.id || 0),
          descripcion: cleanText(e.Descripcion || e.Solicitud),
          tieneContrarreferencias: Boolean(e.TieneContrarreferencias),
        };
      })
      .filter((e) => Boolean(e.descripcion)),
    toArray(rawSolicitudes)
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
}

/** @param {unknown} rawDeriv */
export function normalizeDetailDerivaciones(rawDeriv) {
  return toArray(rawDeriv)
    .map((rawD) => {
      const d = asRecord(rawD);
      return {
        id: Number(d.Id || d.IdSolicitud || 0),
        descripcion: cleanText(d.Solicitud || d.Descripcion),
        tieneContrarreferencias: false,
      };
    })
    .filter((d) => Boolean(d.descripcion));
}

/** @param {unknown} list */
export function normalizeEnmendaciones(list) {
  return toArray(list)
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
}

/** @param {unknown} list @returns {string[]} */
export function normalizeLicencias(list) {
  return toArray(list)
    .map((rawL) => {
      const l = asRecord(rawL);
      return cleanText(l.Descripcion || l.NumeroLicencia || l.TipoLicencia);
    })
    .filter(Boolean);
}

/** @param {unknown} list */
export function normalizeOrdenesLaboratorio(list) {
  return toArray(list)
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
}

/** @param {UnknownRecord} raw @returns {Antecedentes} */
export function normalizeAntecedentes(raw) {
  return {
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
}

/**
 * @param {Antecedentes} base
 * @param {Antecedentes} extra
 * @returns {Antecedentes}
 */
export function mergeAntecedentesFromNormalized(base, extra) {
  /** @param {readonly TextClinicalItem[]} a @param {readonly TextClinicalItem[]} b */
  const mergeAnt = (a, b) => dedupeItems(a, b, textClinicalItemKey);
  return {
    alergias: mergeAnt(base.alergias, extra.alergias),
    medicos: mergeAnt(base.medicos, extra.medicos),
    quirurgicos: mergeAnt(base.quirurgicos, extra.quirurgicos),
    familiares: mergeAnt(base.familiares, extra.familiares),
    habitos: mergeAnt(base.habitos, extra.habitos),
    factoresRiesgo: mergeAnt(base.factoresRiesgo, extra.factoresRiesgo),
    acuerdos: base.acuerdos || [],
  };
}

/**
 * @param {Antecedentes} base
 * @param {UnknownRecord} detail
 * @returns {Antecedentes}
 */
export function mergeAntecedentesFromDetail(base, detail) {
  /** @param {readonly TextClinicalItem[]} items @param {unknown} raw */
  const mergeTxt = (items, raw) =>
    dedupeItems(items, normalizeTextItems(raw, ["Descripcion"]), textClinicalItemKey);

  return {
    alergias: mergeTxt(base.alergias, detail.Alergias),
    medicos: mergeTxt(base.medicos, detail.MorbidosPersonalesMedicos),
    quirurgicos: mergeTxt(base.quirurgicos, detail.MorbidosPersonalesQuirurgicos),
    familiares: mergeTxt(base.familiares, detail.MorbidosFamiliares),
    habitos: mergeTxt(base.habitos, detail.Habitos),
    factoresRiesgo: mergeTxt(base.factoresRiesgo, detail.FactoresRiesgos),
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
}

/** @param {unknown} list */
export function normalizeEvolucionUrgencia(list) {
  return toArray(list)
    .map((rawEv) => {
      const ev = asRecord(rawEv);
      return {
        fecha: formatDisplayDateTime(ev.Fecha),
        funcionario: cleanText(ev.NombreFuncionario),
        texto: cleanText(ev.HistoriaEnfermedad),
      };
    })
    .filter((ev) => Boolean(ev.texto));
}

/** @param {unknown} list */
export function normalizeCategorizacionUrgencia(list) {
  return toArray(list)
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
}

/**
 * Merges incoming anamnesis entries onto an existing encounter's anamnesis list.
 * @param {readonly AnamnesisEntry[]} baseList
 * @param {readonly AnamnesisEntry[]} extraList
 * @param {{ preferDetail?: boolean }} [opts]
 * @returns {AnamnesisEntry[]}
 */
export function mergeAnamnesisEntries(baseList, extraList, { preferDetail = false } = {}) {
  if (!extraList.length) return [...baseList];
  if (!baseList.length) return [...extraList];
  return baseList.map((existing, idx) => {
    const incoming = extraList[idx] || extraList[0];
    const takeIncomingHistoria = preferDetail
      ? Boolean(incoming.historia && incoming.historia.length >= existing.historia.length)
      : Boolean(incoming.historia && incoming.historia.length > existing.historia.length);
    return {
      ...existing,
      motivo: existing.motivo || incoming.motivo,
      historia: takeIncomingHistoria ? incoming.historia : existing.historia,
      etapa: preferDetail
        ? incoming.etapa || existing.etapa
        : existing.etapa || incoming.etapa,
    };
  });
}
