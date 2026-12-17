// Reuse provider resources across roles, never across Journey or model changes.
// Each adapter additionally binds its account and executable/connection revision.
export type JourneyRuntimeScope = {
  targetProjectId: string
  journeyId: string
  model?: string
  effort?: string
}
export const journeyRuntimeIdleMs = 180_000
export function journeyRuntimeKey(scope: JourneyRuntimeScope) {
  return JSON.stringify([scope.targetProjectId, scope.journeyId, scope.model, scope.effort])
}
