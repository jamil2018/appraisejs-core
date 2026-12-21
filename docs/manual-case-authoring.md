# Manual authoring in a local installation

Case creation in one suite, case edits and versioned edits to modules, suites and their case membership,
locator groups and individual locators can use a transaction-local proof. Manual deletion has a separate
transaction-local check described below. Publishing drafts, imports,
automation, execution and Journey operations receive no authority from it. No domain is certified by this path.

## Registration and scope

Migration 20261220090000 captures local project identities on upgrade only when all five domains are UNKNOWN,
the domain counters agree with fresh inserts, resource guards have no prior edits and there is no conflicting or unscoped
protected history. This snapshot only makes a project a candidate. Missing roots or guards, incomplete
associations and unrecognized digests still fail the per-write check. Projects that predate the fresh-insert
guards must use normal verified coverage. New local projects record their identity during registration.
Re-registering never recreates a missing record. A Journey, collaboration binding or resource ownership
insert revokes the project's eligibility and associated batch counts. Removing those records cannot restore it.
Project deletion cascades to both tables. Retained resource guards still prohibit project identity reuse.

## Save boundary

1. The manual writer snapshots the form, verifies project ownership and exact ready step definitions, and
   validates relationships. The edit path checks the original timestamp, retained links and child records.
2. The owning service computes the complete affected set. Versioned edits check the saved timestamp and bind the final update to it. When existing-resource coverage is
   UNKNOWN, it acquires SQLite's write position through the origin row and confirms its canonical identity.
   The read-only editor preview grants no authority. Saving repeats the check in the owning transaction.
3. The schema fingerprint covers SQLite tables, indexes, constraints and triggers. The applied migration
   ledger must match the bundled migration inventory. Review new schema objects and retained sources before
   updating the fingerprint. Schema drift stops this path.
4. A Journey or collaboration binding in the edited project prevents this proof. An unrelated owner row
   or independent run in another project does not block the edit. Retained child records and ambiguous
   evidence, including claims, imports, publications or reconciliation records, still block it across the
   installation. Managed worker slots must be idle. Only completed or cancelled independent runs are
   allowed within the edited project.
5. Every local root must match a live fresh-insert guard and the domain epochs must reconcile with insert
   and mutation counts. A single domain advance can touch several guards. ManualAuthoringBatchOffset records the extra guard advances per project and kind in the same transaction. The upper bound is 4,096 live and deleted identities combined. Cross-project joins, unresolved foreign keys, archived or
   managed roots, unverified locators, missing or stale edit versions and pending work cause refusal.
6. Normal domain and resource compare-and-swap checks still run. Case creation reserves the new ID and
   advances one suite guard. Editing advances the case guard. A versioned case editor compares its original suite set with the current
   membership and guards every added or removed suite. Creation and moves invalidate stale suite editors. The same transaction
   writes the identifier and all children or rolls everything back. UNKNOWN remains UNKNOWN.

## Manual deletion

Only the project-scoped UI actions for modules, suites, cases, locator groups and locators request
this check, including an explicit **Delete** decision on a saved Chat case review. Chat verifies the
project, message, review hash, pending state, age under 15 minutes and exact case versions before
using this proof. The default service path and reviewed automated deletions still require normal coverage.
The caller computes the complete affected set, including cascade targets and surviving cases, inside
the write transaction. Existing dependency and history restrictions apply. A saved draft protects its
suite. Locator references in authored steps, template defaults and draft content can also prevent deletion.

For an eligible local project with UNKNOWN coverage, the writer checks the selection against live
roots before it changes the guards. It records deletion time and advances each affected guard once,
retaining the original identity and digest. The domain counters include deleted guards and account
for same-domain batches. After the physical delete, the transaction checks the full inventory again.
Every live root must still have one live guard. Each deleted guard must have a valid timestamp and
positive epoch, and its identity must be absent from the corresponding table across all projects.
Any mismatch rolls back the writes. A later edit repeats these checks. Removal cannot free an
identity for reuse or promote coverage to COMPLETE.

The proof assumes the local database and installed application are controlled by the operator. It does not
authenticate a database supplied by an adversary. No existing first-publication receipt, installer trust
decision, or Journey evidence is synthesized by this path.

See [Creating tests](product/creating-tests.md) for the user workflow.
# Manual tag rename scope

The explicit Modify Tag form may rename an active filter tag linked to authored cases and suites under UNKNOWN coverage only with its exact saved edit version and unchanged tag expression. The manual proof checks app-created local provenance, the complete linked case/suite set, retained guards and protected history in the owning transaction. Completed independent run-tag associations remain by ID; deletion of a tag linked to any run remains blocked. Imported, managed and Journey-owned state keeps the ordinary refusal.
