# Installation

## Before you begin

**Installing 1.0 after 0.4.0? Use a new folder and a separate database.** There is no supported
in-place upgrade from published 0.4.0. Stop the old app and its workers, then back up the whole
installation. Keep the original app, SQLite database, configuration, custom files and report artifacts
together. Clear any inherited `DATABASE_URL`. Never point 1.0 at the old database or a copy of it.

Use Node.js 22 (package minimum 20.19), npm and Git. Work on a single-user machine.
Keep Appraise on loopback. Linux browser installation can require permission to install system packages.

## Step-by-step procedure

For a **fresh core checkout**, open the new checkout at your chosen release revision. After creating
`.env`, check that its SQLite path belongs to this checkout before continuing. Stop on any error.

```sh
npm ci
npm --prefix packages/appraisejs ci
npm --prefix packages/create-appraisejs ci
npm run setup-env
# Check that DATABASE_URL in .env points to this new checkout.
npm run generate-db-client
npm run migrate-db
npm run sync-step-definitions
npm run install-playwright -- chromium
npm run build
npm run start
```

The three installs use the lockfiles for the app, CLI and scaffolder. Check the SQLite path in
`.env` before migrating. For development, run `npm run dev:web` after browser installation
instead of building and starting the production app.

In a Git checkout, installation adds a pre-commit hook when no existing hook or custom
hooks path is configured. It checks staged files for ESLint warnings and errors before
Fallow and React Doctor. Fix any findings and stage the corrections before retrying.

The repository also offers `npm run setup`. It uses `npm install --legacy-peer-deps`, configures Git
and Graphify, prepares SQLite and installs browsers. The package installs and production build are separate.

For a **generated project**, use the README bundled with that project. The
[scaffolder instructions](../../packages/create-appraisejs/README.md) describe the packaged setup,
which includes a build. Running an unpinned `npx create-appraisejs` selects the registry default.
Verify the package revision before using these guides. Clear any inherited `DATABASE_URL` before
scaffolding or running a generated project manually. Automatic setup uses the new project's local database.

### Optional local agent tools

With automatic npm setup, choose `--with-agent` to install the matching CLI and print MCP configuration.
For an existing fresh generated app, run `npm run setup:agent -- --install` when that exact version is available.
During [release rehearsal](../release-rehearsal.md), supply the matching local archive using
`--with-agent=/absolute/path/to/appraisejs-1.0.0.tgz`. The web app works without this step or provider sign-in.
Review the configuration and reconnect your client before checking actual capabilities.

## Open from a shortcut

After production setup, opt in to a project shortcut in the Windows **Start menu** or the Mac's
**Applications** folder under your home directory. Search for **AppraiseJS** and your folder name.
Keep Node and npm installed. The shortcut uses the Node installation that created it.

From the installed app folder you can also run these commands.

```sh
npm run launcher -- install  # create or repair the shortcut
npm run launcher -- open     # open directly, also available on Linux
npm run launcher -- stop     # request shutdown of this launcher-started server
npm run launcher -- remove   # remove the shortcut only
```

Opening starts the local production server if needed. Another click reuses the server and opens
the workspace in your default browser. Select an existing target under **Projects** if prompted.
Closing a tab leaves the server running. Finish active work before stopping. For a manual
`npm run start`, use Ctrl+C in its terminal. No login item or machine startup service is installed.

The launcher checks this installation and its SQLite file on `127.0.0.1:3000`. It uses the project's
`.env` database setting. For a custom port or shell-only database setting, keep using manual startup.
If another app owns the port, check it and close it yourself when safe. The launcher won't switch projects.
If startup fails, check `.appraisejs/launcher.log` and try `npm run start` for diagnostics. After a crash,
only when the server and startup have both ended, remove the stale `.appraisejs/launcher.lock` directory.

### Move or rename a project

Before moving the folder, stop the server and run `npm run launcher -- remove` in the original folder.
After the move, verify the folder and database, run `npm run launcher -- install` there and check that
you can open a saved report. The launcher opens the app's start page. It does not restore the last tab.

If you already renamed the folder, installing or removing the new shortcut leaves the old name in place.
Find the old entry in your user Applications folder or Start menu. Check both the old folder name and
the eight characters in parentheses against the first eight characters of `.appraisejs/launcher.id` in
the moved folder. Delete only that obsolete shortcut. If unsure which one it is, leave it and use
`npm run launcher -- open` from the verified folder.

Never scaffold a replacement over existing data. For older installations without the launcher command,
keep using `npm run start` until you back up your data and upgrade the application.

## Checkpoint

Open [the local app](http://127.0.0.1:3000/) at the default port. Add or select a project and check
that you can open **Workspace**. A project can start empty.

## Recovery steps

### Upgrading an existing installation

Stop the server and workers before making a backup. Keep the entire original installation, including
SQLite, configuration, local state, custom files and report artifacts. Verify that the backup is readable.
Never run the scaffolder over that folder or replace your database with a seed.

**Published 0.4.0 has no supported in-place upgrade to 1.0.** Keep the matching application and its
backup together if the database predates `20260906090000_quality_journey_authority`. Restore a copy
in a separate directory and check that an old report opens with the original application. Preserve
the original even if the copy works.

To start using 1.0, install it in an empty folder with a separate database. Recreate and review the
cases and environments you need under the correct project, then run them again. Keep the old reports
with 0.4.0. Installing intermediate versions cannot establish the
[missing ownership and revision history](../quality-journey-compatibility.md#published-040-workspaces).

For a compatible newer installation, rehearse the upgrade on an offline copy. Update application files
from the matching release, preserving local data and customizations. Verify that `.env` and any shell
`DATABASE_URL` point to the copy. For a generated app, run `npm run setup`, then `npm run start`.
For a core checkout, follow the [checkout procedure](#step-by-step-procedure), including `npm run build`
before startup. Check the original projects, cases and reports before switching over. On failure, stop the copy and return to the untouched application
and database together. Do not open upgraded storage with older binaries or edit migration history.

### Browser and storage checks

If project registration reports a read-only database, check that Appraise can write to the database
file and its containing folder. Retry registration in the same dialog once storage is writable.

If the browser is missing, run `npm run install-playwright -- chromium` in the project.
For an existing database, back it up before applying a known upgrade with `npm run migrate-db`.
If startup refuses the database, preserve it and check [storage compatibility](../quality-journey-compatibility.md#storage-upgrades-and-refusal)
before trying again. Never reset history to bypass an upgrade refusal.

## Next step

Follow the [quick start](quick-start.md).
