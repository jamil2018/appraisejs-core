# Sharing tests through Git

## Save automation in a repository

Select the project in the sidebar and open **Integrations → Repository**. Even a project created from a URL can
publish tests to Git. Connecting saves a destination for that project on this computer. It leaves the repository
and your application settings unchanged.

1. Select **GitHub** or **Local Git**.
   - For GitHub, choose **Only select repositories** on GitHub, select the repositories you want, then install
     and authorize the app. AppraiseJS returns to the same project and shows the available repositories.
     If your organization already installed the app, choose **Already installed AppraiseJS? Sign in with GitHub**.
     An organization owner may need to approve your request. Future projects reuse the saved sign-in.
     **Manage repository access** opens GitHub to change permissions. Initialize an empty repository with a README
     and choose an existing branch that allows direct commits.
   - For local Git, browse or enter the absolute path to the root of a trusted Git checkout on the machine running
     AppraiseJS. Check out the intended branch first. A new repository initialized with `git init` also works.
     Configure a Git name and email, and commit or stash edits before publishing.
     Use a full checkout with SHA-1 Git objects. AppraiseJS stops if any tracked file has the
     `assume-unchanged` or `skip-worktree` flag because these flags can hide local edits.
     If commit hooks enforce repository checks, use the ZIP download
     and your usual commit flow to run those checks.
2. Choose **Repository root** for a dedicated automation repository. Choose **Subdirectory** and enter a folder
   such as `packages/e2e` to keep a self-contained test package alongside application code.
3. Select **Connect repository**, then **Review changes**. Future visits to **Repository** show the saved destination.
4. **Changes** compares the project with the connected branch automatically. **Up to date** means there are
   no files to publish. Every publication includes project definitions and runnable Playwright tests.
   **Settings → Project defaults → Repository** controls whether to include a GitHub Actions workflow at
   `.github/workflows/appraise-playwright.yml` in the repository root. [Configure a test deployment before publishing the workflow](running-tests.md#run-them-in-github-actions).
5. Compare **Before** and **After** for each changed test,
   suite, locator or other definition. Select a name to jump to its file. Expand a file to inspect added and
   removed lines or select **Full file** to see the complete source. Run history and local project settings
   stay on this computer. Check the changes, excluded scenarios and authored text for private
   values. Edit the commit message and confirm. GitHub commits immediately to the chosen branch and may start CI.
   A local commit stays on this computer until you push it with Git.

### Recover an interrupted repository update

If you see **Repository update locked**, wait for any ongoing update to finish. A slow publication can
still commit changes. If AppraiseJS stopped unexpectedly and the lock persists, save the filename in the error.

1. Stop all AppraiseJS instances using this workspace and confirm no publication or Git operation is running.
   If unsure, leave the lock in place.
2. Check the destination branch for a completed commit. An interruption can occur after the commit but
   before AppraiseJS saves its local record.
3. In the AppraiseJS workspace, open `.appraise/automation-destinations/`. Move only the exact
   `.json.lock` file named in the error out of the directory. Keep the matching `.json` file and all
   other files intact. The JSON file holds the connection and publication history.
4. Restart AppraiseJS and review **Changes** again. If the commit already landed, verify its contents
   before publishing again. If the saved history no longer matches, preserve the commit and use a
   fresh output location.

### Check current public data

During scenario review, check the agent’s proposal for each repository test. **Fixed values** checks
the saved examples. **Live data** uses a separate public page on the same site, such as `/archive`,
that lists all items in the expected order. Ask for a revision if the choice or path is wrong.
Approval applies to that scenario revision. Publishing cannot change the choice.

A live inventory check compares the links, titles and order across pages. It counts a featured
item repeated in the reference archive once and rejects duplicate results. A live title search
uses a unique current title visible on the first results page and checks the opened detail page.
An empty or unavailable reference fails the check. An omission shared by both pages can go undetected.
Only supported read-only Journey patterns use live data. Other scenarios, saved definitions and
previous approvals keep their original values.

### Which Journey tests are runnable

The repository review includes the current approved preparation for each scenario. It lists earlier
preparations of that same revision and Journeys still in analysis without a portfolio under **Excluded from Playwright**. The project definitions still include saved cases. Review the exclusions
before publishing.

Some older Explore-style tests can be exported when their exact operations and approved inputs still
match a supported Playwright contract. If preparation is missing, edited or incompatible, review and
prepare the affected scenario again. Changes to the live site can still cause the published test to fail.

### What travels with the project

Inside the chosen directory, `appraise/definitions/manifest.json` indexes versioned JSON records for modules,
suites, cases and steps, templates, locators and groups, filter tags and environment names. Stable IDs preserve
relationships between records. Environment credentials, machine paths and repository connections stay local.
The adjacent `appraise/understandings/` folder contains current knowledge statements, feature paths, relationships
and review flags. Source links, test results and raw browser evidence stay local. Review the statements in **Changes**
before publishing, along with any values you entered directly into steps or descriptions. The snapshot supports versioning and inspection.
There is no automatic import or one-click restore. For reviewed two-way editing, use team sync below.

The runnable package includes `APPRAISE.md`, its own dependencies, generated scenarios and Playwright
configuration. Follow [Run saved tests outside AppraiseJS](running-tests.md#run-saved-tests-outside-appraisejs)
from your chosen folder.
AppraiseJS stops on conflicting files. Restore the last published version or choose another folder.
Disconnecting keeps your files and commits. **Forget saved GitHub sign-in** removes this computer's saved access
across projects. Manage installation permissions separately on GitHub.

### How GitHub sign-in works

The shared AppraiseJS Automation app requests read and write access to repository contents and workflows
for publishing tests and optional CI files. GitHub also grants read access to metadata. Limit installation
to the repositories you want to use. You do not need a personal access token or your own GitHub App.

Start from localhost or 127.0.0.1. Finish in the same browser within 15 minutes. If AppraiseJS restarts,
begin again. The hosted service at `appraisejs-github-auth.hasnatjamil2018.workers.dev` handles authorization and token renewal.
AppraiseJS keeps the user access token and encrypted renewal credential in your OS credential manager.
Repository lists, files and commits go directly between this computer and GitHub.
If the service is unavailable, you can still use Local Git.

If you tried the earlier private app preview, reconnect once through the shared app. Your project destination
stays local. The previous app is separate. Review its access under GitHub Settings → Applications and
remove it if you no longer use it.

## Team sync in an application checkout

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

1. Open **Integrations → Repository → Source checkout and team sync**.
2. Under **Collaboration agent**, enter the branch and remote, then press **Connect**.

Integrate, commit, push and resolve start off. AppraiseJS names the ones it needs when you first need them, or you can
turn them on in **Advanced permissions and diagnostics**. They stay on until you turn them off there.

## Publish and receive

Open **Integrations → Changes** and expand **Source checkout and team sync** if shown. **Sync** shows the tracked branch, how many changes are incoming and outgoing,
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

## Push a GitHub branch and open a draft pull request

The host needs GitHub CLI read access (`APPRAISE_GITHUB_CLI_ENABLED=1`). To enable branch actions, also set
`APPRAISE_GITHUB_BRANCH_WRITE_ENABLED=1` and restart AppraiseJS. Git needs push access to the same origin.
In **Repository**, verify GitHub read access and choose the base branch.

In **Changes**, choose **Review GitHub branch**. Check the repository and branch names and expand
**Reviewed commits**. With a clean feature branch ahead of the base, confirm **Push branch**. Once the GitHub
tip matches your local commit, confirm **Open pull request** separately. This creates a draft. If AppraiseJS
cannot verify the outcome, check the remote branch and open PRs on GitHub before taking any further action.

Leave the local registration file `.appraisejs/project.json` in place and uncommitted. AppraiseJS checks
it against the registered project and hub. Keep other local files out of that directory.

## Resolve a competing label on a pull request

Connect the collaboration agent to the PR base on `origin`. Receive the shared tests first. With the feature
branch checked out, fetch the latest base in Git. Open **Changes → Review GitHub branch**. The open PR and
the checkout must point to the same commit. **Conflict review** supports one scenario title or locator name
changed differently on both branches, with the rest of the test behavior unchanged.

Use a clean, dedicated checkout for conflict review. Each reviewed revision can have up to 96 tracked
files. The checkout must contain only regular tracked files up to 128 KiB each and the local registration
file. Ignored build output and links also prevent an exact review. If the PR still shows an earlier base,
AppraiseJS checks GitHub's conflict status and the common history against the current branch tips.
If GitHub is still calculating the conflict, refresh the review after it finishes.

Review the labels and choose the version to keep. You can revise the choice and inspect the proposal history.
Choose **Review local resolution**, then confirm creation of the local branch. This uses the same host write
opt-in. AppraiseJS creates a two-parent commit on a separate `appraise/land-resolution/…` branch. Your
checkout, index, remote branches and open PR stay as they were. Review and test the resolution before
publishing it through your usual Git workflow.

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

- Once a project has its first Quality Journey, its existing tests are locked. Saving edits to them, or receiving
  changes to them, is refused and nothing changes.
- You can still add tests to a new suite. Journeys never use them, so you can keep changing them. They are marked
  **Not reviewed**, as are tests that Chat saves. A teammate who receives them gets ordinary tests, which their
  project's lock covers.
- This exchange shares tests, not generated code. Exported files in `appraise-tests/` are ordinary code: commit, merge and
  resolve them with Git.

[Repository collaboration](../repository-collaboration.md) covers the exact limits.
