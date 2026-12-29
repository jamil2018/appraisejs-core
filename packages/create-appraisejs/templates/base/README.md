# AppraiseJS

This generated app stores authored tests and Quality Journeys locally in SQLite. Node.js 20.19 or later is required.

**Installing 1.0 after 0.4.0? Use a new folder and a separate database.** There is no supported
in-place upgrade from published 0.4.0. Stop the old app and its workers, then back up the whole
installation. Keep the original app, SQLite database, configuration, custom files and report artifacts
together. Clear any inherited `DATABASE_URL`. Never point 1.0 at the old database or a copy of it.

## First setup

Check that any existing `.env` in this new folder points to this app’s own SQLite database.
If you skipped automatic setup, run `npm run setup` here. It installs dependencies, creates local
configuration, prepares SQLite, seeds Step Definitions, builds the app and protects seeded files.
Run `npm run start` to open the production app. Use `npm run dev` for local development.
Install desired browsers with `npm run install-playwright -- chromium` before browser execution.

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

## MCP and agent setup

Run `npm run setup:agent` for the expected capability inventory and `npm run setup:mcp` for connection settings.
Both commands print guidance offline. With npm, choose `--with-agent` during automatic setup or run
`npm run setup:agent -- --install` afterward to install the matching local CLI and print MCP configuration.
This requires the matching npm release. For a rehearsal, pass the verified CLI archive instead with
`--with-agent=/absolute/path/to/appraisejs-1.0.0.tgz` or append the archive path after `--install`.
Other package managers can add the exact matching `appraisejs` version locally with their own install command.
No provider sign-in or client configuration change is made. Use `npm run start` or `npm run dev:web`
without an agent. After registering a transport, reconnect
your client and call `project_diagnostic` against the intended workspace to verify actual capabilities.

## Provider setup and Journey operation

Open **Settings → Agent setup** in the running app to connect a provider for reviewed project-chat lookups. ChatGPT
uses browser consent and private OS credential storage on macOS, Windows or Linux; Windows needs Node 22.13 or later, and Linux needs desktop Secret Service and
`secret-tool`. Claude Code requires a verified, digest-pinned official executable and its own sign-in on a supported
Mac. Grok Build requires a pinned official CLI bundle and its own sign-in on a supported Mac. Settings reports unavailable
providers and connection failures without making another provider a prerequisite. A saved lookup still needs its own
review before sending it to the selected provider. Native Codex lookups require a configured, verified macOS
app-server executable and a connected ChatGPT account.

For a managed Quality Journey, use ChatGPT on Windows or Linux, or any provider on a supported Mac. Choose the installed **Managed worker** on the Journey brief.
The saved worker choice is separate from the project-chat lookup provider. Appraise manages eligible role work and
waits at its own review and execution-consent gates; installing a CLI or opening its sign-in screen does not start a
Journey. Read the current Journey stage and blockers before acting.

The separate `appraisejs` CLI/MCP package remains available for authenticated external coordinator assignments and
manual work. Follow **Agent setup** for MCP registration and Codex plugin diagnostics, then use the project
diagnostic on the intended hub and target. Existing external assignments require their versioned claim, admission,
and outcome checks; they do not use the retired desktop Journey ticket handoff. Unknown host versions or stale task
schemas require capability checks and explicit reconnect. A plugin version, tool list, or successful launch does not
prove task liveness, exact schema capture, or lifecycle authority. **Last checked** records a successful status
observation, not agent activity; silence means unknown.

Analysis answers, scenario review/revision, execution consent, remediation, report review and closure remain human
decisions in Appraise. Discovery starts anonymously; authenticated discovery needs the qualified Appraise browser
and human sign-in/MFA. Credentials never go into prompts or artifacts. Execution uses the consent-bound runtime
capsule and sealed evidence; independent TestRuns and agent prose cannot satisfy Journey gates.

## Recovery and upgrades

### Upgrading an existing installation

Stop the server and workers before making a backup. Keep the entire original installation, including
SQLite, configuration, local state, custom files and report artifacts. Verify that the backup is readable.
Never run the scaffolder over that folder or replace your database with a seed.

If the database predates `20260906090000_quality_journey_authority`, keep it with the matching
older application. To check the backup, restore it to a separate folder and open an old report
with that same application. Keep the original intact. In 1.0, recreate and review the cases and
environments you need under the correct project and run them again. Old reports stay with 0.4.0.

For a compatible newer installation, rehearse the upgrade on an offline copy. Update application files
from the matching release, preserving local data and customizations. Verify that `.env` and any shell
`DATABASE_URL` point to the copy. Run `npm run setup`, then `npm run start`. Check the original projects,
cases and reports before switching over. On failure, stop the copy and return to the untouched application
and database together. Do not open upgraded storage with older binaries or edit migration history.

### Compatibility checks

Back up SQLite before upgrades. `npm run migrate-db` validates migration inventory and stored migration history
before deploying the matching application. Missing/changed migration files, future history or ambiguous migration
records refuse access. Restore matching application files; do not regenerate inventory to hide installation damage,
reset the DB, edit migration history or invoke bare Prisma to bypass refusal. Unknown/newer storage refuses supported
downgrade. Direct DB access, arbitrary older binaries and concerted code/inventory replacement remain outside this guard.

After a lost reply or restart, reread durable outcomes and reconcile the same assignment/cycle before retrying an
effect. Human waits retain blockers; reconnect never fabricates approval or renews a lease. An explicit hosting
transfer requires current state, quiescence, and Appraise approval before it fences the predecessor. Target changes
require explicit rebinding or refusal while preserving historical evidence.

Use **Pause journey** to fence admissions and reconcile owned execution/browser cleanup. `CANCELLING` is not terminal:
output completion, a valid live-supervisor stop receipt and browser-close acknowledgement must join. Lost private
ownership or ambiguous effects remain blocked for manual investigation. Never signal persisted PIDs/PGIDs, infer
cleanup from an empty local map, or erase historical evidence. Appraise does not attest external Codex stop or background wake.

`appraisejs agent disconnect --cwd <hub> --json` revokes hub access without deleting data. Appraise plugin uninstall
revokes before removing guidance; raw Codex plugin removal alone does not. Already admitted work still needs pause
and reconciliation. Intentional reconnect rotates credentials: `appraisejs agent reconnect --cwd <hub> --json`,
reconfigure transport using `agent setup --json`, reconnect/start a fresh task, diagnose and reread authoritative state.
Previous credentials stay rejected; ownership and approvals remain unchanged.

These operational controls are not a release qualification or host-isolation attestation. Consult the installation's
current diagnostics and retained evidence before making a deployment decision.
