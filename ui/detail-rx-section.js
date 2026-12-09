/**
 * Prescriptions, diagnostic exams, and clinical attachments detail-section renderers
 * extracted from `ui/detail-clinical-sections.js`.
 * Strictly XSS-safe (`el()` / `textContent` only), zero explicit `any`.
 */
import { el, buildHighlightedNodes } from "./dom.js";
import { buildSectionPrintMenu } from "./section-print.js";

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import {
 *   MergedClinicalAttachments,
 *   ClinicalAttachmentItem,
 *   SectionPrintContext,
 *   makeSection as MakeSectionFn,
 * } from "./detail-clinical-sections.js"
 */

/**
 * Renders the Prescriptions / Medications section for an encounter.
 * @param {Attention} att
 * @param {string} query
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   onCopy: (text: string, msg: string) => void,
 *   sectionPrint?: SectionPrintContext | null,
 * }} ctx
 * @param {typeof MakeSectionFn} makeSection
 * @returns {HTMLElement | null}
 */
export function buildPrescriptionsSection(
  att,
  query,
  { clinical, onCopy, sectionPrint = null },
  makeSection
) {
  if (!att.prescripciones.length && !att.tratamientoPaciente.length && !att.recetas.length) {
    return null;
  }
  const emittedRecetaById = new Map();
  const emittedRecetaTipos = new Set();
  for (const r of att.recetas || []) {
    if (r && r.id > 0) {
      emittedRecetaById.set(r.id, r);
      if (r.tipo) emittedRecetaTipos.add(clinical.stripAccents(r.tipo));
    }
  }

  const list = [];
  for (const p of att.prescripciones) {
    const badges = [];
    const emittedReceta = p.idReceta > 0 ? emittedRecetaById.get(p.idReceta) || null : null;
    const tipoNorm = clinical.stripAccents(p.receta?.tipo || "");
    const tipoAlreadyShownInReceta = Boolean(
      emittedReceta || (tipoNorm && emittedRecetaTipos.has(tipoNorm))
    );
    const safeEstado = clinical.sanitizeRecetaEstado(p.receta?.estado);
    if (p.receta?.tipo && !tipoAlreadyShownInReceta) {
      badges.push(el("span", { className: "badge badge-teal", text: p.receta.tipo }));
    }
    if (safeEstado && !emittedReceta) {
      badges.push(el("span", { className: "badge badge-slate", text: safeEstado }));
    }
    if (p.esExterna && !emittedReceta?.esExterna) {
      badges.push(el("span", { className: "badge badge-blue", text: "Externa" }));
    }
    if (p.receta?.esHearts && !emittedReceta?.esHearts) {
      badges.push(el("span", { className: "badge badge-red", text: "HEARTS" }));
    }
    if (p.suspendido) badges.push(el("span", { className: "badge badge-red", text: "Suspendido" }));

    const cleanLine = clinical.formatSimplifiedPrescription(p);
    list.push(
      el("li", { className: "item-row" }, [
        el(
          "div",
          {
            className: `item-main phi ${p.suspendido ? "suspended" : ""}`.trim(),
            title: p.descripcion && p.descripcion !== cleanLine ? p.descripcion : undefined,
          },
          buildHighlightedNodes(cleanLine, query)
        ),
        badges.length > 0 && el("div", { className: "item-badges" }, badges),
      ])
    );
  }
  for (const tp of att.tratamientoPaciente) {
    const cleanTx = clinical.formatSimplifiedPrescription({ descripcion: tp.text, observacion: "" }) || tp.text;
    list.push(
      el("li", { className: "item-row" }, [
        el(
          "div",
          {
            className: "item-main phi",
            title: tp.text && tp.text !== cleanTx ? tp.text : undefined,
          },
          buildHighlightedNodes(cleanTx, query)
        ),
        tp.extra && el("div", { className: "item-sub phi", text: tp.extra }),
        el("div", { className: "item-badges" }, [
          el("span", { className: "badge badge-slate", text: "Tratamiento paciente" }),
        ]),
      ])
    );
  }
  if (!att.prescripciones.length && att.recetas.length) {
    for (const r of att.recetas) {
      const safeEstado = clinical.sanitizeRecetaEstado(r.estado);
      list.push(
        el("li", { className: "item-row" }, [
          el("div", {
            className: "item-main",
            text: `${r.tipo || "Receta"}${safeEstado ? ` (${safeEstado})` : ""}`,
          }),
          r.fechaProximoDespacho &&
            el("div", { className: "item-sub", text: `Próximo despacho: ${r.fechaProximoDespacho}` }),
        ])
      );
    }
  }
  const activeRxText = clinical.buildSectionPlainText(att, "prescripciones");
  return makeSection(
    "Recetas",
    [el("ul", { className: "item-list" }, list)],
    {
      variant: "section-recetas",
      kind: "rx",
      headerActions: [sectionPrint && buildSectionPrintMenu(att, "rx", sectionPrint)],
      onCopyAction: activeRxText
        ? () => onCopy(activeRxText, "Fármacos activos copiados")
        : null,
      copyLabel: "Copiar activos",
    }
  );
}

/**
 * Renders the requested Exams, Lab Orders, and Diagnostic Tests section.
 * @param {Attention} att
 * @param {string} query
 * @param {typeof import("../lib/clinical/index.js")} clinical
 * @param {SectionPrintContext | null} sectionPrint
 * @param {typeof MakeSectionFn} makeSection
 * @returns {HTMLElement | null}
 */
export function buildExamsSection(att, query, clinical, sectionPrint, makeSection) {
  if (!att.examenesSolicitados.length && !att.ordenesLaboratorio.length && !att.pruebasDiagnosticas.length) {
    return null;
  }
  const list = [];
  for (const ex of att.examenesSolicitados) {
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(ex.text, query)),
        ex.extra && el("div", { className: "item-sub phi", text: ex.extra }),
      ])
    );
  }
  for (const lab of att.ordenesLaboratorio) {
    const labText = typeof lab === "string" ? lab : lab.descripcion;
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(labText, query)),
      ])
    );
  }
  for (const pd of att.pruebasDiagnosticas) {
    const safeEstado = clinical.sanitizeRecetaEstado(pd.estado);
    list.push(
      el("li", { className: "item-row" }, [
        el("div", { className: "item-main phi" }, buildHighlightedNodes(pd.descripcion, query)),
        safeEstado &&
          el("div", { className: "item-badges" }, [
            el("span", { className: "badge badge-slate", text: safeEstado }),
          ]),
      ])
    );
  }
  return makeSection("Exámenes y pruebas diagnósticas", [el("ul", { className: "item-list" }, list)], {
    kind: "exams",
    headerActions: [sectionPrint && buildSectionPrintMenu(att, "exams", sectionPrint)],
  });
}

/**
 * Renders the encounter and patient-level Clinical Attachments section.
 * @param {Attention} att
 * @param {{
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   mergedAttachments?: MergedClinicalAttachments | null,
 *   onOpenAttachment?: ((att: Attention, doc: ClinicalAttachmentItem) => void) | null,
 *   sectionPrint?: SectionPrintContext | null,
 * }} ctx
 * @param {typeof MakeSectionFn} makeSection
 * @returns {HTMLElement | null}
 */
export function buildAttachmentsSection(
  att,
  { clinical, mergedAttachments, onOpenAttachment, sectionPrint = null },
  makeSection
) {
  const merged = mergedAttachments || { encounter: [], other: [], all: [] };
  if (!merged.all.length) return null;
  const previewAttachments = sectionPrint?.actions?.previewAttachments || null;

  /** @param {ClinicalAttachmentItem} doc */
  const buildRow = (doc) => {
    const study =
      doc.studyType ||
      (typeof clinical?.classifyClinicalAttachment === "function"
        ? clinical.classifyClinicalAttachment(doc)
        : null);
    const metaParts = [doc.fechaShort, doc.origen, doc.sizeLabel].filter(Boolean);
    const subLine = [metaParts.join(" · "), doc.comentario].filter(Boolean).join(" — ");

    return el("li", { className: "item-row attach-row", dataset: { attachRow: doc.pathAzure } }, [
      el("div", { className: "attach-row-copy" }, [
        el("div", { className: "attach-tags-row" }, [
          el("span", { className: "attach-tag tone-common", text: "Archivo adjunto" }),
          study?.isSpecific &&
            el("span", {
              className: `attach-tag tone-${study.tone || "slate"}`,
              dataset: { attachCategory: study.category },
              text: study.label,
            }),
        ]),
        el("div", {
          className: "item-main attach-filename phi",
          title: doc.fileName,
          text: doc.fileName,
        }),
        subLine && el("div", { className: "item-sub phi", text: subLine }),
      ]),
      doc.restricted
        ? el("span", { className: "badge badge-slate", text: "Restringido" })
        : el("div", { className: "attach-row-actions" }, [
            typeof previewAttachments === "function" &&
              el("button", {
                className: "attach-open-btn attach-preview-btn",
                type: "button",
                dataset: { previewAttachment: doc.pathAzure },
                title: `Ver «${doc.fileName}» aquí, sin abrir otra pestaña`,
                iconText: ["eye", "Ver", 10],
                onClick: (/** @type {MouseEvent} */ e) => {
                  e.stopPropagation();
                  previewAttachments(att, merged.all, doc);
                },
              }),
            typeof onOpenAttachment === "function" &&
              el("button", {
                className: "attach-open-btn",
                type: "button",
                dataset: { openAttachment: doc.pathAzure },
                title: `Abrir «${doc.fileName}» en pestaña nueva`,
                iconText: ["external", "Abrir", 10, true],
                onClick: (/** @type {MouseEvent} */ e) => {
                  e.stopPropagation();
                  onOpenAttachment(att, doc);
                },
              }),
          ]),
    ]);
  };

  const content = [];
  if (merged.encounter.length > 0) {
    if (merged.other.length > 0) {
      content.push(el("div", { className: "sub-heading", text: "De esta atención" }));
    }
    content.push(el("ul", { className: "item-list" }, merged.encounter.map(buildRow)));
  }

  if (merged.other.length > 0) {
    if (merged.encounter.length > 0) {
      content.push(
        el("details", { className: "attach-other-details" }, [
          el("summary", {
            className: "attach-other-summary",
            text: `Otros adjuntos del paciente (${merged.other.length})`,
          }),
          el("ul", { className: "item-list" }, merged.other.map(buildRow)),
        ])
      );
    } else {
      content.push(el("ul", { className: "item-list" }, merged.other.map(buildRow)));
    }
  }

  return makeSection(`Archivos adjuntos (${merged.all.length})`, content, {
    kind: "attachments",
    variant: "section-attachments",
    headerActions: [
      sectionPrint &&
        buildSectionPrintMenu(att, "attachments", { ...sectionPrint, attachments: merged.all }),
    ],
  });
}
