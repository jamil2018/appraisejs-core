# Positive Journey fixture lab

Run one batch to reproduce a particular observation, or `all` to reuse one disposable hub with a
fresh registered project per batch. The lab is opt-in. It shares a shop helper with the existing browser suite.
The shipped app, scaffold and provider configuration stay unchanged.

## Run from the repository root

Use Linux with Node 24, npm, Git and Chromium's system libraries. The reference run used Node 24.22.3.
Install the pinned Playwright browser in its **default cache**. Cucumber runs a child with a restricted
environment, so a browser installed only under a custom `PLAYWRIGHT_BROWSERS_PATH` may be invisible to it.
Dependency installation can use the usual package caches. The lab itself needs only loopback.

```sh
npm ci
npm run generate-db-client
unset PLAYWRIGHT_BROWSERS_PATH
npx playwright install chromium
npm run build:cucumber-runtime
npm run build:appraisejs
node --import tsx e2e/fixture-lab/run.mjs all
```

A full `npm run build` includes both build steps. Rebuild after changing either package. For one batch,
replace `all` with `external`, `managed`, `independent`, `factory` or `recovery`. Allow several minutes for
migrations, cold Next compilation and real browser runs. Factory deliberately waits for a 30-second lease.

### Isolation and cleanup

- [run.mjs](run.mjs) prints the evidence path first. It creates a fresh SQLite database, isolated home,
  local Git workspaces and random loopback ports. The [existing server helper](../helpers/start-chat-journey-server.mjs)
  applies migrations and syncs step definitions. Only its temporary source copy uses the
  [scripted Journey provider](../helpers/journey-design-provider.ts) and [offline sender](../helpers/chat-journey-provider.ts).
  No provider account, live model, desktop client or real site participates.
- The [pen shop](../helpers/pen-shop.ts) serves four local pages. The browser driver acts as the test operator
  on synthetic data. It reads the pages and exact scope before clicking the app's review and run controls.
  These are simulated test decisions with no authority outside the disposable project. No fixture inserts a
  decision, worker receipt, completed run or report. The run checks rely on actual Chromium and Cucumber output.
- On success or a caught failure the runner closes browsers, shops, clients, database and child servers.
  It verifies removal of the temporary app and removes the database, credentials and target directories.
  Only `.appraisejs/qa-lab-*/evidence.jsonl` is meant to remain. Delete that specific evidence directory
  after saving any required observations. A forced process kill can interrupt cleanup. Check the affected
  run's paths and owned processes before manual cleanup. Never remove other concurrent runs or reset a hub.
- Read the JSONL records in order. Each batch ends in `pass` or `fail`. A failure identifies the last
  step and sets a nonzero exit code. Other selected batches can still run. Require `removed: true` and
  `success: true` in the final record for a complete successful invocation. Keep raw dev logs private.
  Share the checked summaries only. They omit secrets, prompts, browser data and raw worker payloads.

## Which paths the lab uses

The packaged CLI serves MCP over stdio and Streamable HTTP. Both clients read `appraise://project`, list
tools and resources, verify the same hub path and contract, and pass `project_diagnostic` for each target.
Stdio runs `project_add` with Git initialization in an empty directory. HTTP confirms registration through
`project_list`. Each paired read in `read()` compares both decoded results. Mutations run once unless the
operation supports exact replay and the batch explicitly checks it. The final `MCP responses` record lists
successful tool responses by batch and transport. It does not count assertions or QA rows.

The CLI coordinator label and project credential identify a route. The app owns session registration.
For managed work the UI establishes the current session. For saved compatibility work the lab uses
[seedHistoricalJourney](../../src/test/historical-journey-fixture.ts) without a hosting override, as in the
[Analyzer integration fixture](../../src/services/coordinator/quality-journey-analysis-service.sqlite.integration.test.ts).
This creates an untouched legacy intake through canonical creation. The current public
[coordinator route](../../src/app/api/internal/coordinator/%5B...operation%5D/route.ts) creates managed Journeys.
The lab neither edits the hosting column nor invents a public activation command. Apart from that fixture,
direct database use is read-only for dashboard-created IDs, completion polling and absence of Journey bindings.

### Entry points and observations

| Batch                    | Natural prerequisites and actions                                                                                                                                                                                                                        | Observable effects in the evidence file                                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [external](workers.mjs)  | Read the requirement revision and submit `SUBMIT_REQUIREMENT`. Claim the issued Analyzer assignment through `quality_journey_external_work_claim_v1`, admit it and submit a scripted charter via `quality_journey_external_analyzer_analysis_submit_v1`. | `issued`, `admitted and replayed` and `accepted and reconciled` link one attempt to an accepted revision. The same keys replay across transports. `quality_journey_external_work_outcome_get_v1` returns the accepted identity. Host isolation is explicitly unattested.          |
| external, continued      | Answer the current required question over HTTP, publish via stdio and request revision over HTTP with the current review and state hashes. Use the Analyzer-specific claim and admit operations for the successor.                                       | `answered and published`, `revision requested and handoff inspected`, `successor accepted`. The next manifest contains the charter, question, answer and feedback. The new revision references the original and resolves the answer. Historical handoff inspection returns empty. |
| [managed](shop.mjs)      | Create a loopback environment. In project chat start a Journey and review its criteria, four scenarios and exact prepared capsules. Inspect analysis, Discovery, portfolio, automation and execution through MCP between UI actions.                     | `managed review`, `scenario review`, `reviewed run scope`. The portfolio points to the active Discovery revision. Four unique approved scenario identities reach preparation. The consent request precedes any run.                                                               |
| managed, continued       | Allow that reviewed run through the UI. Read the resulting cycle, `test_run_read`, Factory history and triage. Stop at report review.                                                                                                                    | `bound execution`, `work history`, `report ready`. The consumed scope identifies one cycle and one grouped run. Actual shop requests cover all four paths. Each sealed triage input matches the run, receipt and selected revisions. The report remains unreviewed.               |
| [independent](shop.mjs)  | Use Dashboard **Create and run test** on the cart. Start a second run over HTTP with `test_run_start` and the authored suite and test case.                                                                                                              | `dashboard first test` and `independent repeat`. Distinct run IDs, fresh cart traffic, valid evidence and no Journey execution binding or receipt on either run.                                                                                                                  |
| [factory](workers.mjs)   | Submit two separate requirements. Claim real Factory leases. Let one expire before dispatch, call `quality_journey_resume`, then claim the replacement. Cancel the replacement and revoke the other untouched lease.                                     | `leased`, `resumed and replaced`, `cancel`, `revoke`. Inspect the request, absence of a spawn receipt, predecessor link, changed assignment and cancellation or revocation timestamps.                                                                                            |
| [recovery](recovery.mjs) | Pause an unused legacy intake, reload and resume. Pause again and select **Migrate to AppraiseJS management** only when offered for the still-unowned Journey.                                                                                           | `pause and resume` preserves state identity. `migrated while paused` preserves Journey and requirement revision, observes a current session and increased ownership version, and leaves work unstarted.                                                                           |

## Reference run

**5 batches passed, 0 failed.** Tested code commit `4429470836eb3349f4a9430720c11ec9818324d2`.
The combined run registered five distinct target projects and received 141 successful responses from
30 MCP tools. Startup and cleanup succeeded. Early development runs exposed setup issues with project
selection, chat versus standalone controls and browser cache discovery. The combined run used the
corrected fixtures. No ordinary product defect was confirmed.

| [Evidence lines](observations.jsonl) | Batch       | Result                                                              |
| ------------------------------------ | ----------- | ------------------------------------------------------------------- |
| 1–2                                  | Setup       | Passed hub preflight                                                |
| 3–12                                 | External    | Passed two linked Analyzer revisions                                |
| 13–22                                | Managed     | Passed four scenarios, 22 steps, one grouped run and sealed receipt |
| 23–28                                | Independent | Passed two separate runs of the same authored test                  |
| 29–39                                | Factory     | Passed replacement, cancellation and revocation before dispatch     |
| 40–45                                | Recovery    | Passed pause, reload, resume and unowned migration                  |
| 46–47                                | Teardown    | Recorded transport calls and verified removal                       |

## Coverage and row-mapping handoff

The [reference observations](observations.jsonl) identify the tested commit, runtime, contract, target IDs,
revision IDs, execution receipt hash and transport calls. The release baseline is
`77db0a51328fc9a533bd16f842fad36c90cd0f46`. These groups are historical prioritization hints.
A passing batch proves only its asserted behavior. The native ledger was offline. Its 107 of 241 verified,
134 historical pending and 13 retired or excluded entries have not been reclassified.

| Historical group                            | Observed positive coverage                                                                                                                                 | Still pending or outside this lab                                                                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| External outcomes and session evidence (12) | Partial. Two Analyzer submissions, exact replay and retained outcome reads. Managed history covers all six roles.                                          | External Scout, Resource Explorer, Designer, Automator and Triager submissions each need their own eligible work, live admission and canonical role payload. No provider or Factory host attestation.       |
| Leased work and role inputs (6)             | Partial. Live Analyzer lease, revision input hashes and successor manifest. The six managed work items expose their input kinds and completed attempt IDs. | A completed managed attempt cannot stand in for a live external lease. Role-bound submissions and Triager evidence byte reads need the actual current worker binding.                                       |
| Factory work items (5)                      | Partial. Authorization, claim, request, normal expiry, replacement, cancellation, revocation and evidence inspection.                                      | Dispatch needs a compatible registered adapter. Completion needs its real receipt and valid role output. Neither the scripted proposal nor the managed run supplies that Factory receipt.                   |
| Coordinator and current analysis (4)        | Passed for the compatibility Q&A, publication and revision path. The managed UI and paused migration separately establish sessions.                        | A row requiring the same explicitly registered managed coordinator to perform those MCP writes still needs that exact context. No human approval has been attested.                                         |
| Discovery and Scenario (4)                  | Passed for the managed UI path through Discovery, portfolio review and preparation.                                                                        | Direct coordinator start, publication, revalidation and successor operations need their own current authority and stage. These were observed through app-managed results only.                              |
| Bound execution (4)                         | Passed for reviewed UI scope, launch, grouped execution, sealed results and triage readback.                                                               | Direct MCP launch, cancellation, reconciliation and rerun mutations were not exercised. Selective rerun requires exact predecessor evidence, approval and applicable fresh consent.                         |
| Recovery, handoff and independent runs      | Passed for pre-dispatch lease recovery, exact accepted replay, pause, resume, unowned migration, empty handoff inspection and two independent runs.        | A populated historic handoff and previously owned transfer need real history. Desktop redemption is retired. Failed-work retry and uncertain effects have no natural prerequisite in these successful runs. |

For later reconciliation, match each active row against its exact hosting mode, role, starting state,
transport, action and expected persistent effect. Attach the tested commit and the matching JSONL
`batch` and `check` records with their IDs, plus the corresponding assertion in the source. Record the
actual write transport from `MCP responses`. A read on both transports establishes read parity only.
`appraisejs mcp-call` is another client of the same contract and was not tested separately. Keep a row
pending if any required premise or evidence is missing. Preserve existing exclusions. Do not derive a
pass count for the 46 blocked rows from these batches, role counts or response totals.

### References

- [MCP setup and external admission](../../docs/agent-mcp-setup.md)
- [Journey operator guide](../../docs/quality-journey-operator-guide.md)
- [Assignment, Factory and approval contracts](../../docs/quality-journey-contracts.md)
- [Coordinator operation reference](../../docs/generated/coordinator-operation-reference.md)
- [Execution and report runtime](../../docs/test-run-runtime.md)
