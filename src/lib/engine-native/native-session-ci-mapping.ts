import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  sessionIdentityApproval,
  sessionApprovedTargetEnvironment,
  type SessionIdentityApprovalScope,
  type SessionResourceManifest,
} from './native-session-artifact-support'

const identityRef = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/)
// Names only, not values. Uppercase is canonical (GitHub names are case insensitive).
// Forbid reserved GITHUB_ names and every interpolation or shell metacharacter.
const secretAlias = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,99}$/)
  .refine(name => !name.startsWith('GITHUB_'))
export const nativeSessionCiSecretMappingSchema = z
  .object({
    version: z.literal(1),
    identities: z
      .array(
        z
          .object({
            ref: identityRef,
            usernameSecret: secretAlias,
            passwordSecret: secretAlias,
          })
          .strict(),
      )
      .max(64),
  })
  .strict()
export type NativeSessionCiSecretMapping = z.infer<typeof nativeSessionCiSecretMappingSchema>
export type NativeSessionCiSecretScope = SessionIdentityApprovalScope & { targetReviewHash: string }
const reviewedHash = z.string().regex(/^sha256:[a-f0-9]{64}$/)

/** Suggested alias names, not an approval or a lookup of real CI secrets. */
export function defaultSessionCiSecretMapping(
  scope: NativeSessionCiSecretScope,
  manifest: SessionResourceManifest,
): NativeSessionCiSecretMapping {
  reviewedHash.parse(scope.targetReviewHash)
  sessionIdentityApproval(scope, manifest)
  const prefix = 'APPRAISE_SESSION_' + reviewedHash.parse(scope.artifactHash).slice(7, 27).toUpperCase() + '_'
  return nativeSessionCiSecretMappingSchema.parse({
    version: 1,
    identities: manifest.identityRefs.map(ref => ({
      ref,
      usernameSecret: prefix + ref + '_USERNAME',
      passwordSecret: prefix + ref + '_PASSWORD',
    })),
  })
}

/** Pure value-free review. The calling package workflow must explicitly obtain
 * owner approval for exactly these aliases, artifact, target, and changes.
 * No secret manager lookup, credential materialization or execution occurs. */
export function sessionCiSecretReview(
  scope: NativeSessionCiSecretScope,
  manifest: SessionResourceManifest,
  mapping: NativeSessionCiSecretMapping,
) {
  const approved = sessionIdentityApproval(scope, manifest)
  const value = nativeSessionCiSecretMappingSchema.parse(mapping)
  const identities = [...value.identities].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
  const refs = identities.map(item => item.ref)
  const aliases = identities.flatMap(item => [item.usernameSecret, item.passwordSecret])
  if (
    JSON.stringify(refs) !== JSON.stringify(manifest.identityRefs) ||
    new Set(refs).size !== refs.length ||
    new Set(aliases).size !== aliases.length
  )
    throw Error('CI secret aliases must uniquely cover the exact reviewed native identity reference list.')
  const review = {
    version: 1 as const,
    scope: 'owned-http-session-ci-secret-references-v1' as const,
    projectId: approved.value.projectId,
    artifactHash: approved.value.artifactHash,
    baseUrl: approved.value.baseUrl,
    targetReviewHash: reviewedHash.parse(scope.targetReviewHash),
    manifestApprovalHash: approved.hash,
    refs: manifest.identityRefs,
    identities,
  }
  const hash = 'sha256:' + createHash('sha256').update(JSON.stringify(review)).digest('hex')
  return { value: review, hash }
}

/** GitHub Actions environment expressions only. Expressions are constructed
 * exclusively from reviewed literal aliases; actual secret resolution remains
 * with the owner's authorized CI runtime. The package caller must keep the
 * matching reviewed base URL and data-change approval on the native test step. */
export function sessionCiSecretEnvironment(
  scope: NativeSessionCiSecretScope,
  manifest: SessionResourceManifest,
  mapping: NativeSessionCiSecretMapping,
  approvalHash: string,
): Record<string, string> {
  const review = sessionCiSecretReview(scope, manifest, mapping)
  if (approvalHash !== review.hash) throw Error('CI native identity secret alias review changed or was not approved.')
  return {
    ...sessionApprovedTargetEnvironment(review.value.baseUrl),
    APPRAISE_NATIVE_SESSION_APPROVED_REFS: JSON.stringify(review.value.refs),
    ...Object.fromEntries(
      review.value.identities.flatMap(item => [
        ['APPRAISE_NATIVE_IDENTITY_' + item.ref + '_USERNAME', '${{ secrets.' + item.usernameSecret + ' }}'],
        ['APPRAISE_NATIVE_IDENTITY_' + item.ref + '_PASSWORD', '${{ secrets.' + item.passwordSecret + ' }}'],
      ]),
    ),
  }
}
