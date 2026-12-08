import {
  isDocumentImageAllowed,
  normalizeImagePlacement,
} from "../lib/clinical/document-generator.js";
import { normalizeOrderSigningPrefs } from "../lib/clinical/order-signing.js";

const DB_NAME = "eloisa-document-signing";
const STORE = "professionalProfiles";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1200;
const MAX_SUBTITLE_LEN = 160;

/**
 * @typedef {{ id: string, kind: "signature" | "stamp", name: string, neutral: boolean, dataUrl: string }} SigningImage
 * @typedef {{ x: number, y: number, width: number }} SigningPlacementBox
 * @typedef {{ signature: SigningPlacementBox, stamp: SigningPlacementBox }} SigningPlacement
 * @typedef {{
 *   assets: SigningImage[],
 *   defaults: Record<string, string>,
 *   placement: SigningPlacement,
 *   orderSigning: import("../lib/clinical/order-signing.js").OrderSigningPrefs,
 *   professionalSubtitle: string,
 *   preferredVariant: "hhr" | "neutral",
 *   preferredPageSize: "a4" | "letter",
 * }} SigningProfile
 */

/** @returns {SigningProfile} */
export function emptySigningProfile() {
  return {
    assets: [],
    defaults: {},
    placement: normalizeImagePlacement(),
    orderSigning: normalizeOrderSigningPrefs(),
    professionalSubtitle: "",
    preferredVariant: "hhr",
    preferredPageSize: "a4",
  };
}

/** @param {unknown} raw @returns {SigningProfile} */
export function normalizeSigningProfile(raw) {
  const base = emptySigningProfile();
  if (!raw || typeof raw !== "object") return base;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  return {
    assets: Array.isArray(obj.assets) ? /** @type {SigningImage[]} */ (obj.assets) : [],
    defaults:
      obj.defaults && typeof obj.defaults === "object"
        ? { .../** @type {Record<string, string>} */ (obj.defaults) }
        : {},
    placement: normalizeImagePlacement(obj.placement),
    orderSigning: normalizeOrderSigningPrefs(obj.orderSigning),
    professionalSubtitle:
      typeof obj.professionalSubtitle === "string"
        ? obj.professionalSubtitle.replace(/\s+/g, " ").trim().slice(0, MAX_SUBTITLE_LEN)
        : "",
    preferredVariant: obj.preferredVariant === "neutral" ? "neutral" : "hhr",
    preferredPageSize: obj.preferredPageSize === "letter" ? "letter" : "a4",
  };
}

/** @param {"signature" | "stamp"} kind @param {string} [variant] */
export function signingAssetSlot(kind, variant) {
  if (kind === "signature") return "signature";
  return variant === "neutral" ? "neutralStamp" : "stamp";
}

/**
 * Softly knocks out near-white paper backgrounds from scanned/photographed signatures
 * and stamps so ink blends cleanly over official PDF form borders without opaque white boxes.
 * Leaves already-transparent PNGs untouched (>5% transparent pixels).
 * @param {Uint8ClampedArray} rgba
 * @returns {boolean} true if modified
 */
export function removeNearWhiteBackground(rgba) {
  if (!rgba || rgba.length < 4) return false;
  const totalPixels = Math.floor(rgba.length / 4);
  let transparentCount = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 245) transparentCount += 1;
  }
  if (transparentCount / Math.max(1, totalPixels) > 0.05) {
    return false;
  }

  let modified = false;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const a = rgba[i + 3];
    if (a === 0) continue;
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    const chroma = maxC - minC;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum >= 242 && chroma < 28) {
      rgba[i + 3] = 0;
      modified = true;
    } else if (lum > 208 && chroma < 35) {
      const factor = (242 - lum) / (242 - 208);
      const nextAlpha = Math.max(0, Math.min(a, Math.round(a * factor)));
      if (nextAlpha !== a) {
        rgba[i + 3] = nextAlpha;
        modified = true;
      }
    }
  }
  return modified;
}

/**
 * Finds the tight bounding box around non-transparent pixels (`alpha > 12`) so scanned
 * or photographed signatures/stamps do not carry huge empty margins that restrict resizing.
 * Returns `null` if the image is blank or already tightly cropped.
 * @param {Uint8ClampedArray} rgba
 * @param {number} width
 * @param {number} height
 * @param {number} [padding]
 * @returns {{ sx: number, sy: number, sw: number, sh: number } | null}
 */
export function findOpaqueContentBounds(rgba, width, height, padding = 4) {
  if (!rgba || width < 4 || height < 4 || rgba.length < width * height * 4) return null;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (rgba[rowOffset + x * 4 + 3] > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const pad = Math.max(0, Math.round(padding));
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const ex = Math.min(width - 1, maxX + pad);
  const ey = Math.min(height - 1, maxY + pad);
  const sw = ex - sx + 1;
  const sh = ey - sy + 1;
  // Skip trivial trims (<4% area reduction)
  if ((sw * sh) / (width * height) > 0.96) return null;
  return { sx, sy, sw, sh };
}

/**
 * @param {File} file
 * @param {"signature" | "stamp"} kind
 * @param {boolean} neutral
 * @param {{ removeWhiteBg?: boolean }} [options]
 */
export async function readSigningImage(file, kind, neutral, options = {}) {
  const removeWhiteBg = options?.removeWhiteBg !== false;
  if (!file?.size || file.size > MAX_IMAGE_BYTES) {
    throw new Error("Elige una imagen PNG o JPG de hasta 5 MB.");
  }
  const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => header[index] === byte);
  const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
  if (!png && !jpeg) throw new Error("El archivo debe ser una imagen PNG o JPG.");

  let bitmap;
  try {
    bitmap = await createImageBitmap(file.slice(0, file.size, png ? "image/png" : "image/jpeg"));
  } catch {
    throw new Error("La imagen está dañada o no se puede abrir.");
  }
  try {
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo preparar la imagen.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let outputCanvas = canvas;
    if (
      removeWhiteBg &&
      typeof context.getImageData === "function" &&
      typeof context.putImageData === "function"
    ) {
      const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
      if (imageData?.data && removeNearWhiteBackground(imageData.data)) {
        context.putImageData(imageData, 0, 0);
      }
      if (imageData?.data) {
        const crop = findOpaqueContentBounds(imageData.data, canvas.width, canvas.height, 4);
        if (crop) {
          const cropped = document.createElement("canvas");
          cropped.width = crop.sw;
          cropped.height = crop.sh;
          const croppedCtx = cropped.getContext("2d");
          if (croppedCtx) {
            croppedCtx.drawImage(
              canvas,
              crop.sx,
              crop.sy,
              crop.sw,
              crop.sh,
              0,
              0,
              crop.sw,
              crop.sh
            );
            outputCanvas = cropped;
          }
        }
      }
    }
    return {
      id: crypto.randomUUID(),
      kind,
      name: file.name.replace(/\.[^.]+$/, "").trim().slice(0, 80) || "Imagen",
      neutral: kind === "stamp" && neutral,
      dataUrl: outputCanvas.toDataURL("image/png"),
    };
  } finally {
    bitmap.close();
  }
}

/**
 * Keeps reusable clinician-only graphics & layout preferences (zero PHI) on this
 * device, in the extension origin and under the active clinician's scope.
 */
export function createDocumentSigningStore(idb = globalThis.indexedDB) {
  /** @returns {Promise<IDBDatabase>} */
  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = idb.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  /**
   * @param {string} scope
   * @param {(profile: SigningProfile) => void} [edit]
   * @returns {Promise<SigningProfile>}
   */
  async function accessProfile(scope, edit) {
    if (!scope) throw new Error("Inicia sesión en Eloísa para guardar tu perfil local.");
    const database = await openDatabase();
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE, edit ? "readwrite" : "readonly");
        const profiles = transaction.objectStore(STORE);
        const request = profiles.get(scope);
        let profile = emptySigningProfile();
        /** @type {unknown} */
        let mutationError;

        request.onsuccess = () => {
          profile = normalizeSigningProfile(request.result);
          if (!edit) return;
          try {
            edit(profile);
            profile = normalizeSigningProfile(profile);
            profiles.put(profile, scope);
          } catch (error) {
            mutationError = error;
            transaction.abort();
          }
        };
        transaction.oncomplete = () => resolve(profile);
        transaction.onabort = () =>
          reject(mutationError || transaction.error || new Error("No se pudo guardar el perfil."));
      });
    } finally {
      database.close();
    }
  }

  return {
    /** @param {string} scope */
    load: (scope) => accessProfile(scope),
    /**
     * Replaces the whole profile (used when the account brings a newer copy).
     * @param {string} scope @param {unknown} next
     */
    replace: (scope, next) =>
      accessProfile(scope, (profile) => {
        Object.assign(profile, normalizeSigningProfile(next));
      }),
    /** @param {string} scope @param {SigningImage} asset */
    add: (scope, asset) =>
      accessProfile(scope, (profile) => {
        profile.assets.push(asset);
        const slot = signingAssetSlot(asset.kind, "hhr");
        profile.defaults[slot] ||= asset.id;
        if (asset.neutral) profile.defaults.neutralStamp ||= asset.id;
      }),
    /** @param {string} scope @param {"signature" | "stamp"} kind @param {"hhr" | "neutral"} variant @param {string} assetId */
    setDefault: (scope, kind, variant, assetId) =>
      accessProfile(scope, (profile) => {
        const asset = profile.assets.find((item) => item.id === assetId) ?? null;
        if (!isDocumentImageAllowed(asset, kind, variant)) {
          throw new Error("La imagen ya no está disponible para esta versión.");
        }
        profile.defaults[signingAssetSlot(kind, variant)] = assetId;
      }),
    /** @param {string} scope @param {string} assetId */
    remove: (scope, assetId) =>
      accessProfile(scope, (profile) => {
        profile.assets = profile.assets.filter((asset) => asset.id !== assetId);
        for (const [slot, id] of Object.entries(profile.defaults)) {
          if (id === assetId) delete profile.defaults[slot];
        }
      }),
    /**
     * Persists non-PHI clinician preferences (signature/stamp placement, order-signing
     * placement & toggles, optional professional subtitle, preferred header variant, page size).
     * @param {string} scope
     * @param {{
     *   placement?: SigningPlacement,
     *   orderSigning?: {
     *     enabled?: Partial<{ signature: boolean, stamp: boolean }>,
     *     placements?: Record<string, Partial<import("../lib/clinical/order-signing.js").OrderDocPlacement>>,
     *   },
     *   professionalSubtitle?: string,
     *   preferredVariant?: "hhr" | "neutral",
     *   preferredPageSize?: "a4" | "letter",
     * }} patch
     */
    savePreferences: (scope, patch) =>
      accessProfile(scope, (profile) => {
        if (patch.placement) profile.placement = normalizeImagePlacement(patch.placement);
        if (patch.orderSigning && typeof patch.orderSigning === "object") {
          const current = normalizeOrderSigningPrefs(profile.orderSigning);
          const nextEnabled = patch.orderSigning.enabled
            ? { ...current.enabled, ...patch.orderSigning.enabled }
            : current.enabled;
          const nextPlacements = { ...current.placements };
          if (patch.orderSigning.placements && typeof patch.orderSigning.placements === "object") {
            for (const [docKey, docPatch] of Object.entries(patch.orderSigning.placements)) {
              if (Object.hasOwn(nextPlacements, docKey) && docPatch && typeof docPatch === "object") {
                const key = /** @type {import("../lib/clinical/order-signing.js").OrderSigningDocId} */ (docKey);
                nextPlacements[key] = {
                  ...nextPlacements[key],
                  ...docPatch,
                };
              }
            }
          }
          profile.orderSigning = normalizeOrderSigningPrefs({
            enabled: nextEnabled,
            placements: nextPlacements,
          });
        }
        if (typeof patch.professionalSubtitle === "string") {
          profile.professionalSubtitle = patch.professionalSubtitle
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, MAX_SUBTITLE_LEN);
        }
        if (patch.preferredVariant === "hhr" || patch.preferredVariant === "neutral") {
          profile.preferredVariant = patch.preferredVariant;
        }
        if (patch.preferredPageSize === "a4" || patch.preferredPageSize === "letter") {
          profile.preferredPageSize = patch.preferredPageSize;
        }
      }),
  };
}
