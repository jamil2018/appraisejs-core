import type { SealedNativeArtifact } from './artifact'
import { independentNativeTargetScope, readIndependentNativeTargetReview } from './independent-target'
import { readNativeApiClientManifest } from './native-api-client-contract'
import { nativeApiClientCiReferenceReview, nativeApiClientCiEnvironment } from './native-api-client-ci'
import { readSessionManifest } from './native-session-artifact-support'

type Receipt = {
  policyScope: string | null
  targetReviewJson: string | null
  targetReviewHash: string | null
  credentialMode?: string | null
  apiClientIdentityApprovalHash?: string | null
  sessionIdentityApprovalHash?: string | null
}
type Scope = { projectId: string; artifactHash: string; baseUrl: string; targetReviewHash: string }
export type NativeCiIdentityApproval = { kind: 'api'; scope: Scope; hash: string }

/** A private local grant does not implicitly authorize a CI mapping. This
 * predicate identifies passing-run review candidates without making them eligible
 * for ordinary unprotected download. The caller independently checks status. */
export function nativeCiIdentityCandidate(receipt: Receipt) {
  if (
    receipt.credentialMode ||
    receipt.policyScope !== independentNativeTargetScope ||
    !receipt.targetReviewJson ||
    !receipt.targetReviewHash ||
    !receipt.apiClientIdentityApprovalHash ||
    receipt.sessionIdentityApprovalHash
  )
    return null
  try {
    const target = readIndependentNativeTargetReview(receipt.targetReviewJson, receipt.targetReviewHash)
    if (target.allowDataChanges !== true) return null
    return {
      kind: 'api' as const,
      scope: {
        projectId: target.projectId,
        artifactHash: target.artifactHash,
        baseUrl: target.baseUrl,
        targetReviewHash: receipt.targetReviewHash,
      },
    }
  } catch {
    return null
  }
}
function exactScope(retained: SealedNativeArtifact, scope: Scope) {
  if (scope.artifactHash !== retained.artifactHash || scope.projectId !== retained.artifact.projectId)
    throw Error('Protected CI review does not match the retained native source.')
}

/** Derive a value-free review only from a verified current receipt and immutable
 * artifact. The UI displays this exact target and aliases before enabling download. */
export function nativeCiIdentityReview(retained: SealedNativeArtifact, receipt: Receipt) {
  const candidate = nativeCiIdentityCandidate(receipt)
  if (!candidate) return null
  exactScope(retained, candidate.scope)
  const manifest = readNativeApiClientManifest(retained.artifact.files)
  if (!manifest || readSessionManifest(retained.artifact.files))
    throw Error('Protected CI review requires exactly one supported resource manifest.')
  const review = nativeApiClientCiReferenceReview(candidate.scope, manifest)
  if (review.value.identityApprovalHash !== receipt.apiClientIdentityApprovalHash)
    throw Error('Protected CI review differs from the verified local identity reference scope.')
  return {
    approval: { ...candidate, hash: review.hash } satisfies NativeCiIdentityApproval,
    baseUrl: review.value.baseUrl,
    references: review.value.secretReferences.map(({ ref, field, envName, githubSecret }) => ({
      ref,
      field,
      envName,
      githubSecret,
    })),
  }
}
export function nativeCiIdentityEnvironment(retained: SealedNativeArtifact, approval?: NativeCiIdentityApproval) {
  const session = readSessionManifest(retained.artifact.files)
  const api = readNativeApiClientManifest(retained.artifact.files)
  if (!session && !api) {
    if (approval) throw Error('Unexpected protected CI mapping approval.')
    return null
  }
  if (!approval || !api || session || approval.kind !== 'api')
    throw Error('Protected native source requires separate explicit CI reference approval.')
  exactScope(retained, approval.scope)
  const environment = nativeApiClientCiEnvironment(approval.scope, api, approval.hash)
  const review = nativeApiClientCiReferenceReview(approval.scope, api)
  return {
    baseUrl: environment.requiredBaseUrl,
    envLines: environment.yamlEnvLines,
    aliases: environment.secretReferences.map(r => r.githubSecret),
    mappingJson: JSON.stringify(review, null, 2) + '\n',
  }
}
