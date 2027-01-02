---
name: swarm-orchestrator
description: Route AppraiseJS engineering work that is not simple. Use when facts are missing or disputed, judgment or consequences are high, verification is weak, or you are about to delegate to a subagent.
---

# Swarm Orchestrator

Optimize for verified accuracy per unit of agent work, not agent count.

1. Keep the primary agent responsible for user communication, universal bounded classification, routing, integration,
   and the final claim.
2. Before delegating, scoring a run or recording a receipt, read `references/routing-and-evolution.md`. A task that
   turns out to be `coordinator-only` doesn't need it.
3. Classify the task before delegation. `coordinator-only` with zero subagents is the normal result for trivial,
   localized, or strongly verifiable work.
4. Delegate only a concrete unresolved question or executable assignment.
   Role names below are logical capabilities. Select the registered named agent only when the host exposes a named
   selector; otherwise pass the bounded role contract with the explicit model/reasoning choice the host supports and
   record that native role selection and effective sandbox are unverified.
5. Use `investigator` when facts or causal diagnosis are missing; require an evidence ledger.
6. Use `solver` when an evidence ledger exists but judgment or causal arbitration remains the blocker; require a
   bounded decision record.
7. Use `executor` for routine settled work and `executor-advanced` for cross-module, strongly verifiable work.
8. Prefer deterministic verification over model agreement. Routine mechanical checks do not need separate model
   review. Use a campaign scope review only when consequences or an explicit task contract require it.
9. Use `judge` only when residual uncertainty and consequence justify independent evaluation, or a mandatory
   acceptance gate requires it. Name the re-review trigger from `references/routing-and-evolution.md`; preserve final
   exact-artifact acceptance and explicitly amend stricter task contracts before changing their review requirements.
10. Route back to investigation when evidence is incomplete and back to the solver when execution violates an
    assumption.
11. Avoid concurrent overlapping writes and stop fan-out when another agent is unlikely to add independent evidence.
12. Spawn `solver` and `judge` without the parent transcript or with the smallest deliberate bounded fork. Pass only
    the assignment contract, evidence ledger, accepted decisions, and artifacts required for their role.
13. Record a compact route receipt for meaningful, delegated, anomalous, or consequential project work with
    `npm run swarm:route -- <arguments>`. Do not require receipts for truly trivial coordinator-only work. Record every
    scored delegated or consequential run with `npm run swarm:record -- <arguments>` and link its routing receipt.
14. Apply the evolution criteria to both swarm performance and harness usability before the final response.
15. Capture observations and maintain advisory lessons and improvement proposals automatically using
    `docs/development-harness.md`. Proposed or deferred improvements do not block unrelated task completion.
    Explicit user guidance is required before changing harness policy, models, permissions, or quality gates.
    Verify approved changes deterministically and obtain independent re-evaluation bound to their exact artifact.

AppraiseJS owns Quality Journey review, execution consent, evidence, triage and closure.
This skill routes repository engineering work and never replaces those lifecycle gates.
