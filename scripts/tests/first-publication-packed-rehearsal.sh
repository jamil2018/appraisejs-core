#!/usr/bin/env bash
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd -P)
fixture_parent=$(realpath "${1:?Supply a writable parent for the fixture}")
npm_cache=$(realpath "${2:?Supply an npm cache containing the locked dependencies}")
port="${3:-3479}"
fixture=$(mktemp -d "$fixture_parent/first-publication-service-packaged-XXXXXX")
printf 'Fixture directory %s\n' "$fixture"
install="$fixture/installation"
mkdir "$install"
export APPRAISE_PUBLICATION_SERVICE_FIXTURE="$fixture"
export DATABASE_URL="file:$fixture/project.db"
export APPRAISE_PUBLICATION_BROWSER_URL="http://127.0.0.1:$port"
export NEXT_TELEMETRY_DISABLED=1 SCARF_ANALYTICS=false
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"

cd "$repo"
tar_options=(--sort=name --mtime='UTC 2026-12-02' --owner=0 --group=0 --numeric-owner)
tar "${tar_options[@]}" --exclude=node_modules --exclude=.next --exclude=.git --exclude=graphify-out \
  --exclude='packages/create-appraisejs/templates' --exclude='*.db' --exclude='*.db-*' --exclude='*.tsbuildinfo' \
  --exclude=dist --exclude='scripts/tests/first-publication-browser-*' --exclude='scripts/tests/fixtures/first-publication-browser-*' \
  -czf "$fixture/appraise-first-publication-candidate.tgz" src scripts config prisma e2e packages automation public review tasks \
  package.json package-lock.json next.config.ts tsconfig.json tsconfig.build.json cucumber.mjs postcss.config.mjs tailwind.config.ts \
  next-env.d.ts playwright.config.ts vitest.config.ts vitest.setup.ts
tar "${tar_options[@]}" -czf "$fixture/appraise-first-publication-browser-overlay.tgz" \
  scripts/tests/first-publication-browser-{install.mjs,rehearsal.ts} \
  scripts/tests/fixtures/first-publication-browser-{custody.fixture.ts,control.fixture.tsx}

cd "$install"
tar -xzf "$fixture/appraise-first-publication-candidate.tgz"
test ! -e node_modules
test ! -e packages/appraisejs/node_modules
{
  node --version
  npm --version
  sha256sum package-lock.json packages/appraisejs/package-lock.json
} > "$fixture/installation-inputs.log"
npm ci --offline --legacy-peer-deps --cache "$npm_cache" > "$fixture/npm-ci.log" 2>&1
npm --prefix packages/appraisejs ci --offline --legacy-peer-deps --cache "$npm_cache" > "$fixture/npm-cli-ci.log" 2>&1
npm exec --offline -- prisma generate > "$fixture/generate.log" 2>&1
node e2e/apply-migrations.mjs > "$fixture/migrations.log" 2>&1

tar -xzf "$fixture/appraise-first-publication-browser-overlay.tgz"
node scripts/tests/first-publication-browser-install.mjs overlay
npm run build > "$fixture/build.log" 2>&1
cp .next/BUILD_ID "$fixture/build-id"
node scripts/tests/first-publication-browser-install.mjs sign > "$fixture/identity.json"
node scripts/tests/first-publication-browser-install.mjs verify > "$fixture/verified-identity.json"
node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$port" > "$fixture/next.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true' EXIT
for attempt in $(seq 1 30); do
  if curl -fsS "$APPRAISE_PUBLICATION_BROWSER_URL/projects" -o /dev/null 2>/dev/null; then break; fi
  kill -0 "$server"
  sleep 1
done
curl -fsS "$APPRAISE_PUBLICATION_BROWSER_URL/projects" -o /dev/null
node --import tsx scripts/tests/first-publication-browser-rehearsal.ts > "$fixture/browser.log" 2>&1

stock_control='src/services/authoring/stock-custody-control.ts'
cp "$fixture/stock-custody.ts" "$stock_control"
NODE_ENV=production node --import tsx --input-type=module -e "
  import assert from 'node:assert/strict'
  import { withFirstPublicationV2Custody } from './$stock_control'
  await assert.rejects(withFirstPublicationV2Custody(async () => {
    throw Error('Fixture credentials granted stock authority')
  }), error => error.details?.reason === 'OFFICIAL_INSTALLER_TRUST_UNAVAILABLE')
  console.log('Stock custody refused the configured fixture key.')
" > "$fixture/stock-control.log"
rm "$stock_control"
printf 'Completed fixture %s\n' "$fixture"
