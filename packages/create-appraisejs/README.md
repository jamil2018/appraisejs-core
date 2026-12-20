# create-appraisejs

Scaffold a new [AppraiseJS](https://github.com/jamil2018/appraisejs-core) project.

## Quick Start

```bash
npx create-appraisejs@latest
```

To select the blank template:

```bash
npx create-appraisejs@latest --template blank
```

The CLI will ask for:

1. The target directory. It must not exist yet, or it must be empty.
2. The template: `starter` or `blank`.
3. The package manager: `npm`, `pnpm`, `yarn`, or `bun`.
4. Whether to run the production setup immediately.
5. Which Playwright browsers you want available: `chromium`, `firefox`, and/or `webkit`.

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
5. Starts you with a clean automation workspace: `automation/config/environments/environments.json` is reset to `{}`, `automation/mapping/locator-map.json` is reset to `[]`, starter features, locators, and reports are not bundled into the generated app, and reusable step definitions are included only for the `starter` template.
6. Optionally runs the project's `setup` script and then installs any Playwright browsers you selected.

If you skip setup, the CLI still prints the exact next commands to run.

When the project uses the bundled Git hook, `npm run quality:lint:commit` checks the staged
files for ESLint warnings and errors. Stage any fixes before retrying a commit.

## MCP and agent setup

Run `npm run setup:agent` for the expected capability inventory and `npm run setup:mcp` for connection settings.
Both commands print guidance offline. For stdio registration or `npm run dev:mcp`, install the separate `appraisejs`
CLI on the client PATH. Use `npm run dev:web` for the web app alone. After registering a transport, reconnect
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

The printed `cd` command quotes project paths containing spaces for POSIX shells and Windows PowerShell. Keep the quotes when copying the command.

If npm setup stops partway through a generated project, keep the project folder. When a lockfile is available and
the install is incomplete, run `npm ci --legacy-peer-deps` in that folder to replace the incomplete dependencies,
then run `npm run setup`. Check that the selected browsers are installed before starting a run.
