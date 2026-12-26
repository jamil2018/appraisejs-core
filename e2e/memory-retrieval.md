# Local memory qualification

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
