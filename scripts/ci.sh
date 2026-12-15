#!/usr/bin/env bash
# The checks every pull request must pass. Run from the repo root.
#
#   scripts/ci.sh            static leak checks, harness tests, site tests and build
#   scripts/ci.sh static     static leak checks only; runs no code from the change
#
# Needs Node 24 (24.3 or later), bun and gitleaks on PATH.
set -euo pipefail

mode="${1:-full}"

step() { printf '\n== %s\n' "$*"; }

step "leak scan"
node scripts/leak-scan.mjs

step "gitleaks"
gitleaks dir . --config .gitleaks.toml --no-banner --redact

if [ "$mode" = "static" ]; then
  echo "CI static PASS"
  exit 0
fi

step "harness tests"
npm ci --no-audit --no-fund
# The page-render tests drive a real browser. On Linux its system libraries come from
# `npx playwright-core install-deps chromium`, which needs root.
npx playwright-core install chromium
npm test

step "site tests and build"
(cd site && bun install --frozen-lockfile && bun run test && bun run build)

echo "CI full PASS"
