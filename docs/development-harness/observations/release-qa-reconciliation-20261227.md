# Appraise 1.0 release QA reconciliation

Release remains on hold. This receipt covers ordinary functional testing on disposable projects and owned loopback sites.
No live subscriber account, external publication, deployment, Windows host or safety qualification is covered.

## Provenance

- The fetched release was `3ff7da57a95ce3c57b308f0f8722101fd4d5ce22`.
- The previous QA checkpoint was `08567cdc54baf675cf8130326567d2548929a174`. The common ancestor was
  `8bbf04adead263e818fd866fb74f6044141cdc2b`. The two lines advanced by 135 release commits and 21 QA commits.
- The product candidate is `cfd8e35061cd999b09b0c1ed81c2d22c45732291` on `codex/appraise-1.0-qa-reconciliation`.
  Its Git tree is `d8bf97a4c406640f7af85df4f2967d8b3e753564`.
- Browser and independent execution checks used the intermediate tree `740f09f15a16a7b0f1d95ed5b1f9681194b6cb3b`
  or the specific earlier builds identified below. The independent final review compared both trees. The last source
  delta contained three test corrections and a TypeScript return annotation for the export action. Generated Starter
  files were refreshed from the canonical sources.

The prior register had 1,883 rows, 1,642 passes across multiple builds and 241 outstanding checks. Of the 60 old
P0s, the selective rerun workflow is verified here. Three have partial current evidence, 30 need more evidence and
26 await separate review. No historical pass was promoted automatically. The four formerly failing native outcome
source suites REG-340, REG-341, REG-363 and REG-563 were removed on the release line. They receive no new pass.
The full original ledger and private fixture data remain outside Git.

## Selection and verification

| Area                      | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing release behavior | A fresh module, suite and case saved and survived reload. The broad authoring checkpoint was excluded. Six Chat flows and 12 browser flows across reports, local Git preparation and receive review, navigation, log recovery and seeded cancellation passed on the fetched release.                                                                                                                                                                                                    |
| History and tags          | The original release failed the old message-search and interrupted-save checks. Cherry-picks from b15ac081, e1f24ac1 and 34274d96 restored draft feedback and message matching. The browser showed the warning, retained both fields offline and saved once after retry. ASCII, Greek and Kelvin sign searches opened the saved conversation. The new form normalizes surrounding spaces before duplicate checks. Existing records are unchanged.                                       |
| Editor and links          | The fixed overlay blocked pointer clicks on Exit. The current dialog now supports pointer and keyboard exit. Two legacy routes dropped the project after a switch. Both now retain it, including the selected template title after reload. Escape dismisses command suggestions and keeps the message draft.                                                                                                                                                                            |
| Metrics                   | Three regression tests failed on the release. The selective 08567cdc merge updates after completion commits, preserving current orphan recovery. Five real Chromium runs on the staged metrics code produced fail, pass, fail, fail, pass. SQLite and the flaky-case report agreed on 5 recent runs, 3 failures and 60.00%.                                                                                                                                                             |
| Firefox                   | A release launch remained pending for the 100-second observation. Attempted cleanup lacked browser acknowledgement. The startup sweep recovered the interrupted attempt after manual cleanup. The review runtime limited Firefox launch to 30 seconds. In a fresh run Playwright timed out, acknowledged closure and recorded a failed infrastructure run with the case untested. No observed fixture processes remained. Queued cancellation passed. Active cancellation remains open. |
| Journey and ZIP           | Both release and review completed the four-page shop Journey through criteria, scenarios, consent, execution, review and closure with a simulated sender. Two review ZIP downloads were byte-identical at 51,687 bytes. Four independent exported checks passed. Changing only the cart output produced one expected failure and three passes.                                                                                                                                          |
| Selective rerun           | Both builds preserved the original failed cart assertion and three passes. The browser selected one scenario, approved its scope and granted fresh consent. The successor ran one case and passed after restoring the page. The original case rows and evidence receipt stayed unchanged. The selective fixture remains in triage.                                                                                                                                                      |

## Engineering evidence and limits

The production build and full typecheck used Node 22.23.5. The disposable Journey and five-run fixture lanes used
Node 26.13.1, which Cucumber reported as untested. Browser scenarios used isolated homes and SQLite databases.
No external provider clearance follows from simulated sender results.

- `npm run operation:projections`, `npm run build`, `node_modules/.bin/tsc --noEmit --incremental false`,
  `npm run docs:check-links` and `npm run check:harness` passed. Harness CI declaration validation did not run hosted CI.
- `npm --prefix packages/create-appraisejs run build` regenerated the template. The package suite passed 110 tests.
- Nine targeted Vitest files passed 51 checks, including Chat, tags, metrics, cancellation and orphan recovery.
  Two mocked Journey retry checks passed separately. Other cases in that file were filtered out.
- Six selected Chromium tests in authoring, configuration and reporting passed, plus five manual browser reproductions
  on a two-project fixture. Normal commit hooks passed with 13 React Doctor advisories.
- The local folder export test in `src/services/coordinator/project-export.test.ts` failed on macOS on both the
  pinned release and review builds. The expected project file was missing. Preserve the destination checks for separate
  qualified review. ZIP export has different behavior.
- The simulated selective triage reported a continuation conflict and the development server logged a stream error.
  Do not infer selective report closure. Running and repeat Firefox cancellation, interrupted startup cancellation,
  skipped-only suite metrics, dual Journey threads, divergent Git cleanup and changed-approval export checks remain open.
- Four negative queries per term across 10,000 synthetic messages took 20–23 ms for ASCII and 127–151 ms for Unicode
  on this host. Unicode scans can still read the full message population. These samples establish no general bound.

## Advisory process observation

The first isolated archive lacked the ignored Cucumber build and an explicit browser cache under its temporary home.
Prepare both before starting the browser. Keep synthetic fixtures separate by worker. A visible button alone did not
establish that Exit could be clicked, and rendered whitespace hid two distinct tag names. Validate the interaction
and stored outcome together. Independent review prompted the deep search measurement and the narrower wording of
the metrics results. This observation changes no policy, tool configuration or approval requirement.

## Selective report follow-up

On a separate copy of the saved fixture the Journey showed two cycles. The original run report still displayed
three passes and one failure. The successor displayed one pass, with no additional credit for the other cases.
The reports index contained the two run reports. No final Journey report existed because the selective fixture
remained in active triage. Both pages warned that the current artifact could not be verified after the temporary
target workspace was retired. This read confirms the saved result counts, while fresh artifact verification after
the workspace was removed remains unavailable.
