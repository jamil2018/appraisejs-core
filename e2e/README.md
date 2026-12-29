# AppraiseJS E2E tests

Playwright UI tests run against a local Next.js server with an isolated SQLite database. Data is reset and seeded before each test via Prisma helpers in `e2e/helpers/test-data.ts`.

## Commands

- `npm run validate:e2e` — full suite, one group after another
- `npm run validate:e2e -- --machine=1/3` — the part of the suite that one CI machine runs (also `2/3` and `3/3`)
- `npm run validate:e2e:smoke` — smoke gate only (`@smoke` tag)
- `E2E_GREP=@crud npx playwright test` — run a tagged subset locally

## CI and parallelism

Release CI runs every browser test on each pull request, split across three `browser-tests` machines.
Machine 1 runs only the long checkout pilot, which needs no production build. The other two run
`npm run build` and then two lanes side by side, each with its own port, server and database.
`e2e/run-suite.mjs` defines the groups and lanes. A new spec file joins the `app` group unless another group
names it. If one lane becomes much slower than the others, move a file to another group there.
Failed runs keep their screenshots and videos as a `browser-test-failures` artifact for seven days.

`e2e/start-server.mjs` recreates the group's database and applies migrations before serving the production
build. The checkout pilot uses its own development server with a test provider.

Keep `workers: 1` and `fullyParallel: false` in `playwright.config.ts` until each worker gets an
isolated database. Spec files reset and seed the same SQLite file in `beforeEach`, so parallel
workers cause unique-constraint and foreign-key failures in CI and locally. Only whole groups may run side by side.

## Layout

| File                         | Purpose                                          |
| ---------------------------- | ------------------------------------------------ |
| `appraise-smoke.spec.ts`     | Fast regression gate                             |
| `navigation.spec.ts`         | Route matrix and dashboard attention links       |
| `crud-configuration.spec.ts` | Configuration entity CRUD                        |
| `crud-tests.spec.ts`         | Suites, cases, template-based create             |
| `authoring.spec.ts`          | Inline dialogs, flow panel, authoring            |
| `first-test.spec.ts`         | Web address to a real passing run, own database  |
| `runs-and-reports.spec.ts`   | Seeded runs, reports, create form (no execution) |

Helpers live under `e2e/helpers/` (`ui`, `navigation`, `table`, `forms`, `test-data`).

## Seed model

`seedCoreData()` provisions modules, environments, tags, locators, template steps, a test case and suite, a completed run with report, and dashboard metric variants (failed, queued, running runs; attention metrics for drawer links).

Seeded IDs are exported as `seededIds` for deep-link tests.

## Scope boundaries

**In scope:** UI flows with deterministic Prisma seed data.

**Out of scope (covered elsewhere):**

- Live `cucumber-js` execution and report JSON ingestion, except in `first-test.spec.ts`
- Locator picker companion / external browser extension flows
- Runtime capsule execution, which is covered by focused runtime and artifact-access suites

## Debugging

- Traces: `trace: 'on-first-retry'` in `playwright.config.ts`
- Videos/screenshots retained on failure
- Run a single file: `npx playwright test e2e/navigation.spec.ts`
- UI mode: `npx playwright test --ui`
- If a local server is already listening with an older SQLite schema, use a fresh port so Playwright starts a
  new server, recreates its isolated database, and applies migrations: `E2E_PORT=3201 npx playwright test e2e/authoring.spec.ts`.
