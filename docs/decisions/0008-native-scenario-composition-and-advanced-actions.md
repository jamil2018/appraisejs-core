# 0008 — Native scenario composition and advanced Action capabilities

Status: Implementation candidate, not release approval. Build after independently qualified native Action parity.

## Problem

The 127 stock browser Actions cover standard UI interactions. They do not by themselves define API requests and JSON response assertions, reusable isolated sessions, deterministic network mocks, typed data transforms, rich artifact assertions, visual comparisons, or actual automated accessibility scans. The existing `TestCaseFlowBlock` holds presentation membership of ordered flow nodes; it does not implement executable branching, loops or reusable test hooks. Native source preparation currently rejects grouped flows even though existing groups cannot change control flow.

## Decision

Retain a reviewed semantic scenario revision with four explicit concerns:

* **Action:** stable versioned identity, typed inputs/outputs and engine-specific native implementation identity. Existing built-in stock definitions remain immutable. New `native-operation` definitions are source-owned, separately verified in each engine, without a legacy Cucumber handler or fake conformance. Native-only definitions must fail closed at a legacy dispatcher and cannot be user/agent-published under forged source provenance.
* **Flow:** ordered sequence and display groups, distinct executable if/else, bounded repeat/foreach, reviewed setup/teardown and parameter instances. Control flow is authored as a versioned structure; preparation emits normal language constructs and maps stable Action occurrence identities. No generic interpreted graph or runtime compiler. Unselected branches, missing iterations, setup failures, cleanup failures and cancellation are distinct report states, never fabricated passing checks.
* **Data:** typed literal and output references, bounded pure expressions (including numeric/date/text/JSON subset), explicit comparison/missing handling and sensitivity. Never interpolate arbitrary code, leak secrets in returned outputs, or silently coerce missing or incompatible values. Static validation must prove input/output compatibility and runtime checks enforce limits.
* **Resource:** versioned named session/identity, API target, mock scope, reviewed fixture/baseline, retained download. Resource lifetimes are explicit (case or reviewed bounded suite worker), scope and permissions are separate from code review. No ambient external account reuse or arbitrary host path. Credentials are resolved privately at execution, never copied into source or evidence.

Prepare produces ordinary native Playwright Test and WebDriver/Node test source using direct named reusable functions, ordinary JS control constructs and exact types. A content-addressed artifact includes source, stable Action occurrence map, resource reference/approved test bytes, pinned dependency lock and configuration interface. Run, project export and CI copy the same exact files. Standard native CLI must reproduce owned fixture results independently of AppraiseJS. Runtime context values, test input parameters, authorization and evidence custody remain separate, no compile/translate on run/export.

## Qualification slices

1. Existing visual groups preserve order and stable Action/report identities. Reject impossible/ambiguous graph structures; never infer an executable branch from layout membership.
2. Typed Flow and Data: true and false paths, repeat counts, row parameterization, missing/invalid typed inputs, teardown after failure and cancel, exact historical mapping and retained source across export. Real browser in both engines.
3. API: approved target/method/path, bounded JSON payload and response, typed JSON pointer extraction/comparison, explicit mutations/setup+cleanup, changed-target failure; no broad HTTP proxy or unreviewed remote/secret accesses. Network mocks require actual Playwright routing or WebDriver BiDi, scope and cancellation/restore, independently observed requests and responses, deterministic fail/status/JSON scenarios.
4. Authentication and session resources: login to owned fixture with two roles, fresh context/driver per role, explicit session switch and cleanup; bounded suite reuse only within reviewed scope. Do not imply generic authenticated/SSO support from a loopback credential test. Verify cancellation and no auth state crossing case/role/project boundaries.
5. Artifacts: assertions on bounded retained JSON/CSV/PDF contents, not only filenames. Review exact baseline, compare actual screenshots under stable viewport against threshold, preserve redacted metric/diff evidence. Accessibility checks use actual automated scans, not accessible-name heuristics; report rule counts and known limitations, not conformance guarantees. No unreviewed file reads or browser uploads from ambient paths.
6. Combined actual AppraiseJS authoring, review, run, failure/report reopening, exact source and dependency package upgrade, export and standard CI in both engines. Test native project selection; new and historical artifacts stay distinct. Activate new Action definitions only once source-owned contracts and implementations are canonical and both engines physically qualified. Reconcile docs and release scope separately.

## Release boundary

Named feature branches from independently qualified native review; integrate normally onto an advanced review branch. No `appraise-1.0` merge or publication from this decision. Regression failures remain open until actual tests pass; mapped Actions or static generated code alone are insufficient.
