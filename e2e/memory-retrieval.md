# Local memory qualification

**Follow-up** · [History paging and sealed run evidence](memory-history.md) replaces the earlier
capacity policy and result comparison described here. The receipts below preserve the baseline.

Continues [ordinary Chat recovery](memory-corrections.md) at `51cca7164acbedcd510a57d71c4df6911e041cda`.
All data here is disposable. Personal memory stays in the local project. No external search service,
background models, new provider grant or organizational memory.

## Candidate selection

A previous lookup required a literal substring in Browse and an exact subject or wildcard in
the authorized tool. Both composers now rank eligible entries locally without selecting fields.
The [ranker](../src/services/project-memory/ranking.ts) favors IDs, normalized labels and phrases,
then shared terms, simple plurals, split identifiers and initials. The tool sees only the authorized
projection. A private case title and local aliases never enter the provider matching set.

When the user explicitly confirms a cross-label replacement, the earlier assertion and candidate
both retire into the direct successor. [Local resolution](../src/services/project-memory/reviewed-labels.ts)
requires the paired IDs and an identical source message, revision, content and scope. A dismissal
does not qualify. A later typed correction can use that alternate identity to request review.
Aliases are local hints, never new claim authority. They are derived for the immediate replacement
only. A deleted candidate loses its alias. Unrelated labels with no reviewed relationship or shared
language remain unresolved. The model still has to recognize the new label from its authorized input.

The [labeled check](../src/services/project-memory/ranking.test.ts) has nine positive queries,
two negatives, five eligible entries and fifteen wrong-page, wrong-environment or stale decoys.
Literal Browse matched 1/9 positives. Ranked first results matched 8/9, with 8/8 correct returns,
both negatives empty and zero decoy hits. The deliberately distant paraphrase about recurring
exports missed scheduled report retention. This tiny developer-authored set tests retrieval mechanics.
It says nothing about live extraction recall. An initial tool check returned an unrelated test on the
single generic word “case” in its public preview. Multi-term queries now need two terms or a literal
match. [Projection controls](../src/services/project-memory/consent.test.ts) check hidden aliases
and titles separately.

## SQLite scale experiment

Run `npx tsx e2e/memory-scale.ts` with the repository's Node version and installed dependencies.
The [driver](memory-scale.ts) creates two fresh fully migrated temporary databases and removes
the candidate index in one. It asserts idempotent writes, supersession, route isolation, history
truncation and the expected visible count with 181 active manual decisions. It adds mixed inactive
test, result, observation and requirement pointers with repeated source IDs, a second project and
another entitlement. These pointer inserts measure synthetic SQLite load, including ID generation.
They do not exercise entity creation or model work. Nine warm reads and nine transactional replacements
per stage exercise the actual Prisma snapshot and record path. No concurrent writers.
The [receipt](evidence/project-memory/scale/benchmark.json) includes per-stage maxima, database sizes
and SQLite plans for actual Prisma SELECT shapes replayed in Node SQLite.

| Historical rows | Added batch ms, baseline / indexed | Median snapshot ms, baseline / indexed | Median replacement ms, baseline / indexed |
| ---: | ---: | ---: | ---: |
| 1,000 | 29 / 18 | 47 / 31 | 49 / 42 |
| 10,000 | 284 / 206 | 55 / 38 | 77 / 47 |
| 100,000 | 4,913 / 4,001 | 136 / 43 | 140 / 45 |

The new index adds kind after project and entitlement, before recorded time. Decision and retirement
lookups can seek by all three keys. History reads merge at most 101 pointers per entitled partition.
Both arms used the same bounded query code. Some sorts still use temporary B-trees. At 100k,
the new index occupied 4,292,608 bytes, with total DB size 59,457,536 bytes. The indexed read
maximum was 546 ms. This is a small sequential sample on a shared runner. Cache order and load
can affect both arms. No write-speed guarantee, production latency target or 100k active-fact
capacity is inferred. The additive migration preserves existing rows. No embeddings required
for the measured lookup improvements.

The [repeat on implementation head](evidence/project-memory/scale/repeat.json) ran alongside
browser and unit checks, still with a single writer per benchmark database. At 100k the unindexed
and indexed medians were 176 and 106 ms for reads, 204 and 88 ms for replacements. Index size
was unchanged. The final insertion batch was slower with the index (9.77 s versus 5.10 s).
The timings vary substantially across runs. Treat the extra index as a read and storage tradeoff.

## Reviewed identity in ordinary work

After the human accepted a renamed Chat correction, [local search](evidence/project-memory/scale/alias.png)
found the active assertion using the alternate label. A different typed correction reused that
label for billing exports. The quoted billing subject took precedence and the archive rule stayed
available. The next sentence used “retired groups” with no overlap with the old exclusion.
The scripted model supplied the previously reviewed label. [A dispute](evidence/project-memory/scale/renamed.png)
appeared, and a fresh Journey withheld the old assertion. The first run stopped because the test
expected uppercase ESTABLISHED on the Browse badge, which displays Established. The test now
checks the actual status attribute. The full catalog case passed on fresh data after that fix.
The two other correction cases and ordinary Chat passed in the first run.

## Observed changes

Only comparable evidence can retire an observation. Browser control keys include environment,
exact route, accessible name, role and region within the scoped project and account. Completed
healthy results compare the same test case, suite, browser engine and environment. Without a
suite binding they remain historical only. A changed run outcome alone cannot diagnose a product
defect. A later disagreement makes the older observation and its dependent inference stale.
Conflicting observations at one timestamp stay withheld. No claim is promoted. A later change
back still requires a fresh citation. An edit after step two now changes the case revision too.
Cases over 100 invocations are omitted with a limited-view warning.

The [shipping spec](memory-shipping.browser.ts) changed one loopback control from enabled to
disabled between approved Journey captures. The [review screen](evidence/project-memory/scale/drift.png)
kept the previous state in history. The ordinary Chat and Journey selectors offered only the
new provisional state. Both original cart quotes retained the same citations through the control
and approved plan. The $74 quote still failed independent verification. The app itself verified
a heading and stored the proposed design for human review. No app-native price verdict was obtained.

Opaque change links are retained during local indexing. Provider lookups only read. Comparison
uses the existing windows of 20 run records and 96 Journey fields from up to 12 Journeys.
A disappeared control, an unseen revision or a renamed label alone cannot prove changed behavior.
Without overlapping evidence in the window an older observation may require manual rechecking.
This mechanism does not infer that an approved requirement has changed.

## Capacity and recovery

The 400-claim budget counts assertions and inferences, including superseded revisions, in the
local and connected account partitions together. A batch used to be dropped wholesale if it did
not fit. A manual confirmation could create revision 401 and make the entire view incomplete.
Only the remaining slots can now be filled. At capacity, new confirmations pause, unaffected
eligible evidence remains usable, and a typed correction can still quarantine its prior assertion.
A source-verified excerpt can be reviewed after freeing space. Without a safe excerpt, send the
change again after making room and review the new link before dismissing the previous one.

The [boundary test](../src/services/project-memory/chat-capture.sqlite.integration.test.ts)
uses service writes to reach 399, admits only one of two proposals, rejects revision 401,
withholds the implicated rule and preserves 397 unrelated eligible entries. The first expanded
test expected establishment after replacing one of two matching claims from **different** Chat
messages. It received DISPUTED. The corrected check preserves this conflict until explicitly
forgetting the independent alternative. A different test advances 41 conversations and verifies
a skipped correction remains reviewable until source deletion. Exact confirmation of an older
proposal also revalidates the linked source, independently of the recent picker.

The [browser case](memory-capacity.browser.ts) preloads 398 synthetic background claims through
the recording service. All remaining actions use normal controls. The first run made room but
timed out opening Review immediately after reload. The button was visible, and the server
received no subsequent review request. The cause is consistent with an early click before client
initialization. Both review entry points now stay disabled until the UI is ready. No test retry
or sleep was added to bypass the failure.

The fresh replay with the same Playwright steps passed. At the [full budget](evidence/project-memory/scale/full.png)
the new source was visible for review, with no replacement action. The engineer forgot one
unrelated synthetic entry, reloaded, verified the old rule was still disputed and explicitly
[confirmed the new seven-day assertion](evidence/project-memory/scale/restored.png). That revision
used the freed slot. The warning is still appropriate at 400.

## Reproduction and gates

Code tested on `codex/unified-project-memory-engine`, starting at
`e2f3d6137e46c8b884222c455cdaf3d8a2d0c348`. Successive implementation commits are
`51cca716` for capture, `397ff3de` for retrieval and the additive SQLite migration,
`919488a6` for evidence changes and `80a98fde75ece44327b89ccdfb111247d10379df` for
capacity, older-message confirmation and validation fixes. Subsequent receipt commits
contain documentation and synthetic evidence only. Reconcile the newer release separately.

Use installed repository dependencies, a throwaway local database and the repository's
controlled web server with Playwright Chromium. Never point this at an existing user workspace.
The runs here used the same provider doubles in a reusable isolated server with current sources
copied in and a new project for each test.

```sh
npx playwright test -c e2e/project-memory.playwright.config.ts --workers=1
npx vitest run --maxWorkers=1 src/services/project-memory src/components/project-memory
npx tsx e2e/memory-scale.ts
```

| Check | Result |
| --- | --- |
| Real Chromium, scripted transport | Seven earlier scenarios green together on the recovery slice. Later shipping and both Topology checks passed together. The correction and ordinary Chat run passed four cases but failed capacity after reload. Capacity passed separately after the UI fix. A further fresh three-case replay on the implementation head passed capacity, C/D recovery and ordinary Chat to Journey including refusal to dispatch after Forget. No single eight-case run is claimed. |
| SQLite, provider, consent, coordinator and UI checks | 196/196 in 18 files during this iteration. After final fixes, 54/54 in 10 focused files. One earlier combined run missed the CURSOR form action under load. The repeat passed all 25 form tests. |
| Production build | PASS. Repeated `npm run build` against the exact implementation head. |
| Scaffold and migration | PASS. Refreshed create-appraisejs, checked changed production copies, validated Prisma schema and all 132 inventory entries. Both trial databases were migrated from scratch. |
| Local gates | PASS. Staged ESLint, Fallow and React Doctor hooks, agent harness, docs links, generated artifacts, coordinator reference, operation drift and projections, release CI structure. React Doctor reported nonblocking suggestions. Hosted CI was not run. |
| Standalone `tsc --noEmit` | FAIL. After correcting memory code types, six diagnostics remain outside this diff. The coordinator analysis SQLite test passes two arguments at line 260 where one is expected. The coordinator project-export test widens action literals to string at lines 60, 64, 67, 68 and 70. Production typechecking excludes test files. |
| Local process journal | BLOCKED. The independent review surfaced alias collisions, tied observations, browser and suite scope and post-capacity recovery issues. The scoring command requires host evidence of the reviewer's effective context boundary. That attestation is unavailable. No bypass or fabricated evidence. |
| Live provider | BLOCKED in cloud. No requests used. Preserve the [Windows handoff](memory-corrections.md#independent-follow-up). |

Independent next work should prioritize the live correction replay, then sample non-English
wording and true synonyms, particularly for divergent labels with no approved link. Measure
the rate of misses on the intended workload. The [later follow-up](memory-history.md) covers
claim pagination and run attribution. Historical results remain outside expected outcomes. No shared organizational store,
scheduled inference or hosted embeddings are implied.
