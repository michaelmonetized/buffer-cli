#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

for cmd in bun gitleaks bash find; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ci-local: required command '$cmd' not found on PATH" >&2
    exit 1
  fi
done

WORK_TMP="$(mktemp -d)"
trap 'rm -rf "${WORK_TMP:-}"' EXIT

echo "==> Shell syntax check"
bash -n scripts/ci-local.sh

echo "==> TypeScript transpile / syntax check"
mapfile -t TS_FILES < <(find src tests -type f -name '*.ts' 2>/dev/null | sort)
if (( ${#TS_FILES[@]} == 0 )); then
  echo "ci-local: no TypeScript files found under src/ or tests/" >&2
  exit 1
fi
bun build --no-bundle --root . --target=node --outdir "$WORK_TMP/build" "${TS_FILES[@]}" >/dev/null

if [[ -x ./node_modules/.bin/tsc ]]; then
  echo "==> TypeScript strict typecheck"
  ./node_modules/.bin/tsc --noEmit
else
  echo "==> Skipping tsc --noEmit (./node_modules/.bin/tsc not installed; bun transpile check passed)"
fi

echo "==> Offline unit tests"
BUFFER_CLI_CONFIG="$WORK_TMP/buffer-config" bun test

echo "==> Secrets scan (gitleaks dir)"
gitleaks dir . --redact --no-banner --ignore-gitleaks-allow

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "==> Secrets scan (gitleaks git --staged)"
  gitleaks git --staged --redact --no-banner --ignore-gitleaks-allow
fi

echo "ci-local: ALL CHECKS PASSED"
