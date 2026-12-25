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
3. In **Advanced permissions and diagnostics**, turn on integrate, commit, push and resolve. They start off.

## Publish and receive

Open **Collaboration**, then **Changes**.

- **Prepare publication** lists what you changed since the last shared version. **Publish changes** commits and pushes it
  with your Git identity.
- **Prepare receive** fetches the tracked branch and lists what is new, with the commits that brought it.
  **Apply received changes** updates your project.

Receive before you publish. AppraiseJS refuses to publish over shared changes you have not received.
Unpublished edits stay yours when you receive, and are published next time.

The first time you receive a shared environment, match it to one of your own. Only its name is shared.

## When both of you changed the same test

Prepare receive shows the last shared version, yours and the incoming one side by side. Choose **Keep yours** or
**Use incoming** for each. Nothing is preselected and nothing is applied until you choose. To combine both, keep yours,
edit the test, then publish.

If you both committed before exchanging, Git cannot fast-forward. AppraiseJS then asks an agent for a resolution.
Write a direction first, such as which requirement is correct. The proposal appears as a fourth column, and only
**Accept proposal** applies it.

## Run the tests that changed

A clean merge does not mean the tests agree. After you apply a receive, **Run the affected tests** lists every test
either side changed and whether it passed since. Two tests can expect different thresholds without any conflict.

## Read who did what

- Commit authors come from Git, which does not verify them.
- An agent's resolution is shown under the name the agent gave.
- A decision shows that a person accepted it in this workspace. The workspace does not identify who.

## Recovery steps

- **Your checkout and the tracked branch are on different commits:** receive first, or push your own commits.
- **Commits that change files outside your shared tests:** run `git pull --ff-only`, then prepare receive again.
  AppraiseJS does not merge application code.
- **You and a teammate each created an item with the same name:** rename or delete yours, then receive again.
- **The shared test files are not valid:** do not resolve conflicts in `appraise/collaboration/` by hand. Restore the
  folder from the last good commit.
- **A step started and has not reported a result:** press **Check interrupted step**.

[Repository collaboration](../repository-collaboration.md) covers the exact limits.
