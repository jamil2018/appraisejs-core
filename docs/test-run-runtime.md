# Test Run Runtime

Every TestRun executes from an immutable runtime capsule with an exact command receipt, selected cases, Step
Definitions, locators, environment identity, and expected-case manifest.

Project Understandings supply background to planning and triage prompts only in the Journey workflow. They are excluded from capsule materialization, consent scope, launch and result evaluation.

A Journey groups compatible Cucumber scenarios from one approved execution into a single TestRun. Each scenario
keeps its own browser context, case link and result. The run binds the ordered prepared capsules to the cycle.
Report matching uses the validation, suite and case tags from the frozen selection, even when report order differs.
A failure outside the scenarios leaves their verdicts unknown if all steps and hooks passed. Duplicate cases,
conflicting shared resources and tag expression limits split the selection. Native plans keep one entry point
per run. Earlier single-case runs retain their original evidence and links.

A verified Journey test can pause before it sends a change. The runner writes an
`appraise.runtime.permission/v1` event with the exact request and waits up to ten minutes for one answer on its
standard input. Only the **Run cockpit** can answer, and the first answer stands. A closed input, an app restart or
silence never counts as permission. The run log keeps the request and the answer. Independent runs have no verified
design policy, so they do not pause.

There are two execution intents:

- `QUALITY_JOURNEY`: created by a Journey execution cycle and required to have the exact
  `QualityJourneyExecutionTestRun` binding. Its output becomes usable only through Journey-owned evidence sealing,
  triage, report review, and closure.
- `INDEPENDENT`: created from a target-owned authored snapshot and required to have no Journey binding. Its output is
  diagnostic and cannot satisfy Journey evidence, triage, decisions, or closure.

Independent authored Cucumber results carry suite and case IDs in their generated tags. Match these
along with the validation ID against the saved manifest and one selected run link. Each linked result
counts once per report. Live events use the same IDs. Catalog identifier tags
can differ from runtime IDs. Only legacy reports without the authored marker use the title fallback.

Create run lists and selects suites by database ID and never writes to them. Suites and scenarios saved by a Journey
have no identifier tags and are locked, and they still run independently.

For independent runs selected by tag, an active tagged suite provides the case context. A case tagged directly
must belong to a single active suite when no selected tag identifies its suite. Ambiguous selections require
choosing one suite explicitly. Each case occurs once per capsule. Linux Firefox workers without a home directory
use an isolated temporary home for browser caches.

Both paths share capsule materialization, immutable blob storage, preflight, execution-attempt ownership, process
management, logs, and reports. A remote target uses its frozen non-secret environment packet; mutable environment
state is never substituted after sealing.

For [verified Journey design](quality-journey-operator-guide.md), the approved example and exact
locator, operation, data and environment bindings travel with the capsule. The managed runner uses a fresh anonymous
Chromium context. Replay checks the original control, action, input, destination and visible result. It supports
same-origin links, local controls, text filters, native GET forms and keyboard searches with client-side navigation. An unexpected
redirect or changed submission fails the check. Native execution, credentials, traces, screenshots and raw browser
diagnostics are unavailable for these runs. When a result check fails on a settled public page, the report names the
approved text that was missing. It adds the closest text only when exactly one short, ordinary phrase on the page
shares most of its words, ignoring numbers. Text marked private is never quoted. For anonymous live search,
the sealed Cucumber report can include a public comparison attachment on passing field and result assertions.
The reporter samples the approved public listing and checks the actual field and visible result against that sample.
Triage checks the case, step, operation, selection rule and prepared manifest. Missing evidence cannot confirm coverage.
Design evidence and preparation rechecks never count as execution.
For server-discovered public examples, the design pin also binds the selection rule and any preceding search.
For signed-out search discovery and replay, the guard supports one initial unfiltered Next.js listing read
per document. It checks the loaded script reference, same approved public page, first-page defaults and a
bounded page size (1–50). Only get/list PaginatedPosts, Articles, Items or Products references qualify.
The guard uses an isolated request without visitor credentials, rejects redirects and revalidation, and
requires a page-one data response. No provider decides the request or supplies the article at execution.
Before input, the guarded page must provide a stable eligible record. Each scenario derives its own query,
including case, prefix, body-word and generated negative variants. Case changes invert each letter independently.
For generated negative searches, design and execution check candidate terms against all rendered public
text on the approved page, including bodies and records outside the title sample. Only the candidate
index leaves the browser during this check. Punctuation and long variants retain the absent base term.
If no candidate is available, the search cannot proceed with an unchecked value. It reuses that value for the verified
input, navigation and field checks. A positive search must show the selected title. Empty messages and
local filter status assertions stay fixed. Missing data stops execution without reusing the design sample.
The dispatcher consumes each binding once on its scenario page. Explicit literals and legacy plans stay fixed.

A passive visibility check may confirm an exact, enabled control on a stable page with a policy-blocked resource.
The page stays marked partial. Missing controls, empty results and interactions require complete evidence.
Each interactive design and preparation example uses an isolated browser. A blocked example cannot invalidate
another example. A retry reuses verified checks. During keyboard navigation, the browser blocks duplicate
suggestion requests even if the app retries on the results route. A blocked suggestion cannot establish
an empty result. The separate results response and visible page must both support the approved message.
When a criterion requires a second search, replay verifies the first destination, empty result and usable field
before submitting the next approved query on that page. Both results must be checked in the same browser session.
The browser still blocks disallowed requests. A label nested inside its link or button counts as one control.

The Run cockpit on Test Run Details and in Journey activity separates live observations from saved report results.
The Cucumber hooks emit bounded step start and finish observations with the exact suite, test case, and attempt IDs.
Appraise reads those observations from the registered process and matches them against the scoped TestRun. The final
result comes from the TestRun record, and saved step outcomes and failure messages come from its linked report.
Older runs can show saved report steps without live observations. Technical logs remain available on Test Run Details.
The lifecycle services own consent, launch, and evidence sealing.

For a Journey capsule, the runtime reader verifies the complete frozen source and binding hashes before adapting
legacy resource entries with provenance fields to runtime `id`/`contentHash` pairs. It similarly verifies a legacy
bare step action before adding its frozen Step Invocation keyword for Gherkin generation. New Journey preparation
emits keyworded steps and lean resource entries directly. The generic file generator remains strict about allowed
single-line Gherkin steps.

Journey execution first reserves an exact cycle and TestRun, then claims launch before materialization or process
effects. A lost reply reuses those identities; an uncertain claimed launch is not respawned. Reconciliation accepts
only terminal Journey-intent runs with the exact cycle binding and verifies the capsule manifest and artifact bytes
before creating a sealed receipt. Runtime traces and report-step screenshots live in the sealed `reports/traces`
and `reports/screenshots` subtrees. Each screenshot is bound to its report step and test case in the Journey receipt.
Previously persisted v1 command receipts with `traces` and `screenshots` roots remain readable under their exact
legacy paths; new receipts name the runtime's actual `reports/*` locations.

Successful reconciliation also terminalizes the run binding from the terminal TestRun result. A sealed-cycle replay
may repair a stale active binding only when every bound TestRun is terminal and covered by an exact sealed receipt;
it does not re-seal evidence or relaunch execution. The read projection reports ownership loss only for a live cycle
with a nonterminal TestRun. Closed Journeys remain immutable and cannot run a repair command afterward.

There is no published-Assessment capsule source or reconciliation branch. A mismatch between intent and Journey
binding fails before materialization or process launch.

## Protected target authentication

Managed runs begin with a fresh browser context. A Discovery protected-return receipt does not transfer cookies,
storage or sign-in authority to it. Use an independently authorized target login supported by the selected scenario.
The frozen Environment packet records a credential reference and its scope version; the command receipt resolves
that process environment reference as `APPRAISE_ENV_PASSWORD` at preflight without persisting the credential value or
a credential-derived hash. The canonical `browser.forms.fill.configured.credential@1` operation accepts only a
locator and checks the sealed target origin before filling it. Its `CREDENTIAL_USE` effect requires Appraise UI consent
bound to the exact Environment snapshot and prepared capsule; a rerun needs its own consent.

For a selected browser test using the configured credential operation, an environment without an existing
username or password reference can use a local account. Appraise resolves a `local-account` reference through
`@napi-rs/keyring` in macOS Keychain or Windows Credential Manager. The reference binds the project ID,
environment ID and canonical base URL. Only the authorized runtime receives `APPRAISE_ENV_USERNAME` and
`APPRAISE_ENV_PASSWORD`. With a saved pair, use a configured credential step for each approved login field on the sealed origin.
The step recognizes username and email inputs and password fields. An ambiguous input stops the step.
Verified anonymous runs, native execution and extension-bearing runs cannot inherit local accounts.
Managed report completion redacts credentials in decoded Cucumber display text before storage. JSON keys,
durations, statuses, identifiers, correlation tags and screenshot references retain their original values.

On Windows, the browser runner checks local drive paths and owner-only permissions on run files.
Its supervisor joins a private [Windows job object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)
before launch. Completion requires browser closure and a drained job. A forced cleanup without those
acknowledgements remains unverified. Native execution still requires a POSIX host.

The Discovery browser also runs in a job on Windows. The Appraise server holds the only job handle, so stopping the
browser stops every process it started, and a server crash does the same. The browser profile, the ChatGPT
sign-in folder and the local Analysis key are created with an access list that names only the current Windows
user. Appraise refuses to use them if that list has changed.
`src/lib/windows/` owns both checks.

Credential-bearing scenarios suppress Playwright traces and failed-step screenshots. Human IdP
credentials and MFA codes remain in the Appraise-owned headed Discovery browser. A distinct fixture automation
identity must be reported separately from human Auth0/MFA; neither the Environment reference nor consent alone
proves that a live protected managed run authenticated successfully. The disposable
[protected checkout fixture](../scripts/fixtures/qualification-targets/protected-checkout/README.md) exercises this
boundary without adding a production session-import path.

Triager text evidence reads authenticate the exact live leased attempt before resolving sealed report or log bytes.
Managed attempts use their owner-token verifier and validated spawn receipt. Admitted `EXTERNAL_V1` attempts use
the domain-separated assignment-secret verifier and canonical admission request/receipt bound to the Journey,
target, work item, attempt, authorization and lease; they do not require or fabricate a Factory spawn receipt.
Both paths reject malformed stored verifiers, expired leases and changed artifact bytes. Reads also compare the receipt
hash with the exact frozen assignment. Internal Triager reads recompile the assigned sealed input before and after
artifact I/O; changed or unsealed cycles cannot supply evidence. See [M10](../tasks/internal/journey/quality-journey-internal-triage.md). External admission records
`hostIsolation: NOT_ATTESTED`; successful evidence access does not establish host isolation.

## Operational pause and owned cleanup

See [Quality Journey pause and recovery](quality-journey-recovery.md) for operational admission fences, durable lost-reply recovery, deferred terminal publication, and observed owned-process cleanup. Cancellation requests alone are nonterminal; external Codex activity remains outside Appraise process ownership.

## Runs interrupted by a restart or crash

The supervisor's process group is recorded on the execution attempt (`ownedProcessGroupId`, POSIX only). On
startup, and when Cancel finds no live supervisor, an independent run whose attempt is still `STARTING` or `RUNNING`
is recovered only when this app holds no supervisor for it and nothing it launched is alive: the recorded group is
empty, or, without a recorded group, the attempt was last updated before this server process started. Recovery marks
the attempt `INTERRUPTED` and the run Failed with infrastructure-failure evidence (or Cancelled if Cancel was
pending), so it can be started again. Journey runs keep their own `OWNERSHIP_LOST` handling and are not touched. A
browser that fails to launch reports closure on the private resource pipe, so the run fails instead of waiting for a
close acknowledgement that cannot arrive.

A stop accepts one of two proofs from the supervisor: the browser reported closure, or the run never asked for a browser
(`NEVER_LAUNCHED`: no launch intent on the resource pipe and the child exited). Cancel allows an opening browser 15 seconds
to finish and close before the supervisor escalates.

An independent run that is refused before launch is recorded as `COMPLETED` with result `CANCELLED` and
infrastructure-failure evidence. The app shows it as **Not started**, leaves it out of failed totals and frees its name.

## Exact Journey launch and retained scenario identity

For a verified search that samples public data, the capsule’s hashed support hook allows up to five seconds
after the first successful navigation for network activity and busy indicators to settle. The existing browser
guard still checks scope, document readiness, signed-out access and stable examples before input. A timeout
never grants access or substitutes sample data. Static checks and subsequent steps skip this wait.

Journey launch captures the retained run, cycle, prepared capsule, binding, intent, target and resource-use identity
inside the existing launch-claim transaction. This inert copied identity is forwarded through the specialized launch
boundary and compared with a fresh retained validation before materialization and in the existing reservation,
pre-spawn and post-spawn owners. Operational status, timestamps, use versions and `runSourceHash` are excluded from
the stable identity. Current session, generation, retirement, use and claim checks still apply independently in each
owner. An interrupted `LAUNCHING` claim never grants permission to respawn, and protected E2 execution retains its
`UNSUPPORTED_E2_INVALIDATION` refusal before physical effects.

Journey status events, report-case associations (including screenshot membership), and evidence summaries use the
same frozen `expectedCases` tuples and captured `source.snapshot`, joined to the exact retained cycle, prepared
binding, run and run-case/suite links. Each scenario needs exactly its captured validation/suite/case tag triple.
Names and current tags cannot redirect these associations. Whole reports require one occurrence of every captured
tuple; conflicting tags, duplicates, unexpected scenarios and omissions refuse authoritative report associations and
valid evidence health. Missing or corrupt immutable metadata refuses without live fallback or historical backfill.
The status callback uses its captured database run ID, execution run ID and owned attempt, and conditionally updates
only the exact retained case link while that attempt still owns the open output range.

Retained matching does not query current active uses or sessions: authenticated release, retirement or session
supersession does not change captured selection identity. Ordinary history and independent-run matching remain
available. Contradictory Journey binding/source metadata with independent intent refuses authoritative matching.
Artifact bytes, terminalization, business publication, physical effects and release remain subject to their existing
custody and admission boundaries; a frozen match grants none of those authorities.

The [M11 recovery matrix](../tasks/codex-app-server-journeys/M11-VERIFICATION.md) verifies that M10 internal terminal publication stays deferred while paused and publishes once on fresh-client resume. Owned agent interruption and runtime cancellation are independent observations; neither is a passing test result.

## Local repository revision at launch

Independent and Journey capsule launches resolve HEAD at the registered local Git root before the final spawn transaction. The transaction records a single TestRunRepositoryRevision with the root hash and observed commit after validating the run, project, owner token and STARTING attempt. A null revision records an unavailable observation. Remote targets do not trigger Git access. This advisory observation leaves capsule identity and report authority unchanged and does not certify the deployed code or working tree.

Coverage review ranks completed PASSED or FAILED results per project and case by execution start. It requires valid evidence health and a matching report link for the latest result. A suite move preserves historical evidence. A newer result with missing evidence shows a gap. Only historical runs without a capture row can use a labeled first-parent timestamp estimate for display.

## Live updates and report storage

The run header and details share one two-second status poll. The table batches up to 100 run
IDs per request. Both resolve project scope on the server. Full detail reads still verify
evidence on transitions. Completed runs wait up to 30 seconds for a delayed report.
The live log viewer batches messages by frame and flushes on exit. The 500-row display window
does not truncate evidence. Unregistering a finished process releases its matching registry entry.

Report storage validates the artifact and matches frozen cases before inserting the report graph
in one transaction. Batches preserve parent IDs and ordering. Suite metrics run after report storage. The final metrics refresh follows the
run completion transaction so the seven-day case totals include the newly committed completion time.
Later evidence reads verify stored bytes again. See [performance validation](performance-validation.md)
for the disposable fixtures, results and recovery steps.
