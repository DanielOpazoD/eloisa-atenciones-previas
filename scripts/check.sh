#!/usr/bin/env bash
# Canonical validation script for eloisa-atenciones-previas.
# Executed identically in local development and in .github/workflows/ci.yml.
# Usage:
#   ./scripts/check.sh            # full syntax, hygiene, typecheck & unit tests
#   ./scripts/check.sh --coverage # same, plus Node built-in line/branch coverage report

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

WITH_COVERAGE=0
for arg in "$@"; do
  case "$arg" in
    --coverage) WITH_COVERAGE=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: ./scripts/check.sh [--coverage]" >&2
      exit 2
      ;;
  esac
done

echo "[1/5] Validating manifest.json..."
node -e 'JSON.parse(require("fs").readFileSync("manifest.json", "utf8"))'

echo "[2/5] Syntax-checking all scripts..."
node --check background.js
node --check content.js
for f in lib/*.js inpage/*.js lib/ai/*.js lib/clinical/*.js ui/*.js; do
  [ -e "$f" ] || continue
  node --check "$f"
done
node --input-type=module --check < sidepanel.js

echo "[3/5] Running architectural & security hygiene gates..."
if git grep -nE '(\.innerHTML[[:space:]]*[+]?=|\.outerHTML[[:space:]]*[+]?=|document\.write[[:space:]]*\(|(^|[^a-zA-Z0-9_])eval[[:space:]]*\(|new[[:space:]]+Function[[:space:]]*\()' -- '*.js' 'inpage/*.js' 'lib/*.js' 'lib/ai/*.js' 'lib/clinical/*.js' 'ui/*.js'; then
  echo "FAIL: Unsafe DOM/eval API detected! Build all DOM strictly with el() / textContent (ui/dom.js)." >&2
  exit 1
fi
# HTML-string sinks that bypass the assignment check above. The only reviewed use is
# ui/exalab-client.js, which parses third-party markup inside a detached document.
if git grep -nE '(insertAdjacentHTML|createContextualFragment|setHTMLUnsafe)[[:space:]]*\(' -- background.js content.js sidepanel.js 'inpage/*.js' 'lib/*.js' 'lib/ai/*.js' 'lib/clinical/*.js' 'ui/*.js' ':!ui/exalab-client.js'; then
  echo "FAIL: HTML-string DOM sink detected outside ui/exalab-client.js! Use el() / textContent (ui/dom.js)." >&2
  exit 1
fi
if git grep -nE '(^|[^a-zA-Z0-9_])chrome\.' -- sidepanel.js 'ui/*.js' 'lib/clinical/*.js' ':!ui/bridge.js'; then
  echo "FAIL: Direct chrome.* reference outside ui/bridge.js detected (including JSDoc/comments — route extension APIs via ui/bridge.js and write 'browser storage' in comments)." >&2
  exit 1
fi
if git grep -nE '(^|[^a-zA-Z0-9_])state\.[a-zA-Z0-9_]+([[:space:]]*=[^=]|\.(set|delete|add|clear|push|splice)[[:space:]]*\()' -- sidepanel.js 'ui/*.js' ':!ui/store.js'; then
  echo "FAIL: Direct state.* mutation outside ui/store.js detected! Add a store action method in ui/store.js instead." >&2
  exit 1
fi
node -e '
  const fs = require("fs");
  const html = fs.readFileSync("sidepanel.html", "utf8");
  const js = fs.readFileSync("sidepanel.js", "utf8");
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const missing = [...js.matchAll(/\$\("([^"]+)"\)/g)].map((m) => m[1]).filter((id) => !htmlIds.has(id));
  if (missing.length) {
    console.error("FAIL: Missing sidepanel.html IDs referenced by sidepanel.js:", missing);
    process.exit(1);
  }
'

echo "[4/5] Running static typecheck (JSDoc + checkJs + 100% strict mode, zero build step)..."
if command -v tsc >/dev/null 2>&1; then
  TSC_CMD=(tsc)
else
  TSC_CMD=(npx --yes -p typescript@5.9.3 tsc)
fi
"${TSC_CMD[@]}" -p jsconfig.json --noEmit

echo "[5/5] Running unit tests..."
if [ "$WITH_COVERAGE" -eq 1 ]; then
  node --test --experimental-test-coverage \
    --test-coverage-lines=88 \
    --test-coverage-branches=68 \
    --test-coverage-functions=75 \
    --test-coverage-exclude='vendor/**' \
    --test-coverage-exclude='tests/**' \
    tests/*.test.mjs
else
  node --test tests/*.test.mjs
fi
