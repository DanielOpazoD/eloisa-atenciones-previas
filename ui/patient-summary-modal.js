/**
 * Instant, deterministic, zero-AI longitudinal patient clinical summary dialog.
 * Strictly XSS-safe (`el`, `svgIcon`, `textContent` only; zero `innerHTML`,
 * zero direct extension API calls, zero direct store mutations).
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";

const INITIAL_DX_LIMIT = 10;

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {ReturnType<ClinicalDomainApi["buildPatientLongitudinalSummary"]>} PatientLongitudinalSummary
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachmentItem
 * @typedef {{
 *   previsionLabel?: string,
 *   phones?: Array<{ digits?: string, display: string, label?: string }>,
 * } | null} PatientProfileSummary
 * @typedef {{
 *   attentions: Attention[],
 *   patientContext?: Attention | null,
 *   isFullHistory?: boolean,
 *   rangeDays?: number,
 *   loading?: boolean,
 *   profile?: PatientProfileSummary,
 *   attachments?: ClinicalAttachmentItem[],
 *   farmacosEnUso?: unknown[],
 *   extrasLoading?: boolean,
 * }} LiveSummaryContext
 */

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: ClinicalDomainApi,
 *   onCopy: (text: string, toastMsg: string) => void | Promise<void>,
 *   onOpenFullHistory?: ((att: Attention) => void) | null,
 *   onOpenAttachment?: ((doc: ClinicalAttachmentItem) => void) | null,
 *   onOpenReferral?: ((att: Attention | null, summary: PatientLongitudinalSummary) => void) | null,
 *   getLiveContext?: ((seedAtt: Attention | null) => LiveSummaryContext) | null,
 * }} opts
 */
export function createPatientSummaryModal({
  modalEl,
  clinical,
  onCopy,
  onOpenFullHistory = null,
  onOpenAttachment = null,
  onOpenReferral = null,
  getLiveContext = null,
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {Attention | null} */
  let seedAtt = null;
  /** @type {Attention[] | null} */
  let explicitAttentions = null;
  /** @type {"clinical" | "brief"} */
  let copyFormat = "clinical";
  let showAllDx = false;

  function isOpen() {
    return openFlag && Boolean(modalEl && !modalEl.classList.contains("hidden"));
  }

  function close() {
    const wasOpen = openFlag;
    openFlag = false;
    seedAtt = null;
    explicitAttentions = null;
    showAllDx = false;
    if (modalEl) {
      modalEl.classList.add("hidden");
      modalEl.replaceChildren();
    }
    if (wasOpen) focusRestorer.restore();
  }

  /** @returns {LiveSummaryContext} */
  function resolveContext() {
    if (typeof getLiveContext === "function") {
      return getLiveContext(seedAtt);
    }
    return {
      attentions: Array.isArray(explicitAttentions) ? explicitAttentions : seedAtt ? [seedAtt] : [],
      patientContext: seedAtt || null,
      isFullHistory: true,
      rangeDays: 0,
      loading: false,
    };
  }

  /**
   * @param {PatientLongitudinalSummary["patient"]} patient
   * @param {PatientLongitudinalSummary["meta"]} meta
   */
  function buildSummaryHeader(patient, meta) {
    const subParts = [
      patient.cleanName,
      patient.compactAge,
      meta.totalEncounters > 0 ? `${meta.totalEncounters} at.` : "",
    ].filter(Boolean);

    return el("div", { className: "rx-text-head" }, [
      el("button", {
        className: "rx-text-back-btn",
        type: "button",
        dataset: { psAction: "close" },
        title: "Volver (Esc)",
        onClick: close,
        iconText: ["arrowLeft", "Volver"],
      }),
      el("div", { className: "rx-text-title-wrap" }, [
        el("div", { className: "rx-text-title", text: "Resumen clínico" }),
        el("div", {
          className: "rx-text-sub phi",
          title: [patient.fullName, patient.rutFormatted].filter(Boolean).join(" · "),
          text: subParts.join(" · "),
        }),
      ]),
      !meta.isFullHistory &&
        typeof onOpenFullHistory === "function" &&
        seedAtt &&
        el(
          "button",
          {
            className: "rx-text-pdf-btn",
            type: "button",
            dataset: { psAction: "load-full-history" },
            title: "Cargar historial completo del paciente (1–5 años)",
            onClick: () => {
              if (seedAtt) onOpenFullHistory(seedAtt);
              render();
            },
          },
          [svgIcon("history", 11.5), el("span", { text: "Historial" })]
        ),
    ]);
  }

  /** @param {PatientProfileSummary} profile @param {boolean} extrasLoading */
  function buildContactSection(profile, extrasLoading) {
    const contactChips = [];
    if (profile?.previsionLabel) {
      contactChips.push(
        el("span", {
          className: "badge badge-teal ps-prev-badge",
          dataset: { psPrevision: "1" },
          text: profile.previsionLabel,
        })
      );
    }
    if (Array.isArray(profile?.phones) && profile.phones.length > 0) {
      for (const ph of profile.phones.slice(0, 2)) {
        contactChips.push(
          el("button", {
            className: "ps-phone-btn phi",
            type: "button",
            dataset: { psCopyPhone: ph.digits || ph.display },
            title: `Copiar teléfono${ph.label ? ` (${ph.label})` : ""}`,
            iconText: ["phone", ph.display, 11],
            onClick: () => onCopy(ph.display, `Teléfono copiado (${ph.display})`),
          })
        );
      }
    }
    if (contactChips.length > 0) {
      return el("div", { className: "ps-contact-strip", dataset: { psSection: "contact" } }, contactChips);
    }
    if (extrasLoading) {
      return el("div", { className: "ps-extras-loading" }, [
        el("span", { className: "spinner spinner-xs" }),
        el("span", { text: "Consultando previsión, fármacos en uso y adjuntos…" }),
      ]);
    }
    return null;
  }

  /**
   * @param {PatientLongitudinalSummary["allergies"]} allergies
   * @param {PatientLongitudinalSummary["antecedentes"]} antecedentes
   * @param {boolean} loading
   */
  function buildAllergiesAndAntecedents(allergies, antecedentes, loading) {
    const nodes = [];
    if (allergies.length > 0) {
      nodes.push(
        el("div", { className: "ps-allergy-banner", dataset: { psSection: "allergies" } }, [
          el("span", { className: "ps-allergy-label", text: "Alergias:" }),
          el("span", {
            className: "ps-allergy-text phi",
            text: allergies.map((/** @type {{ text: string }} */ a) => a.text).join(" · "),
          }),
        ])
      );
    } else if (!loading) {
      nodes.push(
        el("div", {
          className: "ps-allergy-empty",
          text: "Sin alergias registradas en el período cargado.",
        })
      );
    }

    const antItems = [
      ...antecedentes.medicos.map((/** @type {{ text: string }} */ a) => ({ kind: "Mórbido", text: a.text })),
      ...antecedentes.quirurgicos.map((/** @type {{ text: string }} */ a) => ({ kind: "Qx", text: a.text })),
    ];
    if (antItems.length > 0) {
      nodes.push(
        el("div", { className: "rx-text-group", dataset: { psSection: "antecedentes" } }, [
          el("div", { className: "rx-text-group-head" }, [
            el("span", { className: "rx-text-group-title", text: "Antecedentes" }),
          ]),
          el(
            "div",
            { className: "ps-chip-wrap" },
            antItems.map((it) =>
              el("span", { className: "ps-info-chip phi", text: `${it.kind}: ${it.text}` })
            )
          ),
        ])
      );
    }
    return nodes;
  }

  /** @param {PatientLongitudinalSummary["diagnoses"]} diagnoses */
  function buildDiagnosesSection(diagnoses) {
    if (!diagnoses.length) return null;
    const visibleDx = showAllDx ? diagnoses : diagnoses.slice(0, INITIAL_DX_LIMIT);
    const hiddenCount = Math.max(0, diagnoses.length - visibleDx.length);
    const dxCopyText = diagnoses.map((/** @type {{ label: string }} */ d) => d.label).join(", ");

    return el("div", { className: "rx-text-group", dataset: { psSection: "diagnoses" } }, [
      el("div", { className: "rx-text-group-head" }, [
        el("span", {
          className: "rx-text-group-title",
          text: `Diagnósticos (${diagnoses.length})`,
        }),
        el("button", {
          className: "rx-row-copy-btn",
          type: "button",
          dataset: { psAction: "copy-dx" },
          text: "Copiar Dx",
          onClick: () => onCopy(dxCopyText, "Diagnósticos consolidados copiados"),
        }),
      ]),
      el(
        "ul",
        { className: "rx-text-list" },
        visibleDx.map((d) =>
          el("li", { className: "rx-text-row ps-compact-row" }, [
            el("span", { className: "rx-text-row-main phi", text: d.label }),
            el("span", { className: "ps-row-meta" }, [
              d.esAuge && el("span", { className: "badge badge-teal", text: "GES" }),
              d.esENO && el("span", { className: "badge badge-amber", text: "ENO" }),
              d.count > 1 && el("span", { className: "badge badge-slate", text: `×${d.count}` }),
              d.lastDate && el("span", { className: "ps-date-tag", text: d.lastDate }),
            ]),
          ])
        )
      ),
      hiddenCount > 0 &&
        el("button", {
          className: "ps-more-btn",
          type: "button",
          dataset: { psAction: "expand-dx" },
          text: `Ver ${hiddenCount} diagnósticos más`,
          onClick: () => {
            showAllDx = true;
            render();
          },
        }),
    ]);
  }

  /** @param {PatientLongitudinalSummary["medications"]} medications */
  function buildMedicationsSection(medications) {
    if (!medications.active.length && !medications.suspended.length) return null;
    const medsCopyText = medications.active.map((/** @type {{ compact: string }} */ m) => m.compact).join(", ");

    return el("div", { className: "rx-text-group", dataset: { psSection: "medications" } }, [
      el("div", { className: "rx-text-group-head" }, [
        el("span", {
          className: "rx-text-group-title",
          text: `Fármacos vigentes (${medications.active.length})`,
        }),
        medsCopyText &&
          el("button", {
            className: "rx-row-copy-btn",
            type: "button",
            dataset: { psAction: "copy-meds" },
            text: "Copiar fármacos",
            onClick: () => onCopy(medsCopyText, "Fármacos vigentes copiados"),
          }),
      ]),
      medications.active.length > 0 &&
        el(
          "ul",
          { className: "rx-text-list" },
          medications.active.map((/** @type {{ compact: string, fromFarmacoEnUso?: boolean, isExternal?: boolean, date?: string }} */ m) =>
            el("li", { className: "rx-text-row ps-compact-row" }, [
              el("span", { className: "rx-text-row-main phi", text: m.compact }),
              el("span", { className: "ps-row-meta" }, [
                m.fromFarmacoEnUso &&
                  el("span", {
                    className: "badge badge-slate",
                    dataset: { psFarmacoEnUso: "1" },
                    title:
                      "Fármaco en uso registrado en Rayen (fuera del rango cargado o de otro profesional)",
                    text: "En uso",
                  }),
                m.isExternal && el("span", { className: "badge badge-blue", text: "Externa" }),
                m.date && el("span", { className: "ps-date-tag", text: m.date }),
              ]),
            ])
          )
        ),
      medications.suspended.length > 0 &&
        el("div", { className: "ps-suspended-note phi" }, [
          el("span", { className: "badge badge-red", text: "Suspendidos" }),
          el("span", {
            text: medications.suspended.map((/** @type {{ compact: string }} */ s) => s.compact).join(" · "),
          }),
        ]),
    ]);
  }

  /** @param {PatientLongitudinalSummary["followUp"]} followUp */
  function buildFollowUpSection(followUp) {
    if (!followUp.latestControl && !followUp.interconsultations.length) return null;
    const followRows = [];
    if (followUp.latestControl) {
      const c = followUp.latestControl;
      const when = c.fechaSugerida
        ? `Sugerido ${c.fechaSugerida}`
        : c.cuantosDiasMas > 0
        ? `En ${c.cuantosDiasMas} días`
        : "";
      followRows.push(
        el("li", { className: "rx-text-row ps-compact-row" }, [
          el("span", { className: "badge badge-amber", text: "OA" }),
          el("span", {
            className: "rx-text-row-main phi",
            text: [c.motivo || "Control médico", when].filter(Boolean).join(" · "),
          }),
          c.emittedDate && el("span", { className: "ps-date-tag", text: c.emittedDate }),
        ])
      );
    }
    for (const ic of followUp.interconsultations.slice(0, 6)) {
      followRows.push(
        el("li", { className: "rx-text-row ps-compact-row" }, [
          el("span", { className: "badge badge-blue", text: "IC" }),
          el("span", { className: "rx-text-row-main phi", text: ic.descripcion }),
          el("span", { className: "ps-row-meta" }, [
            ic.tieneContrarreferencias &&
              el("span", { className: "badge badge-teal", text: "CR" }),
            ic.fecha && el("span", { className: "ps-date-tag", text: ic.fecha }),
          ]),
        ])
      );
    }

    return el("div", { className: "rx-text-group", dataset: { psSection: "followup" } }, [
      el("div", { className: "rx-text-group-head" }, [
        el("span", { className: "rx-text-group-title", text: "Controles e interconsultas" }),
      ]),
      el("ul", { className: "rx-text-list" }, followRows),
    ]);
  }

  /** @param {ClinicalAttachmentItem[]} attachments */
  function buildAttachmentsSection(attachments) {
    if (!attachments.length) return null;
    return el("div", { className: "rx-text-group", dataset: { psSection: "attachments" } }, [
      el("div", { className: "rx-text-group-head" }, [
        el("span", {
          className: "rx-text-group-title",
          text: `Adjuntos externos (${attachments.length})`,
        }),
      ]),
      el(
        "ul",
        { className: "rx-text-list" },
        attachments.map((doc) => {
          const study =
            doc.studyType ||
            (typeof clinical?.classifyClinicalAttachment === "function"
              ? clinical.classifyClinicalAttachment(doc)
              : null);
          const metaParts = [doc.origen, doc.fechaShort, doc.sizeLabel].filter(Boolean);
          const subLine = [metaParts.join(" · "), doc.comentario].filter(Boolean).join(" — ");
          return el("li", { className: "rx-text-row ps-attach-row" }, [
            el("div", { className: "ps-attach-copy" }, [
              el("div", { className: "attach-tags-row" }, [
                el("span", { className: "attach-tag tone-common", text: "Archivo adjunto" }),
                study?.isSpecific &&
                  el("span", {
                    className: `attach-tag tone-${study.tone || "slate"}`,
                    text: study.label,
                  }),
              ]),
              el("div", {
                className: "rx-text-row-main ps-attach-name phi",
                title: doc.fileName,
                text: doc.fileName,
              }),
              subLine && el("div", { className: "ps-attach-sub phi", text: subLine }),
            ]),
            doc.restricted
              ? el("span", { className: "badge badge-slate", text: "Restringido" })
              : typeof onOpenAttachment === "function" &&
                el("button", {
                  className: "rx-row-copy-btn ps-attach-open-btn",
                  type: "button",
                  dataset: { psOpenAttachment: String(doc.id || doc.pathAzure) },
                  title: `Abrir «${doc.fileName}» en pestaña nueva`,
                  iconText: ["external", "Abrir", 10, true],
                  onClick: () => onOpenAttachment(doc),
                }),
          ]);
        })
      ),
    ]);
  }

  /** @param {string} formattedText */
  function buildCopyPreviewSection(formattedText) {
    if (!formattedText) return null;
    const previewArea = /** @type {HTMLTextAreaElement} */ (
      el("textarea", {
        className: "rx-simplified-preview phi pii",
        readonly: true,
        rows: copyFormat === "brief" ? 3 : Math.min(8, Math.max(4, formattedText.split("\n").length)),
        "aria-label": "Texto listo para copiar del resumen clínico",
        dataset: { psPreview: "1" },
      })
    );
    previewArea.value = formattedText;

    return el("div", { className: "rx-simplified-box" }, [
      el("div", { className: "rx-simplified-bar" }, [
        el("span", { className: "rx-simplified-label", text: "Texto para ficha / IC" }),
        el("div", { className: "segmented rx-mode-seg", role: "group", "aria-label": "Formato de resumen" }, [
          el("button", {
            className: `seg-btn${copyFormat === "clinical" ? " active" : ""}`,
            type: "button",
            dataset: { psFormat: "clinical" },
            "aria-pressed": String(copyFormat === "clinical"),
            text: "Clínico",
            onClick: () => {
              if (copyFormat === "clinical") return;
              copyFormat = "clinical";
              render();
            },
          }),
          el("button", {
            className: `seg-btn${copyFormat === "brief" ? " active" : ""}`,
            type: "button",
            dataset: { psFormat: "brief" },
            "aria-pressed": String(copyFormat === "brief"),
            text: "Ultra-breve",
            onClick: () => {
              if (copyFormat === "brief") return;
              copyFormat = "brief";
              render();
            },
          }),
        ]),
      ]),
      previewArea,
    ]);
  }

  function render() {
    if (!openFlag || !modalEl) return;
    const ctx = resolveContext();
    const summary = clinical.buildPatientLongitudinalSummary(ctx.attentions || [], {
      patientContext: ctx.patientContext,
      isFullHistory: ctx.isFullHistory,
      rangeDays: ctx.rangeDays,
      farmacosEnUso: ctx.farmacosEnUso,
    });
    const { patient, meta, allergies, antecedentes, diagnoses, medications, followUp } = summary;
    const attachments = Array.isArray(ctx.attachments) ? ctx.attachments : [];
    const formattedText = clinical.formatPatientSummaryText(summary, { format: copyFormat });

    const header = buildSummaryHeader(patient, meta);
    const bodyNodes = [
      ctx.loading &&
        el("div", { className: "rx-text-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Actualizando historial longitudinal del paciente…" }),
        ]),
      !meta.isFullHistory &&
        !ctx.loading &&
        el("div", {
          className: "ps-scope-note",
          text: `Consolidado desde tus ${meta.totalEncounters} atenciones cargadas. Pulsa «Historial» para incluir otras especialidades y años previos.`,
        }),
      buildContactSection(ctx.profile || null, Boolean(ctx.extrasLoading)),
      ...buildAllergiesAndAntecedents(allergies, antecedentes, Boolean(ctx.loading)),
      buildDiagnosesSection(diagnoses),
      buildMedicationsSection(medications),
      buildFollowUpSection(followUp),
      buildAttachmentsSection(attachments),
      !ctx.loading &&
        !allergies.length &&
        !diagnoses.length &&
        !medications.active.length &&
        !followUp.latestControl &&
        !followUp.interconsultations.length &&
        !attachments.length &&
        el("div", {
          className: "rx-text-empty",
          text: "No hay antecedentes, diagnósticos, fármacos ni controles registrados en las atenciones cargadas.",
        }),
      buildCopyPreviewSection(formattedText),
    ].filter(Boolean);

    const hasClinicalContent = Boolean(
      allergies.length || diagnoses.length || medications.active.length || followUp.latestMedical
    );
    const footer = el("div", { className: "rx-text-footer" }, [
      typeof onOpenReferral === "function" &&
        el("button", {
          className: "secondary-btn ps-referral-btn",
          type: "button",
          disabled: !hasClinicalContent || Boolean(ctx.loading),
          title: "Informe de una página para imprimir o adjuntar a una interconsulta",
          dataset: { psAction: "referral" },
          onClick: () => {
            const target = seedAtt || ctx.patientContext || null;
            close();
            onOpenReferral(target, summary);
          },
          iconText: ["printer", "Informe de derivación", 12],
        }),
      el(
        "button",
        {
          className: "primary-btn rx-copy-simplified-btn",
          type: "button",
          disabled: !formattedText,
          dataset: { psAction: "copy-summary" },
          onClick: () => {
            if (!formattedText) return;
            onCopy(formattedText, "Resumen clínico copiado");
          },
        },
        [el("span", { text: "Copiar resumen clínico" })]
      ),
    ]);

    const backdrop = el(
      "div",
      {
        className: "rx-text-backdrop",
        onClick: (/** @type {MouseEvent} */ e) => {
          if (e.target === backdrop) close();
        },
      },
      [
        el("div", { className: "rx-text-card ps-summary-card" }, [
          header,
          el("div", { className: "rx-text-body" }, bodyNodes),
          footer,
        ]),
      ]
    );

    modalEl.replaceChildren(backdrop);
  }

  /**
   * @param {import("../lib/clinical/types.js").Attention | null} [att]
   * @param {import("../lib/clinical/types.js").Attention[] | null} [explicitList]
   */
  function open(att = null, explicitList = null) {
    if (!modalEl) return;
    if (!openFlag) focusRestorer.capture();
    seedAtt = att || null;
    explicitAttentions = Array.isArray(explicitList) ? explicitList : null;
    showAllDx = false;
    openFlag = true;
    modalEl.classList.remove("hidden");
    render();
    const closeBtn = modalEl.querySelector('[data-ps-action="close"]');
    if (closeBtn && typeof /** @type {HTMLElement} */ (closeBtn).focus === "function") {
      /** @type {HTMLElement} */ (closeBtn).focus();
    }
  }

  function refreshIfOpen() {
    if (!openFlag) return;
    render();
  }

  return {
    open,
    close,
    isOpen,
    refreshIfOpen,
  };
}
