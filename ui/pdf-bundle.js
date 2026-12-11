/**
 * Orchestrates "several documents → one PDF" for every surface that offers it
 * (SYSLAB orders, Exalab folios, per-section printer menus, full clinical record).
 * Fetches each part with bounded concurrency, narrates progress in the viewer and
 * hands the bytes to the pure merger (`lib/clinical/pdf-merge.js`).
 */

/** @import { PdfMergeCover } from "../lib/clinical/pdf-merge.js" */

/**
 * @typedef {Awaited<ReturnType<typeof import("../lib/clinical/pdf-text.js").createPdfTextFlow>>} PdfTextFlow
 * @typedef {{
 *   label: string,
 *   group?: string,
 *   detail?: string,
 *   load?: (() => Promise<Uint8Array | ArrayBuffer | null>) | null,
 *   write?: ((flow: PdfTextFlow) => void | Promise<void>) | null,
 * }} BundleItem
 */

/** Upper bound of documents joined in one request (keeps bridges and RAM bounded). */
export const PDF_BUNDLE_MAX_DOCS = 20;

/**
 * Runs `worker` over `items` with at most `limit` in flight, preserving input order.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function mapWithConcurrency(items, limit, worker) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * @param {{
 *   pdfViewer: {
 *     openAsyncPdf: (opts: {
 *       title: string,
 *       loadingMessage: string,
 *       loadPdf: (ctx: { setProgress: (text: string) => void, isCurrent: () => boolean }) => Promise<Record<string, unknown> | null>,
 *     }) => Promise<void>,
 *   },
 *   loadPdfLib: () => Promise<unknown>,
 *   clinical: typeof import("../lib/clinical/index.js"),
 *   concurrency?: number,
 * }} deps
 */
export function createPdfBundler({ pdfViewer, loadPdfLib, clinical, concurrency = 3 }) {
  /**
   * @param {{
   *   title: string,
   *   fileName: string,
   *   loadingMessage?: string,
   *   items: BundleItem[] | ((ctx: { setProgress: (text: string) => void }) => Promise<BundleItem[] | { items: BundleItem[], cover?: PdfMergeCover | null }>),
   *   cover?: PdfMergeCover | null,
   *   pageNumbers?: boolean,
   *   footerLabel?: string,
   *   emptyMessage?: string,
   * }} opts
   */
  function openMerged({
    title,
    fileName,
    loadingMessage = "Preparando documentos…",
    items,
    cover = null,
    pageNumbers = false,
    footerLabel = "",
    emptyMessage = "No hay documentos para unir.",
  }) {
    return pdfViewer.openAsyncPdf({
      title,
      loadingMessage,
      loadPdf: async ({ setProgress, isCurrent }) => {
        /** @type {BundleItem[]} */
        let list;
        // A collector may also decide the cover once it knows what it gathered.
        let finalCover = cover;
        try {
          const collected = typeof items === "function" ? await items({ setProgress }) : items;
          if (Array.isArray(collected)) {
            list = collected;
          } else {
            list = collected?.items || [];
            if (collected?.cover) finalCover = collected.cover;
          }
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error && err.message ? err.message : "No se pudieron reunir los documentos.",
          };
        }
        if (!isCurrent()) return null;
        if (!Array.isArray(list) || !list.length) return { ok: false, error: emptyMessage };

        const fetchable = list.filter((item) => typeof item.load === "function").length;
        let done = 0;
        if (fetchable) setProgress(`Obteniendo documentos (0 de ${fetchable})…`);

        const parts = await mapWithConcurrency(list, concurrency, async (item) => {
          const meta = { label: item.label, group: item.group || "", detail: item.detail || "" };
          if (typeof item.write === "function") return { ...meta, write: item.write };
          if (typeof item.load !== "function" || !isCurrent()) return { ...meta, bytes: null };
          try {
            const bytes = await item.load();
            return { ...meta, bytes };
          } catch (err) {
            return {
              ...meta,
              bytes: null,
              error: err instanceof Error && err.message ? err.message : "No se pudo obtener el documento",
            };
          } finally {
            done += 1;
            setProgress(`Obteniendo documentos (${done} de ${fetchable})…`);
          }
        });
        if (!isCurrent()) return null;

        setProgress("Uniendo en un solo PDF…");
        const pdfLib = await loadPdfLib();
        try {
          const result = await clinical.mergePdfParts({ pdfLib, parts, cover: finalCover, pageNumbers, footerLabel });
          return {
            ok: true,
            bytes: result.bytes,
            fileName,
            title: `${title} · ${clinical.describeMergeResult(result)}`,
            notice: result.skipped.length
              ? `PDF unido sin ${result.skipped.length} ${result.skipped.length === 1 ? "documento" : "documentos"}: ${result.skipped
                  .slice(0, 2)
                  .map((item) => item.label)
                  .join(", ")}${result.skipped.length > 2 ? "…" : ""}`
              : "",
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error && err.message ? err.message : "No se pudo unir los documentos.",
          };
        }
      },
    });
  }

  return { openMerged };
}
