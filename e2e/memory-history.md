# Project memory · history and run attribution

Offline follow-up on `codex/unified-project-memory-engine` from
`628a81f358058f514e9e5ca2e7ba860462a5cd97`. Release base remains
`4cb0a02ff103dc278bd284e3a61bd2a58ceb7462`. Reconciliation with newer release work is separate.

## What changed

The [prior boundary test](memory-retrieval.md#capacity-and-recovery) needed a deletion to permit
a correction. It reproduced a real budget problem. The earlier ledger counted every claim ever
recorded, even after retirement. Merely increasing the window could eventually hide a conflicting
active rule or make the next provider request expensive.

Commit `35faa25f34ef5d82199cc40f719c271d41a63a0f` adds a [SQLite cursor index](../prisma/migrations/20261227133000_memory_claim_window/migration.sql).
The migration indexes existing assertion and inference IDs in insertion order, retains the original
ledger, and backfills retirements and possible reviewed labels. A new record and the retirement of its
predecessor update the index in the same transaction. A failed write rolls back both. No model,
transcript, background rebuild, expiry or duplicate claim text. Use the normal migration runner
for an existing database. Schema creation alone would skip the backfill and sparse review index.

* The [reader](../src/services/project-memory/claim-window.ts) seeks at most 401 active IDs per
  allowed partition and merges into **one** limit of 400 plus an overflow sentinel. Stale unresolved
  entries count because they may become eligible again. Overflow withholds sharing and new decisions.
  Exactly 400 still allows a verified replacement or confirmation in the same partition. New captures
  are limited to remaining slots. A skipped correction can still withhold its prior rule.
* The first 40 superseded claims appear under History. **Older claims** uses the last displayed
  revision ID as an exclusive cursor. The server checks scope, entitlement and retirement before
  resolving its private sequence. Each page independently merges two windows of at most 41 IDs.
  Older pages allow inspection and Forget only. A changed or missing cursor may require Refresh.
  Filtering is per displayed page. Superseded claims remain ineligible for both agent surfaces.
  The 100 older derived source pointers are a separate, bounded recent sample.
* A legacy or new alias requires both exact retirement markers, matching source and scope,
  and a reviewed successor. A missing candidate removes the alias. Removed successors cannot
  reactivate earlier rules. Opaque hold and retirement witnesses survive content deletion.
  A sparse index addresses outstanding links by prior ID even after many reviews. Its predicate
  matches the fixed SQL types in [pendingLinks](../src/services/project-memory/reconciliation.ts).
  Work still depends on unresolved holds against the visible direct claims and authorized sources.

## Correction and retention checks

| Scenario | Outcome and evidence |
| --- | --- |
| 410 superseded claims and 399 active | PASS. The [browser fixture](memory-capacity.browser.ts) writes the background via the real recording service. Ordinary Chat captures the 400th, and the engineer confirms it at capacity. |
| A new correction at 400 | PASS. [Withheld thirty-day assertion](evidence/project-memory/history/full.png), still disputed after reload, then [seven-day direct successor](evidence/project-memory/history/restored.png) after explicit confirmation. No other entry was removed to make this work. |
| Local paging and Forget | PASS. [Second page](evidence/project-memory/history/history.png) showed the exact older entry, predecessor and successor. After Forget and another seek, the neighboring revision remained and the deleted entry was absent. [Read-only SQLite receipt](evidence/project-memory/history/capacity.json) shows 398 independent background entries, one current duration, one current Chat assertion, 411 retained past entries and 412 markers. |
| Partial batch at 399 and another independent source | PASS. [SQLite tests](../src/services/project-memory/chat-capture.sqlite.integration.test.ts) admit one of two proposals, reject a new 401st claim, retain 398 unrelated entries and preserve the independent dispute after one replacement. |
| Existing database, deleted links, other account | PASS. Replayed the migration over a populated pre-index ledger. The reviewed alias resolved beyond page one. Wrong-account cursor rejected, deleting the candidate removed the alias, deleting the successor left the predecessor inactive, and replay of the retired ID was rejected. |
| Grant, fallback and scope | PASS. The controlled catalog and reports conversations checked stale grant refusal, missed and malformed calls, alternate labels and unrelated rules. Topology checked separate projects, routes and case edits. The ordinary Chat to Journey flow rejected dispatch after Forget. |
| Observations versus requirements | PASS for the controlled plan. Same shipping observations with no rule caused clarification. With approval, the suggested checks were saved for human review. Independent Playwright saw free shipping at 74 and 75. The 74 expectation failed. The product did not issue a price verdict. |

## Storage and latency

The [driver](memory-scale.ts) uses isolated fully migrated SQLite databases, one writer each,
181 active manual decisions, nine warm reads and nine transactional replacements per stage.
Background insertion is synthetic SQL, including ID generation. The measurements below are
milliseconds on this shared runner. Each stage adds only the delta to the previous stage.

| Retired claims | Insert batch | Snapshot median | Deep page median | Replacement median | Projection bytes | DB bytes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 112 | 80.65 | 23.66 | 98.64 | 372,736 | 5,894,144 |
| 10,000 | 2,829 | 70.96 | 21.62 | 122.14 | 3,346,432 | 26,882,048 |
| 100,000 | 20,182 | 60.53 | 13.00 | 74.71 | 33,316,864 | 237,920,256 |

[Archived-claim receipt and query plans](evidence/project-memory/history/claims.json).
Each archived row has a retirement witness. Three of eight series also have historical
correction links, so 100k means 237,500 synthetic ledger rows plus the index and service writes.
A project and an account decoy each occupy one series. The deep cursor seeks near the beginning
of insertion order. Assertions check both boundaries, non-overlap, history status, successor
pointers, idempotence, route exclusion and 181 eligible entries. At 100k the projection includes
12,099,584 bytes of table pages, 8,359,936 for unique IDs, 6,311,936 for the cursor index
and 6,545,408 for sparse review links, measured by SQLite dbstat. The JSON field indexBytes
measures the separate pre-existing type/time index.

Node SQLite replay of Prisma SELECTs shows indexed seeks on partition and retirement state,
the same seek with a sequence range, exact ID lookups and the sparse review index. Temporary
sorts remain for matching reviews and equal timestamps in derived evidence. An initial check
without historical holds missed a type-wide review scan. The final workload includes the holds.

The [earlier benchmark](memory-retrieval.md#sqlite-scale-experiment) used only mixed derived
pointers, with substantially fewer rows and smaller payloads. We [repeated that corpus](evidence/project-memory/history/indexed.json)
with the new reader and the existing type index. Median reads were 62, 97 and 126 ms,
replacements 72, 114 and 130 ms. At 100k, the earlier indexed reads were 43 and 106 ms
across two runs. The new code reads separate type windows to avoid crossing an archive of
unrelated claims. It can cost more for mixed pointers. Samples varied with overlapping work,
including a 1,342 ms replacement maximum at 1k claims. No throughput improvement, latency
guarantee, or support for 100k simultaneous active claims follows from these numbers.

## Frozen run evidence

The [run lookup](../src/services/project-memory/frozen-results.ts) checks retained Journey
selection and report seal with the existing verifiers. It checks project, run and attempt
identity, complete case links, capsule readiness, the command receipt, canonical manifest,
snapshot and capsule hashes, completed output, and the individual sealed scenario result.
The query batches distinct Journey runs in the 21-link candidate window. The 257th retained
case is an overflow sentinel for the manifest maximum of 256. No capsule execution, file
inspection, external service or live case definition is involved in lookup.

The local Run snapshot field identifies the authored input frozen for that execution. A
versioned result citation includes the binding. Comparison requires the same scenario
revision, suite and case, frozen selection, target, environment, browser, definitions,
extensions, invocations and native script hashes. Only the execution-cycle ID is normalized
out of the frozen Journey input. Different batches can therefore remain incomparable.
The provider projection omits the snapshot and receipt. Prior drift witnesses use the stable
original outcome address across both sealed and unsealed citations. Review caught that using
only the new citation ID could restore a stale result after a seal change. The [SQLite drift
test](../src/services/project-memory/ledger.sqlite.integration.test.ts) checks both directions
after the conflicting evidence leaves the window.

Independent [scenario matching](../src/services/test-run/test-run-service.ts) can fall back to
mutable titles and tags. The frozen selection alone cannot prove which scenario supplied the
individual result. Independent and unverified outcomes remain historical only. Missing matching
environment versions exclude results as before. A future independent-run comparison needs
a verified per-result link to an immutable executed case and environment, recorded by the run
owner. Historical metadata cannot prove current behavior, artifact bytes or an approved rule.

Run code is in `d8886ee40842412330a7780223571989257f9785`. The [opt-in loopback test](../src/services/coordinator/quality-journey-execution-service.sqlite.integration.test.ts)
materializes a real one-step Journey, grants its normal local execution consent when requested,
launches Chromium, navigates to the owned base URL and reconciles its report. It asserts the
result points to the actual validation hash. A subsequent case title edit leaves that pointer
unchanged. Marking that disposable capsule corrupt removes both the pointer and the comparison
key while preserving the recorded outcome. The control simulates integrity loss after the executed scenario. The run covers navigation only. It supplies no
native verdict for the shipping or catalog examples.

The [runtime event extract](evidence/project-memory/history/capsule.json) preserves all four
attempts. The first stopped in BeforeAll because the isolated child could not find Chromium
at its default path. A temporary link to the existing offline browser cache let the next
three runs complete, including one on the final runtime implementation. The link was removed.
The 30 skipped tests are outside this explicit one-test filter.

## Reproduce locally

Use installed repository dependencies, the repository Node version, Prisma client generated
from the current schema, and Chromium available to the isolated runtime in its default Playwright
cache. Use only a fresh disposable local workspace. The web fixture supplies the model double
and the server refuses an existing database. The controlled provider chooses the function calls
and arguments. The application performs validation, persistence, review, lookup and consent.

```sh
npx playwright test -c e2e/project-memory.playwright.config.ts --workers=1
npx vitest run --maxWorkers=1 --testTimeout=90000 --hookTimeout=90000 src/services/project-memory src/components/project-memory
APPRAISE_C26_REAL_RUNTIME=1 npx vitest run --maxWorkers=1 --testTimeout=120000 --hookTimeout=90000 src/services/coordinator/quality-journey-execution-service.sqlite.integration.test.ts -t 'bounded real Journey capsule'
npx tsx e2e/memory-scale.ts --claims
npx tsx e2e/memory-scale.ts --indexed
```

The separate [Windows replay](memory-corrections.md#independent-follow-up) is still required.
No live requests in this iteration. The reported native trial remains at 26/40. Preserve all 14
remaining requests for independently authorized checks. No semantic accuracy conclusion follows
from a scripted provider.

## Verification record

* [Browser summaries and linked planning receipts](evidence/project-memory/history/browser.json)
  include two complete fresh 8/8 passes with the controlled transport. The first exercised the new
  window before the sparse hold index. The second used the migrated sparse index and initial run
  binding. After the final drift fix and verifier refactor, the capacity and ordinary Chat to
  Journey workflows passed again on two new projects with the exact final runtime sources.
  The browser scenarios did not exercise seal changes. Those were checked separately below.
* 172 checks passed in 17 files, plus 25/25 Journey form checks in isolation. In the initial
  combined run, two form checks missed the Include selected button under load. Both passed
  unchanged on the isolated replay. A separate opt-in runtime check passed on the final code.
  The service test inspected the frozen binding. The local snapshot label was not separately
  exercised in the browser. No pair of independently executed same-revision runs with opposite
  outcomes was produced. The comparison and persistence checks use controlled SQLite evidence.
* Both production builds passed, including the final implementation. Prisma validation, the
  canonical 133-migration inventory, retained-data migration checks, scaffold preparation,
  staged ESLint, Fallow, React Doctor, harness, documentation links, generated artifacts,
  release CI structure and coordinator reference, drift and projection gates passed locally.
  React Doctor provided nonblocking suggestions. Hosted workflows were not dispatched.
* Independent review identified historical hold scans, stale-claim wording and seal loss
  as follow-up fixes. The local scoring journal requires an effective host context receipt
  for the reviewer. That attestation was unavailable, so scoring remains blocked.
* Standalone `tsc --noEmit` still fails with the six previous diagnostics in two unchanged
  coordinator tests. `app-managed-analysis-service.sqlite.integration.test.ts:260` supplies
  two arguments instead of one. `project-export.test.ts` widens the action string on lines
  60, 64, 67, 68 and 70. Production typechecking excludes these tests.
