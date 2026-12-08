/**
 * Pure domain logic for clinician Signature (`Firma`) & Stamp (`Timbre`) placement
 * across all 4 official Hospital Hanga Roa clinical order forms:
 * - Solicitud de Exámenes de Laboratorio (`lab`)
 * - Solicitud de Imagenología (`solicitud`)
 * - Encuesta de Medio de Contraste (`encuesta`)
 * - Consentimiento Informado (`consentimiento`)
 *
 * Zero DOM dependencies, zero PHI, strictly fail-closed image validation, and
 * 1:1 coordinate parity between live screen preview and pdf-lib / HTML print output.
 */

/** Generous vertical sanity cap (% of page height) so square/tall stamps resize freely without overflowing the page. */
export const ORDER_SIGNING_MAX_HEIGHT_PCT = 35;

const SIGNING_DATA_URL_RE = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/i;

/**
 * @typedef {"lab" | "solicitud" | "encuesta" | "consentimiento"} OrderSigningDocId
 * @typedef {"signature" | "stamp"} OrderSigningKind
 * @typedef {{ x: number, y: number, width: number }} OrderSigningBox
 * @typedef {{ signature: OrderSigningBox, stamp: OrderSigningBox }} OrderDocPlacement
 * @typedef {{
 *   enabled: { signature: boolean, stamp: boolean },
 *   placements: Record<OrderSigningDocId, OrderDocPlacement>,
 * }} OrderSigningPrefs
 * @typedef {{
 *   id: string,
 *   kind: OrderSigningKind,
 *   name: string,
 *   neutral: boolean,
 *   dataUrl: string,
 * }} OrderSigningAsset
 * @typedef {{
 *   assets?: ReadonlyArray<Partial<OrderSigningAsset> | null | undefined>,
 *   defaults?: Partial<Record<string, string | null | undefined>> | null,
 *   orderSigning?: unknown,
 * }} OrderSigningProfileLike
 * @typedef {{
 *   id?: string,
 *   name?: string,
 *   dataUrl: string,
 *   placement?: Partial<OrderSigningBox>,
 * }} OrderSigningItem
 * @typedef {{
 *   signature?: OrderSigningItem | null,
 *   stamp?: OrderSigningItem | null,
 * }} OrderSigningPayload
 */

/** @type {Readonly<Record<"lab" | "imaging", { minX: number, maxX: number, minY: number, maxY: number, minWidth: number, maxWidth: number }>>} */
const ORDER_SIGNING_BOUNDS = Object.freeze({
  lab: Object.freeze({ minX: 5, maxX: 95, minY: -120, maxY: 140, minWidth: 8, maxWidth: 85 }),
  imaging: Object.freeze({ minX: 2, maxX: 98, minY: 2, maxY: 98, minWidth: 5, maxWidth: 55 }),
});

/**
 * Calibrated default centers `(x%, y%)` and widths `(% of container/page width)`
 * measured directly from the 4 official Hospital Hanga Roa templates.
 * @type {Readonly<Record<OrderSigningDocId, Readonly<{ signature: Readonly<OrderSigningBox>, stamp: Readonly<OrderSigningBox> }>>>}
 */
export const ORDER_SIGNING_DEFAULTS = Object.freeze({
  lab: Object.freeze({
    signature: Object.freeze({ x: 30, y: 26, width: 30 }),
    stamp: Object.freeze({ x: 75, y: 26, width: 24 }),
  }),
  solicitud: Object.freeze({
    signature: Object.freeze({ x: 84.4, y: 86.8, width: 15 }),
    stamp: Object.freeze({ x: 63.0, y: 86.2, width: 10.5 }),
  }),
  encuesta: Object.freeze({
    signature: Object.freeze({ x: 24.5, y: 85.8, width: 17 }),
    stamp: Object.freeze({ x: 39.2, y: 85.6, width: 15 }),
  }),
  consentimiento: Object.freeze({
    signature: Object.freeze({ x: 58.0, y: 79.4, width: 19 }),
    stamp: Object.freeze({ x: 77.5, y: 79.0, width: 16 }),
  }),
});

/** @param {unknown} value @param {number} min @param {number} max @param {number} fallback */
function clampRounded(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(max, Math.max(min, num)) * 10) / 10;
}

/** @param {unknown} docId @returns {OrderSigningDocId} */
export function normalizeOrderSigningDocId(docId) {
  return docId === "lab" || docId === "solicitud" || docId === "encuesta" || docId === "consentimiento"
    ? docId
    : "solicitud";
}

/** @param {unknown} docId */
export function getOrderSigningBounds(docId) {
  return docId === "lab" ? ORDER_SIGNING_BOUNDS.lab : ORDER_SIGNING_BOUNDS.imaging;
}

/**
 * Validates that an image URL is strictly an inline PNG or JPEG base64 data URL.
 * Fail-closed against SVG, javascript:, http:, or arbitrary data URLs.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isSafeSigningDataUrl(value) {
  return typeof value === "string" && SIGNING_DATA_URL_RE.test(value);
}

/**
 * Decodes a validated PNG/JPEG data URL into raw bytes for `pdf-lib` embedding.
 * Works identically in Chrome (`atob`) and Node (`Buffer.from`).
 * @param {unknown} dataUrl
 * @returns {{ format: "png" | "jpeg", bytes: Uint8Array } | null}
 */
export function decodeSigningImageDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = dataUrl.match(SIGNING_DATA_URL_RE);
  if (!match) return null;
  const format = match[1].toLowerCase() === "jpeg" ? "jpeg" : "png";
  const b64 = match[2];
  try {
    if (typeof globalThis.atob === "function") {
      const binary = globalThis.atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes.length > 0 ? { format, bytes } : null;
    }
    if (typeof Buffer !== "undefined") {
      const buf = /** @type {Uint8Array} */ (/** @type {unknown} */ (Buffer.from(b64, "base64")));
      return buf.byteLength > 0
        ? { format, bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) }
        : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Normalizes a single `{ x, y, width }` placement box for a given order form & asset kind.
 * @param {unknown} raw
 * @param {OrderSigningDocId} docId
 * @param {OrderSigningKind} kind
 * @returns {OrderSigningBox}
 */
export function normalizeOrderSigningBox(raw, docId, kind) {
  const safeDoc = normalizeOrderSigningDocId(docId);
  const safeKind = kind === "stamp" ? "stamp" : "signature";
  const fallback = ORDER_SIGNING_DEFAULTS[safeDoc][safeKind];
  const bounds = getOrderSigningBounds(safeDoc);
  const rec = raw && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : null;
  return {
    x: clampRounded(rec?.x, bounds.minX, bounds.maxX, fallback.x),
    y: clampRounded(rec?.y, bounds.minY, bounds.maxY, fallback.y),
    width: clampRounded(rec?.width, bounds.minWidth, bounds.maxWidth, fallback.width),
  };
}

/**
 * Returns a fresh mutable copy of the calibrated default placement for one order form.
 * @param {OrderSigningDocId} docId
 * @returns {OrderDocPlacement}
 */
export function getDefaultOrderSigningPlacement(docId) {
  const safeDoc = normalizeOrderSigningDocId(docId);
  const def = ORDER_SIGNING_DEFAULTS[safeDoc];
  return {
    signature: { ...def.signature },
    stamp: { ...def.stamp },
  };
}

/**
 * Normalizes persisted zero-PHI order-signing preferences stored inside the clinician's SigningProfile.
 * @param {unknown} [raw]
 * @returns {OrderSigningPrefs}
 */
export function normalizeOrderSigningPrefs(raw) {
  const rec = raw && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : null;
  const rawEnabled =
    rec && rec.enabled && typeof rec.enabled === "object"
      ? /** @type {Record<string, unknown>} */ (rec.enabled)
      : {};
  const rawPlacements =
    rec && rec.placements && typeof rec.placements === "object"
      ? /** @type {Record<string, unknown>} */ (rec.placements)
      : {};
  /** @param {OrderSigningDocId} docKey @returns {OrderDocPlacement} */
  const docPlacement = (docKey) => {
    const entry = rawPlacements[docKey];
    const docRec =
      entry && typeof entry === "object" ? /** @type {Record<string, unknown>} */ (entry) : null;
    return {
      signature: normalizeOrderSigningBox(docRec?.signature, docKey, "signature"),
      stamp: normalizeOrderSigningBox(docRec?.stamp, docKey, "stamp"),
    };
  };
  return {
    enabled: {
      signature: rawEnabled.signature !== false,
      stamp: rawEnabled.stamp !== false,
    },
    placements: {
      lab: docPlacement("lab"),
      solicitud: docPlacement("solicitud"),
      encuesta: docPlacement("encuesta"),
      consentimiento: docPlacement("consentimiento"),
    },
  };
}

/**
 * Resolves the active signature or stamp asset from a clinician profile.
 * If `selectedId` is `""`, explicitly returns `null`. Otherwise prefers explicit `selectedId`,
 * then clinician defaults (`signature` or `stamp` → `neutralStamp`), then the first valid asset.
 * @param {OrderSigningProfileLike | null | undefined} profile
 * @param {OrderSigningKind} kind
 * @param {string | null | undefined} [selectedId]
 * @returns {OrderSigningAsset | null}
 */
export function resolveOrderSigningAsset(profile, kind, selectedId) {
  if (selectedId === "") return null;
  const assets = Array.isArray(profile?.assets) ? profile.assets : [];
  const valid = assets.filter(
    /** @returns {item is OrderSigningAsset} */
    (item) => Boolean(item && item.kind === kind && isSafeSigningDataUrl(item.dataUrl))
  );
  if (valid.length === 0) return null;

  if (typeof selectedId === "string" && selectedId) {
    const explicit = valid.find((item) => item.id === selectedId);
    if (explicit) return explicit;
  }

  const defaults = profile?.defaults && typeof profile.defaults === "object" ? profile.defaults : {};
  const preferredIds =
    kind === "stamp"
      ? [defaults.stamp, defaults.neutralStamp]
      : [defaults.signature];
  for (const id of preferredIds) {
    if (!id) continue;
    const match = valid.find((item) => item.id === id);
    if (match) return match;
  }
  return valid[0];
}

/**
 * Builds the validated `{ signature, stamp }` signing payload for one order form (`lab`,
 * `solicitud`, `encuesta`, or `consentimiento`) combining profile assets, enabled toggles,
 * per-form placement, and optional UI overrides.
 * @param {OrderSigningProfileLike | null | undefined} profile
 * @param {OrderSigningDocId} docId
 * @param {{
 *   includeSignature?: boolean,
 *   includeStamp?: boolean,
 *   selectedSignatureId?: string | null,
 *   selectedStampId?: string | null,
 *   placements?: Partial<OrderDocPlacement> | null,
 * }} [overrides]
 * @returns {{ signature: (OrderSigningItem & { placement: OrderSigningBox }) | null, stamp: (OrderSigningItem & { placement: OrderSigningBox }) | null }}
 */
export function resolveOrderSigningForDoc(profile, docId, overrides = {}) {
  const safeDoc = normalizeOrderSigningDocId(docId);
  const prefs = normalizeOrderSigningPrefs(profile?.orderSigning);
  const includeSignature =
    typeof overrides.includeSignature === "boolean"
      ? overrides.includeSignature
      : prefs.enabled.signature;
  const includeStamp =
    typeof overrides.includeStamp === "boolean" ? overrides.includeStamp : prefs.enabled.stamp;

  const sigAsset = includeSignature
    ? resolveOrderSigningAsset(profile, "signature", overrides.selectedSignatureId)
    : null;
  const stampAsset = includeStamp
    ? resolveOrderSigningAsset(profile, "stamp", overrides.selectedStampId)
    : null;

  const sigPlacement = normalizeOrderSigningBox(
    overrides.placements?.signature ?? prefs.placements[safeDoc].signature,
    safeDoc,
    "signature"
  );
  const stampPlacement = normalizeOrderSigningBox(
    overrides.placements?.stamp ?? prefs.placements[safeDoc].stamp,
    safeDoc,
    "stamp"
  );

  return {
    signature: sigAsset
      ? {
          id: sigAsset.id,
          name: sigAsset.name,
          dataUrl: sigAsset.dataUrl,
          placement: sigPlacement,
        }
      : null,
    stamp: stampAsset
      ? {
          id: stampAsset.id,
          name: stampAsset.name,
          dataUrl: stampAsset.dataUrl,
          placement: stampPlacement,
        }
      : null,
  };
}

/**
 * Parses a CSS aspect ratio string like `"612 / 936"` into a positive numeric `width / height` ratio.
 * @param {unknown} value
 * @param {number} [fallback]
 * @returns {number}
 */
export function parseAspectRatio(value, fallback = 612 / 936) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  const parts = String(value || "").split("/");
  if (parts.length === 2) {
    const w = Number(parts[0].trim());
    const h = Number(parts[1].trim());
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return w / h;
  }
  return fallback;
}

/**
 * Computes the exact aspect-preserving PDF draw rectangle (bottom-left origin, in PDF points)
 * matching the center-percentage HTML overlay (`left: x%`, `top: y%`, `width: width%`,
 * `max-height: maxHeightPct%`).
 * @param {{
 *   box: Partial<OrderSigningBox>,
 *   docId?: OrderSigningDocId,
 *   kind?: OrderSigningKind,
 *   pageWidth: number,
 *   pageHeight: number,
 *   imgWidth: number,
 *   imgHeight: number,
 *   maxHeightPct?: number,
 * }} opts
 * @returns {{ x: number, y: number, width: number, height: number } | null}
 */
export function computeOrderSigningPdfRect({
  box,
  docId = "solicitud",
  kind = "signature",
  pageWidth,
  pageHeight,
  imgWidth,
  imgHeight,
  maxHeightPct = ORDER_SIGNING_MAX_HEIGHT_PCT,
}) {
  if (
    !Number.isFinite(pageWidth) ||
    !Number.isFinite(pageHeight) ||
    !Number.isFinite(imgWidth) ||
    !Number.isFinite(imgHeight) ||
    pageWidth <= 0 ||
    pageHeight <= 0 ||
    imgWidth <= 0 ||
    imgHeight <= 0
  ) {
    return null;
  }
  const safeBox = normalizeOrderSigningBox(box, docId, kind);
  const aspect = imgWidth / imgHeight;
  const targetW = pageWidth * (safeBox.width / 100);
  const maxH = pageHeight * (Math.max(2, Math.min(60, Number(maxHeightPct) || ORDER_SIGNING_MAX_HEIGHT_PCT)) / 100);
  let drawW = targetW;
  let drawH = drawW / aspect;
  if (drawH > maxH) {
    drawH = maxH;
    drawW = drawH * aspect;
  }
  const margin = 4;
  const centerX = pageWidth * (safeBox.x / 100);
  const centerY = pageHeight * (1 - safeBox.y / 100);
  const x = Math.min(Math.max(margin, centerX - drawW / 2), Math.max(margin, pageWidth - drawW - margin));
  const y = Math.min(Math.max(margin, centerY - drawH / 2), Math.max(margin, pageHeight - drawH - margin));
  return {
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    width: Math.round(drawW * 100) / 100,
    height: Math.round(drawH * 100) / 100,
  };
}
