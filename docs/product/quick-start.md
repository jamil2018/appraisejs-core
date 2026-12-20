# Quick start

## Before you begin

Complete [installation](installation.md). Choose a disposable site you control with a public home page
and a stable heading, for example “Welcome”. Keep credentials out of this first test.

Use a distinct local port for each project. URL registration also checks active environments in other projects.
The same protocol and port on localhost, 127.0.0.1 or [::1] identify the same local origin.

## Step-by-step procedure

1. In the selected project's **Environments**, add an active environment called `Local` with the target's base URL.
   Check the URL opens the site under test in a signed-out browser.
2. [Create one scenario](creating-tests.md) that opens the home page and checks the heading.
3. [Run its suite](running-tests.md) once in Chromium with one worker.
4. [Open the saved report](viewing-reports.md) and find the heading check.

## Checkpoint

You should be able to identify the environment, the selected scenario and the recorded assertion outcome.
On a disposable target, change the expected text to a deliberately wrong value and run again.
Compare both reports. The second run should fail at the assertion. Restore the original expectation.

## Next step

Try [local Chat commands](chat.md) or explore the [managed Journey preview](journey.md).
Neither is required for the manual walkthrough.
