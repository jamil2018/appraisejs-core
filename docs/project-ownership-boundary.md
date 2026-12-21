# Project Ownership Boundary

Each saved conversation belongs to one target project. Its messages and attachments are available through that
project's conversation routes. Attachments store verified record identifiers and display-title snapshots.
An exact chat rename rechecks case ownership, current title, and the shared-resource guard before committing the
case and turn together. Provider-read attempts belong to the original message and conversation through a composite
foreign key. Each saved message can start one provider-read attempt and retains that attempt's engine. For native
Codex, Appraise keeps the account credential and scoped records in the local app. The subprocess receives a
per-attempt broker capability and the fixed tool acknowledgement. Project deletion requires explicit acknowledgement
for outstanding, uncertain attempts. The exact deletion transaction removes settled attempt history before its
messages and conversations.

AppraiseJS treats a `TargetProject` as the mandatory isolation boundary for authored data, managed lifecycle state,
execution, reports, metrics, reviews, integrations, and evidence. System configuration and built-in contract schemas
remain global. Ready Step Definitions form a shared library visible to every project. Compositions are immutable
test-case templates remain project-owned and may reference entries from that shared library.

## Active project resolution

Canonical application URLs keep their existing path and use `?project=<targetProjectId>`. An explicit URL project
takes precedence over the `appraise-active-project` cookie. An invalid explicit ID produces a scoped 404 and is never
replaced with the cookie project. Shared navigation never propagates an ID unless it matches a registered project;
when the browser retains a deleted URL or cookie ID, the global selector clears the cookie, removes the stale query
parameter, and returns project-sensitive pages to project onboarding. Without an explicit ID, a valid cookie may
supply the active project. Missing or invalid cookie scope routes project-sensitive pages to project onboarding. Requests for the dashboard or a
project-scoped collection/detail page that have neither URL nor cookie scope are rewritten before page data loads to
a required project-selection dialog. The browser keeps the requested URL, and selecting a project returns to the
same path and query with `project=<targetProjectId>` added, preventing missing-scope errors from becoming route-level
500 responses.

The project-management page presents registered projects in a searchable table. A target is either `LOCAL_WORKSPACE`,
registered by canonical local path, or `REMOTE_BLACK_BOX`, registered by a normalized credential-free HTTP(S) origin.
Remote registration creates the initial default Environment and never fabricates workspace metadata, Git state,
markers, or launch capability. Local registration retains those workspace-only capabilities. Both kinds use a unique
`canonicalIdentity`; `canonicalPath` is optional and never substitutes for a remote origin.
The local continuity marker at `.appraisejs/project.json` records the hub fingerprint and target identity. A
registration may refresh a marker only when its schema, hub fingerprint, target ID, and target fingerprint match.
If an existing marker is foreign, malformed, or reached through a symbolic link, registration remains successful
and reports the marker write as skipped without changing the existing file.
Marker publication stages and syncs a complete file in the same directory. A first write uses no-clobber publication;
same-owner refresh replaces the marker atomically after rechecking ownership and file identity. Markers with multiple
hard links are refused. These checks do not make the target workspace safe against an external process that replaces
the marker directory or marker in the interval between the final check and filesystem publication.
For web registration, choose **Local app** or **Remote app**. AppraiseJS creates and initializes the local project workspace automatically. An optional **Local app URL** creates a
named, credential-free environment for that project using the same loopback origin reservation as the environment
form. Registration selects the new project and resumes onboarding on the requested page. Removing a project is
an explicit, name-confirmed destructive operation that transactionally deletes all project-owned authored,
lifecycle, runtime, reporting, metric, evidence, export, and supporting records before deleting the project identity.
Agent registration remains compatible with derived display names when callers omit one.

For server-action mutations through the [active-project resolver](../src/lib/active-project.ts), the project
from a supported request URL takes precedence. Without URL scope, an explicit caller project ID supplies the
requested project, then the active-project cookie is the fallback. A supplied caller ID must match the resolved
project. Project-sensitive services receive the resolved context and reject foreign IDs before reading or mutating
related records.

All project-owned application reads and writes are project-scoped. Modules, suites, cases, runs, reports,
environments, tags, locators, locator groups, case templates, metrics, and dashboard aggregates are
queried through the active project. Creation and update services validate that every project-owned related record
belongs to the same project before connecting it. Ready Step Definitions are deliberately global;
their CRUD actions do not require a selected project, and project-owned cases and blocks may reference them. A missing
active project remains a validation error for creation of any project-owned entity.
Project-owned display names, including environment names, are unique only within their target project; identical names
in different projects must not collide during validation resource publication.
Test-run artifact routes apply the same boundary to logs, downloads, traces, and runtime diagnostics, returning an
opaque not-found response when the active or explicitly trusted project scope does not own the run.

Plan collection and review routes resolve the active project before querying projections. Plan lists, statistics,
slug resolution, canonical detail access, and every UI review, validation, baseline, layout, and completion mutation
are restricted to plans whose recorded `targetProjectId` matches that scope. Switching projects returns the plans
collection rather than carrying a foreign plan detail route into the new scope.

Agent and coordinator operations use the plan-bound `targetProjectId` as their trusted scope. Validation context reads
filter project-owned resources at the Prisma query boundary, not after loading global data. Shared Step Definitions are
returned alongside that scoped context. Suggested-resource proposals and canonical validation publication persist
`targetProjectId` on every project root they create, may reuse any ready shared Step Definition, and reject an existing
foreign project-owned record rather than reassigning it. Ownership metadata remains provenance; it is not a substitute
for a project-owned entity's own project foreign key.

Locator proposal, context, check, preview, and compile responses share one binding shape. Each locator and locator
group exposes its persistent `id`, copyable `astRef`, contract `version`, `targetProjectId`, and module/group ancestry.
Canonical projection reuses a compatible binding with that ancestry unchanged; it never reparents a proposed locator
group beneath the validation AST's generated module. Foreign bindings and same-project structural mismatches fail
before publication instead of falling back across project boundaries.
Resource proposals also reuse compatible same-project modules, locators, and environments when a later proposal uses a
different local key for the same canonical name and ancestry. Ambiguous names or incompatible routes, selectors, URLs,
or ownership return a bounded conflict instead of leaking a database uniqueness failure.

## Ownership classes

| Class               | Records                                                                              | Enforcement                                                     |
| ------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Shared library      | Ready Step Definitions                                                               | intentionally global                                            |
| System              | built-in schemas, provider adapter registrations, system settings                    | intentionally global                                            |
| Project roots       | modules, cases, suites, locator groups, locators, environments, tags, case templates | direct `targetProjectId`                                        |
| Project descendants | steps, parameters, flow blocks, reviews, tickets, joins, conflicts                   | parent ownership plus relationship validation                   |
| Publication         | plans, validation proposals and publications, export jobs and receipts               | direct target and immutable plan/publication provenance         |
| Runtime             | capsules, TestRuns, attempts, logs, reports, traces, screenshots, metrics            | direct target on roots and transitive immutable runtime binding |

The unreleased capsule-only cutover intentionally clears authored, lifecycle, execution, evidence, credential, and
projection data before rebuilding mandatory ownership constraints. No synthetic legacy project or nullable ownership
fallback survives. Canonical built-in Step Definitions are reseeded through the source-owned readiness workflow after
the reset; all new project-owned roots require an exact `targetProjectId`.
