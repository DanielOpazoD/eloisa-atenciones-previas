/**
 * Pure normalizers for Rayen patient demographic extras (`inscripcion/usuarioAps`)
 * and external clinical attachments (`General/GestorDocumento`).
 *
 * Explicit clinical rules:
 *  - Extracts Previsión (FONASA A/B/C/D, ISAPRE, PRAIS) and contact phone numbers.
 *  - Intentionally NEVER maps `NumeroDeFicha` into clinical order drafts (`ficha` stays empty).
 *  - Filters out deleted attachments and sorts active ones newest-first.
 */
import {
  toArray,
  cleanText,
  parseRayenDate,
  formatDisplayDate,
} from "./formatters.js";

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
 * @param {any} rawUser
 */
export function normalizePatientProfile(rawUser) {
  const u = Array.isArray(rawUser) ? rawUser[0] : rawUser;
  if (!u || typeof u !== "object") {
    return {
      institucion: "",
      convenio: "",
      fonasaLevel: "",
      prais: false,
      previsionLabel: "",
      phones: [],
      primaryPhone: "",
    };
  }

  const institucion = cleanText(u.InstitucionPrevisional?.Nombre);
  const convenio = cleanText(u.ConvenioPrevisional?.Nombre);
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
  const pushPhone = (rawDesc, countryCode = 0, areaCode = 0, label = "") => {
    const display = formatChileanPhone(rawDesc, countryCode, areaCode);
    if (!display) return;
    const digits = display.replace(/\D/g, "");
    const tailKey = digits.length >= 8 ? digits.slice(-8) : digits;
    if (!tailKey || seenDigits.has(tailKey)) return;
    seenDigits.add(tailKey);
    phones.push({ display, digits, label: cleanText(label) });
  };

  for (const t of toArray(u.Telefonos)) {
    if (!t || t.Eliminado || t.EsBorrado) continue;
    pushPhone(
      t.TelefonoDescripcion || t.Numero || t.Telefono,
      t.CodigoPais,
      t.CodigoArea,
      t.EtiquetaTelefono || t.NombreContacto
    );
  }
  if (u.DatosDeContacto) {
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

function formatAttachmentSize(rawKb) {
  const kb = Number(rawKb || 0);
  if (!(kb > 0)) return "";
  if (kb >= 1024) {
    return `${(kb / 1024).toFixed(1).replace(".", ",")} MB`;
  }
  return `${Math.round(kb)} KB`;
}

/**
 * Normalizes Rayen `General/GestorDocumento` records into active external attachments,
 * newest-first, ready to render and open in 1 click.
 * @param {any[]} rawDocs
 */
export function normalizePatientAttachments(rawDocs) {
  const out = [];
  const seen = new Set();

  for (const d of toArray(rawDocs)) {
    if (!d || typeof d !== "object") continue;
    if (d.Eliminado || d.EsBorrado) continue;
    const fileName = cleanText(d.NombreArchivo);
    const pathAzure = cleanText(d.PathAzure);
    if (!fileName || !pathAzure) continue;

    const id = Number(d.Id || 0);
    const dedupeKey = id > 0 ? `ID:${id}` : `PATH:${pathAzure}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const fechaRaw = cleanText(d.Fecha);
    const fechaObj = parseRayenDate(fechaRaw);
    const ext = fileName.includes(".") ? fileName.split(".").pop().toLowerCase() : "";

    out.push({
      id,
      idNodo: Number(d.IdNodo || 0),
      idAtencion: Number(d.IdAtencion || 0),
      idUsuario: Number(d.IdUsuario || 0),
      fileName,
      pathAzure,
      fechaRaw,
      fechaTs: fechaObj ? fechaObj.getTime() : 0,
      fechaShort: formatDisplayDate(fechaRaw),
      origen: cleanText(d.Origen),
      comentario: cleanText(d.Comentario),
      sizeKb: Number(d.TamanoArchivo || 0),
      sizeLabel: formatAttachmentSize(d.TamanoArchivo),
      restricted: Boolean(d.RestringidoPorAsociacion),
      isPdf: ext === "pdf",
      isImage: ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext),
    });
  }

  out.sort((a, b) => b.fechaTs - a.fechaTs || b.id - a.id);
  return out;
}

/**
 * Normalizes Rayen `FichaClinica/FarmacoEnUso/IdUsuario=<Id>` records into active
 * longitudinal medications sorted newest-first, filtering deleted rows.
 * @param {any[]} rawItems
 */
export function normalizeFarmacosEnUso(rawItems) {
  const out = [];
  const seen = new Set();

  for (const item of toArray(rawItems)) {
    if (!item || typeof item !== "object") continue;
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
