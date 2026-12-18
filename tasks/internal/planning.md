# Earlier planning findings

The 0.5 migration and Plan Builder proposals described an earlier lifecycle. Use the
[Step Definition contract](../../docs/operation-catalog-contract.md) and [Journey contracts](../../docs/quality-journey-contracts.md)
for implementation decisions. The following findings explain why several boundaries matter.

- **Intent and project scope.** Earlier brief classification lost explicit requirements. Check the target project,
  requested outcomes and approved revision after a correction. A delegated assignment cannot widen that scope.
- **Review and recovery.** The meditation, notes and todo audits exposed retry deadlocks, stale decisions and lost
  attempts. Test a lost reply and an exact retry separately from a changed request. Preserve prior attempts and refuse
  a decision bound to superseded content. See [recovery](../../docs/quality-journey-recovery.md).
- **Execution evidence.** Preflight once resolved a different runtime from the actual launch. Verify the frozen
  handler and selection through execution, match each expected case to its report, and distinguish missing evidence
  from test failure. See [run evidence](../../docs/test-run-runtime.md).
- **Migration limits.** The operation migration established shared handlers. [ADR-0002](../../docs/decisions/0002-unified-step-definition-authority.md)
  replaced separate authoring identities. Local certification alone did not establish external lifecycle rollout.

The old Plan Builder roadmap deferred its provider console and permission, recovery and fork controls.
That proposal grants no implementation approval. For provider work consult the [runtime checklist](../agent-runtime/todo.md).
The [original audit snapshots](https://github.com/jamil2018/appraisejs-core/tree/4aa6f93ba35bc17156b0bd8b4f68953ee6a16f2a/codex/development%20plan/appraise-0.5)
are available for historical investigation.
