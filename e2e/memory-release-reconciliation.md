# Project Intelligence after the 1.0 package changes

This review merge includes the eight release commits pending in the
[previous preflight](memory-release-review.md). Pin the merge commit itself for Windows.

- First parent `3164ab3fd7f7cd8f1e054f50acd6f49ef8e09520` carries the accepted memory review.
- Second parent `ab3d0299ed2a6fdbc783b80d3d13c3fdb2a205ff` carries #410 and #414.
- Relative to `af0ea9bfdcc61891ecebfbedc93049a4b6c65a54`, the 220 review paths and
  31 release paths have no overlap. The staged tree matched the respective parents on
  every one. Only this receipt was added. No unrelated branch was incorporated.

The 41 focused checks and five scripted Chromium workflows remain receipts on the
first parent. The controlled C and D automatic capture run is separate from dispute
withholding and manual recovery. None establishes live provider behavior.

## Complementary checks on the combined tree

| Check | Evidence |
| --- | --- |
| Installation | Root offline clean-install dry run resolved 1,027 packages. Reused the existing root install for compilation. A clean create-appraisejs install, TypeScript build, all 11 installer tests and the installed-version CLI scenario passed. Both compiled CLIs reported 1.0.0. |
| Compatibility | On a synthetic legacy ledger with just the first migration, both startup and migration refused and the file digest stayed identical. On the canonical 130-migration prefix, startup required an upgrade without changing the digest. Explicit migration applied the last three and retained the synthetic project. This did not exercise a real 0.4 database. |
| Fresh storage | Fresh migration and the two previously generated blank and Starter databases each had 133 applied migrations, empty memory tables, successful SQLite integrity checks and zero foreign key errors. Fresh migration created no projects. |
| Parity and build | 67 affected generated counterparts matched their sources byte for byte. Migration inventory, artifact policy, documentation links and production build passed. Production startup on a blank copy synchronized 127 unchanged definitions, reached Ready and redirected / to project selection (HTTP 307) on loopback. |
| Memory | Six selected checks passed across split runs. Five passed initially. The exact-account, scope and revocation check exceeded SQLite's 5,000 ms transaction limit at 5,308 ms during concurrent work and passed unchanged alone after compilation. |

To repeat the memory spot checks, use the [preflight setup](memory-release-review.md)
and run separately from the build on disposable storage.

```sh
npx vitest run --maxWorkers=1 --testTimeout=90000 src/services/conversation/chatgpt-{project-continuation,reply-provider}.test.ts src/services/project-memory/{consent.test,chat-capture.sqlite.integration.test}.ts -t 'accepts a single local capture|finishes the reply when a discovery|correct or drop|records deduplicated provisional|holds only the exact account|prevents provider dispatch'
```

## Windows gate remains open

Use this exact review commit with a fresh, isolated synthetic project on loopback,
ordinary ChatGPT gpt-6.1-sol and the [verbatim A–D inputs](memory-corrections.browser.ts).
Count all actual requests including catalog, title, HTTP, WebSocket and retries.
26 of 40 were already used. Stop before exceeding 14 more or on an unresolved mismatch.
No live calls were made in this reconciliation.

1. Send A (`initial`). Check three assertions and one uncertain inference, all provisional.
   Confirm only the archive and filter assertions.
2. In a fresh Chat send B (`correction`). Verify three grounded entries, disputed old
   exclusion and withholding in Journey. Explicitly approve the curator-only replacement.
3. In another fresh Chat send C (`revision`). Record the three automatic candidates and
   source links before intervention. Resolve a possible restatement with Keep original
   assertion only if it really matches confirmed B.
4. In another fresh Chat send D (the selected categories reset sentence verbatim).
   Require one automatic provisional correction. Inspect a fresh /catalog Journey selector
   before review. The old filter persistence rule must be ineligible, B must remain
   available and the predecessor history must remain inspectable.

Record actual request counts, source IDs, tiers and any rejection or omission separately
from human recovery. Recovery alone cannot pass automatic capture. No execution verdict,
live qualification or permission to land follows from these controlled checks.
