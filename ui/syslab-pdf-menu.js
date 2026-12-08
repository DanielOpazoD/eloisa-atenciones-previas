/**
 * SYSLAB "official PDFs joined into one" printer menu:
 * - Pure order selection per menu option (selected, visible, last 30 days, abnormal).
 * - Toolbar trigger + menu view for `ui/syslab-results-view.js`.
 * - Official order PDF fetch shared by the single-order button and the joined bundle.
 */
import { el, svgIcon, createStandaloneDropdownMenu } from "./dom.js";
import { base64ToUint8Array, sanitizeDownloadFileName } from "./binary.js";
import { PDF_BUNDLE_MAX_DOCS } from "./pdf-bundle.js";
import { orderKey, formatSyslabOrigin, prepareOrderFindings } from "../lib/clinical/syslab.js";
import Contracts from "../lib/clinical/contracts.js";

const { ERROR_CODES } = Contracts;

export const SYSLAB_PDF_BUNDLE_MAX = PDF_BUNDLE_MAX_DOCS;
const RECENT_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {"selected" | "visible" | "recent" | "abnormal"} SyslabPdfBundleMode
 * @typedef {{
 *   date?: string,
 *   origin?: string,
 *   link?: string,
 *   orderNumber?: string,
 *   folio?: string,
 * }} SyslabOrderLike
 * @typedef {{ findings?: unknown[] } | null | undefined} SyslabOrderDetailLike
 * @typedef {{
 *   ok?: boolean,
 *   base64?: string,
 *   fileName?: string,
 *   code?: string,
 *   error?: string,
 * } | null | undefined} SyslabPdfResponse
 */

/**
 * @param {unknown} order
 * @returns {number} local-midnight timestamp, or NaN when the order has no parseable date
 */
export function parseSyslabOrderDate(order) {
  const o = /** @type {SyslabOrderLike | null | undefined} */ (order);
  const m = String(o?.date || "").trim().match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})$/);
  if (!m) return NaN;
  const ts = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
  return Number.isFinite(ts) ? ts : NaN;
}

/**
 * Same "Alterados" rule the results table uses: a visible finding outside its range.
 * @param {SyslabOrderDetailLike} detail
 */
export function orderHasAbnormalFindings(detail) {
  return prepareOrderFindings(detail?.findings || []).some(
    (f) => !f.suppressed && (f.status === "high" || f.status === "low")
  );
}

/**
 * @template {SyslabOrderLike} T
 * @param {SyslabPdfBundleMode} mode
 * @param {{
 *   orders: T[],
 *   visibleOrders?: T[],
 *   selectedKeys?: Set<string>,
 *   getDetail?: (order: T) => SyslabOrderDetailLike,
 *   now?: number,
 *   max?: number,
 * }} ctx
 * @returns {{ orders: T[], total: number, truncated: number }}
 */
export function pickSyslabOrdersForPdf(mode, ctx) {
  const {
    orders,
    visibleOrders = orders,
    selectedKeys = new Set(),
    getDetail = () => null,
    now = Date.now(),
    max = SYSLAB_PDF_BUNDLE_MAX,
  } = ctx;
  /** @param {T[] | null | undefined} list */
  const printable = (list) => (Array.isArray(list) ? list : []).filter((o) => Boolean(o && o.link));

  /** @type {T[]} */
  let picked = [];
  if (mode === "selected") {
    picked = printable(orders).filter((o) => selectedKeys.has(orderKey(o)));
  } else if (mode === "visible") {
    picked = printable(visibleOrders);
  } else if (mode === "recent") {
    const since = now - RECENT_WINDOW_DAYS * DAY_MS;
    picked = printable(orders).filter((o) => parseSyslabOrderDate(o) >= since);
  } else if (mode === "abnormal") {
    picked = printable(visibleOrders).filter((o) => orderHasAbnormalFindings(getDetail(o)));
  }
  return {
    orders: picked.slice(0, max),
    total: picked.length,
    truncated: Math.max(0, picked.length - max),
  };
}

/**
 * `05/10/2026 · Poli` style label for index rows and viewer titles.
 * @param {unknown} order
 */
export function describeSyslabOrder(order) {
  const o = /** @type {SyslabOrderLike | null | undefined} */ (order);
  return (
    [o?.date, formatSyslabOrigin(o?.origin), "SYSLAB"].filter(Boolean).join(" · ") ||
    "Laboratorio SYSLAB"
  );
}

/**
 * Fetches one official order PDF through the configured bridge.
 * Throws an `Error` whose `code` carries the bridge error code (e.g. auth) so the
 * caller can reopen the token drawer; never returns partial bytes.
 * @param {{
 *   fetchPdf: (payload: { baseUrl: string, token: string, link: string, fileName: string }) => Promise<SyslabPdfResponse>,
 *   baseUrl: string,
 *   token: string,
 *   order: SyslabOrderLike,
 * }} opts
 * @returns {Promise<{ bytes: Uint8Array, fileName: string }>}
 */
export async function fetchSyslabOrderPdf({ fetchPdf, baseUrl, token, order }) {
  const label = [order.date, order.origin || "SYSLAB"].filter(Boolean).join("_");
  const fileName = `${sanitizeDownloadFileName(`syslab_${label}`, "laboratorio_syslab")}.pdf`;
  const res = await fetchPdf({ baseUrl, token, link: order.link || "", fileName });
  if (!res || !res.ok || !res.base64) {
    const error = /** @type {Error & { code?: string }} */ (
      new Error((res && res.error) || "No se pudo descargar el PDF de SYSLAB")
    );
    error.code = res?.code || "";
    throw error;
  }
  return { bytes: base64ToUint8Array(res.base64), fileName: res.fileName || fileName };
}

/** @param {unknown} err */
export function isSyslabAuthError(err) {
  return Boolean(
    err && typeof err === "object" && "code" in err && /** @type {{ code?: unknown }} */ (err).code === ERROR_CODES.SYSLAB_AUTH_ERROR
  );
}

/**
 * Builds the `openMerged` request (see `ui/pdf-bundle.js`) for one menu option.
 * "abnormal" first reads the results of the visible orders (cached per order by the
 * modal) so only orders with out-of-range values are joined.
 * @template {SyslabOrderLike} T
 * @param {{
 *   mode: SyslabPdfBundleMode,
 *   orders: T[],
 *   visibleOrders: T[],
 *   selectedKeys: Set<string>,
 *   patientName?: string,
 *   getDetail: (order: T) => SyslabOrderDetailLike,
 *   ensureDetails: (links: string[]) => Promise<{ ok: boolean, error?: string }>,
 *   fetchOrderBytes: (order: T) => Promise<Uint8Array>,
 * }} ctx
 */
export function buildSyslabPdfBundleRequest({
  mode,
  orders,
  visibleOrders,
  selectedKeys,
  patientName = "",
  getDetail,
  ensureDetails,
  fetchOrderBytes,
}) {
  const slug = sanitizeDownloadFileName(`syslab_${patientName || "paciente"}_unido`, "laboratorio_syslab");
  return {
    title: ["Laboratorio SYSLAB", patientName].filter(Boolean).join(" · "),
    fileName: `${slug}.pdf`,
    loadingMessage: "Preparando los PDF oficiales de SYSLAB…",
    emptyMessage:
      mode === "abnormal"
        ? "Ninguna orden visible tiene valores alterados."
        : "No hay órdenes con PDF oficial para unir.",
    /** @param {{ setProgress: (msg: string) => void }} progressCtx */
    items: async ({ setProgress }) => {
      if (mode === "abnormal") {
        const candidates = visibleOrders.filter((o) => Boolean(o && o.link)).slice(0, SYSLAB_PDF_BUNDLE_MAX);
        setProgress(`Leyendo resultados de ${candidates.length} órdenes…`);
        const outcome = await ensureDetails(candidates.map((o) => String(o.link)));
        if (!outcome || !outcome.ok) {
          throw new Error(outcome?.error || "No se pudieron leer los resultados de laboratorio.");
        }
      }
      const picked = pickSyslabOrdersForPdf(mode, { orders, visibleOrders, selectedKeys, getDetail });
      return picked.orders.map((order) => ({
        label: describeSyslabOrder(order),
        load: () => fetchOrderBytes(order),
      }));
    },
  };
}

/**
 * Printer trigger + menu for the results toolbar.
 * @param {{ orders: SyslabOrderLike[], selectedKeys: Set<string> }} view
 * @param {SyslabOrderLike[]} visibleOrders
 * @param {{ onOpenPdfBundle: (mode: SyslabPdfBundleMode) => void }} actions
 */
export function buildSyslabPdfMenu(view, visibleOrders, actions) {
  const ctx = { orders: view.orders, visibleOrders, selectedKeys: view.selectedKeys };
  const selected = pickSyslabOrdersForPdf("selected", ctx).total;
  const visible = pickSyslabOrdersForPdf("visible", ctx).total;
  const recent = pickSyslabOrdersForPdf("recent", ctx).total;
  if (!visible && !selected && !recent) return null;

  /**
   * @param {SyslabPdfBundleMode} mode
   * @param {string} label
   * @param {number} count
   * @param {string} [hint]
   */
  const item = (mode, label, count, hint = "") => ({
    className: "print-menu-item doc-group-menu-item",
    disabled: count === 0,
    dataset: { syslabPdfBundle: mode },
    children: [
      svgIcon("printer", 12),
      el("span", { className: "doc-group-menu-copy" }, [
        el("span", { className: "doc-group-menu-main", text: label }),
        hint && el("span", { className: "doc-group-menu-sub", text: hint }),
      ]),
    ],
    onSelect: () => actions.onOpenPdfBundle(mode),
  });
  /** @param {number} count */
  const capHint = (count) =>
    count > SYSLAB_PDF_BUNDLE_MAX ? `Se unen las ${SYSLAB_PDF_BUNDLE_MAX} más recientes` : "";

  return createStandaloneDropdownMenu({
    wrapClass: "print-menu-wrap syslab-pdf-menu-wrap",
    triggerClass: "chip-btn print-menu-trigger syslab-pdf-menu-trigger",
    menuClass: "print-menu doc-group-menu syslab-pdf-menu",
    triggerTitle: "Unir los PDF oficiales de varias órdenes en un solo documento",
    triggerAriaLabel: "Unir PDF oficiales de SYSLAB",
    menuAriaLabel: "Unir PDF oficiales de SYSLAB",
    triggerChildren: [
      svgIcon("printer", 11),
      el("span", { text: "PDF unido" }),
      el("span", { className: "print-caret", text: "▾" }),
    ],
    items: [
      item("selected", `Órdenes seleccionadas (${selected})`, selected, selected ? "" : "Marca órdenes en la lista"),
      item("visible", `Órdenes visibles (${visible})`, visible, capHint(visible)),
      item("recent", `Últimos ${RECENT_WINDOW_DAYS} días (${recent})`, recent, capHint(recent)),
      item("abnormal", "Solo con valores alterados", visible, "Lee los resultados de las órdenes visibles"),
    ],
  });
}
