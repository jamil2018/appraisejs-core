# Desktop navigation and help

AppraiseJS keeps existing route URLs stable while presenting one human-facing name for reusable test scenario structures: **Scenario Templates**. Source and database identifiers may retain `TemplateTestCase` for compatibility.

The command palette indexes Help under `help`, `setup`, `glossary`, `approvals`, and `recovery`. The Help page is explanatory only: viewing it does not create a record, connect an agent, approve a revision, or start work.

The desktop rail exposes Chats, Workspace, Actions, Integrations, and Settings. **Actions** (`/actions`) lists the
reusable things a test can do, with links to create one and to continue your drafts. It was called Step Definitions:
`/step-definitions` links redirect with their query, and code, saved data, API routes and MCP tools keep the old name.
Write "GitHub Actions" in full so the two are never confused. Workspace starts on Dashboard and keeps
its actions in the project-scoped navigation. Integrations offers **Repository**, **Changes**, and **Export & CI**
for the selected project. **Repository** shows the registered checkout and detects its GitHub origin. Select
**Verify GitHub read access** to use the account already signed in to GitHub CLI on the AppraiseJS host. Set the base
branch under **Connection options** when needed. Enable host reads with `APPRAISE_GITHUB_CLI_ENABLED=1`.
After fixing a local checkout or signing in with `gh auth login --hostname github.com`, return to Repository and
recheck. **Checkout details** shows the registered path and branches. **Collaboration agent** manages
repository collaboration and its permissions.

In **Changes**, switch between the tracked working-tree diff against the index and staged changes against HEAD.
The text preview excludes untracked content and limits paths, file sizes, and diff sizes. Open a file to mark it
viewed. Select the number beside an added or removed line to draft feedback for that exact side and line, or
open **Hunk feedback** to write a note about the whole hunk. If you restore the original snapshot, its marks and
drafts become available again. **Open line note in Chat** carries the selected line’s text feedback into an editable
local note. **Save note in Chat** checks the revision and selection again. Git diff agent review is unavailable.
**By scenario** appears in Changes for tracked changes that match a currently approved standalone
Playwright export. The walkthrough shows reviewed intent and exact changed navigation or assertion lines.
**By file** shows the full bounded diff, including unrelated or unverified changes. The shared runner
lists scenarios declared by the verified export. A generated check supplies no observed test result.

**Conversation** starts closed. Activate a changed line or **Add scenario feedback** to focus the
composer. Shift-click a line number, or press Shift and Up or Down from a focused line number, to open
a note on adjacent changed lines. **Open in Conversation** returns to that range's local draft. At narrow widths,
choose **Changes** to restore your place in the walkthrough.

**Review queued notes** previews the batch before a local save. Notes are scoped to the browser,
project, approved scenario and exact snapshot. A range chip opens the first changed line in By file.
Use **Preview revision** in the batch dialog to confirm a replacement for an eligible title or route expectation
and see the locally compiled scenario-file diff. A clear line comment may fill the expected value for you.
Choose which eligible feedback the proposal addresses, or leave it open. **Save proposal** verifies the exact
preview again and stores the diff, original feedback, and script and plan fingerprints on this installation.
Keep the dialog open while confirming the save. If the response cannot be confirmed, retry the same proposal or
look for it in **Return to review** in Changes. Open the saved diff to see its original feedback. No verified run
is linked to a newly saved proposal. Any eligible managed result for its scenario appears separately under
**Scenario history** because it used different code. Saved proposals from earlier previews can be recreated in
Changes. Agent delivery, shared-helper edits, new locator-based text assertions, and running a saved proposal
are unavailable. **Preview revision request** lists queued notes and the declared shared impact without
launching work.

Use the pull-request number
to read an open PR from the connected repository into the saved base branch, including available files,
comments, and check runs for the PR head. See GitHub for required checks and merge readiness. Open saved
collaboration operations from Changes or Chat.

Download approved tests from **Export & CI** independently of GitHub. In **Test Runs → GitHub Actions status**,
choose the run and attempt for the configured branch and resolved GitHub revision. Use **Recheck this attempt**
to check the selected attempt again, or **Check current revision** to find runs for the current branch tip.
These are results from the exported workflow, whether a push, the daily timer or a person started it.
**Integrations → AI providers** manages accounts on the host and is available without a selected
project. Journey briefs keep their contextual setup and readiness checks. Settings also contains project management,
environment links, and appearance. The [agent setup documentation](agent-mcp-setup.md) covers external MCP tools and the dedicated
in-app setup flow.

Use [the rendered navigation helper](../src/components/navigation/project-navigation-helpers.ts),
[the Workspace navigation](../src/components/navigation/workspace-navigation.tsx) and
[the navigation spec](../e2e/navigation.spec.ts) when locating an entry point or reviewing a navigation change.
