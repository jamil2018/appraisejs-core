# Installation

## Before you begin

Use Node.js 22 (package minimum 20.19), npm and Git. Work on a single-user machine.
Keep Appraise on loopback. Linux browser installation can require permission to install system packages.

## Step-by-step procedure

For a **fresh core checkout**, open the repository root at your chosen release revision. Check that
`DATABASE_URL` does not point at another project. Run these commands in order, stopping on any error.

```sh
npm run setup
npm run build
npm run start
```

Setup installs dependencies, configures Git and optional Graphify tooling, creates a missing `.env`,
generates the Prisma client, migrates SQLite, syncs built-in steps and installs Playwright browsers.
It preserves existing configuration. The separate build prepares the production app.
For development you can instead run `npm run dev:web` after setup.

For a **generated project**, use the README bundled with that project. The
[scaffolder instructions](../../packages/create-appraisejs/README.md) describe the packaged setup,
which includes a build. Running an unpinned `npx create-appraisejs` selects the registry default.
Verify the package revision before using these guides.

## Checkpoint

Open [the local app](http://127.0.0.1:3000/) at the default port. Add or select a project and check
that you can open **Workspace**. A project can start empty.

## Recovery steps

If the browser is missing, run `npm run install-playwright -- chromium` in the project.
For an existing database, back it up before applying a known upgrade with `npm run migrate-db`.
If startup refuses the database, preserve it and check [storage compatibility](../quality-journey-compatibility.md#storage-upgrades-and-refusal)
before trying again. Never reset history to bypass an upgrade refusal.

## Next step

Follow the [quick start](quick-start.md).
