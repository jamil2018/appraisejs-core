# Chat-first redesign status

**Checkpoint on 2026-11-28.** Verified against `appraise-0.5` at `d0024552d603159fbf4dea34c372109313f49662`.
The attached [original plan](PLAN.md) preserves the design brief. The [task register](TASK_REGISTER.md) tracks
remaining implementation and release evidence. The pushed branch carries locally verified work through **CF-15**.
The current working tree adds managed Claude Code Journeys, a guided setup return, exact chat authoring and
project switching, and recovery for run permission and cancellation.

## Journey conversation follow-up

The prior chat-first checkpoint merged to `appraise-0.5` in [PR #324](https://github.com/jamil2018/appraisejs-core/pull/324)
at `b265f1e944d3d9cb2bd9250f55fee8ca7a87e15a`. All required checks passed on the reviewed PR head.
`codex/journey-ux-redesign` starts from that merge.

CF-20 records the [approved conversation design](../../../../../docs/design/chat-first/journey-design-direction.md)
informed by Codex desktop screenshots and demo footage, comparable interaction patterns, and Appraise’s existing
decision services. Independent design review accepted the revised direction for prototype testing.

The [clickable checkout walkthrough](../../../../../docs/design/chat-first/journey-walkthrough.html) was exercised in
the in-app Browser at 1280, 390, and 320 CSS px. The fixture walkthrough covered public and sign-in checkout,
typed and clicked choices, both correction paths, acceptance of untouched facts, keyboard selection in Flow, and
separate decisions for scenarios and execution. Updating the scope while review was open queued the change.
An ambiguous typed run request left the run ready for a decision. An explicit approval started attempt 01.
Reload restored that same simulated attempt and the unsent draft. A duplicate approval returned attempt 01.
The assertion result, its expanded evidence, and the report-publication failure remained readable at 320 px with
the composer in view. No console errors or warnings were observed in the final walkthrough. JavaScript syntax,
Prettier, and diff whitespace checks passed.

The opening-screen revision removes the initial review card and places the headline above a single composer.
The action expands from an icon into **Start journey** as the user types. Attachments and model selection stay
with the brief. Browser checks confirmed width and action text at 320 CSS px, a local Markdown attachment and
model surviving reload and submission, and the sign-in fixture still available under **Demo options**.

The follow-up composer check confirmed the model and effort popover fits at 320 CSS px, the attachment icon aligns
with the prompt, and the compact blue action uses white text. Keyboard checks covered effort selection, reset,
and Escape focus return. The selected model and effort survived reload and appeared in the submitted brief.

These checks cover the fixture prototype. The user approved the design on November 29, 2026. The
`codex/journey-ux-redesign` checkpoint introduced the shared transcript, project-scoped first follow-up,
inline review controls and frozen capsule display. Focused suites passed at that checkpoint (47 tests,
then 27 for page and focus checks). Browser acceptance, production build and provider verification were
still open. See [CF-20](TASK_REGISTER.md#journey-conversation-follow-up) for the remaining work.
Check first-use and resume on disposable SQLite, duplicate prevention, project isolation, rerun bindings,
keyboard focus and small screens. Keep run permission separate from scenario review.

## macOS qualification resumed

The first-use participant started from a fresh project on the exact R8 macOS build. They paused over whether to
write a scenario or prepare a Journey, found the brief and **Managed worker** field confusing, and asked for a
single composer with provider, model, effort and file controls. After setup, the same warning remained. The saved
Journey was at Analysis with Codex selected and zero work attempts. The returned page still showed an internal
enablement setting. The general setup link did not check the managed Journey connection. This session identified
two entry blockers before review. Its scope-change, failed-check and return-to-work steps remain unverified with a
first-use participant.

The follow-up composer puts the objective, provider, model, effort, and one optional text attachment together.
The new setup guide reads the managed Journey's prerequisites for the selected assistant. In a hands-on
Chromium walkthrough at 360 px on a disposable Turbopack server, the setup link saved pending edits and
returned to the same draft. The brief, Markdown attachment, selected model, and High effort remained saved.
Opening the previously blocked Journey in the copied database offered a guarded copy with Claude Code. The
copied draft opened with Claude Code selected and **Start journey** available. The original kept Codex and zero
attempts. This is an engineering walkthrough. The participant's remaining first-use steps are open.

The participant later confirmed their tab still used the original R8 preview address on port 3598. That address
now serves R17d using a freshly migrated copy of the original trial database. Chromium opened the exact saved
Journey at the same link. It offered **Copy brief to a new draft with Claude Code**. A separate verification
backup followed that button, confirmed the saved brief and project, and reached an enabled **Start journey**
control. The verification backup had zero work attempts and test runs. The earlier trial database is retained.
The participant's own session then saved a Claude Code draft from the original Journey in the same project.

The participant subsequently reached Discovery. The preview cutover had also stopped the checkout fixture on
port 3599, so two browser openings failed. Appraise recorded both browsers closed. After restarting the original
fixture, the target returned HTTP 200. Chromium opened and saved a page inspection on a disposable copy of the
same Discovery revision, then recorded closure without dispatching managed work. Keep the checkout fixture online
alongside the preview for the rest of the trial.

The same trial reached Automation with two approved scenarios and zero prepared tests. The Automator stopped
during output validation after verified sender cleanup. The record contains no reusable proposal, accepted
materialization, execution consent, or run. The historical failure was unclassified. Separately, the frozen
assignment exposed navigation and route checks only, while the approved scenarios require a visible heading
and exact text. A fresh isolated fixture exposes a heading locator and the relevant ready steps. Chromium
verified that its copied checkout displays **Guest checkout**, that the expected **Guest Checkout** differs by
case, and that its new Claude Code draft is ready. That fresh Journey still requires review and preparation.

R18b adds a waiting explanation and a scoped route into the existing manual preparation flow after the original
lease expires. Chromium checked the waiting state, issued the manual recovery on an expired copy, and reopened
it after reload. A separate canonical check admitted that copy's manual successor while preserving the original
failure bytes and dispatch markers. Native dispatch remained fenced and zero runs were created. Future output
validation failures record fixed guard codes for diagnosis. The macOS Turbopack build `ArpJ8imh_Uf2PthQdxfEA`
passed these Chromium checks, and 64 focused tests passed. The original preview address serves this build and
showed the waiting state on the participant's saved Journey. The corrected checkout draft is available in an
isolated preview for the participant to continue.

The participant started the corrected draft and approved one execution cycle. The three sealed Chromium runs
recorded one pass and two failures. Direct navigation passed. The visibility and exact-heading checks stopped
before evaluating the heading because their separate browser contexts had no navigation step. The automation
guard now requires a page-establishing operation before the affected element checks in every new scenario.
The Designer puts supported setup in the steps for review, and the Automator maps it before the checks.

The separate results report was rejected because its optional repair proposal cited unresolved findings. The
guided recovery had already been consumed. Appraise preserves the original runs and attempt, shows the named
test outcomes, and can display the verified retained notes for reading. Future managed reports omit an invalid
optional repair proposal while retaining the findings and recommendations for canonical validation. This
checkout’s heading and report-review decision remain unverified.

R19b macOS Turbopack build `ebFA9WANvuFR8J34efJC5` used isolated SQLite, an 8 GiB Node heap, and a
worker-thread loader setting applied only in the disposable checkout after the CSS socket was refused.
Chromium reopened the three saved results and the retained notes, followed the exact failed-run link, and
reloaded Results. The expanded evidence fit at 390 px. A deterministic check against the operation catalog
confirmed that the guard rejects absent
or late navigation and accepts preceding navigation. The focused run passed 55 tests. The scaffold and
Graphify outputs were refreshed.

A separate, fresh R17d planning fixture exercised **Start journey** through the normal browser control. The
installed Claude Code completed one Requirements Analysis attempt with Sonnet and Low effort. Reload restored
the same completed attempt. The fixture kept zero execution consents and test runs.

R12 production build `NykQzmGxHcI1FqLbl9FXe` uses source manifest
`e0d02a09b93455b32c1c23d0dc701e9c6f403fae1b84413cac8db2c8e4380dbc`. Production Chromium followed the setup link
for the saved Journey while the active-project cookie selected another project. The guide kept the original
return point and copied the brief into the correct project with Claude Code ready. Changing the copied draft's
provider, model, and effort survived a reload and an exact redelivery of the copy request. Its original Journey
remained on Codex with zero attempts. The R12 focused run passed 150 tests, and 14 saved-chat plus two execution
checks passed against the production build.

A new two-route Claude Journey on the same R12 build captured both `/invoice-help` and `/invoice-preview`.
Appraise recorded two owned browser closures and one reviewed evidence set. Before review it had zero Scout
attempts. All six roles subsequently completed once. The browser ran the two prepared scenarios in one completed
execution cycle under one typed chat consent. Each scenario has one completed capsule attempt. Reopening the
saved chat after changing its lookup preference to ChatGPT restored both passing results and added zero lookups
or runs. One Triager report reached report review. The same build passed fresh ChatGPT, Claude Code, and Cursor
lookups with one completed attempt per engine, a distinct project decoy, and reload. Redacted receipts and checked
SQLite backups are under `.appraisejs/cf19-live-evidence/r12-mac/`. The four previous UNKNOWN database hashes match.

The R12 `appraisejs` tarball SHA-256 is `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b`.
The `create-appraisejs` tarball SHA-256 is `7d6c35161e1182429e4f8c7b7db022e157a0795a58b19ff50ae97216dc47fef1`.
Both passed disposable packed install, upgrade, and rollback on macOS and Linux arm64. The seeds contain 105
migrations and zero Journeys, runs, and projects. The Mac activation rehearsal upgraded the exact M11 database
from migration 97 to 105 and restored the original bytes with four historical records intact. Packed provider-only
synthetic checks passed 42 Claude and 45 ChatGPT tests. Live provider-only setup remains open.

R13b production build `a4NybyTbRD0Vkk7yRr4kF` uses source manifest
`1fd04635737e9235169a9bc169af48624c5de4ef0b3acab1a8098e9a9010f8fc`. On a disposable project with complete
shared-resource coverage, Chromium renamed the same module, created a locator group scoped to `/checkout`,
and opened a two-case deletion review. The text request preserved both records. A later suite membership
change invalidated the earlier review. A fresh review still refused a case linked to historical runs and
preserved the other case in that set. Another exact review deleted two new unreferenced cases. Reload restored
the saved Keep and Delete decisions. Canonical redelivery returned the original decision, refused a different
project and opposite decision, and preserved the two older cases and all three historical run links.

R13b passed all three Fallow scopes and React Doctor reported 77/100. Its exact Mac and Linux arm64 packs passed
106-migration fresh installs and rollback. Its full unit run identified an older test fixture that built the base
conversation schema without the new optional review field. R14 adds the migration to both legacy fixture paths.
The 120 focused conversation, action, and module tests passed after that repair. R14 production build
`MxU3HXj1CL4WHB-uRQbsa` reopened a saved ready-step search and its exact published definition while retaining zero
provider attempts. The R14 source manifest is `31e0c59d5645ade161ae45a54446bea6091436c4c66272d96162d2b58928b57b`.

All 15 unchanged canonical R14 release commands passed in an independent Git clone with streamed output.
The full unit gate passed 5,116 tests across 472 files with six skips. Fallow matched its baseline, React Doctor
reported 77/100, and the ledger evaluator accepted the exact command exits. The architecture report was
70,089,974 bytes, above the aggregate wrapper's 32 MiB capture limit. Main Git metadata stayed unchanged
throughout the isolated run. The matching R14 package rehearsal remains separate from the R13b artifact proof.

R15c production build `qraNM9_wSNxgkRwrizTKZ` used the 111-entry manifest
`b1f97cb3afe593c116d0ae76fe1c1db08d28c3b89a753c3d520e7bc99cc6531f`. A hands-on Chromium session reviewed the
exact Chromium and checkout scope with one requested consent and zero cycles or runs. After granting permission,
typing **Stop this run** produced one cancellation receipt and one saved reply. Activity showed the same cancelled
cycle and run after reload and a switch to ChatGPT lookup. The same build added two named cases to one suite and
persisted exactly those two links. Six existing focused suites passed 156 tests with two skips. All 14 saved-chat
Chromium checks passed. The two checkout checks passed on a pristine database after a combined run hit a shared
step-definition key during fixture setup. The checkout checks restored the original run after a lost response and
provider switch, and observed one granted run through typed permission.

R16c production build `Da7sCxnPkfODhH52JgSat` used the 116-entry manifest
`078bc1e4696da78340d64119fa7f0b0534e608e9a61fd2dd6f75bf02e0e2bc6c`. Chromium created a case from a legacy linear
template and opened the case in its editor. The case retained the exact published navigation invocation. A named
locator group kept the same ID, module, and `/checkout` route after chat rename. The scoped capture link returned
to the original chat after cancelling an unpicked session. A separate session captured one Place order control and
saved its selector to that group before returning. Both session records were closed, and the host showed zero
matching picker processes. Both existing picker Chromium checks passed. A separate copy of the cancelled run saved
one rerun proposal from Activity and retained one original consent, cycle, and run. The full R16c unit gate found
the manual locator-group reader selected two additional fields. The successor preserves the original manual
projection while applying the reviewed name, route, module, and revision checks to chat. The existing 31 group
tests passed after that source fix.

R17c Chromium verified a typed project switch to the destination's chat list and a sidebar switch to a third
project. Exact redelivery of the first switch returned the saved turn and preserved the later project choice.
The saved chat stayed in its original project. In a separate checkout, an approval request was held while the
environment was renamed from another chat. Its ID and URL stayed the same, and the scope version advanced once.
Submitting the old approval created zero execution cycles and zero runs.

R17d production build `UKNShOFf_UdOLmFnTm6Bn` uses the 120-entry manifest
`6c1636be12c38c566c75b350ba31e160889069e56d49d54d77ea18c9492114d8`. After the refused approval, Chromium
reopened a single **Run permission** card. The former scope hash was available under **Previous reviewed scope**.
The card requested a new review for the renamed environment. Appraise recorded two distinct permission revisions
and zero execution cycles or runs. The current scope still required a human approval. Focused receipts for the
hands-on checks are under `.appraisejs/cf16-ui-evidence/`.

A separate fixture with an expired consent also displayed one card with a fresh review and zero runs. The R17d
focused suites passed 97 tests. Both passing and deliberately failing checkout Chromium checks passed. The
existing Journey browser suite passed nine checks, including guided setup and exact draft return. The browser
spec was the only source change after the production freeze. The resulting 120-entry manifest is
`9adb8f3b7eae7fa12c70e4d07227c8c921931c9b1e7cfe58331df64036ef3481`. The regenerated scaffold includes the
updated browser spec. All 5,116 unit tests that ran on the frozen R17d source passed across 472 files, with six skips.

The 15 unchanged R17d release commands passed with streamed logs in an independent clone. The ledger evaluator
accepted those exits, Fallow matched its scope baselines, and React Doctor reported 77/100. The architecture log
was 70,105,383 bytes, above the aggregate wrapper's 32 MiB capture limit. The streamed ledger and source manifests
are saved with the hands-on receipts.

The final reviewed source was repacked in a fresh independent clone after the browser-spec update. The
`appraisejs` SHA-256 is `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b` and the
`create-appraisejs` SHA-256 is `c97360c85de27cd537a8b8b9d72a2359610fb7984f015397e7e55597f3181381`.
Packed installation and fresh 106-migration seeds passed. macOS upgraded the active pointer from 97 to 106,
preserved four historical records, and restored the original database bytes. Linux arm64 upgraded 105 to 106,
retained its sentinel, restored the predecessor, and passed foreign-key checks. Provider-only qualification
still needs a compatible isolated Mac for Claude Code.

A fresh R13b Journey selected Claude Code with Sonnet and Low effort. Its immutable dispatch identity records
that provider, model, and effort on one completed Analysis attempt. Reload restored the original attempt and
the unanswered Analysis question. The fixture has zero approvals or runs. Its sanitized receipt is under
`.appraisejs/cf19-live-evidence/r13b-composer/`.

On R12 the selected ChatGPT account completed a scoped lookup while an operating-system profile denied the app
process read and execution access to the competing Claude executable. The inverse restriction blocked Codex
but also prevented the required inner Claude sandbox from starting. Appraise offered setup, held the send, and
recorded zero attempts. Live Claude-only verification needs a compatible isolated host. The signed-in shared
Mac proved the separate R12 live Claude workflow.

The managed Codex sender's digest allowlist covers the binary bundled with the desktop application. Its installed
binary has SHA-256 `e1c3d034b7fd295d160d6ab412357f9c54241c8ed7a2a861f4730b8a4dd88ddb`, outside the two existing
pins. A live Codex checkout requires a compatible binary on a qualifying Mac. The configured local VM is Linux and
cannot run the macOS provider lane. These host checks did not launch providers or access credentials.

A fresh detached checkout reproduced the 65-file R6 source manifest and completed the full macOS Turbopack
production build with an 8 GiB Node heap. Build `8TUe4ZeRbzIjQ3XDc1w7w` passed compilation, TypeScript, and page
generation. The earlier CSS worker socket blocker did not recur in this checkout. Page generation logged schema
warnings from the initially empty build database. The production provider checks used migrated disposable databases.

Claude Code `2.1.332`, Cursor CLI `2026.11.22-e9042b2`, and ChatGPT Responses each passed a fresh reviewed lookup
on that same build. Each returned the target case and excluded a decoy in another project. Reload retained one
completed attempt per lookup. The installed Claude binary matched its pinned digest and passed macOS signature
verification. The staged Cursor CLI archive matched the vendor checksum. ChatGPT completed after the user renewed
the connection through Appraise Settings.

A fresh managed Claude Journey on the same build used a separate project, database, and read-only `/order-review`
fixture. Analysis, Scout, Resource Explorer, and Scenario Designer each completed once. The exact Analysis
revision and both passive scenarios were reviewed and approved in Appraise. The first Automator attempt proposed
one of two approved scenarios. Canonical semantic validation recorded `UNKNOWN` with sender cleanup proved and
zero canonical submissions. The Journey stopped before run permission or runner dispatch. All four UNKNOWN
attempts are preserved.

The revised Claude Automator response requires every approved scenario key. Appraise verifies those keys before
normalizing the result to the canonical scenario array. The new synthetic CLI probe returned both of its two
approved scenarios and passed canonical preflight. The run had no publication, execution permission, or runner
side effects. The 512-key test verifies local schema shape and byte size. The live probe establishes native
compatibility at two keys.

Final R8 macOS Turbopack build `y31SLERrhee_RncHocCsS` used the 69-file source manifest with SHA-256
`3d387b3dae57047e66eb816a349e9b8d432fef122db4672db2ee725e1ea59600`. Seven focused suites passed 97 tests.
The SQLite integration supplied two approved Claude scenario keys and verified that both materialized before any
consent or execution. Fourteen production Chromium checks passed for saved chat, typed consent, and observed run
evidence. The direct architecture and Journey cutover checks passed. React Doctor reported 77/100. Template
preparation and Graphify refreshed the generated scaffold and source graphs.

A separate R8 two-route invoice fixture completed Analysis, Scout, Resource Explorer, and Scenario Designer once
each. Discovery captured `/invoice-preview` only. The saved proposal left `/invoice-help` uncovered, so the
Journey stopped at scenario review. Its preserved record has zero scenario decisions, execution consents, cycles,
or test runs. The initially observed consumed marker belonged to the in-flight Analysis dispatch. The original
attempt completed and cleared that marker. Evidence is under `.appraisejs/cf19-live-evidence/r8-mac/`.

A fresh single-route control on the same R8 build completed all six Claude roles once. Appraise recorded one
reviewed execution consent for Chromium on `/receipt-preview`, one completed cycle, one capsule execution
attempt, and one passed run. Reopening the saved chat restored **Activity Completed** and **Result Passed**.
The original managed Triager produced one report with three passed requirements. The report identifies the
visible browser evidence and its coverage limits. The Journey remains at report review. The redacted receipt
and verified SQLite backup are in `.appraisejs/cf19-live-evidence/r9-mac/`.

All three fresh reviewed lookups passed again on that exact final R8 build. ChatGPT Responses, Claude Code
`2.1.332`, and Cursor CLI `2026.11.22-e9042b2` each excluded an identically named record from another project and
retained one completed attempt after reload. The integrity-checked database and attempt receipts are under
`.appraisejs/cf19-live-evidence/r8-final-lookups/`. Six focused provider suites also passed 54 tests.

The next suite effect creates one test suite under a uniquely named active module, using the same guarded write as
the manual form. The suite, its identifier tag, and the two saved chat messages commit together. R7's 66-file
source manifest has SHA-256 `83ebf7fce215d91f6620b79e3e410d5736158158f1c19fb6cacc254d4072ff4c`. A fresh migrated
macOS SQLite database produced Turbopack build `-I51iPzXn7Dsj-BTPRZOE`. Six focused suites passed 112 tests. All
twelve production Chromium chat tests passed, including the suite round trip with either saved lookup preference.
Two checkout consent and evidence tests and two keyboard and stale-review tests also passed on that build.
Sixteen navigation checks covered empty and narrow libraries, reduced motion, and scoped return paths. A collection
check verified that create, edit, and bulk selection remain in the URL project even with another active cookie.
Turbopack development rendered Settings and a disposable scoped chat with HTTP 200.

The CF-17 lane added two R5 production Chromium checks with a fresh database for stale review fencing and keyboard
answers. At 320px with reduced motion and touch, axe found no WCAG A/AA violations in the review or saved chat. Both
screens stayed within the viewport. Human first-use measurements and screen-reader observation remain open.

The CF-18 lane ran the remaining R6 direct release checks, including migration inventory, operation architecture,
Journey and capsule cutover, MCP contracts, and bounded reads. The exact packed scaffold passed 26 Claude Code and
17 ChatGPT synthetic setup tests with a restricted executable path. ChatGPT's callback fixture passed with approved
loopback access. The R7 macOS and Linux arm64 packed rehearsals both passed. The `appraisejs` package
SHA-256 was `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b`. The R7 `create-appraisejs` package
SHA-256 was `933768a36d672f382e0a717b6b5a2f7dcf898f67acd7071e07756e735bb7ae26`. The aggregate release command
and deployment cutover remain open. Linux arm64 also migrated the exact disposable M11 database from 97 to 104
migrations and retained its run, report, work attempt, and Analysis decision. The restored predecessor database
matched the original SQLite bytes and migration state.

The R8 pair also passed disposable macOS and Linux arm64 packed install, guarded upgrade, and rollback. The
`appraisejs` SHA-256 is `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b`. The R8 scaffold
SHA-256 is `cb4c8c583bd3b7c240ff76b363c04bc3967c627e8372d36f2df99b5d8bf4dd69`. Linux verified both clean
104-migration seeds and restored the original 103-migration predecessor bytes.

All 15 named R8 release ledger commands passed independently with the exact source and streamed logs. The ledger
evaluator accepted all 15 exits, including 5,079 passing tests across 470 files. The aggregate wrapper hit its
32 MiB capture limit on the Fallow architecture report. The separately run architecture command produced a
70,033,504-byte report and exited successfully. The packed provider-only fixture passed 40 Claude tests and
45 ChatGPT tests with empty homes and restricted paths. These use synthetic connections. The disposable macOS
activation rehearsal passed from exact M11 through R8 and back, retained historical decisions and evidence, and
verified the restored predecessor database byte for byte. Live provider-only setup and a new exact-candidate pass
remain open.

The sealed snapshots for all four earlier UNKNOWN attempts still match their recorded SHA-256 digests.

## Resumed from the pushed checkpoint

The base is `7ded6652d2dde8b604d3519b074fea7bf4ab9267` on `codex/chat-first-redesign-checkpoint`. A new Journey
now saves its managed worker in the reviewed brief and preserves the selection in its root request identity.
Existing records default to Codex. Managed Claude Code reuses the official executable and provider-owned sign-in
used for lookups. The six role gateways retain responsibility for proposal validation. Appraise owns approvals,
execution permission, and evidence.

The integrated candidate used Turbopack build `VGTA8993CcpEakgR7KPEZ`. Its 59-file change manifest has SHA-256
`d1c7f827ad7405ea6c4a19bbc20df18fee375ee2d7590b4730f17d1bbab9a378`. Sixteen focused files passed 179 tests.
Each synthetic Claude role recorded its original provider identity and sent no Codex request. An interrupted
Analysis attempt kept its UNKNOWN state on reconnect and after provider selection changed in the fixture.
Chromium also reopened a saved Claude Journey with Claude unconfigured and Codex enabled, without starting an
attempt. Project-scoped Settings returned to the original Journey while the active cookie pointed elsewhere.
Claude Code `2.1.332` passed Anthropic's signed manifest checksum and macOS signature verification. Appraise
reported the existing profile connected. Synthetic role evidence and that connection check have separate scope.

The action inventory records direct chat effects and guided manual links. A typed root module creation shares the
manual transaction and stores the exact record link with its reply. Chromium showed the same saved module effect
with Codex and Claude lookup preferences and recorded no provider lookups. Typing **Allow and run these tests**
commits the human turn in the same transaction as the exact consent and run reservation. A concurrent newer scope
blocks approval inside that transaction. The passing Chromium checkout exercised typed consent, provider switching,
and reopen with one runner attempt. The failing checkout used the button and preserved its exact failed evidence.
Full authoring, setup, execution recovery, and report parity still require additional effects and evidence.

Exact tag and environment requests now use the same canonical transactions as their forms. Focused SQLite
tests exercised request replay, forged and conflicting input, project scoping, and loopback reservation rollback.
An environment request accepts one uncredentialed HTTP(S) base URL without opening it. The chat replies link
to the saved records in the manual workspace.

The [independent evaluation](../../../../../docs/development-harness/cf-16-cf-19-workflow-observation.md) records
the integration findings, candidate identity, and verification improvements for the next harness review.

The R4 production batch passed 34 Chromium cases using separate SQLite databases for Journey, chat, provider
setup, navigation, authoring, and reports. Turbopack development returned HTTP 200 for the scoped brief and chat
routes. The direct architecture check passed, and React Doctor matched the prior score of 77. Scaffold
preparation applied 104 migrations and seeded 127 definitions. Graphify refreshed the source and Prisma graphs.

The same R4 tarballs passed macOS and Linux arm64 install rehearsals. `appraisejs` SHA-256 was
`ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b`, and `create-appraisejs` SHA-256 was
`73454e12a2e2895feb82bfe3b5fcb85d6ca014eedb58dd98a45ab8df90a41fa8`. macOS restored an exact M11 backup with its
historical run, report, attempt, and decision. Linux upgraded a 103-migration fixture to 104, retained its sentinel,
and restored the predecessor backup byte for byte. Provider-only setup and app binary rollback remain open.

On R4, the first live Claude Analysis dispatch entered the sender and recorded UNKNOWN before publishing an
Analysis revision. The independently reviewed Claude lookup reached FAILED with no provider-verified records.
Appraise preserved both original attempts and recorded zero execution cycles. The restorable disposable SQLite
backup and the source manifest are in the ignored `.appraisejs/cf19-live-evidence/r4/` directory. The host
verified public TLS through both Claude relay destinations. Reopening the live Journey retained one original
UNKNOWN attempt byte for byte.

Build `_w93iT4C0H0BXsRR2vAXH` adds fixed Claude failure details and extends the Journey relay idle limit beyond
the child deadline. A loopback-only proxy confirmed idle observation and connection closure. Exact same-key
concurrent typed consent now returns the original saved turn. Its 61-file source manifest has SHA-256
`f58ec33bae54a06aba78c415cf831301ab5fcbbe5ae61493d2146edbf011c7d1`. The build passed 192 focused tests and nine
production Chromium checks. The same packed `0.4.0` pair again passed macOS and Linux arm64. The CLI digest was
unchanged from R4, and the scaffold SHA-256 was `3dcbc37ba5bd594378297e9a8f667a8060969406c5310cd91e0ab4f204306059`.
A later verification-only edit corrected a browser test variable and extended the historical migration fixture to
check the new nullable field and legacy Codex default.

The separate order-number fixture under R5 recorded one UNKNOWN Analysis attempt with a bounded terminal error.
Its disposable backup and receipt are in `.appraisejs/cf19-live-evidence/r5/`. It recorded zero execution cycles.
A separate minimal connection probe reported an authorization-related error while the local profile still reported
connected. After the user reconnected Claude Code, a new R5 disposable project lookup completed. It returned the
expected checkout case, excluded the other project's decoy, and reopened the original completed attempt. The two
earlier UNKNOWN Analysis attempts and the failed lookup remain preserved. A separate post-sign-in Journey used its
own project and database.

The new Journey completed the first Analysis, Scout, and Resource Explorer attempts through official Claude Code
`2.1.332`. The human approved the exact Analysis revision. The first Scenario Designer attempt stopped during output
validation. Its receipt records `UNKNOWN`, verified sender cleanup, and no canonical submission. The Journey has no
scenario portfolio, automation capsule, execution consent, cycle, or run. A missing or null structured response
would explain the recorded validation error. The raw response was discarded, so the provider's reason is unknown.
Both fresh SQLite backups passed integrity checks and are preserved with redacted receipts under
`.appraisejs/cf19-live-evidence/r5-reauth/`. All three UNKNOWN attempts retain their original identities.
A separate diagnostic sent one minimal synthetic prompt using the real 2,644-byte Designer schema. The pinned CLI
returned an object in `structured_output`. That establishes schema capability under a minimal input. The full
Journey Designer failure remains unresolved.

Astra recommended comparing the production Designer prompt against a version that changes only the output
instruction. Both isolated Claude Code calls returned a structured object and passed the canonical schema and
semantic preflight. The prompts were 44,679 and 44,751 bytes and shared the same 2,601-byte bound schema. This
result shows the production prompt can work with a synthetic assignment. The pair did not reproduce or explain
the failed live Journey. The raw replies were discarded and neither diagnostic published a proposal.

R5's clean unit suite passed 5,058 tests across all 469 files, with six skips. Synthetic provider-only installation
checks on the packed Linux arm64 scaffold passed 15 Claude and 16 ChatGPT tests. The checks used isolated homes
and paths, with no other provider installed. They covered setup and lookup wiring. Live authentication and
candidate binary cutover still require separate evidence.

The R5 accessibility lane recorded 16 automated WCAG A/AA scans with no axe violations, including light and dark
themes, narrow layouts, mobile touch, and failed run evidence. A separate reduced-motion keyboard check reopened
one synthetic UNKNOWN lookup, blocked switching until acknowledgement, and retained the same attempt afterward.
A held save revealed missing live feedback and focus loss. R6 keeps the textbox focused and read-only and exposes
a polite saving status. The focused component test presses Enter twice during the hold and verifies one submission.
Uncoached first-use timings and an actual screen reader remain open.

The R6 65-file source manifest has SHA-256 `78a2212bc29e6641f550bd5b609b53566931ca040cc25b07fb49bd36b2df4ad0`.
R6 passed 116 focused tests, scaffold preparation, generated-artifact policy, and package inventory checks. A macOS
rehearsal of the packed `0.4.0` pair restored the exact M11 backup with its historical run, report, work attempt,
and Analysis decision. SHA-256 was `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b` for `appraisejs`
and `2a4b301a41e9aebe1dbc6d9ca9a9de303c1ca59d6f7a0e1df70dcf46f93fe39d` for `create-appraisejs`. macOS Turbopack
failed to bind the CSS worker socket in the disposable checkout even though a separate local Node bind succeeded.
The clean R6 full unit run passed all 470 files with 5,070 tests and six skips. It used two workers and kept the
packed predecessor source outside the checkout scanned by the operation certification test.
Linux arm64 compiled the same source with Next.js 16.4.6 Turbopack and generated production build
`WGAwNhwQ5z4W-tDMFYKTa`. The single-invocation build ran out of memory during TypeScript, so the disposable
container used separate compile and generate stages. The 138-file Linux snapshot manifest has SHA-256
`4045b32e7d3120b1a47f8cd821cd9c8e4c5c05f720f39359e31f8182951bec81`.
The separate exact-source 8 GiB TypeScript check passed. All ten production Chromium chat tests passed. They
covered creating and reopening modules, tags, and environments with either stored lookup preference, exact case
editing, and the original unresolved lookup across a provider switch. The authoring requests made no provider
lookup calls.
The same build passed a held-save Chromium check. Focus stayed on the read-only message field, the polite saving
status was exposed, and one request produced one stored message after release. Two separate checkout Chromium
tests passed. They exercised an exact typed approval for the passing fixture and restored one authorized failing
attempt with its scoped evidence.

The identical R6 tarballs passed Linux arm64 scaffold, upgrade, and database rollback checks. The Linux fixture
preserved its 103-migration predecessor sentinel and restored the original SQLite bytes. An offline npm rehearsal
also switched the scaffold between the R5 and R6 artifacts by content hash. Both report `0.4.0`. The macOS
activation rehearsal switched a disposable app directory from exact M11 to the packed R6 scaffold and back. The
original 97-migration backup reopened with all four historical rows. A separate snapshot preserved a write made
after the upgrade. These rehearsals used disposable installations and left deployment cutover open.

The direct architecture check passed with React Doctor at 77/100. The aggregate release wrapper previously
exhausted its captured output on Fallow. The direct command wrote about 70 MB to its log.
The package suites passed 345 CLI tests and 171 scaffold tests. The disposable harness check and release ledger
check also passed. The main checkout's harness check reached the existing invalid local journal entry at line 486. The R6 validation logs and source manifests are under `.appraisejs/cf19-live-evidence/r6-validation/`.

## Previous checkpoint

Resume from `codex/chat-first-redesign-checkpoint`. The latest local Turbopack production build is
`VuxzZ14yYDBYCNoCSXkWp`, built in a disposable checkout with isolated SQLite and an 8 GiB Node heap. The domain,
navigation, and review batch passed 35 Chromium tests. The collection test passed separately after its locator was
scoped to the confirmation dialog. Two physical checkout evidence tests and a same-Journey rerun and export test
also passed on that build. The aggregate unit command, package inventory, generated artifact, and harness checks
passed. The aggregate architecture command exceeded the release wrapper's 32 MiB capture while printing Fallow
JSON. The captured root summary showed 50 findings against its baseline of 50. Recheck the architecture commands
separately before claiming release readiness.

The user confirmed that managed Journeys should use the official Claude Code CLI already available on the
customer's machine and reuse the provider-owned sign-in. The earlier Claude feature covers connection and scoped
lookup. This checkpoint recorded the following implementation and verification plan:

1. Add Journey-scoped provider selection at draft confirmation and preserve the provider and opaque sender
   identity in each attempt's existing dispatch reservation. Historical Journey reads need to keep working.
2. Reuse the verified CLI, existing sign-in, and restricted egress for one bounded structured proposal per role.
   Validate output through the existing Appraise gateway. Keep the original attempt when send or cleanup is unknown.
3. Wire Analysis, Scout, Resource Explorer, Scenario Designer, Automator, and Triager to the selected provider.
   Keep approvals and execution consent in Appraise. Qualify both real checkout variants and interruption without
   fallback or duplicate dispatch. Use a supported signed Codex build or qualify the changed binary before adding its pin.

CF-16 still needs inventory-wide parity evidence. CF-17 still needs uncoached first-use and screen-reader checks.
Repeat the packed verification for the final provider candidate, then perform CF-19 with the required signed-in
accounts. The [task register](TASK_REGISTER.md) has the open acceptance criteria.

## CF-06 working branch

Chromium passed the passing and deliberate failure variants on Turbopack build `vUSBl3hnU8G0BNAg_TJVS`, using
a separate migrated SQLite database and loopback checkout fixture in each run. Each started a Journey from the brief
form and linked it to a saved chat. A manual Analysis change request produced a second published revision with
an order-number requirement. Chat approved that exact revision. The synthetic coordinator used the same Journey
and project for Discovery, scenario review, and canonical materialization of one capsule.

Each chat then showed separate run permission, recorded consent and dispatched exactly one Cucumber/Chromium run.
The passing checkout confirmed the order-number title. The failing checkout omitted that number and saved the
failed title assertion, expected value, and exact report-step link. Provider selection, reload, and a canonical
pause preserved the original run and its evidence. Both variants had one consent and one execution cycle. The
related M10 SQLite suite passed five tests. The scoped case edit round trip is recorded in the CF-07 checkpoint.
Live account and provider validation remains CF-19.

## Domain migration checkpoint

Turbopack build `IDYW4vha9MrF1OLU6Ta2b` used a detached worktree, isolated SQLite, and an 8 GiB Node heap.

| Task            | Evidence on this checkpoint                                                                                                                                                                                                                                                                                                                   | Remaining qualification                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| CF-08           | One Chromium collection test on `cf08-v6.db` verified five New, row Edit, and selected Edit routes with opposite cookie and URL projects. Module save returned to the owning list. Cancel kept all rows and approval removed only the two reviewed modules. Twelve focused tests passed.                                                      | Typed domain lookup and supported action parity across all collections. |
| CF-09           | The stale-case and template edit checks passed Chromium on `bm5wCJ6B6aHVWVHtPX3Qi`. A stale save kept its draft and child rows. The scoped template save returned to the same project. 187 focused editor/service tests passed.                                                                                                               | Broader authoring action parity.                                        |
| CF-10           | Chromium shared one cookie across two tabs, changed the active project in one, then created and edited an environment in the other tab's URL project. Appraise kept the environment identity and excluded the other project's records.                                                                                                        | Broader setup and settings parity across supported engines.             |
| CF-11           | Fifty-five focused tests covered scoped setup and picker authority. Four Chromium tests on build `FW3eUSwPkjuuIbmNgdH2y` covered project scope, protected Settings return, real companion capture and save, and cancellation without a saved locator.                                                                                         | Broader supported-action parity.                                        |
| CF-12           | Two separate Chromium checkouts approved the exact scenario set through typed and manual paths. A stale second tab was refused. On `bm5wCJ6B6aHVWVHtPX3Qi`, the passing Journey closed normally and deliberate failure required exact risk acceptance.                                                                                        | Live provider and protected Discovery qualification.                    |
| CF-13           | Chromium on `bm5wCJ6B6aHVWVHtPX3Qi` showed separately granted selective rerun consent, one successor run, restored Activity, and the unchanged original sealed receipt. SQLite tests covered lost runner response and refusal of a fresh key for that same proposal.                                                                          | Live interruption and cancellation qualification.                       |
| CF-14 and CF-15 | Three Chromium checks on `FW3eUSwPkjuuIbmNgdH2y` covered exact report comparison, durable report lookup, and a reviewed local Git operation. On `bm5wCJ6B6aHVWVHtPX3Qi`, report export still returned the sealed ZIP with another project in the active cookie. SQLite and local Git recovered a rejected operation with one cleanup receipt. | Broader action-parity matrix and integrated release checks.             |

The [interim harness evaluation](../../../../../docs/development-harness/cf-05-cf-08-workflow-observation.md) records
the independent review of verification evidence and handoffs.

## Qualification checkpoint

- **CF-17.** A paired Chromium run copied the CF-07 SQLite fixture and added twenty identical disposable cases.
  Baseline `2_za-4IP6KhTKvJJD9jbA` and candidate `IDYW4vha9MrF1OLU6Ta2b` each showed nine fully visible seeded case
  titles at 1280 × 800 and 390 × 844. Neither sampled page overflowed horizontally. Chromium reported actual
  200% tab zoom on `FW3eUSwPkjuuIbmNgdH2y`, with a 1280 CSS-pixel viewport reduced to 640. The new chat, Journey
  brief, and empty case list fit without page overflow. Keyboard entry into the composer worked at this zoom.
  The updated compact tables default to 20 rows for a fresh view and preserve the user's saved page size.
  On `VuxzZ14yYDBYCNoCSXkWp`, the same desktop and mobile samples showed 16 and 13 fully visible seeded titles,
  respectively, with no horizontal page overflow. Uncoached first-use timing and screen-reader observation remain open.
- **CF-18.** The macOS arm64 rehearsal installed the frozen `FW3eUSwPkjuuIbmNgdH2y` package artifacts into a fresh
  local prefix. Blank and starter scaffolds, fresh migration, database upgrade, guarded downgrade refusal, and
  backup restore passed. The restored database matched its backup byte for byte and retained the historical run,
  report, attempt, and Analysis decision. The two SHA-256 package identities were
  `ba03d4422b993fdfc7e597c66f6cfbb7e476aa610cbb69bd710414814c9b805b` for `appraisejs` and
  `d1f45fa3ce4c973bb0722dc515e891da042a76898c21f420210afa0d1b2b4d4b` for `create-appraisejs`.
  Linux arm64 prequalification used the same tarballs in an isolated Node 22.23.5 container. The packed CLI and
  both scaffolds installed, a fresh SQLite file applied all 103 migrations, and the restored file matched its backup.
  The macOS predecessor upgrade and rollback used a separate fixture. Both rehearsals preceded later source changes.
  Final artifacts and provider-only setups still require qualification.
- **CF-19.** The full local Codex Journey uses the opt-in managed worker in the operator guide. The signed bundled
  Codex `0.171.0-alpha.13.2` on this host and PATH Codex `0.166.0` do not match the two currently supported
  managed-worker executable digests. Claude Code's current Appraise integration implements reviewed lookups.
  Claude-managed Journey roles and the final same-candidate live provider matrix remain open.

## CF-05 working branch

The saved Journey chat now reads **Result and evidence** from the sealed receipt, matching TestRun, and exact
report-step relation. The card distinguishes a failed assertion, skipped work, and an unverified outcome. The
**Show me where** link and typed reply open the same project-scoped report step. The typed reply keeps that step
identity in the saved transcript for replay.

Two Chromium checkout tests passed on Turbopack build `_h0FpJF_zxaTH_sffUWwQ`. In the failing fixture the navigation
step passed and the order-number assertion failed. The report step and sealed screenshot had the same identity.
The screenshot returned PNG bytes for the owning project and a 404 for a different project. A reload, typed
reply, and pause restored the original step or run. The separate passing fixture completed one physical run.
Eight earlier Journey Chromium regressions passed on that build with a separate database. The checkout fixtures
seeded the upstream Automation checkpoint. The CF-06 pilot above verifies those stages through the same Journey.

The follow-up build `vUSBl3hnU8G0BNAg_TJVS` passed both checkout variants again and verified the scoped manual
TestRun → Report → failed-step link. The result read is bounded to the current execution cycle.

## CF-04 working branch

The uncommitted `codex/cf-03-chat-approval` stack now shows **Run permission** and **Activity** in the saved Journey
chat. The reviewed request binds the saved chat and Journey to the prepared scenario revisions, target and
environment snapshot, browser, effects, and frozen execution inputs. On approval, the canonical service checks the
current scope, grants and consumes separate consent, and reserves the runner in one transaction. Activity restores
persisted execution and TestRun state, including a pause or an interrupted run with unknown ownership.

The focused suites passed 84 tests. The two optional real-runtime cases passed in a separate run of the
14-test execution suite. Nine Chromium tests passed on
Next.js 16.4.6 Turbopack production build `dc7M1kCucO_V1Ypmzn9kA`. The CF-04 case used an isolated SQLite database
and a local checkout route. It verified no TestRun before approval, one real Cucumber/Chromium run and target visit,
a dropped approval response, a stale second tab, a lookup-provider selection change, and the same passing run after
canonical pause and reload. The Phase 7 fixture seeds upstream approval and preparation. The real runner stored the
report and Appraise recorded a completed, passing TestRun with valid evidence. SQLite service tests also covered
expired or changed scope, an interrupted runner reply, wrong-chat refusal, and original-cycle replay after pause.

Focused ESLint, Prettier, TypeScript, documentation links, scaffold regeneration, and Graphify passed. A Turbopack
development smoke check rendered the paused Activity in a separate copy of the disposable database. The Turbopack
worktree used isolated SQLite and an 8 GiB Node heap. CF-05 can use the durable run and evidence IDs from this slice.
Its missing-order-number variant still needs an executed failing assertion and scoped step evidence. Live provider
qualification remains CF-19.

The [independent harness observation](../../../../../docs/development-harness/cf-04-workflow-observation.md) records
the 8/10 workflow score and the follow-on journal, routing, and graph proposals.

## CF-07 audit checkpoint

On 2026-11-28, the independent audit used the prior Turbopack production build `2_za-4IP6KhTKvJJD9jbA` with fresh
isolated SQLite. Chrome displayed the manual dashboard, empty and populated test case lists, the create-case
editor, an active Journey created from the brief form, a synthetic failed run, and settings. The populated list
showed search, column controls, row selection, and pagination. The failed-run view led with the failed counts and
finished status and disclosed timing below. The Journey showed the current stage, focus card, Pause, Discuss in
chat, and collapsed History. No provider or test runner executed for this audit.

In the disposable project, the case row's **Edit** action omitted the project parameter. The sidebar switched to
the Legacy project and the editor displayed **Form unavailable**. The rendered round trip could not establish
return-state preservation. The shared compact `DataTable` and its per-project view memory are the starting point
for CF-08. Journey focus and disclosure and the TestRun outcome header are the starting points for CF-12 and
CF-14. Keyboard sampling confirmed the first two Tab stops. Full row-action keyboard navigation, narrow layout,
light theme, touch, and measured density comparisons remain open. A separately seeded Automation checkpoint could
not render on the prior Journey detail page. The brief-created Journey establishes the baseline for that surface.

The follow-up scoped both row and selected-case Edit links and the editor's save return. Six Chromium tests passed on
Turbopack build `pACspO6zV9-XMipXJx5ND` with fresh isolated SQLite. The case-list round trip preserved search,
column visibility, selection, horizontal scroll, case identity, and active project. It exercised keyboard edit and
touch input at a narrow viewport. The sampled navigation suite covered light and dark theme persistence, narrow and
wide layout, and scoped Journey return. The chat case pilot found and renamed the case, reopened the manual editor,
and found the manual update from the same chat. Comparative density timings and screen-reader testing remain CF-17 work.

## CF-03 working branch

The local `codex/cf-03-chat-approval` branch carries forward the uncommitted CF-01 and CF-02 changes. A saved
Journey chat displays the canonical unanswered question and records an explicit `Answer:` reply against it.
Typing **Approve criteria** or using the card button records the same exact Analysis decision as the manual Journey.
Appraise checks publication, lifecycle state, and Discovery setup before committing the decision and the chat turn.
The approved revision is visible in both views.

The focused suites passed 71 tests. Six Chromium tests passed on Next.js 16.4.6 Turbopack production build
`2_za-4IP6KhTKvJJD9jbA`. The synthetic checkout workflow answered an environment question, checked the
Discovery setup gate, and exercised both approval paths. Stale and cross-project approvals were refused.
An exact replay returned the saved turn with one canonical decision, and a new duplicate request was refused.
The in-app browser confirmed the recorded approval in chat and on the Journey page.

ESLint, Prettier, React Doctor, Graphify refresh, and scaffold sync passed. The branch is local and uncommitted.
CF-04 carries this stack forward locally. Live provider qualification remains in CF-19.

## CF-02 working branch

The local `codex/cf-02-review-reconnect` branch carries the uncommitted CF-01 changes. The checkout order-number
request records the exact displayed Analysis review and the chat turn in one transaction. A published successor
shows **Review changes**, using stable criterion IDs and the immediate published predecessor. A saved chat reads
the current Journey snapshot after reconnect and replaces a superseded card while preserving the draft.

The synthetic checkout workflow requested an order number, missed the publication while offline, and recovered
revision 2 with only the changed confirmation criterion. A later manual request cleared the superseded card.
The same chat preserved its transcript and original unknown lookup through acknowledgement and provider switching.
A focused rendering test discarded duplicate and late review events. Service tests verified exact attachment
scope, stale-request rollback, and turn replay.

The focused suites passed 57 tests. Four Chromium tests passed on Next.js 16.4.6 Turbopack production build
`C6w_ZE1gb7z-nvSa1jHGP`, including CF-01 reload, CF-02 reconnect, manual review feedback, and provider switching.
The in-app browser also confirmed the post-edit chat hid the superseded card and retained the saved request
and acknowledged lookup. The production build used a verified source snapshot, disposable SQLite, and an 8 GiB
Node heap. ESLint, Prettier, React Doctor, Graphify refresh, and scaffold sync passed. Changes remain uncommitted.

CF-03 carries these changes forward. The final live-provider checkout remains part of CF-19.

## CF-01 working branch

The local `codex/cf-01-proposed-checks` branch starts at the verified remote checkpoint `d0024552`.
The saved chat loads the exact published Analysis review linked through its Journey attachment. A validated
AG-UI presentation call supplies the check text to CopilotKit's headless renderer. **Review this version** opens
the canonical Journey control. The event renderer has no execution handler.

The focused contract, rendering, conversation, and action suites passed 26 tests. Two Chromium tests passed on
both Turbopack development and production builds, including the synthetic checkout review and the existing narrow Journey start.
The checkout test saved and reopened the chat, verified one card with the same checks and scoped review link,
and found no page errors, external requests, or additional Journey and transcript writes after reload. The
in-app browser also verified the card and followed its link to the acceptance criteria review.

TypeScript, ESLint, Prettier, React Doctor, documentation links, Graphify refresh, and scaffold preparation
passed. Scaffold preparation also synchronized the Cursor profile changes already present in canonical source
at the base checkpoint. The CopilotKit and AG-UI versions add 671 entries to the npm lockfile. The card runs
inside the local Appraise page. These changes are currently uncommitted.

The primary checkout's production build hit a CSS worker port-binding `EPERM`. A disposable worktree
compiled the baseline with Turbopack. The final CF-01 snapshot passed the full Turbopack production build and
the two Chromium checks in a second disposable worktree with an isolated SQLite database and an 8 GiB Node
heap. The Next.js 16.4.6 production build ID was `gWlIwF1p-tNzkvUxamGxJ`.

CF-07 can proceed independently.

## What shipped

| Change                                                                        | Verified scope                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [PR #318](https://github.com/jamil2018/appraisejs-core/pull/318) · `40e1296f` | Graphite baseline used by the original plan.                                                                                                                                                                                                                                                                                         |
| [PR #319](https://github.com/jamil2018/appraisejs-core/pull/319) · `970ff783` | Chat-first workspace, two-tier desktop navigation, project-scoped saved chats and Journey entry points, compact collections, record attachments, and refreshed authoring and result surfaces. Chat supports bounded project reads and a case-title edit. A Journey card links to the existing scoped decision control.               |
| [PR #320](https://github.com/jamil2018/appraisejs-core/pull/320) · `64d47578` | Provider-owned Claude Code sign-in and read-only project lookup on a configured Mac.                                                                                                                                                                                                                                                 |
| [PR #321](https://github.com/jamil2018/appraisejs-core/pull/321) · `32df80fa` | Cursor subscription sign-in and lookup, plus credential storage hardening.                                                                                                                                                                                                                                                           |
| [PR #322](https://github.com/jamil2018/appraisejs-core/pull/322) · `afd00dcf` | Cursor supervisor shutdown fix, regression coverage, and a successful patched macOS lookup. The revoked test profile was refused before Appraise started another provider attempt.                                                                                                                                                   |
| [PR #323](https://github.com/jamil2018/appraisejs-core/pull/323) · `d0024552` | Cursor encrypted-profile recovery. The final code passed five first-restart recovery cycles with disposable images. A competing Appraise process and an already-mounted image were refused, and a separate attached image stayed in place. An earlier uninstrumented restart failure remains unexplained. All nine PR checks passed. |

See the [product guides](../../../../../docs/product/README.md) for current entry points. [Provider proof](../../../../../docs/design/chat-first/provider-proof.md) records the live
macOS checkout evidence for ChatGPT Responses, native Codex, Claude Code, and Cursor. These lookup tests found
an existing checkout case and verified project scope. Cursor also has local disconnect, restart, and targeted
revocation evidence through the Appraise lookup path.

## Status against the original plan

| Phase                                              | Status                | Shipped or recorded                                                                                                                                                                            | What remains                                                                                                                                                                                                                                          |
| -------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 · Design and provider proof                      | Substantial progress  | Interactive prototype, two-tier navigation concept, action inventory, and live subscription checkouts.                                                                                         | Uncoached first-use evidence and remaining setup or lifecycle coverage for the supported runtime distributions. Some native runtimes still require configured binary pins. Keep prior live evidence and defer repeat sign-ins to final qualification. |
| 2 · Compact interaction system                     | Partially implemented | Desktop and mobile navigation, theme controls, compact project-scoped collections, Journey brief and return queue, editor context links, and outcome-first reports.                            | Verify an agreed baseline in rendered screens, bring remaining surfaces onto the shared list, editor, review, and result patterns, and close return-state and accessibility gaps.                                                                     |
| 3 · Connect the agent to the interface             | Locally verified      | Saved chat supports exact questions and reviews, separate execution consent, durable activity, and scoped result evidence. The case edit round trip and interrupted execution recovery passed. | Complete action parity and live provider validation for the intended engines.                                                                                                                                                                         |
| 4 · Complete checkout Journey and domain migration | In progress           | Two disposable checkouts passed their expected outcome from the brief through sealed evidence on the same Journey. The three parallel domain lanes have started applying the patterns.         | Finish the domain acceptance paths and verify their equivalent manual and typed actions.                                                                                                                                                              |
| 5 · Qualification and cutover                      | Open                  | Focused browser, package, CI, and provider evidence exists for the merged slices.                                                                                                              | Full action parity, measured usability and density, accessibility and resilience, supported-platform fresh install, upgrade and rollback, and final live provider validation.                                                                         |

The [action inventory](../../../../../docs/design/chat-first/action-inventory.md) maps manual actions to
their owning services and package commands. Treat the inventory as a source map. Use rendered UI and tests to
establish parity for each action.

## Decisions to carry into the next chat

- Chat is the primary workspace. Keep the manual workspace fully capable with the same terminology, visual
  states, and Appraise operations. Use compact, accessible UI that a first-time user can navigate.
- Build on Appraise-owned project scope, saved chat state, and [Journey lifecycle authority](../../../../../docs/agent-lifecycle-flow.md).
  Bind decisions to the exact resource, revision, and scope. Keep review approval and run permission distinct.
  Reconnect from durable state and preserve original attempts with unknown outcomes.
- The CopilotKit and AG-UI work starts with one checkout review on synthetic data. The six planned components
  are Question, Proposed checks, Review changes, Activity, Run permission, and Result and evidence. Ordinary
  replies remain text.
- Current provider connections use the user’s ChatGPT, Claude, or Cursor subscription. Appraise has no billing
  path for this scope. The plan’s original full-Journey targets were Codex and Claude Code. Cursor’s shipped
  scope is lookup. Record supported actions per engine before the full Journey rollout.
- Run final ChatGPT, Claude Code, and Cursor checks on the same intended release build. Run them sequentially
  when convenient, reuse valid sessions, and request sign-in where the qualification case requires it. Use
  synthetic or local fixtures for routine implementation checks. The redesign is still in implementation.

## Picking up work

Recheck the branch and remote tip, then read [PLAN.md](PLAN.md), this status, the [task register](TASK_REGISTER.md),
and the repo’s [agent guidance](../../../../../AGENTS.md). Choose one ready task and use an isolated feature branch
for implementation. At handoff, record the actual commit or PR, tested behavior, gaps, and next task in these files.
Keep the original plan as the point of reference.

Keep the four Claude UNKNOWN records read-only for diagnosis. Further live qualification needs an independently
scoped fixture. The macOS build has now exercised the three live lookup engines. An uncoached first-use session
and manual screen-reader pass remain necessary for CF-17.
