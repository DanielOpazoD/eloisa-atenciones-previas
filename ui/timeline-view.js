/**
 * Longitudinal patient timeline renderer (reverse-chronological continuous view)
 * with subtle year dividers, a "Solo médicas" toggle, and calm visual hierarchy.
 */
import { el, svgIcon, createDropdownMenu, buildHighlightedNodes } from "./dom.js";
import {
  resolveEncounterAttachments,
  buildRxMenuItems,
  buildDocGroupMenuItems,
  buildAttachmentMenuItems,
} from "./doc-menus.js";
import {
  classifyAttentionIdentity,
  extractMonthYearDivider,
} from "../lib/clinical/attention-identity.js";

const ADMIN_STUB_RE =
  /administrativ|renovac|receta\s*(?:cr[oó]nica|repetid|administrativ)|certificad|curaci[oó]n|toma\s+de\s+muestra|control\s+signos/i;

/**
 * @import { Attention, EmittedDocument } from "../lib/clinical/types.js"
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachment
 * @typedef {ReturnType<typeof import("./store.js").createStore>["state"]} StoreState
 * @typedef {typeof import("../lib/clinical/index.js")} ClinicalDomainApi
 * @typedef {{ wrap: HTMLElement, close: () => void }} OpenMenuEntry
 */

/**
 * Classifies a longitudinal timeline entry into 3 visual tiers:
 * - "urgent": emergency encounters (strongest visual prominence)
 * - "clinical": substantive medical consultations (expanded card)
 * - "compact": non-medical, administrative, or brief recipe-renewal stubs (1-line collapsible)
 * @param {Attention | null | undefined} att
 * @param {ClinicalDomainApi | null | undefined} clinical
 * @returns {"urgent" | "clinical" | "compact"}
 */
function classifyTimelineTier(att, clinical) {
  if (!att) return "clinical";
  if (att.flags?.esUrgencia || (Array.isArray(att.evolucionUrgencia) && att.evolucionUrgencia.length > 0)) {
    return "urgent";
  }
  const isMedical =
    typeof clinical?.isMedicalAttention === "function" ? clinical.isMedicalAttention(att) : true;
  if (!isMedical || att.flags?.esAdministrativa) {
    return "compact";
  }
  const historia = String(att.anamnesis?.[0]?.historia || "").trim();
  const motivo = String(att.anamnesis?.[0]?.motivo || "").trim();
  const typeText = String(att.tipoDeAtencion || "").trim();
  if (historia.length < 40 && (ADMIN_STUB_RE.test(typeText) || ADMIN_STUB_RE.test(motivo))) {
    return "compact";
  }
  return "clinical";
}

/** @param {import("../lib/clinical/types.js").Attention | null | undefined} att */
function extractYearLabel(att) {
  const raw = String(att?.fechaRaw || "");
  const m = raw.match(/^(\d{4})/);
  if (m) return m[1];
  const disp = String(att?.fechaDisplay || "");
  const m2 = disp.match(/\b(20\d{2}|19\d{2})\b/);
  return m2 ? m2[1] : "";
}

/**
 * Builds the DOM nodes for the patient's longitudinal timeline view.
 *
 * @param {{
 *   state: StoreState,
 *   visible: Attention[],
 *   clinical: ClinicalDomainApi,
 *   actionsMenuNode: HTMLElement | null,
 *   registerOpenMenu?: ((entry: OpenMenuEntry | null) => void) | null,
 *   callbacks: {
 *     onCopy: (text: string, msg: string) => void,
 *     onSelectFromTimeline: (att: Attention) => void,
 *     onOpenDoc: (doc: EmittedDocument, mode?: string) => void,
 *     onOpenDocGroup?: (docs: EmittedDocument[]) => void,
 *     onOpenRxText?: (att: Attention, docs?: EmittedDocument[]) => void,
 *     onOpenAttachment?: (att: Attention, doc: ClinicalAttachment) => void,
 *     getPatientExtras?: (att: Attention) => { attachments?: unknown[] } | null,
 *     onToggleTimelineOnlyMedical?: () => void,
 *   },
 * }} opts
 * @returns {HTMLElement[]}
 */
export function buildTimelineNodes({
  state,
  visible,
  clinical,
  actionsMenuNode,
  registerOpenMenu = null,
  callbacks,
}) {
  const query = state.searchQuery;

  if (!visible.length) {
    return [
      el("div", {
        className: "list-empty",
        text: state.patientLoading
          ? "Cargando cronología clínica del paciente…"
          : "No hay atenciones registradas en este rango.",
      }),
    ];
  }

  /** @type {(att: import("../lib/clinical/types.js").Attention) => boolean} */
  const isMedFn =
    typeof clinical?.isMedicalAttention === "function"
      ? (att) => clinical.isMedicalAttention(att)
      : () => true;

  const medicalCount = visible.filter(isMedFn).length;
  const onlyMedical = Boolean(state.timelineOnlyMedical);
  const shown = onlyMedical ? visible.filter(isMedFn) : visible;
  const hasActiveSearch = String(query || "").trim().length >= 2;
  const tiers = shown.map((att) => classifyTimelineTier(att, clinical));
  const compactCount = tiers.filter((t) => t === "compact").length;
  let allCompactExpanded = false;
  /** @type {HTMLDetailsElement[]} */
  const compactDetailNodes = [];

  const patientDisplayName =
    (typeof clinical?.formatOrderPatientName === "function" &&
      clinical.formatOrderPatientName(state.patientContext?.patientName || visible[0].patientName)) ||
    state.patientContext?.patientName ||
    visible[0].patientName;

  const toggleCompactBtn =
    compactCount > 0 && !hasActiveSearch
      ? el("button", {
          className: "chip-btn",
          type: "button",
          dataset: { timelineAction: "toggle-compact" },
          title: "Expandir o contraer atenciones administrativas y no médicas",
          text: `Expandir (${compactCount})`,
          onClick: () => {
            allCompactExpanded = !allCompactExpanded;
            for (const d of compactDetailNodes) {
              d.open = allCompactExpanded;
            }
            if (toggleCompactBtn) {
              toggleCompactBtn.textContent = allCompactExpanded
                ? `Compactar (${compactCount})`
                : `Expandir (${compactCount})`;
            }
          },
        })
      : null;

  const header = el("div", { className: "timeline-header" }, [
    el("div", { className: "timeline-title" }, [
      el("strong", {
        className: "phi",
        text: patientDisplayName,
        title: state.patientContext?.patientName || visible[0].patientName,
      }),
      el("span", {
        className: "timeline-sub",
        text: onlyMedical
          ? ` · ${shown.length} médicas de ${visible.length}`
          : ` · ${visible.length} atenci${visible.length === 1 ? "ón" : "ones"}`,
      }),
    ]),
    el("div", { className: "timeline-header-actions" }, [
      callbacks.onToggleTimelineOnlyMedical &&
        medicalCount > 0 &&
        medicalCount < visible.length &&
        el("button", {
          className: `chip-btn timeline-med-toggle${onlyMedical ? " active" : ""}`,
          type: "button",
          "aria-pressed": String(onlyMedical),
          dataset: { timelineAction: "toggle-medical" },
          title: "Mostrar solo atenciones médicas en la cronología",
          text: `Solo médicas (${medicalCount})`,
          onClick: () => callbacks.onToggleTimelineOnlyMedical?.(),
        }),
      toggleCompactBtn,
      actionsMenuNode,
      el("button", {
        className: "action-chip",
        type: "button",
        text: "Copiar últimas 5",
        onClick: () =>
          callbacks.onCopy(
            clinical.buildTimelineTextSummary(shown, 5),
            "Cronología clínica copiada"
          ),
      }),
    ]),
  ]);

  if (!shown.length) {
    return [
      header,
      el("div", {
        className: "list-empty",
        text: "No hay atenciones médicas en este rango. Desactiva «Solo médicas» para ver todas.",
      }),
    ];
  }

  /** @type {HTMLElement[]} */
  const listNodes = [];
  let currentYear = "";
  let currentMonthKey = "";

  for (let idx = 0; idx < shown.length; idx += 1) {
    const att = shown[idx];
    const tier = tiers[idx];
    const year = extractYearLabel(att);
    if (year && year !== currentYear) {
      currentYear = year;
      currentMonthKey = "";
      listNodes.push(
        el("div", { className: "timeline-year-sep", dataset: { timelineYear: year } }, [
          el("span", { text: year }),
        ])
      );
    }
    const monthMeta = extractMonthYearDivider(att);
    if (monthMeta && monthMeta.key !== currentMonthKey) {
      currentMonthKey = monthMeta.key;
      listNodes.push(
        el("div", { className: "timeline-month-sep", dataset: { timelineMonth: monthMeta.key } }, [
          el("span", { text: monthMeta.monthLabel }),
        ])
      );
    }

    const isMedical = isMedFn(att);
    const identity = classifyAttentionIdentity(att, { isMedical });
    const diagText = att.diagnosticos
      .map((/** @type {{ descripcion?: unknown, clasificacion?: unknown }} */ d) => clinical.getPrimaryDiagnosisLabel(d))
      .filter(Boolean)
      .join(" · ");
    const activeRx = att.prescripciones
      .filter((/** @type {{ suspendido?: boolean }} */ p) => !p.suspendido)
      .map((/** @type {{ descripcion?: unknown, observacion?: unknown }} */ p) => clinical.formatSimplifiedPrescription(p));
    /** @type {import("../lib/clinical/types.js").EmittedDocument[]} */
    const docs = clinical.getEmittedDocuments(att);
    const rxDocs = docs.filter((d) => d.kind === "receta");
    const nonRxDocs = docs.filter((d) => d.kind !== "receta");
    /** @type {HTMLElement[]} */
    const docActionNodes = [];

    if (rxDocs.length > 0 && (typeof callbacks.onOpenRxText === "function" || rxDocs.length > 1)) {
      const isMultiRx = rxDocs.length > 1;
      docActionNodes.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: `doc-act-btn doc-icon-rx doc-rx-menu-trigger${isMultiRx ? " doc-group-menu-trigger" : ""}`,
          menuClass: "print-menu doc-group-menu",
          triggerTitle: isMultiRx
            ? `Recetas (${rxDocs.length} · texto rápido o elegir PDF): ${rxDocs.map((g) => g.label).join(" | ")}`
            : `Receta (texto rápido o PDF): ${rxDocs.map((g) => g.label).join(" | ")}`,
          triggerAriaLabel: isMultiRx ? `Ver ${rxDocs.length} recetas` : "Opciones de receta",
          menuAriaLabel: isMultiRx ? `Recetas (${rxDocs.length})` : "Opciones de receta",
          triggerChildren: [
            el("span", { text: isMultiRx ? `Rx (${rxDocs.length})` : "Rx" }),
            el("span", { className: "print-caret", text: "▾" }),
          ],
          items: buildRxMenuItems(att, rxDocs, {
            onOpenRxText: callbacks.onOpenRxText || null,
            onOpenSingleDoc: (doc) => callbacks.onOpenDoc(doc, "preview"),
            onOpenAllDocs: (docsList) =>
              callbacks.onOpenDocGroup
                ? callbacks.onOpenDocGroup(docsList)
                : callbacks.onOpenDoc(docsList[0], "preview"),
          }),
          registerOpenMenu,
        })
      );
    } else if (rxDocs.length === 1) {
      const doc = rxDocs[0];
      docActionNodes.push(
        el("button", {
          className: "doc-act-btn doc-icon-rx",
          type: "button",
          text: `${doc.code} PDF`,
          title: `Ver / imprimir ${doc.label}`,
          onClick: () => callbacks.onOpenDoc(doc, "preview"),
        })
      );
    }

    /** @type {Map<string, import("../lib/clinical/types.js").EmittedDocument[]>} */
    const nonRxByKind = new Map();
    for (const doc of nonRxDocs) {
      let bucket = nonRxByKind.get(doc.kind);
      if (!bucket) {
        bucket = [];
        nonRxByKind.set(doc.kind, bucket);
      }
      bucket.push(doc);
    }

    /** @type {Readonly<Record<string, string>>} */
    const kindCls = Object.freeze({
      orden: "doc-icon-oa",
      interconsulta: "doc-icon-ic",
      examen: "doc-icon-ex",
    });
    /** @type {Readonly<Record<string, string>>} */
    const kindNames = Object.freeze({
      orden: "Orden de atención",
      interconsulta: "Interconsulta",
      examen: "Exámenes",
    });

    for (const [kind, group] of nonRxByKind.entries()) {
      const code = kind === "examen" ? "Ex" : group[0]?.code || "Doc";
      const cls = kindCls[kind] || "doc-icon-ex";
      const fallbackName = kindNames[kind] || code;
      if (group.length > 1) {
        docActionNodes.push(
          createDropdownMenu({
            wrapClass: "print-menu-wrap doc-rx-menu-wrap",
            triggerClass: `doc-act-btn ${cls} doc-group-menu-trigger`,
            menuClass: "print-menu doc-group-menu",
            triggerTitle: `${code} (${group.length}): ${group.map((g) => g.label).join(" | ")}`,
            triggerAriaLabel: `Ver ${group.length} ${code}`,
            menuAriaLabel: `Detalle de ${code}`,
            triggerChildren: [
              el("span", { text: `${code} (${group.length})` }),
              el("span", { className: "print-caret", text: "▾" }),
            ],
            items: buildDocGroupMenuItems(group, {
              kind,
              fallbackName,
              onOpenSingleDoc: (doc) => callbacks.onOpenDoc(doc, "preview"),
              onOpenAllDocs: (docsList) =>
                callbacks.onOpenDocGroup
                  ? callbacks.onOpenDocGroup(docsList)
                  : callbacks.onOpenDoc(docsList[0], "preview"),
            }),
            registerOpenMenu,
          })
        );
      } else {
        const doc = group[0];
        docActionNodes.push(
          el("button", {
            className: `doc-act-btn ${cls}`,
            type: "button",
            text: `${doc.code} PDF`,
            title: `Ver / imprimir ${doc.label}`,
            onClick: () => callbacks.onOpenDoc(doc, "preview"),
          })
        );
      }
    }

    const attAttachments = resolveEncounterAttachments(
      att,
      clinical,
      callbacks.getPatientExtras || null
    );
    if (attAttachments.length === 1 && typeof callbacks.onOpenAttachment === "function") {
      const a = attAttachments[0];
      const tag = a.studyType?.isSpecific ? `Adj · ${a.studyType.shortLabel}` : "Adjunto";
      docActionNodes.push(
        el("button", {
          className: "doc-act-btn doc-icon-adj",
          type: "button",
          disabled: Boolean(a.restricted),
          iconText: ["external", tag, 10, true],
          title: `Abrir archivo adjunto (${a.studyType?.label || "Adjunto"}): ${a.fileName}`,
          onClick: () => callbacks.onOpenAttachment?.(att, a),
        })
      );
    } else if (attAttachments.length > 1 && typeof callbacks.onOpenAttachment === "function") {
      docActionNodes.push(
        createDropdownMenu({
          wrapClass: "print-menu-wrap doc-rx-menu-wrap",
          triggerClass: "doc-act-btn doc-icon-adj doc-group-menu-trigger",
          menuClass: "print-menu doc-group-menu",
          triggerTitle: `Archivos adjuntos (${attAttachments.length})`,
          triggerAriaLabel: `Ver ${attAttachments.length} archivos adjuntos`,
          menuAriaLabel: "Archivos adjuntos",
          triggerChildren: [
            el("span", { text: `Adj (${attAttachments.length})` }),
            el("span", { className: "print-caret", text: "▾" }),
          ],
          items: buildAttachmentMenuItems(att, attAttachments, {
            onOpenAttachment: callbacks.onOpenAttachment,
          }),
          registerOpenMenu,
        })
      );
    }

    const entryBodyNodes = [
      diagText &&
        el("div", { className: "timeline-diag phi" }, buildHighlightedNodes(diagText, query)),
      att.anamnesis[0]?.motivo &&
        el("div", { className: "motivo-inline" }, [
          el("strong", { className: "mc-tag", text: "MC: " }),
          el("span", { className: "phi" }, buildHighlightedNodes(att.anamnesis[0].motivo, query)),
        ]),
      att.anamnesis[0]?.historia &&
        el("p", { className: "clinical-prose phi" }, buildHighlightedNodes(att.anamnesis[0].historia, query)),
      activeRx.length > 0 &&
        el("div", { className: "timeline-rx phi" }, [
          el("strong", { text: "Fármacos: " }),
          ...buildHighlightedNodes(activeRx.join(" · "), query),
        ]),
      docActionNodes.length > 0 && el("div", { className: "item-badges" }, docActionNodes),
    ].filter(Boolean);

    if (tier === "compact") {
      const compactSummary = [
        att.tipoDeAtencion || "Atención",
        att.funcionarios[0]?.nombre || "",
        diagText || (activeRx.length ? `${activeRx.length} fárm.` : ""),
      ]
        .filter(Boolean)
        .join(" · ");
      const detailsNode = el(
        "details",
        {
          className: `timeline-entry is-compact ${identity.cssClass}${isMedical ? " is-admin" : " is-non-medical"}`,
          dataset: { timelineTier: "compact", attKind: identity.kind },
          open: hasActiveSearch ? true : null,
        },
        [
          el("summary", { className: "timeline-compact-summary" }, [
            el("div", { className: "timeline-compact-left" }, [
              el("span", { className: "timeline-compact-caret", text: "▸", "aria-hidden": "true" }),
              el(
                "span",
                {
                  className: `timeline-kind-icon ${identity.cssClass}`,
                  title: identity.label,
                  "aria-hidden": "true",
                },
                [svgIcon(identity.icon, 11)]
              ),
              el("span", { className: "badge badge-slate", text: att.fechaDisplay }),
              el("span", {
                className: "timeline-compact-summary-text phi",
                text: compactSummary,
                title: compactSummary,
              }),
            ]),
            el("button", {
              className: "mini-link-btn",
              type: "button",
              text: "Abrir",
              title: "Abrir detalle completo de esta atención",
              onClick: (/** @type {MouseEvent} */ e) => {
                e.preventDefault();
                e.stopPropagation();
                callbacks.onSelectFromTimeline(att);
              },
            }),
          ]),
          entryBodyNodes.length > 0 && el("div", { className: "timeline-compact-body" }, entryBodyNodes),
        ]
      );
      compactDetailNodes.push(detailsNode);
      listNodes.push(detailsNode);
      continue;
    }

    listNodes.push(
      el(
        "div",
        {
          className: `timeline-entry ${identity.cssClass}${tier === "urgent" ? " is-urgent" : ""}${isMedical ? "" : " is-non-medical"}`,
          dataset: { timelineTier: tier, attKind: identity.kind },
        },
        [
          el("div", { className: "timeline-entry-head" }, [
            el("div", { className: "timeline-meta" }, [
              el(
                "span",
                {
                  className: `timeline-kind-icon ${identity.cssClass}`,
                  title: identity.label,
                  "aria-hidden": "true",
                },
                [svgIcon(identity.icon, 11)]
              ),
              el("span", {
                className: `badge ${tier === "urgent" ? "badge-red" : isMedical ? "badge-teal" : "badge-slate"}`,
                text: att.fechaDisplay,
              }),
              tier === "urgent" && el("span", { className: "badge badge-red", text: "Urgencia" }),
              att.tipoDeAtencion &&
                el("span", { className: "timeline-type", text: att.tipoDeAtencion }),
              att.funcionarios[0]?.nombre &&
                el("span", { className: "timeline-doc", text: `· ${att.funcionarios[0].nombre}` }),
            ]),
            el("button", {
              className: "mini-link-btn",
              type: "button",
              text: "Abrir",
              title: "Abrir detalle completo de esta atención",
              onClick: () => callbacks.onSelectFromTimeline(att),
            }),
          ]),
          ...entryBodyNodes,
        ]
      )
    );
  }

  return [header, el("div", { className: "timeline-list" }, listNodes)];
}
