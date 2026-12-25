# Internal engineering records

Use [AppraiseJS documentation](../../docs/README.md) for product behavior, setup and contributor instructions.
These tracked files explain implementation and qualification work. They are visible to repository readers.
A fixture result applies only to its recorded build and scope.

## Journey implementation

- [Session ownership](../../docs/quality-journey-host-sessions.md) → [provider intents](journey/quality-journey-provider-intents.md)
  → [assignment custody](journey/quality-journey-assignment-custody.md) → [process supervision](journey/quality-journey-process-supervision.md).
- **M06** — [Analysis and follow-up](journey/quality-journey-analysis-delivery.md),
  [source assembly](journey/m06-native-source.md), [synthetic outcome custody](journey/quality-journey-source-custody.md)
  and [execution fixtures](journey/m06-execution.md). The [completion record](../codex-app-server-journeys/m06-evidence/repository-completion-2026-10-23.json)
  leaves physical and provider qualification open.
- [Discovery](journey/quality-journey-internal-discovery.md) → [scenario design and automation](journey/quality-journey-internal-scenario-automation.md)
  → [triage](journey/quality-journey-internal-triage.md). Check the [operator guide](../../docs/quality-journey-operator-guide.md)
  for current approval controls.

## Design and qualification

- [Chat and Journey design](design/chat-first/README.md) includes the simulated checkout, provider proof and open acceptance work.
  [Design reviews](reviews/) and [harness observations](harness/) describe historical builds.
- [Native qualification](journey/quality-journey-native-qualification.md) and the [app-server register](../codex-app-server-journeys/todo.md)
  record scoped checks. Keep executable inputs and receipts in their original task directories.
- [Architecture decisions](../../docs/decisions/) explain retained contracts.
  [Earlier planning findings](planning.md) summarize regression risks and deferred ideas.
  The [provider runtime checklist](../agent-runtime/todo.md) and [knowledge plan](../journey-design-and-product-knowledge.md)
  include work beyond the verified release surface.

## Reading older evidence

The [retired desktop register](qualification/desktop/stock-codex/TASK_REGISTER.md) preserves GC2 and the unresolved
GC3 decision. Treat its instructions as historical. Original manifest paths under
`codex/development plan/appraise-0.5/product direction/managed-quality-journey-coordinator/` now map to
[the desktop evidence tree](qualification/desktop/stock-codex/). Keep hashes and recorded paths as issued.
The P0.R2f reproduction script, the M05 to M13 native Codex code and their test harnesses were removed on
2026-12-25. Read them in Git history at commit `5681b6d1`.
The frozen patch 11 README references an unavailable correction plan. Use the M06 source record above for assembly requirements.
