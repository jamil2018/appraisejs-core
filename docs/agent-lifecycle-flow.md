> Historical M13 continuation checkpoint: B1 readiness, B2 existing-login presence and the limited D3 startup categories had accepted
> observations. Integrated offline checks and source review passed separately. Actual role and recovery qualification
> was incomplete. Spent failures and UNKNOWN native/turn evidence remained preserved. Production dispatch was
> disabled in that checkpoint. See the [M13 backlog](../tasks/codex-app-server-journeys/M13-INTEGRATED-IMPLEMENTATION.md)
> and the [current operator guide](quality-journey-operator-guide.md).

> Historical M08 checkpoint: M06 PR #307 and M07 PR #308 are merged. [M08 internal Discovery](quality-journey-internal-discovery.md)
> is implemented for disposable managed Journeys. `runtimeQualified=false`. The M06 STOP and spent attempts
> remain historical evidence. Earlier checkpoints below describe their own qualification scopes.

> Historical M02 shipping checkpoint: [M02 scripted qualification accepted](../tasks/codex-app-server-journeys/M02-SHIPPED-SCRIPTED-QUALIFICATION-01.md). T2 R51 passed24/24 andT3 R55 passed2/2; final exact evidence review accepted within TA02/TA03 limits. `runtimeQualified` remains false; helper lifetime/global inventory and historical cleanup remain unobserved. No M03 or production dispatch authority follows. Older status passages below remain historical.

> Latest M02 R24 checkpoint (2026-10-17): the separately approved one p10 native invocation is consumed UNKNOWN/B01 with zero T2 completions and cleanup UNKNOWN. Evidence-only review is accepted; T2/T3/M02 are incomplete. No retry, successor or T3 is authorized by that exact request. Current handoff: `tasks/codex-app-server-journeys/M02-R24-CURRENT-WORK.md`. Older rejection/approval-pending addenda below are historical.

> M02 R24 qualification checkpoint (2026-10-17): offline/exact review and actual precheck passed; host auto-review rejected native launch before process creation under the original explicit runtime restriction. Separate exact native approval is required; see `tasks/codex-app-server-journeys/m02-ta-t2-r24-exact-authorization-request-01.md`. M02 remains incomplete.

> **M02 qualification update (2026-10-17):** The approved [TA02 trusted-agent amendment](../tasks/codex-app-server-journeys/m00-trust-amendment-02.md), [M02 plan](../tasks/codex-app-server-journeys/m02-trusted-agent-plan-01.md) and [TA03 evidence revision](../tasks/codex-app-server-journeys/m02-ta03-approval-01.md) govern the current disposable scripted qualification. They permit reviewed scoped MCP and fixed native scratch effects while leaving hostile-agent containment, real-provider/auth support and production dispatch unqualified. M02 remains incomplete. These qualification changes do not authorize product lifecycle decisions or replace M03 mandatory-session gates; the original M00 design description below is historical to its approved slice.

# Agent Lifecycle Flow

For stage-by-stage operator actions and interruption recovery, see the
[Quality Journey operator guide](quality-journey-operator-guide.md).

Storage/client upgrades and disconnects preserve historical lifecycle authority. Reconnect does not renew leases,
transfer active assignments, reuse approvals or relaunch uncertain effects. See
[Quality Journey compatibility](quality-journey-compatibility.md) for the supported refusal and revocation paths.

Quality Journey is AppraiseJS's sole agent-enabled quality authority. A Journey owns requirement intake, analysis,
discovery, scenario approval, materialization, execution consent, sealed evidence, triage, report review, remediation,
reruns, and closure. Only a Journey decision or closure is a quality outcome.

The brief field creates a mutable, project-scoped `QualityJourneyDraft`, but a draft is workspace content,
not lifecycle authority. Draft edits, archive/restore, and review preparation create no Journey work, events, or AI
activity. Confirmation consumes the exact saved draft version and normalized requirement hash in one transaction:
it creates the immutable requirement revision, submits the requirement through the canonical command boundary,
issues the normal Analysis work item, and marks the draft confirmed. A failed or stale confirmation rolls back without
leaving an intake Journey, and an exact retry returns the same Journey.

The UI and canonical requirement contract accept an objective alone. Starting consumes the saved version and schedules eligible managed analysis. Draft ownership is always resolved from the active project; drafts are workspace
records rather than private per-user records. Confirmed drafts are immutable, and archive is recoverable rather than
destructive.

New public Journeys use app-managed hosting. Confirmation carries the selected Codex, Claude Code, or Grok Build provider
and model from the exact saved draft into the Journey. Existing records default to Codex. The project chat lookup
provider can change independently.
The worker can return structured proposals through its assigned role gateway. Appraise owns accepted artifacts, human
decisions, and execution consent. An interrupted dispatch stays attached to the original attempt.
The local Journey page supports migration for eligible unowned legacy Journeys.
See [the operator guide](quality-journey-operator-guide.md) for worker availability and recovery.

## Approved app-server host design (M00; not enabled)

[ADR-0005](decisions/0005-codex-app-server-journeys.md) supersedes the stock-desktop/plugin roadmap, while existing external product behavior and historical evidence remain intact; GC3 stays REVISE / not passed. The [M00 host contract](../tasks/codex-app-server-journeys/m00-host-authority-contract.md) is approved as M00-r3 at f506fccb and its exact SHA-256; see the [approval record](../tasks/codex-app-server-journeys/m00-r3-approval.md). Its submission-time header remains frozen to preserve the approved bytes. It separates `APP_SERVER_LOCAL_V1` hosting from retained `EXTERNAL_V1` admission, requires explicit current session fencing before first dispatch, and limits workers to scoped canonical external role submissions. Existing Factory attestations do not qualify the proposed host. No worker repository writes, broad coordinator credentials, direct database/credential access, native tools or human decisions are allowed. Structured forms and accepted canonical artifacts remain transition authority; provider completion is operational evidence only. No app-server implementation, authentication, schema change or UI cutover has occurred in M00.

## Host-neutral session storage (M03)

[Journey hosting and coordinator sessions](quality-journey-host-sessions.md) documents the M03 storage and transaction boundary. Explicit internal managed hosting requires a current durable session before its first claim/admission and all specialized worker writes. Legacy owners and historical attempt bytes remain preserved; mixed or unresolved ownership requires recovery. Trusted human actions pass a server-only capability rather than relying on omitted worker credentials. This adds no app-server supervisor or production dispatch and does not change M02 qualification limits.

## Journey presentation and observation

New Journeys group Discovery and scenario drafting into **Scenario design** in the timeline. **Scenario review**
shows the proposal for approval. The grouping preserves canonical stages, revision identities, commands and
approval gates. Existing Journeys retain their recorded workflow.

The Journey detail page polls a project- and Journey-scoped snapshot every ten seconds while visible. The current
task shows a sanitized runtime observation for internally hosted Journeys: queued, running, waiting, blocked,
recovery required, or no observed activity. Queue and acknowledgement evidence comes from durable Appraise records.
Waiting follows canonical questions, review gates, and consent requests. An ambiguous or expired dispatch requires
recovery, and a physically reconciled turn with outstanding work still needs canonical acceptance. Desktop handoff
guidance and controls are available only for external hosting.

Polling preserves editable answers, feedback, scenario choices, and consent inputs. It refreshes runtime status
independently of the loaded form. A newer lifecycle version prompts an explicit load, and every decision still binds
the exact canonical state and revision. Project or Journey navigation resets the observation. A response for another
scope or an older lifecycle version cannot replace the current observation. On a read failure the last valid same-scope
status is marked as outdated, and polling backs off to at most sixty seconds. **Check for updates** uses the same
read-only boundary. Polling stops after closure.

A saved chat with a Journey attachment uses that scoped snapshot when a visible tab reconnects. The chat updates
its displayed review while retaining the transcript and composer draft. Supported checkout feedback binds the
published revision, review hash, and lifecycle state shown in chat. The feedback and chat turn are saved in one
transaction through the existing Analysis revision request. Chat answers address the exact current unanswered
question and bind the displayed lifecycle state. Typed approval and the optional button enter the same
transactional Analysis decision used by the manual Journey, with the same publication and Discovery prerequisites.
Appraise saves the chat turn atomically with each accepted answer or decision.

A successful local clarification round starts a fresh retry budget. Attempt numbers remain sequential for audit.
The Analyzer must incorporate every current answer from the preceding charter before the revised criteria can
go to review. Earlier answers carry forward through the charter. Failed sends still consume the retry budget.

When Appraise rejects a resource selection before submission, the agent receives the validation rule and
affected indices and can correct the selection automatically within the three-attempt authorization.
Each correction uses a separate worker and attempt on the same Inspection revision. **Retry resource review**
resumes a rejected selection with saved page evidence and approved criteria. Only an explicit retry can
renew an exhausted resource authorization. Older failures may lack the original field-level diagnostic.

A stalled managed stage refreshes its recovery controls in place. **Retry inspection** verifies worker cleanup
and absence of accepted output for the failed role, then starts a new Inspection revision in the same Journey.
The original attempt and evidence remain available for audit. The approved criteria, answers, and chat are
preserved. An uncertain dispatch is never replayed. Repeated clicks on the same failure issue one revision.
Starting a Journey authorizes read-only browser exploration for a specific
environment version and requirement. Appraise reserves one exploration before the first analysis send and
reuses its sanitized result on clarification. A copied brief carries no permission. New grants allow same-origin
asset and API GET requests. When a required page needs sign-in, the Requirements stage offers one
local session approval per project and environment. Only the protected document request can use that
session. The optional automation account goes directly to the local operating system credential store. Optional
sensitive links are skipped. Required sensitive pages still need permission to visit and share. The designer rechecks observed controls after approval, and typing, search
submission and execution still have distinct approval gates. See the [operator guide](quality-journey-operator-guide.md).

Anonymous Inspection lets the main page load same-origin styles, scripts, images, fonts, media and API data
with GET or HEAD, including URLs with query parameters. Document navigation stays on the approved route.
Cross-origin requests, writes and resource redirects are blocked. The browser waits up to four seconds after
the HTML is ready for rendering to settle before preview and control capture. The preview reports observed
blocks, HTTP errors or unfinished loading. Authenticated flows retain their separate transit rules.

After preparation, **Review run permission** records the exact execution scope for the saved Journey chat. The
**Run permission** card shows the prepared tests, target environment, browser, and effects before the user selects
**Allow and run these tests**. Appraise grants and consumes that exact consent through the Journey execution service
before the runner receives the reservation. A superseded scope or expired grant requires a fresh review.

The **Activity** card reads the execution cycle, bound TestRuns, and recorded statuses from Appraise. It restores
the original attempt after pause, reload, reconnect, or a lookup-provider switch. An interrupted launch with
unconfirmed ownership stays visible, and repeating the chat action observes the original reservation.

For a completed run, **Result and evidence** reads the sealed receipt, matching TestRun, and project-scoped
report. Appraise distinguishes skipped steps and incomplete evidence from an observed failure. **Show me where**
uses the exact recorded report and step. A typed request saves that link in the chat turn before opening it.

M07 presentation is available for disposable/internal managed Journeys. Runtime and provider qualification and the
M11 recovery gate remain prerequisites for user-facing managed opt-in.

Agents must use the dedicated `quality_journey_*` coordinator operations for lifecycle transitions. Work leases,
artifact hashes, review decisions, execution-cycle identities, and evidence receipts are exact Journey-scoped
authority. Chat approval and generic TestRun completion do not replace these gates.

Scenario Designer output is a candidate until Appraise accepts and publishes its exact portfolio revision. Human
scenario decisions bind the current portfolio content, review hash, Journey state, and scenario revision IDs. A
successor may carry a prior decision only for unchanged reviewed scenario content and unchanged discovery, graph, and
coverage inputs. Scenario approve, reject, comment, comment disposition, and revision requests are local Journey UI
actions; the project-credential coordinator and MCP routes cannot submit them. The UI action records `actor=USER` but
does not authenticate a separate natural-person reviewer or prove an independent Codex task. Treat the local action
boundary and exact-version fence as enforced, and reviewer identity or independence as unverified.

In disposable managed Journeys, the [internal Designer and Automator profiles](quality-journey-internal-scenario-automation.md)
read their exact assignments and submit through the same specialized Appraise services. Scenario publication, human
review, and execution consent still use their respective Appraise controls.

After scenario approval, the stock Codex Automator uses an admitted `EXTERNAL_V1` assignment and the specialized
`quality_journey_external_automator_materialize_v1` operation. Appraise resolves the target and Journey, checks the
exact approved scenario and frozen resource authority, and writes target-owned suites, cases, Step Invocations, and
prepared capsule receipts through canonical operation and ready Step Definition bindings. The Automator must reconcile
an uncertain submission before replay. Generated `automation/` output and human Step projections remain derived from
canonical source; they are not Journey authoring inputs or direct agent edit targets. Preparation never grants
execution consent or creates a TestRun. Autonomous product-code repair is outside the Automator assignment.

Scenario review keeps the written Steps view and adds a two-layer Flow. The Semantic graph follows the published
scenario step order. Each node shows its expected outcome and, once preparation exists, the operations bound to that
step. The Detailed graph follows the prepared capsule's operation order. Each operation links back to its source step
and shows its available catalog signature, frozen version, and recorded arguments through a display-safe projection.
During review, the Detailed view explains when operation details will be available. Inspect prepared actions uses the
active preparation or the capsules frozen by the latest execution cycle, with wording from their exact source scenario
revisions. Opening either layer has no effect on scenario approval or run permission.

Prepared Journey steps use a single allowed Gherkin keyword followed by the frozen scenario action. Materialization
derives that keyword from the reviewed Step Invocation and rejects malformed or multiline actions. The frozen
Discovery resource projection retains exact content hashes but supplies only the runtime capsule's `id` and
`contentHash` fields; richer legacy bindings are verified in full before the runtime reader projects them to that
same pair. These projections do not change the reviewed scenario or frozen binding identity.

Discovery freezes ready Step Definitions visible to the target project. A source-owned built-in is also visible when
its ID, version, definition hash, and provenance exactly match the canonical built-in source, even if the legacy
registry has no project ownership row for it. Other definitions still require project resource visibility. This
lets Automator bind a frozen built-in without treating unrelated project definitions as global resources.

During Discovery, anonymous and authenticated target observation use the Appraise-owned scoped browser panel. The
panel launches a headed, non-persistent browser context bound to the active Journey, target, discovery revision,
Scout work item, environment, frozen route and exact target origin. Password, SSO and MFA entry occur only in that
target browser. Discovery actions accept no credentials, cookies, storage state or arbitrary script. Expiry, logout,
revocation and context replacement close the context, while process restart invalidates every process-local session.
External page close/crash, context close, and browser disconnect synchronously fence session authority before
cleanup. Startup loss prevents session exposure; loss before the confirmation commit invalidates its reserved operation.
Receipt persistence checks the operation within its transaction. Loss after the confirmation commit follows an
already-valid confirmation, including while its blocker update is pending. Missing access creates an explicit Journey blocker. A later human access confirmation records only local access and
does not identify a natural person or attest an identity-provider assertion.
Confirmation and receipt capture reserve their in-process operation identity before asynchronous scope or persistence
work and recheck it with the session authority epoch afterward. Confirmation synchronously commits local
`ACCESS_CONFIRMED` before resolving a durable missing-access blocker, so a terminal transition that wins the
precheck prevents any resolution, while a later terminal transition follows a legitimate confirmation. A blocker-write
failure revokes the context. Route denial fences authority before attempting an abort, so a rejected or stalled browser
route operation cannot leave confirmation, capture, or return authority usable.

An authenticated session may cross the target origin only through the selected Environment's immutable
`appraise.discovery-auth-transit/v1` policy. That policy names an exact flow ID, canonical HTTPS IdP origins,
document-origin to destination-origin rules, canonical exact or segment-prefix paths, explicit methods/request kinds,
and an explicit IdP-to-frozen-target return edge. Appraise freezes the canonical policy hash and environment scope
version into the Discovery revision and rejects a changed Environment before start, confirmation, capture, or Scout
admission. IdP origins are not Scout network authority: they exist only in the headed browser policy. The abstract transit policy defines allowed redirect edges and effective methods.
Before a live sign-in attempt, inspect the current login document's public asset URLs and bind each required
stylesheet or script by its exact origin, path, method, and `SUBRESOURCE` kind. IdP asset version changes require an
Environment policy update and a new frozen Discovery revision; an older revision does not inherit the new policy.
An unstyled login page can indicate an asset-path mismatch, but the actual document reference and request outcome
must be checked before changing the allowlist. Keep credential and authorization-code URLs out of diagnostics.
Native browser startup retains the Playwright `launchServer` probe so headed and headless launches keep the supported
binary and argument selection. Admission has a 45-second deadline: the probe launch explicitly allows 30 seconds,
graceful probe close allows 5 seconds, and supported probe kill plus observation of its original child exit allows
5 seconds. A close failure still rejects admission even when kill subsequently proves cleanup. Probe handles, profile
creation and owned-spawn results belong to a startup flight installed before its first await. Abort or deadline
permanently fences publication; late results are acquired by that same flight and cleaned through the original handles.
Pending or unproved cleanup remains `UNKNOWN` beyond the caller deadline, with late handlers retained. Fixed failure
category, phase and elapsed time are separate from cleanup observation; raw abort reasons and native launch details
are not diagnostics. No numeric PID reconstruction supplies probe-cleanup authority.
Immediately before the initial navigation, Appraise reloads the mutable frozen authority and checks that its exact
original ownership row is still `LAUNCHING` with matching process, generation, session and Journey scope. A pause or
unknown ownership observed during a pending launch therefore rejects the late browser before navigation. Existing
post-navigation checks and conditional `LIVE` publication still apply. This is a fresh pre-navigation gate, not an
atomic guarantee against every concurrent authority change. Original runtime cleanup cannot certify a changed
ownership lineage as `STOP_OBSERVED`; unresolved foreign cleanup remains `UNKNOWN`.
The native Chromium adapter uses an owned process and temporary profile with a private CDP pipe. It binds the exact
paused seed target and installs recursive target admission and request interception before resume. Each request and
redirect follow-up passes the same canonical policy before network contact; response-stage pauses let the service
check redirect authorization and authority freshness before Chromium proceeds. Native requests retain their methods,
bodies and cookies without application-level replay or response-body retrieval. CDP can transiently expose request
headers, cookies and POST fields to the trusted Appraise process during protocol decoding. The runtime synchronously
projects required metadata before asynchronous work, without reading credential fields or copying them into service
objects, logs, receipts or persistence. This is not browser-process-only secrecy; raw protocol tracing and process
inspection are outside the qualified no-retention boundary. Redirect continuations are matched by their exact Fetch
predecessor and scoped target, session, frame, network request ID, URL and method. Independent network requests may
proceed through canonical policy while redirects are pending, including requests for the same URL. Redirect release
requires a stable network request ID; missing predecessor identity on that network request remains terminal. A request
missing both predecessor and network IDs while a redirect is pending in the same target, session and frame fails closed
as ambiguous.
Playwright's context and authentication-state APIs supply browser isolation and normal interactive authentication;
Appraise does not export or reuse `storageState`. The Appraise service supplies frozen authorization, one-shot return,
receipt admission, and lifecycle authority. The custom CDP layer is retained for the narrower proven gap: the current
Playwright fetch/fulfill route does not govern every redirect follow-up, and no qualified high-level replacement
provides recursive paused-target admission before execution. HTTP 304 cache validation has no redirect successor and
must not enter redirect-lineage tracking; actual redirects still require Location and a governed next hop. The test
fixtures, fault-injection controls, and fixed-shape operator projection qualify these boundaries but grant no product
authority. A smaller Playwright-managed launch with a browser-level CDP session remains an unqualified future option,
not a current containment substitute.
Frame identity and committed source URLs do not grant main-frame return authority.
The adapter denies popups and unsupported targets, disables service-worker registration, and denies downloads.
A deny-only WebSocket class is installed before document execution in every admitted target. It retains no native
socket constructor, freezes its prototype and global binding, reports only a fixed attempt signal, and throws.
WebSocketStream is denied when present. Native WebSocket events indicate an invariant breach and cause closure;
post-event revocation and URL blocking alone are not a pre-contact control. Original response headers and bodies
continue natively, without CSP rewriting.
Worker script requests must pass the canonical policy. An explicitly authorized script may be downloaded before its
worker target exists; unsupported worker targets are rejected while paused, before execution or downstream effects.
Registration suppression is defense in depth. Appraise does not collect script bodies. A child with unknown or opaque
source origin cannot begin IdP transit. A child first committed to the frozen target can use its browser-reported
security origin for the selected transit rules. Some iframe-first sign-in widgets therefore fail closed.
Transport loss or invalid protocol/target identity fences the runtime. Owned shutdown first rejects pending commands,
clears their timers and buffered protocol data, and suppresses subsequent sends and events while retaining the private
pipes. It initiates immediate SIGKILL of the original live owned process group before notifying loss observers;
observer exceptions and reentrant closure cannot prevent that stop or create another close flight. Only after both
the child exit and the full group disappearance are observed does cleanup remove the profile and dispose the pipes.
Detaching first can release a worker's debugger pause, so logical closure is distinct from physical pipe disposal.
If signaling, exit or group observation fails, close rejects and caches that result, retains the original handles,
pipes and profile, and leaves cleanup unknown. A child that already exited grants no new numeric-PID signaling
authority; unresolved descendants remain unknown. External physical pipe loss cannot be undone and initiates the same
immediate owned stop. Unsupported
platforms fail closed. Synthetic qualification of these controls does not establish live authentication or
human-authenticated restart. The retained Playwright qualification backend still rejects every HTTP 3xx because its
routing callback does not intercept redirect follow-ups; its limitation and counterexample remain explicit evidence.
Authenticated confirmation and receipt capture require the declared return to the selected target origin and exact
selected route after that return has committed in the main frame. After an approved provider success page, a human
must explicitly authorize one exact return through the local panel. Appraise then arms a 15-second one-shot grant and
immediately navigates the same owned browser page to the frozen, server-derived target. The Server Action accepts only
the scoped session identity and returns a fixed success outcome with the existing sanitized session projection after
the exact main-frame `GET` commit; it accepts no URL, credential, MFA, cookie, or browser data and returns no
authorization or callback URL. Arming requires the committed provider origin to match the selected flow's exact `GET`
return rule. During authenticated transit, the public session projection withholds the current URL and provider
origins; after a committed return it exposes only the frozen target route and origin. Internal routing still uses
the selected flow policy.
A failed navigation, route operation, expiry, or late/mismatched commit
revokes the session. The human separately confirms access to the returned protected page before receipt capture.
For authenticated discovery, the sealed receipt persists bounded `humanReturn` provenance only: its fixed mechanism,
one-shot authorization ID, frozen target URL hash, fixed `GET` method, and commit time. It also retains its
Environment scope version, flow ID, policy hash, and return outcome; it never persists IdP URL, query, response, or
page content.

The Discovery browser receipt is evidence of scoped observation, not a reusable login grant. Managed RuntimeCapsule
TestRuns create a fresh headless browser context; Discovery cookies and storage state are neither recorded in the
receipt nor transferred to that context. A managed run against a protected route therefore needs its own authorized
authentication path. A protected Discovery return alone must not be reported as authenticated managed execution.

Only an immutable `APPRAISE_DISCOVERY_BROWSER_V1` artifact can back a Scout observation. The specialized Scout
submission transaction resolves every descriptor and verifies its exact hash, issuer, Journey, target, cycle,
discovery revision, work item, snapshot, route, environment, access outcome and Appraise-derived observation fact
before persistence. Host-browser notes and screenshots remain supplemental and cannot satisfy this boundary.

Independent Test Runs remain available for authoring feedback, execution diagnostics, and debugging. They have
`intent=INDEPENDENT`, carry no Journey execution binding, and cannot supply Journey evidence, triage, decisions, or
closure. Journey-created Test Runs have `intent=QUALITY_JOURNEY` and require their exact
`QualityJourneyExecutionTestRun` binding.

## Internal Triager composition

[M10 internal Triager](quality-journey-internal-triage.md) composes the versioned specialized assignment with an
attempt-scoped worker MCP. Shared readiness and canonical report acceptance enforce the exact sealed input and
Appraise-issued report identity across both scoped MCP and direct ingress. Human lifecycle controls remain unchanged.

## Results, corrections, and terminal review

After an execution cycle is terminal, Appraise prepares a Triager assignment from its sealed Journey TestRun and
evidence receipts. The Triager reads only that frozen assignment and the permitted sealed artifacts, then submits a
complete revisioned Test Report Analysis through the specialized operation. Each material failed or unverified run
requires one finding linked to the exact TestRun, scenario revision, and evidence receipt; requirement coverage must
account for every accepted requirement. A generic work completion or agent final message cannot publish a report.

The manual Journey and saved Journey chat review the active report and current state hash. A full-report revision records feedback and
issues a successor Triager assignment with the preceding report attached. Approval of a bounded automation
correction records the reviewed report and creates a successor remediation cycle; the Automator can prepare only the
approved scenario revisions. A selective rerun needs a proposal naming the complete predecessor receipt set and a
local UI approval. The local chat and manual controls request execution consent for each rerun, including read-only capsules. The reservation binds
the predecessor cycle, frozen capsules, and environment. When a response is interrupted, the existing proposal and
successor identify the original run. Review its status and reconcile it before taking another execution action.
Reconcile and seal the successor's actual runtime evidence before the next triage review.

Terminal closure is a local UI decision over the exact current report revision, hash, and Journey state. Appraise
rechecks the published and approved Analysis revision, report source and evidence lineage, active work, execution,
blockers, and required questions in the closure transaction. Ordinary closure requires no unresolved report items.
Risk acceptance requires a rationale and an exact set of every unresolved finding, coverage limitation, and residual
risk ID; the sealed closure receipt retains their artifact provenance. Exact replay is read-only, while a changed or
stale decision is rejected. The UI records local user possession as `USER`; it does not establish natural-person
identity or an independent reviewer.

In a saved Journey chat, **Approve pending scenarios** uses the displayed portfolio revision, review hash, Journey
state hash, and complete pending scenario set. Appraise records the decision and chat turn in the same transaction.
The manual controls on the same card retain individual scenario decisions and review comments. Target inspection
opens the scoped Discovery control for the current Journey, including any protected sign-in or exact return.

The removed Quality Plan and Assessment routes, operations, resources, and aliases are unavailable. Requests receive
ordinary not-found behavior; there are no redirects, compatibility projections, imports, or data-preservation paths.
Development databases that contain the unreleased removed schema must be reset.

The opt-in `EXTERNAL_V1` admission contract is an Appraise operation boundary, not an assertion about an external
host. It uses a route-derived `PROJECT_CREDENTIAL_ONLY` principal plus a caller-held assignment secret and applies to
the eligible Requirement Analyzer, Scout, Resource Explorer, Test Scenario Designer, Automator, and Triager
assignments. Claim and admission bind the exact Journey, target, role, immutable input hash, authorization, ownership
generation, lease, and principal; admission records `hostIsolation: NOT_ATTESTED`. Each role still enters through its
own canonical validator and artifact service—there is no generic artifact-mutation endpoint. A specialized submission
atomically stores its accepted artifact/graph advancement and a principal-and-assignment-scoped durable outcome. An
authenticated exact replay returns that outcome after expiry, revocation, or a lost acknowledgement; a changed payload
or binding is rejected without a new effect. New effects recheck current graph eligibility, authorization, lease,
generation, target, Journey, principal, and coordinator session in the same transaction. Managed Factory claims
remain the default; all publication, review, decision, and closure gates are unchanged.

`quality_journey_external_work_outcome_get_v1` is the bounded recovery read for an uncertain external submission.
It accepts the same authenticated immutable assignment binding plus the role-specific operation and idempotency key,
and cannot mutate state. Rejected attempts currently return the bounded coordinator error envelope and are not persisted
as accepted artifacts or outcome receipts; this is diagnostic context only, not a semantic-quality determination.

During Analysis, the assignment's `JOURNEY_REVISION` descriptor identifies the immutable authoritative requirement.
Resolve it as library entry `REQUIREMENT_REVISION:<assignment.artifactId>`: its `artifactId` must equal the assignment
artifact ID and its `sourceContentHash` must equal the assignment content hash. The library `revisionId` is a display
ordinal, not the assignment's database revision ID. The Analyzer then submits only through the specialized Analysis
ingress. Accepted submission, publication for review, and approval recorded in Appraise are separate durable facts.
Required questions pause external progress: answers and corrections are
append-only Appraise records, and neither the plugin nor a connected coordinator may answer on the user's behalf.
After an answer, revision request, approval, lost reply, or stopped Codex task, the coordinator rereads the Journey,
Analysis, and pending-event state before it claims or continues work. `quality_journey_resume` reconstructs Appraise
work state; it does not prove that an external Codex process is alive or resumed.

## Historical desktop handoffs

Existing handoff records remain available for historical inspection. Desktop issuance, launch, takeover, and
redemption are retired from the operator workflow. New public Journeys are app-managed. Use the Journey page
to pause and migrate an eligible unowned legacy Journey. Local provider setup and required human gates are documented in the [operator guide](quality-journey-operator-guide.md).

## Operational pause and owned cleanup

See [Quality Journey pause and recovery](quality-journey-recovery.md) for operational admission fences, durable lost-reply recovery, deferred terminal publication, and observed owned-process cleanup. Cancellation requests alone are nonterminal; external Codex activity remains outside Appraise process ownership.

## Owned local process supervision (M05)

[Journey process supervision](quality-journey-process-supervision.md) implements private owned transport, canonical write fencing and fixture-only composition. Production dispatch remains blocked. Transport shutdown, process exit and provider completion cannot release uncertain ownership or accept lifecycle artifacts.

## Internal Analysis fixture delivery (M06)

[Internal Analysis delivery](quality-journey-analysis-delivery.md) connects disposable managed assignments to canonical Analysis acceptance and existing human forms. Follow-up dispatch remains blocked on authoritative physical reconciliation of the consumed predecessor. Observation keys and durable wakes grant no execution or human-decision authority.

## Synthetic physical-outcome custody

The internal [source-custody contract](quality-journey-source-custody.md) covers original synthetic NONSTART evidence, canonical first-write exclusion, conservative resource retirement and exact committed replay. Source-local inspection is insufficient for a fresh release; canonical validation and complete source verification share the same actual transaction. No source receipt replaces Analysis acceptance, review, approval or another Appraise-owned lifecycle gate. Native/provider/MCP TERMINAL authority and real-provider qualification remain unavailable through this synthetic path.

## Internal pause and restart (M11)

[M11 recovery](quality-journey-recovery.md) fences canonical worker authority before stopping original owned local turns. Accepted artifacts remain independently recoverable, and unproved provider effects remain UNKNOWN. Human waits create no model turns; resume and deferred terminal publication retain their canonical transactions and human gates.
