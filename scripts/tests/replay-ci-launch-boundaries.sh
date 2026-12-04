#!/usr/bin/env bash
# Use the existing production build and disposable reviewed CI fixtures.
set -euo pipefail
snapshot=$(realpath "${1:?Disposable approved SQLite snapshot}")
checkout=$(realpath "${2:?Disposable reviewed Git checkout}")
archive=$(realpath "${3:?Frozen portable Playwright ZIP}")
output=$(realpath "${4:?Existing directory for the new trace and receipts}")
cd "$(dirname "$0")/../.."
test -f .next/BUILD_ID

export NEXT_TELEMETRY_DISABLED=1
export APPRAISE_CI_GITHUB_ENABLED=1 APPRAISE_CI_GITHUB_REPO=fixture-org/receipt
export APPRAISE_CI_GITHUB_REPO_ID=418 APPRAISE_CI_GITHUB_PROJECT_ID=6d96ed88-d794-4ca2-a4a5-cd3236a2a17e
export APPRAISE_CI_GITHUB_TOKEN=fixture-only APPRAISE_TEST_GITHUB_DOUBLE_PORT=19066

for mode in race move-base-after-ref move-base-at-draft lost-stale-draft; do
  (
    evidence=$(mktemp -d "$output/$mode-XXXXXX")
    cp -a "$checkout" "$evidence/checkout"
    cp "$snapshot" "$evidence/ci-review.db"
    export DATABASE_URL="file:$evidence/ci-review.db"
    export APPRAISE_CI_GITHUB_BASE="$(git -C "$evidence/checkout" branch --show-current)"
    node e2e/apply-migrations.mjs >"$evidence/migrate.log" 2>&1

    node scripts/tests/fixtures/github-ci-double.cjs "$evidence/checkout" 19066 >"$evidence/double.log" 2>&1 &
    provider=$!
    NODE_OPTIONS="--require=$PWD/scripts/tests/fixtures/github-ci-local-fetch.cjs" \
      node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 19067 >"$evidence/app.log" 2>&1 &
    app=$!
    trap 'kill "$provider" "$app" 2>/dev/null || true; wait "$provider" "$app" 2>/dev/null || true' EXIT
    for ((i=0; i<30; i++)); do
      if curl -fsS http://127.0.0.1:19067/ -o /dev/null 2>/dev/null &&
        curl -fsS http://127.0.0.1:19066/fixture -o /dev/null 2>/dev/null; then break; fi
      kill -0 "$provider" "$app" || { cat "$evidence/"{app,double}.log; exit 1; }
      sleep 1
    done
    node --import tsx scripts/tests/ci-setup-github-boundaries-browser.ts \
      http://127.0.0.1:19067 "$evidence/checkout" http://127.0.0.1:19066 "$evidence" "$archive" "$mode"
  )
done
