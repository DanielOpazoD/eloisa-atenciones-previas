/**
 * Signing image placement/drag renderer and prefill-snippet helper extracted
 * from `ui/document-sheet-view.js`. Strictly XSS-safe (`el()` only), zero explicit `any`.
 */
import { el } from "./dom.js";
import { computePlacedImageBox } from "../lib/clinical/document-generator.js";

/**
 * @typedef {{ x: number, y: number, scale: number }} DocumentImagePlacement
 * @typedef {{
 *   cleanPreview: boolean,
 *   placement: { signature: DocumentImagePlacement, stamp: DocumentImagePlacement },
 *   userTouched: { placement?: boolean },
 * }} DocumentSigningDraftLike
 */

/**
 * Creates the draggable signature/stamp image renderer for the document sheet footer.
 * @param {{
 *   paperSigningBox: HTMLElement,
 *   paperSigningHint: HTMLElement,
 *   getDraft: () => DocumentSigningDraftLike,
 *   currentImage: (kind: "signature" | "stamp") => { dataUrl: string } | null | undefined,
 *   onPlacementChanged: (kind: "signature" | "stamp") => void,
 *   onPlacementCommitted: () => void,
 * }} deps
 */
export function createDocumentSheetSigning({
  paperSigningBox,
  paperSigningHint,
  getDraft,
  currentImage,
  onPlacementChanged,
  onPlacementCommitted,
}) {
  /** @param {HTMLElement} img @param {"signature" | "stamp"} kind */
  function applySigningImgStyle(img, kind) {
    const current = getDraft();
    const { width, left, top } = computePlacedImageBox(current.placement[kind], kind);
    img.style.inlineSize = width + "%";
    img.style.insetInlineStart = left + "%";
    img.style.insetBlockStart = top + "%";
  }

  /** @param {"signature" | "stamp"} kind @param {PointerEvent} event */
  function startImageDrag(kind, event) {
    const current = getDraft();
    if (current.cleanPreview || event.button !== 0) return;
    const img = /** @type {HTMLElement} */ (event.currentTarget);
    const rect = paperSigningBox.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    event.preventDefault();
    img.setPointerCapture(event.pointerId);
    img.classList.add("is-dragging");

    const startX = event.clientX;
    const startY = event.clientY;
    const initial = { ...current.placement[kind] };

    /** @param {PointerEvent} moveEvent */
    const onMove = (moveEvent) => {
      const boxState = computePlacedImageBox(initial, kind);
      const availX = (rect.width * (100 - boxState.width)) / 100;
      const availY = rect.height * 0.35;
      const nextX =
        availX > 1
          ? Math.round(Math.min(100, Math.max(0, initial.x + ((moveEvent.clientX - startX) / availX) * 100)))
          : initial.x;
      const nextY =
        availY > 1
          ? Math.round(Math.min(100, Math.max(0, initial.y + ((moveEvent.clientY - startY) / availY) * 100)))
          : initial.y;
      current.placement[kind].x = nextX;
      current.placement[kind].y = nextY;
      current.userTouched.placement = true;
      applySigningImgStyle(img, kind);
      onPlacementChanged(kind);
    };

    const onFinish = () => {
      img.classList.remove("is-dragging");
      img.removeEventListener("pointermove", onMove);
      img.removeEventListener("pointerup", onFinish);
      img.removeEventListener("pointercancel", onFinish);
      if (img.hasPointerCapture?.(event.pointerId)) {
        try {
          img.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore if capture was already released
        }
      }
      onPlacementCommitted();
    };

    img.addEventListener("pointermove", onMove);
    img.addEventListener("pointerup", onFinish);
    img.addEventListener("pointercancel", onFinish);
  }

  function renderSigningImages() {
    const current = getDraft();
    /** @type {HTMLImageElement[]} */
    const nodes = [];
    const stamp = currentImage("stamp");
    const signature = currentImage("signature");
    /** @type {Array<["signature" | "stamp", { dataUrl: string } | null | undefined, string]>} */
    const items = [
      ["stamp", stamp, "Timbre"],
      ["signature", signature, "Firma"],
    ];

    for (const [kind, asset, alt] of items) {
      if (!asset) continue;
      const img = /** @type {HTMLImageElement} */ (
        el("img", {
          className: `paper-signing-img is-${kind}`,
          alt,
          src: asset.dataUrl,
          draggable: "false",
          title: current.cleanPreview ? alt : `${alt} (arrastra para mover)`,
          onPointerDown: (/** @type {PointerEvent} */ event) => startImageDrag(kind, event),
        })
      );
      applySigningImgStyle(img, kind);
      nodes.push(img);
    }

    const hasImages = nodes.length > 0;
    paperSigningBox.classList.toggle("has-images", hasImages);
    paperSigningHint.hidden = current.cleanPreview || !hasImages;
    paperSigningBox.replaceChildren(...nodes);
  }

  return { applySigningImgStyle, renderSigningImages };
}

/**
 * Resolves the best target section in a document draft for inserting a clinical prefill snippet.
 * @param {Array<{ id: string, key?: string, label?: string, value: string }>} sections
 * @param {{ preferredSectionKeys?: string[] }} snippet
 * @param {string | null | undefined} activeSectionId
 */
export function resolvePrefillTargetSection(sections, snippet, activeSectionId) {
  for (const prefKey of snippet.preferredSectionKeys || []) {
    const found = sections.find((sec) => sec.key === prefKey);
    if (found) return found;
  }
  if (activeSectionId) {
    const active = sections.find((sec) => sec.id === activeSectionId);
    if (active) return active;
  }
  return sections.length > 0 ? sections[0] : null;
}
