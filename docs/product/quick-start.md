# Quick start

## Your first Journey

Complete [installation](installation.md) and open AppraiseJS. When there are no registered projects, the welcome screen guides you through setup.

1. Choose **Connect a provider** and [sign in](chat.md#connect-a-provider) to ChatGPT, Claude Code or Grok Build. Then
   choose **Return to project setup**. The first step shows which provider is connected.
2. Choose **Register project**. Give your app a name and the web address where it runs.
3. A new Journey opens. Describe what should work, then [review each step](journey.md#review-the-work).

You can register the project first and connect a provider later, from the new Journey.

## Switch projects

Open the project name at the top of the sidebar, or the folder icon when the sidebar is collapsed.
On a phone, open the navigation menu first. Search by name, description or target, then choose a project.
Chats, Workspace and Actions keep that selection. The Actions library is shared across projects.
Recent chats, Journeys and the archive show only the selected project's history.

Use **New project** to register another app. Open the project selector and choose the settings icon on any project to edit its name and description without leaving your current page.
Removing a project permanently deletes its associated data.

Within a tab, each project remembers the last page you visited in each of the three sections.
Use **New chat** or **New journey** to start fresh. Opening AppraiseJS again in the same browser opens
the last project's Journey composer. A direct link opens its own project. If the browser has no saved
selection, AppraiseJS opens the most recently detected project.

## A first test without AI

You don't need an AI provider for this one.

1. While AppraiseJS has no projects, open **Or test one page without AI** on the welcome screen.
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

1. In **Workspace → Environments** for the selected project, add an active environment called `Local` with the target's base URL.
   Check the URL opens the site under test in a signed-out browser.
2. [Create one scenario](creating-tests.md) that opens the home page and checks the heading.
3. [Run its suite](running-tests.md) once in Chromium with one worker.
4. [Open the saved report](viewing-reports.md) and find the heading check.

## Checkpoint

You should be able to identify the environment, the selected scenario and the recorded assertion outcome.
On a disposable target, change the expected text to a deliberately wrong value and run again.
Compare both reports. The second run should fail at the assertion. Restore the original expectation.

## Next step

Try [local Chat commands](chat.md) or explore the [managed Journey](journey.md).
Neither is required for the manual walkthrough.
