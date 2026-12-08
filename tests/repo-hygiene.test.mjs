// Executable architectural, boundary, security, and maintainability invariants.
// Every rule enforced here replaces prose previously kept only in AGENTS.md / docs/*.md.
// 100% static/synthetic — zero network, zero PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listJs(relDir) {
  const full = path.join(ROOT, relDir);
  if (!fs.existsSync(full)) return [];
  return fs
    .readdirSync(full)
    .filter((f) => f.endsWith(".js"))
    .sort()
    .map((f) => `${relDir}/${f}`);
}

function readRel(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

/** Strips block and line comments so static AST-light checks do not false-positive on JSDoc prose. */
function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

const PRODUCTION_JS = [
  "background.js",
  "content.js",
  "sidepanel.js",
  ...listJs("inpage"),
  ...listJs("lib"),
  ...listJs("lib/ai"),
  ...listJs("lib/clinical"),
  ...listJs("ui"),
];

const CLASSIC_JS = [
  "background.js",
  "content.js",
  ...listJs("inpage"),
  ...listJs("lib"),
  ...listJs("lib/ai"),
];

const CLINICAL_DOMAIN_JS = listJs("lib/clinical");

test("zero build step & zero production npm runtime dependencies (ADR-001)", () => {
  // No bundler configs
  for (const forbidden of [
    "vite.config.js",
    "vite.config.ts",
    "vite.config.mjs",
    "webpack.config.js",
    "rollup.config.js",
    "esbuild.config.js",
    "tsconfig.build.json",
  ]) {
    assert.equal(
      fs.existsSync(path.join(ROOT, forbidden)),
      false,
      `Build/bundler config ${forbidden} is prohibited (zero build step)`
    );
  }
  const rootPkg = path.join(ROOT, "package.json");
  if (fs.existsSync(rootPkg)) {
    const parsed = JSON.parse(fs.readFileSync(rootPkg, "utf8"));
    assert.deepEqual(parsed.dependencies || {}, {}, "Zero runtime npm dependencies allowed in production");
  }
});

test("classic IIFE vs native ESM boundary: MV3 classic scripts never use static ES import/export (ADR-002)", () => {
  const staticEsmRe = /^\s*(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?["']|export\s+(?:default|const|let|var|function|class|async|\{|\*))/m;
  for (const rel of CLASSIC_JS) {
    const code = stripJsComments(readRel(rel));
    assert.equal(
      staticEsmRe.test(code),
      false,
      `${rel} runs as classic IIFE/importScripts under MV3 and must not contain ES import/export syntax`
    );
  }
});

test("pure clinical domain boundary: lib/clinical/*.js never accesses DOM, fetch(), or ui/ modules", () => {
  for (const rel of CLINICAL_DOMAIN_JS) {
    const code = stripJsComments(readRel(rel));
    assert.equal(
      /\.\.\/ui\//.test(code),
      false,
      `${rel} must remain pure domain logic and never import from ui/`
    );
    assert.equal(
      /\bfetch\s*\(/.test(code),
      false,
      `${rel} must remain pure domain logic with zero direct fetch() calls`
    );
    assert.equal(
      /\b(?:document|window)\.[A-Za-z_$]/.test(code),
      false,
      `${rel} must remain DOM-free (no document.* or window.* access)`
    );
  }
});

test("single shared MutationObserver in inpage/dom.js and single VAULT_DB_NAME source in lib/rayen-contracts.js", () => {
  for (const rel of PRODUCTION_JS) {
    if (rel === "inpage/dom.js") continue;
    const code = stripJsComments(readRel(rel));
    assert.equal(
      /\bnew\s+MutationObserver\s*\(/.test(code),
      false,
      `${rel} must coalesce onto inpage/dom.js's single shared MutationObserver instead of instantiating its own`
    );
  }

  for (const rel of PRODUCTION_JS) {
    if (rel === "lib/rayen-contracts.js") continue;
    const raw = readRel(rel);
    assert.equal(
      raw.includes("eloisa_ap_vault_v1"),
      false,
      `${rel} must import VAULT_DB_NAME from lib/rayen-contracts.js instead of duplicating the literal`
    );
  }
});

test("zero TypeScript suppression directives in production and test scripts", () => {
  const allChecked = [
    ...PRODUCTION_JS,
    ...fs
      .readdirSync(path.join(ROOT, "tests"))
      .filter((f) => f.endsWith(".mjs") && f !== "repo-hygiene.test.mjs")
      .map((f) => `tests/${f}`),
  ];
  const suppressionRe = /(?:\/\/|\/\*)\s*@ts-(?:ignore|expect-error|nocheck)\b/;
  for (const rel of allChecked) {
    assert.equal(
      suppressionRe.test(readRel(rel)),
      false,
      `${rel} must not use TypeScript suppression directives; fix JSDoc types instead`
    );
  }
});

test("static secret-leak guard across all tracked non-vendor source, test, and doc files", () => {
  const prodSecretPatterns = [
    { name: "Anthropic API key", re: /\bsk-ant-[0-9A-Za-z_-]{16,}\b/ },
    { name: "OpenAI API key", re: /\bsk-(?:proj|live)-[0-9A-Za-z_-]{16,}\b/ },
    { name: "Google/Firebase API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: "GitHub PAT", re: /\b(?:ghp_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{20,})\b/ },
    { name: "PEM private key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  ];
  const testSecretPatterns = [
    { name: "Real Anthropic API key", re: /\bsk-ant-api0\d-[0-9A-Za-z_-]{30,}\b/ },
    { name: "Google/Firebase API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: "GitHub PAT", re: /\b(?:ghp_[0-9A-Za-z]{36}|github_pat_[0-9A-Za-z_]{20,})\b/ },
    { name: "PEM private key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  ];

  const prodAndDocFiles = [
    "manifest.json",
    "sidepanel.html",
    "print.html",
    ...PRODUCTION_JS,
    ...fs
      .readdirSync(path.join(ROOT, "styles"))
      .filter((f) => f.endsWith(".css"))
      .map((f) => `styles/${f}`),
  ];
  for (const md of ["AGENTS.md", "README.md"]) {
    if (fs.existsSync(path.join(ROOT, md))) prodAndDocFiles.push(md);
  }
  if (fs.existsSync(path.join(ROOT, "docs"))) {
    for (const f of fs.readdirSync(path.join(ROOT, "docs")).filter((n) => n.endsWith(".md"))) {
      prodAndDocFiles.push(`docs/${f}`);
    }
  }
  const testFiles = fs
    .readdirSync(path.join(ROOT, "tests"))
    .filter((f) => f.endsWith(".mjs") && f !== "repo-hygiene.test.mjs")
    .map((f) => `tests/${f}`);

  for (const rel of prodAndDocFiles) {
    const content = readRel(rel);
    for (const { name, re } of prodSecretPatterns) {
      assert.equal(re.test(content), false, `${rel} appears to contain a hardcoded ${name}`);
    }
  }
  for (const rel of testFiles) {
    const content = readRel(rel);
    for (const { name, re } of testSecretPatterns) {
      assert.equal(re.test(content), false, `${rel} appears to contain a real ${name}`);
    }
  }
});

test("module line-budget ratchet: no new production module > 850 lines and legacy modules cannot grow", () => {
  const DEFAULT_MAX_LINES = 850;
  /** Ratcheted high-water marks for existing modules currently over 850 lines (reduce over time, never increase). */
  const LEGACY_CAPS = Object.freeze({
    "ui/store.js": 1070,
    "inpage/rayen-action-handlers.js": 1065,
    "content.js": 1040,
    "sidepanel.js": 990,
    "ui/order-signing-panel.js": 930,
    "ui/lab-order-modal.js": 925,
    "ui/document-sheet-view.js": 900,
  });

  for (const rel of PRODUCTION_JS) {
    const lines = readRel(rel).split("\n").length;
    const cap = Object.hasOwn(LEGACY_CAPS, rel) ? LEGACY_CAPS[rel] : DEFAULT_MAX_LINES;
    assert.ok(
      lines <= cap,
      `${rel} has ${lines} lines (budget <= ${cap}). Extract pure domain logic or a cohesive subview into a sibling module instead of growing a monolith.`
    );
  }
});

test("static anti-PHI guard: no tracked HAR/clinical capture artifacts and no non-synthetic valid Chilean RUTs", () => {
  const trackedFiles = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  // 1. Block accidental clinical captures / exports / stray PDFs & screenshots
  for (const rel of trackedFiles) {
    const lower = rel.toLowerCase();
    assert.equal(
      /\.(har|eml|csv|xlsx|docx|zip)$/.test(lower),
      false,
      `Tracked file ${rel} has a forbidden clinical capture/export extension`
    );
    if (lower.endsWith(".pdf")) {
      assert.ok(
        lower.startsWith("forms/"),
        `Tracked PDF ${rel} is outside forms/ (only blank official HHR templates belong in git)`
      );
    }
    if (/\.(png|jpe?g|webp|gif)$/.test(lower)) {
      assert.ok(
        lower.startsWith("icons/") || lower.startsWith("forms/"),
        `Tracked image ${rel} is outside icons/ or forms/ (never commit clinical screenshots)`
      );
    }
  }

  // 2. Block real Chilean RUTs (valid Modulo-11 check digit) outside a tiny explicit synthetic allowlist
  /** @param {string} body */
  const mod11Dv = (body) => {
    let sum = 0;
    let mult = 2;
    for (let i = body.length - 1; i >= 0; i--) {
      sum += Number(body[i]) * mult;
      mult = mult === 7 ? 2 : mult + 1;
    }
    const rem = 11 - (sum % 11);
    return rem === 11 ? "0" : rem === 10 ? "K" : String(rem);
  };

  const ALLOWED_SYNTHETIC_VALID_RUTS = new Set([
    "11111111-1",
    "12345678-5",
    "22222222-2",
    "99999999-9",
    "10000004-0",
    "10000013-K",
  ]);
  const rutRe = /(?<![0-9A-Za-z])(\d{1,2}\.?\d{3}\.?\d{3})-([0-9Kk])(?![0-9A-Za-z])/g;

  const textFiles = trackedFiles.filter(
    (rel) =>
      !rel.startsWith("vendor/") &&
      rel !== "tests/repo-hygiene.test.mjs" &&
      /\.(?:js|mjs|json|html|css|md|ts|d\.ts)$/.test(rel)
  );

  for (const rel of textFiles) {
    const content = readRel(rel);
    for (const match of content.matchAll(rutRe)) {
      const body = match[1].replace(/\./g, "");
      const dv = match[2].toUpperCase();
      if (body.length < 7 || body.length > 8) continue;
      if (mod11Dv(body) !== dv) continue;
      const canonical = `${body}-${dv}`;
      assert.ok(
        ALLOWED_SYNTHETIC_VALID_RUTS.has(canonical),
        `${rel} contains a mathematically valid Chilean RUT (${body.slice(0, 2)}******-${dv}) not in the synthetic allowlist. Use 12345678-5 or 11111111-1 instead.`
      );
    }
  }
});

test("global explicit-any ratchet: zero explicit `any` in clean/new files and global total <= 886", () => {
  // Replaces per-file magic numbers with two low-maintenance invariants:
  // 1) Any clean or newly created production JS file MUST stay at 0 explicit `any`.
  // 2) Total explicit `any` across legacy files can only ratchet downward (<= 886).
  const GLOBAL_EXPLICIT_ANY_CAP = 886;
  const LEGACY_ANY_FILES = new Set([
    "background.js", "content.js", "sidepanel.js",
    "inpage/diagnosis-copier.js", "inpage/dom.js", "inpage/encounter-quick-nav.js",
    "inpage/rayen-action-handlers.js", "inpage/rayen-dom-reader.js", "inpage/rayen-write-handlers.js",
    "inpage/recipe-copier-view.js", "inpage/recipe-copier.js", "inpage/recipe-form-driver.js",
    "lib/firebase.js", "lib/lru.js", "lib/mmrad-parser.js", "lib/mmrad.js",
    "lib/rayen-catalogs.js", "lib/rayen-contracts.js", "lib/syslab.js", "lib/ai/providers.js",
    "lib/clinical/ai-context.js", "lib/clinical/ai-sources.js", "lib/clinical/document-generator.js",
    "lib/clinical/lab-trends.js", "lib/clinical/mmrad.js", "lib/clinical/order-signing.js",
    "lib/clinical/orders-common.js", "lib/clinical/orders-imaging.js", "lib/clinical/orders-lab.js",
    "lib/clinical/patient-profile.js", "lib/clinical/patient-summary.js", "lib/clinical/pdf-merge.js",
    "lib/clinical/pdf-text.js", "lib/clinical/preconsult.js", "lib/clinical/queries.js",
    "lib/clinical/record-export.js", "lib/clinical/record-updates.js", "lib/clinical/referral-report.js",
    "lib/clinical/scheduled.js", "lib/clinical/snippets.js", "lib/clinical/syslab-clinical.js",
    "lib/clinical/syslab-format.js",
    "ui/account-crypto.js", "ui/account-modal.js", "ui/account-session.js",
    "ui/account-sync-items.js", "ui/account-sync.js", "ui/account.js",
    "ui/ai-assistant-modal.js", "ui/ai-assistant-view.js", "ui/ai-config-panel.js",
    "ui/ai-config-store.js", "ui/ai-key-vault.js", "ui/ai-source-picker.js",
    "ui/anamnesis-editor-modal.js", "ui/bridge.js", "ui/clinical-sources.js",
    "ui/command-palette.js", "ui/data-loader.js", "ui/detail-docs-bar.js",
    "ui/detail-header.js", "ui/doc-menus.js", "ui/document-generator.js",
    "ui/document-sheet-view.js", "ui/document-signing-assets.js", "ui/dom.js",
    "ui/encrypted-vault.js", "ui/exalab-modal.js", "ui/export-actions.js",
    "ui/follow-patient.js", "ui/header-bar.js", "ui/health-status.js",
    "ui/hydrator.js", "ui/icons.js", "ui/imaging-order-modal.js",
    "ui/lab-order-modal.js", "ui/lab-trends-view.js", "ui/list-row.js",
    "ui/mmrad-modal.js", "ui/mmrad-results-view.js", "ui/modal-registry.js",
    "ui/order-patient-card.js", "ui/order-signing-panel.js", "ui/patient-extras.js",
    "ui/patient-history-fetch.js", "ui/patient-summary-modal.js", "ui/pdf-bundle.js",
    "ui/pdf-viewer.js", "ui/preconsult-card.js", "ui/preconsult-drafts.js",
    "ui/preconsult-generator.js", "ui/preconsult-modal.js", "ui/preferences.js",
    "ui/print-document.js", "ui/record-export-modal.js", "ui/referral-report.js",
    "ui/rx-text-modal.js", "ui/search-bar.js", "ui/section-print.js",
    "ui/session-cache.js", "ui/session-controller.js", "ui/shortcuts.js",
    "ui/snippet-picker.js", "ui/store.js", "ui/syslab-config-store.js",
    "ui/syslab-data-controller.js", "ui/syslab-modal.js", "ui/syslab-panels-view.js",
    "ui/syslab-pdf-menu.js", "ui/timeline-view.js", "ui/topbar-menu.js",
    "ui/upcoming-agenda.js",
  ]);
  const explicitAnyRe = /@(?:param|type|returns?)\s*\{[^}]*\bany\b[^}]*\}/g;

  let total = 0;
  for (const rel of PRODUCTION_JS) {
    const count = (readRel(rel).match(explicitAnyRe) || []).length;
    total += count;
    if (!LEGACY_ANY_FILES.has(rel)) {
      assert.equal(
        count,
        0,
        `${rel} has ${count} explicit \`any\` JSDoc annotations (clean/new files must stay at 0). Use \`unknown\` + narrowing or typedefs in lib/clinical/types.js.`
      );
    }
  }
  assert.ok(
    total <= GLOBAL_EXPLICIT_ANY_CAP,
    `Global explicit \`any\` count is ${total} (ratchet cap <= ${GLOBAL_EXPLICIT_ANY_CAP}). Reduce legacy \`any\` instead of adding new ones.`
  );
});
