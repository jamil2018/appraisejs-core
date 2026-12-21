# Running tests

## Before you begin

Check the [saved scenario](creating-tests.md), target base URL and installed browser.
Use a test environment where you have permission to perform every selected action.

If another tab saves an environment while you are editing it, Appraise keeps your draft open and
asks you to review the newer version. Copy the changes you want to keep before reloading, then
compare them with the saved environment and reapply what still belongs.

Start each independent browser case by opening the environment or navigating to a URL before using a locator.
Appraise checks required locator inputs in the opening built-in steps of each case before creating the run.
It cannot infer page setup inside a custom composition.

## Choosing a run type

For an independent run choose **By Test Suites** for an explicit suite selection or **By Tags**
for matching cases across suites. Check the scope before starting. For a managed
[Journey](journey.md), use its own run permission and execution controls.

## Running a test

1. Open **Test Runs → Create run**. Choose **By Test Suites** and select `Home smoke`.
2. Name the run `home-smoke-local`. Select the `Local` environment and choose Chromium under **Browser Engine**.
   **Worker count** is fixed at 1 to match the execution limit for each run.
3. Review the target and selection, then choose **Start**. Open the run details and watch progress.
   If a prerequisite is missing, check the active project, saved case, suite membership and environment.

Selecting a suite includes all its cases at start time. Selecting cases individually keeps those exact IDs, even
when you check every case in the list.

If a selected case has moved or was removed, refresh the suite selection before starting. A selection too large for
one run is refused before a run is created. Choose fewer cases and start another run for the rest.

For a case that fills a configured credential, **Start** waits for a saved local automation account or a configured
environment password reference. If the process reference is missing, set that variable in the Appraise process and
refresh the page. Enter the variable name in the environment, not its secret value.

## Following a run

Search **Test Runs** by part of a run name. The search treats `%` and `_` as literal characters.

If you cancel while a browser is still starting, Appraise attempts to close it. A run can stay
in **Cancelling** if the browser never confirms closure. Check the run diagnostics and the
original machine before retrying. Avoid starting a duplicate run while the outcome is unclear.

When a run ends, **Technical logs** switches to saved output. An unfinished case shows its last recorded
state. **Untested** means no result was recorded for that case.

If a Cucumber report is missing or empty, **Download Run Artifacts** includes a
`report-unavailable.txt` notice alongside any saved files. An empty report is preserved as recorded.

Open **Technical logs** on the run details page. For more than 500 lines, use **Earlier** and
**Later** to move through the output. **Search run logs** filters all loaded messages regardless
of capitalization. Choose **Latest** to follow new lines again. If the stream is interrupted,
close and reopen **Technical logs** to reconnect.

## Checkpoint

Check the recorded selection and wait for the final result. The run captures its inputs.
After editing the scenario, start a new run to exercise the change.

## Updating an exported Playwright workflow

New exports use v7 of GitHub’s checkout, setup-node and upload-artifact actions.
The tests still run on Node.js 22. If your repository has an earlier export, compare
`.github/workflows/appraise-playwright.yml` with a fresh export and review the changes
before applying them. AppraiseJS checks the exact workflow on the selected branch and
the default branch when reading GitHub Actions status.

## Next step

[Review the report](viewing-reports.md).

## Deleting runs

Only finished independent runs without retained execution evidence can be deleted. A saved runtime capsule protects its
run, including a completed run. If any selected run is active, protected or unavailable in this project, the whole
selection stays in history.
