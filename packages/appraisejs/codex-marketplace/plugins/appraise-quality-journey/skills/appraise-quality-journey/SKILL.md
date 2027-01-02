---
name: appraise-quality-journey
description: Connect to and continue an AppraiseJS Quality Journey through authenticated MCP operations while preserving Appraise-owned lifecycle authority.
---

# Appraise Quality Journey

This plugin supplies workflow guidance only. AppraiseJS services and authenticated MCP operations own every lifecycle
transition, authorization, review, evidence, and completion decision. Plugin recognition, Codex launch, MCP
registration, or visible tools do not mean a Journey is connected, admitted, active, or complete.

1. Call `project_diagnostic` before Journey work. Supply the selected target path when the target is a local workspace,
   and include the current task's observed tool/resource inventory and MCP surface version/contract hash when the host
   makes them available.
2. Stop on blocking hub, identity, target, authentication, permission, transport, tool/resource, or contract checks.
   Do not silently substitute CLI operations for missing MCP lifecycle authority.
3. Create and manage Journeys in Appraise. Legacy external Journeys require an explicit managed ownership transfer
   in Appraise before continuing. Desktop prompts, launch tickets, redemption, and external takeover are retired.
   Managed admission is not proof of work: this version has no general production dispatcher. Report pending or
   unavailable runtime truthfully. Read-only `quality_journey_handoff_inspect` is historical inspection only.
4. Immediately read `quality_journey_get` and the stage-specific authoritative operation. Follow returned
   `appraise://` resources and recovery guidance; do not infer state from the prompt or plugin instructions.
5. Read pending events before registration or resumed work. Stop on cancellation, pause, pending approval, or blocking
   feedback. A reconnect never transfers ownership or authorizes takeover.
6. Use only the role/task operations admitted by current durable state. Re-read state after lost replies and reconcile
   idempotently before attempting another mutation.
7. Never treat chat approval as an Appraise requirement, validation, evidence-review, consent, or completion gate.
8. Report exactly which observations came from plugin recognition, MCP calls, Appraise UI/service state, or human
   operation. Keep these evidence classes distinct.

## Human waits and reviews

Required questions, analysis and scenario reviews, feedback, revision requests, execution consent and sign-in belong to
the human in Appraise. Report that Appraise is awaiting the human and stop the task; do not answer for the user,
publish, or infer approval. Password, SSO and MFA entry happen only in the Appraise-owned target browser: never request
credentials in chat or place them in a prompt, MCP argument, log or screenshot. Afterwards, read pending events and
reread `quality_journey_get` and the stage's operation before continuing.

## Legacy external Journeys

New Journeys never use the `quality_journey_external_*` tools, and the server hides them by default. Only when Appraise
state shows that a retained `EXTERNAL_V1` assignment admits you, follow
[legacy external Journeys](references/legacy-external-journeys.md). Those tools do not restore desktop onboarding or
grant access to managed Journeys. Never claim an external assignment to work around a managed ownership refusal.

## Connection recovery

If native Appraise tools are absent, run `appraisejs agent compatibility --json` outside the MCP protocol, repair the
reported installation or registration state, reconnect or start a fresh task, and call `project_diagnostic` again.
The documented manual registered-MCP fallback is setup recovery only; it does not grant Journey authority by itself.

If Appraise reports disconnected/revoked access, stop mediated work and report it. Do not recreate credentials or run
`agent reconnect` without an explicit operator request. Appraise `agent disconnect` and `agent plugin uninstall`
revoke the selected hub credential while preserving Journey data. Raw Codex plugin removal removes guidance only.
Explicit operator reconnect rotates the credential and requires a fresh transport, capability diagnostic and
authoritative Journey reread. It never renews a lease, transfers assignment ownership, reuses an approval or permits
relaunch of an uncertain effect. Already admitted owned execution requires local Appraise pause/reconciliation;
do not claim host stop or signal a persisted PID. Unknown Codex versions and stale schemas remain unqualified until
diagnosed; installing an older package must not remove a newer or unorderable plugin.
