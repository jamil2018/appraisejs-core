# Quick start

## Your first passing test

Complete [installation](installation.md). You don't need an AI provider.

1. Open AppraiseJS. While it has no projects, the Projects page asks for a **Web address**.
2. Paste the address of a page you own or are authorized to test, such as `https://example.com` or `localhost:3000`,
   and choose **Create and run test**.
3. AppraiseJS opens the page twice as a signed-out visitor and picks a heading that stayed the same. If there is
   none, it uses the page title. It registers the site as a project, saves the test and runs it.
4. When the run passes, choose whether to connect an AI provider, start a Journey or edit the test.

The address is saved without anything after `?`. Pages that answer with an error, change on every visit or send
visitors to another site are refused, and nothing is saved. For a project that is already registered and has no tests
yet, the same form is on its Dashboard once it has an environment.

This test shows that the page opens and still has its heading. It doesn't check what the page does.

## Write a test yourself

Choose a disposable site you control with a public home page
and a stable heading, for example “Welcome”. Keep credentials out of this first test.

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
