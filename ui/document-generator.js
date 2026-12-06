import {
  GENERATED_DOCUMENTS,
  DOCUMENT_IMAGE_PLACEMENT,
  buildGeneratedDocumentHtml,
  getDocumentPatient,
  getScreenPatientKey,
  isDocumentImageAllowed,
  isEmbeddedDocumentLogo,
  matchesDocumentAttention,
} from "../lib/clinical/document-generator.js";
import { formatInputDate, cleanText } from "../lib/clinical/formatters.js";
import { formatDateCL } from "../lib/clinical/orders-common.js";
import { el } from "./dom.js";
import { buildOrderModalTopbar } from "./order-patient-card.js";
import { emptySigningProfile, readSigningImage, signingAssetSlot } from "./document-signing-assets.js";

const BRANDS = { hhr: "Versión HHR", neutral: "Versión neutra" };
const IMAGE_LABELS = { signature: "Firma", stamp: "Timbre" };
const CONTEXT_WARNING = "Cambió el paciente o la atención. Vuelve al contexto original o abre un documento nuevo.";

function labeled(text, input, className = "order-field") {
  return el("label", { className }, [el("span", { text }), input]);
}

function choices(title, name, options, selected, select) {
  return el("fieldset", { className: "document-choices" }, [
    el("legend", { text: title }),
    el("div", { className: "document-choice-row" }, options.map(([value, text]) =>
      el("label", {}, [
        el("input", {
          name, value, type: "radio", checked: value === selected,
          autofocus: name === "document-type" && value === selected,
          onChange: (event) => {
            if (event.currentTarget.checked) select(value);
          },
        }),
        el("span", { text }),
      ])
    )),
  ]);
}

/**
 * Edits a transient document for one encounter, with a private per-clinician
 * graphics library and a single renderer for preview and print.
 * @param {{
 *   dialog: HTMLDialogElement,
 *   getContext: () => {attention: any, scope: string, screenPatient: any},
 *   signingStore: ReturnType<typeof import("./document-signing-assets.js").createDocumentSigningStore>,
 *   loadLogo: (variant: "hhr" | "neutral") => Promise<string>,
 *   printHtml: (payload: {html: string, title: string, fileName: string}) => boolean,
 *   showToast: (message: string) => void,
 * }} options
 */
export function createDocumentGenerator({ dialog, getContext, signingStore, loadLogo, printHtml, showToast }) {
  /** @type {any} */
  let draft = null;
  /** @type {any} */
  let refs = null;

  function isOpen() {
    return dialog.open;
  }

  function clearClosedDialog() {
    if (dialog.open) return;
    draft = null;
    refs = null;
    dialog.replaceChildren();
  }

  dialog.addEventListener("close", clearClosedDialog);

  function close() {
    if (dialog.open) dialog.close();
    if (draft) clearClosedDialog();
  }

  function contextMatches(current) {
    const context = getContext();
    if (current.scope !== context.scope || !matchesDocumentAttention(current.patient, context.attention)) {
      return false;
    }
    const key = getScreenPatientKey(context.screenPatient);
    if (key) current.lastScreenKey = key;
    const expectedRun = getScreenPatientKey({ rutRaw: current.patient.run });
    const expectedName = getScreenPatientKey({ name: current.patient.name });
    return [current.openedScreenKey, expectedRun || expectedName, expectedName].includes(current.lastScreenKey);
  }

  function feedback(message = "", error = false) {
    refs.feedback.textContent = message;
    refs.feedback.classList.toggle("is-error", error);
  }

  function currentImage(kind) {
    const slot = signingAssetSlot(kind, draft.variant);
    const selected = draft.selected[slot] ?? draft.profile.defaults[slot];
    const asset = draft.profile.assets.find((item) => item.id === selected);
    return isDocumentImageAllowed(asset, kind, draft.variant) ? asset : null;
  }

  function currentFields() {
    return draft.byType[draft.type];
  }

  function payload() {
    const { date, fields } = currentFields();
    return {
      html: buildGeneratedDocumentHtml({
        type: draft.type,
        variant: draft.variant,
        patient: draft.patient,
        fields,
        professional: draft.professional,
        date,
        logoUrl: draft.logos[draft.variant],
        signature: currentImage("signature"),
        stamp: currentImage("stamp"),
        placement: draft.placement,
      }),
      title: GENERATED_DOCUMENTS[draft.type].title,
      fileName: [draft.type, draft.variant, formatDateCL(date)].join("_") + ".html",
    };
  }

  function refreshContext() {
    if (!draft || !isOpen()) return false;
    const valid = contextMatches(draft);
    const logoAvailable = isEmbeddedDocumentLogo(draft.logos[draft.variant]);
    const ready = valid && draft.ready && !draft.imagesBusy && logoAvailable;
    refs.contextWarning.textContent = valid ? "" : CONTEXT_WARNING;
    refs.contextWarning.hidden = valid;
    refs.printBtn.disabled = !ready;
    refs.previewBtn.disabled = !draft.preview && !ready;
    refs.figure.hidden = !ready;
    if (!ready && refs.frame.hasAttribute("srcdoc")) refs.frame.removeAttribute("srcdoc");
    if (ready && draft.preview && !refs.frame.hasAttribute("srcdoc")) renderPreview();
    if (valid && draft.ready && !logoAvailable) feedback("No se pudo cargar el logotipo del encabezado.", true);
    return ready;
  }

  function renderPreview() {
    try {
      refs.frame.srcdoc = payload().html;
    } catch (error) {
      feedback(error.message, true);
    }
  }

  function showPreview() {
    if (!draft.preview && (!refreshContext() || !refs.date.reportValidity())) return;
    draft.preview = !draft.preview;
    const { preview } = draft;
    refs.editor.hidden = preview;
    refs.preview.hidden = !preview;
    refs.previewBtn.setAttribute("aria-pressed", String(preview));
    refs.previewBtn.setAttribute("aria-label", preview ? "Volver a edición" : "Vista previa");
    refs.previewBtn.title = preview ? "Volver a edición" : "Vista previa";
    refs.previewLabel.textContent = preview ? "Editar" : "Vista previa";
    refs.frame.removeAttribute("srcdoc");
    refreshContext();
    if (preview) refs.previewTitle.focus();
    else refs.editor.querySelector("textarea")?.focus();
  }

  function print() {
    if (!refreshContext()) return;
    if (!refs.date.validity.valid) {
      if (draft.preview) showPreview();
      refs.date.reportValidity();
      return;
    }
    try {
      if (!printHtml(payload())) feedback("No se pudo abrir la impresión. Intenta nuevamente.", true);
    } catch (error) {
      feedback(error.message, true);
    }
  }

  function renderFields() {
    const { fields, date } = currentFields();
    refs.date.value = date;
    refs.clinicalFields.replaceChildren(...GENERATED_DOCUMENTS[draft.type].fields.map((field) => {
      const input = /** @type {HTMLTextAreaElement} */ (el("textarea", {
        className: "order-field-input document-textarea",
        name: field.key,
        rows: field.rows,
        maxlength: 8000,
        onInput: (event) => { fields[field.key] = event.currentTarget.value; },
      }));
      input.value = fields[field.key] || "";
      return labeled(field.label, input);
    }));
  }

  function updateImages() {
    for (const kind of Object.keys(IMAGE_LABELS)) {
      const refsForKind = refs.images[kind];
      const selected = currentImage(kind);
      const slot = signingAssetSlot(kind, draft.variant);
      const available = draft.profile.assets.filter((asset) => isDocumentImageAllowed(asset, kind, draft.variant));
      refsForKind.select.replaceChildren(
        el("option", { value: "", text: kind === "signature" ? "Sin firma" : "Sin timbre" }),
        ...available.map((asset) => el("option", {
          value: asset.id,
          text: asset.name + (draft.profile.defaults[slot] === asset.id ? " · Por defecto" : ""),
        }))
      );
      refsForKind.select.value = selected?.id || "";
      refsForKind.image.hidden = !selected;
      if (selected) refsForKind.image.src = selected.dataUrl;
      else refsForKind.image.removeAttribute("src");
      refsForKind.select.disabled = draft.imagesBusy || available.length === 0;
      refsForKind.file.disabled = draft.imagesBusy;
      if (refsForKind.neutral) refsForKind.neutral.disabled = draft.imagesBusy;
      refsForKind.defaultBtn.disabled = draft.imagesBusy || !selected || draft.profile.defaults[slot] === selected.id;
      refsForKind.removeBtn.disabled = draft.imagesBusy || !selected;
      refsForKind.position.disabled = !selected;
    }
  }

  async function changeImages(operation, message) {
    const current = draft;
    if (!current || current.imagesBusy || !contextMatches(current)) return;
    current.imagesBusy = true;
    updateImages();
    refreshContext();
    try {
      const profile = await operation(current);
      if (draft !== current || !profile) return;
      current.profile = profile;
      feedback(message);
    } catch (error) {
      if (draft === current) feedback(error.message || "No se pudo actualizar la imagen.", true);
    } finally {
      if (draft === current) {
        current.imagesBusy = false;
        updateImages();
        refreshContext();
      }
    }
  }

  function imageControls(kind) {
    const label = IMAGE_LABELS[kind];
    const select = el("select", {
      className: "order-select",
      name: kind + "-image",
      onChange: (event) => {
        draft.selected[signingAssetSlot(kind, draft.variant)] = event.currentTarget.value;
        updateImages();
      },
    });
    const neutral = kind === "stamp"
      ? /** @type {HTMLInputElement} */ (el("input", { type: "checkbox", name: "neutral-stamp" }))
      : null;
    const file = el("input", {
      type: "file", accept: "image/png,image/jpeg", name: "upload-" + kind, className: "document-file-input",
      onChange: (event) => {
        const input = event.currentTarget;
        const image = input.files[0];
        const isNeutral = Boolean(neutral?.checked);
        input.value = "";
        if (!image) return;
        void changeImages(async (current) => {
          const asset = await readSigningImage(image, kind, isNeutral);
          if (draft !== current || !contextMatches(current)) return null;
          const profile = await signingStore.add(current.scope, asset);
          const variant = kind === "stamp" && !asset.neutral ? "hhr" : current.variant;
          current.selected[signingAssetSlot(kind, variant)] = asset.id;
          return profile;
        }, "Imagen guardada en tu perfil local.");
      },
    });
    const image = el("img", { className: "document-signing-thumbnail", alt: label + " seleccionada", hidden: true });
    const defaultBtn = el("button", {
      type: "button", className: "order-mini-btn", text: "Usar por defecto",
      onClick: () => {
        const asset = currentImage(kind);
        if (!asset) return;
        void changeImages((current) => signingStore.setDefault(current.scope, kind, current.variant, asset.id),
          "Imagen predeterminada actualizada.");
      },
    });
    const removeBtn = el("button", {
      type: "button", className: "order-mini-btn", text: "Eliminar del perfil",
      onClick: () => {
        const asset = currentImage(kind);
        if (asset) void changeImages((current) => signingStore.remove(current.scope, asset.id), "Imagen eliminada.");
      },
    });
    const position = el("fieldset", { className: "document-image-position" }, [
      el("legend", { text: "Posición y tamaño de " + label.toLowerCase() }),
      ...[["x", "Horizontal", 0, 100], ["y", "Vertical", 0, 100], ["width", "Tamaño", 18, 75]]
        .map(([key, text, min, max]) => labeled(text, el("input", {
          name: kind + "-" + key, type: "range", min, max, value: draft.placement[kind][key],
          onInput: (event) => { draft.placement[kind][key] = Number(event.currentTarget.value); },
        }))),
    ]);
    refs.images[kind] = { select, file, image, neutral, defaultBtn, removeBtn, position };
    return el("fieldset", { className: "document-image-controls" }, [
      el("legend", { text: label }),
      labeled("Imagen de " + label.toLowerCase(), select),
      image,
      neutral && el("label", { className: "document-checkbox" }, [neutral, " Timbre apto para versión neutra"]),
      labeled("Cargar " + label.toLowerCase() + " (PNG o JPG)", file),
      el("div", { className: "document-image-actions" }, [defaultBtn, removeBtn]),
      position,
    ]);
  }

  function build() {
    refs = { images: {} };
    const { topbar, previewBtn, printBtn, printBtnLabel } = buildOrderModalTopbar({
      icon: "fileText", title: "Generar documento", titleId: "documentGeneratorTitle",
      backAriaLabel: "Volver desde generar documento",
      headerPatient: el("span", { className: "order-modal-patient phi", text: draft.patient.name }),
      previewTitle: "Vista previa", printTitle: "Imprimir o guardar como PDF",
      onClose: close, onPreview: showPreview, onPrint: print,
    });
    refs.previewBtn = previewBtn;
    refs.printBtn = printBtn;
    refs.previewLabel = el("span", { className: "document-preview-label", text: "Vista previa" });
    previewBtn.append(refs.previewLabel);
    previewBtn.setAttribute("aria-pressed", "false");
    printBtnLabel.textContent = "Imprimir / PDF";
    refs.contextWarning = el("p", { className: "document-context-warning", role: "alert", hidden: true });
    refs.feedback = el("p", { className: "document-feedback", role: "status" });

    const patientSummary = [draft.patient.run, formatDateCL(draft.patient.birthDate)]
      .filter(Boolean).join(" · ");
    const patient = el("section", { className: "order-card order-patient-card document-patient-card phi", "aria-label": "Paciente identificado" }, [
      el("strong", { text: draft.patient.name }),
      patientSummary && el("span", { text: patientSummary }),
    ]);
    const selection = el("section", { className: "order-card document-selection" }, [
      choices("Tipo de documento", "document-type", Object.entries(GENERATED_DOCUMENTS)
        .map(([key, template]) => [key, template.title]), draft.type, (type) => {
        draft.type = type;
        renderFields();
        if (draft.preview && !refs.date.validity.valid) {
          showPreview();
          refs.date.focus();
        } else {
          refs.frame.removeAttribute("srcdoc");
          refreshContext();
        }
      }),
      choices("Encabezado", "document-brand", Object.entries(BRANDS), draft.variant, (variant) => {
        draft.variant = variant;
        updateImages();
        refs.frame.removeAttribute("srcdoc");
        feedback();
        refreshContext();
      }),
    ]);
    refs.date = el("input", {
      type: "date", name: "issue-date", required: true, className: "order-field-input",
      onInput: (event) => { currentFields().date = event.currentTarget.value; },
    });
    refs.clinicalFields = el("div", { className: "document-clinical-fields" });
    refs.editor = el("form", {
      className: "document-editor", autocomplete: "off",
      onSubmit: (event) => event.preventDefault(),
    }, [
      el("section", { className: "order-card" }, [refs.clinicalFields, labeled("Fecha de emisión", refs.date)]),
      el("details", { className: "order-card document-signing" }, [
        el("summary", { text: "Firma y timbre" }),
        el("div", { className: "document-signing-fields" }, [imageControls("signature"), imageControls("stamp")]),
      ]),
    ]);
    refs.previewTitle = el("h2", { text: "Vista previa", tabindex: -1 });
    refs.frame = el("iframe", { className: "document-preview-frame phi", title: "Documento para imprimir", sandbox: "" });
    refs.figure = el("div", { className: "document-preview-figure" }, [refs.frame]);
    refs.preview = el("section", { className: "document-preview", hidden: true }, [refs.previewTitle, refs.figure]);

    dialog.replaceChildren(topbar, el("div", { className: "order-modal-body document-generator-body" }, [
      patient, refs.contextWarning, refs.feedback, selection, refs.editor, refs.preview,
    ]));
    renderFields();
    updateImages();
  }

  async function prepare(current) {
    const [hhr, neutral, assets] = await Promise.allSettled([
      loadLogo("hhr"), loadLogo("neutral"), signingStore.load(current.scope),
    ]);
    if (draft !== current) return;
    current.logos = {
      hhr: hhr.status === "fulfilled" ? hhr.value : "",
      neutral: neutral.status === "fulfilled" ? neutral.value : "",
    };
    if (assets.status === "fulfilled") {
      current.profile = assets.value;
      current.selected = { ...assets.value.defaults };
    } else {
      feedback("No se pudieron recuperar las imágenes guardadas.", true);
    }
    current.imagesBusy = false;
    current.ready = true;
    updateImages();
    refreshContext();
  }

  function open(attention, session) {
    const context = getContext();
    const patient = getDocumentPatient(attention);
    if (!context.scope || !patient || !matchesDocumentAttention(patient, context.attention)) {
      showToast("Selecciona una atención con un paciente identificado.");
      return;
    }
    close();
    const openedScreenKey = getScreenPatientKey(context.screenPatient);
    const date = formatInputDate(new Date());
    draft = {
      scope: context.scope, patient, openedScreenKey, lastScreenKey: openedScreenKey,
      professional: cleanText(session?.doctorName),
      type: "orden_externa", variant: "hhr", preview: false, logos: {}, ready: false,
      byType: Object.fromEntries(Object.keys(GENERATED_DOCUMENTS).map((key) => [key, { date, fields: {} }])),
      profile: emptySigningProfile(), selected: {}, imagesBusy: true,
      placement: { signature: { ...DOCUMENT_IMAGE_PLACEMENT.signature }, stamp: { ...DOCUMENT_IMAGE_PLACEMENT.stamp } },
    };
    build();
    dialog.showModal();
    refreshContext();
    void prepare(draft);
  }

  return { open, close, isOpen, refreshContext };
}
