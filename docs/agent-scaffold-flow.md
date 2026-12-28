# Agent Scaffold Flow

`create-appraisejs` is bundled-only. It ships one full base app template and small flavor overlays inside the package.
It does not fetch a remote template during normal scaffolding.

Runtime capsule diagnostics are hub-owned in Appraise 0.5. The full base template includes their route, durable attempt
schema, and artifact gateway because a generated AppraiseJS installation can become the hub; package CLI/MCP clients
and registered target workspaces still connect back to that hub rather than receiving a separate diagnostic runtime.

The starter and blank flavors share one prepared database while their registered database inputs remain identical.
Preparation performs migrations and Step Definition synchronization once, copies the result to both overlays, and
still verifies both composed templates independently.

## Current Model

- Base template: `packages/create-appraisejs/templates/base`
- Starter overlay: `packages/create-appraisejs/templates/flavors/starter`
- Blank overlay: `packages/create-appraisejs/templates/flavors/blank`
- Preparation command: `npm --prefix packages/create-appraisejs run prepare-template`

## Working Rules

Make behavior changes in root/base source first when generated projects should inherit them. Then run the preparation
command and review the base template plus flavor overlay diffs. Direct template edits are limited to package metadata,
README content, packaging behavior, or files that preparation intentionally preserves.

Prepared templates should start with clean runtime output. They may contain seeded starter data, but must not contain
machine-local coordinator credentials, leases, durable events, test runs, reports, or personal layout state.
Fresh prepared databases must also contain no registered `TargetProject` rows; target identity is discovered and
registered in the generated user's workspace, never inherited from the repository or template-build directory.
The same verifier rejects M04 provider runs, dispatch intents, observations, wake intents, and occupied provider hub
slots in both flavors. An idle singleton slot with no run, intent, send boundary, or reservation timestamp is allowed.
Prepared apps inherit the canonical provider schema and services without any runtime correlation or native handles.

## Project launcher

The optional post-setup prompt delegates to the generated `scripts/launcher.mjs`. Synchronize it, its helpers,
`scripts/start-local.mjs` and `src/app/api/launcher/route.ts` from the root together. The separate CLI delegates
to the same script. Keep shortcut identifiers, logs and the running server lock under ignored `.appraisejs/`
in the installed project only. The passive HEAD check and browser handoff require no coordinator diagnosis.

Before native qualification, pack both packages and install Starter in a folder containing spaces.
On each OS verify opt-out and opt-in, Start menu or Finder/Spotlight discovery, two rapid clicks, retained
reports after stop and reopen, refusal with a different hub on 3000, moved-folder guidance, repair and
removal. Verify the default browser and npm work from the desktop session without a terminal PATH.

## Validation

- Run `npm --prefix packages/create-appraisejs run prepare-template` for root-to-template or scaffold package changes.
- Run `npm --prefix packages/create-appraisejs run test` for CLI/package behavior changes.
- Run `npm --prefix packages/create-appraisejs run build` for release-like changes. This includes template preparation.
- After preparation, run `npm --prefix packages/create-appraisejs run test:e2e` to exercise the bundled projects.
  In a generated app, `npm run check:harness` checks scaffold boundaries. The repository runs its own broader check.
