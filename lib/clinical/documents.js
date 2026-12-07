/**
 * Emitted printable/downloadable PDF document extraction for an encounter.
 */
import { cleanText, sanitizeFilePart, toArray } from "./formatters.js";
import { sanitizeRecetaEstado, getRecipeDurationLabel } from "./prescriptions.js";

/** @import { Attention, EmittedDocument } from "./types.js" */

/** @param {Attention | null | undefined} att @returns {EmittedDocument[]} */
export function getEmittedDocuments(att) {
  if (!att) return [];
  /** @type {EmittedDocument[]} */
  const docs = [];
  const dateSlug = cleanText(att.fechaShort || "").replace(/-/g, "");
  const nameSlug = sanitizeFilePart(att.patientName || "paciente");

  const recetasList = toArray(att.recetas);
  for (const r of recetasList) {
    if (!(r.id > 0)) continue;
    const estado = sanitizeRecetaEstado(r.estado);
    const tags = [
      r.tipo || "Receta",
      estado,
      r.esExterna ? "Externa" : "",
      r.esHearts ? "HEARTS" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const fechaEmision = cleanText(r.fechaGeneracion) || cleanText(att.fechaShort);
    const duracion = getRecipeDurationLabel(r, att.prescripciones, recetasList.length);
    const sub = [
      fechaEmision ? `Emitida: ${fechaEmision}` : "",
      duracion ? `Duración: ${duracion}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    docs.push({
      kind: "receta",
      code: "Rx",
      id: r.id,
      attId: att.id,
      idCita: att.idCita,
      idUsuario: att.idUsuario || 0,
      esExterna: Boolean(r.esExterna),
      fechaEmision,
      duracion,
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
      sublabel: sanitizeRecetaEstado(pd.estado),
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
