---
name: appraise-lifecycle-flow
description: Navigate Quality Journey approvals, recovery, evidence review and closure when developing AppraiseJS.
---

# Appraise Lifecycle Flow

Read `docs/agent-lifecycle-flow.md` and `docs/coordinator-api-mcp.md` for the current product contract. For operator
work use the packaged `appraise-quality-journey` plugin and `docs/quality-journey-operator-guide.md`. Repository
engineering receipts cannot authorize Journey transitions.

1. Before connected work, verify the registered target and observed tools with `project_diagnostic`. Stop on a
   blocking check. Never silently fall back to CLI or write lifecycle artifacts or SQLite directly.
2. On reconnect read `quality_journey_get`, the current stage and pending events. Stop on cancellation, pause,
   blocking feedback or pending human review. Reconcile lost replies before repeating a mutation.
   `quality_journey_resume` reconstructs state without granting ownership, renewing leases or relaunching work.
3. Respect the active revision, selected target, exact human approvals and execution consent recorded in Appraise.
   Route feedback to the affected stage. Never claim approval from an agent message or start work on a stale revision.
4. Inspect `quality_journey_execution_get` and reconcile uncertain execution before reporting outcomes. Distinguish
   independent runs from Journey evidence. Review sealed evidence and triage, and obtain fresh consent for reruns.
5. Report the authoritative decision or closure, evidence source, returned links, limitations and unresolved issues.
   A passing run alone cannot close a Journey. Never transfer ownership without explicit approval through Appraise.
