# Viewing reports

## Journey Reports

Open **Reports** in the project and select a closed Journey under **Journey Reports**. Closing or reopening
the Journey also opens this report. Choose **View Journey timeline** to return to the conversation and approvals.
Until a person approves closure, the results remain a draft.
For a Journey that used a saved template, the report shows the original template and stage versions
even after you archive the template.

The top of the report answers three questions: did it pass, what failed and why, and what to do next.
The ring shows how many approved requirements passed. Every other result keeps its own icon and name:
**Failed**, **Partly run**, **Unverified**, **Skipped** or **Not run**. Only a verified pass counts as passed.
Accepting risk does not turn a failure into a pass.

**What failed** has one card for each failed test. The bar shows the step where the test stopped. Below it are the
[likely cause](#what-went-wrong) in plain words and the next step. **Show me where** opens the recorded step. When an older run has no
plain-word cause, the card shows what the review observed.
**Not confirmed** lists the requirements that neither passed nor failed, with the reason.
**Closed with risks accepted** opens to the reason given and the items that were open.

**What was checked** lists each approved requirement and its expected result. Open one for its generated test scenarios,
observations, assertion links and original **Test Run Report**. Passing one test alone cannot establish requirement
coverage. Review observations come from findings. Follow the failed step for runner evidence.

The remaining sections stay closed until you open them. **Brief and approvals** holds the **Original brief**, which shows
the saved objective and context from brief revision 1. Follow **View full saved brief** for additional intake details.
The approved revision appears separately. If the original cannot be verified, the report marks it unavailable.

**Changed files** separates project exports from runtime files. In **Test preparation**, or later from the
results page, open **Inspect prepared actions** for a scenario you approved directly. Select an environment without
credentials and a framework. If a step cannot be exported, the page names it and says why. Selenium is
unavailable when it cannot find one of the test's elements in the same way.
**Download prepared source** saves through the browser. **Export to project**
offers one of 20 named files per framework under `appraise-tests/` in the registered local project.
Preview the exact relative path and changes, then choose **Create file**, **Confirm replacement** or
**Record no changes**. Replacement requires acknowledging that all local edits to that file will be lost.
Preview again if the reviewed source, destination or environment changes. Previews expire after ten minutes.

Project export receipts bind each confirmation to its own scenario approval, prepared capsule and
destination. Expand an entry for the actual line changes between the local file just before export
and the verified file afterward. Custom text and literal values are withheld. The view retains at most
60 changed lines per receipt, with original line numbers and total counts. It never compares against Git
or refreshes a receipt from the checkout. **Unchanged** means no write was necessary. **Unverified**
means completion could not be confirmed, so check the destination before retrying. Older Journeys and
browser downloads may have no receipts. Export does not change the verdict, run a test or create a commit.

**Runtime files** counts test files per run. Expand a generated feature or step binding to
review the line numbers and generated text verified against the run's sealed files and reported steps.
Plus signs identify generated excerpts. Binding bodies, selectors and invocation data are withheld.
Native scripts link to the run's existing source viewer. Missing or ambiguous evidence has no preview.
Each run can generate a separate file pair for the same test. Their paths cannot establish repository edits.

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

You can also rerun a failed check without leaving Chat. Ask about the failure, then type **Rerun that check**. Appraise
shows the approved steps, the environment and what happens next. Choose or type **Allow and rerun**. That one decision
covers the page check and one run. Keep the chat open to see the result update automatically. Choose **Open report**
to review the evidence. A general reply such as “Looks good” does not start the rerun.
A test that is about to change data still stops and asks, unless the Journey uses
[full autonomy](journey.md#choose-how-much-appraise-does-on-its-own). The failed run's page offers the same rerun under **Rerun this
approved check**.

If the pages no longer match the approved test, the test does not run. The chat says so and links to the Journey.

If the environment, approval or permission is stale, cancel the queued run and review the scope again.
Discovery rechecks the original example even when the test normally picks a current record. If that
example is gone, discovery can stop before the tests start. Check the latest checkpoint and the outcome
of any browser action. Choose **Cancel run** and review current examples before requesting fresh approval.
If the discovery outcome is unknown, confirm what happened before taking another action.
A queued run supplies no test outcome. Open the final Journey Report to compare the original failure and the retry.

A rerun does not change the approved tests, so you can still export them afterwards.

## Report structure

Renaming a test scenario while an independent run is in progress keeps the result linked to the original test scenario
in its selected suite. The report shows the scenario that actually ran. Start a new run to test your edits.

The run records the selection, environment, browser and overall outcome. Live progress can help you
locate a slow step. The linked saved report supplies recorded step results and failure messages.

The **Test Run Reports** list shows the newest 50 reports. Use **Older reports** and **Newest reports** to move
between pages. Search matches report and run names across every report, not only the current page. **Compare
reports** offers the reports on the current page.

## What went wrong

Each failed test in a report, and in Journey **Results**, says what happened, why Appraise thinks so and what to
do next. No AI provider is needed. The label is a reading of the recorded evidence and never changes a result.

| Label                     | When it appears                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Likely a bug**          | The page showed the wrong result and the same unchanged test passed before, or the Journey's review found a problem in the app.                  |
| **Page probably changed** | The test could not find an element it used before, or found several where it expects one.                                                        |
| **Likely flaky**          | The same step failed, passed and failed again without a change to the test. An app that was fixed and broke again looks the same.                |
| **Environment problem**   | The site could not be reached, sign-in details or test data were missing, the runner stopped, or the Journey's review found such a problem.      |
| **Permission needed**     | The test asked to change something and did not get permission.                                                                                   |
| **Cause unclear**         | The evidence does not point to one cause. A test that has never passed is always here, unless its error or the Journey's review shows the cause. |

When a Journey test does not find the text it expects, the failure names that text. If one text on the page is clearly
similar, such as another total, it is named too. Runs from before this was added keep their shorter message.

A test counts as unchanged when its steps, elements, browser and environment are the same. Appraise compares with
up to 10 earlier runs and ignores outages. Runs without a saved copy of the test cannot be compared.

The dashboard's **Flaky Tests** count uses the same rule over the last 7 days: a test must fail, pass and fail
again. A test that broke and stayed broken is not flaky. The count updates the next time a test runs.

## Step by step procedure for reviewing reports

1. Open the [run](running-tests.md) in **Test Runs**. Verify its identity, target and final status
   before following the report link. Avoid relying on the newest report if several runs overlap.
2. Find the suite and scenario. Check the navigation result, then the heading assertion.
   On failure, read the first failing step and compare the expected text with the observed page.
   Choose **View Logs** to inspect the scenario. On a small screen, scroll the log panel to read long
   errors. Choose **Expand** to inspect a captured failure screenshot, then **Close** to return to the logs.
   A screenshot may be unavailable. If only a setup or cleanup hook failed, check the run logs for that hook.
   A previous pass alone cannot tell you why a hook failed.
   A skipped check leaves that behavior unverified.
3. If the report is missing, inspect the technical logs on the run details page. Record the run ID
   and any setup error. Treat missing evidence as unresolved. Preserve the original run when retesting.

Recent test scenario metrics cover the last seven days. After a run finishes, the scenario totals and failure rate
refresh using its saved completion time.

## Checkpoint

For a [Journey](journey.md), check **Results** for each scenario, including any uncovered requirement.
Design observations and preparation checks cannot establish execution success. Verified designs use anonymous
Chromium and do not supply screenshots or traces. See the [runtime evidence rules](../test-run-runtime.md).

## Next step

Correct the [scenario](creating-tests.md) or target as needed and compare a fresh run with the original.
