# Performance validation for AppraiseJS 1.0

The [measurements](performance-samples.json) compare the performance branch with
`918aca844473e99223cd13eba904401819deab11`. These are local results on macOS arm64,
Node 26.13.1, npm 11.20.0 and Next.js 16.4.6 with a production Turbopack build.
They do not predict hosted provider latency.

## 0. Reproduction

Run one benchmark at a time after dependency installation and Prisma generation.
Use a disposable checkout for comparisons. The SQLite fixtures create temporary databases,
and the file probes use temporary directories. Never point a migration rehearsal at a live project.

```sh
APPRAISE_PERF=1 npx vitest run --maxWorkers=1 scripts/lib/performance.test.ts scripts/lib/performance-boundaries.test.ts src/lib/runtime-capsule/journey-grouped.sqlite.integration.test.ts
node scripts/benchmark-runtime-io.mjs
NODE_OPTIONS=--max-old-space-size=8192 npm run build
node scripts/benchmark-client-entries.mjs
```

For a historical comparison copy the benchmark scripts into the old checkout, omit the new
query budgets, index and rollback assertions, and run on its original schema. Use a warmup,
then ten timed calls per service. Median averages the two middle samples and nearest-rank p95
is the maximum at this sample size. Two baseline passes give a check on run-to-run variation.
Query counts include transaction statements. Use counts, payload sizes and correctness as
regression checks instead of asserting wall-clock limits in CI. Delete only the temporary
checkout to undo measurement setup.

## 1. Run tracking and suites

| Workload                    | Baseline medians (ms) | Trial median (ms) | Baseline p95s → trial p95 (ms) | Decision                                    |
| --------------------------- | --------------------- | ----------------- | ------------------------------ | ------------------------------------------- |
| List 100 suites             | 19.54, 19.09          | 4.24              | 24.18, 21.16 → 4.81            | Keep batch validation, 108 → 9 queries      |
| 100 suites for run creation | 18.58, 18.30          | 3.94              | 22.33, 19.27 → 4.62            | Keep the same guarded path, 108 → 9 queries |
| Revisit 1,000 lines         | 0.279, 0.281          | 0.110             | 0.326, 0.331 → 0.259           | Reuse validated events                      |
| Revisit 20,000 lines        | 2.97, 2.97            | 0.69              | 3.74, 3.95 → 0.95              | Retain the 16,384-line window               |

Healthy suites need no writes. Imported data can still lack identifiers, so keep guarded repair
and check project, module and foreign-tag rejection. Cached events belong to the stdout array
and line position, and are reused only while the line is identical. Replay still applies attempt
semantics. Keep full logs available while rendering one window.

In Chrome, count action POSTs after settling on an unchanged project. A simulated running
detail went from 60 full calls to 30 status calls in one minute. Five active table rows went
from 25 calls to 5 in 10.5 seconds. The final build made 30 table status calls in 60.5 seconds,
plus three POSTs without an action header. After garbage collection the JavaScript heap grew
from 8.89 MB at opening to 12.87 MB, then measured 12.90–12.92 MB over another 15 seconds.
Direct navigation between two projects and browser Back showed 0, 5, 0 and 5 active rows
with no page errors or HTTP failures. There was no live child in this fixture. The log stream
therefore reached its missing-process path. Use the live provider and log viewer tests for
late reports, cancellation, exit flushing and stale replies. Roll back the provider together
with both consumers, or revert the suite and progress helpers independently. Keep assigned IDs.

## 2. Persistence

The 50-scenario, 500-step storage probe fell from 602 to 16 statements and from 294.98
and 279.18 ms median to 19.95 ms (p95 348.51 and 450.35 to 22.22 ms). The input has scenario
tags. It substitutes artifact access and run lookup, so these are storage times only. Check
frozen matching and hooks separately. A trigger abort during step insertion leaves the prior
report counts intact. The 100-case list probe reduced serialized data from 20,561 to 658 bytes.
Keep evidence reads independent because an artifact can change after completion. Keep log
authorization separate from stream ownership and stored evidence checks.

A separate end-to-end service comparison used both report services on the same indexed
schema, baseline first. To reproduce, add 50 uniquely titled case rows and corresponding
TestRunTestCase rows to the storage fixture, return these hydrated links from the run lookup,
and put a Before step (duration 30) ahead of each scenario's ten actions. Time storage through
`getReportByIdOrThrow` with the returned ID. Check 50 links per open and 1,100 hooks and
1,100 links after both warmups and 20 timed saves. Median fell from 477.24 to 42.79 ms,
p95 from 540.33 to 97.76 ms and statements from 724 to 40. This excludes browser rendering.
A separate two-member grouped Journey with reversed scenario order and frozen validation,
suite and case tags preserved both associations and hooks in both versions.

For 10,000 synthetic rows, 100 indexed parent lookups with 1, 10 and 50 matches took
0.08, 0.43 and 1.85 ms versus 26.86, 27.00 and 28.42 ms for scans. Delete and reseed rose
from about 4.25 to 7.8 ms. Limit additions to the run and report relations in the migration.
The service fixture also checks the actual ReportStep plan. Avoid adding unrelated write costs.

In a disposable copy with five active rows, each of the 13 individual equality probes changed
from SCAN to indexed SEARCH. Dropping and reapplying the indexes preserved row counts across
162 tables with clean foreign keys and a successful integrity check. These plans verify index
selection. The timings above measure representative cardinalities.

Before upgrade, stop writers and snapshot SQLite and the artifact store together. Run
`npm run validate:migrations` and the compatibility test on disposable data. Revert storage
or list code independently. The additive indexes can remain. If removal is necessary, use a
forward migration dropping only the indexes introduced by `20261219040000_index_run_report_relations`.
Verify foreign keys, record counts and report access on a copy. Never overwrite newer results
with the old snapshot or remove migration records.

## 3. Browser work

| Production entry | Before (gzip bytes) |  After | Decision                                                 |
| ---------------- | ------------------: | -----: | -------------------------------------------------------- |
| Create case      |              951483 | 336614 | Defer graph and editor until requested                   |
| Journey detail   |              593718 | 533830 | Defer both graph imports                                 |
| Case list        |              246698 | 247525 | Track the 827-byte increase                              |
| Run detail       |              303113 | 304606 | Accept 1,493 bytes for shared polling and log navigation |

Entry scripts exclude dynamically requested chunks. Open Graph and preview before judging
interaction cost. Keep the current editor for theme, copy and Gherkin behavior. A 500-message
local conversation returned successfully with DOMContentLoaded at 78, 70, 54 and 56 ms.
These timings are smoke checks. The chat probe injects a local text stream and never calls
a provider. Load independent new-Journey data together after scope resolution. Preserve
layout invalidation for shared sidebar titles and project changes. To recover, restore
static imports or sequential reads separately. Undo log pagination with its controls and tests.

## 4. Simplification

Fallow dropped from 45 to 35 findings and from nine to two unused files. The new root
baseline tightens totals while preserving stricter limits on cycles, duplicate exports and
test-only dependencies. Remove the dead
empty state, replaced header timer, obsolete path and tag helpers, Gherkin conversion and
title helpers, and unused prompt exports. Preserve calendar, keyboard and variant primitives
as a UI family, Next metadata as a framework export, and operation, environment, process,
conversation, coordinator and review interfaces that need separate consumer review. Keep
the diagram block and validation helpers until their behavior can be retired independently.
Do not delete routes based on a static scan. React Doctor warnings remain advisory.

Locator groups, locators, template cases, test cases, runs and suites reuse project action
handling where their response contracts match. Template selection and the Journey dependency
graph now have separate owners. Keep sidebar search, archive and project state together.
Restore a domain's action wrappers with its scope and error tests if behavior changes.
Restore removed modules from the base revision if a downstream consumer surfaces.

## 5. Capsule and process costs

Eleven warm samples per size gave normal copy versus optional clone medians of 0.194 vs
0.150 ms at 4 KiB, 1.158 vs 1.161 ms at 1 MiB and 8.301 vs 8.427 ms at 8 MiB.
Independent hash verification took 0.029, 0.542 and 4.445 ms. The clone flag permits fallback.
There was no consistent gain, so retain the portable exclusive copy and integrity checks.
The capsule test races two writers for the same path, then mutates a destination and a
blob separately. Grouped execution still performs preflight and checks the frozen selection.

On a 1 MiB blob, first creation, reuse and verification took 3.45, 1.68 and 0.71 ms.
A two-scenario grouped fixture took 110 ms to materialize and 683 ms for preflight.
These single observations identify costs without establishing a speedup.

The process regression test failed before cleanup. Five successive child exits now release
all five matching registry entries, retain the consumer's redacted output and restore the
stdout listener count. This measures reachability, not heap size. Keep complete output for
evidence collection, replay and native projection. Revert unregister cleanup independently
if an owner loses access. Global WAL, cached dry runs and coordinator redesign remain out of scope.

## Qualification boundaries

The two production builds after the final graph split gave identical entry sizes.
The local synthetic chat transport measured 3.35 ms to first text cold and 0.17 ms warm.
Live provider latency, multi-hour heap behavior, a filesystem without clone support and
a feature-equivalent smaller preview renderer remain unqualified. There is no claim of
improved provider latency or reduced steady-state heap. The current renderer, copy path,
evidence verification and sidebar invalidation remain in place.

A fresh checkout with the CLI built passed 6,510 Vitest tests in 650 files.
The suite skipped 90 tests in 12 files. On this macOS and Node combination, use a
canonical temporary path and disable experimental Web Storage for the test process.

```sh
npm run build:appraisejs
TMPDIR=/private/tmp NODE_OPTIONS=--no-experimental-webstorage npm run validate:unit -- --maxWorkers=3
```

The CLI passed 345 tests. The synced scaffold passed 117 tests and two end-to-end
checks. The package check compared all 126 migrations.
