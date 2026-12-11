#!/usr/bin/env bash
# Reproducible production extension packager for eloisa-atenciones-previas.
# Outputs dist/eloisa-atenciones-previas-v<version>.zip containing strictly
# production runtime files (zero tests, docs, scripts, types, or dev configs)
# and verifies every manifest.json + HTML asset reference against the zip.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -e 'console.log(JSON.parse(require("fs").readFileSync("manifest.json", "utf8")).version)')"
OUT_DIR="dist"
OUT_ZIP="${OUT_DIR}/eloisa-atenciones-previas-v${VERSION}.zip"

mkdir -p "$OUT_DIR"
rm -f "$OUT_ZIP"

RUNTIME_PATHS=(
  manifest.json
  background.js
  content.js
  sidepanel.html
  sidepanel.js
  print.html
  forms
  icons
  inpage
  lib
  styles
  ui
  vendor
)

zip -qr "$OUT_ZIP" "${RUNTIME_PATHS[@]}" \
  -x '*.DS_Store' '*/.DS_Store' '*.map' '*.test.*'

# Verify every manifest & sidepanel/print HTML local reference is packaged inside the zip
node -e '
const fs = require("fs");
const { execFileSync } = require("child_process");
const zipPath = process.argv[1];
const listing = new Set(
  execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" })
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
);

const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
const required = new Set(["manifest.json"]);
if (manifest.background?.service_worker) required.add(manifest.background.service_worker);
if (manifest.side_panel?.default_path) required.add(manifest.side_panel.default_path);
for (const icon of Object.values(manifest.icons || {})) required.add(icon);
for (const icon of Object.values(manifest.action?.default_icon || {})) required.add(icon);
for (const cs of manifest.content_scripts || []) {
  for (const f of [...(cs.css || []), ...(cs.js || [])]) required.add(f);
}
for (const htmlFile of ["sidepanel.html", "print.html"]) {
  if (!fs.existsSync(htmlFile)) continue;
  required.add(htmlFile);
  const html = fs.readFileSync(htmlFile, "utf8");
  for (const m of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const ref = m[1];
    if (!ref || /^(?:https?:|data:|#|mailto:)/i.test(ref)) continue;
    required.add(ref.replace(/^\/+/, ""));
  }
}

const missing = [...required].filter((p) => !listing.has(p));
if (missing.length) {
  console.error("FAIL pack verification — missing assets in zip:", missing);
  process.exit(1);
}
for (const entry of listing) {
  if (/^(tests|docs|scripts|\.github|types)\//.test(entry)) {
    console.error("FAIL pack verification — non-production file leaked into zip:", entry);
    process.exit(1);
  }
}
console.log(`PASS pack: ${zipPath} (${listing.size} files verified against manifest & HTML)`);
' "$OUT_ZIP"
