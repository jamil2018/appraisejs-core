# Running tests

## Before you begin

Check the [saved scenario](creating-tests.md), target base URL and installed browser.
Use a test environment where you have permission to perform every selected action.

## Choosing a run type

For an independent run choose **By Test Suites** for an explicit suite selection or **By Tags**
for matching cases across suites. Check the scope before starting. For a managed
[Journey](journey.md), use its own run permission and execution controls.

## Running a test

1. Open **Test Runs → Create run**. Choose **By Test Suites** and select `Home smoke`.
2. Name the run `home-smoke-local`. Select the `Local` environment, set **Worker count** to 1
   and choose Chromium under **Browser Engine**.
3. Review the target and selection, then choose **Start**. Open the run details and watch progress.
   If a prerequisite is missing, check the active project, saved case, suite membership and environment.

## Checkpoint

Check the recorded selection and wait for the final result. The run captures its inputs.
After editing the scenario, start a new run to exercise the change.

## Next step

[Review the report](viewing-reports.md).
