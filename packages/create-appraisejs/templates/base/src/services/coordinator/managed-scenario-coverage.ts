export function missingScenarioRequirements(required: Iterable<string>, covered: Iterable<string>) {
  const coveredIds = new Set(covered)
  return [...required].filter(id => !coveredIds.has(id)).sort()
}

export class ManagedScenarioCoverageError extends Error {
  constructor(readonly missingRequirementIds: string[]) {
    super('The scenario draft does not cover every approved requirement.')
  }
}

export function isDesignerPreSubmissionRejection(failure: {
  senderCleanupVerified?: boolean
  stage?: string
  canonicalSubmissionStarted?: boolean
  rejection?: { kind?: string; issues?: unknown; missingRequirementIds?: unknown }
}) {
  if (
    failure.senderCleanupVerified !== true ||
    failure.stage !== 'OUTPUT_VALIDATION' ||
    failure.canonicalSubmissionStarted !== false
  )
    return false
  const rejection = failure.rejection
  if (rejection?.kind === 'COVERAGE')
    return Array.isArray(rejection.missingRequirementIds) && rejection.missingRequirementIds.length > 0
  return rejection?.kind === 'SCHEMA' && Array.isArray(rejection.issues) && rejection.issues.length > 0
}

// The portfolio validator includes the scenario index. Older receipts used the intent-relative path.
export function rejectedCoverageCheck(issues: { path?: string; code?: string }[]) {
  const issue = issues[0]
  return (
    issues.length === 1 &&
    issue?.code === 'custom' &&
    typeof issue.path === 'string' &&
    /^(?:scenarios\[(?:0|[1-9]\d*)\]\.)?behavioralIntent\.coverageChecks$/.test(issue.path)
  )
}
