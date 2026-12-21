# AppraiseJS release QA checkpoint · 21 December 2026

Testing paused by request. Release remains on hold. The fixes branch is
`codex/qa-live-fixes`, based on `8bbf04adead263e818fd866fb74f6044141cdc2b`.
The previous checkpoint was `34274d963d8176d24916d3da313158dfef578967`.
The separate provider integration candidate remains at `b90161e225bb1dfa0d6ff61130b43a2a332778df`.
Its mock-provider results and the earlier live Journey results belong to different builds.

The local release register records 1,642 passes across builds out of 1,883 checks.
Of 241 unresolved, 214 are partial, 21 blocked and 6 failed. There are 60 unresolved P0s.
The open rows comprise 137 workflows, 55 MCP, 18 regression, 14 safeguards, 8 HTTP,
8 Actions and 1 page. The local dashboard and evidence live under `outputs/qa-live`.
The register tracks engineering results separately from real-user workflows.

## Next checks when resumed

- WOR-109 remains failed. Five real completed reports with three failures displayed a case
  failure rate of 75% over four runs. The correct rate is 60%. This checkpoint moves the
  final refresh after the completion commit, including cancellation with completed cases.
  The initial independent review identified the cancellation gap. The revised change passed
  58 focused tests, 119 Starter tests and the production build. Repeat the independent review
  and verify actual case totals after fresh passing, failing and partially cancelled runs.
  A mocked call-order check alone cannot establish persisted totals.
- WOR-056 remains blocked. Local first save allows one suite. Adding more through a later
  edit worked. The decision on expanding the first-save proof remains open.
- WOR-062 through WOR-064 need a fresh template generation fixture. The E2E helper's migration
  table SQL differs from Prisma in whitespace, which changes the reviewed schema fingerprint.
  Align fixture creation and verify against the canonical schema before retesting.
- Keep Windows pending. Preserve the unverified Firefox cancellation, previously consumed
  attempts and existing Journey decisions. Standalone Playwright export still requires a
  compatible approved fixture. Retain the current export scope.

No release, deployment or live provider qualification is implied by this checkpoint.
