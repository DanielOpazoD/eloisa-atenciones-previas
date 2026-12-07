/**
 * Shared binary & safe filename utilities for Side Panel PDF viewers and external modals.
 */

/**
 * Decodes a base64 string into a `Uint8Array`.
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToUint8Array(base64) {
  const binary = atob(String(base64 || ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Normalizes an arbitrary clinical title into an ASCII-safe downloadable filename stem.
 * @param {string} raw
 * @param {string} [fallback]
 * @returns {string}
 */
export function sanitizeDownloadFileName(raw, fallback = "documento") {
  return String(raw || fallback)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

/**
 * How a clinical attachment can be shown inside the panel, judged by its file name
 * (the viewer refines this with magic bytes whenever the bytes are readable).
 * @param {unknown} fileName
 * @returns {"pdf" | "image" | "other"}
 */
export function classifyPreviewMedia(fileName) {
  const name = String(fileName || "").trim().toLowerCase();
  if (/\.pdf$/.test(name)) return "pdf";
  if (/\.(?:jpe?g|png|gif|webp|bmp)$/.test(name)) return "image";
  return "other";
}
