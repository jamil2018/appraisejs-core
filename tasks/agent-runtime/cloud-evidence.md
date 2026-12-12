# Ordinary Chat control experiment

Release and reviewed plan both resolved to `8a6707df3a7ca830ce77690de24c5ae743d91e4c`. The control is `eb9392d8c567b8acb66320e0c649ae0a4eb4bdee`. The first opt-in integration is `2c3225087d3ac56caae046c80f4860873afd6c2f`. Use the subsequent race fixes as well.

## A · One-shot control

Linux x64, Node 24.22.3, disposable migrated SQLite. Three synthetic pairs after one discarded harness warmup. Each pair started a fresh Cursor connection service, then reused its verified model catalogue. Every lookup got fresh in-memory child streams and a fresh ACP session. Identical synthetic greeting and exact fixture model each time. The loopback fixture used the ordinary NDJSON handler, send action, native sender and ACP parser under Vitest. It supplied the active project, cache invalidation stub, mock account status and child. No live subscription, profile mount, binary startup, network or model inference was involved. The current verified Grok launcher requires macOS. No account was used.

Elapsed milliseconds from entry to the timed reply action, six successes and zero failures.

| Pair | Catalogue | Account | Models | Reserved | Reverified | Prompt write | First update | Saved |
| ---- | --------- | ------: | -----: | -------: | ---------: | -----------: | -----------: | ----: |
| 1    | cold      |       1 |      3 |       29 |         30 |           31 |           31 |    37 |
| 1    | warm      |       4 |      4 |       66 |         68 |           71 |           71 |    74 |
| 2    | cold      |       1 |      2 |       17 |         18 |           18 |           19 |    22 |
| 2    | warm      |       0 |      0 |       13 |         13 |           14 |           14 |    18 |
| 3    | cold      |       0 |      1 |       14 |         16 |           17 |           17 |    20 |
| 3    | warm      |       0 |      1 |       15 |         15 |           16 |           16 |    22 |

The largest fixture interval was reservation (13–62 ms). The 0–1 ms synthetic response interval says nothing about real network or inference time. The write marker means queued to stdin. Its gap to first update includes buffering, transport, provider work and parsing. Model discovery can produce its own initialize/session pair before models. Repeated profile and launch markers distinguish the intervening local work. No p95, startup-savings estimate or persistent ACP justification. Repeat on an isolated supported host with an independently qualified test subscription and budget before drawing performance conclusions.

## B · Ownership

The opt-in path reserves the reply and its journal row in the same transaction. The existing project-scoped first-send key and request hash decide duplicate ownership. A unique active conversation key rejects overlap. Only the owning project, conversation, reply ID and generation may advance a pending state. A stopped reservation is unsent. After the conservative dispatch transition, the first committed transition out of dispatched wins. A completion writes the final answer and releases the active key atomically. A Stop first commits stopping, which excludes completion, then waits up to one second for explicit confirmation. An unacknowledged cancellation or transport loss is unknown. Aborting a local CLI never proves upstream cancellation. A browser disconnect or timeout can also request local cancellation. The Stop bit is not evidence of human intent or execution consent.

The app never reopens a provider on recovery. A known receipt selects a saved reply by project, conversation and message ID. On restart an unexpired lease is left alone to avoid stealing another server's work. After 185 seconds, scoped reads or the next controlled reservation reconcile an abandoned reservation to unsent and potential dispatch to unknown. No provider history, credentials, process handles, policy grants or raw errors enter the journal.

Each real binding is single-use and retains the existing final account, revision and binary checks. The generation prevents reusing that binding even within a conversation. The four-entry manager exercises idle expiry, invalidation and open coalescing with fakes. Production reusable workers, account change subscriptions, encrypted profile handoff, mounted volume cleanup and host shutdown qualification remain gated. No Journey, structured response, ChatGPT HTTP tool, approval, run consent or evidence dispatch goes through this experiment.

## C · SDK decision

Defer. The [TypeScript SDK authentication guide](https://docs.grok.com/build/agents-window/sdk/typescript#authentication) and published [@cursor/sdk 1.6.0](https://registry.npmjs.org/@cursor%2fsdk/1.6.0) declarations were checked without executing the SDK. The package tarball matched its SHA-512 metadata. Browser login issues a user API key. Disabling storage does not change that mechanism. Independent key-free subscription use, ACP account compatibility and migration are unproved. No dependency, selector, credential request, live prompt or fallback switching was added.

The contract maps an isolated local agent to acquire, a run to send/stream/wait and close to teardown. A void cancel result cannot satisfy confirmed cancellation. Require an independent terminal receipt. Empty tools and setting sources, no MCP or custom tools, denied approvals and network containment all need enforcement tests. The inspected package needs Node 22.13 or newer, about 25.3 MB unpacked plus dependencies and platform-native code. Verify macOS and Linux x64/arm64 and Windows x64 distribution, signatures, offline startup and [redistribution rights](https://cursor.com/terms-of-service) independently. Do not proceed to R11 until these gates and the matched live controls pass.

## D · Other transports

Claude Code retains its signed, private one-shot sender. A refreshed Keychain token and a successful live turn both need supported hardware and a test subscription. R13 stays closed. Native Codex [RPC transport](../../src/lib/quality-journey/codex-app-server/rpc-transport.ts) owns request IDs, delivery watermarks and a transport incarnation. Its thread/start and thread/resume would require explicit scoped acquisition, turn/start a durable dispatch and turn/interrupt an independent terminal receipt. Keep child custody and sealed outcomes in the existing Journey subsystem. RPC fixture failures and backpressure checks do not qualify live resume or interrupt. ChatGPT continues using HTTP and project-scoped typed tools.

## Validation scope

The reviewed pre-commit races were corrected at `6829eaacf6027b7cb724cefb70aeea520bebaad6` and `99d104d9214ded5e4f29a63e96b4893175d531b1`. The latter is the tested runtime source. The generated scaffold and graph commits do not change that source.

- On Node 24.22.3, the 51-file Vitest selection below passed 471 tests. Only the opt-in macOS Seatbelt and real pinned Codex launcher checks were skipped. The SQLite suite includes the explicit fake acknowledgment barrier, refresh by ID, late result, completion before Stop, Stop while a completion is paused, expiry, account replacement, invalidation, duplicate first sends and unknown after potential acceptance. The 61 RPC cases include two disposable transports with independent resume and interrupt fixtures. There was no live Codex thread.
- On the HTTP fixture an interrupted fresh send after the first ACP update, a duplicate request and a late release produced one dispatch and one saved unknown. The active project resolver and cache invalidation were stubbed for the test handler. The browser and CLI profile were not used for this HTTP-only case.
- Both managed Journey qualification and recovery fixture suites passed all 20 checks. They exercise local gates only. Existing ChatGPT typed-tool and native denied-tool coverage ran in the main selection.
- All 120 migrations applied to disposable storage, including preservation and authority checks. The generated blank and starter SQLite databases contained zero project, conversation-message or chat-turn rows. The first scaffold run inherited a test database override and failed. The successful repeat used its own temporary workspace database.
- Graphify 0.9.129 changed graph representation. An incremental rebuild duplicated source paths, so the final source graph came from a clean full AST build. The Prisma generator wrote the schema graph. Its HTML root option failed against relative paths, so the tree renderer ran from the Prisma directory using that generated JSON. No manual graph edits.

```sh
npx vitest run --maxWorkers=2 --testTimeout=45000 --hookTimeout=90000 \
  src/services/provider-connection/ src/services/conversation/ src/actions/conversation/ \
  'src/app/(base)/conversations/' src/lib/quality-journey/codex-app-server/rpc-transport.test.ts
node --test scripts/tests/managed-journey-provider-qualification.test.mjs \
  scripts/tests/managed-journey-recovery-qualification.test.mjs
npm run validate:migrations
```

R06 and R15–R18 remain partial. Full repository CI, independent live qualification, owner-free credential lifecycle on supported platforms, standalone installation, full feature rollback and independent promotion review remain open. No packaged build, release or default change.

## Production build and browser

The ordinary production Next build at runtime source `99d104d9214ded5e4f29a63e96b4893175d531b1` passed with a 10 GiB Node heap limit after restoring locked dependencies and clearing stale generated route types. Earlier attempts hit missing packages, heap exhaustion and obsolete generated route references. Turbopack reported 18 broad file-pattern warnings. TypeScript, changed-file ESLint and formatting checks passed. The production server started against disposable SQLite with the flag unset. Firefox opened the normal conversation page directly, then exercised that build through a loopback proxy with the fixture POST handler described above. The managed browser failed to initialize and local Chromium could not start its sandbox. Playwright 1.61.1 used headless Firefox with default sandbox settings.

One sample each on the same synthetic existing thread, in the order shown. A test-only observer counted two animation frames after the first visible preview or interruption update. This approximates paint and does not measure physical display time.

| Path             | Enter to preview (ms) | Stop to feedback (ms) |
| ---------------- | --------------------: | --------------------: |
| Default one-shot |                   114 |                    24 |
| Opt-in one-shot  |                    84 |                    22 |

On the opt-in run the fake child held its terminal result after the preview. Stop showed interruption. Reload while held showed unknown. Releasing the late result and reloading again preserved that outcome in SQLite with Stop requested and exactly one dispatch. Browser coverage used an existing conversation. New-thread duplication was exercised separately over HTTP and SQLite. Switching the fixture back to the default path produced a successful send with unchanged journal counts (one completed, two unknown). These are functional checks only. The proxy, observer and fake child were temporary test infrastructure. No live latency comparison or full installation rollback is established.
