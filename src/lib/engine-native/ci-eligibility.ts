import { independentNativeTargetScope, readIndependentNativeTargetReview } from './independent-target'

export const nativeCiScopes = [
  'http-loopback-origin-method-v1',
  'http-loopback-get-head-v1',
  independentNativeTargetScope,
] as const

/** CI is standard direct execution. Copy the same reviewed independent artifact;
 * credential-protected or managed request-by-request proof is not a CI grant. */
export function nativeCiExecutionChoice(receipt: {
  policyScope: string | null
  targetReviewJson: string | null
  targetReviewHash: string | null
  credentialMode?: string | null
  sessionIdentityApprovalHash?: string | null
  apiClientIdentityApprovalHash?: string | null
}): { allowDataChanges: boolean } | null {
  if (receipt.credentialMode || receipt.sessionIdentityApprovalHash || receipt.apiClientIdentityApprovalHash)
    return null
  if (receipt.policyScope === 'http-loopback-origin-method-v1' || receipt.policyScope === 'http-loopback-get-head-v1')
    return { allowDataChanges: false }
  if (receipt.policyScope !== independentNativeTargetScope || !receipt.targetReviewJson || !receipt.targetReviewHash)
    return null
  try {
    return {
      allowDataChanges:
        readIndependentNativeTargetReview(receipt.targetReviewJson, receipt.targetReviewHash).allowDataChanges === true,
    }
  } catch {
    return null
  }
}
