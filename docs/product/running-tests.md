# Running tests

## Before you begin

Check the [saved scenario](creating-tests.md), target base URL and installed browser.
Use a test environment where you have permission to perform every selected action.

When deleting environments in **Workspace → Environments**, refresh the page if a selected environment
is no longer available. Appraise leaves the other environments in that selection intact. Review the updated
list before deleting again.

## Choosing a run type

For an independent run choose **By Test Suites** for an explicit suite selection or **By Tags**
for matching test scenarios across suites. Check the scope before starting. For a managed
[Journey](journey.md), use its own run permission and execution controls.

Tests that a Journey saved can also be selected here. They stay locked, and an independent run does not
count as Journey evidence.

## Running a test

1. Open **Test Runs → Create run**. Choose **By Test Suites** and select `Home smoke`.
2. Name the run `home-smoke-local`. Select the `Local` environment, check that **Worker count** shows 1
   and choose Chromium under **Browser Engine**.
3. Review the target and selection, then choose **Start**. Open the run details and watch progress.
   If a prerequisite is missing, check the active project, saved test scenario, suite membership and environment.

You can also [ask for a run in Chat](chat.md#run-or-export-saved-tests).

## Native execution scope

The installed native workspace enables independent Playwright and Selenium runs. A development checkout
defaults to compatibility mode. Managed native Journey execution requires a separately qualified owned
target and `APPRAISE_ENGINE_NATIVE_JOURNEY_RUN_QUALIFICATION=1`, even for a read-only check. The installed
defaults leave this off. Choosing an engine or reviewing source does not grant permission to run.
Managed Journeys combining advanced Actions and external authenticated targets remain outside this scope.

## Reviewing an independent native flow

In the native review build, open an independent Playwright or Selenium scenario. Under **Executable native flow**,
expand **Action IDs and native flow syntax**. The editor starts with the saved steps in order. Keep the initial
navigation unconditional and use the listed IDs when moving steps into setup, a branch, a loop or teardown.
Use synthetic values because the input becomes part of downloadable source. A repeat accepts 1 to 16 iterations.
The entire flow can contain up to 128 action occurrences.

For example, a POST can return a shipping mode. Extract the value as a string, compare it in an **if** condition
and repeat the selected browser assertion and screenshot twice. A visual comparison needs a reviewed PNG and
a stable viewport. An accessibility scan reports findings for the selected element. To check a downloaded order,
use a separate scenario on an owned HTTP loopback server. Approval lets the browser click the download link.
The download policy still blocks upstream writes, direct API requests and browser mocks in that scenario.

1. Choose **Save executable flow**, then **Prepare native source**. Review the generated code before starting a run.
2. In **Create run**, select the suite and environment. Choose **Review native source** and check the target.
   Approve changes only if you authorize the listed effects, then choose **Start reviewed native run**.
3. Open the report to inspect individual iterations, skipped branches and any retained files or scan results.
   An ordinary failure still runs teardown. A forced stop can interrupt cleanup.
4. Use **Download exact native source** on the run to get the reviewed files. For an eligible run, open
   **Export & CI** and choose **Review source and CI package**. The native workflow requires a manual start.
   Protected tests also require a separately reviewed mapping to secret names. Keep credential values out of
   scenario inputs, files and source.

To edit or duplicate the saved steps, choose **Restore linear execution** for an active flow. Then choose
**Remove session resources** or **Remove API clients** if configured. These bindings depend on the original steps.
Prepare and review the updated source again after editing. Scenario Git exchange and managed Journeys cannot
carry these native bindings. Use the reviewed native export to preserve them.

## Following a run

Open **Technical logs** on the run details page. For more than 500 lines, use **Earlier** and
**Later** to move through the output. **Search run logs** filters all loaded messages regardless
of capitalization. Choose **Latest** to follow new lines again. During a reconnect, loaded lines stay visible
and new output appears when the connection returns. If the stream stays disconnected, close and
reopen **Technical logs** to reconnect.

For a failed test scenario with a recorded trace, choose **View Trace** to open Playwright Trace Viewer.
The button shows **Running** while that viewer is open, including after a page reload.
Close the viewer to open the same trace again.

## If a run cannot start

**Start** checks each saved step before creating the run, even when several steps use the same definition.
If a saved step is no longer available, the message identifies the scenario and step number.
Open the scenario, replace that step and save. To run the other scenarios first, choose
**By Test Suites** and select only the scenarios you want to run.

A run that Appraise refuses after you choose **Start** is listed as **Not started**. It doesn't count as a failed
run, and you can use its name again. If a locator was deleted, the message names the scenario and step that need it.

## Cancelling and deleting runs

You can cancel a run at any time, including before its browser opens. If the browser is still opening, Appraise
waits for it so that it can close it.

Deleting a finished run also deletes its report and files. A run that is still going must be cancelled first.
Runs made by a Journey can't be deleted because the Journey keeps them as its evidence.

## Checkpoint

Check the recorded selection and wait for the final result. The run captures its inputs.
After editing the scenario, start a new run to exercise the change.

## Run saved tests outside AppraiseJS

Open **Integrations** → **Export & CI**. Review the listed tests, then select **Download tests**.
The Playwright ZIP can include both approved, prepared Journey tests and tests you saved yourself,
including a first test created from a web address. Journey tests still need their own approval and preparation.

For a test you saved yourself, start with a step that opens a page and use supported built-in steps.
If a test cannot be exported, look below the list for the test name and the reason it was left out.
You can still download the other eligible tests. If the set changes while the page is open, refresh
**Export & CI** and review the new list before downloading again.

1. Unzip the file, open `appraise-playwright` and use Node.js 22.
2. Run `npm ci`, then `npx --no-install playwright install chromium`.
3. Set `APPRAISE_BASE_URL` to the site to test. Tests open their own pages on that site.
4. Run `npm test`. A failure names the step, the expected result and what the browser saw.

Exported Journey tests use the example values you approved. Prepare and export again when the site's data changes.
They run without AppraiseJS's request checks, so point them at a test deployment. Pages may load scripts, styles, images and
data from other sites, as they did while the Journey prepared the test. Nobody can be asked for
permission there. Tests that change data are therefore skipped, with the reason in the report, until you set
`APPRAISE_ALLOW_CHANGES=true`. This also applies to tests you saved yourself that click or press keys,
even when you expect those actions to leave data unchanged. For the exported GitHub Actions workflow,
set the flag as a repository variable.

### Run them in GitHub Actions

For a [connected automation repository](collaboration.md#save-automation-in-a-repository), enable
**Include GitHub Actions workflow** under **Settings → Project defaults → Repository**.
Review the files in **Integrations → Changes**. Runnable tests are always included.
Journey review determines which tests [check current public data](collaboration.md#check-current-public-data).
ZIP downloads retain the saved examples. Configure the repository variable below before committing. A local commit must be pushed before GitHub can run it.

The ZIP also holds `.github/workflows/appraise-playwright.yml`. It needs no AI key.

1. Copy `appraise-playwright` and `.github/workflows/appraise-playwright.yml` into your repository, or use
   **Set up GitHub Actions** when shown for a registered source checkout.
2. In GitHub, open **Settings**, **Secrets and variables**, **Actions** (GitHub Actions), **Variables**. Add `APPRAISE_BASE_URL` with the
   address of the site to test. GitHub must be able to reach it. A run without it fails and says so.

The tests run on every push, once a day at 03:17 UTC and when you start the workflow yourself. GitHub runs the
timer only on the default branch and pauses it in a public repository after 60 days without activity. You can edit the
`on` section to change this, but AppraiseJS then no longer shows the workflow’s status in **Test Runs**.

Each run saves an `appraise-playwright-results` artifact, also when a test fails. Anyone who can read the repository
can download it. `cucumber-report.json` inside is a Cucumber JSON report. For a failed test it names the step and the
expected and observed values, with a screenshot when one was captured.

Use the report tags to find the source in AppraiseJS.

- `@appraise-brief:…` identifies the brief for Journey tests only.
- `@appraise-test:…` names the test. It stays the same when you revise the test or export it again.
- `@appraise-revision:…` names the exact version that ran.

A single test downloaded from **Test preparation**, for Playwright or Selenium, is one file without a workflow.

## Updating an exported Playwright workflow

New exports use v7 of GitHub’s checkout, setup-node and upload-artifact actions.
The tests still run on Node.js 22. If your repository has an earlier export, compare
`.github/workflows/appraise-playwright.yml` with a fresh export and review the changes
before applying them. AppraiseJS checks the exact workflow on the selected branch and
the default branch when reading GitHub Actions status.

## Next step

[Review the report](viewing-reports.md).
