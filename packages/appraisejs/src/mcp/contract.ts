import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'

export type McpResourceAnnotations = Readonly<{
  readOnlyHint: true
}>

const readOnly = Object.freeze({ readOnlyHint: true, openWorldHint: false } satisfies ToolAnnotations)
const localMutation = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} satisfies ToolAnnotations)
const durableLifecycleMutation = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
} satisfies ToolAnnotations)
const externalExecution = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} satisfies ToolAnnotations)
const externalStop = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
} satisfies ToolAnnotations)
const externalPreparation = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} satisfies ToolAnnotations)
const externalCollaborationMutation = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
} satisfies ToolAnnotations)

/**
 * Every MCP tool a server can publish. Keep this list limited to handlers that are
 * registered by the quality-owned domain registries.
 */
export const canonicalMcpToolAnnotations = Object.freeze({
  project_diagnostic: localMutation,
  project_add: Object.freeze({ ...localMutation, openWorldHint: true }),
  project_list: readOnly,
  workspace_record_search: readOnly,
  locator_graph_query: readOnly,
  locator_ensure: localMutation,
  operation_categories: readOnly,
  operation_search: readOnly,
  operation_read: readOnly,
  step_search: readOnly,
  step_definition_draft_read: readOnly,
  locator_search: readOnly,
  environment_list: readOnly,
  environment_ensure: localMutation,
  quality_journey_create: localMutation,
  quality_journey_get: readOnly,
  quality_journey_handoff_inspect: readOnly,
  quality_journey_resume: localMutation,
  quality_journey_command_submit: localMutation,
  quality_journey_factory_evidence_inspect: readOnly,
  quality_journey_work_claim: localMutation,
  quality_journey_external_analyzer_claim_v1: localMutation,
  quality_journey_external_analyzer_admit_v1: localMutation,
  quality_journey_external_work_claim_v1: localMutation,
  quality_journey_external_work_admit_v1: localMutation,
  quality_journey_external_work_outcome_get_v1: readOnly,
  quality_journey_work_dispatch: externalExecution,
  quality_journey_work_complete: localMutation,
  quality_journey_work_cancel: externalStop,
  quality_journey_work_revoke: localMutation,
  quality_journey_artifacts_list: readOnly,
  quality_journey_discovery_get: readOnly,
  quality_journey_target_observation_submit: durableLifecycleMutation,
  quality_journey_external_scout_target_observation_submit_v1: durableLifecycleMutation,
  quality_journey_resource_resolution_submit: durableLifecycleMutation,
  quality_journey_external_resource_explorer_resolution_submit_v1: durableLifecycleMutation,
  quality_journey_discovery_retry: durableLifecycleMutation,
  quality_journey_discovery_revalidate: localMutation,
  quality_journey_analysis_get: readOnly,
  quality_journey_analysis_submit: durableLifecycleMutation,
  quality_journey_external_analyzer_analysis_submit_v1: durableLifecycleMutation,
  quality_journey_analysis_answer: durableLifecycleMutation,
  quality_journey_analysis_publish: durableLifecycleMutation,
  quality_journey_analysis_revision_request: durableLifecycleMutation,
  quality_journey_analysis_decide: durableLifecycleMutation,
  quality_journey_scenarios_get: readOnly,
  quality_journey_scenarios_submit: durableLifecycleMutation,
  quality_journey_external_scenarios_submit_v1: durableLifecycleMutation,
  quality_journey_scenarios_publish: durableLifecycleMutation,
  quality_journey_execution_get: readOnly,
  quality_journey_triage_get: readOnly,
  quality_journey_library_list: readOnly,
  quality_journey_artifact_get: readOnly,
  quality_journey_export: readOnly,
  quality_journey_triage_evidence_read: readOnly,
  quality_journey_triage_prepare: durableLifecycleMutation,
  quality_journey_triage_submit: durableLifecycleMutation,
  quality_journey_external_triage_submit_v1: durableLifecycleMutation,
  quality_journey_execution_start: externalExecution,
  quality_journey_execution_cancel: externalStop,
  quality_journey_execution_reconcile: durableLifecycleMutation,
  quality_journey_rerun_propose: durableLifecycleMutation,
  quality_journey_rerun_start: externalExecution,
  quality_journey_automation_context_get: readOnly,
  quality_journey_automation_materialize: durableLifecycleMutation,
  quality_journey_external_automator_materialize_v1: durableLifecycleMutation,
  quality_journey_scenarios_start: durableLifecycleMutation,
  test_run_start: externalExecution,
  test_run_read: readOnly,
  test_run_diagnose: readOnly,
  // Status advances the collaboration scheduler, which can observe remotes and
  // persist lease/reconciliation state before returning its summary.
  collaboration_status: externalPreparation,
  collaboration_connect: localMutation,
  collaboration_policy_update: durableLifecycleMutation,
  collaboration_prepare: externalPreparation,
  collaboration_get: readOnly,
  collaboration_decide: externalCollaborationMutation,
  collaboration_execute: externalCollaborationMutation,
  collaboration_undo_prepare: durableLifecycleMutation,
  collaboration_worker_register: localMutation,
  collaboration_work_claim: localMutation,
  collaboration_work_heartbeat: localMutation,
  collaboration_work_complete: durableLifecycleMutation,
  collaboration_handoff_redeem: localMutation,
} satisfies Record<string, ToolAnnotations>)

export const canonicalMcpResourceAnnotations = Object.freeze({
  'operation-catalog-contract': Object.freeze({ readOnlyHint: true }),
  'locator-graph-contract': Object.freeze({ readOnlyHint: true }),
  project: Object.freeze({ readOnlyHint: true }),
  'target-projects': Object.freeze({ readOnlyHint: true }),
  'locator-graph-visual': Object.freeze({ readOnlyHint: true }),
  'operation-catalog': Object.freeze({ readOnlyHint: true }),
} satisfies Record<string, McpResourceAnnotations>)

export const canonicalMcpResourceUris = Object.freeze({
  'operation-catalog-contract': 'appraise://contracts/operation-catalog',
  'locator-graph-contract': 'appraise://contracts/locator-graph',
  project: 'appraise://project',
  'target-projects': 'appraise://target-projects',
  'locator-graph-visual': 'appraise://locator-graph/visual',
  'operation-catalog': 'appraise://operations/catalog',
} as const)

/**
 * EXTERNAL_V1 assignment tools. Only a legacy external Journey needs them, and they largely repeat the
 * schemas of the managed Journey tools, so a server publishes them only when started with external tools.
 */
export const externalMcpToolNames: readonly string[] = Object.freeze([
  'quality_journey_external_analyzer_claim_v1',
  'quality_journey_external_analyzer_admit_v1',
  'quality_journey_external_work_claim_v1',
  'quality_journey_external_work_admit_v1',
  'quality_journey_external_work_outcome_get_v1',
  'quality_journey_external_scout_target_observation_submit_v1',
  'quality_journey_external_resource_explorer_resolution_submit_v1',
  'quality_journey_external_analyzer_analysis_submit_v1',
  'quality_journey_external_scenarios_submit_v1',
  'quality_journey_external_triage_submit_v1',
  'quality_journey_external_automator_materialize_v1',
] satisfies (keyof typeof canonicalMcpToolAnnotations)[])

const allMcpToolNames: readonly string[] = Object.freeze(Object.keys(canonicalMcpToolAnnotations))

/** The tools a server publishes by default. */
export const canonicalMcpToolNames: readonly string[] = Object.freeze(
  allMcpToolNames.filter(name => !externalMcpToolNames.includes(name)),
)

export function publishedMcpToolNames(externalTools = false): readonly string[] {
  return externalTools ? allMcpToolNames : canonicalMcpToolNames
}

export const canonicalMcpResourceNames = Object.freeze(Object.keys(canonicalMcpResourceAnnotations))

export function mcpToolAnnotations(name: string): ToolAnnotations | undefined {
  return canonicalMcpToolAnnotations[name as keyof typeof canonicalMcpToolAnnotations]
}

export function mcpResourceAnnotations(name: string): McpResourceAnnotations | undefined {
  return canonicalMcpResourceAnnotations[name as keyof typeof canonicalMcpResourceAnnotations]
}
