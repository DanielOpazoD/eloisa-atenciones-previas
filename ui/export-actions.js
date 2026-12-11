/**
 * Print / export actions shared by the reader's printer menus:
 * official documents joined into one PDF, in-panel attachment preview with
 * previous/next, and attachments joined into one PDF.
 */

/**
 * @import { Attention } from "../lib/clinical/types.js"
 * @import { BundleItem } from "./pdf-bundle.js"
 * @import { ViewerDoc } from "./pdf-viewer.js"
 * @typedef {keyof typeof import("./print-document.js").PRINT_SECTION_LABELS} PrintSectionKind
 * @typedef {{ id?: number, patientName?: string } | null | undefined} AttentionLike
 * @typedef {{
 *   pathAzure?: string,
 *   restricted?: boolean,
 *   fileName?: string,
 *   fechaShort?: string,
 *   studyType?: { isSpecific?: boolean, shortLabel?: string, label?: string } | null,
 * }} AttachmentLike
 * @typedef {ViewerDoc & { code?: string, sublabel?: string }} ExportDocLike
 */

/**
 * Viewer descriptors for clinical attachments (kind "adjunto"), resolved lazily by
 * `ui/pdf-viewer.js` through `patientExtras.loadAttachment`.
 * @param {AttentionLike} att
 * @param {AttachmentLike[] | null | undefined} attachments
 */
export function toAttachmentViewerDocs(att, attachments) {
  const list = (Array.isArray(attachments) ? attachments : []).filter(
    (doc) => doc && doc.pathAzure && !doc.restricted
  );
  return list.map((doc, index) => {
    const study = doc.studyType?.isSpecific ? doc.studyType.shortLabel || doc.studyType.label : "";
    return {
      kind: "adjunto",
      id: String(doc.pathAzure),
      attId: Number(att?.id || 0),
      label: `${study || "Adjunto"} ${index + 1}`,
      title: [study, doc.fileName, doc.fechaShort].filter(Boolean).join(" · ") || "Adjunto",
      fileName: doc.fileName || `adjunto_${index + 1}`,
      patientName: att?.patientName || "",
      source: doc,
      context: att,
    };
  });
}

/**
 * @param {{
 *   pdfViewer: Pick<ReturnType<typeof import("./pdf-viewer.js").createPdfViewer>, "openDocs" | "fetchDocBytes">,
 *   pdfBundler: { openMerged: (opts: { title: string, fileName: string, loadingMessage?: string, items: BundleItem[] }) => unknown },
 *   printController: { printSection: (att: Attention, kind: PrintSectionKind) => boolean },
 *   clinical: { sanitizeFilePart: (raw?: string, fallback?: string) => string },
 * }} deps
 */
export function createExportActions({ pdfViewer, pdfBundler, printController, clinical }) {
  /** @param {string | undefined} value @param {string} fallback */
  const slug = (value, fallback) => clinical.sanitizeFilePart(value || fallback);

  /** @param {Attention} att @param {PrintSectionKind} kind */
  function printSection(att, kind) {
    return printController.printSection(att, kind);
  }

  /**
   * One document opens as-is; several are joined (official pages untouched).
   * @param {AttentionLike} att
   * @param {ExportDocLike[] | null | undefined} docs
   * @param {string} label
   */
  function openJoinedDocs(att, docs, label) {
    const list = (Array.isArray(docs) ? docs : []).filter(Boolean);
    if (!list.length) return;
    if (list.length === 1) {
      pdfViewer.openDocs(list, 0);
      return;
    }
    pdfBundler.openMerged({
      title: [label, att?.patientName].filter(Boolean).join(" · "),
      fileName: `${slug(label, "documentos")}_${slug(att?.patientName, "paciente")}.pdf`,
      loadingMessage: "Obteniendo documentos oficiales desde Eloísa…",
      items: list.map((doc) => ({
        label: doc.label || doc.code || "Documento",
        detail: doc.sublabel || "",
        load: () => pdfViewer.fetchDocBytes(doc),
      })),
    });
  }

  /**
   * @param {AttentionLike} att
   * @param {AttachmentLike[] | null | undefined} attachments
   * @param {AttachmentLike | null} [startDoc]
   */
  function previewAttachments(att, attachments, startDoc = null) {
    const docs = toAttachmentViewerDocs(att, attachments);
    if (!docs.length) return;
    const startKey = startDoc?.pathAzure ? String(startDoc.pathAzure) : "";
    const index = Math.max(0, docs.findIndex((doc) => doc.id === startKey));
    pdfViewer.openDocs(docs, index);
  }

  /**
   * @param {AttentionLike} att
   * @param {AttachmentLike[] | null | undefined} attachments
   */
  function joinAttachments(att, attachments) {
    const docs = toAttachmentViewerDocs(att, attachments);
    if (!docs.length) return;
    pdfBundler.openMerged({
      title: ["Adjuntos", att?.patientName].filter(Boolean).join(" · "),
      fileName: `Adjuntos_${slug(att?.patientName, "paciente")}.pdf`,
      loadingMessage: "Obteniendo archivos adjuntos…",
      items: docs.map((doc) => ({
        label: doc.fileName,
        detail: doc.source?.fechaShort || "",
        load: () => pdfViewer.fetchDocBytes(doc),
      })),
    });
  }

  return { printSection, openJoinedDocs, previewAttachments, joinAttachments };
}
