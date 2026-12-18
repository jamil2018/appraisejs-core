# ADR-0004: Continue Appraise Journeys through stock Codex and an MCP plugin

**Superseded on 2026-10-13 by [ADR-0005](0005-codex-app-server-journeys.md).**
This records the decision of 2026-09-11 for readers investigating older Journeys.

## Context

Early managed-provider experiments left schema fidelity and authentication retries unresolved.
The desktop handoff let Codex handle sign-in while Appraise retained the Journey graph.

## Decision

Appraise prepared a plugin prompt for the user to submit in stock Codex. Authenticated MCP redemption
connected the task. Skills explained the workflow. Appraise validated transitions and retained human
decisions, execution consent and evidence authority.

## Consequences and alternatives

Prefill required user submission. There was no automatic wake or spend guarantee. MCP could enforce its
own operations but could not isolate other host tools or direct database access. A custom build and a
paid managed service were outside this decision.

## Delivery and verification

The [retired register](<../../codex/development plan/appraise-0.5/product direction/managed-quality-journey-coordinator/TASK_REGISTER.md>)
preserves the bounded evidence and unresolved GC3 gate. It cannot qualify the replacement.
For an existing desktop handoff, follow the [migration procedure](../quality-journey-operator-guide.md#migrate-a-legacy-journey).
