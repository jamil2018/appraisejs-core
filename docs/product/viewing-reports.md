# Viewing reports

## Journey Reports

Open **Reports** in the project and select a closed Journey under **Journey Reports**. Closing or reopening
the Journey also opens this report. Choose **View Journey timeline** to return to the conversation and approvals.
Until a person approves closure, the results remain a draft.

The **Original brief** shows the saved objective and context from brief revision 1. Follow **View full
saved brief** for additional intake details. The approved requirements and their revision appear separately.
If the original cannot be verified, the report marks it unavailable.

Check the decision and unresolved items first. Accepting a risk leaves the failed or unevaluated requirements
visible. Each requirement shows its wording and any separate approved expectations before you expand it.
Execution history pairs a failed assertion with its own revision’s approved expectation when the saved mapping
identifies it. A review observation comes from the recorded finding. Use the step link for runner evidence.
Expand a requirement for its scenarios, observations and links to the original
**Test Run Report** and steps. A passing test alone cannot establish requirement coverage. If evidence is
unavailable, review the run before relying on its outcome.

**Generated tests and files** links the generated test cases to their approved requirements where the
scenario revision and content match. The count covers unique test case IDs across the Journey. Expand
the file list on a run to inspect its feature files, step bindings and native scripts. Across runs, the
same path and content count once. These files come from recorded runner manifests. AppraiseJS does
not record a Journey-specific Git diff, so the number of repository changes is unknown.

Expand the runtime files to inspect verified Gherkin lines and JavaScript registration headers that match
reported steps. The preview omits binding bodies, selectors and invocation data. Native scripts link to the
existing verified source viewer on the run. Missing or unverifiable files have no code preview. These
excerpts show the code for one execution. They do not establish a repository diff.

**Execution history** groups run records by cycle. A grouped run with several tests counts as one start.
Only a recorded runner start counts as an invocation. A retry cycle needs a link to the previous cycle
and a recorded start. Open the failed step or original report to investigate each attempt.

Summed runner time adds the durations of individual attempts. Elapsed time spans the first runner start
to the last finish. Parallel runs overlap in elapsed time, and gaps between runs count toward elapsed time.
Totals are unavailable when a run lacks consistent start and finish times.

Use **Earlier approvals and evidence** to compare approval revisions and executions. A selective retry only credits the
checks it ran. Independent manual, regression and CI runs stay in the ordinary run list.

### Retrying a selected check

Open **Run details and reruns** on a draft report. Choose **Propose a rerun**, select the scenarios,
enter a reason and submit the proposal. Review the exact scope and approve it. Choose **Start approved rerun**,
grant permission for those tests, then start the approved rerun.

For browser-verified designs, the new run waits in **Activity**. Choose **Allow discovery and run retry**
to repeat the selected browser actions for discovery before running the tests. The browser check can interact
with the target. Reloading the page does not grant permission. The original discovery stays with the approved
scenarios. The new cycle records its own checks and must match the reviewed actions and bindings.

If the environment, approval or permission is stale, cancel the queued run and review the scope again.
If discovery stopped during an action, check its outcome before repeating it. A queued run supplies no
test outcome. Open the final Journey Report to compare the original failure and the retry.

## Report structure

The run records the selection, environment, browser and overall outcome. Live progress can help you
locate a slow step. The linked saved report supplies recorded step results and failure messages.

## Step by step procedure for reviewing reports

1. Open the [run](running-tests.md) in **Test Runs**. Verify its identity, target and final status
   before following the report link. Avoid relying on the newest report if several runs overlap.
2. Find the suite and scenario. Check the navigation result, then the heading assertion.
   On failure, read the first failing step and compare the expected text with the observed page.
   A skipped check leaves that behavior unverified.
3. If the report is missing, inspect the technical logs on the run details page. Record the run ID
   and any setup error. Treat missing evidence as unresolved. Preserve the original run when retesting.

## Checkpoint

For a [Journey](journey.md), check **Results** for each scenario, including any uncovered requirement.
Design observations and preparation checks cannot establish execution success. Verified designs use anonymous
Chromium and do not supply screenshots or traces. See the [runtime evidence rules](../test-run-runtime.md).

## Next step

Correct the [scenario](creating-tests.md) or target as needed and compare a fresh run with the original.
