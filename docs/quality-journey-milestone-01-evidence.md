# Quality Journey Milestone 01 qualification

Qualified locally on December 1, 2026, using the chat-first workspace on `codex/journey-ux-redesign` at base
`6e45458dfa75beb42b9e693ea86398ad24e2df7f` plus the local Milestone 01 changes. The production Next.js build ID
was `b6RmMXZqL0ArkqTfbsASI`. The build and test ran on macOS arm64 with Node.js `26.13.1`, Next.js `16.4.6`
and Playwright `1.61.1` using Chromium `149.0.7827.55`.

## Historical attribution

The test started from the saved checkout chat. It reviewed the execution scope, gave consent through the app,
and ran R1 against a loopback checkout page. The page omitted the order number, so the R1 assertion failed.
The fixture then made the R2 portfolio active with the same scenario title and a different approved outcome.

| Portfolio | Scenario revision | Title          | Expected confirmation text | Approval                |
| --------- | ----------------- | -------------- | -------------------------- | ----------------------- |
| R1        | `scenario-r1`     | Guest checkout | `Order number:`            | `decision-execution`    |
| R2        | `scenario-r2`     | Guest checkout | `Receipt reference:`       | `decision-execution-r2` |

Through **Journey artifacts → Reports**, the test opened the saved report, tabbed into the embedded report,
and activated the failed step and **View approved assertion** with Enter. The evidence showed R1's revision,
full expected outcome, and approval ID. **Back to report** restored focus to the failed step. Closing the
viewer returned focus to the report entry and preserved the unsent chat draft at both desktop (1280 × 720)
and mobile (390 × 844) viewport sizes. Escape from the mobile artifact list restored focus to its opener.

The original Journey retained one consent, one execution cycle, one run, and one attempt. The loopback page
received one checkout visit. A read-only SQLite query confirmed the persisted identities below after the test.

| Record             | ID                                         |
| ------------------ | ------------------------------------------ |
| Journey            | `qjy_03713bd3-a366-47e4-8b74-1fa22772a425` |
| Prepared capsule   | `prepared-execution`                       |
| Test run           | `qjtr_dc46c90956da22e1256a1540`            |
| Runtime run        | `352e18ca-fac8-4aee-8d1a-62630e9c0462`     |
| Attempt            | `4da15e7d-dc03-431c-a83f-fc28073de587`     |
| Sealed receipt     | `qjeer_4daf203d8bd5f902f1792563`           |
| Report             | `11455b14-a941-420e-80cd-6b3183a53ff4`     |
| Failed report step | `7027bc43-657e-4011-adbd-c54d5992416d`     |

## Missing evidence

The browser test temporarily moved the original sealed report file, reopened the saved failed step, and found
the unverified message with no approval link or assertion detail. It restored the file in teardown. Focused
service tests covered report and step scope, a missing receipt, a receipt whose hash was valid for a different
attempt, and a receipt whose retained content failed its hash check.

## Build and checks

In an isolated copy of the workspace with installed dependencies, the build and browser commands were:

```sh
M01_WORKSPACE=/private/tmp/appraise-m01-build.qeTKor
cd "$M01_WORKSPACE"
NODE_OPTIONS=--max-old-space-size=8192 DATABASE_URL="file:$M01_WORKSPACE/compile.db" \
  NEXT_TELEMETRY_DISABLED=1 npm run build
DATABASE_URL="file:$M01_WORKSPACE/m01-checkout-verified.db" E2E_PORT=3252 \
  node_modules/.bin/playwright test e2e/quality-journey-chat-execution.spec.ts \
  --trace on --output /private/tmp/appraise-m01-verified-playwright
```

The build succeeded and both browser tests passed. The historical test took 28.1 s and the suite took 36.2 s.
Focused ESLint, Prettier, and the Fallow audit passed. Vitest passed 43 tests across the report lineage, report
service, frozen matching, and frozen evidence suites. The build emitted Turbopack filesystem tracing warnings,
and Cucumber reported that its release had yet to be tested with this Node.js version.

The scaffold was regenerated in the isolated copy with `npm --prefix packages/create-appraisejs run prepare-template`.
It applied 108 migrations and seeded 127 step definitions. The generated source refresh includes the existing
chat-first workspace changes from the branch as well as Milestone 01. `npm run graphify:auto` and the graph tree
generator refreshed the source graph and its viewer.

Local evidence is available in `/private/tmp/appraise-m01-build-verified.log`,
`/private/tmp/appraise-m01-verified-playwright.log`, and `/private/tmp/appraise-m01-scaffold-verified.log`.
The source checksum manifest is `/private/tmp/appraise-m01-source.sha256` (SHA-256
`fe8ebecd0c1cfd61b0a3ca3370f2ecae9e77bbaa439923056b6d852f0f403694`). The historical test trace in
`/private/tmp/appraise-m01-verified-playwright` has SHA-256
`89798960ccb20eac84e53dda34cf68134b8db64b32bdf8b166d19c365ef6b0b3`.

## Qualification limits

The fixture seeds both scenario revisions and their direct approvals in disposable SQLite. It exercises actual
execution consent, the Cucumber and Chromium run, evidence sealing, and report navigation. Hosted scenario
publication, carried approvals, physical mobile devices, and other browser engines were outside this check.
Live targets, packed installation, and Milestones 02–04 were outside the qualification scope.
