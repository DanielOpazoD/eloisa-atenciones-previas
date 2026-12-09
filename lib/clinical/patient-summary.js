/**
 * Deterministic, zero-AI, zero-latency longitudinal patient clinical summary aggregator.
 * Consolidates allergies, morbid antecedents, deduplicated diagnoses, latest active
 * medication regimen (respecting dose updates and suspensions), follow-up controls (OA),
 * and referrals (IC) across loaded encounters.
 */
import {
  toArray,
  cleanText,
  stripAccents,
  formatCompactAge,
  getPrimaryDiagnosisLabel,
} from "./formatters.js";
import { formatOrderPatientName } from "./orders-common.js";
import {
  formatSimplifiedPrescription,
  formatCompactPrescription,
  compactDrugName,
  extractAttentionPlan,
} from "./prescriptions.js";
import { isMedicalAttention } from "./queries.js";

const ACTIVE_MED_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * @typedef {{
 *   patientName?: string,
 *   rutFormatted?: string,
 *   rutRaw?: string,
 *   ageText?: string,
 *   sexLabel?: string,
 * }} PatientSummaryContextInput
 */

/** @param {unknown} raw @returns {string} */
function normalizeKey(raw) {
  return stripAccents(cleanText(raw)).replace(/[^a-z0-9]+/g, " ").trim();
}

/** @param {{ descripcion?: unknown, observacion?: unknown } | null | undefined} p @returns {string} */
function extractDrugBaseKey(p) {
  const simplified = formatSimplifiedPrescription(p);
  const head = simplified.includes(":") ? simplified.split(":")[0] : simplified;
  const compact = compactDrugName(head);
  // Strip trailing numeric dose/strength tokens so dose escalations (50 mg -> 100 mg) dedupe cleanly
  const base = compact
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|g|gr|ml|ui|u|%|meq)\b.*$/i, "")
    .trim();
  return normalizeKey(base || compact || head);
}

/**
 * Builds a structured longitudinal clinical summary across a patient's loaded encounters,
 * optionally enriched with Rayen's longitudinal `FarmacoEnUso` registry.
 * @param {import("./types.js").Attention[]} attentions
 * @param {{
 *   patientContext?: PatientSummaryContextInput | null,
 *   isFullHistory?: boolean,
 *   rangeDays?: number,
 *   farmacosEnUso?: readonly unknown[] | null,
 * }} [opts]
 */
export function buildPatientLongitudinalSummary(
  attentions,
  { patientContext = null, isFullHistory = false, rangeDays = 0, farmacosEnUso = [] } = {}
) {
  const clinicalList = toArray(attentions)
    .filter((a) => a && !a.isScheduledOnly)
    .sort((a, b) => Number(b.fechaTs || 0) - Number(a.fechaTs || 0));

  const firstAny = clinicalList[0] || toArray(attentions)[0] || null;
  const fullName = cleanText(patientContext?.patientName || firstAny?.patientName) || "Paciente";
  const cleanName = formatOrderPatientName(fullName) || fullName;
  const rutFormatted = cleanText(patientContext?.rutFormatted || firstAny?.rutFormatted);
  const rutRaw = cleanText(patientContext?.rutRaw || firstAny?.rutRaw);
  const ageText = cleanText(patientContext?.ageText || firstAny?.ageText);
  const compactAge = formatCompactAge(ageText);
  const sexLabel = cleanText(patientContext?.sexLabel || firstAny?.sexLabel);

  const validDates = clinicalList.filter((a) => a.fechaShort);
  const newestDate = validDates[0]?.fechaShort || "";
  const oldestDate = validDates[validDates.length - 1]?.fechaShort || "";
  const newestTs = Number(clinicalList[0]?.fechaTs || 0);
  const medicalCount = clinicalList.filter((a) => isMedicalAttention(a)).length;

  // 1. Allergies & Antecedents (deduplicated across encounters, newest first)
  /** @type {Map<string, { text: string, date: string }>} */
  const allergyMap = new Map();
  /** @type {Map<string, { text: string, date: string }>} */
  const morbidMap = new Map();
  /** @type {Map<string, { text: string, date: string }>} */
  const surgicalMap = new Map();

  /** @param {Map<string, { text: string, date: string }>} map @param {readonly (import("./types.js").TextClinicalItem | string)[] | null | undefined} items @param {string} date */
  const collectTextMap = (map, items, date) => {
    for (const item of toArray(items)) {
      const label = cleanText(typeof item === "string" ? item : item?.text);
      if (!label) continue;
      const key = normalizeKey(label);
      if (!key || map.has(key)) continue;
      map.set(key, { text: label, date });
    }
  };

  // 2. Consolidated Diagnoses (newest first, tracking recurrence count & GES/ENO flags)
  /** @type {Map<string, { label: string, lastDate: string, lastTs: number, count: number, esAuge: boolean, esENO: boolean }>} */
  const dxMap = new Map();

  // 3. Medications (newest dose per drug base key; explicitly suspended drugs excluded if suspended >= last active)
  /** @type {Map<string, { compact: string, full: string, date: string, ts: number, isExternal: boolean, tipo: string, fromFarmacoEnUso?: boolean }>} */
  const activeMedMap = new Map();
  /** @type {Map<string, { compact: string, full: string, date: string, ts: number }>} */
  const suspendedMedMap = new Map();
  let rxEncounterCount = 0;

  // 4. Follow-up controls (OA) & Interconsultations (IC)
  /** @type {{ motivo: string, fechaSugerida: string, cuantosDiasMas: number, prioridadAlta: boolean, emittedDate: string } | null} */
  let latestControl = null;
  /** @type {Map<string, { descripcion: string, fecha: string, tieneContrarreferencias: boolean }>} */
  const icMap = new Map();
  /** @type {{ fechaShort: string, tipoDeAtencion: string, motivo: string, plan: string } | null} */
  let latestMedical = null;

  for (const att of clinicalList) {
    const attDate = att.fechaShort || "";
    const attTs = Number(att.fechaTs || 0);

    collectTextMap(allergyMap, att.antecedentes?.alergias, attDate);
    collectTextMap(morbidMap, att.antecedentes?.medicos, attDate);
    collectTextMap(surgicalMap, att.antecedentes?.quirurgicos, attDate);

    for (const d of toArray(att.diagnosticos)) {
      const label = getPrimaryDiagnosisLabel(d);
      if (!label) continue;
      const key = normalizeKey(label);
      if (!key) continue;
      const existing = dxMap.get(key);
      if (!existing) {
        dxMap.set(key, {
          label,
          lastDate: attDate,
          lastTs: attTs,
          count: 1,
          esAuge: Boolean(d.esAuge),
          esENO: Boolean(d.esENO),
        });
      } else {
        existing.count += 1;
        existing.esAuge = existing.esAuge || Boolean(d.esAuge);
        existing.esENO = existing.esENO || Boolean(d.esENO);
      }
    }

    // Track latest medical encounter trajectory
    if (!latestMedical && isMedicalAttention(att)) {
      const plan = extractAttentionPlan(att);
      const motivo = cleanText(att.anamnesis?.[0]?.motivo);
      if (motivo || plan || att.diagnosticos?.length) {
        latestMedical = {
          fechaShort: attDate,
          tipoDeAtencion: cleanText(att.tipoDeAtencion),
          motivo,
          plan,
        };
      }
    }

    // Prescriptions: consider encounters within 12 months of newest visit OR the latest 3 rx-bearing visits
    const prescList = toArray(att.prescripciones);
    const txList = toArray(att.tratamientoPaciente);
    const hasAnyMed = prescList.length > 0 || txList.length > 0;
    const withinMedWindow =
      rxEncounterCount < 3 ||
      (newestTs > 0 && attTs > 0 && newestTs - attTs <= ACTIVE_MED_WINDOW_MS);

    if (hasAnyMed && withinMedWindow) {
      rxEncounterCount += 1;
      for (const p of prescList) {
        const key = extractDrugBaseKey(p);
        if (!key) continue;
        const compact = formatCompactPrescription(p);
        const full = formatSimplifiedPrescription(p);
        if (!compact && !full) continue;

        if (p.suspendido) {
          if (!suspendedMedMap.has(key)) {
            suspendedMedMap.set(key, { compact: compact || full, full: full || compact, date: attDate, ts: attTs });
          }
          continue;
        }

        // Skip if explicitly suspended on a date >= this prescription
        const susp = suspendedMedMap.get(key);
        if (susp && susp.ts >= attTs) continue;

        if (!activeMedMap.has(key)) {
          activeMedMap.set(key, {
            compact: compact || full,
            full: full || compact,
            date: attDate,
            ts: attTs,
            isExternal: Boolean(p.esExterna),
            tipo: cleanText(p.receta?.tipo),
          });
        }
      }

      for (const t of txList) {
        const synth = { descripcion: t?.text, observacion: t?.extra };
        const key = extractDrugBaseKey(synth);
        if (!key || activeMedMap.has(key) || suspendedMedMap.has(key)) continue;
        const compact = formatCompactPrescription(synth);
        const full = formatSimplifiedPrescription(synth);
        if (!compact && !full) continue;
        activeMedMap.set(key, {
          compact: compact || full,
          full: full || compact,
          date: attDate,
          ts: attTs,
          isExternal: false,
          tipo: "Tratamiento",
        });
      }
    }

    // Latest OA control
    if (!latestControl) {
      const oa = toArray(att.ordenAtencionInterna)[0];
      if (oa) {
        latestControl = {
          motivo: cleanText(oa.motivo),
          fechaSugerida: cleanText(oa.fechaSugerida),
          cuantosDiasMas: Number(oa.cuantosDiasMas || 0),
          prioridadAlta: Boolean(oa.prioridadAlta),
          emittedDate: attDate,
        };
      }
    }

    // Interconsultations (deduplicated)
    for (const ic of toArray(att.especialidadesDerivadas)) {
      const desc = cleanText(ic?.descripcion);
      const key = normalizeKey(desc);
      if (!key) continue;
      if (!icMap.has(key)) {
        icMap.set(key, {
          descripcion: desc,
          fecha: attDate,
          tieneContrarreferencias: Boolean(ic.tieneContrarreferencias),
        });
      } else if (ic.tieneContrarreferencias) {
        const existingIc = icMap.get(key);
        if (existingIc) existingIc.tieneContrarreferencias = true;
      }
    }
  }

  // Merge longitudinal Rayen `FarmacoEnUso` items (captures chronic renewals outside loaded date range
  // or prescribed by other clinicians) without resurrecting drugs explicitly suspended more recently.
  /** @type {Record<string, unknown>[]} */
  const sortedInUse = toArray(farmacosEnUso)
    .filter(
      /** @returns {item is Record<string, unknown>} */ (item) => {
        if (!item || typeof item !== "object") return false;
        const rec = /** @type {Record<string, unknown>} */ (item);
        return !rec.esBorrado && Boolean(cleanText(rec.descripcion || rec.Descripcion));
      }
    )
    .sort((a, b) => Number(b.fechaTs || 0) - Number(a.fechaTs || 0));

  for (const item of sortedInUse) {
    const desc = cleanText(item.descripcion || item.Descripcion);
    if (!desc) continue;
    const synth = {
      descripcion: desc,
      observacion: "",
      esExterna: Boolean(item.isExternal || Number(item.idTipoReceta || item.IdTipoReceta) === 1),
    };
    const key = extractDrugBaseKey(synth);
    if (!key) continue;
    const compact = formatCompactPrescription(synth);
    const full = formatSimplifiedPrescription(synth);
    if (!compact && !full) continue;

    const itemTs = Number(item.fechaTs || 0);
    const itemDate = cleanText(item.fechaShort);

    // Respect explicit suspension if recorded on a date >= FarmacoEnUso prescription date
    const susp = suspendedMedMap.get(key);
    if (susp && (susp.ts >= itemTs || itemTs === 0)) continue;

    const existing = activeMedMap.get(key);
    if (!existing) {
      activeMedMap.set(key, {
        compact: compact || full,
        full: full || compact,
        date: itemDate,
        ts: itemTs,
        isExternal: synth.esExterna,
        tipo: "En uso",
        fromFarmacoEnUso: true,
      });
    } else if (itemTs > 0 && existing.ts > 0 && itemTs > existing.ts) {
      // FarmacoEnUso carries a newer prescription than the encounters in the current loaded window
      activeMedMap.set(key, {
        compact: compact || full,
        full: full || compact,
        date: itemDate || existing.date,
        ts: itemTs,
        isExternal: synth.esExterna,
        tipo: "En uso",
        fromFarmacoEnUso: true,
      });
    }
  }

  return {
    patient: {
      cleanName,
      fullName,
      rutFormatted,
      rutRaw,
      ageText,
      compactAge,
      sexLabel,
    },
    meta: {
      totalEncounters: clinicalList.length,
      medicalEncounters: medicalCount,
      newestDate,
      oldestDate,
      isFullHistory: Boolean(isFullHistory),
      rangeDays: Number(rangeDays || 0),
    },
    allergies: Array.from(allergyMap.values()),
    antecedentes: {
      medicos: Array.from(morbidMap.values()),
      quirurgicos: Array.from(surgicalMap.values()),
    },
    diagnoses: Array.from(dxMap.values()),
    medications: {
      active: Array.from(activeMedMap.values()),
      suspended: Array.from(suspendedMedMap.entries())
        .filter(([key, s]) => {
          const act = activeMedMap.get(key);
          return !act || s.ts >= act.ts;
        })
        .map(([, s]) => s),
    },
    followUp: {
      latestControl,
      interconsultations: Array.from(icMap.values()),
      latestMedical,
    },
  };
}

/**
 * Formats a longitudinal patient summary into clean plain text ready for clinical charts,
 * referrals, or hospital handoff notes.
 * @param {ReturnType<typeof buildPatientLongitudinalSummary>} summary
 * @param {{ format?: "clinical" | "brief" }} [opts]
 * @returns {string}
 */
export function formatPatientSummaryText(summary, { format = "clinical" } = {}) {
  if (!summary) return "";
  const { patient, meta, allergies, antecedentes, diagnoses, medications, followUp } = summary;

  const allergyLine = allergies.map((a) => a.text).join(", ");
  const dxLine = diagnoses
    .slice(0, 12)
    .map((d) => `${d.label}${d.esAuge ? " (GES)" : ""}${d.esENO ? " (ENO)" : ""}`)
    .join(", ");
  const medLine = medications.active.map((m) => m.compact).join(", ");
  const icLine = followUp.interconsultations
    .slice(0, 6)
    .map((ic) => (ic.fecha ? `${ic.descripcion} (${ic.fecha})` : ic.descripcion))
    .join(", ");

  let oaLine = "";
  if (followUp.latestControl) {
    const c = followUp.latestControl;
    const when = c.fechaSugerida
      ? `sugerido ${c.fechaSugerida}`
      : c.cuantosDiasMas > 0
      ? `en ${c.cuantosDiasMas} días`
      : "";
    oaLine = [c.motivo || "Control médico", when, c.emittedDate ? `emitido ${c.emittedDate}` : ""]
      .filter(Boolean)
      .join(" · ");
  }

  if (format === "brief") {
    const parts = [];
    if (allergyLine) parts.push(`Alergias: ${allergyLine}.`);
    if (dxLine) parts.push(`Dx: ${dxLine}.`);
    if (medLine) parts.push(`Fármacos: ${medLine}.`);
    if (icLine) parts.push(`IC: ${icLine}.`);
    if (oaLine) parts.push(`Próx. control: ${oaLine}.`);
    return parts.join(" ").trim();
  }

  const headerParts = [patient.cleanName];
  const demo = [patient.compactAge, patient.sexLabel ? patient.sexLabel[0] : ""]
    .filter(Boolean)
    .join(", ");
  if (demo) headerParts.push(`(${demo})`);
  if (patient.rutFormatted) headerParts.push(`· RUN ${patient.rutFormatted}`);

  const lines = [`RESUMEN CLÍNICO — ${headerParts.join(" ")}`];
  if (meta.totalEncounters > 0) {
    const span =
      meta.oldestDate && meta.newestDate && meta.oldestDate !== meta.newestDate
        ? ` (${meta.oldestDate} – ${meta.newestDate})`
        : meta.newestDate
        ? ` (${meta.newestDate})`
        : "";
    lines.push(
      `Historial revisado: ${meta.totalEncounters} ${
        meta.totalEncounters === 1 ? "atención" : "atenciones"
      }${span}`
    );
  }

  const body = [];
  if (allergyLine) body.push(`Alergias: ${allergyLine}`);
  if (antecedentes.medicos.length) {
    body.push(`Antecedentes mórbidos: ${antecedentes.medicos.map((a) => a.text).join(", ")}`);
  }
  if (antecedentes.quirurgicos.length) {
    body.push(`Antecedentes quirúrgicos: ${antecedentes.quirurgicos.map((a) => a.text).join(", ")}`);
  }
  if (dxLine) body.push(`Diagnósticos: ${dxLine}`);
  if (medLine) body.push(`Fármacos vigentes: ${medLine}`);
  if (icLine) body.push(`Interconsultas: ${icLine}`);
  if (oaLine) body.push(`Último control (OA): ${oaLine}`);

  if (body.length) {
    lines.push("", ...body);
  }

  return lines.join("\n").trim();
}
