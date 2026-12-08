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
import { el, svgIcon } from "./dom.js";
import {
  emptySigningProfile,
  normalizeSigningProfile,
  readSigningImage,
} from "./document-signing-assets.js";

const SAVE_DEBOUNCE_MS = 280;

const DOC_LABELS = Object.freeze({
  lab: "Orden de laboratorio",
  solicitud: "Solicitud de imagenología",
  encuesta: "Encuesta medio de contraste",
  consentimiento: "Consentimiento informado",
});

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
  const refs = { kinds: {} };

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
      const setVal = (/** @type {HTMLInputElement} */ input, /** @type {number} */ val) => {
        const next = String(val);
        if (input.value !== next) input.value = next;
      };
      kRefs.sliderX.min = String(bounds.minX);
      kRefs.sliderX.max = String(bounds.maxX);
      setVal(kRefs.sliderX, box.x);
      kRefs.sliderY.min = String(bounds.minY);
      kRefs.sliderY.max = String(bounds.maxY);
      setVal(kRefs.sliderY, box.y);
      kRefs.sliderW.min = String(bounds.minWidth);
      kRefs.sliderW.max = String(bounds.maxWidth);
      setVal(kRefs.sliderW, box.width);
      kRefs.valW.textContent = `${Math.round(box.width)}%`;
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
      const box = placements[docId][kind];
      const setVal = (/** @type {HTMLInputElement} */ input, /** @type {number} */ val) => {
        const next = String(val);
        if (input.value !== next) input.value = next;
      };
      kRefs.sliderX.min = String(bounds.minX);
      kRefs.sliderX.max = String(bounds.maxX);
      setVal(kRefs.sliderX, box.x);
      kRefs.sliderY.min = String(bounds.minY);
      kRefs.sliderY.max = String(bounds.maxY);
      setVal(kRefs.sliderY, box.y);
      kRefs.sliderW.min = String(bounds.minWidth);
      kRefs.sliderW.max = String(bounds.maxWidth);
      setVal(kRefs.sliderW, box.width);
      kRefs.valW.textContent = `${Math.round(box.width)}%`;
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

  /** @param {"signature" | "stamp"} kind */
  function buildKindCard(kind) {
    const title = kind === "signature" ? "Firma del médico" : "Timbre profesional";
    const emptyText = kind === "signature" ? "Sube tu firma (PNG/JPG)" : "Sube tu timbre (PNG/JPG)";

    const includeCheckbox = el("input", {
      type: "checkbox",
      checked: enabled[kind] ? true : null,
      "aria-label": `Incluir ${kind === "signature" ? "firma" : "timbre"}`,
      onChange: (/** @type {Event} */ e) => {
        enabled[kind] = /** @type {HTMLInputElement} */ (e.target).checked;
        syncUi();
        schedulePersist();
        onChange();
      },
    });

    const thumbImg = el("img", {
      className: "order-signing-thumb-img hidden",
      alt: kind === "signature" ? "Vista previa de firma" : "Vista previa de timbre",
    });
    const thumbEmpty = el("span", {
      className: "order-signing-thumb-empty",
      text: emptyText,
    });
    const thumbBox = el("div", { className: "order-signing-thumb" }, [thumbImg, thumbEmpty]);

    const select = el("select", {
      className: "order-select",
      "aria-label": kind === "signature" ? "Elegir firma guardada" : "Elegir timbre guardado",
      onChange: (/** @type {Event} */ e) => {
        const val = /** @type {HTMLSelectElement} */ (e.target).value;
        selectedIds[kind] = val;
        if (val) enabled[kind] = true;
        syncUi();
        schedulePersist();
        onChange();
      },
    });

    const fileInput = el("input", {
      className: "hidden",
      type: "file",
      accept: "image/png,image/jpeg",
      "aria-label": kind === "signature" ? "Archivo de imagen de firma" : "Archivo de imagen de timbre",
      dataset: { signingUpload: kind },
      onChange: (/** @type {Event} */ e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const file = input.files?.[0] || null;
        input.value = "";
        void handleUpload(kind, file);
      },
    });

    const uploadBtn = el("button", {
      className: "order-mini-btn order-signing-upload-btn",
      type: "button",
      iconText: ["plus", "Subir", 11],
      title: kind === "signature" ? "Subir imagen de firma (PNG o JPG)" : "Subir imagen de timbre (PNG o JPG)",
      "aria-label": kind === "signature" ? "Subir firma" : "Subir timbre",
      onClick: () => fileInput.click(),
    });

    const defaultBtn = el("button", {
      className: "order-mini-btn",
      type: "button",
      iconText: ["check", "Por defecto", 11],
      title: `Usar como ${kind === "signature" ? "firma" : "timbre"} predeterminado`,
      onClick: () => void handleSetDefault(kind),
    });

    const removeBtn = el("button", {
      className: "order-mini-btn danger",
      type: "button",
      icon: ["trash", 11],
      title: kind === "signature" ? "Eliminar firma seleccionada" : "Eliminar timbre seleccionado",
      "aria-label": kind === "signature" ? "Eliminar firma" : "Eliminar timbre",
      onClick: () => void handleRemove(kind),
    });

    const bounds = clinical.getOrderSigningBounds(docId);
    const valW = el("span", { className: "order-signing-val", text: `${placements[docId][kind].width}%` });

    const sliderX = el("input", {
      type: "range",
      min: String(bounds.minX),
      max: String(bounds.maxX),
      step: "0.5",
      value: String(placements[docId][kind].x),
      "aria-label": `Posición horizontal de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        updatePlacement(kind, { x: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    });
    const sliderY = el("input", {
      type: "range",
      min: String(bounds.minY),
      max: String(bounds.maxY),
      step: "0.5",
      value: String(placements[docId][kind].y),
      "aria-label": `Posición vertical de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        updatePlacement(kind, { y: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    });
    const sliderW = el("input", {
      type: "range",
      min: String(bounds.minWidth),
      max: String(bounds.maxWidth),
      step: "1",
      value: String(placements[docId][kind].width),
      "aria-label": `Tamaño de ${kind === "signature" ? "firma" : "timbre"}`,
      onInput: (/** @type {Event} */ e) =>
        updatePlacement(kind, { width: Number(/** @type {HTMLInputElement} */ (e.target).value) }),
    });

    const slidersWrap = el("div", { className: "order-signing-sliders hidden" }, [
      el("label", { className: "order-signing-slider-row" }, [
        el("span", { text: "Horizontal" }),
        sliderX,
      ]),
      el("label", { className: "order-signing-slider-row" }, [
        el("span", { text: "Vertical" }),
        sliderY,
      ]),
      el("label", { className: "order-signing-slider-row" }, [
        el("span", { className: "order-signing-slider-head" }, [el("span", { text: "Tamaño" }), valW]),
        sliderW,
      ]),
    ]);

    refs.kinds[kind] = {
      includeCheckbox,
      thumbImg,
      thumbEmpty,
      select,
      fileInput,
      uploadBtn,
      defaultBtn,
      removeBtn,
      slidersWrap,
      sliderX,
      sliderY,
      sliderW,
      valW,
    };

    return el("div", { className: "order-signing-slot", dataset: { signingKind: kind } }, [
      el("div", { className: "order-signing-slot-head" }, [
        el("span", { className: "order-signing-slot-title", text: title }),
        el("label", { className: "order-signing-inline-check" }, [
          includeCheckbox,
          el("span", { text: "Incluir" }),
        ]),
      ]),
      thumbBox,
      select,
      el("div", { className: "order-signing-actions" }, [
        uploadBtn,
        defaultBtn,
        removeBtn,
        fileInput,
      ]),
      slidersWrap,
    ]);
  }

  // Header bar (1 compact line when collapsed)
  const quickSigCheckbox = el("input", {
    type: "checkbox",
    "aria-label": "Incluir firma en el documento",
    dataset: { signingToggle: "signature" },
    onChange: (/** @type {Event} */ e) => {
      enabled.signature = /** @type {HTMLInputElement} */ (e.target).checked;
      syncUi();
      schedulePersist();
      onChange();
    },
  });
  const quickSigLabel = el("span", { text: "Sin firma" });
  const quickSigChip = el("label", { className: "order-chip order-signing-chip is-empty" }, [
    quickSigCheckbox,
    quickSigLabel,
  ]);
  refs.quickSigCheckbox = quickSigCheckbox;
  refs.quickSigLabel = quickSigLabel;
  refs.quickSigChip = quickSigChip;

  const quickStampCheckbox = el("input", {
    type: "checkbox",
    "aria-label": "Incluir timbre en el documento",
    dataset: { signingToggle: "stamp" },
    onChange: (/** @type {Event} */ e) => {
      enabled.stamp = /** @type {HTMLInputElement} */ (e.target).checked;
      syncUi();
      schedulePersist();
      onChange();
    },
  });
  const quickStampLabel = el("span", { text: "Sin timbre" });
  const quickStampChip = el("label", { className: "order-chip order-signing-chip is-empty" }, [
    quickStampCheckbox,
    quickStampLabel,
  ]);
  refs.quickStampCheckbox = quickStampCheckbox;
  refs.quickStampLabel = quickStampLabel;
  refs.quickStampChip = quickStampChip;

  const toggleBtnText = el("span", { text: "Subir firma / timbre" });
  const toggleBtn = el(
    "button",
    {
      className: "order-mini-btn order-signing-toggle-btn",
      type: "button",
      dataset: { signingExpand: "1" },
      "aria-expanded": "false",
      onClick: () => {
        expanded = !expanded;
        syncUi();
      },
    },
    [svgIcon("settings", 11), toggleBtnText]
  );
  refs.toggleBtn = toggleBtn;
  refs.toggleBtnText = toggleBtnText;

  const header = el("div", { className: "order-signing-header" }, [
    el("div", { className: "order-signing-title-wrap" }, [
      svgIcon("edit", 12),
      el("span", { className: "order-signing-title", text: "Firma y timbre" }),
    ]),
    el("div", { className: "order-signing-quick" }, [quickSigChip, quickStampChip]),
    toggleBtn,
  ]);

  const sessionNotice = el("p", {
    className: "order-signing-notice hidden",
    text: "Inicia sesión en Eloísa para subir y guardar firma y timbre en tu perfil local.",
  });
  refs.sessionNotice = sessionNotice;

  const removeBgCheckbox = el("input", {
    type: "checkbox",
    checked: true,
    onChange: (/** @type {Event} */ e) => {
      removeWhiteBg = /** @type {HTMLInputElement} */ (e.target).checked;
    },
  });

  const resetBtn = el("button", {
    className: "order-mini-btn",
    type: "button",
    iconText: ["undo", "Restablecer posición", 11],
    title: "Volver a la posición calibrada del formulario",
    onClick: () => {
      placements[docId] = clinical.getDefaultOrderSigningPlacement(docId);
      syncUi();
      schedulePersist();
      onChange();
      setStatus("Posición restablecida para este formulario.");
    },
  });
  refs.resetBtn = resetBtn;

  const docContextBadge = el("span", {
    className: "order-signing-doc-badge",
    text: DOC_LABELS[docId] || "Formulario",
  });
  refs.docContextBadge = docContextBadge;

  const status = el("div", {
    className: "order-signing-status hidden",
    role: "status",
    "aria-live": "polite",
  });
  refs.status = status;

  const drawerChildren = [
    sessionNotice,
    el("div", { className: "order-signing-grid" }, [
      buildKindCard("signature"),
      buildKindCard("stamp"),
    ]),
    el("div", { className: "order-signing-footer" }, [
      el("label", { className: "order-signing-inline-check" }, [
        removeBgCheckbox,
        el("span", { text: "Quitar fondo blanco al subir" }),
      ]),
      el("div", { className: "order-signing-footer-right" }, [docContextBadge, resetBtn]),
    ]),
    draggableHint
      ? el("p", {
          className: "order-signing-hint",
          text: "Consejo: arrastra la firma o el timbre directamente sobre la hoja para ajustarlos al milímetro.",
        })
      : null,
    status,
  ];

  const drawer = el("div", { className: "order-signing-drawer hidden" }, drawerChildren);
  refs.drawer = drawer;

  const root = el(
    "section",
    {
      className: `order-card order-signing-card${compact ? " is-compact" : ""}`,
      "aria-label": "Firma y timbre del profesional",
    },
    [header, drawer]
  );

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
