export function reportStepEvidenceHref(
  projectId: string,
  reportId: string,
  stepId: string,
  scope?: { moduleId?: string; filter?: string; back?: string; q?: string },
) {
  const query = new URLSearchParams({ project: projectId, step: stepId })
  if (scope?.moduleId) query.set('module', scope.moduleId)
  if (scope?.filter === 'recentFailed') query.set('filter', scope.filter)
  if (scope?.q) query.set('q', scope.q)
  if (scope?.back) query.set('back', scope.back)
  return `/reports/${encodeURIComponent(reportId)}?${query}#step-evidence`
}

export function reportStepScreenshotHref(projectId: string, stepId: string) {
  const query = new URLSearchParams({ targetProjectId: projectId })
  return `/api/reports/steps/${encodeURIComponent(stepId)}/screenshot?${query}`
}
