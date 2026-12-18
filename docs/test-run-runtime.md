# Test Run Runtime

Every TestRun executes from an immutable runtime capsule with an exact command receipt, selected cases, Step
Definitions, locators, environment identity, and expected-case manifest.

A Journey groups compatible Cucumber scenarios from one approved execution into a single TestRun. Each scenario
keeps its own browser context, case link and result. The run binds the ordered prepared capsules to the cycle.
Report matching uses the validation, suite and case tags from the frozen selection, even when report order differs.
A failure outside the scenarios leaves their verdicts unknown if all steps and hooks passed. Duplicate cases,
conflicting shared resources and tag expression limits split the selection. Native plans keep one entry point
per run. Earlier single-case runs retain their original evidence and links.

There are two execution intents:

- `QUALITY_JOURNEY`: created by a Journey execution cycle and required to have the exact
  `QualityJourneyExecutionTestRun` binding. Its output becomes usable only through Journey-owned evidence sealing,
  triage, report review, and closure.
- `INDEPENDENT`: created from a target-owned authored snapshot and required to have no Journey binding. Its output is
  diagnostic and cannot satisfy Journey evidence, triage, decisions, or closure.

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
diagnostics are unavailable for these runs. Design evidence and preparation rechecks never count as execution.
For server-discovered public examples, the design pin also binds the selection rule and any preceding search.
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

## M06 execution resource reservation

The E2 reservation implementation remains behind `UNSUPPORTED_E2_INVALIDATION`. Within its owning transaction,
the exact execution cycle is inserted before its distinct `EXECUTION_CYCLE` shared-resource Use is resolved and
acquired through the registered business-owner callback. Complete claims become ACTIVE before the consumed-consent
link, TestRuns, execution/run bindings, and lifecycle or rerun-proposal publication. Errors roll the whole owner back.
This source integration does not admit production E2 execution or replace the current physical-dispatch fence.

A rerun selects the approved immutable predecessor snapshot. Its prepared capsule, materialization artifact, binding,
producer session/generation, work and authorization lineage are verified against their retained original records.
The producer's old cycle/session and current authored Case/Suite/step content do not replace the frozen execution
packet. An old released source or predecessor Use is provenance only; it is neither required ACTIVE nor resurrected.
The new cycle acquires a distinct Use under the original current caller credentials, with fresh complete dependency
descriptors, all five coverage domains, selected guards and exact frozen Locator/StepDefinition/operation/effect checks.

Exact same-cycle replay validates the existing complete ACTIVE Use without acquiring, repairing, or recreating one.
Missing, released, corrupt or wrong-provenance Uses refuse, including replay from a later coordinator generation.
Consent waiting creates no cycle, Use or run. Legacy behavior retains its existing path. The R07/R08 consumers
below use the retained reservation. Production runtime and provider qualification remain separate work.

Synthetic SQLite composition tests substitute only the no-invalidation preflight and retain the real business owner,
admission/retirement, reconstruction, descriptors, acquisition and transaction rollback. Separate tests exercise the
actual public fence and require zero adapter entry. An inert adapter recorder in successful synthetic composition is
not production admission or physical dispatch evidence.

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
artifact I/O; changed or unsealed cycles cannot supply evidence. See [M10](quality-journey-internal-triage.md). External admission records
`hostIsolation: NOT_ATTESTED`; successful evidence access does not establish host isolation.

## Operational pause and owned cleanup

See [Quality Journey pause and recovery](quality-journey-recovery.md) for operational admission fences, durable lost-reply recovery, deferred terminal publication, and observed owned-process cleanup. Cancellation requests alone are nonterminal; external Codex activity remains outside Appraise process ownership.

## Synthetic outcome-source verification

The internal provider custody path has a separate [source-custody contract](quality-journey-source-custody.md). It uses the original canonical Prisma writer for asynchronous source persistence and canonical commits, while synchronous original transport capture issues no SQL. A final conditional source write barrier and bounded same-transaction verification establish fresh release authority. A preowned committed-read resolver and actual resource holds preserve exact replay and UNKNOWN outcomes without retry or cleanup-induced loss.

Its ordinary Node/SQLite fixtures are offline repository verification. Native contenders and database inspectors use separate processes; ambiguous owners remain retained, and crash recovery preserves original database and journal bytes before any reviewed recovery copy is opened. This scope does not run or qualify a provider, authenticate a target or enable production dispatch.

The M06 SQLite suites that require a fresh owned case run through their generated harness configs. Default Vitest
discovery excludes those seven suites because a normal checkout has no case manifest or case-scoped mirror.
The four source- and service-custody suites are also opt-in through `APPRAISE_PINNED_SOURCE_CUSTODY=1` when running
Vitest. They require their reviewed inputs, including the macOS ARM64 migration tuple for source custody and the
exact generated client binding for service custody. The runners retain their STOP boundaries if those inputs change.

### M06 retained Journey source capture (R07/R08)

Journey capsule source reads are rooted in the persisted TestRun database ID. The reader checks the exact
`QUALITY_JOURNEY` run, unique execution binding, frozen cycle selection, target, environment packet and case/suite
identity links inside one read-only transaction. Protected E2 reads require that cycle's deterministic ACTIVE
execution Use, complete exact claims, current complete descriptors, coverage, guards and current retained session
lineage. This integrity check does not reconstruct caller credentials, authenticate a new caller, acquire a Use,
advance epochs or authorize publication. Original entry authentication and M03 ownership guards stay with their
existing owning services.

Retained producer cycle/session and frozen Case/Suite/step bytes remain source provenance. A later execution cycle
has its own Use; a released predecessor Use is never resurrected. Missing Use does not imply legacy: the existing
all-null/no-orphan enrollment observation and every retained producer lineage must positively prove legacy, with
no contradictory E2 association. Missing capabilities, partial lineage or contradictory provenance refuse. Positively proven legacy retains the original frozen reader and sealed-definition/resource-byte checks,
including supported rich resource-hash records, verified explicit no-session producer provenance, an older producer
or execution cycle and the prior sealed deprecated-scalar behavior. Strict R06 reconstruction, current-cycle/session
lineage and current Use/complete descriptor requirements apply to protected E2. UNKNOWN or E2-associated lineage
cannot enter that legacy branch.

Journey materialization captures the verified frozen selection and the exact sealed StepDefinition and Locator
objects in that transaction, then rereads source/claims/descriptors and captured bytes before returning. Current
Case/Suite/step content is queried for complete descriptor integrity only; it cannot replace frozen selection,
title, description, steps or invocations. The pure compiler consumes copied captured inputs, without a subsequent
root-client source lookup. Independent authored selection keeps its existing behavior.

A read snapshot proves only its captured database state. E2 materialization still refuses with
`UNSUPPORTED_E2_CAPSULE_PUBLICATION` before command sealing, manifest refresh, lease, blob, file or capsule-row
publication. R09 must supply its separately accepted actual owning admission and revalidation before those effects
can proceed. Source capture does not grant publication, pre-spawn or physical runtime authority.

Fresh synthetic R07/R08 tests compose real SQLite and the R06 reservation/acquisition path using the bounded
R06 test substitution of only the no-invalidation preflight. Response-only corruption tests are labeled separately
from actual SQLite writes. Legacy/independent compiler assertions stop at a synthetic command-sealing sentinel,
before runtime identity or credential resolution; they are compiler evidence, not full publication qualification.
R06, R07 and R08 are integrated in the M06 repository scope. The historical verification records cover their
observed inputs and outcomes. Production E2 reservation, physical dispatch and runtime/provider qualification
remain separate.

### R09 Journey admission source gate

Each existing Journey reserve, pre-spawn and post-spawn registration transaction repeats the exact TestRun-ID-rooted
retained execution-use read through the private launch assertion. The persisted binding/cycle/Journey supplies the
business scope. The read-only conservative business refusal runs before the existing ACTIVE/version Journey fence
and the caller's original mutation. Only a positively proven legacy source may continue; protected E2 remains
`UNSUPPORTED_E2_INVALIDATION` even if a later enrollment observation appears legacy. Neither the retained hash nor
the legacy fence is a grant, authenticated owner or publication permission.

Reserve refusal rolls back that transaction's writes. Pre-spawn refusal retains the existing separate cancellation
and exact never-started evidence path before adapter execution. Post-spawn registration refusal retains the existing
owned-stop and scoped observation path; SQL rollback cannot undo an already started process. Failed or unknown stop
does not authorize restart, replay, release or a fabricated never-started outcome. Terminal, cancellation, stop and
historical evidence callbacks retain their prior exact run/attempt/owner scope without a new ACTIVE Use condition.

R09 retains the upstream and production issuer refusals. Unit-composition and retained-reader evidence cover the
specific source and transaction boundaries under test. Protected E2 publication and physical launch require
separate qualification.

## Exact Journey launch and retained scenario identity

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
