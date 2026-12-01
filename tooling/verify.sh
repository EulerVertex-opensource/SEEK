#!/bin/sh
# Every check a behavior-preserving change must pass: types, dependency rules, a domain-general kernel, the frozen tests,
# and, given a baseline build of main, an identical surface and identical golden runs.
#   tooling/verify.sh [<baseline extension root> <baseline checkout>]
set -e
cd "$(dirname "$0")/.."
pnpm run -s typecheck
node tooling/check/dependencies.cjs
node tooling/check/vocabulary.cjs
pnpm run -s build
node --test tests/*.test.cjs 2>&1 | grep -E "^ℹ (tests|pass|fail) " || true
node --test tests/*.test.cjs >/dev/null 2>&1 || { echo "Tests fail."; exit 1; }
if [ -n "$1" ]; then
  work=${SEEK_GOLDEN_WORK:-${TMPDIR:-/tmp}/seek-golden}
  mkdir -p "$work"
  node tooling/surface/extract.cjs "$1" "$work/surface-baseline.json" >/dev/null
  node tooling/surface/extract.cjs apps/vscode "$work/surface-current.json" >/dev/null
  differ=0
  node tooling/surface/extract.cjs --compare "$work/surface-baseline.json" "$work/surface-current.json" || differ=1
  node tooling/golden/run.cjs "$1" "$work/golden-baseline.json" >/dev/null
  node tooling/golden/run.cjs apps/vscode "$work/golden-current.json" >/dev/null
  node tooling/golden/run.cjs --compare "$work/golden-baseline.json" "$work/golden-current.json" || differ=1
fi
if [ -n "$2" ]; then node tooling/check/tests-unchanged.cjs "$2" || differ=1; fi
exit ${differ:-0}
