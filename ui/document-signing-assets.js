import {
  isDocumentImageAllowed,
  normalizeImagePlacement,
} from "../lib/clinical/document-generator.js";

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
    professionalSubtitle: "",
    preferredVariant: "hhr",
    preferredPageSize: "a4",
  };
}

/** @param {any} raw @returns {SigningProfile} */
export function normalizeSigningProfile(raw) {
  const base = emptySigningProfile();
  if (!raw || typeof raw !== "object") return base;
  return {
    assets: Array.isArray(raw.assets) ? raw.assets : [],
    defaults: raw.defaults && typeof raw.defaults === "object" ? { ...raw.defaults } : {},
    placement: normalizeImagePlacement(raw.placement),
    professionalSubtitle:
      typeof raw.professionalSubtitle === "string"
        ? raw.professionalSubtitle.replace(/\s+/g, " ").trim().slice(0, MAX_SUBTITLE_LEN)
        : "",
    preferredVariant: raw.preferredVariant === "neutral" ? "neutral" : "hhr",
    preferredPageSize: raw.preferredPageSize === "letter" ? "letter" : "a4",
  };
}

export function signingAssetSlot(kind, variant) {
  if (kind === "signature") return "signature";
  return variant === "neutral" ? "neutralStamp" : "stamp";
}

/** @param {File} file @param {"signature" | "stamp"} kind @param {boolean} neutral */
export async function readSigningImage(file, kind, neutral) {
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
    return {
      id: crypto.randomUUID(),
      kind,
      name: file.name.replace(/\.[^.]+$/, "").trim().slice(0, 80) || "Imagen",
      neutral: kind === "stamp" && neutral,
      dataUrl: canvas.toDataURL("image/png"),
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
    load: (scope) => accessProfile(scope),
    /**
     * Replaces the whole profile (used when the account brings a newer copy).
     * @param {string} scope @param {any} next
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
    setDefault: (scope, kind, variant, assetId) =>
      accessProfile(scope, (profile) => {
        const asset = profile.assets.find((item) => item.id === assetId) ?? null;
        if (!isDocumentImageAllowed(asset, kind, variant)) {
          throw new Error("La imagen ya no está disponible para esta versión.");
        }
        profile.defaults[signingAssetSlot(kind, variant)] = assetId;
      }),
    remove: (scope, assetId) =>
      accessProfile(scope, (profile) => {
        profile.assets = profile.assets.filter((asset) => asset.id !== assetId);
        for (const [slot, id] of Object.entries(profile.defaults)) {
          if (id === assetId) delete profile.defaults[slot];
        }
      }),
    /**
     * Persists non-PHI clinician preferences (signature/stamp placement, optional
     * professional subtitle, preferred header variant, preferred page size).
     * @param {string} scope
     * @param {{
     *   placement?: SigningPlacement,
     *   professionalSubtitle?: string,
     *   preferredVariant?: "hhr" | "neutral",
     *   preferredPageSize?: "a4" | "letter",
     * }} patch
     */
    savePreferences: (scope, patch) =>
      accessProfile(scope, (profile) => {
        if (patch.placement) profile.placement = normalizeImagePlacement(patch.placement);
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
