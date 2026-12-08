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
    "ui/store.js": 1220,
    "lib/clinical/deidentify.js": 1065,
    "inpage/rayen-action-handlers.js": 1065,
    "content.js": 1040,
    "ui/detail-view.js": 1015,
    "sidepanel.js": 990,
    "ui/order-signing-panel.js": 930,
    "ui/lab-order-modal.js": 925,
    "lib/clinical/normalizer.js": 910,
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

test("global explicit-any ratchet across all production JS: zero new explicit `any` annotations (use `unknown` + narrowing or typedefs)", () => {
  // Expanded from lib/clinical/ to 100% of production JS after blinded ablation showed 15/18 replicates bypassed noImplicitAny with explicit `any`.
  const LEGACY_ANY_CAPS = Object.freeze({
    "background.js": 16,
    "content.js": 27,
    "sidepanel.js": 1,
    "inpage/diagnosis-copier.js": 2,
    "inpage/dom.js": 48,
    "inpage/encounter-quick-nav.js": 1,
    "inpage/rayen-action-handlers.js": 22,
    "inpage/rayen-dom-reader.js": 4,
    "inpage/rayen-write-handlers.js": 5,
    "inpage/recipe-copier-view.js": 8,
    "inpage/recipe-copier.js": 1,
    "inpage/recipe-form-driver.js": 3,
    "lib/firebase.js": 29,
    "lib/lru.js": 8,
    "lib/mmrad-parser.js": 9,
    "lib/mmrad.js": 13,
    "lib/rayen-catalogs.js": 25,
    "lib/rayen-contracts.js": 17,
    "lib/syslab.js": 27,
    "lib/ai/providers.js": 9,
    "lib/clinical/ai-context.js": 4,
    "lib/clinical/ai-sources.js": 3,
    "lib/clinical/deidentify.js": 3,
    "lib/clinical/document-generator.js": 8,
    "lib/clinical/formatters.js": 23,
    "lib/clinical/lab-trends.js": 14,
    "lib/clinical/mmrad.js": 8,
    "lib/clinical/normalizer.js": 32,
    "lib/clinical/order-signing.js": 14,
    "lib/clinical/orders-common.js": 7,
    "lib/clinical/orders-imaging.js": 13,
    "lib/clinical/orders-lab.js": 8,
    "lib/clinical/patient-profile.js": 10,
    "lib/clinical/patient-summary.js": 5,
    "lib/clinical/pdf-merge.js": 5,
    "lib/clinical/pdf-text.js": 6,
    "lib/clinical/preconsult.js": 12,
    "lib/clinical/prescriptions.js": 20,
    "lib/clinical/queries.js": 7,
    "lib/clinical/record-export.js": 23,
    "lib/clinical/record-updates.js": 4,
    "lib/clinical/referral-report.js": 10,
    "lib/clinical/scheduled.js": 16,
    "lib/clinical/snippets.js": 6,
    "lib/clinical/syslab-clinical.js": 20,
    "lib/clinical/syslab-format.js": 20,
    "ui/account-crypto.js": 3,
    "ui/account-modal.js": 5,
    "ui/account-session.js": 6,
    "ui/account-sync-items.js": 2,
    "ui/account-sync.js": 4,
    "ui/account.js": 6,
    "ui/ai-assistant-modal.js": 6,
    "ui/ai-assistant-view.js": 9,
    "ui/ai-config-panel.js": 8,
    "ui/ai-config-store.js": 4,
    "ui/ai-key-vault.js": 3,
    "ui/ai-source-picker.js": 5,
    "ui/anamnesis-editor-modal.js": 8,
    "ui/bridge.js": 1,
    "ui/clinical-sources.js": 13,
    "ui/command-palette.js": 1,
    "ui/data-loader.js": 7,
    "ui/detail-docs-bar.js": 3,
    "ui/detail-header.js": 2,
    "ui/detail-view.js": 6,
    "ui/doc-menus.js": 16,
    "ui/document-generator.js": 3,
    "ui/document-sheet-view.js": 3,
    "ui/document-signing-assets.js": 2,
    "ui/dom.js": 19,
    "ui/encrypted-vault.js": 12,
    "ui/exalab-modal.js": 3,
    "ui/export-actions.js": 6,
    "ui/filter-bar.js": 4,
    "ui/follow-patient.js": 1,
    "ui/header-bar.js": 6,
    "ui/health-status.js": 3,
    "ui/hydrator.js": 16,
    "ui/icons.js": 2,
    "ui/imaging-order-modal.js": 6,
    "ui/lab-order-modal.js": 5,
    "ui/lab-trends-view.js": 10,
    "ui/list-row.js": 11,
    "ui/list-view.js": 3,
    "ui/mmrad-modal.js": 6,
    "ui/mmrad-results-view.js": 2,
    "ui/modal-registry.js": 3,
    "ui/order-patient-card.js": 3,
    "ui/order-signing-panel.js": 4,
    "ui/patient-extras.js": 9,
    "ui/patient-history-fetch.js": 2,
    "ui/patient-summary-modal.js": 3,
    "ui/pdf-bundle.js": 1,
    "ui/pdf-viewer.js": 3,
    "ui/preconsult-card.js": 5,
    "ui/preconsult-drafts.js": 10,
    "ui/preconsult-generator.js": 11,
    "ui/preconsult-modal.js": 7,
    "ui/preferences.js": 5,
    "ui/print-document.js": 3,
    "ui/record-export-modal.js": 5,
    "ui/referral-report.js": 3,
    "ui/rx-text-modal.js": 5,
    "ui/search-bar.js": 1,
    "ui/section-print.js": 4,
    "ui/session-cache.js": 10,
    "ui/session-controller.js": 1,
    "ui/shortcuts.js": 1,
    "ui/snippet-picker.js": 4,
    "ui/store.js": 45,
    "ui/syslab-config-store.js": 1,
    "ui/syslab-data-controller.js": 4,
    "ui/syslab-modal.js": 6,
    "ui/syslab-panels-view.js": 14,
    "ui/syslab-pdf-menu.js": 8,
    "ui/timeline-view.js": 3,
    "ui/topbar-menu.js": 1,
    "ui/upcoming-agenda.js": 6,
  });
  const explicitAnyRe = /@(?:param|type|returns?)\s*\{[^}]*\bany\b[^}]*\}/g;

  for (const rel of PRODUCTION_JS) {
    const count = (readRel(rel).match(explicitAnyRe) || []).length;
    const cap = Object.hasOwn(LEGACY_ANY_CAPS, rel) ? LEGACY_ANY_CAPS[rel] : 0;
    assert.ok(
      count <= cap,
      `${rel} has ${count} explicit \`any\` JSDoc annotations (ratchet cap <= ${cap}). Use \`unknown\` + narrowing or typedefs in lib/clinical/types.js instead.`
    );
  }
});
