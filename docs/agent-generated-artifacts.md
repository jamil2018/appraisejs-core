# Agent Generated Artifacts

`prisma/migration-inventory.json` is an independently shipped migration integrity reference. Authors update it only
with `npm run migration:inventory:update` alongside reviewed SQL changes. `npm run migration:inventory:check`,
startup, migration rehearsal, template preparation and package checks validate it without regenerating it.
The scaffold copies the same inventory and verifies all migration names and SQL hashes, including actual tarball
contents. `packages/create-appraisejs/scaffold-README.md` is the package-owned source for the generated README.

Generated and runtime artifacts are derived from canonical source, immutable quality identities, or managed TestRuns. Do not patch them to change product behavior.

| Surface                                                                                           | Status                             | Agent rule                                                                    |
| ------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| Selected Git folder including `appraise/definitions/`                                             | Reviewed automation distribution   | Use the automation repository service and private receipts.                   |
| Legacy `automation/*` outside `automation/appraise/*`                                             | legacy target-local files          | Never import, regenerate, or execute them as Appraise authority.              |
| `automation/reports/*`                                                                            | legacy target-local output         | Do not commit or use it as Appraise runtime evidence.                         |
| `.appraise/projects/<project-id>/runtime/*`                                                       | managed runtime capsule projection | Never hand-edit; manifests and execution artifacts are receipt-owned.         |
| `automation/appraise/*`                                                                           | reviewed distribution output       | Publish through Changes. Never import definitions as runtime authority.       |
| `appraise/collaboration/*`                                                                        | reviewed collaboration exchange    | Read/write only through the bounded collaboration service and operation.      |
| `graphify-out/*` in any directory                                                                 | local source graphs                | Rebuild with the prescribed Graphify command. Do not commit.                  |
| `packages/create-appraisejs/templates/base`                                                       | prepared scaffold template         | Change canonical root/base source, then prepare the template.                 |
| prepared scaffold databases                                                                       | seeded templates                   | Keep deterministic and free of credentials, machine paths, or personal state. |
| `.appraisejs/*`                                                                                   | local harness state                | Do not hand-edit or commit.                                                   |
| `.appraise/*`, `.playwright-cli/*`, `.next`, `dist`, coverage, reports, logs, traces, screenshots | local runtime output               | Keep untracked unless a fixture is intentionally approved.                    |

`npm run release:check:artifacts` enforces the tracked-artifact boundary. When a generated diff appears, identify its generating command and update canonical source before including it. ESLint excludes compiled package `dist` output; canonical package source remains linted, and package builds validate generated declarations.
