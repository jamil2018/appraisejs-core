# Appraise 1.0 reliability soak

Tested release source `77db0a51328fc9a533bd16f842fad36c90cd0f46` on one Linux 6.18.64 cloud runner with a four-core quota and 16 GiB memory. Node 24.22.3, Next 16.5.3, Prisma 6.19.3, Playwright 1.61.1 and headless Chromium 149.0.7827.55. Reinstalled dependencies from both lockfiles because the preloaded versions differed. The production build passed, including TypeScript. No release code changed.

## Production result

**Pass** in 679.7 seconds including setup. Thirty distinct independent runs produced 30 reports and 30 execution receipts. All 120 expected scenario executions and 240 steps passed. All 120 expected target GETs matched the requested catalog and product. No browser page exceptions, HTTP errors or unexpected failed requests were recorded. The two concurrent Chromium readers passed 100 list loads and 20 report reads across distinct projects.

The paused Journey resumed after a clean server restart, with unchanged stage and state hash, version 0 → 2, and one pause and one resume event. Fresh contexts reopened one prior report per size in 864, 627 and 595 ms. Start and restart through the readiness request took 5.06 and 7.43 seconds. These are single observations with an uncontrolled OS cache. The small catalog was the first one visited on the initial process. The repeat ran large first after recovery and report reads.

### Observed latency

All values are milliseconds. Percentiles use nearest rank. The per-size columns are medians over both rounds. See [per-round distributions](evidence/production-summary.json) for the first sweep and all individual routes.

| Activity                                  |   n |  Small | Medium |  Large | Overall p50 |    p95 |    Max |
| ----------------------------------------- | --: | -----: | -----: | -----: | ----------: | -----: | -----: |
| Modules                                   |  30 |    245 |    327 |    486 |         351 |    691 |    785 |
| Test suites                               |  30 |    363 |    454 |    670 |         553 |  1,149 |  1,366 |
| Test scenarios                            |  30 |    359 |    391 |    569 |         498 |    880 |  1,025 |
| Test runs                                 |  30 |    266 |    322 |    340 |         340 |    813 |  2,048 |
| Reports list                              |  30 |    276 |    262 |    347 |         307 |    751 |    866 |
| Chat submission to visible verdict        |  30 | 13,773 | 13,374 | 13,687 |      13,687 | 17,709 | 20,388 |
| Open run report                           |  30 |    302 |    317 |    413 |         404 |    881 |  1,277 |
| Reload report                             |  30 |    342 |    420 |    453 |         397 |  1,370 |  1,521 |
| Completed cockpit                         |   6 |    521 |    474 |    785 |         521 |    858 |    858 |
| Two concurrent readers, lists and reports | 120 |        |        |        |         607 |  1,235 |  1,582 |

Warm list observations pooled across routes measured 378 / 866 / 2,048 ms (p50 / p95 / max, n=150). The large suite list had the highest warm median in both rounds. Under two readers, the large scenario list had a 1,002 ms median. The isolated 2,048 ms small run-list load did not repeat. There was no specified SLA or prior-version comparison, so these are profiling leads.

| Project | Modules / suites / scenarios | Chat p50 baseline → repeat | Open report p50 baseline → repeat |
| ------- | ---------------------------- | -------------------------: | --------------------------------: |
| Small   | 2 / 4 / 16                   |            14,095 → 13,204 |                         695 → 277 |
| Medium  | 10 / 50 / 200                |            13,361 → 13,743 |                         317 → 325 |
| Large   | 32 / 320 / 1,280             |            14,323 → 13,687 |                         413 → 418 |

Each round has five runs per project. Each submission selected four read-only scenarios on one worker. Recorded attempt creation to start measured 242 / 397 / 481 ms. Start to completion measured 7,374 / 9,719 / 10,836 ms. These adjacent intervals cover part of the chat request. No queued runs remained. The application made 30 chat submissions, 762 conversation presence requests across all navigation and 6 progress reads. Each sampled completed cockpit made one progress read before its finished count was visible and none over the next 3.6 s. The chat timing includes orchestration, browser execution and result rendering. It contains no model inference.

### Resources and evidence growth

![Memory and disk samples across baseline, restart and repeat](evidence/production.svg)

| Measure                                         |     p50 |     p95 |     Max |
| ----------------------------------------------- | ------: | ------: | ------: |
| Cgroup CPU cores used per sampling interval     |    1.68 |    3.57 |    3.98 |
| Cgroup anonymous memory, MiB                    |   1,518 |   1,834 |   2,111 |
| Production server RSS, MiB                      |     663 |     748 |     780 |
| Experiment directory growth per run loop, bytes | 161,716 | 193,729 | 244,659 |

The cgroup used 1,226.6 CPU seconds, averaging 1.80 cores. The server reached 734 MiB before restart. After restarting with the largest project first, it ended the three five-run blocks at 742, 746 and 745 MiB. The samples show drops and a higher second-process plateau. This bounded run cannot establish a leak or long-term stability. No memory or disk stop condition triggered. The lowest observed free disk space was 27,539 MiB.

The SQLite file grew from 7,438,336 to 8,896,512 bytes after seeding. The experiment directory grew from 7,440,089 to 12,426,197 bytes, including retained evidence, app logs and measurement records. It excludes shared build artifacts, browser cache, and symlink targets. Next emitted a startup warning about ignoring the parent lockfile for tracing because HOME is isolated under the repository. The production build used the root lockfile.

## Scripted Journeys

The [initial test failure](evidence/before-test-fix.json) occurred after the corrected retry passed and the report history was verified. The existing export check waited 30 seconds for **Test preparation** on a closed Journey's default page, which displays **Journey Report**. The test now follows **View Journey timeline** before opening preparation. This is a test navigation correction. The product and its export checks are unchanged.

The [second attempt](evidence/inside-shell-sandbox.json) reached the correct download but the exported program returned `ERROR`. A separate launcher check reproduced a Chromium sandbox failure inside the restricted shell. The identical launcher worked directly on the same cloud host. Replays use that host with Chromium sandboxing enabled for the exported program. The two preliminary attempts are retained separately and excluded from timed results. The first overlapped pilot work.

**Functional pass with development-server diagnostics.** All three fresh replays passed after the test correction on the host. Each closed one Journey, recorded eight completed scripted work attempts, kept the failed and passed cycles, reopened both reports, and executed the exported Playwright check. Six distinct report IDs and six distinct receipt hashes passed verification. Total wall time was 917.94 s. Median / p95 / maximum were 303.71 / 321.27 / 321.27 s per full replay. Times include Next development compilation, browser automation, fixtures and teardown. They cannot predict model response times.

| Replay | Whole replay (s) | Intended mismatch (s) | Approved retry (s) | Evidence   |
| ------ | ---------------: | --------------------: | -----------------: | ---------- |
| 1      |           303.71 |                 14.70 |              21.21 | Both valid |
| 2      |           292.90 |                 14.72 |              23.50 | Both valid |
| 3      |           321.27 |                 13.75 |              29.72 | Both valid |

Cycle times above are TestRun start to completion. The cgroup used 2,798.3 CPU seconds, averaging 3.05 cores. Anonymous memory measured 2,724 / 3,333 / 3,601 MiB. Retained replay data totaled 16,125,318 bytes at the last checkpoint. Individual development-server RSS was unavailable. No cgroup OOM event or guard stop occurred.

### Findings in priority order

1. **Development-server diagnostics.** Every passing replay logged a destination stream error (digest `1167113682`). Replay 3 also logged `continuation.failed` with `UNEXPECTED` and an aborted connection reported as an uncaught exception. All eight work attempts still completed and both results were valid. The [server output](evidence/playwright.txt) does not establish a shared cause. A [paired production and development follow-up](JOURNEY-DIAGNOSTICS.md) traced two new development messages to canceled responses during reload. Both replays passed. The earlier failed continuation and uncaught reset remain unresolved.
2. **Fixed the obsolete test navigation** in [the scoped checkout test](../../e2e/scoped-checkout.browser.ts). The original failure and the separate launcher limitation are documented above. No assertion was removed.
3. **Profile large catalog reads if latency warrants it.** Compare suite list query, serialization and browser rendering costs with a larger sample. The measurements do not prove a product regression or resource leak. No product optimization was made.

These checks cover one Linux host, synthetic data, one browser family, local loopback and read concurrency. They do not test simultaneous execution writers, crash recovery during active execution, live services or long-duration saturation. The diagnostics prevent a clean-log claim. The pass applies to the specified correctness checks only.

## Reproduce

Follow [the run instructions](README.md). To check the retained [production events](evidence/production.jsonl) and [scripted events](evidence/journeys.jsonl) from the repository root, run the following commands.

```sh
evidence=scripts/reliability/evidence
node scripts/reliability/check.mjs "$evidence/production.jsonl" "$evidence/journeys.jsonl"
node scripts/reliability/chart.mjs < "$evidence/production.jsonl" | cmp - "$evidence/production.svg"
```

The JSONL metadata records the release checkout HEAD before the test-only change was committed. The post-fix replays used the timeline navigation update. For the repository complexity check, that conditional moved into the existing export helper and the runner extracted measurement and seeding helpers after collection. A final production pilot across all three sizes and a fresh Journey pilot passed after extraction. These shorter checks overlapped and were excluded from the reported measurements. The production build used the pinned source. The [Journey summary](evidence/journeys-summary.json) and production summary contain per-command results. Routine test logs and synthetic databases remain in ignored local experiment directories.
