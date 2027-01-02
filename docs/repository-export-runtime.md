# Repository Export Runtime

## Standalone Playwright compatibility

The portable compiler can read the frozen Cucumber catalog from `2dd91e762` for navigation, visibility,
ordered text, fill, click and element-state waits. It reconstructs the catalog with its original source digest
and checks the complete catalog fingerprint. This includes dependencies outside the emitted steps.
Unrecognized handlers, mixed catalogs, changed resource hashes and changed saved steps block export.
The original approvals, manifests and runtime data stay intact. Managed runs and native exports require
current handlers. Repository publication reports analysis drafts and superseded preparations of the same
scenario revision as exclusions. The full project export retains its existing completeness checks.

## Runtime collection checks

Repository publication always generates the Playwright package. The approved scenario’s behavioral intent
selects fixed expectations or a live same-origin reference path. An unsupported live choice blocks publication.
Older approvals keep fixed values unless the last verified publication recorded a live check for that exact
scenario revision and test case. The portable compiler recognizes complete
read-only Journey patterns for linked article headings and title search, after validating the original plan.
It derives the target container, heading level and link prefix from the selectors. The reference must contain
matching linked headings under `main`. Pagination uses `Page N of M` and `?page=N` (up to 20 pages,
200 cards per page and 500 distinct links). The manifest keeps the original approved step IDs alongside
the generated runtime step IDs. Reports use the generated steps. A shared upstream omission or a change
between reads cannot be distinguished from the two public views alone.

## Automation repositories

The [GitHub authorization Worker](../workers/github-auth/README.md) owns the shared app secret.
The local callback checks the browser cookie and consumes project-scoped state once. The local server
exchanges a short-lived ticket using PKCE and verifies installation membership directly with GitHub.
Only the local application talks to repository APIs.

The [product guide](product/collaboration.md#save-automation-in-a-repository) describes the active GitHub and
local Git flow. Server actions scope the request to the selected project. The service in
`src/services/automation-repository/` projects stable definition records and the optional Playwright package
in one read transaction. A selected subdirectory contains the whole package except an explicitly requested
root GitHub Actions workflow. Compilation and managed execution still use immutable runtime capsules.

The review fingerprint covers the project, connection revision, branch head, output choices and reviewed changes.
Private receipts in `.appraise/automation-destinations/` track the last published blob IDs per destination.
Only previously published files may be replaced or removed. Disconnect preserves receipts. A missing receipt
requires a fresh output location. GitHub publication creates a tree and commit followed by a non-force branch
update. Local publication uses a private Git index, a clean checkout and a checked branch update.
Neither the generated package nor `appraise/definitions/` is an input to authoring or managed execution.

## Separate proposed Validation AST export

The following design for Validation AST publications remains unimplemented. It has no `RepositoryExportJob`/`RepositoryExportReceipt` service and no coordinator HTTP endpoints. The safety and output rules
below apply to any future implementation of the `automation/appraise/` distribution layout.

Repository collaboration is a separate reviewed exchange under `appraise/collaboration/`; see
[`repository-collaboration.md`](./repository-collaboration.md). It does not make `automation/appraise/` an import
source or managed execution authority.

## Filesystem Safety

Exports are staged completely beside the destination and installed with directory renames. Failed staging or install
leaves the previous successful directory intact. The manifest records every relative path, byte size, and SHA-256
hash. Before replacement, Appraise compares current files with the last manifest. External modifications produce a
bounded conflict list and are never overwritten unless `allowReplaceConflicts: true` is explicitly submitted.

The target project's database identity and canonical path are checked before every run. Destination and file paths
must be contained portable relative paths, symlinked destination parents are rejected, and an export manifest owned
by another target project cannot be reused.

The default destination is `automation/appraise/`. Its deterministic files and `.appraise-export.json` are generated
distribution projections, not canonical authoring state or managed runtime authority.

Exports may include `.appraise-generated.json` to identify the exact reviewed Validation AST publication and reviewed
extension paths. Recipients may consume the distribution layout, but it is never an Appraise authoring or managed
execution input. Replacement and conflict resolution stay within the durable export workflow.
