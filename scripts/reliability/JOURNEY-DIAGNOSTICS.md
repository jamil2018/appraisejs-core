# Journey retry and navigation diagnostics

**Both replays passed. Development logged two destination stream errors.** In this pair, the errors came from two React Server Component (RSC) responses that Chromium abandoned during the ordinary retry reload. Production showed the same type of disconnect without the message. No repeatable product correctness failure emerged. The earlier `continuation.failed` and uncaught `ECONNRESET` remain unexplained. No product or test change was made in this follow-up.

| Observed outcome                                       | [Production](evidence/diagnostic-prod.jsonl) | [Development](evidence/diagnostic-dev.jsonl) |
| ------------------------------------------------------ | -------------------------------------------: | -------------------------------------------: |
| Journey closed, both reports verified, export executed |                                         Pass |                                         Pass |
| Completed scripted work attempts                       |                                            8 |                                            8 |
| Valid reports and evidence receipts                    |                                    2 of each |                                    2 of each |
| Continuations started / paused / failed                |                                    7 / 7 / 0 |                                    7 / 7 / 0 |
| Node incoming requests with reset events               |                                           36 |                                           15 |
| Server output lines with destination error / reset     |                                        0 / 0 |                                        2 / 0 |
| Observed uncaught exceptions / browser page exceptions |                                        0 / 0 |                                        0 / 0 |

## What happened at reload

The fixture waited for the approved retry cycle to exist, reloaded the Journey and verified the retry was still queued before authorizing it. Times below are milliseconds on each replay's clock. Each row traces one Journey RSC GET that had already received HTTP 200 headers by the time Chromium reported cancellation.

| Mode and request | Reload invoked | Browser canceled | Navigation observed | Server closed unfinished | Node reset | Destination error |
| ---------------- | -------------: | ---------------: | ------------------: | -----------------------: | ---------: | ----------------: |
| Production 519   |         61,070 |           61,637 |              61,645 |                   61,647 |     61,648 |              None |
| Development 113  |        115,194 |          117,356 |             117,361 |                  118,273 |    118,274 |           118,278 |
| Development 115  |        115,194 |          117,360 |             117,361 |                  117,376 |    117,377 |           118,266 |

In development, both sockets signaled end within 17 ms of browser cancellation. Each request then had a stream abort indication and the matching request context emitted the destination message. The observer appeared in the stack, and the digest differed from the [original log](evidence/playwright.txt). The original three replays lack request traces, so their exact triggers cannot be confirmed. The development-only output here does not isolate a particular tool or prove production can never emit it.

The replacement documents finished in both modes (520 and 114). The preceding continuation had already paused. The next continuation began at 77,068 ms in production and 145,201 ms in development. Each paused with `NO_ELIGIBLE_WORK`. Both runs preserved the intended mismatch followed by a passing retry.

Closing the reader tab after the second Back action also canceled an in-flight Journey document in each mode (860 and 190). Neither emitted a destination error. Most low-level resets involved prefetch or progress subscriptions. Neither replay reproduced a logged reset, an uncaught exception or a failed continuation. The evidence cannot connect those earlier symptoms to each other or to the destination message. The scope ends with this single pair.

## Scope and method

One sequential pair on the same Linux cloud runner, Node 24.22.3, Next 16.5.3, Playwright 1.61.1 and Chromium. Product sources matched `77db0a51328fc9a533bd16f842fad36c90cd0f46`. Both used the [scoped checkout](../../e2e/scoped-checkout.browser.ts) at `9392f3fb9b66a09329a2c79bef8781330dcf1488` with `APPRAISE_E2E_ORDER_MISMATCH=1` and `APPRAISE_E2E_RETRY=1`. The local demo changes one heading in memory. Each run used its own migrated SQLite file, single server connection, fresh browser and isolated home. No live provider or external target participated.

I used the [disposable app setup](../../e2e/helpers/start-chat-journey-server.mjs) through both provider substitutions, once per mode. I ran `next build` and `next start` first, then `next dev` in the other copy. Both listened on loopback. Only the disposable configs skipped type validation for the doubles. This measures production runtime behavior with scripted providers. The unmodified release build was verified separately in the [original soak](RESULTS.md). A probe import error stopped the initial production test discovery before any Journey existed. Only the corrected pair is counted.

Temporary observation code in the copies added timestamps around existing test steps, Playwright network and tab events, Node HTTP request and response events, and selected server output. It made no calls to cancel requests or induce errors. The server used `APPRAISE_JOURNEY_DEBUG=true` in both modes. A per-request async context tags continuation and diagnostic output when available. A tag associates the log with the originating request context. It cannot establish that the request caused an error. I checked the final database rows separately.

### Reading the evidence

Each JSONL starts with the outcome and counts. All times are milliseconds relative to the first observed browser request in that replay, sampled on the same host. Cross-process notification and observer overhead limit fine ordering. Request rows record the server start in `t`, with other timestamps on that same clock. `id` is a temporary request ordinal. `finish` means Node finished writing. A `close` without a `finish` marks an unfinished response. A request-level `ECONNRESET` is distinct from a logged error or uncaught exception. Browser fields appear only for a unique two-way method and URL match within 100 ms, using ephemeral local comparison keys. `aborted` in a browser row means Chromium reported `net::ERR_ABORTED`.

The extract keeps document requests, continuation contexts, selected Journey API calls, other unfinished responses, navigation around review and retry, and the diagnostic markers. Prefetch and progress stream disconnects are summarized separately. It omits request bodies, headers, dynamic identifiers, query strings, comparison keys and stack traces. The one-pair sample cannot estimate frequency, rule out intermittent failures or measure live model latency.
