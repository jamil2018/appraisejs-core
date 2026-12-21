# Viewing reports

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

Recent case metrics cover the last seven days. After a run finishes, the case totals and failure rate
refresh using its saved completion time.

## Checkpoint

For a [Journey](journey.md), check **Results** for each scenario, including any uncovered requirement.
Design observations and preparation checks cannot establish execution success. Verified designs use anonymous
Chromium and do not supply screenshots or traces. See the [runtime evidence rules](../test-run-runtime.md).

## Next step

Correct the [scenario](creating-tests.md) or target as needed and compare a fresh run with the original.
