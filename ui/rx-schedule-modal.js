// @ts-check
/**
 * Easy-Read Visual Medication Schedule Modal ("Recetario gráfico de horarios"):
 * lets the clinician review/adjust inferred daily slots (Mañana · Mediodía · Tarde · Noche),
 * toggle plain-language Español or Bilingual Español / Rapa Nui support phrases,
 * preview, and print a large-print visual sheet in 1 click.
 *
 * Strictly XSS-safe (`el` + `textContent` only; zero `innerHTML`).
 */
import { el, svgIcon, createModalShell } from "./dom.js";
import {
  SCHEDULE_TIME_SLOTS,
  SCHEDULE_SUPPORT_PHRASES,
  extractMedicationScheduleRows,
  buildVisualMedicationScheduleHtml,
} from "../lib/clinical/medication-schedule.js";

/**
 * @import { Attention, SanitizedSession } from "../lib/clinical/types.js"
 * @import { MedicationScheduleRow, ScheduleLanguageMode } from "../lib/clinical/medication-schedule.js"
 */

/** @type {Readonly<Record<"morning" | "noon" | "afternoon" | "night", string>>} */
const SLOT_ICON = Object.freeze({
  morning: "sun",
  noon: "sun",
  afternoon: "clock",
  night: "moon",
});

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onPreviewHtml: (opts: { html: string, title: string, fileName: string }) => void,
 *   onPrintHtml: (opts: { html: string, title: string, fileName: string }) => void,
 *   showToast: (msg: string) => void,
 * }} deps
 */
export function createRxScheduleModal({
  modalEl,
  clinical,
  onPreviewHtml,
  onPrintHtml,
  showToast,
}) {
  const shell = createModalShell(modalEl);

  /** @type {Attention | null} */
  let currentAtt = null;
  /** @type {SanitizedSession | null} */
  let currentSession = null;
  /** @type {MedicationScheduleRow[]} */
  let rows = [];
  /** @type {ScheduleLanguageMode} */
  let languageMode = "es";
  /** @type {Set<string>} */
  let selectedPhraseIds = new Set(["no-stop", "water", "bring-sheet"]);
  let customNote = "";
  let nextRowSeq = 1;

  function buildDocSpec() {
    const att = currentAtt;
    const cleanName =
      (att &&
        typeof clinical?.formatOrderPatientName === "function" &&
        clinical.formatOrderPatientName(att.patientName)) ||
      att?.patientName ||
      "Paciente";
    const d = new Date();
    const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
    const dateLabel = `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;
    const html = buildVisualMedicationScheduleHtml({
      patientName: cleanName,
      rutFormatted: att?.rutFormatted || "",
      dateLabel,
      doctorName: currentSession?.doctorName || "",
      facilityName: currentSession?.nodeName || "Hospital Hanga Roa",
      rows,
      languageMode,
      supportPhraseIds: [...selectedPhraseIds],
      customNote,
    });
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 32) || "paciente";
    return {
      html,
      title: `Horario de remedios · ${cleanName}`,
      fileName: `horario_remedios_${slug}.html`,
    };
  }

  function addBlankRow() {
    nextRowSeq += 1;
    rows.push({
      id: `custom_${nextRowSeq}`,
      drug: "",
      dose: "1 comp.",
      slots: { morning: true, noon: false, afternoon: false, night: false },
      note: "",
    });
    render();
  }

  /** @param {MedicationScheduleRow} row @param {number} idx */
  function buildRowEditor(row, idx) {
    const drugInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "rxs-input rxs-drug-input",
        placeholder: "Ej.: Losartán 50 mg",
        "aria-label": "Nombre del medicamento",
        onInput: (/** @type {Event} */ e) => {
          row.drug = String(/** @type {HTMLInputElement} */ (e.target).value || "");
        },
      })
    );
    drugInput.value = row.drug;

    const doseInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "rxs-input rxs-dose-input",
        placeholder: "1 comp.",
        "aria-label": "Dosis por toma",
        onInput: (/** @type {Event} */ e) => {
          row.dose = String(/** @type {HTMLInputElement} */ (e.target).value || "");
        },
      })
    );
    doseInput.value = row.dose;

    const noteInput = /** @type {HTMLInputElement} */ (
      el("input", {
        type: "text",
        className: "rxs-input rxs-note-input",
        placeholder: "Nota breve (ej.: En ayunas · Con comida)",
        "aria-label": "Indicación sencilla del medicamento",
        onInput: (/** @type {Event} */ e) => {
          row.note = String(/** @type {HTMLInputElement} */ (e.target).value || "");
        },
      })
    );
    noteInput.value = row.note;

    return el("div", { className: "rxs-row-card", dataset: { rxsRow: row.id } }, [
      el("div", { className: "rxs-row-top" }, [
        drugInput,
        doseInput,
        el(
          "button",
          {
            type: "button",
            className: "rxs-del-btn",
            title: "Quitar medicamento",
            "aria-label": "Quitar medicamento",
            onClick: () => {
              rows.splice(idx, 1);
              render();
            },
          },
          [svgIcon("trash", 12)]
        ),
      ]),
      el(
        "div",
        { className: "rxs-slots-row", role: "group", "aria-label": "Horarios del medicamento" },
        SCHEDULE_TIME_SLOTS.map((slot) => {
          const active = Boolean(row.slots[slot.key]);
          return el(
            "button",
            {
              type: "button",
              className: `rxs-slot-btn${active ? " is-active" : ""}`,
              "aria-pressed": String(active),
              dataset: { rxsSlot: slot.key },
              onClick: () => {
                row.slots[slot.key] = !row.slots[slot.key];
                render();
              },
            },
            [
              svgIcon(SLOT_ICON[slot.key], 11),
              el("span", {
                text: languageMode === "es-rap" ? `${slot.es} · ${slot.rap}` : slot.es,
              }),
            ]
          );
        })
      ),
      noteInput,
    ]);
  }

  function render() {
    if (!modalEl || !shell.isOpen()) return;
    const cleanName =
      (currentAtt &&
        typeof clinical?.formatOrderPatientName === "function" &&
        clinical.formatOrderPatientName(currentAtt.patientName)) ||
      currentAtt?.patientName ||
      "Paciente";

    const header = el("div", { className: "order-modal-bar" }, [
      el("button", {
        type: "button",
        className: "pdf-btn back-nav-btn",
        "aria-label": "Volver",
        iconText: ["arrowLeft", "Volver", 12],
        onClick: () => close(),
      }),
      el("div", { className: "order-modal-title-wrap" }, [
        el("h2", { className: "order-modal-title", text: "Recetario gráfico" }),
        el("span", { className: "order-modal-patient phi", text: cleanName }),
      ]),
      el("button", {
        type: "button",
        className: "pdf-btn primary",
        dataset: { rxsPrint: "1" },
        iconText: ["printer", "Imprimir", 12],
        onClick: () => {
          const valid = rows.filter((r) => r.drug.trim());
          if (!valid.length) {
            showToast("Agrega al menos un medicamento para imprimir");
            return;
          }
          onPrintHtml(buildDocSpec());
        },
      }),
    ]);

    const customNoteArea = /** @type {HTMLTextAreaElement} */ (
      el("textarea", {
        className: "rxs-textarea",
        rows: 2,
        placeholder: "Ej.: Próximo control en 30 días en policlínico de crónicos.",
        "aria-label": "Indicaciones adicionales para el paciente",
        onInput: (/** @type {Event} */ e) => {
          customNote = String(/** @type {HTMLTextAreaElement} */ (e.target).value || "");
        },
      })
    );
    customNoteArea.value = customNote;

    const body = el("div", { className: "order-modal-body rxs-body" }, [
      el("div", { className: "rxs-lang-bar" }, [
        el("span", { className: "rxs-section-label", text: "Idioma de la hoja" }),
        el("div", { className: "rxs-lang-group", role: "group", "aria-label": "Idioma del recetario" }, [
          el("button", {
            type: "button",
            className: `rxs-lang-btn${languageMode === "es" ? " is-active" : ""}`,
            "aria-pressed": String(languageMode === "es"),
            dataset: { rxsLang: "es" },
            text: "Español sencillo",
            onClick: () => {
              languageMode = "es";
              render();
            },
          }),
          el("button", {
            type: "button",
            className: `rxs-lang-btn${languageMode === "es-rap" ? " is-active" : ""}`,
            "aria-pressed": String(languageMode === "es-rap"),
            dataset: { rxsLang: "es-rap" },
            text: "Español / Rapa Nui",
            onClick: () => {
              languageMode = "es-rap";
              render();
            },
          }),
        ]),
      ]),
      el("div", { className: "rxs-list-head" }, [
        el("span", { className: "rxs-section-label", text: `Medicamentos (${rows.length})` }),
        el("button", {
          type: "button",
          className: "rxs-add-btn",
          dataset: { rxsAddRow: "1" },
          iconText: ["plus", "Agregar", 11],
          onClick: () => addBlankRow(),
        }),
      ]),
      el(
        "div",
        { className: "rxs-rows" },
        rows.length
          ? rows.map((row, idx) => buildRowEditor(row, idx))
          : [
              el("div", {
                className: "rxs-empty",
                text: "Esta atención no tiene fármacos activos registrados. Usa «Agregar» para crear la hoja manualmente.",
              }),
            ]
      ),
      el("section", { className: "rxs-phrases-box" }, [
        el("div", { className: "rxs-section-label", text: "Frases de apoyo para el paciente" }),
        ...SCHEDULE_SUPPORT_PHRASES.map((phrase) => {
          const checked = selectedPhraseIds.has(phrase.id);
          const input = /** @type {HTMLInputElement} */ (
            el("input", {
              type: "checkbox",
              onChange: () => {
                if (selectedPhraseIds.has(phrase.id)) selectedPhraseIds.delete(phrase.id);
                else selectedPhraseIds.add(phrase.id);
                render();
              },
            })
          );
          input.checked = checked;
          return el("label", { className: "rxs-phrase-item" }, [
            input,
            el("span", { className: "rxs-phrase-copy" }, [
              el("span", { className: "rxs-phrase-es", text: phrase.es }),
              languageMode === "es-rap" &&
                el("span", { className: "rxs-phrase-rap", text: phrase.rap }),
            ]),
          ]);
        }),
      ]),
      el("div", { className: "rxs-custom-wrap" }, [
        el("label", { className: "rxs-section-label", text: "Nota breve opcional" }),
        customNoteArea,
      ]),
      el("div", { className: "rxs-footer-actions" }, [
        el("button", {
          type: "button",
          className: "rxs-preview-btn",
          dataset: { rxsPreview: "1" },
          iconText: ["eye", "Vista previa", 12],
          onClick: () => {
            const valid = rows.filter((r) => r.drug.trim());
            if (!valid.length) {
              showToast("Agrega al menos un medicamento para previsualizar");
              return;
            }
            onPreviewHtml(buildDocSpec());
          },
        }),
        el("button", {
          type: "button",
          className: "pdf-btn primary rxs-print-main",
          iconText: ["printer", "Imprimir hoja letra grande", 12],
          onClick: () => {
            const valid = rows.filter((r) => r.drug.trim());
            if (!valid.length) {
              showToast("Agrega al menos un medicamento para imprimir");
              return;
            }
            onPrintHtml(buildDocSpec());
          },
        }),
      ]),
    ]);

    modalEl.replaceChildren(header, body);
  }

  /** @param {Attention | null} att @param {SanitizedSession | null} [session] */
  function open(att, session = null) {
    if (!modalEl || !att) return;
    currentAtt = att;
    currentSession = session;
    rows = extractMedicationScheduleRows(att);
    customNote = "";
    shell.show();
    render();
  }

  function close() {
    shell.hide();
    currentAtt = null;
  }

  return {
    open,
    close,
    isOpen: () => shell.isOpen(),
  };
}
