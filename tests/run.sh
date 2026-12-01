#!/usr/bin/env bash
# Copy source into a disposable fixture; do not replace the live workspace link.
set -euo pipefail
case "$(uname -s)" in MINGW*|MSYS*) echo 'On Windows use tests/run.ps1'; exit 1;; esac
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fixture="$(mktemp -d "${TMPDIR:-/tmp}/lampson-tests-XXXXXXXX")"
cd "$repo"
while IFS= read -r -d '' file; do
  case "$file" in .env|workspace/*|.lampson/*|.git/*|node_modules/*|memory/*) continue;; esac
  [ -f "$file" ] || continue
  mkdir -p "$fixture/$(dirname "$file")"
  cp "$file" "$fixture/$file"
done < <(git ls-files --cached --others --exclude-standard -z)
mkdir -p "$fixture/workspace"
: > "$fixture/.lampson-test-fixture"
: > "$fixture/workspace/.lampson-test-workspace"
set +e
bash "$fixture/tests/run-isolated.sh" > "$fixture/tests.log" 2>&1
status=$?
set -e
awk '/^CHECK / {total++; if ($0 ~ / FAILED/) {failed++; print}} END {printf "Tests: %d groups passed; %d failed\n", total-failed, failed}' "$fixture/tests.log"
printf 'exit=%s\nFull log: %s/tests.log\nIsolated fixture: %s\n' "$status" "$fixture" "$fixture"
exit "$status"
