/**
 * Reusable clinician Signature (`Firma`) & Stamp (`Timbre`) management bar + drawer
 * shared across Hospital Hanga Roa Laboratory and Imaging Order modals (4 official forms).
 *
 * Uses the single per-clinician IndexedDB profile (`createDocumentSigningStore`), so images
 * uploaded once are automatically available across Lab Orders, Imaging Orders, Contraste,
 * Consentimiento, and Generador de documentos — and sync encrypted when Account Sync is active.
 *
 * Strictly XSS-safe (createElement/textContent only), zero PHI, clinician-scope isolated.
 */
import { el } from "./dom.js";
import {
  emptySigningProfile,
  normalizeSigningProfile,
  readSigningImage,
} from "./document-signing-assets.js";
import {
  DOC_LABELS,
  buildOrderSigningPanelDom,
  syncKindSliders,
} from "./order-signing-panel-view.js";

const SAVE_DEBOUNCE_MS = 280;

/**
 * @typedef {{
 *   includeCheckbox: HTMLInputElement,
 *   thumbImg: HTMLImageElement,
 *   thumbEmpty: HTMLElement,
 *   select: HTMLSelectElement,
 *   fileInput: HTMLInputElement,
 *   uploadBtn: HTMLButtonElement,
 *   defaultBtn: HTMLButtonElement,
 *   removeBtn: HTMLButtonElement,
 *   slidersWrap: HTMLElement,
 *   sliderX: HTMLInputElement,
 *   sliderY: HTMLInputElement,
 *   sliderW: HTMLInputElement,
 *   valW: HTMLElement,
 * }} SigningKindRefs
 * @typedef {{
 *   kinds: Partial<Record<"signature" | "stamp", SigningKindRefs>>,
 *   quickSigCheckbox?: HTMLInputElement,
 *   quickSigLabel?: HTMLElement,
 *   quickSigChip?: HTMLElement,
 *   quickStampCheckbox?: HTMLInputElement,
 *   quickStampLabel?: HTMLElement,
 *   quickStampChip?: HTMLElement,
 *   toggleBtn?: HTMLButtonElement,
 *   toggleBtnText?: HTMLElement,
 *   drawer?: HTMLElement,
 *   sessionNotice?: HTMLElement,
 *   docContextBadge?: HTMLElement,
 *   resetBtn?: HTMLButtonElement,
 *   status?: HTMLElement,
 * }} SigningPanelRefs
 */

/**
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore> | null,
 *   initialDocId: "lab" | "solicitud" | "encuesta" | "consentimiento",
 *   compact?: boolean,
 *   draggableHint?: boolean,
 *   readImageImpl?: typeof readSigningImage,
 *   onChange?: () => void,
 *   showToast?: (msg: string) => void,
 * }} opts
 */
export function createOrderSigningPanel({
  clinical,
  signingStore,
  initialDocId,
  compact = false,
  draggableHint = false,
  readImageImpl = readSigningImage,
  onChange = () => {},
  showToast = () => {},
}) {
  /** @type {"lab" | "solicitud" | "encuesta" | "consentimiento"} */
  let docId = clinical.normalizeOrderSigningDocId(initialDocId);
  let scope = "";
  let loadSeq = 0;
  let expanded = false;
  let busy = false;
  let removeWhiteBg = true;
  let profile = emptySigningProfile();
  /** @type {{ signature: string | null, stamp: string | null }} */
  let selectedIds = { signature: null, stamp: null };
  /** @type {{ signature: boolean, stamp: boolean }} */
  let enabled = { signature: true, stamp: true };
  let placements = clinical.normalizeOrderSigningPrefs().placements;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let saveTimer = null;
  let destroyed = false;

  /** @type {SigningPanelRefs} */
  let refs = { kinds: {} };

  function clearSaveTimer() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  function setStatus(message = "", isError = false) {
    if (!refs.status) return;
    refs.status.textContent = message;
    refs.status.classList.toggle("is-error", Boolean(isError));
    refs.status.classList.toggle("hidden", !message);
  }

  function schedulePersist() {
    if (!scope || !signingStore?.savePreferences || destroyed) return;
    const activeScope = scope;
    const snapshot = {
      enabled: { ...enabled },
      placements: structuredClone(placements),
    };
    clearSaveTimer();
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (destroyed || scope !== activeScope) return;
      void signingStore
        .savePreferences(activeScope, { orderSigning: snapshot })
        .then((saved) => {
          if (!destroyed && scope === activeScope && saved) {
            profile = normalizeSigningProfile(saved);
          }
        })
        .catch(() => {
          // Non-fatal: placement & toggles stay active for the current modal session.
        });
    }, SAVE_DEBOUNCE_MS);
  }

  /** @param {string} [targetDocId] */
  function getSigningForDoc(targetDocId = docId) {
    const safeDoc = clinical.normalizeOrderSigningDocId(targetDocId);
    return clinical.resolveOrderSigningForDoc(profile, safeDoc, {
      includeSignature: enabled.signature,
      includeStamp: enabled.stamp,
      selectedSignatureId: selectedIds.signature,
      selectedStampId: selectedIds.stamp,
      placements: placements[safeDoc],
    });
  }

  /** @param {readonly ("lab" | "solicitud" | "encuesta" | "consentimiento")[]} docIds */
  function getSigningByDoc(docIds) {
    /** @type {Record<string, ReturnType<typeof getSigningForDoc>>} */
    const out = {};
    for (const id of docIds) {
      out[id] = getSigningForDoc(id);
    }
    return out;
  }

  /** @param {"signature" | "stamp"} kind */
  function availableAssets(kind) {
    return (profile.assets || []).filter(
      (asset) => asset && asset.kind === kind && clinical.isSafeSigningDataUrl(asset.dataUrl)
    );
  }

  /** @param {"signature" | "stamp"} kind */
  function resolvedAsset(kind) {
    return clinical.resolveOrderSigningAsset(profile, kind, selectedIds[kind]);
  }

  function syncUi() {
    if (destroyed) return;
    const hasSession = Boolean(scope && signingStore);
    const sigAssets = availableAssets("signature");
    const stampAssets = availableAssets("stamp");
    const sigAsset = resolvedAsset("signature");
    const stampAsset = resolvedAsset("stamp");
    const sigActive = Boolean(enabled.signature && sigAsset);
    const stampActive = Boolean(enabled.stamp && stampAsset);
    const bounds = clinical.getOrderSigningBounds(docId);

    // Quick header toggles
    if (refs.quickSigCheckbox) {
      refs.quickSigCheckbox.checked = sigActive;
      refs.quickSigCheckbox.disabled = busy || !sigAsset;
      refs.quickSigChip?.classList.toggle("is-checked", sigActive);
      refs.quickSigChip?.classList.toggle("is-empty", !sigAsset);
      if (refs.quickSigLabel) refs.quickSigLabel.textContent = sigAsset ? "Firma" : "Sin firma";
    }
    if (refs.quickStampCheckbox) {
      refs.quickStampCheckbox.checked = stampActive;
      refs.quickStampCheckbox.disabled = busy || !stampAsset;
      refs.quickStampChip?.classList.toggle("is-checked", stampActive);
      refs.quickStampChip?.classList.toggle("is-empty", !stampAsset);
      if (refs.quickStampLabel) refs.quickStampLabel.textContent = stampAsset ? "Timbre" : "Sin timbre";
    }

    if (refs.toggleBtn) {
      const hasAny = sigAssets.length > 0 || stampAssets.length > 0;
      refs.toggleBtn.setAttribute("aria-expanded", String(expanded));
      if (refs.toggleBtnText) {
        refs.toggleBtnText.textContent = expanded
          ? "Ocultar"
          : hasAny
            ? "Ajustar"
            : "Subir firma / timbre";
      }
    }

    if (refs.drawer) {
      refs.drawer.classList.toggle("hidden", !expanded);
    }

    if (refs.sessionNotice) {
      refs.sessionNotice.classList.toggle("hidden", hasSession);
    }

    if (refs.docContextBadge) {
      refs.docContextBadge.textContent = DOC_LABELS[docId] || "Formulario";
    }

    /** @type {readonly ("signature" | "stamp")[]} */
    const kinds = ["signature", "stamp"];
    for (const kind of kinds) {
      const kRefs = refs.kinds[kind];
      if (!kRefs) continue;
      const list = kind === "signature" ? sigAssets : stampAssets;
      const current = kind === "signature" ? sigAsset : stampAsset;
      const slot = kind === "signature" ? "signature" : "stamp";
      const isDefault = Boolean(current && profile.defaults?.[slot] === current.id);
      const isOn = Boolean(enabled[kind] && current);
      const box = placements[docId][kind];

      kRefs.includeCheckbox.checked = Boolean(enabled[kind]);
      kRefs.includeCheckbox.disabled = busy || !current;

      const options = [
        el("option", {
          value: "",
          text: list.length === 0 ? (kind === "signature" ? "Sin firmas subidas" : "Sin timbres subidos") : "Ninguna",
        }),
        ...list.map((asset) =>
          el("option", {
            value: asset.id,
            text: asset.name + (profile.defaults?.[slot] === asset.id ? " · Por defecto" : ""),
          })
        ),
      ];
      kRefs.select.replaceChildren(...options);
      kRefs.select.value = current ? current.id : "";
      kRefs.select.disabled = busy || list.length === 0;

      if (current) {
        kRefs.thumbImg.src = current.dataUrl;
        kRefs.thumbImg.classList.remove("hidden");
        kRefs.thumbEmpty.classList.add("hidden");
      } else {
        kRefs.thumbImg.removeAttribute("src");
        kRefs.thumbImg.classList.add("hidden");
        kRefs.thumbEmpty.classList.remove("hidden");
      }

      kRefs.uploadBtn.disabled = busy || !hasSession;
      kRefs.fileInput.disabled = busy || !hasSession;
      kRefs.defaultBtn.disabled = busy || !hasSession || !current || isDefault;
      kRefs.removeBtn.disabled = busy || !hasSession || !current;

      // Sync slider bounds + values for active doc
      kRefs.slidersWrap.classList.toggle("hidden", !isOn);
      syncKindSliders(kRefs, bounds, box);
    }

    if (refs.resetBtn) {
      refs.resetBtn.disabled = busy || (!sigActive && !stampActive);
    }
  }

  /** @param {"signature" | "stamp"} kind @param {File | null} file */
  async function handleUpload(kind, file) {
    if (!file) return;
    if (!scope || !signingStore) {
      setStatus("Inicia sesión en Eloísa para guardar tu firma o timbre.", true);
      return;
    }
    busy = true;
    setStatus(kind === "signature" ? "Procesando firma…" : "Procesando timbre…");
    syncUi();
    try {
      const asset = await readImageImpl(file, kind, false, { removeWhiteBg });
      const nextProfile = await signingStore.add(scope, asset);
      if (destroyed) return;
      profile = normalizeSigningProfile(nextProfile);
      selectedIds[kind] = asset.id;
      enabled[kind] = true;
      schedulePersist();
      const label = kind === "signature" ? "Firma" : "Timbre";
      setStatus(`${label} guardada en tu perfil profesional.`);
      showToast(`${label} lista para firmar tus documentos`);
      onChange();
    } catch (err) {
      if (!destroyed) {
        setStatus(err instanceof Error && err.message ? err.message : "No se pudo cargar la imagen.", true);
      }
    } finally {
      busy = false;
      syncUi();
    }
  }

  /** @param {"signature" | "stamp"} kind */
  async function handleSetDefault(kind) {
    const asset = resolvedAsset(kind);
    if (!asset || !scope || !signingStore) return;
    busy = true;
    syncUi();
    try {
      const nextProfile = await signingStore.setDefault(scope, kind, "hhr", asset.id);
      if (destroyed) return;
      profile = normalizeSigningProfile(nextProfile);
      setStatus(kind === "signature" ? "Firma predeterminada actualizada." : "Timbre predeterminado actualizado.");
      onChange();
    } catch (err) {
      if (!destroyed) {
        setStatus(err instanceof Error && err.message ? err.message : "No se pudo actualizar.", true);
      }
    } finally {
      busy = false;
      syncUi();
    }
  }

  /** @param {"signature" | "stamp"} kind */
  async function handleRemove(kind) {
    const asset = resolvedAsset(kind);
    if (!asset || !scope || !signingStore) return;
    busy = true;
    syncUi();
    try {
      const nextProfile = await signingStore.remove(scope, asset.id);
      if (destroyed) return;
      profile = normalizeSigningProfile(nextProfile);
      if (selectedIds[kind] === asset.id) selectedIds[kind] = null;
      setStatus("Imagen eliminada de tu perfil.");
      onChange();
    } catch (err) {
      if (!destroyed) {
        setStatus(err instanceof Error && err.message ? err.message : "No se pudo eliminar la imagen.", true);
      }
    } finally {
      busy = false;
      syncUi();
    }
  }

  function syncSlidersOnly() {
    if (destroyed) return;
    const bounds = clinical.getOrderSigningBounds(docId);
    /** @type {readonly ("signature" | "stamp")[]} */
    const kinds = ["signature", "stamp"];
    for (const kind of kinds) {
      const kRefs = refs.kinds[kind];
      if (!kRefs) continue;
      syncKindSliders(kRefs, bounds, placements[docId][kind]);
    }
  }

  /**
   * Updates placement for the active document (called from sliders OR canvas drag/resize).
   * Uses lightweight slider-only sync so dragging range sliders stays smooth at 60fps.
   * @param {"signature" | "stamp"} kind
   * @param {Partial<{ x: number, y: number, width: number }>} patch
   * @param {{ persist?: boolean, notify?: boolean }} [opts]
   */
  function updatePlacement(kind, patch, { persist = true, notify = true } = {}) {
    const current = placements[docId][kind];
    placements[docId][kind] = clinical.normalizeOrderSigningBox(
      { ...current, ...patch },
      docId,
      kind
    );
    syncSlidersOnly();
    if (notify) onChange();
    if (persist) schedulePersist();
  }

  const builtDom = buildOrderSigningPanelDom({
    compact,
    draggableHint,
    docId,
    enabled,
    bounds: clinical.getOrderSigningBounds(docId),
    placementsForDoc: placements[docId],
    handlers: {
      onQuickToggle: (kind, checked) => {
        enabled[kind] = checked;
        syncUi();
        schedulePersist();
        onChange();
      },
      onToggleExpand: () => {
        expanded = !expanded;
        syncUi();
      },
      onToggleInclude: (kind, checked) => {
        enabled[kind] = checked;
        syncUi();
        schedulePersist();
        onChange();
      },
      onSelectAsset: (kind, val) => {
        selectedIds[kind] = val;
        if (val) enabled[kind] = true;
        syncUi();
        schedulePersist();
        onChange();
      },
      onUploadFile: (kind, file) => {
        void handleUpload(kind, file);
      },
      onSetDefault: (kind) => {
        void handleSetDefault(kind);
      },
      onRemove: (kind) => {
        void handleRemove(kind);
      },
      onUpdatePlacement: (kind, patch) => {
        updatePlacement(kind, patch);
      },
      onToggleRemoveWhiteBg: (checked) => {
        removeWhiteBg = checked;
      },
      onResetPlacement: () => {
        placements[docId] = clinical.getDefaultOrderSigningPlacement(docId);
        syncUi();
        schedulePersist();
        onChange();
        setStatus("Posición restablecida para este formulario.");
      },
    },
  });
  refs = builtDom.refs;
  const { root } = builtDom;

  syncUi();

  /** @param {string} nextScope */
  async function load(nextScope) {
    const seq = ++loadSeq;
    scope = String(nextScope || "").trim();
    profile = emptySigningProfile();
    selectedIds = { signature: null, stamp: null };
    const defaultPrefs = clinical.normalizeOrderSigningPrefs();
    enabled = { ...defaultPrefs.enabled };
    placements = defaultPrefs.placements;
    setStatus("");
    syncUi();

    if (!scope || !signingStore) {
      onChange();
      return;
    }

    try {
      const loaded = await signingStore.load(scope);
      if (destroyed || seq !== loadSeq) return;
      profile = normalizeSigningProfile(loaded);
      const prefs = clinical.normalizeOrderSigningPrefs(profile.orderSigning);
      enabled = { ...prefs.enabled };
      placements = prefs.placements;
      syncUi();
      onChange();
    } catch {
      if (!destroyed && seq === loadSeq) {
        setStatus("No se pudo cargar tu perfil de firma local.", true);
        syncUi();
        onChange();
      }
    }
  }

  /** @param {"lab" | "solicitud" | "encuesta" | "consentimiento"} nextDocId */
  function setDocId(nextDocId) {
    docId = clinical.normalizeOrderSigningDocId(nextDocId);
    syncUi();
  }

  function destroy() {
    destroyed = true;
    clearSaveTimer();
  }

  return {
    el: root,
    load,
    setDocId,
    getSigningForDoc,
    getSigningByDoc,
    updatePlacement,
    destroy,
  };
}

export {
  resolveOrderClinicianScope,
  createDraggableSigningOverlay,
} from "./order-signing-overlay.js";
