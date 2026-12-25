# Scaffold Template Sync

This document helps agents work safely with AppraiseJS scaffold templates.

## Mental Model

The root app is the canonical source for scaffolded app behavior. `create-appraisejs` stores one full package-owned
base template plus small flavor overlays for starter and blank projects. Do not manually patch generated template
contents when a root/base source change should flow through template preparation.

Template preparation copies both `tsconfig.json` and `tsconfig.build.json` alongside `next.config.ts`.
The production config extends the editor config and excludes test and mock files from Next.js type checking.

The root and generated apps use Next.js 16.5.3 with React 19.2.7 in the lockfile. Keep the AppraiseJS Node.js
minimum at 20.19 or later. When upgrading Next.js, regenerate the base manifest and lockfile together and verify
a fresh Starter production build with the local startup script bound to loopback.

## Key Locations

- Root app source: `src/`, `automation/`, `prisma/`, `public/`, `scripts/`, root config files
- Shared template exclusion rules: `src/lib/template-sync-utils.ts`
- Scaffold package: `packages/create-appraisejs`
- Published base template: `packages/create-appraisejs/templates/base`
- Published flavor overlays: `packages/create-appraisejs/templates/flavors/starter`, `packages/create-appraisejs/templates/flavors/blank`

## Repository-only files

Generated apps contain no AppraiseJS tests. Template preparation leaves out unit and integration tests, `src/test/`,
`e2e/`, `scripts/tests/`, compiled tests in internal package output and the runtime capsule test fixtures. It also
leaves out the Vitest and Playwright suite configuration, the `validate*` and `operation:certify` commands, and the
development dependencies that only those tests import. The rule is `shouldExcludeTemplatePath` in
`src/lib/template-path-exclusions.ts`, so a new test file needs no entry of its own. Scripts, configuration and
packages that only support tests are listed in `packages/create-appraisejs/src/template-boundary.ts`.

`npm test` in a generated app runs the user's own Cucumber scenarios. To test AppraiseJS itself, work in this
repository.

Repository release qualification targets under `scripts/fixtures/qualification-targets/` are excluded as well. They
have no installed runtime consumer.

## Sync Flow

1. Make behavior changes in the root/base source first.
2. Run `npm --prefix packages/create-appraisejs run prepare-template`.
3. Review the base template and flavor overlay diffs before finishing.

TypeScript sync scripts execute once through TSX with the temporary workspace configuration. A failed child
propagates its error without a second loader attempt, including failures after partial fixture writes. The outer
seed preparation retains its existing local seed fallback; offline verification must keep both repository seed
database candidates absent when fresh migration and sync are required.

`prepare-template` intentionally resets scaffold artifacts, including report output, the environment file, and the
locator map starter shape. Preserve those reset rules unless the task explicitly changes scaffold seeding behavior.
It also copies `.fallowrc.json` and `config/` so scaffolded release and quality scripts always ship with the ratchet
baselines they reference. The bundled pre-commit command runs
`scripts/run-eslint-commit.mjs` against the Git index before the Fallow and React Doctor checks.
Keep the script, ESLint configuration and package command in sync through template preparation.

Every `graphify-out/` directory is excluded from the prepared template. Locally built graphs support AppraiseJS
development and should not increase the installed scaffold or published `create-appraisejs` package size.
Appraise's local managed-worker owner key directory is excluded from template preparation, including under `prisma/`.

The repository's swarm-routing configuration, agents, ledger utilities, development-harness catalogs, learning records,
and harness-only commands are also excluded.
Managed-Journey qualification scripts are repository-only. Canonical Journey services, contracts and migrations are
synchronized normally.

Generated projects retain their own bundled `check:harness` command, which verifies that this repository-only
orchestration surface has not leaked into the scaffold.

Prepared scaffold databases may contain authored starter assets, but they must not contain machine-local coordinator
credentials, leases, personal layouts, durable event rows, test runs, or reports. Template preparation verifies this
invariant before publishing the bundled starter and blank templates. They must also contain zero `TargetProject`
rows so a generated app cannot inherit the producer machine's repository or temporary build path.
The M04 runtime check also requires zero provider runs, dispatch intents, observations, and wake intents, including
any persisted thread or turn handles on those records. A provider hub slot may exist only when all ownership fields
are empty: `providerRunId`, `intentId`, `sendBoundaryId`, and `reservedAt` must be null. An idle singleton is allowed;
no provider correlation or occupied slot is seeded into either flavor.

Starter and blank currently share the same schema and Step Definition seed inputs. Template preparation therefore
migrates and seeds one canonical temporary database, copies it to both flavor overlays, and verifies each composed
flavor independently. Preparation fails before reuse if the registered Step Definition readiness inputs diverge.

## When Direct Template Edits Are Acceptable

Direct edits can be appropriate for template-only metadata, README content, scaffold packaging behavior, or files that
template preparation intentionally preserves. Check `packages/create-appraisejs/scripts/prepare-template.ts` before
assuming a file is template-only.

Generated projects retain the guarded `npm run migrate-db` and startup scripts described in
[Quality Journey compatibility](quality-journey-compatibility.md). Unknown storage is refused before readiness writes;
the preparation workflow does not weaken that guard or reset a user database.

Preparation refuses incomplete or changed migration inputs against the checked-in integrity inventory before
copying root/base source; it never regenerates the inventory. Package validation compares the actual packed
scaffold's migration names and SQL hashes with canonical source. The package-owned `scaffold-README.md` is copied
to the generated project's README so first-setup and recovery instructions ship with the app.

## Validation

- For root-to-template or scaffold package changes, run `npm --prefix packages/create-appraisejs run prepare-template`.
- For CLI/package behavior changes, consider `npm --prefix packages/create-appraisejs run test`.
- For broad template changes, consider `npm --prefix packages/create-appraisejs run build`.
- In a clean checkout or package CI job, install both root and `packages/create-appraisejs` dependencies before the
  package build. Template preparation executes the root-owned Prisma migration and sync toolchain because root source
  remains canonical; it does not fall back to an untracked development database in release CI.
- Repository secret checks build and inspect a temporary database from canonical migrations. They do not require or
  mutate an ignored developer database, and they remove the temporary database after inspection.
- Review prepared database verification whenever a new machine-local or runtime-only Prisma model is added.

## Never Do

- Do not edit `packages/create-appraisejs/templates/base` or flavor overlays instead of changing root source.
- Do not preserve local report output in scaffold templates unless the task requires fixture changes.
- Do not reintroduce duplicate full starter and blank app template trees.

## Chat control

Generated projects inherit the shared agent control bus and ChatTurn migration. The offline Claude worker prototype stays outside the scaffold. Production uses fresh Claude processes with executable verification.
