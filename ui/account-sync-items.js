// @ts-check
/**
 * What the optional extension account carries between computers (settings only —
 * no patient data): view preferences, lab exam groups, AI prompts and sources, the
 * already-encrypted AI key vault, and the document signing profile with its
 * signature / stamp images.
 */
import { PREFS_KEY } from "./preferences.js";
import { AI_VAULT_STORAGE_KEY } from "./ai-key-vault.js";
import { normalizeSigningProfile } from "./document-signing-assets.js";
import { LAB_GROUPS_STORAGE_KEY } from "../lib/clinical/orders-lab.js";
import { AI_PROMPTS_STORAGE_KEY } from "../lib/clinical/ai-context.js";
import { AI_SOURCES_STORAGE_KEY } from "../lib/clinical/ai-sources.js";
import { CLINICAL_SNIPPETS_STORAGE_KEY } from "../lib/clinical/snippets.js";

export const VIEW_PREFS_ITEM_ID = "view-prefs";
export const SIGNING_ITEM_ID = "signing-profile";

const ASSET_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/;

/** @type {ReadonlyArray<{ id: string, label: string, key: string, synced: boolean }>} */
export const ACCOUNT_KV_ITEMS = Object.freeze([
  { id: VIEW_PREFS_ITEM_ID, label: "Preferencias de vista", key: PREFS_KEY, synced: true },
  { id: "lab-groups", label: "Grupos de exámenes", key: LAB_GROUPS_STORAGE_KEY, synced: true },
  { id: "clinical-snippets", label: "Plantillas rápidas (/)", key: CLINICAL_SNIPPETS_STORAGE_KEY, synced: true },
  { id: "ai-prompts", label: "Indicaciones del asistente IA", key: AI_PROMPTS_STORAGE_KEY, synced: true },
  { id: "ai-sources", label: "Fuentes del asistente IA", key: AI_SOURCES_STORAGE_KEY, synced: false },
  { id: "ai-key-vault", label: "Claves API (bóveda cifrada)", key: AI_VAULT_STORAGE_KEY, synced: true },
]);

/**
 * @typedef {{ id?: unknown, kind?: unknown, name?: unknown, neutral?: unknown }} RawAssetInput
 * @typedef {{ id: string, kind: "signature" | "stamp", name: string, neutral: boolean }} AssetMeta
 * @typedef {{ load: (scope: string) => Promise<unknown>, replace: (scope: string, profile: unknown) => Promise<unknown> }} SigningStoreLike
 */

/**
 * Asset descriptor without its image, as stored inside the profile document.
 * @param {RawAssetInput | null | undefined} asset
 * @returns {AssetMeta}
 */
function assetMeta(asset) {
  return {
    id: String(asset?.id || ""),
    kind: asset?.kind === "stamp" ? "stamp" : "signature",
    name: String(asset?.name || "Imagen").slice(0, 80),
    neutral: Boolean(asset?.neutral),
  };
}

/**
 * @param {{
 *   signingStore: SigningStoreLike,
 *   getScope: () => string,
 * }} deps
 * @returns {import("./account-sync.js").SyncItem}
 */
export function createSigningSyncItem({ signingStore, getScope }) {
  const loadProfile = async () => normalizeSigningProfile(await signingStore.load(getScope()));
  const localAssets = async () =>
    (await loadProfile()).assets.filter((asset) => IMAGE_DATA_URL_RE.test(String(asset?.dataUrl || "")));

  return {
    id: SIGNING_ITEM_ID,
    label: "Firmas, timbres y datos de documentos",
    read: async () => {
      const profile = await loadProfile();
      return { ...profile, assets: profile.assets.map(assetMeta).filter((a) => ASSET_ID_RE.test(a.id)) };
    },
    blobIds: (value) => {
      const raw = /** @type {{ assets?: RawAssetInput[] } | null} */ (
        value && typeof value === "object" ? value : null
      );
      return (Array.isArray(raw?.assets) ? raw.assets : [])
        .map((asset) => String(asset?.id || ""))
        .filter((id) => ASSET_ID_RE.test(id));
    },
    hasBlob: async (blobId) => (await localAssets()).some((asset) => asset.id === blobId),
    readBlob: async (blobId) => {
      const asset = (await localAssets()).find((item) => item.id === blobId);
      if (!asset) throw new Error("Falta una imagen local del perfil de firma.");
      return { dataUrl: asset.dataUrl };
    },
    write: async (value, blobs = {}) => {
      const base = /** @type {{ assets?: RawAssetInput[] } & Record<string, unknown>} */ (
        value && typeof value === "object" ? value : {}
      );
      const local = new Map((await localAssets()).map((asset) => [asset.id, asset.dataUrl]));
      const assets = (Array.isArray(base.assets) ? base.assets : [])
        .map(assetMeta)
        .filter((meta) => ASSET_ID_RE.test(meta.id))
        .map((meta) => {
          const blob = /** @type {{ dataUrl?: unknown } | undefined} */ (blobs[meta.id]);
          return { ...meta, dataUrl: String(blob?.dataUrl || local.get(meta.id) || "") };
        })
        // Images are rendered into printable HTML: only real PNG/JPEG data URLs get in.
        .filter((asset) => IMAGE_DATA_URL_RE.test(asset.dataUrl));
      await signingStore.replace(getScope(), { ...base, assets });
    },
  };
}

/**
 * @param {{
 *   loadStoredValue: (key: string) => Promise<unknown>,
 *   saveStoredValue: (key: string, value: unknown) => unknown,
 *   loadSyncedValue: (key: string) => Promise<unknown>,
 *   saveSyncedValue: (key: string, value: unknown) => Promise<unknown>,
 *   signingStore?: SigningStoreLike | null,
 *   getScope?: () => string,
 * }} deps
 * @returns {() => import("./account-sync.js").SyncItem[]}
 */
export function createAccountSyncItems({
  loadStoredValue,
  saveStoredValue,
  loadSyncedValue,
  saveSyncedValue,
  signingStore = null,
  getScope = () => "",
}) {
  /** @type {import("./account-sync.js").SyncItem[]} */
  const kvItems = ACCOUNT_KV_ITEMS.map((def) => ({
    id: def.id,
    label: def.label,
    read: async () => (def.synced ? await loadSyncedValue(def.key) : await loadStoredValue(def.key)),
    write: async (value) => {
      if (def.synced) await saveSyncedValue(def.key, value);
      else await saveStoredValue(def.key, value);
    },
  }));
  const signingItem = signingStore ? createSigningSyncItem({ signingStore, getScope }) : null;
  // The signing profile is stored per Eloísa clinician: without a session there is no local slot.
  return () => (signingItem && getScope() ? [...kvItems, signingItem] : kvItems);
}
