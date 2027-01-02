import type { SealedNativeArtifact } from './artifact'
import { independentNativeTargetScope, readIndependentNativeTargetReview } from './independent-target'
import { readNativeApiClientManifest } from './native-api-client-contract'
import { nativeApiClientCiReferenceReview, nativeApiClientCiEnvironment } from './native-api-client-ci'
import { readSessionManifest } from './native-session-artifact-support'
import {
  defaultSessionCiSecretMapping,
  sessionCiSecretReview,
  sessionCiSecretEnvironment,
} from './native-session-ci-mapping'

type Receipt = {
  policyScope: string | null
  targetReviewJson: string | null
  targetReviewHash: string | null
  credentialMode?: string | null
  apiClientIdentityApprovalHash?: string | null
  sessionIdentityApprovalHash?: string | null
}
type Scope = { projectId: string; artifactHash: string; baseUrl: string; targetReviewHash: string }
export type NativeCiIdentityApproval = { kind: 'api' | 'session'; scope: Scope; hash: string }

/** A private local grant does not implicitly authorize a CI mapping. This
 * predicate identifies passing-run review candidates without making them eligible
 * for ordinary unprotected download. The caller independently checks status. */
export function nativeCiIdentityCandidate(receipt: Receipt) {
  if (
    receipt.credentialMode ||
    receipt.policyScope !== independentNativeTargetScope ||
    !receipt.targetReviewJson ||
    !receipt.targetReviewHash ||
    Boolean(receipt.apiClientIdentityApprovalHash) === Boolean(receipt.sessionIdentityApprovalHash)
  )
    return null
  try {
    const target = readIndependentNativeTargetReview(receipt.targetReviewJson, receipt.targetReviewHash)
    if (target.allowDataChanges !== true) return null
    return {
      kind: receipt.apiClientIdentityApprovalHash ? ('api' as const) : ('session' as const),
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
  const api = readNativeApiClientManifest(retained.artifact.files)
  const session = readSessionManifest(retained.artifact.files)
  if (candidate.kind === 'api' && api && !session) {
    const review = nativeApiClientCiReferenceReview(candidate.scope, api)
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
  if (candidate.kind === 'session' && session && !api) {
    const mapping = defaultSessionCiSecretMapping(candidate.scope, session)
    const review = sessionCiSecretReview(candidate.scope, session, mapping)
    if (review.value.manifestApprovalHash !== receipt.sessionIdentityApprovalHash)
      throw Error('Protected CI review differs from the verified local session identity scope.')
    return {
      approval: { ...candidate, hash: review.hash } satisfies NativeCiIdentityApproval,
      baseUrl: review.value.baseUrl,
      references: review.value.identities.flatMap(item => [
        {
          ref: item.ref,
          field: 'username',
          envName: 'APPRAISE_NATIVE_IDENTITY_' + item.ref + '_USERNAME',
          githubSecret: item.usernameSecret,
        },
        {
          ref: item.ref,
          field: 'password',
          envName: 'APPRAISE_NATIVE_IDENTITY_' + item.ref + '_PASSWORD',
          githubSecret: item.passwordSecret,
        },
      ]),
    }
  }
  throw Error('Protected CI review requires exactly one supported resource manifest.')
}

export function nativeCiIdentityEnvironment(retained: SealedNativeArtifact, approval?: NativeCiIdentityApproval) {
  const session = readSessionManifest(retained.artifact.files)
  const api = readNativeApiClientManifest(retained.artifact.files)
  if (!session && !api) {
    if (approval) throw Error('Unexpected protected CI mapping approval.')
    return null
  }
  if (!approval || Boolean(api) === Boolean(session))
    throw Error('Protected native source requires separate explicit CI reference approval.')
  exactScope(retained, approval.scope)
  if (approval.kind === 'api' && api) {
    const environment = nativeApiClientCiEnvironment(approval.scope, api, approval.hash)
    const review = nativeApiClientCiReferenceReview(approval.scope, api)
    return {
      baseUrl: environment.requiredBaseUrl,
      envLines: environment.yamlEnvLines,
      aliases: environment.secretReferences.map(r => r.githubSecret),
      mappingJson: JSON.stringify(review, null, 2) + '\n',
    }
  }
  if (approval.kind === 'session' && session) {
    const mapping = defaultSessionCiSecretMapping(approval.scope, session)
    const environment = sessionCiSecretEnvironment(approval.scope, session, mapping, approval.hash)
    const review = sessionCiSecretReview(approval.scope, session, mapping)
    return {
      baseUrl: review.value.baseUrl,
      envLines: Object.entries(environment).map(([name, value]) => name + ': ' + JSON.stringify(value)),
      aliases: review.value.identities.flatMap(item => [item.usernameSecret, item.passwordSecret]),
      mappingJson: JSON.stringify(review, null, 2) + '\n',
    }
  }
  throw Error('Protected CI identity reference kind does not match retained source.')
}
