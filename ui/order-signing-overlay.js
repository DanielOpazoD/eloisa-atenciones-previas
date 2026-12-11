/**
 * Interactive draggable & corner-resizable signature/stamp overlay widget plus
 * clinician isolation scope resolver shared by `ui/order-signing-panel.js`,
 * `ui/lab-order-modal.js`, and `ui/imaging-order-modal.js`.
 * Zero explicit `any`.
 */
import { el } from "./dom.js";

/**
 * Resolves a clinician isolation scope (`nodeId:fnpId`) from either an injected resolver
 * or the active Eloísa session object. Returns `""` when no authenticated clinician is present.
 * @param {((session?: import("../lib/clinical/types.js").SanitizedSession | null) => string) | null | undefined} getClinicianScope
 * @param {import("../lib/clinical/types.js").SanitizedSession | null} [session]
 * @returns {string}
 */
export function resolveOrderClinicianScope(getClinicianScope, session = null) {
  if (typeof getClinicianScope === "function") {
    const resolved = String(getClinicianScope(session) || "").trim();
    if (resolved) return resolved;
  }
  const fnpId = Number(session?.fnpId) || 0;
  const nodeId = Number(session?.nodeId) || 0;
  return fnpId > 0 && nodeId > 0 ? `${nodeId}:${fnpId}` : "";
}

/**
 * Builds a live draggable & corner-resizable signature or stamp overlay node (used on both
 * the 3 official imaging canvases and the miniature lab `FIRMA:` line preview). Dragging or
 * resizing updates the DOM at 60fps without rebuilding siblings and commits + persists on release.
 * @param {{
 *   kind: "signature" | "stamp",
 *   dataUrl: string,
 *   box: { x: number, y: number, width: number },
 *   bounds: { minX: number, maxX: number, minY: number, maxY: number, minWidth?: number, maxWidth?: number },
 *   className: string,
 *   maxHeightStyle?: string,
 *   getContainerRect: () => { width: number, height: number },
 *   onCommit: (next: Partial<{ x: number, y: number, width: number }>) => void,
 * }} opts
 */
export function createDraggableSigningOverlay({
  kind,
  dataUrl,
  box,
  bounds,
  className,
  maxHeightStyle = "",
  getContainerRect,
  onCommit,
}) {
  const label = kind === "signature" ? "Firma del médico" : "Timbre profesional";
  const minWidth = Number.isFinite(bounds.minWidth) ? Number(bounds.minWidth) : 5;
  const maxWidth = Number.isFinite(bounds.maxWidth) ? Number(bounds.maxWidth) : 85;
  const img = el("img", {
    className: "order-signing-overlay-img",
    src: dataUrl,
    alt: label,
    draggable: "false",
  });
  if (maxHeightStyle) {
    img.style.maxHeight = maxHeightStyle;
  }

  /** @type {HTMLElement} */
  let node;
  const resizeHandle = el("span", {
    className: "order-signing-resize-handle",
    dataset: { signingResize: kind },
    title: `Arrastra para cambiar el tamaño de ${kind === "signature" ? "la firma" : "el timbre"}`,
    onClick: (/** @type {Event} */ e) => {
      e.stopPropagation();
    },
    onPointerdown: (/** @type {PointerEvent} */ e) => {
      if (typeof e.button === "number" && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = getContainerRect();
      const width = Math.max(1, Number(rect?.width) || 1);
      const startClientX = e.clientX;
      const startWidth = box.width;
      let currentWidth = startWidth;
      let resized = false;

      node.classList.add("is-resizing");
      const eventHost = typeof window !== "undefined" ? window : globalThis;

      /** @param {PointerEvent} ev */
      const handleResizeMove = (ev) => {
        const dxPct = ((ev.clientX - startClientX) / width) * 100;
        currentWidth = Math.round(
          Math.min(maxWidth, Math.max(minWidth, startWidth + dxPct * 2))
        );
        resized = true;
        node.style.width = `${currentWidth}%`;
      };

      const finishResize = () => {
        node.classList.remove("is-resizing");
        eventHost.removeEventListener?.("pointermove", handleResizeMove);
        eventHost.removeEventListener?.("pointerup", finishResize);
        eventHost.removeEventListener?.("pointercancel", finishResize);
        if (resized) onCommit({ width: currentWidth });
      };

      eventHost.addEventListener?.("pointermove", handleResizeMove);
      eventHost.addEventListener?.("pointerup", finishResize);
      eventHost.addEventListener?.("pointercancel", finishResize);
    },
  });

  node = el(
    "div",
    {
      className: `${className} is-${kind}`,
      dataset: { signingOverlay: kind },
      title: `${label} · Arrastra para mover o usa la esquina para cambiar tamaño`,
      onClick: (/** @type {Event} */ e) => {
        e.stopPropagation();
      },
      onPointerdown: (/** @type {PointerEvent} */ e) => {
        if (typeof e.button === "number" && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const rect = getContainerRect();
        const width = Math.max(1, Number(rect?.width) || 1);
        const height = Math.max(1, Number(rect?.height) || 1);
        const startClientX = e.clientX;
        const startClientY = e.clientY;
        const startX = box.x;
        const startY = box.y;
        let currentX = startX;
        let currentY = startY;
        let moved = false;

        node.classList.add("is-dragging");
        if (typeof node.setPointerCapture === "function" && e.pointerId != null) {
          try {
            node.setPointerCapture(e.pointerId);
          } catch {
            // Ignore synthetic events without active pointerId
          }
        }

        /** @param {PointerEvent} ev */
        const handleMove = (ev) => {
          const dxPct = ((ev.clientX - startClientX) / width) * 100;
          const dyPct = ((ev.clientY - startClientY) / height) * 100;
          currentX = Math.round(Math.min(bounds.maxX, Math.max(bounds.minX, startX + dxPct)) * 10) / 10;
          currentY = Math.round(Math.min(bounds.maxY, Math.max(bounds.minY, startY + dyPct)) * 10) / 10;
          moved = true;
          node.style.left = `${currentX}%`;
          node.style.top = `${currentY}%`;
        };

        const eventHost = typeof window !== "undefined" ? window : globalThis;
        const finish = () => {
          node.classList.remove("is-dragging");
          eventHost.removeEventListener?.("pointermove", handleMove);
          eventHost.removeEventListener?.("pointerup", finish);
          eventHost.removeEventListener?.("pointercancel", finish);
          if (moved) onCommit({ x: currentX, y: currentY });
        };

        eventHost.addEventListener?.("pointermove", handleMove);
        eventHost.addEventListener?.("pointerup", finish);
        eventHost.addEventListener?.("pointercancel", finish);
      },
    },
    [img, resizeHandle]
  );

  node.style.left = `${box.x}%`;
  node.style.top = `${box.y}%`;
  node.style.width = `${box.width}%`;
  return node;
}
