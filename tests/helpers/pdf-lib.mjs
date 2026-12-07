/**
 * Loads the vendored pdf-lib bundle (`vendor/pdf-lib.min.js`) inside a VM sandbox
 * so PDF tests exercise the exact library the extension ships, with zero npm deps.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** @type {any} */
let cached = null;

export function loadBundledPdfLib() {
  if (cached) return cached;
  const code = fs.readFileSync(path.join(ROOT_DIR, "vendor/pdf-lib.min.js"), "utf8");
  /** @type {any} */
  const sandbox = {
    self: {},
    window: {},
    console,
    setTimeout,
    clearTimeout,
    Uint8Array,
    ArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  sandbox.window = sandbox;
  vm.runInNewContext(code, sandbox);
  cached = sandbox.PDFLib;
  return cached;
}

/**
 * Builds a synthetic N-page PDF whose pages carry a visible marker, for merge tests.
 * @param {any} PDFLib
 * @param {{ pages?: number, marker?: string }} [opts]
 * @returns {Promise<Uint8Array>}
 */
export async function makeSyntheticPdf(PDFLib, { pages = 1, marker = "Documento sintetico" } = {}) {
  const doc = await PDFLib.PDFDocument.create();
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage();
    page.setSize(595.28, 841.89);
    page.drawText(`${marker} ${i + 1}`, { x: 48, y: 780, size: 12, font });
  }
  return doc.save();
}

/** Smallest valid 1×1 PNG, for image-part merge tests. */
export const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64"
  )
);
