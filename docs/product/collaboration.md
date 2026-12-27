# Sharing tests through Git

Two or more engineers can work on the same tests, each with their own AppraiseJS, checkout and Git identity.
The tests travel as reviewed files in `appraise/collaboration/` on the branch you all track.

## Before you begin

Each engineer needs their own clone with a remote that already has the branch you will share.
Register that existing folder once from your AppraiseJS directory. The app's **Register project** form does not take a folder.

```sh
npx appraisejs project add ../my-store --display-name "My store" --base-url http://localhost:3000
```

Registration writes a local `.appraisejs/` marker into the checkout. Leave it uncommitted.

## Connect

1. Open **Collaboration**, then **Repository**.
2. Under **Collaboration agent**, enter the branch and remote, then press **Connect**.

Integrate, commit, push and resolve start off. AppraiseJS names the ones it needs when you first need them, or you can
turn them on in **Advanced permissions and diagnostics**. They stay on until you turn them off there.

## Publish and receive

Open **Collaboration**, then **Changes**. **Sync** shows the tracked branch, how many changes are incoming and outgoing,
and when the branch was last checked. **Check now** looks at the remote again without changing your files or tests.
The main button is the next step:

- **Receive** lists what is new on the tracked branch, with the commits that brought it. **Apply received changes**
  updates your project.
- **Publish** lists what you changed since the last shared version. Edit the commit message if you want, then
  **Publish changes** commits and pushes with your Git identity.
- **Resolve** opens the changes that need your choice.
- **Finish publishing** pushes a commit that an earlier publish left in your checkout.

Receive before you publish. AppraiseJS refuses to publish over shared changes you have not received.
Unpublished edits stay yours when you receive, and are published next time.

If a permission is off, the button says which one it turns on, such as **Allow commit and push, then publish changes**.
If you change a permission yourself after preparing an exchange, press **Prepare again**.

The first time you receive a shared environment, match it to one of your own. Only its name is shared.

## When both of you changed the same test

The review shows the last shared version, yours and the incoming one side by side. Choose **Keep yours** or
**Use incoming** for each. Nothing is preselected and nothing is applied until you choose. To combine both, keep yours,
edit the test, then publish.

If you both committed before exchanging, you make the same choices, then press **Resolve and publish**. AppraiseJS
creates a merge commit with your Git identity, updates your tests and pushes.

To have an agent combine both versions, open **Ask an agent instead** and write a direction first, such as which
requirement is correct. The proposal appears as a fourth column, and only **Accept proposal** applies it.

## Run the tests that changed

A clean merge does not mean the tests agree. After you apply a receive, **Run the affected tests** lists every test
either side changed and whether it passed since. Two tests can expect different thresholds without any conflict.

## Read who did what

- Commit authors come from Git, which does not verify them.
- An agent's resolution is shown under the name the agent gave.
- A decision shows that a person accepted it in this workspace. The workspace does not identify who.

## Review code changes

**Local code review** shows changed files in your checkout, including new files that Git does not track yet. It names
conflicted files, and files it cannot show, such as large or binary ones. Files that may hold secrets are only counted.

### Review a pull request by scenario

After verifying GitHub read access in **Repository**, open **Changes**, enter a pull request number and
choose **Open pull request**. Use an open pull request into your saved base branch in the same repository.

**By scenario** appears when AppraiseJS can match changed lines to the current project's exact Playwright
export. It checks the manifest and source on each available side of the diff. Expand **Shared Playwright
runner** to see the affected scenarios. Use **Other changes → Open exact file diff** to inspect unlinked
lines. If the export or revision cannot be verified, use **By file**. Comments and checks remain available
in both views. Reviewing the pull request does not change it.

### Review a shared helper proposal

In a local **By scenario** review with two or more matching route and title checks, open **Verify route and
title**. Check the affected scenarios, choose separate arguments or named fields and select **Request shared helper proposal**.
The job stays queued until you choose **Generate proposal** or **Cancel job**. You can reopen the same
review after a reload.

Inspect the proposed signature and each caller. To compare the other call style, choose **Revise proposal**
and generate the next revision. Each review holds up to 12 revisions. Canceling a pending job leaves completed revisions intact. Proposals are
local review drafts. They do not edit files, publish changes or start tests.

### Push a feature branch and open a draft pull request

The host must enable GitHub CLI reads with `APPRAISE_GITHUB_CLI_ENABLED=1` and separately opt in with
`APPRAISE_GITHUB_BRANCH_WRITE_ENABLED=1`. Restart the app after changing these settings. Verify GitHub
read access in **Repository**. Git must be able to push to the connected origin and the signed-in GitHub
account must have push access.

In **Changes**, choose **Review GitHub branch**. Check the repository, branch and base. Expand **Reviewed commits** to compare the local, GitHub and base revisions. For a
clean feature branch ahead of its base, confirm **Push branch** if offered. Recheck the branch when the
push finishes. Once GitHub matches the reviewed commit, confirm **Open pull request** separately to create
a draft. Neither action merges a branch. If AppraiseJS cannot confirm the result, check the branch and
open pull requests on GitHub before taking any further action.

### Resolve one competing label on a hosted pull request

With GitHub CLI reads enabled, open **Collaboration → Changes** from the registered, clean feature checkout. Choose **Review GitHub branch**. When an open pull request into the connected base branch changes exactly one scenario title or locator name on both sides, **Conflict review** shows the base and feature labels. AppraiseJS checks that the scenario steps, expected behavior, or locator value remain the same and that the exchange files are canonical. If either side changes behavior, the label choice is unavailable.

Choose the base or feature label, inspect the proposal history and snapshot evidence, then select **Review local resolution** and explicitly confirm. The host must also enable `APPRAISE_GITHUB_BRANCH_WRITE_ENABLED=1`. AppraiseJS creates a separate local `appraise/land-resolution/...` branch containing a two-parent resolution commit. The active checkout, tracked branch, pull request and remote are unchanged. Tests are not run. The resolution branch can then be inspected and handled through the team's normal Git review process. Canceling a pending proposal preserves earlier choices; revising a choice creates another durable history entry.

## Recovery steps

- **A publish stopped after the commit:** the review says which step stopped and why. Fix the cause, then press
  **Check and try again**, or **Finish publishing** if you cancelled. A finished commit or push is never repeated.
- **Your checkout and the tracked branch are on different commits:** receive first, or push your own commits.
- **Commits that change files outside your shared tests:** run `git pull --ff-only`, then receive again.
  AppraiseJS does not merge application code.
- **You and a teammate each created an item with the same name:** rename or delete yours, then receive again.
- **The shared test files are not valid:** do not resolve conflicts in `appraise/collaboration/` by hand. Restore the
  folder from the last good commit.

## Limits to know

- Once a project has its first Quality Journey, its existing tests are locked. You can add tests, but saving edits to
  existing ones, or receiving changes to them, is refused and nothing changes.
- This exchange shares tests, not generated code. Exported files in `appraise-tests/` are ordinary code: commit, merge and
  resolve them with Git.

[Repository collaboration](../repository-collaboration.md) covers the exact limits.
