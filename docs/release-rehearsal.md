# Rehearse a coordinated release

The release line stays open. This workflow has read access to Actions and repository contents. Its only output is evidence. There is no publication mode, registry write, release tag, site deployment or branch freeze.

## Select an existing build

1. Merge reviewed changes through normal PRs when authorized. GitHub requires the [manual workflow](../.github/workflows/candidate.yml) on default branch `main` before dispatch. Run it at `appraise-1.0`. A feature-branch push alone cannot activate it.
2. In [Release CI](../.github/workflows/ci.yml), wait for a successful **push** on the exact current release commit. Read the **Verify built archives** summary. Copy the full core SHA, run ID, attempt, artifact ID and manifest SHA-256. A PR, a failed run, an old attempt, an expired artifact or a moving branch is ineligible. If a partial CI rerun has no matching pair, run the complete CI workflow again and select the new identity.
3. Get the full docs SHA from the reviewed `jamil2018/appraisejs-docs` release head. Check that the runner has read access to both repositories. Use normal Git access. No cross-repository write permissions are required.
4. Dispatch from the core repository with the values from steps 2 and 3.

```sh
git ls-remote origin refs/heads/appraise-1.0
git ls-remote https://github.com/jamil2018/appraisejs-docs.git refs/heads/appraise-1.0-docs-release
gh workflow run candidate.yml --ref appraise-1.0 \
  -f core="$CORE" -f run="$RUN" -f attempt="$ATTEMPT" \
  -f artifact="$ARTIFACT" -f digest="$DIGEST" -f docs="$DOCS"
```

The optional `preview` input is a single JSON string. Omit it until a reviewer has actually checked the site. Supply only public, non-sensitive metadata. Use the numeric GitHub deployment ID for the docs repository and the corresponding immutable HTTPS preview origin. Starter checks the successful Preview deployment and its SHA against public GitHub metadata. Chromium follows the active homepage installation link, clicks Copy and reads the clipboard. It verifies the displayed and copied detached checkout, linked core revision, the source package version and any installer example. The current source-only guide needs no npm installer command. It never executes clipboard contents. A protected, inaccessible, stale or mismatched preview blocks a submitted review. Omit the input for a technical rehearsal with review pending. Reviewer identity remains a human attestation. The docs owner follows the [site handoff](product-site-handoff.md) and records this format with real values.

```json
{
  "state": "reviewed",
  "url": "https://example.invalid",
  "deployment": "123456789",
  "reviewer": "reviewer-name",
  "pins": {
    "version": "1.0.0",
    "core": "<40 hex>",
    "docs": "<40 hex>",
    "manifestSha256": "<64 hex>"
  }
}
```

## What runs

- Ordinary CI keeps the existing root build, three unit shards, Windows providers, audit and quality gates. Each package producer packs its tested build once with hooks disabled. The CLI builds during npm ci. The installer build prepares both seeds and rejects fallback. The archive check joins both jobs by artifact ID. The aggregate requires all of them.
- The private root version controls the two package versions, private internal manifests and npm locks. For a later release update all of them, the CLI plugin version plus its compatibility suffix, and the internal Cucumber CLI literal. Follow the operation projection workflow for runtime source changes. Run the [template synchronization](scaffold-template-sync.md) from root source. Never hand-edit generated templates or publish the root.
- **select** verifies the run and artifact metadata and independently rehashes the archives. **consumer** drives the installed CLI twice in parallel on Linux. Starter uses automatic npm setup with its matching local CLI tarball. Blank runs setup separately and runs a test without an agent before adding the CLI. Both use a loopback fixture, a new browser context to reopen the report, and an installed stdio MCP client handshake and diagnostic. Only third-party dependencies and Chromium need to be fetched. The app packages come from the pair. No provider account or registry login is needed.
- **candidate-report** rechecks both branch heads, requires both receipts, simulates ordered operations and emits `acceptance.json`. A failed consumer blocks this job. Correct the underlying issue and start a fresh dispatch against the same verified pair for transient failures. Never combine different attempts. Core changes require a new successful push, new bytes and new review. Docs-only changes require a new docs pin and site review.

PRs retain a separate seven-day review manifest for the tested GitHub merge commit. Its source event disqualifies it from selection. One-day transfer artifacts feed the seven-day push pair. Selected candidates and report receipts request 60 days subject to repository limits. The candidate contains both original archives, `release-manifest.json`, `selection.json` and `candidate.json`. The manifest lists files, toolchain, version, proposed tag, producer IDs, lock, template, migration and schema hashes, SHA-256 and npm integrity for each archive. Preserve the candidate and report by immutable ID and digest in approved long-term storage before expiry. Never substitute another build under an existing approval.

## Local rehearsal and recovery

Use Linux, Node 22, npm, Python 3, Git, tar, Chromium system libraries and a disposable checkout. Use a fresh absolute output directory outside the repository. Start from clean sources and install dependencies with the repository's three npm ci commands. Do not use a previous installation or its SQLite files.

```sh
npm ci
npm --prefix packages/appraisejs ci
npm --prefix packages/create-appraisejs ci
APPRAISE_RELEASE_BUILD=1 npm --prefix packages/create-appraisejs run build
git diff --exit-code -- packages/create-appraisejs/templates
OUT="$(mktemp -d)"
mkdir "$OUT/pair"
for package in appraisejs create-appraisejs; do
  (cd "packages/$package" && chmod +x dist/cli.js &&
   npm pack --ignore-scripts --json --pack-destination "$OUT/pair" > "$OUT/$package.json")
done
npm run release:check:packages -- --pair "$OUT/pair"
DIGEST="$(sha256sum "$OUT/pair/release-manifest.json" | cut -d' ' -f1)"
node scripts/release/candidate.mjs local "$OUT/pair" "$OUT/receipts" "$DOCS"
node scripts/release/consumer.mjs "$OUT/pair" "$DIGEST" starter "$OUT/receipts"
node scripts/release/consumer.mjs "$OUT/pair" "$DIGEST" blank "$OUT/receipts"
node scripts/release/rehearse.mjs "$OUT/receipts" "$OUT/pair"
```

Local evidence is ineligible for dispatch. For a recovery exercise append `publish-cli` or `latest-cli` to the **first** rehearsal command. Expect a nonzero exit after that simulated operation. Repeat without the extra argument. Each completed stage has an immutable receipt. A second clean repeat applies zero transitions. Conflicting evidence, missing intermediate receipts or changed bytes block continuation. Test this with `node --test scripts/release/*.test.mjs scripts/tests/check-release-ci.test.mjs`.

## Future gates

The simulator models approval A, CLI and installer publication under a non-default tag, registry verification, approval B, annotated tag at the verified commit, draft with the pair attached, CLI then installer default promotion, default smoke, GitHub Release and docs promotion. It never executes these operations. A stable npm version would be publicly installable immediately, even under a non-default tag.

Real enablement needs separate owner approval, verified permissions, retained originals, complete product QA, native macOS and native Windows evidence and reviewed docs. Hosted Windows provider tests cannot qualify native desktop use. No simulated approval counts. Confirm the proposed `v<version>` convention, release notes, previous registry defaults, production deployment and recovery owners. Reconcile uncertain writes by exact version and integrity before any retry. Resume only missing writes. A mismatching or defective published version needs a new coordinated version. Never move an existing Git release tag. Restore only affected defaults and the previous compatible site under owner review. Keep prior installations intact.
