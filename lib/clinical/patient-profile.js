/**
 * Pure normalizers for Rayen patient demographic extras (`inscripcion/usuarioAps`)
 * and external clinical attachments (`General/GestorDocumento`).
 *
 * Explicit clinical rules:
 *  - Extracts Previsión (FONASA A/B/C/D, ISAPRE, PRAIS) and contact phone numbers.
 *  - Intentionally NEVER maps `NumeroDeFicha` into clinical order drafts (`ficha` stays empty).
 *  - Filters out deleted attachments and sorts active ones newest-first.
 */
import { isPlainRecord } from "./coercion.js";
import {
  toArray,
  cleanText,
  stripAccents,
  parseRayenDate,
  formatDisplayDate,
} from "./formatters.js";

/**
 * @typedef {{
 *   category: string,
 *   label: string,
 *   shortLabel: string,
 *   tone: string,
 *   isSpecific: boolean,
 * }} ClinicalAttachmentStudyType
 * @typedef {{
 *   id: number,
 *   idNodo: number,
 *   idAtencion: number,
 *   idUsuario: number,
 *   fileName: string,
 *   pathAzure: string,
 *   fechaRaw: string,
 *   fechaTs: number,
 *   fechaShort: string,
 *   origen: string,
 *   comentario: string,
 *   sizeKb: number,
 *   sizeLabel: string,
 *   restricted: boolean,
 *   isPdf: boolean,
 *   isImage: boolean,
 *   studyType: ClinicalAttachmentStudyType,
 * }} NormalizedClinicalAttachment
 */

/** @param {unknown} rawDesc @param {number} [countryCode] @param {number} [areaCode] @returns {string} */
function formatChileanPhone(rawDesc, countryCode = 0, areaCode = 0) {
  const cleaned = cleanText(rawDesc).replace(/[^\d+]/g, "");
  if (!cleaned) return "";

  const digits = cleaned.replace(/\D/g, "");
  if (digits.length < 6) return "";

  // Already has country code 56 (e.g. +56912345678 or 56912345678)
  if (digits.startsWith("56") && digits.length >= 10) {
    const rest = digits.slice(2);
    if (rest.length === 9 && rest.startsWith("9")) {
      return `+56 9 ${rest.slice(1, 5)} ${rest.slice(5)}`;
    }
    return `+56 ${rest}`;
  }

  const area = Number(areaCode || 0);
  const country = Number(countryCode || 0);

  // 9-digit Chilean mobile (9XXXXXXXX)
  if (digits.length === 9 && digits.startsWith("9")) {
    return `+56 9 ${digits.slice(1, 5)} ${digits.slice(5)}`;
  }

  // 8-digit subscriber + area 9 -> Chilean mobile
  if (digits.length === 8 && area === 9) {
    return `+56 9 ${digits.slice(0, 4)} ${digits.slice(4)}`;
  }

  // 7-8 digits + regional area code (e.g. 32 for Valparaíso / Rapa Nui)
  if (area > 0 && digits.length >= 6 && digits.length <= 8 && !digits.startsWith(String(area))) {
    const prefix = country > 0 ? `+${country}` : "+56";
    return `${prefix} ${area} ${digits}`;
  }

  if (country > 0 && digits.length >= 7) {
    return `+${country} ${digits}`;
  }
  return cleanText(rawDesc);
}

/**
 * Normalizes a Rayen `inscripcion/usuarioAps` record into Previsión (FONASA A/B/C/D, PRAIS)
 * and deduplicated contact phones. Intentionally omits `NumeroDeFicha`.
 * @param {unknown} rawUser
 */
export function normalizePatientProfile(rawUser) {
  const candidate = Array.isArray(rawUser) ? rawUser[0] : rawUser;
  if (!candidate || typeof candidate !== "object") {
    return {
      institucion: "",
      convenio: "",
      fonasaLevel: "",
      prais: false,
      previsionLabel: "",
      phones: /** @type {Array<{ display: string, digits: string, label: string }>} */ ([]),
      primaryPhone: "",
    };
  }
  const u = /** @type {Record<string, unknown>} */ (candidate);
  const instRec = isPlainRecord(u.InstitucionPrevisional) ? u.InstitucionPrevisional : null;
  const convRec = isPlainRecord(u.ConvenioPrevisional) ? u.ConvenioPrevisional : null;

  const institucion = cleanText(instRec?.Nombre);
  const convenio = cleanText(convRec?.Nombre);
  const combinedPrev = `${institucion} ${convenio}`.trim();

  let fonasaLevel = "";
  if (/fonasa/i.test(combinedPrev)) {
    const tramoMatch = convenio.match(/\b([ABCD])\b/i) || combinedPrev.match(/fonasa\s*[-:]?\s*(?:tramo\s*)?([ABCD])\b/i);
    if (tramoMatch && tramoMatch[1]) {
      fonasaLevel = tramoMatch[1].toUpperCase();
    }
  }

  const prais = Boolean(
    u.EsPRAIS === true ||
      u.esPrais === true ||
      /\bprais\b/i.test(combinedPrev) ||
      /\bprais\b/i.test(cleanText(u.Observacion))
  );

  let previsionLabel = "";
  if (fonasaLevel) {
    previsionLabel = `FONASA ${fonasaLevel}`;
  } else if (convenio) {
    previsionLabel = convenio;
  } else if (institucion) {
    previsionLabel = institucion;
  }
  if (prais && !/\bprais\b/i.test(previsionLabel)) {
    previsionLabel = previsionLabel ? `${previsionLabel} · PRAIS` : "PRAIS";
  }

  /** @type {Array<{ display: string, digits: string, label: string }>} */
  const phones = [];
  const seenDigits = new Set();
  const pushPhone = (/** @type {unknown} */ rawDesc, countryCode = 0, areaCode = 0, label = "") => {
    const display = formatChileanPhone(rawDesc, countryCode, areaCode);
    if (!display) return;
    const digits = display.replace(/\D/g, "");
    const tailKey = digits.length >= 8 ? digits.slice(-8) : digits;
    if (!tailKey || seenDigits.has(tailKey)) return;
    seenDigits.add(tailKey);
    phones.push({ display, digits, label: cleanText(label) });
  };

  for (const rawT of toArray(u.Telefonos)) {
    if (!isPlainRecord(rawT) || rawT.Eliminado || rawT.EsBorrado) continue;
    pushPhone(
      rawT.TelefonoDescripcion || rawT.Numero || rawT.Telefono,
      Number(rawT.CodigoPais || 0),
      Number(rawT.CodigoArea || 0),
      cleanText(rawT.EtiquetaTelefono || rawT.NombreContacto)
    );
  }
  if (isPlainRecord(u.DatosDeContacto)) {
    pushPhone(u.DatosDeContacto.Telefono1, 56, 0, "");
    pushPhone(u.DatosDeContacto.Telefono2, 56, 0, "");
  }

  return {
    institucion,
    convenio,
    fonasaLevel,
    prais,
    previsionLabel,
    phones,
    primaryPhone: phones[0]?.display || "",
  };
}

/** @param {unknown} rawKb @returns {string} */
function formatAttachmentSize(rawKb) {
  const kb = Number(rawKb || 0);
  if (!(kb > 0)) return "";
  if (kb >= 1024) {
    return `${(kb / 1024).toFixed(1).replace(".", ",")} MB`;
  }
  return `${Math.round(kb)} KB`;
}

/**
 * Ordered clinical study detection rules (most specific first so e.g.
 * "Holter de presión" never falls into "Holter de ritmo" and "Ecocardiograma"
 * never falls into general "Ecografía").
 */
const ATTACHMENT_STUDY_RULES = Object.freeze([
  {
    category: "holter_presion",
    label: "Holter de presión",
    shortLabel: "Holter PA",
    tone: "rose",
    re: /\b(?:holter\s*(?:de\s*)?(?:p\.?\s*a\.?|presion(?:\s+arterial)?|tension(?:\s+arterial)?)|mapa\b|monitoreo\s+ambulatorio\s+de\s+presion)\b/i,
  },
  {
    category: "holter_ritmo",
    label: "Holter de ritmo",
    shortLabel: "Holter ritmo",
    tone: "rose",
    re: /\bholter(?:\s*(?:de\s*)?(?:ritmo|ecg|ekg|arritmia|cardiac[oa]|24\s*h|48\s*h))?\b/i,
  },
  {
    category: "ecocardiograma",
    label: "Ecocardiograma",
    shortLabel: "EcoCG",
    tone: "teal",
    re: /\b(?:ecocardiogram\w*|eco[\s_-]*cardio\w*|ecott|ecote|eco[\s_-]*doppler\s+cardiac\w*|doppler\s+cardiac\w*)\b/i,
  },
  {
    category: "eda",
    label: "Endoscopía alta (EDA)",
    shortLabel: "EDA",
    tone: "violet",
    re: /\b(?:eda|endoscopia\s+(?:digestiva\s+)?alta|panendoscop\w*|gastroscop\w*|esofagogastroduodenoscop\w*)\b/i,
  },
  {
    category: "colonoscopia",
    label: "Colonoscopía",
    shortLabel: "Colonoscopía",
    tone: "violet",
    re: /\b(?:colonoscop\w*|rectosigmoidoscop\w*|sigmoidoscop\w*|endoscopia\s+digestiva\s+baja)\b/i,
  },
  {
    category: "test_esfuerzo",
    label: "Test de esfuerzo",
    shortLabel: "Test esf.",
    tone: "rose",
    re: /\b(?:test\s+de\s+esfuerzo|ergometr\w*|prueba\s+de\s+esfuerzo)\b/i,
  },
  {
    category: "ecg",
    label: "Electrocardiograma",
    shortLabel: "ECG",
    tone: "rose",
    re: /\b(?:electrocardiogram\w*|ecg|ekg)\b/i,
  },
  {
    category: "espirometria",
    label: "Espirometría",
    shortLabel: "Espirom.",
    tone: "blue",
    re: /\b(?:espirometr\w*|funcion\s+pulmonar|curva\s+flujo[\s_-]*volumen|dlco)\b/i,
  },
  {
    category: "polisomnografia",
    label: "Polisomnografía",
    shortLabel: "PSG",
    tone: "blue",
    re: /\b(?:polisomnograf\w*|poligrafia\s+respiratoria|estudio\s+del?\s+sueno|psg)\b/i,
  },
  {
    category: "eeg",
    label: "Electroencefalograma",
    shortLabel: "EEG",
    tone: "blue",
    re: /\b(?:electroencefalogram\w*|eeg)\b/i,
  },
  {
    category: "emg",
    label: "Electromiografía",
    shortLabel: "EMG",
    tone: "blue",
    re: /\b(?:electromiograf\w*|emg|velocidad\s+de\s+conduccion)\b/i,
  },
  {
    category: "audiometria",
    label: "Audiometría",
    shortLabel: "Audiom.",
    tone: "blue",
    re: /\b(?:audiometr\w*|impedanciometr\w*|octavo\s+par)\b/i,
  },
  {
    category: "biopsia",
    label: "Anatomía patológica",
    shortLabel: "Biopsia",
    tone: "amber",
    re: /\b(?:biopsia|anatomia\s+patologica|histopatol\w*|citolog\w*|papanicolau|pap)\b/i,
  },
  {
    category: "ecografia",
    label: "Ecografía",
    shortLabel: "Eco",
    tone: "teal",
    re: /\b(?:ecografia|ecotomografia|eco[\s_-]*(?:abdominal|renal|tiroidea|pelvica|mamaria|partes\s+blandas|doppler|obstetrica|transvaginal|carotidea|venosa|arterial)|doppler\s+(?:venoso|arterial|carotideo|renal|extremidades))\b/i,
  },
  {
    category: "imagen",
    label: "Informe de imagen",
    shortLabel: "Imagen",
    tone: "teal",
    re: /\b(?:tac|tomografia|resonancia|rmn|mamografia|radiografia|densitometria|cintigrama|pet[\s_-]*ct)\b/i,
  },
  {
    category: "laboratorio",
    label: "Laboratorio",
    shortLabel: "Lab",
    tone: "teal",
    re: /\b(?:laboratorio|hemograma|perfil\s+bioquimico|perfil\s+lipidico|urocultivo|glicemia|hba1c|tsh|syslab|exalab)\b/i,
  },
  {
    category: "epicrisis",
    label: "Epicrisis",
    shortLabel: "Epicrisis",
    tone: "amber",
    re: /\b(?:epicrisis|alta\s+hospitalaria|resumen\s+de\s+alta|protocolo\s+operatorio)\b/i,
  },
  {
    category: "interconsulta",
    label: "Interconsulta",
    shortLabel: "IC",
    tone: "blue",
    re: /\b(?:interconsulta|contrarreferencia|derivacion|informe\s+medico)\b/i,
  },
]);

const DEFAULT_ATTACHMENT_STUDY_TYPE = Object.freeze({
  category: "adjunto",
  label: "Archivo adjunto",
  shortLabel: "Adj",
  tone: "slate",
  isSpecific: false,
});

/**
 * Identifies common clinical attachment types (Holter de ritmo, Holter de presión,
 * Ecocardiograma, EDA, Colonoscopía, ECG, Espirometría, Biopsia, etc.) from
 * filename, comment, and origin metadata while always keeping a clean fallback.
 * @param {{ fileName?: string, NombreArchivo?: string, comentario?: string, Comentario?: string, origen?: string, Origen?: string } | string | null} doc
 */
export function classifyClinicalAttachment(doc) {
  const rawText =
    typeof doc === "string"
      ? doc
      : [
          doc?.fileName || doc?.NombreArchivo,
          doc?.comentario || doc?.Comentario,
          doc?.origen || doc?.Origen,
        ]
          .filter(Boolean)
          .join(" ");
  const normalized = stripAccents(rawText).replace(/[_./-]+/g, " ");
  if (!normalized) return DEFAULT_ATTACHMENT_STUDY_TYPE;

  for (const rule of ATTACHMENT_STUDY_RULES) {
    if (rule.re.test(normalized)) {
      return {
        category: rule.category,
        label: rule.label,
        shortLabel: rule.shortLabel,
        tone: rule.tone,
        isSpecific: true,
      };
    }
  }
  return DEFAULT_ATTACHMENT_STUDY_TYPE;
}

/**
 * Normalizes a single attachment record from either `General/GestorDocumento`
 * or `HistorialAtencion.ArchivosAdjunto`.
 * @param {unknown} rawDoc
 * @param {{ idAtencion?: number, idNodo?: number, idUsuario?: number, fechaRaw?: string }} [fallback]
 * @returns {NormalizedClinicalAttachment | null}
 */
function buildNormalizedAttachment(rawDoc, fallback = {}) {
  if (!rawDoc || typeof rawDoc !== "object") return null;
  const d = /** @type {Record<string, unknown>} */ (rawDoc);
  if (d.Eliminado || d.EsBorrado) return null;
  const fileName = cleanText(d.NombreArchivo || d.nombreArchivo || d.fileName);
  const pathAzure = cleanText(d.PathAzure || d.pathAzure);
  if (!fileName || !pathAzure) return null;

  const id = Number(d.Id ?? d.id ?? 0);
  const fechaRaw = cleanText(d.Fecha || d.fecha || fallback.fechaRaw);
  const fechaObj = parseRayenDate(fechaRaw);
  const ext = fileName.includes(".") ? (fileName.split(".").pop() || "").toLowerCase() : "";
  const origen = cleanText(d.Origen || d.origen);
  const comentario = cleanText(d.Comentario || d.comentario);
  const sizeKb = Number(d.TamanoArchivo ?? d.sizeKb ?? 0);

  return {
    id,
    idNodo: Number(d.IdNodo ?? d.idNodo ?? fallback.idNodo ?? 0),
    idAtencion: Number(d.IdAtencion ?? d.idAtencion ?? fallback.idAtencion ?? 0),
    idUsuario: Number(d.IdUsuario ?? d.idUsuario ?? fallback.idUsuario ?? 0),
    fileName,
    pathAzure,
    fechaRaw,
    fechaTs: fechaObj ? fechaObj.getTime() : 0,
    fechaShort: formatDisplayDate(fechaRaw),
    origen,
    comentario,
    sizeKb,
    sizeLabel: formatAttachmentSize(sizeKb),
    restricted: Boolean(d.RestringidoPorAsociacion ?? d.restricted),
    isPdf: ext === "pdf",
    isImage: ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext),
    studyType: classifyClinicalAttachment({ fileName, comentario, origen }),
  };
}

/** @param {unknown} value @returns {value is NormalizedClinicalAttachment} */
function isNormalizedAttachment(value) {
  return isPlainRecord(value) && Boolean(value.studyType) && typeof value.pathAzure === "string";
}

/**
 * Normalizes per-encounter `HistorialAtencion.ArchivosAdjunto` items (`{ NombreArchivo, PathAzure }`).
 * @param {unknown} rawDocs
 * @param {{ idAtencion?: number, idNodo?: number, idUsuario?: number, fechaRaw?: string }} [ctx]
 */
export function normalizeEncounterAttachments(rawDocs, ctx = {}) {
  const out = [];
  const seen = new Set();
  for (const d of toArray(rawDocs)) {
    const item = buildNormalizedAttachment(d, ctx);
    if (!item) continue;
    const key = `PATH:${item.pathAzure.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

/**
 * Normalizes Rayen `General/GestorDocumento` records into active external attachments,
 * newest-first, ready to render and open in 1 click.
 * @param {unknown} rawDocs
 */
export function normalizePatientAttachments(rawDocs) {
  const out = [];
  const seen = new Set();

  for (const d of toArray(rawDocs)) {
    const item = buildNormalizedAttachment(d);
    if (!item) continue;
    const dedupeKey = item.id > 0 ? `ID:${item.id}` : `PATH:${item.pathAzure.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(item);
  }

  out.sort((a, b) => b.fechaTs - a.fechaTs || b.id - a.id);
  return out;
}

/**
 * Merges encounter-level `att.archivosAdjuntos` (available immediately from `HistorialAtencion`)
 * with patient-wide `General/GestorDocumento` attachments, deduplicating by `pathAzure` while
 * preferring the richer `GestorDocumento` metadata when present.
 * @param {import("./types.js").Attention | null | undefined} att
 * @param {readonly unknown[]} [patientAttachments]
 * @returns {{ encounter: NormalizedClinicalAttachment[], other: NormalizedClinicalAttachment[], all: NormalizedClinicalAttachment[] }}
 */
export function mergeClinicalAttachments(att, patientAttachments = []) {
  const attId = Number(att?.id || 0);
  /** @type {Map<string, NormalizedClinicalAttachment>} */
  const byPath = new Map();
  /** @type {Set<string>} */
  const encounterPaths = new Set();

  // Seed encounter-embedded attachments first
  for (const raw of toArray(att?.archivosAdjuntos)) {
    const item = isNormalizedAttachment(raw)
      ? raw
      : buildNormalizedAttachment(raw, {
          idAtencion: attId,
          idNodo: Number(att?.idNodo || 0),
          idUsuario: Number(att?.idUsuario || 0),
          fechaRaw: att?.fechaRaw || "",
        });
    if (!item) continue;
    const key = item.pathAzure.toLowerCase();
    byPath.set(key, item);
    encounterPaths.add(key);
  }

  // Enrich & append patient-wide GestorDocumento attachments
  for (const raw of toArray(patientAttachments)) {
    const item = isNormalizedAttachment(raw) ? raw : buildNormalizedAttachment(raw);
    if (!item) continue;
    const key = item.pathAzure.toLowerCase();
    const existing = byPath.get(key);
    if (existing) {
      byPath.set(key, {
        ...existing,
        ...item,
        idAtencion: item.idAtencion || existing.idAtencion,
        idNodo: item.idNodo || existing.idNodo,
        idUsuario: item.idUsuario || existing.idUsuario,
        studyType: item.studyType?.isSpecific ? item.studyType : existing.studyType,
      });
    } else {
      byPath.set(key, item);
    }
    if (attId > 0 && Number(item.idAtencion || 0) === attId) {
      encounterPaths.add(key);
    }
  }

  /** @type {NormalizedClinicalAttachment[]} */
  const encounter = [];
  /** @type {NormalizedClinicalAttachment[]} */
  const other = [];
  for (const [key, item] of byPath.entries()) {
    if (encounterPaths.has(key)) encounter.push(item);
    else other.push(item);
  }

  encounter.sort((a, b) => b.fechaTs - a.fechaTs || b.id - a.id);
  other.sort((a, b) => b.fechaTs - a.fechaTs || b.id - a.id);

  return {
    encounter,
    other,
    all: [...encounter, ...other],
  };
}

/**
 * Normalizes Rayen `FichaClinica/FarmacoEnUso/IdUsuario=<Id>` records into active
 * longitudinal medications sorted newest-first, filtering deleted rows.
 * @param {readonly unknown[] | null | undefined} rawItems
 */
export function normalizeFarmacosEnUso(rawItems) {
  const out = [];
  const seen = new Set();

  for (const rawItem of toArray(rawItems)) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = /** @type {Record<string, unknown>} */ (rawItem);
    if (item.EsBorrado || item.Eliminado) continue;
    const descripcion = cleanText(item.Descripcion);
    if (!descripcion) continue;

    const id = Number(item.Id || 0);
    const idReceta = Number(item.IdReceta || 0);
    const fechaRaw = cleanText(item.FechaReceta);
    const fechaObj = parseRayenDate(fechaRaw);
    const dedupeKey = id > 0 ? `ID:${id}` : `DESC:${idReceta}:${descripcion.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    out.push({
      id,
      idReceta,
      idTipoReceta: Number(item.IdTipoReceta || 0),
      idArticulo: Number(item.IdArticulo || 0),
      idArticuloGenerico: Number(item.IdArticuloGenerico || 0),
      descripcion,
      fechaRaw,
      fechaTs: fechaObj ? fechaObj.getTime() : 0,
      fechaShort: formatDisplayDate(fechaRaw),
      isExternal: Number(item.IdTipoReceta) === 1,
      esHearts: Boolean(item.EsHearts),
    });
  }

  out.sort((a, b) => b.fechaTs - a.fechaTs || b.id - a.id);
  return out;
}
