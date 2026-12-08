// Executable architectural, boundary, security, and maintainability invariants.
// Every rule enforced here replaces prose previously kept only in AGENTS.md / docs/*.md.
// 100% static/synthetic — zero network, zero PHI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

test("explicit-any ratchet in lib/clinical/ and lib/rayen-contracts.js: zero new explicit `any` annotations (use `unknown` + narrowing or types.js)", () => {
  // Added directly from blinded ablation eval: 15/18 replicates (6/9 T1, 9/9 T2) bypassed noImplicitAny with explicit `any`.
  const LEGACY_ANY_CAPS = Object.freeze({
    "lib/rayen-contracts.js": 17,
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
  });
  const explicitAnyRe = /@(?:param|type|returns?)\s*\{[^}]*\bany\b[^}]*\}/g;

  for (const rel of ["lib/rayen-contracts.js", ...CLINICAL_DOMAIN_JS]) {
    const count = (readRel(rel).match(explicitAnyRe) || []).length;
    const cap = Object.hasOwn(LEGACY_ANY_CAPS, rel) ? LEGACY_ANY_CAPS[rel] : 0;
    assert.ok(
      count <= cap,
      `${rel} has ${count} explicit \`any\` JSDoc annotations (ratchet cap <= ${cap}). Use \`unknown\` + narrowing or typedefs in lib/clinical/types.js instead.`
    );
  }
});
