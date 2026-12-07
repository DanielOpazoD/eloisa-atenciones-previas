/**
 * Print / export actions shared by the reader's printer menus:
 * official documents joined into one PDF, in-panel attachment preview with
 * previous/next, and attachments joined into one PDF.
 */

/**
 * Viewer descriptors for clinical attachments (kind "adjunto"), resolved lazily by
 * `ui/pdf-viewer.js` through `patientExtras.loadAttachment`.
 * @param {any} att
 * @param {any[]} attachments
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
 *   pdfViewer: { openDocs: (docs: any[], index?: number) => any, fetchDocBytes: (doc: any) => Promise<Uint8Array> },
 *   pdfBundler: { openMerged: (opts: any) => any },
 *   printController: { printSection: (att: any, kind: any) => boolean },
 *   clinical: any,
 * }} deps
 */
export function createExportActions({ pdfViewer, pdfBundler, printController, clinical }) {
  const slug = (value, fallback) => clinical.sanitizeFilePart(value || fallback);

  function printSection(att, kind) {
    return printController.printSection(att, kind);
  }

  /** One document opens as-is; several are joined (official pages untouched). */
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

  /** @param {any} att @param {any[]} attachments @param {any} [startDoc] */
  function previewAttachments(att, attachments, startDoc = null) {
    const docs = toAttachmentViewerDocs(att, attachments);
    if (!docs.length) return;
    const startKey = startDoc?.pathAzure ? String(startDoc.pathAzure) : "";
    const index = Math.max(0, docs.findIndex((doc) => doc.id === startKey));
    pdfViewer.openDocs(docs, index);
  }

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
