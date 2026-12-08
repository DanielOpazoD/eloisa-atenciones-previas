/**
 * Shared dropdown menu builders for emitted clinical documents (Rx, OA, IC, Ex)
 * and clinical attachments (Adj), reused across List, Detail, and Timeline views.
 */
import { el, svgIcon } from "./dom.js";

/**
 * @typedef {import("../lib/clinical/types.js").Attention} Attention
 * @typedef {import("../lib/clinical/types.js").EmittedDocument} EmittedDocument
 * @typedef {import("./dom.js").DropdownMenuItem} DropdownMenuItem
 * @typedef {NonNullable<Attention["archivosAdjuntos"]>[number]} ClinicalAttachment
 * @typedef {{ id?: number | string, label?: string, code?: string, sublabel?: string }} DocLike
 * @typedef {{
 *   pathAzure?: string,
 *   fileName?: string,
 *   fechaShort?: string,
 *   restricted?: boolean,
 *   studyType?: { isSpecific?: boolean, label?: string, shortLabel?: string },
 * }} AttachmentLike
 */

/** Emitted-document kinds, in display order. One source for list chips and reader chips. */
export const DOC_KIND_META = [
  { kind: "receta", code: "Rx", name: "Receta", cls: "doc-icon-rx" },
  { kind: "orden", code: "OA", name: "Orden de atención", cls: "doc-icon-oa" },
  { kind: "interconsulta", code: "IC", name: "Interconsulta", cls: "doc-icon-ic" },
  { kind: "examen", code: "Ex", name: "Exámenes", cls: "doc-icon-ex" },
];

/**
 * Strips redundant type prefixes so menu rows and chips read cleanly.
 * @param {DocLike | null | undefined} doc
 * @param {string} [fallback]
 */
export function cleanDocLabel(doc, fallback = "Documento") {
  const cleaned = String(doc?.label || doc?.code || "")
    .replace(/^Receta\s+/i, "")
    .replace(/^Orden(?:\s+de)?\s+atenci[oó]n:\s*/i, "")
    .replace(/^Interconsulta:\s*/i, "")
    .trim();
  return cleaned || fallback;
}

/**
 * Disambiguates identical labels within a multi-document group (e.g. two
 * "Otras Crónicas" prescriptions become "Otras Crónicas #1" and "#2").
 * @param {ReadonlyArray<DocLike>} group
 * @param {string} [fallback]
 */
function buildDisambiguatedLabels(group, fallback = "Documento") {
  const baseLabels = (Array.isArray(group) ? group : []).map((doc) =>
    cleanDocLabel(doc, fallback)
  );
  /** @type {Map<string, number>} */
  const totals = new Map();
  for (const label of baseLabels) {
    const key = label.toLowerCase();
    totals.set(key, (totals.get(key) || 0) + 1);
  }
  /** @type {Map<string, number>} */
  const seen = new Map();
  return baseLabels.map((label) => {
    const key = label.toLowerCase();
    if ((totals.get(key) || 0) <= 1) return label;
    const next = (seen.get(key) || 0) + 1;
    seen.set(key, next);
    return `${label} #${next}`;
  });
}

/**
 * Resolves encounter-matched attachments by merging `att.archivosAdjuntos` with
 * any cached `GestorDocumento` items whose `idAtencion` matches `att.id`.
 * @template {Attention} [TAtt=Attention]
 * @param {TAtt} att
 * @param {{
 *   mergeClinicalAttachments?: (
 *     att: Attention | null | undefined,
 *     patientAttachments?: unknown[]
 *   ) => { encounter: ClinicalAttachment[] },
 * } | null | undefined} clinical
 * @param {((att: TAtt) => unknown) | null} [getPatientExtras]
 * @returns {ClinicalAttachment[]}
 */
export function resolveEncounterAttachments(att, clinical, getPatientExtras = null) {
  const extras = /** @type {{ attachments?: unknown[] } | null | undefined} */ (
    typeof getPatientExtras === "function" ? getPatientExtras(att) : null
  );
  if (typeof clinical?.mergeClinicalAttachments === "function") {
    return clinical.mergeClinicalAttachments(att, extras?.attachments || []).encounter;
  }
  return Array.isArray(att?.archivosAdjuntos) ? att.archivosAdjuntos : [];
}

/**
 * Builds dropdown menu items for prescriptions (Rx):
 * - Single Rx: quick text view + print/preview PDF.
 * - Multiple Rx: quick text view + each individual recipe PDF + print all.
 *
 * @template {Attention} [TAtt=Attention]
 * @template {EmittedDocument} [TDoc=EmittedDocument]
 * @param {TAtt} att
 * @param {TDoc[]} group
 * @param {{
 *   onOpenRxText?: ((att: TAtt, docs: TDoc[]) => void) | null,
 *   onOpenSingleDoc: (doc: TDoc) => void,
 *   onOpenAllDocs: (docs: TDoc[]) => void,
 * }} opts
 * @returns {DropdownMenuItem[]}
 */
export function buildRxMenuItems(att, group, { onOpenRxText = null, onOpenSingleDoc, onOpenAllDocs }) {
  const list = Array.isArray(group) ? group : [];
  /** @type {DropdownMenuItem[]} */
  const items = [];
  const hasQuickText = typeof onOpenRxText === "function";

  if (list.length <= 1) {
    if (hasQuickText) {
      items.push({
        className: "print-menu-item doc-rx-menu-item doc-rx-menu-top",
        dataset: { rxMenuAction: "text" },
        children: [svgIcon("fileText", 12), el("span", { text: "Ver texto rápido (sin PDF)" })],
        onSelect: () => onOpenRxText(att, list),
      });
    }
    const singleDoc = list[0];
    const singleId = String(singleDoc?.id || singleDoc?.label || 1);
    const singleTitle = singleDoc ? `${cleanDocLabel(singleDoc, "Receta")} · PDF` : "Imprimir / ver PDF";
    items.push({
      className: "print-menu-item doc-group-menu-item",
      dataset: {
        rxMenuAction: "pdf",
        docMenuKind: "receta",
        docMenuItem: singleId,
        rxMenuItem: singleId,
      },
      children: [
        svgIcon("printer", 12),
        el("span", { className: "doc-group-menu-copy" }, [
          el("span", { className: "doc-group-menu-main", text: singleTitle }),
          singleDoc?.sublabel &&
            el("span", { className: "doc-group-menu-sub", text: singleDoc.sublabel }),
        ]),
      ],
      onSelect: () => onOpenAllDocs(list),
    });
    return items;
  }

  if (hasQuickText) {
    items.push({
      className: "print-menu-item doc-rx-menu-item doc-rx-menu-top",
      dataset: { rxMenuAction: "text" },
      children: [svgIcon("fileText", 12), el("span", { text: "Ver texto rápido (sin PDF)" })],
      onSelect: () => onOpenRxText(att, list),
    });
  }

  const labels = buildDisambiguatedLabels(list, "Receta");
  list.forEach((doc, idx) => {
    const docId = String(doc.id || doc.label || idx + 1);
    items.push({
      className: "print-menu-item doc-group-menu-item",
      dataset: {
        docMenuKind: "receta",
        docMenuItem: docId,
        rxMenuItem: docId,
      },
      children: [
        svgIcon("printer", 12),
        el("span", { className: "doc-group-menu-copy" }, [
          el("span", { className: "doc-group-menu-main", text: labels[idx] }),
          doc.sublabel && el("span", { className: "doc-group-menu-sub", text: doc.sublabel }),
        ]),
      ],
      onSelect: () => onOpenSingleDoc(doc),
    });
  });

  items.push({
    className: "print-menu-item doc-group-menu-all",
    dataset: {
      rxMenuAction: "pdf",
      docMenuKind: "receta",
      docMenuAction: "all",
    },
    children: [svgIcon("printer", 12), el("span", { text: `Imprimir todas (${list.length})` })],
    onSelect: () => onOpenAllDocs(list),
  });

  return items;
}

/**
 * Builds dropdown menu items for multi-document emitted groups (OA, IC, Ex).
 *
 * @template {EmittedDocument} [TDoc=EmittedDocument]
 * @param {TDoc[]} group
 * @param {{
 *   kind: string,
 *   fallbackName: string,
 *   onOpenSingleDoc: (doc: TDoc) => void,
 *   onOpenAllDocs: (docs: TDoc[]) => void,
 * }} opts
 * @returns {DropdownMenuItem[]}
 */
export function buildDocGroupMenuItems(group, { kind, fallbackName, onOpenSingleDoc, onOpenAllDocs }) {
  const list = Array.isArray(group) ? group : [];
  const labels = buildDisambiguatedLabels(list, fallbackName);
  /** @type {DropdownMenuItem[]} */
  const items = list.map((doc, idx) => ({
    className: "print-menu-item doc-group-menu-item",
    dataset: {
      docMenuKind: kind,
      docMenuItem: String(doc.id || doc.label || idx + 1),
    },
    children: [
      svgIcon("printer", 12),
      el("span", { className: "doc-group-menu-copy" }, [
        el("span", { className: "doc-group-menu-main phi", text: labels[idx] }),
        doc.sublabel && el("span", { className: "doc-group-menu-sub", text: doc.sublabel }),
      ]),
    ],
    onSelect: () => onOpenSingleDoc(doc),
  }));

  if (list.length > 1) {
    items.push({
      className: "print-menu-item doc-group-menu-all",
      dataset: {
        docMenuKind: kind,
        docMenuAction: "all",
      },
      children: [svgIcon("printer", 12), el("span", { text: `Imprimir todos (${list.length})` })],
      onSelect: () => onOpenAllDocs(list),
    });
  }

  return items;
}

/**
 * Builds dropdown menu items for multiple clinical attachments (Adj).
 *
 * @template {Attention} [TAtt=Attention]
 * @template [TAttach=ClinicalAttachment]
 * @param {TAtt} att
 * @param {ReadonlyArray<TAttach>} attachments
 * @param {{
 *   encounterPaths?: Set<string> | null,
 *   onOpenAttachment?: ((att: TAtt, doc: TAttach) => void) | null,
 * }} opts
 * @returns {DropdownMenuItem[]}
 */
export function buildAttachmentMenuItems(
  att,
  attachments,
  { encounterPaths = null, onOpenAttachment = null }
) {
  const list = Array.isArray(attachments) ? attachments : [];
  return list.map((rawDoc) => {
    const doc = /** @type {AttachmentLike} */ (rawDoc || {});
    const key = String(doc.pathAzure || "").toLowerCase();
    const isFromOther = Boolean(encounterPaths && !encounterPaths.has(key));
    const subParts = [
      isFromOther ? "En ficha" : "",
      doc.fileName,
      doc.fechaShort || "",
      doc.restricted ? "Restringido" : "",
    ].filter(Boolean);

    return {
      className: "print-menu-item doc-group-menu-item",
      disabled: Boolean(doc.restricted),
      dataset: { attachMenuItem: doc.pathAzure },
      children: [
        svgIcon("fileText", 12),
        el("span", { className: "doc-group-menu-copy" }, [
          el("span", {
            className: "doc-group-menu-main",
            text: doc.studyType?.isSpecific ? doc.studyType.label : "Archivo adjunto",
          }),
          el("span", { className: "doc-group-menu-sub phi", text: subParts.join(" · ") }),
        ]),
      ],
      onSelect: () => {
        if (!doc.restricted && typeof onOpenAttachment === "function") {
          onOpenAttachment(att, rawDoc);
        }
      },
    };
  });
}

/**
 * Converts menu item descriptors into live `<button role="menuitem">` elements
 * for fixed popovers (used by `ui/list-view.js`).
 *
 * @param {ReadonlyArray<DropdownMenuItem>} items
 * @param {() => void} onBeforeSelect
 */
export function renderPopoverMenuItems(items, onBeforeSelect) {
  return items.map((item) =>
    el(
      "button",
      {
        className: item.className || "print-menu-item",
        type: "button",
        role: "menuitem",
        disabled: item.disabled ? true : undefined,
        dataset: item.dataset,
        onClick: (/** @type {MouseEvent} */ e) => {
          e.preventDefault();
          e.stopPropagation();
          if (item.disabled) return;
          if (typeof onBeforeSelect === "function") onBeforeSelect();
          item.onSelect();
        },
      },
      item.children || []
    )
  );
}
