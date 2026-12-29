# Project Intelligence on the reviewed 1.0 UI

This review is pinned to release `77db0a51328fc9a533bd16f842fad36c90cd0f46` and the
[preceding review](memory-release-reconciliation.md) at
`e8cd5631da885f010bae496a38e97b5d589ef63e`. Relative to their common base
`ab3d0299ed2a6fdbc783b80d3d13c3fdb2a205ff`, 17 of the 405 incoming paths overlapped
the 221 review paths. Conflicts were in the Chat composer, manual creation and edit
screens and their generated copies. Source changes were followed by template preparation.
The Journey intake and detail, Chat routes, project service and product guide merged cleanly.

## Controlled evaluation

The [inputs and scripted tool batches](helpers/memory-corpus.ts) and
[expected facts and top hits](memory-workflow.browser.ts) were specified before the
first run. These were new examples beyond catalog, shipping and sign-in. The double
has no access to the answer key for retrieval. Playwright enters the messages in ordinary
Chat. The scorer reads application snapshots from disposable SQLite and calls the same
scope filter and ranking used by the UI, with matching-only search like Browse. It never
supplies the expected row to the agent. The follow-up review uses the actual UI.

- The first four messages have nine relevant claims. The fifth asks a question.
  A sixth correction is scored separately. A true positive requires matching route,
  quoted value and assertion or inference type. Duplicate retained rows count against
  precision. A missing offer is still a recall miss. The transport omitted the child
  fare, repeated one expiry, invented hours and supplied a real but incidental aside.
- Of nine saved entries, eight were relevant (precision 8/9, recall 8/9). All were
  provisional. The duplicate collapsed, the invented hours were rejected without
  losing the two valid sibling claims, and the question added nothing. “I checked on
  Tuesday” survived as an inference. Verbatim grounding cannot establish relevance.
  No automatic promotion or extra model call was added to compensate. These are
  measures of this controlled pipeline, **not estimates of live model quality**.
- Each search has one relevant top result. The initial run retrieved 7/10, returning
  nothing for two inflections and an unlinked paraphrase. The failed threshold stopped
  that run before correction. The search fix preserves camel-case boundaries before
  case folding and normalizes plurals ending in -sses. It changes no scope or grants.
  The repeat measures repair on the original set, not a second held-out estimate.

## Other entry points

- [Saved Journey input and analysis](evidence/project-memory/deep/planning.json).
  The same two quotes at 59 and 60 led to clarification with approval withheld.
  With the explicit 75 rule, ordinary Chat and Journey used identical source IDs.
  A [changed control](evidence/project-memory/deep/drift.png) moved into history.
  The [reviewed brief](evidence/project-memory/deep/reviewed.png) preserved the single
  environment and /shipping scope. Each saved requirement and obligation referenced
  its own check from the direct criterion. The [new criteria](evidence/project-memory/deep/analysis.png)
  awaited review under ASK. SQLite contained zero test runs. Independent Playwright
  saw free shipping at both 74 and 75, failing the 74 expectation. This was a browser
  comparison only. No Appraise price verdict.
- [Manual authoring and Chat history](evidence/project-memory/deep/authoring.json).
  The manual case described intent. An edit changed its revision and retired both
  the old title pointer and a derived inference. Repeating the same save from the
  same message did not add corroboration. Two reviewed corrections preserved
  [history](evidence/project-memory/deep/topology-history.png). Chat and Journey
  returned identical selected evidence with the case title replaced by “Authored
  case”. The personal and organization pages stayed distinct. A switch to the other
  project yielded no evidence.
- [Collaboration projection](../src/services/repository-collaboration/projection-service.sqlite.integration.test.ts).
  The authored case was present in a synthetic workspace's portable files. Recording
  a confirmed local assertion and indexing the case left both the shared files and
  snapshot hash unchanged. No external publish, receive or multi-device trial.
- [Freshness](../src/services/project-memory/ledger.sqlite.integration.test.ts).
  A SQLite reconnect retained retirement history. An environment version change
  invalidated previously applicable claims. Comparable changed outcomes stayed stale
  after newer evidence left the visible window. Direct and delegated Journey review
  were exercised independently. Elapsed time or repetition never establishes a rule.

## What failed and what changed

| Path | First observation | Replay and evidence |
| --- | --- | --- |
| Browse | “boarding passes” and “trailMap” missed linked records. “water taxi admission” had no linked terms. | [Three measurements](evidence/project-memory/deep/corpus.json) on fresh projects. Baseline 7/10, intermediate 8/10, final 9/10 after retaining the split phrase for partial matches in [ranking](../src/services/project-memory/ranking.ts). Final precision among returned top hits 9/9, recall 9/10. One abstention, zero wrong-route candidates across ten probes. No semantic expansion for unlinked synonyms. |
| Correction in a reopened conversation | First corpus run blocked on search. | Both later runs reached review. The original Chat confirmed sunset. A new one proposed noon under “Tickets”. A fresh [Journey selector](evidence/project-memory/deep/held.png) withheld sunset pending review and excluded the other page. Human confirmation linked the successor, retained sunset as superseded and made the reviewed alias searchable. Only sunrise appeared on /field. Another project's local list was empty. The receipt lists predecessor, successor and correction message ID in that order. |
| App-native failed Journey | The runtime completed the run and sealed its failure. Memory showed FAILED with no executed revision. [The reader](../src/services/project-memory/frozen-results.ts) had required a COMPLETED attempt, but [the runtime](../src/lib/test-run/terminal-state.ts) closes a failed attempt as FAILED. | Require the matching terminal attempt and Journey binding plus the existing seal, complete output, frozen selection and case checks. [Both actual executions](evidence/project-memory/deep/execution.json) passed their attribution checks. The failed navigation to a closed loopback port stayed FAILED, PROVISIONAL, UNKNOWN. The successful navigation kept its frozen revision across a case edit. Incomplete evidence provided no comparable key. No change to execution or authority. |
| Offline Chat | The first fixture still exposed a model through Journey discovery. A second attempt hit the 60 s assertion timeout during cold development compilation after the local answer was saved. | Isolated both doubles in the offline fixture and allowed 240 s for that UI assertion. The fresh run verified Escape from the command menu, retained draft and focus, visible Send, local /runs with zero runs and no capture. Application timeouts unchanged. |
| Catalog corrections | Earlier Windows replay failed automatic C and D. | **Controlled only**. [Source links](evidence/project-memory/deep/catalog.json) show A 4/4 and B 3/3 with human decisions. [C](evidence/project-memory/deep/automatic-c.png) produced 3/3 before the engineer kept B. [D](evidence/project-memory/deep/automatic-d.png) produced 1/1. [Fresh Journey before D review](evidence/project-memory/deep/automatic-withheld.png) showed the reset as provisional, the earlier persistence rule was absent and the confirmed archive assertion remained. No manual recovery counted as capture. |
| Provisional handoff | Atlas elicited three assertions and an inference. | Chat revocation removed Send for that grant. The [same provisional ID in Journey](evidence/project-memory/deep/provisional.png) led to clarification and no check insertion. Forget in a second tab made a pending request unavailable. |

### Timing and scale

Nine serial read-only SQLite transaction snapshots of nine entries per run took median
155, 76 and 88 ms respectively (final range 47–195 ms, first read included). These
measure application snapshot reads during local development, excluding ranking,
rendering and model time. Different machine load and compilation make speed comparisons
inappropriate. No performance claim follows from the decreasing miss rate.

The [previous history benchmark and query plans](memory-history.md) still apply to
the unchanged SQLite claim reader, schema and cursor index. With 1k, 10k and 100k
**retired** claims, median snapshots were 80.65, 70.96 and 60.53 ms, deep pages
23.66, 21.62 and 13.00 ms, and replacements 98.64, 122.14 and 74.71 ms. Database
sizes were 5,894,144, 26,882,048 and 237,920,256 bytes. Those earlier numbers do
not measure current ranking, execution joins or 100k active facts. Active capacity
remains 400. No index or migration was added.

## Reproduction and scope

Merge `2db816267c4838fef1183e4560d463fde86f733e` contains the two pinned heads.
The search repair is `f75253922a0063a0cce1e1514b17a64747eccbc1` and the execution
repair is `d0ccbb7ac718e55e3a0d0def7a6b1b7f63ed920d`. The [prior preflight](memory-release-review.md)
supplies 41 focused checks and five browser cases for unaffected behavior including
discovery limits, correction recovery and capacity. Their counts are excluded here.
The six complementary Chromium workflows ran in stages. Shipping, Topology and offline
ran on the merge, catalog and Atlas during search repair, and the new corpus on each
search revision. The final execution change was exercised through the real coordinator
on disposable SQLite. The planning scenarios had no sealed runs to attribute.

Use an isolated checkout with Node 24, the pinned lockfile, a fresh temporary SQLite
path, no provider configuration and local Playwright Chromium installed for both
the app and runtime. Leave APPRAISE_E2E_CHAT_JOURNEY_DB unset for a new database
per invocation. Run one command at a time. All provider behavior below comes from
the disposable app's doubles. Test inputs only use synthetic loopback targets.

```bash
npm ci --ignore-scripts
npx prisma generate
npm run build:cucumber-runtime
config=e2e/project-memory.playwright.config.ts
npx playwright test -c "$config" memory-workflow -g 'different scopes'
APPRAISE_E2E_MEMORY_OFFLINE=1 npx playwright test -c "$config" memory-workflow -g 'local commands'
APPRAISE_E2E_GROUNDED_CORRECTIONS=1 npx playwright test -c "$config" memory-corrections memory-normal -g 'automatic C and D capture|ordinary Chat captures'
npx playwright test -c "$config" memory-shipping -g 'hold the quotes'
npx playwright test -c "$config" memory-topology -g 'Topology keeps'
APPRAISE_C26_REAL_RUNTIME=1 npx vitest run --maxWorkers=1 --testTimeout=150000 --hookTimeout=90000 src/services/coordinator/quality-journey-execution-service.sqlite.integration.test.ts -t 'bounded real Journey capsule|screenshot bytes from a failed real Journey'
npx vitest run --maxWorkers=1 --testTimeout=90000 --hookTimeout=90000 src/services/repository-collaboration/projection-service.sqlite.integration.test.ts src/services/project-memory/{journey-sources.sqlite.integration,ledger.sqlite.integration,planning,ranking}.test.ts 'src/app/(base)/conversations/conversation-composer.test.tsx' src/services/test-run/test-run-metric-completion.test.ts -t '^(?!.*(credential-shaped|sensitive prompts|reconstructs the same portable|Grok|provider secondary|provider and verified|held save|streams a Journey|stops and recovers|reserved reply)).*'
npx vitest run --maxWorkers=1 --testTimeout=90000 --hookTimeout=90000 'src/app/(base)/quality-journeys/quality-journey-create-form.test.tsx' src/services/test-run/run-progress-service.test.ts -t 'starts the editable chat offer|preserves all existing structured intent|explicit environment|requires a fresh decision|keeps a draft editable|explains the selected environment|live events for the exact|uses the linked report|returns no projection'
```

The runner prints Corpus score with the top matches, misses, extras, source IDs and
read times. Inspect screenshots in the Playwright output directory. The first app
runtime attempt could not locate the installed browser until the worker's default
cache pointed to it. An initial read-only test assertion also skipped first-open
indexing. Reproducing the normal load then exposed the real missing revision.
Those setup attempts are excluded from the two passing runtime checks.

On the locked install 24 selected checks passed across seven files, nine more on
Journey creation and progress, and the two execution checks above. Filters intentionally
exclude other scenarios. Generated blank, Starter and fresh databases each had 133
applied migrations, empty memory, successful integrity checks and no foreign key
errors. All 213 affected template pairs matched including 206 source files.
The locked production build passed. Startup on a blank copy seeded 127 definitions
with zero errors and redirected / to project selection (HTTP 307). Migration inventory,
artifact policy, documentation links, formatting and harness checks passed locally.
The harness checked CI declarations only. Hosted workflows were not run here.
The merge hook reported React Doctor advisories on incoming UI. This is focused
qualification, with no full release test sweep.

## Windows decision still required

Pin the final commit containing this report. Use [the exact native trial procedure](memory-release-reconciliation.md)
and [verbatim A, B, C and D](memory-corrections.browser.ts) in a new synthetic
project on loopback with ordinary ChatGPT gpt-6.1-sol. Count catalog, title,
HTTP, WebSocket and retry requests. 26/40 spent previously, **14 left**, zero used
here. Stop on insufficient budget or an unresolved mismatch. Preserve IDs, statuses
and history before intervention, including C's three automatic proposals and D's one.
Inspect a new /catalog Journey before resolving D. Require withdrawal of the previous
filter assertion, continued availability of confirmed B and preserved history. Manual
recovery cannot satisfy this gate. No release merge or live success is implied.
