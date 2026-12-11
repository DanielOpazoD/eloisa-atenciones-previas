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

test("module line-budget invariant: every production JS module is <= 700 lines (zero legacy exceptions)", () => {
  const MAX_LINES = 700;
  for (const rel of PRODUCTION_JS) {
    const lines = readRel(rel).split("\n").length;
    assert.ok(
      lines <= MAX_LINES,
      `${rel} has ${lines} lines (budget <= ${MAX_LINES}). Extract pure domain logic or a cohesive subview into a sibling module instead of growing a monolith.`
    );
  }
});

test("stylesheet line-budget invariant: Side Panel CSS <= 850 lines and inpage CSS <= 1000 lines", () => {
  for (const name of fs.readdirSync(path.join(ROOT, "styles")).filter((f) => f.endsWith(".css")).sort()) {
    const rel = `styles/${name}`;
    const lines = readRel(rel).split("\n").length;
    assert.ok(
      lines <= 850,
      `${rel} has ${lines} lines (budget <= 850). Split unrelated modal/feature styles into a dedicated stylesheet.`
    );
  }
  for (const name of fs.readdirSync(path.join(ROOT, "inpage")).filter((f) => f.endsWith(".css")).sort()) {
    const rel = `inpage/${name}`;
    const lines = readRel(rel).split("\n").length;
    assert.ok(lines <= 1000, `${rel} has ${lines} lines (budget <= 1000).`);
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

test("global explicit-any invariant: zero explicit `any` across ALL production JS modules and types/*.d.ts", () => {
  const explicitAnyRe =
    /@(?:param|type|returns?|typedef|template|callback|property|prop)\s*\{[^}]*\bany\b[^}]*\}/g;

  for (const rel of PRODUCTION_JS) {
    const count = (readRel(rel).match(explicitAnyRe) || []).length;
    assert.equal(
      count,
      0,
      `${rel} has ${count} explicit \`any\` JSDoc annotations (production JS must stay at 0). Use \`unknown\` + narrowing or typedefs in lib/clinical/types.js.`
    );
  }

  const dtsFiles = fs
    .readdirSync(path.join(ROOT, "types"))
    .filter((f) => f.endsWith(".d.ts"))
    .sort()
    .map((f) => `types/${f}`);
  for (const rel of dtsFiles) {
    const code = stripJsComments(readRel(rel));
    const count = (code.match(/\bany\b/g) || []).length;
    assert.equal(
      count,
      0,
      `${rel} has ${count} \`any\` type annotations (types/*.d.ts must stay at 0).`
    );
  }
});

test("acyclic ESM architecture invariant: zero circular static imports across sidepanel.js, ui/, and lib/clinical/", () => {
  const esmFiles = ["sidepanel.js", ...listJs("ui"), ...listJs("lib/clinical")];
  const importRe = /(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  /** @type {Map<string, string[]>} */
  const graph = new Map();

  for (const rel of esmFiles) {
    const code = stripJsComments(readRel(rel));
    const deps = [];
    for (const match of code.matchAll(importRe)) {
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1]));
      deps.push(resolved);
    }
    graph.set(rel, deps);
  }

  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {Set<string>} */
  const inStack = new Set();
  /** @type {string[]} */
  const stack = [];
  /** @type {string[]} */
  const cycles = [];

  /** @param {string} node */
  function dfs(node) {
    visited.add(node);
    inStack.add(node);
    stack.push(node);
    for (const next of graph.get(node) || []) {
      if (!graph.has(next)) continue;
      if (inStack.has(next)) {
        cycles.push([...stack.slice(stack.indexOf(next)), next].join(" -> "));
      } else if (!visited.has(next)) {
        dfs(next);
      }
    }
    stack.pop();
    inStack.delete(node);
  }

  for (const rel of esmFiles) {
    if (!visited.has(rel)) dfs(rel);
  }

  assert.deepEqual(
    cycles,
    [],
    `Circular ESM imports detected (keep the dependency graph a strict DAG): ${cycles.join("; ")}`
  );
});

test("service worker classic importScripts loads shared transport primitives before domain engines", () => {
  const bg = readRel("background.js");
  const portalIdx = bg.indexOf('"lib/rayen-portal-http.js"');
  const fmAuthIdx = bg.indexOf('"lib/fichamedico-auth.js"');
  const fmIdx = bg.indexOf('"lib/fichamedico.js"');
  const urgAuthIdx = bg.indexOf('"lib/urgencia-auth.js"');
  const urgIdx = bg.indexOf('"lib/urgencia.js"');
  assert.ok(portalIdx > 0, "background.js must importScripts lib/rayen-portal-http.js");
  assert.ok(
    fmAuthIdx > portalIdx && fmIdx > fmAuthIdx,
    "background.js must load rayen-portal-http.js -> fichamedico-auth.js -> fichamedico.js"
  );
  assert.ok(
    urgAuthIdx > portalIdx && urgIdx > urgAuthIdx,
    "background.js must load rayen-portal-http.js -> urgencia-auth.js -> urgencia.js"
  );
});

test("manifest.json declares explicit hardened MV3 content_security_policy", () => {
  const manifest = JSON.parse(readRel("manifest.json"));
  const csp = String(manifest.content_security_policy?.extension_pages || "");
  assert.match(csp, /script-src\s+'self'/);
  assert.match(csp, /object-src\s+'none'/);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline/i);
});
