# create-appraisejs

Scaffold a new [AppraiseJS](https://github.com/jamil2018/appraisejs-core) project.

## Quick Start

**Installing 1.0 after 0.4.0? Use a new folder and a separate database.** There is no supported
in-place upgrade from published 0.4.0. Stop the old app and its workers, then back up the whole
installation. Keep the original app, SQLite database, configuration, custom files and report artifacts
together. Clear any inherited `DATABASE_URL`. Never point 1.0 at the old database or a copy of it.

Use a new or empty folder. To try the 1.0 candidate before publication, run these commands in the
folder containing the verified tarball. The first command should print `1.0.0`.

```bash
npm exec --package=./create-appraisejs-1.0.0.tgz -- create-appraisejs --version
npm exec --package=./create-appraisejs-1.0.0.tgz -- create-appraisejs --template starter
```

After the 1.0 release is available on npm, you can use the exact version.

```bash
npx create-appraisejs@1.0.0
```

To select the blank template:

```bash
npx create-appraisejs@1.0.0 --template blank
```

The CLI will ask for:

1. The target directory. It must not exist yet, or it must be empty.
2. The template: `starter` or `blank`.
3. The package manager: `npm`, `pnpm`, `yarn`, or `bun`.
4. Whether to run the production setup immediately.
5. Which Playwright browsers you want available: `chromium`, `firefox`, and/or `webkit`.

After successful setup on Windows or macOS, choose whether to add a shortcut to your Start menu or
user Applications folder. This defaults to no. Run `npm run launcher -- install` in the generated folder
to add or repair it later, or `npm run launcher -- remove` to remove just the shortcut.
See [opening and stopping a project](../../docs/product/installation.md#open-from-a-shortcut).

## Existing projects

The installer creates a new project. Installing a different CLI does not upgrade an existing app or
migrate its database. Keep 0.4.0 reports with the original app. Recreate and review any cases you
need under the correct 1.0 project and run them again.
See the [upgrade procedure](../../docs/product/installation.md#upgrading-an-existing-installation).

## What The Scaffolder Does

By default, `create-appraisejs` composes the bundled base template with the `starter` flavor overlay shipped inside the
package.

Available templates:

- `starter`: opinionated scaffold with the complete reusable Playwright Step Definition catalog included.
- `blank`: the same runtime scaffold, currently sharing the canonical built-in Step Definition seed with `starter`. Authored target and runtime state starts empty.

During scaffolding it:

1. Copies the packaged AppraiseJS base template into your target directory, then applies the selected flavor overlay.
2. Renames the packaged `gitignore` file back to `.gitignore`.
3. Rewrites `package.json` scripts so they use your chosen package manager.
4. Preserves the seeded local SQLite database at `prisma/dev.db`.
5. Starts you with a clean automation workspace: `automation/config/environments/environments.json` is reset to `{}`, `automation/mapping/locator-map.json` is reset to `[]`, starter features, locators, and reports are not bundled into the generated app, and only `starter` includes the generated step wrappers. Both databases include the built-in definitions.
6. Optionally runs the project's `setup` script and then installs any Playwright browsers you selected.

Leave the installer tarball in the directory where you started `npm exec`. Automatic setup runs
the new project's tools without passing the installer's `--package` option to them.
It uses the new project's database and ignores an inherited `DATABASE_URL`.
Clear any shell override before running project commands manually, including when you skip setup.
The CLI prints the exact next commands to run.

When the project uses the bundled Git hook, `npm run quality:lint:commit` checks the staged
files for ESLint warnings and errors. Stage any fixes before retrying a commit.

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

## Default Local Workflow

From the generated project directory:

```bash
# Install dependencies, create .env, prepare the database, and build the app
npm run setup

# Optional: install only the browsers you need
npm run install-playwright -- chromium

# Start the local production server
npm run start
```

`npm run dev` is still available, but the scaffold is intentionally production-first.

## Generated Project Highlights

The generated project includes:

- a seeded SQLite database at `prisma/dev.db`
- the AppraiseJS dashboard and application code
- canonical built-in Step Definitions and their readiness command
- package-manager-aware scripts such as `setup`, `setup:db`, `setup:full`, and `appraisejs:sync`

The generated project does not include:

- a ready-made `.env` file
- starter feature files under `automation/features`
- starter locator files under `automation/locators`
- automation reports

## Template Storage

The package is bundled-only: it does not fetch scaffold templates from a remote repository at runtime. Published
contents are stored as one full `templates/base` scaffold plus small `templates/flavors/starter` and
`templates/flavors/blank` overlays.

Repository template preparation runs each TypeScript sync script once through TSX with the copied workspace
configuration. A script failure propagates to preparation without retrying it through another loader.

## Common Scripts In The Generated App

| Script                                       | What it does                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `npm run setup`                              | Install dependencies, create `.env`, apply guarded upgrades, build the app, and protect seeded files |
| `npm run setup:db`                           | Create configuration, generate the client, apply guarded migrations and seed Step Definitions        |
| `npm run setup:full`                         | Reinstall dependencies, apply guarded upgrades, rebuild the app and protect seeded files             |
| `npm run install-playwright -- <browser...>` | Install selected Playwright browsers                                                                 |
| `npm run sync-step-definitions`              | Seed or repair canonical built-in Step Definitions                                                   |
| `npm run appraisejs:sync`                    | Alias for `sync-step-definitions`                                                                    |
| `npm run start`                              | Start the local production server                                                                    |
| `npm run dev`                                | Start the Next.js development server                                                                 |

When authoring validation, select a ready Step Definition first. Application-specific behavior remains a reviewed
extension and is never installed as a second reusable-step identity.

## Notes

- Node.js `20.19+` is required.
- The CLI rewrites hardcoded `npm` and `npx` usage inside the generated scripts so `pnpm`, `yarn`, and `bun` work correctly after scaffolding.
- Selecting Playwright browsers in the prompt does not force installation unless you also choose to run setup immediately. If you skip setup, the CLI shows the browser install command in the next steps.

## Agent control bus

Generated apps use the shared agent control bus for Chat, managed Journeys and provider-assisted lookups. Provider sign-in and optional model routing remain separate choices.
