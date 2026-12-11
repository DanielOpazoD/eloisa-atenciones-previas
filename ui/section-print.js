/**
 * Small printer menu for the Recetas, Indicaciones, Exámenes and Adjuntos sections
 * of the encounter reader: print just that section's text, open its official
 * documents joined into one PDF, or preview attachments inside the panel.
 * View only — the actions live in `ui/export-actions.js`.
 */
import { el, svgIcon, createDropdownMenu } from "./dom.js";

/** Official document kinds (see `clinical.getEmittedDocuments`) offered per section. */
const SECTION_DOC_GROUPS = {
  rx: [{ kind: "receta", one: "Receta oficial", many: "Recetas oficiales" }],
  plan: [
    { kind: "orden", one: "Orden de atención", many: "Órdenes de atención" },
    { kind: "interconsulta", one: "Interconsulta", many: "Interconsultas" },
  ],
  exams: [{ kind: "examen", one: "Orden de examen", many: "Órdenes de examen" }],
};

const SECTION_NAMES = {
  rx: "recetas",
  plan: "indicaciones y controles",
  exams: "exámenes",
  attachments: "adjuntos",
};

/**
 * @param {string} action
 * @param {string} icon
 * @param {string} main
 * @param {string} sub
 * @param {() => void} onSelect
 */
function menuItem(action, icon, main, sub, onSelect) {
  return {
    className: "print-menu-item doc-group-menu-item",
    dataset: { sectionPrint: action },
    children: [
      svgIcon(icon, 12),
      el("span", { className: "doc-group-menu-copy" }, [
        el("span", { className: "doc-group-menu-main", text: main }),
        sub && el("span", { className: "doc-group-menu-sub", text: sub }),
      ]),
    ],
    onSelect,
  };
}

/**
 * @import { Attention, EmittedDocument } from "../lib/clinical/types.js"
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachment
 * @typedef {import("./dom.js").DropdownMenuItem} DropdownMenuItem
 * @typedef {{ wrap: HTMLElement, close: () => void }} OpenMenuEntry
 * @typedef {{
 *   printSection?: (att: Attention, kind: keyof typeof import("./print-document.js").PRINT_SECTION_LABELS) => unknown,
 *   openJoinedDocs?: (att: Attention, docs: EmittedDocument[], label: string) => void,
 *   previewAttachments?: (att: Attention, attachments: ClinicalAttachment[], start?: ClinicalAttachment) => void,
 *   joinAttachments?: (att: Attention, attachments: ClinicalAttachment[]) => void,
 * }} SectionPrintActions
 * @typedef {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   attachments?: ClinicalAttachment[],
 *   actions?: SectionPrintActions | null,
 * }} SectionPrintItemsContext
 */

/**
 * @param {Attention | null | undefined} att
 * @param {"rx" | "plan" | "exams" | "attachments"} kind
 * @param {SectionPrintItemsContext} ctx
 * @returns {DropdownMenuItem[]}
 */
export function buildSectionPrintItems(att, kind, { clinical, attachments = [], actions = null }) {
  if (!att || !actions) return [];
  const { printSection, openJoinedDocs, previewAttachments, joinAttachments } = actions;
  /** @type {DropdownMenuItem[]} */
  const items = [];

  if (kind === "attachments") {
    const viewable = (Array.isArray(attachments) ? attachments : []).filter(
      (doc) => doc && doc.pathAzure && !doc.restricted
    );
    if (viewable.length && typeof previewAttachments === "function") {
      items.push(
        menuItem(
          "preview",
          "eye",
          `Vista previa en el panel (${viewable.length})`,
          viewable.length > 1 ? "Con anterior y siguiente" : "",
          () => previewAttachments(att, viewable)
        )
      );
    }
    if (viewable.length > 1 && typeof joinAttachments === "function") {
      items.push(
        menuItem(
          "join-attachments",
          "printer",
          `Adjuntos en un PDF (${viewable.length})`,
          "PDF, JPG y PNG; el resto queda fuera",
          () => joinAttachments(att, viewable)
        )
      );
    }
    return items;
  }

  const groups = SECTION_DOC_GROUPS[kind];
  if (!groups) return [];
  if (typeof printSection === "function") {
    items.push(
      menuItem("text", "fileText", "Imprimir esta sección", "Solo su texto, en una hoja", () =>
        printSection(att, kind)
      )
    );
  }
  if (typeof openJoinedDocs === "function" && !att.isScheduledOnly) {
    const emitted = clinical.getEmittedDocuments(att);
    for (const group of groups) {
      const docs = emitted.filter((doc) => doc.kind === group.kind);
      if (!docs.length) continue;
      items.push(
        menuItem(
          `docs-${group.kind}`,
          "printer",
          docs.length === 1 ? `${group.one} · PDF` : `${group.many} en un PDF (${docs.length})`,
          docs.length === 1 ? "" : "Documentos oficiales unidos",
          () => openJoinedDocs(att, docs, group.many)
        )
      );
    }
  }
  return items;
}

/**
 * @param {Attention | null | undefined} att
 * @param {"rx" | "plan" | "exams" | "attachments"} kind
 * @param {SectionPrintItemsContext & {
 *   registerOpenMenu?: ((entry: OpenMenuEntry | null) => void) | null,
 * }} ctx
 * @returns {HTMLElement | null}
 */
export function buildSectionPrintMenu(att, kind, ctx) {
  const items = buildSectionPrintItems(att, kind, ctx);
  if (!items.length) return null;
  const name = SECTION_NAMES[kind] || "sección";
  return createDropdownMenu({
    wrapClass: "print-menu-wrap section-print-wrap",
    triggerClass: "section-copy-btn section-print-trigger",
    menuClass: "print-menu doc-group-menu section-print-menu",
    triggerTitle: `Imprimir ${name}`,
    triggerAriaLabel: `Imprimir ${name}`,
    menuAriaLabel: `Imprimir ${name}`,
    triggerChildren: [svgIcon("printer", 11), el("span", { className: "print-caret", text: "▾" })],
    items,
    registerOpenMenu: ctx.registerOpenMenu || null,
  });
}
