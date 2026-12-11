/**
 * Emitted-documents strip of the encounter reader: one chip per document kind
 * (Rx, OA, IC, Ex) plus attachments, and a per-document list behind a toggle.
 * Extracted from `ui/detail-view.js`; the menus themselves live in `ui/doc-menus.js`.
 */
import { el, svgIcon, createDropdownMenu } from "./dom.js";
import {
  DOC_KIND_META,
  cleanDocLabel,
  buildRxMenuItems,
  buildDocGroupMenuItems,
  buildAttachmentMenuItems,
} from "./doc-menus.js";
import {
  HOSPITALIZATION_REPORT_TYPES,
  formatHospitalizationDate,
  formatHospitalizationPeriod,
} from "../lib/clinical/fichamedico.js";
import {
  formatDauDate,
  formatDauDateTime,
  formatDauEsiLabel,
} from "../lib/clinical/urgencia.js";

const CLASS_BY_KIND = Object.fromEntries(DOC_KIND_META.map((meta) => [meta.kind, meta.cls]));
const SINGLE_LABEL_MAX = 26;

/**
 * Truncates a single-document chip label cleanly with an ellipsis (`…`), avoiding
 * dangling unclosed parentheses like `Oftalmología (fondo de ojo`.
 * @param {string} raw
 * @param {number} [max]
 * @returns {string}
 */
export function truncateChipLabel(raw, max = SINGLE_LABEL_MAX) {
  const text = String(raw || "").trim();
  if (!text || text.length <= max) return text;
  let cut = text.slice(0, Math.max(1, max - 1)).trimEnd();
  const lastOpen = cut.lastIndexOf("(");
  const lastClose = cut.lastIndexOf(")");
  if (lastOpen > lastClose) {
    const beforeParen = cut.slice(0, lastOpen).trimEnd();
    if (beforeParen.length >= 3) cut = beforeParen;
  }
  cut = cut.replace(/[\s,;:\-·/]+$/, "");
  return `${cut || text.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** @param {string} code */
const chipCode = (code) => el("span", { className: "doc-chip-code", text: code });
const chipCaret = () => el("span", { className: "print-caret", text: "▾" });
/** @param {Event} e */
const stop = (e) => {
  e.preventDefault();
  e.stopPropagation();
};

/**
 * @import { Attention, EmittedDocument } from "../lib/clinical/types.js"
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachment
 * @typedef {import("./dom.js").DropdownMenuEntry} DropdownMenuEntry
 * @typedef {{ wrap: HTMLElement, close: () => void }} OpenMenuEntry
 */

/**
 * A chip that opens a menu: code + label/count + caret, always the same shape.
 * @param {{
 *   cls: string, code: string, label: string, title: string, ariaLabel: string,
 *   menuAriaLabel: string, items: ReadonlyArray<DropdownMenuEntry>,
 *   registerOpenMenu?: ((entry: OpenMenuEntry | null) => void) | null,
 *   extraTriggerClass?: string,
 * }} opts
 */
function menuChip({
  cls,
  code,
  label,
  title,
  ariaLabel,
  menuAriaLabel,
  items,
  registerOpenMenu,
  extraTriggerClass = "",
}) {
  return createDropdownMenu({
    wrapClass: "print-menu-wrap doc-rx-menu-wrap",
    triggerClass: `doc-status-chip active ${cls} ${extraTriggerClass}`.trim(),
    menuClass: "print-menu doc-group-menu",
    triggerTitle: title,
    triggerAriaLabel: ariaLabel,
    menuAriaLabel,
    triggerChildren: [chipCode(code), el("span", { text: label }), chipCaret()],
    items,
    registerOpenMenu,
  });
}

/**
 * One row of the per-document list: text, print and download where they apply.
 * @param {import("../lib/clinical/types.js").Attention} att
 * @param {import("../lib/clinical/types.js").EmittedDocument} doc
 * @param {{
 *   onOpenDoc: (doc: import("../lib/clinical/types.js").EmittedDocument, mode?: string) => void,
 *   onOpenRxText?: ((att: import("../lib/clinical/types.js").Attention, docs?: import("../lib/clinical/types.js").EmittedDocument[]) => void) | null,
 * }} opts
 */
function buildDocRow(att, doc, { onOpenDoc, onOpenRxText }) {
  return el("li", { className: "doc-row" }, [
    el("span", {
      className: `doc-pill ${CLASS_BY_KIND[doc.kind] || "doc-icon-ex"}`,
      text: doc.code,
    }),
    el("div", { className: "doc-row-text" }, [
      el("div", { className: "doc-row-label phi", text: doc.label }),
      doc.sublabel && el("div", { className: "doc-row-sub", text: doc.sublabel }),
    ]),
    el("div", { className: "doc-row-actions" }, [
      doc.kind === "receta" &&
        typeof onOpenRxText === "function" &&
        el(
          "button",
          {
            className: "icon-act-btn",
            type: "button",
            title: "Ver receta en texto rápido (sin PDF)",
            "aria-label": "Ver receta en texto rápido (sin PDF)",
            onClick: () => onOpenRxText(att, [doc]),
          },
          [svgIcon("fileText", 12)]
        ),
      el(
        "button",
        {
          className: "icon-act-btn primary",
          type: "button",
          title: `Imprimir ${doc.label}`,
          "aria-label": `Imprimir ${doc.label}`,
          onClick: () => onOpenDoc(doc, "preview"),
        },
        [svgIcon("printer", 12)]
      ),
      doc.kind !== "receta" &&
        el(
          "button",
          {
            className: "icon-act-btn",
            type: "button",
            title: `Descargar ${doc.fileName}`,
            "aria-label": `Descargar ${doc.fileName}`,
            onClick: () => onOpenDoc(doc, "download"),
          },
          [svgIcon("download", 12)]
        ),
    ]),
  ]);
}

/**
 * @param {Attention} att
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   mergedAttachments?: { encounter?: ClinicalAttachment[], other?: ClinicalAttachment[], all?: ClinicalAttachment[] } | null,
 *   hospitalizations?: ReadonlyArray<import("../lib/clinical/fichamedico.js").HospitalizationEpisode>,
 *   urgencias?: ReadonlyArray<import("../lib/clinical/urgencia.js").UrgenciaDauEpisode>,
 *   onOpenDoc: (doc: EmittedDocument, mode?: string) => void,
 *   onOpenDocGroup?: ((docs: EmittedDocument[]) => void) | null,
 *   onOpenRxText?: ((att: Attention, docs?: EmittedDocument[]) => void) | null,
 *   onOpenAttachment?: ((att: Attention, attachment: ClinicalAttachment) => void) | null,
 *   onOpenHospitalizationReport?: ((att: Attention, ep: import("../lib/clinical/fichamedico.js").HospitalizationEpisode, reportType: import("../lib/clinical/fichamedico.js").HospitalizationReportType) => void) | null,
 *   onOpenAllHospitalizations?: ((att: Attention) => void) | null,
 *   onOpenUrgenciaDau?: ((att: Attention, ep: import("../lib/clinical/urgencia.js").UrgenciaDauEpisode) => void) | null,
 *   onOpenAllUrgencias?: ((att: Attention) => void) | null,
 *   registerOpenMenu?: ((next: OpenMenuEntry | null) => void) | null,
 * }} opts
 * @returns {HTMLElement | null}
 */
export function renderEmittedDocumentsSection(
  att,
  {
    clinical,
    mergedAttachments = null,
    hospitalizations = [],
    urgencias = [],
    onOpenDoc,
    onOpenDocGroup,
    onOpenRxText = null,
    onOpenAttachment = null,
    onOpenHospitalizationReport = null,
    onOpenAllHospitalizations = null,
    onOpenUrgenciaDau = null,
    onOpenAllUrgencias = null,
    registerOpenMenu = null,
  }
) {
  if (att?.isScheduledOnly) return null;
  const docs = clinical.getEmittedDocuments(att);
  const attachList = Array.isArray(mergedAttachments?.all)
    ? mergedAttachments.all
    : Array.isArray(att?.archivosAdjuntos)
      ? att.archivosAdjuntos
      : [];
  const hospList = Array.isArray(hospitalizations) ? hospitalizations : [];
  const urgList = Array.isArray(urgencias) ? urgencias : [];
  const encounterAttachPaths = new Set(
    (Array.isArray(mergedAttachments?.encounter) ? mergedAttachments.encounter : attachList).map(
      (/** @type {{ pathAzure?: string }} */ a) => String(a?.pathAzure || "").toLowerCase()
    )
  );

  if (docs.length === 0 && attachList.length === 0 && hospList.length === 0 && urgList.length === 0) {
    if (att.detailLoading && !att.docsHydrated) {
      return el("section", { className: "docs-bar is-minimal" }, [
        el("div", { className: "doc-status-strip" }, [
          el("span", { className: "doc-status-chip loading" }, [
            el("span", { className: "spinner spinner-xs" }),
            el("span", { text: "Verificando documentos emitidos…" }),
          ]),
        ]),
      ]);
    }
    // Visual silence when no documents were emitted (saves ~55px and lifts Anamnesis)
    return null;
  }

  /** @type {Map<string, import("../lib/clinical/types.js").EmittedDocument[]>} */
  const byKind = new Map();
  for (const d of docs) {
    let bucket = byKind.get(d.kind);
    if (!bucket) {
      bucket = [];
      byKind.set(d.kind, bucket);
    }
    bucket.push(d);
  }
  /** @param {import("../lib/clinical/types.js").EmittedDocument[]} docsList */
  const openAll = (docsList) =>
    onOpenDocGroup ? onOpenDocGroup(docsList) : onOpenDoc(docsList[0], "preview");
  /** @param {import("../lib/clinical/types.js").EmittedDocument} doc */
  const openSingle = (doc) => onOpenDoc(doc, "preview");

  /** @type {import("./dom.js").ElChild[]} */
  const statusChips = [];
  for (const def of DOC_KIND_META) {
    const group = byKind.get(def.kind) || [];
    if (!group.length) continue;

    const isMulti = group.length > 1;
    const labels = group.map((g) => g.label).join(" | ");
    const chipLabel =
      !isMulti && group[0].label
        ? truncateChipLabel(cleanDocLabel(group[0], def.name), SINGLE_LABEL_MAX)
        : `(${group.length})`;

    if (def.kind === "receta" && (typeof onOpenRxText === "function" || isMulti)) {
      statusChips.push(
        menuChip({
          cls: def.cls,
          code: def.code,
          label: chipLabel,
          title: isMulti
            ? `Recetas (${group.length} · texto rápido o elegir PDF): ${labels}`
            : `Receta (texto rápido o PDF): ${labels}`,
          ariaLabel: isMulti ? `Ver ${group.length} recetas` : "Opciones de receta",
          menuAriaLabel: isMulti ? `Recetas (${group.length})` : "Opciones de receta",
          extraTriggerClass: `doc-rx-menu-trigger${isMulti ? " doc-group-menu-trigger" : ""}`,
          items: buildRxMenuItems(att, group, {
            onOpenRxText,
            onOpenSingleDoc: openSingle,
            onOpenAllDocs: openAll,
          }),
          registerOpenMenu,
        })
      );
      continue;
    }

    if (isMulti) {
      statusChips.push(
        menuChip({
          cls: def.cls,
          code: def.code,
          label: chipLabel,
          title: `${def.name} (${group.length}): ${labels}`,
          ariaLabel: `Ver ${group.length} ${def.name}`,
          menuAriaLabel: `Detalle de ${def.name}`,
          extraTriggerClass: "doc-group-menu-trigger",
          items: buildDocGroupMenuItems(group, {
            kind: def.kind,
            fallbackName: def.name,
            onOpenSingleDoc: openSingle,
            onOpenAllDocs: openAll,
          }),
          registerOpenMenu,
        })
      );
      continue;
    }

    statusChips.push(
      el(
        "button",
        {
          className: `doc-status-chip active ${def.cls}`,
          type: "button",
          title: `Imprimir ${def.name}: ${labels}`,
          onClick: (/** @type {MouseEvent} */ e) => {
            stop(e);
            openAll(group);
          },
        },
        [chipCode(def.code), chipLabel && el("span", { text: chipLabel }), svgIcon("printer", 11)]
      )
    );
  }

  if (attachList.length === 1 && typeof onOpenAttachment === "function") {
    const first = attachList[0];
    const studyLabel = first.studyType?.isSpecific ? first.studyType.shortLabel : "Adjunto";
    statusChips.push(
      el(
        "button",
        {
          className: "doc-status-chip active doc-icon-adj",
          type: "button",
          disabled: Boolean(first.restricted),
          dataset: { detailAttachChip: first.pathAzure },
          title: `Archivo adjunto (${first.studyType?.label || "Adjunto"}): ${first.fileName}`,
          onClick: (/** @type {MouseEvent} */ e) => {
            stop(e);
            onOpenAttachment(att, first);
          },
        },
        [chipCode("Adj"), el("span", { text: studyLabel }), svgIcon("external", 10)]
      )
    );
  } else if (attachList.length > 1 && typeof onOpenAttachment === "function") {
    statusChips.push(
      menuChip({
        cls: "doc-icon-adj",
        code: "Adj",
        label: `(${attachList.length})`,
        title: `Archivos adjuntos (${attachList.length})`,
        ariaLabel: `Ver ${attachList.length} archivos adjuntos`,
        menuAriaLabel: "Archivos adjuntos",
        extraTriggerClass: "doc-group-menu-trigger",
        items: buildAttachmentMenuItems(att, attachList, {
          encounterPaths: encounterAttachPaths,
          onOpenAttachment,
        }),
        registerOpenMenu,
      })
    );
  }

  if (hospList.length > 0 && typeof onOpenHospitalizationReport === "function") {
    const first = hospList[0];
    const singleDate = formatHospitalizationDate(first.endDate || first.startDate);
    const chipLabel =
      hospList.length === 1
        ? first.active
          ? "En curso"
          : singleDate
            ? `Alta ${singleDate}`
            : "Epicrisis"
        : `(${hospList.length})`;
    /** @type {DropdownMenuEntry[]} */
    const hospItems = [];
    for (const ep of hospList.slice(0, 4)) {
      hospItems.push({
        kind: "section",
        label: `${ep.active ? "En curso" : "Hospitalización"} · ${formatHospitalizationPeriod(ep)}`,
      });
      for (const rt of HOSPITALIZATION_REPORT_TYPES) {
        hospItems.push({
          className: "print-menu-item doc-group-menu-item",
          dataset: { hospDoc: `${ep.encId}:${rt.id}` },
          children: [
            svgIcon(rt.id === "epicrisis" ? "printer" : "fileText", 12),
            el("span", { className: "doc-group-menu-copy" }, [
              el("span", { className: "doc-group-menu-main", text: `${rt.label} (PDF)` }),
              el("span", { className: "doc-group-menu-sub", text: rt.description }),
            ]),
          ],
          onSelect: () => onOpenHospitalizationReport(att, ep, rt.id),
        });
      }
    }
    if (typeof onOpenAllHospitalizations === "function") {
      hospItems.push({
        className: "print-menu-item doc-group-menu-item",
        dataset: { hospDoc: "open-all" },
        children: [
          svgIcon("hospital", 12),
          el("span", { className: "doc-group-menu-copy" }, [
            el("span", {
              className: "doc-group-menu-main",
              text:
                hospList.length > 4
                  ? `Ver todas las hospitalizaciones (${hospList.length})…`
                  : "Abrir panel de hospitalización…",
            }),
          ]),
        ],
        onSelect: () => onOpenAllHospitalizations(att),
      });
    }
    statusChips.push(
      menuChip({
        cls: "doc-icon-hosp",
        code: "Hosp",
        label: chipLabel,
        title: `Informes de hospitalización Ficha Médico (${hospList.length})`,
        ariaLabel: `Informes de hospitalización (${hospList.length})`,
        menuAriaLabel: "Informes de hospitalización",
        extraTriggerClass: "doc-group-menu-trigger doc-hosp-menu-trigger",
        items: hospItems,
        registerOpenMenu,
      })
    );
  }

  if (urgList.length > 0 && typeof onOpenUrgenciaDau === "function") {
    const first = urgList[0];
    const singleDate = formatDauDate(first.dateOnly || first.admissionDate);
    const chipLabel =
      urgList.length === 1 ? (first.active ? "En atención" : singleDate || "DAU") : `(${urgList.length})`;
    /** @type {DropdownMenuEntry[]} */
    const dauItems = [
      { kind: "section", label: "Atenciones de Urgencia (DAU oficial PDF)" },
    ];
    for (const ep of urgList.slice(0, 6)) {
      const dt = formatDauDateTime(ep.admissionDate || ep.dateOnly);
      const esi = formatDauEsiLabel(ep.esiLevel);
      const subParts = [esi, ep.reason, !ep.sameFacility ? "Otro establecimiento" : ""].filter(Boolean);
      dauItems.push({
        className: "print-menu-item doc-group-menu-item",
        dataset: { dauDoc: ep.attentionId },
        children: [
          svgIcon("printer", 12),
          el("span", { className: "doc-group-menu-copy" }, [
            el("span", { className: "doc-group-menu-main", text: `DAU · ${dt || `#${ep.attentionId}`}` }),
            subParts.length > 0 &&
              el("span", { className: "doc-group-menu-sub", text: subParts.join(" · ") }),
          ]),
        ],
        onSelect: () => onOpenUrgenciaDau(att, ep),
      });
    }
    if (typeof onOpenAllUrgencias === "function") {
      dauItems.push({
        className: "print-menu-item doc-group-menu-item",
        dataset: { dauDoc: "open-all" },
        children: [
          svgIcon("pulse", 12),
          el("span", { className: "doc-group-menu-copy" }, [
            el("span", {
              className: "doc-group-menu-main",
              text:
                urgList.length > 6
                  ? `Ver todas las urgencias DAU (${urgList.length})…`
                  : "Abrir panel de Urgencias (DAU)…",
            }),
          ]),
        ],
        onSelect: () => onOpenAllUrgencias(att),
      });
    }
    statusChips.push(
      menuChip({
        cls: "doc-icon-dau",
        code: "DAU",
        label: chipLabel,
        title: `Informes de urgencia DAU (${urgList.length})`,
        ariaLabel: `Informes de urgencia DAU (${urgList.length})`,
        menuAriaLabel: "Informes de urgencia DAU",
        extraTriggerClass: "doc-group-menu-trigger doc-dau-menu-trigger",
        items: dauItems,
        registerOpenMenu,
      })
    );
  }

  const hasExpandableDetails =
    docs.length > 1 || docs.some((/** @type {import("../lib/clinical/types.js").EmittedDocument} */ d) => d.kind !== "receta");

  if (!hasExpandableDetails) {
    return el("section", { className: "docs-bar is-minimal" }, [
      el("div", { className: "doc-status-strip" }, statusChips),
    ]);
  }

  const toggleTitle = `Ver los ${docs.length} documentos uno por uno (imprimir o descargar)`;

  // Collapsed native <details> keeps one line by default; the toggle is drawn as one more
  // chip of the strip (list icon + caret) instead of a loose glyph at the far edge.
  return el("section", { className: "docs-bar is-minimal" }, [
    el("details", { className: "doc-disclosure" }, [
      el("summary", { className: "doc-disclosure-summary", "aria-label": toggleTitle }, [
        el("div", { className: "doc-status-strip" }, statusChips),
        el(
          "span",
          {
            className: "doc-disclosure-toggle",
            title: toggleTitle,
            dataset: { docDetailToggle: String(docs.length) },
          },
          [svgIcon("list", 12), chipCaret()]
        ),
      ]),
      el(
        "ul",
        { className: "doc-list" },
        docs.map((/** @type {import("../lib/clinical/types.js").EmittedDocument} */ doc) =>
          buildDocRow(att, doc, { onOpenDoc, onOpenRxText })
        )
      ),
    ]),
  ]);
}
