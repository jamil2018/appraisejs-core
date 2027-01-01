import { createHash } from 'node:crypto'
import {
  apiClientIdentityApproval,
  exactNativeApiClientTarget,
  nativeApiClientManifestPath,
  readNativeApiClientManifest,
  type ApiClientIdentityApprovalScope,
  type NativeApiClientManifest,
} from './native-api-client-contract'

export type NativeApiClientCiScope = ApiClientIdentityApprovalScope & {
  /** Previously verified independent target review, including environment/scope revision. */
  targetReviewHash: string
}
type SecretField = 'token' | 'username' | 'password'
type SecretReference = {
  ref: string
  kind: 'bearer' | 'basic'
  field: SecretField
  envName: string
  githubSecret: string
}
const sha = (v: unknown) => 'sha256:' + createHash('sha256').update(JSON.stringify(v)).digest('hex')
const hashPattern = /^sha256:[a-f0-9]{64}$/
const safeRef = /^[A-Z][A-Z0-9_]{0,31}$/
const safeName = /^[A-Z][A-Z0-9_]{1,99}$/

/** A value-free deterministic mapping proposal. Caller must explicitly approve this exact hash,
 * after validating the retained artifact and historical independent target receipt.
 * No GitHub secret value is fetched, guessed, stored or generated here. */
export function nativeApiClientCiReferenceReview(scope: NativeApiClientCiScope, rawManifest: NativeApiClientManifest) {
  if (
    !hashPattern.test(scope.artifactHash) ||
    !hashPattern.test(scope.targetReviewHash) ||
    !/^[A-Za-z0-9._:-]{1,200}$/.test(scope.projectId)
  )
    throw Error('Exact reviewed artifact, project and target digest required for API CI secret references.')
  const baseUrl = exactNativeApiClientTarget(scope.baseUrl)
  const manifest = readNativeApiClientManifest([
    { path: nativeApiClientManifestPath, source: JSON.stringify(rawManifest) },
  ])!
  const identityApproval = apiClientIdentityApproval(
    { projectId: scope.projectId, artifactHash: scope.artifactHash, baseUrl },
    manifest,
  )
  const artifactPrefix = scope.artifactHash.slice(7, 27).toUpperCase()
  const references: SecretReference[] = manifest.identityRefs.flatMap(({ ref, kind }) => {
    if (!safeRef.test(ref)) throw Error('Invalid reviewed API CI identity reference.')
    const fields: SecretField[] = kind === 'bearer' ? ['token'] : ['username', 'password']
    return fields.map(field => ({
      ref,
      kind,
      field,
      envName: 'APPRAISE_NATIVE_API_CLIENT_' + ref + '_' + field.toUpperCase(),
      githubSecret: 'APPRAISE_API_' + artifactPrefix + '_' + ref + '_' + field.toUpperCase(),
    }))
  })
  if (
    references.some(r => !safeName.test(r.envName) || !safeName.test(r.githubSecret)) ||
    new Set(references.map(r => r.envName)).size !== references.length ||
    new Set(references.map(r => r.githubSecret)).size !== references.length
  )
    throw Error('Ambiguous reviewed API CI secret references.')
  const value = {
    version: 1 as const,
    scope: 'native-api-client-ci-secret-references-v1' as const,
    projectId: scope.projectId,
    artifactHash: scope.artifactHash,
    targetReviewHash: scope.targetReviewHash,
    baseUrl,
    manifestHash: identityApproval.value.manifestHash,
    identityApprovalHash: identityApproval.hash,
    identityRefs: manifest.identityRefs,
    cases: manifest.cases,
    secretReferences: references,
  }
  return { value, hash: sha(value) }
}

/** Derive, never accept arbitrary environment names/expressions from a request. Only these fixed
 * provider secret expressions and public reviewed metadata may be serialized in a workflow.
 * Wrapper must enforce exact requiredBaseUrl and explicit data-change dispatch. */
export function nativeApiClientCiEnvironment(
  scope: NativeApiClientCiScope,
  manifest: NativeApiClientManifest,
  approvedReviewHash: string,
) {
  const review = nativeApiClientCiReferenceReview(scope, manifest)
  if (review.hash !== approvedReviewHash)
    throw Error('Explicit API CI secret-reference approval does not match the exact reviewed artifact and target.')
  const publicEnv = {
    APPRAISE_NATIVE_API_CLIENT_APPROVED_REFS: JSON.stringify(review.value.identityRefs),
    APPRAISE_NATIVE_API_CLIENT_APPROVED_ORIGIN: new URL(review.value.baseUrl).origin,
  }
  const secretReferences = review.value.secretReferences.map(reference => ({
    ...reference,
    expression: '${{ secrets.' + reference.githubSecret + ' }}',
  }))
  const yamlEnvLines = [
    ...Object.entries(publicEnv).map(([name, value]) => name + ': ' + JSON.stringify(value)),
    ...secretReferences.map(({ envName, expression }) => envName + ': ' + JSON.stringify(expression)),
  ]
  return {
    requiredBaseUrl: review.value.baseUrl,
    requiresExplicitDataChanges: true as const,
    publicEnv,
    secretReferences,
    yamlEnvLines,
  }
}
