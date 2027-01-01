# Native advanced automation review scope

This review extends the same native source preparation and retention path for
Playwright and Selenium WebDriver. It does not introduce an export-time
compiler. AppraiseJS prepares exact direct engine functions before human review;
the in-app run and standard native CLI use those immutable source files and
pinned dependencies. The CI wrapper is outside the executable source tree.

## Catalog and resource contracts

The 127 historical built-in Action identities remain unchanged. The native-only
catalog adds 15 API and browser-network operations and 8 staged-artifact,
visual and accessibility operations. Each ready definition binds the reviewed
closure of both engines, versioned input/output contracts, and admission scope.
The retired legacy dispatcher is never a fallback for native-only Actions.
Named session resources and structured flow nodes are modeled as explicit
scenario contracts rather than duplicated flat Actions.

| Capability | Reviewed independent scope | Not implied by this scope |
| --- | --- | --- |
| API and JSON assertions | Exact selected target, typed case-local response handles, bounded JSON, direct native HTTP requests | Ambient credentials, arbitrary host destinations, unreviewed response-body logging |
| Browser network fixtures | Bounded named mock install, hit verification and explicit removal; exact owned test requests | Arbitrary code interception or external proxy grants |
| API client identities | Explicit named Basic/Bearer resources, selected owned HTTP IPv4 loopback fixture, private per-run grant | Automatic account discovery, ambient credentials, cross-origin credential transfer |
| Browser sessions/typed flow | Declared named isolated sessions, bounded reviewed authentication steps, statically checked resource lifecycle, occurrence-linked evidence | Remote browser/profile attachment, ambient identity state, combined session/API identity grants |
| Downloaded files | Exact owned HTTP loopback target, explicit click activation, existing same-origin read-only native policy, bounded staged bytes and typed JSON/CSV/PDF assertions | Arbitrary filesystem paths, remote downloads, mutation permission |
| Visual assertions | Explicit viewport, 1x DPR, stable captures, immutable reviewed PNG fixture, binary diff and validated metrics | Automatic baseline changes, unrestricted page capture |
| Accessibility | Pinned axe-core WCAG-tagged scoped same-document audit, exact rule counts and explicit assertion | Full accessibility conformance or cross-document iframe audit |
| Scenario architecture | Typed transformations, definite assignment, bounded branches/repetition/parameter rows, setup/teardown and occurrence custody | Unbounded evaluation, arbitrary runtime code, inferred resource writes |

The file-download policy requires both explicit activation approval and a
selected owned loopback origin. Approval to click a download does **not**
grant any upstream mutation. The sealed native package activates the same-origin
read-only guard before browser creation; changed-file assertions and denied
upstream writes remain distinct evidence. A local path is never substituted for
a fixture. A visual baseline or test input registered by the author is retained
with its exact digest and bytes.

## Credential-bound CI packages

A successful private local run does not itself grant CI credentials. For
protected source the engineer separately reviews the value-free secret-reference
mapping and the exact target. The resulting package includes the immutable
native tree plus a separately generated manual workflow and the mapping
manifest. The owner configures the named repository secrets and arranges the
exact authorized fixture on the runner. No secret values are fetched, stored,
embedded, or automatically uploaded; references appear only in the native
execution step's environment, not checkout, install, or upload. The workflow
checks source bytes, the approved fixture URL, and explicit data-changing
dispatch. Real GitHub secret creation and workflow dispatch are not part of the
qualification fixture.

## Qualification boundaries

Ready definitions do not imply managed Journey admission. Independently
reviewed native-only Actions are not offered to a managed Journey search and
are refused before managed execution. Named identity resource combinations and
other unsupported scopes must be rejected before source preparation or launch,
not silently dropped, emulated, or reported as passed.

Final qualification must run on the exact combined review after the stock
release gates are satisfied. It includes actual scenario authoring and review,
ordinary native Create Run, persistent report evidence, exact standard CLI/CI
copy, correct and changed owned fixtures, and explicit denial counterexamples.
Separate worker test results are useful regression evidence, not final combined
qualification. This review does not merge or publish the release.
