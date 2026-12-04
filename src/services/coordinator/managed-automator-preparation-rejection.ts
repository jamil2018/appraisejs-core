export function isManagedPreparationBindingRejection(failure: unknown) {
  if (!failure || typeof failure !== 'object') return false
  const value = failure as Record<string, unknown>
  const rejection = value.rejection as { kind?: string; code?: string } | undefined
  return (
    value.stage === 'SEMANTIC_VALIDATION' &&
    value.senderCleanupVerified === true &&
    value.canonicalSubmissionStarted === false &&
    value.recoveryEligible === true &&
    rejection?.kind === 'CANONICAL' &&
    rejection.code === 'CONFLICT'
  )
}

/** This conflict is thrown by the proof comparison before any materialization write. */
export const exploreEvidenceMismatch = 'Prepared Explore operations do not match the verified publication evidence.'

export function isVerifiedExploreEvidenceRejection(failure: unknown) {
  if (!failure || typeof failure !== 'object') return false
  const value = failure as Record<string, unknown>
  const rejection = value.rejection as { kind?: string; code?: string; message?: string } | undefined
  return (
    value.stage === 'CANONICAL_SUBMISSION' &&
    value.senderCleanupVerified === true &&
    value.canonicalSubmissionStarted === true &&
    value.recoveryEligible === true &&
    rejection?.kind === 'CANONICAL' &&
    rejection.code === 'CONFLICT' &&
    rejection.message === exploreEvidenceMismatch
  )
}
