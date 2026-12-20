# Installation

## Before you begin

Use Node.js 22 (package minimum 20.19), npm and Git. Work on a single-user machine.
Keep Appraise on loopback. Linux browser installation can require permission to install system packages.

If you disconnect an agent, its existing MCP session loses access to project resources. Follow the [MCP setup guide](../agent-mcp-setup.md) to reconnect.

## Step-by-step procedure

For a **fresh core checkout**, open the repository root at your chosen release revision. Check that
`DATABASE_URL` does not point at another project. Run these commands in order, stopping on any error.

```sh
npm ci
npm --prefix packages/appraisejs ci
npm --prefix packages/create-appraisejs ci
npm run setup-env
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
Verify the package revision before using these guides.

## Checkpoint

Open [the local app](http://127.0.0.1:3000/) at the default port. Add or select a project and check
that you can open **Workspace**. A project can start empty.

## Recovery steps

If npm setup stops partway through a generated project, keep the project folder. When a lockfile is available and
the install is incomplete, run `npm ci --legacy-peer-deps` in that folder to replace the incomplete dependencies,
then run `npm run setup`. Check that the selected browsers are installed before starting a run.

If the browser is missing, run `npm run install-playwright -- chromium` in the project.
For an existing database, back it up before applying a known upgrade with `npm run migrate-db`.
If startup refuses the database, preserve it and check [storage compatibility](../quality-journey-compatibility.md#storage-upgrades-and-refusal)
before trying again. Never reset history to bypass an upgrade refusal.

## Next step

Follow the [quick start](quick-start.md).
