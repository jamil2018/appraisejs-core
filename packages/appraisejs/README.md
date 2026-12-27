# appraisejs

AppraiseJS command-line, coordinator client, MCP server, and managed-run diagnostics for an existing Appraise
project. Reusable behavior is authored and published through the shared Step Definition registry in the Appraise hub.

## Managed Run Diagnostics

The CLI connects to the Appraise hub and exposes selected-target, bounded diagnostics in human or exact JSON form:

```bash
appraisejs test-run diagnose --run-id <run-id>
appraisejs test-run diagnose --run-id <run-id> --json
```

Managed capsule output contains stable status, blocker, evidence, and recovery fields without raw paths, commands,
environment values, or artifact contents. Recoverable blocked diagnostics exit with status 2. The diagnostic service
and schema are hub-only in Appraise 0.5 and are not copied into scaffold templates.

## Locator Discovery

Locator graph queries are Quality Journey scoped so a target must be selected by its active Journey rather than by
an arbitrary project ID:

```bash
appraisejs locator-graph query --target <registered-target> --journey-id <journey-id> --from-id <surface-id> --json
```

The MCP `locator_ensure` tool accepts a registered target reference and can create one explicit target-owned module/group/locator closure for that Journey. It is
local and idempotent; it does not browse, handle credentials, or verify a selector at authoring time.

## Agent-authored Step Definition drafts

The public MCP tools can prepare a target-bound Step Definition draft for later human review. Start with `step_search`
using the registered `target`, a specific `query`, and `journeyId` when working in a Journey. Read the returned ready matches and use
an existing Step Reference when it fits. To propose a new draft, copy the search response's `reuseEvidence` object
exactly and add a short `reuseJustification` explaining why those ready matches do not fit. The search receipt expires
after 30 minutes and its registry index must still be current; search again if draft creation reports stale evidence.

Call `step_definition_draft_create` with the same `target`, that `reuseEvidence`, and a `definition`. The definition
starts with `schemaVersion: "1"`, `identity: {id, version: "1", status: "draft"}`, and
`provenance: {creationMethod: "agent-command", createdBy, createdAt}`. It also needs the registry's `intent`, `inputs`,
`outputs`, `human`, `agent`, `execution`, and `lifecycle` fields. For example, an initial non-executable draft can use
`execution: {kind: "unbound"}`. The full field contract is in
[`stepDefinitionSchema`](../cucumber-runtime/src/step-definitions/contracts.ts). The creation result includes `id`,
`revision`, and `reviewPath`. The coordinator stamps the creator and creation time.

For custom behavior, set `execution.kind` to `reviewed-extension`, use the new step ID as `extensionId`,
set `extensionVersion` to `"1"`, `exportName` to `"handler"`, and select a supported runtime such as `node`.
For an initial draft use `sha256:` followed by 64 zeros for each of `sourceHash` and `compiledHash`.
Successful compilation replaces those placeholders with the computed hashes. Read the updated draft before
editing it again. A conformance result describes the supplied examples only.

Use `step_definition_draft_read` with `draftId` and `target` to inspect a project-bound draft. The read tool also
supports existing unbound drafts without `target`. `step_definition_draft_update`,
`step_definition_draft_validate`, and `step_definition_draft_preview` each require `target`, `draftId`, and the exact
`expectedRevision` from create, read, or the previous mutation. Update also takes the revised `definition` and returns
the new revision. For a `reviewed-extension` binding, `step_definition_draft_artifact_save` takes those same fields
plus `artifact: {handlerSource, examples: [{name, inputs}]}` and returns an incremented revision. Then
`step_definition_draft_compile` runs bounded conformance at that new revision. These tools do not delete, review,
publish, authorize execution, or create Journey approval.

## Requirements

- Node.js 20.19+
- An existing Appraise project with the coordinator configured

## Local MCP Bridge

When an agent host cannot attach native MCP tools to a delegated task, call the authenticated loopback MCP endpoint without exposing the coordinator token:

```bash
appraisejs mcp-call project_diagnostic --input-json '{"expectedTargetWorkspacePath":"/absolute/target"}'
```

Pass `--endpoint` only when the local sidecar uses a non-default loopback port or path.

The coordinator `--base-url` is also local-only: use a credential-free HTTP(S) URL on `localhost`, `127.0.0.1`, or
`::1`. The client never sends its project identity or bearer token to a non-loopback endpoint. A non-JSON `404` or
`405` means the selected local service is not an AppraiseJS hub; verify `--base-url` and reconnect the MCP client.

## Codex plugin and compatibility

The package ships the `appraise-quality-journey@appraise-local` Codex plugin in a local marketplace. It contains
workflow guidance only; it does not register MCP, contain credentials, select a target, redeem a ticket, admit a role,
or change Journey state.

```bash
appraisejs agent plugin path
appraisejs agent plugin install --json
appraisejs agent compatibility --json
appraisejs agent plugin uninstall --json
appraisejs agent disconnect --cwd <hub> --json
appraisejs agent reconnect --cwd <hub> --json
```

Install and uninstall require a fresh Codex task or reconnect before skill visibility can be observed. Appraise
plugin uninstall revokes the selected hub credential first, even if removal fails; `--cwd` selects that hub.
Disconnect preserves all Journey data and assignments. The independent MCP registration can remain configured
with an inert old credential. Raw `codex plugin remove` removes guidance only. Explicit reconnect rotates credentials;
refresh HTTP setup and reconnect the transport before authoritative reads. Already admitted work needs local
pause/reconciliation. A newer or unorderable installed plugin is never automatically replaced by an older package.
See [compatibility and storage refusal](../../docs/quality-journey-compatibility.md). If marketplace support is unavailable, run
`appraisejs agent setup --json`, register its stdio or HTTP MCP configuration manually, reconnect, and call
`project_diagnostic`. That fallback does not make the plugin present, and neither setup path proves a Journey is
connected or running.

### Quality Journey admission

Create and manage Journeys in Appraise. Existing external Journeys require an explicit managed ownership transfer.
Desktop launch prompts, one-time Journey ticket redemption, and external takeover are retired.
`quality_journey_handoff_inspect` remains read-only historical inspection; unrelated collaboration handoff redemption
remains supported. Managed admission does not prove that work started: there is no general production dispatcher.
Agent setup configures compatibility tooling and does not admit or start a Journey.

### Retained assignment execution compatibility

For an explicitly admitted compatibility assignment after exact scenario approval, an Automator may prepare target-owned suites, cases, Step Invocations, and
prepared capsule receipts through an admitted `EXTERNAL_V1` assignment and
`quality_journey_external_automator_materialize_v1`. It uses canonical operations and ready Step Definitions. The
prepared artifacts do not start execution; generated `automation/` output and autonomous target product-code repair
are outside this assignment. Reconcile uncertain submissions through
`quality_journey_external_work_outcome_get_v1` before an exact replay.

The MCP execution surface provides `quality_journey_execution_get`, `quality_journey_execution_start`,
`quality_journey_execution_cancel`, `quality_journey_execution_reconcile`, `quality_journey_rerun_propose`, and
`quality_journey_rerun_start`. Starts consume exact prepared approved scenarios. Material-effect consent and rerun
approval must be recorded in the local Appraise UI against the displayed scope; these tools cannot grant approval.
See the repository coordinator API contract for request fields and reconnect/evidence behavior.

The internal attempt-scoped loopback transport supports a trusted in-process request context for controlled recovery
tests. It uses the same authenticated listener, scoped schemas, limits, and original SDK handler Promise; no HTTP or
MCP field enables it. Cleanup joins the original SDK/HTTP handlers before closing the worker and respects the original
absolute deadline. Logical reply uncertainty remains separate from observed local transport closure. See the
[M13 recovery task](../../tasks/codex-app-server-journeys/M13-RECOVERY-SNAPSHOT-QUALIFICATION.md) for the bounded
qualification flow; this hook does not register production execution or grant lifecycle authority.

## Quality Journey history

`quality_journey_library_list`, `quality_journey_artifact_get`, and `quality_journey_export` provide target-scoped,
read-only artifact navigation and export, including closed journeys. Terminal approval and risk acceptance remain
local Appraise UI decisions. Report submissions may use `residualRisks: []` to explicitly record no remaining risks;
every nonempty entry requires explicit risk acceptance at closure.

### Journey authority

Quality Journeys are the sole agent-enabled quality authority. Only Journey-managed execution, sealed Journey evidence,
triage, report review, and closure can produce a quality outcome. Independent Test Runs remain non-authoritative
diagnostics and cannot become Journey evidence.

## Journey session compatibility

Journey MCP mutation schemas accept optional `coordinatorSessionId` and `coordinatorGeneration` for managed hosting; retained external assignment credentials do not restore Journey ticket redemption. The authenticated hub validates the current persisted owner and attempt binding; omitting credentials does not authorize managed work. Session registration/activation/transfer remain trusted in-process hub operations. This package change does not register production app-server dispatch. See [host-neutral sessions](../../docs/quality-journey-host-sessions.md).
