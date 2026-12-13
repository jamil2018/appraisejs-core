# Local Chat runtime evidence on macOS

Local review on 13 December 2026, based on `cf3fef9d` with the local Chat routing changes in both builds. The second build also includes the local Grok Build transport changes. Both runs used the production Next.js server on the same Mac, the same isolated project, the same signed-in Grok Build Auto selection, and `APPRAISE_CHAT_CONTROL=1`. These measurements predate the universal bus. The [operating guide](../../docs/chat-project-tools.md) covers the current dispatch policy.

## Live results

Eight sequential requests used the ordinary streaming Chat endpoint and the same synthetic one-word response task. Each had a fresh idempotency key. Five conversations held eight completed journal entries. Every response returned HTTP 200 with the expected text. First text measures the time from starting the local HTTP request until the first text delta. Completion measures time until the response stream closed. Both include network and provider time and exclude browser rendering.

| Build                | Conversation | First text (ms) | Complete (ms) |
| -------------------- | ------------ | --------------: | ------------: |
| Previous, one-shot   | New A        |          17,730 |        19,462 |
| Previous, one-shot   | Continue A   |          16,098 |        17,486 |
| Previous, one-shot   | New B        |          17,594 |        18,995 |
| Updated, server cold | New C        |          39,488 |        40,684 |
| Updated, warm        | Continue C   |           5,998 |         7,375 |
| Updated, warm        | New D        |           6,587 |         7,798 |
| Updated, warm        | Continue D   |           5,905 |         7,099 |
| Updated, warm        | New E        |           5,406 |         6,631 |

The previous server was already running with its model catalogue available. Median first text went from 17,594 ms over three one-shot sends to 5,951.5 ms over four warm sends, a 66.2% reduction. Median completion went from 18,995 to 7,237 ms, a 61.9% reduction. Including the first cold request, the updated medians were 5,998 and 7,375 ms. The first request after restart spent 24,622 ms preparing the account and model catalogue. There is no matched cold restart baseline.

The server recorded account and model preparation below one millisecond on all four warm sends. A process sample showed the same supervised worker across the last conversation switch. The bundled server log did not expose all inner ACP timing markers. These observations establish process reuse and end-to-end timings, without identifying a particular upstream TCP connection. The small sequential sample cannot isolate changes in provider load, predict tail latency or measure longer prompts.

## Local transport check

A separate offline check ran 15 cold/warm pairs with the production transport and a local Node subprocess answering ACP frames immediately. Thirty prompts used 15 processes. Median first text was 113.78 ms cold and 0.23 ms warm. This fixture isolates local process and protocol overhead and excludes real CLI startup, account verification and inference.

The focused suite covered fresh sessions, duplicate session rejection, stale updates, account changes, cancellation, dead processes, concurrent sends, rotation, and idle teardown. The local production build succeeded. No package or release qualification was performed.

After the final prompt, the supervised process and both observed helpers exited at the two-minute idle limit. The count of mounted Grok profile volumes fell from one to zero. No Chat turn remained active. The new Chat page returned HTTP 200 with the updated build ID after cleanup. Live sign-out, cancellation and long-running load were outside this eight-prompt sample. All four warm replies exceeded the proposed five-second first-text target.

## Follow-up cold-start experiment

On the same Mac and review project, six more Grok Build Auto chats used the same one-word task. Each trial restarted the production server, checked its static logo endpoint and immediately sent one message in a new conversation. The baseline includes the warm transport implementation above. The updated server can also reuse a verified release archive and claim the process used for model discovery. All six replies returned HTTP 200 and the expected answer. Five intervening restarts discarded the in-memory model catalogue and previous worker.

| Build                          | Server ready (ms) | Send to first text (ms) | Send to completion (ms) |
| ------------------------------ | ----------------: | ----------------------: | ----------------------: |
| Baseline 1                     |             3,151 |                  47,117 |                  48,312 |
| Baseline 2                     |             2,593 |                  51,364 |                  52,608 |
| Baseline 3                     |             2,484 |                  54,723 |                  55,989 |
| Updated 1, empty archive cache |             2,572 |                  41,413 |                  42,636 |
| Updated 2, retained archive    |             2,825 |                  23,940 |                  25,209 |
| Updated 3, retained archive    |             3,004 |                  24,412 |                  25,727 |

Median time from Send to first text fell from 51.364 to 24.412 seconds (52.5%). Median completion fell from 52.608 to 25.727 seconds (51.1%). Counting server launch as well, the median wait until first text fell from 53.957 to 27.416 seconds (49.2%). Static server readiness alone took 2.593 seconds before and 2.825 seconds after at the median.

The first updated run downloaded a 168,854,928-byte archive. Its modification time stayed unchanged during both subsequent trials. With the archive retained, first text took 24.176 seconds at the median. Server timings put account and bundle preparation at about 7.3 seconds, followed by about 10 seconds for model discovery. Release metadata checks, validation and model discovery still run after a restart. A fresh install or changed release still requires a download. These six sequential observations include network and inference variation and do not estimate tail latency. The earlier 39.488-second cold observation came from the separate warm-reuse experiment.

## Tab-aware retention on 13 December 2026

The control-enabled local server used the same Mac, project, account, Auto model and streaming Chat endpoint for three fresh conversations per build. Each prompt requested only READY. All six returned HTTP 200 and the expected answer. Times in milliseconds start at the local client request and exclude browser paint.

| Request                     | Before first text | After first text | Before completion | After completion |
| --------------------------- | ----------------: | ---------------: | ----------------: | ---------------: |
| Initial                     |             18828 |             8486 |             20046 |             9698 |
| After 155 seconds idle      |             19393 |             6104 |             20640 |             7380 |
| Immediate next conversation |              9556 |             5887 |             10770 |             7074 |

The baseline worker disappeared between 115 and 125 seconds. The new worker kept the same process ID through both subsequent prompts with the real Chat page open. After the pause, the dispatch event moved from 17265 to 3916 ms. Time from dispatch to first text was 2128 and 2188 ms respectively. The first request had different starting conditions because the refreshed page had already initialized model discovery on the new build. Local tests overlapped some baseline requests. One observation per condition, varying system load and provider latency limit the comparison.

Mean summed resident memory covers the server and descendants at 125, 135, 145 and 155 seconds. CPU is the change in cumulative process time over those 30 seconds as a percentage of one core, rounded from centisecond counters. The browser is excluded.

| Component                | Before MiB | After MiB | Before CPU | After CPU |
| ------------------------ | ---------: | --------: | ---------: | --------: |
| Next server              |      149.8 |     407.6 |      0.03% |     0.13% |
| Grok process and helpers |          0 |     294.9 |         0% |     0.03% |
| Total                    |      149.8 |     702.5 |      0.03% |     0.17% |

The server's resident set varied independently across runs. Summed RSS can count shared pages more than once and does not isolate incremental physical memory. Two-hour rotation, last-tab expiry, recovery and logout were covered with simulated clocks and fixture processes. This live run did not exercise a real sleep cycle or prove continuous upstream socket reuse.

## Empty session preparation and provider checks

On December 13, 2026 the local production server received two short READY prompts per available provider on each build. Each used a fresh conversation in the isolated review project, with a 4.5-second pause between the provider's two requests. The provider picker showed Grok Build Auto and ChatGPT GPT-6.3 Astra as available. Claude Code was unavailable on the host. No Claude prompt was sent. All eight live requests returned the expected answer with HTTP 200.

Times in milliseconds run from the client request to the dispatch activity, first displayable text and end of the stream. The client used the Chat streaming endpoint. Browser rendering is excluded. For the original ChatGPT implementation, the first displayable text arrived at settlement. The newer path can emit validated text before local persistence. It still withholds speculative tool-enabled prose.

| Provider   | Build    | Request | Dispatch | First text | Complete |
| ---------- | -------- | ------: | -------: | ---------: | -------: |
| Grok Build | Previous |       1 |     3897 |       7751 |     8946 |
| Grok Build | Previous |       2 |     4285 |       5990 |     7216 |
| Grok Build | Updated  |       1 |     3092 |       6795 |     8071 |
| Grok Build | Updated  |       2 |     1508 |       4044 |     5282 |
| ChatGPT    | Previous |       1 |     1088 |       4182 |     4183 |
| ChatGPT    | Previous |       2 |     1004 |       4357 |     4357 |
| ChatGPT    | Updated  |       1 |      548 |       2532 |     2535 |
| ChatGPT    | Updated  |       2 |      112 |       3400 |     3404 |

Mean time to first text fell from 6.87 to 5.42 seconds for Grok Build and from 4.27 to 2.97 seconds for ChatGPT. Both Grok traces confirmed use of a prepared session. The second trace spent 1465 ms verifying the account and runtime, then wrote the prompt 1 ms after verification. The updated server began with picker discovery, while the previous server had a previously used worker. These small samples include provider and network variability. They do not establish typical latency, multi-read latency or a tail percentile.

The final follow-up changes share picker cache entries across Next modules, reuse a verified discovery identity for Grok preparation and remove a failed spare from the idle slot. Those changes were covered by automated tests without further live prompts. In the Claude fixture, two consecutive sends required three status checks, down from four, with a changed account blocked before the third send. This measures command counts only.

## Claude Code after sign-in

On December 13, 2026 the review app showed Claude Code connected with Opus as the default selection. Four new conversations used the same READY task, project, streaming endpoint and 4.5-second pauses as the preceding experiment. Each returned HTTP 200, the expected text and a successful result. Model discovery had already run in the picker. The first request measures the first send in this sequence, not a fresh installation or server startup.

| Request | Dispatch (ms) | First text (ms) | Complete (ms) | Final verification (ms) |
| ------- | ------------: | --------------: | ------------: | ----------------------: |
| 1       |          8117 |           11877 |         11936 |                    3674 |
| 2       |          4653 |            8171 |          8216 |                    3743 |
| 3       |          4607 |            8584 |          8622 |                    3669 |
| 4       |          4589 |            8339 |          8371 |                    3641 |

Mean first text was 9.24 seconds overall and 8.36 seconds on requests 2–4. Those three requests averaged 4.62 seconds to dispatch and 3.75 seconds from dispatch to text. The final account and runtime check overlapped executable resolution and averaged 3.68 seconds within the dispatch interval. This is a server-side interval, not extra elapsed time. The cached model list took at most 1 ms after account preparation.

For comparison the earlier optimized Grok Build Auto and ChatGPT GPT-6.3 Astra runs averaged 5.42 and 2.97 seconds to first text respectively. Those runs used two requests each on the preceding build before final cache and sign-in adjustments. This small, non-simultaneous comparison measures Appraise's end-to-end Chat path for a one-word answer. It cannot isolate model inference speed or quantify Claude's improvement over an unoptimized build.

## Two-second response target

December 13, 2026. Reanalysis of the updated READY trials above, with no additional live prompts. Times are means in milliseconds from the local Chat endpoint, rounded to the nearest millisecond. The working activity marks dispatch. First text excludes activity indicators and precedes browser paint.

| Provider    | Trials | To dispatch | Dispatch to first text | Total to first text | Total to completion |
| ----------- | -----: | ----------: | ---------------------: | ------------------: | ------------------: |
| ChatGPT     |      2 |         330 |                   2636 |                2966 |                2970 |
| Grok Build  |      2 |        2300 |                   3120 |                5420 |                6677 |
| Claude Code |      4 |        5492 |                   3751 |                9243 |                9286 |

Zero of eight trials delivered text within two seconds. Holding the later interval constant and removing all time before dispatch would bring one of eight under the target. The later interval includes transport, CLI startup where applicable, provider work and output handling. ChatGPT with tools holds text until the terminal event so that tool calls can be checked before showing an answer.

### Offline measurements

- Claude CLI 2.1.332 accepted a stream-json initialize request in 292, 190 and 180 ms with an empty profile. Each process waited two seconds for input and exited cleanly on stdin close. This establishes idle readiness only. Authenticated latency and connection reuse remain unverified.
- Staging a 366 MiB Claude executable took 205–210 ms for copying and permissions. Median SHA-256 time across three trials fell from 203 ms with 64 KiB reads to 159 ms with 1 MiB reads. All paired digests matched. This small saving may overlap other checks.
- A read-only SQLite count of active test cases scoped to the review project took 3.51 ms on the first query and a median of 0.0045 ms over 100 repeats. This excludes Prisma, authorization, routing and rendering.

### Next experiments

Measure first provider text, first validated text and browser paint separately. Test a single-use empty Claude worker and overlap account preparation with idle time while retaining final identity checks. For Grok, focus on verification time before writing to the prepared session. For ChatGPT, compare tool-free streaming with verified tool-enabled replies. Compare faster available models with explicit user selection. Offer an explicit project-scoped local count for users who want an immediate answer without provider routing.

## Catalogue and slash command review

On December 13, 2026, the isolated review app ran build `zuinUAnHxsfsIbIwi78Px` on port 48693. A fresh conversation for each prompt used the normal streaming Chat endpoint. Each provider received a one-word READY request, a `/scenarios` question asking for a number, and a request for an unsaved module draft through the authoring catalogue. Results are individual observations in milliseconds from submission, excluding browser paint. The agent time excludes empty deltas and is measured from submission, including time spent on the local lookup.

| Provider         | READY first text | READY complete | Local count | Agent count text | Count complete | Discovery review card |
| ---------------- | ---------------: | -------------: | ----------: | ---------------: | -------------: | --------------------: |
| Grok Build Auto  |             8456 |           9703 |          15 |             6322 |           7552 |                 16715 |
| Claude Code Opus |            11651 |          11702 |          17 |             8165 |           8205 |                 16882 |

Both providers produced the expected answer and discovered the authoring tools. Appraise offered a local review link. The Grok card opened the module editor with Demo prefilled. No module was saved. The local count appeared before provider dispatch in both tests. ChatGPT required access renewal and the initial attempt was rejected before dispatch. No ChatGPT inference timing was obtained on this build.

The two-second target was met for the local observation only. For the count question, Grok completed verification at 1456 ms and wrote the prompt at 3874 ms. Its transport was warm but its ACP session was not prepared for that request. Claude's verification interval ran from 445 to 4144 ms. The initial READY trials were slower than the earlier small-sample means. These runs have different startup and browser-presence conditions. They do not establish a latency improvement for model replies. The separate executable digest microbenchmark measures only hashing.

The follow-up build preserves the selected model during local commands, handles disconnected command retries and removes a duplicate rejection condition. The six native benchmark questions were not repeated.

## Matched routing review on 13 December 2026

The exact prior review build `mf_0mWjXcQvaOAxnAfgwH` and updated build `xvi6B49kbItZbdo_w33mu` ran sequentially on loopback port 48693 in the same isolated project. Each had a browser tab open. The updated build used the local changes over `cf3fef9d`. All three providers were signed in. The streaming endpoint received one fresh conversation per trial. Timings in milliseconds start at submission and exclude browser paint. First text means the first nonempty answer delta or the settled answer when no delta appeared. End means stream completion. Local count output is measured separately.

| Provider and prompt                         | Prior first text | Updated first text | Prior end | Updated end |
| ------------------------------------------- | ---------------: | -----------------: | --------: | ----------: |
| Grok Build Auto READY                       |             5492 |               5665 |      6927 |        6945 |
| Claude Code Opus READY                      |            11631 |               9399 |     11672 |        9436 |
| ChatGPT GPT-6.3 Astra READY                 |             2375 |               3918 |      2380 |        3920 |
| Grok Build Auto to Composer 2.5 summary     |             4241 |              23743 |      6429 |       26520 |
| Claude Code Opus to Haiku summary           |             8062 |               8312 |     11748 |        9543 |
| ChatGPT GPT-6.3 Astra to GPT-6 Luna summary |             1931 |               1139 |      2490 |        3954 |

The same one-word prompt stayed on each primary. The updated tests enabled delegation with one worker. Only the updated build routed `/scenarios summarize` to a secondary. The verified local zero count appeared in 19, 17 and 19 ms before and 19, 16 and 16 ms after, in Grok, Claude and ChatGPT order. The Grok switch used a cold transport. Session creation finished at 15,746 ms and the prompt was written at 20,345 ms. Claude reached the READY reservation at 424 ms versus a prior client waiting event at 3,802 ms. ChatGPT dispatched READY at 84 ms and withheld provisional tool-enabled text until validation. Single trials include differences in warm state, answer length and provider load.

One additional checkout-risk delegation request per provider tested the new feature. ChatGPT confirmed one worker and returned a recommendation in 11,684 ms. Claude confirmed one worker and finished in 33,788 ms, but the synthesis incorrectly denied delegation despite the recorded worker and synthesis stages. Grok ended unconfirmed at 22,181 ms with no worker-start event. No retry was sent. The previous build lacked delegation.

## Paired sessions and delegation follow-up on 13 December 2026

The isolated review project on port 48693 switched from `xvi6B49kbItZbdo_w33mu` to `GDXZ8XKiKnIQexq04ti_e`. The previous section's updated-build trials are the baseline. Nine fresh conversations repeated the same prompts and model pairs through the production Chat streaming endpoint with a browser tab open. The three tasks were a one-word READY reply, `/scenarios summarize` and a checkout retry risk analysis with one worker. Both builds had routing and delegation enabled. No retries were sent.

Times are milliseconds from submission. First answer excludes local observations, worker text, progress and empty deltas. When no text streamed it uses the confirmed answer at settlement. End measures the full response stream. Browser rendering is excluded. Each cell represents a single trial.

| Provider and task                            | Previous first | New first |    Previous end | New end |
| -------------------------------------------- | -------------: | --------: | --------------: | ------: |
| Grok Build Auto READY                        |           5665 |      7072 |            6945 |    8331 |
| Grok Build Composer 2.5 summary              |          23743 |      6525 |           26520 |    9435 |
| Grok Build Auto with Composer 2.5 worker     |    Unconfirmed |     41346 | Failed at 22181 |   41346 |
| Claude Code Opus READY                       |           9399 |      5319 |            9436 |    5365 |
| Claude Code Haiku summary                    |           8312 |      6224 |            9543 |    7333 |
| Claude Code Opus with Haiku worker           |          33788 |     22318 |           33788 |   22318 |
| ChatGPT GPT-6.3 Astra READY                  |           3918 |      3136 |            3920 |    3137 |
| ChatGPT GPT-6 Luna summary                   |           1139 |      3440 |            3954 |    4222 |
| ChatGPT GPT-6.3 Astra with GPT-6 Luna worker |          11681 |      8846 |           11684 |   10174 |

All nine updated requests returned confirmed answers. All three delegations had worker and synthesis events, saved worker labels and substantive results. Claude's previous contradictory claim was absent. Local scenario counts arrived at 16 ms for Grok, 18 ms for Claude and 22 ms for ChatGPT. No first agent answer met two seconds.

- Grok reused the process across all model changes. Routed summary dispatch moved from 20,345 ms to 3,793 ms with a prepared session. READY reused the process but created a session on demand, unlike the prepared baseline. All three delegation dispatches claimed prepared sessions and still waited for in-flight preparation.
- Claude READY verification took 3,801 ms versus 4,024 ms previously. The post-verification interval before provider text fell from 4,940 to 1,119 ms. Most of this sample's gain was outside the measured verification interval.
- ChatGPT summary dispatch took 83 ms and provider text began at 3,421 ms. Tool-free synthesis streamed 1,328 ms before stream completion. Tool-enabled READY held its initial text for 33 ms pending terminal validation.

The traces identify setup and publication costs. Provider load, session readiness and output length vary, so the single trials cannot establish typical speeds or attribute all timing differences to the changes.

## Shared readiness and live latency distribution, 13 December 2026

Local production builds `GDXZ8XKiKnIQexq04ti_e` → `d2cY8b95F0GHvM1EnZr26`, both with uncommitted changes on `cf3fef9d75f9fe6951e082d0ed28fd575a24b244`. The baseline was already running. The updated process had just restarted. Each build used the same review project and three concurrent provider queues. Each queue alternated 20 ordinary one-word READY requests and 20 routed `/scenarios summarize` requests, using a fresh conversation per message and a 1.4 s gap between requests. Each Grok queue paused after its first unconfirmed reply and continued with the next scheduled message. No retries or delegation.

Times in milliseconds from the local Chat API request through first nonempty agent text (or settlement for a buffered answer) and stream end. Local counts and activity events do not qualify as agent text. Confirmation required a successful stream, expected reply, matching saved model and, for summaries, the expected local scenario count. Median and nearest-rank P95 include only confirmed replies. P95 is the second slowest of 20 or the maximum of 19. These short sequential build comparisons include live network and provider variability and do not establish causality or measure browser paint time.

| Task and model                         | Confirmed before → after |    First median |     First P95 |     End median |       End P95 |
| -------------------------------------- | -----------------------: | --------------: | ------------: | -------------: | ------------: |
| READY · Grok Build Auto                |                  19 → 19 |     7448 → 6875 | 10214 → 10227 |    8171 → 8066 | 11380 → 11593 |
| summary · Grok Build Composer 2.5 Fast |                  20 → 20 |   7241.5 → 7377 | 12133 → 11776 | 11049.5 → 9274 | 16198 → 14249 |
| READY · Claude Code Opus               |                  20 → 20 |   5727.5 → 5335 |   9111 → 8467 |    5762 → 5415 |   9159 → 8507 |
| summary · Claude Code Haiku            |                  20 → 20 |   5839.5 → 5546 |   6925 → 5931 |  6796.5 → 6052 |   7879 → 6388 |
| READY · ChatGPT GPT-6.3 Astra          |                  20 → 20 |   2120.5 → 2123 |   2705 → 2827 |  2121.5 → 2125 |   2706 → 2828 |
| summary · ChatGPT GPT-6 Luna           |                  20 → 20 | 1149.5 → 1212.5 |   1699 → 2979 |    1517 → 1711 |   2249 → 3499 |

- Both builds confirmed 119 of 120 attempts. Each first Grok Auto attempt reached prompt dispatch but delivery was unconfirmed. The 30 s unused-session limit did not resolve this failure. Both builds claimed prepared transports and sessions for 38 of 39 successful Grok turns. Median time to prompt write increased from 4548 to 4840 ms for Auto and from 4569.5 to 4887.5 ms for Composer. A prepared session may still be in progress when claimed.
- Claude's median final verification interval across 40 messages decreased from 3843.5 to 3707.5 ms. Background preparation does not replace a live account check because the CLI account can change externally.
- The updated ChatGPT transport reported socket reuse on 39 of 40 requests, including every Luna request. The two slowest Luna calls took 2139 and 4304 ms from request start to headers and another 716 and 2512 ms to provider text. Network and provider processing cannot be separated here. The previous build did not record these stages.
- The updated local scenario count arrived at median 15.5 ms for Grok, 13.5 ms for Claude and 12 ms for ChatGPT. First agent text met the two-second goal in 18 of 20 Luna and 5 of 20 Astra attempts, compared with 20 and 3 previously. No other model met that goal.

## Independent Grok model processes and Claude qualification, 13 December 2026

Local builds `d2cY8b95F0GHvM1EnZr26` → `rM98IemxBwFcw18-pMffz`. Same prompts, models, pacing, project and measurement rules as above. The preceding 120-message sample supplies the baseline. ChatGPT required owner sign-in during the new run, so only Grok and Claude ran concurrently. This comparison includes different network conditions and one fewer provider queue. It does not isolate the effect of every code change.

| Task and model              | Confirmed before → after | First median (ms) |    First P95 |    End median |      End P95 |
| --------------------------- | -----------------------: | ----------------: | -----------: | ------------: | -----------: |
| READY · Grok Auto           |                  19 → 20 |       6875 → 3894 | 10227 → 5222 | 8066 → 5175.5 | 11593 → 6539 |
| Summary · Composer 2.5 Fast |                  20 → 20 |       7377 → 3639 | 11776 → 6170 | 9274 → 5499.5 | 14249 → 8804 |
| READY · Claude Opus         |                  20 → 20 |       5335 → 5272 |  8467 → 6074 |   5415 → 5346 |  8507 → 6098 |
| Summary · Claude Haiku      |                  20 → 20 |     5546 → 5475.5 |  5931 → 6365 |   6052 → 5983 |  6388 → 6756 |

- The six diagnostic prompts on the earlier transport produced four confirmed replies, one mismatched session update after dispatch and one timeout after dispatch. Other setup attempts stopped before writing a prompt. No failed send was replayed. The mismatch did not recur under narrower instrumentation. Its subtype and the causes of the two historical unconfirmed replies remain unproven.
- The new build confirmed all 40 Grok messages, including the first send. None exercised the narrow discovery notification exception. Tests cover late metadata, unknown sessions, mismatched output and tool calls. All 40 claimed prepared sessions on the alternating-model workload. Median dispatch fell from 4840 to 1472.5 ms. Median warm transport wait fell from 2962 ms to zero at millisecond resolution, with P95 of 1 ms. Provider text followed dispatch by a median 1954 ms. Single-model back-to-back traffic can still wait for the same model's refill.
- Claude verification was 3737 ms at median, including a 2941.5 ms median status invocation. Live Claude still uses one-shot dispatch. The offline prototype passed 37 lifecycle and scope tests, but no trusted live adapter proved this contract. Neither tested provider produced a first answer within two seconds in this sample.

## Claude executable preparation, 13 December 2026

Local builds `rM98IemxBwFcw18-pMffz` → `n3xXK_U5M4CLr_sG1w4g7`. Reused the preceding build's 40 saved Claude trials and sent 40 new Claude messages through the live Chat stream. Each group alternated 20 fresh READY conversations and 20 routed summaries with a 1.4-second pause after each result. The previous run included concurrent Grok traffic. Only Claude received prompts in the new run. Provider load, timing and process age were uncontrolled. First means first nonempty agent text at the HTTP client, excluding activity notices and local results. End means stream completion. Nearest-rank P95 is the second slowest of 20.

| Task and model         | Confirmed before → after | First median (ms) |   First P95 |    End median |     End P95 |
| ---------------------- | -----------------------: | ----------------: | ----------: | ------------: | ----------: |
| READY · Claude Opus    |                  20 → 20 |       5272 → 2173 | 6074 → 2670 |   5346 → 2230 | 6098 → 2699 |
| Summary · Claude Haiku |                  20 → 20 |     5475.5 → 2441 | 6365 → 2806 | 5983 → 2883.5 | 6756 → 3354 |

- All 40 new turns claimed a prepared executable and passed a fresh account check. First text arrived within two seconds for 7 Opus and 2 Haiku calls, up from zero. The local scenario result took a median 18 ms.
- Across both tasks, median status invocation fell from 2941.5 to 163 ms, verification from 3737 to 679 ms and prompt dispatch from 4317 to 1033.5 ms. Provider text after dispatch took 1290 ms at median, up from 1104 ms. Stage medians are independent.
- Three fresh executable probes gave a median 2917 ms for the first status command and 133 ms for a repeat. On three additional copies, an offline version command took 2771 ms at median and the subsequent status command took 144 ms. This isolates a first-launch cost without identifying a specific OS subsystem. Cold sends can still pay it.
- Persistent authenticated workers remain offline. Neither the [CLI status command](https://code.claude.com/docs/en/cli-reference) nor an independent process verifies the current account of a long-running worker immediately before each prompt. A supported same-worker proof and account-switch tests remain prerequisites.

### Idle measurements

Sampled the review server and its descendants every second for 90 seconds per build with Chat open and Grok standby enabled. Median summed RSS fell from 1328.52 to 1295.31 MiB and peak from 1607.14 to 1579.50 MiB. Server-only median RSS was 724.70 → 706.98 MiB. Median standalone Claude process RSS was zero for both. Sampled process-tree CPU averaged 9.781% → 4.341% of one core and server CPU averaged 6.983% → 3.564%. RSS can double-count shared pages. CPU deltas miss short-lived processes between samples, including some background preparation. The older server had longer uptime. These observations cannot isolate the cost of the Claude changes.

The production build, affected-file lint and formatting checks passed. The combined suite passed 486 tests with 2 skipped.

## Parallel Claude executable checks, 13 December 2026

Local builds `n3xXK_U5M4CLr_sG1w4g7` → `Qt8Cb-fVzgL5RemwV9E1-`. Compared the previous 40 saved Claude trials with 40 new Claude-only sends using the same prompts, project, models, streaming client and pacing. All replies matched the expected answer and saved model. All 40 new sends used a standby executable. First measures first nonempty provider text in the response stream. It excludes activity states and the local lookup. End measures stream completion. Each task's nearest-rank P95 is the second slowest of 20 observations.

| Task and model         | First median (ms) |   First P95 |    End median |     End P95 | First within 2 s |
| ---------------------- | ----------------: | ----------: | ------------: | ----------: | ---------------: |
| READY · Claude Opus    |       2173 → 1763 | 2670 → 2332 |   2230 → 1791 | 2699 → 2359 |           7 → 16 |
| Summary · Claude Haiku |       2441 → 1987 | 2806 → 2579 | 2883.5 → 2471 | 3354 → 2916 |           2 → 11 |

- Across both tasks, median dispatch was 1033.5 → 732.5 ms and P95 was 1245 → 877 ms. Median verification was 679 → 536 ms. The median interval from verified account and runtime to prompt write fell from 337 to 185 ms. Median account status was 163 → 155 ms and median provider time after dispatch was 1290 → 1192.5 ms. Independent medians do not sum. Provider variation contributed to the end-to-end improvement.
- The production build exercised the one-shot workers. Each full SHA-256 read checks the open file and path identity. Post-status verification checks both files in parallel against the original digest. Focused tests include replacement of either file after a successful status command, missing files, symlinks and size bounds. No account or executable checks were removed.
- Background model preparation was restored during the new run, so early sends had fewer warm Grok processes. No Grok prompts were sent. The result describes warm, paced Claude Chat on this Mac. Rapid sends, cold startup and other hardware may differ.

Both builds were sampled fresh for 90 seconds at one-second intervals with active Chat presence and two warm Grok models. Median summed RSS across the server and descendants was 1287.14 → 1054.45 MiB, peak 1558.94 → 1337.72 MiB and median server RSS 706.53 → 467.62 MiB. Sampled CPU averaged 6.306% → 3.864% of one core across the tree and 5.407% → 3.064% for the server alone. Single windows, different process ages, background refresh timing, shared pages and missed short-lived processes limit attribution. The figures do not measure CPU during sends.
