/**
 * Instant, deterministic, zero-AI longitudinal patient clinical summary dialog.
 * Strictly XSS-safe (`el`, `svgIcon`, `textContent` only; zero `innerHTML`,
 * zero direct extension API calls, zero direct store mutations).
 */
import { el, svgIcon, createFocusRestorer } from "./dom.js";

const INITIAL_DX_LIMIT = 10;

/**
 * @param {{
 *   modalEl: HTMLElement | null,
 *   clinical: any,
 *   onCopy: (text: string, toastMsg: string) => void | Promise<void>,
 *   onOpenFullHistory?: (att: any) => void,
 *   onOpenAttachment?: (doc: any) => void,
 *   getLiveContext?: (seedAtt: any) => {
 *     attentions: any[],
 *     patientContext?: any,
 *     isFullHistory?: boolean,
 *     rangeDays?: number,
 *     loading?: boolean,
 *     profile?: any,
 *     attachments?: any[],
 *     farmacosEnUso?: any[],
 *     extrasLoading?: boolean,
 *   },
 * }} opts
 */
export function createPatientSummaryModal({
  modalEl,
  clinical,
  onCopy,
  onOpenFullHistory = null,
  onOpenAttachment = null,
  getLiveContext = null,
}) {
  const focusRestorer = createFocusRestorer();
  let openFlag = false;
  /** @type {any} */
  let seedAtt = null;
  /** @type {any[] | null} */
  let explicitAttentions = null;
  /** @type {"clinical" | "brief"} */
  let copyFormat = "clinical";
  let showAllDx = false;

  function isOpen() {
    return openFlag && Boolean(modalEl) && !modalEl.classList.contains("hidden");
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
    const profile = ctx.profile || null;
    const attachments = Array.isArray(ctx.attachments) ? ctx.attachments : [];
    const extrasLoading = Boolean(ctx.extrasLoading);
    const formattedText = clinical.formatPatientSummaryText(summary, { format: copyFormat });

    const subParts = [
      patient.cleanName,
      patient.compactAge,
      meta.totalEncounters > 0 ? `${meta.totalEncounters} at.` : "",
    ].filter(Boolean);

    const header = el("div", { className: "rx-text-head" }, [
      el(
        "button",
        {
          className: "rx-text-back-btn",
          type: "button",
          dataset: { psAction: "close" },
          title: "Volver (Esc)",
          onClick: close,
        },
        [el("span", { text: "← Volver" })]
      ),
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
              onOpenFullHistory(seedAtt);
              render();
            },
          },
          [svgIcon("history", 11.5), el("span", { text: "Historial" })]
        ),
    ]);

    const bodyNodes = [];

    if (ctx.loading) {
      bodyNodes.push(
        el("div", { className: "rx-text-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Actualizando historial longitudinal del paciente…" }),
        ])
      );
    }

    // Scope caption when viewing only partial ("Mis atenciones") history
    if (!meta.isFullHistory && !ctx.loading) {
      bodyNodes.push(
        el("div", {
          className: "ps-scope-note",
          text: `Consolidado desde tus ${meta.totalEncounters} atenciones cargadas. Pulsa «Historial» para incluir otras especialidades y años previos.`,
        })
      );
    }

    // Discreet Previsión & Phone contact strip (1-click phone copy for telemedicine/follow-up)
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
            text: `📞 ${ph.display}`,
            onClick: () => onCopy(ph.display, `Teléfono copiado (${ph.display})`),
          })
        );
      }
    }
    if (contactChips.length > 0) {
      bodyNodes.push(
        el("div", { className: "ps-contact-strip", dataset: { psSection: "contact" } }, contactChips)
      );
    } else if (extrasLoading) {
      bodyNodes.push(
        el("div", { className: "ps-extras-loading" }, [
          el("span", { className: "spinner spinner-xs" }),
          el("span", { text: "Consultando previsión, fármacos en uso y adjuntos…" }),
        ])
      );
    }

    // 1. Allergies banner (highlighted at top when present, honest scope note when absent)
    if (allergies.length > 0) {
      bodyNodes.push(
        el("div", { className: "ps-allergy-banner", dataset: { psSection: "allergies" } }, [
          el("span", { className: "ps-allergy-label", text: "Alergias:" }),
          el("span", {
            className: "ps-allergy-text phi",
            text: allergies.map((a) => a.text).join(" · "),
          }),
        ])
      );
    } else if (!ctx.loading) {
      bodyNodes.push(
        el("div", {
          className: "ps-allergy-empty",
          text: "Sin alergias registradas en el período cargado.",
        })
      );
    }

    // 2. Antecedents (only when present)
    const antItems = [
      ...antecedentes.medicos.map((a) => ({ kind: "Mórbido", text: a.text })),
      ...antecedentes.quirurgicos.map((a) => ({ kind: "Qx", text: a.text })),
    ];
    if (antItems.length > 0) {
      bodyNodes.push(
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

    // 3. Consolidated Diagnoses
    if (diagnoses.length > 0) {
      const visibleDx = showAllDx ? diagnoses : diagnoses.slice(0, INITIAL_DX_LIMIT);
      const hiddenCount = Math.max(0, diagnoses.length - visibleDx.length);
      const dxCopyText = diagnoses.map((d) => d.label).join(", ");

      bodyNodes.push(
        el("div", { className: "rx-text-group", dataset: { psSection: "diagnoses" } }, [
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
        ])
      );
    }

    // 4. Latest active medications
    if (medications.active.length > 0 || medications.suspended.length > 0) {
      const medsCopyText = medications.active.map((m) => m.compact).join(", ");

      bodyNodes.push(
        el("div", { className: "rx-text-group", dataset: { psSection: "medications" } }, [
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
              medications.active.map((m) =>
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
                text: medications.suspended.map((s) => s.compact).join(" · "),
              }),
            ]),
        ])
      );
    }

    // 5. Follow-up: Latest OA Control & Interconsultations (IC)
    if (followUp.latestControl || followUp.interconsultations.length > 0) {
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

      bodyNodes.push(
        el("div", { className: "rx-text-group", dataset: { psSection: "followup" } }, [
          el("div", { className: "rx-text-group-head" }, [
            el("span", { className: "rx-text-group-title", text: "Controles e interconsultas" }),
          ]),
          el("ul", { className: "rx-text-list" }, followRows),
        ])
      );
    }

    // 5b. External clinical attachments from Rayen GestorDocumento
    if (attachments.length > 0) {
      bodyNodes.push(
        el("div", { className: "rx-text-group", dataset: { psSection: "attachments" } }, [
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
              const metaParts = [doc.origen, doc.fechaShort, doc.sizeLabel].filter(Boolean);
              const subLine = [metaParts.join(" · "), doc.comentario].filter(Boolean).join(" — ");
              return el("li", { className: "rx-text-row ps-attach-row" }, [
                el("div", { className: "ps-attach-copy" }, [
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
                      text: "Abrir ↗",
                      onClick: () => onOpenAttachment(doc),
                    }),
              ]);
            })
          ),
        ])
      );
    }

    if (
      !ctx.loading &&
      !allergies.length &&
      !diagnoses.length &&
      !medications.active.length &&
      !followUp.latestControl &&
      !followUp.interconsultations.length &&
      !attachments.length
    ) {
      bodyNodes.push(
        el("div", {
          className: "rx-text-empty",
          text: "No hay antecedentes, diagnósticos, fármacos ni controles registrados en las atenciones cargadas.",
        })
      );
    }

    // 6. Copy-ready formatted clinical summary preview
    if (formattedText) {
      const previewArea = /** @type {HTMLTextAreaElement} */ (
        el("textarea", {
          className: "rx-simplified-preview phi",
          readonly: true,
          rows: copyFormat === "brief" ? 3 : Math.min(8, Math.max(4, formattedText.split("\n").length)),
          "aria-label": "Texto listo para copiar del resumen clínico",
          dataset: { psPreview: "1" },
        })
      );
      previewArea.value = formattedText;

      bodyNodes.push(
        el("div", { className: "rx-simplified-box" }, [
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
        ])
      );
    }

    const footer = el("div", { className: "rx-text-footer" }, [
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
        onClick: (e) => {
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
