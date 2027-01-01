# ADR-0007: Execute and export one engine-native test artifact

Date: 2027-01-01 (Asia/Dhaka).  
Status: user-selected architectural direction; implementation proposal and bounded qualification spike, not a release cutover.

## Decision

Remove Cucumber as an executable runtime. A project chooses an automation engine when registered: Playwright or Selenium. A Playwright project runs Playwright Test and reusable Playwright functions; a Selenium project runs Selenium WebDriver functions with a native JavaScript test entry point (proposed: Node's built-in test runner). Never translate between engines on run or export. Selenium's runner choice is a proposal, not a claim that WebDriver includes a test runner.

Retain one reviewed, versioned Action identity with its typed input/output contract as in ADR-0002. Each published implementation binds that identity and revision to one particular engine, action source, dependency closure and verification receipt. No human or AI surface offers an implementation for the wrong engine. If a shared semantic action has two implementations, they are distinct validated engine bindings, not interchangeable executable code. Plain-language descriptions and Given/When/Then wording can survive as optional presentation; Gherkin is not the executable format.

Authoring/preparation produces ordinary engine-native source before approval/publication. Persist the actual executable source tree, exact dependency versions, entry point, configuration interface, action revision references, locator and data bindings, stable scenario/step IDs and a content digest. A runnable revision is immutable. Editing an action, scenario, locator or bound input creates a new reviewable revision; pin previously approved source and old dependencies for history. The source reviewed by the engineer is the source that runs.

**Run and Export are consumers of the same artifact.** Managed runs materialize the retained source unchanged, bind frozen environment values through a documented configuration input, and invoke the native runner. Export copies the retained source and dependency/configuration files into a normal project or archive, plus optional CI workflow/README, without regenerating code, changing its language or resolving a different Action revision. Both record and verify the same executable tree digest. Environment values, CI metadata, process supervision and permission grants are execution context, not generated business test logic. Secret values never enter the export. An export uses explicitly supplied target configuration, with any consequential external execution gated by documented operator policy. The managed and external contexts are not presumed to enforce identical policies.

## Existing system at the pinned base

Reviewed `appraise-1.0` at `2bdc144c3356db724c30f6df57dd60041e3145df`.

- `prisma/schema.prisma`, the December 10 migration, target-project service and project dialogs already establish a project framework field, but restrict it to Playwright; null represents historical configuration. Independent run service explicitly requires Playwright. Do not simply enable the Selenium option.
- `src/lib/runtime-capsule/file-generator.ts`, `binding-generator.ts`, `command-argv.ts` and `materializer.ts` project reviewed invocations into Gherkin and Cucumber support files. The capsule currently assembles those files even for the native Journey pilot.
- `src/lib/native-compiler/compiler.ts` already emits Playwright and Selenium sources. `journey-native-plan.ts` enrolls only certain reviewed, single-case, anonymous loopback Chromium Journeys using environment flags. This is useful starting evidence, not general engine support. It is restricted to qualified operations and POSIX managed execution. The old compiler's managed and portable emitters produce different source. Do not simply promote the pilot or skip its qualification requirements.
- `authored-export-plan.ts`, `journey-export-plan.ts` and `src/services/coordinator/playwright-project-export.ts` compile during export, and exclude some custom Actions and unsupported operations. The exported Playwright project runs tests through Playwright Test, launching generated scripts as child processes; it also projects Cucumber-shaped report data. Replace this separate compile-on-export path.
- `src/services/step-definition` already supports reviewed custom native Playwright handlers. Separate engine-neutral contracts from Playwright-specific page types, editor declarations, try runtime, and provider prompts before admitting Selenium bindings.
- Current TestRun/report lifecycle, stable case/step IDs, immutable capsule receipts, explicit Journey approvals, result provenance, retry history, cancellation and evidence custody are valuable. `native-report.ts` currently projects native evidence to the old Cucumber report shape; the compatibility reader can remain without retaining Cucumber execution.

## Proposed execution boundary

```text
project.engine -> engine-specific Action discovery/authoring
                    -> reviewed, published native implementation
scenario revision + exact Action references + frozen bindings
                    -> prepare once -> immutable native artifact + digest
                                                      |             |
                                            managed Run        Export / Git CI
                                          exact bytes + input   exact bytes + input
                                                      |             |
                                            native result adapters
                                                      |
                                  engine-neutral case/step evidence + retained history
```

A native Playwright spec should look like a normal `test(...)` containing `test.step(...)` and importing reusable `async` functions with `Page` and `expect`. Selenium uses WebDriver's API and explicit waits/assertions, with a normal `node:test` entry point. Do not make Playwright a hidden adapter for a Selenium project. Shared engine-neutral IDs and input data are metadata, not a lowest-common-denominator driver abstraction. Generated code must be readable/reviewable; do not serialize code into opaque test bodies interpreted by another compiler.

The managed supervisor, launch preflight, environment credentials, consent boundaries, run/step event capture, report custody and cancellation remain Appraise-owned. The native runner integration must demonstrate equivalent product guarantees on supported engine/platform combinations before a rollout. Unsupported operations or authorization contexts stop early with a specific reason; do not silently use Cucumber or another engine.

## Migration and acceptance gates

1. **Inventory and parity.** Enumerate stock Action/operation definitions, typed inputs/outputs, custom handlers, fixtures, external/export support, credential modes, runtime events and report types. Map each to actual per-engine capability; reuse existing native compiler parity tests and verify exact current behavior. Never count a missing or skipped capability as parity.
2. **Playwright vertical slice first.** Versioned native artifact storage at normal save/prepare, Action source reviewed and imported into a native spec; one provider-free saved scenario, one scripted Journey; run and export exact bytes, reopen report, inspect source and revision; prove fail/retry/cancel and grouped-suite behavior through ordinary app entry points. Keep preparation and run authority separate. A bounded direct-run spike tests only the byte-identity principle.
3. **Complete native Playwright feature parity.** All supported stock Actions, custom Actions, locator/data features, browser selection, native runner events, diagnostics, historical report links, Git exchange and CI parity, with real packaged Starter/Blank qualification on supported platforms. Preserve immutable prior artifacts/evidence, and do not reinterpret an old approved Gherkin revision as approved native code.
4. **Selenium vertical slice and parity.** Engine-specific Action contracts, typed or generated declarations and native trials, native browser/driver installation and explicit supported locator semantics. Register a fresh Selenium project only after ordinary authoring, preparation, execution/report and identical export/CI artifacts pass. No implicit fallback. Do not require another language/toolchain for the first Selenium implementation unless chosen separately.
5. **Cutover.** Migrate legacy/null projects explicitly with reviewable native revisions; pin existing project framework (switching requires separate migration/re-review), preserve historical report readers and source, remove Cucumber runtime imports, hooks, CLI, dependency and generated feature/wrapper paths only after equivalence and actual fresh-install validation. Update product docs, authoring/search/tool descriptions, scaffolds, CI, reports, and runbooks with the same pin. Old reports may retain a Cucumber JSON reader; no old runtime is required to view them.

Acceptance for every supported engine: identical native Action and test source digests before run, inside executed artifact and inside export; test files readable in standard engine toolchain with no Appraise compile step; pass on correct fixture and fail on changed target using same test source; correct stable case/step IDs and observed/expected result; manual and agent-authored flows; no mixed framework, hidden conversion, stale approval, silent unsupported fallback, or extra AI request required to export. Qualification is initially synthetic/owned fixtures with no paid provider accounts.

## Release boundary

This is a substantive replacement of execution and export, not a routine 1.0 fix. Keep it on `codex/engine-native-runtime-migration` from the pinned release tree; do not merge into `appraise-1.0`, publish, overwrite existing test artifacts or claim runtime parity from this ADR/spike. Integration timing and cutover require explicit release direction and verified gates.

## Qualification checkpoint (2027-01-01)

The isolated review branch `codex/engine-native-runtime-review` at `d083d26fa42c81d5e6bf65f5cfac50b1bbe475cd` passed the 79-check [hosted qualification](https://github.com/jamil2018/appraisejs-core/actions/runs/53059495616) without skips. These are not 79 stock-operation parity assertions. The scope includes:

- Actual ordinary Create Run UI, separately using native Playwright and native Selenium, a retained source review before starting, an actual browser, persisted TestRun and native report, and no Cucumber execution capsule.
- Stable Action / step identity, native output parsing, source identity and source-retirement checks, grouped runs and explicit cancellation with observed browser/process closure.
- Real custom Action authoring, engine-specific trial, human review/publication and execution or export; changed source/invalidated approval prevents reuse.
- Actual approved Journey source preparation and direct ZIP export; the downloaded Playwright source passes correct and fails changed owned fixture. This does not prove managed Journey runtime.

The independently verified stock-Action preparation inventory has 121 of 127 eligible Playwright definitions (two structurally partial) and 101 of 127 eligible Selenium definitions. Eligibility is bounded per documented typed input/domain; it is not an assertion that every input or unsupported operation works.

The separate managed runtime qualification branch introduces a native, engine-specific read-only HTTP IPv4 loopback origin/method guard. Independent physical runs [Playwright 30/30](https://github.com/jamil2018/appraisejs-core/actions/runs/53060598642) and [Selenium 31/31](https://github.com/jamil2018/appraisejs-core/actions/runs/53060357696) verify real reads, denied requests before the target receives them, cancellation in managed navigation, and exact portable source without that opt-in managed context. The root managed result adapter requires actual case-bound policy evidence, not merely a helper filename. This does not establish HTTPS, credentials, arbitrary origins, mutation grants, or unrestricted custom handlers. Existing bounded unguarded previews remain clearly separate. A managed run may not fall back to that mode.

Managed Journey execution, full production authorization and platform qualification, per-case staged artifact custody, Git/CI folder exports, scaffold and package sync, and remaining Action/Chat/Journey parity are still release gates. Cucumber production execution has **not** been removed; historical reader compatibility will be preserved. The release branch is not changed.

### Read-only integrated candidate and native source publication

Exact review commit `68865c76a652cca73e22a730655344a69c82bd0f` passed [96/96 integrated checks](https://github.com/jamil2018/appraisejs-core/actions/runs/53064276338), zero skips. This now includes independently executed application Journey workflows for each engine: requirements, direct approval, retained source preparation, consumed UI run permission, actual native browser execution, browser/process closure and native report and Journey evidence. The scope is a verified passive inspection on the exact owned anonymous HTTP loopback origin, with approved resource loading. It is not arbitrary production browser access.

Separate qualified commits:

- Native project folder export [53064455583](https://github.com/jamil2018/appraisejs-core/actions/runs/53064455583) (both engines): actual local project export writes the byte-identical retained executable tree into a content-addressed folder, normal native CLI runs that folder without Appraise compilation, an edited local copy is not overwritten and does not alter the in-app retained source. No automatic Git commit.
- Prelaunch refusal [53063368522](https://github.com/jamil2018/appraisejs-core/actions/runs/53063368522): controlled fault injection after consumed UI permission correctly records infrastructure BLOCKED without a target browser hit or a fabricated report/closure.
- Playwright standalone configured credential [53063100486](https://github.com/jamil2018/appraisejs-core/actions/runs/53063100486) (32/32): runtime-only synthetic credential values omitted from exact executable source, raw report, stdout/stderr and failure files; alternate/debug/reporting overrides, managed mode, and custom/file/media mixtures refused. Not managed credential admission.
- Selenium native file staging and wire transport [53064524224](https://github.com/jamil2018/appraisejs-core/actions/runs/53064524224) (33/33): per-case bounded screenshot/download/stored upload, read-only owned HTTP download fence and actual socket reset/held cancellation. Native staging is not yet Appraise evidence ingestion; Chrome's transient download quarantine is not an OS disk quota. Selenium inventory now 110/127; Playwright eligible 122/127, including the described standalone credential restriction and two partial structured definitions.

These exact worker commits are integrated on a separate review candidate with a new preparation revision. Re-run the combined hosted gate before any release consideration. Remaining production permission, credential and origin/runtime boundary parity, artifact custody, CI orchestration/packaging/Windows and general Action semantics remain explicit blockers.

### Native runtime integration checkpoint — 2027-01-01

This is a review-branch checkpoint, not a release authorization. The stable integrated review `fe1bb14a1a3ef7d59504b5003f881bc9fc308585` passed [23/23 hosted jobs](https://github.com/jamil2018/appraisejs-core/actions/runs/53077876068). Subsequent combined candidates have exposed real gaps: immediate WebDriver title verification can race a form navigation, and superseded asynchronous name validation can leave the source-review submit button disabled. The proposed fixes require a fresh combined run, not merely the older independent passes.

Separate exact browser qualifications completed:

| Scope | Evidence |
| --- | --- |
| Native-only packaged Starter (Playwright) and Blank (Selenium), without the Cucumber dependency or executable, including retained old report and log reopening | [Both installed package lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53077260391) |
| Native CI archive, direct runner and tamper refusal (not live PR registration/dispatch) | [Native CI package](https://github.com/jamil2018/appraisejs-core/actions/runs/53073078006) |
| Ordinary Chat reviewed anonymous HTTPS, stale environment refusal and explicit data-changing consent | [Both Chat lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53078446664) |
| Actual failed Journey → verified failure in Chat → fresh approval → native rerun with same artifact, preserving original evidence | [Both historical rerun lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53078056115) |
| Windows owned browser lifecycle, exact export, passing/failing/grouped runs and cancellation | [Windows managed lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53076200275) |
| Windows standard anonymous reviewed target, rejected stale/unapproved writes, actual approved POST and cancellation | [Windows standard lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53079695833) |
| Hosted macOS managed browser lifecycle using both real engines (not the operator's physical Mac) | [macOS managed lanes](https://github.com/jamil2018/appraisejs-core/actions/runs/53078267151) |
| Playwright synthetic owned HTTP credential and login; independent actual app and engine proof (62 checks and two UI suites) | [Playwright login](https://github.com/jamil2018/appraisejs-core/actions/runs/53077736934) |
| Selenium synthetic owned HTTP credential and login; independent actual app and engine proof (38 checks and two UI suites) | [Selenium login](https://github.com/jamil2018/appraisejs-core/actions/runs/53079140510) |

The selected engine owns the actual saved source, tests, runtime dependency lock and result adapter. The native credential fixture issue and single approved request are separate durable ledgers; the credential reference is resolved privately at runtime. Source review also carries the selected environment version; changing it requires a new review. A portable test may be exported unchanged, but must not pretend to reproduce the private managed broker or permission context.

**Remaining release gates:** exact consolidated native-only build and fresh install without operator preview flags; broader managed Journey HTTPS/origin/credential and permission policies without weakening TLS or browser isolation; general Action and reviewed custom handler parity; Windows managed mutation/credential and browser platform scope; actual CI registration/dispatch and complete migration/rollback rehearsal. Unsupported operations must be explained and fail closed, never silently run a Cucumber capsule or regenerate reviewed source. Old executable packages are not required to reopen retained history. Existing shared catalog source and legacy readers are not evidence that the executable runner is still used by a native artifact.

Do not merge the release branch, publish packages or change existing project engine selections from this checkpoint.

Additional physical Action parity: [Selenium 3/3](https://github.com/jamil2018/appraisejs-core/actions/runs/53080484175) includes real wheel scroll and seven Faker-generated synthetic values passed through ordinary WebDriver input and assertions using identical managed/export source; stock inventory maps 119/127. [Playwright 8/8](https://github.com/jamil2018/appraisejs-core/actions/runs/53080639377) includes exact literal full-URL assertion (canonical HTTP(S), no credentials, query or fragment), with actual correct/failing URLs; inventory maps 123/127. These counts describe mapped operation IDs, not unconditional support of every parameter, managed permission, platform, or operation combination. Deliberately excluded secret logging/password generation and arbitrary local file paths are not claimed as supported.

### Full stock Action coverage review — January 1, 2027

The separate parity review adds direct, independently tested implementations of the entire 127-ID stock Action catalog for both native engines, preserving explicit supported input contracts. File uploads bind human-selected, project-scoped, content-hashed fixture bytes at preparation; downloads save to typed private run artifact destinations rather than arbitrary machine paths. Generated-password values are protected runtime-only, explicit diagnostics expose synthetic generated data but redact unknown/sensitive and opaque values. Structured operations specialize into reviewed named direct native functions, not a runtime dispatcher. The stock catalog identity count does not establish unrestricted argument, browser, session or managed Journey equivalence.

The independently qualified Playwright branch [94a2f8bc](https://github.com/jamil2018/appraisejs-core/commit/94a2f8bc3d28677f609b276144eb8f4e23a404e7) passed [28 direct physical checks](https://github.com/jamil2018/appraisejs-core/actions/runs/53105020853) and has a complete operation-to-case matrix. See the corresponding Selenium matrix and exact hosted qualification on its feature branch. The actual combined app integration preview [571b1bf9](https://github.com/jamil2018/appraisejs-core/commit/571b1bf9fa1d9d355f2d7dec8ce958f2fe574feb) passed [both native app integration scenarios](https://github.com/jamil2018/appraisejs-core/actions/runs/53105873138): bound fixture, review, execution, report diagnostic and exact exported CI package replay. That is preview evidence, not the final integrated gate.

This is a separate review candidate; run all expected prior integration lanes, both full stock physical matrices, dedicated app integration and ordinary Release CI against the exact integrated commit. Do not infer approval to merge to appraise-1.0 or publish. Advanced API/session/flow/file/visual/accessibility features are separate follow-up work, not part of the stock parity claim.
